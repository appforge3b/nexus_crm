import { matchesLead } from './lead-filter.js';

/**
 * Outreach campaigns: a sequence of touches (email, call, LinkedIn) that each enrolled lead moves through.
 * A lead's place in a campaign lives on the contact as `outreach[campaignId] = { step, state, nextDueAt, enrolledAt }`;
 * every touch is an ordinary Chronicle activity tagged with the campaign and step. Everything here is pure.
 */

export const CHANNELS = ['email', 'call', 'linkedin'];
export const CHANNEL_LABELS = { email: 'Email', call: 'Call', linkedin: 'LinkedIn' };
export const CAMPAIGN_STATUS_LABELS = { draft: 'Draft', active: 'Active', paused: 'Paused', done: 'Finished' };
export const DEFAULT_DAILY_CAP = 50;

/**
 * How a campaign's emails are approved. "single" (the default) is one at a time in the Queue; "batch" lets a person
 * review up to BATCH_LIMIT due emails in a list and approve the ticked ones together. Each email is still shown first.
 */
export const APPROVAL_MODES = ['single', 'batch'];
export const APPROVAL_LABELS = { single: 'One at a time', batch: 'In batches' };
export const BATCH_LIMIT = 20;
export const approvalModeOf = (campaign) => (campaign?.approvalMode === 'batch' ? 'batch' : 'single');

/**
 * What can happen on a touch. `next` is what the lead does afterwards: move to the next step, or stop the sequence
 * (optionally changing the lead's status). `channels` limits where the outcome makes sense.
 */
export const DISPOSITIONS = [
  { id: 'sent', label: 'Sent', next: 'advance', channels: ['email', 'linkedin'] },
  { id: 'no_answer', label: 'No answer', next: 'advance', channels: ['call'] },
  { id: 'voicemail', label: 'Left voicemail', next: 'advance', channels: ['call'] },
  { id: 'connected', label: 'Spoke, follow up', next: 'advance', channels: ['call'] },
  { id: 'replied', label: 'Replied', next: 'stop', leadStatus: 'replied', channels: ['email', 'linkedin'] },
  { id: 'interested', label: 'Interested', next: 'stop', leadStatus: 'interested' },
  { id: 'meeting', label: 'Meeting booked', next: 'stop', leadStatus: 'meeting' },
  { id: 'not_interested', label: 'Not interested', next: 'stop', leadStatus: 'not_interested' },
  { id: 'bad_data', label: 'Wrong person or bad details', next: 'stop', leadStatus: 'bad_data' },
];
export const DISPOSITION_LABELS = Object.fromEntries(DISPOSITIONS.map((item) => [item.id, item.label]));
const POSITIVE = ['replied', 'interested', 'meeting'];

export const dispositionsFor = (channel) => DISPOSITIONS.filter((item) => !item.channels || item.channels.includes(channel));

export function defaultSteps() {
  return [
    { dayOffset: 0, channel: 'email', subject: 'Quick question about {company}', body: 'Hi {firstName},\n\nI had a look at {company} and had an idea I think is worth two minutes of your time.\n\nWould you be open to a short call this week?\n\n{myName}', instructions: '' },
    { dayOffset: 3, channel: 'call', subject: '', body: 'Hi {firstName}, this is {myName}. I sent you a note a few days ago about {company}. Do you have two minutes?', instructions: 'If there is no answer, leave a short voicemail and mention the email.' },
    { dayOffset: 7, channel: 'linkedin', subject: '', body: 'Hi {firstName}, I reached out by email about {company}. Happy to share the idea here if that is easier.', instructions: 'Send a connection request with this note.' },
  ];
}

export function newCampaign(name = 'New campaign') {
  return { name, goal: '', status: 'draft', audience: { filter: {} }, steps: defaultSteps(), dailyCap: DEFAULT_DAILY_CAP, waveSize: 50 };
}

/** Local calendar day as YYYY-MM-DD. */
export function dayKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function addDays(day, days) {
  const [year, month, date] = day.split('-').map(Number);
  return dayKey(new Date(year, month - 1, date + days));
}

function daysBetween(from, to) {
  const utc = (day) => {
    const [year, month, date] = day.split('-').map(Number);
    return Date.UTC(year, month - 1, date);
  };
  return Math.round((utc(to) - utc(from)) / 86_400_000);
}

/**
 * Steps store how many days after joining they fall (0 = the day a lead joins). People count days from one, so the
 * editor shows Day 1 for the joining day and saves the number back the way it is stored.
 */
