import { approvedMayGo, isStaging, mailIsLive, sendToLabel } from '../app-env.js';
import { HttpError, json, parseCookies, readJson, redirect, serializeCookie } from '../http.js';
import { encryptText, randomToken, sha256, signValue, verifyValue } from '../crypto.js';
import { GOOGLE_AUTH_URL, verifyIdToken } from '../google.js';
import { cookieNames, isSecure } from '../session.js';
import { GMAIL_SCOPES, TOKEN_URL, mailClient, profile } from './gmail.js';
import { cleanFindingKinds } from '../../js/findings.js';
import { BATCH_LIMIT, approvalModeOf } from '../../js/campaigns.js';
import { cleanSignature, isSuppressed, lintEmail, scannerUrlProblem, signatureProblems, signedProblems, withFooter, withSignature } from './lint.js';
import { DEFAULT_WINDOW, capFor, nextSlot, zoned } from './schedule.js';
import {
  HOLDS_SLOT, HOLD_MESSAGES, cancelScheduled, connectMailbox, getMailbox, getMessage, heldContacts, insertMessage, lastSent, leadAndCampaign,
  listMailboxes, mailSettings, recentMessages, replyHold, saveMailSettings, suppressionList, takenSlots,
} from './store.js';

const OAUTH_TTL_MS = 10 * 60 * 1000;
const isAdmin = (ctx) => ctx.auth.role === 'admin' || ctx.auth.role === 'owner';
const mailCookie = (url) => `${cookieNames(url).oauth}_mail`;
const back = (code) => `/#/outreach?tab=queue&mail=${encodeURIComponent(code)}`;

/** Sending needs a key to protect mailbox tokens and a Google app to connect mailboxes with. */
function missingConfig(env) {
  const client = mailClient(env);
  return [!env.MAILBOX_KEY && 'MAILBOX_KEY', !client.id && 'GMAIL_CLIENT_ID', !client.secret && 'GMAIL_CLIENT_SECRET', !env.COOKIE_SECRET && 'COOKIE_SECRET'].filter(Boolean);
}

function publicMessage(message) {
  const { body, tenantId, rfcMessageId, threadId, ...rest } = message;
  return rest;
}

/** Everything the Outreach view needs to know about sending: rules, mailboxes with today's room, and recent emails. */
export async function mailState(ctx) {
  const { db, now } = ctx;
  const tenantId = ctx.auth.tenantId;
  const [settings, mailboxes, messages, held] = await Promise.all([
    mailSettings(db, tenantId), listMailboxes(db, tenantId), recentMessages(db, tenantId, now), heldContacts(db, tenantId),
  ]);
  const today = zoned(now, DEFAULT_WINDOW.timeZone).day;
  const usedToday = new Map();
  for (const message of messages) {
    if (!HOLDS_SLOT.includes(message.status) || zoned(new Date(message.scheduledFor), DEFAULT_WINDOW.timeZone).day !== today) continue;
    usedToday.set(message.mailboxId, (usedToday.get(message.mailboxId) || 0) + 1);
  }
  return json({
    ready: missingConfig(ctx.env).length === 0,
    live: mailIsLive(ctx.env),
    // On staging: the addresses and domains that really get email (empty: nothing is sent).
    ...(isStaging(ctx.env) ? { sendTo: sendToLabel(ctx.env) } : {}),
    window: DEFAULT_WINDOW,
    settings,
    mailboxes: mailboxes.map(({ historyId, lastPolledAt, hasToken, tenantId: _tenant, ...mailbox }) => ({
      ...mailbox, mine: mailbox.userId === ctx.auth.user.id, capToday: capFor(mailbox, today), usedToday: usedToday.get(mailbox.id) || 0,
    })),
    // goesOut: whether this email really goes when its time comes (in production only when live, and only if it was
    // approved while live; on staging, only to the allow-list), so a recorded test send and a real one can be told apart.
    messages: messages.map((message) => ({ ...publicMessage(message), goesOut: approvedMayGo(ctx.env, message.to, message.approvedLive) })),
    // Leads on hold because of a reply nobody has sorted yet (or one sorted as asked to stop): the Queue leaves them out.
    held,
  });
}

export async function updateMailSettings(ctx) {
  const body = await readJson(ctx.request);
  const problem = 'scannerUrl' in body ? scannerUrlProblem(body.scannerUrl) : '';
  if (problem) throw new HttpError(400, 'bad_scanner_url', problem);
  const current = await mailSettings(ctx.db, ctx.auth.tenantId);
  return json({ settings: await saveMailSettings(ctx.db, ctx.auth.tenantId, { ...current, ...body }, ctx.now, Object.keys(body)) });
}

