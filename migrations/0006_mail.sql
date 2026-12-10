-- Email sent by NEXUS itself: connected mailboxes, the messages a person approved, and the workspace's sending rules.

CREATE TABLE mailboxes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  token_enc TEXT,                      -- Google refresh token, encrypted with MAILBOX_KEY
  daily_cap INTEGER NOT NULL DEFAULT 40,
  ramp_start TEXT NOT NULL,            -- YYYY-MM-DD the mailbox started sending; the cap grows week by week from here
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'disconnected')),
  pause_reason TEXT,
  history_id TEXT,                     -- where reply polling has got to in this mailbox
  last_polled_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, email)
);
CREATE INDEX mailboxes_user ON mailboxes (tenant_id, user_id);

CREATE TABLE mail_messages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'sending', 'sent', 'failed', 'cancelled', 'dry_run')),
  approved_by TEXT NOT NULL REFERENCES users(id),
  approved_at TEXT NOT NULL,
  scheduled_for TEXT NOT NULL,
  claimed_at TEXT,                     -- when the sending job picked it up
  sent_at TEXT,
  gmail_id TEXT,
  gmail_thread_id TEXT,
  rfc_message_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  reply_at TEXT,
  bounced_at TEXT
);
-- One live email per lead per campaign step: approving twice cannot send twice.
CREATE UNIQUE INDEX mail_messages_step ON mail_messages (tenant_id, contact_id, campaign_id, step_index)
  WHERE status IN ('scheduled', 'sending', 'sent');
CREATE INDEX mail_messages_due ON mail_messages (status, scheduled_for);
CREATE INDEX mail_messages_mailbox ON mail_messages (mailbox_id, scheduled_for);
CREATE INDEX mail_messages_thread ON mail_messages (mailbox_id, gmail_thread_id);
CREATE INDEX mail_messages_person ON mail_messages (tenant_id, approved_by, status, scheduled_for);

CREATE TABLE mail_settings (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
