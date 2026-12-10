#!/usr/bin/env node
/**
 * Zero-budget multi-source website discovery & verification for Wave 1 Medicare agencies.
 *
 * 1. Seeds from existing v1 verified websites in docs/agencies/medicare or medicaid/research/websites*.json
 * 2. Verifies NPPES endpoint_domains hints directly
 * 3. Runs DBA + Legal Name DNS guessing across remaining tier-2027 (and optionally tier-2027-likely) agencies
 * 4. Optionally queries Serper.dev if SERPER_API_KEY is set in env
 *
 * A paid search only runs when SERPER_API_KEY is set AND --max-searches is above 0.
 *
 * Usage:
 *   node --network-family-autoselection-attempt-timeout=2000 scripts/prospecting/discover_websites.mjs [--tier tier-2027] [--limit 3000] [--concurrency 24]
 */

import { promises as dnsPromises } from 'node:dns';
import { existsSync } from 'node:fs';
import { appendFile, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDirectorySite, nameAffinity, overclaimedSites } from './site_match.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA_DIR = join(ROOT, 'data', 'national_504');
const WAVE1_CSV = join(DATA_DIR, 'wave1_medicare_independent.csv');
const CACHE_PATH = join(DATA_DIR, 'websites_cache.json');
const SEARCH_LOG = join(DATA_DIR, 'search_log.jsonl');
// Optional: a folder of earlier websites*.json research files to seed from.
const V1_RESEARCH_DIR = process.env.V1_RESEARCH_DIR || '';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};

const TARGET_TIER = opt('tier', 'tier-2027');
// Comma-separated provider types to work on (e.g. "home-health,hospice"); empty means all types.
const TYPES = new Set(opt('types', '').split(',').map((t) => t.trim()).filter(Boolean));
// Hard stop on paid searches for this run. 0 means no paid searches even if a key is set.
const MAX_SEARCHES = Number(opt('max-searches', '0'));
const volumeOf = (r) => Number(r.hh_episodes || 0) + Number(r.hospice_patients || 0) + Number(r.clinicians || 0) + Number(r.beds || 0);
const tierWanted = (r) => TARGET_TIER === 'all' || TARGET_TIER.split(',').includes(r.size_tier);
let searchesUsed = 0;
let searchStopped = '';
const LIMIT = Number(opt('limit', '0'));
const CONCURRENCY = Number(opt('concurrency', '24'));
const SERPER_KEY = process.env.SERPER_API_KEY || '';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const TIMEOUT_MS = 9000;

const NOT_OWN =
  /(^|\.)(facebook|instagram|linkedin|twitter|x|youtube|yelp|healthgrades|vitals|zocdoc|webmd|npiprofile|npidb|hipaaspace|medicare|cms|caredash|doximity|sharecare|usnews|bbb|mapquest|yellowpages|manta|bizapedia|opencorporates|google|apple|bing|indeed|glassdoor|psychologytoday|wellness|carelistings|caring|agingcare|seniorly|aplaceformom|homehealthcareagencies|medicaid|nursinghomesite|propublica|brevy|dnb|zoominfo|rocketreach|chamberofcommerce)\.(com|org|gov|net|co)$/;

const dns = new dnsPromises.Resolver({ timeout: 3500, tries: 2 });
dns.setServers(['1.1.1.1', '8.8.8.8', '9.9.9.9']);

const DNS_SLOTS = 48;
let dnsBusy = 0;
const dnsWait = [];

const FETCH_SLOTS = 32;
let fetchBusy = 0;
const fetchWait = [];

const addresses = new Map();
async function resolveHost(host) {
  if (!addresses.has(host)) {
    const ip = await dns.resolve4(host).then((a) => a[0], () => dnsPromises.lookup(host, { family: 4 }).then((r) => r.address));
    addresses.set(host, ip);
  }
  return addresses.get(host);
}

let fetchWith = fetch;
try {
  const undici = await import('undici');
  const dispatcher = new undici.Agent({
    connect: {
      lookup: (host, opts, cb) =>
        resolveHost(host).then((ip) => (opts?.all ? cb(null, [{ address: ip, family: 4 }]) : cb(null, ip, 4)), cb),
    },
  });
  fetchWith = (url, init) => undici.fetch(url, { ...init, dispatcher });
} catch {}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const [header, ...body] = rows;
  return body.filter((r) => r.length > 1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

async function atomicSave(path, data) {
  await writeFile(`${path}.tmp`, JSON.stringify(data, null, 1));
  await rename(`${path}.tmp`, path);
}

async function resolves(domain) {
  while (dnsBusy >= DNS_SLOTS) await new Promise((r) => dnsWait.push(r));
  dnsBusy++;
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        const ips = await dns.resolve4(domain);
        if (ips.length) addresses.set(domain, ips[0]);
        return ips.length > 0;
      } catch (err) {
        if (['ENOTFOUND', 'ENODATA', 'ENONAME', 'EBADNAME'].includes(err.code)) return false;
        if (err.code === 'ESERVFAIL' && attempt >= 1) return false;
        if (attempt >= 2) return false;
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      }
    }
  } finally {
    dnsBusy--;
    dnsWait.shift()?.();
  }
}

