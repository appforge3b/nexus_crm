import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetGoogleKeyCache } from '../../server/google.js';
import { addMember, call, contact, google, json, tenantWithOwner } from './helpers.js';

beforeEach(() => {
  resetGoogleKeyCache();
  google.tokenFor = null;
});

const post = async (cookie, path, body) => json(await call('POST', path, { cookie, body }));
const bulk = (cookie, body) => post(cookie, '/api/leads/bulk', body);
const upsert = (collection, data) => ({ op: 'upsert', collection, id: data.id, data });
const stored = async (id) => {
  const row = await env.DB.prepare("SELECT data, deleted FROM records WHERE collection = 'contacts' AND id = ?1").bind(id).first();
  return row.deleted ? null : JSON.parse(row.data);
};

async function workspace(count = 3) {
  const { owner } = await tenantWithOwner('Next Website', 'owner@gmail.com');
  const rep = await addMember(owner, 'rep@gmail.com', 'member');
  const members = (await json(await call('GET', '/api/members', { cookie: owner }))).body.members;
  const idOf = (email) => members.find((member) => member.email === email).userId;
  const leads = Array.from({ length: count }, (_, i) => contact(`c${i}`, `Lead ${i}`, { importBatchId: 'batch-1' }));
  for (let start = 0; start < leads.length; start += 400) {
    await post(owner, '/api/changes', { ops: leads.slice(start, start + 400).map((lead) => upsert('contacts', lead)) });
  }
  return { owner, rep, repId: idOf('rep@gmail.com'), ownerId: idOf('owner@gmail.com') };
}

describe('what a member may change in bulk', () => {
  it('lets a member claim leads, tag them and mark do-not-contact, a screenful at a time', async () => {
    const { rep, repId } = await workspace();
    expect((await bulk(rep, { ids: ['c0', 'c1'], action: 'assign', ownerId: repId })).body.updated).toBe(2);
    expect((await bulk(rep, { ids: ['c0'], action: 'setDoNotContact', value: true })).body.updated).toBe(1);
    expect((await bulk(rep, { ids: ['c1'], action: 'setLeadStatus', value: 'working' })).body.updated).toBe(1);
    expect(await stored('c0')).toMatchObject({ ownerId: repId, doNotContact: true });
  });

  it('keeps workspace-wide changes for admins', async () => {
    const { owner, rep, ownerId } = await workspace(250);
    await bulk(owner, { ids: ['c0'], action: 'setDoNotContact', value: true });
    await post(owner, '/api/changes', { ops: [upsert('campaigns', { id: 'camp1', name: 'Wave', status: 'active', steps: [] })] });
    const entry = { step: 0, state: 'active', nextDueAt: '2026-12-11', enrolledAt: '2026-12-10T09:00:00.000Z', wave: 1 };

    const refused = [
      await bulk(rep, { filter: {}, action: 'setLeadStatus', value: 'working' }),
      await bulk(rep, { ids: ['c1'], action: 'assign', ownerId }),
      await bulk(rep, { ids: ['c1'], action: 'assign', ownerId: null }),
      await bulk(rep, { ids: ['c0'], action: 'setDoNotContact', value: false }),
      await bulk(rep, { ids: ['c1'], action: 'enroll', value: 'camp1', entry }),
    ];
    expect(refused.map((response) => response.status)).toEqual([403, 403, 403, 403, 403]);
    expect(await stored('c0')).toMatchObject({ doNotContact: true });
    expect((await stored('c1')).leadStatus).toBeUndefined();

    expect((await bulk(owner, { filter: {}, action: 'setLeadStatus', value: 'working' })).body.updated).toBe(250);
    expect((await bulk(owner, { ids: ['c0'], action: 'setDoNotContact', value: false })).body.updated).toBe(1);
  });

  it('stores only the known enrolment fields on each lead', async () => {
    const { owner } = await workspace();
    await post(owner, '/api/changes', { ops: [upsert('campaigns', { id: 'camp1', name: 'Wave', status: 'active', steps: [] })] });
    const entry = { step: 0, state: 'active', nextDueAt: '2026-12-11', enrolledAt: '2026-12-10T09:00:00.000Z', wave: 2, junk: 'x'.repeat(5000), nested: { a: 1 } };
    expect((await bulk(owner, { ids: ['c1'], action: 'enroll', value: 'camp1', entry })).body.updated).toBe(1);
    expect((await stored('c1')).outreach.camp1).toEqual({ step: 0, state: 'active', nextDueAt: '2026-12-11', enrolledAt: '2026-12-10T09:00:00.000Z', wave: 2 });
  });
});

describe('undoing an import', () => {
  it('removes only leads that are exactly as the import left them', async () => {
    const { owner } = await workspace(4);
    await bulk(owner, { ids: ['c0'], action: 'setDoNotContact', value: true });
    const c1 = await stored('c1');
    await post(owner, '/api/changes', { ops: [{ ...upsert('contacts', { ...c1, notes: 'asked us to call back in March' }), baseVersion: 1, fields: ['notes'] }] });

    const undone = await post(owner, '/api/leads/undo-import', { batchId: 'batch-1' });
    expect(undone.body).toMatchObject({ removed: 2, kept: 2, more: false });
    expect(await stored('c0')).toMatchObject({ doNotContact: true });
    expect(await stored('c1')).toMatchObject({ notes: 'asked us to call back in March' });
    expect(await stored('c2')).toBeNull();
    expect(await stored('c3')).toBeNull();
  });
});

