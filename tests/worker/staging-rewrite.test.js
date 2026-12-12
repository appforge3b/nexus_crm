import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  READ_CONTACTS_SQL, STALE_INDEX_SQL, WAITING_SQL, inlineStatement, planRewrite, refreshTransactions, rewriteTransactions, transactionSql,
} from '../../scripts/staging-rewrite-plan.mjs';
import { call, contact, json, tenantWithOwner } from './helpers.js';

const TO = 'test.nexus2027@gmail.com';
const post = async (cookie, path, body) => json(await call('POST', path, { cookie, body }));
const get = async (cookie, path) => json(await call('GET', path, { cookie }));
const upsert = (collection, data) => ({ op: 'upsert', collection, id: data.id, data });
const record = async (tenantId, id) => {
  const row = await env.DB.prepare("SELECT data, version, seq, updated_by FROM records WHERE tenant_id = ?1 AND collection = 'contacts' AND id = ?2").bind(tenantId, id).first();
  return { ...JSON.parse(row.data), version: row.version, seq: row.seq, updatedBy: row.updated_by };
};
const indexEmail = async (tenantId, id) => (await env.DB.prepare('SELECT email FROM lead_index WHERE tenant_id = ?1 AND contact_id = ?2').bind(tenantId, id).first()).email;
const seq = async (tenantId) => (await env.DB.prepare('SELECT seq FROM tenants WHERE id = ?1').bind(tenantId).first()).seq;
const read = async () => (await env.DB.prepare(READ_CONTACTS_SQL).all()).results;

/** Runs the transactions as the command would: each one's .sql file, statement by statement, in one batch. */
async function apply(transactions) {
  for (const transaction of transactions) {
    const statements = transactionSql(transaction).trim().split(';\n').map((sql) => sql.replace(/;$/, '')).filter(Boolean);
    await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));
  }
}

/** Two staging workspaces with leads of every kind. */
async function staging() {
  const a = await tenantWithOwner('Staging A', 'owner-a@gmail.com', 'tnt_staging_a');
  const b = await tenantWithOwner('Staging B', 'owner-b@gmail.com', 'tnt_staging_b');
  const lead = (id, email, createdAt, extra = {}) => upsert('contacts', contact(id, `Lead ${id}`, { email, createdAt, company: "O'Brien & Co", ...extra }));
  await post(a.owner, '/api/changes', { ops: [
    lead('a1', 'jane@realclinic.example', '2026-12-01T10:00:00.000Z'),
    lead('a2', '', '2026-12-01T11:00:00.000Z'),
    lead('a3', 'Ravi.Shah@Dentist.example', '2026-12-01T09:00:00.000Z'),
    lead('a4', 'info@agency.example', '2026-12-02T09:00:00.000Z'),
  ] });
  await post(b.owner, '/api/changes', { ops: [
    lead('b1', 'office@care.example', '2026-12-01T09:30:00.000Z'),
    lead('b2', 'x@y.example', '2026-12-03T09:00:00.000Z'),
  ] });
  return { a, b, tenants: { a: a.tenant.id, b: b.tenant.id } };
}

