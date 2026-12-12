#!/usr/bin/env node
/**
 * Cleans the "global agency" lists (data/agency_global/ready_to_email.csv and phone_first_research.csv) and cuts a
 * US shortlist the owner can review before anything is imported.
 *
 *   node scripts/prospecting/agency_evidence.mjs            fetch the agency sites and client sites first (cached)
 *   node scripts/prospecting/clean_global_agencies.mjs [--shortlist 200] [--min-shortlist 150]
 *
 * For every row it decides how strong the evidence is that the agency works on an older platform (EVIDENCE_LEVELS),
 * applies the exclusions with a reason, cleans the contact fields, replaces labels that overstate what was checked,
 * and scores it again with the 100-point model from score_agencies.mjs, with demand taken from the evidence level.
 *
 * Writes to data/agency_global/cleaned/: cleaned_all.csv (every ready row), shortlist_us.csv (import format),
 * reserve_uk.csv, reserve_ca.csv, reserve_au.csv (not for import now), phone_first_evidence.csv and SUMMARY.md.
 * Never changes the input files.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CACHE_DIR, CLEAN_DIR, GLOBAL_DIR, NOT_CLIENT, PLATFORM_TERMS, readJson, readPages } from './agency_evidence.mjs';
import { readableName, toCsv } from './export_for_import.mjs';
import { SCORING, emailFitsPerson, emailKind, hasCarePlans, normalDomain, parsePeople, readTable } from './score_agencies.mjs';

const EARLIER_SCORED = process.env.AGENCY_SCORED || join(import.meta.dirname, '..', '..', 'data', 'agency_partners', 'agencies_scored.csv');

/* ───────────── Evidence ───────────── */

/** Strongest first. A row takes the first level it has evidence for. */
export const EVIDENCE_LEVELS = ['client-older', 'named-on-site', 'directory', 'own-site-older', 'search-term-only'];
export const LEVEL_LABELS = {
  'client-older': 'A client site runs an older platform (checked live)',
  'named-on-site': "A legacy platform is named on the agency's own site",
  directory: 'Listed in the Drupal.org or Joomla directory, or in our earlier research',
  'own-site-older': "The agency's own site runs an older platform",
  'search-term-only': 'Only the search term or an asset path suggested a legacy platform',
};
export const LEGACY = Object.keys(PLATFORM_TERMS);
// PHP is a general programming language and Magento 2 is current, so naming them alone says little about older work.
export const WEAK_PLATFORMS = new Set(['PHP (custom)', 'Magento']);

/** "PHP (custom)", "Drupal 7", "asp.net" from any list → the platform names used in PLATFORM_TERMS. */
export function legacyPlatformsIn(values) {
  const found = new Set();
  for (const value of [].concat(values ?? []).flatMap((item) => String(item).split(/[,;]/))) {
    for (const [platform, pattern] of Object.entries(PLATFORM_TERMS)) {
      if (pattern.test(value) || (platform === 'PHP (custom)' && /\bphp\b/i.test(value))) found.add(platform);
    }
  }
  return [...found];
}

/**
 * The evidence level for one agency and what backs it.
 *   olderClients: [{ domain, url, platform, version, how }] client sites read live as older.
 *   mentions: { platform: { url, quote } } legacy platforms named on the agency's own pages.
 *   directory: { url, note } when a directory or our earlier research lists a legacy platform for it.
 *   own: the agency homepage fingerprint.
 */
export function evidenceLevel({ olderClients = [], mentions = {}, directory = null, own = null }) {
  if (olderClients.length) {
    const first = olderClients[0];
    return { level: 'client-older', url: first.url, platforms: [...new Set(olderClients.map((client) => client.platform))], detail: olderClients.map((client) => `${client.domain} (${client.platform}${client.version ? ` ${client.version}` : ''}, ${client.how})`).join('; ') };
  }
  const named = Object.keys(mentions);
  if (named.length) {
    const first = mentions[named[0]];
    return { level: 'named-on-site', url: first.url, platforms: named, detail: `"${first.quote}"` };
  }
  if (directory) return { level: 'directory', url: directory.url || '', platforms: directory.platforms || [], detail: directory.note };
  if (own?.older) return { level: 'own-site-older', url: own.url || '', platforms: [own.platform], detail: `${own.platform}${own.version ? ` ${own.version}` : ''} (${own.how})` };
  return { level: 'search-term-only', url: '', platforms: [], detail: '' };
}

/** Legacy platforms named on the agency's pages, each with the first page and a short quote. */
export function siteMentions(pages) {
  const found = {};
  for (const page of pages) {
    for (const [platform, pattern] of Object.entries(PLATFORM_TERMS)) {
      if (found[platform]) continue;
      const match = pattern.exec(page.text);
      if (match) found[platform] = { url: page.url, quote: page.text.slice(Math.max(0, match.index - 60), match.index + match[0].length + 60).replace(/\s*\.\s*\.\s*/g, ' . ').trim() };
    }
  }
  return found;
}

// A healthcare or public-sector focus needs three different terms on the agency's own pages, not a word or two in an
// industries list.
const HEALTH_TERMS = /\b(healthcare|health care|medical practices?|medical offices?|medical groups?|medical websites?|dental practices?|dental offices?|dentists?|hospitals?|health systems?|clinics|physicians?|chiropract\w+|orthodont\w+|behavioral health|mental health|home health|hospice|senior living|pharmac(y|ies|eutical)|veterinar\w+|therapists?)\b/gi;
const PUBLIC_TERMS = /\b(government|governments|municipal\w*|public sector|local government|county governments?|state agenc\w+|federal agenc\w+|school districts?|councils|cities and counties|public agenc\w+|government agenc\w+)\b/gi;

