-- Migration 029: what the apps report about themselves, so the administration can see a problem without asking.
-- client_logs: errors, conflicts and crashes the apps send (kept 30 days).
CREATE TABLE IF NOT EXISTS client_logs (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  level TEXT NOT NULL CHECK (level IN ('crash', 'error', 'warn', 'info')),
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  context JSONB,
  platform TEXT,
  app_version TEXT,
  device TEXT,
  happened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_client_logs_created ON client_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_client_logs_user ON client_logs (user_id, created_at DESC);

-- user_presence: when each person's app last reached the server, its version, and whether notifications are on.
-- A separate table: writing here must not change app_users (that would reload every phone's lists).
CREATE TABLE IF NOT EXISTS user_presence (
  user_id TEXT PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
  last_seen_at TIMESTAMPTZ,
  platform TEXT,
  app_version TEXT,
  device TEXT,
  notifications_enabled BOOLEAN,
  test_id TEXT,
  test_sent_at TIMESTAMPTZ,
  test_ack_at TIMESTAMPTZ
);

-- Like every table: closed to the database's public roles; only the server reaches it.
ALTER TABLE client_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_presence ENABLE ROW LEVEL SECURITY;
