#!/usr/bin/env node
/**
 * Writes the commit a build was made from into dist/, so anyone (and the smoke check after a deploy) can see which
 * version a site is serving:
 *   - dist/index.html: <meta name="nexus-build" content="<short commit>">
 *   - dist/version.json: { "commit": "<short commit>" }
 * The commit is GITHUB_SHA in GitHub Actions, otherwise the checkout's HEAD, otherwise "unknown". Only the short commit
 * id is written: nothing secret, nothing about the person building.
 *
 *   node scripts/stamp-build.mjs            (run by `npm run build` after dist/ is filled)
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function shortCommit(env = process.env, git = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })) {
  const fromEnv = String(env.GITHUB_SHA || '').trim();
  let full = /^[0-9a-f]{7,40}$/i.test(fromEnv) ? fromEnv : '';
  if (!full) {
    try {
      full = String(git()).trim();
    } catch {
      full = '';
    }
  }
  return /^[0-9a-f]{7,40}$/i.test(full) ? full.slice(0, 7).toLowerCase() : 'unknown';
}

/** The page with the build's meta tag set (replacing the placeholder, or added to <head> if it is missing). */
export function stampHtml(html, commit) {
  const tag = `<meta name="nexus-build" content="${commit}">`;
  if (/<meta name="nexus-build" content="[^"]*">/.test(html)) return html.replace(/<meta name="nexus-build" content="[^"]*">/, tag);
  return html.replace(/<head>/i, `<head>\n  ${tag}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dist = process.argv[2] || 'dist';
  const commit = shortCommit();
  const page = join(dist, 'index.html');
  writeFileSync(page, stampHtml(readFileSync(page, 'utf8'), commit));
  writeFileSync(join(dist, 'version.json'), `${JSON.stringify({ commit })}\n`);
  console.log(`Build stamped with commit ${commit}`);
}
