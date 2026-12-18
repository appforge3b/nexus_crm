import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bootCloud } from '../../js/boot.js';
import { ApiError } from '../../js/api.js';
import { LEADS_VIEW_KEY } from '../../js/lead-columns.js';
import { leadHash } from '../../js/outreach.js';
import { fakeServer, settle } from '../helpers/fake-server.js';
import { click, mount, navigate, setValue } from '../helpers/mount.js';

/** A storage that outlives a remount (the mount helper clears localStorage). */
function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
    clear: () => data.clear(),
    key: (index) => [...data.keys()][index] ?? null,
    get length() { return data.size; },
  };
}

const headers = () => [...document.querySelectorAll('.lead-table[data-density="grid"] thead th')].map((th) => th.textContent.replace(/[↑↓]/g, '').trim());
const names = () => [...document.querySelectorAll('[data-view="outreach"] tbody tr .lead-name strong')].map((el) => el.textContent);
const saved = (storage) => JSON.parse(storage.getItem(LEADS_VIEW_KEY));
const cell = (id, cls) => document.querySelector(`tr[data-lead-id="${id}"] .${cls}`);
const choose = (id, on = true) => {
  const box = document.querySelector(`[data-lead-column="${id}"]`);
  box.checked = on;
  box.dispatchEvent(new Event('change', { bubbles: true }));
};

