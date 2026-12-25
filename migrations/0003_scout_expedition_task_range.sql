-- Scout staff can unlock three additional tasks per region (indexes 5-7).
-- Rebuild the table so the database constraint matches the live game progression.
ALTER TABLE expedition_runs RENAME TO expedition_runs_legacy;
DROP INDEX IF EXISTS idx_expedition_one_active_per_player;
DROP INDEX IF EXISTS idx_expedition_history;

CREATE TABLE expedition_runs (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  region_id TEXT NOT NULL CHECK (region_id IN ('station','market','park','factory')),
  task_index INTEGER NOT NULL CHECK (task_index BETWEEN 0 AND 7),
  encounter_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('active','completed','abandoned')),
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);

INSERT INTO expedition_runs (id, player_id, region_id, task_index, encounter_json, status, created_at, finished_at)
SELECT id, player_id, region_id, task_index, encounter_json, status, created_at, finished_at
FROM expedition_runs_legacy;

DROP TABLE expedition_runs_legacy;
CREATE UNIQUE INDEX IF NOT EXISTS idx_expedition_one_active_per_player
  ON expedition_runs(player_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_expedition_history
  ON expedition_runs(player_id, created_at DESC);