describe('rewriting staging lead emails to the test inbox', () => {
  it('numbers every lead with an email in created order, across workspaces, and leaves blank ones blank', async () => {
    const { tenants } = await staging();
    const plan = planRewrite(await read(), TO);
    expect(plan).toMatchObject({ total: 6, blank: 1, kept: 0 });
    expect(plan.changes.map((change) => [change.id, change.to])).toEqual([
      ['a3', 'test.nexus2027+0001@gmail.com'], ['b1', 'test.nexus2027+0002@gmail.com'], ['a1', 'test.nexus2027+0003@gmail.com'],
      ['a4', 'test.nexus2027+0004@gmail.com'], ['b2', 'test.nexus2027+0005@gmail.com'],
    ]);
    const before = { seqA: await seq(tenants.a), a1: await record(tenants.a, 'a1') };
    await apply(rewriteTransactions(plan.changes, new Date('2026-12-13T09:00:00.000Z')));

    const a1 = await record(tenants.a, 'a1');
    expect(a1).toMatchObject({ email: 'test.nexus2027+0003@gmail.com', company: "O'Brien & Co", updatedAt: '2026-12-13T09:00:00.000Z', version: before.a1.version + 1, updatedBy: 'script:staging-rewrite-emails' });
    expect(await seq(tenants.a)).toBe(before.seqA + 1);
    expect(a1.seq).toBe(before.seqA + 1);
    expect((await record(tenants.a, 'a2')).email).toBe('');
    expect(await indexEmail(tenants.a, 'a3')).toBe('test.nexus2027+0001@gmail.com');
    expect(await indexEmail(tenants.b, 'b2')).toBe('test.nexus2027+0005@gmail.com');
    // The leads grid's search finds the new address and no longer the old one.
    const fts = async (term) => (await env.DB.prepare('SELECT COUNT(*) AS n FROM lead_fts WHERE lead_fts MATCH ?1').bind(term).first()).n;
    expect(await fts('"realclinic"')).toBe(0);
    expect(await fts('"nexus2027"')).toBe(5);
    const emails = (await read()).map((row) => row.email).filter(Boolean);
    expect(new Set(emails).size).toBe(emails.length);
  });

  it('lets signed-in browsers pull the change, as after any other write', async () => {
    const { a, tenants } = await staging();
    const cursor = (await get(a.owner, '/api/data')).body.cursor;
    await apply(rewriteTransactions(planRewrite(await read(), TO).changes));
    const delta = (await get(a.owner, `/api/data?since=${cursor}`)).body;
    expect(delta.mode).toBe('delta');
    expect(delta.records.filter((item) => item.collection === 'contacts').map((item) => [item.id, item.data.email]).sort()).toEqual([
      ['a1', 'test.nexus2027+0003@gmail.com'], ['a3', 'test.nexus2027+0001@gmail.com'], ['a4', 'test.nexus2027+0004@gmail.com'],
    ]);
    expect(await seq(tenants.a)).toBe(delta.cursor);
  });

  it('changes nothing when run again, and numbers only leads added since', async () => {
    const { a, tenants } = await staging();
    await apply(rewriteTransactions(planRewrite(await read(), TO).changes));
    const again = planRewrite(await read(), TO);
    expect(again).toMatchObject({ kept: 5, blank: 1, changes: [] });
    expect(rewriteTransactions(again.changes)).toEqual([]);

    await post(a.owner, '/api/changes', { ops: [upsert('contacts', contact('a5', 'Lead a5', { email: 'new@lead.example', createdAt: '2026-11-01T00:00:00.000Z' }))] });
    const later = planRewrite(await read(), TO);
    expect(later.changes).toEqual([expect.objectContaining({ id: 'a5', to: 'test.nexus2027+0006@gmail.com' })]);
    await apply(rewriteTransactions(later.changes));
    expect((await record(tenants.a, 'a5')).email).toBe('test.nexus2027+0006@gmail.com');
  });

  it('gives a second lead holding the same test address a number of its own', async () => {
    const { a, tenants } = await staging();
    await post(a.owner, '/api/changes', { ops: [
      upsert('contacts', contact('c1', 'Copy one', { email: 'test.nexus2027+0007@gmail.com', createdAt: '2026-10-01T00:00:00.000Z' })),
      upsert('contacts', contact('c2', 'Copy two', { email: 'TEST.NEXUS2027+0007@gmail.com', createdAt: '2026-10-02T00:00:00.000Z' })),
    ] });
    const plan = planRewrite(await read(), TO);
    expect(plan.kept).toBe(1);
    expect(plan.changes.find((change) => change.id === 'c2').to).toBe('test.nexus2027+0008@gmail.com');
    await apply(rewriteTransactions(plan.changes));
    const emails = (await read()).map((row) => String(row.email).toLowerCase()).filter(Boolean);
    expect(new Set(emails).size).toBe(emails.length);
    expect((await record(tenants.a, 'c1')).email).toBe('test.nexus2027+0007@gmail.com');
  });

  it('leaves a lead that someone changed after the read, for the next run', async () => {
    const { a, tenants } = await staging();
    const plan = planRewrite(await read(), TO);
    await post(a.owner, '/api/changes', { ops: [upsert('contacts', contact('a1', 'Lead a1', { email: 'edited@meanwhile.example', createdAt: '2026-12-01T10:00:00.000Z' }))] });
    await apply(rewriteTransactions(plan.changes));
    expect((await record(tenants.a, 'a1')).email).toBe('edited@meanwhile.example');
    expect(planRewrite(await read(), TO).changes.map((change) => change.id)).toEqual(['a1']);
  });

  it('puts the lead index right when a run stopped after writing the records', async () => {
    const { tenants } = await staging();
    const [rewrite] = rewriteTransactions(planRewrite(await read(), TO).changes.filter((change) => change.tenantId === tenants.a));
    // Only the record updates ran: the index refresh after them did not.
    await env.DB.batch(rewrite.statements.slice(0, 2).map((statement) => env.DB.prepare(inlineStatement(statement))));
    const stale = (await env.DB.prepare(STALE_INDEX_SQL).all()).results;
    expect(stale.map((row) => row.id).sort()).toEqual(['a1', 'a3', 'a4']);
    expect(planRewrite(await read(), TO).changes.filter((change) => change.tenantId === tenants.a)).toEqual([]);
    await apply(refreshTransactions(stale));
    expect((await env.DB.prepare(STALE_INDEX_SQL).all()).results).toEqual([]);
    expect(await indexEmail(tenants.a, 'a1')).toBe('test.nexus2027+0003@gmail.com');
  });

  it('counts the emails waiting to send, and touches no mail history, replies, never-contact list or accounts', async () => {
    const { a, tenants } = await staging();
    await env.DB.prepare(`INSERT INTO mailboxes (id, tenant_id, user_id, email, token_enc, ramp_start, history_id, created_at)
      SELECT 'mbx', ?1, user_id, 'puja@out.example', 'x', '2026-01-01', '1', '2026-01-01T00:00:00.000Z' FROM memberships WHERE tenant_id = ?1 LIMIT 1`).bind(tenants.a).run();
    await env.DB.prepare(`INSERT INTO mail_messages (id, tenant_id, mailbox_id, contact_id, campaign_id, step_index, to_email, subject, body, status, approved_by, approved_at, scheduled_for)
      SELECT 'eml1', ?1, 'mbx', 'a1', 'camp1', 0, 'jane@realclinic.example', 's', 'b', 'scheduled', user_id, '2026-12-10T00:00:00.000Z', '2026-12-14T13:00:00.000Z'
      FROM memberships WHERE tenant_id = ?1 LIMIT 1`).bind(tenants.a).run();
    await post(a.owner, '/api/changes', { ops: [{ op: 'settings', data: { suppression: ['jane@realclinic.example'] } }] });
    expect((await env.DB.prepare(WAITING_SQL).first()).waiting).toBe(1);
    const sqlText = rewriteTransactions(planRewrite(await read(), TO).changes).map(transactionSql).join('\n');
    for (const table of ['mail_messages', 'mail_replies', 'tenant_settings', 'users', 'memberships', 'mailboxes']) expect(sqlText).not.toMatch(new RegExp(`\\b${table}\\b`));
    await apply(rewriteTransactions(planRewrite(await read(), TO).changes));
    expect((await env.DB.prepare("SELECT to_email FROM mail_messages WHERE id = 'eml1'").first()).to_email).toBe('jane@realclinic.example');
    expect((await get(a.owner, '/api/data')).body.settings.suppression).toEqual(['jane@realclinic.example']);
  });
});
