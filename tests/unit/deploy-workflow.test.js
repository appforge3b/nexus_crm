import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { markMode, shortCommit, stampHtml } from '../../scripts/stamp-build.mjs';
import { deploymentProblems } from '../../scripts/check-jobs-deploy.mjs';

const deploy = readFileSync(resolve('.github/workflows/deploy.yml'), 'utf8');
const tests = readFileSync(resolve('.github/workflows/test.yml'), 'utf8');
const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
/** The text of one job, from its key to the next top-level job (two-space indent). */
const job = (name) => deploy.slice(deploy.indexOf(`\n  ${name}:\n`), (deploy.indexOf('\n  production:\n') > deploy.indexOf(`\n  ${name}:\n`) ? deploy.indexOf('\n  production:\n') : deploy.length));

describe('the deploy workflow (a public repository)', () => {
  it('starts only from a Tests run on main or from Run workflow, with no permissions unless a job asks', () => {
    expect(deploy).toMatch(/on:\n {2}workflow_run:\n {4}workflows: \[Tests\]\n {4}types: \[completed\]\n {4}branches: \[main\]\n {2}workflow_dispatch:\n/);
    expect(deploy).not.toMatch(/\n {2}(pull_request|pull_request_target|push|issue_comment):/);
    expect(deploy).toMatch(/\npermissions: \{\}\n/);
    expect(tests).toMatch(/^name: Tests$/m);
  });

  it('deploys staging only for a successful push to main from this repository, still the newest commit', () => {
    const staging = job('staging');
    for (const rule of [
      "github.event.workflow_run.conclusion == 'success'",
      "github.event.workflow_run.event == 'push'",
      "github.event.workflow_run.head_branch == 'main'",
      'github.event.workflow_run.head_repository.full_name == github.repository',
      'github.event.workflow_run.head_sha == github.sha',
      "(github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main')",
    ]) expect(staging).toContain(rule);
    // Run workflow checks the Tests passed for that commit first.
    expect(staging).toContain('gh run list -R "$REPO" -w test.yml -c "$SHA" -e push -s success');
  });

  it('deploys production only after staging, only from Run workflow on main, in the production environment', () => {
    const production = job('production');
    expect(production).toMatch(/needs: staging/);
    expect(production).toContain("if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'");
    expect(production).toMatch(/environment:\n {6}name: production/);
    expect(job('staging')).toMatch(/environment:\n {6}name: staging/);
  });

  it('pins every action to a commit, keeps no git credentials and no package cache in a job with a token', () => {
    for (const text of [deploy, tests]) {
      const uses = [...text.matchAll(/uses: (\S+)/g)].map((match) => match[1]);
      expect(uses.length).toBeGreaterThan(0);
      for (const ref of uses) expect(ref).toMatch(/@[0-9a-f]{40}$/);
      expect(text.match(/uses: actions\/checkout@/g).length).toBe(text.match(/persist-credentials: false/g).length);
    }
    expect(deploy).not.toMatch(/cache:/);
  });

  it('never cancels a deploy halfway and reads tokens only from environment secrets, in the steps that need them', () => {
    expect(deploy.match(/cancel-in-progress: false/g)).toHaveLength(2);
    expect(deploy).toContain('group: deploy-staging');
    expect(deploy).toContain('group: deploy-production');
    const secrets = [...deploy.matchAll(/secrets\.(\w+)/g)].map((match) => match[1]);
    expect(new Set(secrets)).toEqual(new Set(['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']));
    // No token at job level, where every step (checkout, npm ci) would see it.
    expect(deploy).not.toMatch(/\n {4}env:\n/);
    // Nothing is written to a file or kept as an artifact, and the database is never exported.
    expect(deploy).not.toMatch(/upload-artifact|d1 export|>\s*\.env|wrangler\.toml\s*<</);
  });

  it('records the restore point before migrating production, and checks each deploy', () => {
    const production = job('production');
    expect(production.indexOf('d1 time-travel info nexus-scrm')).toBeGreaterThan(0);
    expect(production.indexOf('d1 time-travel info nexus-scrm')).toBeLessThan(production.indexOf('npm run deploy:scrm'));
    expect(production).toContain('sh scripts/smoke.sh https://nexus.snilld.in');
    expect(job('staging')).toContain('sh scripts/smoke.sh https://staging.nexus.snilld.in');
    expect(deploy.match(/sh scripts\/deploy-preflight.sh (staging|production)/g)).toEqual(['sh scripts/deploy-preflight.sh staging', 'sh scripts/deploy-preflight.sh production']);
  });

  it('uses the existing deploy scripts, which still run their config checks first', () => {
    expect(pkg.scripts['deploy:staging']).toMatch(/^npm run check:staging && /);
    expect(pkg.scripts['deploy:scrm']).toMatch(/^npm run check:production && /);
    expect(pkg.scripts['deploy:jobs']).toMatch(/wrangler deploy --config jobs\/wrangler.toml --env=""$/);
    expect(pkg.scripts['deploy:jobs:staging']).toMatch(/wrangler deploy --config jobs\/wrangler.toml --env staging$/);
    expect(pkg.scripts['deploy:prod']).toBe('infisical run --env=prod -- npm run deploy');
  });
});

