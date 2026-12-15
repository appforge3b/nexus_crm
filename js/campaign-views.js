import { esc, icon } from './markup.js';
import { avatar, emptyState, plural } from './view-helpers.js';
import { formatRelativeTime } from './format.js';
import { APPROVAL_LABELS, CAMPAIGN_STATUS_LABELS, approvalModeOf, CHANNELS, CHANNEL_LABELS, DISPOSITION_LABELS, daysToFinish, displayDay, dispositionsFor } from './campaigns.js';
import { LEAD_STATUS_LABELS } from './lead-filter.js';
import { gmailComposeLink, mailtoLink } from './messaging.js';
import { describeSendTo } from './send-to.js';

const number = (value) => Number(value || 0).toLocaleString();
const CHANNEL_ICON = { email: 'email', call: 'call', linkedin: 'link' };
const statusPill = (status) => `<span class="lead-status" data-campaign-status="${esc(status)}">${esc(CAMPAIGN_STATUS_LABELS[status] || status)}</span>`;

/* ───────────── Campaigns ───────────── */

/**
 * One campaign on the list. Clicking the card opens the campaign; "enrolled" and "due today" are their own buttons
 * that open the Leads tab filtered to it (a click on them reaches their own data-action first).
 */
function campaignCard({ campaign, stats }) {
  const id = esc(campaign.id);
  return `<div class="campaign-card card glass" data-action="campaign-open" data-id="${id}">
    <button type="button" class="campaign-card-open" data-action="campaign-open" data-id="${id}">
      <span class="campaign-card-head"><strong>${esc(campaign.name)}</strong>${statusPill(campaign.status)}</span>
      <span class="secondary">${esc(campaign.audience?.label || 'All leads')} · ${plural(campaign.steps.length, 'step')}</span>
    </button>
    <span class="campaign-numbers">
      <button type="button" class="campaign-number" data-action="campaign-leads" data-id="${id}" title="See the leads in this campaign"><strong>${number(stats.enrolled)}</strong>enrolled</button>
      <button type="button" class="campaign-number" data-action="campaign-leads" data-id="${id}" data-scope="due" title="See the leads still moving through it, with when each is due"><strong>${number(stats.dueToday)}</strong>due today</button>
      <span><strong>${number(stats.positive)}</strong>positive replies</span>
      <span><strong>${stats.responseRate}%</strong>response</span>
    </span>
  </div>`;
}

/** Who is in the campaign, above Setup: counts by state and the next ten leads due. */
function enrolledPanel(campaign, stats, leads) {
  const counts = [['Active', stats.active - leads.waiting], ['Waiting to send', leads.waiting], ['Finished', stats.finished], ['Stopped', stats.stopped]];
  return `<section class="panel glass" data-region="enrolled-panel">
    <h2>Enrolled leads (${number(stats.enrolled)})</h2>
    <ul class="campaign-states">${counts.map(([label, value]) => `<li><strong>${number(Math.max(0, value))}</strong>${label}</li>`).join('')}</ul>
    ${leads.next.length ? `<div class="lead-table-wrap"><table class="lead-table">
      <thead><tr><th scope="col">Lead</th><th scope="col">Owner</th><th scope="col">Step</th><th scope="col">Due</th></tr></thead>
      <tbody>${leads.next.map((lead) => `<tr><td><button type="button" class="link-btn" data-link="contact" data-id="${esc(lead.id)}">${esc(lead.name)}</button></td><td>${esc(lead.owner)}</td><td>${lead.step + 1}. ${esc(CHANNEL_LABELS[campaign.steps[lead.step]?.channel] || '')}</td><td>${esc(dueDate(lead.dueAt))}${lead.waiting ? ' <span class="muted">(approved, waiting to send)</span>' : ''}</td></tr>`).join('')}</tbody>
    </table></div>` : `<p class="muted">${stats.enrolled ? 'Nobody is waiting for a touch.' : 'No leads yet. Release a wave below.'}</p>`}
    ${leads.partial ? '<p class="muted small">These numbers count the leads on this device. In a large workspace that is not every lead: See all asks the server.</p>' : ''}
    <button type="button" class="btn ghost sm" data-action="campaign-leads" data-id="${esc(campaign.id)}">See all</button>
  </section>`;
}

