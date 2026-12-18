#!/usr/bin/env node
/**
 * Copies the staging database from the production Cloudflare account, where it was first created (11 Dec 2026), to
 * nexus-scrm-staging in the staging account (named "staging" in the dashboard). Run once, by the owner, signed in to Wrangler.
 *
 *   npm run staging:move-db -- --from <production account id> --to <staging account id>            dry run: counts only
 *   npm run staging:move-db -- --from <production account id> --to <staging account id> --apply    make the copy
 *
 * Before it: create nexus-scrm-staging in the staging account, paste its id in both Wrangler files, and apply the
 * migrations there (README, Staging, "Moving staging to its own account").
 *
 * What it checks first, and refuses otherwise:
 * - the two account ids differ, and `npm run check:staging` passes;
 * - the database it reads is the old staging database (its id is in RETIRED_STAGING_IDS), never production's;
 * - the database it writes is the staging id in wrangler.toml [env.preview], in the staging account;
 * - the new database has every table and column of the old one (migrations applied) and holds no rows yet.
 *
 * It only reads the old database. It copies every table row by row, in the order the tables were created, except
 * Cloudflare's and SQLite's own tables, d1_migrations (the new database has its own from the migrations) and the
 * search table lead_fts, which it rebuilds from lead_index afterwards (D1 cannot export a database with such a table,
 * which is why this script exists). Then it compares the row counts. It prints table names and counts, never rows.
 * The copy passes through a private temporary folder, deleted at the end.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RETIRED_STAGING_IDS, STAGING_DATABASE, checkStagingConfig, tomlBlocks } from './check-staging-config.mjs';
import { wranglerRows } from './staging-rewrite-emails.mjs';
import { MAX_STATEMENT_BYTES } from './staging-rewrite-plan.mjs';

/** The old staging database, in the production account. Found by name there: the config no longer lists it. */
export const SOURCE_TARGET = [STAGING_DATABASE, '--remote'];
/** The new staging database, through the staging binding: the id in wrangler.toml [env.preview]. */
export const DESTINATION_TARGET = [STAGING_DATABASE, '--remote', '--env', 'preview'];
export const OLD_STAGING_ID = RETIRED_STAGING_IDS[0];
export const PAGE_ROWS = 500;
/** Statements per .sql file sent to the new database. */
export const STATEMENTS_PER_FILE = 50;
/** Search tables are rebuilt, not copied. Only lead_fts exists; any other one stops the copy. */
export const REBUILD = {
  lead_fts: 'INSERT INTO lead_fts (rowid, tenant, name, company_name, email, title) SELECT rid, tenant_id, name, company_name, email, title FROM lead_index',
};
export const TABLES_SQL = "SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY rowid";
export const MIGRATIONS_SQL = 'SELECT name FROM d1_migrations';

const ACCOUNT = /^[0-9a-f]{32}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lower = (value) => String(value || '').toLowerCase();
export const quoteName = (name) => `"${String(name).replace(/"/g, '""')}"`;

/** Why these account ids cannot be used; empty when they can. */
export function accountProblems({ from, to }) {
  const problems = [];
  if (!ACCOUNT.test(from || '')) problems.push('--from must be the production account id (32 hex characters, from the dashboard\'s account home).');
  if (!ACCOUNT.test(to || '')) problems.push('--to must be the staging account id (the account named "staging", 32 hex characters).');
  if (ACCOUNT.test(from || '') && lower(from) === lower(to)) problems.push('--from and --to are the same account. Staging moves from the production account to the staging account.');
  return problems;
}

/**
 * Why the copy must not run between these two databases; empty when it may. `source` and `destination` are what
 * `wrangler d1 info` printed for each (their uuid), or null before they are asked.
 */
export function databaseProblems({ pages, jobs, source = null, destination = null }) {
  const problems = checkStagingConfig({ pages, jobs });
  const site = tomlBlocks(pages);
  const production = lower(site.get('d1_databases')?.[0]?.database_id);
  const configured = lower(site.get('env.preview.d1_databases')?.[0]?.database_id);
  if (source) {
    const id = lower(source.uuid || source.database_id);
    if (!id) problems.push('Wrangler did not say which database the old staging database is.');
    else if (id === production) problems.push('The database to read is the production database. Refusing.');
    else if (!RETIRED_STAGING_IDS.includes(id)) problems.push(`The database to read is ${id}, not the old staging database (${OLD_STAGING_ID}). Refusing.`);
  }
  if (destination) {
    const id = lower(destination.uuid || destination.database_id);
    if (!id) problems.push('Wrangler did not say which database the new staging database is.');
    else if (id === production) problems.push('The database to write is the production database. Refusing.');
    else if (id !== configured) problems.push(`The database to write is ${id}, not the staging id in wrangler.toml (${configured}). Refusing.`);
  }
  return problems;
}

