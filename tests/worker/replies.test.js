import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { encryptText } from '../../server/crypto.js';
import { resetGoogleKeyCache } from '../../server/google.js';
import { GMAIL_API, TOKEN_URL } from '../../server/mail/gmail.js';
import { REPLY_BODIES_PER_RUN, runMailJobs } from '../../server/mail/run.js';
import { handleRequest } from '../../server/app.js';
import { ORIGIN, addMember, call, contact, google, json, tenantWithOwner } from './helpers.js';

beforeEach(() => {
  resetGoogleKeyCache();
  google.tokenFor = null;
});

const post = async (cookie, path, body) => json(await call('POST', path, { cookie, body }));
/** Approves an email while sending is live: only those are really sent in production. */
const approveLive = async (cookie, body) => json(await handleRequest(new Request(`${ORIGIN}/api/mail/messages`, {
  method: 'POST', headers: { cookie, origin: ORIGIN, 'x-nexus': '1', 'content-type': 'application/json' }, body: JSON.stringify(body),
}), { ...env, MAIL_MODE: 'live' }));
const patch = async (cookie, path, body) => json(await call('PATCH', path, { cookie, body }));
const get = async (cookie, path) => json(await call('GET', path, { cookie }));
const upsert = (collection, data) => ({ op: 'upsert', collection, id: data.id, data });
const record = async (collection, id) => {
  const row = await env.DB.prepare('SELECT data FROM records WHERE collection = ?1 AND id = ?2 AND deleted = 0').bind(collection, id).first();
  return row ? JSON.parse(row.data) : null;
};
const replyRow = (id) => env.DB.prepare('SELECT * FROM mail_replies WHERE id = ?1').bind(id).first();
const activities = async () => (await env.DB.prepare("SELECT data FROM records WHERE collection = 'activities' AND deleted = 0").all()).results.map((row) => JSON.parse(row.data));
const b64 = (text) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const steps = [
  { dayOffset: 0, channel: 'email', subject: 'A question about {company}', body: 'Hi {firstName}', instructions: '' },
  { dayOffset: 3, channel: 'email', subject: '', body: 'Following up', instructions: '' },
];
const entry = { step: 0, state: 'active', nextDueAt: '2026-12-10', enrolledAt: '2026-12-10T09:00:00.000Z', wave: 1 };
const draft = (contactId) => ({ contactId, campaignId: 'camp1', subject: 'A question about Acme Care', body: 'Hi,\n\nOne idea for your site.\n\nRep' });

/** Pretend Gmail: sends, inbox history, and full messages with a text body. */
function fakeGmail() {
  const gmail = {
    sent: [], history: [], incoming: {}, requests: [], tokenStatus: 200, sendStatus: 200, fullStatus: {},
    async fetch(input, init = {}) {
      const url = String(input);
      gmail.requests.push(url);
      if (url === TOKEN_URL) {
        return gmail.tokenStatus === 200 ? Response.json({ access_token: 'access-1' }) : Response.json({ error: 'invalid_grant' }, { status: gmail.tokenStatus });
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
        // Like Gmail, each new message in the history says which conversation it is in.
        const withThread = (message) => ({ ...message, threadId: message.threadId || gmail.incoming[message.id]?.threadId });
        return Response.json({ historyId: '200', history: gmail.history.map((item) => ({ ...item, messagesAdded: (item.messagesAdded || []).map((added) => ({ message: withThread(added.message) })) })) });
      }
      if (url === `${GMAIL_API}/profile`) return Response.json({ historyId: '150' });
      const found = /\/messages\/([^?]+)/.exec(url);
      if (found && url.includes('format=full') && gmail.fullStatus[found[1]]) {
        return Response.json({ error: { message: 'Refused' } }, { status: gmail.fullStatus[found[1]] });
      }
      if (found && gmail.incoming[found[1]]) return Response.json(gmail.incoming[found[1]]);
      return new Response('not found', { status: 404 });
    },
    /** A reply from `from` in `threadId`, with `text` above a quoted copy of our email. */
    /** `quote: false` leaves our email in the reply the way a mail program the trimming does not know would. */
    reply(id, threadId, from, text, { quote = true } = {}) {
      gmail.incoming[id] = {
        id, threadId, labelIds: ['INBOX'], snippet: text.slice(0, 40), internalDate: String(Date.parse('2026-12-10T15:00:00.000Z')),
        payload: {
          mimeType: 'multipart/alternative',
          headers: [{ name: 'From', value: from }, { name: 'Subject', value: 'Re: A question about Acme Care' }, { name: 'Message-ID', value: `<${id}@acme.example>` }],
          parts: [{ mimeType: 'text/plain', body: { data: b64(quote ? `${text}\n\nOn Tue, Dec 8, 2026 at 9:14 AM Rep <puja@out.example> wrote:\n> Hi,\n> One idea.` : text) } }],
        },
      };
      gmail.history.push({ messagesAdded: [{ message: { id } }] });
    },
  };
  return gmail;
}
/** mode is a MAIL_MODE, or extra settings such as { MAIL_MODE: 'live', APP_ENV: 'staging' }. */
const modeEnv = (mode) => (typeof mode === 'string' ? { MAIL_MODE: mode } : mode);
/** Calls the API with sending live (or in another mode) and the pretend Gmail behind it. */
const answer = async (cookie, id, text, gmail, mode = 'live') => json(await handleRequest(new Request(`${ORIGIN}/api/mail/replies/${id}/answer`, {
  method: 'POST', headers: { cookie, origin: ORIGIN, 'x-nexus': '1', 'content-type': 'application/json' }, body: JSON.stringify({ body: text }),
}), { ...env, ...modeEnv(mode) }, { fetch: gmail.fetch }));
const run = (gmail, at = new Date().toISOString(), mode = 'live') => runMailJobs({ ...env, ...modeEnv(mode) }, { fetch: gmail.fetch, now: new Date(at) });

