import { newId } from '../crypto.js';
import { tenantRepo } from '../repo.js';
import { cleanFindingKinds } from '../../js/findings.js';
import { cleanMailSettings, defaultMailSettings } from './lint.js';
import { DEFAULT_WINDOW, zoned } from './schedule.js';

/** Database access for mailboxes, approved emails and sending settings, plus the one way the sender changes a lead. */

const iso = (date) => date.toISOString();
/** Emails that still hold their place in the schedule (and in a mailbox's daily count). */
export const HOLDS_SLOT = ['scheduled', 'sending', 'sent', 'dry_run'];
export const PENDING = ['scheduled', 'sending'];

/**
 * The day (in the sending time zone) the warm-up counts from: the mailbox's first real send. Null when it has never
 * really sent, or before migration 0009 added the column: either way it is in its first week (10 a day).
 */
const rampStartOf = (row) => (row.first_sent_at ? zoned(new Date(row.first_sent_at), DEFAULT_WINDOW.timeZone).day : null);

export function mailboxRow(row) {
  return row && {
    id: row.id, tenantId: row.tenant_id, userId: row.user_id, email: row.email, dailyCap: row.daily_cap, rampStart: rampStartOf(row),
    signature: row.signature || '',
    status: row.status, pauseReason: row.pause_reason || '', historyId: row.history_id, lastPolledAt: row.last_polled_at, hasToken: Boolean(row.token_enc),
  };
}

function findingsOf(value) {
  try {
    return cleanFindingKinds(JSON.parse(value || '[]'));
  } catch {
    return [];
  }
}

export function messageRow(row) {
  return row && {
    id: row.id, tenantId: row.tenant_id, mailboxId: row.mailbox_id, contactId: row.contact_id, campaignId: row.campaign_id, stepIndex: row.step_index,
    to: row.to_email, subject: row.subject, body: row.body, status: row.status, approvedBy: row.approved_by, approvedAt: row.approved_at,
    scheduledFor: row.scheduled_for, sentAt: row.sent_at, threadId: row.gmail_thread_id, rfcMessageId: row.rfc_message_id,
    attempts: row.attempts, error: row.error || '', replyAt: row.reply_at, bouncedAt: row.bounced_at, findings: findingsOf(row.findings),
    // Approved while sending was live. False for test-mode approvals, and for every row before migration 0009.
    approvedLive: row.approved_live === 1,
  };
}

export async function mailSettings(db, tenantId) {
  const row = await db.prepare('SELECT data FROM mail_settings WHERE tenant_id = ?1').bind(tenantId).first();
  try {
    return row ? cleanMailSettings(JSON.parse(row.data)) : defaultMailSettings();
  } catch {
    return defaultMailSettings();
  }
}

/**
 * Saves the fields a person changed (`changed`, already merged over the current settings in `settings`). Only those
 * fields are written, in one statement, so two admins saving different fields at the same moment do not undo each
 * other (one pausing all sending while another saves the postal address, for example).
 */
export async function saveMailSettings(db, tenantId, settings, now, changed = null) {
  const clean = cleanMailSettings(settings);
  const keys = Array.isArray(changed) ? changed.filter((key) => key in clean) : Object.keys(clean);
  const patch = Object.fromEntries(keys.map((key) => [key, clean[key]]));
  await db.prepare(`INSERT INTO mail_settings (tenant_id, data, updated_at) VALUES (?1, ?2, ?3)
    ON CONFLICT (tenant_id) DO UPDATE SET data = json_patch(mail_settings.data, ?4), updated_at = excluded.updated_at`)
    .bind(tenantId, JSON.stringify(clean), iso(now), JSON.stringify(patch)).run();
  return mailSettings(db, tenantId);
}

