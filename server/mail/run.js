import { approvedMayGo, mailIsLive, mailMayGo, stagingSends } from '../app-env.js';
import { decryptText } from '../crypto.js';
import { logTouch } from '../../js/campaigns.js';
import { GmailError, accessToken, buildMime, classifyIncoming, inboxHistory, inboxSince, mailClient, messageSummary, profile, sendMessage } from './gmail.js';
import { isSuppressed } from './lint.js';
import { nextSlot } from './schedule.js';
import { fillReplyBodies, storeReply } from './replies.js';
import { cancelScheduled, changeLead, lastSent, leadAndCampaign, mailboxRow, markFirstSend, messageRow, replyHold, suppressionList, takenSlots } from './store.js';

/**
 * The sending job, run every few minutes by the nexus-jobs Worker.
 * It reads replies and bounces first, so nothing is sent to someone who has just answered, then sends what is due.
 * Nothing goes out unless a person approved it, and each email is re-checked at the moment of sending.
 * Unless MAIL_MODE is "live" it only records what it would have sent, and an email approved while it was not live is
 * only recorded too (see approvedMayGo in server/app-env.js). Staging ignores MAIL_MODE: there it sends only to the
 * addresses and domains in STAGING_SEND_TO (see mailMayGo) and records the rest.
 * A setup fault (a wrong MAILBOX_KEY, missing or refused Gmail client settings) stops the run before anything is
 * claimed: no mailbox and no email is changed, and the summary says what is wrong in `stopped`.
 */

const SENDS_PER_RUN = 5;
/**
 * Reading the inbox, per run. A Worker invocation on the free plan may make about 50 requests, shared with sends
 * (SENDS_PER_RUN) and reply texts (REPLY_BODIES_PER_RUN). Each mailbox costs 1 token request and 1 or 2 history pages
 * of up to 500 new inbox messages. A new message in a conversation we did not start costs nothing more: Gmail's history
 * says which conversation it is in. Each message in one of our conversations costs 1 read, at most INBOX_READS_PER_RUN
 * reads per run across all mailboxes. What is not read this run stays behind the bookmark and is read on the next one.
 */
const INBOX_READS_PER_RUN = 15;
const HISTORY_PAGES_PER_RUN = 2;
/**
 * The catch-up after a gap: when a mailbox has no bookmark or Gmail no longer keeps history back to it (after a
 * reconnect, a long pause or a job outage). It lists the inbox from a day before the mailbox was last fully read, at
 * most CATCH_UP_DAYS back, and reads the messages in conversations of emails this mailbox sent in that window.
 * Cost: 1 profile request, at most 2 list pages of 500 messages, and at most INBOX_READS_PER_RUN reads. One mailbox
 * per run; it waits for a run where no other mailbox has used the reads yet.
 */
const CATCH_UP_DAYS = 30;
const CATCH_UP_PAGES = 2;
/**
 * Reply texts fetched per run, across all mailboxes. Each is one Gmail request, and a Worker invocation on the free
 * plan may make about 50; sends need their share. Replies past the budget are stored now and their text fetched later.
 */
export const REPLY_BODIES_PER_RUN = 10;
const STUCK_AFTER_MS = 10 * 60_000;
const TOO_LATE_MS = 6 * 3_600_000;
const RETRY_MS = 10 * 60_000;
const MAX_ATTEMPTS = 3;
const BOUNCE_LIMIT = 3;
const iso = (date) => date.toISOString();

/** A saved mailbox token that this MAILBOX_KEY cannot read, while others can. Not a refusal from Google. */
class UnreadableToken extends Error {}

const KEY_FAULT = 'Sending stopped: MAILBOX_KEY on the sending job cannot read any saved mailbox token, so it is not the key the site uses. '
  + 'No mailbox and no email was changed. Set the same MAILBOX_KEY as on the site; the next run carries on.';
const CLIENT_REFUSED = 'Sending stopped: Google refused the Gmail client settings (GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET) on the sending job. '
  + 'No mailbox was disconnected and no email was marked failed. Check both settings; the next run carries on.';