describe('carrying tag and company changes through to every lead', () => {
  it('removes a deleted tag, renames a company and clears a deleted company on leads the browser does not hold', async () => {
    const { owner, rep } = await tenantWithOwner('Next Website', 'owner@gmail.com').then(async (made) => ({ ...made, rep: await addMember(made.owner, 'rep@gmail.com', 'member') }));
    const other = await tenantWithOwner('Other Co', 'other@gmail.com');
    const lead = (id, extra) => contact(id, `Lead ${id}`, { companyId: 'co1', company: 'Old Name', tags: ['t1', 't2'], ...extra });
    await post(owner, '/api/changes', { ops: [
      upsert('tags', { id: 't1', name: 'One', color: '#6366f1' }), upsert('tags', { id: 't2', name: 'Two', color: '#14b8a6' }),
      upsert('companies', { id: 'co1', name: 'Old Name' }),
      upsert('contacts', lead('a')), upsert('contacts', lead('b')), upsert('contacts', lead('c', { companyId: 'co2', company: 'Elsewhere', tags: ['t2'] })),
    ] });
    await post(other.owner, '/api/changes', { ops: [upsert('contacts', lead('a'))] });

    expect((await post(rep, '/api/leads/cascade', { kind: 'tagRemoved', tagId: 't1' })).body.updated).toBe(2);
    expect((await post(rep, '/api/leads/cascade', { kind: 'companyRenamed', companyId: 'co1', name: '  New   Name ' })).body.updated).toBe(2);
    const rows = async () => (await env.DB.prepare("SELECT tenant_id, id, data FROM records WHERE collection = 'contacts' ORDER BY tenant_id, id").all()).results.map((row) => ({ tenant: row.tenant_id, ...JSON.parse(row.data) }));
    let all = await rows();
    const mine = all.filter((row) => row.tenant !== other.tenant.id);
    expect(mine.map((row) => [row.id, row.company, row.tags])).toEqual([['a', 'New Name', ['t2']], ['b', 'New Name', ['t2']], ['c', 'Elsewhere', ['t2']]]);
    expect(all.find((row) => row.tenant === other.tenant.id)).toMatchObject({ company: 'Old Name', tags: ['t1', 't2'] });
    const search = (await json(await call('GET', `/api/leads?f=${encodeURIComponent(JSON.stringify({ q: 'new name' }))}`, { cookie: owner }))).body;
    expect(search.total).toBe(2);

    expect((await post(owner, '/api/leads/cascade', { kind: 'companyRemoved', companyId: 'co1' })).body.updated).toBe(2);
    all = await rows();
    expect(all.filter((row) => row.id !== 'c' && row.tenant !== other.tenant.id).map((row) => [row.company, row.companyId])).toEqual([['', null], ['', null]]);
    expect((await post(owner, '/api/leads/cascade', { kind: 'nope' })).status).toBe(400);
    expect((await post(owner, '/api/leads/cascade', { kind: 'companyRenamed', companyId: 'co1', name: ' ' })).status).toBe(400);
  });
});

describe('bulk do-not-contact', () => {
  it('stops the lead in the campaigns it was active or paused in', async () => {
    const { owner } = await tenantWithOwner('Next Website', 'owner@gmail.com');
    const outreach = {
      a: { step: 1, state: 'active', nextDueAt: '2026-12-12' },
      b: { step: 0, state: 'paused', nextDueAt: '2026-12-15' },
      c: { step: 3, state: 'finished', nextDueAt: null },
    };
    await post(owner, '/api/changes', { ops: [upsert('contacts', contact('c1', 'In campaigns', { outreach })), upsert('contacts', contact('c2', 'No campaigns'))] });
    expect((await bulk(owner, { ids: ['c1', 'c2'], action: 'setDoNotContact', value: true })).body.updated).toBe(2);

    expect(await stored('c1')).toMatchObject({
      doNotContact: true,
      outreach: {
        a: { step: 1, state: 'stopped', nextDueAt: null, stoppedReason: 'do_not_contact' },
        b: { step: 0, state: 'stopped', nextDueAt: null, stoppedReason: 'do_not_contact' },
        c: { step: 3, state: 'finished', nextDueAt: null },
      },
    });
    expect(await stored('c2')).toMatchObject({ doNotContact: true });
    const { results } = await env.DB.prepare("SELECT campaign_id, state FROM lead_campaigns WHERE contact_id = 'c1' ORDER BY campaign_id").all();
    expect(results).toEqual([{ campaign_id: 'a', state: 'stopped' }, { campaign_id: 'b', state: 'stopped' }, { campaign_id: 'c', state: 'finished' }]);
  });
});
