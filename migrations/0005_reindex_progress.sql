-- Where a rebuild of the lead tables has got to, so it is tracked by the server instead of by whichever browser
-- started it. An interrupted rebuild resumes from here, and the workspace is only marked indexed
-- (tenants.lead_index_ready) when the server itself reaches the end.

ALTER TABLE tenants ADD COLUMN lead_index_cursor TEXT;
