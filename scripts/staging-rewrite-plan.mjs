/**
 * The pure part of scripts/staging-rewrite-emails.mjs: which staging leads get which test address, and the SQL that
 * makes the change the way the app itself does. Kept apart from the command so the worker tests can run the same
 * statements against a real D1 database.
 *
 * The change follows the app's own bulk write (cascadeLeads in server/leads.js): per tenant, one transaction that
 * bumps the tenant's sync counter, rewrites `email` (and `updatedAt`) inside each contact's record JSON with a new
 * version and the new sequence number, and then refreshes the lead tables (lead_index, lead_fts and the rest) for
 * exactly those contacts with the app's own statements (indexStatements in server/lead-index.js). Signed-in browsers
 * see the new versions on their next sync, as they would after any other bulk change.
 */
import { indexStatements } from '../server/lead-index.js';

/** Contacts per statement and per transaction: small enough for D1's statement size, large enough to be quick. */
export const ROWS_PER_STATEMENT = 200;
export const ROWS_PER_TRANSACTION = 1000;
// D1 refuses a single SQL statement over about 100 KB; with ids inlined, every statement here stays well under it.
export const MAX_STATEMENT_BYTES = 100_000;
export const UPDATED_BY = 'script:staging-rewrite-emails';
export const MIN_DIGITS = 4;

/** Every live contact, with what the plan needs. Run against the staging database (see the command). */
export const READ_CONTACTS_SQL = `SELECT tenant_id AS tenantId, id, version, json_extract(data, '$.email') AS email,
  json_extract(data, '$.createdAt') AS createdAt
  FROM records WHERE collection = 'contacts' AND deleted = 0`;
/** Emails approved and not yet sent: they carry the old address. */
export const WAITING_SQL = "SELECT COUNT(*) AS waiting FROM mail_messages WHERE status IN ('scheduled', 'sending')";

/** "test.nexus2027@gmail.com" → { local: 'test.nexus2027', domain: 'gmail.com' }, or null for anything else. */
export function splitBase(address) {
  const value = String(address ?? '').trim().toLowerCase();
  const match = /^([a-z0-9._%-]+)@((?:[a-z0-9-]+\.)+[a-z]{2,63})$/.exec(value);
  return match ? { local: match[1], domain: match[2] } : null;
}

/** The number in an address already rewritten to `base` (test.nexus2027+0007@gmail.com → 7), or null. */
export function numberOf(email, base) {
  const value = String(email ?? '').trim().toLowerCase();
  const match = new RegExp(`^${base.local.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\+(\\d+)@${base.domain.replace(/\./g, '\\.')}$`).exec(value);
  return match ? Number(match[1]) : null;
}

export const testAddress = (base, number) => `${base.local}+${String(number).padStart(MIN_DIGITS, '0')}@${base.domain}`;

/**
 * Which contacts change, in a stable order (created date, then tenant and id), numbered across the whole staging
 * database so every address is unique. Contacts with no email are left blank. Contacts already rewritten keep their
 * address; a number used twice keeps the first and the later one gets a new number. New ones continue after the
 * highest number in use, so running it again changes nothing, and after an import it numbers only the new leads.
 */
export function planRewrite(contacts, to) {
  const base = splitBase(to);
  if (!base) throw new Error(`"${to}" is not an email address`);
  const ordered = [...contacts].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
    || String(a.tenantId).localeCompare(String(b.tenantId)) || String(a.id).localeCompare(String(b.id)));
  const used = new Set();
  const pending = [];
  let blank = 0;
  let kept = 0;
  for (const contact of ordered) {
    const email = String(contact.email ?? '').trim();
    if (!email) {
      blank += 1;
      continue;
    }
    const number = numberOf(email, base);
    if (number != null && !used.has(number)) {
      used.add(number);
      kept += 1;
      continue;
    }
    pending.push(contact);
  }
  let next = Math.max(0, ...used) + 1;
  const changes = pending.map((contact) => {
    while (used.has(next)) next += 1;
    used.add(next);
    return { tenantId: contact.tenantId, id: contact.id, version: contact.version, from: String(contact.email).trim(), to: testAddress(base, next) };
  });
  return { base, changes, blank, kept, total: contacts.length };
}

/** "jane.doe@acme.example" → "j*******@a***.example": enough to recognise a row, not enough to read the address. */
export function maskEmail(email) {
  const value = String(email ?? '');
  const at = value.lastIndexOf('@');
  if (at < 1) return value ? `${value[0]}***` : '';
  const local = value.slice(0, at);
  const [first, ...rest] = value.slice(at + 1).split('.');
  return `${local[0]}${'*'.repeat(Math.max(3, local.length - 1))}@${first[0]}${'*'.repeat(Math.max(3, first.length - 1))}.${rest.join('.')}`;
}

