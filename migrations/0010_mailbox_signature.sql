-- Each mailbox's signature: plain text NEXUS adds under every email it sends from that mailbox, above the opt-out
-- line and postal address. Empty means no signature. Gmail does not add its own signature to emails sent through its
-- API, so without this an email from NEXUS has none.
ALTER TABLE mailboxes ADD COLUMN signature TEXT NOT NULL DEFAULT '';
