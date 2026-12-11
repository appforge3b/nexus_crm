import { describe, expect, it } from 'vitest';
import { guessMapping, parseCsv, planLeadImport, toTable } from '../../js/lead-import.js';
import {
  SCORED_HEADERS, SCORING, assignWaves, cheapestCarePrice, clientBook, clientIsLegacy, emailFitsPerson, emailKind, exclusionReason, marketingLed,
  howToReach, mergeAgencies, openerGroup, parsePeople, readTable, scoreAgency, scoreAll, scoredRow, sizeBand, yearsTrading,
} from '../../scripts/prospecting/score_agencies.mjs';
import { HEADERS, WAVES, agencyRow, chooseLead, waveTable } from '../../scripts/prospecting/export_agencies.mjs';
import { toCsv } from '../../scripts/prospecting/export_for_import.mjs';

const agency = (extra = {}) => ({
  region: 'georgia and texas full', tier: 'A', score: '5', name: 'Acme Web Studio', state: 'GA', metro: 'Atlanta', segment: 'Mixed (WordPress plus legacy)',
  url: 'https://acmeweb.example/', domain: 'acmeweb.example', people: 'Jane Smith (Owner & CEO); Tom Brown (Lead Developer)', phone: '404-555-0101',
  email: 'jane@acmeweb.example', address: '1 Peach St, Atlanta, GA', platforms: 'WordPress, Drupal', own_site: 'WordPress', platform_evidence: '',
  verticals: 'medical, nonprofits', size: '2-9 employees per Clutch; founded 2010', care_plans: 'Care plans from $49/month', evidence: 'SEO and branding agency that also builds WordPress sites.',
  signals: '', angle: 'Your Drupal 7 clients need a new home.', drupal10: '', public_sector_clients: '', white_label_competitor: '', verification: 'full',
  portfolio_url: 'https://acmeweb.example/work', clients_found: '12', overlap: '', status: 'checked', changes: '', flags: '', sources: 'https://acmeweb.example/', checked: '2026-11-08',
  ...extra,
});
const client = (domain, platform, extra = {}) => ({ domain, business: domain, vertical: 'retail', platform, version: '', agency_domain: 'acmeweb.example', in_direct_list: '', drupal10: '', ...extra });
const emptyBook = clientBook([]);

describe('reading the people column', () => {
  it('splits people and titles without breaking names apart', () => {
    expect(parsePeople('Bridgette Anderson (Owner & CEO); Josh Wellman (Lead Creative / Project Manager)')).toEqual([
      { name: 'Bridgette Anderson', title: 'Owner & CEO', rank: 1, firstNameOnly: false },
      { name: 'Josh Wellman', title: 'Lead Creative / Project Manager', rank: 2, firstNameOnly: false },
    ]);
  });

  it('keeps commas and semicolons inside the brackets with the title (the old import split "Laura Davis (Owner" from "Founder)")', () => {
    const [laura] = parsePeople('Laura Davis (Owner, Founder)');
    expect(laura).toMatchObject({ name: 'Laura Davis', title: 'Owner, Founder', rank: 1 });
    expect(parsePeople('Pete (Founder; owner per About page)')).toEqual([{ name: 'Pete', title: 'Founder, owner', rank: 1, firstNameOnly: true }]);
    expect(parsePeople('William David Grubb (Founder; David Grubb on site)')[0]).toMatchObject({ name: 'William David Grubb', title: 'Founder' });
    expect(parsePeople('Somya Agarwal (Salesforce consultant; principal named on site)')[0].title).toBe('Salesforce consultant, principal');
    expect(parsePeople('Angella Peart (Principal, per client testimonials)')[0].title).toBe('Principal');
  });

  it('puts the decision-maker first and keeps everyone else, including titles without a usual role word', () => {
    const people = parsePeople('Brooke Cleaveland (Executive Assistant); Jerrod Shelton (CEO); Mark Pettit (Public Relations); Sue');
    expect(people.map((person) => person.name)).toEqual(['Jerrod Shelton', 'Sue', 'Brooke Cleaveland', 'Mark Pettit']);
    expect(people.find((person) => person.name === 'Mark Pettit').title).toBe('Public Relations');
    expect(parsePeople('Neil H. Baum, MD (Medical advisor)')).toEqual([{ name: 'Neil H. Baum', title: 'Medical advisor', rank: 3, firstNameOnly: false }]);
  });

  it('keeps first-name-only people as given and drops non-people', () => {
    expect(parsePeople('Paige (Founder & Developer)')[0]).toMatchObject({ name: 'Paige', firstNameOnly: true, rank: 1 });
    expect(parsePeople('Tim Brocksfield; Rachel Brocksfield').map((person) => person.title)).toEqual(['', '']);
    expect(parsePeople('')).toEqual([]);
    expect(parsePeople('Team (not published); Unknown')).toEqual([]);
  });
});

