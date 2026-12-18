import { HttpError, json, rawJson, readJson } from './http.js';
import { tenantRepo } from './repo.js';
import { indexStatements, reindexPage } from './lead-index.js';
import { UNDO_COMPANIES, UNDO_CONTACTS, leadRecords, lookupRecords } from './working-set.js';
import { LEAD_STATUSES, normalizeLeadFilter } from '../js/lead-filter.js';

const MAX_LIMIT = 200;
const MAX_BULK = 50_000;
const MAX_LOOKUP = 2000;
const recordJson = (row) => `{"collection":${JSON.stringify(row.collection)},"id":${JSON.stringify(row.id)},"version":${row.version},"deleted":false,"data":${row.data}}`;
const BULK_CHUNK = 5000;

const SORTS = {
  name: 'l.name COLLATE NOCASE',
  company: 'l.company_name COLLATE NOCASE',
  created: 'l.created_at',
  lastTouch: 'l.last_touch_at',
  nextDue: 'l.next_due_at',
  score: 'l.score',
  touches: 'l.touch_count',
};

// Columns that can be empty: leads without a value are listed last whichever way the list is sorted.
const NULLABLE_SORTS = new Set(['created', 'lastTouch', 'nextDue']);

/**
 * ORDER BY for the leads list. The "empty values last" term is only added for columns that can be empty: putting it
 * in front of name or company stops the database using the index on that column, so every page of the default
 * view would read and sort the whole workspace.
 */
export function leadOrder(sortKey, direction) {
  const key = SORTS[sortKey] ? sortKey : 'name';
  const dir = direction === 'desc' ? 'DESC' : 'ASC';
  return `${NULLABLE_SORTS.has(key) ? `${SORTS[key]} IS NULL, ` : ''}${SORTS[key]} ${dir}, l.contact_id`;
}

const inJson = '(SELECT value FROM json_each(?))';
const tagged = (table, column) => `EXISTS (SELECT 1 FROM ${table} t WHERE t.tenant_id = l.tenant_id AND t.contact_id = l.contact_id AND t.${column}`;

/** Turns a search box entry into an FTS5 query where every word must match as a prefix. */
export function ftsQuery(text) {
  const words = String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return words.slice(0, 8).map((word) => `"${word}"*`).join(' ');
}

/**
 * The same query limited to one workspace inside the search table (its `tenant` column), so the search reads only
 * this workspace's matches. Cloudflare counts every match the search returns as a row read, and the table holds the
 * leads of every workspace in the database. The words are only looked for in the text columns.
 */
export function workspaceFtsQuery(tenantId, text) {
  const words = ftsQuery(text);
  if (!words) return '';
  return `tenant:"${String(tenantId).replace(/"/g, '')}" AND {name company_name email title}: (${words})`;
}

/**
 * WHERE clause for a lead filter (see js/lead-filter.js). Always scoped to one tenant; values are only ever bound,
 * never interpolated. Lists go in as one JSON parameter each, which keeps the statement under D1's parameter limit.
 */