const clientMissing = (names) => `Sending stopped: ${names.join(' and ')} is not set on the sending job. `
  + 'No mailbox and no email was changed. Set it as a secret on the job; the next run carries on.';

async function tokenFor(run, mailbox) {
  if (!run.tokens.has(mailbox.id)) {
    const row = await run.db.prepare('SELECT token_enc FROM mailboxes WHERE id = ?1').bind(mailbox.id).first();
    if (!row?.token_enc) throw new GmailError(401, 'The mailbox is not connected', { revoked: true });
    const refresh = await decryptText(run.env.MAILBOX_KEY, row.token_enc);
    if (!refresh) throw new UnreadableToken('The saved Google access for this mailbox could not be read');
    try {
      run.tokens.set(mailbox.id, await accessToken(run.fetch, run.env, refresh));
    } catch (error) {
      if (error instanceof GmailError && error.clientFault) run.fault ??= CLIENT_REFUSED;
      throw error;
    }
  }
  return run.tokens.get(mailbox.id);
}

/**
 * A setup fault that would make every real send fail, found before anything is claimed, or null.
 * Only checked when something can really go (live, or staging with an allow-list): test runs need no Google access.
 * The key rule: decrypt the saved tokens of active mailboxes one by one and stop at the first that reads. If none
 * reads, the key is wrong for the whole run. If one reads, the key is right, and a token that later fails to read is
 * that mailbox's own problem (it is paused, see sendOne).
 */
async function setupFault(run) {
  const { env, db } = run;
  if (!run.live && !stagingSends(env)) return null;
  const client = mailClient(env);
  const missing = [!client.id && 'GMAIL_CLIENT_ID', !client.secret && 'GMAIL_CLIENT_SECRET'].filter(Boolean);
  if (missing.length) return clientMissing(missing);
  const { results } = await db.prepare("SELECT token_enc FROM mailboxes WHERE status = 'active' AND token_enc IS NOT NULL").all();
  for (const row of results) if (await decryptText(env.MAILBOX_KEY, row.token_enc)) return null;
  return results.length ? KEY_FAULT : null;
}

/** Ends the run for a setup fault, saying so in the summary. */
function stop(run, reason) {
  run.summary.stopped = reason;
  run.summary.errors.push(reason);
  return run.summary;
}

async function disconnect(run, mailbox, reason) {
  await run.db.prepare("UPDATE mailboxes SET status = 'disconnected', pause_reason = ?2 WHERE id = ?1").bind(mailbox.id, reason).run();
}

/**
 * A reply or a bounce stops the lead's campaign, records what happened, and cancels anything still waiting for them.
 * The email is marked first so two runs cannot both record it. If stopping the lead fails, the mark is taken off
 * again, so the next run tries the whole thing again.
 */
async function recordIncoming(run, mailbox, message, kind, snippet) {
  const { db, now } = run;
  const column = kind === 'bounce' ? 'bounced_at' : 'reply_at';
  const stamp = iso(now);
  const marked = await db.prepare(`UPDATE mail_messages SET ${column} = ?2 WHERE id = ?1 AND ${column} IS NULL`).bind(message.id, stamp).run();
  if (!marked.meta.changes) return;
  try {
    await stopLead(run, message, kind, snippet);
  } catch (error) {
    await db.prepare(`UPDATE mail_messages SET ${column} = NULL WHERE id = ?1 AND ${column} = ?2`).bind(message.id, stamp).run();
    throw error;
  }
  run.summary[kind === 'bounce' ? 'bounces' : 'replies'] += 1;
}

