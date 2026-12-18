CREATE TABLE IF NOT EXISTS wa_inbound_message_dedup (
  account_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processing', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, message_id)
);

CREATE INDEX IF NOT EXISTS wa_inbound_message_dedup_updated_idx
  ON wa_inbound_message_dedup (account_id, updated_at);
