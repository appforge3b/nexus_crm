import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetGoogleKeyCache } from '../../server/google.js';
import { addMember, call, contact, google, json, tenantWithOwner } from './helpers.js';

beforeEach(() => {
  resetGoogleKeyCache();
  google.tokenFor = null;
});

const COUNT = 4500; // more than two pages of 2,000
const post = async (cookie, body = {}) => (await json(await call('POST', '/api/leads/reindex', { cookie, body }))).body;
const leads = async (cookie) => (await json(await call('GET', '/api/leads?limit=1', { cookie }))).body;
const tenantRow = (id) => env.DB.prepare('SELECT lead_index_ready AS ready, lead_index_cursor AS position FROM tenants WHERE id = ?1').bind(id).first();
const indexed = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM lead_index').first()).n;

/** A workspace from before the lead tables: records present, nothing indexed, not marked ready. */
async function legacyWorkspace() {
  const { owner, tenant } = await tenantWithOwner('Legacy', 'owner@gmail.com');
  const member = await addMember(owner, 'rep@gmail.com', 'member');
  const insert = env.DB.prepare(`INSERT INTO records (tenant_id, collection, id, data, version, seq, updated_at, deleted)
    SELECT ?1, 'contacts', json_extract(value, '$.id'), value, 1, 1, '2026-11-01T00:00:00.000Z', 0 FROM json_each(?2)`);
  for (let start = 0; start < COUNT; start += 1500) {
    const rows = Array.from({ length: Math.min(1500, COUNT - start) }, (_, i) => contact(`c${String(start + i).padStart(5, '0')}`, `Lead ${start + i}`));
    await insert.bind(tenant.id, JSON.stringify(rows)).run();
  }
  await env.DB.prepare('UPDATE tenants SET lead_index_ready = 0, seq = 1 WHERE id = ?1').bind(tenant.id).run();
  return { owner, member, tenant };
}

describe('rebuilding the lead index', () => {
  it('reports a half-built index as unfinished, and resumes where it stopped for whoever calls next', async () => {
    const { owner, member, tenant } = await legacyWorkspace();

    // One edit lands before anyone opens Outreach: the index has a single row, but it is not complete.
    await call('POST', '/api/changes', { cookie: member, body: { ops: [{ op: 'upsert', collection: 'contacts', id: 'c00007', data: contact('c00007', 'Edited Lead') }] } });
    expect(await indexed()).toBe(1);
    expect(await leads(owner)).toMatchObject({ total: 1, needsIndex: true });

    // The first browser does one page and is closed.
    const first = await post(owner);
    expect(first.next).toEqual({ kind: 'contacts', after: 'c01999' });
    expect(await tenantRow(tenant.id)).toMatchObject({ ready: 0 });
    expect(await leads(owner)).toMatchObject({ total: 2000, needsIndex: true });

    // Someone else carries on from the server's position, whatever they send.
    let next = await post(member, { next: null });
    expect(next.next).toEqual({ kind: 'contacts', after: 'c03999' });
    for (let rounds = 0; next.next && rounds < 10; rounds += 1) next = await post(member, { next: null });
    expect(next.next).toBeNull();

    expect(await indexed()).toBe(COUNT);
    expect(await tenantRow(tenant.id)).toEqual({ ready: 1, position: null });
    expect(await leads(owner)).toMatchObject({ total: COUNT, needsIndex: false });
  });

  it('cannot be marked complete by a caller that claims to be at the end', async () => {
    const { member, tenant } = await legacyWorkspace();
    const forged = await post(member, { next: { kind: 'activities', after: '￿' } });
    expect(forged.next).toEqual({ kind: 'contacts', after: 'c01999' });
    expect(await tenantRow(tenant.id)).toMatchObject({ ready: 0 });
    expect(await indexed()).toBe(2000);
  });

  it('lets admins start again from the beginning, and members not', async () => {
    const { owner, member } = await legacyWorkspace();
    await post(owner);
    expect((await call('POST', '/api/leads/reindex', { cookie: member, body: { restart: true } })).status).toBe(403);
    const again = await post(owner, { restart: true });
    expect(again.next).toEqual({ kind: 'contacts', after: 'c01999' });
  });
});
