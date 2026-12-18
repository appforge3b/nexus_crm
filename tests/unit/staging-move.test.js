import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  DESTINATION_TARGET, OLD_STAGING_ID, SOURCE_TARGET, accountProblems, copyPlan, databaseProblems, insertStatements, moveDatabase,
  orderBy, sqlValue,
} from '../../scripts/staging-move-db.mjs';
import { MAX_STATEMENT_BYTES } from '../../scripts/staging-rewrite-plan.mjs';

const root = resolve(import.meta.dirname, '../..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const NEW_ID = '7c6b5a49-3827-4615-a4b3-c2d1e0f9a8b7';
const PRODUCTION_ID = 'ccc3289e-2943-4021-a611-7beb94122321';
const withId = (text) => text.replace(/(database_name = "nexus-scrm-staging"[^]*?database_id = ")[^"]*"/, `$1${NEW_ID}"`);
const pages = withId(read('wrangler.toml'));
const jobs = withId(read('jobs/wrangler.toml'));
const scripts = JSON.parse(read('package.json')).scripts;
const PROD_ACCOUNT = 'a'.repeat(32);
const STAGING_ACCOUNT = 'b'.repeat(32);

/** A database with the repository's migrations applied, as Wrangler would leave it (d1_migrations included). */
function migrated(upTo = Infinity) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT)');
  const files = readdirSync(resolve(root, 'migrations')).filter((name) => name.endsWith('.sql')).sort().slice(0, upTo);
  for (const name of files) {
    db.exec(read(`migrations/${name}`));
    db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run(name);
  }
  return db;
}
/** The same shape the script gets from Wrangler: query(sql) → rows, executeFile(path). */
const wrap = (db) => ({
  query: (sql) => db.prepare(sql).all().map((row) => ({ ...row })),
  executeFile: (path) => db.exec(readFileSync(path, 'utf8')),
});

function seed(db) {
  db.exec(`
    INSERT INTO tenants (id, name, slug, created_at) VALUES ('t1', 'Clinic O''Brien & Zoë 東京', 'obrien', '2026-12-11');
    INSERT INTO users (id, google_sub, email, created_at) VALUES ('u1', 'g1', 'a@getnext.website', '2026-12-11');
    INSERT INTO memberships (tenant_id, user_id, role, created_at) VALUES ('t1', 'u1', 'owner', '2026-12-11');
    INSERT INTO mailboxes (id, tenant_id, user_id, email, token_enc, ramp_start, created_at) VALUES ('m1', 't1', 'u1', 'a@getnext.website', 'enc', '2026-12-11', '2026-12-11');
    INSERT INTO lead_tags (tenant_id, tag_id, contact_id) VALUES ('t1', 'x', 'c1');`);
  const record = db.prepare("INSERT INTO records (tenant_id, collection, id, data, seq, updated_at) VALUES ('t1', 'contacts', ?, ?, ?, '2026-12-11')");
  const lead = db.prepare("INSERT INTO lead_index (rid, tenant_id, contact_id, name, email, company_name, score) VALUES (?, 't1', ?, ?, ?, ?, ?)");
  for (let i = 1; i <= 1100; i += 1) {
    record.run(`c${i}`, JSON.stringify({ name: `Name ${i}`, note: 'line1\nline2 "q" \'s', big: i === 7 ? 'x'.repeat(60_000) : null }), i);
    lead.run(i, `c${i}`, `Name ${i}`, `lead${i}@getnext.website`, i % 2 ? 'Orchard Dental' : 'Maple Clinic', i % 7);
  }
  // The search table has carried the workspace since migration 0012; an older database has it without.
  const withTenant = db.prepare('PRAGMA table_info(lead_fts)').all().some((column) => column.name === 'tenant');
  db.exec(withTenant
    ? 'INSERT INTO lead_fts (rowid, tenant, name, company_name, email, title) SELECT rid, tenant_id, name, company_name, email, title FROM lead_index'
    : 'INSERT INTO lead_fts (rowid, name, company_name, email, title) SELECT rid, name, company_name, email, title FROM lead_index');
}

const dump = (db, table) => db.prepare(`SELECT * FROM "${table}" ORDER BY ${orderBy(db.prepare(`PRAGMA table_info("${table}")`).all())}`).all();

describe('which databases and accounts the move may touch', () => {
  it('needs two different account ids', () => {
    expect(accountProblems({ from: PROD_ACCOUNT, to: STAGING_ACCOUNT })).toEqual([]);
    expect(accountProblems({ from: PROD_ACCOUNT, to: PROD_ACCOUNT })[0]).toMatch(/the same account/);
    expect(accountProblems({ from: 'nope', to: null })).toHaveLength(2);
  });

  it('reads the old staging database by name in the old account, and writes through the staging binding', () => {
    expect(SOURCE_TARGET).toEqual(['nexus-scrm-staging', '--remote']);
    expect(DESTINATION_TARGET).toEqual(['nexus-scrm-staging', '--remote', '--env', 'preview']);
    expect(OLD_STAGING_ID).toBe('2a732d77-d186-4e50-9b5d-63331891e942');
    expect(scripts['staging:move-db']).toBe('node scripts/staging-move-db.mjs');
  });

  it('refuses to read anything but the old staging database, and to write anything but the new one', () => {
    expect(databaseProblems({ pages, jobs, source: { uuid: OLD_STAGING_ID }, destination: { uuid: NEW_ID } })).toEqual([]);
    expect(databaseProblems({ pages, jobs, source: { uuid: PRODUCTION_ID } })[0]).toMatch(/production database/);
    expect(databaseProblems({ pages, jobs, source: { uuid: NEW_ID } })[0]).toMatch(/not the old staging database/);
    expect(databaseProblems({ pages, jobs, destination: { uuid: PRODUCTION_ID } })[0]).toMatch(/production database/);
    expect(databaseProblems({ pages, jobs, destination: { uuid: OLD_STAGING_ID } })[0]).toMatch(/not the staging id in wrangler.toml/);
    expect(databaseProblems({ pages, jobs, source: {}, destination: {} })).toHaveLength(2);
  });

  it('refuses while the config still has the placeholder or points at the old database', () => {
    const placeholder = (text) => text.replace(NEW_ID, 'PASTE-NEXUS-SCRM-STAGING-DATABASE-ID-HERE');
    expect(databaseProblems({ pages: placeholder(pages), jobs: placeholder(jobs) }).join('\n')).toMatch(/placeholder/);
    expect(databaseProblems({ pages: pages.replace(NEW_ID, OLD_STAGING_ID), jobs: jobs.replace(NEW_ID, OLD_STAGING_ID) }).join('\n')).toMatch(/old staging database/);
  });
});

describe('planning the copy', () => {
  it('copies the real tables in creation order and rebuilds the search table', () => {
    const plan = copyPlan(wrap(migrated()).query("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY rowid"));
    expect(plan.rebuild).toEqual(['lead_fts']);
    expect(plan.copy[0]).toBe('tenants');
    expect(plan.copy).toContain('records');
    expect(plan.copy.some((name) => name.startsWith('lead_fts') || name.startsWith('sqlite_') || name === 'd1_migrations')).toBe(false);
    expect(plan.copy.indexOf('tenants')).toBeLessThan(plan.copy.indexOf('mail_messages'));
  });

  it('stops on a search table it does not know how to rebuild', () => {
    expect(() => copyPlan([{ name: 'other_fts', sql: 'CREATE VIRTUAL TABLE other_fts USING fts5(a)' }])).toThrow(/cannot rebuild: other_fts/);
  });

  it('writes values as SQL, and refuses blobs', () => {
    expect(sqlValue(null)).toBe('NULL');
    expect(sqlValue(3)).toBe('3');
    expect(sqlValue("it's")).toBe("'it''s'");
    expect(() => sqlValue([1, 2])).toThrow(/blob/);
  });

  it('keeps every statement under D1\'s size limit', () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, data: 'y'.repeat(9_000) }));
    const statements = insertStatements('records', ['id', 'data'], rows);
    expect(statements.length).toBeGreaterThan(1);
    expect(statements.every((statement) => Buffer.byteLength(statement) <= MAX_STATEMENT_BYTES)).toBe(true);
    expect(() => insertStatements('records', ['data'], [{ data: 'z'.repeat(MAX_STATEMENT_BYTES) }])).toThrow(/larger than D1 accepts/);
  });
});

describe('the copy itself', () => {
  it('copies every row exactly, rebuilds search and leaves the old database as it was', async () => {
    const old = migrated();
    seed(old);
    const before = dump(old, 'records');
    const fresh = migrated();
    const lines = [];
    const dry = await moveDatabase({ source: wrap(old), destination: wrap(fresh), log: (line) => lines.push(line) });
    expect(dry).toEqual({ problems: [], copied: false });
    expect(lines.join('\n')).toMatch(/records\s+1100 rows/);
    expect(lines.join('\n')).not.toContain('Name 1');
    expect(dump(fresh, 'records')).toEqual([]);

    const done = await moveDatabase({ source: wrap(old), destination: wrap(fresh), apply: true, log: () => {} });
    expect(done).toEqual({ problems: [], copied: true });
    for (const table of ['tenants', 'users', 'memberships', 'mailboxes', 'records', 'lead_index', 'lead_tags']) {
      expect(dump(fresh, table)).toEqual(dump(old, table));
    }
    expect(fresh.prepare("SELECT COUNT(*) AS n FROM lead_fts WHERE lead_fts MATCH 'orchard'").get().n).toBe(550);
    expect(dump(old, 'records')).toEqual(before);
  });

  it('never writes over data, and needs the migrations applied first', async () => {
    const old = migrated();
    seed(old);
    const used = migrated();
    used.exec("INSERT INTO tenants (id, name, slug, created_at) VALUES ('x', 'X', 'x', '2026-12-12')");
    const refused = await moveDatabase({ source: wrap(old), destination: wrap(used), apply: true, log: () => {} });
    expect(refused.problems).toEqual([expect.stringContaining('already has 1 row in tenants')]);

    const behind = migrated(8);
    const notMigrated = await moveDatabase({ source: wrap(old), destination: wrap(behind), apply: true, log: () => {} });
    expect(notMigrated.problems[0]).toMatch(/has not applied 0009_mail_go_live.sql/);
  });

  it('copies from an old database that is a migration behind', async () => {
    const old = migrated(8);
    seed(old);
    const fresh = migrated();
    const done = await moveDatabase({ source: wrap(old), destination: wrap(fresh), apply: true, log: () => {} });
    expect(done.problems).toEqual([]);
    expect(fresh.prepare('SELECT approved_live FROM mail_messages').all()).toEqual([]);
    expect(dump(fresh, 'mailboxes')[0].first_sent_at).toBeNull();
  });
});