export const displayDay = (dayOffset) => Math.max(0, Math.round(Number(dayOffset)) || 0) + 1;
export const storedDay = (shown) => Math.min(365, Math.max(0, (Math.round(Number(shown)) || 1) - 1));

/** The outreach entry a lead starts a campaign with. */
export function enrolment(campaign, now, wave = 1) {
  return { step: 0, state: 'active', nextDueAt: addDays(dayKey(now), campaign.steps[0]?.dayOffset || 0), enrolledAt: now.toISOString(), wave };
}

export const canEnrol = (contact, campaign) => !contact.doNotContact && !contact.outreach?.[campaign.id];

/** Fills a step's message for one lead. Unknown or empty fields are left out rather than shown as {braces}. */
export function fillMessage(text, { contact, company = null, myName = '' } = {}) {
  const name = String(contact?.name ?? '').replace(/\s*\(office\)\s*$/i, '').trim();
  const isOffice = /\(office\)\s*$/i.test(String(contact?.name ?? ''));
  const values = {
    firstName: isOffice ? 'there' : name.split(/\s+/)[0] || 'there',
    name: name || 'there',
    company: company?.name || contact?.company || 'your company',
    title: contact?.title || '',
    website: company?.website || '',
    myName,
  };
  return String(text ?? '')
    .replace(/\{field:([^}]+)\}/g, (_, key) => String(contact?.fields?.[key.trim()] ?? ''))
    .replace(/\{(\w+)\}/g, (match, key) => (key in values ? values[key] : match))
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

/**
 * The result of logging a touch: the new activity and the change to the contact.
 * Moving on schedules the next step by the gap between the two steps, counted from today.
 */
export function logTouch({ contact, campaign, disposition, now, userId = null, note = '', message = '' }) {
  const entry = contact.outreach?.[campaign.id];
  const outcome = DISPOSITIONS.find((item) => item.id === disposition);
  if (!entry || !outcome) throw new Error('This lead is not at a step that can be logged');
  const step = campaign.steps[entry.step];
  const today = dayKey(now);
  const nextIndex = entry.step + 1;
  let next;
  if (outcome.next === 'stop') next = { ...entry, state: 'stopped', nextDueAt: null, stoppedReason: disposition };
  else if (nextIndex >= campaign.steps.length) next = { ...entry, step: nextIndex, state: 'finished', nextDueAt: null };
  else next = { ...entry, step: nextIndex, nextDueAt: addDays(today, Math.max(1, campaign.steps[nextIndex].dayOffset - step.dayOffset)) };

  const patch = { outreach: { ...contact.outreach, [campaign.id]: next } };
  if (outcome.leadStatus) patch.leadStatus = outcome.leadStatus;
  else if (!contact.leadStatus || contact.leadStatus === 'new') patch.leadStatus = 'working';

  const activity = {
    type: step.channel,
    status: 'done',
    contactId: contact.id,
    dealId: null,
    companyId: contact.companyId ?? null,
    title: `${campaign.name}: ${CHANNEL_LABELS[step.channel]} (step ${entry.step + 1})`,
    description: note || message,
    date: now.toISOString(),
    duration: null,
    outcome: outcome.label,
    disposition,
    campaignId: campaign.id,
    stepIndex: entry.step,
    byUserId: userId,
  };
  return { patch, activity };
}

/** Pushes a lead's next touch back without logging anything. */
export function snoozePatch(contact, campaignId, now, days = 1) {
  const entry = contact.outreach?.[campaignId];
  if (!entry) return null;
  return { outreach: { ...contact.outreach, [campaignId]: { ...entry, nextDueAt: addDays(dayKey(now), days) } } };
}

/** Marks a lead do-not-contact and stops every campaign it is in. */
export function doNotContactPatch(contact) {
  const outreach = Object.fromEntries(Object.entries(contact.outreach || {}).map(([id, entry]) => [
    id, entry.state === 'active' || entry.state === 'paused' ? { ...entry, state: 'stopped', nextDueAt: null, stoppedReason: 'do_not_contact' } : entry,
  ]));
  return { doNotContact: true, outreach };
}

/**
 * Touches that are due today or overdue, oldest first, for one person (or for everyone when `userId` is null).
 * Only active campaigns count, and do-not-contact leads never appear.
 */
