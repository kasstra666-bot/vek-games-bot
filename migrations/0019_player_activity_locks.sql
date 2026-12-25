-- One character may participate in only one expedition at a time,
-- whether solo or as a member of a shared squad operation.
CREATE TABLE IF NOT EXISTS player_activity_locks (
  player_id TEXT PRIMARY KEY REFERENCES players(telegram_id) ON DELETE CASCADE,
  activity_type TEXT NOT NULL CHECK (activity_type IN ('solo','squad')),
  activity_id TEXT NOT NULL,
  locked_at INTEGER NOT NULL,
  UNIQUE(activity_type, activity_id, player_id)
);

-- Preserve existing active runs. If legacy data already overlaps, the oldest
-- solo run keeps the lock first; active records are never deleted or rewritten.
INSERT OR IGNORE INTO player_activity_locks (player_id,activity_type,activity_id,locked_at)
SELECT player_id,'solo',id,created_at
FROM expedition_runs
WHERE status='active'
ORDER BY created_at ASC,id ASC;

INSERT OR IGNORE INTO player_activity_locks (player_id,activity_type,activity_id,locked_at)
SELECT sm.player_id,'squad',se.id,se.created_at
FROM squad_expedition_members sm
JOIN squad_expeditions se ON se.id=sm.run_id
WHERE se.status='active'
ORDER BY se.created_at ASC,se.id ASC,sm.player_id ASC;

-- Solo expedition creation/activation reserves the player atomically.
CREATE TRIGGER IF NOT EXISTS player_activity_guard_solo_insert
BEFORE INSERT ON expedition_runs
WHEN NEW.status='active'
 AND (EXISTS (SELECT 1 FROM player_activity_locks WHERE player_id=NEW.player_id)
   OR EXISTS (SELECT 1 FROM pvp_duel_player_locks WHERE player_id=NEW.player_id))
BEGIN
  SELECT RAISE(ABORT,'player_already_on_expedition');
END;

CREATE TRIGGER IF NOT EXISTS player_activity_reserve_solo_insert
AFTER INSERT ON expedition_runs
WHEN NEW.status='active'
BEGIN
  INSERT INTO player_activity_locks(player_id,activity_type,activity_id,locked_at)
  VALUES(NEW.player_id,'solo',NEW.id,NEW.created_at);
END;

CREATE TRIGGER IF NOT EXISTS player_activity_guard_solo_activate
BEFORE UPDATE OF status ON expedition_runs
WHEN NEW.status='active' AND OLD.status<>'active'
 AND (EXISTS (SELECT 1 FROM player_activity_locks WHERE player_id=NEW.player_id)
   OR EXISTS (SELECT 1 FROM pvp_duel_player_locks WHERE player_id=NEW.player_id))
BEGIN
  SELECT RAISE(ABORT,'player_already_on_expedition');
END;

CREATE TRIGGER IF NOT EXISTS player_activity_reserve_solo_activate
AFTER UPDATE OF status ON expedition_runs
WHEN NEW.status='active' AND OLD.status<>'active'
BEGIN
  INSERT INTO player_activity_locks(player_id,activity_type,activity_id,locked_at)
  VALUES(NEW.player_id,'solo',NEW.id,NEW.created_at);
END;

CREATE TRIGGER IF NOT EXISTS player_activity_release_solo
AFTER UPDATE OF status ON expedition_runs
WHEN OLD.status='active' AND NEW.status<>'active'
BEGIN
  DELETE FROM player_activity_locks
  WHERE player_id=OLD.player_id AND activity_type='solo' AND activity_id=OLD.id;
  -- Preserve protection for legacy overlapping active runs.
  INSERT OR IGNORE INTO player_activity_locks(player_id,activity_type,activity_id,locked_at)
  SELECT player_id,'solo',id,created_at FROM expedition_runs
  WHERE player_id=OLD.player_id AND status='active'
  ORDER BY created_at ASC,id ASC LIMIT 1;
  INSERT OR IGNORE INTO player_activity_locks(player_id,activity_type,activity_id,locked_at)
  SELECT sm.player_id,'squad',se.id,se.created_at
  FROM squad_expedition_members sm JOIN squad_expeditions se ON se.id=sm.run_id
  WHERE sm.player_id=OLD.player_id AND se.status='active'
  ORDER BY se.created_at ASC,se.id ASC LIMIT 1;
END;

CREATE TRIGGER IF NOT EXISTS player_activity_delete_solo
AFTER DELETE ON expedition_runs
BEGIN
  DELETE FROM player_activity_locks
  WHERE player_id=OLD.player_id AND activity_type='solo' AND activity_id=OLD.id;
  INSERT OR IGNORE INTO player_activity_locks(player_id,activity_type,activity_id,locked_at)
  SELECT player_id,'solo',id,created_at FROM expedition_runs
  WHERE player_id=OLD.player_id AND status='active'
  ORDER BY created_at ASC,id ASC LIMIT 1;
  INSERT OR IGNORE INTO player_activity_locks(player_id,activity_type,activity_id,locked_at)
  SELECT sm.player_id,'squad',se.id,se.created_at
  FROM squad_expedition_members sm JOIN squad_expeditions se ON se.id=sm.run_id
  WHERE sm.player_id=OLD.player_id AND se.status='active'
  ORDER BY se.created_at ASC,se.id ASC LIMIT 1;
END;

