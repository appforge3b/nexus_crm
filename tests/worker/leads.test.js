import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetGoogleKeyCache } from '../../server/google.js';
import { ftsQuery, leadOrder, leadWhere, workspaceFtsQuery } from '../../server/leads.js';
import { addMember, call, contact, google, json, tenantWithOwner } from './helpers.js';

beforeEach(() => {
  resetGoogleKeyCache();
  google.tokenFor = null;
});

const upsert = (collection, data) => ({ op: 'upsert', collection, id: data.id, data });
const tag = (id, name) => ({ id, name, color: '#6366f1' });
const touch = (id, contactId, date, extra = {}) => ({ id, type: 'call', status: 'done', contactId, dealId: null, title: 'Call', date, ...extra });
const leads = async (cookie, filter = {}, query = '') => (await json(await call('GET', `/api/leads?f=${encodeURIComponent(JSON.stringify(filter))}${query}`, { cookie }))).body;
const facets = async (cookie, filter = {}) => (await json(await call('GET', `/api/leads/facets?f=${encodeURIComponent(JSON.stringify(filter))}`, { cookie }))).body;
const names = (result) => result.rows.map((row) => row.name);
const push = (cookie, ops) => call('POST', '/api/changes', { cookie, body: { ops } });
const bulk = async (cookie, body) => json(await call('POST', '/api/leads/bulk', { cookie, body }));
const memberIds = async (cookie) => Object.fromEntries((await json(await call('GET', '/api/members', { cookie }))).body.members.map((m) => [m.email, m.userId]));

async function seeded() {
  const { owner, tenant } = await tenantWithOwner('Next Website', 'puja@gmail.com');
  await push(owner, [
    upsert('tags', tag('t-direct', 'direct')),
    upsert('tags', tag('t-tx', 'tx')),
    upsert('tags', tag('t-agency', 'agency')),
    upsert('contacts', contact('c1', '12 Oaks Dental (office)', { email: 'Hello@12oaks.example', phone: '+1 555 0101', company: '12 Oaks Dental', title: 'General inbox', tags: ['t-direct', 't-tx'] })),
    upsert('contacts', contact('c2', 'Bright Roofing (office)', { company: 'Bright Roofing', tags: ['t-direct'], linkedin: 'https://linkedin.com/company/bright' })),
    upsert('contacts', contact('c3', 'Summit Digital', { email: 'team@summit.example', company: 'Summit Digital Agency', tags: ['t-agency', 't-tx'], status: 'active', score: 80 })),
    upsert('contacts', contact('c4', 'Zed Plumbing', { company: 'Zed Plumbing', tags: [], doNotContact: true })),
    upsert('activities', touch('a1', 'c1', '2026-10-01T10:00:00.000Z', { disposition: 'no_answer' })),
    upsert('activities', touch('a2', 'c1', '2026-10-05T10:00:00.000Z', { type: 'email', disposition: 'sent' })),
    upsert('activities', touch('a3', 'c3', '2026-11-20T10:00:00.000Z', { status: 'planned', type: 'call' })),
    upsert('activities', touch('a4', 'c3', '2026-09-01T10:00:00.000Z', { type: 'note' })),
  ]);
  return { owner, tenant };
}

