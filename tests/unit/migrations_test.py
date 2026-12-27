#!/usr/bin/env python3
"""Apply every production migration in order and exercise the cross-mode triggers."""

from pathlib import Path
import sqlite3


ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / "migrations"
REQUIRED_MIGRATIONS = {
    "0001_online_foundation.sql",
    "0002_expedition_runs.sql",
    "0003_scout_expedition_task_range.sql",
    "0004_expedition_combat_state.sql",
    "0005_expedition_event_state.sql",
    "0006_shared_world_state.sql",
    "0007_social_profiles_friends.sql",
    "0008_player_market.sql",
    "0009_squads.sql",
    "0010_squad_expeditions.sql",
    "0011_squad_expedition_stages.sql",
    "0012_pvp_duels.sql",
    "0013_pvp_duel_actions.sql",
    "0014_pvp_ratings.sql",
    "0015_squad_chat.sql",
    "0016_squad_chat_tickets.sql",
    "0017_pvp_duel_queue.sql",
    "0018_pvp_duel_player_locks.sql",
    "0019_player_activity_locks.sql",
    "0020_online_world_query_indexes.sql",
}


def blocked(db, sql, values=(), expected="player_already_on_expedition"):
    try:
        db.execute(sql, values)
    except sqlite3.IntegrityError as error:
        assert expected in str(error), str(error)
    else:
        raise AssertionError(f"database accepted a conflicting activity: {sql}")


def main():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON")

    migration_files = sorted(MIGRATIONS.glob("*.sql"))
    migration_names = {path.name for path in migration_files}
    assert REQUIRED_MIGRATIONS <= migration_names, (
        f"missing migrations: {sorted(REQUIRED_MIGRATIONS - migration_names)}"
    )
    for migration in migration_files:
        db.executescript(migration.read_text(encoding="utf-8"))

    tables = {
        row[0]
        for row in db.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        ).fetchall()
    }
    required = {
        "players", "sessions", "player_saves", "expedition_runs",
        "world_regions", "player_friends", "player_market_listings",
        "player_squads", "squad_expeditions", "squad_expedition_members",
        "pvp_duels", "pvp_duel_actions", "pvp_ratings",
        "squad_chat_messages", "squad_chat_tickets", "pvp_duel_queue",
        "pvp_duel_player_locks", "player_activity_locks",
    }
    assert required <= tables, f"missing migrated tables: {sorted(required - tables)}"
    assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    assert db.execute("PRAGMA foreign_key_check").fetchall() == []

    # Verify hot shared-world and matchmaking queries can use their intended indexes.
    query_plans = {
        "idx_players_updated_at": "SELECT COUNT(*) FROM players WHERE updated_at>=1",
        "idx_expedition_active_region": "SELECT region_id,player_id FROM expedition_runs WHERE status='active'",
        "idx_squad_expeditions_status_updated": "SELECT region_id,id FROM squad_expeditions WHERE status='active'",
        "idx_pvp_duel_queue_rating": "SELECT player_id FROM pvp_duel_queue WHERE rating BETWEEN 900 AND 1100",
    }
    for index_name, query in query_plans.items():
        plan = " ".join(str(row) for row in db.execute("EXPLAIN QUERY PLAN " + query).fetchall())
        assert index_name in plan, f"{query} did not use {index_name}: {plan}"

    db.executemany(
        "INSERT INTO players (telegram_id,first_name,created_at,updated_at,public_id) "
        "VALUES (?,?,1,1,?)",
        [("alpha", "Альфа", "public-alpha"), ("bravo", "Браво", "public-bravo"),
         ("charlie", "Чарли", "public-charlie")],
    )

    # The squad insert must enrol the complete roster and reserve every member.
    squad_id = db.execute(
        "INSERT INTO player_squads (name,leader_id,created_at,updated_at) "
        "VALUES ('Проверка миграций','alpha',2,2) RETURNING id"
    ).fetchone()[0]
    db.execute(
        "INSERT INTO player_squad_members (squad_id,player_id,role,joined_at) "
        "VALUES (?, 'bravo', 'member', 2)",
        (squad_id,),
    )
    db.execute(
        "INSERT INTO squad_expeditions "
        "(id,squad_id,leader_id,region_id,task_index,encounter_json,combat_json,"
        "status,created_at,updated_at) "
        "VALUES ('squad-run',?,'alpha','station',0,'{}','{}','active',3,3)",
        (squad_id,),
    )
    roster = db.execute(
        "SELECT player_id FROM squad_expedition_members "
        "WHERE run_id='squad-run' ORDER BY player_id"
    ).fetchall()
    assert roster == [("alpha",), ("bravo",)], roster
    locks = db.execute(
        "SELECT player_id,activity_type,activity_id FROM player_activity_locks "
        "ORDER BY player_id"
    ).fetchall()
    assert locks == [
        ("alpha", "squad", "squad-run"),
        ("bravo", "squad", "squad-run"),
    ], locks

    blocked(
        db,
        "INSERT INTO expedition_runs "
        "(id,player_id,region_id,task_index,status,created_at) "
        "VALUES ('overlap-solo','bravo','station',0,'active',4)",
    )

    # Finishing the shared operation releases locks and permits a solo run.
    db.execute(
        "UPDATE squad_expeditions SET status='completed' WHERE id='squad-run'"
    )
    assert db.execute("SELECT COUNT(*) FROM player_activity_locks").fetchone() == (0,)
    db.execute(
        "INSERT INTO expedition_runs "
        "(id,player_id,region_id,task_index,status,created_at) "
        "VALUES ('solo-run','bravo','station',0,'active',5)"
    )
    db.execute(
        "UPDATE expedition_runs SET status='completed' WHERE id='solo-run'"
    )

    # Pending PvP duels reserve both players against a racing expedition.
    db.execute(
        "INSERT INTO pvp_duels "
        "(id,challenger_id,challenged_id,status,region_id,created_at,updated_at) "
        "VALUES ('duel-one','alpha','charlie','pending','station',6,6)"
    )
    blocked(
        db,
        "INSERT INTO expedition_runs "
        "(id,player_id,region_id,task_index,status,created_at) "
        "VALUES ('solo-vs-pvp','alpha','station',0,'active',7)",
    )
    db.execute("UPDATE pvp_duels SET status='declined' WHERE id='duel-one'")
    db.execute(
        "INSERT INTO expedition_runs "
        "(id,player_id,region_id,task_index,status,created_at) "
        "VALUES ('solo-after-pvp','alpha','station',0,'active',8)"
    )
    db.execute("UPDATE expedition_runs SET status='completed' WHERE id='solo-after-pvp'")

    # Active duels also release their player locks when an idle timeout expires them.
    db.execute(
        "INSERT INTO pvp_duels "
        "(id,challenger_id,challenged_id,status,region_id,created_at,updated_at) "
        "VALUES ('duel-two','alpha','charlie','pending','station',9,9)"
    )
    assert db.execute("SELECT COUNT(*) FROM pvp_duel_player_locks").fetchone() == (2,)
    db.execute("UPDATE pvp_duels SET status='active' WHERE id='duel-two'")
    db.execute("UPDATE pvp_duels SET status='expired' WHERE id='duel-two'")
    assert db.execute("SELECT COUNT(*) FROM pvp_duel_player_locks").fetchone() == (0,)

    assert db.execute("PRAGMA foreign_key_check").fetchall() == []
    print(
        f"Migration smoke test: {len(migration_files)} migrations applied; "
        "schema integrity, squad enrolment, cross-mode locks, and release passed."
    )


if __name__ == "__main__":
    main()
