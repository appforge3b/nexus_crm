import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { handleRequest } from '../../server/app.js';
import { resetGoogleKeyCache } from '../../server/google.js';
import { SCOPE_CHECK_MS, tenantRepo } from '../../server/repo.js';
import { ORIGIN, addMember, call, contact, google, json, tenantWithOwner } from './helpers.js';

beforeEach(() => {
  resetGoogleKeyCache();
  google.tokenFor = null;
});

const upsert = (collection, data) => ({ op: 'upsert', collection, id: data.id, data });
const push = (cookie, ops) => call('POST', '/api/changes', { cookie, body: { ops } });
const company = (id, name, extra = {}) => ({ id, name, website: '', industry: '', notes: '', ...extra });
const activity = (id, contactId, extra = {}) => ({ id, type: 'call', status: 'done', contactId, dealId: null, title: 'Call', date: '2026-11-10T10:00:00.000Z', ...extra });

/** A pull as a browser in a workspace treated as large once it has more than two leads. */
async function pull(cookie, query = '') {
  const small = { ...env, WORKING_SET_MIN: '2' };
  const response = await handleRequest(new Request(`${ORIGIN}/api/data?limit=100&scope=auto${query}`, { headers: { cookie } }), small, { fetch: google.fetch });
  return (await json(response)).body;
}
const ids = (body, collection) => body.records.filter((record) => record.collection === collection && !record.deleted).map((record) => record.id).sort();
const post = async (cookie, path, body) => json(await call('POST', path, { cookie, body }));

async function seeded() {
  const { owner, tenant } = await tenantWithOwner('Next Website', 'puja@gmail.com');
  await push(owner, [
    upsert('tags', { id: 't1', name: 'tx', color: '#6366f1' }),
    ...['a', 'b', 'c', 'd', 'e', 'f'].map((key) => upsert('companies', company(`co-${key}`, `Company ${key.toUpperCase()}`))),
    upsert('contacts', contact('untouched', 'Untouched Lead', { companyId: 'co-a', company: 'Company A', email: 'u@a.example' })),
    upsert('contacts', contact('called', 'Called Lead', { companyId: 'co-b', company: 'Company B' })),
    upsert('contacts', contact('enrolled', 'Enrolled Lead', { companyId: 'co-c', company: 'Company C', outreach: { camp: { step: 0, state: 'active', nextDueAt: '2026-11-16' } } })),
    upsert('contacts', contact('dealt', 'Deal Lead', { companyId: 'co-d', company: 'Company D' })),
    upsert('contacts', contact('replied', 'Replied Lead', { companyId: 'co-e', company: 'Company E', leadStatus: 'replied' })),
    upsert('contacts', contact('quiet', 'Quiet Lead', { companyId: 'co-f', company: 'Company F' })),
    upsert('activities', activity('act-1', 'called')),
    upsert('deals', { id: 'deal-1', title: 'Website', contactId: 'dealt', companyId: 'co-d', value: 100, stage: 'prospect', stakeholders: [{ contactId: 'dealt', role: '' }] }),
  ]);
  return { owner, tenant };
}

