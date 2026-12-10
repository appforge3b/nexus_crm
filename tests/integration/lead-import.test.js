import { beforeEach, describe, expect, it, vi } from 'vitest';
import { click, mount, navigate, setValue } from '../helpers/mount.js';

const CSV = [
  'Business,Contact Email,Phone Number,City,Website',
  'Acme Dental,hello@acme.example,+1 512 555 0101,Austin,acme.example',
  'Bright Roofing,,+1 214 555 0102,Dallas,',
  'Acme Dental,hello@acme.example,,Austin,',
  ',,,,',
  'Existing Co,owner@existing.example,,Houston,',
].join('\n');

const step = () => document.querySelector('[data-import-step]').dataset.importStep;
const stat = (key) => document.querySelector(`[data-import-count="${key}"] strong`).textContent;

async function choose(text, name = 'texas.csv') {
  const input = document.querySelector('[data-import-file]');
  const transfer = new DataTransfer();
  transfer.items.add(new File([text], name, { type: 'text/csv' }));
  input.files = transfer.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.waitFor(() => expect(step() !== 'pick' || document.querySelector('.import-panel [role="alert"]')).toBeTruthy());
}

describe('importing a list of leads', () => {
  let app;

  beforeEach(() => {
    app = mount({ hash: '#/outreach?tab=import' });
    app.store.create('tags', { name: 'tx', color: '#6366f1' });
    app.store.create('contacts', { name: 'Olive Owner', email: 'owner@existing.example', phone: '', company: '', tags: [], status: 'prospect' });
  });

  it('walks from a file to mapped columns, a reviewed plan and saved leads, then shows them', async () => {
    expect(document.querySelector('[data-view="outreach"] h1').textContent).toBe('Import');
    await choose(CSV);
    expect(step()).toBe('map');
    const selects = [...document.querySelectorAll('[data-import-map]')];
    expect(selects.map((select) => select.value)).toEqual(['company', 'email', 'phone', 'custom', 'website']);
    expect(document.querySelector('.import-sample').textContent).toBe('Acme Dental · Bright Roofing · Acme Dental');

    document.querySelector('[data-import-tag]').click();
    setValue(document.querySelector('[data-import-option="newTags"]'), 'wave-1, dental');
    setValue(document.querySelector('[data-import-option="source"]'), 'Agency research');
    setValue(document.querySelector('[data-import-option="listId"]'), 'new');
    click('[data-action="import-preview"]');
    expect(document.querySelector('.import-panel [role="alert"]').textContent).toBe('List name is required');
    setValue(document.querySelector('[data-import-option="newList"]'), 'Texas November');
    click('[data-action="import-preview"]');
    await vi.waitFor(() => expect(step()).toBe('preview'));

    expect(stat('created')).toBe('2');
    expect(stat('updated')).toBe('1');
    expect(stat('duplicates')).toBe('1');
    expect(stat('companies')).toBe('3');
    expect(app.store.getAll('contacts')).toHaveLength(1);
    expect(document.querySelector('[data-action="import-apply"]').textContent).toBe('Import 2 leads and update 1');

    click('[data-action="import-apply"]');
    await vi.waitFor(() => expect(step()).toBe('done'));
    const contacts = app.store.getAll('contacts');
    expect(contacts.map((contact) => contact.name).sort()).toEqual(['Acme Dental (office)', 'Bright Roofing (office)', 'Olive Owner']);
    const acme = contacts.find((contact) => contact.name === 'Acme Dental (office)');
    const [list] = app.store.getAll('lists');
    expect(list.name).toBe('Texas November');
    expect(acme).toMatchObject({ email: 'hello@acme.example', company: 'Acme Dental', source: 'Agency research', listIds: [list.id], fields: { City: 'Austin' }, leadStatus: 'new' });
    expect(acme.tags.map((id) => app.store.getById('tags', id).name).sort()).toEqual(['dental', 'tx', 'wave-1']);
    expect(app.store.getAll('companies').find((company) => company.name === 'Acme Dental')).toMatchObject({ website: 'acme.example', domain: 'acme.example' });
    const olive = contacts.find((contact) => contact.name === 'Olive Owner');
    expect(olive).toMatchObject({ company: 'Existing Co', listIds: [list.id], fields: { City: 'Houston' } });
    expect(olive.importBatchId).toBeUndefined();

    const [entry] = app.store.getSettings().imports;
    expect(entry).toMatchObject({ fileName: 'texas.csv', created: 2, updated: 1 });
    click('[data-action="import-view"]');
    expect(window.location.hash).toContain('importBatch');
    expect([...document.querySelectorAll('tbody tr .lead-name strong')].map((el) => el.textContent)).toEqual(['Acme Dental (office)', 'Bright Roofing (office)']);
    expect(document.querySelector('[data-filter-chip]').textContent.trim()).toBe('One import');
  });

  it('lets a column be remapped or dropped, and goes back from the review', async () => {
    await choose('Who,Addr,Junk\nAsha Rao,asha@acme.example,zzz');
    const selects = () => [...document.querySelectorAll('[data-import-map]')];
    expect(selects().map((select) => select.value)).toEqual(['custom', 'custom', 'custom']);
    click('[data-action="import-preview"]');
    expect(document.querySelector('.import-panel [role="alert"]').textContent).toMatch(/Choose which column holds the name/);
    setValue(selects()[0], 'name');
    setValue(selects()[1], 'email');
    setValue(selects()[2], 'skip');
    click('[data-action="import-preview"]');
    await vi.waitFor(() => expect(step()).toBe('preview'));
    expect(stat('created')).toBe('1');
    click('[data-action="import-back"]');
    expect(step()).toBe('map');
    expect(selects().map((select) => select.value)).toEqual(['name', 'email', 'skip']);
    click('[data-action="import-preview"]');
    await vi.waitFor(() => expect(step()).toBe('preview'));
    click('[data-action="import-apply"]');
    await vi.waitFor(() => expect(step()).toBe('done'));
    const asha = app.store.query('contacts', (contact) => contact.name === 'Asha Rao')[0];
    expect(asha.email).toBe('asha@acme.example');
    expect(asha.fields).toEqual({});
  });

  it('rejects files with nothing to import', async () => {
    await choose('Name,Email\n');
    expect(step()).toBe('pick');
    expect(document.querySelector('.import-panel [role="alert"]').textContent).toMatch(/no rows to import/);
  });

  it('undoes an import, keeping leads that have since been worked', async () => {
    await choose(CSV);
    click('[data-action="import-preview"]');
    await vi.waitFor(() => expect(step()).toBe('preview'));
    click('[data-action="import-apply"]');
    await vi.waitFor(() => expect(step()).toBe('done'));
    const bright = app.store.query('contacts', (contact) => contact.name === 'Bright Roofing (office)')[0];
    app.store.create('activities', { type: 'call', status: 'done', contactId: bright.id, dealId: null, title: 'Intro', date: new Date(2026, 9, 21, 9).toISOString() });

    click('[data-action="import-reset"]');
    expect(document.querySelector('.import-history').textContent).toMatch(/texas\.csv/);
    click('[data-action="import-undo"]');
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog.textContent).toMatch(/removes 1 lead added from texas\.csv, and keeps 1 lead your team has already worked/);
    click(dialog.querySelector('[data-action="confirm-yes"]'));

    expect(app.store.getAll('contacts').map((contact) => contact.name).sort()).toEqual(['Bright Roofing (office)', 'Olive Owner']);
    expect(app.store.getAll('companies').map((company) => company.name).sort()).toEqual(['Bright Roofing', 'Existing Co']);
    expect(app.store.getSettings().imports[0]).toMatchObject({ removed: 1 });
    expect(document.querySelector('[data-action="import-undo"]')).toBeNull();
    expect(document.querySelector('.import-history').textContent).toMatch(/undone, 1 removed/);

    navigate('#/outreach');
    click('[data-action="lead-tab"][data-id="import"]');
    expect(window.location.hash).toBe('#/outreach?tab=import');
  });
});
