-- The lead search table now carries the workspace (tenant) of each lead, and every search asks for that workspace
-- inside the search itself. Before, the search matched across every workspace in the database and only then kept
-- this workspace's leads, so a 200-lead workspace searching a common word read the matches of all the others too
-- (Cloudflare counts each of them as a row read). Rebuilt from lead_index: one row per lead.
DROP TABLE lead_fts;
CREATE VIRTUAL TABLE lead_fts USING fts5(tenant, name, company_name, email, title);
INSERT INTO lead_fts (rowid, tenant, name, company_name, email, title)
  SELECT rid, tenant_id, name, company_name, email, title FROM lead_index;
