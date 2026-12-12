#!/usr/bin/env node
/**
 * Rewrites every lead's email on STAGING to a unique plus-address of one test inbox, so staging can really send to
 * all of them while nothing reaches a real person: test.nexus2027+0001@gmail.com, +0002, and so on.
 *
 *   npm run staging:rewrite-emails -- --to test.nexus2027@gmail.com            dry run: counts and five examples
 *   npm run staging:rewrite-emails -- --to test.nexus2027@gmail.com --apply    make the change
 *
 * It can only reach the staging database. Before anything else it checks the Wrangler config (the same checks as
 * `npm run check:staging`), that the database it is about to use is called nexus-scrm-staging, that its id is the
 * staging id in wrangler.toml [env.preview] and not production's, and that the --to address is on STAGING_SEND_TO.
 * Every database command it runs is `npx wrangler d1 execute nexus-scrm-staging --remote --env preview`.
 *
 * The change itself is described in scripts/staging-rewrite-plan.mjs. It touches only contact records and the lead
 * tables derived from them; mail history, replies, the never-contact list, users, memberships and mailboxes are left
 * as they are. Running it again changes nothing, or numbers only leads added since.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STAGING_DATABASE, checkStagingConfig, tomlBlocks } from './check-staging-config.mjs';
import { onSendToList } from '../js/send-to.js';
import {
  READ_CONTACTS_SQL, STALE_INDEX_SQL, WAITING_SQL, maskEmail, planRewrite, refreshTransactions, rewriteTransactions, splitBase, testAddress,
  transactionSql,
} from './staging-rewrite-plan.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const WRANGLER_TARGET = [STAGING_DATABASE, '--remote', '--env', 'preview'];

/**
 * Why the configured database must not be used, in plain words; an empty list means it is the staging database.
 * `info` is what `wrangler d1 info nexus-scrm-staging --json` printed (its uuid), or null before it is asked.
 */
export function targetProblems({ pages, jobs, info = null }) {
  const problems = checkStagingConfig({ pages, jobs });
  const site = tomlBlocks(pages);
  const staging = site.get('env.preview.d1_databases')?.[0];
  const production = site.get('d1_databases')?.[0]?.database_id || '';
  if (!staging || staging.database_name !== STAGING_DATABASE) problems.push(`wrangler.toml [env.preview] must bind ${STAGING_DATABASE}.`);
  const stagingId = String(staging?.database_id || '').toLowerCase();
  if (!UUID.test(stagingId)) problems.push('wrangler.toml [env.preview] has no real staging database id.');
  if (stagingId && stagingId === String(production).toLowerCase()) problems.push('The staging database id is the production id. Refusing.');
  if (info) {
    const remote = String(info.uuid || info.database_id || '').toLowerCase();
    if (!remote) problems.push(`Wrangler did not say which database ${STAGING_DATABASE} is.`);
    else if (remote !== stagingId) problems.push(`${STAGING_DATABASE} on Cloudflare is ${remote}, not the staging id in wrangler.toml (${stagingId}). Refusing.`);
    if (remote && remote === String(production).toLowerCase()) problems.push(`${STAGING_DATABASE} on Cloudflare has the production id. Refusing.`);
  }
  return [...new Set(problems)];
}

/** Why `to` cannot be used: it must be one plain address on STAGING_SEND_TO, plus-addresses of it included. */
export function addressProblem({ pages, to }) {
  const base = splitBase(to);
  if (!base) return `--to must be one email address without a +tag, such as test.nexus2027@gmail.com (got "${to ?? ''}").`;
  const list = tomlBlocks(pages).get('env.preview.vars')?.[0]?.STAGING_SEND_TO || '';
  if (!onSendToList(list, to) || !onSendToList(list, testAddress(base, 1))) {
    return `${to} is not on STAGING_SEND_TO ("${list}"), so staging would not send to the rewritten addresses. Add it there first.`;
  }
  return '';
}

/** The rows of `wrangler d1 execute --json` (an array of results, each with its rows). */
export function wranglerRows(output) {
  const parsed = JSON.parse(output);
  const results = Array.isArray(parsed) ? parsed : [parsed];
  if (results.some((result) => result.success === false)) throw new Error(`Wrangler reported a failure: ${output.slice(0, 300)}`);
  return results.flatMap((result) => result.results || []);
}

