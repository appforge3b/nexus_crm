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

/**
 * PHP, ASP.NET and Magento are current platforms as well as old ones: "PHP Web Development", "Laravel is the most
 * popular PHP framework" or "Magento development" says nothing about older work. A mention of one of them counts only
 * when the words around it say the work is on an older or legacy version.
 */
export const AMBIGUOUS_PLATFORMS = new Set(['PHP (custom)', 'ASP.NET', 'Magento']);
const OLDER_QUALIFIER = /\b(legacy|older|outdated|aging|ageing|end[- ]of[- ]life|unsupported|out of support|rescue|moderni[sz]\w*|upgrad\w*|migrat\w*|web ?forms|classic asp|vb\.?net|magento ?1|php ?[4-7](?:\.\d+)?)\b/i;
const QUALIFIER_REACH = 60;

/** Legacy platforms named on the agency's pages, each with the first page and a short quote. */
export function siteMentions(pages) {
  // The first mention is the one shown as evidence; up to five are kept, so a later "Drupal development" still counts
  // as selling when the first was a list.
  const found = {};
  for (const page of pages) {
    for (const [platform, pattern] of Object.entries(PLATFORM_TERMS)) {
      if (found[platform]?.all.length >= 5) continue;
      const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
      for (const match of page.text.matchAll(global)) {
        const near = page.text.slice(Math.max(0, match.index - QUALIFIER_REACH), match.index + match[0].length + QUALIFIER_REACH);
        if (AMBIGUOUS_PLATFORMS.has(platform) && !OLDER_QUALIFIER.test(near)) continue;
        const mention = { url: page.url, quote: page.text.slice(Math.max(0, match.index - 60), match.index + match[0].length + 60).replace(/\s*\.\s*\.\s*/g, ' . ').trim() };
        if (!found[platform]) found[platform] = { ...mention, all: [] };
        found[platform].all.push(mention);
        if (found[platform].all.length >= 5) break;
      }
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
const NOT_CLIENT_SITE = /(^|\.)(10bestseo|topdevelopers|asociaciondrupal|localdatacdn|dmca|aaf|astratoy|trustedsite|sitelock|norton|mcafee|topseos|expertise|upcity|sortlist|themanifest|agencyspotter|bark|thumbtack|houzz|angi|homeadvisor|alignable|nextdoor|manta|yellowpages|mapquest|crunchbase|glassdoor|indeed|bizjournals|inc|forbes|semrush|ahrefs|moz|yoast|elementor|wpbeaverbuilder|gravityforms|godaddy|namecheap|hostgator|dreamhost|ionos|cpanel|whmcs|itclientportal|clientportal|chamberorganizer|growthzoneapp|chambermaster|weblinkconnect)\.[a-z.]+$|chamber|clientportal|portal\.|(^|\.)cdn\d*\./i;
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
  'dtplv.com', 'snapretail.com', 'salesloft.com',
  // Drupal.org lists organisations that use Drupal, not only agencies: a fitness company and an identity cooperative.
  'purplepatchfitness.com', 'hello.coop',
  'hacm.org', 'npconnect.org', 'opensourcematters.org', 'bureauveritas.com.au', 'mmac.org', 'communitydc.org', 'nationaltheatre.org.uk', 'idahosbdc.org',
]);
// Names the rules catch that are agencies after all (reviewed by eye, December 2026). Keyed by domain.
export const REVIEWED_AGENCIES = new Set(['cityoftreestech.com', 'codeandtrust.com', 'dev.ngo', 'cakedc.com']);

/** The first reason this row is left out, or '' when it may be shortlisted. Earlier waves are marked, not dropped. */
export function exclusionFor(row, { earlier = null, crawl = null, emailKindNew = '', scrubbed = null, sells = {} } = {}) {
  const domain = normalDomain(row.Website);
  if (earlier?.exclusion) return `earlier exclusion: ${earlier.exclusion}`;
  if (scrubbed?.white_label_competitor === 'yes') return 'white-label competitor (flagged by the global crawl)';
  if (WEB_HOSTS.has(domain)) return 'web host, not an agency';
  if (REVIEWED_EXCLUSIONS[domain]) return REVIEWED_EXCLUSIONS[domain];
  if (addressOutsideUs(row)) return 'address outside the US';
  if (NOT_AGENCY_DOMAINS.has(domain) || (!REVIEWED_AGENCIES.has(domain) && (NON_AGENCY_DOMAIN.test(domain) || NON_AGENCY_NAME.test(row.Company)))) return 'not an agency';
  if (/hosting/i.test(row.Company) && !/design|develop|marketing|agency|studio|creative|digital|web\s?site/i.test(row.Company)) return 'web host, not an agency';
  if (sells.whiteLabel) return 'sells white-label or outsourced development itself';
  if (sells.outsourcer) return 'development outsourcer, not a marketing-led agency';
  if (sells.paidLinks) return 'sells paid links or placements';
  if (String(row['Size band']).toLowerCase() === 'large') return 'size band large';
  if (sells.enterprise) return 'enterprise-scale agency, too large for this offer';
  if (emailKindNew === 'webmail') return 'webmail-only email';
  // Only a page that is gone or a domain that no longer resolves. 5xx and dropped connections are usually a firewall
  // turning the crawler away from a live site, so those rows stay in, just without fresh evidence.
  if (crawl && /^(http-(404|410)|ENOTFOUND)$/.test(crawl.status || '')) return 'site gone in the re-crawl (404 or no DNS)';
  if (earlier?.wave && /^wave-\d$/.test(earlier.wave)) return `already shortlisted (${earlier.wave})`;
  return '';
}

/* ───────────── What the agency sells ───────────── */

// Selling white-label or outsourced work to other agencies: a competitor for the partner offer, not a partner.
const WHITE_LABEL_SELLS = /\bwhite[- ]?label(?:ed)?\s+(?:web\s?site|web|seo|services?|design|development|developers?|support|partners?|partnership|programs?|programmes?|solutions?|marketing|wordpress|ppc|agency|fulfil+ment|maintenance|hosting)\b|\bour\s+(?:[a-z]+\s+){0,3}(?:reseller|agency partner) program(?:me)?\b(?!\s+(?:with|from|of)\b)|\boutsourc\w*\s+(?:web\s+)?development\s+(?:for|to)\s+agencies\b|\bwhite[- ]?label\s+for\s+agencies\b|\bwe\s+(?:work|build|partner)\s+(?:\w+\s+)?behind\s+your\s+brand/i;
const WHITE_LABEL_URL = /white-?label|reseller|agency-partner/i;

/** The page and quote where an agency offers white-label or outsourced work to other agencies, or null. */
export function sellsWhiteLabel(pages) {
  for (const page of pages) {
    const match = WHITE_LABEL_SELLS.exec(page.text);
    if (match) return { url: page.url, quote: page.text.slice(Math.max(0, match.index - 60), match.index + match[0].length + 60).trim() };
  }
  const page = pages.find((item) => WHITE_LABEL_URL.test(new URL(item.url).pathname) && /white[- ]?label|reseller/i.test(item.text));
  return page ? { url: page.url, quote: (/[^.]{0,80}(white[- ]?label|reseller)[^.]{0,80}/i.exec(page.text) || [''])[0].trim() } : null;
}

// Selling developers by the head (staff augmentation, dedicated or offshore teams) rather than marketing-led websites.
// Phrases that only a developer-for-hire business uses. "Dedicated team" alone is left out: agencies say it of their
// account team, and hosts of "dedicated resources".
const STAFFING = /\b(staff(?:ing)? augmentation|team augmentation|dedicated (?:developers?|development teams?|programmers?)|hire (?:dedicated |remote |offshore |expert |skilled |vetted )?(?:[a-z.#+]+ )?(?:developers?|programmers?|engineers?)|offshore (?:development|developers?|software development)|nearshore (?:development|developers?|teams?)|outsourc\w* (?:software|it|development) (?:services|company|partner)|it outsourcing|team extension)\b/gi;
const NEGATED = /\b(never|not|no|without|rather than|instead of)\b[^.]{0,40}$/i;
const MARKETING_SERVICES = /\b(seo|search engine optimi[sz]ation|ppc|pay[- ]per[- ]click|google ads|social media|branding|brand strategy|content marketing|email marketing|digital marketing|marketing agency|local seo|reputation management|graphic design|logo design)\b/gi;
const TECH_STACK = /\b(java|python|node\.?js|react(?: native)?|angular|vue(?:\.js)?|golang|kotlin|swift|flutter|\.net|laravel|django|ruby on rails|spring boot|php|typescript|c#|c\+\+|ruby|scala|rust|elixir|xamarin|ionic)(?![\w.])/gi;

const distinct = (pages, pattern) => {
  const found = new Map();
  for (const page of pages) for (const match of page.text.matchAll(pattern)) {
    if (NEGATED.test(page.text.slice(Math.max(0, match.index - 60), match.index))) continue;
    const term = match[0].toLowerCase();
    if (!found.has(term)) found.set(term, { url: page.url, quote: page.text.slice(Math.max(0, match.index - 60), match.index + match[0].length + 60).trim() });
  }
  return found;
};

/**
 * A development outsourcer rather than a marketing-led agency: it sells developers by the head (two or more staffing
 * phrases, or one with no marketing services), or lists ten or more technologies and no marketing services at all.
 * Returns the evidence or null. An agency that builds sites and also sells SEO or branding is not caught by the second test.
 */
export function developmentOutsourcer(pages) {
  const staffing = distinct(pages, STAFFING);
  const marketing = distinct(pages, MARKETING_SERVICES);
  const tech = distinct(pages, TECH_STACK);
  const first = (map) => map.values().next().value;
  if (staffing.size >= 2 || (staffing.size === 1 && marketing.size === 0)) {
    return { ...first(staffing), why: `sells developers: ${[...staffing.keys()].slice(0, 4).join(', ')}` };
  }
  if (tech.size >= 10 && marketing.size === 0) return { ...first(tech), why: `${tech.size} technologies listed, no marketing services` };
  return null;
}

// Selling links or paid placements on other sites: not a web agency the partner offer is for.
const PAID_LINKS = /\b(buy (?:high[- ]quality )?backlinks?|backlinks? for sale|paid guest posts?|sponsored posts? for sale|trusted editorial placements?|editorial placements? for)\b/i;
export function sellsPaidLinks(pages) {
  for (const page of pages) {
    const match = PAID_LINKS.exec(page.text);
    if (match) return { url: page.url, quote: page.text.slice(Math.max(0, match.index - 60), match.index + match[0].length + 60).trim() };
  }
  return null;
}

// Services a general (search-term-only) note may mention, as written on the agency's own pages.
const SERVICE_NAMES = [
  ['web design', /\bweb\s?(?:site\s)?design\b/i], ['SEO', /\bseo\b|search engine optimi[sz]ation/i], ['PPC', /\bppc\b|pay[- ]per[- ]click|google ads/i],
  ['social media', /\bsocial media\b/i], ['branding', /\bbranding\b|\blogo design\b/i], ['hosting', /\b(?:web\s?site\s|web\s)?hosting\b/i],
  ['website maintenance', /\b(?:web\s?site\s)?maintenance\b|\bcare plans?\b/i], ['e-commerce', /\be-?commerce\b|online stores?/i],
  ['content writing', /\bcontent (?:writing|marketing)\b|\bcopywriting\b/i], ['email marketing', /\bemail marketing\b/i],
  ['app development', /\b(?:mobile|web) app(?:lication)? development\b/i], ['video', /\bvideo (?:production|marketing)\b/i],
];
export const servicesNamed = (pages) => {
  const text = pages.map((page) => page.text).join(' . ');
  return SERVICE_NAMES.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
};

// Two or more of these named on its own pages marks an agency that serves enterprises: too large for this offer.
const ENTERPRISE_CMS = /\b(sitecore|sitefinity|kentico|optimizely|episerver|adobe experience manager)\b/gi;
export function enterpriseScale(pages) {
  const named = distinct(pages, ENTERPRISE_CMS);
  if (named.size < 2) return null;
  return { ...named.values().next().value, why: `enterprise platforms named: ${[...named.keys()].join(', ')}` };
}

// Inboxes that are not for a first sales email: accounts, support desks, tenders, hiring and the like.
export const NOT_FIRST_CONTACT = new Set(`
  finance accounting accounts accountspayable ap billing invoices invoice payments payroll trainingadmin training rfp rfps tenders
  procurement support helpdesk help tickets ticket servicedesk clients client careers jobs hr recruiting recruitment privacy legal
  compliance noreply donotreply abuse postmaster webmaster press media
`.trim().split(/\s+/));
const localOf = (email) => String(email ?? '').trim().toLowerCase().split('@')[0].replace(/[^a-z]/g, '');
export const unfitFirstContact = (email) => NOT_FIRST_CONTACT.has(localOf(email));
// Shared inboxes that suit a first email, best first.
const GOOD_INBOXES = ['hello', 'info', 'contact', 'contactus', 'team', 'sales', 'newbusiness', 'inquiries', 'enquiries', 'office', 'start', 'projects', 'studio'];

/**
 * The address for a first email. The list's address is kept unless it is a finance, support, RFP or similar inbox;
 * then another address on the agency's own domain, found on its own pages, is used: a person named on the row first,
 * then a general inbox. With none, the row keeps its address and says why it should not lead a wave.
 */
export function firstContactEmail(email, pages, domain, row = {}) {
  if (!unfitFirstContact(email)) return { email, url: row['Email found at'] || '', problem: '' };
  const people = parsePeople([row['Decision maker'], row['Other people']].filter(Boolean).join('; ')).filter((person) => plausibleName(person.name));
  const found = new Map();
  for (const page of pages) {
    for (const match of page.text.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)) {
      const address = match[0].toLowerCase().replace(/\.$/, '');
      const host = address.split('@')[1];
      if ((host === domain || host.endsWith(`.${domain}`)) && !unfitFirstContact(address) && !found.has(address)) found.set(address, page.url);
    }
  }
  const candidates = [...found.keys()];
  const pick = candidates.find((address) => people.some((person) => emailFitsPerson(address, person)))
    || GOOD_INBOXES.map((inbox) => candidates.find((address) => localOf(address) === inbox)).find(Boolean)
    || candidates.find((address) => emailKind(address, row.Company) === 'personal');
  if (pick) return { email: pick, url: found.get(pick), problem: '' };
  return { email, url: row['Email found at'] || '', problem: `the only address is ${localOf(email)}@, not one for a first email` };
}

const STATE_CODES = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE', florida: 'FL',
  georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME',
  maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE',
  nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND',
  ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD',
  tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
  'district of columbia': 'DC',
};
// Cities the list gives without a state.
const CITY_STATES = { chicago: 'IL', nyc: 'NY', 'new york city': 'NY', philadelphia: 'PA', 'san francisco': 'CA', 'san fransisco': 'CA', 'los angeles': 'CA', boston: 'MA', seattle: 'WA', miami: 'FL', atlanta: 'GA', austin: 'TX', houston: 'TX', dallas: 'TX', denver: 'CO' };
const ALL_CODES = new Set(Object.values(STATE_CODES));

/** A two-letter US state from the list's region text or the address, or '' when neither says. */
export function usState(region, address = '') {
  const value = String(region ?? '').trim();
  if (/^[A-Z]{2}$/.test(value) && ALL_CODES.has(value)) return value;
  const fromAddress = /,\s*([A-Z]{2})\s+\d{5}(?:-\d{4})?\b/.exec(String(address ?? ''));
  if (fromAddress && ALL_CODES.has(fromAddress[1])) return fromAddress[1];
  const code = /(?:^|[,\s])([A-Z]{2})(?=,|\s|$)/.exec(value);
  if (code && ALL_CODES.has(code[1])) return code[1];
  const lower = value.toLowerCase();
  const name = Object.keys(STATE_CODES).sort((a, b) => b.length - a.length).find((state) => new RegExp(`\\b${state}\\b`).test(lower) && !(state === 'washington' && /washington,? d\.?c/.test(lower)));
  if (name) return STATE_CODES[name];
  const city = Object.keys(CITY_STATES).find((place) => new RegExp(`\\b${place}\\b`).test(lower));
  return city ? CITY_STATES[city] : '';
}

// A "US" row whose address is in another country: the list's country was wrong.
const FOREIGN_ADDRESS = /\b(India|Pakistan|Bangladesh|Sri Lanka|Nepal|Philippines|Vietnam|Indonesia|Nigeria|Kenya|Egypt|Ukraine|Poland|Romania|Colombia|Argentina|Brazil|Mexico|United Kingdom|Canada|Australia|United Arab Emirates|UAE)\b/;
export const addressOutsideUs = (row) => String(row.Country) === 'US' && FOREIGN_ADDRESS.test(String(row.Address ?? '')) && !/\b(USA|United States)\b/.test(String(row.Address ?? ''));

/** Decided by reading the site, December 2026, when wave A was reviewed: not marketing-led web agencies. */
export const REVIEWED_EXCLUSIONS = {
  'softprocorp.com': 'title-insurance software vendor, not an agency',
  'flexion.us': 'government software consultancy, not a marketing-led agency',
  'appzoro.com': 'app development shop, not a marketing-led agency',
  'jangomail.com': 'email marketing software, not an agency',
};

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
    weakClientOlder: 16,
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
  const breakdown = `demand ${lines.demand}/40 (${evidence.level}${weak && evidence.level === 'client-older' ? ', weak: only a PHP version header' : ''}${healthcare ? ', healthcare' : ''}${publicSector ? ', public sector' : ''}); handover ${lines.handover}/25 (size ${size}${marketing ? `, marketing-${marketing}` : ''}${carePrice != null ? `, care from ${carePrice}/mo` : ''}); sell ${lines.sell}/15 (${clients} client sites${carePlans ? ', care plans' : ''}${years != null ? `, ${years} years` : ''}); reach ${lines.reach}/15 (${owner ? `owner ${owner.name}` : people.length ? 'named person' : 'no named person'}, email ${emailKindNew || 'none'}); timing ${lines.timing}/5`;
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
export function cleanRow(input, { scrubbed = null, seed = null, earlier = null, crawl = null, pages = [], clients = {} }) {
  const domain = normalDomain(input.Website);
  // US rows get a two-letter state, and a first-contact address that is not a finance, support or RFP inbox.
  const contactEmail = firstContactEmail(input.Email, pages, domain, input);
  const row = {
    ...input,
    ...(String(input.Country) === 'US' ? { Region: usState(input.Region, input.Address) } : {}),
    ...(contactEmail.email !== input.Email ? { Email: contactEmail.email, 'Email found at': contactEmail.url } : {}),
  };
  const clientDomains = [...new Set([...(scrubbed?.client_domains || []), normalDomain(row['Sample legacy client'])].filter(Boolean))]
    .filter((client) => isClientOf(client, domain));
  const checkedClients = clientDomains.map((client) => ({ domain: client, ...(clients[client] || {}) }));
  const olderClients = checkedClients.filter((client) => client.status === 'ok' && client.older);
  const drupal10 = checkedClients.some((client) => client.drupal10);

  const mentions = siteMentions(pages);
  const sources = seed?.seed_sources || scrubbed?.seed_sources || [];
  let directory = null;
  // A research label has no words around it, so PHP, ASP.NET or Magento alone in one is not evidence (see siteMentions).
  const unambiguous = (platforms) => platforms.filter((platform) => !AMBIGUOUS_PLATFORMS.has(platform));
  const earlierLegacy = unambiguous(legacyPlatformsIn(earlier?.platforms || ''));
  const seedLegacy = unambiguous(legacyPlatformsIn(seed?.stated_platforms || []));
  if (sources.includes('drupal_org_api') || sources.includes('joomla_jrd')) {
    directory = { url: scrubbed?.drupal_org_url || '', platforms: sources.includes('joomla_jrd') ? ['Joomla'] : ['Drupal'], note: sources.includes('joomla_jrd') ? 'Joomla Resources Directory listing' : 'Drupal.org organisation listing' };
  } else if (earlierLegacy.length) {
    directory = { url: '', platforms: earlierLegacy, note: `earlier research listed ${earlierLegacy.join(', ')}` };
  } else if (sources.some((source) => source.startsWith('v1_research')) && sources.every((source) => source.startsWith('v1_research')) && seedLegacy.length) {
    directory = { url: '', platforms: seedLegacy, note: 'earlier research listed it' };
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
  const sells = { whiteLabel: sellsWhiteLabel(pages), outsourcer: developmentOutsourcer(pages), paidLinks: sellsPaidLinks(pages), enterprise: enterpriseScale(pages) };
  const exclusion = exclusionFor(row, { earlier, crawl, emailKindNew, scrubbed, sells });
  const exclusionEvidence = /white-label/.test(exclusion) ? sells.whiteLabel : /outsourcer/.test(exclusion) ? sells.outsourcer
    : /paid links/.test(exclusion) ? sells.paidLinks : /enterprise/.test(exclusion) ? sells.enterprise : null;
  const wave = String(row.Country) === 'US' ? 'global-us' : 'global-reserve';
  const tags = honestTags(row, { evidence, healthcare, publicSector, emailKindNew, mxOk, phoneOnSite, drupal10, wave });
  const { score, breakdown, lines } = scoreGlobal({
    evidence, olderClientCount: olderClients.length, healthcare, publicSector,
    size: String(row['Size band'] || 'unknown').toLowerCase(), marketing: scrubbed?.marketing_led || '', carePrice: scrubbed?.care_price ?? null,
    carePlans: hasCarePlans({ care_plans: row['Care plans'] }), years: scrubbed?.years_trading ?? null,
    clients: checkedClients.filter((client) => client.status === 'ok').length, people, emailKindNew, mxOk, phoneOnSite, drupal10,
  });
  return {
    domain, row, evidence, olderClients, checkedClients, mentions, healthcare, healthcareFocus, healthcareClient, publicSector, publicFocus, people, emailKindNew, emailPerson,
    mxOk, phoneOnSite, exclusion, exclusionEvidence, contactProblem: contactEmail.problem, emailReplaced: contactEmail.email !== input.Email ? input.Email : '', services: servicesNamed(pages), marketingServices: distinct(pages, MARKETING_SERVICES).size, tags, score, breakdown, lines, drupal10, crawl, earlier, before: levelBefore({ row, scrubbed, seed }), oldScore: Number(row.Score) || 0,
  };
}

/* ───────────── Output tables ───────────── */

export const ALL_HEADERS = [
  'domain', 'company', 'country', 'region', 'evidence_level', 'evidence_level_before', 'evidence_platforms', 'evidence_url', 'evidence_detail',
  'older_client_sites', 'client_sites_checked', 'own_site', 'crawl_status', 'pages_read', 'exclusion', 'exclusion_evidence', 'email_replaced', 'contact_problem', 'earlier_wave', 'old_score', 'new_score',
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
    pages_read: (c.crawl?.pages || []).filter((page) => page.status >= 200 && page.status < 400).length, exclusion: c.exclusion, email_replaced: c.emailReplaced || '', contact_problem: c.contactProblem || '', exclusion_evidence: c.exclusionEvidence ? `${c.exclusionEvidence.why ? `${c.exclusionEvidence.why}: ` : ''}"${c.exclusionEvidence.quote.slice(0, 160)}" (${c.exclusionEvidence.url})` : '', earlier_wave: c.earlier?.wave || '',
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

/* ───────────── US import files: evidenced, general, wave A and the test ───────────── */

const emailDomainOf = (email) => String(email ?? '').trim().toLowerCase().split('@')[1] || '';
/** True when the address is on the agency's own domain, or a subdomain of it (mail.acme.com for acme.com). */
export const onOwnDomain = (email, domain) => {
  const host = emailDomainOf(email).replace(/^www\./, '');
  return Boolean(host) && (host === domain || host.endsWith(`.${domain}`));
};
const usableEmail = (c) => Boolean(c.row.Email) && c.emailKindNew !== 'webmail';

// A platform named only where it says nothing about the agency's own work: a testimonial, a "PHP errors" line in a
// maintenance list, a hosting line, or a tag in a portfolio filter. Judged on the quote kept as evidence.
const SERVICE_CONTEXT = /develop|design|build|support|migrat|upgrad|rebuild|theme|module|custom|expert|special|certif|platform|cms|integrat|consult|websites?\b|sites\b|store/i;
const INCIDENTAL_CONTEXT = /\b(?:job openings?|view all openings|open positions?|we.re hiring|apply now)\b|\b(?:drupal|joomla|magento|typo3|concrete\s?cms)\s+seo\b|\berrors?\b|testimonial|stressful|thank you|they (?:were|did|made)|we migrated to\b|\bhosting for\b|outdated, error/i;

/** Why a row's evidence is incidental and should not lead the first wave, or '' when it describes real work. */
export function incidentalEvidence(c) {
  if (c.evidence.level === 'client-older') return '';
  const strong = c.evidence.platforms.filter((platform) => !WEAK_PLATFORMS.has(platform));
  if (!strong.length) return 'only PHP or Magento named';
  if (c.evidence.level !== 'named-on-site') return '';
  // Each strong platform is judged on its own quote; one that reads as real work is enough.
  const reasons = strong.map((platform) => {
    const quote = c.mentions?.[platform]?.quote || '';
    const at = quote.search(PLATFORM_TERMS[platform]);
    const near = at >= 0 ? quote.slice(Math.max(0, at - 45), at + 55) : '';
    if (!near) return 'named without any service beside it (a portfolio tag or a list)';
    if (INCIDENTAL_CONTEXT.test(near)) return 'named in a testimonial, an error list or a hosting line';
    if (!SERVICE_CONTEXT.test(near)) return 'named without any service beside it (a portfolio tag or a list)';
    return '';
  });
  return reasons.includes('') ? '' : reasons[0];
}

// Country endings that say a client site is abroad; a US agency's evidence should be a US client.
const GENERIC_ENDINGS = /\.(com|org|net|us|edu|gov|io|co|info|biz|app|dev|agency|digital|design|site|online|health|church|law|studio)$/i;
const domesticClient = (client) => GENERIC_ENDINGS.test(client.domain);

// A platform plainly sold: a service word right beside it ("Drupal development", "Joomla Design", "maintain … Drupal sites").
const SOLD_AFTER = /^[^.;]{0,3}?(?:\w+[ \t,&/-]+)?(development|developers?|design|web ?design|websites?|sites|support|maintenance|migrations?|hosting|services?|themes?|modules?|experts?|agency|builds?|upgrades?|rebuilds?|programming)\b/i;
const SOLD_BEFORE = /\b(develop\w*|build\w*|maintain\w*|support\w*|experts? in|expertise in|specialists? in|speciali[sz]e in|migrat\w*|upgrad\w*|custom|certified|rebuild\w*)[ \t,&/-]+(?:[\w']+[ \t,&/-]+){0,5}$/i;
const STRONG_FOR_WAVE = (platform) => !AMBIGUOUS_PLATFORMS.has(platform);

/** True when the agency's own pages plainly sell work on an older platform, not just name it. */
export function plainlySells(c) {
  for (const [platform, first] of Object.entries(c.mentions || {})) {
    if (!STRONG_FOR_WAVE(platform)) continue;
    for (const mention of first.all || [first]) {
      const at = mention.quote.search(PLATFORM_TERMS[platform]);
      if (at < 0) continue;
      const word = PLATFORM_TERMS[platform].exec(mention.quote)[0];
      if (SOLD_AFTER.test(mention.quote.slice(at + word.length, at + word.length + 40)) || SOLD_BEFORE.test(mention.quote.slice(Math.max(0, at - 50), at))) return { platform, ...mention };
    }
  }
  return null;
}

/** Why a row may not lead wave A, or '' when it may. */
export function waveAProblem(c) {
  if (c.contactProblem) return c.contactProblem;
  if (c.evidence.level === 'client-older') {
    if (!c.marketingServices) return 'no marketing services named on its site';
    return c.olderClients.some(domesticClient) ? '' : 'its only older client sites are abroad';
  }
  if (!c.marketingServices) return 'no marketing services named on its site';
  if (c.evidence.level === 'named-on-site') {
    if (incidentalEvidence(c)) return incidentalEvidence(c);
    return plainlySells(c) ? '' : 'names a platform without plainly selling work on it';
  }
  if (c.evidence.level === 'directory' && /Drupal\.org|Joomla Resources/.test(c.evidence.detail)) return '';
  return 'evidence is a research label only';
}

/**
 * The first wave: agencies with a live-checked older client site in the US, then those whose pages plainly sell work
 * on an older platform (or a Drupal.org or Joomla directory listing), best score first, up to `size`. Smaller is fine.
 */
export function pickWaveA(evidenced, size = 40) {
  const fit = evidenced.filter((c) => !waveAProblem(c));
  const clientOlder = fit.filter((c) => c.evidence.level === 'client-older');
  return [...clientOlder, ...fit.filter((c) => c.evidence.level !== 'client-older')].slice(0, size);
}

const REGION_OF = Object.fromEntries([
  ['northeast', 'CT ME MA NH RI VT NJ NY PA'], ['midwest', 'IL IN MI OH WI IA KS MN MO NE ND SD'],
  ['south', 'DE FL GA MD NC SC VA DC WV AL KY MS TN AR LA OK TX'], ['west', 'AZ CO ID MT NV NM UT WY AK CA HI OR WA'],
].flatMap(([region, states]) => states.split(' ').map((state) => [state, region])));
export const usRegion = (state) => REGION_OF[String(state ?? '').trim().toUpperCase()] || 'unknown';
const sizeOf = (c) => String(c.row['Size band'] || 'unknown').toLowerCase().replace('smallish', 'small');
const stratumOf = (c) => `${sizeOf(c)}|${usRegion(c.row.Region)}`;

// A fixed, repeatable order that does not follow the score, so neither group is "the best of" its pool.
const shuffleKey = (text) => {
  let hash = 2166136261;
  for (const char of String(text)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return hash;
};
const shuffled = (items) => [...items].sort((a, b) => shuffleKey(a.domain) - shuffleKey(b.domain) || a.domain.localeCompare(b.domain));

/**
 * Two test groups of `size` that look alike in size band and US census region. The evidenced pool sets the mix:
 * each size-and-region cell gets its share of `size` (largest remainders), both groups draw that many from the same
 * cell in a fixed shuffled order, and a cell the general pool cannot fill borrows from the same size band elsewhere.
 */
export function matchedTestGroups(evidencedPool, generalPool, size = 100) {
  const cells = new Map();
  for (const c of evidencedPool) cells.set(stratumOf(c), (cells.get(stratumOf(c)) || 0) + 1);
  const total = Math.max(1, evidencedPool.length);
  const target = Math.min(size, evidencedPool.length);
  const shares = [...cells].map(([cell, count]) => ({ cell, exact: (count / total) * target, take: Math.floor((count / total) * target) }));
  let left = target - shares.reduce((sum, share) => sum + share.take, 0);
  for (const share of [...shares].sort((a, b) => (b.exact - b.take) - (a.exact - a.take) || a.cell.localeCompare(b.cell))) {
    if (left <= 0) break;
    share.take += 1;
    left -= 1;
  }
  const evidenced = [];
  const general = [];
  const usedGeneral = new Set();
  const takeGeneral = (filter, count) => {
    const picked = shuffled(generalPool.filter((c) => !usedGeneral.has(c.domain) && filter(c))).slice(0, count);
    picked.forEach((c) => usedGeneral.add(c.domain));
    general.push(...picked);
    return picked.length;
  };
  for (const { cell, take } of shares) {
    evidenced.push(...shuffled(evidencedPool.filter((c) => stratumOf(c) === cell)).slice(0, take));
    const got = takeGeneral((c) => stratumOf(c) === cell, take);
    if (got < take) takeGeneral((c) => sizeOf(c) === cell.split('|')[0], take - got);
  }
  if (general.length < target) takeGeneral(() => true, target - general.length);
  return { evidenced, general };
}

/** Columns for the general file: no evidence, platform, client or regulation columns, since none was checked. */
export const GENERAL_HEADERS = [
  'Name', 'Title', 'Email', 'Phone', 'Company', 'Website', 'Industry', 'Source', 'Tags', 'Score', 'Notes',
  'How to reach', 'Country', 'State', 'Wave', 'Services named on site', 'Decision maker', 'Other people', 'Email kind', 'Email found at',
  'Score breakdown', 'Care plans', 'Timezone', 'Address',
];

const publishedPrice = (text) => /\$\s?\d/.test(String(text ?? ''));

/** A general (search-term-only) agency: scored on handover, sell and reach only, and noted with only what was read. */
export function generalRow(c, { companyName = readableName(c.row.Company), phone = c.row.Phone, email = c.row.Email, extraTags = [] } = {}) {
  const r = c.row;
  const personLabel = (person) => (person.title ? `${person.name} (${person.title})` : person.name);
  const lead = c.emailPerson ? (c.people.find((person) => person.name === c.emailPerson.name) || c.emailPerson) : null;
  const decision = c.people.find((person) => !lead || person.name !== lead.name);
  const others = c.people.filter((person) => person !== decision && (!lead || person.name !== lead.name));
  const first = (decision || lead)?.name.split(' ')[0];
  const tags = ['agency', 'agency-global', 'agency-general', 'country-us', c.mxOk ? 'mx-ok' : '', c.phoneOnSite ? 'phone-on-site' : '',
    c.emailKindNew === 'named' ? 'named-email' : 'find-email', ...extraTags].filter(Boolean);
  const notes = [
    `Web agency in ${[r.Region, 'US'].filter(Boolean).join(', ')}.`,
    c.services.length ? `Services named on its site: ${c.services.join(', ')}.` : '',
    publishedPrice(r['Care plans']) ? `Care plans published: ${String(r['Care plans']).replace(/[.\s]+$/, '')}.` : '',
    'Nothing is known about the platforms it works on. Read its site before writing; nothing has been sent to it.',
  ].filter(Boolean).join('\n');
  const cells = {
    Name: lead ? lead.name : '', Title: lead ? cleanPersonTitle(lead.title) : '', Email: email || '', Phone: phone || '', Company: companyName, Website: r.Website,
    Industry: 'Web agency', Source: SOURCE, Tags: tags.join('; '), Score: Math.round(c.lines.handover + c.lines.sell + c.lines.reach), Notes: notes,
    'How to reach': c.emailKindNew === 'named' && email ? 'personal email' : email ? `shared inbox${first ? `: ask for ${first}` : ''}` : 'no email',
    Country: 'US', State: r.Region, Wave: 'general', 'Services named on site': c.services.join(', '),
    'Decision maker': decision ? personLabel(decision) : '', 'Other people': others.map(personLabel).join('; '), 'Email kind': c.emailKindNew,
    'Email found at': r['Email found at'],
    'Score breakdown': `handover ${c.lines.handover}/25; sell ${c.lines.sell}/15; reach ${c.lines.reach}/15 (out of 55: demand and timing are not scored without evidence)`,
    'Care plans': publishedPrice(r['Care plans']) ? r['Care plans'] : '', Timezone: r.Timezone, Address: r.Address,
  };
  return GENERAL_HEADERS.map((header) => cells[header] ?? '');
}

const handSellReach = (c) => c.lines.handover + c.lines.sell + c.lines.reach;

/**
 * The two US files. Evidenced: eligible, stronger than a search term, a usable business email. General: eligible,
 * search term only, an email on the agency's own domain. A general row sharing an email or phone with an evidenced row
 * is dropped, so the two files never hold the same agency.
 */
export function usExports(cleaned, { waveSize = 40, testSize = 100 } = {}) {
  const us = cleaned.filter((c) => c.row.Country === 'US' && !c.exclusion);
  const evidenced = us.filter((c) => c.evidence.level !== 'search-term-only' && usableEmail(c)).sort(byScore);
  const seenEmail = new Set(evidenced.map((c) => String(c.row.Email).toLowerCase()));
  const seenPhone = new Set(evidenced.map((c) => digits(c.row.Phone)).filter((value) => value.length >= 7));
  const general = us.filter((c) => c.evidence.level === 'search-term-only' && usableEmail(c) && onOwnDomain(c.row.Email, c.domain)
    && !seenEmail.has(String(c.row.Email).toLowerCase()) && !seenPhone.has(digits(c.row.Phone)))
    .sort((a, b) => handSellReach(b) - handSellReach(a) || a.domain.localeCompare(b.domain));
  const waveA = pickWaveA(evidenced, waveSize);
  const inWave = new Set(waveA.map((c) => c.domain));
  // Rows whose only address is a finance, support or similar inbox stay in the file but out of wave A and the test.
  const test = matchedTestGroups(evidenced.filter((c) => !inWave.has(c.domain) && !c.contactProblem), general.filter((c) => !c.contactProblem), testSize);
  return { evidenced, general, waveA, test };
}

/** Both files in the NEXUS import format, company names and phones kept unique across the two. */
export function usImportTables({ evidenced, general, waveA, test }, { takenNames = [] } = {}) {
  const extra = (c) => ['agency-evidenced', waveA.includes(c) ? 'agency-wave-a' : '', test.evidenced.includes(c) ? 'agency-test-evidenced' : ''].filter(Boolean);
  // Company names already used by the earlier waves count as taken, so no new row matches a wave lead by name.
  const seen = { names: new Set(takenNames.map((name) => String(name).toLowerCase())), phones: new Set(), emails: new Set() };
  const evidencedTable = importTable(evidenced.map((c) => ({ ...c, tags: [...c.tags, ...extra(c)] })), seen);
  const rows = general.map((c) => {
    const base = readableName(c.row.Company);
    let companyName = base;
    for (let n = 1; seen.names.has(companyName.toLowerCase()); n += 1) companyName = `${base} (${c.row.Region || 'US'})${n > 1 ? ` ${n}` : ''}`;
    seen.names.add(companyName.toLowerCase());
    const key = digits(c.row.Phone);
    const phone = key.length >= 7 && seen.phones.has(key) ? '' : c.row.Phone;
    if (key.length >= 7) seen.phones.add(key);
    return generalRow(c, { companyName, phone, extraTags: test.general.includes(c) ? ['agency-test-general'] : [] });
  });
  return { evidenced: evidencedTable, general: { headers: GENERAL_HEADERS, rows } };
}

export const NEW_RULES = [
  'sells white-label or outsourced development itself', 'development outsourcer, not a marketing-led agency', 'sells paid links or placements',
  'enterprise-scale agency, too large for this offer', 'address outside the US', ...new Set(Object.values(REVIEWED_EXCLUSIONS)),
];

/** What the US files hold, for SUMMARY.md: what the new rules removed, wave A a line each, and the test method and mix. */
export function usSummary({ evidenced, general, waveA, test }, cleaned) {
  const lines = ['', '## US import files', ''];
  for (const reason of NEW_RULES) {
    const rows = cleaned.filter((c) => c.row.Country === 'US' && c.exclusion === reason);
    lines.push(`- ${reason}: ${rows.length} US rows (${rows.filter((c) => c.evidence.level !== 'search-term-only').length} evidenced). ${rows.map((c) => c.row.Company).join('; ')}.`);
  }
  lines.push(`- agencies_us_evidenced.csv: ${evidenced.length} rows (tag agency-evidenced and the evidence tag). Wave A (agency-wave-a): ${waveA.length}.`);
  lines.push(`- agencies_us_general.csv: ${general.length} rows (tag agency-general), scored on handover, sell and reach only (out of 55), email on the agency's own domain only.`);
  const both = [...evidenced, ...general];
  lines.push(`- First-contact address: ${both.filter((c) => c.emailReplaced).length} rows had a finance, support, RFP or similar inbox replaced by another address on their own domain found on their own pages; ${both.filter((c) => c.contactProblem).length} had no other address and stay in the files but out of wave A and the test (${evidenced.filter((c) => c.contactProblem).length} evidenced, ${general.filter((c) => c.contactProblem).length} general).`);
  lines.push(`- States: every US row's State is the two-letter code, read from the list, then the address, then a state or city name; ${evidenced.filter((c) => !c.row.Region).length} evidenced rows say only "USA" and are left blank.`);
  lines.push('- PHP, ASP.NET and Magento count as evidence only when the words around them say the work is on an older or legacy version (legacy, outdated, upgrade, migrate, Web Forms, classic ASP, Magento 1, PHP 5 or 7). A research label naming only one of them no longer counts.');
  lines.push('', '### Wave A', '', 'Agencies that name at least one marketing service on their own site and either have a live-checked older client site in the US (shown first) or plainly sell work on an older platform: a service word right beside it ("Drupal development", "Joomla Design", "maintain … Drupal sites", "ColdFusion Development"), or a Drupal.org or Joomla directory listing. Left out: incidental mentions (a testimonial, an error list, a hosting line, a job opening, "<platform> SEO"), platform lists with no service beside them, clients abroad only, and rows whose only address is a finance, support or RFP inbox. Fewer than 40 qualified, and the wave is not padded.', '');
  waveA.forEach((c, index) => {
    const sold = c.evidence.level === 'named-on-site' ? plainlySells(c) : null;
    const why = sold ? `"${sold.quote}" (${sold.url})` : c.evidence.detail;
    lines.push(`${index + 1}. ${c.row.Company} (${c.domain}, ${c.row.Region || 'state not given'}), score ${c.score}: ${c.evidence.level}; ${why.slice(0, 190).replace(/\|/g, '/')}`);
  });
  const mix = (group, key) => [...tally(group, key)].sort((a, b) => b[1] - a[1]).map(([name, count]) => `${name} ${count}`).join(', ');
  const mean = (group, value) => Math.round(group.reduce((sum, c) => sum + value(c), 0) / Math.max(1, group.length) * 10) / 10;
  lines.push('', '### The test: 100 evidenced against 100 general', '');
  lines.push('Both groups come from agencies outside wave A. Each agency is placed in a cell by size band and US census region (Northeast, Midwest, South, West). The evidenced pool sets the mix: each cell gets its share of 100 by largest remainders, and both groups take that many from the same cell in a fixed shuffled order (a hash of the domain), so neither group is the top of its list by score. Where the general pool has too few in a cell, the rest come from the same size band in another region. Tags: agency-test-evidenced and agency-test-general.', '');
  lines.push('| | Evidenced | General |', '| --- | --- | --- |');
  lines.push(`| Rows | ${test.evidenced.length} | ${test.general.length} |`);
  lines.push(`| Size band | ${mix(test.evidenced, sizeOf)} | ${mix(test.general, sizeOf)} |`);
  lines.push(`| Region | ${mix(test.evidenced, (c) => usRegion(c.row.Region))} | ${mix(test.general, (c) => usRegion(c.row.Region))} |`);
  lines.push(`| Average handover + sell + reach | ${mean(test.evidenced, handSellReach)} | ${mean(test.general, handSellReach)} |`);
  lines.push(`| Named email | ${test.evidenced.filter((c) => c.emailKindNew === 'named').length} | ${test.general.filter((c) => c.emailKindNew === 'named').length} |`);
  return `${lines.join('\n')}\n`;
}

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
  const us = usExports(cleaned);
  const tables = usImportTables(us, { takenNames: earlierRows.filter((row) => /^wave-\d$/.test(row.wave)).map((row) => readableName(row.name)) });
  await writeFile(join(CLEAN_DIR, 'agencies_us_evidenced.csv'), toCsv(tables.evidenced));
  await writeFile(join(CLEAN_DIR, 'agencies_us_general.csv'), toCsv(tables.general));
  await writeFile(join(CLEAN_DIR, 'SUMMARY.md'), summary({ cleaned, shortlist, reserves, phone }) + usSummary(us, cleaned));
  console.log(`US evidenced ${us.evidenced.length} (wave A ${us.waveA.length}), general ${us.general.length}, test ${us.test.evidenced.length} + ${us.test.general.length}.`);
  console.log(`Cleaned ${cleaned.length} ready rows and ${phone.length} phone-first rows; shortlist ${shortlist.length}; reserves ${Object.entries(reserves).map(([country, rows]) => `${country} ${rows.length}`).join(', ')}. Written to ${CLEAN_DIR}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
