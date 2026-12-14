#!/usr/bin/env node
/**
 * Refuses a staging deploy unless both Wrangler configs point staging at its own database.
 *
 *   node scripts/check-staging-config.mjs          (run first by npm run deploy:staging and deploy:jobs:staging)
 *
 * It fails while the database_id placeholder is still there, when an id is not a D1 id, when staging and production
 * share an id, when staging still points at the old staging database in the production account, when the site and the job disagree, or when APP_ENV = "staging" is missing. It also fails when
 * STAGING_SEND_TO is set outside the staging blocks, or lists a wildcard, a bare top-level domain or a whole free mail
 * domain (a single full address at one, such as test.nexus2027@gmail.com, is allowed).
 * Reads files only.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PUBLIC_MAIL_DOMAINS, parseSendTo } from '../server/app-env.js';

export const STAGING_DATABASE = 'nexus-scrm-staging';
/** The staging Pages project. It lives in the staging Cloudflare account (named "staging" in the dashboard), not production's. */
export const STAGING_PROJECT = 'nexus-scrm-staging';
/**
 * Staging databases that are no longer used. The first staging database (created 11 Dec 2026) was in the production
 * account; staging moved to its own account on 13 Dec 2026. Staging must never point back at it.
 */
export const RETIRED_STAGING_IDS = ['2a732d77-d186-4e50-9b5d-63331891e942'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The key = "value" lines of every block, keyed by its [header] or [[header]] (top-level keys under ''). */
export function tomlBlocks(text) {
  const blocks = new Map([['', []]]);
  let current = blocks.get('');
  for (const raw of String(text).split('\n')) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const header = line.match(/^\[\[?\s*([^\]]+?)\s*\]\]?$/);
    if (header) {
      current = {};
      if (!blocks.has(header[1])) blocks.set(header[1], []);
      blocks.get(header[1]).push(current);
      continue;
    }
    const pair = line.match(/^([\w.-]+)\s*=\s*"([^"]*)"$/);
    if (!pair) continue;
    if (Array.isArray(current)) {
      if (!current.length) current.push({});
      current[0][pair[1]] = pair[2];
    } else current[pair[1]] = pair[2];
  }
  return blocks;
}

const first = (blocks, header) => blocks.get(header)?.[0] ?? null;

/** Problems with the staging setup, in plain words. An empty list means a staging deploy may go ahead. */
export function checkStagingConfig({ pages, jobs }) {
  const problems = [];
  const site = tomlBlocks(pages);
  const job = tomlBlocks(jobs);
  const production = first(site, 'd1_databases')?.database_id;
  const targets = [
    ['wrangler.toml [env.preview]', first(site, 'env.preview.d1_databases'), first(site, 'env.preview.vars')],
    ['jobs/wrangler.toml [env.staging]', first(job, 'env.staging.d1_databases'), first(job, 'env.staging.vars')],
  ];
  for (const [where, db, vars] of targets) {
    if (!db) {
      problems.push(`${where} has no staging database binding.`);
      continue;
    }
    const id = db.database_id || '';
    if (db.binding !== 'DB') problems.push(`${where}: the staging database must be bound as DB.`);
    if (db.database_name !== STAGING_DATABASE) problems.push(`${where}: database_name must be "${STAGING_DATABASE}", not "${db.database_name || ''}".`);
    if (!UUID.test(id)) {
      problems.push(`${where}: database_id is still the placeholder (or not a D1 id). Run \`npx wrangler d1 create ${STAGING_DATABASE}\` and paste the id it prints.`);
    } else if (production && id.toLowerCase() === production.toLowerCase()) {
      problems.push(`${where}: database_id is the production database. Staging must use its own.`);
    } else if (RETIRED_STAGING_IDS.includes(id.toLowerCase())) {
      problems.push(`${where}: database_id is the old staging database in the production account. Use the id of ${STAGING_DATABASE} in the staging account.`);
    }
    if (vars?.APP_ENV !== 'staging') problems.push(`${where}: APP_ENV = "staging" is missing, so mail would not be forced into test mode.`);
  }
  const [siteId, jobId] = targets.map(([, db]) => db?.database_id);
  if (UUID.test(siteId || '') && UUID.test(jobId || '') && siteId.toLowerCase() !== jobId.toLowerCase()) {
    problems.push('The staging site and the staging job point at different databases. Paste the same id in both files.');
  }
  problems.push(...checkSendTo({ pages, jobs, targets }));
  return problems;
}

/** Every [header] under which STAGING_SEND_TO is set, in any form (quoted or not). */
export function sendToHeaders(text) {
  const found = [];
  let header = '';
  for (const raw of String(text).split('\n')) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    const match = line.match(/^\[\[?\s*([^\]]+?)\s*\]\]?$/);
    if (match) header = match[1];
    else if (/^STAGING_SEND_TO\s*=/.test(line)) found.push(header || '(top level)');
  }
  return found;
}

/**
 * The staging allow-list: set only in the staging blocks, the same in both files, and made only of real domains or
 * addresses. A wildcard, a bare top-level domain, a free mail service or anything malformed fails the check, so a
 * mistake is caught before a deploy instead of being quietly dropped at send time.
 */
export function checkSendTo({ pages, jobs, targets }) {
  const problems = [];
  const allowed = { 'wrangler.toml': /^env\.preview(\.|$)/, 'jobs/wrangler.toml': /^env\.staging(\.|$)/ };
  for (const [file, text] of [['wrangler.toml', pages], ['jobs/wrangler.toml', jobs]]) {
    for (const header of sendToHeaders(text)) {
      if (!allowed[file].test(header)) problems.push(`${file} [${header}]: STAGING_SEND_TO belongs in the staging block only, never in production.`);
    }
  }
  const values = targets.map(([where, , vars]) => [where, vars?.STAGING_SEND_TO]);
  for (const [where, value] of values) {
    if (value == null) continue;
    for (const raw of String(value).split(',')) {
      const entry = raw.trim().toLowerCase();
      if (!entry) continue;
      const domain = entry.includes('@') ? entry.slice(entry.lastIndexOf('@') + 1) : entry;
      if (entry.includes('*')) problems.push(`${where}: STAGING_SEND_TO entry "${entry}" is a wildcard. List real domains or addresses only.`);
      else if (!domain.includes('.')) problems.push(`${where}: STAGING_SEND_TO entry "${entry}" is a bare top-level domain. It would match every address there.`);
      else if (!entry.includes('@') && PUBLIC_MAIL_DOMAINS.has(domain)) problems.push(`${where}: STAGING_SEND_TO entry "${entry}" is a whole public mail service. Staging could then write to real people. List a single full address there instead.`);
      else if (parseSendTo(entry).rejected.length) problems.push(`${where}: STAGING_SEND_TO entry "${entry}" is not a domain or an email address.`);
    }
  }
  const [site, job] = values.map(([, value]) => [...parseSendTo(value).domains, ...parseSendTo(value).addresses].sort().join(','));
  if (site !== job) problems.push('STAGING_SEND_TO differs between the staging site and the staging job. Use the same list in both files.');
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const problems = checkStagingConfig({
    pages: readFileSync(`${root}wrangler.toml`, 'utf8'),
    jobs: readFileSync(`${root}jobs/wrangler.toml`, 'utf8'),
  });
  if (problems.length) {
    console.error(`Staging deploy refused:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    process.exit(1);
  }
  console.log(`Staging config OK: the site and the job both use ${STAGING_DATABASE}, not production.`);
}
