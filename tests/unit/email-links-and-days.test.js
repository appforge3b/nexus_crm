import { describe, expect, it } from 'vitest';
import { gmailComposeLink, mailtoLink } from '../../js/messaging.js';
import { displayDay, enrolment, storedDay } from '../../js/campaigns.js';

describe('links that open the person\'s own email', () => {
  it('keeps the address readable in a mailto link, @ and + included', () => {
    expect(mailtoLink('jo+leads@acme.example', 'Hi there', 'Line one\nLine two'))
      .toBe('mailto:jo+leads@acme.example?subject=Hi%20there&body=Line%20one%0ALine%20two');
  });

  it('builds a Gmail compose link, in the person\'s connected Google account when there is one', () => {
    const link = new URL(gmailComposeLink('jo+leads@acme.example', 'A question & an idea', 'Hi Jo,\nTwo lines.', 'puja@out.example'));
    expect(link.origin + link.pathname).toBe('https://mail.google.com/mail/');
    expect(Object.fromEntries(link.searchParams)).toEqual({
      view: 'cm', fs: '1', to: 'jo+leads@acme.example', su: 'A question & an idea', body: 'Hi Jo,\nTwo lines.', authuser: 'puja@out.example',
    });
    expect(gmailComposeLink('jo@acme.example')).toBe('https://mail.google.com/mail/?view=cm&fs=1&to=jo%40acme.example');
    expect(gmailComposeLink('jo@acme.example', 'two words')).not.toContain('+');
    expect(gmailComposeLink('')).toBe('');
  });
});

describe('campaign days counted from one', () => {
  it('shows the stored day plus one and saves it back unchanged', () => {
    for (const stored of [0, 1, 3, 7, 365]) expect(storedDay(displayDay(stored))).toBe(stored);
    expect(displayDay(0)).toBe(1);
    expect(displayDay(undefined)).toBe(1);
    // Day 1 is the lowest a person can type; anything below it means the day the lead joins.
    expect(storedDay('0')).toBe(0);
    expect(storedDay('-4')).toBe(0);
    expect(storedDay('')).toBe(0);
    expect(storedDay('999')).toBe(365);
  });

  it('leaves behaviour as it was: a step shown as Day 1 is due the day a lead joins', () => {
    const now = new Date(2026, 11, 12, 10);
    expect(enrolment({ steps: [{ dayOffset: storedDay(1) }] }, now).nextDueAt).toBe('2026-12-12');
    expect(enrolment({ steps: [{ dayOffset: storedDay(2) }] }, now).nextDueAt).toBe('2026-12-13');
  });
});
