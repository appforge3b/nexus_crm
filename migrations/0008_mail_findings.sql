-- Which site findings a rep put into an approved email, as a JSON array of kinds (see js/findings.js), or NULL for none.
-- Kept so a later report can compare replies to personalised and generic emails.

ALTER TABLE mail_messages ADD COLUMN findings TEXT;
