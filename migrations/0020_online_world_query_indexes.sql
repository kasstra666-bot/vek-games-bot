-- Keep shared-world presence and regional activity counts indexed as the world grows.
CREATE INDEX IF NOT EXISTS idx_players_updated_at
  ON players(updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_expedition_active_region
  ON expedition_runs(region_id,player_id)
  WHERE status='active';