/** The workspace's never-contact list (kept with its other settings). */
export async function suppressionList(db, tenantId) {
  const row = await db.prepare('SELECT data FROM tenant_settings WHERE tenant_id = ?1').bind(tenantId).first();
  try {
    const list = row ? JSON.parse(row.data).suppression : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/**
 * A lead whose reply nobody has sorted yet is on hold in every campaign: nothing more is approved or sent to them
 * until a rep reads it. "Sorted" means the reply was handled, or a rep chose its category, or set a reminder date.
 * A reply sorted as "Asked to stop" keeps the lead on hold for good (the Opt out button also marks them do not contact).
 * The automatic category alone never releases or confirms anything: it is only a suggestion.
 */
const HELD_BY_REPLY = `((r.status = 'open' AND r.category_source = 'auto' AND r.follow_up_on IS NULL) OR r.category = 'opt_out')`;
/** Held for good: a person confirmed "Asked to stop" (chose it, or handled the reply with it). */
const STOPPED = `(r.category = 'opt_out' AND (r.category_source = 'rep' OR r.status = 'handled'))`;

/** Why this lead is on hold because of a reply, or null. 'reply_waiting' or 'asked_to_stop'. */
export async function replyHold(db, tenantId, contactId) {
  const row = await db.prepare(`SELECT ${STOPPED} AS stop FROM mail_replies r WHERE r.tenant_id = ?1 AND r.contact_id = ?2 AND ${HELD_BY_REPLY}
    ORDER BY stop DESC LIMIT 1`).bind(tenantId, contactId).first();
  if (!row) return null;
  return row.stop ? 'asked_to_stop' : 'reply_waiting';
}

/** Every lead in the workspace on hold because of a reply, for the Queue: [{ contactId, reason }]. */
export async function heldContacts(db, tenantId) {
  const { results } = await db.prepare(`SELECT r.contact_id, MAX(${STOPPED}) AS stop FROM mail_replies r
    WHERE r.tenant_id = ?1 AND ${HELD_BY_REPLY} GROUP BY r.contact_id`).bind(tenantId).all();
  return results.map((row) => ({ contactId: row.contact_id, reason: row.stop ? 'asked_to_stop' : 'reply_waiting' }));
}

export const HOLD_MESSAGES = {
  reply_waiting: 'This lead has a reply waiting to be sorted. Open it on the Replies tab first.',
  asked_to_stop: 'This lead has a reply sorted as asked to stop.',
};

export async function listMailboxes(db, tenantId) {
  const { results } = await db.prepare('SELECT * FROM mailboxes WHERE tenant_id = ?1 ORDER BY email').bind(tenantId).all();
  return results.map(mailboxRow);
}

export async function getMailbox(db, tenantId, id) {
  return mailboxRow(await db.prepare('SELECT * FROM mailboxes WHERE tenant_id = ?1 AND id = ?2').bind(tenantId, id).first());
}

/**
 * Connects a mailbox, or reconnects one this person connected before. Returns null if someone else holds the address.
 * A reconnect keeps the old reply bookmark, so replies and bounces that came in while it was disconnected are still
 * read (by the catch-up in run.js if Gmail no longer keeps history that far back). `historyId` is used only when there is none.
 */
export async function connectMailbox(db, { tenantId, userId, email, tokenEnc, historyId, now }) {
  const existing = await db.prepare('SELECT id, user_id FROM mailboxes WHERE tenant_id = ?1 AND email = ?2').bind(tenantId, email).first();
  if (existing && existing.user_id !== userId) return null;
  if (existing) {
    await db.prepare("UPDATE mailboxes SET token_enc = ?2, history_id = COALESCE(history_id, ?3), status = 'active', pause_reason = NULL WHERE id = ?1")
      .bind(existing.id, tokenEnc, historyId).run();
    return existing.id;
  }
  const id = newId('mbx');
  await db.prepare(`INSERT INTO mailboxes (id, tenant_id, user_id, email, token_enc, ramp_start, history_id, created_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`).bind(id, tenantId, userId, email, tokenEnc, iso(now).slice(0, 10), historyId, iso(now)).run();
  return id;
}

/** The times already given out for a mailbox from `since` on. */
export async function takenSlots(db, mailboxId, since) {
  const { results } = await db.prepare(`SELECT scheduled_for FROM mail_messages
    WHERE mailbox_id = ?1 AND scheduled_for >= ?2 AND status IN ('scheduled', 'sending', 'sent', 'dry_run')`).bind(mailboxId, iso(since)).all();
  return results.map((row) => row.scheduled_for);
}

/** `approvedLive`: whether sending was live at approval. Only such an email can really go in production. */
export async function insertMessage(db, message) {
  const id = newId('eml');
  const values = [id, message.tenantId, message.mailboxId, message.contactId, message.campaignId, message.stepIndex, message.to, message.subject, message.body,
    message.approvedBy, iso(message.now), iso(message.scheduledFor), message.findings?.length ? JSON.stringify(message.findings) : null];
  const insert = (withLive) => db.prepare(`INSERT INTO mail_messages (id, tenant_id, mailbox_id, contact_id, campaign_id, step_index, to_email, subject, body, status,
      approved_by, approved_at, scheduled_for, findings${withLive ? ', approved_live' : ''})
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'scheduled', ?10, ?11, ?12, ?13${withLive ? ', ?14' : ''})`)
    .bind(...values, ...(withLive ? [message.approvedLive ? 1 : 0] : [])).run();
  try {
    await insert(true);
  } catch (error) {
    // Before migration 0009 there is no approved_live column. The row is then kept as a test-mode approval,
    // which never really goes in production. That is the safe side.
    if (!/approved_live/.test(String(error?.message))) throw error;
    await insert(false);
  }
  return id;
}

/** Notes a mailbox's first real send, which starts its warm-up. Does nothing before migration 0009. */
export async function markFirstSend(db, mailboxId, now) {
  try {
    await db.prepare('UPDATE mailboxes SET first_sent_at = ?2 WHERE id = ?1 AND first_sent_at IS NULL').bind(mailboxId, iso(now)).run();
  } catch (error) {
    if (!/first_sent_at/.test(String(error?.message))) throw error;
  }
}

export async function getMessage(db, tenantId, id) {
  return messageRow(await db.prepare('SELECT * FROM mail_messages WHERE tenant_id = ?1 AND id = ?2').bind(tenantId, id).first());
}

/** Emails waiting to go, and what went out or went wrong in the last two weeks. */
export async function recentMessages(db, tenantId, now) {
  const { results } = await db.prepare(`SELECT * FROM mail_messages WHERE tenant_id = ?1
      AND (status IN ('scheduled', 'sending') OR scheduled_for >= ?2) ORDER BY scheduled_for DESC LIMIT 1000`)
    .bind(tenantId, iso(new Date(now.getTime() - 14 * 86_400_000))).all();
  return results.map(messageRow);
}

/**
 * The last email that actually went to this lead in this campaign, so a follow-up joins the same conversation.
 * With a mailbox, only that mailbox's emails count; without one, any mailbox's.
 */
export async function lastSent(db, { tenantId, contactId, campaignId, mailboxId = null }) {
  return messageRow(await db.prepare(`SELECT * FROM mail_messages WHERE tenant_id = ?1 AND contact_id = ?2 AND campaign_id = ?3
    AND (?4 IS NULL OR mailbox_id = ?4) AND status = 'sent' ORDER BY sent_at DESC LIMIT 1`).bind(tenantId, contactId, campaignId, mailboxId).first());
}

export async function cancelScheduled(db, tenantId, { id = null, contactId = null, mailboxId = null, reason }) {
  const column = id ? 'id' : contactId ? 'contact_id' : 'mailbox_id';
  const result = await db.prepare(`UPDATE mail_messages SET status = 'cancelled', error = ?3 WHERE tenant_id = ?1 AND ${column} = ?2 AND status = 'scheduled'`)
    .bind(tenantId, id || contactId || mailboxId, reason).run();
  return result.meta.changes;
}

/**
 * Changes one lead on behalf of the sender, the same way a person's save would: the record gets a new version,
 * the lead tables are refreshed and every device picks the change up on its next sync.
 * `change(contact, campaign)` returns `{ patch, activity }` or null for no change. Tried again if the lead moved meanwhile.
 */
export async function changeLead(db, { tenantId, contactId, campaignId = null, userId, now, change }) {
  const repo = tenantRepo(db, tenantId);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const keys = [`contacts/${contactId}`, ...(campaignId ? [`campaigns/${campaignId}`] : [])];
    const found = await repo.current(keys);
    const contact = found.get(keys[0]);
    if (!contact) return null;
    const result = change(contact.data, campaignId ? found.get(keys[1])?.data ?? null : null);
    if (!result) return null;
    const stamp = iso(now);
    const next = { ...contact.data, ...result.patch, updatedAt: stamp };
    const outcome = await repo.write({ rows: [{ c: 'contacts', i: contactId, d: JSON.stringify(next), x: 0, v: contact.version }], userId, now });
    // Not written means the lead changed between the read and the write: read it again and retry.
    if (!outcome.written.some((item) => item.collection === 'contacts' && item.id === contactId)) continue;
    if (result.activity) {
      const id = newId('act');
      await repo.write({ rows: [{ c: 'activities', i: id, d: JSON.stringify({ id, ...result.activity, createdAt: stamp, updatedAt: stamp }), x: 0 }], userId, now });
    }
    return next;
  }
  throw new Error('The lead kept changing while the sender tried to update it');
}

export async function leadAndCampaign(db, tenantId, contactId, campaignId) {
  const found = await tenantRepo(db, tenantId).current([`contacts/${contactId}`, `campaigns/${campaignId}`]);
  return { contact: found.get(`contacts/${contactId}`)?.data ?? null, campaign: found.get(`campaigns/${campaignId}`)?.data ?? null };
}
