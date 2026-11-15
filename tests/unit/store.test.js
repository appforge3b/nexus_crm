import { describe, expect, it } from 'vitest';
import { COLLECTIONS, STORAGE_KEY, Store } from '../../js/store.js';
import { at, frozenClock, memoryStorage } from '../helpers/time.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function setup(storageData) {
  const storage = memoryStorage(storageData);
  const clock = frozenClock(at(2026, 10, 21, 9));
  const store = new Store({ storage, clock, seed: false });
  return { storage, clock, store };
}

describe('Store persistence contract', () => {
  it('uses the single localStorage key and the top-level collections', () => {
    expect(STORAGE_KEY).toBe('nexus_data');
    expect(COLLECTIONS).toEqual(['contacts', 'companies', 'deals', 'activities', 'customers', 'orders', 'tags', 'lists', 'segments', 'campaigns']);
  });

  it('starts from empty collections, version 3, and default settings when nothing is stored', () => {
    const { store, storage } = setup();
    for (const name of COLLECTIONS) expect(store.getAll(name)).toEqual([]);
    const raw = JSON.parse(storage.getItem(STORAGE_KEY));
    expect(raw.version).toBe(3);
    expect(raw.settings.userName).toBe('there');
    expect(raw.settings.currency).toBe('₹');
    expect(raw.settings.stages.map((stage) => stage.id)).toEqual([
      'prospect', 'qualified', 'proposal', 'negotiation', 'closing', 'won', 'lost',
    ]);
  });

  it('creates an entity with a uuid and clock timestamps, and returns a detached copy', () => {
    const { store } = setup();
    const created = store.create('contacts', { name: 'Ravi Krishnan', status: 'prospect' });
    expect(created.id).toMatch(UUID);
    expect(created.createdAt).toBe(at(2026, 10, 21, 9).toISOString());
    expect(created.updatedAt).toBe(created.createdAt);
    expect(created.name).toBe('Ravi Krishnan');
    expect(store.getById('contacts', created.id).status).toBe('prospect');

    created.name = 'Hacked';
    expect(store.getById('contacts', created.id).name).toBe('Ravi Krishnan');
  });

  it('getAll returns a copy that cannot grow or mutate the persisted record', () => {
    const { store, storage, clock } = setup();
    const created = store.create('tags', { name: 'Tech', color: '#6366f1' });
    const all = store.getAll('tags');
    all.push({ id: 'extra' });
    all[0].name = 'Nope';
    expect(store.getAll('tags')).toHaveLength(1);

    const reloaded = new Store({ storage, clock, seed: false });
    expect(reloaded.getById('tags', created.id).name).toBe('Tech');
  });

  it('gets by id, updates without touching id or createdAt, and deletes', () => {
    const { store, clock } = setup();
    const created = store.create('deals', { title: 'Radar', value: 10, stage: 'prospect' });
    expect(store.getById('deals', 'missing')).toBeNull();

    clock.set(at(2026, 10, 22, 9));
    const updated = store.update('deals', created.id, { title: 'Radar v2', value: 12 });
    expect(updated.title).toBe('Radar v2');
    expect(updated.id).toBe(created.id);
    expect(updated.createdAt).toBe(created.createdAt);
    expect(updated.updatedAt).toBe(at(2026, 10, 22, 9).toISOString());
    expect(store.update('deals', 'missing', { title: 'x' })).toBeNull();

    expect(store.delete('deals', created.id)).toBe(true);
    expect(store.getById('deals', created.id)).toBeNull();
    expect(store.delete('deals', created.id)).toBe(false);
  });

  it('queries without mutating and rejects unknown collections', () => {
    const { store } = setup();
    store.create('contacts', { name: 'A', status: 'prospect' });
    store.create('contacts', { name: 'B', status: 'customer' });
    const found = store.query('contacts', (contact) => contact.status === 'customer');
    expect(found.map((contact) => contact.name)).toEqual(['B']);
    expect(() => store.getAll('settings')).toThrow(/unknown collection/i);
    expect(() => store.create('users', {})).toThrow(/unknown collection/i);
  });

  it('notifies subscribers on writes and stops after unsubscribe', () => {
    const { store } = setup();
    const events = [];
    const listener = (event) => events.push(event);
    store.subscribe(listener);

    const created = store.create('orders', { description: 'Renewal', amount: 10, status: 'pending' });
    store.update('orders', created.id, { status: 'completed' });
    store.delete('orders', created.id);
    store.unsubscribe(listener);
    store.create('orders', { description: 'Ignored', amount: 1, status: 'pending' });

    expect(events.map((event) => event.type)).toEqual(['create', 'update', 'delete']);
    expect(events[0]).toMatchObject({ collection: 'orders', id: created.id });
    expect(events[1].id).toBe(created.id);
  });

  it('round-trips export and import, and a bad import leaves existing data alone', () => {
    const { store } = setup();
    const contact = store.create('contacts', { name: 'Priya', status: 'active' });
    const json = store.exportAll();
    const parsed = JSON.parse(json);
    expect(parsed.version).toBe(3);
    expect(parsed.contacts).toHaveLength(1);

    store.create('contacts', { name: 'Other', status: 'prospect' });
    store.importAll(json);
    expect(store.getAll('contacts').map((item) => item.name)).toEqual(['Priya']);
    expect(store.getById('contacts', contact.id).name).toBe('Priya');

    expect(() => store.importAll('{')).toThrow(/invalid/i);
    expect(() => store.importAll(JSON.stringify({ contacts: [] }))).toThrow(/invalid/i);
    expect(store.getAll('contacts')).toHaveLength(1);
  });

  it('persists settings merges and treats an explicit empty document as cleared, not missing', () => {
    const { store, storage, clock } = setup();
    store.updateSettings({ userName: 'Puja', currency: '$' });
    expect(store.getSettings()).toMatchObject({ userName: 'Puja', currency: '$' });

    store.create('contacts', { name: 'Keep', status: 'prospect' });
    store.clearAll();
    expect(store.getAll('contacts')).toEqual([]);
    expect(storage.getItem(STORAGE_KEY)).toBeTruthy();
    expect(store.getSettings().userName).toBe('there');

    const reloaded = new Store({ storage, clock, seed: true });
    expect(reloaded.getAll('contacts')).toEqual([]);
  });

  it('seeds only when the storage key is absent, and recovers from corrupt JSON by seeding', () => {
    const clock = frozenClock(at(2026, 10, 21, 9));
    const empty = memoryStorage();
    const seeded = new Store({ storage: empty, clock, seed: true });
    expect(seeded.getAll('contacts').length).toBeGreaterThanOrEqual(6);
    expect(seeded.getAll('tags').map((tag) => tag.name)).toEqual(expect.arrayContaining(['Enterprise', 'Hot Lead']));

    const corrupt = memoryStorage({ [STORAGE_KEY]: '{' });
    const recovered = new Store({ storage: corrupt, clock, seed: true });
    expect(recovered.getAll('deals').length).toBeGreaterThanOrEqual(10);

    const corruptEmpty = memoryStorage({ [STORAGE_KEY]: '{' });
    const blank = new Store({ storage: corruptEmpty, clock, seed: false });
    expect(blank.getAll('contacts')).toEqual([]);
  });

  it('applies a batch of imported records in one write, and keeps nothing when storage is full', () => {
    const { store, storage } = setup();
    const kept = store.create('contacts', { name: 'Kept' });
    const events = [];
    store.subscribe((event) => events.push(event.type));
    const ops = [
      { op: 'upsert', collection: 'contacts', id: kept.id, data: { ...kept, title: 'CFO' } },
      { op: 'upsert', collection: 'tags', id: 't1', data: { id: 't1', name: 'Enterprise', color: '#6366f1' } },
    ];
    store.applyChanges(ops);
    expect(store.getById('contacts', kept.id).title).toBe('CFO');
    expect(JSON.parse(storage.getItem(STORAGE_KEY)).tags).toHaveLength(1);
    expect(events).toEqual(['import']);

    const setItem = storage.setItem;
    storage.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
    expect(() => store.applyChanges([{ op: 'upsert', collection: 'contacts', id: 'new', data: { id: 'new', name: 'Too many' } }])).toThrow(/out of storage space/);
    storage.setItem = setItem;
    expect(store.getAll('contacts').map((contact) => contact.name)).toEqual(['Kept']);
    expect(events).toEqual(['import']);
  });

  it('resetDemo replaces the document with the demo seed', () => {
    const { store } = setup();
    store.create('contacts', { name: 'Temporary', status: 'inactive' });
    store.resetDemo();
    expect(store.getAll('contacts').some((contact) => contact.name === 'Temporary')).toBe(false);
    expect(store.getAll('contacts').length).toBeGreaterThanOrEqual(6);
    expect(store.getAll('customers').length).toBeGreaterThanOrEqual(2);
  });
});