export function leadWhere(tenantId, rawFilter, { userId = null } = {}) {
  const filter = normalizeLeadFilter(rawFilter);
  const where = ['l.tenant_id = ?'];
  const params = [tenantId];
  const add = (sql, ...values) => {
    where.push(sql);
    params.push(...values);
  };
  const list = (values) => JSON.stringify(values);

  const match = workspaceFtsQuery(tenantId, filter.q);
  if (match) add('l.rid IN (SELECT rowid FROM lead_fts WHERE lead_fts MATCH ?)', match);
  for (const tag of filter.tagsAll) add(`${tagged('lead_tags', 'tag_id')} = ?)`, tag);
  if (filter.tagsAny.length) add(`${tagged('lead_tags', 'tag_id')} IN ${inJson})`, list(filter.tagsAny));
  if (filter.tagsNone.length) add(`NOT ${tagged('lead_tags', 'tag_id')} IN ${inJson})`, list(filter.tagsNone));
  if (filter.lists.length) add(`${tagged('lead_lists', 'list_id')} IN ${inJson})`, list(filter.lists));

  if (filter.owners.length) {
    const ids = filter.owners.filter((id) => id !== 'none').map((id) => (id === 'me' ? userId : id)).filter(Boolean);
    const parts = [];
    if (ids.length) parts.push(`l.owner_id IN ${inJson}`);
    if (filter.owners.includes('none')) parts.push('l.owner_id IS NULL');
    if (parts.length) add(`(${parts.join(' OR ')})`, ...(ids.length ? [list(ids)] : []));
  }
  if (filter.leadStatus.length) add(`l.lead_status IN ${inJson}`, list(filter.leadStatus));
  if (filter.status.length) add(`l.status IN ${inJson}`, list(filter.status));
  if (filter.has.includes('email')) where.push("l.email != ''");
  if (filter.has.includes('phone')) where.push("l.phone != ''");
  if (filter.has.includes('linkedin')) where.push("l.linkedin != ''");
  if (filter.touched === 'never') where.push('l.touch_count = 0');
  if (filter.touched === 'yes') where.push('l.touch_count > 0');
  if (filter.lastTouchBefore) add('l.last_touch_at < ?', filter.lastTouchBefore);
  if (filter.lastTouchAfter) add('l.last_touch_at >= ?', filter.lastTouchAfter);
  if (filter.dnc === 'exclude') where.push('l.do_not_contact = 0');
  if (filter.dnc === 'only') where.push('l.do_not_contact = 1');
  if (filter.source) add('l.source = ?', filter.source);
  if (filter.importBatch) add('l.import_batch_id = ?', filter.importBatch);
  if (filter.scoreMin != null) add('l.score >= ?', filter.scoreMin);
  const enrolled = 'EXISTS (SELECT 1 FROM lead_campaigns c WHERE c.tenant_id = l.tenant_id AND c.contact_id = l.contact_id AND c.campaign_id = ?';
  if (filter.campaign) add(`${enrolled})`, filter.campaign);
  if (filter.campaign && filter.campaignState) add(`${enrolled} AND c.state = ?)`, filter.campaign, filter.campaignState);
  if (filter.notCampaign) add(`NOT ${enrolled})`, filter.notCampaign);
  return { sql: where.join(' AND '), params };
}

function readFilter(url) {
  const raw = url.searchParams.get('f');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'bad_filter', 'That filter could not be read');
  }
}

function leadRow(row) {
  return {
    id: row.contact_id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    title: row.title,
    linkedin: row.linkedin,
    companyId: row.company_id,
    company: row.company_name,
    status: row.status,
    leadStatus: row.lead_status,
    ownerId: row.owner_id,
    doNotContact: Boolean(row.do_not_contact),
    score: row.score,
    source: row.source,
    createdAt: row.created_at,
    touchCount: row.touch_count,
    lastTouchAt: row.last_touch_at,
    lastDisposition: row.last_disposition,
    nextDueAt: row.next_due_at,
    tags: row.tags ? JSON.parse(row.tags) : [],
    lists: row.lists ? JSON.parse(row.lists) : [],
  };
}

/**
 * GET /api/leads?f=<filter JSON>&sort=name&dir=asc&offset=0&limit=100. `count=0` (asked by "Load more", which already
 * knows the total) leaves out the count, which reads every matching lead; `total` is then null.
 */
