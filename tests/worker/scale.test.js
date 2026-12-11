import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { indexStatements, reindexPage } from '../../server/lead-index.js';
import { call, contact, json, tenantWithOwner } from './helpers.js';

const CONTACTS = 20_000;
const ACTIVITIES = 20_000;

/** Seeds a large workspace straight into D1, then checks that everyday requests stay fast. */
describe('a large workspace', () => {
  it('searches, counts, bulk-assigns and logs a touch quickly with 20,000 leads', async () => {
    const { owner, tenant } = await tenantWithOwner('Big', 'puja@gmail.com');
    const insert = env.DB.prepare(`INSERT INTO records (tenant_id, collection, id, data, version, seq, updated_at, deleted)
      SELECT ?1, json_extract(value, '$.c'), json_extract(value, '$.i'), json_extract(value, '$.d'), 1, 1, '2026-11-01T00:00:00.000Z', 0 FROM json_each(?2)`);
    const states = ['tx', 'ga', 'sc', 'ca'];
    for (let start = 0; start < CONTACTS; start += 2000) {
      const rows = [];
      for (let n = start; n < start + 2000; n += 1) {
        const id = `c${String(n).padStart(6, '0')}`;
        rows.push({ c: 'contacts', i: id, d: JSON.stringify(contact(id, `Lead ${n} Roofing`, { company: `Company ${n}`, email: `hello@c${n}.example`, tags: [states[n % 4], n % 2 ? 'direct' : 'agency'] })) });
      }
      await insert.bind(tenant.id, JSON.stringify(rows)).run();
    }
    for (let start = 0; start < ACTIVITIES; start += 2000) {
      const rows = [];
      for (let n = start; n < start + 2000; n += 1) {
        const id = `a${String(n).padStart(6, '0')}`;
        const data = { id, type: 'call', status: 'done', contactId: `c${String(n % 5000).padStart(6, '0')}`, dealId: null, title: 'Call', date: '2026-10-01T10:00:00.000Z' };
        rows.push({ c: 'activities', i: id, d: JSON.stringify(data) });
      }
      await insert.bind(tenant.id, JSON.stringify(rows)).run();
    }
    await env.DB.prepare('UPDATE tenants SET seq = 1 WHERE id = ?1').bind(tenant.id).run();

    let next = null;
    do {
      next = (await reindexPage(env.DB, tenant.id, next)).next;
    } while (next);

    const timed = async (label, limit, fn) => {
      const started = Date.now();
      const result = await fn();
      const took = Date.now() - started;
      expect(took, label).toBeLessThan(limit);
      return result;
    };
    const get = async (path) => (await json(await call('GET', path, { cookie: owner }))).body;
    const f = (filter) => encodeURIComponent(JSON.stringify(filter));

    const first = await timed('first page by name', 1500, () => get('/api/leads?limit=100'));
    expect(first.total).toBe(CONTACTS);
    // The grid's extra columns: fields, website and campaign step for the page's 100 rows, inside the same limit.
    const rich = await timed('first page by name with extras', 1500, () => get('/api/leads?limit=100&extras=1'));
    expect(rich.rows).toHaveLength(100);
    expect(rich.rows[0]).toHaveProperty('fields');
    const later = await timed('a later page with extras', 1500, () => get('/api/leads?limit=100&offset=19900&extras=1'));
    expect(later.rows).toHaveLength(100);
    const tagged = await timed('filter by two tags', 1500, () => get(`/api/leads?f=${f({ tagsAll: ['tx', 'agency'] })}`));
    expect(tagged.total).toBe(CONTACTS / 4);
    const never = await timed('never touched, sorted by company', 1500, () => get(`/api/leads?f=${f({ touched: 'never' })}&sort=company`));
    expect(never.total).toBe(CONTACTS - 5000);
    const found = await timed('word search', 1500, () => get(`/api/leads?f=${f({ q: 'lead 1999' })}`));
    expect(found.total).toBe(11);
    const counts = await timed('facets', 3000, () => get('/api/leads/facets'));
    expect(counts.tags.tx).toBe(CONTACTS / 4);

    const members = (await get('/api/members')).members;
    const assigned = await timed('bulk assign 5,000 leads', 8000, async () => (await json(await call('POST', '/api/leads/bulk', {
      cookie: owner, body: { filter: { tagsAll: ['ga'] }, action: 'assign', ownerId: members[0].userId },
    }))).body);
    expect(assigned.updated).toBe(CONTACTS / 4);
    expect((await get(`/api/leads?f=${f({ owners: ['me'] })}&limit=1`)).total).toBe(CONTACTS / 4);

    await timed('log one touch', 1500, () => call('POST', '/api/changes', {
      cookie: owner,
      body: { ops: [{ op: 'upsert', collection: 'activities', id: 'new-touch', data: { id: 'new-touch', type: 'email', status: 'done', contactId: 'c019999', dealId: null, title: 'Intro', date: '2026-11-02T10:00:00.000Z' } }] },
    }));
    expect((await get(`/api/leads?f=${f({ q: 'lead 19999' })}`)).rows[0].touchCount).toBe(1);

    const page = await timed('one 5,000-record sync page', 3000, () => get('/api/data?limit=5000'));
    expect(page.records).toHaveLength(5000);
    expect(page.next).toBeTruthy();

    const scoped = await timed('working-set snapshot page', 4000, () => get('/api/data?limit=5000&scope=auto'));
    expect(scoped.scope).toBe('working');
    const scopedContacts = scoped.records.filter((record) => record.collection === 'contacts').length;
    const whole = await timed('whole working-set snapshot', 8000, async () => {
      const counts = { contacts: 0, activities: 0, pages: 0 };
      let after = '';
      do {
        const page = await get('/api/data?limit=5000&scope=auto' + (after ? '&after=' + encodeURIComponent(after) : ''));
        for (const record of page.records) if (record.collection in counts) counts[record.collection] += 1;
        counts.pages += 1;
        after = page.next;
      } while (after);
      return counts;
    });
    expect(whole).toMatchObject({ contacts: 5001, activities: ACTIVITIES + 1 });

    const delta = await timed('working-set delta after a 5,000-lead bulk edit', 4000, () => get('/api/data?limit=5000&scope=auto&have=working&since=1'));
    expect(delta.mode).toBe('delta');

    const plan = (await env.DB.prepare(`EXPLAIN QUERY PLAN ${'UPDATE lead_index SET dirty = 1 WHERE tenant_id = ?1 AND contact_id IN (SELECT contact_id FROM lead_activity WHERE tenant_id = ?1 AND activity_id IN (SELECT value FROM json_each(?2)))'}`)
      .bind(tenant.id, '[]').all()).results.map((row) => row.detail).join(' | ');
    expect(plan).not.toMatch(/SCAN (lead_index|lead_activity)/);
    expect(indexStatements(env.DB, tenant.id, { activityIds: ['x'] })).toHaveLength(5);
  }, 120_000);
});