async function fetchPage(url) {
  while (fetchBusy >= FETCH_SLOTS) await new Promise((r) => fetchWait.push(r));
  fetchBusy++;
  try {
    const res = await fetchWith(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'user-agent': UA, accept: 'text/html' },
    });
    return { ok: res.ok, url: res.url, body: (await res.text()).slice(0, 600_000) };
  } finally {
    fetchBusy--;
    fetchWait.shift()?.();
  }
}

function matches(body, r) {
  if (!body) return '';
  const text = body.replace(/<[^>]+>/g, ' ');
  for (const ph of [r.phone_fmt, r.auth_official_phone]) {
    const digits = String(ph || '').replace(/\D/g, '');
    if (digits.length === 10) {
      const re = new RegExp(`${digits.slice(0, 3)}\\D{0,4}${digits.slice(3, 6)}\\D{0,4}${digits.slice(6)}`);
      if (re.test(body)) return 'phone';
    }
  }
  const num = (r.address.match(/^\d+/) || [])[0];
  if (num && r.zip && text.includes(r.zip) && new RegExp(`\\b${num}\\b`).test(text)) return 'address';
  return '';
}

function contactLink(body, base) {
  const m = body.match(/href=["']([^"'#]*(?:contact|location|about)[^"'#]*)["']/i);
  if (!m) return '';
  try {
    const u = new URL(m[1], base);
    return u.hostname === new URL(base).hostname ? u.href : '';
  } catch {
    return '';
  }
}

async function verifyUrl(url, r) {
  let host;
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
  if (NOT_OWN.test(host) || isDirectorySite(host)) return null;
  const page = await fetchPage(url).catch(() => fetchPage(url.replace('://', '://www.')).catch(() => null));
  if (!page?.ok) return null;
  const finalHost = new URL(page.url).hostname.replace(/^www\./, '');
  if (NOT_OWN.test(finalHost) || isDirectorySite(finalHost)) return null;
  let how = matches(page.body, r);
  if (!how) {
    const cl = contactLink(page.body, page.url);
    if (cl) {
      const p2 = await fetchPage(cl).catch(() => null);
      if (p2?.ok) how = matches(p2.body, r);
    }
  }
  const title = (page.body.match(/<title[^>]*>([^<]*)/i) || [])[1] || '';
  return how ? { url: `https://${finalHost}/`, page: page.url, verified: how, title: title.trim().slice(0, 200) } : null;
}

function buildCandidates(r) {
  const LEGAL = new Set(['llc', 'pllc', 'pc', 'pa', 'inc', 'ltd', 'lp', 'llp', 'corp', 'corporation', 'co', 'company', 'sc', 'psc', 'the', 'dba', 'incorporated', 'group']);
  const GENERIC = new Set(['services', 'service', 'agency', 'care', 'inc', 'llc', 'center', 'centre']);
  const names = [r.business_name, ...(r.dba_names ? r.dba_names.split(';') : []), r.legal_name].filter(Boolean);
  const stems = new Set();

  for (const raw of names) {
    const words = raw
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9 ]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w && !LEGAL.has(w) && w.length > 1);
    if (!words.length) continue;

    const add = (ws, sep = '') => {
      const s = ws.join(sep);
      if (s.length >= 5 && s.length <= 42) stems.add(s);
    };
    add(words);
    add(words, '-');
    add(words.filter((w) => w !== 'and' && w !== 'of'));
    const normalized = words.join(' ').replace(/\bhealth care\b/g, 'healthcare').replace(/\bhome health\b/g, 'homehealth').split(' ');
    add(normalized);
    add(words.filter((w) => !GENERIC.has(w)));
    const city = r.city.toLowerCase().replace(/[^a-z]/g, '');
    if (words.length <= 3 && city) add([...words.filter((w) => w !== 'and'), city]);
  }

  const tlds = r.agency_type === 'hospice' ? ['com', 'org', 'net'] : ['com', 'net', 'org', 'care'];
  const domains = [];
  for (const s of stems) {
    for (const t of tlds) domains.push(`${s}.${t}`);
  }
  return [...new Set(domains)].slice(0, 24);
}

