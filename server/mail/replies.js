import { mailIsLive, mailMayGo, sendToLabel } from '../app-env.js';
import { HttpError, json, readJson } from '../http.js';
import { decryptText, newId } from '../crypto.js';
import { tenantRepo } from '../repo.js';
import { doNotContactPatch } from '../../js/campaigns.js';
import { parseAddress, replyText } from './body.js';
import { GmailError, accessToken, buildMime, fullMessage, mailClient, sendMessage } from './gmail.js';
import { isSuppressed, lintEmail, signedProblems, withSignature } from './lint.js';
import { cancelScheduled, changeLead, getMailbox, leadAndCampaign, mailSettings, suppressionList } from './store.js';
import { REPLY_CATEGORIES, triageReply } from './triage.js';

/**
 * The reply desk: replies to campaign emails, stored when the sending job sees them, read and answered in NEXUS.
 * A member works the replies that reached their own mailbox; admins see everyone's.
 * Reply text comes from strangers: it is stored and returned as plain text only.
 */

const iso = (date) => date.toISOString();
const isAdmin = (ctx) => ctx.auth.role === 'admin' || ctx.auth.role === 'owner';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LIST_LIMIT = 200;
/** What sorting a reply does to the lead's status. */
const HOW_STATUS = { not_interested: 'not_interested', wrong_person: 'bad_data', meeting: 'meeting' };
const HOWS = ['no_answer_needed', ...Object.keys(HOW_STATUS)];

export function replyRow(row) {
  return row && {
    id: row.id, mailboxId: row.mailbox_id, ownerId: row.owner_id, contactId: row.contact_id, campaignId: row.campaign_id,
    mailMessageId: row.mail_message_id, threadId: row.gmail_thread_id, rfcMessageId: row.rfc_message_id || '',
    fromEmail: row.from_email, fromName: row.from_name, subject: row.subject, body: row.body ?? row.snippet ?? '', bodyPending: row.body == null,
    receivedAt: row.received_at, category: row.category, categorySource: row.category_source, status: row.status,
    handledBy: row.handled_by || null, handledAt: row.handled_at || null, handledHow: row.handled_how || null, followUpOn: row.follow_up_on || null,
    answerBody: row.answer_body || '', answerStatus: row.answer_status || null,
  };
}

/* ───────────── written by the sending job ───────────── */

/**
 * Keeps a reply the job has just seen. Its text is fetched now if this run still has budget for it, otherwise a later
 * run fills it in (see fillReplyBodies). Seeing the same Gmail message twice changes nothing.
 */
export async function storeReply(run, mailbox, message, incoming, token) {
  const { db, now } = run;
  const from = parseAddress(incoming.headers.from);
  let body = null;
  let category = 'other';
  if (run.bodyBudget > 0) {
    run.bodyBudget -= 1;
    try {
      body = replyText(await fullMessage(run.fetch, token, incoming.id));
      category = triageReply(body, { ours: await ourText(run, message.tenantId, message.body) });
    } catch (error) {
      if (error instanceof GmailError && error.revoked) throw error;
      // Keep the reply now and fetch its text on a later run.
      body = null;
    }
  }
  const received = Number(incoming.internalDate);
  const result = await db.prepare(`INSERT INTO mail_replies (id, tenant_id, mailbox_id, owner_id, contact_id, campaign_id, mail_message_id, gmail_id,
      gmail_thread_id, rfc_message_id, from_email, from_name, subject, snippet, body, received_at, category)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
    ON CONFLICT (tenant_id, gmail_id) DO NOTHING`)
    .bind(newId('rpl'), message.tenantId, mailbox.id, mailbox.userId, message.contactId, message.campaignId, message.id, incoming.id,
      incoming.threadId, String(incoming.headers['message-id'] || '').trim().slice(0, 500) || null, from.email, from.name,
      String(incoming.headers.subject || '').slice(0, 500), String(incoming.snippet || '').slice(0, 500), body,
      iso(Number.isFinite(received) && received > 0 ? new Date(received) : now), category)
    .run();
  if (result.meta.changes) run.summary.repliesStored += 1;
}

