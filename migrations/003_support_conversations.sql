CREATE TABLE IF NOT EXISTS wa_support_conversations (
  account_id TEXT NOT NULL,
  sender_hash TEXT NOT NULL,
  encrypted_state TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, sender_hash)
);

CREATE INDEX IF NOT EXISTS wa_support_conversations_expiry_idx
  ON wa_support_conversations (expires_at);