describe('lead index and search', () => {
  it('lists every contact with its tags and activity roll-ups, sorted and paged', async () => {
    const { owner } = await seeded();
    const all = await leads(owner);
    expect(all.total).toBe(4);
    expect(names(all)).toEqual(['12 Oaks Dental (office)', 'Bright Roofing (office)', 'Summit Digital', 'Zed Plumbing']);
    expect(all.needsIndex).toBe(false);

    const oaks = all.rows[0];
    expect(oaks).toMatchObject({
      id: 'c1', email: 'hello@12oaks.example', company: '12 Oaks Dental', leadStatus: 'new', ownerId: null,
      touchCount: 2, lastTouchAt: '2026-10-05T10:00:00.000Z', lastDisposition: 'sent', nextDueAt: null, doNotContact: false,
    });
    expect(oaks.tags.sort()).toEqual(['t-direct', 't-tx']);
    const summit = all.rows[2];
    expect(summit).toMatchObject({ touchCount: 0, lastTouchAt: null, nextDueAt: '2026-11-20T10:00:00.000Z', score: 80 });

    const page = await leads(owner, {}, '&sort=name&dir=desc&limit=2&offset=1');
    expect(names(page)).toEqual(['Summit Digital', 'Bright Roofing (office)']);
    expect(page.total).toBe(4);
    // "Load more" already knows the total, so it can skip the count (which reads every matching lead).
    const more = await leads(owner, {}, '&sort=name&dir=desc&limit=2&offset=1&count=0');
    expect(names(more)).toEqual(names(page));
    expect(more.total).toBeNull();
    expect(names(await leads(owner, {}, '&sort=lastTouch&dir=desc'))[0]).toBe('12 Oaks Dental (office)');
  });

  it('filters by words, tags, contact details, touches and do-not-contact', async () => {
    const { owner } = await seeded();
    expect(names(await leads(owner, { q: 'roof' }))).toEqual(['Bright Roofing (office)']);
    expect(names(await leads(owner, { q: 'summit agen' }))).toEqual(['Summit Digital']);
    expect(names(await leads(owner, { q: '12oaks' }))).toEqual(['12 Oaks Dental (office)']);
    expect(names(await leads(owner, { q: 'nothing-here' }))).toEqual([]);
    expect(names(await leads(owner, { q: '" OR name:*' }))).toEqual([]);

    expect(names(await leads(owner, { tagsAll: ['t-direct', 't-tx'] }))).toEqual(['12 Oaks Dental (office)']);
    expect(names(await leads(owner, { tagsAny: ['t-agency', 't-direct'] }))).toHaveLength(3);
    expect(names(await leads(owner, { tagsAny: ['t-tx'], tagsNone: ['t-agency'] }))).toEqual(['12 Oaks Dental (office)']);
    expect(names(await leads(owner, { has: ['email'] }))).toEqual(['12 Oaks Dental (office)', 'Summit Digital']);
    expect(names(await leads(owner, { has: ['linkedin'] }))).toEqual(['Bright Roofing (office)']);
    expect(names(await leads(owner, { touched: 'never' }))).toEqual(['Bright Roofing (office)', 'Summit Digital', 'Zed Plumbing']);
    expect(names(await leads(owner, { touched: 'yes', lastTouchBefore: '2026-10-06' }))).toEqual(['12 Oaks Dental (office)']);
    expect(names(await leads(owner, { lastTouchAfter: '2026-10-06' }))).toEqual([]);
    expect(names(await leads(owner, { dnc: 'only' }))).toEqual(['Zed Plumbing']);
    expect(names(await leads(owner, { dnc: 'exclude', touched: 'never' }))).toEqual(['Bright Roofing (office)', 'Summit Digital']);
    expect(names(await leads(owner, { status: ['active'] }))).toEqual(['Summit Digital']);
    expect(names(await leads(owner, { scoreMin: 50 }))).toEqual(['Summit Digital']);
    expect(names(await leads(owner, { owners: ['none'] }))).toHaveLength(4);
    expect(names(await leads(owner, { owners: ['me'] }))).toEqual([]);

    expect((await call('GET', '/api/leads?f=not-json', { cookie: owner })).status).toBe(400);
  });

  it('counts the matching leads by tag, owner and status for the filter rail', async () => {
    const { owner } = await seeded();
    const all = await facets(owner);
    expect(all).toMatchObject({
      total: 4, neverTouched: 3, doNotContact: 1, has: { email: 2, phone: 1, linkedin: 1 },
      tags: { 't-direct': 2, 't-tx': 2, 't-agency': 1 }, owners: { none: 4 }, leadStatus: { new: 4 }, status: { prospect: 3, active: 1 },
    });
    const texas = await facets(owner, { tagsAll: ['t-tx'] });
    expect(texas.total).toBe(2);
    expect(texas.tags).toEqual({ 't-direct': 1, 't-tx': 2, 't-agency': 1 });
  });

  it('follows edits, deletes and moved activities', async () => {
    const { owner } = await seeded();
    await push(owner, [
      upsert('contacts', contact('c2', 'Bright Roofing Co', { company: 'Bright Roofing', tags: ['t-agency'], leadStatus: 'working' })),
      { op: 'delete', collection: 'contacts', id: 'c4' },
      upsert('activities', touch('a2', 'c2', '2026-10-05T10:00:00.000Z', { type: 'email' })),
      { op: 'delete', collection: 'activities', id: 'a3' },
    ]);
    const all = await leads(owner);
    expect(names(all)).toEqual(['12 Oaks Dental (office)', 'Bright Roofing Co', 'Summit Digital']);
    expect(all.rows[0]).toMatchObject({ touchCount: 1, lastTouchAt: '2026-10-01T10:00:00.000Z', lastDisposition: 'no_answer' });
    expect(all.rows[1]).toMatchObject({ touchCount: 1, leadStatus: 'working', tags: ['t-agency'], linkedin: '' });
    expect(all.rows[2].nextDueAt).toBeNull();
    expect(names(await leads(owner, { q: 'zed' }))).toEqual([]);
    expect(names(await leads(owner, { q: 'co' }))).toEqual(['Bright Roofing Co']);

    await call('POST', '/api/clear', { cookie: owner });
    expect((await leads(owner)).total).toBe(0);
    expect((await facets(owner)).total).toBe(0);
  });

  it('rebuilds the index for a workspace whose records were written without it', async () => {
    const { owner, tenant } = await tenantWithOwner('Legacy', 'puja@gmail.com');
    const now = '2026-11-01T00:00:00.000Z';
    const insert = env.DB.prepare(`INSERT INTO records (tenant_id, collection, id, data, version, seq, updated_at, deleted) VALUES (?1, ?2, ?3, ?4, 1, 1, ?5, 0)`);
    await env.DB.batch([
      insert.bind(tenant.id, 'contacts', 'old1', JSON.stringify(contact('old1', 'Legacy Lead', { tags: ['t1'] })), now),
      insert.bind(tenant.id, 'contacts', 'old2', JSON.stringify(contact('old2', 'Second Lead')), now),
      insert.bind(tenant.id, 'activities', 'act1', JSON.stringify(touch('act1', 'old1', '2026-10-10T09:00:00.000Z')), now),
    ]);
    const before = await leads(owner);
    expect(before).toMatchObject({ total: 0, needsIndex: true });

    let next = null;
    let rounds = 0;
    do {
      const step = await json(await call('POST', '/api/leads/reindex', { cookie: owner, body: { next } }));
      expect(step.status).toBe(200);
      next = step.body.next;
      rounds += 1;
    } while (next && rounds < 10);
    expect(next).toBeNull();

    const after = await leads(owner);
    expect(names(after)).toEqual(['Legacy Lead', 'Second Lead']);
    expect(after.rows[0]).toMatchObject({ touchCount: 1, tags: ['t1'] });
    expect(after.needsIndex).toBe(false);
  });

  it('answers the common queries from indexes instead of scanning the workspace', async () => {
    const plan = async (sql, ...params) => (await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...params).all()).results.map((row) => row.detail).join(' | ');
    const byName = leadWhere('tnt_x', {});
    // The ORDER BY the leads list really uses, in both directions and for the company column.
    for (const [sortKey, index] of [['name', 'lead_index_name'], ['company', 'lead_index_company']]) {
      for (const dir of ['asc', 'desc']) {
        const listing = await plan(`SELECT l.contact_id FROM lead_index l WHERE ${byName.sql} ORDER BY ${leadOrder(sortKey, dir)} LIMIT 100`, ...byName.params);
        expect(listing, `${sortKey} ${dir}`).toMatch(new RegExp(`USING INDEX ${index}`));
        expect(listing, `${sortKey} ${dir}`).not.toMatch(/TEMP B-TREE FOR ORDER BY/);
      }
    }
    const mine = leadWhere('tnt_x', { owners: ['usr_1'] });
    expect(await plan(`SELECT COUNT(*) FROM lead_index l WHERE ${mine.sql}`, ...mine.params)).toMatch(/lead_index_owner/);
    const byTag = leadWhere('tnt_x', { tagsAll: ['t1'] });
    expect(await plan(`SELECT COUNT(*) FROM lead_index l WHERE ${byTag.sql}`, ...byTag.params)).toMatch(/SEARCH t USING PRIMARY KEY/);
    expect(await plan(`SELECT r.version FROM json_each(?2) AS j CROSS
      JOIN records r ON r.tenant_id = ?1 AND r.collection = json_extract(j.value, '$.c') AND r.id = json_extract(j.value, '$.i')`, 'tnt_x', '[]'))
      .toMatch(/SEARCH r USING (INDEX sqlite_autoindex_records_1|PRIMARY KEY)/);
    expect(await plan(`SELECT COUNT(*) FROM lead_activity a INDEXED BY lead_activity_contact WHERE a.tenant_id = ?1 AND a.contact_id = ?2 AND a.status = 'done'`, 'tnt_x', 'c1'))
      .toMatch(/lead_activity_contact/);
  });

  it('builds a safe full-text query from whatever is typed', () => {
    expect(ftsQuery('  Bright roof ')).toBe('"bright"* "roof"*');
    expect(ftsQuery('a"b OR (c)')).toBe('"a"* "b"* "or"* "c"*');
    expect(ftsQuery('!!!')).toBe('');
    expect(workspaceFtsQuery('t_ab"12', 'Bright roof')).toBe('tenant:"t_ab12" AND {name company_name email title}: ("bright"* "roof"*)');
    expect(workspaceFtsQuery('t_ab12', '!!!')).toBe('');
  });

  it('searches only this workspace\'s leads, without reading the matches of other workspaces', async () => {
    const { owner } = await seeded();
    const other = await tenantWithOwner('Orbit', 'arjun@gmail.com');
    // The other workspace is full of roofing leads, the word "Orbit" and an email at this workspace's domain.
    await push(other.owner, Array.from({ length: 300 }, (_, n) => upsert('contacts', contact(`o${n}`, `Orbit Roofing ${n}`, { email: `x${n}@12oaks.example` }))));
    expect(names(await leads(owner, { q: 'roofing' }))).toEqual(['Bright Roofing (office)']);
    expect(names(await leads(owner, { q: '12oaks' }))).toEqual(['12 Oaks Dental (office)']);
    expect((await leads(owner, { q: 'orbit' })).total).toBe(0);
    expect((await facets(owner, { q: 'roofing' })).total).toBe(1);
    expect((await leads(other.owner, { q: 'roofing' })).total).toBe(300);
    // The workspace id is not something a search can match: only the text columns are searched.
    const tenantId = (await json(await call('GET', '/api/me', { cookie: owner }))).body.tenant.id;
    expect((await leads(owner, { q: tenantId })).total).toBe(0);

    // Rows read stay near this workspace's size (4 leads), not the 300 matches next door.
    const where = leadWhere(tenantId, { q: 'roofing' });
    const counted = await env.DB.prepare(`SELECT COUNT(*) AS n FROM lead_index l WHERE ${where.sql}`).bind(...where.params).all();
    expect(counted.results[0].n).toBe(1);
    expect(counted.meta.rows_read).toBeLessThan(20);
  });
});

