import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RETIRED_STAGING_IDS, STAGING_PROJECT, checkStagingConfig, tomlBlocks } from '../../scripts/check-staging-config.mjs';
import { isStaging, mailIsLive } from '../../server/app-env.js';

const read = (path) => readFileSync(resolve(import.meta.dirname, '../..', path), 'utf8');
const scripts = JSON.parse(read('package.json')).scripts;
const PRODUCTION_ID = 'ccc3289e-2943-4021-a611-7beb94122321';
const STAGING_ID = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
const PLACEHOLDER = 'PASTE-NEXUS-SCRM-STAGING-DATABASE-ID-HERE';
/** Swaps the staging database id, whatever the files hold today, so these tests do not depend on the real one. */
const withId = (text, id) => text.replace(/(database_name = "nexus-scrm-staging"[^]*?database_id = ")[^"]*"/, `$1${id}"`);
const committed = { pages: read('wrangler.toml'), jobs: read('jobs/wrangler.toml') };
const pages = withId(committed.pages, STAGING_ID);
const jobs = withId(committed.jobs, STAGING_ID);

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

  it('the committed config is either ready or waits only for the new staging database id', () => {
    const problems = checkStagingConfig(committed);
    expect(problems.every((problem) => /still the placeholder/.test(problem))).toBe(true);
  });

  it('refuses the old staging database, which was in the production account', () => {
    const old = RETIRED_STAGING_IDS[0];
    expect(checkStagingConfig({ pages: withId(pages, old), jobs: withId(jobs, old) }))
      .toEqual([expect.stringContaining('old staging database in the production account'), expect.stringContaining('old staging database in the production account')]);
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

  it('has the staging allow-list in both staging blocks only, and the same in both', () => {
    expect(tomlBlocks(pages).get('env.preview.vars')[0].STAGING_SEND_TO).toBe('getnext.website,test.nexus2027@gmail.com');
    expect(tomlBlocks(jobs).get('env.staging.vars')[0].STAGING_SEND_TO).toBe('getnext.website,test.nexus2027@gmail.com');
    expect(tomlBlocks(jobs).get('vars')[0].STAGING_SEND_TO).toBeUndefined();
  });

  it('refuses STAGING_SEND_TO in a production block, quoted or not', () => {
    const jobsProduction = jobs.replace('[vars]\n', '[vars]\nSTAGING_SEND_TO = "getnext.website"\n');
    expect(checkStagingConfig({ pages, jobs: jobsProduction })).toEqual(['jobs/wrangler.toml [vars]: STAGING_SEND_TO belongs in the staging block only, never in production.']);
    const sitePlain = `STAGING_SEND_TO = getnext.website\n${pages}`;
    expect(checkStagingConfig({ pages: sitePlain, jobs })).toEqual(['wrangler.toml [(top level)]: STAGING_SEND_TO belongs in the staging block only, never in production.']);
  });

  it('refuses wildcards, bare top-level domains, free mail services and malformed entries, and two different lists', () => {
    const list = (value) => ({
      pages: pages.replace('STAGING_SEND_TO = "getnext.website,test.nexus2027@gmail.com"', `STAGING_SEND_TO = "${value}"`),
      jobs: jobs.replace('STAGING_SEND_TO = "getnext.website,test.nexus2027@gmail.com"', `STAGING_SEND_TO = "${value}"`),
    });
    const where = 'wrangler.toml [env.preview]';
    expect(checkStagingConfig(list('*'))).toContain(`${where}: STAGING_SEND_TO entry "*" is a wildcard. List real domains or addresses only.`);
    expect(checkStagingConfig(list('*.getnext.website'))[0]).toMatch(/is a wildcard/);
    expect(checkStagingConfig(list('com'))[0]).toBe(`${where}: STAGING_SEND_TO entry "com" is a bare top-level domain. It would match every address there.`);
    expect(checkStagingConfig(list('getnext.website, Gmail.com'))[0]).toBe(`${where}: STAGING_SEND_TO entry "gmail.com" is a whole public mail service. Staging could then write to real people. List a single full address there instead.`);
    expect(checkStagingConfig(list('outlook.com'))[0]).toMatch(/whole public mail service/);
    // A single full address at a free mail service is allowed.
    expect(checkStagingConfig(list('test.nexus2027@gmail.com'))).toEqual([]);
    expect(checkStagingConfig(list('getnext.website, test.nexus2027@gmail.com'))).toEqual([]);
    expect(checkStagingConfig(list('not a domain.website'))[0]).toMatch(/is not a domain or an email address/);
    expect(checkStagingConfig(list('getnext.website, puja@other.example'))).toEqual([]);
    const different = { pages, jobs: jobs.replace('STAGING_SEND_TO = "getnext.website,test.nexus2027@gmail.com"', 'STAGING_SEND_TO = "other.example"') };
    expect(checkStagingConfig(different)).toEqual(['STAGING_SEND_TO differs between the staging site and the staging job. Use the same list in both files.']);
  });

  it('leaves production as it was, apart from its MAIL_MODE and the production check', () => {
    const site = tomlBlocks(pages);
    expect(site.get('')[0]).toMatchObject({ name: 'nexus-scrm' });
    expect(site.get('d1_databases')).toEqual([{ binding: 'DB', database_name: 'nexus-scrm', database_id: PRODUCTION_ID, migrations_dir: 'migrations' }]);
    expect(site.get('vars')).toEqual([{ MAIL_MODE: 'dry-run' }]);
    const job = tomlBlocks(jobs);
    expect(job.get('')[0]).toMatchObject({ name: 'nexus-jobs', main: 'worker.js' });
    expect(job.get('vars')).toEqual([{ MAIL_MODE: 'dry-run' }]);
    expect(job.get('d1_databases')).toEqual([{ binding: 'DB', database_name: 'nexus-scrm', database_id: PRODUCTION_ID }]);
    expect(scripts['deploy:scrm']).toBe('npm run check:production && npm run build:scrm && wrangler d1 migrations apply nexus-scrm --remote && wrangler pages deploy --project-name nexus-scrm --branch main --commit-dirty=true');
  });

  it('checks first, then touches only the staging database and the staging branch', () => {
    for (const name of ['deploy:staging', 'deploy:jobs:staging', 'db:migrate:staging']) {
      expect(scripts[name].startsWith('npm run check:staging && ')).toBe(true);
      expect(scripts[name]).not.toContain('apply nexus-scrm ');
      expect(scripts[name]).not.toContain('--branch main');
    }
    expect(scripts['deploy:staging']).toContain('wrangler d1 migrations apply nexus-scrm-staging --remote --env preview');
    expect(scripts['deploy:staging']).toContain(`wrangler pages deploy --project-name ${STAGING_PROJECT} --branch staging`);
    expect(STAGING_PROJECT).toBe('nexus-scrm-staging');
    expect(scripts['deploy:staging']).not.toContain('--project-name nexus-scrm ');
    expect(scripts['deploy:jobs:staging']).toContain('--env staging');
  });
});
