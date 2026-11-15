-- Working-set sync: large workspaces send each browser only the leads the team is working
-- (see server/working-set.js). That needs a trustworthy lead index, so each tenant records when its index
-- is complete. Tenants created from now on are indexed as they go; older ones become ready when
-- POST /api/leads/reindex finishes.

ALTER TABLE tenants ADD COLUMN lead_index_ready INTEGER NOT NULL DEFAULT 0;

CREATE INDEX lead_index_company_id ON lead_index (tenant_id, company_id);
CREATE INDEX lead_index_email ON lead_index (tenant_id, email);
CREATE INDEX lead_index_batch ON lead_index (tenant_id, import_batch_id);
