CREATE TABLE IF NOT EXISTS world_regions (
  region_id TEXT PRIMARY KEY,
  stability INTEGER NOT NULL CHECK (stability BETWEEN 0 AND 100),
  threat INTEGER NOT NULL CHECK (threat BETWEEN 0 AND 100),
  salvage_pressure INTEGER NOT NULL CHECK (salvage_pressure BETWEEN 0 AND 100),
  event_cycle INTEGER NOT NULL DEFAULT -1,
  event_id TEXT NOT NULL DEFAULT '',
  event_title TEXT NOT NULL DEFAULT '',
  event_description TEXT NOT NULL DEFAULT '',
  event_danger_delta REAL NOT NULL DEFAULT 0,
  event_loot_bonus REAL NOT NULL DEFAULT 0,
  event_started_at INTEGER NOT NULL DEFAULT 0,
  event_expires_at INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS world_region_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  region_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  choice_id TEXT NOT NULL,
  stability_delta INTEGER NOT NULL,
  threat_delta INTEGER NOT NULL,
  salvage_delta INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_world_region_history_region_time
  ON world_region_history(region_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_world_region_history_player_time
  ON world_region_history(player_id, created_at DESC);
