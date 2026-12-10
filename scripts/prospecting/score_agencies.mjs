#!/usr/bin/env node
/**
 * Scores the web-agency research lists for the partner programme and picks the few hundred worth contacting.
 *
 * Reads every `agency-targets.csv` under the agencies folder (one folder per region), joins each agency's mapped
 * client sites (`agency-clients.csv`, by agency domain) and the healthcare providers that are also on the 504 list
 * (`overlap.csv`), merges agencies listed in more than one region, applies the exclusions, scores what is left out
 * of 100 and splits it into waves.
 *
 *   node scripts/prospecting/score_agencies.mjs [--dir <agencies folder>] [--wave0 40] [--wave1 160] [--wave2 200]
 *
 * The folder can also come from AGENCY_DIR. Writes data/agency_partners/agencies_scored.csv (every agency, ranked,
 * with the reason it was left out if it was) and agencies_summary.json. Never writes to the source folder.
 *
 * Everything that decides a score is in SCORING below, so the weights can be retuned after each wave.
 */
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv } from '../../js/lead-import.js';
import { toCsv } from './export_for_import.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const OUT_DIR = join(ROOT, 'data', 'agency_partners');
export const DEFAULT_AGENCY_DIR = '/home/puja/Documents/non-Snilld/next_websites/Site_Archive_upload/prospects/agencies';

/* ───────────── Weights and thresholds: retune here ───────────── */

export const SCORING = {
  demand: {
    max: 40,
    legacyCount: { points: 16, full: 10 }, // mapped client sites on a platform they must migrate; full points at 10
    legacyShare: { points: 12 }, // share of mapped client sites (with a known platform) that are legacy
    accessibility: { points: 12, full: 5 }, // clients facing an accessibility date; full points at 5
    // No mapped client sites: scored from what the agency says it builds, capped.
    statedCap: 20,
    statedSegment: { 'Legacy platform': 14, 'Mixed (WordPress plus legacy)': 10, 'Gov contractor': 8, WordPress: 4, Platform: 0 },
    statedLegacyPlatform: 3, // Drupal, Joomla, ColdFusion, ASP.NET or custom PHP named in `platforms`
    statedHealthcare: 3, // healthcare in its verticals, or a healthcare specialist
    statedPublicSector: 3,
  },
  handover: {
    max: 25,
    size: { small: 12, smallish: 10, unknown: 7, mid: 7, solo: 3, large: 2 }, // small = 2 to 15 people
    marketingLed: { led: 8, mixed: 3 },
    carePrice: { cheap: 5, middle: 3, dear: 1, unpriced: 1, cheapAtMost: 75, middleAtMost: 150 },
  },
  sell: {
    max: 15,
    clients: { points: 7, full: 20 },
    carePlans: 4,
    years: { long: 4, medium: 3, short: 1, longFrom: 10, mediumFrom: 5 },
  },
  reach: {
    max: 15,
    owner: { full: 7, firstNameOnly: 5, otherPerson: 3 },
    personalEmail: 5,
    verified: 3,
  },
  timing: { max: 5, drupal10: 2, healthcare: 2, publicSector: 1 },
  // A WordPress client site counts as legacy below this major version.
  oldWordPressBelowMajor: 6,
  // Exclusion: client sites "mostly" on builders means more than this share of at least `builderMinSites` known sites.
  builderShare: 0.5,
  builderMinSites: 3,
  waves: { wave0: 40, wave1: 160, wave2: 200 },
};

export const LEGACY_PLATFORMS = ['Drupal', 'Joomla', 'PHP (custom)', 'ColdFusion', 'ASP.NET'];
// Wix, Squarespace, Webflow and Shopify as briefed, plus the other hosted builders the crawl recognises.
export const BUILDER_PLATFORMS = ['Wix', 'Squarespace', 'Webflow', 'Shopify', 'GoDaddy Builder', 'Duda', 'Weebly'];
export const TEMPLATE_PLATFORMS = /\b(prosites|pbhs|officite|doctor multimedia|practice builders|einstein medical|therapysites|brighter vision|sesame|doctorsinternet)\b/i;
const HEALTHCARE_VERTICAL = /\b(health|healthcare|medical|medicine|dental|dentist|clinic|physician|hospital|chiro\w*|therap\w*|hospice|home care|senior care|behavioral|counseling|mental health|orthodont\w*|optometr\w*|veterinar\w*|pharmac\w*)\b/i;
const CLIENT_HEALTHCARE = /^(medical|dental|healthcare|health|chiropractic|therapy)$/i;
const CLIENT_PUBLIC = /^(government|public sector|municipal)$/i;
const PUBLIC_VERTICAL = /\b(government|municipal|county|city of|public sector|school district|state agenc\w*|public agenc\w*)\b/i;