async function stopLead(run, message, kind, snippet) {
  const { db, now } = run;
  await cancelScheduled(db, message.tenantId, { contactId: message.contactId, reason: kind === 'bounce' ? 'The address bounced' : 'The lead replied' });
  await changeLead(db, {
    tenantId: message.tenantId, contactId: message.contactId, campaignId: message.campaignId, userId: message.approvedBy, now,
    change(contact, campaign) {
      const outreach = Object.fromEntries(Object.entries(contact.outreach || {}).map(([id, entry]) => [
        id, (kind === 'bounce' || id === message.campaignId) && (entry.state === 'active' || entry.state === 'paused')
          ? { ...entry, state: 'stopped', nextDueAt: null, stoppedReason: kind === 'bounce' ? 'bad_data' : 'replied' } : entry,
      ]));
      const patch = { outreach };
      if (kind === 'bounce') Object.assign(patch, { leadStatus: 'bad_data', doNotContact: true });
      else if (!contact.leadStatus || ['new', 'working'].includes(contact.leadStatus)) patch.leadStatus = 'replied';
      return {
        patch,
        activity: {
          type: 'email', status: 'done', contactId: contact.id, dealId: null, companyId: contact.companyId ?? null,
          title: `${campaign?.name || 'Campaign'}: ${kind === 'bounce' ? 'email bounced' : 'reply received'}`,
          description: kind === 'bounce' ? `The email to ${message.to} could not be delivered. The lead is now marked do not contact.` : snippet,
          date: iso(now), duration: null, outcome: kind === 'bounce' ? 'Bounced' : 'Replied', disposition: kind === 'bounce' ? 'bad_data' : 'replied',
          campaignId: message.campaignId, stepIndex: message.stepIndex, byUserId: null,
        },
      };
    },
  });
}

/** Too many bounces in a week means something is wrong with the list or the mailbox: stop it until a person looks. */
async function pauseIfBouncing(run, mailbox) {
  const row = await run.db.prepare(`SELECT SUM(bounced_at IS NOT NULL) AS bounced, COUNT(*) AS sent FROM mail_messages
    WHERE mailbox_id = ?1 AND status = 'sent' AND sent_at >= ?2`).bind(mailbox.id, iso(new Date(run.now.getTime() - 7 * 86_400_000))).first();
  if ((row?.bounced || 0) >= BOUNCE_LIMIT && row.bounced / row.sent >= 0.05) {
    await run.db.prepare("UPDATE mailboxes SET status = 'paused', pause_reason = ?2 WHERE id = ?1 AND status = 'active'")
      .bind(mailbox.id, `Paused automatically: ${row.bounced} of the last ${row.sent} emails bounced`).run();
    run.summary.paused += 1;
  }
}

/** The latest email this mailbox really sent in a Gmail conversation, or null when the conversation is not one of ours. */
async function ourEmailIn(run, mailbox, threadId) {
  return messageRow(await run.db.prepare(`SELECT * FROM mail_messages WHERE mailbox_id = ?1 AND gmail_thread_id = ?2 AND status = 'sent'
    ORDER BY sent_at DESC LIMIT 1`).bind(mailbox.id, threadId).first());
}

const alreadyStored = async (run, mailbox, gmailId) => Boolean(await run.db.prepare('SELECT 1 FROM mail_replies WHERE tenant_id = ?1 AND gmail_id = ?2')
  .bind(mailbox.tenantId, gmailId).first());

/**
 * Reads one new inbox message and records it when it is a reply or a bounce in one of our conversations.
 * Returns 'done' when it is dealt with (recorded, not ours, or gone from Gmail), 'retry' when it must be read again on
 * a later run, and 'later' when this run has no reads left. `accept(ours)` may turn down one of our emails.
 */
async function readMessage(run, mailbox, token, item, state, accept = () => true) {
  let ours = null;
  if (item.threadId) {
    ours = await ourEmailIn(run, mailbox, item.threadId);
    if (!ours || !accept(ours)) return 'done';
  }
  if (await alreadyStored(run, mailbox, item.id)) return 'done';
  if (run.inboxReads <= 0) return 'later';
  run.inboxReads -= 1;
  try {
    const incoming = await messageSummary(run.fetch, token, item.id);
    ours ??= await ourEmailIn(run, mailbox, incoming.threadId);
    if (!ours || !accept(ours)) return 'done';
    const kind = classifyIncoming(incoming, mailbox.email);
    if (kind === 'reply' || kind === 'bounce') await recordIncoming(run, mailbox, ours, kind, incoming.snippet);
    if (kind === 'reply') await storeReply(run, mailbox, ours, incoming, token);
    if (kind === 'bounce') state.bounced = true;
    return 'done';
  } catch (error) {
    if (error instanceof GmailError && error.revoked) throw error;
    // Gone: deleted or moved between the list and the read. Nothing to record.
    if (error instanceof GmailError && error.status === 404) return 'done';
    run.summary.errors.push(`${mailbox.email}: message ${item.id} will be read again: ${String(error?.message || error).slice(0, 160)}`);
    return 'retry';
  }
}

