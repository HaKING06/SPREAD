-- SPREAD V14.0 Market Intelligence & Walk-Forward Backtesting Schema (Cloudflare D1)

CREATE TABLE IF NOT EXISTS price_snapshots (
  item_name TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  steam_realistic REAL,
  steam_ask REAL,
  csfloat_ask REAL,
  youpin_ask REAL,
  buff_ask REAL,
  st_sold_7d INTEGER DEFAULT 0,
  cf_sold_7d INTEGER DEFAULT 0,
  PRIMARY KEY (item_name, observed_at)
);

CREATE INDEX IF NOT EXISTS idx_price_snapshots_time ON price_snapshots (observed_at DESC);

CREATE TABLE IF NOT EXISTS recommendations (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  budget_usd REAL NOT NULL,
  profile_id TEXT NOT NULL,
  marketplace TEXT NOT NULL DEFAULT 'CSFLOAT',
  expected_profit_usd REAL NOT NULL,
  expected_roi_pct REAL NOT NULL,
  expected_days REAL NOT NULL,
  entry_cost_usd REAL NOT NULL,
  l1_json TEXT NOT NULL,
  l2_json TEXT NOT NULL,
  verified_status TEXT DEFAULT 'CROSS_CHECKED'
);

CREATE INDEX IF NOT EXISTS idx_recommendations_time ON recommendations (created_at DESC, profile_id);

CREATE TABLE IF NOT EXISTS provider_health (
  provider TEXT PRIMARY KEY,
  updated_at INTEGER NOT NULL,
  status INTEGER DEFAULT 0,
  ok_count INTEGER DEFAULT 0,
  err_count INTEGER DEFAULT 0,
  retry_at INTEGER DEFAULT 0,
  latency_ms INTEGER DEFAULT 0,
  last_note TEXT DEFAULT ''
);