/** Sends the person to Google to let NEXUS send from, and read replies in, one of their mailboxes. */
export async function connect(ctx) {
  const { env, url, now } = ctx;
  if (missingConfig(env).length) return redirect(back('not_ready'));
  const state = randomToken(16);
  const verifier = randomToken(32);
  const nonce = randomToken(16);
  const sealed = await signValue(env.COOKIE_SECRET, { state, verifier, nonce, userId: ctx.auth.user.id, tenantId: ctx.auth.tenantId, exp: now.getTime() + OAUTH_TTL_MS });
  const target = new URL(GOOGLE_AUTH_URL);
  target.search = new URLSearchParams({
    client_id: mailClient(env).id,
    redirect_uri: `${url.origin}/auth/mail/callback`,
    response_type: 'code',
    scope: GMAIL_SCOPES,
    state,
    nonce,
    code_challenge: await sha256(verifier),
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'consent select_account',
  }).toString();
  return redirect(target, [serializeCookie(mailCookie(url), sealed, { maxAge: OAUTH_TTL_MS / 1000, secure: isSecure(url) })]);
}

export async function connectCallback(ctx) {
  const { env, url, now, request, db } = ctx;
  const cleared = [serializeCookie(mailCookie(url), '', { maxAge: 0, secure: isSecure(url) })];
  const done = (code) => redirect(back(code), cleared);
  if (missingConfig(env).length) return done('not_ready');
  if (url.searchParams.get('error')) return done('cancelled');
  const stored = await verifyValue(env.COOKIE_SECRET, parseCookies(request.headers.get('cookie'))[mailCookie(url)]);
  const code = url.searchParams.get('code');
  if (!stored || stored.exp < now.getTime() || stored.state !== url.searchParams.get('state') || !code
    || stored.userId !== ctx.auth.user.id || stored.tenantId !== ctx.auth.tenantId) return done('expired');

  const client = mailClient(env);
  const response = await ctx.fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code, client_id: client.id, client_secret: client.secret, redirect_uri: `${url.origin}/auth/mail/callback`,
      grant_type: 'authorization_code', code_verifier: stored.verifier,
    }).toString(),
  });
  if (!response.ok) return done('google_error');
  const tokens = await response.json();
  const granted = String(tokens.scope || '');
  if (!tokens.refresh_token || !granted.includes('gmail.send') || !granted.includes('gmail.readonly')) return done('not_granted');

  let claims;
  try {
    claims = await verifyIdToken(tokens.id_token, { clientId: client.id, nonce: stored.nonce, fetch: ctx.fetch, now: now.getTime() });
  } catch {
    return done('google_error');
  }
  let historyId = null;
  try {
    historyId = String((await profile(ctx.fetch, tokens.access_token)).historyId || '') || null;
  } catch {
    return done('google_error');
  }
  const id = await connectMailbox(db, {
    tenantId: ctx.auth.tenantId, userId: ctx.auth.user.id, email: String(claims.email).toLowerCase(),
    tokenEnc: await encryptText(env.MAILBOX_KEY, tokens.refresh_token), historyId, now,
  });
  return done(id ? 'connected' : 'taken');
}

/** Pause or resume a mailbox or change its signature (its owner or an admin), or change its daily cap (admins). */
export async function updateMailbox(ctx) {
  const body = await readJson(ctx.request);
  const mailbox = await getMailbox(ctx.db, ctx.auth.tenantId, ctx.params.id);
  if (!mailbox) throw new HttpError(404, 'not_found', 'That mailbox is not connected');
  if (!isAdmin(ctx) && mailbox.userId !== ctx.auth.user.id) throw new HttpError(403, 'forbidden', 'Only the mailbox owner or an admin can change it');
  const sets = [];
  const values = [];
  if (body.status != null) {
    if (!['active', 'paused'].includes(body.status)) throw new HttpError(400, 'bad_status', 'A mailbox can be active or paused');
    if (body.status === 'active' && !mailbox.hasToken) throw new HttpError(409, 'disconnected', 'Connect the mailbox again first');
    sets.push('status = ?', 'pause_reason = ?');
    values.push(body.status, body.status === 'paused' ? 'Paused by a person' : null);
  }
  if (body.dailyCap != null) {
    if (!isAdmin(ctx)) throw new HttpError(403, 'forbidden', 'Only workspace admins can change the daily cap');
    const cap = Number(body.dailyCap);
    if (!Number.isInteger(cap) || cap < 1 || cap > 40) throw new HttpError(400, 'bad_cap', 'The daily cap must be between 1 and 40');
    sets.push('daily_cap = ?');
    values.push(cap);
  }
  if (body.signature != null) {
    if (typeof body.signature !== 'string') throw new HttpError(400, 'bad_signature', 'The signature must be text');
    const problems = signatureProblems(body.signature);
    if (problems.length) return json({ error: 'needs_changes', message: 'This signature cannot be saved yet.', problems }, { status: 422 });
    sets.push('signature = ?');
    values.push(cleanSignature(body.signature));
  }
  if (sets.length) {
    await ctx.db.prepare(`UPDATE mailboxes SET ${sets.join(', ')} WHERE tenant_id = ? AND id = ?`).bind(...values, ctx.auth.tenantId, mailbox.id).run();
  }
  const { historyId, lastPolledAt, hasToken, tenantId, ...rest } = await getMailbox(ctx.db, ctx.auth.tenantId, mailbox.id);
  return json({ mailbox: rest });
}