const ROLE_LOCALS = new Set([
  'info', 'information', 'hello', 'hi', 'hey', 'howdy', 'contact', 'contactus', 'support', 'help', 'sales', 'team', 'admin', 'administrator',
  'office', 'connect', 'service', 'services', 'marketing', 'grow', 'web', 'webmaster', 'design', 'projects', 'project', 'studio', 'mail',
  'inquiries', 'inquiry', 'enquiries', 'billing', 'accounts', 'thebooks', 'books', 'hr', 'jobs', 'careers', 'press', 'media', 'news', 'team',
  'start', 'letstalk', 'talk', 'go', 'yo', 'agency', 'creative', 'digital', 'dev', 'development', 'seo', 'websites', 'website', 'social',
  'clients', 'client', 'care', 'hosting', 'partners', 'partner', 'business', 'general', 'ask', 'questions', 'request', 'quote', 'quotes', 'noreply',
  'creations', 'systems', 'growth', 'ohhey', 'heythere', 'hithere', 'hellothere', 'getstarted', 'build', 'launch', 'work', 'together', 'studios',
  'solutions', 'tech', 'it', 'ops', 'operations', 'accounting', 'invoices', 'pr', 'events', 'feedback', 'online', 'webdesign', 'websitedesign',
]);
const WEBMAIL = /@(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|aol|icloud|me|mac|comcast|att|sbcglobal|bellsouth|verizon|cox|charter|earthlink|protonmail|proton|zoho|gmx)\.\w+$/i;

/* ───────────── Small helpers ───────────── */

const text = (value) => String(value ?? '').trim();
export const normalDomain = (value) => text(value).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '');
const round1 = (value) => Math.round(value * 10) / 10;
const clamp = (value, max) => Math.max(0, Math.min(max, value));

const ascii = (value) => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/**
 * "role" for a shared inbox (info@, hello@, growth@, or a piece of the company's own name such as sang@sangfroidweb.com
 * or chd@ for Click Here Designs), "webmail" for a free mail address, "personal" for anything else, "" for none.
 */
export function emailKind(email, companyName = '') {
  const value = text(email).toLowerCase();
  if (!value || !value.includes('@')) return '';
  if (WEBMAIL.test(value)) return 'webmail';
  const [localPart, domain] = value.split('@');
  const local = localPart.replace(/[^a-z]/g, '');
  if (ROLE_LOCALS.has(local) || ROLE_LOCALS.has(localPart)) return 'role';
  const label = domain.split('.')[0].replace(/[^a-z]/g, '');
  const initials = ascii(companyName).replace(/\b(llc|inc|co|the|and|of)\b/g, '').split(/[^a-z]+/).filter(Boolean).map((word) => word[0]).join('');
  if ((local.length >= 3 && label.includes(local)) || (initials.length >= 2 && local === initials)) return 'role';
  return 'personal';
}

/* ───────────── People ───────────── */

const DECISION = /\b(owner|co-?owner|founder|co-?founder|principal|president|ceo|chief executive|managing (partner|director|member)|partner|proprietor|operator)\b/i;
const SENIOR = /\b(director|head|lead|vp|vice president|chief|general manager|gm|cto|coo|cmo|cfo)\b/i;
// Commentary the researchers added inside the brackets: kept out of the title.
const NOISE = /\s*(\bper\b|\bnamed\b|\breferenced\b|\bcited\b|\baccording\b|\bvia\b|\bas listed\b|\bmentioned\b|\bfrom (the )?(site|about|homepage|linkedin|bbb)|\bon (the )?(site|about|homepage|linkedin|related|chamber)\b|\bin testimonials?\b|\bfirst name\b|\blisted on\b|\bsee\b).*$/i;

