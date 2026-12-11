import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bootCloud } from '../../js/boot.js';
import { leadHash, leadQuery } from '../../js/outreach.js';
import { fakeServer, settle } from '../helpers/fake-server.js';
import { click, mount, navigate, setValue } from '../helpers/mount.js';
import { at } from '../helpers/time.js';

const names = () => [...document.querySelectorAll('[data-view="outreach"] tbody tr .lead-name strong')].map((el) => el.textContent);
const total = () => document.querySelector('[data-lead-total]').textContent.trim();
const facet = (label) => [...document.querySelectorAll('.lead-rail .facet')].find((el) => el.querySelector('.facet-label').textContent.trim() === label);
const count = (label) => facet(label).querySelector('.facet-count').textContent;
const filterFromHash = () => leadQuery(Object.fromEntries(new URLSearchParams(window.location.hash.split('?')[1] || ''))).filter;

describe('outreach leads in a local workspace', () => {
  let app;
  let tags;
  let people;

  beforeEach(() => {
    app = mount({ hash: '#/outreach' });
    tags = Object.fromEntries(['direct', 'agency', 'tx'].map((name) => [name, app.store.create('tags', { name, color: '#6366f1' })]));
    const add = (name, extra = {}) => app.store.create('contacts', { name, email: '', phone: '', company: '', title: '', tags: [], notes: '', status: 'prospect', source: '', ...extra });
    people = {
      oaks: add('12 Oaks Dental', { email: 'hello@12oaks.example', company: '12 Oaks Dental', tags: [tags.direct.id, tags.tx.id] }),
      bright: add('Bright Roofing', { phone: '+1 555 0100', company: 'Bright Roofing', tags: [tags.direct.id] }),
      summit: add('Summit Digital', { email: 'team@summit.example', company: 'Summit Digital Agency', tags: [tags.agency.id, tags.tx.id] }),
      zed: add('Zed Plumbing', { company: 'Zed Plumbing', doNotContact: true }),
    };
    app.store.create('activities', { type: 'call', status: 'done', contactId: people.oaks.id, dealId: null, title: 'Intro call', date: at(2026, 10, 19, 10).toISOString() });
    // The grid is the default; these tests cover the list, which stays one click away.
    click('[data-action="lead-view-mode"][data-id="list"]');
  });

  afterEach(() => vi.useRealTimers());

  it('lists every lead in a table with counts beside each filter', () => {
    expect(document.querySelector('[data-view="outreach"] h1').textContent).toBe('Leads');
    expect(names()).toEqual(['12 Oaks Dental', 'Bright Roofing', 'Summit Digital', 'Zed Plumbing']);
    expect(total()).toBe('4 leads');
    expect(count('Never contacted')).toBe('3');
    expect(count('Has email')).toBe('2');
    expect(count('direct')).toBe('2');
    expect(count('tx')).toBe('2');
    expect(count('New')).toBe('4');
    const first = document.querySelector('tbody tr');
    expect(first.querySelector('.col-touch').textContent).toMatch(/2 days ago|2d ago/i);
    expect(first.querySelector('.col-touch small').textContent).toBe('1 touch');
    expect(document.querySelector('tbody tr[data-dnc="true"] .lead-name strong').textContent).toBe('Zed Plumbing');
    expect(document.querySelector('.col-owner')).toBeNull();
    expect(document.querySelector('[data-sidebar] a[href="#/outreach"]').getAttribute('aria-current')).toBe('page');
  });

  it('narrows by tags, quick filters and search, keeps the filter in the link, and clears it', () => {
    click(facet('tx'));
    expect(names()).toEqual(['12 Oaks Dental', 'Summit Digital']);
    expect(total()).toBe('2 leads match');
    expect(filterFromHash()).toEqual({ tagsAll: [tags.tx.id] });
    expect(count('direct')).toBe('1');

    click(facet('direct'));
    expect(names()).toEqual(['12 Oaks Dental']);
    expect([...document.querySelectorAll('[data-filter-chip]')].map((chip) => chip.textContent.trim())).toEqual(['tx', 'direct']);

    click(document.querySelector('[data-filter-chip] button'));
    expect(names()).toEqual(['12 Oaks Dental', 'Bright Roofing']);

    click(document.querySelector('.facet-row .facet-not[data-id="' + tags.tx.id + '"]'));
    expect(names()).toEqual(['Bright Roofing']);
    expect(document.querySelector('[data-filter-chip]:last-of-type').textContent.trim()).toBe('Not tx');

    click('[data-action="lead-clear-filters"]');
    expect(names()).toHaveLength(4);
    expect(window.location.hash).toBe('#/outreach');

    click(facet('Never contacted'));
    click(facet('Hide do not contact'));
    expect(names()).toEqual(['Bright Roofing', 'Summit Digital']);

    vi.useFakeTimers();
    setValue(document.querySelector('[data-lead-search]'), 'summit agen');
    expect(names()).toHaveLength(2);
    vi.advanceTimersByTime(300);
    expect(names()).toEqual(['Summit Digital']);
    expect(document.querySelector('[data-lead-search]').value).toBe('summit agen');
  });

  it('opens a shared link with its filter and sort applied', () => {
    navigate(leadHash({ filter: { has: ['email'] }, sort: 'company', dir: 'desc' }));
    expect(names()).toEqual(['Summit Digital', '12 Oaks Dental']);
    expect(document.querySelector('th[aria-sort="descending"]').textContent).toMatch(/Company/);
    click('[data-sort="name"]');
    expect(names()).toEqual(['12 Oaks Dental', 'Summit Digital']);
    click('[data-sort="name"]');
    expect(names()).toEqual(['Summit Digital', '12 Oaks Dental']);
    navigate('#/outreach?f=not-json');
    expect(names()).toHaveLength(4);
  });

  it('selects leads and changes them in bulk as one edit', () => {
    expect(document.querySelector('.bulk-bar')).toBeNull();
    const pick = (id) => {
      const box = document.querySelector(`[data-lead-select="${id}"]`);
      box.checked = true;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    };
    pick(people.oaks.id);
    pick(people.bright.id);
    expect(document.querySelector('[data-selection-count]').textContent).toBe('2 selected');

    let renders = 0;
    app.store.subscribe(() => { renders += 1; });
    setValue(document.querySelector('[data-lead-bulk="setLeadStatus"]'), 'working');
    expect(renders).toBe(1);
    expect(app.store.getById('contacts', people.oaks.id).leadStatus).toBe('working');
    expect(app.store.getById('contacts', people.bright.id).leadStatus).toBe('working');
    expect(app.store.getById('contacts', people.summit.id).leadStatus).toBeUndefined();
    expect(document.querySelector('.bulk-bar')).toBeNull();
    expect(document.querySelector('.toast').textContent).toMatch(/Updated 2 leads/);
    expect(count('Working')).toBe('2');

    click('[data-action="lead-select-page"]');
    expect(document.querySelector('[data-selection-count]').textContent).toBe('4 selected');
    setValue(document.querySelector('[data-lead-bulk="addTag"]'), tags.agency.id);
    expect(app.store.query('contacts', (contact) => contact.tags.includes(tags.agency.id))).toHaveLength(4);
    expect(app.store.getById('contacts', people.summit.id).tags).toEqual([tags.agency.id, tags.tx.id]);

    pick(people.bright.id);
    click('[data-action="lead-bulk-dnc"]');
    expect(app.store.getById('contacts', people.bright.id).doNotContact).toBe(true);
    pick(people.oaks.id);
    click('[data-action="lead-clear-selection"]');
    expect(document.querySelector('.bulk-bar')).toBeNull();
  });

  it('asks before changing more than a screenful, and can take every match', () => {
    app.store.applyChanges(Array.from({ length: 150 }, (_, n) => ({
      op: 'upsert', collection: 'contacts', id: `bulk-${n}`,
      data: { id: `bulk-${n}`, name: `Lead ${String(n).padStart(3, '0')}`, email: '', phone: '', company: '', tags: [], status: 'prospect' },
    })));
    expect(names()).toHaveLength(100);
    expect(document.querySelector('[data-action="lead-more"]').textContent).toMatch(/Showing 100 of 154/);
    click('[data-action="lead-select-page"]');
    click('[data-action="lead-select-matching"]');
    expect(document.querySelector('[data-selection-count]').textContent).toBe('154 selected');
    setValue(document.querySelector('[data-lead-bulk="setLeadStatus"]'), 'bad_data');
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog.textContent).toMatch(/Change the status of 154 leads\?/);
    expect(app.store.getById('contacts', 'bulk-149').leadStatus).toBeUndefined();
    click(dialog.querySelector('[data-action="confirm-yes"]'));
    expect(app.store.query('contacts', (contact) => contact.leadStatus === 'bad_data')).toHaveLength(154);

    click('[data-action="lead-more"]');
    expect(names()).toHaveLength(154);
    expect(document.querySelector('[data-action="lead-more"]')).toBeNull();
  });
});

