import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootCloud } from '../../js/boot.js';
import { Store } from '../../js/store.js';
import { cacheKey, createSync } from '../../js/sync.js';
import { fakeServer, manualTimers, settle } from '../helpers/fake-server.js';
import { click } from '../helpers/mount.js';

const text = (selector) => document.querySelector(selector).textContent.replace(/\s+/g, ' ').trim();
const record = (collection, data, extra = {}) => ({ collection, id: data.id, version: 1, deleted: false, data, ...extra });
const lead = (id, name, extra = {}) => ({ id, name, email: '', phone: '', company: '', companyId: null, tags: [], status: 'prospect', ...extra });

describe('sync in a working-set workspace', () => {
  function scripted(responses, extra = {}) {
    const calls = [];
    const api = {
      calls,
      get: async (path) => {
        calls.push(path);
        if (path.startsWith('/api/leads/')) return extra.lead(path);
        return responses.shift();
      },
      post: async () => ({ cursor: 9, results: [], rejected: [], conflicts: [] }),
    };
    localStorage.clear();
    const sync = createSync({ api, storage: localStorage, tenantId: 'tnt_x', timers: manualTimers(), win: null, isOnline: () => true });
    const store = new Store({ storage: localStorage, clock: { now: () => new Date(2026, 9, 21) }, storageKey: cacheKey('tnt_x'), recorder: sync.record });
    sync.attach(store);
    return { api, sync, store };
  }

  it('remembers the scope, drops leads the server evicts, and tells the server what it holds', async () => {
    const { api, sync, store } = scripted([
      { mode: 'snapshot', scope: 'working', cursor: 5, next: null, settings: null, records: [record('contacts', lead('a', 'Worked')), record('contacts', lead('b', 'Also worked')), record('companies', { id: 'co', name: 'Co' })] },
      {
        mode: 'delta', scope: 'working', cursor: 6, next: null, settings: null,
        records: [
          { collection: 'contacts', id: 'b', version: 2, deleted: true, evicted: true, data: null },
          { collection: 'contacts', id: 'never-had', version: 4, deleted: true, evicted: true, data: null },
          record('contacts', lead('c', 'Newly worked')),
        ],
      },
    ]);
    expect(sync.scope()).toBe('full');
    sync.start();
    await sync.ready;
    expect(sync.scope()).toBe('working');
    expect(store.getAll('contacts').map((item) => item.name)).toEqual(['Worked', 'Also worked']);

    await sync.pull();
    expect(store.getAll('contacts').map((item) => item.name)).toEqual(['Worked', 'Newly worked']);
    expect(api.calls).toEqual(['/api/data?limit=5000&scope=auto', '/api/data?limit=5000&scope=auto&since=5&have=working']);
    sync.stop();
  });

  it('keeps a lead the user opened, refreshing it when the server would otherwise evict it', async () => {
    let name = 'Opened Lead';
    const { sync, store } = scripted([
      { mode: 'snapshot', scope: 'working', cursor: 5, next: null, settings: null, records: [] },
      {
        mode: 'delta', scope: 'working', cursor: 6, next: null, settings: null,
        records: [
          { collection: 'contacts', id: 'x', version: 2, deleted: true, evicted: true, data: null },
          { collection: 'companies', id: 'co-x', version: 2, deleted: true, evicted: true, data: null },
        ],
      },
    ], { lead: () => ({ records: [record('contacts', lead('x', name, { companyId: 'co-x' })), record('companies', { id: 'co-x', name: 'X Co' })] }) });
    sync.start();
    await sync.ready;
    await sync.adopt('x');
    expect(store.getById('contacts', 'x').name).toBe('Opened Lead');
    expect(store.getById('companies', 'co-x').name).toBe('X Co');

    name = 'Opened Lead (edited by a teammate)';
    await sync.pull();
    await settle();
    expect(store.getById('contacts', 'x').name).toBe('Opened Lead (edited by a teammate)');
    expect(store.getById('companies', 'co-x')).not.toBeNull();
    sync.stop();
  });
});

