#!/usr/bin/env node
/**
 * Re-checks the "global agency" lists against the agencies' own websites, so a legacy platform is only claimed when
 * there is something to point at.
 *
 * For each agency it fetches the homepage plus up to five pages found in the site's own links (services, about or
 * team, work or portfolio, technologies or platforms, industries), honouring robots.txt, one request at a time per
 * site with a pause between them. It keeps the visible text of each page (gzipped, one file per site) so the rules in
 * clean_global_agencies.mjs can be re-run without fetching again. It also fetches the homepage of each client site
 * the earlier crawl linked to the agency and reads which platform and version it runs.
 *
 *   node scripts/prospecting/agency_evidence.mjs [--concurrency 10] [--only ready|phone|clients] [--limit 50] [--refresh]
 *
 * Free: plain HTTP requests to public agency and client sites, no paid APIs. Resumable: sites already in the cache
 * are skipped unless --refresh is given. Reads data/agency_global/ (never writes there except the cleaned/ folder).
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// The lists live in the main checkout's data/ folder (git-ignored), which a worktree does not have.
export const DEFAULT_GLOBAL_DIR = '/home/puja/Documents/Cursor/nexus_crm/data/agency_global';
export const GLOBAL_DIR = process.env.AGENCY_GLOBAL_DIR || (existsSync(join(ROOT, 'data', 'agency_global')) ? join(ROOT, 'data', 'agency_global') : DEFAULT_GLOBAL_DIR);
export const CLEAN_DIR = join(GLOBAL_DIR, 'cleaned');
export const CACHE_DIR = join(CLEAN_DIR, 'cache');
const PAGES_DIR = join(CACHE_DIR, 'pages');

export const CRAWL = {
  pagesPerSite: 6, // the homepage plus five linked pages
  timeoutMs: 12000,
  maxBytes: 1_500_000,
  pauseMs: 600, // between two requests to the same site
  userAgent: 'Mozilla/5.0 (compatible; NexusAgencyCheck/1.0; one-off check of public agency pages)',
};

/* ───────────── Which older platforms we look for ───────────── */

/** How each legacy platform is written in a sentence. PHP is matched in capitals only, so "contact.php" does not count. */
export const PLATFORM_TERMS = {
  Drupal: /\bdrupal\b/i,
  Joomla: /\bjoomla\b/i,
  'PHP (custom)': /\bPHP\b/,
  'ASP.NET': /\bASP\.NET\b|\bclassic ASP\b/i,
  ColdFusion: /\bcold\s?fusion\b/i,
  Magento: /\bmagento\b/i,
  ExpressionEngine: /\bexpression\s?engine\b/i,
  'Concrete CMS': /\bconcrete\s?(cms|5)\b/i,
  TYPO3: /\btypo3\b/i,
  SilverStripe: /\bsilver\s?stripe\b/i,
  DotNetNuke: /\bdotnetnuke\b/i,
};

/**
 * When a client site counts as "genuinely older". Only what the page itself says is used: the generator tag, the
 * markers each version leaves in the HTML, and the server headers. No version found means not counted.
 *   Drupal 9 or lower (Drupal 7 shows itself through Drupal.settings); Drupal 10 is recorded apart as a timing signal.
 *   Joomla 3 or lower (/media/jui/ or a 1.x/2.x/3.x generator).
 *   WordPress below 6.0, read from the generator tag only (asset ?ver= numbers are plugin or jQuery versions).
 *   ASP.NET Web Forms (__VIEWSTATE on the page), classic ASP (.asp links), or an ASP.NET 2.0 header.
 *   ColdFusion (.cfm links or CFID/CFTOKEN cookies).
 *   PHP below 8.1 in the X-Powered-By header.
 *   Magento 1 (/skin/frontend/ or Mage.Cookies), concrete5 (the name before version 9), DotNetNuke.
 *   TYPO3 11 or lower, SilverStripe 3 or lower, when the generator gives the version.
 */
