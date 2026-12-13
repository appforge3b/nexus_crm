import { approvedMayGo, mailIsLive, mailMayGo, stagingSends } from '../app-env.js';
import { decryptText } from '../crypto.js';
import { logTouch } from '../../js/campaigns.js';
import { GmailError, accessToken, buildMime, classifyIncoming, mailClient, messageSummary, newInboxMessages, profile, sendMessage } from './gmail.js';
import { isSuppressed } from './lint.js';
import { nextSlot } from './schedule.js';
import { fillReplyBodies, storeReply } from './replies.js';
import { cancelScheduled, changeLead, lastSent, leadAndCampaign, mailboxRow, markFirstSend, messageRow, suppressionList, takenSlots } from './store.js';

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
const INBOX_PER_RUN = 25;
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

/** A reply or a bounce stops the lead's campaign, records what happened, and cancels anything still waiting for them. */
async function recordIncoming(run, mailbox, message, kind, snippet) {
  const { db, now } = run;
  const column = kind === 'bounce' ? 'bounced_at' : 'reply_at';
  const marked = await db.prepare(`UPDATE mail_messages SET ${column} = ?2 WHERE id = ?1 AND ${column} IS NULL`).bind(message.id, iso(now)).run();
  if (!marked.meta.changes) return;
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
  run.summary[kind === 'bounce' ? 'bounces' : 'replies'] += 1;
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

async function readInbox(run, mailbox) {
  const { db, now } = run;
  const token = await tokenFor(run, mailbox);
  let historyId = mailbox.historyId;
  let ids = [];
  if (historyId) {
    const result = await newInboxMessages(run.fetch, token, historyId);
    if (result.expired) historyId = null;
    else ({ historyId, messageIds: ids } = result);
  }
  // No bookmark (first run, or Gmail forgot an old one): start from now. Replies in between are found by the rep.
  if (!historyId) historyId = String((await profile(run.fetch, token)).historyId || '') || null;
  let bounced = false;
  for (const id of ids.slice(0, INBOX_PER_RUN)) {
    const incoming = await messageSummary(run.fetch, token, id);
    const ours = messageRow(await db.prepare(`SELECT * FROM mail_messages WHERE mailbox_id = ?1 AND gmail_thread_id = ?2 AND status = 'sent'
      ORDER BY sent_at DESC LIMIT 1`).bind(mailbox.id, incoming.threadId).first());
    if (!ours) continue;
    const kind = classifyIncoming(incoming, mailbox.email);
    if (kind === 'reply' || kind === 'bounce') await recordIncoming(run, mailbox, ours, kind, incoming.snippet);
    if (kind === 'reply') await storeReply(run, mailbox, ours, incoming, token);
    bounced = bounced || kind === 'bounce';
  }
  await db.prepare('UPDATE mailboxes SET history_id = ?2, last_polled_at = ?3 WHERE id = ?1').bind(mailbox.id, historyId, iso(now)).run();
  if (bounced) await pauseIfBouncing(run, mailbox);
  await fillReplyBodies(run, mailbox, token);
}

/** Why an approved email must not go after all, or null if it still may. Checked at the moment of sending. */
async function blocker(run, message) {
  const { contact, campaign } = await leadAndCampaign(run.db, message.tenantId, message.contactId, message.campaignId);
  if (!contact) return 'The lead was deleted';
  if (!campaign || campaign.status !== 'active') return 'The campaign is no longer running';
  if (contact.doNotContact) return 'The lead is marked do not contact';
  if (String(contact.email || '').trim().toLowerCase() !== message.to) return 'The lead’s email address changed after approval';
  if (isSuppressed(message.to, await suppressionList(run.db, message.tenantId))) return 'The address is on the never-contact list';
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
    db, env, now, fetch: fetchImpl, live: mailIsLive(env), tokens: new Map(), bodyBudget: REPLY_BODIES_PER_RUN,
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

