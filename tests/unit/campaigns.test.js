import { describe, expect, it } from 'vitest';
import {
  addDays, campaignStats, canEnrol, dayKey, daysToFinish, dispositionsFor, doNotContactPatch, dueQueue, enrolment,
  fillMessage, logTouch, nextWave, snoozePatch, touchesToday,
} from '../../js/campaigns.js';
import { leadRows } from '../../js/leads-local.js';

const now = new Date(2026, 10, 16, 10, 0, 0);
const campaign = {
  id: 'camp', name: 'Texas dentists', status: 'active', audience: { filter: { tagsAll: ['tx'] } },
  steps: [{ dayOffset: 0, channel: 'email' }, { dayOffset: 3, channel: 'call' }, { dayOffset: 7, channel: 'linkedin' }],
};
const lead = (id, extra = {}) => ({ id, name: `Lead ${id}`, tags: ['tx'], ...extra });
const enrolled = (id, entry = {}, extra = {}) => lead(id, { outreach: { camp: { step: 0, state: 'active', nextDueAt: '2026-11-16', enrolledAt: now.toISOString(), ...entry } }, ...extra });

describe('campaign dates and messages', () => {
  it('works in local calendar days across month ends', () => {
    expect(dayKey(now)).toBe('2026-11-16');
    expect(addDays('2026-11-28', 4)).toBe('2026-12-02');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(enrolment({ steps: [{ dayOffset: 2, channel: 'email' }] }, now, 3)).toEqual({ step: 0, state: 'active', nextDueAt: '2026-11-18', enrolledAt: now.toISOString(), wave: 3 });
  });

  it('fills a message from the lead, with sensible words when a detail is missing', () => {
    const contact = { name: 'Asha Rao', company: 'Acme Dental', title: 'Owner', fields: { City: 'Austin' } };
    expect(fillMessage('Hi {firstName} at {company} in {field:City}, {title}. {myName}', { contact, myName: 'Puja' })).toBe('Hi Asha at Acme Dental in Austin, Owner. Puja');
    expect(fillMessage('Hi {firstName}, about {company}. {unknown} {field:Nope}', { contact: { name: '12 Oaks Dental (office)' } })).toBe('Hi there, about your company. {unknown}');
    expect(fillMessage('See {website}', { contact, company: { name: 'Acme', website: 'acme.example' } })).toBe('See acme.example');
  });

  it('offers the outcomes that fit each channel', () => {
    expect(dispositionsFor('call').map((item) => item.id)).toEqual(['no_answer', 'voicemail', 'connected', 'interested', 'meeting', 'not_interested', 'bad_data']);
    expect(dispositionsFor('email').map((item) => item.id)).toEqual(['sent', 'replied', 'interested', 'meeting', 'not_interested', 'bad_data']);
  });
});

describe('moving a lead through a campaign', () => {
  it('logs a touch, moves to the next step after the gap between steps, and finishes after the last', () => {
    let contact = enrolled('a', {}, { companyId: 'co1' });
    const first = logTouch({ contact, campaign, disposition: 'sent', now, userId: 'usr_1', message: 'Hi Asha' });
    expect(first.activity).toMatchObject({
      type: 'email', status: 'done', contactId: 'a', companyId: 'co1', title: 'Texas dentists: Email (step 1)', description: 'Hi Asha',
      outcome: 'Sent', disposition: 'sent', campaignId: 'camp', stepIndex: 0, byUserId: 'usr_1', date: now.toISOString(),
    });
    expect(first.patch).toEqual({ leadStatus: 'working', outreach: { camp: { step: 1, state: 'active', nextDueAt: '2026-11-19', enrolledAt: now.toISOString() } } });

    contact = { ...contact, ...first.patch };
    const second = logTouch({ contact, campaign, disposition: 'no_answer', now: new Date(2026, 10, 21, 9), note: 'Rang out' });
    expect(second.activity).toMatchObject({ type: 'call', stepIndex: 1, description: 'Rang out' });
    expect(second.patch.outreach.camp).toMatchObject({ step: 2, nextDueAt: '2026-11-25' });
    expect(second.patch.leadStatus).toBeUndefined();

    contact = { ...contact, ...second.patch };
    const last = logTouch({ contact, campaign, disposition: 'sent', now: new Date(2026, 10, 25, 9) });
    expect(last.patch.outreach.camp).toMatchObject({ step: 3, state: 'finished', nextDueAt: null });
    expect(() => logTouch({ contact: lead('x'), campaign, disposition: 'sent', now })).toThrow();
  });

  it('stops the sequence on a reply or a no, and sets the lead status', () => {
    const interested = logTouch({ contact: enrolled('a'), campaign, disposition: 'interested', now });
    expect(interested.patch).toMatchObject({ leadStatus: 'interested', outreach: { camp: { step: 0, state: 'stopped', nextDueAt: null, stoppedReason: 'interested' } } });
    expect(logTouch({ contact: enrolled('b'), campaign, disposition: 'bad_data', now }).patch.leadStatus).toBe('bad_data');
  });

  it('snoozes without logging, and stops everything on do-not-contact', () => {
    expect(snoozePatch(enrolled('a'), 'camp', now, 3).outreach.camp.nextDueAt).toBe('2026-11-19');
    expect(snoozePatch(lead('a'), 'camp', now)).toBeNull();
    const contact = lead('a', { outreach: { camp: { step: 1, state: 'active', nextDueAt: '2026-11-16' }, old: { step: 3, state: 'finished', nextDueAt: null } } });
    expect(doNotContactPatch(contact)).toEqual({
      doNotContact: true,
      outreach: { camp: { step: 1, state: 'stopped', nextDueAt: null, stoppedReason: 'do_not_contact' }, old: { step: 3, state: 'finished', nextDueAt: null } },
    });
    expect(canEnrol(lead('a'), campaign)).toBe(true);
    expect(canEnrol(lead('a', { doNotContact: true }), campaign)).toBe(false);
    expect(canEnrol(enrolled('a'), campaign)).toBe(false);
  });
});