/** An owner, two reps each owning a lead with a sent campaign email, and both reps' mailboxes. */
async function workspace() {
  const { owner, tenant } = await tenantWithOwner('Next Website', 'owner@gmail.com');
  const rep = await addMember(owner, 'rep@gmail.com', 'member');
  const other = await addMember(owner, 'other@gmail.com', 'member');
  const members = (await get(owner, '/api/members')).body.members;
  const idOf = (email) => members.find((member) => member.email === email).userId;
  await post(owner, '/api/changes', { ops: [
    upsert('campaigns', { id: 'camp1', name: '504 wave 1', status: 'active', steps }),
    upsert('contacts', contact('c1', 'Asha Rao', { email: 'asha@acme.example', company: 'Acme Care', ownerId: idOf('rep@gmail.com'), outreach: { camp1: entry } })),
    upsert('contacts', contact('c2', 'Ravi Shah', { email: 'ravi@bright.example', ownerId: idOf('other@gmail.com'), outreach: { camp1: entry } })),
  ] });
  await call('PATCH', '/api/mail/settings', { cookie: owner, body: { postalAddress: '1 Main St, Austin, TX 78701' } });
  for (const [id, email, user] of [['mbx1', 'puja@out.example', 'rep@gmail.com'], ['mbx2', 'ravi@out.example', 'other@gmail.com']]) {
    await env.DB.prepare(`INSERT INTO mailboxes (id, tenant_id, user_id, email, token_enc, ramp_start, history_id, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5, '2026-01-01', '100', '2026-01-01T00:00:00.000Z')`)
      .bind(id, tenant.id, idOf(user), email, await encryptText(env.MAILBOX_KEY, 'refresh-1')).run();
  }
  const gmail = fakeGmail();
  const first = (await approveLive(rep, draft('c1'))).body.message.id;
  const second = (await approveLive(other, draft('c2'))).body.message.id;
  const due = async (id) => new Date(Date.parse((await env.DB.prepare('SELECT scheduled_for FROM mail_messages WHERE id = ?1').bind(id).first()).scheduled_for) + 60_000).toISOString();
  await run(gmail, await due(first));
  await run(gmail, await due(second));
  const thread = async (id) => (await env.DB.prepare('SELECT gmail_thread_id FROM mail_messages WHERE id = ?1').bind(id).first()).gmail_thread_id;
  return { owner, rep, other, tenantId: tenant.id, gmail, threads: { c1: await thread(first), c2: await thread(second) }, emails: { c1: first, c2: second } };
}

