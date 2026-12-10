/**
 * Guards against mistaking a directory or data site for a provider's own website.
 * A directory page lists the provider's phone and address, so a phone-or-address match alone is not proof.
 * Pure functions, shared by website discovery and its tests.
 */

const LEGAL = new Set(['llc', 'pllc', 'pc', 'pa', 'inc', 'ltd', 'lp', 'llp', 'corp', 'corporation', 'co', 'company', 'sc', 'psc', 'the', 'dba', 'incorporated', 'of', 'and', 'for', 'at', 'in']);

// Words too common in provider names to tell one organisation from another.
const GENERIC = new Set([
  'home', 'health', 'healthcare', 'care', 'hospice', 'services', 'service', 'agency', 'nursing', 'nurse', 'nurses', 'visiting',
  'association', 'center', 'centre', 'medical', 'group', 'county', 'community', 'senior', 'living', 'rehab', 'rehabilitation',
  'therapy', 'physical', 'clinic', 'associates', 'family', 'practice', 'physicians', 'partners', 'solutions', 'network', 'system',
  'regional', 'valley', 'north', 'south', 'east', 'west', 'central', 'american', 'national', 'first', 'quality', 'premier',
  'professional', 'comfort', 'palliative', 'wellness', 'management', 'homecare', 'homehealth', 'hospital', 'skilled', 'facility',
]);

// Sites that list many providers. Checked against the registrable name, so "care" means care.com, not apexcare.com.
export const DIRECTORY_SITES = new Set([
  'facebook', 'instagram', 'linkedin', 'twitter', 'x', 'youtube', 'yelp', 'healthgrades', 'vitals', 'zocdoc', 'webmd', 'npiprofile',
  'npidb', 'npino', 'hipaaspace', 'medicare', 'cms', 'caredash', 'doximity', 'sharecare', 'usnews', 'bbb', 'mapquest', 'yellowpages',
  'manta', 'bizapedia', 'opencorporates', 'google', 'apple', 'bing', 'indeed', 'glassdoor', 'psychologytoday', 'carelistings', 'caring',
  'agingcare', 'seniorly', 'aplaceformom', 'homehealthcareagencies', 'medicaid', 'nursinghomesite', 'propublica', 'brevy', 'dnb',
  'zoominfo', 'rocketreach', 'chamberofcommerce', 'mylivingchoice', 'uborahealth', 'nursa', 'allianceforcareathome',
  'nationalhospiceanalytics', 'causeiq', 'seniorcarefinder', 'mycaringplan', 'care', 'bloomberg', 'mightycause', 'guidestar', 'candid',
  'seniorliving', 'seniorhousingnet', 'senioradvisor', 'homecare', 'hospicefoundation', 'nhpco', 'wikipedia', 'crunchbase', 'ziprecruiter',
  'simplyhired', 'salary', 'findhelp', 'auntbertha', 'nextdoor', 'foursquare', 'superpages', 'whitepages', 'cylex', 'loc8nearme',
  'careavailability', 'beingpatient', 'senioridy', 'senioradvice', 'rivvi', 'specialneeds', 'seniorcare', 'thecareratings',
  'openplacement', 'blackhealth', 'shiftnex', 'allnurses', 'digitalcare60', 'idealist', 'nursinghomes', 'nationalhospicelocator',
  'homecareatlas', 'senior65care', 'findmycare', 'careinhomes', 'agingchoices', 'homehealthscheduling', 'doxo', 'seniorsguide',
  'homehealthcarenews', 'instrumentl', 'hireology', 'benevity', 'ltcnews', 'findcandor', 'apta', 'areaofficeonaging',
  'floridahomehealthdirectory',
  'healthcare4ppl', 'providerwire', 'medicalnewstoday', 'ratemds', 'wellness', 'hospicecompare', 'medicarelist', 'dexknows', 'birdeye',
]);

/** "www.apex-hh.co.uk" → "apex-hh"; the part of the host a business chooses. */
export function siteName(host) {
  const parts = String(host || '').toLowerCase().replace(/^www\./, '').split('.');
  if (parts.length <= 1) return parts[0] || '';
  const twoPartTld = parts.length > 2 && parts[parts.length - 1].length === 2 && parts[parts.length - 2].length <= 3;
  return parts[parts.length - (twoPartTld ? 3 : 2)];
}

export function isDirectorySite(host) {
  const h = String(host || '').toLowerCase();
  return DIRECTORY_SITES.has(siteName(h)) || /\.gov$/.test(h);
}

function words(name) {
  return String(name || '').toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean);
}

/** The words that set this organisation's name apart, across its trading and legal names. */
export function distinctiveTokens(names) {
  const out = new Set();
  for (const name of names) for (const w of words(name)) if (w.length >= 4 && !LEGAL.has(w) && !GENERIC.has(w)) out.add(w);
  return [...out];
}

function acronyms(names) {
  const out = new Set();
  for (const name of names) {
    const ws = words(name).filter((w) => !LEGAL.has(w));
    if (ws.length >= 3) out.add(ws.map((w) => w[0]).join(''));
  }
  return [...out];
}

/**
 * Does this site look like it belongs to the organisation? True when the site's own name contains a distinctive
 * word from the organisation's name, or starts with its initials, or the homepage title names it.
 */
export function nameAffinity({ host, title = '', names }) {
  const site = siteName(host).replace(/[^a-z0-9]/g, '');
  const tokens = distinctiveTokens(names);
  if (tokens.some((t) => site.includes(t))) return true;
  if (acronyms(names).some((a) => site.startsWith(a))) return true;
  // Short brand names such as "3HC" have no long word to match on: accept the site when it is exactly that name.
  if (names.some((name) => { const joined = words(name).filter((w) => !LEGAL.has(w)).join(''); return joined.length >= 3 && joined === site; })) return true;
  const titleWords = new Set(words(title));
  return tokens.some((t) => titleWords.has(t));
}

/**
 * Site addresses claimed by more than `max` differently named accounts: almost always a directory or a head office.
 * Entries are { url, name }. Branches of one organisation that share its site and its name count once.
 */
export function overclaimedSites(entries, max = 3) {
  const namesBySite = new Map();
  for (const entry of entries) {
    if (!entry?.url) continue;
    if (!namesBySite.has(entry.url)) namesBySite.set(entry.url, new Set());
    namesBySite.get(entry.url).add(distinctiveTokens([entry.name ?? '']).sort().join(' ') || String(entry.name ?? '').toLowerCase());
  }
  return new Set([...namesBySite].filter(([, names]) => names.size > max).map(([url]) => url));
}
