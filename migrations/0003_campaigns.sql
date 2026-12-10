-- Which leads are enrolled in which campaign, derived from each contact's `outreach` map
-- (see server/lead-index.js). Lets the server pick the next wave and filter leads by campaign.

CREATE TABLE lead_campaigns (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active',
  step INTEGER NOT NULL DEFAULT 0,
  next_due_at TEXT,
  PRIMARY KEY (tenant_id, campaign_id, contact_id)
) WITHOUT ROWID;
CREATE INDEX lead_campaigns_contact ON lead_campaigns (tenant_id, contact_id);
CREATE INDEX lead_campaigns_due ON lead_campaigns (tenant_id, campaign_id, state, next_due_at);
