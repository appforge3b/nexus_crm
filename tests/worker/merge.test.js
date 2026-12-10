import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetGoogleKeyCache } from '../../server/google.js';
import { addMember, call, contact, google, json, tenantWithOwner } from './helpers.js';

beforeEach(() => {
  resetGoogleKeyCache();
  google.tokenFor = null;
});

const push = async (cookie, ops) => (await json(await call('POST', '/api/changes', { cookie, body: { ops } }))).body;
const upsert = (data, extra = {}) => ({ op: 'upsert', collection: 'contacts', id: data.id, data, ...extra });
const stored = async (id) => JSON.parse((await env.DB.prepare("SELECT data FROM records WHERE collection = 'contacts' AND id = ?1").bind(id).first()).data);
async function bulk(cookie, body) {
  const response = await json(await call('POST', '/api/leads/bulk', { cookie, body }));
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  expect(response.body.updated).toBe(1);
}

async function workspace() {
  const { owner } = await tenantWithOwner('Next Website', 'owner@gmail.com');
  const rep = await addMember(owner, 'rep@gmail.com', 'member');
  const members = (await json(await call('GET', '/api/members', { cookie: owner }))).body.members;
  const ownerId = members.find((member) => member.email === 'owner@gmail.com').userId;
  const lead = contact('c1', 'Asha Rao', { notes: 'first note', tags: ['t-old'] });
  const created = await push(rep, [upsert(lead)]);
  return { owner, rep, ownerId, lead, version: created.results[0].version };
}

describe('a save made on an out-of-date copy', () => {
  it('keeps a bulk do-not-contact, owner and tag when a rep then edits a note on the old copy', async () => {
    const { owner, rep, ownerId, lead, version } = await workspace();
    await bulk(owner, { ids: ['c1'], action: 'setDoNotContact', value: true });
    await bulk(owner, { ids: ['c1'], action: 'assign', ownerId });
    await push(owner, [{ op: 'upsert', collection: 'tags', id: 't-new', data: { id: 't-new', name: 'New', color: '#6366f1' } }]);
    await bulk(owner, { ids: ['c1'], action: 'addTag', value: 't-new' });

    const result = await push(rep, [upsert({ ...lead, notes: 'called, no answer' }, { baseVersion: version, fields: ['notes'] })]);
    expect(result.merged).toEqual([{ collection: 'contacts', id: 'c1' }]);
    expect(result.conflicts).toEqual([]);

    const saved = await stored('c1');
    expect(saved).toMatchObject({ notes: 'called, no answer', doNotContact: true, ownerId });
    expect(saved.tags.sort()).toEqual(['t-new', 't-old']);
    const indexed = await env.DB.prepare("SELECT do_not_contact, owner_id FROM lead_index WHERE contact_id = 'c1'").first();
    expect(indexed).toEqual({ do_not_contact: 1, owner_id: ownerId });
  });

  it('never lets a stale whole-record save clear do-not-contact, even from a client that lists no fields', async () => {
    const { owner, rep, lead, version } = await workspace();
    await bulk(owner, { ids: ['c1'], action: 'setDoNotContact', value: true });

    const result = await push(rep, [upsert({ ...lead, notes: 'old client' }, { baseVersion: version })]);
    expect(result.conflicts).toEqual([{ collection: 'contacts', id: 'c1' }]);
    expect(await stored('c1')).toMatchObject({ notes: 'old client', doNotContact: true });

    const explicit = await push(rep, [upsert({ ...lead, doNotContact: false }, { baseVersion: version, fields: ['doNotContact'] })]);
    expect(explicit.merged).toHaveLength(1);
    expect((await stored('c1')).doNotContact).toBe(true);
  });

  it('lets an up-to-date save lift do-not-contact', async () => {
    const { owner, rep, lead } = await workspace();
    await bulk(owner, { ids: ['c1'], action: 'setDoNotContact', value: true });
    const current = await env.DB.prepare("SELECT version FROM records WHERE collection = 'contacts' AND id = 'c1'").first();
    const result = await push(rep, [upsert({ ...(await stored('c1')), doNotContact: false }, { baseVersion: current.version, fields: ['doNotContact'] })]);
    expect(result.merged).toEqual([]);
    expect((await stored('c1')).doNotContact).toBe(false);
    expect(lead.id).toBe('c1');
  });

  it('merges campaign progress and tags from both sides', async () => {
    const { owner, rep, lead, version } = await workspace();
    await push(owner, [upsert({ ...lead, tags: ['t-old', 't-admin'], outreach: { campA: { step: 0, state: 'active' } } }, { baseVersion: version })]);

    const result = await push(rep, [upsert(
      { ...lead, tags: ['t-old', 't-rep'], outreach: { campB: { step: 2, state: 'active' } }, leadStatus: 'working' },
      { baseVersion: version, fields: ['tags', 'outreach', 'leadStatus'] },
    )]);
    expect(result.merged).toHaveLength(1);
    const saved = await stored('c1');
    expect(saved.tags.sort()).toEqual(['t-admin', 't-old', 't-rep']);
    expect(saved.outreach).toEqual({ campA: { step: 0, state: 'active' }, campB: { step: 2, state: 'active' } });
    expect(saved.leadStatus).toBe('working');
  });

  it('merges an import into a lead it never held a version for, keeping what was recorded since the preview', async () => {
    const { owner, rep, lead } = await workspace();
    await push(rep, [upsert({ ...lead, phone: '+1 555 0100', notes: 'spoke to the administrator' }, { baseVersion: 1, fields: ['phone', 'notes'] })]);

    const fromPreview = { ...lead, title: 'Administrator', tags: ['t-old', 't-import'] };
    const result = await push(owner, [upsert(fromPreview, { baseVersion: null, fields: ['title', 'tags'] })]);
    expect(result.merged).toHaveLength(1);
    const saved = await stored('c1');
    expect(saved).toMatchObject({ title: 'Administrator', phone: '+1 555 0100', notes: 'spoke to the administrator' });
    expect(saved.tags.sort()).toEqual(['t-import', 't-old']);
  });

  it('saves an up-to-date change whole, and rejects a malformed field list', async () => {
    const { rep, lead, version } = await workspace();
    const fresh = await push(rep, [upsert({ ...lead, notes: 'second note' }, { baseVersion: version, fields: ['notes'] })]);
    expect(fresh).toMatchObject({ merged: [], conflicts: [], rejected: [] });
    expect((await stored('c1')).notes).toBe('second note');

    const bad = await push(rep, [upsert({ ...lead, notes: 'x' }, { baseVersion: version, fields: 'notes' })]);
    expect(bad.rejected).toHaveLength(1);
    expect((await stored('c1')).notes).toBe('second note');
  });
});
