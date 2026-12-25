#!/usr/bin/env python3
"""SQLite integration test for the cross-mode player expedition lock migration."""

from pathlib import Path
import sqlite3


def expect_blocked(db, sql, values=(), message="player_already_on_expedition"):
    try:
        db.execute(sql, values)
    except sqlite3.IntegrityError as error:
        assert message in str(error), str(error)
    else:
        raise AssertionError("overlapping activity was not rejected")


def locks(db):
    return db.execute(
        "SELECT player_id,activity_type,activity_id FROM player_activity_locks ORDER BY player_id"
    ).fetchall()


def main():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON")
    db.executescript(
        """
        CREATE TABLE players (telegram_id TEXT PRIMARY KEY);
        INSERT INTO players VALUES ('a'),('b'),('c'),('d'),('e'),('f');
        CREATE TABLE player_squads (id INTEGER PRIMARY KEY);
        INSERT INTO player_squads VALUES (1),(2);
        CREATE TABLE player_squad_members (
          squad_id INTEGER NOT NULL REFERENCES player_squads(id),
          player_id TEXT NOT NULL REFERENCES players(telegram_id),
          PRIMARY KEY(squad_id,player_id)
        );
        INSERT INTO player_squad_members VALUES (1,'a'),(1,'b'),(2,'c'),(2,'d');
        CREATE TABLE expedition_runs (
          id TEXT PRIMARY KEY,
          player_id TEXT NOT NULL REFERENCES players(telegram_id),
          status TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE squad_expeditions (
          id TEXT PRIMARY KEY,
          squad_id INTEGER NOT NULL REFERENCES player_squads(id),
          status TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE squad_expedition_members (
          run_id TEXT NOT NULL REFERENCES squad_expeditions(id),
          player_id TEXT NOT NULL REFERENCES players(telegram_id),
          PRIMARY KEY(run_id,player_id)
        );
        CREATE TABLE pvp_duels (
          id TEXT PRIMARY KEY,
          challenger_id TEXT NOT NULL REFERENCES players(telegram_id),
          challenged_id TEXT NOT NULL REFERENCES players(telegram_id),
          status TEXT NOT NULL
        );
        CREATE TABLE pvp_duel_player_locks (
          player_id TEXT PRIMARY KEY REFERENCES players(telegram_id),
          duel_id TEXT NOT NULL REFERENCES pvp_duels(id)
        );
        INSERT INTO pvp_duels VALUES ('legacy-pending','e','f','pending');
        INSERT INTO pvp_duels VALUES ('locked-duel','c','d','pending');
        INSERT INTO pvp_duel_player_locks VALUES ('c','locked-duel'),('d','locked-duel');
        -- Legacy active solo and squad records predate lock enforcement.
        INSERT INTO expedition_runs VALUES ('legacy-solo','a','active',10);
        INSERT INTO squad_expeditions VALUES ('legacy-squad','1','active',11);
        INSERT INTO squad_expedition_members VALUES ('legacy-squad','a'),('legacy-squad','b');
        """
    )
    migration = Path("migrations/0019_player_activity_locks.sql").read_text(encoding="utf-8")
    db.executescript(migration)

    assert locks(db) == [('a','solo','legacy-solo'),('b','squad','legacy-squad')]
    expect_blocked(db, "INSERT INTO squad_expeditions VALUES ('squad-blocked',1,'active',20)")
    expect_blocked(db, "INSERT INTO expedition_runs VALUES ('solo-blocked','a','active',20)")
    expect_blocked(db, "INSERT INTO pvp_duels VALUES ('duel-vs-active-run','a','f','pending')", message="pvp_player_engaged")
    expect_blocked(db, "INSERT INTO expedition_runs VALUES ('solo-vs-pvp','d','active',20)")
    expect_blocked(db, "INSERT INTO squad_expeditions VALUES ('squad-vs-pvp',2,'active',20)")
    db.execute("DELETE FROM pvp_duel_player_locks WHERE duel_id='locked-duel'")
    db.execute("UPDATE pvp_duels SET status='declined' WHERE id='locked-duel'")
    db.execute("UPDATE expedition_runs SET status='completed' WHERE id='legacy-solo'")
    assert locks(db) == [('a','squad','legacy-squad'),('b','squad','legacy-squad')]
    db.execute("UPDATE squad_expeditions SET status='completed' WHERE id='legacy-squad'")
    assert locks(db) == []

    # A squad run atomically locks every current member.
    db.execute("INSERT INTO squad_expeditions VALUES ('squad-one',1,'active',30)")
    assert locks(db) == [('a','squad','squad-one'),('b','squad','squad-one')]
    expect_blocked(db, "INSERT INTO expedition_runs VALUES ('solo-race','b','active',31)")
    db.execute("UPDATE squad_expeditions SET status='completed' WHERE id='squad-one'")
    assert locks(db) == []

    # A legacy pending duel cannot become active after an expedition starts.
    db.execute("INSERT INTO expedition_runs VALUES ('solo-e','e','active',39)")
    expect_blocked(db, "UPDATE pvp_duels SET status='active' WHERE id='legacy-pending'", message="pvp_player_engaged")
    db.execute("UPDATE expedition_runs SET status='completed' WHERE id='solo-e'")
    db.execute("UPDATE pvp_duels SET status='declined' WHERE id='legacy-pending'")

    # Solo runs also prevent a squad operation containing that player.
    db.execute("INSERT INTO expedition_runs VALUES ('solo-two','c','active',40)")
    expect_blocked(db, "INSERT INTO squad_expeditions VALUES ('squad-two',2,'active',41)")
    db.execute("UPDATE expedition_runs SET status='abandoned' WHERE id='solo-two'")
    db.execute("INSERT INTO squad_expeditions VALUES ('squad-two',2,'active',42)")
    assert locks(db) == [('c','squad','squad-two'),('d','squad','squad-two')]

    # A terminal transition releases all squad locks and allows fresh activity.
    db.execute("UPDATE squad_expeditions SET status='failed' WHERE id='squad-two'")
    db.execute("INSERT INTO expedition_runs VALUES ('solo-after','c','active',50)")
    assert locks(db) == [('c','solo','solo-after')]
    db.execute("DELETE FROM expedition_runs WHERE id='solo-after'")
    assert locks(db) == []

    print("Player activity locks: solo/squad exclusion, race guards, backfill, release, and re-entry passed.")


if __name__ == "__main__":
    main()