describe('the leads grid in a local workspace', () => {
  let app;
  let storage;
  let people;
  let tag;
  const width = window.innerWidth;

  function start(initial = {}) {
    storage = memoryStorage(initial);
    app = mount({ hash: '#/outreach', storage });
    tag = app.store.create('tags', { name: 'tx', color: '#6366f1' });
    const company = app.store.create('companies', { name: 'Oaks Dental Group', website: 'oaksdental.example', industry: 'Dental' });
    const campaign = app.store.create('campaigns', { name: '504 wave 1', status: 'active', steps: [{ dayOffset: 0, channel: 'email' }, { dayOffset: 3, channel: 'call' }] });
    const add = (name, extra = {}) => app.store.create('contacts', { name, email: '', phone: '', company: '', title: '', tags: [], notes: '', status: 'prospect', source: '', ...extra });
    people = {
      oaks: add('12 Oaks Dental', {
        email: 'hello@12oaks.example', phone: '+1 555 0101', title: 'Practice manager', company: 'Oaks Dental Group', companyId: company.id, tags: [tag.id], score: 82,
        fields: { State: 'TX', City: 'Austin', 'Site signals': '3 PDF form(s); accessibility overlay widget; junk', 'Site platform': 'WordPress' },
        outreach: { [campaign.id]: { step: 1, state: 'active', nextDueAt: '2026-10-22' } },
      }),
      bright: add('Bright Roofing', { phone: '+1 555 0100', company: 'Bright Roofing' }),
      zed: add('Zed Plumbing', { company: 'Zed Plumbing', doNotContact: true }),
    };
  }

  afterEach(() => {
    window.innerWidth = width;
  });

  it('is the default: one line per lead, the default columns, frozen select and Lead, and a keyed scroller', () => {
    start();
    const table = document.querySelector('.lead-table');
    expect(table.dataset.density).toBe('grid');
    expect(headers()).toEqual(['', 'Lead', 'Score', 'Company', 'Email', 'Status', 'Phone', 'Title', 'Website']);
    expect([...document.querySelectorAll('thead th.frozen')].map((th) => th.className)).toEqual(['col-check frozen', 'col-name frozen']);
    expect(document.querySelectorAll('tbody td.frozen')).toHaveLength(6);
    expect(document.querySelector('.lead-grid-wrap').dataset.scrollKey).toBe('leads-grid');
    expect(names()).toEqual(['12 Oaks Dental', 'Bright Roofing', 'Zed Plumbing']);
    // No avatar and no second line in a grid row.
    expect(document.querySelector('tbody .avatar')).toBeNull();
    expect(document.querySelector('tbody .lead-name small')).toBeNull();
    const oaks = people.oaks.id;
    expect(cell(oaks, 'col-score').textContent).toBe('82');
    expect(cell(oaks, 'col-email').textContent).toBe('hello@12oaks.example');
    expect(cell(oaks, 'col-title').querySelector('span').getAttribute('title')).toBe('Practice manager');
    const site = cell(oaks, 'col-website').querySelector('a');
    expect(site.getAttribute('href')).toBe('https://oaksdental.example');
    expect(site.getAttribute('target')).toBe('_blank');
    expect(site.getAttribute('rel')).toContain('noopener');
    expect(document.querySelectorAll('[data-action="lead-sort"]')).toHaveLength(3);
    expect(document.querySelector('th[aria-sort] [data-sort="name"]')).not.toBeNull();
    // The filter panel starts closed.
    expect(document.querySelector('.lead-rail')).toBeNull();
    expect(document.querySelector('[data-view="outreach"]').dataset.leadView).toBe('grid');
  });

  it('switches to the list and back, and remembers the choice on this device', () => {
    start();
    click('[data-action="lead-view-mode"][data-id="list"]');
    expect(document.querySelector('.lead-table').dataset.density).toBeUndefined();
    expect(document.querySelector('.lead-rail')).not.toBeNull();
    expect(document.querySelector('tbody .lead-name small')).not.toBeNull();
    expect(saved(storage).mode).toBe('list');

    app = mount({ hash: '#/outreach', storage });
    expect(document.querySelector('[data-view="outreach"]').dataset.leadView).toBe('list');
    click('[data-action="lead-view-mode"][data-id="grid"]');
    expect(document.querySelector('.lead-table').dataset.density).toBe('grid');
    expect(saved(storage).mode).toBe('grid');
  });

  it('adds and removes columns from the picker, fills them from the lead details, and remembers them', () => {
    start();
    click('[data-action="lead-columns"]');
    expect(document.querySelector('[data-region="column-picker"]')).not.toBeNull();
    // Owner is only offered in a shared workspace.
    expect(document.querySelector('[data-lead-column="owner"]')).toBeNull();
    for (const id of ['state', 'city', 'signals', 'platform', 'campaignStep', 'type', 'tags', 'lastContact', 'touches']) choose(id);
    choose('phone', false);
    expect(headers()).toEqual(['', 'Lead', 'Score', 'Company', 'Email', 'Status', 'Title', 'Website', 'Type', 'State', 'City', 'Seen on site', 'Platform', 'Campaign step', 'Last contact', 'Touches', 'Tags']);
    const oaks = people.oaks.id;
    expect(cell(oaks, 'col-state').textContent).toBe('TX');
    expect(cell(oaks, 'col-city').textContent).toBe('Austin');
    expect(cell(oaks, 'col-signals').textContent).toBe('overlay · 3 PDF');
    expect(cell(oaks, 'col-platform').textContent).toBe('WordPress');
    expect(cell(oaks, 'col-type').textContent).toBe('Dental');
    expect(cell(oaks, 'col-campaign').textContent).toBe('504 wave 1 · step 2 of 2 · due 2026-10-22');
    expect(cell(oaks, 'col-tags').textContent).toBe('tx');
    expect(cell(people.bright.id, 'col-touch').textContent).toBe('Never');
    expect(saved(storage).columns).toEqual(['title', 'website', 'state', 'city', 'signals', 'platform', 'campaignStep', 'type', 'tags', 'lastContact', 'touches']);

    app = mount({ hash: '#/outreach', storage });
    expect(headers()).toContain('Seen on site');
    expect(headers()).not.toContain('Phone');
    click('[data-action="lead-columns"]');
    click('[data-action="lead-columns-reset"]');
    expect(headers()).toEqual(['', 'Lead', 'Score', 'Company', 'Email', 'Status', 'Phone', 'Title', 'Website']);
  });

  it('ignores column ids this version does not know', () => {
    start({ [LEADS_VIEW_KEY]: JSON.stringify({ mode: 'grid', columns: ['state', 'removed-column', 'lead'], filtersOpen: false }) });
    expect(headers()).toEqual(['', 'Lead', 'Score', 'Company', 'Email', 'Status', 'State']);
  });

  it('keeps the filter panel behind a Filters button that counts the active filters', () => {
    start();
    expect(document.querySelector('[data-filter-count]')).toBeNull();
    navigate(leadHash({ filter: { tagsAll: [tag.id], touched: 'never', q: 'oaks' } }));
    expect(document.querySelector('[data-filter-count]').textContent).toBe('2');
    expect(document.querySelectorAll('[data-filter-chip]').length).toBe(3);
    click('[data-action="lead-toggle-filters"]');
    expect(document.querySelector('.lead-rail')).not.toBeNull();
    expect(document.querySelector('[data-action="lead-toggle-filters"]').getAttribute('aria-expanded')).toBe('true');
    expect(saved(storage).filtersOpen).toBe(true);
    click('[data-action="lead-toggle-filters"]');
    expect(document.querySelector('.lead-rail')).toBeNull();
  });

  it('edits Status in the cell, one select at a time, and leaves do-not-contact leads alone', () => {
    start();
    const oaks = people.oaks.id;
    click(cell(oaks, 'col-status').querySelector('[data-action="lead-cell-edit"]'));
    expect(document.querySelectorAll('tbody select')).toHaveLength(1);
    setValue(document.querySelector(`[data-lead-cell="status"][data-id="${oaks}"]`), 'working');
    expect(app.store.peek('contacts', oaks).leadStatus).toBe('working');
    expect(document.querySelectorAll('tbody select')).toHaveLength(0);
    expect(cell(oaks, 'col-status').textContent).toContain('Working');
    expect(cell(people.zed.id, 'col-status').querySelector('[data-action="lead-cell-edit"]')).toBeNull();
    expect(cell(people.zed.id, 'col-status').textContent).toContain('Do not contact');
  });

  it('always uses the list on a narrow screen', () => {
    window.innerWidth = 600;
    start();
    expect(document.querySelector('.lead-table').dataset.density).toBeUndefined();
    expect(document.querySelector('[data-action="lead-view-mode"]')).toBeNull();
    window.innerWidth = 1280;
    window.dispatchEvent(new Event('resize'));
    expect(document.querySelector('.lead-table').dataset.density).toBe('grid');
  });
});