describe('bulk lead changes', () => {
  it('assigns, tags, lists and flags many leads at once and syncs the edits to other devices', async () => {
    const { owner } = await seeded();
    const ravi = await addMember(owner, 'ravi@gmail.com');
    const ids = await memberIds(owner);
    const cursor = (await json(await call('GET', '/api/data', { cookie: owner }))).body.cursor;

    const assigned = await bulk(owner, { filter: { tagsAny: ['t-direct'] }, action: 'assign', ownerId: ids['ravi@gmail.com'] });
    expect(assigned.body.updated).toBe(2);
    expect(names(await leads(ravi, { owners: ['me'] }))).toEqual(['12 Oaks Dental (office)', 'Bright Roofing (office)']);
    expect((await facets(owner)).owners).toEqual({ none: 2, [ids['ravi@gmail.com']]: 2 });

    const delta = (await json(await call('GET', `/api/data?since=${cursor}`, { cookie: ravi }))).body;
    expect(delta.records.map((record) => [record.id, record.version, record.data.ownerId])).toEqual([
      ['c1', 2, ids['ravi@gmail.com']],
      ['c2', 2, ids['ravi@gmail.com']],
    ]);
    expect(delta.records[0].data.updatedAt).toBeTruthy();
    expect(delta.records[0].data.name).toBe('12 Oaks Dental (office)');

    await bulk(owner, { ids: ['c1', 'c3', 'c4'], action: 'addTag', value: 't-agency' });
    await bulk(owner, { ids: ['c1'], action: 'removeTag', value: 't-direct' });
    await bulk(owner, { ids: ['c1', 'c2'], action: 'addList', value: 'list-wave-1' });
    await bulk(owner, { ids: ['c2'], action: 'removeList', value: 'list-wave-1' });
    await bulk(owner, { ids: ['c1'], action: 'setLeadStatus', value: 'interested' });
    await bulk(owner, { ids: ['c1'], action: 'setDoNotContact', value: true });
    const [oaks] = (await leads(owner, { q: 'oaks' })).rows;
    expect(oaks.tags.sort()).toEqual(['t-agency', 't-tx']);
    expect(oaks).toMatchObject({ lists: ['list-wave-1'], leadStatus: 'interested', doNotContact: true, touchCount: 2 });
    expect((await leads(owner, { tagsAny: ['t-agency'] })).total).toBe(3);
    expect(names(await leads(owner, { lists: ['list-wave-1'] }))).toEqual(['12 Oaks Dental (office)']);

    const snapshot = (await json(await call('GET', '/api/data', { cookie: owner }))).body.records;
    const stored = snapshot.find((record) => record.id === 'c1').data;
    expect(stored.tags.sort()).toEqual(['t-agency', 't-tx']);
    expect(stored).toMatchObject({ listIds: ['list-wave-1'], leadStatus: 'interested', doNotContact: true });
    expect(snapshot.find((record) => record.id === 'c3').data.tags).toEqual(['t-agency', 't-tx']);
  });

  it('splits leads evenly between several people and can unassign', async () => {
    const { owner } = await seeded();
    await addMember(owner, 'ravi@gmail.com');
    const ids = await memberIds(owner);
    const split = await bulk(owner, { filter: {}, action: 'assign', ownerIds: [ids['puja@gmail.com'], ids['ravi@gmail.com']] });
    expect(split.body.updated).toBe(4);
    expect((await facets(owner)).owners).toEqual({ [ids['puja@gmail.com']]: 2, [ids['ravi@gmail.com']]: 2 });
    await bulk(owner, { ids: ['c1'], action: 'assign', ownerId: null });
    expect((await facets(owner)).owners.none).toBe(1);
  });

  it('rejects unknown actions, outsiders as owners, missing tags and missing targets', async () => {
    const { owner } = await seeded();
    expect((await bulk(owner, { ids: ['c1'], action: 'explode' })).body.error).toBe('bad_action');
    expect((await bulk(owner, { ids: ['c1'], action: 'assign', ownerId: 'usr_stranger' })).body.error).toBe('bad_owner');
    expect((await bulk(owner, { ids: ['c1'], action: 'addTag', value: 'no-such-tag' })).body.error).toBe('bad_value');
    expect((await bulk(owner, { ids: ['c1'], action: 'setLeadStatus', value: 'whatever' })).body.error).toBe('bad_status');
    expect((await bulk(owner, { action: 'setLeadStatus', value: 'working' })).body.error).toBe('bad_target');
    expect((await bulk(owner, { ids: [], action: 'setLeadStatus', value: 'working' })).body.updated).toBe(0);
  });

  it('adds fields, website and campaign step for the rows on the page only, when asked', async () => {
    const { owner } = await seeded();
    const camp = { id: 'camp-1', name: 'Texas dentists', status: 'active', steps: [{ dayOffset: 0, channel: 'email' }, { dayOffset: 3, channel: 'call' }, { dayOffset: 7, channel: 'email' }] };
    await push(owner, [
      upsert('campaigns', camp),
      upsert('campaigns', { ...camp, id: 'camp-2', name: 'Paused one' }),
      upsert('companies', { id: 'co-1', name: '12 Oaks Dental', website: 'https://12oaks.example', industry: 'Dental', notes: '' }),
      upsert('contacts', contact('c1', '12 Oaks Dental (office)', {
        email: 'hello@12oaks.example', company: '12 Oaks Dental', companyId: 'co-1', tags: ['t-direct', 't-tx'],
        fields: { State: 'TX', 'Site signals': 'accessibility overlay widget' },
        outreach: { 'camp-2': { step: 0, state: 'paused', nextDueAt: '2026-11-01' }, 'camp-1': { step: 1, state: 'active', nextDueAt: '2026-11-20' } },
      })),
    ]);
    const plain = await leads(owner, {}, '&limit=2');
    expect(plain.rows[0].fields).toBeUndefined();
    expect(plain.rows[0].campaign).toBeUndefined();

    const rich = await leads(owner, {}, '&limit=2&extras=1');
    expect(rich.rows.map((row) => row.id)).toEqual(['c1', 'c2']);
    expect(rich.rows[0]).toMatchObject({
      fields: { State: 'TX', 'Site signals': 'accessibility overlay widget' }, website: 'https://12oaks.example', industry: 'Dental',
      campaign: { id: 'camp-1', name: 'Texas dentists', step: 1, steps: 3, state: 'active', nextDueAt: '2026-11-20' },
    });
    expect(rich.rows[1]).toMatchObject({ fields: {}, website: '', industry: '', campaign: null });
    // Another workspace with the same ids sees only its own details.
    const orbit = await tenantWithOwner('Orbit Labs', 'arjun@gmail.com');
    await push(orbit.owner, [upsert('contacts', contact('c1', 'Orbit Person', { company: 'Orbit', companyId: 'co-1' }))]);
    const theirs = await leads(orbit.owner, {}, '&extras=1');
    expect(theirs.rows).toHaveLength(1);
    expect(theirs.rows[0]).toMatchObject({ name: 'Orbit Person', fields: {}, website: '', campaign: null });
  });

  it('keeps leads, search and bulk changes inside the caller\'s own workspace', async () => {
    const { owner } = await seeded();
    const orbit = await tenantWithOwner('Orbit Labs', 'arjun@gmail.com');
    await push(orbit.owner, [upsert('contacts', contact('c1', 'Orbit Person', { company: 'Orbit' }))]);
    expect(names(await leads(orbit.owner))).toEqual(['Orbit Person']);
    expect(names(await leads(orbit.owner, { q: 'oaks' }))).toEqual([]);
    expect((await facets(orbit.owner)).total).toBe(1);

    const attempt = await bulk(orbit.owner, { ids: ['c1', 'c2', 'c3'], action: 'setLeadStatus', value: 'bad_data' });
    expect(attempt.body.updated).toBe(1);
    expect((await leads(owner, { leadStatus: ['bad_data'] })).total).toBe(0);
    expect((await leads(owner)).total).toBe(4);
  });
});

