CREATE TABLE IF NOT EXISTS pvp_ratings (
  player_id TEXT PRIMARY KEY REFERENCES players(telegram_id) ON DELETE CASCADE,
  rating INTEGER NOT NULL DEFAULT 1000 CHECK (rating >= 0),
  wins INTEGER NOT NULL DEFAULT 0 CHECK (wins >= 0),
  losses INTEGER NOT NULL DEFAULT 0 CHECK (losses >= 0),
  played INTEGER NOT NULL DEFAULT 0 CHECK (played >= 0),
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pvp_ratings_leaderboard
  ON pvp_ratings(rating DESC,wins DESC,played ASC,updated_at ASC);

CREATE TABLE IF NOT EXISTS pvp_duel_results (
  duel_id TEXT PRIMARY KEY REFERENCES pvp_duels(id) ON DELETE CASCADE,
  winner_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  loser_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  winner_rating_before INTEGER NOT NULL,
  winner_rating_after INTEGER NOT NULL,
  loser_rating_before INTEGER NOT NULL,
  loser_rating_after INTEGER NOT NULL,
  rating_applied INTEGER NOT NULL DEFAULT 1 CHECK (rating_applied IN (0,1)),
  created_at INTEGER NOT NULL,
  CHECK (winner_id <> loser_id)
);
CREATE INDEX IF NOT EXISTS idx_pvp_duel_results_winner ON pvp_duel_results(winner_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pvp_duel_results_loser ON pvp_duel_results(loser_id,created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pvp_duel_results_pair_cooldown
  ON pvp_duel_results(winner_id,loser_id,created_at DESC);
