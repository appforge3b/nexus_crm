import { esc, icon } from './markup.js';
import { emptyState, plural } from './view-helpers.js';
import { formatRelativeTime } from './format.js';
import { ANSWERS, HANDLED_LABELS, REPLY_CATEGORIES, REPLY_CATEGORY_LABELS } from './outreach-replies.js';
import { describeSendTo, onSendToList } from './send-to.js';

/** What happens to an answer when sending is not live: really sent to staging's allow-list, otherwise recorded. */
const answerNote = (view, reply) => (view.sendTo?.length && onSendToList(view.sendTo, reply.fromEmail)
  ? 'On staging this answer is really sent: the address is on the test list.'
  : 'Test mode is on: it will be recorded, not sent.');

/* Every piece of reply text below was written by someone outside the company: it is always escaped, never trusted. */

function categoryPicker(reply, busy) {
  return `<label class="reply-category"><span class="sr-only">Category</span>
    <select data-reply-category="${esc(reply.id)}" data-category="${esc(reply.category)}" ${busy ? 'disabled' : ''} aria-label="Category">
      ${REPLY_CATEGORIES.map((category) => `<option value="${category}" ${reply.category === category ? 'selected' : ''}>${esc(REPLY_CATEGORY_LABELS[category])}</option>`).join('')}
    </select></label>`;
}

function actions(reply, view) {
  const id = esc(reply.id);
  const busy = view.busy === reply.id ? 'disabled' : '';
  const problems = reply.problems.length ? `<ul class="mail-problems" role="alert">${reply.problems.map((problem) => `<li>${esc(problem)}</li>`).join('')}</ul>` : '';
  const parts = [];
  if (ANSWERS.includes(reply.category)) {
    if (reply.mailbox && reply.mailbox.mine === false) {
      parts.push(`<p class="muted" data-reply-not-mine>Only the person whose mailbox received this reply (${esc(reply.mailbox.email || 'another rep')}) can answer it. Ask them to send the answer.</p>`);
    } else if (reply.lead?.doNotContact) parts.push('<p class="muted">This lead is marked do not contact, so it cannot be answered from NEXUS.</p>');
    else if (!reply.mailbox?.connected) parts.push(`<p class="muted">${esc(reply.mailbox?.email || 'The mailbox')} that received this reply is disconnected. Connect it again from the Queue to answer here.</p>`);
    else {
      parts.push(`<label class="field"><span>Your answer</span><textarea rows="8" data-reply-answer="${id}" data-field="replyAnswer">${esc(reply.answer)}</textarea></label>
        ${problems}
        <div class="reply-send">
          <button type="button" class="btn primary" data-action="reply-send" data-id="${id}" ${busy}>${icon('email', 16)}Send answer</button>
          <span class="muted small">Goes now from ${esc(reply.mailbox.email)}, in the same conversation.${reply.mailbox.signed ? ' Its signature is added underneath.' : ''}${view.live ? '' : ` ${answerNote(view, reply)}`}</span>
        </div>`);
    }
    parts.push(`<button type="button" class="btn ghost" data-action="reply-meeting" data-id="${id}" ${busy}>${icon('calendar', 16)}Meeting booked</button>`);
  } else if (reply.category === 'not_now') {
    parts.push(`<div class="reply-later">
      <label class="field"><span>Remind me on</span><input type="date" data-reply-date="${id}" min="${esc(view.today)}" value="${esc(reply.date)}"></label>
      <button type="button" class="btn primary" data-action="reply-snooze" data-id="${id}" ${busy}>Remind me</button>
    </div>`);
  } else if (reply.category === 'opt_out') {
    parts.push(`<button type="button" class="btn primary danger" data-action="reply-optout" data-id="${id}" ${busy}>Never contact again</button>
      <p class="muted small">Marks the lead do not contact, adds the address to the never-contact list and cancels anything waiting to go. Permanent.</p>`);
  } else if (reply.category === 'not_interested') {
    parts.push(`<button type="button" class="btn primary" data-action="reply-sort" data-how="not_interested" data-id="${id}" ${busy}>Mark not interested</button>`);
  } else if (reply.category === 'wrong_person') {
    parts.push(`<button type="button" class="btn primary" data-action="reply-sort" data-how="wrong_person" data-id="${id}" ${busy}>Mark wrong person</button>`);
  }
  return `<div class="reply-actions">${parts.join('')}</div>
    <div class="reply-always">
      <button type="button" class="link-btn" data-action="reply-done" data-id="${id}" ${busy}>Handled, no answer needed</button>
      <button type="button" class="link-btn" data-action="reply-lead" data-id="${esc(reply.contactId)}">Open lead</button>
    </div>`;
}