/**
 * Decides which search result, if any, is the organisation's own website.
 *  - Directory and listing sites are refused.
 *  - A site is accepted when its homepage or contact page carries the CMS phone or address and the site looks
 *    like it belongs to this organisation (its name or homepage title matches).
 *  - When the site's own name matches (apexhh.com for Apex Home Health), the page the search returned is trusted
 *    as well, because multi-office providers often list a branch's phone only on its location page.
 *  - A name-matched site among the first two results with no phone or address on it is still recorded, as
 *    "name+city" when the page mentions the organisation's city or zip, otherwise "name". These are weaker
 *    matches: "name" always needs a person to look before anyone is emailed.
 * Returns { hit, seen } where seen lists every result and why it was kept or refused.
 */
async function judgeResults(links, r) {
  const names = [r.business_name, r.legal_name, ...(r.dba_names ? r.dba_names.split(';') : [])].filter(Boolean);
  const tried = new Set();
  const seen = [];
  let rank = 0;
  for (const raw of links) {
    let link;
    try {
      link = new URL(raw);
    } catch {
      continue;
    }
    const root = `${link.origin}/`;
    if (tried.has(root)) continue;
    tried.add(root);
    rank += 1;
    if (isDirectorySite(link.hostname) || NOT_OWN.test(link.hostname.replace(/^www\./, ''))) {
      seen.push({ link: raw, why: 'directory' });
      continue;
    }
    const ownName = nameAffinity({ host: link.hostname, names });
    let v = await verifyUrl(root, r).catch(() => null);
    if (!v && ownName && raw !== root) v = await verifyUrl(raw, r).catch(() => null);
    if (v && (ownName || nameAffinity({ host: new URL(v.url).hostname, title: v.title, names }))) {
      seen.push({ link: raw, why: 'accepted' });
      return { hit: { url: v.url, page: v.page, verified: v.verified, method: 'serper' }, seen };
    }
    if (!v && ownName && rank <= 2) {
      const page = await fetchPage(raw).catch(() => null);
      const text = page?.ok ? page.body.replace(/<[^>]+>/g, ' ').toLowerCase() : '';
      const local = text && ((r.city && text.includes(r.city.toLowerCase())) || (r.zip && text.includes(r.zip)));
      const verified = local ? 'name+city' : 'name';
      seen.push({ link: raw, why: `accepted (${verified})` });
      return { hit: { url: `https://${link.hostname.replace(/^www\./, '')}/`, page: raw, verified, method: 'serper' }, seen };
    }
    seen.push({ link: raw, why: v ? 'name does not match' : 'no phone or address match' });
  }
  return { hit: null, seen };
}

// Paid searches go out one at a time, at most SEARCHES_PER_SECOND, and all wait while the service asks us to slow down.
const SEARCHES_PER_SECOND = Number(opt('searches-per-second', '4'));
let searchChain = Promise.resolve();
let searchPauseUntil = 0;
function searchSlot() {
  const turn = searchChain.then(async () => {
    const wait = Math.max(searchPauseUntil - Date.now(), 0);
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    await new Promise((resolve) => setTimeout(resolve, 1000 / SEARCHES_PER_SECOND));
  });
  searchChain = turn.catch(() => {});
  return turn;
}

/**
 * One paid web search for an account, then the same phone-or-address check as every other method.
 * Returns { searched: true, hit } when the search ran, or { searched: false } when it did not
 * (no key, the run's cap is reached, or the service refused), so the account is tried again another day.
 */
