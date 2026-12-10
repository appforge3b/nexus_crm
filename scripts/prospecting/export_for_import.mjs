#!/usr/bin/env node
/**
 * Turns the scored prospect list into a CSV the NEXUS Import tab reads without any column mapping by hand:
 * one lead per organisation, with the score, tags for filtering, and the research facts kept as extra fields.
 *
 *   node scripts/prospecting/export_for_import.mjs                      sendable accounts only
 *   node scripts/prospecting/export_for_import.mjs --readiness research  accounts that still need research
 *   node scripts/prospecting/export_for_import.mjs --readiness sendable,research --types home-health,hospice
 *
 * Writes data/national_504/nexus-leads-<readiness>.csv (one file per readiness group).
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv } from '../../js/lead-import.js';

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'national_504');
const SOURCE = 'Section 504 list';
const READINESS = ['sendable', 'research', 'nurture'];

const TYPE_LABELS = {
  'home-health': 'Home Health', hospice: 'Hospice', 'physician-group': 'Physician Group', therapy: 'Therapy',
  'behavioral-health': 'Behavioral Health', chiropractic: 'Chiropractic', 'nursing-home': 'Nursing Home', other: 'Other',
};
const DEADLINES = { 'tier-2027': 'deadline-2027', 'tier-2027-likely': 'deadline-2027-likely', 'tier-2028': 'deadline-2028' };
const EMAIL_TAGS = { named: 'named-email', role: 'shared-inbox', webmail: 'webmail' };

/** The headers are chosen so the Import tab recognises each one; the rest are kept as extra fields on the lead. */
export const HEADERS = [
  'Name', 'Title', 'Email', 'Phone', 'Company', 'Website', 'Industry', 'Source', 'Tags', 'Score', 'Notes',
  'City', 'State', 'Readiness', 'Research needs', 'Deadline tier', 'Account tier', 'Email kind', 'Email found at',
  'Authorised official', 'Official phone', 'Address', 'CMS number', 'NPI', 'Site platform', 'Site signals', 'Score breakdown',
];

const SMALL_WORDS = new Set(['of', 'and', 'the', 'at', 'in', 'for', 'on', 'by', 'to', 'a']);
const KEEP_UPPER = new Set(['LLC', 'PLLC', 'LLP', 'PC', 'PA', 'MD', 'DO', 'DDS', 'DMD', 'DPM', 'DC', 'PT', 'OT', 'RN', 'NP', 'CEO', 'CFO', 'COO', 'CTO', 'CNO', 'DON', 'USA', 'US', 'II', 'III', 'IV', 'HHA']);

/**
 * CMS and NPPES print names in capitals. This puts them in ordinary case so they read properly in an email.
 * Names that already have lower-case letters are left exactly as written.
 */
export function readableName(value) {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!text || text !== text.toUpperCase()) return text;
  return text.split(' ').map((word, index) => word.split(/([-/])/).map((part) => {
    if (part.length === 1) return part;
    const bare = part.replace(/[^A-Z0-9&]/g, '');
    if (KEEP_UPPER.has(bare) || /\d/.test(bare) || bare.includes('&')) return part;
    // Short runs with no vowel are initials (BHC, MSK), not words.
    if (bare.length >= 2 && bare.length <= 4 && !/[AEIOUY]/.test(bare)) return part;
    if (index > 0 && SMALL_WORDS.has(bare.toLowerCase())) return part.toLowerCase();
    const lower = part.toLowerCase();
    // A capital after an apostrophe for O'Neil, but not for the possessive in Women's.
    return lower.replace(/(^|[^a-z])([a-z])(?=([a-z]?))/g, (_, lead, letter, more) => (lead === "'" && !more ? `'${letter}` : `${lead}${letter.toUpperCase()}`))
      .replace(/^Mc([a-z])/, (_, letter) => `Mc${letter.toUpperCase()}`);
  }).join('')).join(' ');
}

/**
 * True when a personal-looking address plainly belongs to someone other than the named official
 * (skoshy@ for an official called Saji Raju). Shared inboxes and webmail are not judged.
 */
export function emailIsSomeoneElses(email, emailKind, personName) {
  if (emailKind !== 'named' || !personName) return false;
  const local = String(email).split('@')[0].toLowerCase().replace(/[^a-z]/g, '');
  const words = String(personName).toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const initials = words.map((word) => word[0]).join('');
  return !words.some((word) => word.length >= 3 && local.includes(word)) && local !== initials;
}

const digits = (value) => String(value ?? '').replace(/\D/g, '').slice(-10);

