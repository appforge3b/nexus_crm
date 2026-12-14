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
 *
 * With --business it instead marks dist/index.html as the business app: <meta name="nexus-mode" content="business">.
 * `npm run build:scrm` does this, so the page starts the business app (Google sign-in, server data) on any address.
 * The demo build leaves the placeholder "demo", and the page then runs only in the visitor's browser.
 *
 *   node scripts/stamp-build.mjs dist --business   (run by `npm run build:scrm`)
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

export const MODES = ['demo', 'business'];

/** The page with its mode meta tag set to "demo" or "business" (replacing the placeholder, or added to <head>). */
export function markMode(html, mode) {
  if (!MODES.includes(mode)) throw new Error(`Unknown mode "${mode}": use ${MODES.join(' or ')}.`);
  const tag = `<meta name="nexus-mode" content="${mode}">`;
  if (/<meta name="nexus-mode" content="[^"]*">/.test(html)) return html.replace(/<meta name="nexus-mode" content="[^"]*">/, tag);
  return html.replace(/<head>/i, `<head>\n  ${tag}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const dist = args.find((arg) => !arg.startsWith('--')) || 'dist';
  const page = join(dist, 'index.html');
  if (args.includes('--business')) {
    writeFileSync(page, markMode(readFileSync(page, 'utf8'), 'business'));
    console.log('Build marked as the business app');
    process.exit(0);
  }
  const commit = shortCommit();
  writeFileSync(page, stampHtml(readFileSync(page, 'utf8'), commit));
  writeFileSync(join(dist, 'version.json'), `${JSON.stringify({ commit })}\n`);
  console.log(`Build stamped with commit ${commit}`);
}
