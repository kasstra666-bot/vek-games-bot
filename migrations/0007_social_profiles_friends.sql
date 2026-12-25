ALTER TABLE players ADD COLUMN public_id TEXT;
UPDATE players SET public_id = lower(substr(hex(randomblob(8)), 1, 12)) WHERE public_id IS NULL OR public_id = '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_players_public_id ON players(public_id);

CREATE TABLE IF NOT EXISTS player_friends (
  player_low TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  player_high TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  requested_by TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending','accepted')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (player_low, player_high),
  CHECK (player_low < player_high),
  CHECK (requested_by = player_low OR requested_by = player_high)
);
CREATE INDEX IF NOT EXISTS idx_player_friends_low_status ON player_friends(player_low,status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_player_friends_high_status ON player_friends(player_high,status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_player_friends_requester_status ON player_friends(requested_by,status,created_at DESC);
