import { describe, expect, it } from 'vitest';
import { guessMapping, parseCsv, planLeadImport, toTable } from '../../js/lead-import.js';
import {
  NOT_CLIENT, checkClient, chooseLinks, crawlAgency, fingerprint, pageText, platformMentions, robotsAllows, robotsRules,
} from '../../scripts/prospecting/agency_evidence.mjs';
import {
  GENERAL_HEADERS, IMPORT_HEADERS, cleanRow, developmentOutsourcer, generalRow, incidentalEvidence, matchedTestGroups, onOwnDomain, pickWaveA, sellsPaidLinks, sellsWhiteLabel, usExports, usRegion, eligible, isClientOf, emailKindStrict, evidenceLevel, exclusionFor, focusEvidence, honestTags, importTable, legacyPlatformsIn,
  addressOutsideUs, enterpriseScale, firstContactEmail, plainlySells, usState, waveAProblem, levelBefore, plausibleName, scoreGlobal, siteMentions, slug, verifiedPeople,
} from '../../scripts/prospecting/clean_global_agencies.mjs';
import { toCsv } from '../../scripts/prospecting/export_for_import.mjs';

const readyRow = (extra = {}) => ({
  Name: '', Title: '', Email: 'info@acmeweb.example', Phone: '+1 404-555-0101', Company: 'Acme Web Studio', Website: 'https://www.acmeweb.example/',
  Tags: 'agency-global; country-us; us-504-ada; drupal; email-verified; phone-verified; php-custom-', Score: '70', Country: 'US', Region: 'GA',
  'Regulatory hook': 'US-504-ADA', 'Email status': 'us_can_spam_ok', 'Email kind': 'named', 'Email found at': 'https://acmeweb.example/contact',
  'Phone on site': 'yes', 'Own platform': 'WordPress', 'Size band': 'small', 'Care plans': '$99 per month', 'Sample legacy client': '', 'Client platform': '',
  'Decision maker': 'Jane Smith (Owner)', 'Other people': 'Chief Creative (Director); Tom Brown (Lead Developer)', Timezone: 'America/New_York', Address: '1 Peach St',
  ...extra,
});
const page = (url, text, kind = 'home') => ({ url, kind, title: '', text });

describe('reading a page', () => {
  it('keeps the words and image alt text, not scripts or asset paths', () => {
    const html = '<html><head><title>Acme</title><script>var drupal = 1;</script></head><body><h1>We build sites</h1><p>Drupal&nbsp;and Joomla work</p><img src="/logos/coldfusion.png" alt="ColdFusion logo"></body></html>';
    const text = pageText(html);
    expect(text).toContain('Drupal and Joomla work');
    expect(text).toContain('ColdFusion logo');
    expect(text).not.toContain('var drupal');
    expect(Object.keys(platformMentions(text))).toEqual(['Drupal', 'Joomla', 'ColdFusion']);
  });

  it('counts PHP only when written as a word in capitals, not a file name', () => {
    expect(platformMentions('Send the form at contact.php today')).toEqual({});
    expect(Object.keys(platformMentions('Custom PHP and Laravel builds'))).toEqual(['PHP (custom)']);
  });

  it('picks one services, work, about and technologies page from the site\'s own links', () => {
    const html = `<a href="/services/">Services</a><a href="/about-us">About</a><a href="/portfolio">Our work</a><a href="/blog/drupal-news">Blog</a>
      <a href="https://other.example/technologies">Elsewhere</a><a href="/technologies">Platforms we use</a><a href="/privacy">Privacy</a><a href="/files/a.pdf">PDF</a>`;
    const links = chooseLinks(html, 'https://acmeweb.example/');
    expect(links.map((link) => link.url)).toEqual([
      'https://acmeweb.example/technologies', 'https://acmeweb.example/services/', 'https://acmeweb.example/portfolio', 'https://acmeweb.example/about-us',
    ]);
  });

  it('honours robots.txt rules for every crawler', () => {
    const rules = robotsRules('User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /private\nDisallow: /team*');
    expect(rules).toEqual(['/private', '/team*']);
    expect(robotsAllows(rules, '/services')).toBe(true);
    expect(robotsAllows(rules, '/team/jane')).toBe(false);
    // Wildcards are patterns, not "everything": /*? shuts query strings only, /*.pdf$ only PDFs.
    const wild = robotsRules('User-agent: *\nDisallow: /*?\nDisallow: /*.pdf$\nDisallow:');
    expect(robotsAllows(wild, '/')).toBe(true);
    expect(robotsAllows(wild, '/services')).toBe(true);
    expect(robotsAllows(wild, '/search?q=x')).toBe(false);
    expect(robotsAllows(wild, '/files/a.pdf')).toBe(false);
  });
});

