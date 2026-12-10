-- Replies to campaign emails, kept so reps can read, sort and answer them inside NEXUS.
-- A row is written when the sending job sees a reply in one of our conversations. Its text is fetched in the same run
-- when the per-run budget allows, otherwise on a later run (body IS NULL until then; the Gmail snippet stands in).

CREATE TABLE mail_replies (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,              -- whose desk it lands on: the person whose mailbox received it
  contact_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  mail_message_id TEXT NOT NULL,       -- the email it answers
  gmail_id TEXT NOT NULL,
  gmail_thread_id TEXT NOT NULL,
  rfc_message_id TEXT,                 -- its Message-ID header, so an answer can say In-Reply-To
  from_email TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL DEFAULT '',
  body TEXT,                           -- plain text, quoted original trimmed, at most 20,000 characters
  received_at TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other'
    CHECK (category IN ('interested', 'question', 'not_now', 'not_interested', 'wrong_person', 'opt_out', 'other')),
  category_source TEXT NOT NULL DEFAULT 'auto' CHECK (category_source IN ('auto', 'rep')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'handled')),
  handled_by TEXT,
  handled_at TEXT,
  handled_how TEXT,                    -- answered, no_answer_needed, opt_out, not_interested, wrong_person, meeting
  follow_up_on TEXT,                   -- YYYY-MM-DD: a "not now" reply leaves the open list until this day
  answer_body TEXT,
  answer_status TEXT,                  -- sent or dry_run
  answer_gmail_id TEXT,
  UNIQUE (tenant_id, gmail_id)
);
-- The desk: open replies for one person, oldest first.
CREATE INDEX mail_replies_desk ON mail_replies (tenant_id, owner_id, status, received_at);
CREATE INDEX mail_replies_tenant ON mail_replies (tenant_id, status, received_at);
-- Bodies still to fetch.
CREATE INDEX mail_replies_pending ON mail_replies (mailbox_id, received_at) WHERE body IS NULL;
