ALTER TABLE expedition_runs ADD COLUMN combat_json TEXT;
ALTER TABLE expedition_runs ADD COLUMN action_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE expedition_runs ADD COLUMN last_action_id TEXT;