/**
 * New inbox messages since the mailbox's bookmark (history_id). The bookmark only moves past messages that are dealt
 * with: a message that failed, or that this run had no reads left for, is read again on the next run, with the ones
 * after it. last_polled_at is when the mailbox was last read right up to date.
 */
async function readInbox(run, mailbox) {
  const { db, now } = run;
  const token = await tokenFor(run, mailbox);
  const state = { bounced: false };
  if (!mailbox.historyId) await catchUp(run, mailbox, token, state);
  else {
    let bookmark = mailbox.historyId;
    let latest = null;
    let pageToken = null;
    let pages = 0;
    let held = false;
    let stopped = false;
    let expired = false;
    const seen = new Set();
    do {
      const page = await inboxHistory(run.fetch, token, mailbox.historyId, pageToken);
      if (page.expired) {
        expired = true;
        break;
      }
      latest = page.historyId;
      for (const record of page.records) {
        for (const item of record.messages) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          const outcome = await readMessage(run, mailbox, token, item, state);
          if (outcome === 'later') {
            stopped = true;
            break;
          }
          if (outcome === 'retry') held = true;
        }
        if (stopped) break;
        if (!held && record.id) bookmark = record.id;
      }
      pages += 1;
      pageToken = page.nextPageToken;
    } while (!stopped && pageToken && pages < HISTORY_PAGES_PER_RUN);
    if (expired) await catchUp(run, mailbox, token, state);
    else if (!stopped && !held && !pageToken) {
      await db.prepare('UPDATE mailboxes SET history_id = ?2, last_polled_at = ?3 WHERE id = ?1').bind(mailbox.id, latest || bookmark, iso(now)).run();
    } else if (bookmark !== mailbox.historyId) {
      await db.prepare('UPDATE mailboxes SET history_id = ?2 WHERE id = ?1').bind(mailbox.id, bookmark).run();
    }
  }
  if (state.bounced) await pauseIfBouncing(run, mailbox);
  await fillReplyBodies(run, mailbox, token);
}

/**
 * No bookmark, or Gmail no longer keeps history back to it: read the replies and bounces that came in meanwhile in the
 * conversations of emails this mailbox sent, then start the bookmark from now. Bounded (see CATCH_UP_DAYS): anything
 * past the limits is named in the run's errors and left for the rep. A message that fails to read for a passing reason
 * leaves the bookmark as it was, so the next run does the catch-up again.
 */
async function catchUp(run, mailbox, token, state) {
  const { db, now } = run;
  if (run.caughtUp || run.inboxReads < INBOX_READS_PER_RUN) {
    run.summary.errors.push(`${mailbox.email}: catching up after a gap on a later run`);
    return;
  }
  run.caughtUp = true;
  // Taken first, so a message that arrives while the catch-up runs is read again by the next run, not missed.
  const historyId = String((await profile(run.fetch, token)).historyId || '') || null;
  const floor = new Date(now.getTime() - CATCH_UP_DAYS * 86_400_000);
  const lastRead = Date.parse(mailbox.lastPolledAt || '');
  const from = Number.isFinite(lastRead) ? new Date(Math.max(lastRead - 86_400_000, floor.getTime())) : floor;
  // Only emails sent in the window count, and never one already marked bounced.
  const accept = (ours) => !ours.bouncedAt && Date.parse(ours.sentAt) >= floor.getTime();
  const sentAny = await db.prepare(`SELECT 1 FROM mail_messages WHERE mailbox_id = ?1 AND status = 'sent' AND gmail_thread_id IS NOT NULL
    AND sent_at >= ?2 LIMIT 1`).bind(mailbox.id, iso(floor)).first();
  let held = false;
  let left = 0;
  let more = false;
  if (sentAny) {
    let pageToken = null;
    let pages = 0;
    do {
      const page = await inboxSince(run.fetch, token, from, pageToken);
      for (const item of page.messages) {
        const outcome = await readMessage(run, mailbox, token, item, state, accept);
        if (outcome === 'later') left += 1;
        if (outcome === 'retry') held = true;
      }
      pages += 1;
      pageToken = page.nextPageToken;
    } while (pageToken && pages < CATCH_UP_PAGES);
    more = Boolean(pageToken);
  }
  if (held) return;
  if (left || more) {
    run.summary.errors.push(`${mailbox.email}: the catch-up after a gap reached its limit; ${more ? 'older inbox messages' : `${left} inbox messages`} were not checked`);
  }
  await db.prepare('UPDATE mailboxes SET history_id = ?2, last_polled_at = ?3 WHERE id = ?1').bind(mailbox.id, historyId, iso(now)).run();
}