/** Records a statement the way D1 would run it, so the app's own statement builders can be reused here. */
const recorder = () => ({ prepare: (sql) => ({ bind: (...params) => ({ sql, params }) }) });

const UPDATE_EMAILS = `UPDATE records SET
    data = json_set(data, '$.email', (SELECT json_extract(j.value, '$.e') FROM json_each(?4) AS j WHERE json_extract(j.value, '$.i') = records.id), '$.updatedAt', ?2),
    version = version + 1, seq = (SELECT seq FROM tenants WHERE id = ?1), updated_at = ?2, updated_by = ?3
  WHERE tenant_id = ?1 AND collection = 'contacts' AND deleted = 0
    AND EXISTS (SELECT 1 FROM json_each(?4) AS j WHERE json_extract(j.value, '$.i') = records.id
      AND json_extract(j.value, '$.v') = records.version AND json_extract(j.value, '$.o') = json_extract(records.data, '$.email'))`;
// The EXISTS: a contact is only changed if it is still at the version and the address that were read. Anything a
// person changed in between is left alone, and the next run picks it up.

/**
 * The transactions for a plan: per tenant, groups of ROWS_PER_TRANSACTION contacts, each a list of { sql, params }:
 * bump the sync counter, rewrite the emails, refresh the lead tables for those contacts.
 */
export function rewriteTransactions(changes, now = new Date()) {
  const db = recorder();
  const stamp = now.toISOString();
  const byTenant = new Map();
  for (const change of changes) {
    if (!byTenant.has(change.tenantId)) byTenant.set(change.tenantId, []);
    byTenant.get(change.tenantId).push(change);
  }
  const transactions = [];
  for (const [tenantId, list] of byTenant) {
    for (let start = 0; start < list.length; start += ROWS_PER_TRANSACTION) {
      const part = list.slice(start, start + ROWS_PER_TRANSACTION);
      const statements = [db.prepare('UPDATE tenants SET seq = seq + 1 WHERE id = ?1').bind(tenantId)];
      for (let at = 0; at < part.length; at += ROWS_PER_STATEMENT) {
        const rows = part.slice(at, at + ROWS_PER_STATEMENT).map((change) => ({ i: change.id, v: change.version, o: change.from, e: change.to }));
        statements.push(db.prepare(UPDATE_EMAILS).bind(tenantId, stamp, UPDATED_BY, JSON.stringify(rows)));
      }
      statements.push(...indexStatements(db, tenantId, { contactIds: part.map((change) => change.id) }));
      transactions.push({ tenantId, count: part.length, statements });
    }
  }
  return transactions;
}

/** A SQL literal: a quoted string (quotes doubled), a number, or NULL. */
export function sqlLiteral(value) {
  if (value == null) return 'NULL';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? '1' : '0';
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** One statement with its ?N placeholders filled in, for a .sql file. */
export function inlineStatement({ sql, params }) {
  return sql.replace(/\?(\d+)/g, (_, index) => {
    const position = Number(index) - 1;
    if (position < 0 || position >= params.length) throw new Error(`No value for ?${index}`);
    return sqlLiteral(params[position]);
  }).replace(/\s+/g, ' ').trim();
}

/**
 * Contacts whose lead index no longer shows the address in their record, for example because a run stopped after the
 * records were written and before the index was refreshed. Every run refreshes these too, so a run that stopped
 * part way is put right by running it again.
 */
export const STALE_INDEX_SQL = `SELECT r.tenant_id AS tenantId, r.id FROM records r
  LEFT JOIN lead_index l ON l.tenant_id = r.tenant_id AND l.contact_id = r.id
  WHERE r.collection = 'contacts' AND r.deleted = 0
    AND (l.contact_id IS NULL OR l.email != lower(trim(COALESCE(json_extract(r.data, '$.email'), ''))))`;

/** Transactions that only refresh the lead tables for these contacts, with the app's own statements. */
export function refreshTransactions(rows) {
  const db = recorder();
  const byTenant = new Map();
  for (const row of rows) {
    if (!byTenant.has(row.tenantId)) byTenant.set(row.tenantId, []);
    byTenant.get(row.tenantId).push(row.id);
  }
  const transactions = [];
  for (const [tenantId, ids] of byTenant) {
    for (let start = 0; start < ids.length; start += ROWS_PER_TRANSACTION) {
      const part = ids.slice(start, start + ROWS_PER_TRANSACTION);
      transactions.push({ tenantId, count: part.length, refresh: true, statements: indexStatements(db, tenantId, { contactIds: part }) });
    }
  }
  return transactions;
}

/**
 * One .sql file per transaction. D1 does not take BEGIN/COMMIT in SQL, so a file is not all-or-nothing; every
 * statement is safe to run again, and the next run refreshes the index for anything a stopped run left behind.
 */
export function transactionSql(transaction) {
  return `${transaction.statements.map((statement) => `${inlineStatement(statement)};`).join('\n')}\n`;
}
