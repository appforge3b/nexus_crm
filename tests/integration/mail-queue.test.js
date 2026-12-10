import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootCloud } from '../../js/boot.js';
import { ApiError } from '../../js/api.js';
import { fakeServer, settle } from '../helpers/fake-server.js';
import { click, setValue } from '../helpers/mount.js';

const me = {
  user: { id: 'usr_puja', email: 'puja@snilld.test', name: 'Puja Rao', picture: null },
  superAdmin: false,
  tenant: { id: 'tnt_next', name: 'nextwebsite.co', slug: 'next', role: 'owner' },
  memberships: [{ tenantId: 'tnt_next', name: 'nextwebsite.co', slug: 'next', role: 'owner' }],
};
const steps = [
  { dayOffset: 0, channel: 'email', subject: 'A question about {company}', body: 'Hi {firstName}, one idea for {company}.', instructions: '' },
  { dayOffset: 3, channel: 'call', subject: '', body: 'Call', instructions: '' },
];
const entry = { step: 0, state: 'active', nextDueAt: '2026-10-21', enrolledAt: '2026-10-20T09:00:00.000Z', wave: 1 };
const lead = (id, name, extra = {}) => ({ id, name, email: `${id}@acme.example`, phone: '', company: 'Acme Care', companyId: null, tags: [], status: 'prospect', leadStatus: 'new', ownerId: 'usr_puja', outreach: { camp1: entry }, ...extra });
const text = (selector) => document.querySelector(selector)?.textContent.replace(/\s+/g, ' ').trim() ?? '';

