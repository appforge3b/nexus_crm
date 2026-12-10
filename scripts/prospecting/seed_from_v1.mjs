#!/usr/bin/env node
/**
 * Seeds the website and crawl caches from the earlier desk research (direct-providers.csv, 9 Nov 2026), so that
 * websites already found and checked are not searched for again. Makes no network requests.
 *
 * Only fills gaps: an account or domain already in a cache is left as it is. Emails are copied as found;
 * score_and_export.mjs re-checks every cached email against the current rules before using it.
 * Rows with no CMS id (the Medicaid dental practices) are skipped: they have no key in the master list.
 *
 * Usage: node scripts/prospecting/seed_from_v1.mjs /path/to/direct-providers.csv
 */
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'national_504');
const WEBSITES_CACHE = join(DATA_DIR, 'websites_cache.json');
const CRAWL_CACHE = join(DATA_DIR, 'crawl_cache.json');
const source = process.argv[2] || process.env.V1_PROVIDERS_CSV;

export function parseCsv(text) {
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
  return body.filter((r) => r.length > 1).map((r) => Object.fromEntries(header.map((h, i) => [h.replace(/^﻿/, ''), r[i] ?? ''])));
}

/** The master list keys facilities by bare CCN and clinician groups by "pac-<id>". */
export function accountKey(cmsId) {
  const id = String(cmsId || '').trim();
  if (id.startsWith('ccn-')) return id.slice(4);
  return id.startsWith('pac-') ? id : '';
}

export function websiteEntry(row) {
  const verified = /phone/.test(row.website_check) ? 'phone' : /address/.test(row.website_check) ? 'address' : row.website_check || 'search only';
  return { url: row.website, verified, method: 'v1_research' };
}

const countIn = (signals, pattern) => Number((String(signals).match(pattern) || [])[1] || 0);

export function crawlEntry(row) {
  const signals = row.access_signals || '';
  return {
    status: 200,
    final_url: row.website,
    https: /^https:/i.test(row.website),
    platform: row.platform || 'unknown',
    no_lang: /no page language/.test(signals) ? 'yes' : '',
    email: String(row.email || '').trim().toLowerCase(),
    email_source_url: row.email ? row.contact_source || row.website : '',
    overlay: row.overlay === 'yes' || /overlay widget/.test(signals) ? 'yes' : '',
    pdf_forms: countIn(signals, /(\d+) PDF forms? linked/),
    pdf_total: countIn(signals, /(\d+) PDF forms? linked/),
    imgs_no_alt: countIn(signals, /(\d+) images? without alt/),
    fields_unlabelled: countIn(signals, /(\d+) form fields? without labels/),
    vendors: row.booking || '',
    has_careers: '',
    has_referral: '',
    checked: row.checked || '',
    seeded_from: 'v1_research',
  };
}

async function main() {
  if (!source || !existsSync(source)) {
    console.error('Give the path to direct-providers.csv (argument or V1_PROVIDERS_CSV).');
    process.exit(1);
  }
  const rows = parseCsv(await readFile(source, 'utf8'));
  const websites = existsSync(WEBSITES_CACHE) ? JSON.parse(await readFile(WEBSITES_CACHE, 'utf8')) : {};
  const crawl = existsSync(CRAWL_CACHE) ? JSON.parse(await readFile(CRAWL_CACHE, 'utf8')) : {};
  let sites = 0;
  let crawls = 0;
  let skipped = 0;
  for (const row of rows) {
    const key = accountKey(row.cms_id);
    if (!key || !row.website || !row.domain) {
      skipped += 1;
      continue;
    }
    if (!websites[key]?.url) {
      websites[key] = websiteEntry(row);
      sites += 1;
    }
    if (!crawl[row.domain] || crawl[row.domain].status === 'error') {
      crawl[row.domain] = crawlEntry(row);
      crawls += 1;
    }
  }
  await writeFile(WEBSITES_CACHE, JSON.stringify(websites, null, 2));
  await writeFile(CRAWL_CACHE, JSON.stringify(crawl, null, 2));
  console.log(JSON.stringify({ rows: rows.length, websites_added: sites, crawl_entries_added: crawls, skipped_no_cms_id: skipped }, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) main();
