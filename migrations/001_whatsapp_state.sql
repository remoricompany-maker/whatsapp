-- WhatsApp service state. This schema is owned by whatsapp-service and is
-- intentionally separate from the VICOBA backend schema_migrations table.
CREATE TABLE IF NOT EXISTS wa_auth_states (
  account_id TEXT PRIMARY KEY,
  payload_encrypted TEXT NOT NULL,
  version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS wa_auth_keys (
  account_id TEXT NOT NULL,
  key_type TEXT NOT NULL,
  key_id TEXT NOT NULL,
  value_encrypted TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, key_type, key_id)
);

CREATE TABLE IF NOT EXISTS wa_connection_state (
  account_id TEXT PRIMARY KEY,
  desired_state TEXT NOT NULL DEFAULT 'disconnected',
  status TEXT NOT NULL DEFAULT 'disconnected',
  connected_jid TEXT,
  connected_phone_encrypted TEXT,
  qr_encrypted TEXT,
  qr_expires_at TIMESTAMPTZ,
  last_connected_at TIMESTAMPTZ,
  last_disconnected_at TIMESTAMPTZ,
  last_error_code TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS wa_connection_lock (
  account_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  acquired_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS wa_message_jobs (
  id UUID PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  phone_e164 TEXT NOT NULL,
  kind TEXT NOT NULL,
  body_encrypted TEXT NOT NULL,
  metadata_encrypted TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_by TEXT,
  locked_at TIMESTAMPTZ,
  last_error_code TEXT,
  wa_message_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS wa_message_jobs_due_idx
  ON wa_message_jobs (status, next_attempt_at)
  WHERE status IN ('pending', 'failed');

CREATE TABLE IF NOT EXISTS wa_message_events (
  id UUID PRIMARY KEY,
  job_id UUID NOT NULL REFERENCES wa_message_jobs(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  details_encrypted TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS wa_message_events_job_idx ON wa_message_events (job_id, created_at DESC);

CREATE TABLE IF NOT EXISTS wa_admin_audit (
  id UUID PRIMARY KEY,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL DEFAULT 'whatsapp',
  resource_id TEXT,
  details_encrypted TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
