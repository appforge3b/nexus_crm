import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addressProblem, report, targetProblems, wranglerRows, WRANGLER_TARGET } from '../../scripts/staging-rewrite-emails.mjs';
import {
  MAX_STATEMENT_BYTES, inlineStatement, maskEmail, numberOf, planRewrite, rewriteTransactions, splitBase, sqlLiteral,
} from '../../scripts/staging-rewrite-plan.mjs';

const read = (path) => readFileSync(resolve(import.meta.dirname, '../..', path), 'utf8');
const STAGING_ID = '7c6b5a49-3827-4615-a4b3-c2d1e0f9a8b7';
/** The committed files with a real-looking staging id, so these tests do not depend on the one pasted there. */
const withId = (text) => text.replace(/(database_name = "nexus-scrm-staging"[^]*?database_id = ")[^"]*"/, `$1${STAGING_ID}"`);
const pages = withId(read('wrangler.toml'));
const jobs = withId(read('jobs/wrangler.toml'));
const scripts = JSON.parse(read('package.json')).scripts;
const PRODUCTION_ID = 'ccc3289e-2943-4021-a611-7beb94122321';

describe('who the rewrite may touch', () => {
  it('runs only against the staging database, through the staging binding', () => {
    expect(WRANGLER_TARGET).toEqual(['nexus-scrm-staging', '--remote', '--env', 'preview']);
    expect(scripts['staging:rewrite-emails']).toBe('node scripts/staging-rewrite-emails.mjs');
    expect(targetProblems({ pages, jobs })).toEqual([]);
    expect(targetProblems({ pages, jobs, info: { uuid: STAGING_ID } })).toEqual([]);
  });

  it('refuses when Cloudflare reports another database, or the production one', () => {
    expect(targetProblems({ pages, jobs, info: { uuid: PRODUCTION_ID } }).join('\n')).toMatch(/not the staging id[^]*has the production id/);
    expect(targetProblems({ pages, jobs, info: { uuid: '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0' } })[0]).toMatch(/not the staging id in wrangler.toml/);
    expect(targetProblems({ pages, jobs, info: {} })).toEqual(['Wrangler did not say which database nexus-scrm-staging is.']);
  });

  it('refuses when the config points staging at production or lacks a staging database', () => {
    const toProduction = pages.replace(STAGING_ID, PRODUCTION_ID);
    expect(targetProblems({ pages: toProduction, jobs: jobs.replace(STAGING_ID, PRODUCTION_ID) }).join('\n')).toMatch(/production/);
    const renamed = pages.replace('database_name = "nexus-scrm-staging"', 'database_name = "nexus-scrm"');
    expect(targetProblems({ pages: renamed, jobs }).join('\n')).toMatch(/must bind nexus-scrm-staging/);
  });

  it('refuses a --to address that staging would not send to', () => {
    expect(addressProblem({ pages, to: 'test.nexus2027@gmail.com' })).toBe('');
    expect(addressProblem({ pages, to: 'someone.else@gmail.com' })).toMatch(/is not on STAGING_SEND_TO/);
    expect(addressProblem({ pages, to: 'test.nexus2027+1@gmail.com' })).toMatch(/without a \+tag/);
    expect(addressProblem({ pages, to: '' })).toMatch(/must be one email address/);
  });
});

describe('planning the rewrite', () => {
  const base = splitBase('test.nexus2027@gmail.com');
  const lead = (id, email, createdAt = '2026-12-01T00:00:00.000Z', tenantId = 't1') => ({ tenantId, id, version: 1, email, createdAt });

  it('reads the number of an address already rewritten, exactly', () => {
    expect(numberOf('test.nexus2027+0042@gmail.com', base)).toBe(42);
    expect(numberOf('TEST.NEXUS2027+7@GMAIL.COM', base)).toBe(7);
    for (const other of ['test.nexus2027@gmail.com', 'test.nexus2027x+1@gmail.com', 'test.nexus2027+1@googlemail.com', 'test.nexus2027+one@gmail.com']) {
      expect(numberOf(other, base)).toBeNull();
    }
  });

  it('pads to four digits and keeps counting past 9999', () => {
    const many = [lead('k', 'test.nexus2027+9999@gmail.com'), lead('n', 'new@lead.example', '2026-12-02T00:00:00.000Z')];
    expect(planRewrite(many, 'test.nexus2027@gmail.com').changes[0].to).toBe('test.nexus2027+10000@gmail.com');
    expect(planRewrite([lead('a', 'x@y.example')], 'test.nexus2027@gmail.com').changes[0].to).toBe('test.nexus2027+0001@gmail.com');
  });

  it('orders by created date, then workspace and id, and counts blanks apart', () => {
    const plan = planRewrite([lead('b', 'b@x.example', '2026-12-02'), lead('a', 'a@x.example', '2026-12-02'), lead('z', 'z@x.example', '2026-12-01'), lead('e', '  ')], 'test.nexus2027@gmail.com');
    expect(plan.changes.map((change) => change.id)).toEqual(['z', 'a', 'b']);
    expect(plan).toMatchObject({ blank: 1, kept: 0, total: 4 });
  });

  it('masks the old addresses in the examples', () => {
    expect(maskEmail('jane.doe@realclinic.example')).toBe('j*******@r*********.example');
    expect(maskEmail('ab@c.org')).toBe('a***@c***.org');
    const text = report(planRewrite([lead('a', 'jane.doe@realclinic.example')], 'test.nexus2027@gmail.com'), { waiting: 3 });
    expect(text).toContain('j*******@r*********.example  ->  test.nexus2027+0001@gmail.com');
    expect(text).not.toContain('jane.doe');
    expect(text).toContain('Emails approved and waiting to send: 3.');
  });

  it('writes SQL with every value quoted, and no statement past D1\'s size limit', () => {
    expect(sqlLiteral("O'Brien")).toBe("'O''Brien'");
    expect(sqlLiteral(null)).toBe('NULL');
    expect(inlineStatement({ sql: 'SELECT ?1, ?2, ?10', params: [1, "a'b", null, 0, 0, 0, 0, 0, 0, 'ten'] })).toBe("SELECT 1, 'a''b', 'ten'");
    const changes = Array.from({ length: 2500 }, (_, i) => ({ tenantId: 'tnt_staging_test', id: `ctc_${'x'.repeat(28)}${String(i).padStart(6, '0')}`, version: 12, from: `someone.with.a.long.name${i}@a-rather-long-domain.example`, to: `test.nexus2027+${i}@gmail.com` }));
    const transactions = rewriteTransactions(changes);
    expect(transactions.map((transaction) => transaction.count)).toEqual([1000, 1000, 500]);
    const longest = Math.max(...transactions.flatMap((transaction) => transaction.statements.map((statement) => new TextEncoder().encode(inlineStatement(statement)).length)));
    expect(longest).toBeLessThan(MAX_STATEMENT_BYTES);
  });

  it('reads Wrangler\'s JSON output, and stops on a reported failure', () => {
    expect(wranglerRows('[{"results":[{"n":1}],"success":true}]')).toEqual([{ n: 1 }]);
    expect(() => wranglerRows('[{"results":[],"success":false}]')).toThrow(/failure/);
  });
});
