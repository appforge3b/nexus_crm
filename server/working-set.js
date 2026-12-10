/**
 * Working-set sync for large workspaces.
 *
 * A browser cannot hold a hundred thousand untouched leads, and does not need to: they are searched and changed
 * on the server (server/leads.js). So above a size threshold, a pull sends every deal, activity, customer,
 * campaign and so on, but only the contacts and companies the team is actually working:
 *
 *   a contact is "working" when it is past the untouched stage (status or lead status changed), has any
 *   activity, is in any campaign, or is referenced by a deal or a customer;
 *   a company is working when a working contact, a deal or a customer belongs to it.
 *
 * Deltas keep that true as things change: a changed lead that is not working is sent as an eviction (drop your
 * copy if you have one), and a lead that becomes working because of another record (an activity or deal was
 * added for it) rides along with that record as a companion.
 */

export const LEAD_COLLECTIONS = ['contacts', 'companies'];
export const DEFAULT_THRESHOLD = 5000;

const ENGAGED = `(l.status != 'prospect' OR l.lead_status != 'new'
  OR EXISTS (SELECT 1 FROM lead_activity a INDEXED BY lead_activity_contact WHERE a.tenant_id = l.tenant_id AND a.contact_id = l.contact_id)
  OR EXISTS (SELECT 1 FROM lead_campaigns c INDEXED BY lead_campaigns_contact WHERE c.tenant_id = l.tenant_id AND c.contact_id = l.contact_id))`;

/** Contact ids referenced by deals (primary contact and stakeholders) and customers. These collections stay small. */
const REFERENCED = `SELECT json_extract(r.data, '$.contactId') AS id FROM records r
    WHERE r.tenant_id = ?1 AND r.collection IN ('deals', 'customers') AND r.deleted = 0
  UNION SELECT json_extract(s.value, '$.contactId') FROM records r, json_each(r.data, '$.stakeholders') s
    WHERE r.tenant_id = ?1 AND r.collection = 'deals' AND r.deleted = 0`;

const REFERENCED_COMPANIES = `SELECT json_extract(r.data, '$.companyId') AS id FROM records r
    WHERE r.tenant_id = ?1 AND r.collection IN ('deals', 'customers') AND r.deleted = 0`;

const WORKING_CTE = `WITH referenced AS (${REFERENCED}),
  wc AS (SELECT l.contact_id AS id FROM lead_index l WHERE l.tenant_id = ?1 AND ${ENGAGED} UNION SELECT id FROM referenced WHERE id IS NOT NULL),
  wco AS (SELECT l.company_id AS id FROM lead_index l WHERE l.tenant_id = ?1 AND l.company_id IS NOT NULL AND l.contact_id IN (SELECT id FROM wc)
    UNION ${REFERENCED_COMPANIES})`;

/** One page of a working-set snapshot, in primary-key order. Binds: tenant, collection, id, limit. */
export const SNAPSHOT_SQL = `${WORKING_CTE}
  SELECT collection, id, data, version, deleted, seq FROM records
  WHERE tenant_id = ?1 AND deleted = 0 AND (collection, id) > (?2, ?3)
    AND (collection NOT IN ('contacts', 'companies')
      OR (collection = 'contacts' AND id IN (SELECT id FROM wc))
      OR (collection = 'companies' AND id IN (SELECT id FROM wco)))
  ORDER BY collection, id LIMIT ?4`;

const IDS = '(SELECT value FROM json_each(?2))';

const WORKING_CONTACTS = `SELECT l.contact_id AS id FROM lead_index l WHERE l.tenant_id = ?1 AND l.contact_id IN ${IDS} AND ${ENGAGED}
  UNION SELECT id FROM (${REFERENCED}) WHERE id IN ${IDS}`;

const WORKING_COMPANIES = `SELECT DISTINCT l.company_id AS id FROM lead_index l INDEXED BY lead_index_company_id
    WHERE l.tenant_id = ?1 AND l.company_id IN ${IDS} AND (${ENGAGED} OR l.contact_id IN (${REFERENCED}))
  UNION SELECT id FROM (${REFERENCED_COMPANIES}) WHERE id IN ${IDS}`;

const FETCH = `SELECT collection, id, data, version, deleted, seq FROM records
  WHERE tenant_id = ?1 AND collection = ?3 AND deleted = 0 AND id IN ${IDS}`;

/** The same shape as repo.js's rowJson, plus the eviction marker. */
function rowJson(row, evicted = false) {
  const gone = evicted || row.deleted || row.data == null;
  return `{"collection":${JSON.stringify(row.collection)},"id":${JSON.stringify(row.id)},"version":${row.version},"deleted":${gone ? 'true' : 'false'}${evicted ? ',"evicted":true' : ''},"data":${gone ? 'null' : row.data}}`;
}

async function idSet(db, sql, tenantId, ids) {
  if (!ids.length) return new Set();
  const { results } = await db.prepare(sql).bind(tenantId, JSON.stringify(ids)).all();
  return new Set(results.map((row) => row.id));
}

async function fetchRows(db, tenantId, collection, ids) {
  if (!ids.length) return [];
  const { results } = await db.prepare(FETCH).bind(tenantId, JSON.stringify(ids), collection).all();
  return results;
}

function parse(row) {
  try {
    return JSON.parse(row.data);
  } catch {
    return null;
  }
}

/**
 * Turns one page of changed rows into what a working-set client should receive, as JSON strings.
 * Unchanged leads are only looked up when something on this page points at them.
 */
