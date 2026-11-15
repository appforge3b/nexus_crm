import { beforeEach, describe, expect, it } from 'vitest';
import { click, mount, navigate, setValue } from '../helpers/mount.js';

const text = (selector) => document.querySelector(selector).textContent.replace(/\s+/g, ' ').trim();
const outcome = (id) => document.querySelector(`[data-action="queue-log"][data-disposition="${id}"]`);
const change = (el, value) => {
  el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true }));
};

describe('campaigns and the daily queue', () => {
  let app;
  let tag;
  let people;

  beforeEach(() => {
    app = mount({ hash: '#/outreach?tab=campaigns' });
    tag = app.store.create('tags', { name: 'tx', color: '#6366f1' });
    const add = (name, extra = {}) => app.store.create('contacts', { name, email: '', phone: '', company: '', tags: [tag.id], status: 'prospect', ...extra });
    people = {
      asha: add('Asha Rao', { email: 'asha@acme.example', phone: '+1 512 555 0101', company: 'Acme Dental', title: 'Owner', score: 9, fields: { City: 'Austin' } }),
      bright: add('Bright Roofing (office)', { phone: '+1 214 555 0102', company: 'Bright Roofing', score: 5 }),
      cara: add('Cara Lee', { email: 'cara@lee.example', score: 1 }),
      dnc: add('Do Not', { email: 'no@no.example', doNotContact: true, score: 99 }),
      other: add('Other State', { email: 'o@o.example', tags: [], score: 50 }),
    };
    app.store.create('segments', { name: 'Texas', filter: { tagsAll: [tag.id] }, sort: 'name', dir: 'asc' });
  });

  function buildCampaign() {
    click('[data-action="campaign-new"]');
    const id = new URLSearchParams(window.location.hash.split('?')[1]).get('c');
    change(document.querySelector('[data-campaign-field="name"]'), 'Texas dentists');
    const audience = document.querySelector('[data-campaign-field="audience"]');
    change(audience, [...audience.options].find((option) => option.textContent === 'Saved view: Texas').value);
    change(document.querySelector('[data-campaign-field="waveSize"]'), '2');
    return id;
  }

  it('builds a campaign: name, audience, steps, and start', () => {
    expect(text('.empty-state')).toMatch(/No campaigns yet/);
    const id = buildCampaign();
    let campaign = app.store.getById('campaigns', id);
    expect(campaign).toMatchObject({ name: 'Texas dentists', status: 'draft', waveSize: 2, audience: { label: 'Texas', filter: { tagsAll: [tag.id] } } });
    expect(campaign.steps.map((step) => [step.dayOffset, step.channel])).toEqual([[0, 'email'], [3, 'call'], [7, 'linkedin']]);

    change(document.querySelector('[data-campaign-step="1"][data-key="dayOffset"]'), '2');
    change(document.querySelector('[data-campaign-step="0"][data-key="subject"]'), 'Hello {company}');
    change(document.querySelector('[data-campaign-step="0"][data-key="body"]'), 'Hi {firstName}, about {company} in {field:City}. {myName}');
    click('[data-action="campaign-add-step"]');
    click('[data-action="campaign-remove-step"][data-index="2"]');
    campaign = app.store.getById('campaigns', id);
    expect(campaign.steps.map((step) => [step.dayOffset, step.channel])).toEqual([[0, 'email'], [2, 'call'], [10, 'email']]);
    expect(campaign.steps[0].subject).toBe('Hello {company}');

    change(document.querySelector('[data-campaign-field="name"]'), '   ');
    expect(text('.campaign-detail [role="alert"]')).toBe('Campaign name is required');
    expect(app.store.getById('campaigns', id).name).toBe('Texas dentists');

    click('[data-action="campaign-status"][data-status="active"]');
    expect(app.store.getById('campaigns', id).status).toBe('active');
    click('[data-action="campaign-back"]');
    expect(text('.campaign-card')).toMatch(/Texas dentistsActive Texas · 3 steps 0enrolled/);
  });

  it('releases waves of the best leads, then works them one at a time from the queue', () => {
    const id = buildCampaign();
    change(document.querySelector('[data-campaign-step="0"][data-key="body"]'), 'Hi {firstName}, about {company} in {field:City}.');
    change(document.querySelector('[data-campaign-step="0"][data-key="subject"]'), 'Hello {company}');
    click('[data-action="campaign-status"][data-status="active"]');

    click('[data-action="campaign-wave"]');
    const inCampaign = () => app.store.query('contacts', (contact) => contact.outreach?.[id]).map((contact) => contact.name).sort();
    expect(inCampaign()).toEqual(['Asha Rao', 'Bright Roofing (office)']);
    expect(app.store.getById('campaigns', id).wave).toBe(1);
    expect(text('.toast')).toMatch(/Wave 1: 2 leads added to the queue/);
    expect(text('[data-forecast]')).toMatch(/6 touches still owed\. At 50 a day, that is about 1 working day\./);

    click('[data-action="campaign-wave"]');
    expect(inCampaign()).toEqual(['Asha Rao', 'Bright Roofing (office)', 'Cara Lee']);
    click('[data-action="campaign-wave"]');
    expect(inCampaign()).toHaveLength(3);
    expect(app.store.getById('campaigns', id).wave).toBe(2);

    click('[data-action="lead-tab"][data-id="queue"]');
    expect(text('[data-queue-progress]')).toMatch(/0 of 50 touches done today.*3 touches waiting/);
    expect(text('[role="tab"][aria-selected="true"]')).toBe('Queue 3');
    expect(text('.queue-step h2')).toBe('Email Asha Rao');
    expect(text('.queue-step .eyebrow')).toBe('Texas dentists · Step 1 of 3');
    expect(document.querySelector('[data-queue-message]').value).toBe('Hi Asha, about Acme Dental in Austin.');
    expect(text('.queue-subject')).toBe('Subject Hello Acme Dental');
    const mail = document.querySelector('[data-reach="email"]').getAttribute('href');
    expect(mail).toBe(`mailto:${encodeURIComponent('asha@acme.example')}?subject=${encodeURIComponent('Hello Acme Dental')}&body=${encodeURIComponent('Hi Asha, about Acme Dental in Austin.')}`);
    expect(text('.queue-fields')).toBe('CityAustin');
    expect([...document.querySelectorAll('.queue-outcomes button')].map((button) => button.textContent)).toEqual(['Sent', 'Replied', 'Interested', 'Meeting booked', 'Not interested', 'Wrong person or bad details']);

    const message = document.querySelector('[data-queue-message]');
    message.value = 'Hi Asha, personalised.';
    message.dispatchEvent(new Event('input', { bubbles: true }));
    const note = document.querySelector('[data-queue-note]');
    note.value = 'Sent from Gmail';
    note.dispatchEvent(new Event('input', { bubbles: true }));
    click(outcome('sent'));

    const [touch] = app.store.getAll('activities');
    expect(touch).toMatchObject({ type: 'email', status: 'done', contactId: people.asha.id, title: 'Texas dentists: Email (step 1)', description: 'Sent from Gmail', disposition: 'sent', campaignId: id, stepIndex: 0 });
    const asha = app.store.getById('contacts', people.asha.id);
    expect(asha.leadStatus).toBe('working');
    expect(asha.outreach[id]).toMatchObject({ step: 1, state: 'active', nextDueAt: '2026-10-24' });
    expect(text('[data-queue-progress]')).toMatch(/1 of 50 touches done today.*2 touches waiting/);

    expect(text('.queue-step h2')).toBe('Email Bright Roofing');
    expect(document.querySelector('[data-queue-message]').value).toBe('Hi there, about Bright Roofing in .');
    expect(text('.queue-reach')).toMatch(/No email address on file/);
    click('[data-action="queue-snooze"][data-days="1"]');
    expect(app.store.getById('contacts', people.bright.id).outreach[id].nextDueAt).toBe('2026-10-22');
    expect(app.store.getAll('activities')).toHaveLength(1);

    expect(text('.queue-step h2')).toBe('Email Cara Lee');
    click(outcome('interested'));
    expect(app.store.getById('contacts', people.cara.id)).toMatchObject({ leadStatus: 'interested', outreach: { [id]: { state: 'stopped', stoppedReason: 'interested' } } });
    expect(text('.queue-win')).toMatch(/Cara Lee is interested/);
    expect(text('.empty-state')).toMatch(/You are done for today/);
    click('[data-action="queue-create-deal"]');
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog.textContent).toMatch(/Deal/);
    expect(dialog.querySelector('[data-field="contact"]').value).toBe(people.cara.id);
  });

  it('shows results by step and person, and lists the campaign\'s leads', () => {
    const id = buildCampaign();
    click('[data-action="campaign-status"][data-status="active"]');
    click('[data-action="campaign-wave"]');
    navigate('#/outreach?tab=queue');
    click(outcome('sent'));
    click(outcome('not_interested'));
    navigate(`#/outreach?tab=campaigns&c=${id}`);
    const funnel = [...document.querySelectorAll('.funnel li')].map((item) => item.textContent.replace(/\s+/g, ' ').trim());
    expect(funnel).toEqual(['Enrolled2', 'Contacted2', 'Replied0', 'Interested0', 'Meeting booked0']);
    expect(text('.campaign-outcomes')).toBe('1 not interested · 0 bad details · 0 finished with no reply · 1 still in progress');
    const rows = [...document.querySelectorAll('.campaign-detail tbody tr')].map((row) => row.textContent.replace(/\s+/g, ' ').trim());
    expect(rows.slice(0, 3)).toEqual(['1. Email20 (0%)0', '2. Call001', '3. LinkedIn000'].map((value) => value));
    expect(rows[3]).toBe('You220');

    click('[data-action="campaign-leads"]');
    expect([...document.querySelectorAll('tbody tr .lead-name strong')].map((el) => el.textContent)).toEqual(['Asha Rao', 'Bright Roofing (office)']);
    expect(text('[data-filter-chip]')).toBe('In one campaign');
  });

  it('pauses the queue with the campaign, removes do-not-contact leads, and enrols from the Leads table', () => {
    const id = buildCampaign();
    click('[data-action="campaign-status"][data-status="active"]');
    navigate('#/outreach');
    const pick = (contactId) => {
      const box = document.querySelector(`[data-lead-select="${contactId}"]`);
      box.checked = true;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    };
    pick(people.other.id);
    pick(people.dnc.id);
    setValue(document.querySelector('[data-lead-bulk="enroll"]'), id);
    expect(text('.toast')).toMatch(/Added to Texas dentists: 1 lead/);
    expect(app.store.getById('contacts', people.other.id).outreach[id]).toMatchObject({ step: 0, state: 'active', nextDueAt: '2026-10-21' });
    expect(app.store.getById('contacts', people.dnc.id).outreach).toBeUndefined();

    navigate('#/outreach?tab=queue');
    expect(text('.queue-step h2')).toBe('Email Other State');
    click('[data-action="queue-dnc"]');
    click(document.querySelector('[role="alertdialog"] [data-action="confirm-yes"]'));
    expect(app.store.getById('contacts', people.other.id)).toMatchObject({ doNotContact: true, outreach: { [id]: { state: 'stopped', stoppedReason: 'do_not_contact' } } });
    expect(text('.empty-state')).toMatch(/You are done for today/);

    app.store.update('campaigns', id, { status: 'paused' });
    expect(text('.empty-state')).toMatch(/No campaign is running/);
    navigate(`#/outreach?tab=campaigns&c=${id}`);
    click('[data-action="campaign-delete"]');
    click(document.querySelector('[role="alertdialog"] [data-action="confirm-yes"]'));
    expect(app.store.getAll('campaigns')).toEqual([]);
    expect(window.location.hash).toBe('#/outreach?tab=campaigns');
  });
});
