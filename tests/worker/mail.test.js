import { env } from 'cloudflare:test';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../../server/app.js';
import { encryptText } from '../../server/crypto.js';
import { resetGoogleKeyCache } from '../../server/google.js';
import { GMAIL_API, OTHER_APP, TOKEN_URL } from '../../server/mail/gmail.js';
import { DEFAULT_WINDOW, capFor, zoned } from '../../server/mail/schedule.js';
import { mailboxRow } from '../../server/mail/store.js';
import { runMailJobs } from '../../server/mail/run.js';
import { tenantRepo } from '../../server/repo.js';
import { connectMailbox, mailSettings, saveMailSettings } from '../../server/mail/store.js';
import { ORIGIN, addMember, call, claimsFor, contact, cookiesFrom, google, json, signIdToken, tenantWithOwner } from './helpers.js';

// Sending times depend on the clock: late in the sending window fewer emails fit today, and on a weekend none do.
// The whole file runs at one fixed moment, a Monday an hour before the window opens (07:00 in New York), so a
// result never depends on when the tests run. Only Date is fixed; timers run as usual.
const FIXED_NOW = new Date('2026-12-14T12:00:00Z');
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(FIXED_NOW);
});
afterAll(() => { vi.useRealTimers(); });

beforeEach(() => {
  resetGoogleKeyCache();
  google.tokenFor = null;
});

const post = async (cookie, path, body) => json(await call('POST', path, { cookie, body }));
const upsert = (collection, data) => ({ op: 'upsert', collection, id: data.id, data });
const record = async (collection, id) => {
  const row = await env.DB.prepare('SELECT data FROM records WHERE collection = ?1 AND id = ?2 AND deleted = 0').bind(collection, id).first();
  return row ? JSON.parse(row.data) : null;
};
const message = (id) => env.DB.prepare('SELECT * FROM mail_messages WHERE id = ?1').bind(id).first();
const activities = async () => (await env.DB.prepare("SELECT data FROM records WHERE collection = 'activities' AND deleted = 0").all()).results.map((row) => JSON.parse(row.data));

const steps = [
  { dayOffset: 0, channel: 'email', subject: 'A question about {company}', body: 'Hi {firstName}', instructions: '' },
  { dayOffset: 3, channel: 'email', subject: '', body: 'Following up', instructions: '' },
  { dayOffset: 7, channel: 'call', subject: '', body: 'Call', instructions: '' },
];
const entry = (step = 0) => ({ step, state: 'active', nextDueAt: '2026-12-10', enrolledAt: '2026-12-10T09:00:00.000Z', wave: 1 });
const draft = { contactId: 'c1', campaignId: 'camp1', subject: 'A question about Acme Care', body: 'Hi Asha,\n\nOne idea for your site: https://example.org\n\nPuja' };

/** A workspace with an owner and a rep, one running campaign, two leads owned by the rep, and the rep's mailbox. */
async function workspace({ mailbox = true, settings = true } = {}) {
  const { owner, tenant } = await tenantWithOwner('Next Website', 'owner@gmail.com');
  const rep = await addMember(owner, 'rep@gmail.com', 'member');
  const members = (await json(await call('GET', '/api/members', { cookie: owner }))).body.members;
  const repId = members.find((member) => member.email === 'rep@gmail.com').userId;
  await post(owner, '/api/changes', { ops: [
    upsert('campaigns', { id: 'camp1', name: '504 wave 1', status: 'active', steps }),
    upsert('contacts', contact('c1', 'Asha Rao', { email: 'asha@acme.example', company: 'Acme Care', ownerId: repId, outreach: { camp1: entry() } })),
    upsert('contacts', contact('c2', 'Ravi Shah', { email: 'ravi@bright.example', ownerId: repId, outreach: { camp1: entry() } })),
    upsert('contacts', contact('c3', 'Unowned', { email: 'x@nobody.example', outreach: { camp1: entry() } })),
  ] });
  if (settings) await call('PATCH', '/api/mail/settings', { cookie: owner, body: { postalAddress: '1 Main St, Austin, TX 78701' } });
  if (mailbox) {
    await env.DB.prepare(`INSERT INTO mailboxes (id, tenant_id, user_id, email, token_enc, ramp_start, history_id, created_at)
      VALUES ('mbx1', ?1, ?2, 'puja@out.example', ?3, '2026-01-01', '100', '2026-01-01T00:00:00.000Z')`)
      .bind(tenant.id, repId, await encryptText(env.MAILBOX_KEY, 'refresh-1')).run();
  }
  return { owner, rep, repId, tenantId: tenant.id };
}