/**
 * Text we wrote that may sit inside a reply when a mail program quotes us in a way trimQuoted does not recognise:
 * the email answered (footer included) and the workspace's current footer lines. Kept per run, per workspace.
 */
async function ourText(run, tenantId, emailBody) {
  run.footers ??= new Map();
  if (!run.footers.has(tenantId)) {
    const settings = await mailSettings(run.db, tenantId);
    run.footers.set(tenantId, [settings.optOutLine, settings.postalAddress]);
  }
  return [emailBody, ...run.footers.get(tenantId)];
}

/** Gmail will never return this message: deleted, or refused for good. Revoked access and busy errors are not. */
const permanent = (error) => error instanceof GmailError && !error.revoked && !error.temporary && error.status >= 400 && error.status < 500;

/**
 * Fetches the text of replies stored without it, oldest first, while this run's budget lasts.
 * A message Gmail will never return keeps its preview as its text, so it cannot hold up the replies behind it.
 */
export async function fillReplyBodies(run, mailbox, token) {
  if (run.bodyBudget <= 0) return;
  const { results } = await run.db.prepare(`SELECT r.id, r.gmail_id, r.tenant_id, r.snippet, m.body AS email_body FROM mail_replies r
      LEFT JOIN mail_messages m ON m.id = r.mail_message_id
    WHERE r.mailbox_id = ?1 AND r.body IS NULL ORDER BY r.received_at LIMIT ?2`)
    .bind(mailbox.id, run.bodyBudget).all();
  for (const row of results) {
    if (run.bodyBudget <= 0) return;
    run.bodyBudget -= 1;
    let body;
    try {
      body = replyText(await fullMessage(run.fetch, token, row.gmail_id));
    } catch (error) {
      if (!permanent(error)) throw error;
      body = row.snippet || '';
    }
    await run.db.prepare("UPDATE mail_replies SET body = ?2, category = CASE WHEN category_source = 'auto' THEN ?3 ELSE category END WHERE id = ?1")
      .bind(row.id, body, triageReply(body, { ours: await ourText(run, row.tenant_id, row.email_body) })).run();
    run.summary.replyBodies += 1;
  }
}

/* ───────────── the API ───────────── */

async function loadReply(ctx) {
  const row = await ctx.db.prepare('SELECT * FROM mail_replies WHERE tenant_id = ?1 AND id = ?2').bind(ctx.auth.tenantId, ctx.params.id).first();
  // Someone else's reply looks the same as no reply, so ids from other desks reveal nothing.
  if (!row || (!isAdmin(ctx) && row.owner_id !== ctx.auth.user.id)) throw new HttpError(404, 'not_found', 'That reply no longer exists');
  return replyRow(row);
}

async function viewOf(ctx, id) {
  const { results } = await listQuery(ctx, 'r.id = ?3', [id]);
  return results[0] ? listItem(results[0], ctx.auth.user.id) : null;
}

function listQuery(ctx, where, values) {
  return ctx.db.prepare(`SELECT r.*, l.name AS lead_name, l.company_name AS lead_company, l.email AS lead_email, l.do_not_contact AS lead_dnc,
      m.subject AS original_subject, m.body AS original_body, m.sent_at AS original_sent_at, b.email AS mailbox_email, b.status AS mailbox_status, b.signature AS mailbox_signature,
      b.token_enc IS NOT NULL AS mailbox_connected
    FROM mail_replies r
      LEFT JOIN lead_index l ON l.tenant_id = r.tenant_id AND l.contact_id = r.contact_id
      LEFT JOIN mail_messages m ON m.id = r.mail_message_id
      LEFT JOIN mailboxes b ON b.id = r.mailbox_id
    WHERE r.tenant_id = ?1 AND (?2 = '' OR r.owner_id = ?2) AND ${where}`).bind(ctx.auth.tenantId, isAdmin(ctx) ? '' : ctx.auth.user.id, ...values).all();
}