function stepEditor(campaign, step, index) {
  const attr = `data-campaign-id="${esc(campaign.id)}" data-campaign-step="${index}"`;
  return `<li class="step-edit" data-step="${index}">
    <div class="step-edit-head">
      <span class="step-number">${index + 1}</span>
      <label>Day <input type="number" min="1" max="366" ${attr} data-key="dayOffset" value="${displayDay(step.dayOffset)}" aria-label="Step ${index + 1} day"></label>
      <label>Channel <select ${attr} data-key="channel" aria-label="Step ${index + 1} channel">${CHANNELS.map((channel) => `<option value="${channel}" ${step.channel === channel ? 'selected' : ''}>${CHANNEL_LABELS[channel]}</option>`).join('')}</select></label>
      ${campaign.steps.length > 1 ? `<button type="button" class="icon-btn tiny" data-action="campaign-remove-step" data-id="${esc(campaign.id)}" data-index="${index}" aria-label="Remove step ${index + 1}">${icon('trash', 14)}</button>` : ''}
    </div>
    ${index === 0 ? '<p class="muted small" data-day-hint>Day 1 is the day a lead joins the campaign, Day 2 the day after.</p>' : ''}
    ${step.channel === 'email' ? `<label class="field"><span>Subject</span><input ${attr} data-key="subject" value="${esc(step.subject || '')}" placeholder="Subject line"></label>` : ''}
    <label class="field"><span>${step.channel === 'call' ? 'Call script' : 'Message'}</span><textarea rows="4" ${attr} data-key="body" placeholder="Use {firstName}, {company}, {title}, {myName} or {field:City}">${esc(step.body || '')}</textarea></label>
    <label class="field"><span>Note to the team</span><input ${attr} data-key="instructions" value="${esc(step.instructions || '')}" placeholder="Optional: what to check or say"></label>
  </li>`;
}

function results(campaign, stats, team) {
  const funnel = [
    ['Enrolled', stats.enrolled], ['Contacted', stats.touched], ['Replied', stats.replied + stats.interested + stats.meeting],
    ['Interested', stats.interested + stats.meeting], ['Meeting booked', stats.meeting],
  ];
  const top = Math.max(1, stats.enrolled);
  const people = Object.entries(stats.people);
  const personName = (id) => team.find((member) => member.userId === id)?.name || (id === 'unknown' ? 'Unassigned' : 'Former member');
  return `<section class="panel glass">
      <h2>Results</h2>
      <ul class="funnel">${funnel.map(([label, value]) => `<li><span>${label}</span><span class="funnel-bar"><i style="width:${Math.round((value / top) * 100)}%"></i></span><strong>${number(value)}</strong></li>`).join('')}</ul>
      <p class="secondary campaign-outcomes">${number(stats.notInterested)} not interested · ${number(stats.badData)} bad details · ${number(stats.finished)} finished with no reply · ${number(stats.active)} still in progress</p>
      <div class="lead-table-wrap"><table class="lead-table">
        <thead><tr><th scope="col">Step</th><th scope="col">Touches logged</th><th scope="col">Positive replies</th><th scope="col">Waiting here</th></tr></thead>
        <tbody>${stats.steps.map((step) => `<tr><td>${step.index + 1}. ${CHANNEL_LABELS[step.channel]}</td><td>${number(step.touches)}</td><td>${number(step.positive)}${step.touches ? ` <span class="muted">(${Math.round((step.positive / step.touches) * 100)}%)</span>` : ''}</td><td>${number(step.waiting)}</td></tr>`).join('')}</tbody>
      </table></div>
      ${people.length ? `<h3>By person</h3><div class="lead-table-wrap"><table class="lead-table">
        <thead><tr><th scope="col">Person</th><th scope="col">Today</th><th scope="col">Total touches</th><th scope="col">Positive replies</th></tr></thead>
        <tbody>${people.map(([id, person]) => `<tr><td>${esc(team.length ? personName(id) : 'You')}</td><td>${number(person.today)}</td><td>${number(person.touches)}</td><td>${number(person.positive)}</td></tr>`).join('')}</tbody>
      </table></div>` : ''}
    </section>`;
}

/** "How emails are approved": a choice for admins and owners, a plain line for everyone else. Only where NEXUS sends. */
function approvalField(campaign, approval) {
  if (!approval) return '';
  const mode = approvalModeOf(campaign);
  const hint = '<em class="field-hint">In batches: the Queue lists up to 20 due emails to read and approve together. Each one is still shown before it is approved.</em>';
  if (!approval.canChange) return `<p class="field" data-approval-mode="${mode}"><span>How emails are approved</span> <strong>${esc(APPROVAL_LABELS[mode])}</strong></p>`;
  return `<label class="field"><span>How emails are approved</span><select data-campaign-id="${esc(campaign.id)}" data-campaign-field="approvalMode">
    ${approval.modes.map((value) => `<option value="${value}" ${mode === value ? 'selected' : ''}>${esc(APPROVAL_LABELS[value])}</option>`).join('')}
  </select>${hint}</label>`;
}

