import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkStagingConfig, tomlBlocks } from '../../scripts/check-staging-config.mjs';
import { isStaging, mailIsLive } from '../../server/app-env.js';

const read = (path) => readFileSync(resolve(import.meta.dirname, '../..', path), 'utf8');
const pages = read('wrangler.toml');
const jobs = read('jobs/wrangler.toml');
const scripts = JSON.parse(read('package.json')).scripts;
const PRODUCTION_ID = 'ccc3289e-2943-4021-a611-7beb94122321';
const STAGING_ID = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
const PLACEHOLDER = 'PASTE-NEXUS-SCRM-STAGING-DATABASE-ID-HERE';
/** Swaps the staging database id, whatever the files hold today, so these tests do not depend on the real one. */
const withId = (text, id) => text.replace(/(database_name = "nexus-scrm-staging"[^]*?database_id = ")[^"]*"/, `$1${id}"`);

describe('staging environment marker', () => {
  it('sends real email only when MAIL_MODE is live and this is not staging', () => {
    expect(mailIsLive({ MAIL_MODE: 'live' })).toBe(true);
    expect(mailIsLive({ MAIL_MODE: 'live', APP_ENV: 'staging' })).toBe(false);
    expect(mailIsLive({ MAIL_MODE: 'dry-run' })).toBe(false);
    expect(mailIsLive({})).toBe(false);
    expect(mailIsLive(undefined)).toBe(false);
    expect(isStaging({ APP_ENV: 'staging' })).toBe(true);
    expect(isStaging({ APP_ENV: 'production' })).toBe(false);
    expect(isStaging({})).toBe(false);
  });
});

describe('staging deploy check', () => {
  it('refuses while the database id is still the placeholder', () => {
    const problems = checkStagingConfig({ pages: withId(pages, PLACEHOLDER), jobs: withId(jobs, PLACEHOLDER) });
    expect(problems).toHaveLength(2);
    expect(problems.join('\n')).toMatch(/still the placeholder.*npx wrangler d1 create nexus-scrm-staging/);
  });

  it('accepts the committed config: staging has its own real database id', () => {
    expect(checkStagingConfig({ pages, jobs })).toEqual([]);
  });

  it('allows the deploy once the same real id is pasted in both files', () => {
    expect(checkStagingConfig({ pages: withId(pages, STAGING_ID), jobs: withId(jobs, STAGING_ID) })).toEqual([]);
  });

  it('refuses the production database, two different ids, or a missing APP_ENV', () => {
    expect(checkStagingConfig({ pages: withId(pages, PRODUCTION_ID), jobs: withId(jobs, PRODUCTION_ID) }))
      .toEqual([expect.stringContaining('is the production database'), expect.stringContaining('is the production database')]);
    expect(checkStagingConfig({ pages: withId(pages, STAGING_ID), jobs: withId(jobs, PRODUCTION_ID) }))
      .toEqual([expect.stringContaining('jobs/wrangler.toml'), expect.stringContaining('different databases')]);
    const noMarker = withId(pages, STAGING_ID).replace('APP_ENV = "staging"', '');
    expect(checkStagingConfig({ pages: noMarker, jobs: withId(jobs, STAGING_ID) })).toEqual([expect.stringContaining('APP_ENV = "staging" is missing')]);
  });

  it('leaves production exactly as it was', () => {
    const site = tomlBlocks(pages);
    expect(site.get('')[0]).toMatchObject({ name: 'nexus-scrm' });
    expect(site.get('d1_databases')).toEqual([{ binding: 'DB', database_name: 'nexus-scrm', database_id: PRODUCTION_ID, migrations_dir: 'migrations' }]);
    expect(site.has('vars')).toBe(false);
    const job = tomlBlocks(jobs);
    expect(job.get('')[0]).toMatchObject({ name: 'nexus-jobs', main: 'worker.js' });
    expect(job.get('vars')).toEqual([{ MAIL_MODE: 'dry-run' }]);
    expect(job.get('d1_databases')).toEqual([{ binding: 'DB', database_name: 'nexus-scrm', database_id: PRODUCTION_ID }]);
    expect(scripts['deploy:scrm']).toBe('npm run build:scrm && wrangler d1 migrations apply nexus-scrm --remote && wrangler pages deploy --project-name nexus-scrm --branch main --commit-dirty=true');
  });

  it('checks first, then touches only the staging database and the staging branch', () => {
    for (const name of ['deploy:staging', 'deploy:jobs:staging', 'db:migrate:staging']) {
      expect(scripts[name].startsWith('npm run check:staging && ')).toBe(true);
      expect(scripts[name]).not.toContain('apply nexus-scrm ');
      expect(scripts[name]).not.toContain('--branch main');
    }
    expect(scripts['deploy:staging']).toContain('wrangler d1 migrations apply nexus-scrm-staging --remote --env preview');
    expect(scripts['deploy:staging']).toContain('--branch staging');
    expect(scripts['deploy:jobs:staging']).toContain('--env staging');
  });
});