describe('telling an older platform from a current one', () => {
  it('reads the WordPress version from the generator tag only', () => {
    expect(fingerprint('<meta name="generator" content="WordPress 5.2.4">')).toMatchObject({ platform: 'WordPress', version: '5.2', older: true });
    expect(fingerprint('<meta name="generator" content="WordPress 6.8.1">').older).toBe(false);
    // jquery.min.js?ver=3.7.1 is a jQuery version, not WordPress 3.7.
    expect(fingerprint('<link href="/wp-content/themes/x/style.css"><script src="/wp-includes/js/jquery/jquery.min.js?ver=3.7.1"></script>')).toMatchObject({ platform: 'WordPress', version: '', older: false });
  });

  it('counts Drupal 9 and lower, records Drupal 10 apart, and leaves Drupal 11 alone', () => {
    expect(fingerprint('<script>jQuery.extend(Drupal.settings, {"basePath":"/"});</script>')).toMatchObject({ platform: 'Drupal', version: '7', older: true });
    expect(fingerprint('<meta name="Generator" content="Drupal 9 (https://www.drupal.org)">').older).toBe(true);
    expect(fingerprint('<meta name="Generator" content="Drupal 10 (https://www.drupal.org)">')).toMatchObject({ older: false, drupal10: true });
    expect(fingerprint('<meta name="Generator" content="Drupal 11 (https://www.drupal.org)">').older).toBe(false);
  });

  it('knows Joomla 3, Web Forms, ColdFusion, old PHP and Magento 1', () => {
    expect(fingerprint('<script src="/media/jui/js/jquery.min.js"></script>')).toMatchObject({ platform: 'Joomla', older: true });
    expect(fingerprint('<input type="hidden" name="__VIEWSTATE" value="x">')).toMatchObject({ platform: 'ASP.NET', older: true });
    expect(fingerprint('<a href="/events/index.cfm?id=2">Events</a>')).toMatchObject({ platform: 'ColdFusion', older: true });
    expect(fingerprint('<a href="https://elsewhere.example/page.cfm">Partner</a>').platform).toBe('');
    expect(fingerprint('<p>hi</p>', { 'x-powered-by': 'PHP/7.4.33' })).toMatchObject({ platform: 'PHP (custom)', older: true });
    expect(fingerprint('<p>hi</p>', { 'x-powered-by': 'PHP/8.2.1' }).older).toBe(false);
    expect(fingerprint('<link href="/skin/frontend/default/theme.css">')).toMatchObject({ platform: 'Magento', older: true });
  });

  it('skips tools and networks that the earlier crawl took for clients', () => {
    expect(['creativecommons.org', 'acquia.com', 'cdn-cookieyes.com', 'upwork.com'].every((domain) => NOT_CLIENT.test(domain))).toBe(true);
    expect(NOT_CLIENT.test('smithdental.com')).toBe(false);
  });
});