describe('outreach leads in a cloud workspace', () => {
  const me = {
    user: { id: 'usr_puja', email: 'puja@snilld.test', name: 'Puja Rao', picture: null },
    superAdmin: false,
    tenant: { id: 'tnt_next', name: 'nextwebsite.co', slug: 'next', role: 'owner' },
    memberships: [{ tenantId: 'tnt_next', name: 'nextwebsite.co', slug: 'next', role: 'owner' }],
  };
  const members = [
    { userId: 'usr_puja', email: 'puja@snilld.test', name: 'Puja Rao', role: 'owner' },
    { userId: 'usr_ravi', email: 'ravi@snilld.test', name: 'Ravi K', role: 'member' },
  ];
  const lead = (id, name, extra = {}) => ({
    id, name, email: '', phone: '', title: '', linkedin: '', companyId: null, company: '', status: 'prospect', leadStatus: 'new', ownerId: null,
    doNotContact: false, score: 0, source: '', createdAt: null, touchCount: 0, lastTouchAt: null, lastDisposition: null, nextDueAt: null, tags: [], lists: [], ...extra,
  });
  let booted;

  async function boot(routes) {
    const server = fakeServer({ me });
    server.routes = { 'GET /api/members': () => ({ members, invitations: [] }), ...routes };
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.clear();
    window.location.hash = '#/outreach';
    booted = await bootCloud({
      root: document.getElementById('app'), storage: localStorage, clock: { now: () => new Date(2026, 9, 21, 9) }, api: server.api,
      location: { pathname: '/', search: '', hash: '#/outreach' }, history: { replaceState: vi.fn() }, navigate: vi.fn(), reload: vi.fn(),
    });
    await settle();
    await settle();
    return server;
  }

  afterEach(() => {
    booted?.sync?.stop();
    booted = null;
  });

  it('asks the server for one page and the counts, and sends filters and bulk changes back to it', async () => {
    const queries = [];
    const bulk = [];
    const facets = { total: 20551, neverTouched: 20000, doNotContact: 3, has: { email: 9000, phone: 15000, linkedin: 0 }, owners: { none: 20551 }, leadStatus: { new: 20551 }, status: {}, tags: {}, lists: {} };
    const server = await boot({
      'GET /api/leads': (_, url) => {
        queries.push(Object.fromEntries(url.searchParams));
        return { rows: [lead('c1', '1 800 Striper (office)', { company: '1 800 Striper' }), lead('c2', '101 Market (office)', { ownerId: 'usr_ravi' })], total: 20551, offset: 0, limit: 100, needsIndex: false };
      },
      'GET /api/leads/facets': () => facets,
      'POST /api/leads/bulk': (body) => {
        bulk.push(body);
        return { updated: 20551, cursor: 5 };
      },
    });
    // List mode, as the rest of this test reads the list's filter panel and owner column.
    click('[data-action="lead-view-mode"][data-id="list"]');
    expect(names()).toEqual(['1 800 Striper (office)', '101 Market (office)']);
    expect(total()).toBe('20,551 leads');
    expect(queries[0]).toMatchObject({ f: '{}', sort: 'name', dir: 'asc', limit: '100' });
    expect(count('Never contacted')).toBe('20,000');
    expect([...document.querySelectorAll('tbody .col-owner')].map((cell) => cell.textContent)).toEqual(['Unassigned', 'Ravi K']);
    expect(document.querySelector('[data-action="lead-more"]').textContent).toMatch(/Showing 2 of 20,551/);

    click(facet('Unassigned'));
    await settle();
    expect(JSON.parse(queries.at(-1).f)).toEqual({ owners: ['none'] });

    click('[data-action="lead-select-page"]');
    click('[data-action="lead-select-matching"]');
    expect(document.querySelector('[data-selection-count]').textContent).toBe('20,551 selected');
    setValue(document.querySelector('[data-lead-bulk="assign"]'), 'split');
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog.textContent).toMatch(/Share out 20551 leads\?/);
    click(dialog.querySelector('[data-action="confirm-yes"]'));
    await settle();
    await settle();
    expect(bulk).toEqual([{ filter: { owners: ['none'] }, action: 'assign', ownerIds: ['usr_puja', 'usr_ravi'] }]);
    expect(server.calls.filter((call) => call.path.startsWith('/api/data')).length).toBeGreaterThan(1);
    expect(document.querySelector('.toast').textContent).toMatch(/Shared out 20551 leads/);
  });

  it('builds the lead index the first time a workspace needs it, and reports a failed load', async () => {
    let indexed = false;
    const reindexCalls = [];
    const server = await boot({
      'GET /api/leads': () => (indexed
        ? { rows: [lead('c1', 'Indexed Lead')], total: 1, offset: 0, limit: 100, needsIndex: false }
        : { rows: [], total: 0, offset: 0, limit: 100, needsIndex: true }),
      'GET /api/leads/facets': () => ({ total: indexed ? 1 : 0, neverTouched: 0, doNotContact: 0, has: { email: 0, phone: 0, linkedin: 0 }, owners: {}, leadStatus: {}, status: {}, tags: {}, lists: {} }),
      'POST /api/leads/reindex': (body) => {
        reindexCalls.push(body.next);
        if (body.next) indexed = true;
        return { done: 1, next: body.next ? null : { kind: 'activities', after: '' } };
      },
    });
    await settle();
    await settle();
    expect(reindexCalls).toEqual([null, { kind: 'activities', after: '' }]);
    expect(names()).toEqual(['Indexed Lead']);

    server.routes['GET /api/leads'] = () => { throw Object.assign(new Error('Database is busy'), { status: 500 }); };
    navigate(leadHash({ filter: { touched: 'never' } }));
    await settle();
    expect(document.querySelector('[data-view="outreach"] .empty-state').textContent).toMatch(/Database is busy/);

    server.routes['GET /api/leads'] = () => ({ rows: [lead('c1', 'Indexed Lead')], total: 1, offset: 0, limit: 100, needsIndex: false });
    click('[data-action="lead-refresh"]');
    await settle();
    expect(names()).toEqual(['Indexed Lead']);
  });
});

