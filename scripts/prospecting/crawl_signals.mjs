#!/usr/bin/env node
/**
 * Multi-page crawl for verified Wave 1 agency websites.
 *
 * Crawls `/` plus discovered internal `/contact`, `/about`, `/careers`, `/referrals`,
 * and `/forms` pages to extract:
 *  - Published business email(s) & exact source URL (CAN-SPAM compliant)
 *  - Platform / CMS + legacy signals
 *  - Home Health & Hospice vendor/referral/ATS embeds (Axxess, WellSky, HCHB, etc.)
 *  - Accessibility ranking signals (overlay widgets, PDF intake/referral forms, imgs without alt, unlabelled fields, missing html lang)
 *
 * Results are saved incrementally to data/national_504/crawl_cache.json.
 *
 *   node scripts/prospecting/crawl_signals.mjs [concurrency]
 *   node scripts/prospecting/crawl_signals.mjs --credits [concurrency]
 *
 * `--credits` (opt-in) fetches only each provider site's home page and records the footer credit ("Website by …",
 * "Designed by …") in data/national_504/credits_cache.json, so agencies can be ranked by the at-risk client sites
 * they built. It never reads or writes the crawl cache, and the default run is unchanged.
 */

import { existsSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyEmail, emailCandidates, pickEmail } from './email_rules.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA_DIR = join(ROOT, 'data', 'national_504');
const WEBSITES_CACHE = join(DATA_DIR, 'websites_cache.json');
const CRAWL_CACHE = join(DATA_DIR, 'crawl_cache.json');
const CREDITS_CACHE = join(DATA_DIR, 'credits_cache.json');
// Optional: an earlier cms-cache.json, used only as a fallback email source.
const V1_CMS_CACHE = process.env.V1_CMS_CACHE || '';

const CLI_ARGS = process.argv.slice(2);
const CREDITS_MODE = CLI_ARGS.includes('--credits');
const CONCURRENCY = Number(CLI_ARGS.find((arg) => /^\d+$/.test(arg)) || 20);
const TIMEOUT_MS = 12000;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

const VENDOR_PATTERNS = [
  ['Axxess', /axxess/i],
  ['WellSky', /wellsky|kinnser/i],
  ['HomecareHomebase', /homecarehomebase|hchb/i],
  ['AlayaCare', /alayacare/i],
  ['MatrixCare', /matrixcare/i],
  ['AxisCare', /axiscare/i],
  ['ClearCare', /clearcare/i],
  ['Brightree', /brightree/i],
  ['Netsmart', /netsmart|myunity/i],
  ['Jotform', /jotform/i],
  ['Formstack', /formstack/i],
  ['Indeed', /indeed\.com/i],
  ['JazzHR', /jazzhr|applytojob/i],
  ['BambooHR', /bamboohr/i],
  ['Calendly', /calendly\.com/i],
];

function domainOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

async function atomicSave(path, data) {
  await writeFile(`${path}.tmp`, JSON.stringify(data, null, 1));
  await rename(`${path}.tmp`, path);
}

async function fetchPage(url) {
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml' },
  });
  const chunks = [];
  let size = 0;
  const reader = res.body?.getReader();
  while (reader && size < 500_000) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  await reader?.cancel().catch(() => {});
  const body = new TextDecoder().decode(Buffer.concat(chunks)).slice(0, 500_000);
  return { res, body };
}