describe('crawling one site', () => {
  const fakeFetcher = (pages) => async (url) => (pages[url] ? { status: 200, finalUrl: url, headers: {}, body: pages[url] } : { status: 404, finalUrl: url, headers: {}, body: '' });

  it('reads the homepage and its linked pages, and keeps their text', async () => {
    const { summary, texts } = await crawlAgency('https://acmeweb.example/', fakeFetcher({
      'https://acmeweb.example/robots.txt': 'User-agent: *\nDisallow: /team',
      'https://acmeweb.example/': '<a href="/services">Services</a><a href="/team">Team</a><p>Hello</p>',
      'https://acmeweb.example/services': '<p>We maintain Drupal 7 sites.</p>',
    }));
    expect(summary.status).toBe('ok');
    expect(summary.pages.map((item) => item.url)).toEqual(['https://acmeweb.example/', 'https://acmeweb.example/services']);
    expect(texts[1].text).toContain('Drupal 7');
  });

  it('stops when robots.txt shuts the whole site', async () => {
    const { summary } = await crawlAgency('https://acmeweb.example/', fakeFetcher({ 'https://acmeweb.example/robots.txt': 'User-agent: *\nDisallow: /' }));
    expect(summary.status).toBe('robots-disallowed');
  });

  it('reads a client homepage', async () => {
    const result = await checkClient('smithdental.example', fakeFetcher({ 'https://smithdental.example/': '<title>Smith Dental</title><meta name="generator" content="WordPress 4.9.8">' }));
    expect(result).toMatchObject({ status: 'ok', title: 'Smith Dental', platform: 'WordPress', older: true });
  });
});

describe('evidence levels', () => {
  it('takes the strongest evidence a row has', () => {
    const mentions = { Drupal: { url: 'https://acmeweb.example/services', quote: 'We build Drupal sites' } };
    const directory = { url: 'https://www.drupal.org/acme', platforms: ['Drupal'], note: 'Drupal.org organisation listing' };
    const own = { platform: 'Drupal', version: '7', how: 'generator tag', older: true, url: 'https://acmeweb.example/' };
    const client = { domain: 'client.example', url: 'https://client.example/', platform: 'Joomla', version: '3', how: '/media/jui/' };
    expect(evidenceLevel({ olderClients: [client], mentions, directory, own }).level).toBe('client-older');
    expect(evidenceLevel({ mentions, directory, own })).toMatchObject({ level: 'named-on-site', url: 'https://acmeweb.example/services' });
    expect(evidenceLevel({ directory, own }).level).toBe('directory');
    expect(evidenceLevel({ own }).level).toBe('own-site-older');
    expect(evidenceLevel({ own: { ...own, older: false } }).level).toBe('search-term-only');
  });

  it('finds platform names and a healthcare focus across pages, needing three different healthcare terms', () => {
    const pages = [page('https://a.example/', 'Websites for dentists and clinics'), page('https://a.example/industries', 'We also serve hospitals and Joomla users', 'industries')];
    const health = /\b(dentists?|hospitals?|clinics?)\b/gi;
    expect(siteMentions(pages).Joomla.url).toBe('https://a.example/industries');
    expect(focusEvidence(pages, health).terms).toEqual(['dentist', 'clinic', 'hospital']);
    expect(focusEvidence([pages[0]], health)).toBeNull();
  });

  it('does not take the agency\'s own subdomains, portals, chambers or badge sites for clients', () => {
    expect(isClientOf('smithdental.com', 'acmeweb.com')).toBe(true);
    expect(['apps.acmeweb.com', 'acmeweb.itclientportal.com', 'web.siouxfallschamber.com', '10bestseo.com', 'creativecommons.org']
      .some((client) => isClientOf(client, 'acmeweb.com'))).toBe(false);
  });

  it('maps stated platform labels to the legacy names', () => {
    expect(legacyPlatformsIn(['PHP (custom)', 'Drupal 7', 'WordPress', 'asp.net'])).toEqual(['PHP (custom)', 'Drupal', 'ASP.NET']);
  });

  it('builds the "before" level from what the earlier pipeline stored', () => {
    const seed = { stated_platforms: ['Drupal'], seed_sources: ['google_places:Drupal'] };
    expect(levelBefore({ row: readyRow(), scrubbed: { stated_platforms: ['Drupal'] }, seed })).toBe('search-term-only');
    expect(levelBefore({ row: readyRow(), scrubbed: { stated_platforms: ['Drupal', 'Joomla'] }, seed })).toBe('named-on-site');
    expect(levelBefore({ row: readyRow({ 'Client platform': 'Drupal 11' }), scrubbed: {}, seed })).toBe('search-term-only');
    expect(levelBefore({ row: readyRow({ 'Client platform': 'WordPress 4.9.1' }), scrubbed: {}, seed })).toBe('client-older');
  });
});

