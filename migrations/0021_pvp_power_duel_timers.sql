ALTER TABLE pvp_duels ADD COLUMN challenger_accepted INTEGER NOT NULL DEFAULT 1;
ALTER TABLE pvp_duels ADD COLUMN challenged_accepted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pvp_duels ADD COLUMN turn_started_at INTEGER;
UPDATE pvp_duels SET turn_started_at=updated_at WHERE status='active' AND turn_started_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_pvp_duels_turn_deadline ON pvp_duels(status,turn_started_at);