/** Disconnects a mailbox: forgets its token and cancels whatever was still waiting to go from it. */
export async function removeMailbox(ctx) {
  const mailbox = await getMailbox(ctx.db, ctx.auth.tenantId, ctx.params.id);
  if (!mailbox) throw new HttpError(404, 'not_found', 'That mailbox is not connected');
  if (!isAdmin(ctx) && mailbox.userId !== ctx.auth.user.id) throw new HttpError(403, 'forbidden', 'Only the mailbox owner or an admin can disconnect it');
  await ctx.db.prepare("UPDATE mailboxes SET token_enc = NULL, status = 'disconnected', pause_reason = 'Disconnected' WHERE id = ?1").bind(mailbox.id).run();
  const cancelled = await cancelScheduled(ctx.db, ctx.auth.tenantId, { mailboxId: mailbox.id, reason: 'The mailbox was disconnected' });
  return json({ cancelled });
}

/** What every approval in one request shares: the workspace's rules, its never-contact list and this person's mailboxes. */
async function approvalContext(ctx) {
  const { db } = ctx;
  const tenantId = ctx.auth.tenantId;
  const [settings, suppression, mailboxes] = await Promise.all([mailSettings(db, tenantId), suppressionList(db, tenantId), listMailboxes(db, tenantId)]);
  return { settings, suppression, mine: mailboxes.filter((mailbox) => mailbox.userId === ctx.auth.user.id && mailbox.status === 'active' && mailbox.hasToken) };
}

/**
 * Approves one email to one lead, or says why not. The server, not the browser, decides whether it may go: the lead
 * must be the approver's, still due this step, contactable, and the text must pass every check. It is then given the
 * mailbox's next free time. Both the single and the batch route use this, so the rules are the same for both.
 * Returns { message, mailbox } or { refused: { status, code, message, problems? } }.
 * `onlyDay` (batch): a free time on any other day than this one comes back as "no room".
 */