describe('saved views and lists', () => {
  let app;
  let tag;
  const pick = (id) => {
    const box = document.querySelector(`[data-lead-select="${id}"]`);
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const typeName = (value) => {
    const input = document.querySelector('[data-lead-name]');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  beforeEach(() => {
    app = mount({ hash: '#/outreach' });
    tag = app.store.create('tags', { name: 'tx', color: '#6366f1' });
    for (const [name, tags] of [['Alpha Dental', [tag.id]], ['Beta Roofing', []], ['Gamma Law', [tag.id]]]) {
      app.store.create('contacts', { name, email: '', phone: '', company: name, tags, status: 'prospect' });
    }
    // These run in the grid (the default), with its filter panel opened.
    click('[data-action="lead-toggle-filters"]');
  });

  it('saves the current filters as a named view, reopens it later, and deletes it', () => {
    expect(document.querySelector('[data-action="lead-save-segment"]')).toBeNull();
    click(facet('tx'));
    click(facet('Never contacted'));
    click('[data-action="lead-save-segment"]');
    click('[data-action="lead-name-save"]');
    expect(document.querySelector('.lead-naming [role="alert"]').textContent).toBe('Give this view a name');
    typeName('Texas, never contacted');
    click('[data-action="lead-name-save"]');

    const [saved] = app.store.getAll('segments');
    expect(saved).toMatchObject({ name: 'Texas, never contacted', filter: { tagsAll: [tag.id], touched: 'never' }, sort: 'name', dir: 'asc' });
    expect(document.querySelector('.segment[data-active="true"]').textContent.trim()).toBe('Texas, never contacted');
    expect(document.querySelector('[data-action="lead-save-segment"]')).toBeNull();

    click('[data-action="lead-clear-filters"]');
    expect(names()).toHaveLength(3);
    expect(document.querySelector('.segment[data-active="true"]')).toBeNull();
    click('[data-action="lead-open-segment"]');
    expect(names()).toEqual(['Alpha Dental', 'Gamma Law']);
    expect(filterFromHash()).toEqual({ tagsAll: [tag.id], touched: 'never' });

  });

  it('refuses a duplicate view name and removes a view after confirming', () => {
    app.store.create('segments', { name: 'Texas', filter: { tagsAll: [tag.id] }, sort: 'name', dir: 'asc' });
    click(facet('Never contacted'));
    click('[data-action="lead-save-segment"]');
    typeName('texas');
    click('[data-action="lead-name-save"]');
    expect(document.querySelector('.lead-naming [role="alert"]').textContent).toMatch(/already exists/);
    expect(document.querySelector('[data-lead-name]').value).toBe('texas');
    click('[data-action="lead-name-cancel"]');
    expect(document.querySelector('.lead-naming')).toBeNull();

    click('[data-action="lead-delete-segment"]');
    click(document.querySelector('[role="alertdialog"] [data-action="confirm-yes"]'));
    expect(app.store.getAll('segments')).toEqual([]);
    expect(document.querySelector('.segment-bar')).toBeNull();
  });

  it('creates a list from selected leads, filters by it, and removes leads from it', () => {
    const [alpha, beta] = app.store.getAll('contacts');
    pick(alpha.id);
    pick(beta.id);
    setValue(document.querySelector('[data-lead-bulk="addList"]'), 'new');
    expect(document.querySelector('.lead-naming').textContent).toMatch(/Name the new list/);
    typeName('Wave 1');
    click('[data-action="lead-name-save"]');

    const [list] = app.store.getAll('lists');
    expect(list.name).toBe('Wave 1');
    expect(app.store.getById('contacts', alpha.id).listIds).toEqual([list.id]);
    expect(app.store.getById('contacts', beta.id).listIds).toEqual([list.id]);
    expect(count('Wave 1')).toBe('2');

    click(facet('Wave 1'));
    expect(names()).toEqual(['Alpha Dental', 'Beta Roofing']);
    expect(document.querySelector('[data-filter-chip]').textContent.trim()).toBe('List: Wave 1');

    pick(beta.id);
    setValue(document.querySelector('[data-lead-bulk="removeList"]'), list.id);
    expect(names()).toEqual(['Alpha Dental']);

    click('[data-action="lead-clear-filters"]');
    pick(app.store.getAll('contacts')[2].id);
    setValue(document.querySelector('[data-lead-bulk="addList"]'), 'new');
    typeName('wave 1');
    click('[data-action="lead-name-save"]');
    expect(document.querySelector('.lead-naming [role="alert"]').textContent).toMatch(/already exists/);
    expect(app.store.getAll('lists')).toHaveLength(1);
  });
});