/** Pretend Gmail: records what was sent and serves whatever inbox history a test sets up. */
function fakeGmail() {
  const gmail = {
    sent: [], history: [], incoming: {}, tokenStatus: 200, sendStatus: 200,
    /** Inbox messages a search lists (the catch-up), newest first; history too old to read; read errors by message id. */
    inbox: [], historyExpired: false, readStatus: {}, searches: [],
    async fetch(input, init = {}) {
      const url = String(input);
      // Like Gmail, a listed message says which conversation it is in.
      const withThread = (message) => ({ ...message, threadId: message.threadId || gmail.incoming[message.id]?.threadId });
      if (url === TOKEN_URL) {
        // Refusals for one saved access only, by its refresh token: { 'refresh-1': 'unauthorized_client' }.
        const refusedOne = gmail.refusedTokens?.[new URLSearchParams(init.body).get('refresh_token')];
        if (refusedOne) return Response.json({ error: refusedOne, error_description: 'Unauthorized' }, { status: 401 });
        return gmail.tokenStatus === 200 ? Response.json({ access_token: 'access-1' }) : Response.json({ error: gmail.tokenError || 'invalid_grant' }, { status: gmail.tokenStatus });
      }
      if (url === `${GMAIL_API}/messages/send`) {
        if (gmail.sendStatus !== 200) return Response.json({ error: { message: 'Backend error' } }, { status: gmail.sendStatus });
        const body = JSON.parse(init.body);
        const mime = new TextDecoder().decode(Uint8Array.from(atob(body.raw.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
        const id = `g${gmail.sent.length + 1}`;
        gmail.sent.push({ id, mime, threadId: body.threadId || `t-${id}` });
        return Response.json({ id, threadId: body.threadId || `t-${id}` });
      }
      if (url.startsWith(`${GMAIL_API}/history`)) {
        if (gmail.historyExpired) return Response.json({ error: { message: 'Requested entity was not found.' } }, { status: 404 });
        // Records with an id are only returned after the bookmark, as Gmail does.
        const start = Number(new URL(url).searchParams.get('startHistoryId'));
        const history = gmail.history.filter((item) => item.id == null || Number(item.id) > start)
          .map((item) => ({ ...item, messagesAdded: (item.messagesAdded || []).map((added) => ({ message: withThread(added.message) })) }));
        return Response.json({ historyId: String(Math.max(200, ...gmail.history.map((item) => Number(item.id) || 0))), history });
      }
      if (url === `${GMAIL_API}/profile`) return Response.json({ historyId: '150', emailAddress: 'puja@out.example' });
      if (url.startsWith(`${GMAIL_API}/messages?`)) {
        gmail.searches.push(new URL(url).searchParams.get('q'));
        return Response.json({ messages: gmail.inbox.map((id) => withThread({ id })) });
      }
      const found = /\/messages\/([^?]+)/.exec(url);
      if (found && gmail.readStatus[found[1]]) return Response.json({ error: { message: 'Backend error' } }, { status: gmail.readStatus[found[1]] });
      if (found && gmail.incoming[found[1]]) return Response.json(gmail.incoming[found[1]]);
      return new Response('not found', { status: 404 });
    },
  };
  return gmail;
}
/** mode is a MAIL_MODE, or extra settings such as { MAIL_MODE: 'live', APP_ENV: 'staging' }. */
const modeEnv = (mode) => (typeof mode === 'string' ? { MAIL_MODE: mode } : mode);
const run = (gmail, at, mode = 'live') => runMailJobs({ ...env, ...modeEnv(mode) }, { fetch: gmail.fetch, now: new Date(at) });
const dueTime = async (id) => new Date(Date.parse((await message(id)).scheduled_for) + 60_000).toISOString();
/** The same pretend Gmail, noting every URL asked for. */
const watched = (gmail) => {
  const calls = [];
  return { calls, fetch: (input, init) => { calls.push(String(input)); return gmail.fetch(input, init); } };
};

describe('approving an email', () => {
  it('schedules it for the mailbox of the lead owner with the footer added, once', async () => {
    const { rep } = await workspace();
    const approved = await post(rep, '/api/mail/messages', draft);
    expect(approved.status).toBe(201);
    expect(approved.body.message).toMatchObject({ contactId: 'c1', campaignId: 'camp1', stepIndex: 0, to: 'asha@acme.example', status: 'scheduled' });
    expect(Date.parse(approved.body.message.scheduledFor)).toBeGreaterThan(Date.now());
    const row = await message(approved.body.message.id);
    expect(row.body).toBe(`${draft.body}\n\n--\nIf you would rather not hear from me, reply "no thanks" and I will not write again.\n1 Main St, Austin, TX 78701`);
    expect((await post(rep, '/api/mail/messages', draft)).body.error).toBe('already_approved');

    const state = (await json(await call('GET', '/api/mail', { cookie: rep }))).body;
    // Connected long ago but never really sent: still in its first week of the warm-up.
    expect(state.mailboxes).toEqual([expect.objectContaining({ email: 'puja@out.example', mine: true, capToday: 10 })]);
    expect(JSON.stringify(state)).not.toContain('refresh-1');
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0].body).toBeUndefined();
  });

  it('is only for the person who owns the lead, with a connected mailbox', async () => {
    const { owner, rep } = await workspace();
    expect((await post(owner, '/api/mail/messages', draft)).body.error).toBe('not_owner');
    expect((await post(rep, '/api/mail/messages', { ...draft, contactId: 'c3' })).body.error).toBe('not_owner');
    await env.DB.prepare("UPDATE mailboxes SET status = 'paused'").run();
    expect((await post(rep, '/api/mail/messages', draft)).body.error).toBe('no_mailbox');
  });

  it('refuses text that breaks the rules and says why', async () => {
    const { rep } = await workspace();
    const refused = await post(rep, '/api/mail/messages', { ...draft, body: 'Hi {firstName}, we make you compliant.' });
    expect(refused.status).toBe(422);
    expect(refused.body.problems).toEqual(['Fill in or remove: {firstName}.', 'Remove the word “compliant”. We never promise that.']);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM mail_messages').first()).n).toBe(0);
  });

  it('refuses leads that must not be written to, and stops while sending is paused', async () => {
    const { owner, rep, repId } = await workspace();
    await post(owner, '/api/changes', { ops: [
      upsert('contacts', contact('c1', 'Asha Rao', { email: 'asha@acme.example', ownerId: repId, doNotContact: true, outreach: { camp1: entry() } })),
      upsert('contacts', contact('c4', 'On call step', { email: 'd@d.example', ownerId: repId, outreach: { camp1: entry(2) } })),
      { op: 'settings', data: { suppression: ['bright.example'] } },
    ] });
    expect((await post(rep, '/api/mail/messages', draft)).body.error).toBe('do_not_contact');
    expect((await post(rep, '/api/mail/messages', { ...draft, contactId: 'c2' })).body.error).toBe('suppressed');
    expect((await post(rep, '/api/mail/messages', { ...draft, contactId: 'c4' })).body.error).toBe('not_email');
    await call('PATCH', '/api/mail/settings', { cookie: owner, body: { paused: true } });
    // Emptying the list is a deliberate save on the current copy of the settings.
    const { settingsVersion } = (await json(await call('GET', '/api/data', { cookie: owner }))).body;
    await post(owner, '/api/changes', { ops: [{ op: 'settings', data: { suppression: [] }, baseVersion: settingsVersion }] });
    expect((await post(rep, '/api/mail/messages', { ...draft, contactId: 'c2' })).body.error).toBe('paused');
  });

  it('needs the postal address before anything can be approved, which only admins can set', async () => {
    const { rep } = await workspace({ settings: false });
    expect((await call('PATCH', '/api/mail/settings', { cookie: rep, body: { postalAddress: 'x' } })).status).toBe(403);
    expect((await post(rep, '/api/mail/messages', draft)).body.problems).toEqual(['An admin must add the business postal address in the sending settings first.']);
  });

  it('records which site findings were kept in the email, dropping kinds it does not know', async () => {
    const { rep } = await workspace();
    const approved = await post(rep, '/api/mail/messages', { ...draft, findings: ['missing_lang', 'made_up', '<b>x</b>', 'overlay', 'overlay'] });
    expect(approved.status).toBe(201);
    expect(approved.body.message.findings).toEqual(['overlay', 'missing_lang']);
    expect((await message(approved.body.message.id)).findings).toBe('["overlay","missing_lang"]');
    const generic = await post(rep, '/api/mail/messages', { ...draft, contactId: 'c2', findings: 'overlay' });
    expect((await message(generic.body.message.id)).findings).toBeNull();
    expect(generic.body.message.findings).toEqual([]);
    const state = (await json(await call('GET', '/api/mail', { cookie: rep }))).body;
    expect(state.messages.map((item) => item.findings).sort()).toEqual([[], ['overlay', 'missing_lang']]);
  });

  it('takes an https scanner link from an admin and refuses anything else', async () => {
    const { owner, rep } = await workspace();
    const save = (scannerUrl, cookie = owner) => call('PATCH', '/api/mail/settings', { cookie, body: { scannerUrl } }).then(json);
    for (const bad of ['http://scan.example.com/?u={website}', 'javascript:alert(1)', 'scan.example.com', 'https://a b.example.com']) {
      const refused = await save(bad);
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe('bad_scanner_url');
    }
    expect((await save('https://scan.example.com/?u={website}', rep)).status).toBe(403);
    expect((await save('https://scan.example.com/?u={website}')).body.settings).toMatchObject({ scannerUrl: 'https://scan.example.com/?u={website}', postalAddress: '1 Main St, Austin, TX 78701' });
    expect((await json(await call('GET', '/api/mail', { cookie: rep }))).body.settings.scannerUrl).toBe('https://scan.example.com/?u={website}');
    expect((await save('')).body.settings.scannerUrl).toBe('');
  });

  it('can be cancelled before it goes, by its approver, and not from another workspace', async () => {
    const { rep } = await workspace();
    const id = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    const other = await tenantWithOwner('Other', 'other@gmail.com', 'tnt_other');
    expect((await post(other.owner, `/api/mail/messages/${id}/cancel`)).status).toBe(404);
    expect((await post(rep, `/api/mail/messages/${id}/cancel`)).body.message.status).toBe('cancelled');
    expect((await post(rep, `/api/mail/messages/${id}/cancel`)).status).toBe(409);
    expect((await post(rep, '/api/mail/messages', draft)).status).toBe(201);
  });
});

/** POST as `cookie` with extra bindings, such as MAIL_MODE: 'live'. */
const postWith = (bindings, cookie, path, body) => handleRequest(new Request(`${ORIGIN}${path}`, {
  method: 'POST', headers: { cookie, origin: ORIGIN, 'x-nexus': '1', ...(body ? { 'content-type': 'application/json' } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
}), { ...env, ...bindings }).then(json);
/** Approves an email while sending is live. In production only these are ever really sent. */
const approve = (cookie, body) => postWith({ MAIL_MODE: 'live' }, cookie, '/api/mail/messages', body);
const soon = () => new Date(Date.now() + 60_000).toISOString();

describe('a mailbox signature', () => {
  const SIGN = 'Puja Sharma\nGrowth Lead, Snilld AI';
  const FOOTER = '--\nIf you would rather not hear from me, reply "no thanks" and I will not write again.\n1 Main St, Austin, TX 78701';
  const setSignature = (cookie, signature) => call('PATCH', '/api/mail/mailboxes/mbx1', { cookie, body: { signature } }).then(json);

  it('is saved by the mailbox owner or an admin, checked first, and listed with the mailbox', async () => {
    const { owner, rep } = await workspace();
    expect((await setSignature(rep, `  ${SIGN}  \r\n`)).body.mailbox.signature).toBe(SIGN);
    const refused = await setSignature(rep, 'Puja\nhttps://a.example https://b.example');
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ error: 'needs_changes', problems: ['Use one link at most (this has 2).'] });
    expect((await setSignature(rep, 42)).status).toBe(400);
    expect((await setSignature(owner, 'Puja Sharma')).body.mailbox.signature).toBe('Puja Sharma');
    const state = (await json(await call('GET', '/api/mail', { cookie: rep }))).body;
    expect(state.mailboxes[0]).toMatchObject({ email: 'puja@out.example', signature: 'Puja Sharma' });
  });

  it('goes under the approved email, above the footer, and a later change leaves approved emails as they were', async () => {
    const { rep } = await workspace();
    await setSignature(rep, SIGN);
    const first = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    expect((await message(first)).body).toBe(`${draft.body}\n\n${SIGN}\n\n${FOOTER}`);
    await setSignature(rep, 'Someone else');
    expect((await message(first)).body).toBe(`${draft.body}\n\n${SIGN}\n\n${FOOTER}`);
    // {signature} puts it where the rep wants it.
    const placed = (await post(rep, '/api/mail/messages', { ...draft, contactId: 'c2', body: 'Hi Ravi,\n\n{signature}\n\nP.S. One more idea.' })).body.message.id;
    expect((await message(placed)).body).toBe(`Hi Ravi,\n\nSomeone else\n\nP.S. One more idea.\n\n${FOOTER}`);
  });

  it('is checked with the email, and a problem it alone causes says so', async () => {
    const { rep } = await workspace();
    await setSignature(rep, 'Puja Sharma\nhttps://snilld.example');
    const refused = await post(rep, '/api/mail/messages', draft);
    expect(refused.status).toBe(422);
    expect(refused.body.problems).toEqual(['Use one link at most (this has 2). This comes from the signature of puja@out.example.']);
    // Without the link in the email itself it can be approved, with the signature's link.
    const approved = await post(rep, '/api/mail/messages', { ...draft, body: 'Hi Asha,\n\nOne idea for your site.' });
    expect(approved.status).toBe(201);
    expect((await message(approved.body.message.id)).body).toContain('https://snilld.example');
  });

  it('removes {signature} from an email when the mailbox has none', async () => {
    const { rep } = await workspace();
    const id = (await post(rep, '/api/mail/messages', { ...draft, body: 'Hi Asha,\n\nOne idea.\n\n{signature}' })).body.message.id;
    expect((await message(id)).body).toBe(`Hi Asha,\n\nOne idea.\n\n${FOOTER}`);
  });
});

describe('approving a batch of emails', () => {
  const campaign = (approvalMode) => upsert('campaigns', { id: 'camp1', name: '504 wave 1', status: 'active', steps, ...(approvalMode ? { approvalMode } : {}) });
  const stored = () => record('campaigns', 'camp1');
  const item = (contactId, extra = {}) => ({ contactId, campaignId: 'camp1', subject: 'A question about your site', body: 'Hi there,\n\nOne idea for your site.\n\nPuja', ...extra });

  /** The workspace above, switched to batches by its owner, with more of the rep's leads due. */
  async function batchWorkspace({ more = 0 } = {}) {
    const space = await workspace();
    const ops = [campaign('batch')];
    for (let n = 0; n < more; n += 1) {
      ops.push(upsert('contacts', contact(`m${n}`, `Lead ${n}`, { email: `lead${n}@more.example`, ownerId: space.repId, outreach: { camp1: entry() } })));
    }
    expect((await post(space.owner, '/api/changes', { ops })).body.rejected).toEqual([]);
    return space;
  }

  it('lets only admins and owners change how a campaign\'s emails are approved', async () => {
    const { owner, rep } = await workspace();
    const refused = await post(rep, '/api/changes', { ops: [campaign('batch')] });
    expect(refused.body.rejected).toEqual([expect.objectContaining({ id: 'camp1', message: 'Only admins and owners can change how a campaign’s emails are approved' })]);
    expect((await stored()).approvalMode).toBeUndefined();
    expect((await post(owner, '/api/changes', { ops: [campaign('batch')] })).body.rejected).toEqual([]);
    expect((await stored()).approvalMode).toBe('batch');
    // A member's save of other fields that carries the old value along keeps the owner's choice.
    const rename = { ...upsert('campaigns', { id: 'camp1', name: 'Renamed', status: 'active', steps, approvalMode: 'single' }), fields: ['name'] };
    expect((await post(rep, '/api/changes', { ops: [rename] })).body.rejected).toEqual([]);
    expect(await stored()).toMatchObject({ name: 'Renamed', approvalMode: 'batch' });
    expect((await post(owner, '/api/changes', { ops: [upsert('campaigns', { id: 'camp1', name: 'x', status: 'active', steps, approvalMode: 'weekly' })] })).body.rejected[0].message)
      .toBe('Emails are approved one at a time or in batches');
  });

  it('checks every item on its own and says what happened to each', async () => {
    const { owner, rep, repId } = await batchWorkspace({ more: 2 });
    // Marked do not contact while still active in the campaign, and an address on the never-contact list.
    await post(owner, '/api/changes', { ops: [
      upsert('contacts', contact('c2', 'Ravi Shah', { email: 'ravi@bright.example', ownerId: repId, doNotContact: true, outreach: { camp1: entry() } })),
      { op: 'settings', data: { suppression: ['lead1@more.example'] } },
    ] });
    const result = await post(rep, '/api/mail/messages/batch', { items: [
      item('c1'),
      item('c2'),
      item('c3'),
      item('m0', { body: 'We make you compliant. https://a.example and https://b.example' }),
      item('m1'),
    ] });
    expect(result.status).toBe(200);
    expect(result.body.approved).toBe(1);
    expect(result.body.results.map((entry) => [entry.contactId, entry.status, entry.code ?? ''])).toEqual([
      ['c1', 'approved', ''], ['c2', 'refused', 'do_not_contact'], ['c3', 'refused', 'not_owner'], ['m0', 'refused', 'needs_changes'], ['m1', 'refused', 'suppressed'],
    ]);
    expect(result.body.results[0].message).toMatchObject({ contactId: 'c1', status: 'scheduled', to: 'asha@acme.example' });
    expect(result.body.results[2].message).toBe('Only the person who owns this lead can approve its emails. Assign the lead first.');
    expect(result.body.results[3].problems).toEqual(['Remove the word “compliant”. We never promise that.', 'Use one link at most (this has 2).']);
    // The same lead again: already approved, exactly as a single approval would say.
    expect((await post(rep, '/api/mail/messages/batch', { items: [item('c1')] })).body.results[0].code).toBe('already_approved');
  });

  it('fills one sending day and leaves the rest in the Queue once the daily limit is used', async () => {
    const { rep } = await batchWorkspace({ more: 3 });
    await env.DB.prepare('UPDATE mailboxes SET daily_cap = 2').run();
    const result = await post(rep, '/api/mail/messages/batch', { items: [item('c1'), item('c2'), item('m0'), item('m1')] });
    expect(result.body.results.map((entry) => entry.code || entry.status)).toEqual(['approved', 'approved', 'no_room', 'no_room']);
    expect(result.body.results[2].message).toBe('No room today: the mailbox has reached its daily limit. It stays in your Queue.');
    const [first, second] = result.body.results.map((entry) => entry.message?.scheduledFor).filter(Boolean);
    expect(first.slice(0, 10)).toBe(second.slice(0, 10));
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_messages WHERE status = 'scheduled'").first()).n).toBe(2);
  });

  it('is only for batch campaigns, at most 20 items, and refuses while sending is paused', async () => {
    const { owner, rep } = await workspace();
    expect((await post(rep, '/api/mail/messages/batch', { items: [item('c1')] })).body.results[0].code).toBe('not_batch');
    await post(owner, '/api/changes', { ops: [campaign('batch')] });
    const tooMany = await post(rep, '/api/mail/messages/batch', { items: Array.from({ length: 21 }, () => item('c1')) });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error).toBe('too_many');
    expect((await post(rep, '/api/mail/messages/batch', { items: [] })).status).toBe(400);
    await call('PATCH', '/api/mail/settings', { cookie: owner, body: { paused: true } });
    expect((await post(rep, '/api/mail/messages/batch', { items: [item('c1')] })).body.results[0].code).toBe('paused');
  });

  it('records batch-approved emails in test mode, sends them when live, and lets them be run now like any other', async () => {
    const { rep } = await batchWorkspace();
    const one = (await post(rep, '/api/mail/messages/batch', { items: [item('c1')] })).body.results[0].message.id;
    const two = (await postWith({ MAIL_MODE: 'live' }, rep, '/api/mail/messages/batch', { items: [item('c2')] })).body.results[0].message.id;
    expect((await post(rep, `/api/mail/messages/${one}/send-now`)).status).toBe(200);
    const gmail = fakeGmail();
    expect(await run(gmail, new Date(Date.now() + 60_000).toISOString(), 'dry-run')).toMatchObject({ dryRun: 1, sent: 0 });
    expect((await message(one)).status).toBe('dry_run');
    expect(await run(gmail, await dueTime(two))).toMatchObject({ sent: 1 });
    expect(gmail.sent[0].mime).toContain('To: ravi@bright.example');
  });
});