async function approveOne(ctx, item, shared, { batch = false, onlyDay = null } = {}) {
  const { db, now } = ctx;
  const tenantId = ctx.auth.tenantId;
  const refused = (status, code, message, extra = {}) => ({ refused: { status, code, message, ...extra } });
  if (typeof item?.contactId !== 'string' || typeof item?.campaignId !== 'string') return refused(400, 'bad_request', 'Choose a lead and a campaign');

  const { contact, campaign } = await leadAndCampaign(db, tenantId, item.contactId, item.campaignId);
  if (!contact || !campaign) return refused(404, 'not_found', 'That lead or campaign no longer exists');
  if (contact.ownerId !== ctx.auth.user.id) return refused(403, 'not_owner', 'Only the person who owns this lead can approve its emails. Assign the lead first.');
  if (campaign.status !== 'active') return refused(409, 'campaign_inactive', 'This campaign is not running');
  if (batch && approvalModeOf(campaign) !== 'batch') return refused(409, 'not_batch', 'This campaign approves its emails one at a time');
  const entry = contact.outreach?.[campaign.id];
  const step = entry && campaign.steps?.[entry.step];
  if (!entry || entry.state !== 'active' || !step) return refused(409, 'not_due', 'This lead is no longer waiting at a step of this campaign');
  if (step.channel !== 'email') return refused(409, 'not_email', 'This step is not an email');
  if (contact.doNotContact) return refused(409, 'do_not_contact', 'This lead is marked do not contact');
  const to = String(contact.email || '').trim().toLowerCase();
  if (isSuppressed(to, shared.suppression)) return refused(409, 'suppressed', 'This address is on the never-contact list');
  const hold = await replyHold(db, tenantId, contact.id);
  if (hold) return refused(409, hold, HOLD_MESSAGES[hold]);

  const { settings } = shared;
  if (settings.paused) return refused(409, 'paused', 'Sending is paused for the whole workspace');
  // A follow-up goes from the mailbox that sent this lead the earlier email, so it stays in the same conversation and
  // comes from the same address. Only if that mailbox is no longer one of this rep's active ones does it go from another.
  const earlier = item.mailboxId ? null : await lastSent(db, { tenantId, contactId: contact.id, campaignId: campaign.id });
  const same = earlier ? shared.mine.filter((mailbox) => mailbox.id === earlier.mailboxId) : [];
  const wanted = item.mailboxId ? shared.mine.filter((mailbox) => mailbox.id === item.mailboxId) : same.length ? same : shared.mine;
  if (!wanted.length) return refused(409, 'no_mailbox', 'Connect your outreach mailbox before approving emails');

  // A follow-up continues the conversation started by the earlier email, so it may leave the subject blank.
  let subject = String(item.subject ?? '').trim();
  const text = String(item.body ?? '');
  const since = new Date(now.getTime() - 86_400_000);
  let best = null;
  for (const mailbox of wanted) {
    const slot = nextSlot({ now, mailbox, taken: await takenSlots(db, mailbox.id, since) });
    if (slot && (!best || slot < best.slot)) best = { mailbox, slot };
  }
  if (!best) return refused(409, 'no_slot', 'Your mailbox has no free sending time in the coming weeks');
  if (onlyDay && zoned(best.slot, DEFAULT_WINDOW.timeZone).day !== onlyDay) {
    return refused(409, 'no_room', 'No room today: the mailbox has reached its daily limit. It stays in your Queue.');
  }
  if (!subject) {
    const inThread = await lastSent(db, { tenantId, contactId: contact.id, campaignId: campaign.id, mailboxId: best.mailbox.id });
    if (inThread) subject = /^re:/i.test(inThread.subject) ? inThread.subject : `Re: ${inThread.subject}`;
  }
  // The mailbox's signature goes in now, so the Queue shows exactly what will go and a later change to the signature
  // does not change emails already approved. It is checked with the rest: a link in it counts towards the one link.
  const signed = withSignature(text, best.mailbox.signature);
  const problems = signedProblems(lintEmail({ subject, body: signed, to, settings }), lintEmail({ subject, body: withSignature(text, ''), to, settings }), best.mailbox);
  if (problems.length) return refused(422, 'needs_changes', 'This email cannot be approved yet.', { problems });

  let id;
  try {
    id = await insertMessage(db, {
      tenantId, mailboxId: best.mailbox.id, contactId: contact.id, campaignId: campaign.id, stepIndex: entry.step, to, subject,
      body: withFooter(signed, settings), approvedBy: ctx.auth.user.id, now, scheduledFor: best.slot,
      // Whether sending is live now. In production an email approved in test mode is never really sent later.
      approvedLive: mailIsLive(ctx.env),
      // Which site findings the rep kept in the email, for a later look at whether they get more replies. Unknown kinds are dropped.
      findings: cleanFindingKinds(item.findings),
    });
  } catch (error) {
    if (/UNIQUE/i.test(String(error?.message))) return refused(409, 'already_approved', 'An email for this step is already scheduled or sent');
    throw error;
  }
  return { message: publicMessage(await getMessage(db, tenantId, id)), mailbox: best.mailbox.email };
}

/** A person approves one email to one lead (see approveOne for every check). */
export async function approveMessage(ctx) {
  const body = await readJson(ctx.request, 100_000);
  const result = await approveOne(ctx, body, await approvalContext(ctx));
  if (result.refused) {
    const { status, code, message, problems } = result.refused;
    if (problems) return json({ error: code, message, problems }, { status });
    throw new HttpError(status, code, message);
  }
  return json(result, { status: 201 });
}

/**
 * A person approves up to BATCH_LIMIT emails of a batch campaign at once, each one already shown to them in the Queue.
 * Every item goes through exactly the checks of a single approval, on its own: one refused item does not stop the rest.
 * They fill the next free times of one sending day (the day the first one lands on); once that day's limit is used up,
 * the rest come back as "no room today" and stay in the Queue. Returns one result per item, in order.
 */
