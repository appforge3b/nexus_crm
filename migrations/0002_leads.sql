-- Queryable projection of contacts and activities, so large workspaces can filter, sort, count and
-- bulk-update leads on the server instead of loading every record into the browser.
-- `records` stays the source of truth: these tables are derived from it on every write (server/lead-index.js)
-- and can be rebuilt at any time with POST /api/leads/reindex.

CREATE TABLE lead_index (
  rid INTEGER PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  linkedin TEXT NOT NULL DEFAULT '',
  company_id TEXT,
  company_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'prospect',
  lead_status TEXT NOT NULL DEFAULT 'new',
  owner_id TEXT,
  do_not_contact INTEGER NOT NULL DEFAULT 0,
  score INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT '',
  import_batch_id TEXT,
  created_at TEXT,
  touch_count INTEGER NOT NULL DEFAULT 0,
  last_touch_at TEXT,
  last_disposition TEXT,
  next_due_at TEXT,
  dirty INTEGER NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, contact_id)
);
CREATE INDEX lead_index_name ON lead_index (tenant_id, name COLLATE NOCASE);
CREATE INDEX lead_index_company ON lead_index (tenant_id, company_name COLLATE NOCASE);
CREATE INDEX lead_index_owner ON lead_index (tenant_id, owner_id);
CREATE INDEX lead_index_lead_status ON lead_index (tenant_id, lead_status);
CREATE INDEX lead_index_last_touch ON lead_index (tenant_id, last_touch_at);
CREATE INDEX lead_index_next_due ON lead_index (tenant_id, next_due_at);
CREATE INDEX lead_index_score ON lead_index (tenant_id, score);
CREATE INDEX lead_index_created ON lead_index (tenant_id, created_at);
CREATE INDEX lead_index_dirty ON lead_index (tenant_id) WHERE dirty = 1;

CREATE TABLE lead_tags (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  PRIMARY KEY (tenant_id, tag_id, contact_id)
) WITHOUT ROWID;
CREATE INDEX lead_tags_contact ON lead_tags (tenant_id, contact_id);

CREATE TABLE lead_lists (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  list_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  PRIMARY KEY (tenant_id, list_id, contact_id)
) WITHOUT ROWID;
CREATE INDEX lead_lists_contact ON lead_lists (tenant_id, contact_id);

CREATE TABLE lead_activity (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  activity_id TEXT NOT NULL,
  contact_id TEXT,
  deal_id TEXT,
  type TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'done',
  date TEXT,
  disposition TEXT,
  campaign_id TEXT,
  by_user TEXT,
  PRIMARY KEY (tenant_id, activity_id)
) WITHOUT ROWID;
CREATE INDEX lead_activity_contact ON lead_activity (tenant_id, contact_id, date);
CREATE INDEX lead_activity_campaign ON lead_activity (tenant_id, campaign_id, date);

-- Word-prefix search over the text columns. Its rowid is lead_index.rid; tenant scoping happens on lead_index.
CREATE VIRTUAL TABLE lead_fts USING fts5(name, company_name, email, title);
