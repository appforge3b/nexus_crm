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

  async function boot({ mailbox = true, ready = true, seed = null, settings = {}, live = false, role = 'owner', environment = null, messages = [], approvalMode = null, sendTo = null, held = [] } = {}) {
    const who = { ...me, tenant: { ...me.tenant, role }, memberships: [{ ...me.memberships[0], role }], ...(environment ? { environment } : {}), ...(sendTo ? { stagingSendTo: sendTo } : {}) };
    server = fakeServer({ me: who });
    server.seed('campaigns', { id: 'camp1', name: '504 wave 1', status: 'active', steps, dailyCap: 50, waveSize: 50, audience: { filter: {} }, ...(approvalMode ? { approvalMode } : {}) });
    if (seed) seed(server);
    else {
      server.seed('contacts', lead('asha', 'Asha Rao'));
      server.seed('contacts', lead('ravi', 'Ravi Shah', { ownerId: null }));
    }
    mailState = {
      ...(sendTo ? { sendTo } : {}), ready, live, settings: { postalAddress: '1 Main St', optOutLine: 'Reply no thanks.', paused: false, scannerUrl: '', ...settings }, messages, held,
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
      'POST /api/mail/messages/eml1/send-now': () => {
        mailState = { ...mailState, messages: [{ ...mailState.messages[0], scheduledFor: '2026-10-21T13:01:00.000Z' }] };
        return { message: mailState.messages[0], live: mailState.live };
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
    expect(sent).toEqual({ contactId: 'asha', campaignId: 'camp1', subject: 'Your website and Section 504', body: 'Hi Asha, one idea for Acme Care.', findings: [] });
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

  it('offers the person\'s mail app and Gmail with a readable address, and warns on staging that those are real', async () => {
    await boot({ environment: 'staging' });
    const links = [...document.querySelectorAll('.queue-reach a[data-reach="email"]')];
    expect(links.map((link) => link.textContent.trim())).toEqual(['Open in my mail app', 'Open in Gmail']);
    expect(links[0].getAttribute('href')).toMatch(/^mailto:asha@acme\.example\?subject=/);
    const gmail = new URL(links[1].getAttribute('href'));
    expect(gmail.searchParams.get('to')).toBe('asha@acme.example');
    expect(gmail.searchParams.get('authuser')).toBe('puja@out.example');
    expect(links[1].getAttribute('target')).toBe('_blank');
    expect(links[1].getAttribute('rel')).toContain('noopener');
    expect(text('[data-own-email-warning]')).toBe('Opening your own email sends a real message. Staging does not stop that.');
  });

  describe('on staging with an allow-list', () => {
    // Asha is on the allowed domain; Ravi is not.
    const seed = (fake) => {
      fake.seed('contacts', lead('asha', 'Asha Rao', { email: 'asha+lead0001@getnext.website' }));
      fake.seed('contacts', lead('ravi', 'Ravi Shah', { email: 'ravi@real-dentist.example' }));
    };
    const base = { seed, environment: 'staging', sendTo: ['getnext.website'] };
    const message = (id, contactId, to, status, goesOut, extra = {}) => ({
      id, contactId, campaignId: 'camp1', stepIndex: 0, to, subject: 'Hello', status, approvedBy: 'usr_puja', scheduledFor: '2026-10-21T13:14:00.000Z', error: '', goesOut, ...extra,
    });

    it('says in the banner and the sending panel that only the listed addresses really get email', async () => {
      await boot(base);
      expect(document.getElementById('env-banner').textContent).toBe('Staging: test data. Email is only really sent to getnext.website addresses.');
      expect(text('[data-region="mail-panel"] .mail-banner')).toBe('Staging: approved emails to getnext.website addresses are really sent at their scheduled time. All others are recorded, not sent.');
      expect(text('.queue-step h2')).toContain('Asha Rao');
      expect(text('.mail-how')).toContain('On staging this one is really sent: the address is on the test list.');
      click('[data-action="queue-pick"]');
      expect(text('.mail-how')).toContain('On staging only emails to getnext.website addresses are really sent; this one will be recorded, not sent.');
    });

    it('tells a real send from a recorded test, waiting and gone, and keeps Run now for the approver', async () => {
      await boot({ ...base, role: 'member', messages: [
        message('eml1', 'asha', 'asha+lead0001@getnext.website', 'scheduled', true),
        message('eml2', 'ravi', 'ravi@real-dentist.example', 'scheduled', false),
        message('eml3', 'asha', 'asha+lead0001@getnext.website', 'sent', true, { sentAt: '2026-10-20T13:00:00.000Z', stepIndex: 1 }),
        message('eml4', 'ravi', 'ravi@real-dentist.example', 'dry_run', false, { sentAt: '2026-10-20T13:05:00.000Z', stepIndex: 1 }),
      ] });
      expect([...document.querySelectorAll('[data-region="mail-waiting"] [data-goes]')].map((item) => item.textContent)).toEqual(['will really be sent', 'test only, not sent']);
      expect(text('[data-region="mail-waiting"] [data-action="mail-send-now"]')).toBe('Run now');
      expect([...document.querySelectorAll('[data-region="mail-gone"] li')].map((item) => item.textContent.replace(/\s+/g, ' ').trim())).toEqual([
        'Ravi ShahHello · Tue, Oct 20, 9:05 AM Eastern · recorded as a test, not sent',
        'Asha RaoHello · Tue, Oct 20, 9:00 AM Eastern · sent',
      ]);
    });

    it('warns when the lead\'s address reaches the same Google account that sends to it', async () => {
      await boot({ ...base, seed(fake) { fake.seed('contacts', lead('self', 'Puja Test', { email: 'puja+lead0009@out.example' })); } });
      expect(text('[data-same-inbox]')).toContain('This lead\'s address reaches the same Google account that sends to it (puja@out.example).');
      expect(text('[data-same-inbox]')).toContain('send from a mailbox different from the inbox that receives the test leads');
      booted?.sync?.stop();
      await boot(base);
      expect(document.querySelector('[data-same-inbox]')).toBeNull();
    });

    it('treats a lead at a plus-address of the Gmail test inbox as really sent, with no same-account warning', async () => {
      await boot({ ...base, sendTo: ['getnext.website', 'test.nexus2027@gmail.com'], seed(fake) { fake.seed('contacts', lead('g1', 'Gmail Test', { email: 'test.nexus2027+0001@gmail.com' })); } });
      expect(text('.mail-how')).toContain('On staging this one is really sent: the address is on the test list.');
      expect(document.querySelector('[data-same-inbox]')).toBeNull();
      expect(document.getElementById('env-banner').textContent).toBe('Staging: test data. Email is only really sent to getnext.website addresses and test.nexus2027@gmail.com (with its plus-addresses).');
    });

    it('says how many of a batch will really be sent', async () => {
      await boot({ ...base, approvalMode: 'batch' });
      click('[data-action="batch-approve"]');
      expect(text('[role="alertdialog"]')).toContain('On staging only emails to getnext.website addresses are really sent: 1 of these will be, the rest are recorded, not sent.');
    });
  });

  it('shows no staging warning in production', async () => {
    await boot();
    expect(document.querySelector('[data-own-email-warning]')).toBeNull();
  });

  const waiting = [{ id: 'eml1', contactId: 'asha', campaignId: 'camp1', stepIndex: 0, subject: 'Hello', status: 'scheduled', approvedBy: 'usr_puja', scheduledFor: '2026-10-26T13:14:00.000Z', error: '' }];

  it('runs a waiting email now in test mode, with no confirmation', async () => {
    await boot({ messages: waiting, role: 'member' });
    expect(text('[data-region="mail-waiting"] [data-action="mail-send-now"]')).toBe('Run now');
    click('[data-action="mail-send-now"]');
    await settle();
    expect(server.calls.some((call) => call.method === 'POST' && call.path === '/api/mail/messages/eml1/send-now')).toBe(true);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(text('.toast')).toContain('within about five minutes');
  });

  it('when live, offers Send now to admins only, behind a confirmation', async () => {
    const live = waiting.map((message) => ({ ...message, goesOut: true }));
    await boot({ messages: live, live: true, role: 'member' });
    expect(document.querySelector('[data-action="mail-send-now"]')).toBeNull();
    booted?.sync?.stop();
    await boot({ messages: live, live: true, role: 'admin' });
    expect(text('[data-action="mail-send-now"]')).toBe('Send now');
    click('[data-action="mail-send-now"]');
    expect(text('[role="alertdialog"]')).toContain('Send this email to Asha Rao now, outside the usual sending hours?');
    expect(server.calls.some((call) => call.path === '/api/mail/messages/eml1/send-now')).toBe(false);
    click(document.querySelector('[role="alertdialog"] [data-action="confirm-yes"]'));
    await settle();
    expect(server.calls.some((call) => call.method === 'POST' && call.path === '/api/mail/messages/eml1/send-now')).toBe(true);
    expect(text('.toast')).toContain('It will go within about five minutes.');
  });

  it('when live, marks an email approved in test mode as recorded, not sent, and offers no Send now for it', async () => {
    await boot({ messages: waiting.map((message) => ({ ...message, goesOut: false })), live: true, role: 'admin' });
    expect(text('[data-region="mail-waiting"] [data-goes="no"]')).toBe('approved in test mode: recorded, not sent');
    expect(document.querySelector('[data-action="mail-send-now"]')).toBeNull();
    expect(document.querySelector('[data-region="mail-waiting"] [data-action="mail-cancel"]')).not.toBeNull();
  });

  it('leaves out a lead whose reply nobody has sorted, and says so with a way to the Replies tab', async () => {
    await boot({ held: [{ contactId: 'asha', reason: 'reply_waiting' }], seed: (fake) => fake.seed('contacts', lead('asha', 'Asha Rao')) });
    expect(text('.empty-state strong')).toBe('You are done for today.');
    expect(text('[data-queue-held]')).toBe('1 lead due today is on hold until its reply is sorted. Open Replies');
    expect(document.querySelector('[data-queue-held] [data-action="lead-tab"]').dataset.id).toBe('replies');
  });

  it('says why the Queue is empty: leads not due yet, emails waiting to send, and work that belongs to others', async () => {
    const later = { ...entry, nextDueAt: '2026-10-23' };
    await boot({
      messages: [{ ...waiting[0], contactId: 'asha' }],
      seed(fake) {
        fake.seed('contacts', lead('asha', 'Asha Rao'));
        fake.seed('contacts', lead('neel', 'Neel Iyer', { outreach: { camp1: later } }));
        fake.seed('contacts', lead('mira', 'Mira Das', { outreach: { camp1: { ...later, nextDueAt: '2026-10-22' } } }));
        fake.seed('contacts', lead('omar', 'Omar Ali', { ownerId: 'usr_other' }));
      },
    });
    expect(text('.empty-state strong')).toBe('You are done for today.');
    expect([...document.querySelectorAll('[data-queue-why] li')].map((item) => item.textContent)).toEqual([
      '2 of your leads are in a campaign but not due yet. The next one is due Thu, Oct 22.',
      '1 email you approved is waiting to send (see Waiting to go below).',
      '1 touch due today belongs to other people.',
    ]);
  });

  it('links to the Help guides from the menu, in a new tab', async () => {
    await boot();
    const link = document.querySelector('[data-sidebar] [data-help-link]');
    expect(link.getAttribute('href')).toBe('/help/');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.textContent.trim()).toBe('Help');
    expect(link.querySelector('svg')).not.toBeNull();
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

  it('lets the mailbox owner write a signature, says what is wrong first, and notes it on the approval card', async () => {
    await boot();
    server.routes['PATCH /api/mail/mailboxes/mbx1'] = (body) => {
      mailState = { ...mailState, mailboxes: [{ ...mailState.mailboxes[0], signature: body.signature.trim() }] };
      return { mailbox: mailState.mailboxes[0] };
    };
    expect(text('.mail-how')).toContain('The opt-out line and postal address are added underneath.');
    expect(text('[data-action="mail-signature"]')).toBe('Add signature');
    click('[data-action="mail-signature"]');
    setValue(document.querySelector('[data-mail-signature]'), 'Puja Rao\n<b>Growth</b>');
    click('[data-action="mail-signature-save"]');
    await settle();
    expect(text('[data-signature-for="mbx1"] .mail-problems')).toContain('Use plain text only, with no HTML.');
    expect(mailState.mailboxes[0].signature).toBeUndefined();

    setValue(document.querySelector('[data-mail-signature]'), 'Puja Rao\nGrowth Lead, Snilld AI');
    click('[data-action="mail-signature-save"]');
    await settle();
    await settle();
    expect(mailState.mailboxes[0].signature).toBe('Puja Rao\nGrowth Lead, Snilld AI');
    expect(document.querySelector('[data-mail-signature]')).toBeNull();
    expect(text('[data-action="mail-signature"]')).toBe('Signature');
    expect(text('.mail-how')).toContain('Its signature, the opt-out line and the postal address are added underneath.');

    // Opening it again shows the saved text; Cancel closes it without saving.
    click('[data-action="mail-signature"]');
    expect(document.querySelector('[data-mail-signature]').value).toBe('Puja Rao\nGrowth Lead, Snilld AI');
    click('[data-action="mail-signature-cancel"]');
    expect(document.querySelector('[data-mail-signature]')).toBeNull();
  });

  describe('what we saw on their site', () => {
    const UNLABELLED = 'I noticed 4 fields in the forms on your site have no label, so someone using a screen reader cannot tell what to type in them.';
    const LANG = 'I noticed your pages do not say which language they are written in, so a screen reader may read them aloud with the wrong pronunciation.';
    const twoStep = [{ ...steps[0], body: 'Hi {firstName},\n\nOne idea for {company}.\n\nPuja' }, steps[1]];
    const seed = (server) => {
      server.seed('campaigns', { id: 'camp1', name: '504 wave 1', status: 'active', steps: twoStep, dailyCap: 50, waveSize: 50, audience: { filter: {} } });
      server.seed('companies', { id: 'co1', name: 'Acme Care', website: 'acme-care.example' });
      server.seed('contacts', lead('asha', 'Asha Rao', { companyId: 'co1', fields: { 'Site signals': '4 unlabelled inputs; missing html lang; slow <b>homepage</b>' } }));
      server.seed('contacts', lead('ben', 'Ben Ode', { fields: { Website: 'https://ben.example', 'Site signals': '' } }));
      server.seed('contacts', lead('cara', 'Cara Lim', { fields: { 'Site signals': 'missing html lang' } }));
      server.seed('contacts', lead('dev', 'Dev Rao', { companyId: 'co1', fields: { 'Site signals': 'missing html lang' }, outreach: { camp1: { ...entry, step: 1 } } }));
    };
    const pick = (id) => click(`[data-action="queue-pick"][data-key="camp1|${id}"]`);
    const message = () => document.querySelector('[data-queue-message]').value;
    const tick = (on = true) => {
      const box = document.querySelector('[data-finding-check]');
      box.checked = on;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const add = (kind) => document.querySelector(`[data-finding="${kind}"] [data-action="finding-add"]`);

    it('lists each finding with links, and keeps Add disabled until the rep has checked the site', async () => {
      await boot({ seed, settings: { scannerUrl: 'https://scan.example/?u={website}' } });
      expect(text('.queue-step h2')).toContain('Asha Rao');
      expect(text('[data-region="findings"] h3')).toBe('What we saw on their site');
      expect([...document.querySelectorAll('[data-finding] p')].map((el) => el.textContent)).toEqual([UNLABELLED, LANG]);
      expect(text('[data-region="findings"]')).not.toContain('homepage');
      const site = document.querySelector('[data-finding-site]');
      expect(site.getAttribute('href')).toBe('https://acme-care.example/');
      expect(site.getAttribute('target')).toBe('_blank');
      expect(site.getAttribute('rel')).toContain('noopener');
      expect(document.querySelector('[data-finding-scanner]').getAttribute('href')).toBe('https://scan.example/?u=acme-care.example');
      expect(text('[data-region="findings"]')).toContain('may be out of date');
      expect(add('unlabelled_inputs').disabled).toBe(true);
      add('unlabelled_inputs').disabled = false; // even if forced, nothing is added before the tick
      click(add('unlabelled_inputs'));
      expect(message()).toBe('Hi Asha,\n\nOne idea for Acme Care.\n\nPuja');
      tick();
      expect(add('unlabelled_inputs').disabled).toBe(false);
    });

    it('adds a finding after the greeting once, removes exactly it, and sends the kinds still in the email', async () => {
      await boot({ seed });
      tick();
      click(add('unlabelled_inputs'));
      expect(message()).toBe(`Hi Asha,\n\n${UNLABELLED}\n\nOne idea for Acme Care.\n\nPuja`);
      expect(add('unlabelled_inputs')).toBeNull();
      expect(text('[data-finding="unlabelled_inputs"]')).toContain('Added');
      click(add('missing_lang'));
      expect(message()).toBe(`Hi Asha,\n\n${UNLABELLED}\n\n${LANG}\n\nOne idea for Acme Care.\n\nPuja`);
      click('[data-finding="unlabelled_inputs"] [data-action="finding-remove"]');
      expect(message()).toBe(`Hi Asha,\n\n${LANG}\n\nOne idea for Acme Care.\n\nPuja`);
      expect(add('unlabelled_inputs').disabled).toBe(false);

      // Once the rep edits the sentence it is theirs: no Remove, and it is not recorded as the finding.
      const edited = message().replace('wrong pronunciation', 'wrong accent');
      setValue(document.querySelector('[data-queue-message]'), edited);
      click('[data-finding="missing_lang"] [data-action="finding-remove"]');
      expect(message()).toBe(edited);
      expect(document.querySelector('[data-finding="missing_lang"] [data-action="finding-remove"]')).toBeNull();
      expect(text('[data-finding="missing_lang"]')).toContain('Added');
      click(add('unlabelled_inputs'));
      click('[data-action="mail-approve"]');
      await settle();
      const sent = server.calls.find((call) => call.method === 'POST' && call.path === '/api/mail/messages').body;
      expect(sent.findings).toEqual(['unlabelled_inputs']);
      expect(sent.body).toContain(UNLABELLED);
    });

    it('clears the tick when the next lead opens', async () => {
      await boot({ seed });
      tick();
      expect(document.querySelector('[data-finding-check]').checked).toBe(true);
      pick('cara');
      expect(text('.queue-step h2')).toContain('Cara Lim');
      expect(document.querySelector('[data-finding-check]')).toBeNull(); // Cara has no website, so no panel
      pick('asha');
      expect(document.querySelector('[data-finding-check]').checked).toBe(false);
      expect(add('missing_lang').disabled).toBe(true);
      tick();
      click('[data-action="queue-snooze"]');
      expect(text('.queue-step h2')).not.toContain('Asha Rao');
    });

    it('says when nothing was noted, and shows no panel without a website or on a call step', async () => {
      await boot({ seed });
      pick('ben');
      expect(text('[data-region="findings"]')).toContain('Nothing noted for this site');
      expect(document.querySelector('[data-finding-site]').getAttribute('href')).toBe('https://ben.example/');
      expect(document.querySelector('[data-finding-check]')).toBeNull();
      pick('cara');
      expect(document.querySelector('[data-region="findings"]')).toBeNull();
      pick('dev');
      expect(text('.queue-step h2')).toContain('Call');
      expect(document.querySelector('[data-region="findings"]')).toBeNull();
    });

    it('lets an admin set the scanner link', async () => {
      await boot({ seed });
      setValue(document.querySelector('[data-mail-setting="scannerUrl"]'), 'https://scan.example/?u={website}');
      click('[data-action="mail-save-settings"]');
      await settle();
      expect(mailState.settings.scannerUrl).toBe('https://scan.example/?u={website}');
      expect(document.querySelector('[data-finding-scanner]').getAttribute('href')).toBe('https://scan.example/?u=acme-care.example');
    });
  });

  describe('approving a batch', () => {
    const seed = (fake) => {
      fake.seed('contacts', lead('asha', 'Asha Rao'));
      fake.seed('contacts', lead('kiran', 'Kiran Das'));
      fake.seed('contacts', lead('ravi', 'Ravi Shah', { ownerId: null }));
      fake.seed('contacts', lead('mira', 'Mira Iyer', { email: '' }));
    };
    const rows = () => [...document.querySelectorAll('[data-batch-row]')].map((row) => ({
      name: row.querySelector('[data-action="queue-pick"]').textContent,
      ticked: row.querySelector('[data-batch-tick]').checked,
      disabled: row.querySelector('[data-batch-tick]').disabled,
      problems: [...row.querySelectorAll('[data-batch-problems] li')].map((item) => item.textContent),
    }));

    it('leaves campaigns that approve one at a time exactly as they were', async () => {
      await boot({ seed });
      expect(document.querySelector('[data-region="batch-panel"]')).toBeNull();
      expect(text('.queue-step h2')).toContain('Asha Rao');
    });

    it('lists each due email with a tick, and blocks the ones that cannot go, saying why', async () => {
      await boot({ seed, approvalMode: 'batch' });
      expect(text('[data-region="batch-panel"] h2')).toBe('Review batch: 504 wave 1');
      expect(rows()).toEqual([
        { name: 'Asha Rao', ticked: true, disabled: false, problems: [] },
        { name: 'Kiran Das', ticked: true, disabled: false, problems: [] },
        { name: 'Mira Iyer', ticked: false, disabled: true, problems: ['The lead has no valid email address.'] },
        { name: 'Ravi Shah', ticked: false, disabled: true, problems: ['Only the person who owns a lead can approve its emails. Assign this lead to yourself first.'] },
      ]);
      const first = document.querySelector('[data-batch-row]');
      expect(first.querySelector('summary').textContent).toContain('A question about Acme Care');
      expect(first.querySelector('summary').textContent).toContain('Hi Asha, one idea for Acme Care.');
      expect(first.querySelector('.batch-full').textContent).toBe('Hi Asha, one idea for Acme Care.');
      expect(text('[data-action="batch-approve"]')).toBe('Approve 2 emails');

      const tick = document.querySelector('[data-batch-tick="camp1|kiran"]');
      tick.checked = false;
      tick.dispatchEvent(new Event('change', { bubbles: true }));
      expect(text('[data-action="batch-approve"]')).toBe('Approve 1 email');
    });

    it('asks once, approves the ticked emails together and shows what happened to each', async () => {
      await boot({ seed, approvalMode: 'batch' });
      let sent = null;
      server.routes['POST /api/mail/messages/batch'] = (body) => {
        sent = body;
        const message = { id: 'eml1', contactId: 'asha', campaignId: 'camp1', stepIndex: 0, subject: 'A question about Acme Care', status: 'scheduled', approvedBy: 'usr_puja', scheduledFor: '2026-10-21T13:14:00.000Z', error: '' };
        mailState = { ...mailState, messages: [message] };
        return { approved: 1, results: [
          { contactId: 'asha', campaignId: 'camp1', status: 'approved', message, mailbox: 'puja@out.example' },
          { contactId: 'kiran', campaignId: 'camp1', status: 'refused', code: 'no_room', message: 'No room today: the mailbox has reached its daily limit. It stays in your Queue.' },
        ] };
      };
      click('[data-action="batch-approve"]');
      expect(sent).toBeNull();
      const dialog = text('[role="alertdialog"]');
      expect(dialog).toContain('Approve 2 emails in “504 wave 1” to go from puja@out.example');
      expect(dialog).toContain('Test mode is on');
      click(document.querySelector('[role="alertdialog"] [data-action="confirm-yes"]'));
      await settle();
      expect(sent.items.map((item) => [item.contactId, item.subject, item.body, item.findings])).toEqual([
        ['asha', 'A question about Acme Care', 'Hi Asha, one idea for Acme Care.', []],
        ['kiran', 'A question about Acme Care', 'Hi Kiran, one idea for Acme Care.', []],
      ]);
      expect([...document.querySelectorAll('[data-batch-results] li')].map((item) => item.textContent)).toEqual([
        'Asha Rao: Goes Wed, Oct 21, 9:14 AM Eastern',
        'Kiran Das: not approved. No room today: the mailbox has reached its daily limit. It stays in your Queue.',
      ]);
      // Asha is approved and waiting, so she leaves the list; Kiran stays for another day.
      expect(rows().map((row) => row.name)).toEqual(['Kiran Das', 'Mira Iyer', 'Ravi Shah']);
      expect(text('[data-region="mail-waiting"]')).toContain('Asha Rao');
    });

    it('opens a lead in the usual single view, where it can be edited and approved alone', async () => {
      await boot({ seed, approvalMode: 'batch' });
      click('[data-batch-row="camp1|kiran"] [data-action="queue-pick"]');
      expect(text('.queue-step h2')).toContain('Kiran Das');
      expect(document.querySelector('[data-action="mail-approve"]')).not.toBeNull();
      setValue(document.querySelector('[data-queue-message]'), 'Hi Kiran, a shorter note.');
      // Typing does not redraw the page; the next redraw shows the edited text in the batch list too.
      click('[data-batch-row="camp1|kiran"] [data-action="queue-pick"]');
      expect(document.querySelector('[data-batch-row="camp1|kiran"] .batch-full').textContent).toBe('Hi Kiran, a shorter note.');
    });

    it('blocks a row whose message uses an extra field the lead does not have', async () => {
      await boot({
        approvalMode: 'batch',
        seed(fake) {
          const withCity = [{ ...steps[0], body: 'Hi {firstName}, a note about {company} in {field:City}.' }, steps[1]];
          fake.seed('campaigns', { id: 'camp1', name: '504 wave 1', status: 'active', steps: withCity, dailyCap: 50, waveSize: 50, audience: { filter: {} }, approvalMode: 'batch' });
          fake.seed('contacts', lead('asha', 'Asha Rao', { fields: { City: 'Austin' } }));
          fake.seed('contacts', lead('kiran', 'Kiran Das'));
        },
      });
      expect(rows().map((row) => [row.name, row.ticked, row.problems])).toEqual([
        ['Asha Rao', true, []],
        ['Kiran Das', false, ['Fill in or remove: {field:City}.']],
      ]);
    });

    it('shows no batch panel without a connected mailbox', async () => {
      await boot({ seed, approvalMode: 'batch', mailbox: false });
      expect(document.querySelector('[data-region="batch-panel"]')).toBeNull();
    });

    it('lets owners choose batches on the campaign, and shows members the choice without a control', async () => {
      await boot({ seed, approvalMode: 'batch' });
      window.location.hash = '#/outreach?tab=campaigns&c=camp1';
      await settle();
      const select = document.querySelector('[data-campaign-field="approvalMode"]');
      expect(select.value).toBe('batch');
      expect([...select.options].map((option) => option.textContent)).toEqual(['One at a time', 'In batches']);
      booted?.sync?.stop();
      await boot({ seed, approvalMode: 'batch', role: 'member' });
      window.location.hash = '#/outreach?tab=campaigns&c=camp1';
      await settle();
      expect(document.querySelector('[data-campaign-field="approvalMode"]')).toBeNull();
      expect(text('[data-approval-mode]')).toBe('How emails are approved In batches');
    });
  });
});