export async function approveBatch(ctx) {
  const body = await readJson(ctx.request, 1_000_000);
  if (!Array.isArray(body.items) || !body.items.length) throw new HttpError(400, 'bad_request', 'Choose the emails to approve');
  if (body.items.length > BATCH_LIMIT) throw new HttpError(400, 'too_many', `Approve at most ${BATCH_LIMIT} emails at once`);
  const shared = await approvalContext(ctx);
  const results = [];
  let day = null;
  for (const item of body.items) {
    const result = await approveOne(ctx, item, shared, { batch: true, onlyDay: day });
    if (result.refused) {
      const { code, message, problems } = result.refused;
      results.push({ contactId: item?.contactId ?? null, campaignId: item?.campaignId ?? null, status: 'refused', code, message, ...(problems ? { problems } : {}) });
      continue;
    }
    day ??= zoned(new Date(result.message.scheduledFor), DEFAULT_WINDOW.timeZone).day;
    results.push({ contactId: item.contactId, campaignId: item.campaignId, status: 'approved', message: result.message, mailbox: result.mailbox });
  }
  return json({ results, approved: results.filter((result) => result.status === 'approved').length });
}

/**
 * Brings an approved email forward to now, so the next run of the sending job takes it. Nothing else changes: the job
 * still checks the lead, the campaign, do not contact and the never-contact list at the moment of sending.
 * In test mode the person who approved it or an admin may do this; when sending is live, only admins and owners.
 * It is refused while all sending or the mailbox is paused, the same things that make the job skip an email, and when
 * the mailbox has no room left today. Who brought it forward is not recorded: that would need a new column.
 */
export async function sendNow(ctx) {
  const { db, now } = ctx;
  const tenantId = ctx.auth.tenantId;
  const live = mailIsLive(ctx.env);
  const message = await getMessage(db, tenantId, ctx.params.id);
  if (!message) throw new HttpError(404, 'not_found', 'That email no longer exists');
  if (live ? !isAdmin(ctx) : !isAdmin(ctx) && message.approvedBy !== ctx.auth.user.id) {
    throw new HttpError(403, 'forbidden', live ? 'Only admins and owners can send an email now' : 'Only the person who approved it or an admin can run it now');
  }
  if (message.status !== 'scheduled') throw new HttpError(409, 'too_late', 'That email is already being sent or has gone');
  if (live && !message.approvedLive) {
    throw new HttpError(409, 'approved_in_test_mode', 'This email was approved in test mode, so it will be recorded, not sent. Cancel it and approve it again to send it.');
  }
  if ((await mailSettings(db, tenantId)).paused) throw new HttpError(409, 'paused', 'Sending is paused for the whole workspace. Resume it first.');
  const mailbox = await getMailbox(db, tenantId, message.mailboxId);
  if (!mailbox || mailbox.status !== 'active' || !mailbox.hasToken) throw new HttpError(409, 'mailbox_paused', 'The mailbox it goes from is paused or disconnected. Resume it first.');

  // An email already given a time today holds one of today's places; one from a later day needs a free place today.
  const { day } = zoned(now, DEFAULT_WINDOW.timeZone);
  if (zoned(new Date(message.scheduledFor), DEFAULT_WINDOW.timeZone).day !== day) {
    const used = (await takenSlots(db, mailbox.id, new Date(now.getTime() - 86_400_000)))
      .filter((time) => zoned(new Date(time), DEFAULT_WINDOW.timeZone).day === day).length;
    if (used >= capFor(mailbox, day)) throw new HttpError(409, 'no_room', `${mailbox.email} has used all ${capFor(mailbox, day)} of today's sends. It goes at its scheduled time instead.`);
  }
  const moved = await db.prepare("UPDATE mail_messages SET scheduled_for = ?3 WHERE tenant_id = ?1 AND id = ?2 AND status = 'scheduled'")
    .bind(tenantId, message.id, now.toISOString()).run();
  if (!moved.meta.changes) throw new HttpError(409, 'too_late', 'That email is already being sent or has gone');
  return json({ message: publicMessage(await getMessage(db, tenantId, message.id)), live });
}

/** Takes back an approved email that has not gone yet (its approver or an admin). */
export async function cancelMessage(ctx) {
  const message = await getMessage(ctx.db, ctx.auth.tenantId, ctx.params.id);
  if (!message) throw new HttpError(404, 'not_found', 'That email no longer exists');
  if (!isAdmin(ctx) && message.approvedBy !== ctx.auth.user.id) throw new HttpError(403, 'forbidden', 'Only the person who approved it or an admin can cancel it');
  const changed = await cancelScheduled(ctx.db, ctx.auth.tenantId, { id: message.id, reason: 'Cancelled by a person' });
  if (!changed) throw new HttpError(409, 'too_late', 'That email is already being sent or has gone');
  return json({ message: publicMessage(await getMessage(ctx.db, ctx.auth.tenantId, message.id)) });
}