export const OLDER = { drupalAtOrBelow: 9, joomlaAtOrBelow: 3, wordpressBelow: 6, phpBelow: 8.1, typo3AtOrBelow: 11, silverstripeAtOrBelow: 3 };

const decode = (value) => String(value ?? '')
  .replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#0?39;|&apos;|&rsquo;|&#8217;/gi, "'")
  .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&ndash;|&mdash;|&#821[12];/gi, '-').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));

/** The words a visitor reads on the page, plus image alt text (technology logos are often images). */
export function pageText(html) {
  const source = String(html ?? '');
  const alts = [...source.matchAll(/<img\b[^>]*?\balt\s*=\s*["']([^"']{2,80})["']/gi)].map((match) => match[1]);
  const body = source.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|td|tr|section|article|header|footer|nav|a|span)>/gi, ' . ').replace(/<[^>]+>/g, ' ');
  return decode(`${body} . ${alts.join(' . ')}`).replace(/(\s*\.\s*){2,}/g, ' . ').replace(/\s+/g, ' ').trim();
}

export function pageTitle(html) {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html ?? ''));
  return match ? decode(match[1]).replace(/\s+/g, ' ').trim().slice(0, 160) : '';
}

/** Each legacy platform named in the text, with a short quote around the first mention. */
export function platformMentions(textValue) {
  const found = {};
  for (const [platform, pattern] of Object.entries(PLATFORM_TERMS)) {
    const match = pattern.exec(textValue);
    if (match) found[platform] = textValue.slice(Math.max(0, match.index - 70), match.index + match[0].length + 70).trim();
  }
  return found;
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
};

// Which linked pages are worth reading, best first. The about or team page is wanted for the people check.
const PAGE_KINDS = [
  ['technologies', /technolog|platform|our-stack|tech-stack|\bcms\b|drupal|joomla|coldfusion|magento|\bphp\b|asp-?net|expertise|capabilit/i],
  ['services', /servic|what-we-do|solutions|web-?design|web-?develop|development|websites?\b/i],
  ['work', /\bwork\b|portfolio|case-?stud|projects?\b|clients?\b|our-work/i],
  ['about', /about|team|who-we-are|people|leadership|our-story|meet/i],
  ['industries', /industr|sectors?|health|medical|government|public-sector|nonprofit/i],
];

/** Up to `limit` links on the same site, one per kind first, then the next best of any kind. */
export function chooseLinks(html, baseUrl, limit = CRAWL.pagesPerSite - 1) {
  const baseHost = hostOf(baseUrl);
  const candidates = [];
  const seen = new Set([new URL(baseUrl).pathname.replace(/\/$/, '') || '/']);
  for (const match of String(html ?? '').matchAll(/<a\b[^>]*?\bhref\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]{0,300}?)<\/a>/gi)) {
    let url;
    try {
      url = new URL(decode(match[1]), baseUrl);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url.protocol) || hostOf(url.href) !== baseHost) continue;
    if (/\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?|xlsx?|mp4|mp3)$/i.test(url.pathname)) continue;
    const path = url.pathname.replace(/\/$/, '') || '/';
    if (seen.has(path) || path.split('/').length > 4) continue;
    seen.add(path);
    const label = `${path} ${decode(match[2].replace(/<[^>]+>/g, ' '))}`.toLowerCase();
    if (/blog|news|careers?|jobs|privacy|terms|cookie|login|cart|checkout|wp-admin|feed|tag\/|category\//.test(path.toLowerCase())) continue;
    const kind = PAGE_KINDS.findIndex(([, pattern]) => pattern.test(label));
    if (kind >= 0) candidates.push({ url: `${url.origin}${url.pathname}`, kind: PAGE_KINDS[kind][0], rank: kind, depth: path.split('/').length });
  }
  candidates.sort((a, b) => a.rank - b.rank || a.depth - b.depth);
  const picked = [];
  for (const [kind] of PAGE_KINDS) {
    const first = candidates.find((candidate) => candidate.kind === kind && !picked.includes(candidate));
    if (first && picked.length < limit) picked.push(first);
  }
  for (const candidate of candidates) if (picked.length < limit && !picked.includes(candidate)) picked.push(candidate);
  return picked;
}