function splitTop(value, separator) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of String(value ?? '')) {
    if (char === '(' || char === '[') depth += 1;
    if ((char === ')' || char === ']') && depth > 0) depth -= 1;
    if (char === separator && depth === 0) {
      parts.push(current);
      current = '';
    } else current += char;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

function cleanTitle(raw, name = '') {
  const nameWords = new Set(String(name).toLowerCase().split(/[^a-z]+/).filter((word) => word.length >= 3));
  const segments = String(raw ?? '').split(/[;,]/).map((segment) => segment.replace(NOISE, '').trim()).filter(Boolean);
  // The person's own name again ("David Grubb" in "Founder; David Grubb on site") is commentary, not a title.
  const kept = segments.filter((segment) => !segment.toLowerCase().split(/[^a-z]+/).filter(Boolean).every((word) => nameWords.has(word)));
  const title = kept.join(', ').replace(/\s*[·•]\s*/g, ' · ').replace(/\s+/g, ' ').trim();
  return title ? title[0].toUpperCase() + title.slice(1) : '';
}

/**
 * "Bridgette Anderson (Owner & CEO); Keith Criswell (Custom Apps & Web Development)" → one entry per person, with the
 * name and title apart. Semicolons inside brackets ("Pete (Founder; owner per About page)") do not split people.
 * Ranked: owners and founders first, then directors and leads, then everyone else, keeping the listed order.
 */
export function parsePeople(value) {
  const people = [];
  for (const part of splitTop(String(value ?? '').replace(/\r?\n/g, ';'), ';')) {
    const match = /^([^()]*?)\s*\((.*)\)\s*(.*)$/.exec(part);
    let name = text(match ? match[1] : part);
    const titleRaw = match ? `${match[2]}${match[3] ? `, ${match[3]}` : ''}` : '';
    // "Neil H. Baum, MD" keeps the name; a trailing credential is dropped.
    name = name.replace(/,\s*(MD|DO|DDS|DMD|PhD|MBA|CPA|Esq\.?|Jr\.?|Sr\.?|II|III)\s*$/i, '').replace(/\s+/g, ' ').trim();
    if (!name || !/[A-Za-z]/.test(name) || name.length > 60 || /\b(team|staff|unknown|not published|none)\b/i.test(name)) continue;
    if (/^(the |our |a |an )/i.test(name)) continue;
    const title = cleanTitle(titleRaw, name);
    const rank = DECISION.test(title) && !/\badvis[eo]r\b/i.test(title) ? 1 : SENIOR.test(title) ? 2 : title ? 3 : 2.5;
    people.push({ name, title, rank, firstNameOnly: !/\s/.test(name.replace(/^(dr|mr|mrs|ms)\.?\s+/i, '')) });
  }
  return people.map((person, index) => ({ ...person, index })).sort((a, b) => a.rank - b.rank || a.index - b.index).map(({ index, ...person }) => person);
}

const NICKNAMES = {
  michael: ['mike', 'mick'], robert: ['rob', 'bob', 'bobby'], william: ['will', 'bill', 'billy', 'liam'], james: ['jim', 'jimmy', 'jamie'],
  thomas: ['tom', 'tommy'], david: ['dave'], christopher: ['chris'], christina: ['chris', 'tina'], matthew: ['matt'], nicholas: ['nick'],
  daniel: ['dan', 'danny'], benjamin: ['ben'], samuel: ['sam'], samantha: ['sam'], anthony: ['tony'], stephen: ['steve'], steven: ['steve'],
  joseph: ['joe', 'joey'], richard: ['rick', 'rich', 'dick'], edward: ['ed', 'eddie', 'ted'], jonathan: ['jon', 'john'], andrew: ['andy', 'drew'],
  alexander: ['alex'], alexandra: ['alex'], katherine: ['kate', 'katie', 'kathy'], katelyn: ['kate', 'katie'], elizabeth: ['liz', 'beth', 'lizzy'],
  jennifer: ['jen', 'jenny'], rebecca: ['becky', 'becca'], patricia: ['pat', 'patty'], patrick: ['pat'], kenneth: ['ken'], gregory: ['greg'],
  timothy: ['tim'], jeffrey: ['jeff'], geoffrey: ['jeff'], charles: ['charlie', 'chuck'], lawrence: ['larry'], ronald: ['ron'], donald: ['don'],
  douglas: ['doug'], raymond: ['ray'], zachary: ['zach', 'zack'], jacob: ['jake'], joshua: ['josh'], nathaniel: ['nate'], nathan: ['nate'],
};

/** True when an email address looks like this person's own: a name, a usual short form, or initials in the local part. */
export function emailFitsPerson(email, person) {
  if (!email || !person) return false;
  const local = ascii(String(email).split('@')[0]).replace(/[^a-z]/g, '');
  const words = ascii(person.name).replace(/^(dr|mr|mrs|ms)\.?\s+/, '').split(/[^a-z]+/).filter(Boolean);
  if (!local || !words.length) return false;
  const initials = words.map((word) => word[0]).join('');
  const short = NICKNAMES[words[0]] || [];
  return words.some((word) => word.length >= 3 && local.includes(word))
    || short.some((nick) => local.startsWith(nick))
    || (words[0].length >= 4 && local.length >= 3 && words[0].startsWith(local))
    || local === initials || (words.length > 1 && (local === `${words[0][0]}${words.at(-1)}` || local === `${words[0]}${words.at(-1)[0]}` || local === `${words[0][0]}${words.at(-1)[0]}`));
}

/* ───────────── Size, marketing, care plans, years ───────────── */

/**
 * The agency's size band from free text. Explicit numbers win ("2-9 employees per Clutch", "~3 employees"), then
 * words ("solo", "freelancer", "small studio", "mid-size"), then the number of people named on the site.
 * Unknown stays unknown and gets a middle score.
 */
export function sizeBand(sizeText, peopleCount = 0) {
  const value = String(sizeText ?? '').toLowerCase().replace(/[–—]/g, '-');
  const range = /(\d+)\s*-\s*(\d+)\s*(employees|staff|people|person|team)/.exec(value);
  if (range) {
    const [low, high] = [Number(range[1]), Number(range[2])];
    if (high <= 1) return 'solo';
    if (low >= 50) return 'large';
    if (low >= 16 || (low >= 10 && high >= 49)) return 'mid';
    if (low <= 1 && high <= 10) return 'smallish';
    return 'small';
  }
  const plus = /(\d+)\+\s*(employees|staff|people)/.exec(value);
  if (plus) return Number(plus[1]) >= 50 ? 'large' : Number(plus[1]) >= 16 ? 'mid' : 'small';
  const single = /(?:~|about |around |team of )?(\d+)\s*(employees?|staff|people|person|-person|members?|professionals|named team members|team members|designers|developers)/.exec(value);
  if (single && !/years?/.test(value.slice(single.index, single.index + 20))) {
    const n = Number(single[1]);
    return n <= 1 ? 'solo' : n <= 15 ? 'small' : n < 50 ? 'mid' : 'large';
  }
  if (/\b(solo|freelanc\w*|one-person|1-person|sole proprietor|one-man|one-woman|single (owner|operator|developer|designer)|independent (designer|developer|consultant))\b/.test(value)) return 'solo';
  if (/\b(national (agency|firm)|large agency|hundreds of (staff|employees)|global agency)\b/.test(value)) return 'large';
  if (/\b(mid-?size|medium-?size)\b/.test(value)) return 'mid';
  // "Founder-led" alone could be one person, so it is not read as a size.
  if (/\b(small|boutique|family|lean|husband|wife|couple|two-person|duo|micro)\b/.test(value)) return 'small';
  if (peopleCount >= 2) return 'small';
  return 'unknown';
}

const MARKETING = /\b(seo|search engine|ads|ppc|google ads|paid (search|media|social)|branding|brand|marketing|social media|lead generation|lead-gen|reputation|content marketing|advertising)\b/i;
const DEVELOPMENT = /\b(development|developer|developers|engineering|engineer|software|custom (web )?app\w*|programming|drupal|joomla|php|laravel|\.net|coldfusion|integrations?|api)\b/i;

/** "led" when marketing services come before development in what the agency says about itself. */
export function marketingLed(...texts) {
  const value = texts.map(text).join(' ');
  const m = value.search(MARKETING);
  const d = value.search(DEVELOPMENT);
  if (m < 0) return '';
  if (d < 0 || m < d) return 'led';
  return 'mixed';
}

/** The cheapest monthly price in the care-plan text, or null when no price is published. */
export function cheapestCarePrice(careText) {
  const value = String(careText ?? '');
  const prices = [...value.matchAll(/\$\s?([\d,]+(?:\.\d+)?)(\s*(\/|per|a|each)\s*(mo|month)|\s*monthly|\s*\/\s*m\b)?/gi)]
    .filter((match) => match[2] || /month|\/mo|monthly/i.test(value))
    .map((match) => Number(match[1].replace(/,/g, '')))
    .filter((price) => price > 0 && price < 5000);
  return prices.length ? Math.min(...prices) : null;
}

/** Years trading when the text says so ("since 2006", "founded 2019", "20+ years"), else null. */
export function yearsTrading(value, thisYear = 2026) {
  const source = String(value ?? '');
  const year = /\b(?:since|founded(?: in)?|established(?: in)?|est\.?|started(?: in)?|in business since)\s*((?:19|20)\d\d)\b/i.exec(source);
  if (year && Number(year[1]) <= thisYear) return thisYear - Number(year[1]);
  // "20+ years" describes the firm only when it is not about combined or personal experience.
  const span = /\b(\d{1,2})\+?\s*years?\b(?!\s*(of\s+)?(combined|experience|technical|in the industry))/i.exec(source);
  if (span && !/combined|experience/i.test(source.slice(Math.max(0, span.index - 30), span.index + 40))) return Number(span[1]);
  return null;
}

/* ───────────── Reading and merging ───────────── */

export function readTable(textValue) {
  const [headers = [], ...lines] = parseCsv(textValue);
  return lines.filter((cells) => cells.some((cell) => text(cell))).map((cells) => Object.fromEntries(headers.map((header, index) => [header, text(cells[index])])));
}

const LIST_FIELDS = new Set(['platforms', 'verticals', 'sources', 'flags', 'signals', 'regions']);
export const hasCarePlans = (row) => /\b(care|maint\w*|hosting|support|plans?|management|updates?|retainer)\b/i.test(text(row.care_plans));
const filled = (row) => Object.values(row).filter((value) => text(value)).length;

/** One row per agency domain: the richest row wins, the others fill its gaps and add to its lists. */
export function mergeAgencies(rows) {
  const byDomain = new Map();
  const order = [];
  for (const row of rows) {
    const key = normalDomain(row.domain || row.url);
    if (!key) continue;
    if (!byDomain.has(key)) {
      byDomain.set(key, []);
      order.push(key);
    }
    byDomain.get(key).push(row);
  }
  let merged = 0;
  const result = order.map((key) => {
    const group = byDomain.get(key);
    if (group.length > 1) merged += group.length - 1;
    const [richest, ...rest] = [...group].sort((a, b) => filled(b) - filled(a));
    const out = { ...richest, domain: key, regions: [...new Set(group.map((row) => row.region).filter(Boolean))].join('; ') };
    for (const other of rest) {
      for (const [field, value] of Object.entries(other)) {
        if (!text(value) || field === 'regions' || field === 'region') continue;
        if (!text(out[field])) out[field] = value;
        else if (LIST_FIELDS.has(field)) {
          const separator = field === 'sources' ? ' ' : field === 'platforms' || field === 'verticals' ? ', ' : '; ';
          const items = [...new Set([...splitList(out[field], separator), ...splitList(value, separator)])];
          out[field] = items.join(separator);
        } else if (field === 'white_label_competitor' || field === 'drupal10' || field === 'public_sector_clients') {
          if (value === 'yes') out[field] = 'yes';
        }
      }
    }
    return out;
  });
  return { rows: result, merged };
}

const splitList = (value, separator) => String(value ?? '').split(separator.trim() ? new RegExp(`\\s*${separator.trim()}\\s*`) : /\s+/).map(text).filter(Boolean);

/* ───────────── Client books ───────────── */

export function clientIsLegacy(client) {
  const platform = text(client.platform);
  if (LEGACY_PLATFORMS.includes(platform)) return true;
  if (platform === 'WordPress') {
    const major = Number(String(client.version).split('.')[0]);
    return Number.isFinite(major) && major > 0 && major < SCORING.oldWordPressBelowMajor;
  }
  return false;
}

/** Counts behind the demand and timing lines, from the agency's mapped client sites. */
export function clientBook(clients = [], overlapDomains = new Set()) {
  const seen = new Set();
  const book = { mapped: 0, known: 0, legacy: 0, builders: 0, healthcare: 0, publicSector: 0, on504: 0, drupal10: 0, platforms: {} };
  for (const client of clients) {
    const key = normalDomain(client.domain || client.website) || `${client.business}`;
    if (seen.has(key)) continue;
    seen.add(key);
    book.mapped += 1;
    const platform = text(client.platform);
    if (platform) {
      book.known += 1;
      book.platforms[platform] = (book.platforms[platform] || 0) + 1;
    }
    if (clientIsLegacy(client)) book.legacy += 1;
    if (BUILDER_PLATFORMS.includes(platform)) book.builders += 1;
    const on504 = client.in_direct_list === 'yes' || overlapDomains.has(normalDomain(client.domain));
    if (on504) book.on504 += 1;
    if (CLIENT_HEALTHCARE.test(text(client.vertical)) || on504) book.healthcare += 1;
    if (CLIENT_PUBLIC.test(text(client.vertical))) book.publicSector += 1;
    if (client.drupal10 === 'yes') book.drupal10 += 1;
  }
  return book;
}

/* ───────────── Exclusions ───────────── */

const LIFT_NETWORK = /lift marketing|lift creations|web studios network/i;
const PROPRIETARY = /proprietary\s+(?:[\w-]+\s+){0,3}(platform|builder|cms|system)\b/i;
const OPEN_PLATFORM = /^(wordpress|drupal|joomla|php|html|custom|woocommerce|craft|next\.?js|react|static)/i;

export const isLiftNetwork = (row) => LIFT_NETWORK.test([row.name, row.size, row.flags, row.evidence, row.signals, row.changes].map(text).join(' '));
const statedPlatforms = (row) => String(row.platforms ?? '').split(/[,;/]+/).map(text).filter(Boolean);

/** Why an agency is not approached, or '' when it may be. Checked in this order; the first reason is reported. */
export function exclusionReason(row, book) {
  const all = [row.platforms, row.platform_evidence, row.evidence, row.flags, row.signals].map(text).join(' ');
  if (row.white_label_competitor === 'yes') return 'white-label competitor';
  if (row.segment === 'Platform' || TEMPLATE_PLATFORMS.test(`${row.name} ${row.domain}`)) return 'template platform';
  if (row.liftDuplicate) return 'LIFT landing-site network (collapsed to one row)';
  if (row.status === 'not_fit') return 'research marked it not a fit';
  if (!text(row.email) && !text(row.phone)) return 'no published email or phone';
  if (!text(row.url) && !text(row.domain)) return 'no working website';
  if (row.verification !== 'full' && /\b(site|homepage|domain|website)\b[^.;]{0,30}\bunreachable\b|\bunreachable\b[^.;]{0,20}\b(site|homepage|domain)\b|dns resolution error/i.test(text(row.flags))
    && !/redirect|active brand|live site|live copy verified/i.test(text(row.flags))) return 'site unreachable when researched (light check only)';
  if (book.known >= SCORING.builderMinSites && book.builders / book.known > SCORING.builderShare) return 'client sites mostly on Wix, Squarespace, Webflow, Shopify or similar builders';
  const stated = statedPlatforms(row);
  if (stated.length && stated.every((platform) => BUILDER_PLATFORMS.some((builder) => platform.toLowerCase().startsWith(builder.toLowerCase())))) return 'builds only on Wix, Squarespace, Webflow, Shopify or similar builders';
  if (PROPRIETARY.test(all) && !/no proprietary/i.test(all) && !OPEN_PLATFORM.test(stated[0] || '')) return 'own proprietary site builder';
  return '';
}

/* ───────────── Score ───────────── */

/** The score out of 100, its five lines, and the counts behind each. */
export function scoreAgency(row, book) {
  const S = SCORING;
  const people = parsePeople(row.people);
  const owner = people[0] && people[0].rank === 1 ? people[0] : null;
  const healthcareStated = HEALTHCARE_VERTICAL.test(`${row.verticals} ${row.healthcare_focus}`) || row.region === 'medicare or medicaid';
  const publicStated = row.public_sector_clients === 'yes' || row.segment === 'Gov contractor' || PUBLIC_VERTICAL.test(text(row.verticals));
  const stated = statedPlatforms(row);
  const statedLegacy = stated.some((platform) => /drupal|joomla|coldfusion|asp\.?net|\bphp\b|custom php/i.test(platform));

  // 1. Rebuild demand in their book.
  let demand;
  let demandNote;
  const accessibilityClients = book.healthcare + book.publicSector + (row.public_sector_clients === 'yes' && !book.publicSector ? 1 : 0);
  if (book.known > 0) {
    const share = book.legacy / book.known;
    demand = S.demand.legacyCount.points * Math.min(book.legacy, S.demand.legacyCount.full) / S.demand.legacyCount.full
      + S.demand.legacyShare.points * share
      + S.demand.accessibility.points * Math.min(accessibilityClients, S.demand.accessibility.full) / S.demand.accessibility.full;
    demandNote = `${book.legacy} of ${book.known} mapped sites legacy, ${accessibilityClients} facing an accessibility date`;
  } else {
    demand = Math.min(S.demand.statedCap, (S.demand.statedSegment[row.segment] ?? 4)
      + (statedLegacy ? S.demand.statedLegacyPlatform : 0) + (healthcareStated ? S.demand.statedHealthcare : 0) + (publicStated ? S.demand.statedPublicSector : 0));
    demandNote = `no mapped client sites; from stated platforms (${row.segment || 'unknown'})`;
  }
  demand = clamp(demand, S.demand.max);

  // 2. Reason to hand over the build.
  const size = sizeBand(row.size, people.length);
  const led = marketingLed(row.evidence, row.signals, row.angle && '', row.name);
  const price = cheapestCarePrice(row.care_plans);
  const care = price == null ? (text(row.care_plans) ? S.handover.carePrice.unpriced : 0)
    : price <= S.handover.carePrice.cheapAtMost ? S.handover.carePrice.cheap : price <= S.handover.carePrice.middleAtMost ? S.handover.carePrice.middle : S.handover.carePrice.dear;
  const handover = clamp(S.handover.size[size] + (led ? S.handover.marketingLed[led] : 0) + care, S.handover.max);

  // 3. Ability to sell and keep clients.
  const clientsFound = Math.max(Number(row.clients_found) || 0, book.mapped);
  const years = yearsTrading(`${row.size} ${row.evidence} ${row.signals}`);
  const yearPoints = years == null ? 0 : years >= S.sell.years.longFrom ? S.sell.years.long : years >= S.sell.years.mediumFrom ? S.sell.years.medium : S.sell.years.short;
  const sell = clamp(S.sell.clients.points * Math.min(clientsFound, S.sell.clients.full) / S.sell.clients.full
    + (hasCarePlans(row) ? S.sell.carePlans : 0) + yearPoints, S.sell.max);

  // 4. Can we reach the owner.
  const kind = emailKind(row.email, row.name);
  const ownerPoints = owner ? (owner.firstNameOnly ? S.reach.owner.firstNameOnly : S.reach.owner.full) : people.length ? S.reach.owner.otherPerson : 0;
  const reach = clamp(ownerPoints + (kind === 'personal' ? S.reach.personalEmail : 0) + (row.verification === 'full' ? S.reach.verified : 0), S.reach.max);

  // 5. Timing.
  const drupal10 = row.drupal10 === 'yes' || book.drupal10 > 0;
  const healthcare = book.healthcare > 0 || healthcareStated;
  const publicSector = book.publicSector > 0 || publicStated;
  const timing = clamp((drupal10 ? S.timing.drupal10 : 0) + (healthcare ? S.timing.healthcare : 0) + (publicSector ? S.timing.publicSector : 0), S.timing.max);

  const lines = { demand: round1(demand), handover: round1(handover), sell: round1(sell), reach: round1(reach), timing: round1(timing) };
  const score = Math.round(Object.values(lines).reduce((sum, value) => sum + value, 0));
  // What decides the waves: how promising the agency is, leaving out how easy it is to reach (out of 85).
  const promise = Math.round(lines.demand + lines.handover + lines.sell + lines.timing);
  const breakdown = [
    `demand ${lines.demand}/40 (${demandNote})`,
    `handover ${lines.handover}/25 (size ${size}${led ? `, marketing-${led}` : ''}${price != null ? `, care from $${price}/mo` : text(row.care_plans) ? ', care plan unpriced' : ''})`,
    `sell ${lines.sell}/15 (${clientsFound} clients${hasCarePlans(row) ? ', care plans' : ''}${years != null ? `, ${years} years` : ''})`,
    `reach ${lines.reach}/15 (${owner ? `owner ${owner.name}` : people.length ? 'named person, no owner' : 'no named person'}, email ${kind || 'none'}${row.verification === 'full' ? ', verified' : ''})`,
    `timing ${lines.timing}/5 (${[drupal10 && 'Drupal 10', healthcare && 'healthcare', publicSector && 'public sector'].filter(Boolean).join(', ') || 'none'})`,
  ].join('; ');
  const ownEmail = (kind === 'personal' || kind === 'webmail') && people.some((person) => emailFitsPerson(row.email, person));
  return {
    // The personal address belongs to someone named on the site, so an email reaches a person, not a guess.
    ownEmail,
    howToReach: howToReach(row, { kind, ownEmail, people }),
    score, promise, lines, breakdown, size, marketing: led, carePrice: price, years, clientsFound, emailKind: kind, owner, people,
    healthcare, publicSector, drupal10, statedLegacy, accessibilityClients,
  };
}

/**
 * The route to the owner, at a glance: "personal email", "role inbox: ask for Laura", "no email: phone 404-555-0101",
 * or "no email: contact form / LinkedIn". A free-mail address counts as personal only when it fits a named person.
 */
export function howToReach(row, { kind = emailKind(row.email, row.name), ownEmail = null, people = parsePeople(row.people) } = {}) {
  const fits = ownEmail ?? people.some((person) => emailFitsPerson(row.email, person));
  if (kind === 'personal' || (kind === 'webmail' && fits)) return 'personal email';
  const first = (people.find((person) => person.rank === 1) || people[0])?.name.replace(/^(dr|mr|mrs|ms)\.?\s+/i, '').split(/\s+/)[0];
  if (kind) return first ? `role inbox: ask for ${first}` : 'role inbox';
  if (text(row.phone)) return `no email: phone ${text(row.phone)}`;
  return 'no email: contact form / LinkedIn';
}

/**
 * The opening line to use, one per agency, in this order: a legacy book, then healthcare clients, then public-sector
 * clients, and otherwise marketing-led (the general "build bench" opener).
 */
export function openerGroup(row, book, scored) {
  const share = book.known ? book.legacy / book.known : 0;
  if (book.legacy >= 3 || (book.known >= 3 && share >= 0.4) || scored.drupal10 || (!book.known && (row.segment === 'Legacy platform' || (row.segment === 'Mixed (WordPress plus legacy)' && scored.statedLegacy)))) return 'legacy';
  if (book.healthcare >= 2 || row.region === 'medicare or medicaid' || (!book.known && scored.healthcare)) return 'healthcare';
  if (book.publicSector >= 1 || row.public_sector_clients === 'yes' || row.segment === 'Gov contractor') return 'public-sector';
  return 'marketing-led';
}

const TIER_ORDER = { A: 0, B: 1, C: 2 };

/** Some way in: a named person, or any published email or phone. */
const reachable = (agency) => Boolean(agency.people?.length || text(agency.row.email) || text(agency.row.phone));

/**
 * Puts the scored agencies in order and gives each a wave. The order is the promise score (the 100-point score less
 * the reach line), so the strongest books come first even when the owner's address still has to be found; reach only
 * breaks ties, then tier, then name. Wave 0 is the top of that order among agencies with some way in.
 */
export function assignWaves(agencies, sizes = SCORING.waves) {
  const eligible = agencies.filter((agency) => !agency.exclusion)
    .sort((a, b) => b.promise - a.promise || b.lines.reach - a.lines.reach || (TIER_ORDER[a.row.tier] ?? 3) - (TIER_ORDER[b.row.tier] ?? 3) || a.row.name.localeCompare(b.row.name));
  const wave0 = eligible.filter(reachable).slice(0, sizes.wave0);
  const taken = new Set(wave0);
  const rest = eligible.filter((agency) => !taken.has(agency));
  wave0.forEach((agency) => { agency.wave = 'wave-0'; });
  rest.forEach((agency, index) => { agency.wave = index < sizes.wave1 ? 'wave-1' : index < sizes.wave1 + sizes.wave2 ? 'wave-2' : 'reserve'; });
  agencies.filter((agency) => agency.exclusion).forEach((agency) => { agency.wave = 'excluded'; });
  const ranked = [...wave0, ...rest];
  ranked.forEach((agency, index) => { agency.rank = index + 1; });
  return ranked;
}

/** The whole run on already-read tables: merge, exclude, score, rank. */
export function scoreAll({ targets, clients = [], overlap = [] }, sizes = SCORING.waves) {
  const counts = { in: targets.length, perRegion: {} };
  for (const row of targets) counts.perRegion[row.region] = (counts.perRegion[row.region] || 0) + 1;
  const { rows, merged } = mergeAgencies(targets);
  counts.merged = merged;
  counts.unique = rows.length;
  // The LIFT network is one firm with many city sites: keep its own domain (or the first site) and drop the rest.
  const lift = rows.filter(isLiftNetwork);
  const keeper = lift.find((row) => /liftcreations|liftmarketing/i.test(row.domain)) || lift[0];
  for (const row of lift) if (row !== keeper) row.liftDuplicate = true;
  counts.liftNetwork = lift.length;

  const overlapDomains = new Set(overlap.map((row) => normalDomain(row.domain)).filter(Boolean));
  const clientsByAgency = new Map();
  for (const client of clients) {
    const key = normalDomain(client.agency_domain);
    if (!key) continue;
    if (!clientsByAgency.has(key)) clientsByAgency.set(key, []);
    clientsByAgency.get(key).push(client);
  }

  const agencies = rows.map((row) => {
    const book = clientBook(clientsByAgency.get(row.domain) || [], overlapDomains);
    const scored = scoreAgency(row, book);
    return { row, book, ...scored, exclusion: exclusionReason(row, book), opener: openerGroup(row, book, scored) };
  });
  const ranked = assignWaves(agencies, sizes);
  counts.excluded = {};
  for (const agency of agencies) if (agency.exclusion) counts.excluded[agency.exclusion] = (counts.excluded[agency.exclusion] || 0) + 1;
  counts.eligible = ranked.length;
  return { agencies: [...ranked, ...agencies.filter((agency) => agency.exclusion).sort((a, b) => b.score - a.score)], counts };
}

/* ───────────── Output ───────────── */

export const SCORED_HEADERS = [
  'rank', 'wave', 'promise', 'score', 'how_to_reach', 'exclusion', 'opener_group', 'name', 'domain', 'url', 'tier', 'state', 'metro', 'regions', 'segment',
  'score_demand', 'score_handover', 'score_sell', 'score_reach', 'score_timing', 'score_breakdown',
  'mapped_clients', 'known_platform_clients', 'legacy_clients', 'healthcare_clients', 'public_sector_clients_count', 'on_504_list', 'builder_clients',
  'size_band', 'size_text', 'marketing', 'care_price', 'years_trading', 'clients_found', 'email_kind', 'owner', 'owner_title', 'people_parsed',
  'email', 'phone', 'people', 'platforms', 'verticals', 'care_plans', 'angle', 'portfolio_url', 'drupal10', 'public_sector_clients',
  'healthcare', 'verification', 'sources', 'address',
];

export function scoredRow(agency) {
  const { row, book } = agency;
  const cells = {
    rank: agency.rank ?? '', wave: agency.wave, promise: agency.promise, score: agency.score, how_to_reach: agency.howToReach, exclusion: agency.exclusion, opener_group: agency.opener,
    name: row.name, domain: row.domain, url: row.url, tier: row.tier, state: row.state, metro: row.metro, regions: row.regions, segment: row.segment,
    score_demand: agency.lines.demand, score_handover: agency.lines.handover, score_sell: agency.lines.sell, score_reach: agency.lines.reach,
    score_timing: agency.lines.timing, score_breakdown: agency.breakdown,
    mapped_clients: book.mapped, known_platform_clients: book.known, legacy_clients: book.legacy, healthcare_clients: book.healthcare,
    public_sector_clients_count: book.publicSector, on_504_list: book.on504, builder_clients: book.builders,
    size_band: agency.size, size_text: row.size, marketing: agency.marketing, care_price: agency.carePrice ?? '', years_trading: agency.years ?? '',
    clients_found: agency.clientsFound, email_kind: agency.emailKind, owner: agency.owner?.name || '', owner_title: agency.owner?.title || '',
    people_parsed: agency.people.map((person) => (person.title ? `${person.name} (${person.title})` : person.name)).join('; '),
    email: row.email, phone: row.phone, people: row.people, platforms: row.platforms, verticals: row.verticals || row.healthcare_focus || '',
    care_plans: row.care_plans, angle: row.angle, portfolio_url: row.portfolio_url, drupal10: agency.drupal10 ? 'yes' : '',
    public_sector_clients: agency.publicSector ? 'yes' : '', healthcare: agency.healthcare ? 'yes' : '', verification: row.verification,
    sources: row.sources, address: row.address || '',
  };
  return SCORED_HEADERS.map((header) => cells[header] ?? '');
}

export function summarise({ agencies, counts }) {
  const eligible = agencies.filter((agency) => !agency.exclusion);
  const buckets = { '0-19': 0, '20-39': 0, '40-49': 0, '50-59': 0, '60-69': 0, '70-79': 0, '80-100': 0 };
  for (const agency of eligible) {
    const s = agency.score;
    const key = s < 20 ? '0-19' : s < 40 ? '20-39' : s < 50 ? '40-49' : s < 60 ? '50-59' : s < 70 ? '60-69' : s < 80 ? '70-79' : '80-100';
    buckets[key] += 1;
  }
  const waves = {};
  for (const wave of ['wave-0', 'wave-1', 'wave-2', 'reserve']) {
    const members = eligible.filter((agency) => agency.wave === wave);
    const by = (fn) => members.reduce((acc, agency) => ({ ...acc, [fn(agency)]: (acc[fn(agency)] || 0) + 1 }), {});
    waves[wave] = {
      size: members.length,
      promiseRange: members.length ? [Math.min(...members.map((agency) => agency.promise)), Math.max(...members.map((agency) => agency.promise))] : [],
      scoreRange: members.length ? [Math.min(...members.map((agency) => agency.score)), Math.max(...members.map((agency) => agency.score))] : [],
      howToReach: by((agency) => agency.howToReach.replace(/: .*/, '')),
      openers: by((agency) => agency.opener),
      tiers: by((agency) => agency.row.tier || '?'),
      personalEmail: members.filter((agency) => agency.emailKind === 'personal').length,
      anyEmail: members.filter((agency) => text(agency.row.email)).length,
      namedOwner: members.filter((agency) => agency.owner).length,
      phone: members.filter((agency) => text(agency.row.phone)).length,
    };
  }
  return { generated: new Date().toISOString(), counts, scoreDistribution: buckets, waves, weights: SCORING };
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
  const dir = option('--dir', process.env.AGENCY_DIR || DEFAULT_AGENCY_DIR);
  const sizes = { wave0: Number(option('--wave0', SCORING.waves.wave0)), wave1: Number(option('--wave1', SCORING.waves.wave1)), wave2: Number(option('--wave2', SCORING.waves.wave2)) };
  const targets = [];
  const clients = [];
  const overlap = [];
  for (const region of readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()) {
    const file = (name) => join(dir, region, name);
    if (existsSync(file('agency-targets.csv'))) targets.push(...readTable(await readFile(file('agency-targets.csv'), 'utf8')).map((row) => ({ ...row, region })));
    if (existsSync(file('agency-clients.csv'))) clients.push(...readTable(await readFile(file('agency-clients.csv'), 'utf8')));
    if (existsSync(file('overlap.csv'))) overlap.push(...readTable(await readFile(file('overlap.csv'), 'utf8')));
  }
  const result = scoreAll({ targets, clients, overlap }, sizes);
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(join(OUT_DIR, 'agencies_scored.csv'), toCsv({ headers: SCORED_HEADERS, rows: result.agencies.map(scoredRow) }));
  const summary = summarise(result);
  summary.counts.clientSites = clients.length;
  summary.counts.overlapRows = overlap.length;
  await writeFile(join(OUT_DIR, 'agencies_summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ counts: summary.counts, scoreDistribution: summary.scoreDistribution, waves: summary.waves }, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) main();
