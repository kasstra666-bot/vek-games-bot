CREATE TABLE IF NOT EXISTS expedition_runs (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  region_id TEXT NOT NULL CHECK (region_id IN ('station','market','park','factory')),
  task_index INTEGER NOT NULL CHECK (task_index BETWEEN 0 AND 4),
  encounter_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('active','completed','abandoned')),
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_expedition_one_active_per_player ON expedition_runs(player_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_expedition_history ON expedition_runs(player_id, created_at DESC);