describe('storing replies', () => {
  it('keeps the text of a reply with the quote trimmed, sorts it, and still does everything the poll did before', async () => {
    const { rep, gmail, threads, emails } = await workspace();
    gmail.reply('in1', threads.c1, '"Asha Rao" <Asha@Acme.example>', "Yes, I'd be interested. What times work for you?");
    expect(await run(gmail)).toMatchObject({ replies: 1, repliesStored: 1, replyBodies: 0 });
    const lead = await record('contacts', 'c1');
    expect(lead).toMatchObject({ leadStatus: 'replied', outreach: { camp1: { state: 'stopped', stoppedReason: 'replied' } } });

    const { body } = await get(rep, '/api/mail/replies');
    expect(body.replies).toHaveLength(1);
    expect(body.replies[0]).toMatchObject({
      fromEmail: 'asha@acme.example', fromName: 'Asha Rao', body: "Yes, I'd be interested. What times work for you?", bodyPending: false,
      category: 'interested', categorySource: 'auto', status: 'open', contactId: 'c1', mailMessageId: emails.c1, rfcMessageId: '<in1@acme.example>',
      receivedAt: '2026-12-10T15:00:00.000Z', lead: { name: 'Asha Rao', company: 'Acme Care' }, mailbox: { email: 'puja@out.example', connected: true },
    });
    expect(body.replies[0].original).toMatchObject({ subject: 'A question about Acme Care' });
    expect(body.live).toBe(false);

    // Seeing the same message again stores nothing new.
    gmail.history = [{ messagesAdded: [{ message: { id: 'in1' } }] }];
    expect(await run(gmail)).toMatchObject({ repliesStored: 0 });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM mail_replies').first()).n).toBe(1);
  });

  it(`fetches at most ${REPLY_BODIES_PER_RUN} reply texts a run and picks up the rest on the next`, async () => {
    const { owner, gmail, threads } = await workspace();
    const total = REPLY_BODIES_PER_RUN + 3;
    for (let index = 0; index < total; index += 1) gmail.reply(`m${index}`, threads.c1, 'asha@acme.example', `Reply number ${index}. Not interested.`);
    gmail.requests = [];
    expect(await run(gmail)).toMatchObject({ repliesStored: total, replyBodies: 0 });
    expect(gmail.requests.filter((url) => url.includes('format=full'))).toHaveLength(REPLY_BODIES_PER_RUN);
    const waiting = (await get(owner, '/api/mail/replies')).body.replies.filter((reply) => reply.bodyPending);
    expect(waiting).toHaveLength(3);
    expect(waiting[0].body).toBe('Reply number 10. Not interested.');
    expect(waiting[0].category).toBe('other');

    gmail.history = [];
    expect(await run(gmail)).toMatchObject({ replyBodies: 3 });
    const all = (await get(owner, '/api/mail/replies')).body.replies;
    expect(all.every((reply) => !reply.bodyPending && reply.category === 'not_interested')).toBe(true);
  });

  it('does not mistake our own footer left in a reply for the lead asking to stop, but still sees a real request', async () => {
    const { owner, gmail, threads } = await workspace();
    await call('PATCH', '/api/mail/settings', { cookie: owner, body: { optOutLine: 'To opt out reply no thanks' } });
    const ourEmail = (await env.DB.prepare('SELECT body FROM mail_messages WHERE gmail_thread_id = ?1').bind(threads.c1).first()).body;
    gmail.reply('in1', threads.c1, 'asha@acme.example', `Sounds good, what times work?\n\n${ourEmail}\nTo opt out reply no thanks`, { quote: false });
    gmail.reply('in2', threads.c1, 'asha@acme.example', `Actually, please take me off your list.\n\n${ourEmail}`, { quote: false });
    await run(gmail);
    const byId = Object.fromEntries((await get(owner, '/api/mail/replies')).body.replies.map((reply) => [reply.rfcMessageId, reply]));
    expect(byId['<in1@acme.example>'].category).toBe('interested');
    expect(byId['<in2@acme.example>'].category).toBe('opt_out');
    // The stored text is what they sent; only the sorting ignores our lines.
    expect(byId['<in1@acme.example>'].body).toContain('To opt out reply no thanks');
  });

  it('gives a message Gmail refuses for good its preview as text, so the replies behind it are not held up', async () => {
    const { owner, gmail, threads } = await workspace();
    gmail.reply('bad', threads.c1, 'asha@acme.example', 'Not interested in this at all.');
    gmail.reply('busy', threads.c1, 'asha@acme.example', 'Sounds good, call me.');
    gmail.reply('good', threads.c1, 'asha@acme.example', 'What does an audit cost?');
    gmail.fullStatus = { bad: 400, busy: 503 };
    // The unreadable one is the oldest, so it is first in line for its text.
    gmail.incoming.bad.internalDate = String(Date.parse('2026-12-10T14:00:00.000Z'));
    gmail.incoming.busy.internalDate = String(Date.parse('2026-12-10T14:30:00.000Z'));
    const summary = await run(gmail);
    expect(summary.errors.join(' ')).toMatch(/Refused/);
    const replies = async () => Object.fromEntries((await get(owner, '/api/mail/replies')).body.replies.map((reply) => [reply.rfcMessageId, reply]));
    let now = await replies();
    expect(now['<bad@acme.example>']).toMatchObject({ bodyPending: false, body: 'Not interested in this at all.', category: 'not_interested' });
    expect(now['<good@acme.example>']).toMatchObject({ bodyPending: false, category: 'question' });
    // A busy Gmail is tried again next run rather than given up on.
    expect(now['<busy@acme.example>'].bodyPending).toBe(true);
    gmail.history = [];
    gmail.fullStatus = {};
    await run(gmail);
    now = await replies();
    expect(now['<busy@acme.example>']).toMatchObject({ bodyPending: false, category: 'interested' });
  });

  it('stores nothing in test mode, where no email is really sent', async () => {
    const { gmail, threads } = await workspace();
    gmail.reply('in1', threads.c1, 'asha@acme.example', 'Interested!');
    expect(await run(gmail, undefined, 'dry-run')).toMatchObject({ repliesStored: 0 });
  });
});

