-- The app resumes from structured state. Existing transcripts are not used for inference.
CREATE TABLE IF NOT EXISTS session_write_leases (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    owner TEXT NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS request_buckets (
    bucket TEXT PRIMARY KEY,
    used INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_request_expiry ON request_buckets(expires_at);

CREATE INDEX IF NOT EXISTS idx_sessions_created ON sessions(created_at);
CREATE TABLE IF NOT EXISTS funnel_stages (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    stage TEXT NOT NULL,
    PRIMARY KEY(session_id, stage)
);
CREATE TABLE IF NOT EXISTS blocked_counts (
    day TEXT PRIMARY KEY,
    total INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS operator_tickets (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','closed')),
    summary_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_operator_created ON operator_tickets(created_at);

-- Existing chats and receipts can predate the introduction of explicit funnel markers.
-- Backfill only stages supported by the structured session or a persisted receipt.
INSERT OR IGNORE INTO funnel_stages(session_id,stage)
SELECT id,'opened' FROM sessions;

INSERT OR IGNORE INTO funnel_stages(session_id,stage)
SELECT id,'engaged' FROM sessions WHERE
  json_extract(state_json,'$.resolvedAddress.status') IS NOT NULL
  OR json_extract(state_json,'$.selectedTariffId') IS NOT NULL
  OR json_extract(state_json,'$.needs.usersCount') IS NOT NULL;

INSERT OR IGNORE INTO funnel_stages(session_id,stage)
SELECT s.id,'application_submitted' FROM sessions s
JOIN applications a ON a.session_id=s.id;
INSERT OR IGNORE INTO funnel_stages(session_id,stage)
SELECT s.id,'coverage_requested' FROM sessions s
JOIN coverage_requests c ON c.session_id=s.id;

INSERT OR IGNORE INTO funnel_stages(session_id,stage)
SELECT session_id,'engaged' FROM funnel_stages
WHERE stage IN ('application_submitted','coverage_requested');
INSERT OR IGNORE INTO funnel_stages(session_id,stage)
SELECT session_id,'reached_form' FROM funnel_stages
WHERE stage IN ('application_submitted','coverage_requested');
INSERT OR IGNORE INTO funnel_stages(session_id,stage)
SELECT id,'reached_form' FROM sessions WHERE json_extract(state_json,'$.stage')='summary';
