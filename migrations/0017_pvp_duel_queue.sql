CREATE TABLE IF NOT EXISTS pvp_duel_queue (
  player_id TEXT PRIMARY KEY REFERENCES players(telegram_id) ON DELETE CASCADE,
  rating INTEGER NOT NULL DEFAULT 1000 CHECK (rating >= 0),
  joined_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pvp_duel_queue_rating
  ON pvp_duel_queue(rating, joined_at);

CREATE INDEX IF NOT EXISTS idx_pvp_duel_queue_expiry
  ON pvp_duel_queue(expires_at);