describe('paged pull', () => {
  it('pages a snapshot and a delta, and matches the unpaged result', async () => {
    const { owner } = await tenantWithOwner('Helios Bank', 'priya@gmail.com');
    await push(owner, [
      ...Array.from({ length: 7 }, (_, n) => upsert('contacts', contact(`c${n}`, `Lead ${n}`))),
      { op: 'settings', data: { currency: '$' } },
    ]);

    const collect = async (query) => {
      const records = [];
      let after = '';
      let first = null;
      let last = null;
      let pages = 0;
      do {
        last = (await json(await call('GET', `/api/data?limit=3${query}${after ? `&after=${encodeURIComponent(after)}` : ''}`, { cookie: owner }))).body;
        first ??= last;
        records.push(...last.records);
        after = last.next;
        pages += 1;
      } while (after && pages < 10);
      return { records, first, last, pages };
    };

    const snapshot = await collect('');
    const whole = (await json(await call('GET', '/api/data', { cookie: owner }))).body;
    expect(snapshot.pages).toBe(3);
    expect(snapshot.first).toMatchObject({ mode: 'snapshot', cursor: 1, settings: { currency: '$' } });
    expect(snapshot.last.settings).toBeNull();
    expect(snapshot.records).toEqual(whole.records);

    await push(owner, [upsert('contacts', contact('c1', 'Renamed')), { op: 'delete', collection: 'contacts', id: 'c2' }, upsert('contacts', contact('c9', 'New'))]);
    await push(owner, [upsert('contacts', contact('c3', 'Later'))]);
    const delta = await collect('&since=1');
    expect(delta.pages).toBe(2);
    expect(delta.first.mode).toBe('delta');
    expect(delta.last.cursor).toBe(3);
    expect(delta.records.map((record) => [record.id, record.deleted])).toEqual([['c1', false], ['c2', true], ['c9', false], ['c3', false]]);
    expect(delta.records).toEqual((await json(await call('GET', '/api/data?since=1', { cookie: owner }))).body.records);

    const ahead = (await json(await call('GET', '/api/data?limit=3&since=99', { cookie: owner }))).body;
    expect(ahead.mode).toBe('snapshot');
    expect((await call('GET', '/api/data?limit=3&after=garbage', { cookie: owner })).status).toBe(400);
  });

  it('checks versions for many records without walking the workspace', async () => {
    const { owner } = await tenantWithOwner('Helios Bank', 'priya@gmail.com');
    await push(owner, [upsert('contacts', contact('a/b', 'Slash id')), upsert('contacts', contact('plain'))]);
    const stale = await json(await call('POST', '/api/changes', {
      cookie: owner,
      body: { ops: [{ ...upsert('contacts', contact('a/b', 'Edited')), baseVersion: 5 }, { ...upsert('contacts', contact('plain', 'Edited')), baseVersion: 1 }] },
    }));
    expect(stale.body.conflicts).toEqual([{ collection: 'contacts', id: 'a/b' }]);
    expect(stale.body.results.map((result) => result.version)).toEqual([2, 2]);
  });
});