/** One row of the import file for one scored organisation. `companyName` is already unique within the file. */
export function leadRow(r, { companyName = readableName(r.business_name), phone = r.phone } = {}) {
  const type = r.agency_type || 'other';
  const tags = [
    '504', type, DEADLINES[r.size_tier] || '', r.account_tier || '', String(r.state || '').toUpperCase(),
    EMAIL_TAGS[r.email_kind] || '', r.readiness && r.readiness !== 'sendable' ? r.readiness : '',
    r.overlay === 'yes' ? 'overlay' : '', Number(r.pdf_forms) > 0 ? 'pdf-forms' : '',
  ].filter(Boolean);
  const size = [
    Number(r.hh_episodes) > 0 ? `${r.hh_episodes} Medicare home health episodes` : '',
    Number(r.hospice_patients) > 0 ? `${r.hospice_patients} hospice patients` : '',
    Number(r.clinicians) > 0 ? `${r.clinicians} clinicians` : '',
    Number(r.beds) > 0 ? `${r.beds} beds` : '',
    Number(r.group_sites) > 1 ? `${r.group_sites} sites` : '',
  ].filter(Boolean).join(', ');
  // The lead is the official only when the address is theirs or a shared inbox; otherwise it is the office,
  // and the official is kept alongside so a rep can decide who to write to.
  const other = emailIsSomeoneElses(r.published_email, r.email_kind, r.auth_official_name);
  const official = [readableName(r.auth_official_name), readableName(r.auth_official_title)].filter(Boolean).join(', ');
  const notes = [
    `${TYPE_LABELS[type] || 'Other'} in ${readableName(r.city)}, ${r.state}.${size ? ` ${size}.` : ''}`,
    r.access_signals_ranking_only ? `Website signals (for ranking only, run the scanner before quoting any of them): ${r.access_signals_ranking_only}.` : '',
    other ? `The email address looks like it belongs to someone other than the authorised official (${official}). Check who to address before sending.` : '',
    r.research_needs ? `Still needed before emailing: ${r.research_needs}.` : '',
  ].filter(Boolean).join('\n');
  const cells = {
    Name: other ? '' : readableName(r.auth_official_name),
    Title: other ? '' : readableName(r.auth_official_title),
    'Authorised official': other ? official : '',
    Email: r.published_email || '',
    Phone: phone || '',
    Company: companyName,
    Website: r.website || '',
    Industry: TYPE_LABELS[type] || 'Other',
    Source: SOURCE,
    Tags: tags.join('; '),
    Score: r.priority_score || '',
    Notes: notes,
    City: readableName(r.city),
    State: r.state || '',
    Readiness: r.readiness || '',
    'Research needs': r.research_needs || '',
    'Deadline tier': r.size_tier || '',
    'Account tier': r.account_tier || '',
    'Email kind': r.email_kind || '',
    'Email found at': r.email_source_url || '',
    'Official phone': r.auth_official_phone || '',
    Address: [r.address, readableName(r.city), [r.state, r.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '),
    'CMS number': r.location_ccns || r.ccn || '',
    NPI: r.npi || '',
    'Site platform': r.platform && r.platform !== 'unknown' ? r.platform : '',
    'Site signals': r.access_signals_ranking_only || '',
    'Score breakdown': r.score_breakdown || '',
  };
  return HEADERS.map((header) => cells[header]);
}

/**
 * The whole import table for the chosen rows, best score first.
 * The Import tab treats two rows with the same email, phone, or name and company as one person, so each
 * organisation gets a company name that is unique in the file, and a phone number is given to the first
 * organisation only (the others keep it under "Official phone" or in the address block for the rep).
 */
export function leadTable(scored, { readiness = ['sendable'], types = null } = {}) {
  const chosen = scored
    .filter((r) => readiness.includes(r.readiness) && (!types || types.includes(r.agency_type || 'other')))
    .sort((a, b) => Number(b.priority_score || 0) - Number(a.priority_score || 0) || String(a.business_name).localeCompare(String(b.business_name)));
  const names = new Set();
  const phones = new Set();
  const rows = chosen.map((r) => {
    const base = readableName(r.business_name);
    let companyName = base;
    if (names.has(companyName.toLowerCase())) companyName = `${base} (${readableName(r.city)}, ${r.state})`;
    for (let n = 2; names.has(companyName.toLowerCase()); n += 1) companyName = `${base} (${readableName(r.city)}, ${r.state}) ${n}`;
    names.add(companyName.toLowerCase());
    const key = digits(r.phone);
    const phone = key.length >= 7 && phones.has(key) ? '' : r.phone;
    if (key.length >= 7) phones.add(key);
    return leadRow(r, { companyName, phone });
  });
  return { headers: HEADERS, rows };
}

const csvCell = (value) => {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
export const toCsv = ({ headers, rows }) => `${[headers, ...rows].map((cells) => cells.map(csvCell).join(',')).join('\r\n')}\r\n`;

/** Reads the scored list into objects keyed by its header row. */
export function readScored(text) {
  const [headers, ...lines] = parseCsv(text);
  return lines.map((cells) => Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? ''])));
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
  const list = (value) => (value ? value.split(',').map((item) => item.trim()).filter(Boolean) : null);
  const groups = list(option('--readiness')) || ['sendable'];
  const types = list(option('--types'));
  const unknown = groups.filter((group) => !READINESS.includes(group));
  if (unknown.length) {
    console.error(`Unknown readiness: ${unknown.join(', ')}. Use ${READINESS.join(', ')}.`);
    process.exit(1);
  }
  const scored = readScored(await readFile(join(DATA_DIR, 'wave1_scored_all.csv'), 'utf8'));
  for (const group of groups) {
    const table = leadTable(scored, { readiness: [group], types });
    const file = join(DATA_DIR, `nexus-leads-${group}.csv`);
    await writeFile(file, toCsv(table));
    console.log(`${group}: ${table.rows.length} leads written to ${file}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