// A client homepage whose title says it is a practice, clinic or care provider.
export const HEALTH_CLIENT = /\b(dental|dentist\w*|medical|medicine|health|clinic|hospital|chiropract\w+|orthodont\w+|pediatric\w*|physicians?|therapy|hospice|senior care|home care|urgent care|dermatolog\w+|optometr\w+|podiatr\w+|surgery|surgical)\b/i;

export const FOCUS_TERMS_NEEDED = 3;

export function focusEvidence(pages, pattern) {
  const terms = new Map();
  for (const page of pages) {
    for (const match of page.text.matchAll(pattern)) {
      const term = match[0].toLowerCase().replace(/s$/, '');
      if (!terms.has(term)) terms.set(term, { url: page.url, quote: page.text.slice(Math.max(0, match.index - 50), match.index + match[0].length + 50).trim() });
    }
  }
  if (terms.size < FOCUS_TERMS_NEEDED) return null;
  const [first] = terms.values();
  return { url: first.url, terms: [...terms.keys()].slice(0, 6), quote: first.quote };
}

// Badge, directory and membership sites agencies link to from their footers, and client portals: not client sites.
const NOT_CLIENT_SITE = /(^|\.)(10bestseo|dmca|aaf|astratoy|trustedsite|sitelock|norton|mcafee|topseos|expertise|upcity|sortlist|themanifest|agencyspotter|bark|thumbtack|houzz|angi|homeadvisor|alignable|nextdoor|manta|yellowpages|mapquest|crunchbase|glassdoor|indeed|bizjournals|inc|forbes|semrush|ahrefs|moz|yoast|elementor|wpbeaverbuilder|gravityforms|godaddy|namecheap|hostgator|dreamhost|ionos|cpanel|whmcs|itclientportal|clientportal|chamberorganizer|growthzoneapp|chambermaster|weblinkconnect)\.[a-z.]+$|chamber|clientportal|portal\./i;
const rootLabel = (host) => String(host).split('.').slice(-2)[0] || '';

/** True when `client` can be one of `agency`'s client sites: not the agency's own subdomain, a tool or a directory. */
export function isClientOf(client, agency) {
  if (!client || client === agency || NOT_CLIENT.test(client) || NOT_CLIENT_SITE.test(client)) return false;
  const own = rootLabel(agency);
  return !(own && (client.endsWith(`.${agency}`) || client.split('.').includes(own)));
}

/* ───────────── Contacts ───────────── */

// Words that turn up in the decision-maker column but are not names ("Chief Creative", "To You (Partner)", "Job Title").
const NOT_NAME_WORDS = new Set(`
  a an the to you your our us we me my and or of for with by at in on job title friendly direct chief creative executive director partner
  partners owner owners founder founders principal president vice manager lead senior head officer client clients service services sales
  support contact about home studio studios agency media group solutions development developer developers account project strategy
  technology operations business product content social brand design designer designers art ux ui seo ceo cto coo cfo cmo meet hello hi
  welcome read more view learn privacy policy terms team staff web digital marketing creative google duda fulfillment wordpress drupal
  joomla office admin info company inc llc ltd pty co corp new york san los las santa north south east west city county street avenue
  road suite floor review reviews testimonial testimonials case study work portfolio success story stories partner program award awards
  certified expert experts specialist specialists engineer engineers consultant consultants strategist strategists copywriter
  photographer coordinator assistant associate intern advisor board member members our-team happy customer customers family
  it works reliable engineering quality custom smart great best solution pro pros tech systems network networks cloud data
  software apps app mobile labs lab partners hosting host managed security secure growth local national global
  community acquia pantheon drupal joomla shopify partner
`.trim().split(/\s+/));