/** Which tables are copied and which are rebuilt, from the old database's sqlite_master. */
export function copyPlan(tables) {
  const virtual = tables.filter((table) => /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(table.sql || '')).map((table) => table.name);
  const unknown = virtual.filter((name) => !REBUILD[name]);
  if (unknown.length) throw new Error(`Search tables this script cannot rebuild: ${unknown.join(', ')}. Add them to REBUILD first.`);
  const skip = (name) => /^(sqlite_|_cf_)/i.test(name) || name === 'd1_migrations'
    || virtual.some((table) => name === table || name.startsWith(`${table}_`));
  return { copy: tables.map((table) => table.name).filter((name) => !skip(name)), rebuild: virtual };
}

/** A value as SQL. The schema has text, integer and real columns only; anything else stops the copy. */
export function sqlValue(value) {
  if (value == null) return 'NULL';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string') return `'${value.replace(/'/g, "''")}'`;
  throw new Error(`A value of type ${Array.isArray(value) ? 'blob' : typeof value} cannot be copied.`);
}

/** The ORDER BY that pages a table stably: its primary key, in key order. */
export function orderBy(columns) {
  const keys = columns.filter((column) => Number(column.pk) > 0).sort((a, b) => a.pk - b.pk).map((column) => quoteName(column.name));
  return keys.length ? keys.join(', ') : 'rowid';
}

export const pageSql = (table, columns, offset) =>
  `SELECT * FROM ${quoteName(table)} ORDER BY ${orderBy(columns)} LIMIT ${PAGE_ROWS} OFFSET ${offset}`;
export const countSql = (table) => `SELECT COUNT(*) AS n FROM ${quoteName(table)}`;
export const columnsSql = (table) => `PRAGMA table_info(${quoteName(table)})`;

/** INSERT statements for these rows, several rows each, every one under D1's statement size limit. */
export function insertStatements(table, columnNames, rows) {
  const head = `INSERT INTO ${quoteName(table)} (${columnNames.map(quoteName).join(', ')}) VALUES `;
  const statements = [];
  let values = [];
  let size = head.length;
  for (const row of rows) {
    const tuple = `(${columnNames.map((name) => sqlValue(row[name])).join(', ')})`;
    const bytes = Buffer.byteLength(tuple) + 2;
    if (Buffer.byteLength(head) + bytes > MAX_STATEMENT_BYTES) throw new Error(`One row of ${table} is larger than D1 accepts in one statement.`);
    if (values.length && size + bytes > MAX_STATEMENT_BYTES) {
      statements.push(`${head}${values.join(', ')};`);
      values = [];
      size = head.length;
    }
    values.push(tuple);
    size += bytes;
  }
  if (values.length) statements.push(`${head}${values.join(', ')};`);
  return statements;
}

/**
 * What stops the copy once both databases have been looked at: the new one lacks a table or column (migrations not
 * applied), already holds rows, or has not applied a migration the old one has.
 */
export function readinessProblems({ tables }) {
  const problems = [];
  for (const table of tables) {
    if (!table.destinationColumns.length) {
      problems.push(`The new database has no table ${table.name}. Apply the migrations there first (npm run db:migrate:staging).`);
      continue;
    }
    const missing = table.sourceColumns.filter((name) => !table.destinationColumns.includes(name));
    if (missing.length) problems.push(`The new database's ${table.name} lacks ${missing.join(', ')}. Apply the migrations there first.`);
    if (table.destinationCount > 0) problems.push(`The new database already has ${table.destinationCount} row${table.destinationCount === 1 ? '' : 's'} in ${table.name}. It must be empty: the copy never writes over data.`);
  }
  return problems;
}

export function migrationProblems({ source, destination }) {
  const missing = source.filter((name) => !destination.includes(name));
  return missing.length ? [`The new database has not applied ${missing.join(', ')}. Run npm run db:migrate:staging against the staging account first.`] : [];
}

/** What the dry run prints: table names and row counts only. */
export function report(tables, rebuild) {
  const width = Math.max(...tables.map((table) => table.name.length), 5);
  const lines = tables.map((table) => `  ${table.name.padEnd(width)}  ${String(table.sourceCount).padStart(7)} row${table.sourceCount === 1 ? '' : 's'}`);
  const total = tables.reduce((sum, table) => sum + table.sourceCount, 0);
  return [`Rows to copy (${total} in all):`, ...lines, ...rebuild.map((name) => `  ${name.padEnd(width)}  rebuilt from lead_index afterwards`)].join('\n');
}

/**
 * Looks at both databases and, with apply, copies. `source` and `destination` each have query(sql) → rows and
 * executeFile(path); the command line wires them to Wrangler, a check can wire them to local databases.
 */
export async function moveDatabase({ source, destination, apply = false, log = console.log, folder = null }) {
  const migrations = migrationProblems({
    source: source.query(MIGRATIONS_SQL).map((row) => row.name),
    destination: destination.query(MIGRATIONS_SQL).map((row) => row.name),
  });
  if (migrations.length) return { problems: migrations };
  const plan = copyPlan(source.query(TABLES_SQL));
  const tables = plan.copy.map((name) => {
    const columns = source.query(columnsSql(name));
    const destinationColumns = destination.query(columnsSql(name)).map((column) => column.name);
    return {
      name,
      columns,
      sourceColumns: columns.map((column) => column.name),
      destinationColumns,
      sourceCount: Number(source.query(countSql(name))[0]?.n ?? 0),
      destinationCount: destinationColumns.length ? Number(destination.query(countSql(name))[0]?.n ?? 0) : 0,
    };
  });
  const problems = readinessProblems({ tables });
  if (problems.length) return { problems };
  log(report(tables, plan.rebuild));
  if (!apply) return { problems: [], copied: false };

  const work = folder ?? mkdtempSync(join(tmpdir(), 'staging-move-'));
  try {
    let file = 0;
    const send = (statements) => {
      for (let start = 0; start < statements.length; start += STATEMENTS_PER_FILE) {
        const path = join(work, `${String(++file).padStart(5, '0')}.sql`);
        writeFileSync(path, `${statements.slice(start, start + STATEMENTS_PER_FILE).join('\n')}\n`, { mode: 0o600 });
        destination.executeFile(path);
        rmSync(path, { force: true });
      }
    };
    for (const table of tables) {
      if (!table.sourceCount) continue;
      log(`Copying ${table.name} (${table.sourceCount} row${table.sourceCount === 1 ? '' : 's'})...`);
      for (let offset = 0; offset < table.sourceCount; offset += PAGE_ROWS) {
        send(insertStatements(table.name, table.sourceColumns, source.query(pageSql(table.name, table.columns, offset))));
      }
    }
    for (const name of plan.rebuild) {
      log(`Rebuilding ${name}...`);
      send([`${REBUILD[name]};`]);
    }
  } finally {
    if (!folder) rmSync(work, { recursive: true, force: true });
  }

  const mismatched = tables
    .map((table) => ({ name: table.name, want: table.sourceCount, got: Number(destination.query(countSql(table.name))[0]?.n ?? 0) }))
    .filter((table) => table.want !== table.got);
  const index = Number(destination.query(countSql('lead_index'))[0]?.n ?? 0);
  const search = plan.rebuild.includes('lead_fts') ? Number(destination.query(countSql('lead_fts'))[0]?.n ?? 0) : index;
  const after = mismatched.map((table) => `${table.name}: ${table.want} in the old database, ${table.got} in the new one.`);
  if (search !== index) after.push(`lead_fts has ${search} rows, lead_index ${index}.`);
  return { problems: after, copied: true };
}

const option = (args, name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);

/** Runs Wrangler against one account. The account id goes in the environment, never on screen. */
function wrangler(account, args, { json = true } = {}) {
  return execFileSync('npx', ['wrangler', ...args, ...(json ? ['--json'] : [])], {
    encoding: 'utf8',
    env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: account },
    stdio: json ? ['inherit', 'pipe', 'inherit'] : ['inherit', 'ignore', 'inherit'],
    maxBuffer: 256 * 1024 * 1024,
  });
}

