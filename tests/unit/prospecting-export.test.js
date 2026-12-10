import { describe, expect, it } from 'vitest';
import { guessMapping, parseCsv, planLeadImport, toTable } from '../../js/lead-import.js';
import { HEADERS, emailIsSomeoneElses, leadTable, readableName, readScored, toCsv } from '../../scripts/prospecting/export_for_import.mjs';

const scoredRow = (extra = {}) => ({
  priority_score: '80', account_tier: 'tier-1', readiness: 'sendable', research_needs: '', size_tier: 'tier-2027', agency_type: 'home-health',
  business_name: 'DIRECT HOME HEALTHCARE, INC', website: 'https://direct.example/', published_email: 'intake@direct.example', email_kind: 'role',
  email_source_url: 'https://direct.example/contact', phone: '773-516-4196', auth_official_name: 'JUDE O\'NEIL-MCKAY', auth_official_title: 'PRESIDENT & CEO',
  auth_official_phone: '773-777-9271', address: '2250 E DEVON AVE', city: 'DES PLAINES', state: 'IL', zip: '60018', location_ccns: '147847', npi: '1841389236',
  hh_episodes: '788', hospice_patients: '0', group_sites: '2', platform: 'WordPress', overlay: 'yes', pdf_forms: '12',
  access_signals_ranking_only: '12 PDF form(s); accessibility overlay widget', score_breakdown: 'size=25 pain=22', ...extra,
});

let counter = 0;
const plan = (table) => planLeadImport({ ...table, mapping: guessMapping(table.headers) }, { contacts: [], companies: [], tags: [] }, {
  now: new Date('2026-12-10T10:00:00.000Z'), newId: () => `id-${++counter}`, batchId: 'batch-1',
});

