import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkProductionConfig } from '../../scripts/check-production-config.mjs';

const read = (path) => readFileSync(resolve(import.meta.dirname, '../..', path), 'utf8');
const pages = read('wrangler.toml');
const jobs = read('jobs/wrangler.toml');
const scripts = JSON.parse(read('package.json')).scripts;
/** The production [vars] MAIL_MODE line of each file (the first MAIL_MODE in it). */
const setMode = (text, mode) => text.replace(/MAIL_MODE = "[^"]*"/, `MAIL_MODE = "${mode}"`);
const dropMode = (text) => text.replace(/MAIL_MODE = "[^"]*"\n/, '');

describe('production deploy check', () => {
  it('passes on the committed config: the site and the job are both in dry-run', () => {
    expect(checkProductionConfig({ pages, jobs })).toEqual([]);
    expect(checkProductionConfig({ pages: setMode(pages, 'live'), jobs: setMode(jobs, 'live') })).toEqual([]);
  });

  it('only reads the production blocks: the staging MAIL_MODE does not count', () => {
    // Only the staging blocks keep a MAIL_MODE: production is still missing it.
    expect(checkProductionConfig({ pages: dropMode(pages), jobs })).toEqual(['wrangler.toml [vars]: MAIL_MODE is missing. Set it to "dry-run" or "live", the same in both files.']);
  });

  it('fails when the site and the job disagree', () => {
    expect(checkProductionConfig({ pages, jobs: setMode(jobs, 'live') })).toEqual([
      'MAIL_MODE differs: the site has "dry-run" and the sending job has "live". Use the same value in both files and deploy both.',
    ]);
  });

  it('fails when either one lacks MAIL_MODE, or has a value that is neither live nor dry-run', () => {
    expect(checkProductionConfig({ pages, jobs: dropMode(jobs) })).toEqual(['jobs/wrangler.toml [vars]: MAIL_MODE is missing. Set it to "dry-run" or "live", the same in both files.']);
    expect(checkProductionConfig({ pages: setMode(pages, 'Live'), jobs: setMode(jobs, 'Live') })).toHaveLength(2);
    expect(checkProductionConfig({ pages: setMode(pages, 'Live'), jobs: setMode(jobs, 'Live') })[0]).toMatch(/MAIL_MODE is "Live". Use "dry-run" or "live"/);
  });

  it('runs first in every production deploy of the business app and the job', () => {
    for (const name of ['deploy:scrm', 'deploy:jobs']) expect(scripts[name].startsWith('npm run check:production && ')).toBe(true);
    expect(scripts['check:production']).toBe('node scripts/check-production-config.mjs');
  });
});