export async function searchLeads(ctx) {
  const { url, db, auth } = ctx;
  const where = leadWhere(auth.tenantId, readFilter(url), { userId: auth.user.id });
  const order = leadOrder(url.searchParams.get('sort'), url.searchParams.get('dir'));
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 100, 1), MAX_LIMIT);
  const offset = Math.max(Number(url.searchParams.get('offset')) || 0, 0);
  const counted = url.searchParams.get('count') !== '0';
  const [rows, count, indexState] = await db.batch([
    db.prepare(`SELECT l.*,
        (SELECT json_group_array(t.tag_id) FROM lead_tags t WHERE t.tenant_id = l.tenant_id AND t.contact_id = l.contact_id) AS tags,
        (SELECT json_group_array(t.list_id) FROM lead_lists t WHERE t.tenant_id = l.tenant_id AND t.contact_id = l.contact_id) AS lists
      FROM lead_index l WHERE ${where.sql}
      ORDER BY ${order} LIMIT ? OFFSET ?`).bind(...where.params, limit, offset),
    counted ? db.prepare(`SELECT COUNT(*) AS n FROM lead_index l WHERE ${where.sql}`).bind(...where.params) : db.prepare('SELECT NULL AS n'),
    // A workspace that predates the lead tables, or whose rebuild was interrupted, is not marked as indexed.
    // Until it is, what this search returns may be only part of the workspace, so the caller is told to finish it.
    db.prepare(`SELECT t.lead_index_ready AS ready,
        EXISTS (SELECT 1 FROM records r WHERE r.tenant_id = t.id AND r.collection = 'contacts' AND r.deleted = 0) AS has_contacts,
        EXISTS (SELECT 1 FROM lead_index l WHERE l.tenant_id = t.id) AS has_index
      FROM tenants t WHERE t.id = ?1`).bind(auth.tenantId),
  ]);
  const total = count.results[0].n;
  const state = indexState.results[0];
  // Also rebuild when contacts exist but nothing is indexed at all: records loaded straight into the database.
  const needsIndex = Boolean(state?.has_contacts && (!state.ready || !state.has_index));
  const page = rows.results.map(leadRow);
  if (url.searchParams.get('extras') === '1' && page.length) await addExtras(db, auth.tenantId, page);
  return json({ rows: page, total, offset, limit, needsIndex });
}

/**
 * For the rows on one page only (the grid's extra columns): the contact's imported `fields`, its company's website
 * and industry, and the campaign it is working through (active first, then paused; the soonest due). One batched read,
 * with the ids passed as single JSON parameters so a page never comes near D1's parameter limit.
 */
