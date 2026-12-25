ALTER TABLE squad_expeditions
  ADD COLUMN stage_type TEXT NOT NULL DEFAULT 'combat'
  CHECK (stage_type IN ('combat','event','intermission'));

ALTER TABLE squad_expeditions
  ADD COLUMN event_json TEXT;