/** What the dry run prints. */
export function report(plan, { waiting = 0, stale = 0 } = {}) {
  const lines = [
    `Contacts on staging: ${plan.total}. With no email (left blank): ${plan.blank}. Already rewritten (kept): ${plan.kept}.`,
    `Would change: ${plan.changes.length}${plan.changes.length ? `, numbered ${plan.changes[0].to} to ${plan.changes.at(-1).to}` : ''}.`,
  ];
  if (stale) lines.push(`Lead index out of step for ${stale} contacts: it will be refreshed.`);
  if (plan.changes.length) {
    lines.push('Examples (old addresses masked):');
    for (const change of plan.changes.slice(0, 5)) lines.push(`  ${maskEmail(change.from)}  ->  ${change.to}`);
  }
  lines.push(`Emails approved and waiting to send: ${waiting}. They keep the old address; at sending time each one is`,
    '  cancelled with "The lead\'s email address changed after approval" and the lead goes back to the Queue.',
    '  To avoid surprises, cancel them first (Queue, Waiting to go, Cancel) and approve again after the rewrite.');
  return lines.join('\n');
}

const option = (args, name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);

function wrangler(args, { json = true } = {}) {
  const output = execFileSync('npx', ['wrangler', ...args, ...(json ? ['--json'] : [])], { encoding: 'utf8', stdio: json ? ['inherit', 'pipe', 'inherit'] : 'inherit', maxBuffer: 256 * 1024 * 1024 });
  return output;
}

const query = (sql) => wranglerRows(wrangler(['d1', 'execute', ...WRANGLER_TARGET, '--command', sql.replace(/\s+/g, ' ')]));

async function main() {
  const args = process.argv.slice(2);
  const to = option(args, '--to');
  const apply = args.includes('--apply');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const pages = readFileSync(join(root, 'wrangler.toml'), 'utf8');
  const jobs = readFileSync(join(root, 'jobs/wrangler.toml'), 'utf8');
  const stop = (problems) => {
    console.error(`Refused:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    process.exit(1);
  };

  const addressIssue = addressProblem({ pages, to });
  if (addressIssue) stop([addressIssue]);
  const local = targetProblems({ pages, jobs });
  if (local.length) stop(local);
  const info = JSON.parse(wrangler(['d1', 'info', STAGING_DATABASE]));
  const remote = targetProblems({ pages, jobs, info });
  if (remote.length) stop(remote);
  console.log(`Target: ${STAGING_DATABASE} (${info.uuid || info.database_id}), the staging database. Production is not touched.\n`);

  const plan = planRewrite(query(READ_CONTACTS_SQL), to);
  const stale = query(STALE_INDEX_SQL);
  const waiting = query(WAITING_SQL)[0]?.waiting ?? 0;
  console.log(report(plan, { waiting, stale: stale.length }));
  const transactions = [...rewriteTransactions(plan.changes), ...refreshTransactions(stale.filter((row) => !plan.changes.some((change) => change.id === row.id && change.tenantId === row.tenantId)))];
  if (!apply) {
    console.log(`\nDry run: nothing was changed. ${transactions.length ? `Run again with --apply to make the change (${transactions.length} step${transactions.length === 1 ? '' : 's'}).` : 'Nothing to do.'}`);
    return;
  }
  if (!transactions.length) {
    console.log('\nNothing to change.');
    return;
  }

  const folder = mkdtempSync(join(tmpdir(), 'staging-rewrite-'));
  transactions.forEach((transaction, index) => {
    const file = join(folder, `${String(index + 1).padStart(3, '0')}.sql`);
    writeFileSync(file, transactionSql(transaction));
    console.log(`\nStep ${index + 1} of ${transactions.length}: ${transaction.refresh ? 'refresh the lead index for' : 'rewrite'} ${transaction.count} contacts (tenant ${transaction.tenantId}).`);
    wrangler(['d1', 'execute', ...WRANGLER_TARGET, '--file', file, '--yes'], { json: false });
  });

  const after = planRewrite(query(READ_CONTACTS_SQL), to);
  const staleAfter = query(STALE_INDEX_SQL).length;
  console.log(`\nDone. Still to change: ${after.changes.length}. Lead index out of step: ${staleAfter}. Already rewritten: ${after.kept}.`);
  if (after.changes.length || staleAfter) console.log('Some contacts changed while this ran, or a step did not finish. Run the same command again.');
  console.log('Testers: reload the staging site (or sign out and in) to see the new addresses straight away. Browsers that were open pick them up on their next sync.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}