describe('emails', () => {
  it('tells shared inboxes, webmail and personal addresses apart', () => {
    expect(emailKind('info@acme.example')).toBe('role');
    expect(emailKind('Hello@acme.example')).toBe('role');
    expect(emailKind('sang@sangfroidweb.example')).toBe('role');
    expect(emailKind('chd@clickheredesigns.example', 'Click Here Designs')).toBe('role');
    expect(emailKind('sjpettee@gmail.com')).toBe('webmail');
    expect(emailKind('jane@acme.example')).toBe('personal');
    expect(emailKind('')).toBe('');
  });

  it('matches an address to its owner by name, short form or initials', () => {
    const person = (name) => ({ name });
    expect(emailFitsPerson('josh@x.example', person('Joshua Doty'))).toBe(true);
    expect(emailFitsPerson('mike@x.example', person('Michael Glass'))).toBe(true);
    expect(emailFitsPerson('mv@x.example', person('Marcy Villafaña'))).toBe(true);
    expect(emailFitsPerson('rware@x.example', person('Russell Ware'))).toBe(true);
    expect(emailFitsPerson('robin@x.example', person('Jason Barnes'))).toBe(false);
  });
});

describe('free-text fields', () => {
  it('reads the size band cautiously', () => {
    expect(sizeBand('2-9 employees per Clutch')).toBe('small');
    expect(sizeBand('2–9 employees per Clutch; founded 2006')).toBe('small');
    expect(sizeBand('Virtual North Georgia team since 2006; LinkedIn lists ~3 employees (2026 search)')).toBe('small');
    expect(sizeBand('1-10 employees per LinkedIn')).toBe('smallish');
    expect(sizeBand('10-49 employees per Clutch')).toBe('mid');
    expect(sizeBand('50-249 employees per Clutch')).toBe('large');
    expect(sizeBand('Founder-led solo agency (site)')).toBe('solo');
    expect(sizeBand('Freelancer per Clutch')).toBe('solo');
    expect(sizeBand('1 employee per LinkedIn')).toBe('solo');
    expect(sizeBand('Small studio')).toBe('small');
    expect(sizeBand('Mid-size Fort Worth agency')).toBe('mid');
    expect(sizeBand('Founder-led since 2004')).toBe('unknown');
    expect(sizeBand('Founder-led since 2004', 3)).toBe('small');
    expect(sizeBand('20+ years; Atlanta agency')).toBe('unknown');
    expect(sizeBand('')).toBe('unknown');
  });

  it('finds marketing-led agencies, care prices and years trading', () => {
    expect(marketingLed('SEO, ads and branding for local firms; WordPress development too.')).toBe('led');
    expect(marketingLed('Custom software development and SEO.')).toBe('mixed');
    expect(marketingLed('WordPress builds.')).toBe('');
    expect(cheapestCarePrice('Website Care $29/mo landing, $59/mo multi-page')).toBe(29);
    expect(cheapestCarePrice('Starter $200/mo, Growth $500/mo, Enterprise $1,000/mo')).toBe(200);
    expect(cheapestCarePrice('Hosting and maintenance packages published on site')).toBeNull();
    expect(yearsTrading('Small studio; founded 2010')).toBe(16);
    expect(yearsTrading('Owner-led since 2004')).toBe(22);
    expect(yearsTrading('20+ years serving Atlanta')).toBe(20);
    expect(yearsTrading('Founding partners with 35+ combined years experience')).toBeNull();
  });
});