const NAME_PART = /^(?:[A-Z][a-z]+(?:[-'][A-Z]?[a-z]+)*|(?:Mc|Mac|O'|D'|De|Van|Le|La)[A-Z][a-z]+)$/;

/** A plausible "First Last" (optionally a middle initial or a third name), with no job words or run-together names. */
export function plausibleName(name) {
  const value = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (!value || /[()[\]{}@\d,;:/|"]/.test(value)) return false;
  const parts = value.split(' ');
  if (parts.length < 2 || parts.length > 3) return false;
  const middleOk = (part, index) => index > 0 && index < parts.length - 1 && /^[A-Z]\.?$/.test(part);
  if (!parts.every((part, index) => middleOk(part, index) || NAME_PART.test(part))) return false;
  if (parts.some((part) => NOT_NAME_WORDS.has(part.replace(/\.$/, '').toLowerCase()))) return false;
  if (parts[0].length < 2 || parts[0].toLowerCase() === parts.at(-1).toLowerCase()) return false;
  return true;
}

const TITLE_WORDS = /\b(owner|co-?owner|founder|co-?founder|principal|president|ceo|chief|director|partner|managing|manager|lead|head|vp|vice president|cto|coo|cmo|cfo|officer|developer|designer|strategist|consultant|proprietor)\b/i;
const cleanPersonTitle = (title) => {
  const value = String(title ?? '').trim();
  if (!value || value.length > 50 || !TITLE_WORDS.test(value) || /\b(per|via|site|page|listed|linkedin|mentioned|according|see)\b/i.test(value)) return '';
  return value;
};

const squash = (value) => String(value ?? '').replace(/\s+/g, ' ');

/**
 * The row's people, kept only when the name is a plausible "First Last" and appears, exactly, on one of the
 * agency's own pages. Each comes back with the page it was found on.
 */
export function verifiedPeople(row, pages) {
  const people = parsePeople([row['Decision maker'], row['Other people']].filter(Boolean).join('; '));
  const seen = new Set();
  const kept = [];
  for (const person of people) {
    const name = squash(person.name);
    if (seen.has(name.toLowerCase()) || !plausibleName(name)) continue;
    seen.add(name.toLowerCase());
    const page = pages.find((item) => squash(item.text).includes(name));
    if (page) kept.push({ ...person, name, title: cleanPersonTitle(person.title), foundAt: page.url });
  }
  return kept;
}

const EXTRA_ROLE_LOCALS = new Set(`
  online questions question rfp rfps staff opportunity opportunities newbusiness bizdev enquiry inquire hire hireus workwithus letschat chat
  contactme mailbox reception frontdesk appointments booking bookings orders order ecommerce shop store webdev webteam devteam digitalteam
  crew folks people humans greetings ideas success results kontakt wordpress drupal joomla php estimates estimate proposals proposal
  newproject projects support2 hello1 info1 marketing1 info2 sales1 contact1 team1 office1 general1 mail1 email accounts1 partnerships
`.trim().split(/\s+/));
const WEBMAIL = /@(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|aol|icloud|me|mac|comcast|att|sbcglobal|bellsouth|verizon|cox|charter|earthlink|protonmail|proton|zoho|gmx|btinternet|bigpond|optusnet|shaw|rogers|sympatico|telus|ntlworld|virginmedia|sky|talktalk)\.[\w.]+$/i;

/**
 * "named" only when the address fits a plausible person named on the row; "role" for a shared inbox (including
 * online@, questions@, rfps@, staff@, opportunity@); "webmail" for a free mail service; "unmatched" for anything else.
 */
export function emailKindStrict(email, people, company = '') {
  const value = String(email ?? '').trim().toLowerCase();
  if (!value.includes('@')) return '';
  if (WEBMAIL.test(value)) return 'webmail';
  const local = value.split('@')[0];
  if (EXTRA_ROLE_LOCALS.has(local) || EXTRA_ROLE_LOCALS.has(local.replace(/[^a-z]/g, '')) || emailKind(value, company) === 'role') return 'role';
  const match = people.find((person) => plausibleName(person.name) && emailFitsPerson(value, person));
  return match ? 'named' : 'unmatched';
}

/* ───────────── Exclusions ───────────── */

export const NON_AGENCY_DOMAIN = /\.(gov|mil|edu)(\.[a-z]{2})?$|\.(gov|nhs|police|sch|ac|parliament|mod)\.uk$|\.gc\.ca$|\.(gov|edu|vic\.gov|nsw\.gov|qld\.gov)\.au$|\.k12\.[a-z]{2}\.us$|\.(state|ci|co|lib|cc)\.[a-z]{2}\.us$/i;
export const NON_AGENCY_NAME = /\b(council|library|libraries|university|college|school district|public schools?|county of|city of|town of|village of|borough of|ministry|department of|department city|government|foundation|museum|church|parish|hospital|chamber of commerce|association|society|federation|institute|trust|charity|nhs|regional (library|network)|public works|development (corporation|district)|community development|housing|theat(re|er)|magazine|small business development|bureau of)\b/i;
// Found by eye in both lists (December 2026): not agencies, though neither rule above catches them.
// Web hosts rather than agencies, found among the top-scored rows.
export const WEB_HOSTS = new Set(['scalahosting.com', 'cfdynamics.com', 'glowhost.com']);
export const NOT_AGENCY_DOMAINS = new Set([
  // Found when the top 40 were read live: a real-estate company and a retail marketing software product.
  'dtplv.com', 'snapretail.com',
  'hacm.org', 'npconnect.org', 'opensourcematters.org', 'bureauveritas.com.au', 'mmac.org', 'communitydc.org', 'nationaltheatre.org.uk', 'idahosbdc.org',
]);
// Names the rules catch that are agencies after all (reviewed by eye, December 2026). Keyed by domain.
export const REVIEWED_AGENCIES = new Set(['cityoftreestech.com', 'codeandtrust.com', 'dev.ngo', 'cakedc.com']);

/** The first reason this row is left out, or '' when it may be shortlisted. Earlier waves are marked, not dropped. */
export function exclusionFor(row, { earlier = null, crawl = null, emailKindNew = '', scrubbed = null } = {}) {
  const domain = normalDomain(row.Website);
  if (earlier?.exclusion) return `earlier exclusion: ${earlier.exclusion}`;
  if (scrubbed?.white_label_competitor === 'yes') return 'white-label competitor (flagged by the global crawl)';
  if (WEB_HOSTS.has(domain)) return 'web host, not an agency';
  if (NOT_AGENCY_DOMAINS.has(domain) || (!REVIEWED_AGENCIES.has(domain) && (NON_AGENCY_DOMAIN.test(domain) || NON_AGENCY_NAME.test(row.Company)))) return 'not an agency';
  if (/hosting/i.test(row.Company) && !/design|develop|marketing|agency|studio|creative|digital|web\s?site/i.test(row.Company)) return 'web host, not an agency';
  if (String(row['Size band']).toLowerCase() === 'large') return 'size band large';
  if (emailKindNew === 'webmail') return 'webmail-only email';
  // Only a page that is gone or a domain that no longer resolves. 5xx and dropped connections are usually a firewall
  // turning the crawler away from a live site, so those rows stay in, just without fresh evidence.
  if (crawl && /^(http-(404|410)|ENOTFOUND)$/.test(crawl.status || '')) return 'site gone in the re-crawl (404 or no DNS)';
  if (earlier?.wave && /^wave-\d$/.test(earlier.wave)) return `already shortlisted (${earlier.wave})`;
  return '';
}

/* ───────────── Labels ───────────── */

export const slug = (value) => String(value ?? '').toLowerCase().replace(/\+/g, 'plus').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** New tags: nothing claims more than was checked. */
export function honestTags(row, { evidence, healthcare, publicSector, emailKindNew, mxOk, phoneOnSite, drupal10, wave }) {
  const country = String(row.Country || '').toLowerCase();
  const hook = (healthcare || publicSector) && row['Regulatory hook'] ? slug(row['Regulatory hook']) : '';
  return [...new Set([
    'agency', 'agency-global', wave, country ? `country-${country}` : '', `evidence-${evidence.level}`,
    ...(evidence.level === 'search-term-only' ? [] : evidence.platforms.map(slug)),
    evidence.level === 'client-older' ? 'older-client-site' : '',
    healthcare ? 'healthcare' : '', publicSector ? 'public-sector' : '', hook, drupal10 ? 'drupal10-client' : '',
    mxOk ? 'mx-ok' : '', phoneOnSite ? 'phone-on-site' : '',
    emailKindNew === 'named' ? 'named-email' : emailKindNew ? 'find-email' : '',
  ].filter(Boolean))];
}

/* ───────────── Score ───────────── */

/**
 * The same five lines and maxima as score_agencies.mjs (demand 40, handover 25, sell 15, reach 15, timing 5). Demand
 * comes from the evidence level instead of the mapped client book; a row with only a search term gets no demand.
 */
export const GLOBAL_SCORING = {
  demand: {
    level: { 'client-older': 26, 'named-on-site': 18, directory: 12, 'own-site-older': 6, 'search-term-only': 0 },
    // The same level backed only by weak signals: client sites whose only sign of age is a PHP version below 8.1 in the
    // server header, or a site that names only PHP or Magento.
    weakClientOlder: 16, weakNamedOnSite: 10,
    perExtraOlderClient: 4, extraOlderClientCap: 8, // more older client sites, up to +8
    secondPlatformNamed: 2, // two or more legacy platforms named on the site
    healthcare: 4, publicSector: 4, // a focus found on the agency's own pages (not for search-term-only rows)
  },
  reach: { owner: 7, otherPerson: 3, namedEmail: 5, mxAndPhone: 3 },
  timing: { drupal10Client: 2, healthcare: 2, publicSector: 1 },
};

const round1 = (value) => Math.round(value * 10) / 10;
const clamp = (value, max) => Math.max(0, Math.min(max, value));

export function scoreGlobal({ evidence, olderClientCount = 0, healthcare, publicSector, size, marketing, carePrice, carePlans, years, clients, people, emailKindNew, mxOk, phoneOnSite, drupal10 }) {
  const G = GLOBAL_SCORING;
  const S = SCORING;
  const weak = evidence.platforms.length > 0 && evidence.platforms.every((platform) => WEAK_PLATFORMS.has(platform));
  let demand = G.demand.level[evidence.level] ?? 0;
  if (weak && evidence.level === 'client-older') demand = G.demand.weakClientOlder;
  if (weak && evidence.level === 'named-on-site') demand = G.demand.weakNamedOnSite;
  if (evidence.level === 'client-older') demand += Math.min(G.demand.extraOlderClientCap, G.demand.perExtraOlderClient * Math.max(0, olderClientCount - 1));
  if (evidence.level === 'named-on-site' && evidence.platforms.filter((platform) => !WEAK_PLATFORMS.has(platform)).length >= 2) demand += G.demand.secondPlatformNamed;
  if (evidence.level !== 'search-term-only') demand += (healthcare ? G.demand.healthcare : 0) + (publicSector ? G.demand.publicSector : 0);
  demand = clamp(demand, S.demand.max);

  const care = carePrice == null ? (carePlans ? S.handover.carePrice.unpriced : 0)
    : carePrice <= S.handover.carePrice.cheapAtMost ? S.handover.carePrice.cheap : carePrice <= S.handover.carePrice.middleAtMost ? S.handover.carePrice.middle : S.handover.carePrice.dear;
  const handover = clamp((S.handover.size[size] ?? S.handover.size.unknown) + (S.handover.marketingLed[marketing] ?? 0) + care, S.handover.max);

  const yearPoints = years == null ? 0 : years >= S.sell.years.longFrom ? S.sell.years.long : years >= S.sell.years.mediumFrom ? S.sell.years.medium : S.sell.years.short;
  const sell = clamp(S.sell.clients.points * Math.min(clients, S.sell.clients.full) / S.sell.clients.full + (carePlans ? S.sell.carePlans : 0) + yearPoints, S.sell.max);

  const owner = people.find((person) => person.rank === 1);
  const reach = clamp((owner ? G.reach.owner : people.length ? G.reach.otherPerson : 0) + (emailKindNew === 'named' ? G.reach.namedEmail : 0) + (mxOk && phoneOnSite ? G.reach.mxAndPhone : 0), S.reach.max);

  const timing = clamp((drupal10 ? G.timing.drupal10Client : 0) + (healthcare ? G.timing.healthcare : 0) + (publicSector ? G.timing.publicSector : 0), S.timing.max);
  const lines = { demand: round1(demand), handover: round1(handover), sell: round1(sell), reach: round1(reach), timing: round1(timing) };
  const score = Math.round(Object.values(lines).reduce((sum, value) => sum + value, 0));
  const breakdown = `demand ${lines.demand}/40 (${evidence.level}${weak ? ', weak: PHP or Magento only' : ''}${healthcare ? ', healthcare' : ''}${publicSector ? ', public sector' : ''}); handover ${lines.handover}/25 (size ${size}${marketing ? `, marketing-${marketing}` : ''}${carePrice != null ? `, care from ${carePrice}/mo` : ''}); sell ${lines.sell}/15 (${clients} client sites${carePlans ? ', care plans' : ''}${years != null ? `, ${years} years` : ''}); reach ${lines.reach}/15 (${owner ? `owner ${owner.name}` : people.length ? 'named person' : 'no named person'}, email ${emailKindNew || 'none'}); timing ${lines.timing}/5`;
  return { score, lines, breakdown };
}

/* ───────────── Before the re-crawl ───────────── */

const olderByStoredVersion = (platformLabel) => {
  const label = String(platformLabel ?? '');
  let match = /^Drupal (\d+)/.exec(label);
  if (match) return Number(match[1]) <= 9;
  match = /^WordPress (\d+)\.(\d+)/.exec(label);
  if (match) return Number(match[1]) < 6;
  match = /^Joomla (\d+)\./.exec(label);
  if (match) return Number(match[1]) <= 3;
  return /^(ColdFusion|Magento 1|DotNetNuke)/.test(label);
};

/** The same ladder using only what the earlier pipeline stored, so the two tables can be compared. */
export function levelBefore({ row, scrubbed, seed }) {
  if (olderByStoredVersion(row['Client platform'])) return 'client-older';
  const seedLegacy = new Set(legacyPlatformsIn(seed?.stated_platforms || []));
  const added = legacyPlatformsIn(scrubbed?.stated_platforms || []).filter((platform) => !seedLegacy.has(platform));
  if (added.length) return 'named-on-site';
  const sources = seed?.seed_sources || scrubbed?.seed_sources || [];
  if (sources.some((source) => /^(drupal_org_api|joomla_jrd|v1_research)/.test(source)) && seedLegacy.size) return 'directory';
  if (olderByStoredVersion(row['Own platform'])) return 'own-site-older';
  return 'search-term-only';
}

/* ───────────── Rows ───────────── */

const digits = (value) => String(value ?? '').replace(/\D/g, '').slice(-10);

/** Everything decided about one input row. Pure: all inputs are passed in. */
export function cleanRow(row, { scrubbed = null, seed = null, earlier = null, crawl = null, pages = [], clients = {} }) {
  const domain = normalDomain(row.Website);
  const clientDomains = [...new Set([...(scrubbed?.client_domains || []), normalDomain(row['Sample legacy client'])].filter(Boolean))]
    .filter((client) => isClientOf(client, domain));
  const checkedClients = clientDomains.map((client) => ({ domain: client, ...(clients[client] || {}) }));
  const olderClients = checkedClients.filter((client) => client.status === 'ok' && client.older);
  const drupal10 = checkedClients.some((client) => client.drupal10);

  const mentions = siteMentions(pages);
  const sources = seed?.seed_sources || scrubbed?.seed_sources || [];
  let directory = null;
  const earlierLegacy = legacyPlatformsIn(earlier?.platforms || '');
  if (sources.includes('drupal_org_api') || sources.includes('joomla_jrd')) {
    directory = { url: scrubbed?.drupal_org_url || '', platforms: sources.includes('joomla_jrd') ? ['Joomla'] : ['Drupal'], note: sources.includes('joomla_jrd') ? 'Joomla Resources Directory listing' : 'Drupal.org organisation listing' };
  } else if (earlierLegacy.length) {
    directory = { url: '', platforms: earlierLegacy, note: `earlier research listed ${earlierLegacy.join(', ')}` };
  } else if (sources.some((source) => source.startsWith('v1_research')) && sources.every((source) => source.startsWith('v1_research')) && legacyPlatformsIn(seed?.stated_platforms || []).length) {
    directory = { url: '', platforms: legacyPlatformsIn(seed.stated_platforms), note: 'earlier research listed it' };
  }
  const own = crawl?.own ? { ...crawl.own, url: crawl.finalUrl } : null;
  const evidence = evidenceLevel({ olderClients, mentions, directory, own });

  const healthcareFocus = focusEvidence(pages, HEALTH_TERMS);
  const publicFocus = focusEvidence(pages, PUBLIC_TERMS);
  const healthcareClient = checkedClients.find((client) => client.status === 'ok' && HEALTH_CLIENT.test(client.title || '')) || null;
  const healthcare = Boolean(healthcareFocus || healthcareClient);
  const publicSector = Boolean(publicFocus);

  const people = verifiedPeople(row, pages);
  const rowPeople = parsePeople([row['Decision maker'], row['Other people']].filter(Boolean).join('; ')).filter((person) => plausibleName(person.name));
  const emailKindNew = emailKindStrict(row.Email, rowPeople, row.Company);
  const emailPerson = emailKindNew === 'named' ? rowPeople.find((person) => emailFitsPerson(row.Email, person)) : null;
  const mxOk = scrubbed ? scrubbed.email_mx_ok === 'yes' : /ok$/.test(row['Email status'] || '');
  const phoneOnSite = row['Phone on site'] === 'yes';
  const exclusion = exclusionFor(row, { earlier, crawl, emailKindNew, scrubbed });
  const wave = String(row.Country) === 'US' ? 'global-us' : 'global-reserve';
  const tags = honestTags(row, { evidence, healthcare, publicSector, emailKindNew, mxOk, phoneOnSite, drupal10, wave });
  const { score, breakdown } = scoreGlobal({
    evidence, olderClientCount: olderClients.length, healthcare, publicSector,
    size: String(row['Size band'] || 'unknown').toLowerCase(), marketing: scrubbed?.marketing_led || '', carePrice: scrubbed?.care_price ?? null,
    carePlans: hasCarePlans({ care_plans: row['Care plans'] }), years: scrubbed?.years_trading ?? null,
    clients: checkedClients.filter((client) => client.status === 'ok').length, people, emailKindNew, mxOk, phoneOnSite, drupal10,
  });
  return {
    domain, row, evidence, olderClients, checkedClients, mentions, healthcare, healthcareFocus, healthcareClient, publicSector, publicFocus, people, emailKindNew, emailPerson,
    mxOk, phoneOnSite, exclusion, tags, score, breakdown, drupal10, crawl, earlier, before: levelBefore({ row, scrubbed, seed }), oldScore: Number(row.Score) || 0,
  };
}

/* ───────────── Output tables ───────────── */

export const ALL_HEADERS = [
  'domain', 'company', 'country', 'region', 'evidence_level', 'evidence_level_before', 'evidence_platforms', 'evidence_url', 'evidence_detail',
  'older_client_sites', 'client_sites_checked', 'own_site', 'crawl_status', 'pages_read', 'exclusion', 'earlier_wave', 'old_score', 'new_score',
  'score_change', 'score_breakdown', 'email', 'email_kind_old', 'email_kind_new', 'name_new', 'decision_maker_old', 'decision_maker_new',
  'other_people_new', 'healthcare_evidence', 'public_sector_evidence', 'size_band', 'tags_old', 'tags_new',
];

export function allRow(c) {
  const r = c.row;
  const personLabel = (person) => (person.title ? `${person.name} (${person.title})` : person.name);
  const cells = {
    domain: c.domain, company: r.Company, country: r.Country, region: r.Region, evidence_level: c.evidence.level, evidence_level_before: c.before,
    evidence_platforms: c.evidence.platforms.join(', '), evidence_url: c.evidence.url, evidence_detail: c.evidence.detail,
    older_client_sites: c.olderClients.map((client) => client.domain).join('; '), client_sites_checked: c.checkedClients.filter((client) => client.status).length,
    own_site: c.crawl?.own ? `${c.crawl.own.platform} ${c.crawl.own.version}`.trim() : '', crawl_status: c.crawl?.status || 'not crawled',
    pages_read: (c.crawl?.pages || []).filter((page) => page.status >= 200 && page.status < 400).length, exclusion: c.exclusion, earlier_wave: c.earlier?.wave || '',
    old_score: c.oldScore, new_score: c.score, score_change: c.score - c.oldScore, score_breakdown: c.breakdown, email: r.Email,
    email_kind_old: r['Email kind'], email_kind_new: c.emailKindNew, name_new: c.emailPerson?.name || '', decision_maker_old: r['Decision maker'],
    decision_maker_new: c.people[0] ? personLabel(c.people[0]) : '', other_people_new: c.people.slice(1).map(personLabel).join('; '),
    healthcare_evidence: [c.healthcareFocus ? `${c.healthcareFocus.terms.join(', ')} (${c.healthcareFocus.url})` : '', c.healthcareClient ? `client ${c.healthcareClient.domain}: ${c.healthcareClient.title}` : ''].filter(Boolean).join('; '),
    public_sector_evidence: c.publicFocus ? `${c.publicFocus.terms.join(', ')} (${c.publicFocus.url})` : '', size_band: r['Size band'], tags_old: r.Tags, tags_new: c.tags.join('; '),
  };
  return ALL_HEADERS.map((header) => cells[header] ?? '');
}

/** The NEXUS import columns, close to the agency waves so the leads sit beside them. */
export const IMPORT_HEADERS = [
  'Name', 'Title', 'Email', 'Phone', 'Company', 'Website', 'Industry', 'Source', 'Tags', 'Score', 'Notes',
  'How to reach', 'Country', 'State', 'Metro', 'Wave', 'Evidence level', 'Evidence', 'Evidence link', 'Older client sites',
  'Decision maker', 'Other people', 'Email kind', 'Email found at', 'Score breakdown', 'Care plans', 'Own site platform', 'Regulatory hook',
  'Timezone', 'Address',
];
export const SOURCE = 'Agency partner list';

export function importRow(c, { companyName = readableName(c.row.Company), phone = c.row.Phone, email = c.row.Email } = {}) {
  const r = c.row;
  const personLabel = (person) => (person.title ? `${person.name} (${person.title})` : person.name);
  const lead = c.emailPerson ? (c.people.find((person) => person.name === c.emailPerson.name) || { ...c.emailPerson, title: cleanPersonTitle(c.emailPerson.title) }) : null;
  const decision = c.people.find((person) => person !== lead && (!lead || person.name !== lead.name));
  const others = c.people.filter((person) => person !== decision && (!lead || person.name !== lead.name));
  const first = (decision || lead)?.name.split(' ')[0];
  const howToReach = c.emailKindNew === 'named' && email ? 'personal email'
    : email ? `shared inbox${first ? `: ask for ${first}` : ''}` : phone ? `no email: phone ${phone}` : 'no email: contact form';
  const where = [r.Region, r.Country].filter(Boolean).join(', ');
  const notes = [
    `Web agency${where ? ` in ${where}` : ''}. Global list, ${LEVEL_LABELS[c.evidence.level].toLowerCase()} (score ${c.score}).`,
    c.evidence.detail ? `Evidence: ${c.evidence.detail}${c.evidence.url ? ` (${c.evidence.url})` : ''}.` : '',
    c.healthcareFocus ? `Healthcare focus on its site: ${c.healthcareFocus.terms.join(', ')}.` : '',
    c.healthcareClient ? `Healthcare client: ${c.healthcareClient.domain} (${c.healthcareClient.title}).` : '',
    email !== r.Email ? 'Its email address is shared with an agency listed above in this file, so it is left off here.' : '',
    'Agency partner prospect: read their site before writing; nothing has been sent to them.',
  ].filter(Boolean).join('\n');
  const cells = {
    Name: lead ? lead.name : '', Title: lead ? lead.title || '' : '', Email: email || '', Phone: phone || '', Company: companyName, Website: r.Website,
    Industry: 'Web agency', Source: SOURCE, Tags: c.tags.join('; '), Score: c.score, Notes: notes, 'How to reach': howToReach,
    Country: r.Country, State: r.Region, Metro: '', Wave: c.tags.includes('global-us') ? 'global-us' : 'global-reserve',
    'Evidence level': LEVEL_LABELS[c.evidence.level], Evidence: c.evidence.detail, 'Evidence link': c.evidence.url,
    'Older client sites': c.olderClients.map((client) => `${client.domain} (${client.platform}${client.version ? ` ${client.version}` : ''})`).join('; '),
    'Decision maker': decision ? personLabel(decision) : '', 'Other people': others.map(personLabel).join('; '),
    'Email kind': c.emailKindNew, 'Email found at': r['Email found at'], 'Score breakdown': c.breakdown, 'Care plans': r['Care plans'],
    'Own site platform': c.crawl?.own ? `${c.crawl.own.platform} ${c.crawl.own.version}`.trim() : '',
    'Regulatory hook': c.healthcare || c.publicSector ? r['Regulatory hook'] : '', Timezone: r.Timezone, Address: r.Address,
  };
  return IMPORT_HEADERS.map((header) => cells[header] ?? '');
}

/** Import rows in rank order with company names, phones and emails unique across `seen`. */
export function importTable(cleaned, seen = { names: new Set(), phones: new Set(), emails: new Set() }) {
  const rows = cleaned.map((c) => {
    const base = readableName(c.row.Company);
    let companyName = base;
    if (seen.names.has(companyName.toLowerCase())) companyName = `${base} (${c.row.Region || c.row.Country})`;
    for (let n = 2; seen.names.has(companyName.toLowerCase()); n += 1) companyName = `${base} (${c.row.Region || c.row.Country}) ${n}`;
    seen.names.add(companyName.toLowerCase());
    const key = digits(c.row.Phone);
    const phone = key.length >= 7 && seen.phones.has(key) ? '' : c.row.Phone;
    if (key.length >= 7) seen.phones.add(key);
    const mail = String(c.row.Email || '').trim().toLowerCase();
    const email = mail && seen.emails.has(mail) ? '' : c.row.Email;
    if (mail) seen.emails.add(mail);
    return importRow(c, { companyName, phone, email });
  });
  return { headers: IMPORT_HEADERS, rows };
}

export const eligible = (c) => !c.exclusion && c.evidence.level !== 'search-term-only';
export const byScore = (a, b) => b.score - a.score || a.domain.localeCompare(b.domain);

/* ───────────── Summary ───────────── */

const tally = (items, key) => items.reduce((map, item) => map.set(key(item), (map.get(key(item)) || 0) + 1), new Map());

export function summary({ cleaned, shortlist, reserves, phone, orchestratorBefore = null }) {
  const lines = [];
  const before = tally(cleaned, (c) => c.before);
  const after = tally(cleaned, (c) => c.evidence.level);
  const crawled = cleaned.filter((c) => c.crawl?.status === 'ok').length;
  lines.push('# Global agency lists: cleaned', '');
  lines.push(`Input: ready_to_email.csv, ${cleaned.length} rows. Agency sites read in the re-crawl: ${crawled}. Shortlist: ${shortlist.length} US agencies (shortlist_us.csv). Reserves, not for import now: ${Object.entries(reserves).map(([country, rows]) => `${country} ${rows.length}`).join(', ')}.`, '');
  lines.push('## Evidence level, before and after the re-crawl', '');
  lines.push('"Before" uses only what the earlier pipeline stored, ranked on the same ladder (a platform the earlier crawl added stands in for "named on site"). "After" uses the pages and client sites fetched again.', '');
  lines.push('| Evidence level | Before | After |', '| --- | ---: | ---: |');
  for (const level of EVIDENCE_LEVELS) lines.push(`| ${LEVEL_LABELS[level]} | ${before.get(level) || 0} | ${after.get(level) || 0} |`);
  if (orchestratorBefore) lines.push('', orchestratorBefore);
  lines.push('', '## Exclusions', '', '| Reason | Rows |', '| --- | ---: |');
  const reasons = tally(cleaned.filter((c) => c.exclusion), (c) => c.exclusion.replace(/^earlier exclusion: .*/, (value) => value));
  for (const [reason, count] of [...reasons].sort((a, b) => b[1] - a[1])) lines.push(`| ${reason} | ${count} |`);
  lines.push(`| Eligible (no exclusion) | ${cleaned.filter((c) => !c.exclusion).length} |`);
  lines.push(`| Eligible and stronger than search term only | ${cleaned.filter(eligible).length} |`);
  const moves = cleaned.map((c) => c.score - c.oldScore);
  const down = moves.filter((move) => move < 0).length;
  const up = moves.filter((move) => move > 0).length;
  const mean = (values) => (values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 10) / 10 : 0);
  lines.push('', '## Score movement', '');
  lines.push(`Old scores averaged ${mean(cleaned.map((c) => c.oldScore))}; new scores average ${mean(cleaned.map((c) => c.score))}. ${down} rows went down, ${up} went up, ${moves.length - down - up} stayed the same.`, '');
  lines.push('| Evidence level | Rows | Old average | New average |', '| --- | ---: | ---: | ---: |');
  for (const level of EVIDENCE_LEVELS) {
    const group = cleaned.filter((c) => c.evidence.level === level);
    lines.push(`| ${level} | ${group.length} | ${mean(group.map((c) => c.oldScore))} | ${mean(group.map((c) => c.score))} |`);
  }
  lines.push('', '## Contacts and labels', '');
  const kinds = (key) => [...tally(cleaned, key)].sort((a, b) => b[1] - a[1]).map(([kind, count]) => `${kind || 'none'} ${count}`).join(', ');
  lines.push(`- Email kind before: ${kinds((c) => c.row['Email kind'])}. After: ${kinds((c) => c.emailKindNew)}.`);
  lines.push(`- Decision maker filled before: ${cleaned.filter((c) => c.row['Decision maker']).length}. Kept after (a plausible First Last found on the agency's own pages): ${cleaned.filter((c) => c.people.length).length}.`);
  lines.push(`- Name and Salutation filled before: ${cleaned.filter((c) => c.row.Name).length}. After (address fits a named person): ${cleaned.filter((c) => c.emailPerson).length}.`);
  lines.push(`- Healthcare tag before: ${cleaned.filter((c) => /healthcare|us-504-ada/.test(c.row.Tags)).length} rows had the 504 hook or a healthcare label. After (three or more different healthcare terms on the agency's own pages, or a client homepage that is a practice or clinic): ${cleaned.filter((c) => c.healthcare).length}.`);
  lines.push('- email-verified is now mx-ok (it only ever meant the domain has a mail server); phone-verified is now phone-on-site; verified-legacy-clients is replaced by older-client-site, set only when a client homepage was read live as older; tag slugs are rebuilt (php-custom, asp-net).');
  lines.push('', '## Phone-first list (not shortlisted)', '');
  const phoneLevels = tally(phone, (c) => c.evidence.level);
  lines.push(`${phone.length} rows. Would qualify on evidence (no exclusion and stronger than search term only): ${phone.filter(eligible).length}. By level: ${EVIDENCE_LEVELS.map((level) => `${level} ${phoneLevels.get(level) || 0}`).join(', ')}.`);
  lines.push('', '## Top 40 on the US shortlist', '');
  lines.push('| # | Agency | Score (old) | Why it is here |', '| ---: | --- | --- | --- |');
  shortlist.slice(0, 40).forEach((c, index) => {
    const why = [LEVEL_LABELS[c.evidence.level], c.evidence.detail ? c.evidence.detail.slice(0, 160) : '', c.healthcare ? 'healthcare focus on site' : '', c.people[0] ? `decision maker ${c.people[0].name}` : '', c.emailKindNew === 'named' ? 'named email' : ''].filter(Boolean).join('; ');
    lines.push(`| ${index + 1} | ${c.row.Company} (${c.domain}, ${c.row.Region}) | ${c.score} (${c.oldScore}) | ${why.replace(/\|/g, '/')} |`);
  });
  lines.push('', '## Weights', '', 'Same five lines and maxima as score_agencies.mjs. Demand by evidence level: client-older 26 (+4 per further older client site, up to +8; 16 when the only sign of age is a PHP version below 8.1 in a server header), named-on-site 18 (+2 if two or more platforms other than PHP and Magento are named; 10 when only PHP or Magento is named), directory 12, own-site-older 6, search-term-only 0; plus 4 for a healthcare focus and 4 for a public-sector focus found on the site (not for search-term-only). Handover and sell use the SCORING weights in score_agencies.mjs. Reach: owner found on the site 7 (another person 3), named email 5, MX found and phone on the site 3. Timing: a Drupal 10 client site 2, healthcare 2, public sector 1.');
  return `${lines.join('\n')}\n`;
}

/* ───────────── Run ───────────── */

async function main() {
  const args = process.argv.slice(2);
  const option = (name, fallback) => (args.includes(name) ? Number(args[args.indexOf(name) + 1]) : fallback);
  const maxShortlist = option('--shortlist', 200);
  await mkdir(CLEAN_DIR, { recursive: true });
  const ready = readTable(await readFile(join(GLOBAL_DIR, 'ready_to_email.csv'), 'utf8'));
  const phoneRows = readTable(await readFile(join(GLOBAL_DIR, 'phone_first_research.csv'), 'utf8'));
  const scrubbed = new Map(JSON.parse(await readFile(join(GLOBAL_DIR, 'agencies_scrubbed.json'), 'utf8')).flatMap((record) => [[record.canonical_domain || record.domain, record], [record.domain, record]]));
  const seeds = new Map(JSON.parse(await readFile(join(GLOBAL_DIR, 'raw_seeds.json'), 'utf8')).map((record) => [record.domain, record]));
  const earlierRows = readTable(await readFile(EARLIER_SCORED, 'utf8'));
  const earlier = new Map(earlierRows.map((row) => [normalDomain(row.domain), row]));
  // A wave lead under another domain can still be the same agency: match its email and phone too.
  const waveContacts = new Map();
  for (const row of earlierRows.filter((item) => /^wave-\d$/.test(item.wave))) {
    if (row.email) waveContacts.set(String(row.email).trim().toLowerCase(), row);
    if (digits(row.phone).length >= 7) waveContacts.set(digits(row.phone), row);
  }
  const earlierFor = (row, domain) => earlier.get(domain)
    || waveContacts.get(String(row.Email || '').trim().toLowerCase()) || waveContacts.get(digits(row.Phone)) || null;
  const sites = await readJson(join(CACHE_DIR, 'sites.json'), {});
  const clients = await readJson(join(CACHE_DIR, 'clients.json'), {});

  const clean = async (row) => {
    const domain = normalDomain(row.Website);
    const record = scrubbed.get(domain);
    return cleanRow(row, { scrubbed: record, seed: seeds.get(record?.domain || domain), earlier: earlierFor(row, domain), crawl: sites[domain], pages: await readPages(domain), clients });
  };
  const cleaned = [];
  for (const row of ready) cleaned.push(await clean(row));
  const phone = [];
  for (const row of phoneRows) phone.push(await clean(row));
  cleaned.sort(byScore);

  const shortlist = cleaned.filter((c) => c.row.Country === 'US' && eligible(c)).slice(0, maxShortlist);
  const reserves = Object.fromEntries(['UK', 'CA', 'AU'].map((country) => [country, cleaned.filter((c) => c.row.Country === country && eligible(c))]));
  await writeFile(join(CLEAN_DIR, 'cleaned_all.csv'), toCsv({ headers: ALL_HEADERS, rows: cleaned.map(allRow) }));
  await writeFile(join(CLEAN_DIR, 'phone_first_evidence.csv'), toCsv({ headers: ALL_HEADERS, rows: [...phone].sort(byScore).map(allRow) }));
  await writeFile(join(CLEAN_DIR, 'shortlist_us.csv'), toCsv(importTable(shortlist)));
  for (const [country, rows] of Object.entries(reserves)) await writeFile(join(CLEAN_DIR, `reserve_${country.toLowerCase()}.csv`), toCsv(importTable(rows)));
  await writeFile(join(CLEAN_DIR, 'SUMMARY.md'), summary({ cleaned, shortlist, reserves, phone }));
  console.log(`Cleaned ${cleaned.length} ready rows and ${phone.length} phone-first rows; shortlist ${shortlist.length}; reserves ${Object.entries(reserves).map(([country, rows]) => `${country} ${rows.length}`).join(', ')}. Written to ${CLEAN_DIR}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
