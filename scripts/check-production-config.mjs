#!/usr/bin/env node
/**
 * Refuses a production deploy unless the site and the sending job agree on MAIL_MODE.
 *
 *   node scripts/check-production-config.mjs          (run first by npm run deploy:scrm and deploy:jobs)
 *
 * The job sends campaign emails; the site sends answers to replies and says on screen whether sending is live. If
 * only one of them is live, emails and answers behave differently, so both must set MAIL_MODE in their production
 * [vars] block, to "live" or "dry-run", and to the same value. Reads files only.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tomlBlocks } from './check-staging-config.mjs';

export const MAIL_MODES = ['live', 'dry-run'];

/** Problems with the production setup, in plain words. An empty list means a production deploy may go ahead. */
export function checkProductionConfig({ pages, jobs }) {
  const problems = [];
  const modes = [
    ['wrangler.toml [vars]', tomlBlocks(pages).get('vars')?.[0]?.MAIL_MODE],
    ['jobs/wrangler.toml [vars]', tomlBlocks(jobs).get('vars')?.[0]?.MAIL_MODE],
  ];
  for (const [where, mode] of modes) {
    if (mode == null) problems.push(`${where}: MAIL_MODE is missing. Set it to "dry-run" or "live", the same in both files.`);
    else if (!MAIL_MODES.includes(mode)) problems.push(`${where}: MAIL_MODE is "${mode}". Use "dry-run" or "live".`);
  }
  const [site, job] = modes.map(([, mode]) => mode);
  if (site != null && job != null && site !== job) {
    problems.push(`MAIL_MODE differs: the site has "${site}" and the sending job has "${job}". Use the same value in both files and deploy both.`);
  }
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const problems = checkProductionConfig({
    pages: readFileSync(`${root}wrangler.toml`, 'utf8'),
    jobs: readFileSync(`${root}jobs/wrangler.toml`, 'utf8'),
  });
  if (problems.length) {
    console.error(`Production deploy refused:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    process.exit(1);
  }
  const mode = tomlBlocks(readFileSync(`${root}wrangler.toml`, 'utf8')).get('vars')[0].MAIL_MODE;
  console.log(`Production config OK: the site and the job both use MAIL_MODE = "${mode}".`);
}
