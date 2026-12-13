import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootCloud } from '../../js/boot.js';
import { ApiError } from '../../js/api.js';
import { suggestedAnswer, waitingFor } from '../../js/outreach-replies.js';
import { fakeServer, settle } from '../helpers/fake-server.js';
import { click, setValue } from '../helpers/mount.js';

const me = {
  user: { id: 'usr_puja', email: 'puja@snilld.test', name: 'Puja Rao', picture: null },
  superAdmin: false,
  tenant: { id: 'tnt_next', name: 'nextwebsite.co', slug: 'next', role: 'member' },
  memberships: [{ tenantId: 'tnt_next', name: 'nextwebsite.co', slug: 'next', role: 'member' }],
};
const NOW = new Date(2026, 9, 21, 9, 0);
const minutesAgo = (minutes) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const text = (selector, root = document) => root.querySelector(selector)?.textContent.replace(/\s+/g, ' ').trim() ?? '';
const cardOf = (id) => document.querySelector(`[data-reply-id="${id}"]`);

function reply(id, extra = {}) {
  return {
    id, mailboxId: 'mbx1', ownerId: 'usr_puja', contactId: 'asha', campaignId: 'camp1', mailMessageId: 'eml1', threadId: 't1', rfcMessageId: `<${id}@x>`,
    fromEmail: 'asha@acme.example', fromName: 'Asha Rao', subject: 'Re: A question about Acme Care', body: "Yes, I'd be interested.", bodyPending: false,
    receivedAt: minutesAgo(20), category: 'interested', categorySource: 'auto', status: 'open', handledBy: null, handledAt: null, handledHow: null,
    followUpOn: null, answerBody: '', answerStatus: null,
    lead: { name: 'Asha Rao', company: 'Acme Care', email: 'asha@acme.example', doNotContact: false },
    original: { subject: 'A question about Acme Care', body: 'Hi Asha, one idea for your site.', sentAt: minutesAgo(600) },
    mailbox: { email: 'puja@out.example', connected: true, mine: true },
    ...extra,
  };
}