describe('staging sends only to its allow-list', () => {
  // Lead c1 is asha@acme.example (on the list); c2 is ravi@bright.example (not on it).
  const STAGING = { APP_ENV: 'staging', MAIL_MODE: 'dry-run', STAGING_SEND_TO: 'acme.example' };
  const inboxCalls = (calls) => calls.filter((url) => url.startsWith(`${GMAIL_API}/history`) || url === `${GMAIL_API}/profile` || url.startsWith(`${GMAIL_API}/messages?`)).length;

  it('really sends to an allowed address and moves the lead on, and records the rest as a test', async () => {
    const { rep, repId } = await workspace();
    const allowed = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    const other = (await post(rep, '/api/mail/messages', { ...draft, contactId: 'c2' })).body.message.id;
    const gmail = fakeGmail();
    expect(await run(gmail, await dueTime(other), STAGING)).toMatchObject({ sent: 1, dryRun: 1 });
    expect(gmail.sent).toHaveLength(1);
    expect(gmail.sent[0].mime).toContain('To: asha@acme.example');
    expect((await message(allowed)).body).toMatch(/--\nIf you would rather not hear from me.*\n1 Main St, Austin, TX 78701$/s);
    expect(await message(allowed)).toMatchObject({ status: 'sent', gmail_id: 'g1', gmail_thread_id: 't-g1' });
    expect(await message(other)).toMatchObject({ status: 'dry_run', error: 'Dry run: nothing was sent' });
    expect((await record('contacts', 'c1')).outreach.camp1).toMatchObject({ step: 1, state: 'active' });
    expect((await record('contacts', 'c2')).outreach.camp1.step).toBe(0);
    expect(await activities()).toEqual([expect.objectContaining({ contactId: 'c1', disposition: 'sent', byUserId: repId, mailMessageId: allowed })]);
  });

  it('still cancels an email to a do-not-contact lead on an allowed address', async () => {
    const { owner, rep } = await workspace();
    const id = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    await post(owner, '/api/leads/bulk', { ids: ['c1'], action: 'setDoNotContact', value: true });
    const gmail = fakeGmail();
    expect(await run(gmail, await dueTime(id), STAGING)).toMatchObject({ sent: 0, cancelled: 1 });
    expect(gmail.sent).toHaveLength(0);
  });

  it('keeps the daily cap: one a day means the second allowed email waits for its own day', async () => {
    const { owner, rep, repId } = await workspace();
    await post(owner, '/api/changes', { ops: [upsert('contacts', contact('c4', 'Maya Patel', { email: 'maya@acme.example', ownerId: repId, outreach: { camp1: entry() } }))] });
    await env.DB.prepare('UPDATE mailboxes SET daily_cap = 1').run();
    const one = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    const two = (await post(rep, '/api/mail/messages', { ...draft, contactId: 'c4' })).body.message.id;
    const [first, second] = [(await message(one)).scheduled_for, (await message(two)).scheduled_for];
    expect(first.slice(0, 10)).not.toBe(second.slice(0, 10));
    const gmail = fakeGmail();
    expect(await run(gmail, await dueTime(one), STAGING)).toMatchObject({ sent: 1 });
    expect((await message(two)).status).toBe('scheduled');
  });

  it('reads the inbox only once something was really sent, and records replies to those threads', async () => {
    const { rep } = await workspace();
    const other = (await post(rep, '/api/mail/messages', { ...draft, contactId: 'c2' })).body.message.id;
    const gmail = fakeGmail();
    const quiet = watched(gmail);
    await run(quiet, await dueTime(other), STAGING);
    expect((await message(other)).status).toBe('dry_run');
    expect(inboxCalls(quiet.calls)).toBe(0);

    const allowed = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    await run(gmail, await dueTime(allowed), STAGING);
    expect((await message(allowed)).status).toBe('sent');
    gmail.history = [{ messagesAdded: [{ message: { id: 'in1', labelIds: ['INBOX'] } }] }];
    gmail.incoming.in1 = {
      id: 'in1', threadId: 't-g1', snippet: 'Yes, call me', labelIds: ['INBOX'],
      payload: { headers: [{ name: 'From', value: 'Asha <asha@acme.example>' }, { name: 'Subject', value: 'Re: A question about Acme Care' }] },
    };
    const busy = watched(gmail);
    expect(await run(busy, new Date(Date.now() + 2 * 86_400_000).toISOString(), STAGING)).toMatchObject({ replies: 1 });
    expect(inboxCalls(busy.calls)).toBeGreaterThan(0);
    expect((await record('contacts', 'c1')).leadStatus).toBe('replied');
  });

  it('tells the screen which waiting emails really go, and shows the list in /api/me', async () => {
    const { rep } = await workspace();
    await post(rep, '/api/mail/messages', draft);
    await post(rep, '/api/mail/messages', { ...draft, contactId: 'c2' });
    const get = (path, bindings) => handleRequest(new Request(`${ORIGIN}${path}`, { headers: { cookie: rep } }), { ...env, ...bindings }).then((r) => r.json());
    const state = await get('/api/mail', STAGING);
    expect(state).toMatchObject({ live: false, sendTo: ['acme.example'] });
    expect(Object.fromEntries(state.messages.map((item) => [item.to, item.goesOut]))).toEqual({ 'asha@acme.example': true, 'ravi@bright.example': false });
    expect((await get('/api/me', STAGING)).stagingSendTo).toEqual(['acme.example']);
    // Production: no list in the answer, and every email goes only when live.
    const production = await get('/api/mail', { MAIL_MODE: 'dry-run', STAGING_SEND_TO: 'acme.example' });
    expect(production.sendTo).toBeUndefined();
    expect(production.messages.every((item) => item.goesOut === false)).toBe(true);
    // Both were approved in test mode, so they never really go, even once sending is live.
    expect((await get('/api/mail', { MAIL_MODE: 'live' })).messages.every((item) => item.goesOut === false)).toBe(true);
    expect((await get('/api/me', { STAGING_SEND_TO: 'acme.example' })).stagingSendTo).toBeUndefined();
  });

  it('keeps who may Run now as in test mode: the approver, not only admins', async () => {
    const { rep } = await workspace();
    const id = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    const sendNow = await handleRequest(new Request(`${ORIGIN}/api/mail/messages/${id}/send-now`, { method: 'POST', headers: { cookie: rep, origin: ORIGIN, 'x-nexus': '1' } }), { ...env, ...STAGING });
    expect(sendNow.status).toBe(200);
    expect((await sendNow.json()).live).toBe(false);
  });

  it('leaves production as before: live sends to anyone, dry-run to no one, whatever STAGING_SEND_TO says', async () => {
    const { rep } = await workspace();
    const one = (await post(rep, '/api/mail/messages', { ...draft, contactId: 'c2' })).body.message.id;
    const gmail = fakeGmail();
    expect(await run(gmail, await dueTime(one), { MAIL_MODE: 'dry-run', STAGING_SEND_TO: 'bright.example' })).toMatchObject({ sent: 0, dryRun: 1 });
    const two = (await approve(rep, draft)).body.message.id;
    expect(await run(gmail, await dueTime(two), { MAIL_MODE: 'live', STAGING_SEND_TO: 'nobody.example' })).toMatchObject({ sent: 1 });
    expect(gmail.sent[0].mime).toContain('To: asha@acme.example');
  });
});