describe('campaign enrolment', () => {
  const campaign = { id: 'camp-1', name: 'Texas dentists', status: 'active', steps: [{ dayOffset: 0, channel: 'email' }, { dayOffset: 3, channel: 'call' }] };
  const entry = { step: 0, state: 'active', nextDueAt: '2026-11-16', enrolledAt: '2026-11-15T10:00:00.000Z', wave: 1 };

  it('enrols the best-scored leads for a wave once, skips do-not-contact, and filters by campaign', async () => {
    const { owner } = await seeded();
    await push(owner, [upsert('campaigns', campaign)]);

    const wave = await bulk(owner, { filter: { notCampaign: 'camp-1' }, action: 'enroll', value: 'camp-1', entry, limit: 2 });
    expect(wave.body.updated).toBe(2);
    expect(names(await leads(owner, { campaign: 'camp-1' }))).toEqual(['12 Oaks Dental (office)', 'Summit Digital']);

    const rest = await bulk(owner, { filter: { notCampaign: 'camp-1' }, action: 'enroll', value: 'camp-1', entry: { ...entry, wave: 2 } });
    expect(rest.body.updated).toBe(1);
    expect(names(await leads(owner, { campaign: 'camp-1' }))).toEqual(['12 Oaks Dental (office)', 'Bright Roofing (office)', 'Summit Digital']);
    expect(names(await leads(owner, { notCampaign: 'camp-1' }))).toEqual(['Zed Plumbing']);

    const again = await bulk(owner, { ids: ['c1', 'c4'], action: 'enroll', value: 'camp-1', entry: { ...entry, step: 1 } });
    expect(again.body.updated).toBe(0);
    const stored = (await json(await call('GET', '/api/data', { cookie: owner }))).body.records;
    expect(stored.find((record) => record.id === 'c1').data.outreach).toEqual({ 'camp-1': entry });
    expect(stored.find((record) => record.id === 'c2').data.outreach['camp-1'].wave).toBe(2);
    expect(stored.find((record) => record.id === 'c4').data.outreach).toBeUndefined();

    await push(owner, [upsert('contacts', contact('c1', '12 Oaks Dental (office)', { outreach: { 'camp-1': { ...entry, state: 'stopped', step: 1 } } }))]);
    expect(names(await leads(owner, { campaign: 'camp-1', campaignState: 'active' }))).toEqual(['Bright Roofing (office)', 'Summit Digital']);
    expect(names(await leads(owner, { campaign: 'camp-1', campaignState: 'stopped' }))).toEqual(['12 Oaks Dental (office)']);
  });

  it('refuses unknown campaigns and incomplete enrolments, and validates campaigns on save', async () => {
    const { owner } = await seeded();
    expect((await bulk(owner, { ids: ['c1'], action: 'enroll', value: 'nope', entry })).body.error).toBe('bad_value');
    await push(owner, [upsert('campaigns', campaign)]);
    expect((await bulk(owner, { ids: ['c1'], action: 'enroll', value: 'camp-1' })).body.error).toBe('bad_value');
    const bad = await json(await push(owner, [upsert('campaigns', { id: 'x', name: '', steps: [] }), upsert('campaigns', { id: 'y', name: 'Ok', steps: [{ dayOffset: -1, channel: 'fax' }] })]));
    expect(bad.body.rejected.map((item) => item.id)).toEqual(['x', 'y']);
  });
});
