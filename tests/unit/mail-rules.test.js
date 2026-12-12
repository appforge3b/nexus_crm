import { describe, expect, it } from 'vitest';
import { capFor, fromZoned, nextSlot, zoned } from '../../server/mail/schedule.js';
import { cleanMailSettings, isSuppressed, lintEmail, withFooter } from '../../server/mail/lint.js';
import { buildMime, classifyIncoming } from '../../server/mail/gmail.js';

const TZ = 'America/New_York';
const mailbox = { dailyCap: 40, rampStart: '2026-12-01' };
const settings = { postalAddress: '1 Main St, Austin, TX 78701', optOutLine: 'Reply "no thanks" and I will not write again.' };
const slotAt = (date) => { const z = zoned(date, TZ); return `${z.day} ${String(Math.floor(z.minutes / 60)).padStart(2, '0')}:${String(z.minutes % 60).padStart(2, '0')}`; };

describe('when an approved email goes out', () => {
  it('converts between an instant and New York clock time, in winter and summer', () => {
    expect(fromZoned('2026-12-10', 8 * 60, TZ).toISOString()).toBe('2026-12-10T13:00:00.000Z');
    expect(fromZoned('2026-07-10', 8 * 60, TZ).toISOString()).toBe('2026-07-10T12:00:00.000Z');
    expect(zoned(new Date('2026-12-10T13:30:00Z'), TZ)).toMatchObject({ day: '2026-12-10', weekday: 4, minutes: 510 });
  });

  it('starts a new mailbox at 10 a day and grows by 10 a week up to its cap', () => {
    expect(capFor(mailbox, '2026-12-01')).toBe(10);
    expect(capFor(mailbox, '2026-12-08')).toBe(20);
    expect(capFor(mailbox, '2026-12-22')).toBe(40);
    expect(capFor(mailbox, '2027-06-01')).toBe(40);
    expect(capFor({ dailyCap: 25, rampStart: '2026-01-01' }, '2026-12-10')).toBe(25);
    expect(capFor({ dailyCap: 500, rampStart: '2026-01-01' }, '2026-12-10')).toBe(40);
  });

  it('sends inside the morning window, soon after approval when the window is open', () => {
    const slot = nextSlot({ now: new Date('2026-12-10T14:00:00Z'), mailbox, random: () => 0 });
    expect(slotAt(slot)).toBe('2026-12-10 09:02');
  });

  it('waits for the next working morning when approved in the afternoon or at the weekend', () => {
    expect(slotAt(nextSlot({ now: new Date('2026-12-10T20:00:00Z'), mailbox, random: () => 0 }))).toBe('2026-12-11 08:00');
    expect(slotAt(nextSlot({ now: new Date('2026-12-11T20:00:00Z'), mailbox, random: () => 0 }))).toBe('2026-12-14 08:00');
    expect(slotAt(nextSlot({ now: new Date('2026-12-12T15:00:00Z'), mailbox, random: () => 0 }))).toBe('2026-12-14 08:00');
  });

  it('spreads emails across the window and never exceeds the cap for the day', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const taken = [];
    for (let n = 0; n < 45; n += 1) taken.push(nextSlot({ now, mailbox, taken, random: () => 0.5 }).toISOString());
    const perDay = {};
    for (const time of taken) perDay[zoned(new Date(time), TZ).day] = (perDay[zoned(new Date(time), TZ).day] || 0) + 1;
    expect(perDay).toEqual({ '2026-12-10': 20, '2026-12-11': 20, '2026-12-14': 5 });
    const first = taken.filter((time) => zoned(new Date(time), TZ).day === '2026-12-10').map((time) => zoned(new Date(time), TZ).minutes);
    expect(Math.min(...first)).toBeGreaterThanOrEqual(8 * 60);
    expect(Math.max(...first)).toBeLessThan(13 * 60);
    expect(new Set(taken).size).toBe(45);
    for (let n = 1; n < 20; n += 1) expect(first[n] - first[n - 1]).toBeGreaterThanOrEqual(11);
  });
});

