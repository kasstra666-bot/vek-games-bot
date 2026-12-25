CREATE TABLE IF NOT EXISTS pvp_duel_actions (
  action_id TEXT PRIMARY KEY,
  duel_id TEXT NOT NULL REFERENCES pvp_duels(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  action_seq INTEGER NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(duel_id,action_seq)
);
CREATE INDEX IF NOT EXISTS idx_pvp_duel_actions_duel
  ON pvp_duel_actions(duel_id,action_seq);