async function addExtras(db, tenantId, page) {
  const contactIds = JSON.stringify(page.map((row) => row.id));
  const companyIds = JSON.stringify([...new Set(page.map((row) => row.companyId).filter(Boolean))]);
  const [contacts, companies, campaigns] = await db.batch([
    db.prepare(`SELECT id, json_extract(data, '$.fields') AS fields FROM records
      WHERE tenant_id = ?1 AND collection = 'contacts' AND deleted = 0 AND id IN (SELECT value FROM json_each(?2))`).bind(tenantId, contactIds),
    db.prepare(`SELECT id, json_extract(data, '$.website') AS website, json_extract(data, '$.industry') AS industry FROM records
      WHERE tenant_id = ?1 AND collection = 'companies' AND deleted = 0 AND id IN (SELECT value FROM json_each(?2))`).bind(tenantId, companyIds),
    db.prepare(`SELECT c.contact_id, c.campaign_id, c.state, c.step, c.next_due_at,
        json_extract(r.data, '$.name') AS name, json_array_length(json_extract(r.data, '$.steps')) AS steps
      FROM lead_campaigns c
      LEFT JOIN records r ON r.tenant_id = c.tenant_id AND r.collection = 'campaigns' AND r.id = c.campaign_id AND r.deleted = 0
      WHERE c.tenant_id = ?1 AND c.contact_id IN (SELECT value FROM json_each(?2)) AND c.state IN ('active', 'paused')
      ORDER BY c.contact_id, c.state = 'paused', c.next_due_at IS NULL, c.next_due_at`).bind(tenantId, contactIds),
  ]);
  const parse = (value) => {
    try {
      const parsed = JSON.parse(value || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };
  const fields = new Map(contacts.results.map((row) => [row.id, parse(row.fields)]));
  const company = new Map(companies.results.map((row) => [row.id, row]));
  const campaign = new Map();
  for (const row of campaigns.results) {
    if (campaign.has(row.contact_id)) continue;
    campaign.set(row.contact_id, { id: row.campaign_id, name: row.name || '', step: row.step, steps: row.steps || null, state: row.state, nextDueAt: row.next_due_at });
  }
  for (const row of page) {
    row.fields = fields.get(row.id) || {};
    row.website = company.get(row.companyId)?.website || '';
    row.industry = company.get(row.companyId)?.industry || '';
    row.campaign = campaign.get(row.id) || null;
  }
}

/** GET /api/leads/facets?f=<filter JSON>: how the matching leads break down, for the filter rail. */
export async function leadFacets(ctx) {
  const { url, db, auth } = ctx;
  const where = leadWhere(auth.tenantId, readFilter(url), { userId: auth.user.id });
  const joined = (table, column) => db.prepare(`SELECT t.${column} AS k, COUNT(*) AS n FROM ${table} t
    JOIN lead_index l ON l.tenant_id = t.tenant_id AND l.contact_id = t.contact_id WHERE ${where.sql} GROUP BY t.${column}`).bind(...where.params);
  // One pass over the matching leads gives the totals and the owner and status breakdowns (grouped by all three, a
  // few dozen groups at most), instead of a pass for each: the database is billed for every row each pass reads.
  const [groups, tags, lists] = await db.batch([
    db.prepare(`SELECT l.owner_id AS owner, l.lead_status AS lead_status, l.status AS status, COUNT(*) AS total,
      COALESCE(SUM(l.touch_count = 0), 0) AS never, COALESCE(SUM(l.do_not_contact), 0) AS dnc,
      COALESCE(SUM(l.email != ''), 0) AS email, COALESCE(SUM(l.phone != ''), 0) AS phone, COALESCE(SUM(l.linkedin != ''), 0) AS linkedin
      FROM lead_index l WHERE ${where.sql} GROUP BY l.owner_id, l.lead_status, l.status`).bind(...where.params),
    joined('lead_tags', 'tag_id'),
    joined('lead_lists', 'list_id'),
  ]);
  const counts = (result, blank = null) => Object.fromEntries(result.results.map((row) => [row.k ?? blank, row.n]));
  const t = { total: 0, never: 0, dnc: 0, email: 0, phone: 0, linkedin: 0 };
  const owners = {};
  const leadStatus = {};
  const status = {};
  const add = (into, key, n) => { into[key] = (into[key] || 0) + n; };
  for (const row of groups.results) {
    for (const field of Object.keys(t)) t[field] += row[field];
    add(owners, row.owner ?? 'none', row.total);
    add(leadStatus, row.lead_status, row.total);
    add(status, row.status, row.total);
  }
  return json({
    total: t.total,
    neverTouched: t.never,
    doNotContact: t.dnc,
    has: { email: t.email, phone: t.phone, linkedin: t.linkedin },
    owners,
    leadStatus,
    status,
    tags: counts(tags),
    lists: counts(lists),
  });
}

const DATA_SET = (expression) => `json_set(${expression}, '$.updatedAt', ?2)`;
const addTo = (path) => `CASE
  WHEN EXISTS (SELECT 1 FROM json_each(data, '${path}') WHERE value = ?5) THEN data
  WHEN json_type(data, '${path}') = 'array' THEN json_insert(data, '${path}[#]', ?5)
  ELSE json_set(data, '${path}', json_array(?5)) END`;
const removeFrom = (path) => `CASE WHEN json_type(data, '${path}') = 'array'
  THEN json_set(data, '${path}', json((SELECT json_group_array(value) FROM json_each(data, '${path}') WHERE value != ?5)))
  ELSE data END`;

/** Each bulk action is one JSON edit applied to the stored contact; ?5 is the action's value. */
const ACTIONS = {
  assign: { sql: "json_set(data, '$.ownerId', ?5)" },
  addTag: { sql: addTo('$.tags'), needs: 'tags' },
  removeTag: { sql: removeFrom('$.tags') },
  addList: { sql: addTo('$.listIds') },
  removeList: { sql: removeFrom('$.listIds') },
  setLeadStatus: { sql: "json_set(data, '$.leadStatus', ?5)" },
  // Marking do-not-contact also stops the lead in every campaign it is active or paused in, as doing it one lead
  // at a time does (doNotContactPatch in js/campaigns.js). Lifting it leaves campaign entries as they are.
  setDoNotContact: {
    sql: `CASE WHEN ?5 = 'true' AND json_type(data, '$.outreach') = 'object'
      THEN json_set(json_set(data, '$.doNotContact', json('true')), '$.outreach', json((
        SELECT json_group_object(e.key, json(CASE WHEN json_extract(e.value, '$.state') IN ('active', 'paused')
          THEN json_set(e.value, '$.state', 'stopped', '$.nextDueAt', json('null'), '$.stoppedReason', 'do_not_contact')
          ELSE e.value END))
        FROM json_each(data, '$.outreach') e)))
      ELSE json_set(data, '$.doNotContact', json(?5)) END`,
  },
  // ?5 is the campaign id and ?6 the starting state. Leads already in the campaign, or marked do-not-contact, are left alone.
  enroll: {
    sql: "json_set(CASE WHEN json_type(data, '$.outreach') = 'object' THEN data ELSE json_set(data, '$.outreach', json('{}')) END, '$.outreach.' || json_quote(?5), json(?6))",
    where: "AND json_extract(data, '$.outreach.' || json_quote(?5)) IS NULL AND NOT COALESCE(json_extract(data, '$.doNotContact'), 0)",
    extra: true,
  },
};

async function bulkTargets(ctx, body) {
  if (Array.isArray(body.ids)) {
    const ids = [...new Set(body.ids.filter((id) => typeof id === 'string' && id))];
    if (ids.length > MAX_BULK) throw new HttpError(413, 'too_many', `Change at most ${MAX_BULK} leads at a time`);
    return ids;
  }
  if (!body.filter || typeof body.filter !== 'object') throw new HttpError(400, 'bad_target', 'Say which leads to change: ids or a filter');
  const where = leadWhere(ctx.auth.tenantId, body.filter, { userId: ctx.auth.user.id });
  // `limit` takes the best-scored matches first, which is how a campaign releases its next wave.
  const limit = Number.isInteger(body.limit) && body.limit > 0 ? Math.min(body.limit, MAX_BULK) : null;
  const { results } = await ctx.db.prepare(`SELECT l.contact_id FROM lead_index l WHERE ${where.sql} ORDER BY l.score DESC, l.name COLLATE NOCASE, l.contact_id LIMIT ?`)
    .bind(...where.params, limit ?? MAX_BULK + 1).all();
  if (!limit && results.length > MAX_BULK) throw new HttpError(413, 'too_many', `That matches more than ${MAX_BULK} leads. Narrow the filter first.`);
  return results.map((row) => row.contact_id);
}

async function bulkValues(ctx, body) {
  const repo = tenantRepo(ctx.db, ctx.auth.tenantId);
  const { action } = body;
  if (!ACTIONS[action]) throw new HttpError(400, 'bad_action', 'Unknown bulk action');
  if (action === 'assign') {
    const wanted = Array.isArray(body.ownerIds) ? body.ownerIds : [body.ownerId ?? null];
    const members = new Set((await repo.members()).map((member) => member.userId));
    for (const id of wanted) {
      if (id !== null && !members.has(id)) throw new HttpError(400, 'bad_owner', 'Leads can only be assigned to people in this workspace');
    }
    if (!wanted.length) throw new HttpError(400, 'bad_owner', 'Choose who to assign to');
    return wanted;
  }
  if (action === 'setLeadStatus') {
    if (!LEAD_STATUSES.includes(body.value)) throw new HttpError(400, 'bad_status', 'Unknown lead status');
    return [body.value];
  }
  if (action === 'setDoNotContact') return [body.value ? 'true' : 'false'];
  if (action === 'enroll') {
    const campaign = await ctx.db.prepare("SELECT 1 FROM records WHERE tenant_id = ?1 AND collection = 'campaigns' AND id = ?2 AND deleted = 0")
      .bind(ctx.auth.tenantId, String(body.value ?? '')).first();
    if (!campaign) throw new HttpError(400, 'bad_value', 'That campaign no longer exists');
    const entry = body.entry && typeof body.entry === 'object' && !Array.isArray(body.entry) ? body.entry : null;
    if (!entry || !['active', 'paused'].includes(entry.state) || !Number.isInteger(entry.step)) throw new HttpError(400, 'bad_value', 'Enrolment details are missing');
    return [body.value];
  }
  const value = typeof body.value === 'string' ? body.value.trim() : '';
  if (!value || value.length > 100) throw new HttpError(400, 'bad_value', 'Choose a tag or list');
  if (ACTIONS[action].needs === 'tags') {
    const tag = await ctx.db.prepare("SELECT 1 FROM records WHERE tenant_id = ?1 AND collection = 'tags' AND id = ?2 AND deleted = 0")
      .bind(ctx.auth.tenantId, value).first();
    if (!tag) throw new HttpError(400, 'bad_value', 'That tag no longer exists');
  }
  return [value];
}

const CASCADES = {
  // ?5 is the tag id, the company's new name, or unused.
  tagRemoved: {
    ids: 'SELECT contact_id AS id FROM lead_tags WHERE tenant_id = ?1 AND tag_id = ?2',
    sql: removeFrom('$.tags'),
    value: (body) => String(body.tagId ?? ''),
    key: (body) => String(body.tagId ?? ''),
  },
  companyRenamed: {
    ids: 'SELECT contact_id AS id FROM lead_index WHERE tenant_id = ?1 AND company_id = ?2',
    sql: "json_set(data, '$.company', ?5)",
    value: (body) => String(body.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 200),
    key: (body) => String(body.companyId ?? ''),
  },
  companyRemoved: {
    ids: 'SELECT contact_id AS id FROM lead_index WHERE tenant_id = ?1 AND company_id = ?2',
    sql: "json_set(data, '$.company', ?5, '$.companyId', json('null'))",
    value: () => '',
    key: (body) => String(body.companyId ?? ''),
  },
};

/**
 * POST /api/leads/cascade { kind, tagId | companyId, name }
 * Carries a change to a tag or a company through to every lead it touches. In a large workspace the browser only
 * holds the leads being worked, so it cannot do this itself: without it, renaming a company or deleting a tag would
 * leave the leads that are not on the device with the old company name or a tag that no longer exists.
 */
export async function cascadeLeads(ctx) {
  const { db, auth, now } = ctx;
  const body = await readJson(ctx.request);
  const cascade = CASCADES[body.kind];
  if (!cascade) throw new HttpError(400, 'bad_kind', 'Unknown change');
  const key = cascade.key(body);
  const value = cascade.value(body);
  if (!key || key.length > 100 || (body.kind === 'companyRenamed' && !value)) throw new HttpError(400, 'bad_value', 'Say what changed');

  const ids = (await db.prepare(cascade.ids).bind(auth.tenantId, key).all()).results.map((row) => row.id);
  const update = `UPDATE records SET data = ${DATA_SET(cascade.sql)}, version = version + 1,
    seq = (SELECT seq FROM tenants WHERE id = ?1), updated_at = ?2, updated_by = ?3
    WHERE tenant_id = ?1 AND collection = 'contacts' AND deleted = 0 AND id IN (SELECT value FROM json_each(?4))`;
  let updated = 0;
  // One transaction per MAX_BULK leads, so a company or tag used by a very large list never becomes one huge write.
  for (let start = 0; start < ids.length; start += MAX_BULK) {
    const part = ids.slice(start, start + MAX_BULK);
    const statements = [db.prepare('UPDATE tenants SET seq = seq + 1 WHERE id = ?1').bind(auth.tenantId)];
    const updates = [];
    for (let at = 0; at < part.length; at += BULK_CHUNK) {
      updates.push(statements.length);
      statements.push(db.prepare(update).bind(auth.tenantId, now.toISOString(), auth.user.id, JSON.stringify(part.slice(at, at + BULK_CHUNK)), value));
    }
    statements.push(...indexStatements(db, auth.tenantId, { contactIds: part }));
    const results = await db.batch(statements);
    updated += updates.reduce((sum, index) => sum + results[index].meta.changes, 0);
  }
  return json({ updated, cursor: await tenantRepo(db, auth.tenantId).cursor() });
}

const MEMBER_BULK = 200;

/**
 * What a member (not an admin or owner) may change in bulk. Members work their own leads a screenful at a time;
 * anything that reshapes the workspace for everyone is for admins: large batches, handing leads to other people,
 * releasing leads into a campaign, and lifting a do-not-contact.
 */
function checkBulkAllowed(auth, body, values, count) {
  if (auth.role !== 'member') return;
  const deny = (message) => {
    throw new HttpError(403, 'forbidden', message);
  };
  if (count > MEMBER_BULK) deny(`Only workspace admins can change more than ${MEMBER_BULK} leads at once`);
  if (body.action === 'enroll') deny('Only workspace admins can add leads to a campaign in bulk');
  if (body.action === 'setDoNotContact' && !body.value) deny('Only workspace admins can lift a do-not-contact');
  if (body.action === 'assign' && values.some((id) => id !== auth.user.id)) deny('Only workspace admins can assign leads to other people');
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A lead's place in a campaign is written into every enrolled lead, so only the known fields are kept. */
function cleanEntry(entry) {
  const clean = { step: entry.step, state: entry.state };
  if (typeof entry.nextDueAt === 'string' && DAY.test(entry.nextDueAt)) clean.nextDueAt = entry.nextDueAt;
  if (typeof entry.enrolledAt === 'string' && entry.enrolledAt.length <= 40) clean.enrolledAt = entry.enrolledAt;
  if (Number.isInteger(entry.wave) && entry.wave >= 0 && entry.wave < 100_000) clean.wave = entry.wave;
  return clean;
}

/**
 * POST /api/leads/bulk { ids | filter, action, value | ownerId | ownerIds }
 * Edits the stored contacts in place, in one transaction and under one new seq, so every device picks the
 * change up on its next pull. `ownerIds` splits the leads evenly between several people.
 */
export async function bulkLeads(ctx) {
  const body = await readJson(ctx.request, 4_000_000);
  const values = await bulkValues(ctx, body);
  const ids = await bulkTargets(ctx, body);
  const { db, auth, now } = ctx;
  checkBulkAllowed(auth, body, values, ids.length);
  if (body.action === 'enroll') body.entry = cleanEntry(body.entry);
  if (!ids.length) return json({ updated: 0, cursor: await tenantRepo(db, auth.tenantId).cursor() });

  const groups = values.map(() => []);
  ids.forEach((id, index) => groups[index % values.length].push(id));

  const update = `UPDATE records SET data = ${DATA_SET(ACTIONS[body.action].sql)}, version = version + 1,
    seq = (SELECT seq FROM tenants WHERE id = ?1), updated_at = ?2, updated_by = ?3
    WHERE tenant_id = ?1 AND collection = 'contacts' AND deleted = 0 AND id IN (SELECT value FROM json_each(?4)) ${ACTIONS[body.action].where || ''}`;
  const extra = ACTIONS[body.action].extra ? [JSON.stringify(body.entry)] : [];
  const statements = [db.prepare('UPDATE tenants SET seq = seq + 1 WHERE id = ?1').bind(auth.tenantId)];
  const updates = [];
  groups.forEach((group, index) => {
    for (let start = 0; start < group.length; start += BULK_CHUNK) {
      updates.push(statements.length);
      statements.push(db.prepare(update).bind(auth.tenantId, now.toISOString(), auth.user.id, JSON.stringify(group.slice(start, start + BULK_CHUNK)), values[index], ...extra));
    }
  });
  statements.push(...indexStatements(db, auth.tenantId, { contactIds: ids }));
  statements.push(db.prepare('SELECT seq FROM tenants WHERE id = ?1').bind(auth.tenantId));
  const results = await db.batch(statements);
  const updated = updates.reduce((sum, index) => sum + results[index].meta.changes, 0);
  return json({ updated, cursor: results[results.length - 1].results[0].seq });
}

/**
 * POST /api/leads/reindex: rebuilds one page of the lead tables; repeat until `next` in the answer is null.
 *
 * The server keeps the position itself and ignores any the caller sends. That way a rebuild interrupted by a closed
 * tab resumes where it stopped for whoever calls next, and nobody can mark a half-built index as complete: only a
 * complete index may decide which leads a browser receives. `{ restart: true }` (admins and owners) starts again
 * from the beginning.
 */
export async function reindexLeads(ctx) {
  const body = await readJson(ctx.request);
  const repo = tenantRepo(ctx.db, ctx.auth.tenantId);
  let position = await repo.indexProgress();
  if (body.restart === true) {
    if (ctx.auth.role === 'member') throw new HttpError(403, 'forbidden', 'Only workspace admins can rebuild the lead index');
    position = null;
  }
  const result = await reindexPage(ctx.db, ctx.auth.tenantId, position);
  await repo.saveIndexProgress(result.next);
  return json(result);
}

/** GET /api/leads/:id: one lead and its company, for opening a lead that is not on the device. */
export async function leadRecord(ctx) {
  const records = await leadRecords(ctx.db, ctx.auth.tenantId, ctx.params.id);
  if (!records.length) throw new HttpError(404, 'not_found', 'That lead no longer exists');
  return rawJson(`{"records":[${records.map((row) => recordJson(row)).join(',')}]}`);
}

const cleanList = (value, map = (item) => item) => (Array.isArray(value)
  ? [...new Set(value.filter((item) => typeof item === 'string' && item.trim()).map((item) => map(item.trim())))].slice(0, MAX_LOOKUP)
  : []);

/** POST /api/leads/lookup { emails, names, companies }: existing records an import should be matched against. */
export async function lookupLeads(ctx) {
  const body = await readJson(ctx.request, 2_000_000);
  const records = await lookupRecords(ctx.db, ctx.auth.tenantId, {
    emails: cleanList(body.emails, (email) => email.toLowerCase()),
    names: cleanList(body.names),
    companies: cleanList(body.companies),
  });
  return rawJson(`{"records":[${records.join(',')}]}`);
}

const TOMBSTONE = `UPDATE records SET data = NULL, deleted = 1, version = version + 1,
  seq = (SELECT seq FROM tenants WHERE id = ?1), updated_at = ?2, updated_by = ?3
  WHERE tenant_id = ?1 AND collection = ?5 AND deleted = 0 AND id IN (SELECT value FROM json_each(?4))`;

/**
 * POST /api/leads/undo-import { batchId }: removes the leads an import added that nobody has worked since,
 * then the companies it added that are left empty. Leads the import only updated are not touched.
 */
export async function undoImport(ctx) {
  const { db, auth, now } = ctx;
  const batchId = String((await readJson(ctx.request)).batchId ?? '');
  if (!batchId) throw new HttpError(400, 'bad_batch', 'Say which import to undo');
  const [removable, total] = await db.batch([
    db.prepare(UNDO_CONTACTS).bind(auth.tenantId, batchId),
    db.prepare('SELECT COUNT(*) AS n FROM lead_index WHERE tenant_id = ?1 AND import_batch_id = ?2').bind(auth.tenantId, batchId),
  ]);
  // A very large import is undone in parts, so no single request rewrites more than one bulk edit may.
  const more = removable.results.length > MAX_BULK;
  const ids = removable.results.slice(0, MAX_BULK).map((row) => row.id);
  const kept = total.results[0].n - removable.results.length;
  const stamp = now.toISOString();
  if (ids.length) {
    const statements = [db.prepare('UPDATE tenants SET seq = seq + 1 WHERE id = ?1').bind(auth.tenantId)];
    for (let start = 0; start < ids.length; start += BULK_CHUNK) {
      statements.push(db.prepare(TOMBSTONE).bind(auth.tenantId, stamp, auth.user.id, JSON.stringify(ids.slice(start, start + BULK_CHUNK)), 'contacts'));
    }
    statements.push(...indexStatements(db, auth.tenantId, { contactIds: ids }));
    await db.batch(statements);
  }
  const companies = more ? [] : (await db.prepare(UNDO_COMPANIES).bind(auth.tenantId, batchId).all()).results.map((row) => row.id);
  if (companies.length) {
    const statements = [db.prepare('UPDATE tenants SET seq = seq + 1 WHERE id = ?1').bind(auth.tenantId)];
    for (let start = 0; start < companies.length; start += BULK_CHUNK) {
      statements.push(db.prepare(TOMBSTONE).bind(auth.tenantId, stamp, auth.user.id, JSON.stringify(companies.slice(start, start + BULK_CHUNK)), 'companies'));
    }
    await db.batch(statements);
  }
  return json({ removed: ids.length, kept, companies: companies.length, more, cursor: await tenantRepo(db, auth.tenantId).cursor() });
}