/** One database through Wrangler: queries read as rows, files sent with --yes. */
export function wranglerDatabase(account, target) {
  return {
    query: (sql) => wranglerRows(wrangler(account, ['d1', 'execute', ...target, '--command', sql])),
    executeFile: (path) => wrangler(account, ['d1', 'execute', ...target, '--file', path, '--yes'], { json: false }),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const from = option(args, '--from');
  const to = option(args, '--to');
  const apply = args.includes('--apply');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const pages = readFileSync(join(root, 'wrangler.toml'), 'utf8');
  const jobs = readFileSync(join(root, 'jobs/wrangler.toml'), 'utf8');
  const stop = (problems) => {
    console.error(`Refused:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    process.exit(1);
  };

  const accounts = accountProblems({ from, to });
  if (accounts.length) stop(accounts);
  const local = databaseProblems({ pages, jobs });
  if (local.length) stop(local);
  const sourceInfo = JSON.parse(wrangler(from, ['d1', 'info', ...SOURCE_TARGET.filter((arg) => arg !== '--remote')]));
  const destinationInfo = JSON.parse(wrangler(to, ['d1', 'info', STAGING_DATABASE, '--env', 'preview']));
  const remote = databaseProblems({ pages, jobs, source: sourceInfo, destination: destinationInfo });
  if (remote.length) stop(remote);
  console.log(`From: ${STAGING_DATABASE} in the production account (${lower(sourceInfo.uuid)}), read only.`);
  console.log(`To:   ${STAGING_DATABASE} in the staging account (${lower(destinationInfo.uuid)}).\n`);

  const result = await moveDatabase({
    source: wranglerDatabase(from, SOURCE_TARGET),
    destination: wranglerDatabase(to, DESTINATION_TARGET),
    apply,
  });
  if (result.problems.length) stop(result.problems);
  if (!result.copied) {
    console.log('\nDry run: nothing was changed. Run again with --apply to make the copy.');
    return;
  }
  console.log('\nDone: every table has the same number of rows in both databases, and search is rebuilt.');
  console.log('The old database is unchanged. Delete it only after staging has been checked in its new account.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
