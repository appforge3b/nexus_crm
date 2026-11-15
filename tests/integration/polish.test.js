import { describe, expect, it, vi } from 'vitest';
import { Store } from '../../js/store.js';
import { cacheKey, createSync } from '../../js/sync.js';
import { importPreviewText } from '../../js/copy.js';
import { manualTimers, settle } from '../helpers/fake-server.js';
import { click, mount, navigate } from '../helpers/mount.js';
import { at } from '../helpers/time.js';

const text = (selector) => document.querySelector(selector).textContent.replace(/\s+/g, ' ').trim();
const bulk = (app, collection, count, make) => app.store.applyChanges(Array.from({ length: count }, (_, n) => {
  const data = make(n);
  return { op: 'upsert', collection, id: data.id, data };
}));
const contact = (id, name, extra = {}) => ({ id, name, email: '', phone: '', company: '', tags: [], status: 'prospect', ...extra });
const press = (key, init = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));

describe('finding and deleting in large workspaces', () => {
  it('narrows the Chronicle contact filter by typing, without redrawing the timeline', () => {
    const app = mount({ hash: '#/chronicle' });
    bulk(app, 'contacts', 150, (n) => contact(`c${n}`, `Lead ${String(n).padStart(3, '0')}`, { company: n === 142 ? 'Zebra Roofing' : '' }));
    const search = document.querySelector('[data-chron-contact-search]');
    const select = document.querySelector('[data-field="chronContact"]');
    expect(search).not.toBeNull();
    expect(select.options.length).toBeLessThanOrEqual(101);
    expect([...select.options].some((option) => option.value === 'c142')).toBe(false);

    search.value = 'zebra';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.querySelector('[data-chron-contact-search]')).toBe(search);
    expect([...select.options].map((option) => option.textContent)).toEqual(['1 found: choose one', 'Lead 142 · Zebra Roofing']);
    select.value = 'c142';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(window.location.hash).toBe('#/chronicle?contact=c142');
  });

  it('hides the contact search in small workspaces and says what a delete takes with it', () => {
    const app = mount({ hash: '#/chronicle' });
    const person = app.store.create('contacts', contact(undefined, 'Asha Rao'));
    expect(document.querySelector('[data-chron-contact-search]')).toBeNull();
    for (const title of ['Intro call', 'Follow up']) {
      app.store.create('activities', { type: 'call', status: 'done', contactId: person.id, dealId: null, title, date: at(2026, 10, 20, 10).toISOString() });
    }
    navigate(`#/roster?contact=${person.id}`);
    click('[data-panel="contact"] button[data-action="delete"]');
    expect(text('[role="alertdialog"]')).toMatch(/Delete Asha Rao\? 2 Chronicle entries for this contact will be deleted too\. This cannot be undone\./);
  });

  it('counts companies in the backup preview', () => {
    expect(importPreviewText({ contacts: 2, companies: 1, deals: 0, activities: 0, customers: 0, orders: 0, tags: 0 })).toMatch(/2 contacts, 1 company, 0 deals/);
    expect(importPreviewText({ contacts: 2, deals: 0, activities: 0, customers: 0, orders: 0, tags: 0 })).toMatch(/2 contacts, 0 deals/);
  });
});

describe('pipeline and chronicle behaviour', () => {
  it('caps a very long stage and offers Lost as a stage tab once lost deals are shown', () => {
    const app = mount({ hash: '#/pipeline' });
    const person = app.store.create('contacts', contact(undefined, 'Asha Rao'));
    bulk(app, 'deals', 75, (n) => ({ id: `d${n}`, title: `Deal ${n}`, contactId: person.id, value: 1000, stage: 'prospect', priority: 'medium', probability: 10, stakeholders: [{ contactId: person.id, role: '' }], stageChangedAt: at(2026, 10, 20, 9).toISOString() }));
    expect(document.querySelectorAll('[data-stage="prospect"] [data-deal-id]').length).toBe(60);
    expect(text('[data-stage-more]')).toBe('Showing 60 of 75. Search or filter to see the rest.');

    const stageTabs = () => [...document.querySelectorAll('[data-mobile-stage-tab]')].map((tab) => tab.dataset.mobileStageTab);
    expect(stageTabs()).not.toContain('lost');
    click('[data-action="toggle-lost"]');
    expect(stageTabs().at(-1)).toBe('lost');
    click('[data-mobile-stage-tab="lost"]');
    expect(document.querySelector('.board').dataset.mobileStage).toBe('lost');
    click('[data-action="toggle-lost"]');
    expect(document.querySelector('.board').dataset.mobileStage).toBe('prospect');
  });

  it('keeps a long Chronicle entry open when the timeline redraws', () => {
    const app = mount({ hash: '#/chronicle' });
    const person = app.store.create('contacts', contact(undefined, 'Asha Rao'));
    const entry = app.store.create('activities', { type: 'note', status: 'done', contactId: person.id, dealId: null, title: 'Long note', description: 'word '.repeat(60), date: at(2026, 10, 20, 10).toISOString() });
    const desc = () => document.querySelector(`[data-activity-id="${entry.id}"] .entry-desc`);
    expect(desc().classList.contains('clamp-2')).toBe(true);
    click('[data-action="toggle-desc"]');
    expect(desc().classList.contains('clamp-2')).toBe(false);
    app.store.create('contacts', contact(undefined, 'Someone Else'));
    expect(desc().classList.contains('clamp-2')).toBe(false);
    expect(text('[data-action="toggle-desc"]')).toBe('Show less');
  });

  it('does nothing for N on views that have nothing to create', () => {
    mount({ hash: '#/radar' });
    press('n');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    navigate('#/roster');
    press('n');
    expect(text('[role="dialog"] h2')).toBe('Add Contact');
  });
});