function card(reply, view) {
  const who = reply.lead?.name || reply.fromName || reply.fromEmail;
  return `<article class="reply-card glass" data-reply-id="${esc(reply.id)}" data-category="${esc(reply.category)}" ${reply.late ? 'data-late="true"' : ''}>
    <header class="reply-head">
      <span class="reply-who"><strong>${esc(who)}</strong><small class="muted">${esc([reply.lead?.company, reply.fromEmail].filter(Boolean).join(' · '))}</small></span>
      <span class="reply-wait ${reply.late ? 'late' : ''}" data-reply-wait>${reply.late ? `${icon('warning', 14)}` : ''}Waiting ${esc(reply.waiting)}</span>
      ${categoryPicker(reply, view.busy === reply.id)}
    </header>
    ${reply.subject ? `<p class="reply-subject"><span class="muted">Subject</span> ${esc(reply.subject)}</p>` : ''}
    <div class="reply-text" data-reply-text>${esc(reply.body)}</div>
    ${reply.bodyPending ? '<p class="muted small">This is the preview. The full text arrives within a few minutes.</p>' : ''}
    ${reply.answerStatus === 'dry_run' ? '<p class="muted small" data-reply-tested>An answer was recorded in test mode. It was not sent, so this reply is still open and does not count as sorted.</p>' : ''}
    ${reply.categorySource === 'auto' && reply.status === 'open' && !reply.followUpOn ? `<p class="muted small" data-reply-hold>Until you sort this reply, ${esc(who)} is on hold in every campaign: no email can be approved or sent to them. Choose its category, answer it, set a reminder or mark it handled to release them.${reply.category === 'opt_out' ? ' If they asked to stop, press Never contact again.' : ''}</p>` : ''}
    ${reply.original ? `<details class="reply-original"><summary>The email they answered: ${esc(reply.original.subject)}</summary><div class="reply-text">${esc(reply.original.body)}</div></details>` : ''}
    ${actions(reply, view)}
  </article>`;
}

function later(view) {
  if (!view.later.length) return '';
  return `<section class="panel glass reply-later-list">
    <h2>Coming back later (${view.later.length})</h2>
    <ul class="mail-list">${view.later.map((reply) => `<li>
      <span><strong>${esc(reply.lead?.name || reply.fromEmail)}</strong><small class="muted">Back on ${esc(reply.followUpOn)}</small></span>
      <span><button type="button" class="link-btn" data-action="reply-unsnooze" data-id="${esc(reply.id)}">Bring back now</button></span>
    </li>`).join('')}</ul>
  </section>`;
}

function handled(view, now) {
  const toggle = `<button type="button" class="link-btn" data-action="reply-toggle-handled">${view.showHandled ? 'Hide handled replies' : 'Show handled replies'}</button>`;
  if (!view.showHandled) return `<p class="reply-history-toggle">${toggle}</p>`;
  const list = !view.handled ? '<p class="muted">Loading…</p>'
    : !view.handled.length ? '<p class="muted">Nothing handled yet.</p>'
      : `<ul class="mail-list" data-region="reply-handled">${view.handled.map((reply) => `<li>
      <span><strong>${esc(reply.lead?.name || reply.fromEmail)}</strong><small class="muted">${esc(HANDLED_LABELS[reply.handledHow] || 'Handled')}${reply.answerStatus === 'dry_run' ? ' (test mode, not sent)' : ''} · ${esc(reply.handledAt ? formatRelativeTime(reply.handledAt, now) : '')}</small></span>
      <span>${reply.handledHow === 'opt_out' || (reply.answerStatus && reply.answerStatus !== 'dry_run') ? '' : `<button type="button" class="link-btn" data-action="reply-reopen" data-id="${esc(reply.id)}">Reopen</button>`}</span>
    </li>`).join('')}</ul>`;
  return `<section class="panel glass"><h2>Handled</h2>${list}<p class="reply-history-toggle">${toggle}</p></section>`;
}

export function renderReplies(view, { now }) {
  const win = view.lastWin ? `<div class="queue-win glass" role="status">
      <span>${icon('bolt', 16)}<strong>${esc(view.lastWin.name)}</strong> booked a meeting. Move them into the Pipeline?</span>
      <span><button type="button" class="btn primary sm" data-action="reply-create-deal">Create deal</button><button type="button" class="btn ghost sm" data-action="reply-dismiss-win">Not now</button></span>
    </div>` : '';
  if (!view.loaded) {
    if (view.error) return emptyState('warning', 'Replies could not be loaded', view.error, '<button type="button" class="btn ghost" data-action="reply-refresh">Try again</button>');
    return emptyState('refresh', 'Loading replies…', '');
  }
  const intro = `<p class="secondary reply-intro">${view.open.length
    ? `${plural(view.open.length, 'reply', 'replies')} waiting, oldest first. Answer within the hour where you can.`
    : ''}${view.live ? '' : `${view.open.length ? ' ' : ''}<span class="mail-banner">${esc(view.sendTo?.length ? `Staging: answers to ${describeSendTo(view.sendTo)} are really sent. All others are recorded, not sent.` : 'Test mode: answers are recorded, not sent.')}</span>`}</p>`;
  const body = view.open.length
    ? `<div class="reply-list">${view.open.map((reply) => card(reply, view)).join('')}</div>`
    : emptyState('check', 'No replies waiting.', 'When a lead answers a campaign email it appears here within a few minutes.');
  return `${win}${intro}${view.error ? `<p class="field-error" role="alert">${esc(view.error)} <button type="button" class="link-btn" data-action="reply-refresh">Try again</button></p>` : ''}${body}${later(view)}${handled(view, now)}`;
}