describe('cleaning contacts', () => {
  it('keeps plausible First Last names and rejects the junk the list carried', () => {
    expect(['Nat Rosasco', "Mary O'Brien", 'Anne-Marie Lee', 'John P. Smith', 'Sean McDonald'].every(plausibleName)).toBe(true);
    expect(['Reliable Engineering', 'It Works', 'To You', 'Job Title', 'Friendly Direct', 'Chief Creative', 'Executive Vice', 'Duda Fulfillment', 'Patricia RosascoNat', 'Nat', 'Smith Smith', 'Jane Smith (per About page)']
      .some(plausibleName)).toBe(false);
  });

  it('keeps a decision maker only when the name is on the agency\'s own pages', () => {
    const people = verifiedPeople(readyRow(), [page('https://acmeweb.example/about', 'Meet Jane Smith, our founder. Chief Creative officer at heart.')]);
    expect(people).toEqual([expect.objectContaining({ name: 'Jane Smith', title: 'Owner', foundAt: 'https://acmeweb.example/about' })]);
  });

  it('calls an email named only when it fits a person on the row', () => {
    const people = [{ name: 'Jane Smith', title: 'Owner', rank: 1 }];
    expect(emailKindStrict('jane@acmeweb.example', people, 'Acme Web Studio')).toBe('named');
    expect(['online@acmeweb.example', 'questions@acmeweb.example', 'rfps@acmeweb.example', 'staff@acmeweb.example', 'opportunity@acmeweb.example']
      .map((email) => emailKindStrict(email, people, 'Acme Web Studio'))).toEqual(['role', 'role', 'role', 'role', 'role']);
    expect(emailKindStrict('bob@acmeweb.example', people, 'Acme Web Studio')).toBe('unmatched');
    expect(emailKindStrict('jane.smith@gmail.com', people, 'Acme Web Studio')).toBe('webmail');
  });
});

describe('exclusions and labels', () => {
  it('gives the first reason that applies, and marks earlier waves instead of dropping them silently', () => {
    expect(exclusionFor(readyRow(), { earlier: { exclusion: 'white-label competitor' } })).toBe('earlier exclusion: white-label competitor');
    expect(exclusionFor(readyRow({ Website: 'https://library.example.gov/', Company: 'Metro Library Network' }))).toBe('not an agency');
    expect(exclusionFor(readyRow({ Company: 'Westshire County Council' }))).toBe('not an agency');
    expect(exclusionFor(readyRow({ 'Size band': 'large' }))).toBe('size band large');
    expect(exclusionFor(readyRow(), { emailKindNew: 'webmail' })).toBe('webmail-only email');
    expect(exclusionFor(readyRow(), { crawl: { status: 'http-404' } })).toBe('site gone in the re-crawl (404 or no DNS)');
    expect(exclusionFor(readyRow(), { crawl: { status: 'http-520' } })).toBe('');
    expect(exclusionFor(readyRow(), { crawl: { status: 'http-403' } })).toBe('');
    expect(exclusionFor(readyRow(), { earlier: { wave: 'wave-1' } })).toBe('already shortlisted (wave-1)');
  });

  it('only tags what was checked', () => {
    const evidence = { level: 'named-on-site', platforms: ['PHP (custom)', 'ASP.NET'] };
    const tags = honestTags(readyRow(), { evidence, healthcare: false, publicSector: false, emailKindNew: 'role', mxOk: true, phoneOnSite: true, wave: 'global-us' });
    expect(tags).toEqual(['agency', 'agency-global', 'global-us', 'country-us', 'evidence-named-on-site', 'php-custom', 'asp-net', 'mx-ok', 'phone-on-site', 'find-email']);
    expect(tags.some((tag) => /email-verified|verified-legacy|us-504-ada|healthcare/.test(tag))).toBe(false);
    const health = honestTags(readyRow(), { evidence, healthcare: true, emailKindNew: 'named', mxOk: false, wave: 'global-us' });
    expect(health).toEqual(expect.arrayContaining(['healthcare', 'us-504-ada', 'named-email']));
    expect(slug('PHP (custom)')).toBe('php-custom');
  });
});

