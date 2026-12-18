CREATE TABLE IF NOT EXISTS wa_operational_events (
  id UUID PRIMARY KEY,
  account_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'connection_transition',
      'connection_restart',
      'inbound_duplicate',
      'inbound_processing_failure',
      'inbound_reply_accepted'
    )
  ),
  status TEXT,
  status_code INTEGER,
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS wa_operational_events_account_created_idx
  ON wa_operational_events (account_id, created_at DESC);
