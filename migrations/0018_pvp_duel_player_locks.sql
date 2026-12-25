CREATE TABLE IF NOT EXISTS pvp_duel_player_locks (
  player_id TEXT PRIMARY KEY REFERENCES players(telegram_id) ON DELETE CASCADE,
  duel_id TEXT NOT NULL REFERENCES pvp_duels(id) ON DELETE CASCADE,
  UNIQUE(duel_id, player_id)
);

-- Rebuild the current engagement locks without changing any existing duel rows.
INSERT OR IGNORE INTO pvp_duel_player_locks (player_id, duel_id)
SELECT challenger_id, id FROM pvp_duels
WHERE status IN ('pending','active')
ORDER BY updated_at ASC, id ASC;

INSERT OR IGNORE INTO pvp_duel_player_locks (player_id, duel_id)
SELECT challenged_id, id FROM pvp_duels
WHERE status IN ('pending','active')
ORDER BY updated_at ASC, id ASC;

-- A single player cannot be reserved by two simultaneous pending/active duels.
CREATE TRIGGER IF NOT EXISTS pvp_duel_lock_guard_insert
BEFORE INSERT ON pvp_duels
WHEN NEW.status IN ('pending','active')
 AND EXISTS (
   SELECT 1 FROM pvp_duel_player_locks
   WHERE player_id IN (NEW.challenger_id, NEW.challenged_id)
 )
BEGIN
  SELECT RAISE(ABORT, 'pvp_player_engaged');
END;

CREATE TRIGGER IF NOT EXISTS pvp_duel_lock_insert
AFTER INSERT ON pvp_duels
WHEN NEW.status IN ('pending','active')
BEGIN
  INSERT INTO pvp_duel_player_locks (player_id, duel_id)
  VALUES (NEW.challenger_id, NEW.id);
  INSERT INTO pvp_duel_player_locks (player_id, duel_id)
  VALUES (NEW.challenged_id, NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS pvp_duel_lock_guard_update
BEFORE UPDATE OF status, challenger_id, challenged_id ON pvp_duels
WHEN NEW.status IN ('pending','active')
 AND EXISTS (
   SELECT 1 FROM pvp_duel_player_locks
   WHERE player_id IN (NEW.challenger_id, NEW.challenged_id)
     AND duel_id <> NEW.id
 )
BEGIN
  SELECT RAISE(ABORT, 'pvp_player_engaged');
END;

CREATE TRIGGER IF NOT EXISTS pvp_duel_lock_update
AFTER UPDATE OF status ON pvp_duels
WHEN NEW.status NOT IN ('pending','active')
BEGIN
  DELETE FROM pvp_duel_player_locks WHERE duel_id = NEW.id;

  -- Older installations may contain overlapping duels from before locks existed.
  -- Keep each participant reserved by any remaining pending/active duel.
  INSERT OR IGNORE INTO pvp_duel_player_locks (player_id, duel_id)
  SELECT NEW.challenger_id, id FROM pvp_duels
  WHERE status IN ('pending','active')
    AND (challenger_id = NEW.challenger_id OR challenged_id = NEW.challenger_id)
  ORDER BY updated_at ASC, id ASC LIMIT 1;

  INSERT OR IGNORE INTO pvp_duel_player_locks (player_id, duel_id)
  SELECT NEW.challenged_id, id FROM pvp_duels
  WHERE status IN ('pending','active')
    AND (challenger_id = NEW.challenged_id OR challenged_id = NEW.challenged_id)
  ORDER BY updated_at ASC, id ASC LIMIT 1;
END;
