#!/usr/bin/env node
/**
 * Checks that the sending job (the nexus-jobs Worker, which has no public address) is running the commit just deployed.
 * The deploy workflow deploys it with `--tag <short commit>`; this asks Cloudflare for the job's current deployment and
 * checks that every version in it carries that tag. Prints only version ids, tags and traffic percentages.
 *
 *   node scripts/check-jobs-deploy.mjs staging 1a2b3c4
 *   node scripts/check-jobs-deploy.mjs production 1a2b3c4
 *
 * Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, as wrangler does.
 */
import { execFileSync } from 'node:child_process';

const TARGETS = { staging: ['--env', 'staging'], production: ['--env', ''] };

function wranglerJson(args) {
  const out = execFileSync('npx', ['wrangler', ...args, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  // wrangler may print a notice before the JSON; take from the first brace or bracket.
  const start = out.search(/[[{]/);
  if (start < 0) throw new Error(`wrangler ${args[0]} ${args[1]} printed no JSON`);
  return JSON.parse(out.slice(start));
}

/** Pure: the problems with a deployment, given each version's tag. Empty when every version carries the commit. */
export function deploymentProblems(deployment, tags, commit) {
  const versions = Array.isArray(deployment?.versions) ? deployment.versions : [];
  if (!versions.length) return ['The job has no current deployment.'];
  return versions
    .filter((version) => tags.get(version.version_id) !== commit)
    .map((version) => `Version ${version.version_id} (${version.percentage}% of runs) has tag "${tags.get(version.version_id) ?? ''}", not ${commit}.`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [target, commit] = process.argv.slice(2);
  if (!TARGETS[target] || !/^[0-9a-f]{7}$/.test(String(commit))) {
    console.error('Usage: node scripts/check-jobs-deploy.mjs staging|production <short commit>');
    process.exit(2);
  }
  const config = ['--config', 'jobs/wrangler.toml', ...TARGETS[target]];
  const deployment = wranglerJson(['deployments', 'status', ...config]);
  const tags = new Map();
  for (const { version_id: id } of deployment.versions || []) {
    const version = wranglerJson(['versions', 'view', id, ...config]);
    tags.set(id, version?.annotations?.['workers/tag'] ?? null);
    console.log(`version ${id}: tag ${tags.get(id) ?? '(none)'}`);
  }
  const problems = deploymentProblems(deployment, tags, commit);
  if (problems.length) {
    for (const problem of problems) console.error(`FAIL  ${problem}`);
    process.exit(1);
  }
  console.log(`ok    the sending job (${target}) runs ${commit}`);
}