function campaignDetail(view, team, remote) {
  const { campaign, stats } = view.detail;
  const attr = `data-campaign-id="${esc(campaign.id)}"`;
  const ref = campaign.audience?.ref || 'all';
  const option = (value, label) => `<option value="${esc(value)}" ${ref === value ? 'selected' : ''}>${esc(label)}</option>`;
  const people = Math.max(1, team.length);
  const perDay = (Number(campaign.dailyCap) || 50) * people;
  const days = daysToFinish(stats.remainingTouches, perDay);
  const active = campaign.status === 'active';
  return `
    <div class="campaign-detail">
      <div class="campaign-toolbar">
        <button type="button" class="btn ghost sm" data-action="campaign-back">${icon('chevron', 14)}All campaigns</button>
        ${statusPill(campaign.status)}
        <span class="campaign-toolbar-actions">
          ${active
    ? `<button type="button" class="btn ghost sm" data-action="campaign-status" data-id="${esc(campaign.id)}" data-status="paused">Pause</button>`
    : `<button type="button" class="btn primary sm" data-action="campaign-status" data-id="${esc(campaign.id)}" data-status="active">${campaign.status === 'draft' ? 'Start campaign' : 'Resume'}</button>`}
          ${campaign.status !== 'done' ? `<button type="button" class="btn ghost sm" data-action="campaign-status" data-id="${esc(campaign.id)}" data-status="done">Finish</button>` : ''}
          <button type="button" class="btn ghost sm" data-action="campaign-leads" data-id="${esc(campaign.id)}">Enrolled leads (${number(stats.enrolled)})</button>
          <button type="button" class="btn ghost sm" data-action="campaign-delete" data-id="${esc(campaign.id)}">Delete</button>
        </span>
      </div>
      ${view.error ? `<p class="field-error" role="alert">${esc(view.error)}</p>` : ''}
      ${enrolledPanel(campaign, stats, view.detail.leads)}
      <section class="panel glass">
        <h2>Setup</h2>
        <div class="form-grid">
          <label class="field wide"><span>Name</span><input ${attr} data-campaign-field="name" data-field="campaignName" value="${esc(campaign.name)}" maxlength="80"></label>
          <label class="field wide"><span>Goal</span><input ${attr} data-campaign-field="goal" value="${esc(campaign.goal || '')}" placeholder="e.g. Book 20 website audits in November"></label>
          <label class="field"><span>Who it is for</span><select ${attr} data-campaign-field="audience">
            ${option('all', 'All leads')}
            ${view.segments.map((segment) => option(`segment:${segment.id}`, `Saved view: ${segment.name}`)).join('')}
            ${view.lists.map((list) => option(`list:${list.id}`, `List: ${list.name}`)).join('')}
          </select><em class="field-hint">Save a view on the Leads tab to use it here.</em></label>
          <label class="field"><span>Touches per person per day</span><input type="number" min="1" max="1000" ${attr} data-campaign-field="dailyCap" value="${Number(campaign.dailyCap) || 50}"></label>
          ${approvalField(campaign, view.approval)}
        </div>
      </section>
      <section class="panel glass">
        <h2>Sequence</h2>
        <p class="secondary">Each lead gets these touches in order. A reply, a meeting or a no stops the sequence for that lead.</p>
        <ol class="step-list">${campaign.steps.map((step, index) => stepEditor(campaign, step, index)).join('')}</ol>
        ${campaign.steps.length < 12 ? `<button type="button" class="btn ghost sm" data-action="campaign-add-step" data-id="${esc(campaign.id)}">${icon('plus', 14)}Add a step</button>` : ''}
      </section>
      <section class="panel glass" data-wave-panel>
        <h2>Waves</h2>
        <p class="secondary">Add leads a batch at a time, best score first, so the daily queue stays workable. ${number(stats.enrolled)} enrolled so far${campaign.wave ? ` over ${plural(campaign.wave, 'wave')}` : ''}.</p>
        <div class="wave-controls">
          <label>Leads per wave <input type="number" min="1" max="1000" ${attr} data-campaign-field="waveSize" value="${Number(campaign.waveSize) || 50}"></label>
          ${remote ? `<label>For <select data-wave-for>
            <option value="me" ${view.waveFor === 'me' ? 'selected' : ''}>My leads</option>
            ${team.length > 1 ? `<option value="each" ${view.waveFor === 'each' ? 'selected' : ''}>Each person's own leads</option>` : ''}
            <option value="anyone" ${view.waveFor === 'anyone' ? 'selected' : ''}>Any lead in the audience</option>
          </select></label>` : ''}
          <button type="button" class="btn primary" data-action="campaign-wave" data-id="${esc(campaign.id)}" ${view.busy ? 'disabled' : ''}>${view.busy ? 'Adding…' : 'Release next wave'}</button>
        </div>
        <p class="muted" data-forecast>${stats.remainingTouches
    ? `${number(stats.remainingTouches)} touches still owed. At ${number(perDay)} a day${people > 1 ? ` across ${people} people` : ''}, that is about ${plural(days, 'working day')}.`
    : 'No touches waiting. Release a wave to fill the queue.'}</p>
      </section>
      ${results(campaign, stats, team)}
    </div>`;
}

export function renderCampaigns(view, { team, remote }) {
  if (view.detail) return campaignDetail(view, team, remote);
  return `
    <div class="campaign-list-head">
      <p class="secondary">A campaign is a sequence of touches for a group of leads. Release leads in waves, then work them from the Queue.</p>
      <button type="button" class="btn primary" data-action="campaign-new">${icon('plus', 16)}New campaign</button>
    </div>
    ${view.list.length
    ? `<div class="campaign-grid">${view.list.map(campaignCard).join('')}</div>`
    : emptyState('outreach', 'No campaigns yet.', 'Create one, choose who it is for, and release the first wave.')}`;
}

/* ───────────── Queue ───────────── */

/** True when this email step can be approved here and sent by NEXUS, rather than from the person's own email program. */
const sendsFromNexus = (current, mail) => Boolean(mail?.ready && mail.mailbox && current.step.channel === 'email' && current.contact.email);