/** Why an approved email must not go after all, or null if it still may. Checked at the moment of sending. */
async function blocker(run, message) {
  const { contact, campaign } = await leadAndCampaign(run.db, message.tenantId, message.contactId, message.campaignId);
  if (!contact) return 'The lead was deleted';
  if (!campaign || campaign.status !== 'active') return 'The campaign is no longer running';
  if (contact.doNotContact) return 'The lead is marked do not contact';
  if (String(contact.email || '').trim().toLowerCase() !== message.to) return 'The lead’s email address changed after approval';
  if (isSuppressed(message.to, await suppressionList(run.db, message.tenantId))) return 'The address is on the never-contact list';
  // A reply from this lead that nobody has sorted yet holds every campaign, not only the one replied to.
  const hold = await replyHold(run.db, message.tenantId, message.contactId);
  if (hold) return hold === 'asked_to_stop' ? 'The lead asked to stop in a reply' : 'The lead has a reply waiting to be sorted';
  const entry = contact.outreach?.[message.campaignId];
  if (!entry || entry.state !== 'active' || entry.step !== message.stepIndex) return 'The lead has moved on from this step';
  return null;
}

async function finish(run, message, status, fields = {}) {
  const sets = ['status = ?'];
  const values = [status];
  for (const [column, value] of Object.entries(fields)) {
    sets.push(`${column} = ?`);
    values.push(value);
  }
  await run.db.prepare(`UPDATE mail_messages SET ${sets.join(', ')} WHERE id = ?`).bind(...values, message.id).run();
}