function meta(body, name) {
  const r1 = new RegExp(`<meta[^>]+name=["']${name}["'][^>]*content=["']([^"']+)`, 'i');
  const r2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*name=["']${name}["']`, 'i');
  return (body.match(r1) || body.match(r2) || [])[1] || '';
}

function classifyPlatform(body, headers) {
  const gen = (meta(body, 'generator') || headers.get('x-generator') || '').slice(0, 80);
  const powered = headers.get('x-powered-by') || '';
  if (/wordpress/i.test(gen) || /\/wp-content\/|\/wp-includes\//i.test(body)) return 'WordPress';
  if (/drupal/i.test(gen) || headers.get('x-drupal-cache') || /drupalSettings|Drupal\.settings/i.test(body)) return 'Drupal';
  if (/joomla/i.test(gen) || /\/media\/jui\/|joomla-script-options/i.test(body)) return 'Joomla';
  if (/static\.wixstatic\.com|wix\.com/i.test(body) || /wix/i.test(gen)) return 'Wix';
  if (/squarespace/i.test(gen) || /static1\.squarespace\.com/i.test(body)) return 'Squarespace';
  if (/webflow/i.test(gen) || /data-wf-page/i.test(body)) return 'Webflow';
  if (/img1\.wsimg\.com|godaddy website builder/i.test(body) || /go daddy|starfield/i.test(gen)) return 'GoDaddy Builder';
  if (/weebly/i.test(gen) || /editmysite\.com/i.test(body)) return 'Weebly';
  if (/duda|multiscreensite/i.test(body.slice(0, 200000)) && /cdn-website\.com/i.test(body)) return 'Duda';
  if (/__NEXT_DATA__|\/_next\/static\//.test(body)) return 'Next.js';
  if (/__VIEWSTATE|\.aspx\b/i.test(body) || /asp\.net/i.test(powered)) return 'ASP.NET';
  if (/php/i.test(powered) || /\.php\b/i.test(body)) return 'PHP (custom)';
  return 'unknown';
}

/* ───────────── Footer credits (--credits) ───────────── */

// Builders, CMSs, themes, hosts, tools and template platforms that sites credit in their footers: never an agency.
const NOT_AGENCIES = /\b(wordpress|wp engine|wpengine|wix|squarespace|godaddy|go daddy|weebly|shopify|webflow|duda|joomla|drupal|elementor|divi|elegant themes|genesis|studiopress|astra|generatepress|oceanwp|avada|themeforest|themefusion|bluehost|hostgator|siteground|hostinger|dreamhost|ionos|namecheap|cloudflare|google|blogger|jimdo|strikingly|site123|yola|hubspot|mailchimp|constant contact|vimeo|youtube|facebook|instagram|jquery|bootstrap|netlify|vercel|github|ghost|tumblr|carrd|showit|zyro|webnode|network solutions|prosites|officite|pbhs|nexhealth|solutionreach|doctor multimedia|practice builders)\b/i;
const CREDIT_VERB = "(?:web\\s*site|web|site|website design|web design|design(?:ed)?|develop(?:ed|ment)|built|created|made(?: with love)?|crafted|powered|hosted|maintained|marketing)"
  + "(?:\\s+(?:and|&|\\+)\\s+(?:design(?:ed)?|develop(?:ed|ment)|hosted|maintained|marketing|built))?";
const CREDIT = new RegExp(`\\b${CREDIT_VERB}\\s+by\\s*:?\\s*(?:\\[\\[A:([^|\\]]*)\\|([^\\]]*)\\]\\]|([A-Z0-9][\\w&.'’-]*(?:\\s+(?:[A-Z0-9&][\\w&.'’-]*|of|and|the)){0,5}))`, 'gi');

const decodeEntities = (value) => String(value ?? '').replace(/&amp;/gi, '&').replace(/&nbsp;|&#160;/gi, ' ')
  .replace(/&#8217;|&rsquo;|&#0?39;/gi, "'").replace(/&quot;/gi, '"').replace(/&copy;|&#169;/gi, '©');

/** The part of a page a credit lives in: every <footer>, else anything marked footer, copyright or credit, else the last fifth. */
export function footerHtml(html) {
  const page = String(html ?? '');
  const footers = [...page.matchAll(/<footer\b[\s\S]*?<\/footer>/gi)];
  if (footers.length) return footers.map((match) => match[0]).join('\n');
  const marked = /<(div|section|p|span)\b[^>]*(id|class)=["'][^"']*(footer|copyright|credit|colophon|site-info)[^"']*["'][\s\S]*$/i.exec(page);
  if (marked) return marked[0];
  return page.slice(Math.floor(page.length * 0.8));
}

const hostOf = (link) => {
  try {
    return /^https?:/i.test(link) ? new URL(link).hostname.toLowerCase().replace(/^www\./, '') : '';
  } catch {
    return '';
  }
};

/**
 * The agency a site credits in its footer ("Website by Acme Digital", "Designed & developed by <a href=…>Acme</a>"),
 * as `{ agency, link, phrase }`, or null. Platforms and hosts ("Powered by WordPress") and the site itself are ignored.
 */
export function footerCredit(html, siteDomain = '') {
  const own = String(siteDomain).toLowerCase().replace(/^www\./, '');
  const flat = decodeEntities(footerHtml(html)
    .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<a\b[^>]*?href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => ` [[A:${href.replace(/[|\]]/g, '')}|${inner.replace(/<[^>]+>/g, ' ').replace(/[|\]]/g, '').replace(/\s+/g, ' ').trim()}]] `)
    .replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
  for (const match of flat.matchAll(CREDIT)) {
    const link = (match[1] || '').trim();
    const agency = (match[2] || match[3] || '').replace(/[\s.,;:!|©-]+$/, '').replace(/^[\s.,;:]+/, '').trim();
    if (!agency || agency.length < 2 || agency.length > 80) continue;
    const host = hostOf(link);
    if (NOT_AGENCIES.test(agency) || NOT_AGENCIES.test(host)) continue;
    if (own && host && (host === own || host.endsWith(`.${own}`))) continue;
    if (/^(the|our|us|a|an|me|you|this|clicking|using|continuing)$/i.test(agency)) continue;
    return { agency, link: host ? link : '', phrase: match[0].replace(/\[\[A:[^|]*\|([^\]]*)\]\]/g, '$1').trim().slice(0, 160) };
  }
  return null;
}

async function creditFor(domain, url) {
  const { res, body } = await fetchPage(url);
  const checked = new Date().toISOString().slice(0, 10);
  if (!res.ok) return { status: 'error', http: res.status, checked };
  return { status: 'ok', final_url: res.url, credit: footerCredit(body, domain), checked };
}

/** --credits: the home page of every verified provider site, its footer credit only, in its own cache file. */
async function creditsMain() {
  const webCache = JSON.parse(await readFile(WEBSITES_CACHE, 'utf8'));
  const cache = existsSync(CREDITS_CACHE) ? JSON.parse(await readFile(CREDITS_CACHE, 'utf8')) : {};
  const domainMap = new Map();
  for (const v of Object.values(webCache)) {
    if (!v?.url) continue;
    const d = domainOf(v.url);
    if (d && !domainMap.has(d)) domainMap.set(d, v.url);
  }
  const todo = [...domainMap.entries()].filter(([d]) => !cache[d] || cache[d].status === 'error');
  console.log(`Unique verified domains: ${domainMap.size}. Home pages to check for a footer credit: ${todo.length} (concurrency=${CONCURRENCY})`);
  let done = 0;
  const queue = [...todo];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length) {
      const [domain, url] = queue.shift();
      cache[domain] = await creditFor(domain, url).catch(() => ({ status: 'error', checked: new Date().toISOString().slice(0, 10) }));
      if (++done % 100 === 0) {
        console.log(`  checked ${done}/${todo.length}`);
        await atomicSave(CREDITS_CACHE, cache);
      }
    }
  }));
  await atomicSave(CREDITS_CACHE, cache);
  const credited = Object.values(cache).filter((entry) => entry?.credit).length;
  console.log(`Done. Checked ${done} home pages. Sites with a footer credit: ${credited}/${Object.keys(cache).length}. Saved to ${CREDITS_CACHE}`);
}

function extractEmails(body, domain) {
  return pickEmail(emailCandidates(body), domain);
}

function findInternalLinks(body, baseUrl) {
  const targets = new Map();
  const originHost = new URL(baseUrl).hostname.replace(/^www\./, '');
  for (const m of body.matchAll(/href=["']([^"'#]+)["']/gi)) {
    const href = m[1].trim();
    if (!href || /^(mailto:|tel:|javascript:)/i.test(href)) continue;
    if (!/(contact|about|team|staff|leadership|referral|refer|intake|form|patient|career|job|apply)/i.test(href)) continue;
    try {
      const u = new URL(href, baseUrl);
      if (u.hostname.replace(/^www\./, '') !== originHost) continue;
      if (/\.pdf$/i.test(u.pathname)) continue;
      const key = u.pathname.toLowerCase();
      if (!targets.has(key) && targets.size < 5) targets.set(key, u.href);
    } catch {}
  }
  return [...targets.values()];
}

function analyzeBody(body, domain) {
  const imgs = [...body.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  const imgsNoAlt = imgs.filter((t) => !/\balt\s*=/i.test(t)).length;
  const fields = [...body.matchAll(/<(input|select|textarea)\b[^>]*>/gi)]
    .map((m) => m[0])
    .filter((t) => !/type\s*=\s*["']?(hidden|submit|button|image|reset)/i.test(t));
  const labelled = (t) =>
    /aria-label(ledby)?\s*=/i.test(t) ||
    (/\bid\s*=\s*["']([^"']+)/i.test(t) &&
      new RegExp(`for\\s*=\\s*["']${t.match(/\bid\s*=\s*["']([^"']+)/i)[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`, 'i').test(body));
  const fieldsUnlabelled = fields.filter((t) => !labelled(t)).length;
  const pdfLinks = [...body.matchAll(/href=["']([^"']+\.pdf(?:\?[^"']*)?)["']/gi)].map((m) => m[1]);
  const pdfForms = pdfLinks.filter((u) => /form|intake|registration|patient|referral|admission|consent|packet|application|employment/i.test(u)).length;
  const vendors = VENDOR_PATTERNS.filter(([, re]) => re.test(body)).map(([name]) => name);
  const overlay = /userway|accessibe|acsbapp|audioeye|equalweb|maxaccess|userwaycdn/i.test(body);
  const hasCareers = /(career|job|hiring|apply|caregiver|join our team)/i.test(body.replace(/<[^>]+>/g, ' '));
  const hasReferral = /(referral|refer a patient|physician referral|intake)/i.test(body.replace(/<[^>]+>/g, ' '));
  const email = extractEmails(body, domain);

  return { imgsNoAlt, fieldsUnlabelled, pdfCount: pdfLinks.length, pdfForms, vendors, overlay, hasCareers, hasReferral, email };
}

async function crawlDomain(domain, seedUrl) {
  const checked = new Date().toISOString().slice(0, 10);
  let page = null;
  let https = true;
  for (const candidate of [seedUrl, `https://${domain}/`, `https://www.${domain}/`, `http://${domain}/`]) {
    if (!candidate) continue;
    try {
      page = await fetchPage(candidate);
      https = page.res.url.startsWith('https:');
      break;
    } catch {}
  }
  if (!page) return { status: 'error', checked };

  const { res, body } = page;
  const platform =
    (res.status === 403 || res.status === 503) && /cloudflare|challenge|captcha|attention required/i.test(body.slice(0, 5000))
      ? 'blocked'
      : classifyPlatform(body, res.headers);

  const homeSig = analyzeBody(body, domain);
  let email = homeSig.email;
  let emailSource = email ? res.url : '';
  let pdfForms = homeSig.pdfForms;
  let pdfCount = homeSig.pdfCount;
  const vendorSet = new Set(homeSig.vendors);
  let overlay = homeSig.overlay;
  let hasCareers = homeSig.hasCareers;
  let hasReferral = homeSig.hasReferral;
  let imgsNoAlt = homeSig.imgsNoAlt;
  let fieldsUnlabelled = homeSig.fieldsUnlabelled;

  if (res.ok) {
    const subLinks = findInternalLinks(body, res.url);
    for (const link of subLinks) {
      try {
        const sub = await fetchPage(link);
        if (!sub.res.ok) continue;
        const s = analyzeBody(sub.body, domain);
        if (!email && s.email) {
          email = s.email;
          emailSource = sub.res.url;
        }
        pdfForms += s.pdfForms;
        pdfCount += s.pdfCount;
        for (const v of s.vendors) vendorSet.add(v);
        overlay ||= s.overlay;
        hasCareers ||= s.hasCareers;
        hasReferral ||= s.hasReferral;
        imgsNoAlt += s.imgsNoAlt;
        fieldsUnlabelled += s.fieldsUnlabelled;
      } catch {}
    }
  }

  return {
    status: res.status,
    final_url: res.url,
    https,
    platform,
    no_lang: /<html\b[^>]*\blang\s*=/i.test(body) ? '' : 'yes',
    email,
    email_kind: classifyEmail(email),
    email_source_url: emailSource,
    overlay: overlay ? 'yes' : '',
    pdf_forms: pdfForms,
    pdf_total: pdfCount,
    imgs_no_alt: imgsNoAlt,
    fields_unlabelled: fieldsUnlabelled,
    vendors: [...vendorSet].join('; '),
    has_careers: hasCareers ? 'yes' : '',
    has_referral: hasReferral ? 'yes' : '',
    checked,
  };
}

async function main() {
  const webCache = JSON.parse(await readFile(WEBSITES_CACHE, 'utf8'));
  const crawlCache = existsSync(CRAWL_CACHE) ? JSON.parse(await readFile(CRAWL_CACHE, 'utf8')) : {};

  // Seed missing emails/platforms only as fallback, but we re-crawl verified domains for deep subpages
  const domainMap = new Map();
  for (const v of Object.values(webCache)) {
    if (!v?.url) continue;
    const d = domainOf(v.url);
    if (d && !domainMap.has(d)) domainMap.set(d, v.url);
  }

  // Carry over v1 cms-cache metadata if domain hasn't been deep-crawled yet? We'll deep-crawl all verified domains,
  // and if v1 already found an email, keep it as fallback if deep crawl is blocked.
  const v1Cache = V1_CMS_CACHE && existsSync(V1_CMS_CACHE) ? JSON.parse(await readFile(V1_CMS_CACHE, 'utf8')) : {};
  if (!V1_CMS_CACHE || !existsSync(V1_CMS_CACHE)) console.warn('V1_CMS_CACHE is not set or missing: no fallback emails from earlier research.');

  const todo = [...domainMap.entries()].filter(([d]) => !crawlCache[d] || crawlCache[d].status === 'error');
  console.log(`Unique verified domains: ${domainMap.size}. To deep-crawl: ${todo.length} (concurrency=${CONCURRENCY})`);

  let done = 0;
  const queue = [...todo];
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (queue.length) {
        const [domain, url] = queue.shift();
        const res = await crawlDomain(domain, url).catch(() => ({ status: 'error', checked: new Date().toISOString().slice(0, 10) }));
        if (!res.email && pickEmail([v1Cache[domain]?.email], domain)) {
          res.email = pickEmail([v1Cache[domain].email], domain);
          res.email_kind = classifyEmail(res.email);
          res.email_source_url = v1Cache[domain].contact_page || v1Cache[domain].final_url || url;
        }
        crawlCache[domain] = res;
        if (++done % 100 === 0) {
          console.log(`  crawled ${done}/${todo.length}`);
          await atomicSave(CRAWL_CACHE, crawlCache);
        }
      }
    }),
  );
  await atomicSave(CRAWL_CACHE, crawlCache);
  const withEmail = [...domainMap.keys()].filter((d) => crawlCache[d]?.email).length;
  console.log(`Done. Crawled ${done} domains. Domains with published email: ${withEmail}/${domainMap.size}`);
}

if (import.meta.url === `file://${process.argv[1]}`) (CREDITS_MODE ? creditsMain() : main());
