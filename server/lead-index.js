/**
 * Keeps the lead_* tables (migrations/0002_leads.sql) in step with `records`.
 * Every statement reads from `records` for a given set of ids, so the same code serves normal writes,
 * bulk updates and a full rebuild. Callers add these statements to the D1 batch that wrote the records.
 */

import { TOUCH_TYPES } from '../js/lead-filter.js';

const IDS = '(SELECT value FROM json_each(?2))';

const TOUCH_SQL = TOUCH_TYPES.map((type) => `'${type}'`).join(', ');

const text = (path) => `COALESCE(json_extract(r.data, '$.${path}'), '')`;

const CONTACT_STATEMENTS = [
  `DELETE FROM lead_fts WHERE rowid IN (SELECT rid FROM lead_index WHERE tenant_id = ?1 AND contact_id IN ${IDS})`,
  `DELETE FROM lead_index WHERE tenant_id = ?1 AND contact_id IN ${IDS}
     AND NOT EXISTS (SELECT 1 FROM records r WHERE r.tenant_id = ?1 AND r.collection = 'contacts' AND r.id = lead_index.contact_id AND r.deleted = 0)`,
  `INSERT INTO lead_index (tenant_id, contact_id, name, email, phone, title, linkedin, company_id, company_name,
       status, lead_status, owner_id, do_not_contact, score, source, import_batch_id, created_at)
     SELECT r.tenant_id, r.id, ${text('name')}, lower(trim(${text('email')})), ${text('phone')}, ${text('title')}, ${text('linkedin')},
       json_extract(r.data, '$.companyId'), ${text('company')},
       COALESCE(json_extract(r.data, '$.status'), 'prospect'), COALESCE(json_extract(r.data, '$.leadStatus'), 'new'),
       json_extract(r.data, '$.ownerId'),
       CASE WHEN json_extract(r.data, '$.doNotContact') THEN 1 ELSE 0 END,
       CAST(COALESCE(json_extract(r.data, '$.score'), 0) AS INTEGER),
       ${text('source')}, json_extract(r.data, '$.importBatchId'), json_extract(r.data, '$.createdAt')
     FROM records r
     WHERE r.tenant_id = ?1 AND r.collection = 'contacts' AND r.deleted = 0 AND r.id IN ${IDS}
     ON CONFLICT (tenant_id, contact_id) DO UPDATE SET
       name = excluded.name, email = excluded.email, phone = excluded.phone, title = excluded.title, linkedin = excluded.linkedin,
       company_id = excluded.company_id, company_name = excluded.company_name, status = excluded.status,
       lead_status = excluded.lead_status, owner_id = excluded.owner_id, do_not_contact = excluded.do_not_contact,
       score = excluded.score, source = excluded.source, import_batch_id = excluded.import_batch_id, created_at = excluded.created_at`,
  `DELETE FROM lead_tags WHERE tenant_id = ?1 AND contact_id IN ${IDS}`,
  `INSERT OR IGNORE INTO lead_tags (tenant_id, tag_id, contact_id)
     SELECT r.tenant_id, t.value, r.id FROM records r, json_each(r.data, '$.tags') t
     WHERE r.tenant_id = ?1 AND r.collection = 'contacts' AND r.deleted = 0 AND r.id IN ${IDS} AND t.type = 'text'`,
  `DELETE FROM lead_lists WHERE tenant_id = ?1 AND contact_id IN ${IDS}`,
  `INSERT OR IGNORE INTO lead_lists (tenant_id, list_id, contact_id)
     SELECT r.tenant_id, t.value, r.id FROM records r, json_each(r.data, '$.listIds') t
     WHERE r.tenant_id = ?1 AND r.collection = 'contacts' AND r.deleted = 0 AND r.id IN ${IDS} AND t.type = 'text'`,
`DELETE FROM lead_campaigns WHERE tenant_id = ?1 AND contact_id IN ${IDS}`,
  `INSERT OR IGNORE INTO lead_campaigns (tenant_id, campaign_id, contact_id, state, step, next_due_at)
     SELECT r.tenant_id, o.key, r.id, COALESCE(json_extract(o.value, '$.state'), 'active'),
       CAST(COALESCE(json_extract(o.value, '$.step'), 0) AS INTEGER), json_extract(o.value, '$.nextDueAt')
     FROM records r, json_each(r.data, '$.outreach') o
     WHERE r.tenant_id = ?1 AND r.collection = 'contacts' AND r.deleted = 0 AND r.id IN ${IDS} AND o.type = 'object'`,
  `INSERT INTO lead_fts (rowid, tenant, name, company_name, email, title)
     SELECT rid, tenant_id, name, company_name, email, title FROM lead_index WHERE tenant_id = ?1 AND contact_id IN ${IDS}`,
];

const MARK_DIRTY = `UPDATE lead_index SET dirty = 1 WHERE tenant_id = ?1
  AND contact_id IN (SELECT contact_id FROM lead_activity WHERE tenant_id = ?1 AND activity_id IN ${IDS})`;

