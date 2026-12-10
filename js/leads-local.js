import { TOUCH_TYPES, matchesLead } from './lead-filter.js';

/**
 * In-browser counterpart of server/leads.js for the demo and for small workspaces:
 * the same rows, filters, sorting, counts and bulk edits, computed from the local store.
 */

/** One row per contact, in the shape GET /api/leads returns, with roll-ups from the activities. */
export function leadRows(contacts, activities) {
  const stats = new Map();
  for (const activity of activities) {
    if (!activity.contactId) continue;
    let entry = stats.get(activity.contactId);
    if (!entry) {
      entry = { touchCount: 0, lastTouchAt: null, lastDisposition: null, nextDueAt: null };
      stats.set(activity.contactId, entry);
    }
    if (activity.status === 'planned') {
      if (activity.date && (!entry.nextDueAt || activity.date < entry.nextDueAt)) entry.nextDueAt = activity.date;
    } else if (TOUCH_TYPES.includes(activity.type)) {
      entry.touchCount += 1;
      if (activity.date && (!entry.lastTouchAt || activity.date > entry.lastTouchAt)) {
        entry.lastTouchAt = activity.date;
        entry.lastDisposition = activity.disposition ?? null;
      }
    }
  }
  return contacts.map((contact) => ({
    id: contact.id,
    name: contact.name || '',
    email: String(contact.email || '').trim().toLowerCase(),
    phone: contact.phone || '',
    title: contact.title || '',
    linkedin: contact.linkedin || '',
    companyId: contact.companyId ?? null,
    company: contact.company || '',
    status: contact.status || 'prospect',
    leadStatus: contact.leadStatus || 'new',
    ownerId: contact.ownerId ?? null,
    doNotContact: Boolean(contact.doNotContact),
    score: Number(contact.score) || 0,
    source: contact.source || '',
    importBatchId: contact.importBatchId ?? null,
    createdAt: contact.createdAt ?? null,
    tags: Array.isArray(contact.tags) ? contact.tags : [],
    lists: Array.isArray(contact.listIds) ? contact.listIds : [],
    outreach: contact.outreach && typeof contact.outreach === 'object' ? contact.outreach : {},
    touchCount: 0,
    lastTouchAt: null,
    lastDisposition: null,
    nextDueAt: null,
    ...stats.get(contact.id),
  }));
}

const COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const SORT_FIELD = { name: 'name', company: 'company', created: 'createdAt', lastTouch: 'lastTouchAt', nextDue: 'nextDueAt', score: 'score', touches: 'touchCount' };

/** Sorts like the server: empty values last, then by the chosen column, ties broken by id. */
export function sortLeads(rows, sort = 'name', dir = 'asc') {
  const field = SORT_FIELD[sort] || 'name';
  const sign = dir === 'desc' ? -1 : 1;
  const empty = (value) => value == null;
  return [...rows].sort((a, b) => {
    const x = a[field];
    const y = b[field];
    if (empty(x) !== empty(y)) return empty(x) ? 1 : -1;
    const order = typeof x === 'number' && typeof y === 'number' ? x - y : COLLATOR.compare(String(x ?? ''), String(y ?? ''));
    return order ? order * sign : COLLATOR.compare(a.id, b.id);
  });
}

export function queryLeads(rows, filter, { userId = null, sort = 'name', dir = 'asc', offset = 0, limit = 100 } = {}) {
  const matching = sortLeads(rows.filter((row) => matchesLead(row, filter, { userId })), sort, dir);
  return { rows: matching.slice(offset, offset + limit), total: matching.length, ids: matching.map((row) => row.id) };
}

/**
 * Same extras as GET /api/leads?extras=1, for the rows on one page: the contact's fields, the company's website and
 * industry, and the campaign the lead is working through (active first, then paused; the soonest due).
 * `peek(collection, id)` reads one record from the local store.
 */
export function withExtras(rows, peek) {
  return rows.map((row) => {
    const contact = peek('contacts', row.id);
    const company = row.companyId ? peek('companies', row.companyId) : null;
    const entries = Object.entries(contact?.outreach || row.outreach || {})
      .filter(([, entry]) => entry && ['active', 'paused'].includes(entry.state))
      .sort(([, a], [, b]) => Number(a.state === 'paused') - Number(b.state === 'paused')
        || Number(!a.nextDueAt) - Number(!b.nextDueAt) || String(a.nextDueAt || '').localeCompare(String(b.nextDueAt || '')));
    const [campaignId, entry] = entries[0] || [];
    const campaign = campaignId ? peek('campaigns', campaignId) : null;
    return {
      ...row,
      fields: contact?.fields && typeof contact.fields === 'object' ? contact.fields : {},
      website: company?.website || '',
      industry: company?.industry || '',
      campaign: entry ? { id: campaignId, name: campaign?.name || '', step: entry.step, steps: campaign?.steps?.length || null, state: entry.state, nextDueAt: entry.nextDueAt ?? null } : null,
    };
  });
}

/** Same breakdown as GET /api/leads/facets. */
export function leadFacets(rows, filter, { userId = null } = {}) {
  const facets = { total: 0, neverTouched: 0, doNotContact: 0, has: { email: 0, phone: 0, linkedin: 0 }, owners: {}, leadStatus: {}, status: {}, tags: {}, lists: {} };
  const bump = (bucket, key) => { bucket[key] = (bucket[key] || 0) + 1; };
  for (const row of rows) {
    if (!matchesLead(row, filter, { userId })) continue;
    facets.total += 1;
    if (!row.touchCount) facets.neverTouched += 1;
    if (row.doNotContact) facets.doNotContact += 1;
    for (const key of ['email', 'phone', 'linkedin']) if (row[key]) facets.has[key] += 1;
    bump(facets.owners, row.ownerId || 'none');
    bump(facets.leadStatus, row.leadStatus);
    bump(facets.status, row.status);
    for (const tag of row.tags) bump(facets.tags, tag);
    for (const list of row.lists) bump(facets.lists, list);
  }
  return facets;
}

const without = (list, value) => (Array.isArray(list) ? list.filter((item) => item !== value) : []);
const withValue = (list, value) => (Array.isArray(list) && list.includes(value) ? list : [...(Array.isArray(list) ? list : []), value]);

/** The change one bulk action makes to one contact (mirrors the SQL in server/leads.js). */
export function bulkPatch(contact, action, value) {
  switch (action) {
    case 'assign': return { ownerId: value ?? null };
    case 'addTag': return { tags: withValue(contact.tags, value) };
    case 'removeTag': return { tags: without(contact.tags, value) };
    case 'addList': return { listIds: withValue(contact.listIds, value) };
    case 'removeList': return { listIds: without(contact.listIds, value) };
    case 'setLeadStatus': return { leadStatus: value };
    case 'setDoNotContact': return { doNotContact: Boolean(value) };
    case 'enroll':
      // Leads already in the campaign, or marked do-not-contact, are left alone.
      if (contact.doNotContact || contact.outreach?.[value.campaignId]) return null;
      return { outreach: { ...contact.outreach, [value.campaignId]: value.entry } };
    default: throw new Error(`unknown bulk action: ${action}`);
  }
}

/** Applies a bulk action to the local store as one change. `values` with several entries are dealt out in turn. */
export function applyBulk(store, ids, action, values) {
  let updated = 0;
  store.transaction(() => {
    ids.forEach((id, index) => {
      const contact = store.peek('contacts', id);
      if (!contact) return;
      const patch = bulkPatch(contact, action, values[index % values.length]);
      if (!patch) return;
      store.update('contacts', id, patch);
      updated += 1;
    });
  });
  return updated;
}
