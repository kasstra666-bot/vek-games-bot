CREATE TABLE IF NOT EXISTS pvp_duels (
  id TEXT PRIMARY KEY,
  challenger_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  challenged_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending','active','completed','declined','cancelled','expired')),
  region_id TEXT NOT NULL CHECK (region_id IN ('station','market','park','factory')),
  combat_json TEXT,
  action_seq INTEGER NOT NULL DEFAULT 0,
  last_action_id TEXT,
  winner_id TEXT REFERENCES players(telegram_id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER,
  CHECK (challenger_id <> challenged_id)
);
CREATE INDEX IF NOT EXISTS idx_pvp_duels_challenged_status
  ON pvp_duels(challenged_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pvp_duels_challenger_status
  ON pvp_duels(challenger_id,status,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pvp_one_pending_pair
  ON pvp_duels(challenger_id,challenged_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS idx_pvp_duels_active_players
  ON pvp_duels(status,updated_at DESC);