const ACTIVITY_STATEMENTS = [
  MARK_DIRTY, // the contact an activity used to belong to
  `DELETE FROM lead_activity WHERE tenant_id = ?1 AND activity_id IN ${IDS}`,
  `INSERT INTO lead_activity (tenant_id, activity_id, contact_id, deal_id, type, status, date, disposition, campaign_id, by_user)
     SELECT r.tenant_id, r.id, json_extract(r.data, '$.contactId'), json_extract(r.data, '$.dealId'),
       ${text('type')}, COALESCE(json_extract(r.data, '$.status'), 'done'), json_extract(r.data, '$.date'),
       json_extract(r.data, '$.disposition'), json_extract(r.data, '$.campaignId'),
       COALESCE(json_extract(r.data, '$.byUserId'), r.updated_by)
     FROM records r
     WHERE r.tenant_id = ?1 AND r.collection = 'activities' AND r.deleted = 0 AND r.id IN ${IDS}`,
  MARK_DIRTY, // the contact it belongs to now
];

const TOUCHES = `FROM lead_activity a INDEXED BY lead_activity_contact WHERE a.tenant_id = lead_index.tenant_id AND a.contact_id = lead_index.contact_id
  AND a.status = 'done' AND a.type IN (${TOUCH_SQL})`;

/** Recomputes the activity roll-ups for every lead flagged dirty (new leads start dirty). */
const RECOMPUTE = `UPDATE lead_index SET
    touch_count = (SELECT COUNT(*) ${TOUCHES}),
    last_touch_at = (SELECT MAX(a.date) ${TOUCHES}),
    last_disposition = (SELECT a.disposition ${TOUCHES} ORDER BY a.date DESC LIMIT 1),
    next_due_at = (SELECT MIN(a.date) FROM lead_activity a INDEXED BY lead_activity_contact WHERE a.tenant_id = lead_index.tenant_id
      AND a.contact_id = lead_index.contact_id AND a.status = 'planned'),
    dirty = 0
  WHERE tenant_id = ?1 AND dirty = 1`;

const ID_CHUNK = 5000;

function chunks(ids) {
  const out = [];
  for (let start = 0; start < ids.length; start += ID_CHUNK) out.push(ids.slice(start, start + ID_CHUNK));
  return out;
}

/** Statements that bring the lead tables up to date for the given contact and activity ids. */
export function indexStatements(db, tenantId, { contactIds = [], activityIds = [] } = {}) {
  const statements = [];
  for (const ids of chunks(contactIds)) {
    const param = JSON.stringify(ids);
    for (const sql of CONTACT_STATEMENTS) statements.push(db.prepare(sql).bind(tenantId, param));
  }
  for (const ids of chunks(activityIds)) {
    const param = JSON.stringify(ids);
    for (const sql of ACTIVITY_STATEMENTS) statements.push(db.prepare(sql).bind(tenantId, param));
  }
  if (statements.length) statements.push(db.prepare(RECOMPUTE).bind(tenantId));
  return statements;
}

/** Statements that empty a tenant's lead tables (used when the workspace is cleared). */
export function clearIndexStatements(db, tenantId) {
  return [
    'DELETE FROM lead_fts WHERE rowid IN (SELECT rid FROM lead_index WHERE tenant_id = ?1)',
    'DELETE FROM lead_index WHERE tenant_id = ?1',
    'DELETE FROM lead_tags WHERE tenant_id = ?1',
    'DELETE FROM lead_lists WHERE tenant_id = ?1',
    'DELETE FROM lead_activity WHERE tenant_id = ?1',
    'DELETE FROM lead_campaigns WHERE tenant_id = ?1',
  ].map((sql) => db.prepare(sql).bind(tenantId));
}

const REINDEX_PAGE = 2000;
const KINDS = ['contacts', 'activities'];

/**
 * Rebuilds the lead tables one page at a time. Call repeatedly with the returned `next` until it is null,
 * so no single request has to walk a whole large workspace.
 */
export async function reindexPage(db, tenantId, position = null) {
  const kind = KINDS.includes(position?.kind) ? position.kind : 'contacts';
  const after = typeof position?.after === 'string' ? position.after : '';
  const { results } = await db.prepare(`SELECT id FROM records WHERE tenant_id = ?1 AND collection = ?2 AND id > ?3 ORDER BY id LIMIT ?4`)
    .bind(tenantId, kind, after, REINDEX_PAGE).all();
  const ids = results.map((row) => row.id);
  if (ids.length) {
    await db.batch(indexStatements(db, tenantId, kind === 'contacts' ? { contactIds: ids } : { activityIds: ids }));
  }
  if (ids.length === REINDEX_PAGE) return { done: ids.length, next: { kind, after: ids[ids.length - 1] } };
  if (kind === 'contacts') return { done: ids.length, next: { kind: 'activities', after: '' } };
  return { done: ids.length, next: null };
}