describe('the build stamp', () => {
  it('takes the short commit from GitHub, else git, else says unknown', () => {
    expect(shortCommit({ GITHUB_SHA: 'ABCDEF0123456789abcdef0123456789abcdef01' }, () => { throw new Error('unused'); })).toBe('abcdef0');
    expect(shortCommit({}, () => '1234567890abcdef1234567890abcdef12345678\n')).toBe('1234567');
    expect(shortCommit({}, () => { throw new Error('not a git checkout'); })).toBe('unknown');
    expect(shortCommit({ GITHUB_SHA: 'not-a-sha' }, () => 'also bad')).toBe('unknown');
  });

  it('sets the meta tag in place of the placeholder, or adds it', () => {
    const source = readFileSync(resolve('index.html'), 'utf8');
    expect(source).toContain('<meta name="nexus-build" content="dev">');
    expect(stampHtml(source, 'abc1234')).toContain('<meta name="nexus-build" content="abc1234">');
    expect(stampHtml(source, 'abc1234')).not.toContain('content="dev"');
    expect(stampHtml('<html><head><title>x</title></head></html>', 'abc1234')).toBe('<html><head>\n  <meta name="nexus-build" content="abc1234"><title>x</title></head></html>');
    expect(pkg.scripts.build).toMatch(/&& node scripts\/stamp-build\.mjs$/);
  });

  it('marks the business build, so the page starts the business app on any address', () => {
    const source = readFileSync(resolve('index.html'), 'utf8');
    expect(source).toContain('<meta name="nexus-mode" content="demo">');
    const business = markMode(source, 'business');
    expect(business).toContain('<meta name="nexus-mode" content="business">');
    expect(business).not.toContain('content="demo"');
    expect(markMode('<html><head><title>x</title></head></html>', 'business')).toBe('<html><head>\n  <meta name="nexus-mode" content="business"><title>x</title></head></html>');
    expect(() => markMode(source, 'cloud')).toThrow('Unknown mode');
    // build:scrm marks the page last, after the plain build (which keeps "demo" for the demo site).
    expect(pkg.scripts['build:scrm']).toMatch(/&& node scripts\/stamp-build\.mjs dist --business$/);
    expect(pkg.scripts.build).not.toContain('--business');
    expect(pkg.scripts.deploy).toContain('npm run build &&');
  });

  it('starts the business app from the page mark, not from the address', () => {
    const main = readFileSync(resolve('js/main.js'), 'utf8');
    expect(main).toContain(`document.querySelector('meta[name="nexus-mode"]')`);
    expect(main).not.toMatch(/hostname/);
  });

  it('smoke-checks that a deployed site is the business app', () => {
    const smoke = readFileSync(resolve('scripts/smoke.sh'), 'utf8');
    expect(smoke).toContain('check "page is the business app" business');
  });
});

describe('the sending job check', () => {
  const deployment = { versions: [{ version_id: 'v1', percentage: 100 }] };
  it('passes when every version in the current deployment carries the commit', () => {
    expect(deploymentProblems(deployment, new Map([['v1', 'abc1234']]), 'abc1234')).toEqual([]);
  });
  it('says which version runs something else, or that there is no deployment', () => {
    expect(deploymentProblems(deployment, new Map([['v1', 'old0000']]), 'abc1234')).toEqual(['Version v1 (100% of runs) has tag "old0000", not abc1234.']);
    expect(deploymentProblems({ versions: [] }, new Map(), 'abc1234')).toEqual(['The job has no current deployment.']);
  });
});
