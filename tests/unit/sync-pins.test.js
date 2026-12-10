import { beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../../js/store.js';
import { cacheKey, createSync } from '../../js/sync.js';
import { manualTimers, settle } from '../helpers/fake-server.js';

const lead = (id, name) => ({ id, name, email: '', phone: '', company: '', companyId: null, tags: [], status: 'prospect' });
const page = (mode, cursor, records) => ({ mode, scope: 'working', cursor, next: null, settings: null, records });
const evict = (id) => ({ collection: 'contacts', id, version: 2, deleted: true, evicted: true, data: null });

function boot(responses, { fetched = [] } = {}) {
  const timers = manualTimers();
  const api = {
    get: async (path) => {
      if (path.startsWith('/api/leads/')) {
        const id = decodeURIComponent(path.split('/').pop());
        fetched.push(id);
        return { records: [{ collection: 'contacts', id, version: 2, deleted: false, data: lead(id, `Server copy of ${id}`) }] };
      }
      return responses.shift();
    },
    post: async (path, body) => ({ cursor: 6, rejected: [], conflicts: [], results: body.ops.map((op) => ({ collection: op.collection, id: op.id, version: 1 })) }),
  };
  const sync = createSync({ api, storage: localStorage, tenantId: 'tnt_x', timers, win: null, isOnline: () => true });
  const store = new Store({ storage: localStorage, clock: { now: () => new Date(2026, 9, 21) }, storageKey: cacheKey('tnt_x'), recorder: sync.record });
  sync.attach(store);
  return { sync, store, timers, fetched };
}

beforeEach(() => localStorage.clear());

describe('leads a device keeps in a large workspace', () => {
  it('keeps a lead the user added by hand when the server stops sending it', async () => {
    const { sync, store, timers, fetched } = boot([page('snapshot', 5, [])]);
    sync.start();
    await sync.ready;
    const created = store.create('contacts', { name: 'Walk-in Lead', status: 'prospect' });
    timers.runAll();
    await settle();

    // The server sees an untouched lead and tells this device to drop it.
    const second = boot([page('delta', 6, [evict(created.id)])], { fetched });
    second.sync.start();
    await second.sync.ready;
    await settle();
    expect(fetched).toEqual([created.id]);
    expect(second.store.getAll('contacts').map((item) => item.id)).toEqual([created.id]);
    sync.stop();
    second.sync.stop();
  });

  it('remembers kept leads across a reload and brings them back after a fresh snapshot', async () => {
    const first = boot([page('snapshot', 5, [])]);
    first.sync.start();
    await first.sync.ready;
    await first.sync.adopt('opened-1');
    first.sync.stop();
    localStorage.removeItem(cacheKey('tnt_x'));
    localStorage.removeItem('nexus:t:tnt_x:sync');

    const again = boot([page('snapshot', 9, [{ collection: 'contacts', id: 'w1', version: 1, deleted: false, data: lead('w1', 'Worked') }])]);
    again.sync.start();
    await again.sync.ready;
    await settle();
    expect(again.fetched).toEqual(['opened-1']);
    expect(again.store.getAll('contacts').map((item) => item.id).sort()).toEqual(['opened-1', 'w1']);
    again.sync.stop();
  });

  it('forgets a kept lead once it is deleted', async () => {
    const { sync, store } = boot([page('snapshot', 5, [])]);
    sync.start();
    await sync.ready;
    const created = store.create('contacts', { name: 'Mistake' });
    expect(JSON.parse(localStorage.getItem('nexus:t:tnt_x:sync:pins'))).toEqual([created.id]);
    store.delete('contacts', created.id);
    expect(JSON.parse(localStorage.getItem('nexus:t:tnt_x:sync:pins'))).toEqual([]);
    sync.stop();
  });
});

describe('paging through a pull', () => {
  it('starts again from a snapshot when the workspace changes kind between pages', async () => {
    const rec = (id) => ({ collection: 'contacts', id, version: 1, deleted: false, data: lead(id, id) });
    localStorage.setItem('nexus:t:tnt_x:sync', JSON.stringify({ cursor: 5, versions: {}, scope: 'full', lastSyncedAt: null }));
    const responses = [
      { mode: 'delta', scope: 'full', cursor: 6, next: 'p2', settings: null, records: [rec('a')] },
      { mode: 'snapshot', scope: 'working', cursor: 9, next: 'p2', settings: null, records: [rec('b')] },
      { mode: 'snapshot', scope: 'working', cursor: 9, next: null, settings: null, records: [rec('c')] },
    ];
    const { sync, store } = boot(responses);
    sync.start();
    expect(await sync.ready).toBe(true);
    expect(store.getAll('contacts').map((item) => item.id)).toEqual(['c']);
    expect(sync.scope()).toBe('working');
    sync.stop();
  });

  it('gives up instead of looping when the server keeps handing back the same page link', async () => {
    const stuck = { mode: 'snapshot', scope: 'full', cursor: 3, next: 'same', settings: null, records: [] };
    const { sync } = boot([stuck, stuck, stuck, stuck]);
    sync.start();
    expect(await sync.ready).toBe(false);
    sync.stop();
  });
});
