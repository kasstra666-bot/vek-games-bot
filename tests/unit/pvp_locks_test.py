#!/usr/bin/env python3
"""SQLite integration test for the PvP per-player engagement lock migration."""

from pathlib import Path
import sqlite3


def main():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON")
    db.executescript(
        """
        CREATE TABLE players (telegram_id TEXT PRIMARY KEY);
        INSERT INTO players VALUES ('a'), ('b'), ('c'), ('d');
        CREATE TABLE pvp_duels (
            id TEXT PRIMARY KEY,
            challenger_id TEXT NOT NULL REFERENCES players(telegram_id),
            challenged_id TEXT NOT NULL REFERENCES players(telegram_id),
            status TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );
        -- Simulate two overlapping legacy duels created before lock enforcement.
        INSERT INTO pvp_duels VALUES ('legacy-1', 'a', 'b', 'active', 10);
        INSERT INTO pvp_duels VALUES ('legacy-2', 'a', 'c', 'pending', 20);
        """
    )

    migration = Path("migrations/0018_pvp_duel_player_locks.sql").read_text(
        encoding="utf-8"
    )
    db.executescript(migration)

    lock = db.execute(
        "SELECT duel_id FROM pvp_duel_player_locks WHERE player_id='a'"
    ).fetchone()
    assert lock == ("legacy-1",), f"unexpected initial lock: {lock}"

    # Finishing one legacy duel must transfer the reservation to the other.
    db.execute("UPDATE pvp_duels SET status='completed' WHERE id='legacy-1'")
    lock = db.execute(
        "SELECT duel_id FROM pvp_duel_player_locks WHERE player_id='a'"
    ).fetchone()
    assert lock == ("legacy-2",), f"legacy lock was not retained: {lock}"

    # The database itself rejects a racing second duel for the same player.
    try:
        db.execute(
            "INSERT INTO pvp_duels VALUES ('racing', 'a', 'd', 'pending', 30)"
        )
    except sqlite3.IntegrityError as error:
        assert "pvp_player_engaged" in str(error)
    else:
        raise AssertionError("concurrent duel reservation was not rejected")

    # Terminal states release the lock, allowing a later duel.
    db.execute("UPDATE pvp_duels SET status='expired' WHERE id='legacy-2'")
    assert db.execute(
        "SELECT 1 FROM pvp_duel_player_locks WHERE player_id='a'"
    ).fetchone() is None
    db.execute("INSERT INTO pvp_duels VALUES ('fresh', 'a', 'd', 'pending', 40)")
    db.execute("UPDATE pvp_duels SET status='active' WHERE id='fresh'")
    assert db.execute(
        "SELECT duel_id FROM pvp_duel_player_locks WHERE player_id='a'"
    ).fetchone() == ("fresh",)
    db.execute("UPDATE pvp_duels SET status='completed' WHERE id='fresh'")
    assert db.execute(
        "SELECT 1 FROM pvp_duel_player_locks WHERE player_id='a'"
    ).fetchone() is None

    print("PvP lock migration: legacy backfill, race rejection, release, and re-entry passed.")


if __name__ == "__main__":
    main()
