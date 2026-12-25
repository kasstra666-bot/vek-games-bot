CREATE TABLE IF NOT EXISTS player_market_listings (
  id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  remaining_quantity INTEGER NOT NULL CHECK (remaining_quantity BETWEEN 0 AND 99),
  unit_price INTEGER NOT NULL CHECK (unit_price BETWEEN 1 AND 100000),
  status TEXT NOT NULL CHECK (status IN ('active', 'sold', 'cancelled')),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_player_market_active
  ON player_market_listings(status, created_at DESC, item_id);

CREATE INDEX IF NOT EXISTS idx_player_market_seller
  ON player_market_listings(seller_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS market_transactions (
  action_id TEXT PRIMARY KEY,
  listing_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  unit_price INTEGER NOT NULL CHECK (unit_price BETWEEN 1 AND 100000),
  total_price INTEGER NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_market_transactions_buyer_time
  ON market_transactions(buyer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_market_transactions_seller_time
  ON market_transactions(seller_id, created_at DESC);