describe('who sees which replies', () => {
  it('shows a member only the replies that reached their mailbox, and an admin all of them, never across workspaces', async () => {
    const { owner, rep, other, gmail, threads } = await workspace();
    gmail.reply('in1', threads.c1, 'asha@acme.example', 'Interested!');
    gmail.reply('in2', threads.c2, 'ravi@bright.example', 'Not interested.');
    await run(gmail);
    const mine = (await get(rep, '/api/mail/replies')).body.replies;
    expect(mine.map((reply) => reply.contactId)).toEqual(['c1']);
    expect((await get(other, '/api/mail/replies')).body.replies.map((reply) => reply.contactId)).toEqual(['c2']);
    expect((await get(owner, '/api/mail/replies')).body.replies).toHaveLength(2);

    const theirs = (await get(owner, '/api/mail/replies')).body.replies.find((reply) => reply.contactId === 'c2').id;
    expect((await patch(rep, `/api/mail/replies/${theirs}`, { status: 'handled' })).status).toBe(404);
    expect((await post(rep, `/api/mail/replies/${theirs}/answer`, { body: 'Hi' })).status).toBe(404);
    expect((await post(rep, `/api/mail/replies/${theirs}/opt-out`, {})).status).toBe(404);

    const stranger = await tenantWithOwner('Other', 'stranger@gmail.com', 'tnt_other');
    expect((await get(stranger.owner, '/api/mail/replies')).body.replies).toEqual([]);
    expect((await patch(stranger.owner, `/api/mail/replies/${mine[0].id}`, { status: 'handled' })).status).toBe(404);
    expect((await call('GET', '/api/mail/replies')).status).toBe(401);
  });

  it('refuses changes that do not come from the app itself', async () => {
    const { rep, gmail, threads } = await workspace();
    gmail.reply('in1', threads.c1, 'asha@acme.example', 'Interested!');
    await run(gmail);
    const id = (await get(rep, '/api/mail/replies')).body.replies[0].id;
    expect((await call('PATCH', `/api/mail/replies/${id}`, { cookie: rep, body: { status: 'handled' }, csrf: false })).status).toBe(403);
    expect((await call('POST', `/api/mail/replies/${id}/opt-out`, { cookie: rep, body: {}, origin: 'https://evil.example' })).status).toBe(403);
    expect((await replyRow(id)).status).toBe('open');
  });
});