describe('what an email must pass before it can be approved', () => {
  const good = { subject: 'A question about your website', body: 'Hi Asha,\n\nI looked at https://example.org and had one idea.\n\nPuja', to: 'asha@example.org', settings };

  it('passes a plain email with one link', () => {
    expect(lintEmail(good)).toEqual([]);
  });

  it('names each problem in plain words', () => {
    const problems = lintEmail({
      subject: '', to: 'not-an-email', settings: {},
      body: 'Hi {firstName}, we make you fully compliant, guaranteed. See https://a.example and www.b.example <b>now</b>',
    });
    expect(problems).toEqual(expect.arrayContaining([
      'The lead has no valid email address.', 'Add a subject line.', 'Fill in or remove: {firstName}.',
      'Remove the word “compliant”. We never promise that.', 'Remove the word “guaranteed”. We never promise that.',
      'Use plain text only, with no HTML.', 'Use one link at most (this has 2).',
      'An admin must add the business postal address in the sending settings first.',
    ]));
    expect(lintEmail({ ...good, body: 'This is lawsuit proof and certified.' })).toHaveLength(2);
    expect(lintEmail({ ...good, body: 'We help with accessibility compliance.' })).toEqual([]);
  });

  it('adds the opt-out line and postal address under every email', () => {
    expect(withFooter('Hi\n', settings)).toBe('Hi\n\n--\nReply "no thanks" and I will not write again.\n1 Main St, Austin, TX 78701');
    expect(cleanMailSettings({ postalAddress: ' x ', paused: 'yes' })).toMatchObject({ postalAddress: 'x', paused: false });
  });

  it('knows the never-contact list by address and by domain', () => {
    expect(isSuppressed('A@Example.org', ['example.org'])).toBe(true);
    expect(isSuppressed('a@example.org', ['b@example.org'])).toBe(false);
  });
});

describe('talking to Gmail', () => {
  it('builds a plain-text email, and threads a follow-up under the first', () => {
    const mime = buildMime({ from: 'puja@out.example', fromName: 'Puja N', to: 'asha@example.org', subject: 'Café – a question', body: 'Hi\nthere', messageId: '<eml_1@out.example>', inReplyTo: '<eml_0@out.example>' });
    expect(mime).toContain('From: Puja N <puja@out.example>\r\nTo: asha@example.org\r\nSubject: =?UTF-8?B?');
    expect(mime).toContain('In-Reply-To: <eml_0@out.example>\r\nReferences: <eml_0@out.example>');
    expect(mime).toContain('Content-Type: text/plain; charset=UTF-8');
    expect(atob(mime.split('\r\n\r\n')[1].replace(/\r\n/g, ''))).toBe('Hi\r\nthere');
    expect(buildMime({ from: 'a@b.c', to: 'x@y.z\r\nBcc: evil@z.z', subject: 's', body: 'b', messageId: '<1@b.c>' })).not.toMatch(/\r\nBcc:/);
  });

  it('tells a reply from a bounce and from an out-of-office note', () => {
    expect(classifyIncoming({ headers: { from: 'Asha <asha@example.org>' }, labels: ['INBOX'] })).toBe('reply');
    expect(classifyIncoming({ headers: { from: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>' }, labels: ['INBOX'] })).toBe('bounce');
    expect(classifyIncoming({ headers: { from: 'asha@example.org', 'auto-submitted': 'auto-replied' }, labels: ['INBOX'] })).toBe('auto');
    expect(classifyIncoming({ headers: { from: 'me@out.example' }, labels: ['SENT'] })).toBe('ours');
    // An email the mailbox sent to its own plus-address comes back to its inbox: ours, not a reply.
    expect(classifyIncoming({ headers: { from: 'Rep <me@out.example>' }, labels: ['SENT', 'INBOX'] }, 'me@out.example')).toBe('ours');
    expect(classifyIncoming({ headers: { from: 'ME@out.example' }, labels: ['INBOX'] }, 'me@out.example')).toBe('ours');
    expect(classifyIncoming({ headers: { from: 'Asha <asha@example.org>' }, labels: ['INBOX'] }, 'me@out.example')).toBe('reply');
  });
});