describe('scoring and the import file', () => {
  const base = { olderClientCount: 0, healthcare: false, publicSector: false, size: 'small', marketing: 'led', carePrice: 99, carePlans: true, years: 12, clients: 5, people: [], emailKindNew: 'role', mxOk: true, phoneOnSite: true, drupal10: false };

  it('gives no demand to a search term, and the most to an older client site', () => {
    const search = scoreGlobal({ ...base, evidence: { level: 'search-term-only', platforms: [] }, healthcare: true });
    expect(search.lines.demand).toBe(0);
    const client = scoreGlobal({ ...base, evidence: { level: 'client-older', platforms: ['Drupal'] }, olderClientCount: 3 });
    expect(client.lines.demand).toBe(34);
    const named = scoreGlobal({ ...base, evidence: { level: 'named-on-site', platforms: ['Drupal', 'Joomla'] }, healthcare: true });
    expect(named.lines.demand).toBe(24);
    expect(named.score).toBeGreaterThan(search.score);
    // PHP or Magento alone is weak evidence, and an old PHP header is the weakest kind of older client site.
    // PHP or Magento reach named-on-site only with an older-version qualifier, and then they count like any platform.
    expect(scoreGlobal({ ...base, evidence: { level: 'named-on-site', platforms: ['PHP (custom)', 'Magento'] } }).lines.demand).toBe(18);
    expect(scoreGlobal({ ...base, evidence: { level: 'client-older', platforms: ['PHP (custom)'] } }).lines.demand).toBe(16);
    expect(client.score).toBeLessThanOrEqual(100);
  });

  it('cleans a whole row from the crawl and writes an import file with no problems', () => {
    const pages = [page('https://acmeweb.example/', 'Acme builds Drupal and Joomla sites for dentists and hospitals.'), page('https://acmeweb.example/about', 'Jane Smith founded Acme.', 'about')];
    const crawl = { status: 'ok', finalUrl: 'https://acmeweb.example/', pages: [{ status: 200 }, { status: 200 }], own: { platform: 'WordPress', version: '', older: false } };
    const clients = { 'oldclinic.example': { status: 'ok', title: 'Old Clinic', platform: 'Joomla', version: '3', how: '/media/jui/', older: true, url: 'https://oldclinic.example/' } };
    const one = cleanRow(readyRow({ Email: 'jane@acmeweb.example' }), { scrubbed: { client_domains: ['oldclinic.example', 'creativecommons.org'], email_mx_ok: 'yes', seed_sources: ['google_places:Drupal'] }, crawl, pages, clients });
    expect(one.evidence.level).toBe('client-older');
    expect(one.checkedClients.map((client) => client.domain)).toEqual(['oldclinic.example']);
    expect(one).toMatchObject({ healthcare: true, emailKindNew: 'named', exclusion: '' });
    expect(one.people.map((person) => person.name)).toEqual(['Jane Smith']);
    const two = cleanRow(readyRow({ Company: 'Beta Web', Website: 'https://beta.example/', Email: 'info@beta.example', Phone: '+1 404-555-0101' }), { crawl, pages: [page('https://beta.example/', 'We upgrade legacy PHP apps')] });
    expect(two.evidence.level).toBe('named-on-site');
    expect([one, two].every(eligible)).toBe(true);

    const table = importTable([one, two]);
    const at = (header) => IMPORT_HEADERS.indexOf(header);
    expect(table.rows[0][at('Name')]).toBe('Jane Smith');
    expect(table.rows[1][at('Name')]).toBe('');
    expect(table.rows[1][at('Phone')]).toBe(''); // the same phone as the row above is left off
    expect(table.rows[1][at('Regulatory hook')]).toBe('');
    const parsed = toTable(parseCsv(toCsv(table)));
    const mapping = guessMapping(parsed.headers);
    expect(['name', 'title', 'email', 'phone', 'company', 'website', 'industry', 'source', 'tags', 'score', 'notes'].every((target) => mapping.includes(target))).toBe(true);
    const plan = planLeadImport({ ...parsed, mapping }, { contacts: [], companies: [], tags: [] }, { now: new Date('2026-12-12T10:00:00.000Z'), newId: (() => { let n = 0; return () => `g-${++n}`; })(), batchId: 'global' });
    expect(plan.problems).toEqual([]);
    expect(plan.counts).toMatchObject({ rows: 2, created: 2, skipped: 0, duplicates: 0, badEmails: 0 });
  });
});