describe('a large cloud workspace in the app', () => {
  const me = {
    user: { id: 'usr_puja', email: 'puja@snilld.test', name: 'Puja Rao', picture: null },
    superAdmin: false,
    tenant: { id: 'tnt_next', name: 'nextwebsite.co', slug: 'next', role: 'owner' },
    memberships: [{ tenantId: 'tnt_next', name: 'nextwebsite.co', slug: 'next', role: 'owner' }],
  };
  const row = (id, name) => ({
    id, name, email: '', phone: '', title: '', linkedin: '', companyId: null, company: '', status: 'prospect', leadStatus: 'new', ownerId: null,
    doNotContact: false, score: 0, source: '', createdAt: null, touchCount: 0, lastTouchAt: null, lastDisposition: null, nextDueAt: null, tags: [], lists: [],
  });
  const noFacets = { total: 2, neverTouched: 2, doNotContact: 0, has: { email: 0, phone: 0, linkedin: 0 }, owners: {}, leadStatus: {}, status: {}, tags: {}, lists: {} };
  let booted;

  async function boot(hash, routes = {}) {
    const server = fakeServer({ me });
    server.scope = 'working';
    server.seed('contacts', lead('worked', 'Worked Lead', { leadStatus: 'working' }));
    server.routes = {
      'GET /api/members': () => ({ members: [{ userId: 'usr_puja', email: 'puja@snilld.test', name: 'Puja Rao', role: 'owner' }], invitations: [] }),
      'GET /api/leads': () => ({ rows: [row('worked', 'Worked Lead'), row('remote', 'Remote Lead')], total: 2, offset: 0, limit: 100, needsIndex: false }),
      'GET /api/leads/facets': () => noFacets,
      'GET /api/leads/remote': () => ({ records: [record('contacts', lead('remote', 'Remote Lead', { email: 'remote@x.example' }))] }),
      ...routes,
    };
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.clear();
    window.location.hash = hash;
    booted = await bootCloud({
      root: document.getElementById('app'), storage: localStorage, clock: { now: () => new Date(2026, 9, 21, 9) }, api: server.api,
      location: { pathname: '/', search: '', hash }, history: { replaceState: vi.fn() }, navigate: vi.fn(), reload: vi.fn(),
    });
    await settle();
    await settle();
    return server;
  }

  afterEach(() => {
    booted?.sync?.stop();
    booted = null;
  });

  it('explains the shorter Roster and opens a lead that is not on the device', async () => {
    const server = await boot('#/roster');
    expect(text('[data-partial-note]')).toMatch(/shows the people your team is working/);
    expect(document.querySelectorAll('[data-view="roster"] [data-contact-id]').length).toBe(1);

    click('[data-partial-note] [data-action="lead-tab"]');
    await settle();
    expect(window.location.hash).toBe('#/outreach');
    expect(booted.store.getById('contacts', 'remote')).toBeNull();
    click('tbody tr[data-lead-id="remote"] [data-action="lead-open"]');
    await settle();
    expect(server.calls.some((call) => call.path === '/api/leads/remote')).toBe(true);
    expect(booted.store.getById('contacts', 'remote').email).toBe('remote@x.example');
    expect(window.location.hash).toBe('#/roster?contact=remote');
    expect(text('[data-panel="contact"] h2')).toBe('Remote Lead');
  });

  it('checks an import against the server, keeps new leads off the device, and undoes on the server', async () => {
    const lookups = [];
    const undone = [];
    const server = await boot('#/outreach?tab=import', {
      'POST /api/leads/lookup': (body) => {
        lookups.push(body);
        return { records: [record('contacts', lead('server-only', 'Existing Person', { email: 'existing@x.example' })), record('companies', { id: 'co-acme', name: 'Acme Dental', website: '', industry: '' })] };
      },
      'POST /api/leads/undo-import': (body) => {
        undone.push(body.batchId);
        return { removed: 1, kept: 0, companies: 0, cursor: 9 };
      },
    });
    const input = document.querySelector('[data-import-file]');
    const transfer = new DataTransfer();
    transfer.items.add(new File(['Name,Email,Company\nExisting Person,existing@x.example,Acme Dental\nBrand New,new@y.example,Acme Dental'], 'list.csv', { type: 'text/csv' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const step = () => document.querySelector('[data-import-step]').dataset.importStep;
    await vi.waitFor(() => expect(step()).toBe('map'));
    click('[data-action="import-preview"]');
    await vi.waitFor(() => expect(step()).toBe('preview'));

    expect(lookups).toEqual([{ emails: ['existing@x.example', 'new@y.example'], names: ['Existing Person', 'Brand New'], companies: ['Acme Dental'] }]);
    expect(text('[data-import-count="created"] strong')).toBe('1');
    expect(text('[data-import-count="updated"] strong')).toBe('1');
    expect(text('[data-import-count="companies"] strong')).toBe('0');

    click('[data-action="import-apply"]');
    await vi.waitFor(() => expect(step()).toBe('done'));
    const pushed = server.calls.filter((call) => call.path === '/api/changes').flatMap((call) => call.body.ops).filter((op) => op.collection === 'contacts');
    expect(pushed.map((op) => [op.data.name, op.data.companyId])).toEqual([['Existing Person', 'co-acme'], ['Brand New', 'co-acme']]);
    expect(server.live('contacts').map((item) => item.name).sort()).toEqual(['Brand New', 'Existing Person', 'Worked Lead']);
    expect(booted.store.getAll('contacts').map((item) => item.name)).toEqual(['Worked Lead']);

    click('[data-action="import-reset"]');
    click('[data-action="import-undo"]');
    expect(text('[role="alertdialog"]')).toMatch(/removes the leads added from list\.csv that nobody has worked since/);
    click(document.querySelector('[role="alertdialog"] [data-action="confirm-yes"]'));
    await settle();
    await settle();
    expect(undone).toHaveLength(1);
    expect(booted.store.getSettings().imports[0]).toMatchObject({ removed: 1 });
  });

  it('exports the whole workspace from the server, not just what is on the device', async () => {
    const server = await boot('#/settings');
    server.scope = 'full';
    server.seed('contacts', lead('server-only', 'Not On Device'));
    server.scope = 'working';
    click('[data-action="export"]');
    await settle();
    await settle();
    const exported = JSON.parse(document.querySelector('a[download]').dataset.export);
    expect(exported.contacts.map((item) => item.name).sort()).toEqual(['Not On Device', 'Worked Lead']);
    expect(server.calls.some((call) => call.path === '/api/data?limit=5000')).toBe(true);
  });
});