describe('outreach around the app', () => {
  function withDueLead() {
    const app = mount({ hash: '#/briefing' });
    const campaign = app.store.create('campaigns', { name: 'Texas', status: 'active', audience: { filter: {} }, steps: [{ dayOffset: 0, channel: 'call', body: 'Hi {firstName}' }, { dayOffset: 3, channel: 'email', body: '' }], dailyCap: 50, waveSize: 50 });
    const lead = app.store.create('contacts', contact(undefined, 'Asha Rao', { phone: '+1 512 555 0101', outreach: { [campaign.id]: { step: 0, state: 'active', nextDueAt: '2026-10-21', enrolledAt: at(2026, 10, 20, 9).toISOString() } } }));
    return { app, campaign, lead };
  }

  it('shows touches due today on the Briefing and opens the queue from there', () => {
    withDueLead();
    expect(text('[data-outreach-today]')).toMatch(/1 outreach touch due today/);
    click('[data-outreach-today]');
    expect(window.location.hash).toBe('#/outreach?tab=queue');
    expect(text('.queue-step h2')).toBe('Call Asha Rao');
  });

  it('logs an outcome from the keyboard with Alt and a number', () => {
    const { app, campaign, lead } = withDueLead();
    navigate('#/outreach?tab=queue');
    expect(text('.queue-keys')).toMatch(/Alt \+ 1–7 picks an outcome/);
    press('2', { altKey: true, code: 'Digit2' });
    expect(app.store.getAll('activities')[0]).toMatchObject({ disposition: 'voicemail', type: 'call', campaignId: campaign.id });
    expect(app.store.getById('contacts', lead.id).outreach[campaign.id].step).toBe(1);
    press('2', { altKey: true, code: 'Digit2' });
    expect(app.store.getAll('activities')).toHaveLength(1);
    expect(window.location.hash).toBe('#/outreach?tab=queue');
  });

  it('saves the never-contact list from Settings as clean, unique entries', () => {
    const app = mount({ hash: '#/settings' });
    const box = document.querySelector('[data-field="suppression"]');
    box.value = 'Person@Example.com\n@blocked.example\n\nperson@example.com';
    box.dispatchEvent(new Event('change', { bubbles: true }));
    expect(app.store.getSettings().suppression).toEqual(['person@example.com', 'blocked.example']);
    expect(document.querySelector('[data-field="suppression"]').value).toBe('person@example.com\nblocked.example');
  });
});

describe('sync conflicts', () => {
  it('reports when a save replaced a teammate\'s newer edit', async () => {
    localStorage.clear();
    const conflicts = vi.fn();
    const api = {
      get: async () => ({ mode: 'snapshot', cursor: 1, records: [{ collection: 'contacts', id: 'c1', version: 1, deleted: false, data: { id: 'c1', name: 'Asha' } }], settings: null, next: null }),
      post: async (path, body) => ({ cursor: 3, results: body.ops.map((op) => ({ collection: op.collection, id: op.id, version: 3, deleted: false })), rejected: [], conflicts: [{ collection: 'contacts', id: 'c1' }], settingsVersion: null }),
    };
    const timers = manualTimers();
    const sync = createSync({ api, storage: localStorage, tenantId: 'tnt_x', timers, win: null, isOnline: () => true, onConflicts: conflicts });
    const store = new Store({ storage: localStorage, clock: { now: () => new Date(2026, 9, 21) }, storageKey: cacheKey('tnt_x'), recorder: sync.record });
    sync.attach(store);
    sync.start();
    await sync.ready;
    store.update('contacts', 'c1', { name: 'Asha R' });
    timers.runAll();
    await settle();
    expect(conflicts).toHaveBeenCalledWith([{ collection: 'contacts', id: 'c1' }]);
    sync.stop();
  });
});
