CREATE TABLE IF NOT EXISTS squad_expeditions (
  id TEXT PRIMARY KEY,
  squad_id INTEGER NOT NULL REFERENCES player_squads(id) ON DELETE CASCADE,
  leader_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  region_id TEXT NOT NULL CHECK (region_id IN ('station','market','park','factory')),
  task_index INTEGER NOT NULL CHECK (task_index BETWEEN 0 AND 7),
  encounter_json TEXT NOT NULL,
  combat_json TEXT NOT NULL,
  action_seq INTEGER NOT NULL DEFAULT 0,
  last_action_id TEXT,
  last_action_player_id TEXT,
  last_result_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('active','completed','failed')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_squad_expeditions_one_active
  ON squad_expeditions(squad_id) WHERE status='active';
CREATE INDEX IF NOT EXISTS idx_squad_expeditions_status_updated
  ON squad_expeditions(status,updated_at DESC);

CREATE TABLE IF NOT EXISTS squad_expedition_members (
  run_id TEXT NOT NULL REFERENCES squad_expeditions(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  member_state_json TEXT NOT NULL,
  contribution INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('active','down')),
  last_action_seq INTEGER NOT NULL DEFAULT 0,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (run_id,player_id)
);
CREATE INDEX IF NOT EXISTS idx_squad_expedition_members_player
  ON squad_expedition_members(player_id,run_id);

-- Enrol the complete current squad atomically with the operation record.
CREATE TRIGGER IF NOT EXISTS trg_squad_expedition_enrol_members
AFTER INSERT ON squad_expeditions
BEGIN
  INSERT INTO squad_expedition_members
    (run_id,player_id,member_state_json,contribution,status,last_action_seq,joined_at)
  SELECT NEW.id,player_id,
    '{"energy":6,"playerStatuses":{},"playerArmor":null,"artifactShield":false,"pendingPlayerStatus":null,"guaranteedDodge":false,"nextDamageBoost":0,"defending":false}',
    0,'active',0,NEW.created_at
  FROM player_squad_members
  WHERE squad_id=NEW.squad_id;
END;

CREATE TABLE IF NOT EXISTS squad_expedition_actions (
  action_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES squad_expeditions(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  action_seq INTEGER NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_squad_expedition_actions_run_seq
  ON squad_expedition_actions(run_id,action_seq);