describe('client books', () => {
  it('counts legacy, builder, healthcare and public-sector client sites once each', () => {
    const book = clientBook([
      client('a.example', 'Drupal'), client('b.example', 'Joomla'), client('b.example', 'Joomla'), client('c.example', 'WordPress', { version: '5.2.17' }),
      client('d.example', 'WordPress', { version: '7.1.4', vertical: 'medical' }), client('e.example', 'Wix', { vertical: 'government' }),
      client('f.example', 'PHP (custom)', { in_direct_list: 'yes' }), client('g.example', ''),
    ], new Set(['a.example']));
    expect(book).toMatchObject({ mapped: 7, known: 6, legacy: 4, builders: 1, healthcare: 3, publicSector: 1, on504: 2 });
    expect(clientIsLegacy(client('x', 'WordPress', { version: '6.4' }))).toBe(SCORING.oldWordPressBelowMajor > 6);
    expect(clientIsLegacy(client('x', 'ColdFusion'))).toBe(true);
    expect(clientIsLegacy(client('x', 'Next.js'))).toBe(false);
  });
});

describe('merging and excluding', () => {
  it('merges an agency listed twice, keeping the richest row and adding up the rest', () => {
    const { rows, merged } = mergeAgencies([
      agency({ region: 'georgia and texas full', platforms: 'WordPress', address: '', sources: 'https://a.example/1' }),
      agency({ region: 'medicare or medicaid', domain: 'www.ACMEWEB.example', platforms: 'Drupal', address: '', sources: 'https://a.example/2', drupal10: 'yes', people: '' }),
    ]);
    expect(merged).toBe(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ domain: 'acmeweb.example', regions: 'georgia and texas full; medicare or medicaid', platforms: 'WordPress, Drupal', drupal10: 'yes' });
    expect(rows[0].sources).toBe('https://a.example/1 https://a.example/2');
  });

  it('gives the first reason an agency is left out', () => {
    expect(exclusionReason(agency(), emptyBook)).toBe('');
    expect(exclusionReason(agency({ white_label_competitor: 'yes' }), emptyBook)).toBe('white-label competitor');
    expect(exclusionReason(agency({ segment: 'Platform', name: 'ProSites' }), emptyBook)).toBe('template platform');
    expect(exclusionReason(agency({ name: 'Officite' }), emptyBook)).toBe('template platform');
    expect(exclusionReason(agency({ email: '', phone: '' }), emptyBook)).toBe('no published email or phone');
    expect(exclusionReason(agency({ platforms: 'Wix, Squarespace' }), emptyBook)).toMatch(/^builds only on Wix/);
    const builders = clientBook([client('a', 'Wix'), client('b', 'Squarespace'), client('c', 'Shopify'), client('d', 'Drupal')]);
    expect(exclusionReason(agency(), builders)).toMatch(/^client sites mostly on/);
    expect(exclusionReason(agency({ platforms: 'Proprietary agency website platform (not WordPress)', platform_evidence: 'FAQ: built on a proprietary small-business platform.' }), emptyBook)).toBe('own proprietary site builder');
    expect(exclusionReason(agency({ platforms: 'WordPress, proprietary CMS', evidence: 'custom sites on proprietary CMS and WordPress support' }), emptyBook)).toBe('');
    expect(exclusionReason(agency({ evidence: 'WordPress medical sites with no proprietary lock-in.' }), emptyBook)).toBe('');
    expect(exclusionReason(agency({ verification: 'light', flags: 'Site unreachable (DNS resolution error); profile from batch.' }), emptyBook)).toMatch(/unreachable/);
    expect(exclusionReason(agency({ verification: 'light', flags: 'Saved page file unreachable; profile from batch.' }), emptyBook)).toBe('');
  });

  it('collapses the LIFT landing-site network to one row', () => {
    const lift = (name, domain) => agency({ name, domain, email: `hello@${domain}`, flags: 'One of the many city landing sites run by LIFT Marketing (Fort Worth): shared portfolio.' });
    const { agencies, counts } = scoreAll({ targets: [
      agency({ name: 'LIFT Marketing Agency', domain: 'liftcreations.com', flags: 'brand LIFT Marketing.' }),
      lift('Dalton Web Studios', 'daltonwebstudios.com'), lift('Tyler Web Studios', 'tylerwebstudios.com'), agency(),
    ] });
    expect(counts.liftNetwork).toBe(3);
    expect(counts.excluded['LIFT landing-site network (collapsed to one row)']).toBe(2);
    expect(agencies.filter((item) => !item.exclusion).map((item) => item.row.domain).sort()).toEqual(['acmeweb.example', 'liftcreations.com']);
  });
});