describe('Store at scale', () => {
  it('runs a transaction as one save and one notification, and keeps lookups right after deletes', () => {
    const { store, storage } = setup();
    const a = store.create('contacts', { name: 'A' });
    const b = store.create('contacts', { name: 'B' });
    const c = store.create('contacts', { name: 'C' });
    const events = [];
    store.subscribe((event) => events.push(event.type));
    let writes = 0;
    const setItem = storage.setItem;
    storage.setItem = (...args) => { writes += 1; return setItem(...args); };

    const result = store.transaction(() => {
      store.delete('contacts', a.id);
      store.update('contacts', c.id, { name: 'C2' });
      store.create('contacts', { name: 'D' });
      return 'done';
    });
    expect(result).toBe('done');
    expect(events).toEqual(['batch']);
    expect(writes).toBe(1);
    expect(store.getById('contacts', a.id)).toBeNull();
    expect(store.getById('contacts', b.id).name).toBe('B');
    expect(store.getById('contacts', c.id).name).toBe('C2');
    expect(store.getAll('contacts').map((item) => item.name)).toEqual(['B', 'C2', 'D']);
    expect(JSON.parse(storage.getItem(STORAGE_KEY)).contacts).toHaveLength(3);

    store.transaction(() => {});
    expect(events).toEqual(['batch']);
    expect(() => store.transaction(() => { store.create('contacts', { name: 'E' }); throw new Error('stop'); })).toThrow('stop');
    expect(events).toEqual(['batch', 'batch']);
  });

  it('peeks at a stored record without copying it, and filters before cloning in query', () => {
    const { store } = setup();
    const created = store.create('contacts', { name: 'Ravi', tags: ['x'] });
    store.create('contacts', { name: 'Priya', tags: [] });
    expect(store.peek('contacts', created.id)).toBe(store.peek('contacts', created.id));
    expect(store.peek('contacts', 'missing')).toBeNull();
    const [found] = store.query('contacts', (item) => item.name === 'Ravi');
    found.tags.push('changed');
    expect(store.peek('contacts', created.id).tags).toEqual(['x']);
  });

  it('stops re-serialising a cloud workspace that no longer fits in localStorage until it is replaced', () => {
    let attempts = 0;
    let full = false;
    const storage = memoryStorage();
    const setItem = storage.setItem;
    storage.setItem = (key, value) => {
      attempts += 1;
      if (full) throw new Error('QuotaExceededError');
      return setItem(key, value);
    };
    const store = new Store({ storage, clock: frozenClock(at(2026, 10, 21, 9)), recorder: () => {} });
    full = true;
    store.create('contacts', { name: 'One' });
    expect(store.persisted).toBe(false);
    const after = attempts;
    store.create('contacts', { name: 'Two' });
    store.update('contacts', store.getAll('contacts')[0].id, { name: 'One b' });
    expect(attempts).toBe(after);
    expect(store.getAll('contacts')).toHaveLength(2);

    full = false;
    store.replaceState({ ...JSON.parse(store.exportAll()) });
    expect(store.persisted).toBe(true);
    store.create('contacts', { name: 'Three' });
    expect(attempts).toBeGreaterThan(after + 1);
  });
});
