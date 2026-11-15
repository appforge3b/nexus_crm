import { describe, expect, it } from 'vitest';
import { guessMapping, isSuppressed, parseCsv, planImportUndo, planLeadImport, toTable, websiteDomain } from '../../js/lead-import.js';

const now = new Date('2026-11-15T10:00:00.000Z');
let counter = 0;
const options = (extra = {}) => ({ now, newId: () => `id-${++counter}`, batchId: 'batch-1', ...extra });
const emptyState = () => ({ contacts: [], companies: [], tags: [], activities: [], deals: [], customers: [] });
const table = (csv) => {
  const parsed = toTable(parseCsv(csv));
  return { ...parsed, mapping: guessMapping(parsed.headers) };
};

describe('reading a lead file', () => {
  it('parses quoted fields, embedded commas, quotes and line breaks, and either line ending', () => {
    expect(parseCsv('﻿name,notes\r\n"Rao, Asha","said ""call back""\nnext week"\r\n\r\nRavi,\n')).toEqual([
      ['name', 'notes'],
      ['Rao, Asha', 'said "call back"\nnext week'],
      ['Ravi', ''],
    ]);
    expect(parseCsv('a;b\n1;2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('')).toEqual([]);
  });

  it('pads short rows, names blank headers, and guesses what each column holds', () => {
    const parsed = toTable([['Company Name', 'E-mail', '', 'City', 'Phone Number'], ['Acme', 'a@acme.example'], ['', '', '', '', '']]);
    expect(parsed.headers).toEqual(['Company Name', 'E-mail', 'Column 3', 'City', 'Phone Number']);
    expect(parsed.rows).toEqual([['Acme', 'a@acme.example', '', '', '']]);
    expect(guessMapping(parsed.headers)).toEqual(['company', 'email', 'custom', 'custom', 'phone']);
    expect(guessMapping(['First Name', 'Last Name', 'Email', 'Work Email', 'LinkedIn URL', 'Website', 'Title'])).toEqual(['firstName', 'lastName', 'email', 'custom', 'linkedin', 'website', 'title']);
    expect(websiteDomain('https://www.Acme.example/about?x=1')).toBe('acme.example');
  });
});

describe('planning a lead import', () => {
  it('creates leads, companies and tags, and keeps unmapped columns as extra fields', () => {
    const file = table('Name,Email,Company,Website,City,Tags,Phone\nAsha Rao,Asha@Acme.example,Acme Dental,https://acme.example,Austin,"tx; dental",+1 512 555 0101\n,,Bright Roofing,,Dallas,tx,');
    const plan = planLeadImport(file, emptyState(), options({ tagIds: [], listId: 'list-1', ownerId: 'usr_1', source: 'Agency list' }));
    expect(plan.counts).toMatchObject({ rows: 2, created: 2, updated: 0, duplicates: 0, skipped: 0, companies: 2, tags: 2 });
    const byCollection = (name) => plan.ops.filter((op) => op.collection === name).map((op) => op.data);
    expect(byCollection('tags').map((tag) => tag.name)).toEqual(['tx', 'dental']);
    expect(byCollection('companies').map((company) => [company.name, company.domain, company.importBatchId])).toEqual([['Acme Dental', 'acme.example', 'batch-1'], ['Bright Roofing', '', 'batch-1']]);
    const [asha, office] = byCollection('contacts');
    expect(asha).toMatchObject({
      name: 'Asha Rao', email: 'asha@acme.example', phone: '+1 512 555 0101', company: 'Acme Dental', status: 'prospect', leadStatus: 'new',
      ownerId: 'usr_1', listIds: ['list-1'], fields: { City: 'Austin' }, source: 'Agency list', importBatchId: 'batch-1',
    });
    expect(asha.tags).toHaveLength(2);
    expect(asha.companyId).toBe(byCollection('companies')[0].id);
    expect(office).toMatchObject({ name: 'Bright Roofing (office)', email: '', fields: { City: 'Dallas' } });
    expect(plan.sample.map((contact) => contact.name)).toEqual(['Asha Rao', 'Bright Roofing (office)']);
  });

  it('matches people already in the workspace and only fills in what is blank', () => {
    const state = emptyState();
    state.tags.push({ id: 't-old', name: 'vip', color: '#6366f1' });
    state.companies.push({ id: 'co1', name: 'Acme Dental', website: '', industry: '' });
    state.contacts.push(
      { id: 'c1', name: 'Asha Rao', email: 'asha@acme.example', phone: '', title: 'Owner', company: 'Acme Dental', companyId: 'co1', tags: ['t-old'], notes: 'Met at expo' },
      { id: 'c2', name: 'Ravi K', email: '', phone: '(512) 555-0199', company: '', companyId: null, tags: [] },
      { id: 'c3', name: 'Meera Shah', email: '', phone: '', company: 'Acme Dental', companyId: 'co1', tags: [], ownerId: 'usr_9' },
    );
    const file = table([
      'Name,Email,Phone,Title,Company,Website,Notes',
      'A. Rao,ASHA@acme.example,+1 512 555 0101,Dentist,Acme Dental,acme.example,New note',
      'Ravi Kumar,ravi@x.example,512-555-0199,,,,',
      'Meera Shah,,,,acme dental,,',
      'Asha Rao,asha@acme.example,,,,,',
    ].join('\n'));
    const plan = planLeadImport(file, state, options({ tagIds: ['t-new'], ownerId: 'usr_1' }));
    expect(plan.counts).toMatchObject({ created: 0, updated: 3, unchanged: 0, duplicates: 1, companies: 0 });
    const contacts = Object.fromEntries(plan.ops.filter((op) => op.collection === 'contacts').map((op) => [op.id, op.data]));
    expect(contacts.c1).toMatchObject({ name: 'Asha Rao', title: 'Owner', notes: 'Met at expo', phone: '+1 512 555 0101', tags: ['t-old', 't-new'], ownerId: 'usr_1' });
    expect(contacts.c1.importBatchId).toBeUndefined();
    expect(contacts.c2).toMatchObject({ name: 'Ravi K', email: 'ravi@x.example', phone: '(512) 555-0199' });
    expect(contacts.c3).toMatchObject({ ownerId: 'usr_9', tags: ['t-new'] });
    expect(plan.ops.find((op) => op.collection === 'companies').data).toMatchObject({ id: 'co1', website: 'acme.example', domain: 'acme.example' });
    expect(state.contacts[0].tags).toEqual(['t-old']);

    const again = planLeadImport(table('Name,Email\nAsha Rao,asha@acme.example'), state, options());
    expect(again.counts).toMatchObject({ unchanged: 1, updated: 0 });
    expect(again.ops).toEqual([]);
  });

  it('merges repeats inside the file, blanks bad emails, and skips empty and never-contact rows', () => {
    const file = table('Name,Email,Tags\nAsha,asha@acme.example,a\nAsha R,asha@acme.example,b\nBad Mail,not-an-email,\n,,\nBlocked,person@blocked.example,\nSolo,solo@one.example,');
    const plan = planLeadImport(file, emptyState(), options({ suppression: ['@blocked.example', 'solo@one.example'] }));
    expect(plan.counts).toMatchObject({ rows: 5, created: 2, duplicates: 1, badEmails: 1, skipped: 0, suppressed: 2 });
    const contacts = plan.ops.filter((op) => op.collection === 'contacts').map((op) => op.data);
    expect(contacts.map((contact) => [contact.name, contact.email, contact.tags.length])).toEqual([['Asha', 'asha@acme.example', 2], ['Bad Mail', '', 0]]);
    expect(plan.problems.map((problem) => problem.row)).toEqual([4, 5, 6]);
    expect(isSuppressed('A@Blocked.example', ['blocked.example'])).toBe(true);
    expect(isSuppressed('', ['blocked.example'])).toBe(false);

    const nameless = planLeadImport({ headers: ['Email'], rows: [['x@y.example']], mapping: ['email'] }, emptyState(), options());
    expect(nameless.counts).toMatchObject({ created: 0, skipped: 1 });
  });

  it('plans 20,000 rows against 20,000 existing leads without slowing down', () => {
    const state = emptyState();
    for (let n = 0; n < 20_000; n += 1) state.contacts.push({ id: `c${n}`, name: `Lead ${n}`, email: `lead${n}@x.example`, company: `Co ${n}`, tags: [] });
    const rows = Array.from({ length: 20_000 }, (_, n) => [`Lead ${n + 10_000}`, `lead${n + 10_000}@x.example`, `Co ${n + 10_000}`]);
    const started = Date.now();
    const plan = planLeadImport({ headers: ['Name', 'Email', 'Company'], rows, mapping: ['name', 'email', 'company'] }, state, options({ tagIds: ['t1'] }));
    expect(Date.now() - started).toBeLessThan(4000);
    expect(plan.counts).toMatchObject({ created: 10_000, updated: 10_000, companies: 20_000 });
  });
});

describe('undoing an import', () => {
  it('removes untouched leads and empty companies from the batch, and keeps anything that has been worked', () => {
    const state = emptyState();
    state.companies.push({ id: 'co-new', name: 'New Co', importBatchId: 'b1' }, { id: 'co-kept', name: 'Kept Co', importBatchId: 'b1' }, { id: 'co-old', name: 'Old Co' });
    state.contacts.push(
      { id: 'fresh', name: 'Fresh', companyId: 'co-new', importBatchId: 'b1' },
      { id: 'called', name: 'Called', companyId: 'co-kept', importBatchId: 'b1' },
      { id: 'dealt', name: 'Has deal', companyId: null, importBatchId: 'b1' },
      { id: 'other', name: 'Other batch', companyId: 'co-old', importBatchId: 'b2' },
      { id: 'manual', name: 'Manual', companyId: 'co-old' },
    );
    state.activities.push({ id: 'a1', contactId: 'called' });
    state.deals.push({ id: 'd1', contactId: 'x', stakeholders: [{ contactId: 'dealt' }] });
    expect(planImportUndo(state, 'b1')).toEqual({
      deletes: [{ collection: 'contacts', id: 'fresh' }, { collection: 'companies', id: 'co-new' }],
      kept: 2,
    });
  });
});