async function sendOne(run, message, mailbox) {
  const { db, now, summary } = run;
  if (now.getTime() - Date.parse(message.scheduledFor) > TOO_LATE_MS) {
    // The job was not running when this was due. Give it a new time inside the window rather than send at a strange hour.
    const slot = nextSlot({ now, mailbox, taken: await takenSlots(db, mailbox.id, new Date(now.getTime() - 86_400_000)) });
    await finish(run, message, 'scheduled', { scheduled_for: iso(slot || new Date(now.getTime() + 86_400_000)), attempts: message.attempts - 1 });
    summary.rescheduled += 1;
    return;
  }
  const reason = await blocker(run, message);
  if (reason) {
    await finish(run, message, 'cancelled', { error: reason });
    summary.cancelled += 1;
    return;
  }
  // Production: only when live, and only emails approved while live. Staging: only to the allow-list (STAGING_SEND_TO).
  if (!approvedMayGo(run.env, message.to, message.approvedLive)) {
    const testApproval = mailMayGo(run.env, message.to);
    await finish(run, message, 'dry_run', { sent_at: iso(now), error: testApproval ? 'Approved in test mode, so recorded and not sent' : 'Dry run: nothing was sent' });
    summary.dryRun += 1;
    return;
  }
  let sent;
  const rfcId = `<${message.id}@${mailbox.email.split('@')[1]}>`;
  try {
    const token = await tokenFor(run, mailbox);
    const earlier = await lastSent(db, { tenantId: message.tenantId, contactId: message.contactId, campaignId: message.campaignId, mailboxId: mailbox.id });
    const user = await db.prepare('SELECT name FROM users WHERE id = ?1').bind(mailbox.userId).first();
    const mime = buildMime({
      from: mailbox.email, fromName: user?.name || '', to: message.to, subject: message.subject, body: message.body, messageId: rfcId,
      inReplyTo: earlier?.rfcMessageId || '',
    });
    sent = await sendMessage(run.fetch, token, { mime, threadId: earlier?.threadId || null });
  } catch (error) {
    const text = String(error?.message || error).slice(0, 300);
    if (error instanceof GmailError && error.clientFault) {
      // A setup fault, not this email or this mailbox: put it back untouched. The run stops (see run.fault).
      await finish(run, message, 'scheduled', { attempts: message.attempts - 1 });
      return;
    }
    if (error instanceof UnreadableToken) {
      // The key reads other tokens (see setupFault), so this one is damaged. Pause the mailbox, do not disconnect it.
      await run.db.prepare("UPDATE mailboxes SET status = 'paused', pause_reason = ?2 WHERE id = ?1 AND status = 'active'")
        .bind(mailbox.id, 'NEXUS could not read the saved Google access for this mailbox. Connect it again.').run();
      await finish(run, message, 'scheduled', { attempts: message.attempts - 1 });
      summary.errors.push(`${mailbox.email}: ${text}`);
      return;
    }
    if (error instanceof GmailError && error.revoked) {
      await disconnect(run, mailbox, 'Google no longer lets NEXUS use this mailbox. Connect it again.');
      await finish(run, message, 'scheduled', { attempts: message.attempts - 1 });
    } else if (error instanceof GmailError && error.temporary && message.attempts < MAX_ATTEMPTS) {
      await finish(run, message, 'scheduled', { scheduled_for: iso(new Date(now.getTime() + RETRY_MS)), error: text });
    } else {
      await finish(run, message, 'failed', { error: text });
    }
    summary.failed += 1;
    return;
  }
  await finish(run, message, 'sent', { sent_at: iso(now), gmail_id: sent.id || null, gmail_thread_id: sent.threadId || null, rfc_message_id: rfcId, error: null });
  summary.sent += 1;
  // The first real send starts the mailbox's warm-up. Test sends never reach this line.
  if (!mailbox.rampStart) await markFirstSend(db, mailbox.id, now).catch((error) => summary.errors.push(`${mailbox.email}: ${String(error?.message || error).slice(0, 200)}`));
  try {
    await changeLead(db, {
      tenantId: message.tenantId, contactId: message.contactId, campaignId: message.campaignId, userId: message.approvedBy, now,
      change(contact, campaign) {
        const entry = contact.outreach?.[message.campaignId];
        if (!campaign || !entry || entry.state !== 'active' || entry.step !== message.stepIndex) return null;
        const { patch, activity } = logTouch({ contact, campaign, disposition: 'sent', now, userId: message.approvedBy, message: `${message.subject}\n\n${message.body}` });
        return { patch, activity: { ...activity, mailMessageId: message.id } };
      },
    });
  } catch (error) {
    await finish(run, message, 'sent', { error: `Sent, but the lead could not be moved on: ${String(error?.message || error).slice(0, 200)}` });
  }
}