/** `mine` says whether the viewer owns the mailbox that received the reply: only they may answer it. */
function listItem(row, userId) {
  return {
    ...replyRow(row),
    lead: { name: row.lead_name || row.from_name || row.from_email, company: row.lead_company || '', email: row.lead_email || '', doNotContact: Boolean(row.lead_dnc) },
    original: row.original_subject == null ? null : { subject: row.original_subject, body: row.original_body, sentAt: row.original_sent_at },
    mailbox: {
      email: row.mailbox_email || '', connected: Boolean(row.mailbox_connected) && row.mailbox_status !== 'disconnected', mine: row.owner_id === userId,
      signed: Boolean(row.mailbox_signature),
    },
  };
}

/** Open replies oldest first (the desk), or ?status=handled for the most recently handled. */
export async function listReplies(ctx) {
  const handled = ctx.url.searchParams.get('status') === 'handled';
  const { results } = await listQuery(ctx,
    handled ? `r.status = 'handled' ORDER BY r.handled_at DESC LIMIT ${LIST_LIMIT}` : `r.status = 'open' ORDER BY r.received_at LIMIT ${LIST_LIMIT}`, []);
  return json({ replies: results.map((row) => listItem(row, ctx.auth.user.id)), live: mailIsLive(ctx.env), sendTo: sendToLabel(ctx.env) });
}

async function setLeadStatus(ctx, reply, leadStatus) {
  await changeLead(ctx.db, {
    tenantId: ctx.auth.tenantId, contactId: reply.contactId, userId: ctx.auth.user.id, now: ctx.now,
    change(contact) {
      if (contact.leadStatus === leadStatus) return null;
      return { patch: { leadStatus } };
    },
  });
}

/** Changes the category, sets or clears a "remind me" date, marks a reply handled (optionally sorting the lead) or reopens it. */
export async function updateReply(ctx) {
  const reply = await loadReply(ctx);
  const body = await readJson(ctx.request);
  const sets = [];
  const values = [];
  const set = (column, value) => { sets.push(`${column} = ?${values.length + 2}`); values.push(value); };
  if (body.category !== undefined) {
    if (!REPLY_CATEGORIES.includes(body.category)) throw new HttpError(400, 'bad_category', 'Choose one of the reply categories');
    set('category', body.category);
    set('category_source', 'rep');
  }
  if (body.followUpOn !== undefined) {
    if (body.followUpOn !== null && !DAY.test(String(body.followUpOn))) throw new HttpError(400, 'bad_date', 'Choose a date to be reminded on');
    set('follow_up_on', body.followUpOn);
  }
  if (body.status === 'handled') {
    const how = body.how || 'no_answer_needed';
    if (!HOWS.includes(how)) throw new HttpError(400, 'bad_how', 'That is not a way to handle a reply');
    if (HOW_STATUS[how]) await setLeadStatus(ctx, reply, HOW_STATUS[how]);
    set('status', 'handled');
    set('handled_by', ctx.auth.user.id);
    set('handled_at', iso(ctx.now));
    set('handled_how', how);
  } else if (body.status === 'open') {
    set('status', 'open');
    set('handled_by', null);
    set('handled_at', null);
    set('handled_how', null);
  } else if (body.status !== undefined) throw new HttpError(400, 'bad_status', 'A reply is open or handled');
  if (sets.length) {
    await ctx.db.prepare(`UPDATE mail_replies SET ${sets.join(', ')} WHERE tenant_id = ?1 AND id = ?${values.length + 2}`)
      .bind(ctx.auth.tenantId, ...values, reply.id).run();
  }
  return json({ reply: await viewOf(ctx, reply.id) });
}

/**
 * Answers a reply now, in the same Gmail conversation, from the mailbox that received it. A conversation the lead
 * started is not cold email: it skips the sending window and the daily cap and carries no opt-out footer, but the
 * same words are never allowed. Outside live mode it is recorded and not sent: such a test answer leaves the reply
 * open and unlocked, so the real answer can still be sent later (answer_status 'dry_run' is not "answered").
 */