describe('the reply round trip on staging', () => {
  // The staging leads are plus-addresses on the test domain; a tester answers from the base address of that inbox.
  const STAGING = { APP_ENV: 'staging', MAIL_MODE: 'dry-run', STAGING_SEND_TO: 'getnext.website' };

  /** A rep with a connected mailbox (puja@out.example unless given) and one staging lead, its first email really sent. */
  async function stagingWorkspace({ leadEmail = 'asha+lead0001@getnext.website', mailboxEmail = 'puja@out.example' } = {}) {
    const { owner, tenant } = await tenantWithOwner('Staging test', 'owner@gmail.com');
    const rep = await addMember(owner, 'rep@gmail.com', 'member');
    const repId = (await get(owner, '/api/members')).body.members.find((member) => member.email === 'rep@gmail.com').userId;
    await post(owner, '/api/changes', { ops: [
      upsert('campaigns', { id: 'camp1', name: 'Staging test', status: 'active', steps }),
      upsert('contacts', contact('lead1', 'Asha Rao', { email: leadEmail, company: 'Acme Care', ownerId: repId, outreach: { camp1: entry } })),
    ] });
    await call('PATCH', '/api/mail/settings', { cookie: owner, body: { postalAddress: '1 Main St, Austin, TX 78701' } });
    await env.DB.prepare(`INSERT INTO mailboxes (id, tenant_id, user_id, email, token_enc, ramp_start, history_id, created_at)
      VALUES ('mbx1', ?1, ?2, ?3, ?4, '2026-01-01', '100', '2026-01-01T00:00:00.000Z')`).bind(tenant.id, repId, mailboxEmail, await encryptText(env.MAILBOX_KEY, 'refresh-1')).run();
    const gmail = fakeGmail();
    const sent = (await post(rep, '/api/mail/messages', draft('lead1'))).body.message.id;
    const due = new Date(Date.parse((await env.DB.prepare('SELECT scheduled_for FROM mail_messages WHERE id = ?1').bind(sent).first()).scheduled_for) + 60_000).toISOString();
    expect(await run(gmail, due, STAGING)).toMatchObject(leadEmail.endsWith('@getnext.website') ? { sent: 1 } : { sent: 0, dryRun: 1 });
    const thread = (await env.DB.prepare('SELECT gmail_thread_id FROM mail_messages WHERE id = ?1').bind(sent).first()).gmail_thread_id;
    return { owner, rep, gmail, thread, sent };
  }

  it('really sends to the plus-address, and matches a reply from the base address to the lead by its thread', async () => {
    const { rep, gmail, thread } = await stagingWorkspace();
    expect(gmail.sent[0].mime).toContain('To: asha+lead0001@getnext.website');
    gmail.reply('in1', thread, 'Asha Rao <asha@getnext.website>', 'Yes, I am interested. Let us talk next week.');
    expect(await run(gmail, undefined, STAGING)).toMatchObject({ replies: 1, repliesStored: 1 });
    const replies = (await get(rep, '/api/mail/replies')).body.replies;
    expect(replies).toEqual([expect.objectContaining({ fromEmail: 'asha@getnext.website', category: 'interested', contactId: 'lead1', lead: expect.objectContaining({ email: 'asha+lead0001@getnext.website' }) })]);
    expect(await record('contacts', 'lead1')).toMatchObject({ leadStatus: 'replied', outreach: { camp1: expect.objectContaining({ state: 'stopped', stoppedReason: 'replied' }) } });

    // Answering it from NEXUS really sends, because the base address is on the test domain too.
    const answered = await answer(rep, replies[0].id, 'Hi Asha,\n\nTuesday at 10am Eastern works.\n\nRep', gmail, STAGING);
    expect(answered.body).toMatchObject({ sent: true, reply: { status: 'handled' } });
    expect(gmail.sent.at(-1).mime).toContain('To: asha@getnext.website');
    expect(gmail.sent.at(-1).threadId).toBe(thread);
  });

  it('records an answer as a test when the person writing in is not on the list', async () => {
    const { rep, gmail, thread } = await stagingWorkspace();
    gmail.reply('in1', thread, 'Forwarded Friend <friend@elsewhere.example>', 'Asha passed this on. Call me?');
    await run(gmail, undefined, STAGING);
    const [reply] = (await get(rep, '/api/mail/replies')).body.replies;
    const before = gmail.sent.length;
    expect((await answer(rep, reply.id, 'Thanks, I will call.', gmail, STAGING)).body).toMatchObject({ sent: false, reply: { answerStatus: 'dry_run' } });
    expect(gmail.sent).toHaveLength(before);
  });

  it('files an opt-out reply as "Asked to stop", and the button blocks the lead and both of its addresses', async () => {
    const { owner, rep, gmail, thread } = await stagingWorkspace();
    gmail.reply('in1', thread, 'asha@getnext.website', 'Please remove me from your list.');
    await run(gmail, undefined, STAGING);
    const [reply] = (await get(rep, '/api/mail/replies')).body.replies;
    expect(reply.category).toBe('opt_out');
    await post(rep, `/api/mail/replies/${reply.id}/opt-out`, {});
    expect(await record('contacts', 'lead1')).toMatchObject({ doNotContact: true, leadStatus: 'not_interested' });
    expect((await get(owner, '/api/data')).body.settings.suppression).toEqual(['asha@getnext.website', 'asha+lead0001@getnext.website']);
  });

  it('does not take an email a mailbox sent to its own plus-address for the lead replying', async () => {
    // The tester connected asha@getnext.website and the lead is asha+lead0001@getnext.website: one Google account.
    const { gmail, thread, sent } = await stagingWorkspace({ mailboxEmail: 'asha@getnext.website' });
    // Gmail files a message sent to yourself in the inbox too, with both labels, from the mailbox's own address.
    gmail.incoming.self = { id: 'self', threadId: thread, labelIds: ['SENT', 'INBOX'], snippet: 'Hi', payload: { headers: [{ name: 'From', value: 'Rep <asha@getnext.website>' }] } };
    gmail.history.push({ messagesAdded: [{ message: { id: 'self' } }] });
    expect(await run(gmail, undefined, STAGING)).toMatchObject({ replies: 0 });
    expect(await record('contacts', 'lead1')).toMatchObject({ outreach: { camp1: expect.objectContaining({ state: 'active', step: 1 }) } });
    expect((await env.DB.prepare('SELECT reply_at FROM mail_messages WHERE id = ?1').bind(sent).first()).reply_at).toBeNull();
    // And a real answer typed in that same inbox comes from the same address, so it cannot be told apart either.
    gmail.reply('in2', thread, 'asha@getnext.website', 'Yes please');
    expect(await run(gmail, undefined, STAGING)).toMatchObject({ replies: 0 });
  });

  it('sends nothing and reads no inbox for a lead off the list', async () => {
    const { gmail } = await stagingWorkspace({ leadEmail: 'owner@real-dentist.example' });
    expect(gmail.sent).toHaveLength(0);
    gmail.requests.length = 0;
    await run(gmail, undefined, STAGING);
    expect(gmail.requests.filter((url) => url.includes('/history') || url.endsWith('/profile'))).toEqual([]);
  });
});