-- A squad run reserves every member. This database-level guard closes the
-- race between solo expedition start and squad expedition start.
CREATE TRIGGER IF NOT EXISTS player_activity_guard_squad_insert
BEFORE INSERT ON squad_expeditions
WHEN NEW.status='active' AND (
  EXISTS (
    SELECT 1 FROM player_squad_members sm
    JOIN player_activity_locks l ON l.player_id=sm.player_id
    WHERE sm.squad_id=NEW.squad_id
  ) OR EXISTS (
    SELECT 1 FROM player_squad_members sm
    JOIN pvp_duel_player_locks l ON l.player_id=sm.player_id
    WHERE sm.squad_id=NEW.squad_id
  )
)
BEGIN
  SELECT RAISE(ABORT,'player_already_on_expedition');
END;

CREATE TRIGGER IF NOT EXISTS player_activity_reserve_squad_insert
AFTER INSERT ON squad_expeditions
WHEN NEW.status='active'
BEGIN
  INSERT INTO player_activity_locks(player_id,activity_type,activity_id,locked_at)
  SELECT player_id,'squad',NEW.id,NEW.created_at
  FROM player_squad_members
  WHERE squad_id=NEW.squad_id;
END;

CREATE TRIGGER IF NOT EXISTS player_activity_guard_squad_activate
BEFORE UPDATE OF status ON squad_expeditions
WHEN NEW.status='active' AND OLD.status<>'active' AND (
  EXISTS (
    SELECT 1 FROM player_squad_members sm
    JOIN player_activity_locks l ON l.player_id=sm.player_id
    WHERE sm.squad_id=NEW.squad_id
  ) OR EXISTS (
    SELECT 1 FROM player_squad_members sm
    JOIN pvp_duel_player_locks l ON l.player_id=sm.player_id
    WHERE sm.squad_id=NEW.squad_id
  )
)
BEGIN
  SELECT RAISE(ABORT,'player_already_on_expedition');
END;

CREATE TRIGGER IF NOT EXISTS player_activity_reserve_squad_activate
AFTER UPDATE OF status ON squad_expeditions
WHEN NEW.status='active' AND OLD.status<>'active'
BEGIN
  INSERT INTO player_activity_locks(player_id,activity_type,activity_id,locked_at)
  SELECT player_id,'squad',NEW.id,NEW.created_at
  FROM player_squad_members
  WHERE squad_id=NEW.squad_id;
END;

CREATE TRIGGER IF NOT EXISTS player_activity_release_squad
AFTER UPDATE OF status ON squad_expeditions
WHEN OLD.status='active' AND NEW.status<>'active'
BEGIN
  DELETE FROM player_activity_locks
  WHERE activity_type='squad' AND activity_id=OLD.id;
  -- Re-reserve each participant if legacy data contains another active run.
  INSERT OR IGNORE INTO player_activity_locks(player_id,activity_type,activity_id,locked_at)
  SELECT er.player_id,'solo',er.id,er.created_at
  FROM expedition_runs er
  JOIN squad_expedition_members sm ON sm.player_id=er.player_id
  WHERE sm.run_id=OLD.id AND er.status='active'
  ORDER BY er.created_at ASC,er.id ASC;
  INSERT OR IGNORE INTO player_activity_locks(player_id,activity_type,activity_id,locked_at)
  SELECT sm.player_id,'squad',se.id,se.created_at
  FROM squad_expedition_members sm
  JOIN squad_expedition_members other_sm ON other_sm.player_id=sm.player_id AND other_sm.run_id<>OLD.id
  JOIN squad_expeditions se ON se.id=other_sm.run_id AND se.status='active'
  WHERE sm.run_id=OLD.id
  ORDER BY se.created_at ASC,se.id ASC,sm.player_id ASC;
END;

CREATE TRIGGER IF NOT EXISTS player_activity_delete_squad
AFTER DELETE ON squad_expeditions
BEGIN
  DELETE FROM player_activity_locks
  WHERE activity_type='squad' AND activity_id=OLD.id;
  INSERT OR IGNORE INTO player_activity_locks(player_id,activity_type,activity_id,locked_at)
  SELECT er.player_id,'solo',er.id,er.created_at
  FROM expedition_runs er
  JOIN squad_expedition_members sm ON sm.player_id=er.player_id
  WHERE sm.run_id=OLD.id AND er.status='active'
  ORDER BY er.created_at ASC,er.id ASC;
  INSERT OR IGNORE INTO player_activity_locks(player_id,activity_type,activity_id,locked_at)
  SELECT sm.player_id,'squad',se.id,se.created_at
  FROM squad_expedition_members sm
  JOIN squad_expedition_members other_sm ON other_sm.player_id=sm.player_id AND other_sm.run_id<>OLD.id
  JOIN squad_expeditions se ON se.id=other_sm.run_id AND se.status='active'
  WHERE sm.run_id=OLD.id
  ORDER BY se.created_at ASC,se.id ASC,sm.player_id ASC;
END;

-- Pending/active PvP duels and expeditions share the same activity boundary.
-- Reuse the PvP lock conflict code so existing Worker conflict handling applies.
CREATE TRIGGER IF NOT EXISTS player_activity_guard_pvp_insert
BEFORE INSERT ON pvp_duels
WHEN NEW.status IN ('pending','active')
 AND EXISTS (
   SELECT 1 FROM player_activity_locks
   WHERE player_id IN (NEW.challenger_id,NEW.challenged_id)
 )
BEGIN
  SELECT RAISE(ABORT,'pvp_player_engaged');
END;

CREATE TRIGGER IF NOT EXISTS player_activity_guard_pvp_activate
BEFORE UPDATE OF status,challenger_id,challenged_id ON pvp_duels
WHEN NEW.status IN ('pending','active')
 AND EXISTS (
   SELECT 1 FROM player_activity_locks
   WHERE player_id IN (NEW.challenger_id,NEW.challenged_id)
 )
BEGIN
  SELECT RAISE(ABORT,'pvp_player_engaged');
END;