async function serperLookup(r) {
  if (!SERPER_KEY || searchStopped) return { searched: false };
  if (searchesUsed >= MAX_SEARCHES) {
    searchStopped = `reached --max-searches ${MAX_SEARCHES}`;
    return { searched: false };
  }
  searchesUsed += 1;
  const q = `"${r.business_name}" ${r.city} ${r.state}`;
  let res = null;
  // The service allows only a few requests a second: space them out, and wait and retry when it says "too many".
  for (let attempt = 0; attempt < 4 && !searchStopped; attempt++) {
    await searchSlot();
    res = await fetch('https://google.serper.dev/search', {
      method: 'POST',
      headers: { 'X-API-KEY': SERPER_KEY, 'Content-Type': 'application/json' },
      // Ten results cost the same single credit as five, and directories often fill the first five.
      body: JSON.stringify({ q, num: 10 }),
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    if (res?.status !== 429) break;
    searchPauseUntil = Date.now() + 2000 * 2 ** attempt;
  }
  if (!res?.ok) {
    searchesUsed -= 1;
    const detail = res ? (await res.text().catch(() => '')).slice(0, 200) : '';
    // A 400 is usually one query the service will not take (odd characters, too long): skip that account and carry on.
    // Only stop the run when the key is refused, the credits are gone, or it is still rate limited after the retries.
    if (res?.status === 400 && !/credit/i.test(detail)) {
      await appendFile(SEARCH_LOG, `${JSON.stringify({ key: r.ccn, name: r.business_name, q, at: new Date().toISOString(), error: detail || 'bad request', results: [] })}\n`).catch(() => {});
      return { searched: true, hit: null };
    }
    if (res && [400, 401, 402, 403, 429].includes(res.status)) searchStopped = `search service answered ${res.status}${detail ? `: ${detail}` : ''}`;
    return { searched: false };
  }
  const data = await res.json();
  const links = (data.organic || []).map((item) => item.link);
  const { hit, seen } = await judgeResults(links, r);
  // Every search is logged with what it returned and why each result was kept or refused, so the rules can be
  // reviewed and re-applied later (--reprocess-log) without paying for the same search twice.
  await appendFile(SEARCH_LOG, `${JSON.stringify({ key: r.ccn, name: r.business_name, q, at: new Date().toISOString(), results: seen })}\n`).catch(() => {});
  if (hit) return { searched: true, hit };
  return { searched: true, hit: null };
}

async function pool(items, n, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: n }, async () => {
    while (queue.length) await fn(queue.shift());
  }));
}