describe('what an agency sells, read from its own pages', () => {
  it('catches agencies that sell white-label work to other agencies, not ones in someone else\'s programme', () => {
    expect(sellsWhiteLabel([page('https://a.example/', 'Services . White Label Web Development . SEO')])).toMatchObject({ url: 'https://a.example/' });
    expect(sellsWhiteLabel([page('https://a.example/', 'Building for a client? Our web development reseller program gives agencies a partner.')])).not.toBeNull();
    expect(sellsWhiteLabel([page('https://a.example/', 'Elite is the top tier of the BigCommerce agency partner program.')])).toBeNull();
    expect(sellsWhiteLabel([page('https://a.example/', 'We design and build WordPress sites for dentists.')])).toBeNull();
  });

  it('catches developer-for-hire shops, but not agencies that mention a dedicated account team', () => {
    expect(developmentOutsourcer([page('https://a.example/', 'Staff Augmentation . Hire PHP developers . Offshore development')])).toMatchObject({ why: expect.stringMatching(/^sells developers/) });
    expect(developmentOutsourcer([page('https://a.example/', 'Java . Python . Node.js . React . Angular . Vue . Kotlin . Swift . Flutter . Laravel . PHP')])).toMatchObject({ why: '11 technologies listed, no marketing services' });
    expect(developmentOutsourcer([page('https://a.example/', 'Your dedicated team: the real people behind your account. SEO and branding.')])).toBeNull();
    expect(developmentOutsourcer([page('https://a.example/', 'The work never moves to subcontractors or offshore development shops. SEO, PPC.')])).toBeNull();
    // An agency that builds in many languages but also sells marketing is not an outsourcer.
    expect(developmentOutsourcer([page('https://a.example/', 'Java . Python . Node.js . React . Angular . Vue . Kotlin . Swift . Flutter . Laravel . PHP . SEO . Social media')])).toBeNull();
  });

  it('catches link sellers', () => {
    expect(sellsPaidLinks([page('https://a.example/', 'Pricing . Website Development . SEO Services . Buy Backlinks')])).not.toBeNull();
    expect(sellsPaidLinks([page('https://a.example/', 'Link building that earns mentions.')])).toBeNull();
  });

  it('gives each new rule its own reason', () => {
    expect(exclusionFor(readyRow(), { sells: { whiteLabel: { url: 'u', quote: 'q' } } })).toBe('sells white-label or outsourced development itself');
    expect(exclusionFor(readyRow(), { sells: { outsourcer: { url: 'u', quote: 'q' } } })).toBe('development outsourcer, not a marketing-led agency');
    expect(exclusionFor(readyRow(), { sells: { paidLinks: { url: 'u', quote: 'q' } } })).toBe('sells paid links or placements');
  });
});