describe('the score', () => {
  it('scores a strong legacy book, a reachable owner and a dated trigger', () => {
    const book = clientBook([
      ...Array.from({ length: 10 }, (_, i) => client(`d${i}.example`, 'Drupal')), client('m.example', 'WordPress', { version: '7.1', vertical: 'medical' }),
      ...Array.from({ length: 4 }, (_, i) => client(`h${i}.example`, 'Joomla', { vertical: 'dental' })),
    ]);
    const scored = scoreAgency(agency({ drupal10: 'yes' }), book);
    expect(book).toMatchObject({ known: 15, legacy: 14, healthcare: 5 });
    expect(scored.lines.demand).toBeCloseTo(16 + 12 * (14 / 15) + 12, 1);
    expect(scored.lines.handover).toBe(12 + 8 + 5);
    expect(scored.lines.sell).toBeCloseTo(7 * 15 / 20 + 4 + 4, 0);
    expect(scored.lines.reach).toBe(15);
    expect(scored.lines.timing).toBe(4);
    expect(scored.score).toBe(Math.round(Object.values(scored.lines).reduce((a, b) => a + b, 0)));
    expect(scored.breakdown).toMatch(/^demand 39.2\/40 \(14 of 15 mapped sites legacy, 5 facing an accessibility date\); handover 25\/25/);
  });

  it('caps an agency with no mapped clients at 20 for demand, from what it says it builds', () => {
    const scored = scoreAgency(agency({ segment: 'Legacy platform', public_sector_clients: 'yes' }), emptyBook);
    expect(scored.lines.demand).toBe(SCORING.demand.statedCap);
    expect(scoreAgency(agency({ segment: 'WordPress', platforms: 'WordPress', verticals: 'retail' }), emptyBook).lines.demand).toBe(4);
  });

  it('scores size, marketing and reach from the text', () => {
    const solo = scoreAgency(agency({ size: 'Solo freelancer', evidence: 'Custom development shop.', care_plans: '', people: 'Ann Lee (Developer)', email: 'info@acmeweb.example', verification: 'light' }), emptyBook);
    expect(solo.size).toBe('solo');
    expect(solo.lines.handover).toBe(3);
    expect(solo.lines.reach).toBe(3);
    const unknown = scoreAgency(agency({ size: '', people: '', email: 'sjpettee@gmail.com' }), emptyBook);
    expect(unknown.size).toBe('unknown');
    expect(unknown.lines.reach).toBe(3);
  });
});