/** The Disallow rules that apply to us (the "*" group), from a robots.txt body. */
export function robotsRules(body) {
  const rules = [];
  let applies = false;
  let lastWasAgent = false;
  for (const raw of String(body ?? '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const [field, ...rest] = line.split(':');
    const value = rest.join(':').trim();
    if (/^user-agent$/i.test(field)) {
      if (!lastWasAgent) applies = false;
      if (value === '*' || /nexusagencycheck/i.test(value)) applies = true;
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (applies && /^disallow$/i.test(field) && value) rules.push(value);
  }
  return rules;
}

/** A Disallow rule as robots.txt means it: a path prefix, where * stands for anything and a final $ ends the path. */
const robotsPattern = (rule) => new RegExp(`^${rule.replace(/\$$/, '').split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}${rule.endsWith('$') ? '$' : ''}`);
export const robotsAllows = (rules, path) => !rules.some((rule) => robotsPattern(rule).test(path));

/* ───────────── Reading a site's platform and version ───────────── */

const generatorOf = (html) => {
  const tag = /<meta\b[^>]*\bname\s*=\s*["']generator["'][^>]*>/i.exec(html) || /<meta\b[^>]*\bcontent\s*=\s*["'][^"']*["'][^>]*\bname\s*=\s*["']generator["'][^>]*>/i.exec(html);
  if (!tag) return '';
  const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag[0]);
  return content ? decode(content[1]).trim() : '';
};

/**
 * The platform and version a homepage shows, and whether that counts as older under OLDER. `how` says what it was
 * read from, so a reviewer can check it.
 */
export function fingerprint(html, headers = {}) {
  const page = String(html ?? '');
  const header = (name) => String(headers[name.toLowerCase()] ?? headers[name] ?? '');
  const generator = generatorOf(page);
  const powered = header('x-powered-by');
  const cookies = header('set-cookie');
  const result = (platform, version, how, older, extra = {}) => ({ platform, version: version ? String(version) : '', how, older, generator, ...extra });

  let match = /^WordPress\s+(\d+)\.(\d+)/i.exec(generator);
  if (match) return result('WordPress', `${match[1]}.${match[2]}`, 'generator tag', Number(match[1]) < OLDER.wordpressBelow);
  match = /^Drupal\s+(\d+)/i.exec(generator);
  if (match) return result('Drupal', match[1], 'generator tag', Number(match[1]) <= OLDER.drupalAtOrBelow, { drupal10: match[1] === '10' });
  if (/jQuery\.extend\(\s*Drupal\.settings|Drupal\.settings\s*=|"basePath":"\\\/"[^]*?"ajaxPageState"/.test(page)) return result('Drupal', '7', 'Drupal 7 settings script', true);
  match = /^Joomla!?\s*(\d+)\.\d/i.exec(generator);
  if (match) return result('Joomla', match[1], 'generator tag', Number(match[1]) <= OLDER.joomlaAtOrBelow);
  if (/\/media\/jui\/(js|css)\//i.test(page)) return result('Joomla', '3', '/media/jui/ files (Joomla 3)', true);
  if (/\/media\/system\/js\/mootools/i.test(page)) return result('Joomla', '2.5 or older', 'MooTools files (Joomla 1.5 to 2.5)', true);
  if (/^Joomla/i.test(generator) || /joomla-script-options/i.test(page)) return result('Joomla', '', 'generator tag or Joomla 4+ script', false);
  if (/\/skin\/frontend\/|Mage\.Cookies/.test(page)) return result('Magento', '1', 'Magento 1 skin files', true);
  if (/^concrete5/i.test(generator)) return result('Concrete CMS', (/(\d+(\.\d+)?)/.exec(generator) || [])[1] || '8 or older', 'generator tag (concrete5)', true);
  if (/dotnetnuke/i.test(generator)) return result('DotNetNuke', '', 'generator tag', true);
  match = /^TYPO3\s+(\d+)/i.exec(generator);
  if (match) return result('TYPO3', match[1], 'generator tag', Number(match[1]) <= OLDER.typo3AtOrBelow);
  match = /^SilverStripe\s*-?\s*(\d+)?/i.exec(generator);
  if (match) return result('SilverStripe', match[1] || '', 'generator tag', match[1] ? Number(match[1]) <= OLDER.silverstripeAtOrBelow : false);
  if (/\bname\s*=\s*["']__VIEWSTATE["']/i.test(page)) return result('ASP.NET', 'Web Forms', '__VIEWSTATE field (ASP.NET Web Forms)', true);
  if (/x-aspnet-version/i.test(JSON.stringify(headers)) && /^[12]\./.test(header('x-aspnet-version'))) return result('ASP.NET', header('x-aspnet-version'), 'X-AspNet-Version header', true);
  if (/\bhref\s*=\s*["'](?!(?:https?:)?\/\/)[^"':]*\.cfm\b/i.test(page) || /\bCFID=|\bCFTOKEN=/i.test(cookies)) return result('ColdFusion', '', '.cfm links or ColdFusion cookies', true);
  if (/\bhref\s*=\s*["'](?!(?:https?:)?\/\/)[^"':]*\.asp(\?[^"']*)?["']/i.test(page)) return result('ASP.NET', 'classic ASP', '.asp links (classic ASP)', true);
  match = /PHP\/(\d+)\.(\d+)/i.exec(powered);
  if (match) return result('PHP (custom)', `${match[1]}.${match[2]}`, 'X-Powered-By header', Number(`${match[1]}.${match[2]}`) < OLDER.phpBelow);
  if (/^WordPress/i.test(generator) || /\/wp-content\//i.test(page)) return result('WordPress', '', 'wp-content files (version not shown)', false);
  if (/^Drupal/i.test(generator) || /data-drupal-|drupal-settings-json/i.test(page)) return result('Drupal', '', 'Drupal 8+ markup (version not shown)', false);
  if (generator) return result(generator.split(/[\s,;]/)[0], '', 'generator tag', false);
  return result('', '', '', false);
}

/* ───────────── Fetching ───────────── */

async function fetchPage(url) {
  const first = await fetchOnce(url);
  // A dropped connection is often a one-off; try once more after a pause.
  if (!first.status && /SOCKET|ECONNRESET|timeout/i.test(first.error || '')) {
    await pause(2000);
    return fetchOnce(url);
  }
  return first;
}

async function fetchOnce(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CRAWL.timeoutMs);
  try {
    const response = await fetch(url, { redirect: 'follow', signal: controller.signal, headers: { 'user-agent': CRAWL.userAgent, accept: 'text/html,*/*;q=0.5' } });
    const type = response.headers.get('content-type') || '';
    const headers = Object.fromEntries(['x-powered-by', 'x-aspnet-version', 'set-cookie', 'x-generator', 'server'].map((name) => [name, response.headers.get(name) || '']));
    let body = '';
    if (/html|text\/plain/i.test(type) || !type) {
      const reader = response.body?.getReader();
      const chunks = [];
      let size = 0;
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.length;
        if (size > CRAWL.maxBytes) {
          await reader.cancel();
          break;
        }
      }
      body = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
    } else await response.body?.cancel();
    return { status: response.status, finalUrl: response.url, headers, body };
  } catch (error) {
    return { status: 0, finalUrl: url, headers: {}, body: '', error: error.name === 'AbortError' ? 'timeout' : String(error.cause?.code || error.message).slice(0, 80) };
  } finally {
    clearTimeout(timer);
  }
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Crawls one agency site. Returns the summary for the cache and the page texts for the per-site file. */
export async function crawlAgency(website, fetcher = fetchPage) {
  const start = /^https?:\/\//i.test(website) ? website : `https://${website}`;
  const origin = new URL(start).origin;
  const robots = await fetcher(`${origin}/robots.txt`);
  const rules = robots.status === 200 && !/<html/i.test(robots.body) ? robotsRules(robots.body) : [];
  if (!robotsAllows(rules, new URL(start).pathname || '/')) return { summary: { status: 'robots-disallowed', pages: [] }, texts: [] };
  await pause(fetcher === fetchPage ? CRAWL.pauseMs : 0);
  const home = await fetcher(start);
  const pages = [{ url: home.finalUrl || start, kind: 'home', status: home.status, error: home.error || '' }];
  const texts = [];
  if (home.status < 200 || home.status >= 400 || !home.body) {
    return { summary: { status: home.status ? `http-${home.status}` : home.error || 'no-response', pages, finalUrl: home.finalUrl }, texts };
  }
  texts.push({ url: home.finalUrl, kind: 'home', title: pageTitle(home.body), text: pageText(home.body) });
  const own = fingerprint(home.body, home.headers);
  for (const link of chooseLinks(home.body, home.finalUrl || start)) {
    if (!robotsAllows(rules, new URL(link.url).pathname)) continue;
    await pause(fetcher === fetchPage ? CRAWL.pauseMs : 0);
    const page = await fetcher(link.url);
    pages.push({ url: page.finalUrl || link.url, kind: link.kind, status: page.status, error: page.error || '' });
    if (page.status >= 200 && page.status < 400 && page.body) texts.push({ url: page.finalUrl || link.url, kind: link.kind, title: pageTitle(page.body), text: pageText(page.body) });
  }
  return { summary: { status: 'ok', pages, finalUrl: home.finalUrl, own }, texts };
}

/** Reads one client homepage and what it runs. */
export async function checkClient(domain, fetcher = fetchPage) {
  let page = await fetcher(`https://${domain}/`);
  if (!page.status) page = await fetcher(`http://${domain}/`);
  if (page.status < 200 || page.status >= 400 || !page.body) return { status: page.status ? `http-${page.status}` : page.error || 'no-response', url: page.finalUrl };
  return { status: 'ok', url: page.finalUrl, title: pageTitle(page.body), ...fingerprint(page.body, page.headers) };
}

/* ───────────── Cache ───────────── */

const pageFile = (domain) => join(PAGES_DIR, `${domain.replace(/[^a-z0-9.-]/gi, '_')}.json.gz`);

export async function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  return JSON.parse(await readFile(file, 'utf8'));
}

async function writeJson(file, value) {
  await writeFile(`${file}.tmp`, JSON.stringify(value));
  await rename(`${file}.tmp`, file);
}

export async function readPages(domain) {
  const file = pageFile(domain);
  if (!existsSync(file)) return [];
  return JSON.parse(gunzipSync(await readFile(file)).toString('utf8'));
}

/* ───────────── Run ───────────── */

/** Domains in the order they should be crawled: the ready list first, then the phone-first list. */
export async function crawlQueue(which = 'ready') {
  const { readTable } = await import('./score_agencies.mjs');
  const domainOf = (url) => String(url || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '');
  const read = async (file) => readTable(await readFile(join(GLOBAL_DIR, file), 'utf8')).map((row) => ({ domain: domainOf(row.Website), website: row.Website }));
  if (which === 'phone') return read('phone_first_research.csv');
  if (which === 'all') return [...await read('ready_to_email.csv'), ...await read('phone_first_research.csv')];
  return read('ready_to_email.csv');
}

// Hosts that the earlier crawl recorded as "client sites" but are tools, networks or platforms, not clients.
export const NOT_CLIENT = /(^|\.)(google|googleapis|gstatic|facebook|instagram|linkedin|twitter|x|youtube|vimeo|tiktok|pinterest|wordpress|wordpress\.org|drupal|joomla|w3|schema|cloudflare|jsdelivr|unpkg|cdnjs|bootstrapcdn|fontawesome|typekit|adobe|apple|microsoft|amazon|amazonaws|shopify|wix|squarespace|godaddy|hubspot|mailchimp|calendly|upwork|clutch|designrush|goodfirms|bbb|yelp|trustpilot|github|gitlab|bitbucket|cookieyes|cdn-cookieyes|onetrust|cookiebot|termly|iubenda|elfsight|recaptcha|gravatar|wp|wpengine|kinsta|siteground|bluehost|godaddysites|webflow|duda|weebly|acquia|pantheon|platform|ironstar|opensource|civicrm|php|mysql|apache|nginx|creativecommons|paypal|stripe|zoom|slack|tawk|intercom|zendesk|typeform|jotform|wufoo|issuu|flickr|behance|dribbble|medium|substack|reddit|whatsapp|t|bit|goo|tinyurl|addtoany|sharethis|hotjar|clarity|bing|yahoo|duckduckgo)\.[a-z.]+$/i;

async function main() {
  const args = process.argv.slice(2);
  const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
  const concurrency = Number(option('--concurrency', 10));
  const only = option('--only', 'ready');
  const limit = Number(option('--limit', 0));
  const refresh = args.includes('--refresh');
  // --retry fetches again the sites that did not load or were wrongly read as shut by robots.txt.
  const retry = args.includes('--retry');
  const stale = (entry) => !entry || refresh || (retry && entry.status !== 'ok' && !/^http-(403|404|410)$/.test(entry.status));
  await mkdir(PAGES_DIR, { recursive: true });

  const sitesFile = join(CACHE_DIR, 'sites.json');
  const clientsFile = join(CACHE_DIR, 'clients.json');
  const sites = await readJson(sitesFile, {});
  const clients = await readJson(clientsFile, {});
  let tasks;
  if (only === 'clients') {
    const scrubbed = JSON.parse(await readFile(join(GLOBAL_DIR, 'agencies_scrubbed.json'), 'utf8'));
    const wanted = new Set((await crawlQueue('all')).map((row) => row.domain));
    const domains = new Set();
    for (const record of scrubbed) {
      if (!wanted.has(record.canonical_domain || record.domain)) continue;
      for (const client of record.client_domains || []) domains.add(client.toLowerCase());
      if (record.sample_legacy_client_url) domains.add(record.sample_legacy_client_url.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, ''));
    }
    tasks = [...domains].filter((domain) => domain && !NOT_CLIENT.test(domain) && stale(clients[domain])).map((domain) => ({ domain, client: true }));
  } else {
    tasks = (await crawlQueue(only)).filter((row) => row.domain && stale(sites[row.domain]));
  }
  if (limit) tasks = tasks.slice(0, limit);
  console.log(`${tasks.length} ${only === 'clients' ? 'client sites' : 'agency sites'} to fetch (concurrency ${concurrency}).`);

  let done = 0;
  let sinceSave = 0;
  const save = async () => {
    await writeJson(sitesFile, sites);
    await writeJson(clientsFile, clients);
  };
  const worker = async () => {
    while (tasks.length) {
      const task = tasks.shift();
      if (task.client) clients[task.domain] = { ...(await checkClient(task.domain)), checked: new Date().toISOString().slice(0, 10) };
      else {
        const { summary, texts } = await crawlAgency(task.website);
        sites[task.domain] = { ...summary, checked: new Date().toISOString().slice(0, 10) };
        if (texts.length) await writeFile(pageFile(task.domain), gzipSync(JSON.stringify(texts)));
      }
      done += 1;
      sinceSave += 1;
      if (sinceSave >= 25) {
        sinceSave = 0;
        await save();
        console.log(`${done} done, ${tasks.length} left`);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  await save();
  console.log(`Finished: ${done} fetched.`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
