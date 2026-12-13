-- Two things the sender needs before production sending goes live.

-- Whether sending was live when a person approved the email (1) or not (0). In production an email approved while
-- sending was not live is never really sent later: it ends as a test send. Production has never been live, so every
-- row from before this column existed was approved in test mode and gets 0.
ALTER TABLE mail_messages ADD COLUMN approved_live INTEGER NOT NULL DEFAULT 0;

-- When the mailbox first really sent a campaign email. The warm-up (10, 20, 30, 40 a day) counts weeks from this day.
-- NULL means it has never really sent, so it is in its first week. Test sends do not count.
ALTER TABLE mailboxes ADD COLUMN first_sent_at TEXT;
UPDATE mailboxes SET first_sent_at = (SELECT MIN(m.sent_at) FROM mail_messages m WHERE m.mailbox_id = mailboxes.id AND m.status = 'sent');