export function dueQueue(contacts, campaigns, { userId = null, today }) {
  const active = new Map(campaigns.filter((campaign) => campaign.status === 'active').map((campaign) => [campaign.id, campaign]));
  if (!active.size) return [];
  const items = [];
  for (const contact of contacts) {
    if (!contact.outreach || contact.doNotContact) continue;
    if (userId && contact.ownerId && contact.ownerId !== userId) continue;
    for (const [campaignId, entry] of Object.entries(contact.outreach)) {
      const campaign = active.get(campaignId);
      if (!campaign || entry.state !== 'active' || !entry.nextDueAt || entry.nextDueAt > today) continue;
      const step = campaign.steps[entry.step];
      if (!step) continue;
      items.push({ contact, campaign, step, stepIndex: entry.step, dueAt: entry.nextDueAt, overdueDays: daysBetween(entry.nextDueAt, today) });
    }
  }
  return items.sort((a, b) => a.dueAt.localeCompare(b.dueAt) || (b.contact.score || 0) - (a.contact.score || 0) || a.contact.name.localeCompare(b.contact.name));
}

/** How many campaign touches a person has logged today. */
export function touchesToday(activities, { userId = null, today }) {
  return activities.filter((activity) => activity.campaignId && activity.status === 'done'
    && (!userId || activity.byUserId === userId) && dayKey(new Date(activity.date)) === today).length;
}

/**
 * The next leads to enrol: people in the campaign's audience who are not in it yet, not do-not-contact,
 * and not already closed out, best score first. `owners` limits it to those people's leads (null means anyone's).
 */
export function nextWave(leads, campaign, { size, owners = null, userId = null }) {
  const wanted = owners ? new Set(owners) : null;
  return leads
    .filter((lead) => !lead.doNotContact && !lead.outreach?.[campaign.id]
      && !['not_interested', 'bad_data'].includes(lead.leadStatus)
      && (!wanted || wanted.has(lead.ownerId))
      && matchesLead(lead, campaign.audience?.filter || {}, { userId }))
    .sort((a, b) => (b.score || 0) - (a.score || 0) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .slice(0, size)
    .map((lead) => lead.id);
}

/** Results for one campaign: where its leads are, how each step is doing, and who has done what. */
export function campaignStats(campaign, contacts, activities, { today } = {}) {
  const stats = {
    enrolled: 0, active: 0, finished: 0, stopped: 0, dueToday: 0, touched: 0, touches: 0,
    replied: 0, interested: 0, meeting: 0, notInterested: 0, badData: 0, remainingTouches: 0,
    steps: campaign.steps.map((step, index) => ({ index, channel: step.channel, touches: 0, positive: 0, waiting: 0 })),
    people: {},
  };
  for (const contact of contacts) {
    const entry = contact.outreach?.[campaign.id];
    if (!entry) continue;
    stats.enrolled += 1;
    if (entry.state === 'active' || entry.state === 'paused') {
      stats.active += 1;
      stats.remainingTouches += Math.max(0, campaign.steps.length - entry.step);
      if (stats.steps[entry.step]) stats.steps[entry.step].waiting += 1;
      if (today && entry.state === 'active' && entry.nextDueAt && entry.nextDueAt <= today && !contact.doNotContact) stats.dueToday += 1;
    } else if (entry.state === 'finished') stats.finished += 1;
    else stats.stopped += 1;
    if (entry.step > 0 || entry.state === 'stopped' || entry.state === 'finished') stats.touched += 1;
    if (entry.stoppedReason === 'replied') stats.replied += 1;
    else if (entry.stoppedReason === 'interested') stats.interested += 1;
    else if (entry.stoppedReason === 'meeting') stats.meeting += 1;
    else if (entry.stoppedReason === 'not_interested') stats.notInterested += 1;
    else if (entry.stoppedReason === 'bad_data') stats.badData += 1;
  }
  for (const activity of activities) {
    if (activity.campaignId !== campaign.id || activity.status !== 'done') continue;
    stats.touches += 1;
    const step = stats.steps[activity.stepIndex];
    const positive = POSITIVE.includes(activity.disposition);
    if (step) {
      step.touches += 1;
      if (positive) step.positive += 1;
    }
    const key = activity.byUserId || 'unknown';
    const person = stats.people[key] || (stats.people[key] = { touches: 0, positive: 0, today: 0 });
    person.touches += 1;
    if (positive) person.positive += 1;
    if (today && dayKey(new Date(activity.date)) === today) person.today += 1;
  }
  stats.positive = stats.replied + stats.interested + stats.meeting;
  stats.responseRate = stats.touched ? Math.round((stats.positive / stats.touched) * 100) : 0;
  return stats;
}

/** Working days needed to finish the touches still owed, at `perDay` touches a day in total. */
export function daysToFinish(remainingTouches, perDay) {
  return perDay > 0 ? Math.ceil(remainingTouches / perDay) : null;
}