export async function scopeDelta(db, tenantId, rows) {
  const live = (collection) => rows.filter((row) => row.collection === collection && !row.deleted && row.data != null);
  const contacts = live('contacts');
  const companies = live('companies');
  const contactIds = new Set(rows.filter((row) => row.collection === 'contacts').map((row) => row.id));
  const companyIds = new Set(rows.filter((row) => row.collection === 'companies').map((row) => row.id));

  const workingContacts = await idSet(db, WORKING_CONTACTS, tenantId, contacts.map((row) => row.id));

  // Leads that other records on this page point at: they must be on the device for those records to make sense.
  const wantedContacts = new Set();
  const wantedCompanies = new Set();
  for (const row of rows) {
    if (row.deleted || row.data == null || !['activities', 'deals', 'customers'].includes(row.collection)) continue;
    const data = parse(row);
    if (!data) continue;
    if (data.contactId) wantedContacts.add(data.contactId);
    for (const entry of Array.isArray(data.stakeholders) ? data.stakeholders : []) if (entry?.contactId) wantedContacts.add(entry.contactId);
    if (data.companyId && row.collection !== 'activities') wantedCompanies.add(data.companyId);
  }
  const companions = await fetchRows(db, tenantId, 'contacts', [...wantedContacts].filter((id) => !contactIds.has(id)));

  for (const row of [...contacts.filter((item) => workingContacts.has(item.id)), ...companions]) {
    const companyId = parse(row)?.companyId;
    if (companyId) wantedCompanies.add(companyId);
  }
  const workingCompanies = await idSet(db, WORKING_COMPANIES, tenantId, companies.map((row) => row.id));
  for (const id of wantedCompanies) if (companyIds.has(id)) workingCompanies.add(id);
  const companionCompanies = await fetchRows(db, tenantId, 'companies', [...wantedCompanies].filter((id) => !companyIds.has(id)));

  const out = rows.map((row) => {
    if (row.deleted || !LEAD_COLLECTIONS.includes(row.collection)) return rowJson(row);
    const keep = row.collection === 'contacts' ? workingContacts.has(row.id) : workingCompanies.has(row.id);
    return rowJson(row, !keep);
  });
  for (const row of [...companions, ...companionCompanies]) out.push(rowJson(row));
  return out;
}

/** A lead and its company, for opening one lead that is not on the device. */
export async function leadRecords(db, tenantId, contactId) {
  const [contact] = await fetchRows(db, tenantId, 'contacts', [contactId]);
  if (!contact) return [];
  const companyId = parse(contact)?.companyId;
  const company = companyId ? await fetchRows(db, tenantId, 'companies', [companyId]) : [];
  return [contact, ...company];
}

const LOOKUP_CONTACTS = `SELECT DISTINCT l.contact_id AS id FROM lead_index l WHERE l.tenant_id = ?1
  AND (l.email IN (SELECT value FROM json_each(?2)) OR l.name COLLATE NOCASE IN (SELECT value FROM json_each(?3)))`;
const LOOKUP_COMPANIES = `SELECT DISTINCT l.company_id AS id FROM lead_index l WHERE l.tenant_id = ?1 AND l.company_id IS NOT NULL
  AND l.company_name COLLATE NOCASE IN (SELECT value FROM json_each(?2))`;

/**
 * The existing leads and companies an import should be matched against: contacts by email or name,
 * companies by name. Returned as full records so the import can merge into them.
 */
export async function lookupRecords(db, tenantId, { emails = [], names = [], companies = [] }) {
  const found = emails.length || names.length
    ? (await db.prepare(LOOKUP_CONTACTS).bind(tenantId, JSON.stringify(emails), JSON.stringify(names)).all()).results.map((row) => row.id)
    : [];
  const contactRows = await fetchRows(db, tenantId, 'contacts', found);
  const companyIds = new Set(contactRows.map((row) => parse(row)?.companyId).filter(Boolean));
  if (companies.length) {
    const { results } = await db.prepare(LOOKUP_COMPANIES).bind(tenantId, JSON.stringify(companies)).all();
    for (const row of results) companyIds.add(row.id);
  }
  const companyRows = await fetchRows(db, tenantId, 'companies', [...companyIds]);
  return [...contactRows, ...companyRows].map((row) => rowJson(row));
}

/**
 * Leads from one import that are exactly as the import left them: safe to remove when the import is undone.
 * "Not worked" is not enough. A lead that was since marked do-not-contact, given a note, an owner or a corrected
 * phone number has been changed (its version has moved past 1), and removing it would lose that for good.
 */
export const UNDO_CONTACTS = `SELECT l.contact_id AS id FROM lead_index l WHERE l.tenant_id = ?1 AND l.import_batch_id = ?2
  AND EXISTS (SELECT 1 FROM records r WHERE r.tenant_id = l.tenant_id AND r.collection = 'contacts' AND r.id = l.contact_id AND r.version = 1)
  AND NOT ${ENGAGED} AND l.contact_id NOT IN (SELECT id FROM (${REFERENCED}) WHERE id IS NOT NULL)`;

/** Companies that import created which are left with no people, deals or customers. */
export const UNDO_COMPANIES = `SELECT r.id FROM records r WHERE r.tenant_id = ?1 AND r.collection = 'companies' AND r.deleted = 0
  AND json_extract(r.data, '$.importBatchId') = ?2
  AND NOT EXISTS (SELECT 1 FROM lead_index l INDEXED BY lead_index_company_id WHERE l.tenant_id = r.tenant_id AND l.company_id = r.id)
  AND r.id NOT IN (SELECT id FROM (${REFERENCED_COMPANIES}) WHERE id IS NOT NULL)`;
