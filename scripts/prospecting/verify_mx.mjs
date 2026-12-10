#!/usr/bin/env node
/**
 * Checks that each published email's domain can receive mail (has MX records), and saves the answers to
 * data/national_504/mx_cache.json. score_and_export.mjs reads that file to fill the email_mx_ok column.
 * This only asks DNS; it sends nothing and contacts no mail server.
 *
 * Usage: node scripts/prospecting/verify_mx.mjs
 */
import { promises as dnsPromises } from 'node:dns';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEmail, emailDomain } from './email_rules.mjs';

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'national_504');
const CRAWL_CACHE = join(DATA_DIR, 'crawl_cache.json');
const MX_CACHE = join(DATA_DIR, 'mx_cache.json');
const CONCURRENCY = 20;

const dns = new dnsPromises.Resolver({ timeout: 4000, tries: 2 });
dns.setServers(['1.1.1.1', '8.8.8.8']);

async function hasMx(domain) {
  try {
    return (await dns.resolveMx(domain)).some((record) => record.exchange && record.exchange !== '.');
  } catch (error) {
    // "No such domain" and "no MX records" are real answers. Anything else (timeout, refused) is unknown: try again later.
    return ['ENOTFOUND', 'ENODATA'].includes(error.code) ? false : null;
  }
}

async function main() {
  const crawl = JSON.parse(await readFile(CRAWL_CACHE, 'utf8'));
  const cache = existsSync(MX_CACHE) ? JSON.parse(await readFile(MX_CACHE, 'utf8')) : {};
  const domains = [...new Set(Object.values(crawl).map((entry) => emailDomain(cleanEmail(entry?.email))).filter(Boolean))];
  const queue = domains.filter((domain) => !(domain in cache));
  console.log(`${domains.length} email domains, ${queue.length} to check.`);
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length) {
      const domain = queue.shift();
      const answer = await hasMx(domain);
      if (answer !== null) cache[domain] = answer;
    }
  }));
  await writeFile(MX_CACHE, JSON.stringify(cache, null, 2));
  const values = domains.map((domain) => cache[domain]);
  console.log(`Can receive mail: ${values.filter((v) => v === true).length}. Cannot: ${values.filter((v) => v === false).length}. Unknown: ${values.filter((v) => v === undefined).length}.`);
}

main();
