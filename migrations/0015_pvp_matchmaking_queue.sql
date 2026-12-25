CREATE TABLE IF NOT EXISTS pvp_matchmaking_queue (
  player_id TEXT PRIMARY KEY REFERENCES players(telegram_id) ON DELETE CASCADE,
  rating INTEGER NOT NULL,
  joined_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pvp_matchmaking_queue_rating_time
  ON pvp_matchmaking_queue(rating,joined_at);
CREATE INDEX IF NOT EXISTS idx_pvp_matchmaking_queue_expiry
  ON pvp_matchmaking_queue(expires_at);