describe('the US import files', () => {
  const crawl = { status: 'ok', finalUrl: 'https://x.example/', pages: [{ status: 200 }], own: { platform: '', older: false } };
  const make = (n, { text = 'We design websites.', state = 'GA', size = 'small', email } = {}) => cleanRow(
    readyRow({ Company: `Agency ${n}`, Website: `https://agency${n}.example/`, Email: email || `info@agency${n}.example`, Phone: `+1 404-555-${String(1000 + n)}`, Region: state, 'Size band': size, 'Decision maker': '', 'Other people': '' }),
    { crawl, pages: [page(`https://agency${n}.example/`, text)], scrubbed: { email_mx_ok: 'yes', seed_sources: ['google_places:Drupal'] } },
  );

  it('keeps incidental mentions out of wave A and puts older client sites first', () => {
    const real = make(1, { text: 'Custom Drupal module development for universities. SEO too.' });
    const testimonial = make(2, { text: 'We migrated to Shopify from an outdated, error-prone Drupal site, a stressful time.' });
    const tagOnly = make(3, { text: 'Portfolio . construction . Drupal . education . logo' });
    expect(incidentalEvidence(real)).toBe('');
    expect(incidentalEvidence(testimonial)).toBe('named in a testimonial, an error list or a hosting line');
    expect(incidentalEvidence(tagOnly)).toBe('named without any service beside it (a portfolio tag or a list)');
    const older = { ...make(4, { text: 'Web design and SEO.' }), evidence: { level: 'client-older', platforms: ['Drupal'], detail: 'old.com (Drupal 7)', url: '' }, olderClients: [{ domain: 'old.com' }], score: 10 };
    expect(pickWaveA([real, testimonial, tagOnly, older].sort((a, b) => b.score - a.score), 2).map((c) => c.domain)).toEqual(['agency4.example', 'agency1.example']);
  });

  it('only takes an email on the agency\'s own domain for the general file', () => {
    expect(onOwnDomain('info@acme.example', 'acme.example')).toBe(true);
    expect(onOwnDomain('jo@mail.acme.example', 'acme.example')).toBe(true);
    expect(onOwnDomain('acme@otherhost.example', 'acme.example')).toBe(false);
    // A site on a subdomain whose address is on the parent (brand.acme.example, info@acme.example) is not its own domain.
    expect(onOwnDomain('info@acme.example', 'brand.acme.example')).toBe(false);
  });

  it('builds two test groups with the same size and region mix', () => {
    const states = ['GA', 'TX', 'NY', 'CA', 'OH'];
    const evidencedPool = Array.from({ length: 30 }, (_, i) => make(100 + i, { text: 'Drupal development', state: states[i % 5], size: i % 3 ? 'small' : 'solo' }));
    const generalPool = Array.from({ length: 60 }, (_, i) => make(200 + i, { state: states[i % 5], size: i % 3 ? 'small' : 'solo' }));
    const { evidenced, general } = matchedTestGroups(evidencedPool, generalPool, 10);
    const mix = (group) => group.map((c) => `${c.row['Size band']}|${usRegion(c.row.Region)}`).sort();
    expect(evidenced).toHaveLength(10);
    expect(general).toHaveLength(10);
    expect(new Set(general.map((c) => c.domain)).size).toBe(10);
    expect(mix(general)).toEqual(mix(evidenced));
  });

  it('writes general rows with no platform, client or regulation claims, scored out of 55', () => {
    const general = make(300, { text: 'Web design . SEO . Social media . Website care plans' });
    expect(general.evidence.level).toBe('search-term-only');
    const row = Object.fromEntries(GENERAL_HEADERS.map((header, index) => [header, generalRow(general)[index]]));
    expect(row.Tags.split('; ')).toEqual(['agency', 'agency-global', 'agency-general', 'country-us', 'mx-ok', 'phone-on-site', 'find-email']);
    expect(row.Notes).not.toMatch(/drupal|joomla|php|legacy|504|healthcare|client/i);
    expect(row.Notes).toContain('Services named on its site: web design, SEO, social media, website maintenance.');
    expect(Number(row.Score)).toBeLessThanOrEqual(55);
    expect(row['Score breakdown']).toMatch(/out of 55/);
  });

  it('never puts the same agency in both files', () => {
    const evidencedRow = make(400, { text: 'Drupal development' });
    const twin = make(401, { email: evidencedRow.row.Email });
    const { evidenced, general } = usExports([evidencedRow, twin, make(402)]);
    expect(evidenced.map((c) => c.domain)).toEqual(['agency400.example']);
    expect(general.map((c) => c.domain)).toEqual(['agency402.example']);
  });
});