describe('exporting the prospect list for the Import tab', () => {
  it('puts names printed in capitals into ordinary case and leaves other names alone', () => {
    expect(readableName('DIRECT HOME HEALTHCARE, INC')).toBe('Direct Home Healthcare, Inc');
    expect(readableName('BHC OF THE VALLEY LLC')).toBe('BHC of the Valley LLC');
    expect(readableName("JUDE O'NEIL-MCKAY")).toBe("Jude O'Neil-McKay");
    expect(readableName('A & B CARE 24 PLLC')).toBe('A & B Care 24 PLLC');
    expect(readableName("WOMEN'S CARE")).toBe("Women's Care");
    expect(readableName('Signature Health Services')).toBe('Signature Health Services');
    expect(readableName('TIMOTHY A ROSS')).toBe('Timothy A Ross');
    expect(readableName('RN/OWNER')).toBe('RN/Owner');
    expect(readableName('')).toBe('');
  });

  it('makes the office the lead when a personal address belongs to someone else', () => {
    expect(emailIsSomeoneElses('skoshy@amatus.example', 'named', 'SAJI RAJU')).toBe(true);
    expect(emailIsSomeoneElses('sraju@amatus.example', 'named', 'SAJI RAJU')).toBe(false);
    expect(emailIsSomeoneElses('sr@amatus.example', 'named', 'SAJI RAJU')).toBe(false);
    expect(emailIsSomeoneElses('info@amatus.example', 'role', 'SAJI RAJU')).toBe(false);
    const table = leadTable([scoredRow({ published_email: 'skoshy@direct.example', email_kind: 'named' })]);
    const cell = (header) => table.rows[0][HEADERS.indexOf(header)];
    expect(cell('Name')).toBe('');
    expect(cell('Authorised official')).toBe("Jude O'Neil-McKay, President & CEO");
    expect(cell('Notes')).toContain('Check who to address before sending.');
  });

  it('keeps only the chosen readiness and provider types, best score first', () => {
    const scored = [
      scoredRow({ business_name: 'LOW', priority_score: '40', published_email: 'a@low.example', phone: '111-111-1111' }),
      scoredRow({ business_name: 'HIGH', priority_score: '90', published_email: 'a@high.example', phone: '222-222-2222' }),
      scoredRow({ business_name: 'HOSPICE', agency_type: 'hospice', published_email: 'a@hospice.example', phone: '333-333-3333' }),
      scoredRow({ business_name: 'LATER', readiness: 'research', research_needs: 'email', published_email: '', phone: '444-444-4444' }),
    ];
    const company = HEADERS.indexOf('Company');
    expect(leadTable(scored).rows.map((cells) => cells[company])).toEqual(['High', 'Hospice', 'Low']);
    expect(leadTable(scored, { types: ['hospice'] }).rows.map((cells) => cells[company])).toEqual(['Hospice']);
    const research = leadTable(scored, { readiness: ['research'] }).rows;
    expect(research).toHaveLength(1);
    expect(research[0][HEADERS.indexOf('Tags')]).toContain('research');
    expect(research[0][HEADERS.indexOf('Notes')]).toContain('Still needed before emailing: email.');
  });

  it('is read by the importer with no mapping by hand, one lead per organisation', () => {
    const scored = [
      scoredRow(),
      // Same name in another city, same switchboard number, same person: still its own lead.
      scoredRow({ city: 'AURORA', published_email: 'office@direct-aurora.example', website: 'https://direct-aurora.example/', priority_score: '70' }),
      scoredRow({ business_name: 'NO PERSON HOSPICE', agency_type: 'hospice', auth_official_name: '', auth_official_title: '', published_email: 'info@noperson.example', phone: '', priority_score: '60' }),
    ];
    const csv = toCsv(leadTable(scored));
    const table = toTable(parseCsv(csv));
    expect(guessMapping(table.headers).slice(0, 11)).toEqual(['name', 'title', 'email', 'phone', 'company', 'website', 'industry', 'source', 'tags', 'score', 'notes']);
    expect(guessMapping(table.headers).slice(11).every((target) => target === 'custom')).toBe(true);

    const result = plan(table);
    expect(result.counts).toMatchObject({ rows: 3, created: 3, updated: 0, duplicates: 0, skipped: 0, badEmails: 0, companies: 3 });
    const contacts = result.ops.filter((op) => op.collection === 'contacts').map((op) => op.data);
    expect(contacts.map((contact) => contact.company)).toEqual(['Direct Home Healthcare, Inc', 'Direct Home Healthcare, Inc (Aurora, IL)', 'No Person Hospice']);
    expect(contacts[0]).toMatchObject({
      name: "Jude O'Neil-McKay", title: 'President & CEO', email: 'intake@direct.example', phone: '773-516-4196', score: 80, source: 'Section 504 list',
      fields: { State: 'IL', City: 'Des Plaines', Readiness: 'sendable', 'CMS number': '147847', 'Email found at': 'https://direct.example/contact' },
    });
    expect(contacts[1].phone).toBe('');
    expect(contacts[1].fields['Official phone']).toBe('773-777-9271');
    expect(contacts[2].name).toBe('No Person Hospice (office)');
    const tagNames = result.ops.filter((op) => op.collection === 'tags').map((op) => op.data.name);
    expect(tagNames).toEqual(expect.arrayContaining(['504', 'home-health', 'hospice', 'deadline-2027', 'tier-1', 'IL', 'shared-inbox', 'overlay', 'pdf-forms']));
  });

  it('reads the scored list by its header row', () => {
    expect(readScored('priority_score,business_name\n90,"A, B"\n')).toEqual([{ priority_score: '90', business_name: 'A, B' }]);
  });
});

describe('importing a score column', () => {
  it('sets the score on new leads and fills it on leads that have none', () => {
    const table = toTable(parseCsv('Name,Email,Score\nAsha,asha@a.example,87.6\nRavi,ravi@a.example,high\nMeera,meera@a.example,250\nOld,old@a.example,55\nKept,kept@a.example,55'));
    const state = { tags: [], companies: [], contacts: [{ id: 'c-old', name: 'Old', email: 'old@a.example' }, { id: 'c-kept', name: 'Kept', email: 'kept@a.example', score: 20 }] };
    const result = planLeadImport({ ...table, mapping: guessMapping(table.headers) }, state, { now: new Date('2026-12-10T10:00:00.000Z'), newId: () => `n-${++counter}`, batchId: 'b' });
    const byName = Object.fromEntries(result.ops.filter((op) => op.collection === 'contacts').map((op) => [op.data.name, op]));
    expect(byName.Asha.data.score).toBe(88);
    expect('score' in byName.Ravi.data).toBe(false);
    expect(byName.Meera.data.score).toBe(100);
    expect(byName.Old.data.score).toBe(55);
    expect(byName.Old.fields).toEqual(['score']);
    expect(byName.Kept).toBeUndefined();
  });
});
