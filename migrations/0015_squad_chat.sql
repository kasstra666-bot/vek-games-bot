CREATE TABLE IF NOT EXISTS squad_chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  squad_id INTEGER NOT NULL REFERENCES player_squads(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  message TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 500),
  action_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_squad_chat_messages_history
  ON squad_chat_messages(squad_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_squad_chat_messages_rate
  ON squad_chat_messages(squad_id, player_id, created_at DESC);