export async function runMailJobs(env, { fetch: fetchImpl = globalThis.fetch.bind(globalThis), now = new Date() } = {}) {
  const db = env.DB;
  const run = {
    db, env, now, fetch: fetchImpl, live: mailIsLive(env), tokens: new Map(), bodyBudget: REPLY_BODIES_PER_RUN, inboxReads: INBOX_READS_PER_RUN, caughtUp: false,
    summary: {
      sent: 0, dryRun: 0, cancelled: 0, failed: 0, rescheduled: 0, replies: 0, repliesStored: 0, replyBodies: 0, bounces: 0, paused: 0, interrupted: 0, stopped: null, errors: [],
    },
  };
  if (!db || !env.MAILBOX_KEY) return { ...run.summary, errors: ['Sending is not configured'] };
  const fault = await setupFault(run);
  if (fault) return stop(run, fault);

  // An email left half-sent by a crashed run may or may not have gone. Never guess: stop it and let a person check.
  const stuck = await db.prepare(`UPDATE mail_messages SET status = 'failed', error = 'Sending was interrupted. Check the mailbox’s Sent folder before sending again.'
    WHERE status = 'sending' AND claimed_at < ?1`).bind(iso(new Date(now.getTime() - STUCK_AFTER_MS))).run();
  run.summary.interrupted = stuck.meta.changes;

  const { results: boxes } = await db.prepare(`SELECT b.* FROM mailboxes b JOIN tenants t ON t.id = b.tenant_id
    WHERE b.status = 'active' AND b.token_enc IS NOT NULL AND t.status = 'active'
      AND EXISTS (SELECT 1 FROM memberships x WHERE x.tenant_id = b.tenant_id AND x.user_id = b.user_id)`).all();
  const mailboxes = new Map(boxes.map((row) => [row.id, mailboxRow(row)]));

  // Replies and bounces are read only where something really went out: every mailbox when sending is live, and on
  // staging only the mailboxes that have really sent at least one email (to the allow-list). Dry runs start nothing.
  let readable = [];
  if (run.live) readable = [...mailboxes.values()];
  else if (stagingSends(env)) {
    const { results: sent } = await db.prepare("SELECT DISTINCT mailbox_id FROM mail_messages WHERE status = 'sent'").all();
    readable = sent.map((row) => mailboxes.get(row.mailbox_id)).filter(Boolean);
  }
  // The mailbox read up to date longest ago goes first, so one that was cut short or is waiting to catch up gets its turn.
  readable.sort((a, b) => String(a.lastPolledAt || '').localeCompare(String(b.lastPolledAt || '')));
  for (const mailbox of readable) {
    try {
      await readInbox(run, mailbox);
    } catch (error) {
      if (error instanceof GmailError && error.revoked) {
        await disconnect(run, mailbox, 'Google no longer lets NEXUS use this mailbox. Connect it again.');
        mailboxes.delete(mailbox.id);
      }
      run.summary.errors.push(`${mailbox.email}: ${String(error?.message || error).slice(0, 200)}`);
    }
  }

  // Google refused our client settings while reading replies: claim nothing.
  if (run.fault) return stop(run, run.fault);

  // Claim what is due in one statement, so two overlapping runs can never both take the same email.
  // A mailbox whose owner has left the workspace sends nothing.
  const { results: due } = await db.prepare(`UPDATE mail_messages SET status = 'sending', claimed_at = ?1, attempts = attempts + 1
    WHERE id IN (
      SELECT m.id FROM mail_messages m JOIN mailboxes b ON b.id = m.mailbox_id JOIN tenants t ON t.id = m.tenant_id
        LEFT JOIN mail_settings s ON s.tenant_id = m.tenant_id
      WHERE m.status = 'scheduled' AND m.scheduled_for <= ?1 AND b.status = 'active' AND b.token_enc IS NOT NULL AND t.status = 'active'
        AND COALESCE(json_extract(s.data, '$.paused'), 0) = 0
        AND EXISTS (SELECT 1 FROM memberships x WHERE x.tenant_id = m.tenant_id AND x.user_id = b.user_id)
      ORDER BY m.scheduled_for LIMIT ?2)
    RETURNING *`).bind(iso(now), SENDS_PER_RUN).all();
  // Before migration 0009 the claimed rows have no approved_live, so in production they are all recorded, not sent.
  if (run.live && due.length && !('approved_live' in due[0])) {
    run.summary.errors.push('The database is missing migration 0009, so every email is recorded and not sent. Apply the migrations.');
  }
  for (const row of due) {
    const message = messageRow(row);
    if (run.fault) {
      // A setup fault found during this run: put the rest back as they were.
      await finish(run, message, 'scheduled', { attempts: message.attempts - 1 });
      continue;
    }
    const mailbox = mailboxes.get(message.mailboxId) || mailboxRow(await db.prepare('SELECT * FROM mailboxes WHERE id = ?1').bind(message.mailboxId).first());
    try {
      if (!mailbox || mailbox.status !== 'active') await finish(run, message, 'scheduled', { attempts: message.attempts - 1 });
      else await sendOne(run, message, mailbox);
    } catch (error) {
      run.summary.errors.push(`${message.id}: ${String(error?.message || error).slice(0, 200)}`);
    }
  }
  if (run.fault) return stop(run, run.fault);
  return run.summary;
}