describe('opener groups and waves', () => {
  it('chooses one opener: legacy, then healthcare, then public sector, else marketing-led', () => {
    const legacyBook = clientBook([client('a', 'Drupal'), client('b', 'Joomla'), client('c', 'PHP (custom)')]);
    const of = (row, book = emptyBook) => openerGroup(row, book, scoreAgency(row, book));
    expect(of(agency(), legacyBook)).toBe('legacy');
    expect(of(agency({ segment: 'WordPress', platforms: 'WordPress' }))).toBe('healthcare');
    expect(of(agency({ segment: 'WordPress', platforms: 'WordPress', verticals: 'retail', public_sector_clients: 'yes' }))).toBe('public-sector');
    expect(of(agency({ segment: 'WordPress', platforms: 'WordPress', verticals: 'retail' }))).toBe('marketing-led');
  });

  it('ranks the waves on promise, not reach: the strongest books lead even without a personal email', () => {
    const make = (n, extra) => ({
      row: { name: `A${n}`, tier: 'A', email: 'info@x.example', phone: '' }, people: [{ name: 'X' }], promise: 80 - n, lines: { reach: 5 }, exclusion: '', ...extra,
    });
    const list = [
      make(1, { row: { name: 'A1', tier: 'A', email: '', phone: '' }, people: [] }), // no way in at all: not Wave 0
      make(2, { lines: { reach: 0 } }), // best book, owner's address still to find
      make(3, { promise: 78, lines: { reach: 15 } }), // same promise as A2 would have, reach breaks the tie
      make(4), make(5), make(6), make(7, { exclusion: 'white-label competitor' }),
    ];
    list[1].promise = 78;
    const ranked = assignWaves(list, { wave0: 2, wave1: 2, wave2: 1 });
    expect(ranked.map((item) => `${item.row.name}:${item.wave}`)).toEqual(['A3:wave-0', 'A2:wave-0', 'A1:wave-1', 'A4:wave-1', 'A5:wave-2', 'A6:reserve']);
    expect(list[6].wave).toBe('excluded');
  });

  it('says how to reach each agency', () => {
    const of = (extra) => howToReach(agency(extra));
    expect(of({})).toBe('personal email');
    expect(of({ email: 'info@acmeweb.example', people: 'Tom Brown (Lead Developer); Laura Davis (Owner, Founder)' })).toBe('role inbox: ask for Laura');
    expect(of({ email: 'hello@acmeweb.example', people: '' })).toBe('role inbox');
    expect(of({ email: '', phone: '404-555-0199' })).toBe('no email: phone 404-555-0199');
    expect(of({ email: '', phone: '' })).toBe('no email: contact form / LinkedIn');
    expect(of({ email: 'sjpettee@gmail.com', people: 'Steve Pettee (Owner)' })).toBe('personal email');
    expect(of({ email: 'bigshop@gmail.com', people: 'Steve Pettee (Owner)' })).toBe('role inbox: ask for Steve');
    expect(scoreAgency(agency({ email: '', phone: '404-555-0199' }), emptyBook).howToReach).toBe('no email: phone 404-555-0199');
  });

  it('keeps the full score and adds promise, which leaves out reach', () => {
    const scored = scoreAgency(agency(), emptyBook);
    const { demand, handover, sell, timing } = scored.lines;
    expect(scored.promise).toBe(Math.round(demand + handover + sell + timing));
    expect(scored.score - scored.promise).toBeGreaterThanOrEqual(scored.lines.reach - 1);
  });
});

