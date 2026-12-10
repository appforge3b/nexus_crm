import { beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../../js/store.js';
import { cacheKey, createSync, outboxKey } from '../../js/sync.js';
import { fakeServer, manualTimers, settle } from '../helpers/fake-server.js';

const TENANT = 'tnt_helios';
const clock = { now: () => new Date(2026, 9, 21, 9, 0, 0) };

function boot(server) {
  const timers = manualTimers();
  const sync = createSync({ api: server.api, storage: localStorage, tenantId: TENANT, timers, win: null, isOnline: () => true });
  const store = new Store({ storage: localStorage, clock, storageKey: cacheKey(TENANT), recorder: sync.record });
  sync.attach(store);
  return { sync, store, timers };
}
const queued = () => JSON.parse(localStorage.getItem(outboxKey(TENANT)));

beforeEach(() => localStorage.clear());

describe('telling the server which fields an edit changed', () => {
  it('lists only the fields whose value really changed, and adds to the list until the change is sent', async () => {
    const server = fakeServer();
    server.seed('contacts', { id: 'c1', name: 'Priya Sharma', notes: '', tags: ['t1'], phone: '' });
    const { sync, store, timers } = boot(server);
    sync.start();
    await sync.ready;

    // A form that saves every field: only the one that differs counts.
    store.update('contacts', 'c1', { name: 'Priya Sharma', notes: 'called', tags: ['t1'], phone: '' });
    expect(queued()[0].fields).toEqual(['notes']);
    store.update('contacts', 'c1', { phone: '+91 98000 00000' });
    expect(queued()).toHaveLength(1);
    expect(queued()[0].fields.sort()).toEqual(['notes', 'phone']);

    timers.runAll();
    await settle();
    const sent = server.calls.filter((call) => call.path === '/api/changes').at(-1).body.ops[0];
    expect(sent.fields.sort()).toEqual(['notes', 'phone']);
    expect(sent.data).toMatchObject({ notes: 'called', phone: '+91 98000 00000' });
  });

  it('sends a new record whole, however it is edited before it leaves the device', async () => {
    const server = fakeServer();
    const { sync, store } = boot(server);
    sync.start();
    await sync.ready;
    const created = store.create('contacts', { name: 'Ravi Krishnan' });
    expect(queued()[0].fields).toBeUndefined();
    store.update('contacts', created.id, { notes: 'met at the fair' });
    expect(queued()).toHaveLength(1);
    expect(queued()[0].fields).toBeUndefined();
    expect(queued()[0].data.notes).toBe('met at the fair');
  });
});
