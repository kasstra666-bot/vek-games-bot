#!/usr/bin/env python3
"""Apply every production migration in order and exercise the cross-mode triggers."""

from pathlib import Path
import sqlite3


ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / "migrations"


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
    assert len(migration_files) == 19, (
        f"expected 19 ordered migrations, found {len(migration_files)}"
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

    assert db.execute("PRAGMA foreign_key_check").fetchall() == []
    print(
        f"Migration smoke test: {len(migration_files)} migrations applied; "
        "schema integrity, squad enrolment, cross-mode locks, and release passed."
    )


if __name__ == "__main__":
    main()