describe('exporting the waves for the Import tab', () => {
  const run = () => {
    const targets = [
      agency(),
      agency({ name: 'Info Inbox Co', domain: 'inbox.example', email: 'info@inbox.example', phone: '404-555-0102', people: 'Laura Davis (Owner, Founder); Sam Roe (Designer)' }),
      agency({ name: 'Phone Only LLC', domain: 'phone.example', email: '', phone: '404-555-0103', people: 'Rex Allen (Founder & Lead Designer)' }),
      agency({ name: 'NOBODY NAMED INC', domain: 'nobody.example', email: 'hello@nobody.example', phone: '404-555-0104', people: '' }),
      agency({ name: 'Acme Web Studio', domain: 'acme2.example', email: 'jane@acmeweb.example', phone: '404-555-0101', people: 'Jane Smith (Owner)' }),
      agency({ name: 'Second Email', domain: 'second.example', email: 'robin@second.example', phone: '404-555-0106', people: 'Jason Barnes (Owner); Robin Barnes (Office Manager)' }),
      agency({ name: 'Glacier Web Creative', domain: 'glacier.example', email: 'sjpettee@gmail.com', phone: '', people: 'Steve Pettee (Owner)' }),
      agency({ name: 'Competitor', domain: 'comp.example', white_label_competitor: 'yes' }),
    ];
    const result = scoreAll({ targets }, { wave0: 1, wave1: 4, wave2: 2 });
    return readTable(toCsv({ headers: SCORED_HEADERS, rows: result.agencies.map(scoredRow) }));
  };

  it('picks the lead person, or the office when the email is a shared inbox', () => {
    expect(chooseLead({ people: 'Laura Davis (Owner, Founder)', email: 'info@x.example', name: 'X' })).toMatchObject({ person: null, office: true });
    expect(chooseLead({ people: 'Rex Allen (Founder)', email: '', name: 'X' }).person.name).toBe('Rex Allen');
    expect(chooseLead({ people: 'Jason Barnes (Owner); Robin Barnes (Office Manager)', email: 'robin@x.example', name: 'X' }).person.name).toBe('Robin Barnes');
    expect(chooseLead({ people: 'Steve Pettee (Owner)', email: 'sjpettee@gmail.com', name: 'X' }).person.name).toBe('Steve Pettee');
    expect(chooseLead({ people: 'Ann Lee (Owner)', email: 'zed@x.example', name: 'X' })).toMatchObject({ person: null, office: true });
  });

  it('writes files the Import tab takes with no skipped rows, broken names or duplicates', () => {
    const scored = run();
    const seen = { names: new Set(), phones: new Set(), emails: new Set() };
    let total = 0;
    const names = [];
    for (const wave of WAVES) {
      const table = waveTable(scored, wave, seen);
      total += table.rows.length;
      const parsed = toTable(parseCsv(toCsv(table)));
      const plan = planLeadImport({ ...parsed, mapping: guessMapping(parsed.headers) }, { contacts: [], companies: [], tags: [] }, {
        now: new Date('2026-12-10T10:00:00.000Z'), newId: (() => { let n = 0; return () => `id-${wave}-${++n}`; })(), batchId: wave,
      });
      expect(plan.counts).toMatchObject({ skipped: 0, duplicates: 0, badEmails: 0, created: table.rows.length });
      for (const contact of plan.contacts || []) names.push(contact.name);
      for (const row of table.rows) names.push(row[HEADERS.indexOf('Name')] || `${row[HEADERS.indexOf('Company')]} (office)`);
    }
    expect(total).toBe(7);
    expect(names.some((name) => /[()]$/.test(name.replace(/ \(office\)$/, '')) || /^\w+\)$/.test(name))).toBe(false);
    const mapping = guessMapping(HEADERS);
    expect(['name', 'title', 'email', 'phone', 'company', 'website', 'industry', 'source', 'tags', 'score', 'notes'].every((target) => Object.values(mapping).includes(target))).toBe(true);
  });

  it('fills the lead, tags and extra fields', () => {
    const scored = run();
    const seen = { names: new Set(), phones: new Set(), emails: new Set() };
    const rows = WAVES.flatMap((wave) => waveTable(scored, wave, seen).rows);
    const byCompany = (name) => Object.fromEntries(HEADERS.map((header, index) => [header, rows.find((row) => row[HEADERS.indexOf('Company')].startsWith(name))[index]]));
    const inbox = byCompany('Info Inbox Co');
    expect(inbox).toMatchObject({ Name: '', Title: '', Email: 'info@inbox.example', 'Decision maker': 'Laura Davis (Owner, Founder)', 'Other people': 'Sam Roe (Designer)', Source: 'Agency partner list', Industry: 'Web agency' });
    expect(inbox.Notes).toContain('shared inbox');
    const acme = byCompany('Acme Web Studio');
    expect(acme).toMatchObject({ Name: 'Jane Smith', Title: 'Owner & CEO', 'Other people': 'Tom Brown (Lead Developer)' });
    expect(acme.Tags.split('; ')).toEqual(expect.arrayContaining(['agency', 'tier-a', 'GA', 'mixed-legacy', 'healthcare']));
    expect(acme.Tags).toMatch(/wave-\d/);
    expect(acme['Score breakdown']).toMatch(/^demand /);
    expect(byCompany('Nobody Named Inc')).toMatchObject({ Name: '', 'Decision maker': '' });
    // The second agency with the same email and phone keeps neither, so the Import tab does not merge the two.
    const twin = rows.filter((row) => row[HEADERS.indexOf('Company')].startsWith('Acme Web Studio'));
    expect(twin).toHaveLength(2);
    expect(twin.filter((row) => row[HEADERS.indexOf('Email')]).length).toBe(1);
    expect(twin.map((row) => row[HEADERS.indexOf('Company')])).toEqual(['Acme Web Studio', 'Acme Web Studio (Atlanta, GA)']);
    expect(rows.some((row) => row[HEADERS.indexOf('Company')] === 'Competitor')).toBe(false);
  });

  it('imports a Wave 0 agency with a phone and no email as a lead, tagged to find the email', () => {
    const scored = readTable(toCsv({ headers: SCORED_HEADERS, rows: scoreAll({ targets: [
      agency({ name: 'Phone Only LLC', domain: 'phone.example', email: '', phone: '404-555-0103', people: 'Rex Allen (Founder & Lead Designer)' }),
      agency({ name: 'Nobody Named', domain: 'nobody.example', email: '', phone: '404-555-0104', people: '' }),
    ] }, { wave0: 2, wave1: 0, wave2: 0 }).agencies.map(scoredRow) }));
    expect(scored.map((r) => r.wave)).toEqual(['wave-0', 'wave-0']);
    const table = waveTable(scored, 'wave-0');
    const parsed = toTable(parseCsv(toCsv(table)));
    const plan = planLeadImport({ ...parsed, mapping: guessMapping(parsed.headers) }, { contacts: [], companies: [], tags: [] }, {
      now: new Date('2026-12-10T10:00:00.000Z'), newId: (() => { let n = 0; return () => `p-${++n}`; })(), batchId: 'phone',
    });
    expect(plan.counts).toMatchObject({ rows: 2, created: 2, skipped: 0, duplicates: 0 });
    const contacts = plan.ops.filter((op) => op.collection === 'contacts').map((op) => op.data);
    expect(contacts.map((c) => [c.name, c.phone, c.email])).toEqual([['Rex Allen', '404-555-0103', ''], ['Nobody Named (office)', '404-555-0104', '']]);
    expect(contacts[0].fields['How to reach']).toBe('no email: phone 404-555-0103');
    const tagNames = new Map(plan.ops.filter((op) => op.collection === 'tags').map((op) => [op.data.id, op.data.name]));
    expect(contacts.every((c) => c.tags.map((id) => tagNames.get(id)).includes('find-email'))).toBe(true);
  });

  it('formats one row from a scored line', () => {
    const [row] = run().filter((r) => r.name === 'Phone Only LLC');
    const cells = agencyRow(row);
    expect(cells[HEADERS.indexOf('Name')]).toBe('Rex Allen');
    expect(cells[HEADERS.indexOf('Title')]).toBe('Founder & Lead Designer');
  });
});