async function main() {
  const rows = parseCsv(await readFile(WAVE1_CSV, 'utf8'));
  const WAVE2_CSV = join(DATA_DIR, 'wave2_practices_independent.csv');
  if (existsSync(WAVE2_CSV)) rows.push(...parseCsv(await readFile(WAVE2_CSV, 'utf8')));
  const cache = existsSync(CACHE_PATH) ? JSON.parse(await readFile(CACHE_PATH, 'utf8')) : {};

  // 1. Seed from v1 websites*.json
  let seeded = 0;
  if (!V1_RESEARCH_DIR || !existsSync(V1_RESEARCH_DIR)) {
    console.warn('V1_RESEARCH_DIR is not set or missing: skipping the seed from earlier research.');
  } else {
    const files = (await readdir(V1_RESEARCH_DIR)).filter((f) => /^websites.*\.json$/.test(f)).sort();
    for (const f of files) {
      const data = JSON.parse(await readFile(join(V1_RESEARCH_DIR, f), 'utf8'));
      for (const [k, v] of Object.entries(data)) {
        if (!v?.url || !k.startsWith('ccn-')) continue;
        const ccn = k.slice(4);
        if (!cache[ccn]?.url) {
          cache[ccn] = { url: v.url, verified: v.verified || 'v1', method: v.method || 'v1_seed' };
          seeded++;
        }
      }
    }
  }
  console.log(`Loaded ${rows.length} Wave 1 rows. Seeded ${seeded} new URLs from v1 (${Object.values(cache).filter((x) => x.url).length} cached with URL).`);

  // 2. Verify NPPES endpoint_domains hints first
  const epTodo = rows.filter((r) => r.endpoint_domains && !cache[r.ccn]?.url && !cache[r.ccn]?.ep_checked);
  let epHits = 0;
  await pool(epTodo, CONCURRENCY, async (r) => {
    const doms = r.endpoint_domains.split(';').map((s) => s.trim()).filter(Boolean);
    for (const d of doms) {
      const v = await verifyUrl(`https://${d}/`, r).catch(() => null);
      if (v) {
        cache[r.ccn] = { url: v.url, page: v.page, verified: v.verified, method: 'nppes_endpoint' };
        epHits++;
        return;
      }
    }
    cache[r.ccn] = { ...cache[r.ccn], ep_checked: true };
  });
  console.log(`Checked ${epTodo.length} endpoint_domains hints -> ${epHits} verified.`);
  await atomicSave(CACHE_PATH, cache);

  // Optional: re-apply the current rules to searches already paid for, for accounts that still have no website.
  if (args.includes('--reprocess-log')) {
    const byKey = new Map(rows.map((r) => [r.ccn, r]));
    const lines = existsSync(SEARCH_LOG) ? (await readFile(SEARCH_LOG, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    const latest = new Map(lines.map((e) => [e.key, e]));
    const pending = [...latest.values()].filter((e) => byKey.has(e.key) && !cache[e.key]?.url);
    let recovered = 0;
    const kinds = {};
    await pool(pending, CONCURRENCY, async (e) => {
      const { hit } = await judgeResults(e.results.map((x) => x.link), byKey.get(e.key));
      if (!hit) return;
      cache[e.key] = { ...cache[e.key], ...hit };
      recovered++;
      kinds[hit.verified] = (kinds[hit.verified] || 0) + 1;
    });
    await atomicSave(CACHE_PATH, cache);
    console.log(`Re-applied the rules to ${pending.length} logged searches with no website yet: ${recovered} now matched ${JSON.stringify(kinds)}. No credits used.`);
    return;
  }

  // 3. Pick the accounts still without a website: free domain guessing first, then a paid search if allowed.
  // An account already guessed is not guessed again, but is still searched if it has never been searched.
  const canSearch = Boolean(SERPER_KEY) && MAX_SEARCHES > 0;
  let todo = rows.filter((r) => {
    const c = cache[r.ccn];
    if (c?.url || !tierWanted(r) || (TYPES.size && !TYPES.has(r.agency_type))) return false;
    return !c?.guessed || (canSearch && !c?.searched);
  });
  todo.sort((a, b) => volumeOf(b) - volumeOf(a));
  if (LIMIT > 0) todo = todo.slice(0, LIMIT);

  console.log(`Looking for websites for ${todo.length} accounts (tier=${TARGET_TIER}, types=${[...TYPES].join(',') || 'all'}, paid searches allowed=${canSearch ? MAX_SEARCHES : 0}, concurrency=${CONCURRENCY})...`);
  const today = new Date().toISOString().slice(0, 10);
  let done = 0;
  let hits = 0;
  let searchHits = 0;
  await pool(todo, CONCURRENCY, async (r) => {
    const entry = { ...cache[r.ccn] };
    let hit = null;
    if (!entry.guessed) {
      const cands = buildCandidates(r);
      const live = [];
      await pool(cands, 6, async (d) => {
        if (await resolves(d)) live.push(d);
      });
      for (const d of cands.filter((c) => live.includes(c)).slice(0, 5)) {
        hit = await verifyUrl(`https://${d}/`, r).catch(() => null);
        if (hit) {
          hit = { url: hit.url, page: hit.page, verified: hit.verified, method: 'dba_guess' };
          break;
        }
      }
      entry.guessed = today;
    }
    if (!hit && canSearch && !entry.searched) {
      const result = await serperLookup(r);
      if (result.searched) {
        entry.searched = today;
        hit = result.hit;
        if (hit) searchHits++;
      }
    }
    cache[r.ccn] = { ...entry, ...(hit || {}) };
    if (hit) hits++;
    if (++done % 100 === 0) {
      console.log(`  progress: ${done}/${todo.length} (${hits} new verified, ${searchesUsed} paid searches)`);
      await atomicSave(CACHE_PATH, cache);
    }
  });
  await atomicSave(CACHE_PATH, cache);
  // Safety net: a site that search matched to several differently named accounts is a directory or a head office.
  // Several branches of one organisation sharing its site (the same name on each) is normal and is left alone.
  const byKey = new Map(rows.map((row) => [row.ccn, row]));
  const claims = Object.entries(cache).filter(([, c]) => c?.method === 'serper' && c.url).map(([key, c]) => ({ url: c.url, name: byKey.get(key)?.business_name || key }));
  const overclaimed = overclaimedSites(claims);
  let withdrawn = 0;
  for (const c of Object.values(cache)) {
    if (c?.method === 'serper' && overclaimed.has(c.url)) {
      for (const field of ['url', 'page', 'verified', 'method']) delete c[field];
      withdrawn++;
    }
  }
  if (withdrawn) {
    console.log(`Withdrew ${withdrawn} search matches on sites shared by more than 3 differently named accounts: ${[...overclaimed].join(', ')}`);
    await atomicSave(CACHE_PATH, cache);
  }
  if (searchStopped) console.log(`Paid searching stopped early: ${searchStopped}.`);
  console.log(`Paid searches used: ${searchesUsed}. Websites found by search: ${searchHits} (${searchesUsed ? Math.round((100 * searchHits) / searchesUsed) : 0}%).`);

  const totalWithUrl = rows.filter((r) => cache[r.ccn]?.url).length;
  console.log(`Done. Newly verified: ${hits}/${done}. Total Wave 1 with verified URL: ${totalWithUrl}/${rows.length}`);
}

main();