export async function answerReply(ctx) {
  const { db, now, env } = ctx;
  const reply = await loadReply(ctx);
  const body = await readJson(ctx.request, 100_000);
  const text = String(body.body ?? '').replace(/\r\n?/g, '\n').trim();
  // What goes out in a rep's name is approved by that rep: admins can see and sort the reply, but not answer it.
  if (reply.ownerId !== ctx.auth.user.id) {
    throw new HttpError(403, 'not_mailbox_owner', 'Only the person whose mailbox received this reply can answer it. Ask them to send the answer.');
  }
  const tested = reply.answerStatus === 'dry_run';
  if (reply.answerStatus && !tested) throw new HttpError(409, 'already_answered', 'This reply has already been answered');
  const mailbox = await getMailbox(db, ctx.auth.tenantId, reply.mailboxId);
  if (!mailbox || !mailbox.hasToken || mailbox.status === 'disconnected') {
    throw new HttpError(409, 'mailbox_disconnected', 'The mailbox that received this reply is disconnected. Connect it again from the Queue first.');
  }
  const { contact, campaign } = await leadAndCampaign(db, ctx.auth.tenantId, reply.contactId, reply.campaignId);
  if (contact?.doNotContact) throw new HttpError(409, 'do_not_contact', 'This lead is marked do not contact');
  if (isSuppressed(reply.fromEmail, await suppressionList(db, ctx.auth.tenantId))) throw new HttpError(409, 'suppressed', 'This address is on the never-contact list');

  const original = await db.prepare('SELECT subject, rfc_message_id FROM mail_messages WHERE id = ?1').bind(reply.mailMessageId).first();
  const base = reply.subject || original?.subject || '';
  const subject = /^re:/i.test(base) ? base : `Re: ${base}`;
  // The mailbox's signature goes under the answer (or where the rep wrote {signature}). What is kept as the answer is the
  // rep's own text, so a test answer can be sent for real later without a second signature.
  const signed = withSignature(text, mailbox.signature);
  const problems = signedProblems(
    lintEmail({ subject, body: signed, to: reply.fromEmail, footer: false }),
    lintEmail({ subject, body: withSignature(text, ''), to: reply.fromEmail, footer: false }),
    mailbox,
  );
  if (problems.length) return json({ error: 'needs_changes', message: 'This answer cannot be sent yet.', problems }, { status: 422 });

  // Live in production; on staging only when the person who wrote in is on the allow-list.
  const live = mailMayGo(env, reply.fromEmail);
  const client = mailClient(env);
  if (live && (!env.MAILBOX_KEY || !client.id || !client.secret)) {
    throw new HttpError(503, 'not_configured', 'Sending is not set up on the server (MAILBOX_KEY or the Gmail client settings are missing). Nothing was sent. Tell an admin.');
  }

  // Claim the reply first, so a double click or two tabs can never send two answers. A test answer does not lock it.
  const claimed = await db.prepare("UPDATE mail_replies SET answer_status = 'sending' WHERE id = ?1 AND (answer_status IS NULL OR answer_status = 'dry_run')")
    .bind(reply.id).run();
  if (!claimed.meta.changes) throw new HttpError(409, 'already_answered', 'This reply has already been answered');

  let gmailId = null;
  if (live) {
    try {
      const row = await db.prepare('SELECT token_enc FROM mailboxes WHERE id = ?1').bind(mailbox.id).first();
      if (!row?.token_enc) throw new GmailError(401, 'The mailbox is not connected', { revoked: true });
      const refresh = await decryptText(env.MAILBOX_KEY, row.token_enc);
      // Most likely the site's MAILBOX_KEY is not the one the token was saved with: a setup fault, not Google refusing.
      if (!refresh) throw new HttpError(503, 'mailbox_key', 'The saved Google access for this mailbox could not be read. Nothing was sent. Tell an admin to check MAILBOX_KEY.');
      const token = await accessToken(ctx.fetch, env, refresh);
      const user = await db.prepare('SELECT name FROM users WHERE id = ?1').bind(mailbox.userId).first();
      const references = [original?.rfc_message_id, reply.rfcMessageId].filter(Boolean).join(' ');
      const mime = buildMime({
        from: mailbox.email, fromName: user?.name || '', to: reply.fromEmail, subject, body: signed,
        messageId: `<${reply.id}.answer@${mailbox.email.split('@')[1]}>`, inReplyTo: reply.rfcMessageId || original?.rfc_message_id || '', references,
      });
      gmailId = (await sendMessage(ctx.fetch, token, { mime, threadId: reply.threadId })).id || null;
    } catch (error) {
      await db.prepare('UPDATE mail_replies SET answer_status = ?2 WHERE id = ?1').bind(reply.id, tested ? 'dry_run' : null).run();
      if (error instanceof HttpError) throw error;
      if (error instanceof GmailError && error.clientFault) {
        throw new HttpError(503, 'not_configured', 'Google refused the Gmail client settings on the server. Nothing was sent. Tell an admin.');
      }
      if (error instanceof GmailError && error.revoked) {
        await db.prepare("UPDATE mailboxes SET status = 'disconnected', pause_reason = ?2 WHERE id = ?1")
          .bind(mailbox.id, error.reconnectReason).run();
        throw new HttpError(409, 'mailbox_disconnected', `${error.reconnectReason.replace(/\.$/, '')} from the Queue, then send.`);
      }
      throw new HttpError(502, 'send_failed', `Gmail did not take the answer: ${String(error?.message || error).slice(0, 200)}. Nothing was sent. Try again.`);
    }
  }

  if (live) {
    await db.prepare(`UPDATE mail_replies SET answer_status = 'sent', answer_body = ?2, answer_gmail_id = ?3,
        status = 'handled', handled_by = ?4, handled_at = ?5, handled_how = 'answered' WHERE id = ?1`)
      .bind(reply.id, text, gmailId, ctx.auth.user.id, iso(now)).run();
  } else {
    // A test answer is kept for the record, but the reply stays open and can still be really answered later.
    await db.prepare("UPDATE mail_replies SET answer_status = 'dry_run', answer_body = ?2 WHERE id = ?1").bind(reply.id, text).run();
  }
  const activityId = newId('act');
  const stamp = iso(now);
  await tenantRepo(db, ctx.auth.tenantId).write({
    rows: [{ c: 'activities', i: activityId, x: 0, d: JSON.stringify({
      id: activityId, type: 'email', status: 'done', contactId: reply.contactId, dealId: null, companyId: contact?.companyId ?? null,
      title: `${campaign?.name || 'Campaign'}: answered a reply${live ? '' : ' (test mode, not sent)'}`, description: text, date: stamp, duration: null,
      outcome: 'Answered', campaignId: reply.campaignId, byUserId: ctx.auth.user.id, mailReplyId: reply.id, createdAt: stamp, updatedAt: stamp,
    }) }],
    userId: ctx.auth.user.id, now,
  });
  return json({ reply: await viewOf(ctx, reply.id), sent: live });
}

