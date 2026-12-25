CREATE TABLE IF NOT EXISTS pvp_challenges (
  id TEXT PRIMARY KEY,
  challenger_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  target_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending','accepted','declined','expired')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (challenger_id <> target_id)
);
CREATE INDEX IF NOT EXISTS idx_pvp_challenges_target_status
  ON pvp_challenges(target_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pvp_challenges_sender_status
  ON pvp_challenges(challenger_id,status,created_at DESC);

CREATE TABLE IF NOT EXISTS pvp_matches (
  id TEXT PRIMARY KEY,
  challenge_id TEXT NOT NULL UNIQUE REFERENCES pvp_challenges(id) ON DELETE CASCADE,
  challenger_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  opponent_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  state_json TEXT NOT NULL,
  turn_player_id TEXT NOT NULL REFERENCES players(telegram_id),
  action_seq INTEGER NOT NULL DEFAULT 0,
  last_action_id TEXT,
  last_result_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('active','completed','cancelled')),
  winner_id TEXT REFERENCES players(telegram_id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_pvp_matches_challenger_status
  ON pvp_matches(challenger_id,status,updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_pvp_matches_opponent_status
  ON pvp_matches(opponent_id,status,updated_at DESC);

CREATE TABLE IF NOT EXISTS pvp_actions (
  action_id TEXT PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES pvp_matches(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  action_seq INTEGER NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pvp_actions_match_seq
  ON pvp_actions(match_id,action_seq);

CREATE TABLE IF NOT EXISTS pvp_ratings (
  player_id TEXT PRIMARY KEY REFERENCES players(telegram_id) ON DELETE CASCADE,
  rating INTEGER NOT NULL DEFAULT 1000,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  draws INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- A single lock row prevents one player joining two simultaneous matches,
-- even when two challenge acceptances race.
CREATE TABLE IF NOT EXISTS pvp_active_players (
  player_id TEXT PRIMARY KEY REFERENCES players(telegram_id) ON DELETE CASCADE,
  match_id TEXT NOT NULL REFERENCES pvp_matches(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pvp_active_players_match
  ON pvp_active_players(match_id,player_id);
