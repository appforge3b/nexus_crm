#!/usr/bin/env node
/**
 * Refuses a staging deploy unless both Wrangler configs point staging at its own database.
 *
 *   node scripts/check-staging-config.mjs          (run first by npm run deploy:staging and deploy:jobs:staging)
 *
 * It fails while the database_id placeholder is still there, when an id is not a D1 id, when staging and production
 * share an id, when the site and the job disagree, or when APP_ENV = "staging" is missing. Reads files only.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const STAGING_DATABASE = 'nexus-scrm-staging';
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
    }
    if (vars?.APP_ENV !== 'staging') problems.push(`${where}: APP_ENV = "staging" is missing, so mail would not be forced into test mode.`);
  }
  const [siteId, jobId] = targets.map(([, db]) => db?.database_id);
  if (UUID.test(siteId || '') && UUID.test(jobId || '') && siteId.toLowerCase() !== jobId.toLowerCase()) {
    problems.push('The staging site and the staging job point at different databases. Paste the same id in both files.');
  }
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