describe('sending an approved email now', () => {
  it('in test mode: its approver or an admin may run it now, another member may not, and the job records it', async () => {
    const { owner, rep } = await workspace();
    const other = await addMember(owner, 'other@gmail.com', 'member');
    const one = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    const two = (await post(rep, '/api/mail/messages', { ...draft, contactId: 'c2' })).body.message.id;
    expect((await post(other, `/api/mail/messages/${one}/send-now`)).body.error).toBe('forbidden');
    const ran = await post(rep, `/api/mail/messages/${one}/send-now`);
    expect(ran.status).toBe(200);
    expect(ran.body).toMatchObject({ live: false, message: { id: one, status: 'scheduled' } });
    expect(Date.parse((await message(one)).scheduled_for)).toBeLessThanOrEqual(Date.now());
    expect((await post(owner, `/api/mail/messages/${two}/send-now`)).status).toBe(200);

    const gmail = fakeGmail();
    expect(await run(gmail, soon(), 'dry-run')).toMatchObject({ dryRun: 2, sent: 0 });
    expect(gmail.sent).toHaveLength(0);
    expect((await message(one)).status).toBe('dry_run');
    expect((await post(rep, `/api/mail/messages/${one}/send-now`)).body.error).toBe('too_late');
  });

  it('when live: only admins and owners, and the job then sends it', async () => {
    const { owner, rep } = await workspace();
    const id = (await approve(rep, draft)).body.message.id;
    expect((await postWith({ MAIL_MODE: 'live' }, rep, `/api/mail/messages/${id}/send-now`)).body.error).toBe('forbidden');
    const forced = await postWith({ MAIL_MODE: 'live' }, owner, `/api/mail/messages/${id}/send-now`);
    expect(forced.status).toBe(200);
    expect(forced.body.live).toBe(true);
    const gmail = fakeGmail();
    expect(await run(gmail, soon())).toMatchObject({ sent: 1 });
    expect(gmail.sent[0].mime).toContain('To: asha@acme.example');
    expect((await message(id)).status).toBe('sent');
  });

  it('on staging counts as test mode even when MAIL_MODE says live', async () => {
    const { rep } = await workspace();
    const id = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    const ran = await postWith({ MAIL_MODE: 'live', APP_ENV: 'staging' }, rep, `/api/mail/messages/${id}/send-now`);
    expect(ran.body).toMatchObject({ live: false });
  });

  it('is refused while sending or the mailbox is paused, and when the mailbox has no room left today', async () => {
    const { owner, rep } = await workspace();
    const one = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    await call('PATCH', '/api/mail/settings', { cookie: owner, body: { paused: true } });
    expect((await post(rep, `/api/mail/messages/${one}/send-now`)).body.error).toBe('paused');
    await call('PATCH', '/api/mail/settings', { cookie: owner, body: { paused: false } });
    await call('PATCH', '/api/mail/mailboxes/mbx1', { cookie: rep, body: { status: 'paused' } });
    expect((await post(rep, `/api/mail/messages/${one}/send-now`)).body.error).toBe('mailbox_paused');
    await call('PATCH', '/api/mail/mailboxes/mbx1', { cookie: rep, body: { status: 'active' } });

    // One email a day: the first brought forward fills today, so the second must wait for its own day.
    await env.DB.prepare('UPDATE mailboxes SET daily_cap = 1').run();
    const two = (await post(rep, '/api/mail/messages', { ...draft, contactId: 'c2' })).body.message.id;
    // The first email either already holds today's place (approved while the window is open) or takes it now;
    // either way the second, given a later day, finds no room today.
    expect((await post(rep, `/api/mail/messages/${one}/send-now`)).status).toBe(200);
    const refused = await post(rep, `/api/mail/messages/${two}/send-now`);
    expect(refused.body.error).toBe('no_room');
    expect(refused.body.message).toMatch(/used all 1 of today's sends/);
    expect((await message(two)).status).toBe('scheduled');
  });

  it('still cancels an email to a lead marked do not contact after it was brought forward', async () => {
    const { owner, rep } = await workspace();
    const id = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    expect((await post(rep, `/api/mail/messages/${id}/send-now`)).status).toBe(200);
    await post(owner, '/api/leads/bulk', { ids: ['c1'], action: 'setDoNotContact', value: true });
    const gmail = fakeGmail();
    expect(await run(gmail, soon())).toMatchObject({ sent: 0, cancelled: 1 });
    expect(await message(id)).toMatchObject({ status: 'cancelled', error: 'The lead is marked do not contact' });
  });
});

describe('the sending job', () => {
  it('sends nothing before the scheduled time, and only records in a dry run', async () => {
    const { rep } = await workspace();
    const id = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    const gmail = fakeGmail();
    expect(await run(gmail, new Date().toISOString())).toMatchObject({ sent: 0, dryRun: 0 });
    expect(await run(gmail, await dueTime(id), 'dry-run')).toMatchObject({ sent: 0, dryRun: 1 });
    expect(gmail.sent).toHaveLength(0);
    expect((await message(id)).status).toBe('dry_run');
    expect((await record('contacts', 'c1')).outreach.camp1.step).toBe(0);
  });

  it('never sends on staging, even when MAIL_MODE says live', async () => {
    const { rep } = await workspace();
    const id = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    const gmail = fakeGmail();
    expect(await run(gmail, await dueTime(id), { MAIL_MODE: 'live', APP_ENV: 'staging' })).toMatchObject({ sent: 0, dryRun: 1 });
    expect(gmail.sent).toHaveLength(0);
    expect((await message(id)).status).toBe('dry_run');

    const state = (bindings) => handleRequest(new Request(`${ORIGIN}/api/mail`, { headers: { cookie: rep } }), { ...env, ...bindings }).then((r) => r.json());
    expect((await state({ MAIL_MODE: 'live', APP_ENV: 'staging' })).live).toBe(false);
    expect((await state({ MAIL_MODE: 'live' })).live).toBe(true);
  });

  it('sends a due email once, moves the lead to the next step and records the touch', async () => {
    const { rep, repId } = await workspace();
    const id = (await approve(rep, draft)).body.message.id;
    const gmail = fakeGmail();
    const at = await dueTime(id);
    expect(await run(gmail, at)).toMatchObject({ sent: 1, failed: 0 });
    expect(await run(gmail, at)).toMatchObject({ sent: 0 });
    expect(gmail.sent).toHaveLength(1);
    expect(gmail.sent[0].mime).toContain('To: asha@acme.example');
    expect(gmail.sent[0].mime).toContain('From: Rep <puja@out.example>');
    expect(await message(id)).toMatchObject({ status: 'sent', gmail_id: 'g1', gmail_thread_id: 't-g1', rfc_message_id: `<${id}@out.example>` });

    const lead = await record('contacts', 'c1');
    expect(lead.outreach.camp1).toMatchObject({ step: 1, state: 'active' });
    expect(lead.leadStatus).toBe('working');
    expect(await activities()).toEqual([expect.objectContaining({ type: 'email', contactId: 'c1', campaignId: 'camp1', stepIndex: 0, disposition: 'sent', byUserId: repId, mailMessageId: id })]);
    const index = await env.DB.prepare("SELECT touch_count, lead_status FROM lead_index WHERE contact_id = 'c1'").first();
    expect(index).toMatchObject({ touch_count: 1, lead_status: 'working' });
  });

  it('puts a follow-up in the same conversation, taking its subject from the first email', async () => {
    const { rep } = await workspace();
    const first = (await approve(rep, draft)).body.message.id;
    const gmail = fakeGmail();
    await run(gmail, await dueTime(first));
    const second = await approve(rep, { ...draft, subject: '', body: 'Hi Asha, following up on my note.' });
    expect(second.body.message).toMatchObject({ stepIndex: 1, subject: 'Re: A question about Acme Care' });
    await run(gmail, await dueTime(second.body.message.id));
    expect(gmail.sent[1].threadId).toBe('t-g1');
    expect(gmail.sent[1].mime).toContain(`In-Reply-To: <${first}@out.example>`);
    expect((await record('contacts', 'c1')).outreach.camp1.step).toBe(2);
  });

  it('sends a follow-up from the mailbox that sent the first email, even when another has an earlier free time', async () => {
    const { rep, repId, tenantId } = await workspace();
    const first = (await approve(rep, draft)).body.message.id;
    const gmail = fakeGmail();
    await run(gmail, await dueTime(first));
    // A second mailbox for the same rep, free today, while the first has used its one send today.
    await env.DB.prepare(`INSERT INTO mailboxes (id, tenant_id, user_id, email, token_enc, ramp_start, history_id, created_at)
      VALUES ('mbx2', ?1, ?2, 'puja@second.example', ?3, '2026-01-01', '100', '2026-01-01T00:00:00.000Z')`)
      .bind(tenantId, repId, await encryptText(env.MAILBOX_KEY, 'refresh-2')).run();
    await env.DB.prepare("UPDATE mailboxes SET daily_cap = 1 WHERE id = 'mbx1'").run();
    const other = (await approve(rep, { ...draft, contactId: 'c2' })).body.message;
    expect(other.mailboxId).toBe('mbx2');

    const second = await approve(rep, { ...draft, subject: '', body: 'Hi Asha, following up on my note.' });
    expect(second.body.message).toMatchObject({ stepIndex: 1, mailboxId: 'mbx1', subject: 'Re: A question about Acme Care' });
    await run(gmail, await dueTime(second.body.message.id));
    const followUp = gmail.sent.find((sent) => sent.mime.includes(`In-Reply-To: <${first}@out.example>`));
    expect(followUp.threadId).toBe('t-g1');
    expect(followUp.mime).toMatch(/^From: .*puja@out\.example/m);
  });

  it('sends a follow-up from another of the rep\'s mailboxes only when the first one is paused, and then needs a subject', async () => {
    const { rep, repId, tenantId } = await workspace();
    const first = (await approve(rep, draft)).body.message.id;
    await run(fakeGmail(), await dueTime(first));
    await env.DB.prepare(`INSERT INTO mailboxes (id, tenant_id, user_id, email, token_enc, ramp_start, history_id, created_at)
      VALUES ('mbx2', ?1, ?2, 'puja@second.example', ?3, '2026-01-01', '100', '2026-01-01T00:00:00.000Z')`)
      .bind(tenantId, repId, await encryptText(env.MAILBOX_KEY, 'refresh-2')).run();
    await call('PATCH', '/api/mail/mailboxes/mbx1', { cookie: rep, body: { status: 'paused' } });

    // A new conversation from another address cannot borrow the first email's subject.
    const blank = await approve(rep, { ...draft, subject: '', body: 'Hi Asha, following up on my note.' });
    expect(blank.status).toBe(422);
    expect(blank.body.problems).toContain('Add a subject line.');
    const titled = await approve(rep, { ...draft, subject: 'One more idea for Acme Care', body: 'Hi Asha, following up on my note.' });
    expect(titled.body.message).toMatchObject({ stepIndex: 1, mailboxId: 'mbx2' });
  });

  it('re-checks the lead at the moment of sending', async () => {
    const { owner, rep } = await workspace();
    const one = (await approve(rep, draft)).body.message.id;
    const two = (await approve(rep, { ...draft, contactId: 'c2' })).body.message.id;
    await post(owner, '/api/leads/bulk', { ids: ['c1'], action: 'setDoNotContact', value: true });
    await post(owner, '/api/changes', { ops: [upsert('campaigns', { id: 'camp1', name: '504 wave 1', status: 'paused', steps })] });
    const gmail = fakeGmail();
    expect(await run(gmail, await dueTime(two))).toMatchObject({ sent: 0, cancelled: 2 });
    expect(gmail.sent).toHaveLength(0);
    expect((await message(one)).error).toBe('The campaign is no longer running');
    expect((await message(two)).status).toBe('cancelled');
  });

  it('waits while the workspace or the mailbox is paused, then carries on', async () => {
    const { owner, rep } = await workspace();
    const id = (await approve(rep, draft)).body.message.id;
    const gmail = fakeGmail();
    const at = await dueTime(id);
    await call('PATCH', '/api/mail/settings', { cookie: owner, body: { paused: true } });
    expect(await run(gmail, at)).toMatchObject({ sent: 0, cancelled: 0 });
    await call('PATCH', '/api/mail/settings', { cookie: owner, body: { paused: false } });
    await call('PATCH', '/api/mail/mailboxes/mbx1', { cookie: rep, body: { status: 'paused' } });
    expect(await run(gmail, at)).toMatchObject({ sent: 0 });
    expect((await message(id)).status).toBe('scheduled');
    await call('PATCH', '/api/mail/mailboxes/mbx1', { cookie: rep, body: { status: 'active' } });
    expect(await run(gmail, at)).toMatchObject({ sent: 1 });
  });

  it('stops the campaign for a lead who replies, and cancels what was waiting for them', async () => {
    const { rep } = await workspace();
    const first = (await approve(rep, draft)).body.message.id;
    const gmail = fakeGmail();
    await run(gmail, await dueTime(first));
    const second = (await approve(rep, { ...draft, subject: '', body: 'Following up.' })).body.message.id;
    gmail.history = [{ messagesAdded: [{ message: { id: 'in1' } }, { message: { id: 'in2' } }] }];
    gmail.incoming.in1 = { id: 'in1', threadId: 't-g1', labelIds: ['INBOX'], snippet: 'Thanks, can we talk Tuesday?', payload: { headers: [{ name: 'From', value: 'Asha <asha@acme.example>' }] } };
    gmail.incoming.in2 = { id: 'in2', threadId: 'unrelated', labelIds: ['INBOX'], payload: { headers: [{ name: 'From', value: 'someone@else.example' }] } };
    expect(await run(gmail, new Date().toISOString())).toMatchObject({ replies: 1, bounces: 0 });
    const lead = await record('contacts', 'c1');
    expect(lead.outreach.camp1).toMatchObject({ state: 'stopped', stoppedReason: 'replied' });
    expect(lead.leadStatus).toBe('replied');
    expect((await message(second)).status).toBe('cancelled');
    expect((await activities()).find((item) => item.disposition === 'replied')).toMatchObject({ description: 'Thanks, can we talk Tuesday?', stepIndex: 0 });
    expect((await env.DB.prepare("SELECT history_id FROM mailboxes WHERE id = 'mbx1'").first()).history_id).toBe('200');
    expect(await run(gmail, new Date().toISOString())).toMatchObject({ replies: 0 });
  });

  it('marks a bounced address do not contact, and ignores out-of-office notes', async () => {
    const { rep } = await workspace();
    const one = (await approve(rep, draft)).body.message.id;
    const two = (await approve(rep, { ...draft, contactId: 'c2' })).body.message.id;
    const gmail = fakeGmail();
    await run(gmail, await dueTime(two));
    expect(gmail.sent).toHaveLength(2);
    gmail.history = [{ messagesAdded: [{ message: { id: 'b1' } }, { message: { id: 'o1' } }] }];
    gmail.incoming.b1 = { id: 'b1', threadId: (await message(one)).gmail_thread_id, labelIds: ['INBOX'], payload: { headers: [{ name: 'From', value: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>' }] } };
    gmail.incoming.o1 = { id: 'o1', threadId: (await message(two)).gmail_thread_id, labelIds: ['INBOX'], payload: { headers: [{ name: 'From', value: 'ravi@bright.example' }, { name: 'Auto-Submitted', value: 'auto-replied' }] } };
    expect(await run(gmail, new Date().toISOString())).toMatchObject({ replies: 0, bounces: 1 });
    expect(await record('contacts', 'c1')).toMatchObject({ doNotContact: true, leadStatus: 'bad_data', outreach: { camp1: { state: 'stopped', stoppedReason: 'bad_data' } } });
    expect((await record('contacts', 'c2')).outreach.camp1).toMatchObject({ state: 'active', step: 1 });
  });

  it('sends nothing from the mailbox of someone who has left the workspace', async () => {
    const { owner, rep, repId } = await workspace();
    const id = (await approve(rep, draft)).body.message.id;
    expect((await call('DELETE', `/api/members/${repId}`, { cookie: owner })).status).toBeLessThan(300);
    const gmail = fakeGmail();
    expect(await run(gmail, await dueTime(id))).toMatchObject({ sent: 0 });
    expect(gmail.sent).toHaveLength(0);
    expect((await message(id)).status).toBe('scheduled');
  });

  it('disconnects a mailbox Google has revoked and keeps its emails waiting', async () => {
    const { rep } = await workspace();
    const id = (await approve(rep, draft)).body.message.id;
    const gmail = fakeGmail();
    gmail.tokenStatus = 400;
    await run(gmail, await dueTime(id));
    expect(await env.DB.prepare("SELECT status FROM mailboxes WHERE id = 'mbx1'").first()).toEqual({ status: 'disconnected' });
    expect(await message(id)).toMatchObject({ status: 'scheduled', attempts: 0 });
    expect(gmail.sent).toHaveLength(0);
  });

  it('retries when Gmail is busy, gives up after three tries, and never resends an interrupted email', async () => {
    const { rep } = await workspace();
    const id = (await approve(rep, draft)).body.message.id;
    const gmail = fakeGmail();
    gmail.sendStatus = 503;
    let at = Date.parse(await dueTime(id));
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await run(gmail, new Date(at).toISOString());
      expect(await message(id)).toMatchObject({ status: attempt < 3 ? 'scheduled' : 'failed', attempts: attempt });
      at += 11 * 60_000;
    }
    const again = (await approve(rep, draft)).body.message.id;
    await env.DB.prepare("UPDATE mail_messages SET status = 'sending', claimed_at = '2026-01-01T00:00:00.000Z' WHERE id = ?1").bind(again).run();
    gmail.sendStatus = 200;
    expect(await run(gmail, new Date(at).toISOString())).toMatchObject({ interrupted: 1, sent: 0 });
    expect((await message(again)).status).toBe('failed');
    expect(gmail.sent).toHaveLength(0);
  });
});

describe('going live', () => {
  const mailboxDb = (id = 'mbx1') => env.DB.prepare('SELECT * FROM mailboxes WHERE id = ?1').bind(id).first();
  const dayOf = (at) => zoned(new Date(at), DEFAULT_WINDOW.timeZone).day;
  const later = (at, days) => new Date(Date.parse(at) + days * 86_400_000).toISOString();

  it('starts the warm-up at the first real send, not on the day the mailbox was connected', async () => {
    // The mailbox was connected on 1 January and has only ever sent test emails since.
    const { rep } = await workspace();
    const gmail = fakeGmail();
    const tested = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    expect(await run(gmail, await dueTime(tested), 'dry-run')).toMatchObject({ dryRun: 1, sent: 0 });
    expect((await mailboxDb()).first_sent_at).toBeNull();
    const state = (bindings) => handleRequest(new Request(`${ORIGIN}/api/mail`, { headers: { cookie: rep } }), { ...env, ...bindings }).then((r) => r.json());
    expect((await state({ MAIL_MODE: 'live' })).mailboxes[0].capToday).toBe(10);

    // The first live day: 10, and the weeks count from here.
    const real = (await approve(rep, { ...draft, contactId: 'c2' })).body.message.id;
    const at = await dueTime(real);
    expect(await run(gmail, at)).toMatchObject({ sent: 1 });
    expect((await mailboxDb()).first_sent_at).toBe(at);
    const mailbox = mailboxRow(await mailboxDb());
    expect(mailbox.rampStart).toBe(dayOf(at));
    expect([0, 7, 14, 21, 60].map((days) => capFor(mailbox, dayOf(later(at, days))))).toEqual([10, 20, 30, 40, 40]);
    // A later send does not move the start.
    await env.DB.prepare("UPDATE mailboxes SET first_sent_at = '2026-11-01T14:00:00.000Z'").run();
    expect(capFor(mailboxRow(await mailboxDb()), dayOf(at))).toBe(40);
  });

  it('on staging, a real send to the allow-list starts the warm-up there, and a recorded test does not', async () => {
    const { rep } = await workspace();
    const STAGING = { APP_ENV: 'staging', MAIL_MODE: 'dry-run', STAGING_SEND_TO: 'acme.example' };
    const gmail = fakeGmail();
    const off = (await post(rep, '/api/mail/messages', { ...draft, contactId: 'c2' })).body.message.id;
    expect(await run(gmail, await dueTime(off), STAGING)).toMatchObject({ dryRun: 1, sent: 0 });
    expect((await mailboxDb()).first_sent_at).toBeNull();
    const on = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    expect(await run(gmail, await dueTime(on), STAGING)).toMatchObject({ sent: 1 });
    expect((await mailboxDb()).first_sent_at).not.toBeNull();
  });

  it('records an email approved in test mode as a test send after MAIL_MODE switches to live, and sends one approved while live', async () => {
    const { owner, rep } = await workspace();
    const tested = (await post(rep, '/api/mail/messages', draft)).body.message.id;
    const real = (await approve(rep, { ...draft, contactId: 'c2' })).body.message.id;
    expect((await message(tested)).approved_live).toBe(0);
    expect((await message(real)).approved_live).toBe(1);
    // The screen says which one will really go, and Send now refuses the test approval.
    const state = await handleRequest(new Request(`${ORIGIN}/api/mail`, { headers: { cookie: rep } }), { ...env, MAIL_MODE: 'live' }).then((r) => r.json());
    expect(Object.fromEntries(state.messages.map((item) => [item.id, item.goesOut]))).toEqual({ [tested]: false, [real]: true });
    expect((await postWith({ MAIL_MODE: 'live' }, owner, `/api/mail/messages/${tested}/send-now`)).body.error).toBe('approved_in_test_mode');

    const gmail = fakeGmail();
    const at = [await dueTime(tested), await dueTime(real)].sort().at(-1);
    expect(await run(gmail, at)).toMatchObject({ sent: 1, dryRun: 1 });
    expect(gmail.sent).toHaveLength(1);
    expect(gmail.sent[0].mime).toContain('To: ravi@bright.example');
    expect(await message(tested)).toMatchObject({ status: 'dry_run', error: 'Approved in test mode, so recorded and not sent' });
    expect((await record('contacts', 'c1')).outreach.camp1.step).toBe(0);
    // The lead can be approved again, now live, and that one goes.
    const again = (await approve(rep, draft)).body.message.id;
    expect(await run(gmail, await dueTime(again))).toMatchObject({ sent: 1 });
    expect(gmail.sent.at(-1).mime).toContain('To: asha@acme.example');
  });

  /** Everything a setup fault must leave alone: the mailbox, the email and Google. */
  async function expectUntouched(gmail, id, summary, pattern) {
    expect(summary.stopped).toMatch(pattern);
    expect(summary.errors).toContain(summary.stopped);
    expect(summary).toMatchObject({ sent: 0, dryRun: 0, failed: 0, cancelled: 0 });
    expect(await mailboxDb()).toMatchObject({ status: 'active', pause_reason: null });
    expect(await message(id)).toMatchObject({ status: 'scheduled', attempts: 0, claimed_at: null, error: null });
    expect(gmail.sent).toHaveLength(0);
  }

  it('stops the run on a wrong MAILBOX_KEY, before claiming anything or touching a mailbox', async () => {
    const { rep } = await workspace();
    const id = (await approve(rep, draft)).body.message.id;
    const gmail = fakeGmail();
    const calls = [];
    const watched = (input, init) => { calls.push(String(input)); return gmail.fetch(input, init); };
    const summary = await runMailJobs({ ...env, MAIL_MODE: 'live', MAILBOX_KEY: 'not-the-site-key' }, { fetch: watched, now: new Date(await dueTime(id)) });
    await expectUntouched(gmail, id, summary, /MAILBOX_KEY/);
    expect(calls).toEqual([]);
    // With the right key the same email goes on the next run.
    expect(await run(gmail, await dueTime(id))).toMatchObject({ sent: 1, stopped: null });
  });

  it('stops the run when the Gmail client secret is missing, and when Google refuses the client settings', async () => {
    const { rep } = await workspace();
    const id = (await approve(rep, draft)).body.message.id;
    const gmail = fakeGmail();
    const missing = await run(gmail, await dueTime(id), { MAIL_MODE: 'live', GMAIL_CLIENT_SECRET: '', GOOGLE_CLIENT_SECRET: '' });
    await expectUntouched(gmail, id, missing, /GMAIL_CLIENT_SECRET is not set/);

    // A wrong secret is only seen when Google answers invalid_client: still not the mailbox's fault, and not the email's.
    gmail.tokenStatus = 401;
    gmail.tokenError = 'invalid_client';
    const refused = await run(gmail, await dueTime(id));
    await expectUntouched(gmail, id, refused, /Google refused the Gmail client settings/);
  });

  it('still disconnects a mailbox when Google really refuses it (invalid_grant)', async () => {
    const { rep } = await workspace();
    const id = (await approve(rep, draft)).body.message.id;
    const gmail = fakeGmail();
    gmail.tokenStatus = 400;
    const summary = await run(gmail, await dueTime(id));
    expect(summary.stopped).toBeNull();
    expect(await mailboxDb()).toMatchObject({ status: 'disconnected' });
    expect(await message(id)).toMatchObject({ status: 'scheduled', attempts: 0 });
  });

  it('asks for a reconnect of a mailbox connected through another Google app, and keeps sending from the others', async () => {
    // After NEXUS moves to a new Google app, a mailbox connected through the old one is refused (unauthorized_client).
    // That is this mailbox's problem, not the settings: before, it stopped every run, so no mailbox sent anything.
    const { rep, repId, tenantId } = await workspace();
    const stuck = (await approve(rep, draft)).body.message.id;
    await env.DB.prepare(`INSERT INTO mailboxes (id, tenant_id, user_id, email, token_enc, ramp_start, history_id, created_at)
      VALUES ('mbx2', ?1, ?2, 'puja@second.example', ?3, '2026-01-01', '100', '2026-01-01T00:00:00.000Z')`)
      .bind(tenantId, repId, await encryptText(env.MAILBOX_KEY, 'refresh-2')).run();
    await env.DB.prepare("UPDATE mailboxes SET daily_cap = 1 WHERE id = 'mbx1'").run();
    const other = (await approve(rep, { ...draft, contactId: 'c2' })).body.message;
    expect(other.mailboxId).toBe('mbx2');

    const gmail = fakeGmail();
    gmail.refusedTokens = { 'refresh-1': 'unauthorized_client' };
    const at = [await dueTime(stuck), await dueTime(other.id)].sort().at(-1);
    const summary = await run(gmail, at);
    expect(summary.stopped).toBeNull();
    expect(summary.sent).toBe(1);
    expect(gmail.sent[0].mime).toContain('To: ravi@bright.example');
    expect(await mailboxDb()).toMatchObject({ status: 'disconnected', pause_reason: OTHER_APP });
    expect(await mailboxDb('mbx2')).toMatchObject({ status: 'active' });
    // The email waits for its mailbox, untouched.
    expect(await message(stuck)).toMatchObject({ status: 'scheduled', attempts: 0, error: null });
    const state = await handleRequest(new Request(`${ORIGIN}/api/mail`, { headers: { cookie: rep } }), env).then((r) => r.json());
    expect(state.mailboxes.find((mailbox) => mailbox.id === 'mbx1').pauseReason).toBe(OTHER_APP);

    // Connected again through the current app, the waiting email goes on the next run.
    await env.DB.prepare("UPDATE mailboxes SET token_enc = ?1, status = 'active', pause_reason = NULL WHERE id = 'mbx1'")
      .bind(await encryptText(env.MAILBOX_KEY, 'refresh-3')).run();
    expect(await run(gmail, at)).toMatchObject({ sent: 1, stopped: null });
    expect(await message(stuck)).toMatchObject({ status: 'sent' });
  });

  it('asks for a reconnect when the only mailbox was connected through another Google app', async () => {
    const { rep } = await workspace();
    const id = (await approve(rep, draft)).body.message.id;
    const gmail = fakeGmail();
    gmail.refusedTokens = { 'refresh-1': 'unauthorized_client' };
    const summary = await run(gmail, await dueTime(id));
    expect(summary.stopped).toBeNull();
    expect(await mailboxDb()).toMatchObject({ status: 'disconnected', pause_reason: OTHER_APP });
    expect(await message(id)).toMatchObject({ status: 'scheduled', attempts: 0 });
    expect(gmail.sent).toHaveLength(0);
  });

  it('pauses, and does not disconnect, a mailbox whose saved token alone cannot be read', async () => {
    const { owner, rep, tenantId } = await workspace();
    const members = (await json(await call('GET', '/api/members', { cookie: owner }))).body.members;
    const ownerId = members.find((member) => member.email === 'owner@gmail.com').userId;
    await env.DB.prepare(`INSERT INTO mailboxes (id, tenant_id, user_id, email, token_enc, ramp_start, created_at)
      VALUES ('mbx2', ?1, ?2, 'owner@out.example', ?3, '2026-01-01', '2026-01-01T00:00:00.000Z')`)
      .bind(tenantId, ownerId, await encryptText(env.MAILBOX_KEY, 'refresh-2')).run();
    await env.DB.prepare("UPDATE mailboxes SET token_enc = 'v1.damaged.value' WHERE id = 'mbx1'").run();
    const id = (await approve(rep, draft)).body.message.id;
    const summary = await run(fakeGmail(), await dueTime(id));
    expect(summary.stopped).toBeNull();
    expect(await mailboxDb()).toMatchObject({ status: 'paused', pause_reason: 'NEXUS could not read the saved Google access for this mailbox. Connect it again.' });
    expect(await message(id)).toMatchObject({ status: 'scheduled', attempts: 0 });
    expect(await mailboxDb('mbx2')).toMatchObject({ status: 'active' });
  });

  it('is safe before migration 0009: approvals still work, nothing is really sent, and the warm-up stays in week one', async () => {
    const { rep } = await workspace();
    await env.DB.prepare('ALTER TABLE mail_messages DROP COLUMN approved_live').run();
    await env.DB.prepare('ALTER TABLE mailboxes DROP COLUMN first_sent_at').run();
    const approved = await approve(rep, draft);
    expect(approved.status).toBe(201);
    const state = await handleRequest(new Request(`${ORIGIN}/api/mail`, { headers: { cookie: rep } }), { ...env, MAIL_MODE: 'live' }).then((r) => r.json());
    expect(state.mailboxes[0].capToday).toBe(10);
    expect(state.messages[0].goesOut).toBe(false);
    const gmail = fakeGmail();
    const summary = await run(gmail, await dueTime(approved.body.message.id));
    expect(summary).toMatchObject({ sent: 0, dryRun: 1 });
    expect(summary.errors.join(' ')).toMatch(/migration 0009/);
    expect(gmail.sent).toHaveLength(0);
  });
});

describe('reading replies and bounces', () => {
  const bookmark = async () => (await env.DB.prepare("SELECT history_id FROM mailboxes WHERE id = 'mbx1'").first()).history_id;
  const from = (value) => ({ headers: [{ name: 'From', value }] });
  const replyIn = (id, threadId, sender, snippet = 'Thanks, tell me more') => ({ id, threadId, snippet, labelIds: ['INBOX'], payload: from(sender) });

  /** Emails sent to c1 and c2 (threads t-g1 and t-g2), and the mailbox read up to date once. */
  async function twoSent() {
    const { rep, repId, tenantId } = await workspace();
    const one = (await approve(rep, draft)).body.message.id;
    const two = (await approve(rep, { ...draft, contactId: 'c2' })).body.message.id;
    const gmail = fakeGmail();
    const sentAt = await dueTime(two);
    await run(gmail, sentAt);
    expect(gmail.sent).toHaveLength(2);
    expect(await bookmark()).toBe('200');
    return { gmail, sentAt, repId, tenantId, threads: { c1: (await message(one)).gmail_thread_id, c2: (await message(two)).gmail_thread_id } };
  }
  const later = (at, minutes) => new Date(Date.parse(at) + minutes * 60_000).toISOString();

  it('records a reply that comes after many other new inbox messages', async () => {
    const { rep } = await workspace();
    const id = (await approve(rep, draft)).body.message.id;
    const gmail = fakeGmail();
    await run(gmail, await dueTime(id));
    expect((await message(id)).status).toBe('sent');
    const noise = Array.from({ length: 30 }, (_, i) => `n${i}`);
    gmail.history = [{ messagesAdded: [...noise, 'in1'].map((mid) => ({ message: { id: mid } })) }];
    for (const mid of noise) {
      gmail.incoming[mid] = { id: mid, threadId: `other-${mid}`, labelIds: ['INBOX'], payload: { headers: [{ name: 'From', value: 'news@x.example' }] } };
    }
    gmail.incoming.in1 = {
      id: 'in1', threadId: 't-g1', snippet: 'Please stop', labelIds: ['INBOX'],
      payload: { headers: [{ name: 'From', value: 'Asha <asha@acme.example>' }] },
    };
    const next = new Date(Date.now() + 2 * 86_400_000).toISOString();
    await run(gmail, next);
    gmail.history = []; // the next run sees nothing new
    await run(gmail, new Date(Date.parse(next) + 5 * 60_000).toISOString());
    expect((await record('contacts', 'c1')).leadStatus).toBe('replied');
  });

  it('skips a message Gmail says is gone and still records the ones after it', async () => {
    const { gmail, sentAt, threads } = await twoSent();
    gmail.history = [{ messagesAdded: [{ message: { id: 'gone', threadId: threads.c1 } }, { message: { id: 'in2' } }] }];
    gmail.readStatus = { gone: 404 };
    gmail.incoming.in2 = replyIn('in2', threads.c2, 'Ravi <ravi@bright.example>');
    expect(await run(gmail, later(sentAt, 5))).toMatchObject({ replies: 1, errors: [] });
    expect((await record('contacts', 'c2')).leadStatus).toBe('replied');
    expect(await bookmark()).toBe('200');
  });

  it('carries on past a message Gmail fails to return, and reads it again next run without moving the bookmark past it', async () => {
    const { gmail, sentAt, threads } = await twoSent();
    gmail.history = [
      { id: '210', messagesAdded: [{ message: { id: 'in1' } }] },
      { id: '220', messagesAdded: [{ message: { id: 'in2' } }] },
    ];
    gmail.incoming.in1 = replyIn('in1', threads.c1, 'Asha <asha@acme.example>');
    gmail.incoming.in2 = replyIn('in2', threads.c2, 'Ravi <ravi@bright.example>');
    gmail.readStatus = { in1: 500 };
    const summary = await run(gmail, later(sentAt, 5));
    expect(summary).toMatchObject({ replies: 1 });
    expect(summary.errors.join(' ')).toMatch(/in1 will be read again/);
    expect((await record('contacts', 'c2')).leadStatus).toBe('replied');
    expect((await record('contacts', 'c1')).leadStatus).not.toBe('replied');
    expect(await bookmark()).toBe('200');

    gmail.readStatus = {};
    expect(await run(gmail, later(sentAt, 10))).toMatchObject({ replies: 1, errors: [] });
    expect((await record('contacts', 'c1')).leadStatus).toBe('replied');
    expect(await bookmark()).toBe('220');
  });

  it('reads at most 15 messages in our conversations a run and leaves the bookmark at the first one not read', async () => {
    const { gmail, sentAt, threads } = await twoSent();
    gmail.history = [];
    for (let index = 0; index < 16; index += 1) {
      const id = `ooo${index}`;
      gmail.incoming[id] = { id, threadId: threads.c1, labelIds: ['INBOX'], payload: { headers: [{ name: 'From', value: 'asha@acme.example' }, { name: 'Auto-Submitted', value: 'auto-replied' }] } };
      gmail.history.push({ id: String(201 + index), messagesAdded: [{ message: { id } }] });
    }
    gmail.incoming.in2 = replyIn('in2', threads.c2, 'Ravi <ravi@bright.example>');
    gmail.history.push({ id: '217', messagesAdded: [{ message: { id: 'in2' } }] });
    expect(await run(gmail, later(sentAt, 5))).toMatchObject({ replies: 0 });
    expect(await bookmark()).toBe('215');
    expect(await run(gmail, later(sentAt, 10))).toMatchObject({ replies: 1 });
    expect((await record('contacts', 'c2')).leadStatus).toBe('replied');
    expect(await bookmark()).toBe('217');
  });

  it('catches up after Gmail forgets the bookmark: replies and bounces in our conversations are recorded', async () => {
    const { gmail, sentAt, threads } = await twoSent();
    const lastRead = (await env.DB.prepare("SELECT last_polled_at FROM mailboxes WHERE id = 'mbx1'").first()).last_polled_at;
    expect(lastRead).toBe(sentAt);
    gmail.historyExpired = true;
    gmail.inbox = ['in1', 'news', 'b2'];
    gmail.incoming.in1 = replyIn('in1', threads.c1, 'Asha <asha@acme.example>', 'Please stop writing');
    gmail.incoming.news = replyIn('news', 'someone-else', 'news@x.example');
    gmail.incoming.b2 = { id: 'b2', threadId: threads.c2, labelIds: ['INBOX'], payload: from('Mail Delivery Subsystem <mailer-daemon@googlemail.com>') };
    const reads = watched(gmail);
    const at = later(sentAt, 9 * 24 * 60);
    expect(await run(reads, at)).toMatchObject({ replies: 1, bounces: 1, errors: [] });
    // From a day before the mailbox was last read, and the unrelated message is never fetched.
    expect(gmail.searches).toEqual([`after:${Math.floor((Date.parse(lastRead) - 86_400_000) / 1000)}`]);
    expect(reads.calls.some((url) => url.includes('/messages/news'))).toBe(false);
    expect((await record('contacts', 'c1')).leadStatus).toBe('replied');
    expect(await record('contacts', 'c2')).toMatchObject({ doNotContact: true });
    // The bookmark starts again from now, and the next run reads history as usual.
    expect(await bookmark()).toBe('150');
    gmail.historyExpired = false;
    gmail.history = [];
    expect(await run(gmail, later(at, 5))).toMatchObject({ replies: 0, bounces: 0, errors: [] });
    expect(gmail.searches).toHaveLength(1);
  });

  it('takes the stop off again when stopping the lead fails, so the next run records the reply', async () => {
    const { gmail, sentAt, threads } = await twoSent();
    gmail.history = [{ messagesAdded: [{ message: { id: 'in1' } }] }];
    gmail.incoming.in1 = replyIn('in1', threads.c1, 'Asha <asha@acme.example>');
    await env.DB.prepare(`CREATE TRIGGER fail_contact_writes BEFORE UPDATE ON records WHEN NEW.collection = 'contacts'
      BEGIN SELECT RAISE(ABORT, 'contact writes fail'); END`).run();
    const failed = await run(gmail, later(sentAt, 5));
    expect(failed).toMatchObject({ replies: 0 });
    expect(failed.errors.join(' ')).toMatch(/in1 will be read again/);
    const sent = await env.DB.prepare('SELECT reply_at FROM mail_messages WHERE gmail_thread_id = ?1').bind(threads.c1).first();
    expect(sent.reply_at).toBeNull();

    await env.DB.prepare('DROP TRIGGER fail_contact_writes').run();
    expect(await run(gmail, later(sentAt, 10))).toMatchObject({ replies: 1 });
    expect((await record('contacts', 'c1')).outreach.camp1).toMatchObject({ state: 'stopped', stoppedReason: 'replied' });
  });
});

describe('connecting a mailbox', () => {
  it('stores the Google token encrypted, for the signed-in member only', async () => {
    const { rep } = await workspace({ mailbox: false });
    const bindings = { ...env, GMAIL_CLIENT_ID: 'mail-client', GMAIL_CLIENT_SECRET: 'mail-secret' };
    let nonce = '';
    const fetchImpl = async (input, init = {}) => {
      const url = String(input);
      if (url === TOKEN_URL) {
        expect(new URLSearchParams(init.body).get('client_id')).toBe('mail-client');
        return Response.json({
          access_token: 'access-1', refresh_token: 'refresh-secret', scope: 'openid email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly',
          id_token: await signIdToken(claimsFor('Puja@Out.example', { aud: 'mail-client', nonce })),
        });
      }
      if (url === `${GMAIL_API}/profile`) return Response.json({ historyId: '4242' });
      return google.fetch(input, init);
    };
    const get = (path, cookie) => handleRequest(new Request(`${ORIGIN}${path}`, { headers: { cookie }, redirect: 'manual' }), bindings, { fetch: fetchImpl });

    const start = await get('/auth/mail/connect', rep);
    const target = new URL(start.headers.get('location'));
    expect(target.searchParams.get('scope')).toContain('gmail.send');
    expect(target.searchParams.get('access_type')).toBe('offline');
    nonce = target.searchParams.get('nonce');
    const done = await get(`/auth/mail/callback?code=x&state=${target.searchParams.get('state')}`, `${rep}; ${cookiesFrom(start).join('; ')}`);
    expect(done.headers.get('location')).toBe('/#/outreach?tab=queue&mail=connected');

    const row = await env.DB.prepare('SELECT email, token_enc, history_id, status FROM mailboxes').first();
    expect(row).toMatchObject({ email: 'puja@out.example', history_id: '4242', status: 'active' });
    expect(row.token_enc).toMatch(/^v1\./);
    expect(row.token_enc).not.toContain('refresh-secret');

    const stale = await get(`/auth/mail/callback?code=x&state=wrong`, `${rep}; ${cookiesFrom(start).join('; ')}`);
    expect(stale.headers.get('location')).toContain('mail=expired');
    expect((await call('GET', '/auth/mail/connect')).status).toBe(401);
  });

  it('keeps the reply bookmark when a mailbox is connected again, so the gap is still read', async () => {
    const { repId, tenantId } = await workspace();
    await env.DB.prepare("UPDATE mailboxes SET status = 'disconnected', pause_reason = 'Connect it again' WHERE id = 'mbx1'").run();
    const id = await connectMailbox(env.DB, { tenantId, userId: repId, email: 'puja@out.example', tokenEnc: 'v1.new', historyId: '4242', now: new Date() });
    expect(id).toBe('mbx1');
    expect(await env.DB.prepare("SELECT history_id, status, token_enc FROM mailboxes WHERE id = 'mbx1'").first())
      .toEqual({ history_id: '100', status: 'active', token_enc: 'v1.new' });
    // A mailbox with no bookmark yet takes the new one.
    await env.DB.prepare("UPDATE mailboxes SET history_id = NULL WHERE id = 'mbx1'").run();
    await connectMailbox(env.DB, { tenantId, userId: repId, email: 'puja@out.example', tokenEnc: 'v1.new', historyId: '4242', now: new Date() });
    expect((await env.DB.prepare("SELECT history_id FROM mailboxes WHERE id = 'mbx1'").first()).history_id).toBe('4242');
  });
});

describe('the never-contact list cannot be lost by a settings save', () => {
  const settingsOf = async (cookie) => (await json(await call('GET', '/api/data', { cookie }))).body;

  it('keeps every entry when a member saves other settings from an old copy', async () => {
    const { owner, rep } = await workspace();
    await post(owner, '/api/changes', { ops: [{ op: 'settings', data: { suppression: ['bright.example'] } }] });
    // The rep's browser saves settings it loaded earlier, without the list and without a version.
    const saved = await post(rep, '/api/changes', { ops: [{ op: 'settings', data: { someOtherSetting: true } }] });
    expect(saved.body.settingsMerged).toBe(true);
    expect((await settingsOf(owner)).settings).toMatchObject({ someOtherSetting: true, suppression: ['bright.example'] });
    expect((await post(rep, '/api/mail/messages', { ...draft, contactId: 'c2' })).body.error).toBe('suppressed');
  });

  it('keeps entries the sender had not seen, and lets a save on the current copy remove one', async () => {
    const { owner } = await workspace();
    await post(owner, '/api/changes', { ops: [{ op: 'settings', data: { suppression: ['a@x.example'] } }] });
    const seen = (await settingsOf(owner)).settingsVersion;
    // Someone else adds an entry; a save made on the copy from before it cannot remove it.
    await post(owner, '/api/changes', { ops: [{ op: 'settings', data: { suppression: ['a@x.example', 'b@x.example'] }, baseVersion: seen }] });
    const stale = await post(owner, '/api/changes', { ops: [{ op: 'settings', data: { suppression: ['A@x.example'] }, baseVersion: seen }] });
    expect(stale.body.settingsMerged).toBe(true);
    expect((await settingsOf(owner)).settings.suppression).toEqual(['a@x.example', 'b@x.example']);
    // A removal made on the current copy is a deliberate one, and is saved as sent.
    const current = (await settingsOf(owner)).settingsVersion;
    const removed = await post(owner, '/api/changes', { ops: [{ op: 'settings', data: { suppression: ['b@x.example'] }, baseVersion: current }] });
    expect(removed.body.settingsMerged).toBe(false);
    expect(removed.body.settingsVersion).toBe(current + 1);
    expect((await settingsOf(owner)).settings.suppression).toEqual(['b@x.example']);
  });

  it('a server-side change to the settings is made again on top of a save that lands at the same moment', async () => {
    const { tenantId } = await workspace();
    const repo = tenantRepo(env.DB, tenantId);
    await repo.write({ settings: { suppression: ['first@x.example'] }, userId: 'u', now: new Date() });
    let calls = 0;
    await repo.updateSettings({
      userId: 'u', now: new Date(),
      async change(current) {
        calls += 1;
        // The first time round, someone else saves in between this read and the write.
        if (calls === 1) await repo.write({ settings: { ...current, theme: 'dark' }, userId: 'u', now: new Date() });
        return { ...current, suppression: [...current.suppression, 'optout@x.example'] };
      },
    });
    expect(calls).toBe(2);
    expect((await repo.settings()).data).toMatchObject({ theme: 'dark', suppression: ['first@x.example', 'optout@x.example'] });
  });
});

describe('a lead with a reply nobody has sorted is on hold in every campaign', () => {
  /** One sent email to c1 (camp1); c1 is also active in camp2. Then one incoming message in that thread. */
  async function sentThenIncoming(snippet) {
    const ws = await workspace();
    await post(ws.owner, '/api/changes', { ops: [
      upsert('campaigns', { id: 'camp2', name: 'Second wave', status: 'active', steps }),
      upsert('contacts', contact('c1', 'Asha Rao', { email: 'asha@acme.example', company: 'Acme Care', ownerId: ws.repId, outreach: { camp1: entry(), camp2: entry() } })),
    ] });
    const id = (await approve(ws.rep, draft)).body.message.id;
    const gmail = fakeGmail();
    await run(gmail, await dueTime(id));
    expect((await message(id)).status).toBe('sent');
    gmail.history = [{ messagesAdded: [{ message: { id: 'in1' } }] }];
    gmail.incoming.in1 = { id: 'in1', threadId: 't-g1', snippet, labelIds: ['INBOX'], payload: { headers: [{ name: 'From', value: 'Asha <asha@acme.example>' }] } };
    await run(gmail, new Date(Date.now() + 2 * 86_400_000).toISOString());
    const reply = await env.DB.prepare('SELECT id FROM mail_replies WHERE contact_id = ?1').bind('c1').first();
    return { ...ws, replyId: reply.id };
  }
  const patchReply = (cookie, id, body) => call('PATCH', `/api/mail/replies/${id}`, { cookie, body }).then(json);

  it('refuses another campaign after "please unsubscribe me" until the reply is sorted', async () => {
    const { rep, replyId } = await sentThenIncoming('Please unsubscribe me from all of this.');
    const second = await post(rep, '/api/mail/messages', { ...draft, campaignId: 'camp2' });
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ error: 'reply_waiting', message: 'This lead has a reply waiting to be sorted. Open it on the Replies tab first.' });
    const state = (await json(await call('GET', '/api/mail', { cookie: rep }))).body;
    expect(state.held).toEqual([{ contactId: 'c1', reason: 'reply_waiting' }]);

    // The rep confirms it as asked to stop: the hold stays, now for good.
    await patchReply(rep, replyId, { category: 'opt_out' });
    expect((await post(rep, '/api/mail/messages', { ...draft, campaignId: 'camp2' })).body.error).toBe('asked_to_stop');
    // Opt out marks them do not contact and stops every campaign, so nothing can be approved for them at all.
    await call('POST', `/api/mail/replies/${replyId}/opt-out`, { cookie: rep });
    expect((await record('contacts', 'c1')).doNotContact).toBe(true);
    expect((await post(rep, '/api/mail/messages', { ...draft, campaignId: 'camp2' })).status).toBe(409);
  });

  it('releases the other campaigns once a rep sorts the reply as something else', async () => {
    const { rep, replyId } = await sentThenIncoming('Who is this? What is the price?');
    expect((await post(rep, '/api/mail/messages', { ...draft, campaignId: 'camp2' })).body.error).toBe('reply_waiting');
    await patchReply(rep, replyId, { category: 'question' });
    expect((await post(rep, '/api/mail/messages', { ...draft, campaignId: 'camp2' })).status).toBe(201);
    expect((await json(await call('GET', '/api/mail', { cookie: rep }))).body.held).toEqual([]);
  });

  it('handling the reply or setting a reminder also releases the lead', async () => {
    const { rep, replyId } = await sentThenIncoming('Thanks, will look.');
    await patchReply(rep, replyId, { followUpOn: '2027-01-15' });
    expect((await json(await call('GET', '/api/mail', { cookie: rep }))).body.held).toEqual([]);
    await patchReply(rep, replyId, { followUpOn: null });
    expect((await json(await call('GET', '/api/mail', { cookie: rep }))).body.held).toHaveLength(1);
    await patchReply(rep, replyId, { status: 'handled' });
    expect((await json(await call('GET', '/api/mail', { cookie: rep }))).body.held).toEqual([]);
  });

  it('cancels an email already scheduled in another campaign at the moment of sending', async () => {
    const { rep, tenantId, repId } = await workspace();
    const id = (await post(rep, '/api/mail/messages', { ...draft, contactId: 'c2' })).body.message.id;
    // A reply from c2 to some earlier email arrives and nobody has sorted it yet.
    await env.DB.prepare(`INSERT INTO mail_replies (id, tenant_id, mailbox_id, owner_id, contact_id, campaign_id, mail_message_id, gmail_id, gmail_thread_id, received_at)
      VALUES ('rep1', ?1, 'mbx1', ?2, 'c2', 'camp-old', 'eml-old', 'g-old', 't-old', '2026-12-01T10:00:00.000Z')`).bind(tenantId, repId).run();
    const gmail = fakeGmail();
    await run(gmail, await dueTime(id));
    expect(gmail.sent).toHaveLength(0);
    expect(await message(id)).toMatchObject({ status: 'cancelled', error: 'The lead has a reply waiting to be sorted' });
  });
});

describe('saving the sending settings', () => {
  it('writes only the fields that were changed, so a save made at the same moment is not undone', async () => {
    const { owner, tenantId } = await workspace();
    const before = await mailSettings(env.DB, tenantId);
    await call('PATCH', '/api/mail/settings', { cookie: owner, body: { paused: true } });
    // Another admin's save, computed from the settings as they were before the pause, changes only the address.
    await saveMailSettings(env.DB, tenantId, { ...before, postalAddress: '2 Side St, Austin, TX 78701' }, new Date(), ['postalAddress']);
    expect(await mailSettings(env.DB, tenantId)).toMatchObject({ paused: true, postalAddress: '2 Side St, Austin, TX 78701' });
  });
});