/** What happens to the email being approved when sending is not live: really sent on staging's list, or recorded. */
function thisEmailNote(mail) {
  if (!mail.sendTo?.length) return 'Test mode is on: it will be recorded, not sent.';
  return mail.thisGoes
    ? 'On staging this one is really sent: the address is on the test list.'
    : `On staging only emails to ${describeSendTo(mail.sendTo)} are really sent; this one will be recorded, not sent.`;
}

function reachButton(current, mail) {
  const { contact, step, subject, message } = current;
  if (step.channel === 'email') {
    if (!contact.email) return '<p class="muted">No email address on file. Add one, or log “Wrong person or bad details”.</p>';
    const href = mailtoLink(contact.email, subject, message);
    const gmail = gmailComposeLink(contact.email, subject, message, mail?.gmailAccount);
    // Opening the person's own email is never held back by test mode or staging: whatever they send from there is real.
    const ownWarning = mail?.staging ? '<p class="muted small" data-own-email-warning>Opening your own email sends a real message. Staging does not stop that.</p>' : '';
    if (!sendsFromNexus(current, mail)) {
      return `<a class="btn primary" data-reach="email" href="${esc(href)}">${icon('email', 16)}Open in my mail app</a>
        <a class="btn ghost" data-reach="email" data-gmail href="${esc(gmail)}" target="_blank" rel="noopener noreferrer">${icon('email', 16)}Open in Gmail</a>${ownWarning}`;
    }
    const room = `${number(mail.mailbox.usedToday)} of ${number(mail.mailbox.capToday)} used today`;
    return `${mail.problems.length ? `<ul class="mail-problems" role="alert">${mail.problems.map((problem) => `<li>${esc(problem)}</li>`).join('')}</ul>` : ''}
      ${mail.ownsLead
    ? `<button type="button" class="btn primary" data-action="mail-approve" ${mail.busy ? 'disabled' : ''}>${icon('check', 16)}Approve and schedule</button>`
    : '<p class="muted">Only the person who owns a lead can approve its emails. Assign this lead to yourself first.</p>'}
      <span class="own-email-links">Or send it yourself: <a class="link-btn" data-reach="email" href="${esc(href)}">Open in my mail app</a>
        <a class="link-btn" data-reach="email" data-gmail href="${esc(gmail)}" target="_blank" rel="noopener noreferrer">Open in Gmail</a></span>${ownWarning}
      <p class="muted small mail-how">Goes from ${esc(mail.mailbox.email)} at its next free time, weekdays 8am to 1pm Eastern (${room}). ${mail.signed ? 'Its signature, the opt-out line and the postal address are' : 'The opt-out line and postal address are'} added underneath.${mail.live ? '' : ` ${thisEmailNote(mail)}`}</p>
      ${mail.sameInbox ? `<p class="mail-banner warn small" role="status" data-same-inbox>This lead's address reaches the same Google account that sends to it (${esc(mail.mailbox.email)}). The email will arrive, but NEXUS cannot tell a reply in that inbox from its own email, so replies will not show up. To test replies, send from a mailbox different from the inbox that receives the test leads.</p>` : ''}`;
  }
  if (step.channel === 'call') {
    if (!contact.phone) return '<p class="muted">No phone number on file. Add one, or log “Wrong person or bad details”.</p>';
    return `<a class="btn primary" data-reach="call" href="tel:${esc(String(contact.phone).replace(/[^\d+]/g, ''))}">${icon('call', 16)}Call ${esc(contact.phone)}</a>`;
  }
  const href = contact.linkedin || `https://www.linkedin.com/search/results/all/?keywords=${encodeURIComponent([contact.name.replace(/\s*\(office\)$/i, ''), contact.company].filter(Boolean).join(' '))}`;
  return `<a class="btn primary" data-reach="linkedin" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${icon('link', 16)}${contact.linkedin ? 'Open LinkedIn profile' : 'Find on LinkedIn'}</a>
    <button type="button" class="btn ghost" data-action="queue-copy">${icon('copy', 16)}Copy message</button>`;
}

/** "What we saw on their site": sentences a rep may add once they have checked the site themselves today. */
function findingsPanel(current) {
  const view = current.findings;
  if (!view) return '';
  const site = `<a href="${esc(view.website)}" target="_blank" rel="noopener noreferrer" data-finding-site>${icon('link', 14)}Open their website</a>`;
  if (!view.items.length) {
    return `<section class="findings-panel" data-region="findings" aria-label="What we saw on their site">
      <h3>What we saw on their site</h3>
      <p class="muted">Nothing noted for this site.</p>
      <p class="findings-links">${site}</p>
    </section>`;
  }
  const button = (item) => (item.added
    ? `<span class="findings-added"><span class="muted">Added</span>${item.removable ? `<button type="button" class="link-btn" data-action="finding-remove" data-kind="${esc(item.kind)}">Remove</button>` : ''}</span>`
    : `<button type="button" class="btn ghost sm" data-action="finding-add" data-kind="${esc(item.kind)}" ${view.checked ? '' : 'disabled'}>${icon('plus', 14)}Add to email</button>`);
  return `<section class="findings-panel" data-region="findings" aria-label="What we saw on their site">
    <h3>What we saw on their site</h3>
    <p class="findings-links">${site}${view.scanner ? `<a href="${esc(view.scanner)}" target="_blank" rel="noopener noreferrer" data-finding-scanner>Open the scanner</a>` : ''}</p>
    <label class="findings-check"><input type="checkbox" data-finding-check="${esc(current.key)}" ${view.checked ? 'checked' : ''}> I have checked this on their site today</label>
    <p class="muted small">These notes come from an earlier check and may be out of date, so look before you add one.</p>
    <ul class="findings-list">${view.items.map((item) => `<li data-finding="${esc(item.kind)}"><p>${esc(item.sentence)}</p>${button(item)}</li>`).join('')}</ul>
  </section>`;
}