describe('working-set sync', () => {
  it('sends a large workspace only the leads in play, and everything else in full', async () => {
    const { owner } = await seeded();
    const snapshot = await pull(owner);
    expect(snapshot).toMatchObject({ mode: 'snapshot', scope: 'working', next: null });
    expect(ids(snapshot, 'contacts')).toEqual(['called', 'dealt', 'enrolled', 'replied']);
    expect(ids(snapshot, 'companies')).toEqual(['co-b', 'co-c', 'co-d', 'co-e']);
    expect(ids(snapshot, 'activities')).toEqual(['act-1']);
    expect(ids(snapshot, 'deals')).toEqual(['deal-1']);
    expect(ids(snapshot, 'tags')).toEqual(['t1']);

    const paged = [];
    let after = '';
    do {
      const small = { ...env, WORKING_SET_MIN: '2' };
      const page = (await json(await handleRequest(new Request(`${ORIGIN}/api/data?limit=3&scope=auto${after ? `&after=${encodeURIComponent(after)}` : ''}`, { headers: { cookie: owner } }), small, { fetch: google.fetch }))).body;
      paged.push(...page.records);
      after = page.next;
    } while (after);
    expect(paged).toEqual(snapshot.records);
  });

  it('keeps small workspaces, old clients and unindexed workspaces on a full sync', async () => {
    const { owner, tenant } = await seeded();
    const everything = (await json(await call('GET', '/api/data?limit=100&scope=auto', { cookie: owner }))).body;
    expect(everything.scope).toBe('full');
    expect(ids(everything, 'contacts')).toHaveLength(6);
    expect((await json(await call('GET', '/api/data?limit=100', { cookie: owner }))).body.scope).toBe('full');

    await env.DB.prepare('UPDATE tenants SET lead_index_ready = 0 WHERE id = ?1').bind(tenant.id).run();
    expect((await pull(owner)).scope).toBe('full');
    let next = null;
    do {
      next = (await post(owner, '/api/leads/reindex', { next })).body.next;
    } while (next);
    expect((await pull(owner)).scope).toBe('working');
  });

  it('follows changes: evicts leads that are not in play, and brings along leads other records point at', async () => {
    const { owner } = await seeded();
    const start = (await pull(owner)).cursor;

    await push(owner, [
      upsert('contacts', contact('untouched', 'Untouched Renamed', { companyId: 'co-a', company: 'Company A' })),
      upsert('companies', company('co-a', 'Company A Ltd')),
      upsert('contacts', contact('called', 'Called Renamed', { companyId: 'co-b', company: 'Company B' })),
      upsert('activities', activity('act-2', 'quiet')),
      { op: 'delete', collection: 'contacts', id: 'replied' },
    ]);
    const delta = await pull(owner, `&since=${start}&have=working`);
    expect(delta).toMatchObject({ mode: 'delta', scope: 'working' });
    const byId = Object.fromEntries(delta.records.map((record) => [`${record.collection}/${record.id}`, record]));
    expect(byId['contacts/untouched']).toMatchObject({ deleted: true, evicted: true, data: null });
    expect(byId['companies/co-a']).toMatchObject({ deleted: true, evicted: true });
    expect(byId['contacts/called']).toMatchObject({ deleted: false, data: { name: 'Called Renamed' } });
    expect(byId['contacts/called'].evicted).toBeUndefined();
    expect(byId['contacts/replied']).toMatchObject({ deleted: true });
    expect(byId['contacts/replied'].evicted).toBeUndefined();
    expect(byId['activities/act-2'].data.contactId).toBe('quiet');
    expect(byId['contacts/quiet']).toMatchObject({ deleted: false, data: { name: 'Quiet Lead' } });
    expect(byId['companies/co-f']).toMatchObject({ deleted: false, data: { name: 'Company F' } });

    const before = (await pull(owner)).cursor;
    await post(owner, '/api/leads/bulk', { ids: ['untouched'], action: 'setLeadStatus', value: 'working' });
    const promoted = await pull(owner, `&since=${before}&have=working`);
    expect(promoted.records.map((record) => [record.id, record.deleted])).toEqual([['untouched', false], ['co-a', false]]);

    const again = await pull(owner);
    expect(ids(again, 'contacts')).toEqual(['called', 'dealt', 'enrolled', 'quiet', 'untouched']);
    expect(ids(again, 'companies')).toEqual(['co-a', 'co-b', 'co-c', 'co-d', 'co-f']);
  });

  it('starts a browser again from a snapshot when its cache was built under the other scope', async () => {
    const { owner } = await seeded();
    const { cursor } = await pull(owner);
    expect((await pull(owner, `&since=${cursor}&have=full`)).mode).toBe('snapshot');
    expect((await pull(owner, `&since=${cursor}&have=working`)).mode).toBe('delta');
    expect((await pull(owner, `&since=${cursor}`)).mode).toBe('delta');
  });
});

describe('how often a workspace\'s size is measured', () => {
  it('counts the leads once an hour, not on every pull', async () => {
    const { owner, tenant } = await seeded();
    const repo = tenantRepo(env.DB, tenant.id);
    const at = new Date('2026-12-18T10:00:00.000Z');
    const later = (ms) => new Date(at.getTime() + ms);
    expect(await repo.syncScope(10, at)).toBe('full');
    const kept = await env.DB.prepare('SELECT scope_check FROM tenants WHERE id = ?1').bind(tenant.id).first();
    expect(JSON.parse(kept.scope_check)).toEqual({ threshold: 10, large: false, at: at.toISOString() });

    // The workspace grows past the size: within the hour the kept answer stands, after it the leads are counted again.
    await push(owner, Array.from({ length: 6 }, (_, n) => upsert('contacts', contact(`more-${n}`, `More ${n}`))));
    expect(await repo.syncScope(10, later(SCOPE_CHECK_MS - 1))).toBe('full');
    expect(await repo.syncScope(10, later(SCOPE_CHECK_MS))).toBe('working');
    // A different size is measured on its own, and a kept answer from the future (a clock fix) is not trusted.
    expect(await repo.syncScope(100, later(SCOPE_CHECK_MS))).toBe('full');
    expect(await repo.syncScope(10, at)).toBe('working');
  });

  it('measures again once a rebuild of the lead tables finishes', async () => {
    const { owner, tenant } = await seeded();
    const repo = tenantRepo(env.DB, tenant.id);
    expect(await repo.syncScope(2)).toBe('working');
    await env.DB.prepare('UPDATE tenants SET lead_index_ready = 0 WHERE id = ?1').bind(tenant.id).run();
    expect(await repo.syncScope(2)).toBe('full');
    let next = null;
    do {
      next = (await post(owner, '/api/leads/reindex', { next })).body.next;
    } while (next);
    const row = await env.DB.prepare('SELECT scope_check FROM tenants WHERE id = ?1').bind(tenant.id).first();
    expect(row.scope_check).toBeNull();
    expect(await repo.syncScope(2)).toBe('working');
  });
});