/**
 * The lead asked never to hear from us again: mark them do not contact (which stops every campaign), add their
 * address to the never-contact list, cancel anything waiting for them, and close the reply. Permanent.
 */
export async function optOutReply(ctx) {
  const { db, now } = ctx;
  const reply = await loadReply(ctx);
  const tenantId = ctx.auth.tenantId;
  const changed = await changeLead(db, {
    tenantId, contactId: reply.contactId, userId: ctx.auth.user.id, now,
    change(contact) {
      return { patch: { ...doNotContactPatch(contact), leadStatus: 'not_interested' } };
    },
  });
  await cancelScheduled(db, tenantId, { contactId: reply.contactId, reason: 'The lead asked not to be contacted' });

  const addresses = [reply.fromEmail, String(changed?.email || '').trim().toLowerCase()].filter(Boolean);
  // Added with a version check, so a settings save landing at the same moment cannot drop the new entry (or be lost).
  await tenantRepo(db, tenantId).updateSettings({
    userId: ctx.auth.user.id, now,
    change(settings) {
      const list = Array.isArray(settings.suppression) ? settings.suppression : [];
      const missing = [...new Set(addresses)].filter((address) => !isSuppressed(address, list));
      return missing.length ? { ...settings, suppression: [...list, ...missing] } : null;
    },
  });
  await db.prepare(`UPDATE mail_replies SET category = 'opt_out', status = 'handled', handled_by = ?2, handled_at = ?3, handled_how = 'opt_out'
    WHERE id = ?1`).bind(reply.id, ctx.auth.user.id, iso(now)).run();
  return json({ reply: await viewOf(ctx, reply.id) });
}
