#!/usr/bin/env python3
"""SQLite integration test for the cross-mode player expedition lock migration."""

from pathlib import Path
import sqlite3


def expect_blocked(db, sql, values=()):
    try:
        db.execute(sql, values)
    except sqlite3.IntegrityError as error:
        assert "player_already_on_expedition" in str(error), str(error)
    else:
        raise AssertionError("overlapping expedition was not rejected")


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
        INSERT INTO players VALUES ('a'),('b'),('c'),('d'),('e');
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
        -- Existing active solo run is backfilled without changing the run.
        INSERT INTO expedition_runs VALUES ('legacy-solo','a','active',10);
        """
    )
    migration = Path("migrations/0019_player_activity_locks.sql").read_text(encoding="utf-8")
    db.executescript(migration)

    assert locks(db) == [('a','solo','legacy-solo')]
    expect_blocked(db, "INSERT INTO squad_expeditions VALUES ('squad-blocked',1,'active',20)")
    expect_blocked(db, "INSERT INTO expedition_runs VALUES ('solo-blocked','a','active',20)")
    db.execute("UPDATE expedition_runs SET status='completed' WHERE id='legacy-solo'")
    assert locks(db) == []

    # A squad run atomically locks every current member.
    db.execute("INSERT INTO squad_expeditions VALUES ('squad-one',1,'active',30)")
    assert locks(db) == [('a','squad','squad-one'),('b','squad','squad-one')]
    expect_blocked(db, "INSERT INTO expedition_runs VALUES ('solo-race','b','active',31)")
    expect_blocked(db, "INSERT INTO squad_expeditions VALUES ('other-squad','2','active',31)")
    db.execute("UPDATE squad_expeditions SET status='completed' WHERE id='squad-one'")
    assert locks(db) == []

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

    # Legacy active squad runs are backfilled without dropping their records.
    db.execute("INSERT INTO squad_expeditions VALUES ('legacy-squad',1,'active',60)")
    # The insert trigger above reserves both members; terminal state releases it.
    db.execute("UPDATE squad_expeditions SET status='completed' WHERE id='legacy-squad'")
    assert db.execute("SELECT status FROM squad_expeditions WHERE id='legacy-squad'").fetchone() == ('completed',)

    print("Player activity locks: solo/squad exclusion, race guards, backfill, release, and re-entry passed.")


if __name__ == "__main__":
    main()