function leadSide(current, tags, now) {
  const { contact, company, history } = current;
  const tagNames = (contact.tags || []).map((id) => tags.find((tag) => tag.id === id)).filter(Boolean);
  const extras = Object.entries(contact.fields || {});
  const site = company?.website;
  return `<aside class="queue-lead glass">
    <button type="button" class="lead-name" data-link="contact" data-id="${esc(contact.id)}">${avatar(contact.name, 'lg')}<span><strong>${esc(contact.name)}</strong><small>${esc([contact.title, contact.company].filter(Boolean).join(' · '))}</small></span></button>
    <ul class="info-list">
      ${contact.email ? `<li>${icon('email', 14)}<span>${esc(contact.email)}</span></li>` : ''}
      ${contact.phone ? `<li>${icon('call', 14)}<span>${esc(contact.phone)}</span></li>` : ''}
      ${site ? `<li>${icon('link', 14)}<a href="${esc(/^https?:\/\//i.test(site) ? site : `https://${site}`)}" target="_blank" rel="noopener noreferrer">${esc(site)}</a></li>` : ''}
      <li>${icon('flag', 14)}<span>${esc(LEAD_STATUS_LABELS[contact.leadStatus] || LEAD_STATUS_LABELS.new)}</span></li>
    </ul>
    ${tagNames.length ? `<div class="tags">${tagNames.map((tag) => `<span class="tag" data-tag style="--tag:${esc(tag.color || '#6366f1')}">${esc(tag.name)}</span>`).join('')}</div>` : ''}
    ${extras.length ? `<dl class="queue-fields">${extras.slice(0, 8).map(([key, value]) => `<div><dt>${esc(key)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>` : ''}
    ${contact.notes ? `<p class="queue-notes">${esc(contact.notes)}</p>` : ''}
    <h3>Earlier touches</h3>
    ${history.length ? `<ul class="queue-history">${history.map((activity) => `<li><strong>${esc(activity.title)}</strong><small>${esc(formatRelativeTime(activity.date, now))}${activity.outcome ? ` · ${esc(activity.outcome)}` : ''}</small></li>`).join('')}</ul>` : '<p class="muted">None yet. This is the first contact.</p>'}
  </aside>`;
}

function mailboxLine(mailbox, mail) {
  const state = mailbox.status === 'active' ? `${number(mailbox.usedToday)} of ${number(mailbox.capToday)} today` : mailbox.pauseReason || (mailbox.status === 'paused' ? 'Paused' : 'Disconnected');
  const toggle = mailbox.status === 'disconnected' ? '' : `<button type="button" class="link-btn" data-action="mail-mailbox" data-id="${esc(mailbox.id)}" data-status="${mailbox.status === 'active' ? 'paused' : 'active'}" ${mail.busy ? 'disabled' : ''}>${mailbox.status === 'active' ? 'Pause' : 'Resume'}</button>`;
  const signatureButton = `<button type="button" class="link-btn" data-action="mail-signature" data-id="${esc(mailbox.id)}" ${mail.busy ? 'disabled' : ''}>${mailbox.signature ? 'Signature' : 'Add signature'}</button>`;
  return `<li data-mailbox="${esc(mailbox.id)}" data-status="${esc(mailbox.status)}">
    <span><strong>${esc(mailbox.email)}</strong><small class="muted">${esc(state)}</small></span>
    <span>${signatureButton}${toggle}${mailbox.status === 'disconnected' ? '' : `<button type="button" class="link-btn danger" data-action="mail-disconnect" data-id="${esc(mailbox.id)}">Disconnect</button>`}</span>
  </li>${mail.signatureFor === mailbox.id ? signatureEditor(mailbox, mail) : ''}`;
}

/** Writing a mailbox's signature: plain text NEXUS adds under every email approved from that mailbox. */
function signatureEditor(mailbox, mail) {
  const problems = mail.signatureProblems || [];
  return `<li class="mail-signature-edit" data-signature-for="${esc(mailbox.id)}">
    <label class="field"><span>Signature for ${esc(mailbox.email)}</span>
      <textarea rows="5" data-mail-signature data-field="mailSignature" placeholder="Puja Sharma&#10;Growth Lead, Snilld AI&#10;+1 555 0100">${esc(mail.signatureDraft)}</textarea></label>
    <p class="muted small">Plain text, up to 8 lines. It goes under every email you approve from this mailbox and under your answers to replies, above the opt-out line. Write {signature} in a campaign email to place it somewhere else. A link here counts towards the one link an email may have. Emails already approved keep the signature they had.</p>
    ${problems.length ? `<ul class="mail-problems" role="alert">${problems.map((problem) => `<li>${esc(problem)}</li>`).join('')}</ul>` : ''}
    <div class="mail-admin">
      <button type="button" class="btn ghost sm" data-action="mail-signature-save" data-id="${esc(mailbox.id)}" ${mail.busy ? 'disabled' : ''}>Save signature</button>
      <button type="button" class="link-btn" data-action="mail-signature-cancel">Cancel</button>
    </div>
  </li>`;
}

/** Sending from NEXUS: this person's mailbox, what is waiting to go, what went wrong, and (for admins) the rules. */
function sendingPanel(mail) {
  if (!mail) return '';
  if (!mail.loaded) {
    return mail.error ? `<section class="panel glass mail-panel"><h2>Sending from NEXUS</h2><p class="muted">${esc(mail.error)} <button type="button" class="link-btn" data-action="mail-refresh">Try again</button></p></section>` : '';
  }
  if (!mail.ready) {
    return mail.admin ? '<section class="panel glass mail-panel"><h2>Sending from NEXUS</h2><p class="muted">Sending is not set up on the server yet, so email steps open in your own email program.</p></section>' : '';
  }
  const settings = mail.settings;
  const value = (key) => (key in mail.settingsDraft ? mail.settingsDraft[key] : settings[key]);
  return `<section class="panel glass mail-panel" data-region="mail-panel">
    <h2>Sending from NEXUS</h2>
    ${mail.live ? '' : `<p class="mail-banner" role="status">${esc(mail.sendTo.length
    ? `Staging: approved emails to ${describeSendTo(mail.sendTo)} are really sent at their scheduled time. All others are recorded, not sent.`
    : 'Test mode: approved emails are recorded at their scheduled time but not sent.')}</p>`}
    ${settings.paused ? '<p class="mail-banner warn" role="status">Sending is paused for the whole workspace. Approved emails wait until it is resumed.</p>' : ''}
    ${mail.mailboxes.length ? `<ul class="mail-list">${mail.mailboxes.map((mailbox) => mailboxLine(mailbox, mail)).join('')}</ul>` : '<p class="muted">Connect your outreach mailbox to approve emails here and have NEXUS send them for you.</p>'}
    <button type="button" class="btn ghost sm" data-action="mail-connect">${icon('plus', 14)}${mail.mailbox ? 'Connect another mailbox' : 'Connect a mailbox'}</button>
    ${mail.waiting.length ? `<h3>Waiting to go (${number(mail.waiting.length)})</h3>
      <ul class="mail-list" data-region="mail-waiting">${mail.waiting.map((message) => `<li>
        <span><strong>${esc(message.name)}</strong><small class="muted">${esc(message.subject)} · ${message.status === 'sending' ? 'sending now' : esc(message.when)}${mail.live && message.goesOut ? '' : ` · <span data-goes="${message.goesOut ? 'yes' : 'no'}">${message.goesOut ? 'will really be sent' : mail.live ? 'approved in test mode: recorded, not sent' : 'test only, not sent'}</span>`}</small></span>
        ${message.status === 'scheduled' ? `<span>${mail.canSendNow && (message.goesOut || !mail.live) ? `<button type="button" class="link-btn" data-action="mail-send-now" data-id="${esc(message.id)}" ${mail.busy ? 'disabled' : ''}>${mail.live ? 'Send now' : 'Run now'}</button>` : ''}<button type="button" class="link-btn" data-action="mail-cancel" data-id="${esc(message.id)}" ${mail.busy ? 'disabled' : ''}>Cancel</button></span>` : ''}
      </li>`).join('')}</ul>` : ''}
    ${mail.gone.length ? `<h3>Recently gone</h3>
      <ul class="mail-list" data-region="mail-gone">${mail.gone.map((message) => `<li><span><strong>${esc(message.name)}</strong><small class="muted">${esc(message.subject)} · ${esc(message.when)} · <span data-gone="${message.real ? 'sent' : 'test'}">${message.real ? 'sent' : 'recorded as a test, not sent'}</span></small></span></li>`).join('')}</ul>` : ''}
    ${mail.trouble.length ? `<h3>Did not go</h3>
      <ul class="mail-list" data-region="mail-trouble">${mail.trouble.map((message) => `<li><span><strong>${esc(message.name)}</strong><small class="muted">${esc(message.error || 'Not sent')}</small></span></li>`).join('')}</ul>` : ''}
    ${mail.admin ? `<h3>Rules for every email</h3>
      <label class="field"><span>Business postal address (required by law, added under every email)</span><input data-mail-setting="postalAddress" data-field="mailPostalAddress" value="${esc(value('postalAddress'))}" placeholder="Street, city, state, postcode"></label>
      <label class="field"><span>Opt-out line</span><input data-mail-setting="optOutLine" data-field="mailOptOutLine" value="${esc(value('optOutLine'))}"></label>
      <label class="field"><span>Scanner link (optional: an https address; {website} in it becomes the lead's site)</span><input type="url" data-mail-setting="scannerUrl" data-field="mailScannerUrl" value="${esc(value('scannerUrl') || '')}" placeholder="https://scanner.example/?url={website}"></label>
      <div class="mail-admin">
        <button type="button" class="btn ghost sm" data-action="mail-save-settings" ${mail.busy ? 'disabled' : ''}>Save rules</button>
        <button type="button" class="btn ghost sm ${settings.paused ? '' : 'danger'}" data-action="mail-pause-all" data-paused="${settings.paused ? 'false' : 'true'}" ${mail.busy ? 'disabled' : ''}>${settings.paused ? 'Resume all sending' : 'Pause all sending'}</button>
      </div>` : ''}
  </section>`;
}

const dueDate = (day) => {
  const [year, month, date] = String(day).split('-').map(Number);
  return new Date(year, month - 1, date).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
};

/** The reasons an empty Queue is empty, so nobody thinks leads have gone missing. */
function whyEmpty(why) {
  if (!why) return '';
  const lines = [
    why.later ? `${number(why.later)} of your leads ${why.later === 1 ? 'is' : 'are'} in a campaign but not due yet. The next one is due ${esc(dueDate(why.nextDue))}.` : '',
    why.waiting ? `${plural(why.waiting, 'email')} you approved ${why.waiting === 1 ? 'is' : 'are'} waiting to send (see Waiting to go below).` : '',
    why.others ? `${plural(why.others, 'touch', 'touches')} due today ${why.others === 1 ? 'belongs' : 'belong'} to other people.` : '',
  ].filter(Boolean);
  return lines.length ? `<ul class="queue-why" data-queue-why>${lines.map((line) => `<li>${line}</li>`).join('')}</ul>` : '';
}

/**
 * "Review batch" for one batch campaign: each due email with its first two lines (the full text one click away), a
 * tick box, and the reason when it cannot be approved. Clicking the lead opens the usual single view to edit it.
 */
function batchPanel(batch) {
  const row = (item) => `<li class="batch-row${item.problems.length ? ' blocked' : ''}" data-batch-row="${esc(item.key)}">
      <input type="checkbox" data-batch-tick="${esc(item.key)}" ${item.ticked ? 'checked' : ''} ${item.problems.length || batch.busy ? 'disabled' : ''} aria-label="Approve the email to ${esc(item.name)}">
      <div class="batch-body">
        <p class="batch-who"><button type="button" class="link-btn" data-action="queue-pick" data-key="${esc(item.key)}">${esc(item.name)}</button>${item.company ? ` <span class="muted">· ${esc(item.company)}</span>` : ''} <span class="muted small">${esc(item.to || 'no email address')}</span></p>
        <details><summary><strong>${esc(item.subject || '(no subject)')}</strong> <span class="muted">${esc(item.preview.join(' / '))}</span></summary><pre class="batch-full">${esc(item.body)}</pre></details>
        ${item.problems.length ? `<ul class="mail-problems" data-batch-problems>${item.problems.map((problem) => `<li>${esc(problem)}</li>`).join('')}</ul>` : ''}
      </div>
    </li>`;
  const results = batch.results ? `<ul class="batch-results" role="status" data-batch-results>${batch.results.map((result) => `<li class="${result.approved ? 'ok' : 'refused'}"><strong>${esc(result.name)}</strong>: ${esc(result.approved ? result.text : `not approved. ${result.text}`)}</li>`).join('')}</ul>` : '';
  return `<section class="panel glass batch-panel" data-region="batch-panel" data-campaign="${esc(batch.campaignId)}">
    <h2>Review batch: ${esc(batch.name)}</h2>
    ${results}
    ${batch.rows.length ? `<p class="secondary">Read each email, untick any you do not want to send, then approve the rest together. To change one, click the lead and edit it on its own.</p>
    <ol class="batch-list">${batch.rows.map(row).join('')}</ol>
    <div class="batch-actions">
      <button type="button" class="btn primary" data-action="batch-approve" data-id="${esc(batch.campaignId)}" ${batch.ticked && !batch.busy ? '' : 'disabled'}>${icon('check', 16)}Approve ${plural(batch.ticked, 'email')}</button>
      <span class="muted small">From ${esc(batch.mailbox)}, at its next free times, weekdays 8am to 1pm Eastern.</span>
    </div>` : '<p class="muted">No more emails from this campaign are due for you today.</p>'}
  </section>`;
}

export function renderQueue(view, { tags, now }) {
  const { queue, current, done, cap } = view;
  const win = view.lastWin ? `<div class="queue-win glass" role="status">
      <span>${icon('bolt', 16)}<strong>${esc(view.lastWin.name)}</strong> is interested. Move them into the Pipeline?</span>
      <span><button type="button" class="btn primary sm" data-action="queue-create-deal">Create deal</button><button type="button" class="btn ghost sm" data-action="queue-dismiss-win">Not now</button></span>
    </div>` : '';
  const progress = `<div class="queue-progress" data-queue-progress>
      <span><strong>${number(done)}</strong> of ${number(cap)} touches done today</span>
      <span class="funnel-bar"><i style="width:${Math.min(100, Math.round((done / cap) * 100))}%"></i></span>
      <span class="muted">${plural(queue.length, 'touch', 'touches')} waiting</span>
    </div>${view.held ? `<p class="queue-held muted" data-queue-held>${plural(view.held, 'lead')} due today ${view.held === 1 ? 'is' : 'are'} on hold until ${view.held === 1 ? 'its reply is' : 'their replies are'} sorted. <button type="button" class="btn ghost sm" data-action="lead-tab" data-id="replies">Open Replies</button></p>` : ''}`;
  if (!current) {
    const empty = !view.anyCampaign
      ? emptyState('outreach', 'Nothing to work yet.', 'Create a campaign and release a wave of leads to fill your queue.', '<button type="button" class="btn primary" data-action="lead-tab" data-id="campaigns">Go to Campaigns</button>')
      : !view.anyActive
        ? emptyState('pause', 'No campaign is running.', 'Start or resume a campaign to see its leads here.', '<button type="button" class="btn primary" data-action="lead-tab" data-id="campaigns">Go to Campaigns</button>')
        : emptyState('check', 'You are done for today.', 'Nothing else is due. Release another wave from Campaigns if you have time for more.', whyEmpty(view.why));
    return `${win}${progress}${(view.batches || []).map(batchPanel).join('')}${empty}${sendingPanel(view.mail)}`;
  }
  const { contact, campaign, step, stepIndex } = current;
  const outcomes = dispositionsFor(step.channel);
  return `${win}${progress}${(view.batches || []).map(batchPanel).join('')}
    <div class="queue-layout" data-queue-key="${esc(current.key)}">
      ${leadSide(current, tags, now)}
      <section class="queue-step glass">
        <p class="eyebrow">${esc(campaign.name)} · Step ${stepIndex + 1} of ${campaign.steps.length}${current.overdueDays > 0 ? ` · ${plural(current.overdueDays, 'day')} overdue` : ''}</p>
        <h2>${icon(CHANNEL_ICON[step.channel], 18)}${CHANNEL_LABELS[step.channel]} ${esc(contact.name.replace(/\s*\(office\)$/i, ''))}</h2>
        ${step.instructions ? `<p class="queue-instructions">${esc(step.instructions)}</p>` : ''}
        ${step.channel !== 'email' ? '' : sendsFromNexus(current, view.mail)
    ? `<label class="field"><span>Subject${stepIndex > 0 ? ' (leave blank to reply in the same conversation)' : ''}</span><input data-queue-subject="${esc(current.key)}" data-field="queueSubject" value="${esc(current.subject)}"></label>`
    : current.subject ? `<p class="queue-subject"><span class="muted">Subject</span> ${esc(current.subject)}</p>` : ''}
        <label class="field"><span>${step.channel === 'call' ? 'Call script' : 'Message'}</span><textarea rows="8" data-queue-message="${esc(current.key)}" data-field="queueMessage">${esc(current.message)}</textarea></label>
        ${findingsPanel(current)}
        <div class="queue-reach">${reachButton(current, view.mail)}</div>
        <label class="field"><span>Note for the Chronicle</span><input data-queue-note="${esc(current.key)}" data-field="queueNote" value="${esc(current.note)}" placeholder="Optional: what happened"></label>
        <h3>${sendsFromNexus(current, view.mail) ? 'Or log what happened yourself' : 'What happened?'}</h3>
        <div class="queue-outcomes">
          ${outcomes.map((item, index) => `<button type="button" class="btn ${item.next === 'advance' ? 'primary' : 'ghost'}" data-action="queue-log" data-disposition="${item.id}" data-outcome="${item.next}" title="Alt+${index + 1}">${esc(DISPOSITION_LABELS[item.id])}</button>`).join('')}
        </div>
        <p class="muted small queue-keys">Keyboard: <kbd>Alt</kbd> + <kbd>1</kbd>–<kbd>${outcomes.length}</kbd> picks an outcome, in the order shown.</p>
        <div class="queue-later">
          <button type="button" class="link-btn" data-action="queue-snooze" data-days="1">Skip until tomorrow</button>
          <button type="button" class="link-btn" data-action="queue-snooze" data-days="7">Skip a week</button>
          <button type="button" class="link-btn danger" data-action="queue-dnc">Do not contact</button>
        </div>
      </section>
    </div>
    ${queue.length > 1 ? `<section class="panel glass queue-next">
      <h2>Up next</h2>
      <ul>${queue.filter((item) => `${item.campaign.id}|${item.contact.id}` !== current.key).slice(0, 12).map((item) => `<li>
        <button type="button" data-action="queue-pick" data-key="${esc(`${item.campaign.id}|${item.contact.id}`)}">
          ${icon(CHANNEL_ICON[item.step.channel], 14)}<strong>${esc(item.contact.name)}</strong>
          <span class="muted">${esc(item.campaign.name)} · step ${item.stepIndex + 1}${item.overdueDays > 0 ? ` · ${plural(item.overdueDays, 'day')} overdue` : ''}</span>
        </button></li>`).join('')}</ul>
    </section>` : ''}
    ${sendingPanel(view.mail)}`;
}
