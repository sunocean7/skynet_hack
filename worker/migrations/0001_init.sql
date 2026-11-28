-- Initial schema for SkyNet Assistant on Cloudflare D1

CREATE TABLE IF NOT EXISTS zones (
  id TEXT PRIMARY KEY,
  region TEXT NOT NULL,
  municipal_area TEXT,
  property_type TEXT NOT NULL,
  catalog TEXT NOT NULL,
  connection_fee_json TEXT,
  district_metro_rc_affect INTEGER NOT NULL DEFAULT 0,
  raw_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS addresses (
  id TEXT PRIMARY KEY,
  region TEXT NOT NULL,
  locality TEXT NOT NULL,
  municipal_area TEXT,
  street TEXT NOT NULL,
  house TEXT NOT NULL,
  building TEXT,
  property_type TEXT NOT NULL,
  technology TEXT,
  coverage_status TEXT NOT NULL,
  promo_eligibility TEXT NOT NULL,
  zone_id TEXT,
  normalized_key TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_addresses_norm ON addresses(normalized_key);

CREATE TABLE IF NOT EXISTS tariffs (
  id TEXT PRIMARY KEY,
  zone_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  download_mbps INTEGER NOT NULL,
  technology TEXT,
  pay_30_rub INTEGER,
  pay_90_rub INTEGER,
  pay_180_rub INTEGER,
  pay_365_rub INTEGER,
  advertised_from_monthly_rub INTEGER,
  promo_monthly_rub INTEGER,
  promo_topup_rub INTEGER,
  promo_connect_by TEXT,
  promo_duration_months INTEGER,
  after_promo_tariff_id TEXT,
  after_promo_price_rub INTEGER,
  new_subscriber_required INTEGER,
  promo_code_required INTEGER,
  tv INTEGER,
  ivi INTEGER,
  external_ip INTEGER,
  availability_check TEXT NOT NULL,
  notes TEXT,
  raw_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tariffs_zone ON tariffs(zone_id);

CREATE TABLE IF NOT EXISTS routers (
  id TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  hardware_revision TEXT,
  wan_port_mbps INTEGER,
  max_lan_port_mbps INTEGER,
  wifi_standard TEXT,
  measured_routing_mbps INTEGER,
  measured_wifi_mbps INTEGER,
  offer_type TEXT,
  offer_price_rub INTEGER,
  offer_rent_rub INTEGER,
  requires_ont_for_pon INTEGER NOT NULL DEFAULT 1,
  device_role TEXT NOT NULL DEFAULT 'router',
  source TEXT NOT NULL,
  snapshot_date TEXT NOT NULL,
  raw_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rag_chunks (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  snapshot_date TEXT NOT NULL,
  text TEXT NOT NULL,
  data_json TEXT,
  source_path TEXT NOT NULL,
  headings_json TEXT NOT NULL,
  line_start INTEGER NOT NULL,
  line_end INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rag_chunks_source ON rag_chunks(source_path);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  session_token_hash TEXT NOT NULL,
  state_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  meta_json TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_session_created ON messages(session_id, created_at);

CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  session_id TEXT,
  address_id TEXT,
  address_text TEXT NOT NULL,
  tariff_id TEXT NOT NULL,
  period_days INTEGER,
  total_payment_rub INTEGER,
  router_model TEXT,
  selected_equipment_json TEXT,
  snapshot_json TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  comment TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS coverage_requests (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  session_id TEXT,
  address_id TEXT,
  address_text TEXT NOT NULL,
  reason TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  comment TEXT,
  snapshot_json TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS analytics_events (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  event_type TEXT NOT NULL,
  stage TEXT,
  payload_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_analytics_event_type ON analytics_events(event_type);