describe('the review of wave A', () => {
  it('does not count a bare PHP, ASP.NET or Magento, or a modern PHP framework, as legacy work', () => {
    const named = (text) => Object.keys(siteMentions([page('https://a.example/', text)]));
    expect(named('PHP Web Development . WordPress')).toEqual([]);
    expect(named('Laravel is the most popular PHP framework for robust apps')).toEqual([]);
    expect(named('Magento development and ASP.NET Core APIs')).toEqual([]);
    expect(named('Legacy PHP modernization for older apps')).toEqual(['PHP (custom)']);
    expect(named('We maintain ASP.NET Web Forms sites')).toEqual(['ASP.NET']);
    expect(named('Magento 1 to Shopify migrations')).toEqual(['Magento']);
    expect(named('Drupal development')).toEqual(['Drupal']);
  });

  it('marks agencies that name two or more enterprise platforms as too large', () => {
    expect(enterpriseScale([page('https://a.example/', 'Sitecore . Optimizely . Drupal')])).toMatchObject({ why: 'enterprise platforms named: sitecore, optimizely' });
    expect(enterpriseScale([page('https://a.example/', 'We build on Umbraco and Sitecore')])).toBeNull();
    expect(exclusionFor(readyRow(), { sells: { enterprise: { url: 'u', quote: 'q' } } })).toBe('enterprise-scale agency, too large for this offer');
  });

  it('replaces a finance, support or RFP inbox with another address on the agency\'s own pages, or says why not', () => {
    const pages = [page('https://acme.example/contact', 'Write to rfps@acme.example or hello@acme.example. Jane: jane@acme.example. Billing: billing@acme.example')];
    expect(firstContactEmail('rfps@acme.example', pages, 'acme.example', readyRow())).toEqual({ email: 'jane@acme.example', url: 'https://acme.example/contact', problem: '' });
    expect(firstContactEmail('rfps@acme.example', [page('https://acme.example/', 'hello@acme.example')], 'acme.example', readyRow({ 'Decision maker': '' })).email).toBe('hello@acme.example');
    expect(firstContactEmail('finance@acme.example', [], 'acme.example', readyRow())).toMatchObject({ email: 'finance@acme.example', problem: 'the only address is finance@, not one for a first email' });
    expect(firstContactEmail('info@acme.example', pages, 'acme.example', readyRow()).email).toBe('info@acme.example');
  });

  it('gives every US row a two-letter state and spots addresses abroad', () => {
    expect(usState('Atlanta, Georgia USA')).toBe('GA');
    expect(usState('Chicago, USA')).toBe('IL');
    expect(usState('Philadelphia, United States')).toBe('PA');
    expect(usState('Colorado Springs, CO, United States')).toBe('CO');
    expect(usState('', '6045 River Bend Dr, Lisle, IL 60532, USA')).toBe('IL');
    expect(usState('United States')).toBe('');
    expect(addressOutsideUs(readyRow({ Address: '7th Floor, Prestige Tech Park, Bengaluru, Karnataka 560103, India' }))).toBe(true);
    expect(addressOutsideUs(readyRow({ Address: '1 Peach St, Atlanta, GA 30301, USA' }))).toBe(false);
  });

  it('leads wave A only with agencies that plainly sell older-platform work or have a US client on one', () => {
    const withMentions = (text, extra = {}) => ({ evidence: { level: 'named-on-site', platforms: ['Drupal'], detail: '' }, mentions: siteMentions([page('https://a.example/', text)]), marketingServices: 2, contactProblem: '', ...extra });
    expect(plainlySells(withMentions('Services . Drupal development in Atlanta'))).toMatchObject({ platform: 'Drupal' });
    expect(waveAProblem(withMentions('Sitecore, Drupal, WordPress, Umbraco: the website platform scene is rich'))).toBe('names a platform without plainly selling work on it');
    expect(waveAProblem(withMentions('Development . Drupal . E . Ecommerce'))).toBe('names a platform without plainly selling work on it');
    expect(waveAProblem(withMentions('Job openings . Drupal Integration Developer'))).toBe('named in a testimonial, an error list or a hosting line');
    expect(waveAProblem(withMentions('Drupal development', { marketingServices: 0 }))).toBe('no marketing services named on its site');
    expect(waveAProblem(withMentions('Drupal development', { contactProblem: 'the only address is finance@, not one for a first email' }))).toMatch(/finance@/);
    const abroad = { evidence: { level: 'client-older' }, olderClients: [{ domain: 'voicebase.de' }], marketingServices: 1, contactProblem: '' };
    expect(waveAProblem(abroad)).toBe('its only older client sites are abroad');
    expect(waveAProblem({ ...abroad, olderClients: [{ domain: 'oldclinic.com' }] })).toBe('');
  });
});
