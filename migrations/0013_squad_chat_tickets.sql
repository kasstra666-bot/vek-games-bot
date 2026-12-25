CREATE TABLE IF NOT EXISTS squad_chat_tickets (
  ticket_hash TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players(telegram_id) ON DELETE CASCADE,
  squad_id INTEGER NOT NULL REFERENCES player_squads(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_squad_chat_tickets_expiry
  ON squad_chat_tickets(expires_at);