describe('the Replies tab', () => {
  let booted;
  let server;
  let replies;
  let live;

  async function boot(list, { failList = false } = {}) {
    server = fakeServer({ me });
    server.seed('campaigns', { id: 'camp1', name: '504 wave 1', status: 'active', steps: [{ dayOffset: 0, channel: 'email', subject: 's', body: 'b', instructions: '' }], dailyCap: 50, waveSize: 50, audience: { filter: {} } });
    server.seed('contacts', { id: 'asha', name: 'Asha Rao', email: 'asha@acme.example', company: 'Acme Care', tags: [], status: 'prospect', leadStatus: 'replied', ownerId: 'usr_puja' });
    replies = list;
    live = false;
    const update = (item, changes) => {
      const next = { ...item, ...changes };
      replies = replies.map((entry) => (entry.id === item.id ? next : entry));
      return { reply: next };
    };
    server.routes = {
      'GET /api/members': () => ({ members: [], invitations: [] }),
      'GET /api/mail': () => ({ ready: true, live: false, settings: { postalAddress: 'x', optOutLine: 'y', paused: false }, messages: [], mailboxes: [] }),
      'GET /api/mail/replies': (_body, url) => {
        if (failList) throw new ApiError(500, 'server_error', 'The database is busy');
        const handled = url.searchParams.get('status') === 'handled';
        return { replies: replies.filter((item) => item.status === (handled ? 'handled' : 'open')), live };
      },
    };
    for (const item of list) {
      server.routes[`PATCH /api/mail/replies/${item.id}`] = (body) => {
        const current = replies.find((entry) => entry.id === item.id);
        const changes = { ...body };
        if (body.category) changes.categorySource = 'rep';
        if (body.status === 'handled') Object.assign(changes, { handledHow: body.how || 'no_answer_needed', handledAt: NOW.toISOString() });
        delete changes.how;
        return update(current, changes);
      };
      server.routes[`POST /api/mail/replies/${item.id}/answer`] = (body) => {
        if (/guarantee/i.test(body.body)) {
          const error = new ApiError(422, 'needs_changes', 'This answer cannot be sent yet.');
          error.problems = ['Remove the word “guaranteed”. We never promise that.'];
          throw error;
        }
        // As the server does: a test answer is recorded but leaves the reply open, so it can still be really answered.
        const changes = live ? { status: 'handled', handledHow: 'answered', answerBody: body.body, answerStatus: 'sent' } : { answerBody: body.body, answerStatus: 'dry_run' };
        return { ...update(replies.find((entry) => entry.id === item.id), changes), sent: live };
      };
      server.routes[`POST /api/mail/replies/${item.id}/opt-out`] = () => update(replies.find((entry) => entry.id === item.id), { status: 'handled', handledHow: 'opt_out' });
    }
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.clear();
    window.location.hash = '#/outreach?tab=replies';
    booted = await bootCloud({
      root: document.getElementById('app'), storage: localStorage, clock: { now: () => NOW }, api: server.api,
      location: { pathname: '/', search: '', hash: '#/outreach?tab=replies' }, history: { replaceState: vi.fn() }, navigate: vi.fn(), reload: vi.fn(),
    });
    await settle();
    await settle();
  }

  afterEach(() => {
    booted?.sync?.stop();
    booted = null;
  });

  const calls = (method, path) => server.calls.filter((call) => call.method === method && call.path === path);

  it('shows each waiting reply with who, how long, its category, the text and the email it answered, with a count on the tab', async () => {
    await boot([
      reply('r1'),
      reply('r2', { contactId: 'c2', fromEmail: 'ravi@bright.example', fromName: 'Ravi', receivedAt: minutesAgo(135), category: 'question', body: 'How much is it?', lead: { name: 'Ravi Shah', company: 'Bright Dental', email: '', doNotContact: false } }),
      reply('r3', { followUpOn: '2026-11-02', category: 'not_now' }),
    ]);
    expect(text('[data-tab-count="replies"]')).toBe('2');
    expect(document.querySelectorAll('.reply-card')).toHaveLength(2);
    const first = cardOf('r1');
    expect(text('.reply-who', first)).toContain('Asha Rao');
    expect(text('.reply-who', first)).toContain('Acme Care · asha@acme.example');
    expect(text('[data-reply-wait]', first)).toBe('Waiting 20 min');
    expect(first.dataset.late).toBeUndefined();
    expect(cardOf('r2').dataset.late).toBe('true');
    expect(text('[data-reply-wait]', cardOf('r2'))).toBe('Waiting 2 h 15 min');
    expect(first.querySelector('[data-reply-category]').value).toBe('interested');
    expect(text('[data-reply-text]', first)).toBe("Yes, I'd be interested.");
    expect(text('.reply-original summary', first)).toContain('A question about Acme Care');
    expect(text('.reply-send', first)).toContain('Test mode is on: it will be recorded, not sent.');
    expect(text('.reply-later-list')).toContain('Back on 2026-11-02');
  });

  it('never runs or renders markup from a reply', async () => {
    await boot([reply('r1', { body: '<img src=x onerror="window.__pwned=1"><b>bold</b>', fromName: '<script>x</script>', lead: { name: '<i>Evil</i>', company: '', email: '', doNotContact: false } })]);
    const card = cardOf('r1');
    expect(card.querySelector('img, b, i, script')).toBeNull();
    expect(text('[data-reply-text]', card)).toBe('<img src=x onerror="window.__pwned=1"><b>bold</b>');
    expect(window.__pwned).toBeUndefined();
  });

  it('suggests an editable answer and sends it; in test mode the reply stays open with that answer', async () => {
    await boot([reply('r1'), reply('r2', { contactId: 'office', category: 'question', lead: { name: 'Bright Dental (office)', company: 'Bright Dental', email: '', doNotContact: false } })]);
    const answer = cardOf('r1').querySelector('[data-reply-answer]');
    expect(answer.value).toMatch(/^Hi Asha,\n\nThank you for getting back to me\./);
    expect(answer.value).toMatch(/Best regards,\nPuja$/);
    expect(cardOf('r2').querySelector('[data-reply-answer]').value).toMatch(/^Hi there,/);

    setValue(answer, 'Hi Asha,\n\nWe guarantee it.\n\nPuja');
    click(cardOf('r1').querySelector('[data-action="reply-send"]'));
    await settle();
    expect(text('.mail-problems', cardOf('r1'))).toContain('Remove the word “guaranteed”');

    setValue(cardOf('r1').querySelector('[data-reply-answer]'), 'Hi Asha,\n\nDoes Tuesday at 10am Eastern work?\n\nPuja');
    click(cardOf('r1').querySelector('[data-action="reply-send"]'));
    await settle();
    expect(calls('POST', '/api/mail/replies/r1/answer').at(-1).body).toEqual({ body: 'Hi Asha,\n\nDoes Tuesday at 10am Eastern work?\n\nPuja' });
    expect(text('.toasts')).toContain('Test mode: the answer was recorded, not sent. The reply stays open.');
    // Not locked: still on the desk, with the answer ready to be really sent once sending is live.
    expect(cardOf('r1').querySelector('[data-reply-tested]')).not.toBeNull();
    expect(cardOf('r1').querySelector('[data-reply-answer]').value).toBe('Hi Asha,\n\nDoes Tuesday at 10am Eastern work?\n\nPuja');
    expect(text('[data-tab-count="replies"]')).toBe('2');
  });

  it('lets the rep change the category, which changes the actions offered', async () => {
    await boot([reply('r1')]);
    setValue(cardOf('r1').querySelector('[data-reply-category]'), 'not_now');
    await settle();
    expect(calls('PATCH', '/api/mail/replies/r1')[0].body).toEqual({ category: 'not_now' });
    expect(cardOf('r1').querySelector('[data-reply-answer]')).toBeNull();
    expect(cardOf('r1').querySelector('[data-reply-date]')).not.toBeNull();

    click(cardOf('r1').querySelector('[data-action="reply-snooze"]'));
    expect(text('.toasts')).toContain('Choose a day after today');
    setValue(cardOf('r1').querySelector('[data-reply-date]'), '2026-11-15');
    click(cardOf('r1').querySelector('[data-action="reply-snooze"]'));
    await settle();
    expect(calls('PATCH', '/api/mail/replies/r1').at(-1).body).toEqual({ followUpOn: '2026-11-15', category: 'not_now' });
    expect(cardOf('r1')).toBeNull();
    expect(text('.reply-later-list')).toContain('Back on 2026-11-15');
    expect(document.querySelector('[data-tab-count="replies"]')).toBeNull();
    click('[data-action="reply-unsnooze"]');
    await settle();
    expect(cardOf('r1')).not.toBeNull();
  });

  it('asks before never contacting someone again', async () => {
    await boot([reply('r1', { category: 'opt_out', body: 'Remove me.' })]);
    click(cardOf('r1').querySelector('[data-action="reply-optout"]'));
    expect(text('[role="alertdialog"]')).toContain('asha@acme.example goes on the never-contact list');
    expect(calls('POST', '/api/mail/replies/r1/opt-out')).toHaveLength(0);
    click(document.querySelector('[role="alertdialog"] [data-action="confirm-yes"]'));
    await settle();
    expect(calls('POST', '/api/mail/replies/r1/opt-out')).toHaveLength(1);
    expect(cardOf('r1')).toBeNull();
  });

  it('sorts not interested and wrong person replies, and closes others with no answer', async () => {
    await boot([reply('r1', { category: 'not_interested' }), reply('r2', { category: 'wrong_person' }), reply('r3', { category: 'other' })]);
    click(cardOf('r1').querySelector('[data-action="reply-sort"]'));
    await settle();
    click(cardOf('r2').querySelector('[data-action="reply-sort"]'));
    await settle();
    click(cardOf('r3').querySelector('[data-action="reply-done"]'));
    await settle();
    expect(calls('PATCH', '/api/mail/replies/r1')[0].body).toEqual({ status: 'handled', how: 'not_interested' });
    expect(calls('PATCH', '/api/mail/replies/r2')[0].body).toEqual({ status: 'handled', how: 'wrong_person' });
    expect(calls('PATCH', '/api/mail/replies/r3')[0].body).toEqual({ status: 'handled', how: 'no_answer_needed' });
    expect(text('.empty-state')).toContain('No replies waiting.');

    click('[data-action="reply-toggle-handled"]');
    await settle();
    expect(text('[data-region="reply-handled"]')).toContain('Not interested');
    click(document.querySelector('[data-region="reply-handled"] [data-action="reply-reopen"]'));
    await settle();
    expect(document.querySelectorAll('.reply-card')).toHaveLength(1);
  });

  it('marks a meeting booked and offers to create the deal', async () => {
    await boot([reply('r1')]);
    click(cardOf('r1').querySelector('[data-action="reply-meeting"]'));
    await settle();
    expect(calls('PATCH', '/api/mail/replies/r1')[0].body).toEqual({ status: 'handled', how: 'meeting' });
    expect(text('.queue-win')).toContain('Asha Rao booked a meeting');
    click('[data-action="reply-create-deal"]');
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog.querySelector('[data-field="contact"]').value).toBe('asha');
  });

  it('cannot answer from a disconnected mailbox, someone else’s mailbox or to a do-not-contact lead, and says why', async () => {
    await boot([
      reply('r1', { mailbox: { email: 'puja@out.example', connected: false, mine: true } }),
      reply('r2', { lead: { name: 'Ravi', company: '', email: '', doNotContact: true } }),
      reply('r3', { mailbox: { email: 'ravi@out.example', connected: true, mine: false } }),
    ]);
    expect(cardOf('r1').querySelector('[data-action="reply-send"]')).toBeNull();
    expect(text('.reply-actions', cardOf('r1'))).toContain('puja@out.example that received this reply is disconnected');
    expect(text('.reply-actions', cardOf('r2'))).toContain('marked do not contact');
    expect(cardOf('r3').querySelector('[data-reply-answer], [data-action="reply-send"]')).toBeNull();
    expect(text('[data-reply-not-mine]', cardOf('r3'))).toBe('Only the person whose mailbox received this reply (ravi@out.example) can answer it. Ask them to send the answer.');
    // Sorting stays open to an admin looking at someone else's reply.
    expect(cardOf('r3').querySelector('[data-reply-category]').disabled).toBe(false);
    expect(cardOf('r3').querySelector('[data-action="reply-done"]')).not.toBeNull();
  });

  it('shows the empty, loading-error and retry states in plain words', async () => {
    await boot([], { failList: true });
    expect(text('.empty-state')).toContain('Replies could not be loaded');
    expect(text('.empty-state')).toContain('The database is busy');
    await boot([]);
    expect(text('.empty-state')).toContain('No replies waiting.');
  });
});

describe('reply helpers', () => {
  it('says how long a reply has waited', () => {
    const now = new Date('2026-10-21T12:00:00Z');
    expect(waitingFor('2026-10-21T11:55:00Z', now)).toBe('5 min');
    expect(waitingFor('2026-10-21T10:00:00Z', now)).toBe('2 h');
    expect(waitingFor('2026-10-18T12:00:00Z', now)).toBe('3 days');
  });

  it('greets office leads as “there” and signs off with the rep’s name', () => {
    expect(suggestedAnswer('interested', { leadName: 'Acme Care (office)', myName: 'Puja' })).toMatch(/^Hi there,[\s\S]*Puja$/);
    expect(suggestedAnswer('question', { leadName: 'Asha Rao' })).toMatch(/^Hi Asha,[\s\S]*Best regards,$/);
  });
});