describe('reaching leads that are not on the device', () => {
  it('opens one lead with its company', async () => {
    const { owner } = await seeded();
    const found = (await json(await call('GET', '/api/leads/untouched', { cookie: owner }))).body;
    expect(found.records.map((record) => [record.collection, record.id, record.data.name])).toEqual([['contacts', 'untouched', 'Untouched Lead'], ['companies', 'co-a', 'Company A']]);
    expect((await call('GET', '/api/leads/nope', { cookie: owner })).status).toBe(404);
    const orbit = await tenantWithOwner('Orbit', 'arjun@gmail.com');
    expect((await call('GET', '/api/leads/untouched', { cookie: orbit.owner })).status).toBe(404);
  });

  it('finds the existing leads and companies an import should merge into', async () => {
    const { owner } = await seeded();
    const result = (await post(owner, '/api/leads/lookup', { emails: ['U@A.example', 'nobody@x.example'], names: ['quiet lead'], companies: ['company b', 'Missing Co'] })).body;
    expect(result.records.map((record) => `${record.collection}/${record.id}`).sort()).toEqual(['companies/co-a', 'companies/co-b', 'companies/co-f', 'contacts/quiet', 'contacts/untouched']);
    expect((await post(owner, '/api/leads/lookup', {})).body.records).toEqual([]);
    const orbit = await tenantWithOwner('Orbit', 'arjun@gmail.com');
    expect((await post(orbit.owner, '/api/leads/lookup', { emails: ['u@a.example'], companies: ['Company B'] })).body.records).toEqual([]);
  });

  it('undoes an import on the server, keeping worked leads and companies still in use', async () => {
    const { owner } = await seeded();
    const member = await addMember(owner, 'ravi@gmail.com');
    await push(owner, [
      upsert('companies', company('co-new', 'New Co', { importBatchId: 'batch-1' })),
      upsert('companies', company('co-kept', 'Kept Co', { importBatchId: 'batch-1' })),
      upsert('contacts', contact('imp-1', 'Import One', { companyId: 'co-new', company: 'New Co', importBatchId: 'batch-1' })),
      upsert('contacts', contact('imp-2', 'Import Two', { companyId: 'co-kept', company: 'Kept Co', importBatchId: 'batch-1' })),
      upsert('contacts', contact('imp-3', 'Import Three', { companyId: 'co-a', company: 'Company A', importBatchId: 'batch-1' })),
      upsert('contacts', contact('other', 'Other Batch', { importBatchId: 'batch-2' })),
      upsert('activities', activity('act-imp', 'imp-2')),
    ]);
    expect((await post(member, '/api/leads/undo-import', { batchId: 'batch-1' })).status).toBe(403);
    expect((await post(owner, '/api/leads/undo-import', {})).body.error).toBe('bad_batch');

    const undone = await post(owner, '/api/leads/undo-import', { batchId: 'batch-1' });
    expect(undone.body).toMatchObject({ removed: 2, kept: 1, companies: 1 });
    const all = (await json(await call('GET', '/api/data', { cookie: owner }))).body.records;
    const names = (collection) => all.filter((record) => record.collection === collection).map((record) => record.data.name).sort();
    expect(names('contacts')).toEqual(expect.arrayContaining(['Import Two', 'Other Batch', 'Untouched Lead']));
    expect(names('contacts')).not.toEqual(expect.arrayContaining(['Import One']));
    expect(names('contacts')).not.toEqual(expect.arrayContaining(['Import Three']));
    expect(names('companies')).toEqual(expect.arrayContaining(['Kept Co', 'Company A']));
    expect(names('companies')).not.toEqual(expect.arrayContaining(['New Co']));
    expect((await json(await call('GET', `/api/leads?f=${encodeURIComponent(JSON.stringify({ importBatch: 'batch-1' }))}`, { cookie: owner }))).body.total).toBe(1);
    expect((await post(owner, '/api/leads/undo-import', { batchId: 'batch-1' })).body).toMatchObject({ removed: 0, kept: 1, companies: 0 });
  });
});