describe('working a reply', () => {
  async function withReply(text = "Yes, I'd be interested.", mode = 'live') {
    const setup = await workspace();
    setup.gmail.reply('in1', setup.threads.c1, 'Asha Rao <asha@acme.example>', text);
    await run(setup.gmail, undefined, mode);
    setup.reply = (await get(setup.rep, '/api/mail/replies')).body.replies[0];
    return setup;
  }

  it('changes the category, snoozes until a date, marks handled and reopens', async () => {
    const { rep, reply } = await withReply('Maybe after the new year.');
    expect(reply.category).toBe('not_now');
    const changed = await patch(rep, `/api/mail/replies/${reply.id}`, { category: 'interested' });
    expect(changed.body.reply).toMatchObject({ category: 'interested', categorySource: 'rep', status: 'open' });
    expect((await patch(rep, `/api/mail/replies/${reply.id}`, { category: 'spam' })).status).toBe(400);
    expect((await patch(rep, `/api/mail/replies/${reply.id}`, { followUpOn: 'next week' })).status).toBe(400);
    expect((await patch(rep, `/api/mail/replies/${reply.id}`, { followUpOn: '2027-01-05' })).body.reply).toMatchObject({ followUpOn: '2027-01-05', status: 'open' });

    const handled = await patch(rep, `/api/mail/replies/${reply.id}`, { status: 'handled' });
    expect(handled.body.reply).toMatchObject({ status: 'handled', handledHow: 'no_answer_needed' });
    expect((await get(rep, '/api/mail/replies')).body.replies).toEqual([]);
    expect((await get(rep, '/api/mail/replies?status=handled')).body.replies.map((item) => item.id)).toEqual([reply.id]);
    expect((await patch(rep, `/api/mail/replies/${reply.id}`, { status: 'open' })).body.reply).toMatchObject({ status: 'open', handledHow: null });
  });

  it('sorts the lead when a reply is handled as not interested, wrong person or meeting booked', async () => {
    const { rep, reply } = await withReply('Not interested.');
    await patch(rep, `/api/mail/replies/${reply.id}`, { status: 'handled', how: 'wrong_person' });
    expect((await record('contacts', 'c1')).leadStatus).toBe('bad_data');
    await patch(rep, `/api/mail/replies/${reply.id}`, { status: 'handled', how: 'meeting' });
    expect((await record('contacts', 'c1')).leadStatus).toBe('meeting');
    expect((await patch(rep, `/api/mail/replies/${reply.id}`, { status: 'handled', how: 'delete_everything' })).status).toBe(400);
  });

  it('answers in the same conversation right away, without the footer, and records it on the lead', async () => {
    const { rep, reply, gmail, emails } = await withReply();
    const sentBefore = gmail.sent.length;
    const answered = await answer(rep, reply.id, 'Hi Asha,\n\nGreat. Does Tuesday at 10am Eastern work?\n\nRep', gmail);
    expect(answered.status).toBe(200);
    expect(answered.body).toMatchObject({ sent: true, reply: { status: 'handled', handledHow: 'answered', answerStatus: 'sent' } });
    expect(gmail.sent).toHaveLength(sentBefore + 1);
    const { mime, threadId } = gmail.sent.at(-1);
    expect(threadId).toBe(reply.threadId);
    expect(mime).toContain('To: asha@acme.example');
    expect(mime).toContain('Subject: Re: A question about Acme Care');
    expect(mime).toContain('In-Reply-To: <in1@acme.example>');
    expect(mime).toContain(`References: <${emails.c1}@out.example> <in1@acme.example>`);
    const text = new TextDecoder().decode(Uint8Array.from(atob(mime.split('\r\n\r\n')[1].replace(/\r\n/g, '')), (c) => c.charCodeAt(0)));
    expect(text).toBe('Hi Asha,\r\n\r\nGreat. Does Tuesday at 10am Eastern work?\r\n\r\nRep');
    expect(text).not.toContain('Main St');
    expect((await activities()).find((item) => item.mailReplyId === reply.id)).toMatchObject({ type: 'email', contactId: 'c1', outcome: 'Answered' });
    // Not a cold email: nothing new in the sending schedule.
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_messages WHERE status = 'scheduled'").first()).n).toBe(0);
    expect((await answer(rep, reply.id, 'Again', gmail)).body.error).toBe('already_answered');
  });

  it('adds the receiving mailbox signature under an answer, and keeps the rep text alone as the answer', async () => {
    const { rep, reply, gmail } = await withReply();
    expect(reply.mailbox.signed).toBe(false);
    await patch(rep, '/api/mail/mailboxes/mbx1', { signature: 'Puja Sharma\nGrowth Lead' });
    expect((await get(rep, '/api/mail/replies')).body.replies[0].mailbox.signed).toBe(true);
    const tested = await answer(rep, reply.id, 'Hi Asha,\n\nTuesday?\n\nBest regards,', gmail, 'dry-run');
    expect(tested.body.reply.answerBody).toBe('Hi Asha,\n\nTuesday?\n\nBest regards,');
    await answer(rep, reply.id, 'Hi Asha,\n\nTuesday?\n\nBest regards,', gmail);
    const { mime } = gmail.sent.at(-1);
    const text = new TextDecoder().decode(Uint8Array.from(atob(mime.split('\r\n\r\n')[1].replace(/\r\n/g, '')), (c) => c.charCodeAt(0)));
    expect(text).toBe('Hi Asha,\r\n\r\nTuesday?\r\n\r\nBest regards,\r\n\r\nPuja Sharma\r\nGrowth Lead');
  });

  it('lets only the owner of the receiving mailbox send the answer, though an admin can still sort it', async () => {
    const { owner, rep, reply, gmail } = await withReply();
    const admin = (await get(owner, '/api/mail/replies')).body.replies[0];
    expect(admin.mailbox.mine).toBe(false);
    expect(reply.mailbox.mine).toBe(true);
    const sentBefore = gmail.sent.length;
    const refused = await answer(owner, reply.id, 'Hi Asha, Tuesday?', gmail);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: 'not_mailbox_owner', message: 'Only the person whose mailbox received this reply can answer it. Ask them to send the answer.' });
    expect(gmail.sent).toHaveLength(sentBefore);
    expect(await replyRow(reply.id)).toMatchObject({ status: 'open', answer_status: null });
    expect((await patch(owner, `/api/mail/replies/${reply.id}`, { category: 'question', followUpOn: '2027-01-05' })).status).toBe(200);
    expect((await answer(rep, reply.id, 'Hi Asha, Tuesday?', gmail)).status).toBe(200);
  });

  it('records the answer and sends nothing outside live mode', async () => {
    const { rep, reply, gmail } = await withReply();
    const sentBefore = gmail.sent.length;
    const response = await answer(rep, reply.id, 'Thanks Asha. Tuesday?', gmail, 'dry-run');
    expect(response.body).toMatchObject({ sent: false, reply: { answerStatus: 'dry_run', answerBody: 'Thanks Asha. Tuesday?', status: 'open', handledHow: null } });
    expect(gmail.sent).toHaveLength(sentBefore);
    expect((await activities()).find((item) => item.mailReplyId === reply.id).title).toContain('test mode');
  });

  it('does not lock a reply answered in test mode: the real answer can still be sent once the site is live', async () => {
    const { rep, reply, gmail } = await withReply();
    const sentBefore = gmail.sent.length;
    await answer(rep, reply.id, 'Thanks Asha. Tuesday?', gmail, 'dry-run');
    // Still on the desk, and a second test answer is allowed too.
    expect((await get(rep, '/api/mail/replies')).body.replies.map((item) => item.id)).toEqual([reply.id]);
    expect((await answer(rep, reply.id, 'Thanks Asha. Wednesday?', gmail, 'dry-run')).body.reply).toMatchObject({ answerStatus: 'dry_run', answerBody: 'Thanks Asha. Wednesday?' });
    const real = await answer(rep, reply.id, 'Thanks Asha. Tuesday at 10?', gmail);
    expect(real.body).toMatchObject({ sent: true, reply: { answerStatus: 'sent', status: 'handled', handledHow: 'answered' } });
    expect(gmail.sent).toHaveLength(sentBefore + 1);
    expect(gmail.sent.at(-1).mime).toContain('To: asha@acme.example');
    // A real answer does lock it.
    expect((await answer(rep, reply.id, 'Again', gmail)).body.error).toBe('already_answered');
    expect(gmail.sent).toHaveLength(sentBefore + 1);
  });

  it('on staging, really sends an answer to an allowed address only, and says which list is in force', async () => {
    const allowed = await withReply();
    const sentBefore = allowed.gmail.sent.length;
    const sent = await answer(allowed.rep, allowed.reply.id, 'Thanks Asha. Tuesday?', allowed.gmail, { APP_ENV: 'staging', STAGING_SEND_TO: 'acme.example' });
    expect(sent.body).toMatchObject({ sent: true, reply: { status: 'handled' } });
    expect(allowed.gmail.sent).toHaveLength(sentBefore + 1);
    expect(allowed.gmail.sent.at(-1).mime).toContain('To: asha@acme.example');
    const list = await handleRequest(new Request(`${ORIGIN}/api/mail/replies`, { headers: { cookie: allowed.rep } }), { ...env, APP_ENV: 'staging', STAGING_SEND_TO: 'acme.example' }).then((r) => r.json());
    expect(list).toMatchObject({ live: false, sendTo: ['acme.example'] });
  });

  it('on staging, records an answer to an address not on the list', async () => {
    const { rep, reply, gmail } = await withReply();
    const sentBefore = gmail.sent.length;
    const response = await answer(rep, reply.id, 'Thanks Asha. Tuesday?', gmail, { APP_ENV: 'staging', STAGING_SEND_TO: 'other.example' });
    expect(response.body).toMatchObject({ sent: false, reply: { answerStatus: 'dry_run' } });
    expect(gmail.sent).toHaveLength(sentBefore);
  });

  it('never sends an answer on staging, even when MAIL_MODE says live', async () => {
    const { rep, reply, gmail } = await withReply();
    const sentBefore = gmail.sent.length;
    const response = await answer(rep, reply.id, 'Thanks Asha. Tuesday?', gmail, { MAIL_MODE: 'live', APP_ENV: 'staging' });
    expect(response.body).toMatchObject({ sent: false, reply: { answerStatus: 'dry_run', status: 'open' } });
    expect(gmail.sent).toHaveLength(sentBefore);
  });

  it('refuses an answer that breaks the rules, and leaves the reply open', async () => {
    const { rep, reply, gmail } = await withReply();
    const sentBefore = gmail.sent.length;
    const refused = await post(rep, `/api/mail/replies/${reply.id}/answer`, { body: 'We guarantee you will be compliant: https://a.example and https://b.example <b>now</b>' });
    expect(refused.status).toBe(422);
    expect(refused.body.problems).toEqual([
      'Remove the word “compliant”. We never promise that.',
      'Remove the word “guaranteed”. We never promise that.',
      'Use plain text only, with no HTML.',
      'Use one link at most (this has 2).',
    ]);
    expect((await post(rep, `/api/mail/replies/${reply.id}/answer`, { body: '  ' })).body.problems).toEqual(['The message is empty.']);
    expect(gmail.sent).toHaveLength(sentBefore);
    expect(await replyRow(reply.id)).toMatchObject({ status: 'open', answer_status: null });
  });

  it('refuses to answer from a disconnected mailbox, and lets the rep try again when Gmail fails', async () => {
    const { rep, reply, gmail } = await withReply();
    gmail.sendStatus = 503;
    const failed = await answer(rep, reply.id, 'Tuesday?', gmail);
    expect(failed.status).toBe(502);
    expect(await replyRow(reply.id)).toMatchObject({ status: 'open', answer_status: null });
    await env.DB.prepare("UPDATE mailboxes SET status = 'disconnected', token_enc = NULL WHERE id = 'mbx1'").run();
    gmail.sendStatus = 200;
    expect((await answer(rep, reply.id, 'Tuesday?', gmail)).body.error).toBe('mailbox_disconnected');
    // A token this MAILBOX_KEY cannot read is a setup fault: nothing is sent and the mailbox is left as it is.
    await env.DB.prepare("UPDATE mailboxes SET status = 'active', token_enc = 'x' WHERE id = 'mbx1'").run();
    const unreadable = await answer(rep, reply.id, 'Tuesday?', gmail);
    expect(unreadable.status).toBe(503);
    expect(unreadable.body.error).toBe('mailbox_key');
    expect(await env.DB.prepare("SELECT status FROM mailboxes WHERE id = 'mbx1'").first()).toEqual({ status: 'active' });
    expect(await replyRow(reply.id)).toMatchObject({ status: 'open', answer_status: null });
    // Google refusing the mailbox (invalid_grant) does disconnect it.
    await env.DB.prepare("UPDATE mailboxes SET token_enc = ?1 WHERE id = 'mbx1'").bind(await encryptText(env.MAILBOX_KEY, 'refresh-1')).run();
    gmail.tokenStatus = 400;
    expect((await answer(rep, reply.id, 'Tuesday?', gmail)).status).toBe(409);
    expect(await env.DB.prepare("SELECT status FROM mailboxes WHERE id = 'mbx1'").first()).toEqual({ status: 'disconnected' });
  });

  it('opts the lead out for good: do not contact, never-contact list, waiting emails cancelled, reply closed', async () => {
    const { owner, rep } = await withReply('Please remove me from your list.');
    const reply = (await get(rep, '/api/mail/replies')).body.replies[0];
    expect(reply.category).toBe('opt_out');
    // Sorting it as an opt-out does not by itself change the lead.
    expect((await record('contacts', 'c1')).doNotContact).toBeFalsy();
    // Something still waiting for this lead (another campaign step queued before the reply was handled).
    await env.DB.prepare(`INSERT INTO mail_messages (id, tenant_id, mailbox_id, contact_id, campaign_id, step_index, to_email, subject, body, status, approved_by, approved_at, scheduled_for)
      SELECT 'eml_wait', tenant_id, mailbox_id, contact_id, campaign_id, 5, to_email, 'x', 'x', 'scheduled', approved_by, approved_at, '2027-01-01T14:00:00.000Z' FROM mail_messages WHERE contact_id = 'c1' LIMIT 1`).run();

    const done = await post(rep, `/api/mail/replies/${reply.id}/opt-out`, {});
    expect(done.body.reply).toMatchObject({ status: 'handled', handledHow: 'opt_out', category: 'opt_out' });
    expect(await record('contacts', 'c1')).toMatchObject({ doNotContact: true });
    expect((await env.DB.prepare("SELECT status, error FROM mail_messages WHERE id = 'eml_wait'").first())).toEqual({ status: 'cancelled', error: 'The lead asked not to be contacted' });
    const settings = (await get(owner, '/api/data')).body.settings;
    expect(settings.suppression).toEqual(['asha@acme.example']);
    expect(settings.postalAddress).toBeUndefined();
    // Doing it twice adds nothing twice.
    await post(rep, `/api/mail/replies/${reply.id}/opt-out`, {});
    expect((await get(owner, '/api/data')).body.settings.suppression).toEqual(['asha@acme.example']);
    expect((await post(rep, `/api/mail/replies/${reply.id}/answer`, { body: 'Understood.' })).body.error).toBe('do_not_contact');
  });
});