describe('the daily queue', () => {
  const contacts = [
    enrolled('due', {}, { ownerId: 'usr_1', score: 5 }),
    enrolled('overdue', { nextDueAt: '2026-11-13', step: 1 }, { ownerId: 'usr_1' }),
    enrolled('later', { nextDueAt: '2026-11-17' }, { ownerId: 'usr_1' }),
    enrolled('theirs', {}, { ownerId: 'usr_2' }),
    enrolled('unowned', {}, { score: 9 }),
    enrolled('blocked', {}, { ownerId: 'usr_1', doNotContact: true }),
    enrolled('stopped', { state: 'stopped', nextDueAt: null }, { ownerId: 'usr_1' }),
    lead('plain'),
  ];

  it('lists what is due for one person, oldest first, and skips paused campaigns and do-not-contact', () => {
    const mine = dueQueue(contacts, [campaign], { userId: 'usr_1', today: '2026-11-16' });
    expect(mine.map((item) => [item.contact.id, item.stepIndex, item.step.channel, item.overdueDays])).toEqual([
      ['overdue', 1, 'call', 3], ['unowned', 0, 'email', 0], ['due', 0, 'email', 0],
    ]);
    expect(dueQueue(contacts, [campaign], { today: '2026-11-16' }).map((item) => item.contact.id)).toEqual(['overdue', 'unowned', 'due', 'theirs']);
    expect(dueQueue(contacts, [{ ...campaign, status: 'paused' }], { today: '2026-11-16' })).toEqual([]);
  });

  it('counts the touches a person has logged today', () => {
    const activities = [
      { campaignId: 'camp', status: 'done', byUserId: 'usr_1', date: new Date(2026, 10, 16, 8).toISOString() },
      { campaignId: 'camp', status: 'done', byUserId: 'usr_2', date: new Date(2026, 10, 16, 9).toISOString() },
      { campaignId: 'camp', status: 'done', byUserId: 'usr_1', date: new Date(2026, 10, 15, 9).toISOString() },
      { status: 'done', byUserId: 'usr_1', date: new Date(2026, 10, 16, 9).toISOString() },
    ];
    expect(touchesToday(activities, { userId: 'usr_1', today: '2026-11-16' })).toBe(1);
    expect(touchesToday(activities, { today: '2026-11-16' })).toBe(2);
  });
});

describe('waves and results', () => {
  it('picks the best leads in the audience that are not enrolled, closed out or do-not-contact', () => {
    const rows = leadRows([
      lead('low', { score: 1 }), lead('high', { score: 9 }), lead('mid', { score: 5, ownerId: 'usr_2' }),
      lead('other-state', { tags: ['ga'], score: 99 }), lead('dnc', { doNotContact: true, score: 50 }),
      lead('said-no', { leadStatus: 'not_interested', score: 50 }), enrolled('already', {}, { score: 50 }),
    ], []);
    expect(nextWave(rows, campaign, { size: 2 })).toEqual(['high', 'mid']);
    expect(nextWave(rows, campaign, { size: 10 })).toEqual(['high', 'mid', 'low']);
    expect(nextWave(rows, campaign, { size: 10, owners: ['usr_2'] })).toEqual(['mid']);
    expect(nextWave(rows, { ...campaign, audience: { filter: {} } }, { size: 1 })).toEqual(['other-state']);
  });

  it('summarises where leads are, how each step performs and who did what', () => {
    const contacts = [
      enrolled('a'), enrolled('b', { step: 1, nextDueAt: '2026-11-20' }), enrolled('c', { step: 3, state: 'finished', nextDueAt: null }),
      enrolled('d', { state: 'stopped', stoppedReason: 'interested', nextDueAt: null }), enrolled('e', { step: 1, state: 'stopped', stoppedReason: 'not_interested', nextDueAt: null }),
      lead('f'),
    ];
    const touch = (stepIndex, disposition, byUserId, day = 16) => ({ campaignId: 'camp', status: 'done', stepIndex, disposition, byUserId, date: new Date(2026, 10, day, 9).toISOString() });
    const activities = [touch(0, 'sent', 'usr_1'), touch(0, 'sent', 'usr_1', 15), touch(0, 'interested', 'usr_2'), touch(1, 'not_interested', 'usr_1'), { campaignId: 'other', status: 'done', stepIndex: 0 }];
    const stats = campaignStats(campaign, contacts, activities, { today: '2026-11-16' });
    expect(stats).toMatchObject({
      enrolled: 5, active: 2, finished: 1, stopped: 2, dueToday: 1, touched: 4, touches: 4, interested: 1, notInterested: 1, positive: 1, responseRate: 25, remainingTouches: 5,
    });
    expect(stats.steps.map((step) => [step.channel, step.touches, step.positive, step.waiting])).toEqual([['email', 3, 1, 1], ['call', 1, 0, 1], ['linkedin', 0, 0, 0]]);
    expect(stats.people).toEqual({ usr_1: { touches: 3, positive: 0, today: 2 }, usr_2: { touches: 1, positive: 1, today: 1 } });
    expect(daysToFinish(480, 250)).toBe(2);
    expect(daysToFinish(10, 0)).toBeNull();
  });
});