describe('approving campaign emails in the Queue', () => {
  let booted;
  let server;
  let mailState;

  async function boot({ mailbox = true, ready = true } = {}) {
    server = fakeServer({ me });
    server.seed('campaigns', { id: 'camp1', name: '504 wave 1', status: 'active', steps, dailyCap: 50, waveSize: 50, audience: { filter: {} } });
    server.seed('contacts', lead('asha', 'Asha Rao'));
    server.seed('contacts', lead('ravi', 'Ravi Shah', { ownerId: null }));
    mailState = {
      ready, live: false, settings: { postalAddress: '1 Main St', optOutLine: 'Reply no thanks.', paused: false }, messages: [],
      mailboxes: mailbox ? [{ id: 'mbx1', userId: 'usr_puja', email: 'puja@out.example', status: 'active', pauseReason: '', dailyCap: 40, mine: true, capToday: 20, usedToday: 3 }] : [],
    };
    server.routes = {
      'GET /api/members': () => ({ members: [{ userId: 'usr_puja', email: 'puja@snilld.test', name: 'Puja Rao', role: 'owner' }], invitations: [] }),
      'GET /api/mail': () => mailState,
      'POST /api/mail/messages': (body) => {
        if (/compliant/.test(body.body)) {
          const error = new ApiError(422, 'needs_changes', 'This email cannot be approved yet.');
          error.problems = ['Remove the word “compliant”. We never promise that.'];
          throw error;
        }
        const message = { id: 'eml1', contactId: body.contactId, campaignId: body.campaignId, stepIndex: 0, subject: body.subject, status: 'scheduled', approvedBy: 'usr_puja', scheduledFor: '2026-10-21T13:14:00.000Z', error: '' };
        mailState = { ...mailState, messages: [message] };
        return { message, mailbox: 'puja@out.example' };
      },
      'POST /api/mail/messages/eml1/cancel': () => {
        mailState = { ...mailState, messages: [{ ...mailState.messages[0], status: 'cancelled', error: 'Cancelled by a person' }] };
        return { message: mailState.messages[0] };
      },
      'PATCH /api/mail/settings': (body) => {
        mailState = { ...mailState, settings: { ...mailState.settings, ...body } };
        return { settings: mailState.settings };
      },
    };
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.clear();
    window.location.hash = '#/outreach?tab=queue';
    booted = await bootCloud({
      root: document.getElementById('app'), storage: localStorage, clock: { now: () => new Date(2026, 9, 21, 9) }, api: server.api,
      location: { pathname: '/', search: '', hash: '#/outreach?tab=queue' }, history: { replaceState: vi.fn() }, navigate: vi.fn(), reload: vi.fn(),
    });
    await settle();
    await settle();
  }

  afterEach(() => {
    booted?.sync?.stop();
    booted = null;
  });

  it('lets the owner edit, approve and schedule, then takes the lead out of the queue until it is sent', async () => {
    await boot();
    expect(text('.queue-step h2')).toContain('Asha Rao');
    expect(document.querySelector('[data-queue-subject]').value).toBe('A question about Acme Care');
    expect(text('.mail-how')).toContain('puja@out.example');
    expect(text('.mail-how')).toContain('3 of 20 used today');
    expect(text('.mail-how')).toContain('Test mode is on');

    setValue(document.querySelector('[data-queue-subject]'), 'Your website and Section 504');
    click('[data-action="mail-approve"]');
    await settle();
    const sent = server.calls.find((call) => call.method === 'POST' && call.path === '/api/mail/messages').body;
    expect(sent).toEqual({ contactId: 'asha', campaignId: 'camp1', subject: 'Your website and Section 504', body: 'Hi Asha, one idea for Acme Care.' });
    expect(text('.queue-step h2')).toContain('Ravi Shah');
    expect(text('[data-region="mail-waiting"]')).toContain('Asha Rao');
    expect(text('[data-region="mail-waiting"]')).toContain('Your website and Section 504');
    expect(text('[data-region="mail-waiting"]')).toMatch(/Oct 21, 9:14 AM Eastern/);
    // Nothing is logged as sent until the server has actually sent it.
    expect(booted.store.read('activities')).toHaveLength(0);
    expect(booted.store.peek('contacts', 'asha').outreach.camp1.step).toBe(0);

    click('[data-action="mail-cancel"]');
    await settle();
    expect(document.querySelector('[data-region="mail-waiting"]')).toBeNull();
    expect(document.querySelectorAll('.queue-next li, .queue-step').length).toBeGreaterThan(1);
  });

  it('shows what must change when the server refuses the text', async () => {
    await boot();
    setValue(document.querySelector('[data-queue-message]'), 'We make you compliant.');
    click('[data-action="mail-approve"]');
    await settle();
    expect(text('.mail-problems')).toBe('Remove the word “compliant”. We never promise that.');
    expect(text('.queue-step h2')).toContain('Asha Rao');
    expect(document.querySelector('[data-queue-message]').value).toBe('We make you compliant.');
  });

  it('only offers approval to the lead’s owner', async () => {
    await boot();
    click('[data-action="queue-pick"]');
    expect(text('.queue-step h2')).toContain('Ravi Shah');
    expect(document.querySelector('[data-action="mail-approve"]')).toBeNull();
    expect(text('.queue-reach')).toContain('Assign this lead to yourself first');
  });

  it('falls back to the person’s own email program without a connected mailbox', async () => {
    await boot({ mailbox: false });
    expect(document.querySelector('[data-action="mail-approve"]')).toBeNull();
    expect(document.querySelector('a[data-reach="email"]').getAttribute('href')).toMatch(/^mailto:/);
    expect(text('[data-region="mail-panel"]')).toContain('Connect your outreach mailbox');
    expect(document.querySelector('[data-action="mail-connect"]')).not.toBeNull();
  });

  it('lets an admin set the postal address and pause all sending', async () => {
    await boot();
    setValue(document.querySelector('[data-mail-setting="postalAddress"]'), '9 New Rd, Austin, TX');
    click('[data-action="mail-save-settings"]');
    await settle();
    expect(mailState.settings.postalAddress).toBe('9 New Rd, Austin, TX');
    click('[data-action="mail-pause-all"]');
    await settle();
    expect(mailState.settings.paused).toBe(true);
    expect(text('[data-region="mail-panel"]')).toContain('Sending is paused for the whole workspace');
    expect(text('[data-action="mail-pause-all"]')).toBe('Resume all sending');
  });
});