describe('the leads grid in a cloud workspace', () => {
  const me = {
    user: { id: 'usr_ravi', email: 'ravi@snilld.test', name: 'Ravi K', picture: null },
    superAdmin: false,
    tenant: { id: 'tnt_next', name: 'nextwebsite.co', slug: 'next', role: 'member' },
    memberships: [{ tenantId: 'tnt_next', name: 'nextwebsite.co', slug: 'next', role: 'member' }],
  };
  const members = [
    { userId: 'usr_puja', email: 'puja@snilld.test', name: 'Puja Rao', role: 'owner' },
    { userId: 'usr_ravi', email: 'ravi@snilld.test', name: 'Ravi K', role: 'member' },
  ];
  const lead = (id, name, extra = {}) => ({
    id, name, email: '', phone: '', title: '', linkedin: '', companyId: null, company: '', status: 'prospect', leadStatus: 'new', ownerId: null,
    doNotContact: false, score: 0, source: '', createdAt: null, touchCount: 0, lastTouchAt: null, lastDisposition: null, nextDueAt: null, tags: [], lists: [], ...extra,
  });
  const facets = { total: 250, neverTouched: 250, doNotContact: 0, has: { email: 0, phone: 0, linkedin: 0 }, owners: {}, leadStatus: {}, status: {}, tags: {}, lists: {} };
  let booted;

  async function boot(routes, layout = null) {
    const server = fakeServer({ me });
    server.routes = { 'GET /api/members': () => ({ members, invitations: [] }), 'GET /api/leads/facets': () => facets, ...routes };
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.clear();
    if (layout) localStorage.setItem(LEADS_VIEW_KEY, JSON.stringify(layout));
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

  beforeEach(() => vi.useRealTimers());

  it('loads past 200 leads a page at a time with offset, appending each page', async () => {
    const all = Array.from({ length: 250 }, (_, n) => lead(`c${String(n).padStart(3, '0')}`, `Lead ${String(n).padStart(3, '0')}`));
    const queries = [];
    await boot({
      'GET /api/leads': (_, url) => {
        const params = Object.fromEntries(url.searchParams);
        queries.push(params);
        const offset = Number(params.offset || 0);
        const limit = Math.min(Number(params.limit), 200);
        // Like the server: asked with count=0, it leaves the total out.
        return { rows: all.slice(offset, offset + limit), total: params.count === '0' ? null : all.length, offset, limit, needsIndex: false };
      },
    });
    expect(names()).toHaveLength(100);
    click('[data-action="lead-more"]');
    await settle();
    expect(names()).toHaveLength(200);
    click('[data-action="lead-more"]');
    await settle();
    expect(names()).toHaveLength(250);
    expect(names().at(-1)).toBe('Lead 249');
    expect(document.querySelector('[data-action="lead-more"]')).toBeNull();
    expect(queries.map((query) => [query.offset || '0', query.limit, query.count ?? ''])).toEqual([['0', '100', ''], ['100', '100', '0'], ['200', '100', '0']]);
  });

  it('keeps the filter counts when only the sort changes, and fetches them again for a new filter', async () => {
    let facetCalls = 0;
    const server = await boot({
      'GET /api/leads': () => ({ rows: [lead('c1', 'Lead 1')], total: 1, offset: 0, limit: 100, needsIndex: false }),
    });
    server.routes['GET /api/leads/facets'] = () => { facetCalls += 1; return facets; };
    click('[data-action="lead-sort"][data-sort="name"]');
    await settle();
    expect(facetCalls).toBe(0);
    click('[data-action="lead-toggle-filters"]');
    await settle();
    expect(facetCalls).toBe(0);
    click('[data-action="lead-toggle-touched"][data-id="never"]');
    await settle();
    expect(facetCalls).toBe(1);
  });

  it('asks for the extra details only while a shown column needs them', async () => {
    const queries = [];
    await boot({
      'GET /api/leads': (_, url) => {
        queries.push(Object.fromEntries(url.searchParams));
        return { rows: [lead('c1', 'Alpha', { website: 'alpha.example', fields: { State: 'GA' } })], total: 1, offset: 0, limit: 100, needsIndex: false };
      },
    }, { mode: 'grid', columns: ['phone'], filtersOpen: false });
    expect(queries.at(-1).extras).toBeUndefined();
    click('[data-action="lead-columns"]');
    choose('state');
    await settle();
    expect(queries.at(-1).extras).toBe('1');
    expect(cell('c1', 'col-state').textContent).toBe('GA');
    click('[data-action="lead-view-mode"][data-id="list"]');
    await settle();
    expect(queries.at(-1).extras).toBeUndefined();
  });

  it('saves Status and Owner edits through the bulk path, and puts the cell back when the server refuses', async () => {
    const bulk = [];
    await boot({
      'GET /api/leads': () => ({ rows: [lead('c1', 'Alpha', { ownerId: 'usr_ravi' }), lead('c2', 'Beta', { doNotContact: true, ownerId: 'usr_puja' })], total: 2, offset: 0, limit: 100, needsIndex: false }),
      'POST /api/leads/bulk': (body) => {
        bulk.push(body);
        if (body.action === 'assign' && body.ownerId === 'usr_puja') throw new ApiError(403, 'forbidden', 'Only workspace admins can assign leads to other people');
        return { updated: 1, cursor: 2 };
      },
    }, { mode: 'grid', columns: ['owner'], filtersOpen: false });

    expect(cell('c1', 'col-owner').textContent.trim()).toBe('Ravi K');
    expect(cell('c2', 'col-owner').querySelector('[data-action="lead-cell-edit"]')).toBeNull();

    click(cell('c1', 'col-status').querySelector('[data-action="lead-cell-edit"]'));
    setValue(document.querySelector('[data-lead-cell="status"][data-id="c1"]'), 'interested');
    await settle();
    await settle();
    expect(bulk[0]).toEqual({ ids: ['c1'], action: 'setLeadStatus', value: 'interested' });
    expect(cell('c1', 'col-status').textContent).toContain('Interested');

    click(cell('c1', 'col-owner').querySelector('[data-action="lead-cell-edit"]'));
    const owner = document.querySelector('[data-lead-cell="owner"][data-id="c1"]');
    expect([...owner.options].map((option) => option.textContent.trim())).toEqual(['Unassigned', 'Puja Rao', 'Ravi K']);
    setValue(owner, 'usr_puja');
    await settle();
    await settle();
    expect(bulk[1]).toEqual({ ids: ['c1'], action: 'assign', ownerId: 'usr_puja' });
    expect([...document.querySelectorAll('.toast')].map((toast) => toast.textContent).join(' ')).toMatch(/Only workspace admins can assign leads to other people/);
    expect(cell('c1', 'col-owner').textContent.trim()).toBe('Ravi K');
    expect(document.querySelectorAll('tbody select')).toHaveLength(0);
  });
});
