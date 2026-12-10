#!/usr/bin/env node
/**
 * Turns the shortlisted agencies (data/agency_partners/agencies_scored.csv, from score_agencies.mjs) into one CSV per
 * wave that the NEXUS Import tab reads without mapping by hand: one lead per agency, the best-placed decision-maker as
 * the lead, the score, tags for filtering, and the research kept as extra fields.
 *
 *   node scripts/prospecting/export_agencies.mjs
 *
 * Writes data/agency_partners/nexus-agencies-wave0.csv, -wave1.csv and -wave2.csv. The reserve is not exported.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readableName, toCsv } from './export_for_import.mjs';
import { OUT_DIR, emailFitsPerson, emailKind, parsePeople, readTable } from './score_agencies.mjs';

export const SOURCE = 'Agency partner list';
export const WAVES = ['wave-0', 'wave-1', 'wave-2'];

export const HEADERS = [
  'Name', 'Title', 'Email', 'Phone', 'Company', 'Website', 'Industry', 'Source', 'Tags', 'Score', 'Notes',
  'How to reach', 'State', 'Metro', 'Wave', 'Opener group', 'Account tier', 'Decision maker', 'Other people', 'Score breakdown', 'Angle', 'Care plans',
  'Platforms', 'Portfolio link', 'Clients found', 'Legacy clients', 'Healthcare clients', 'Address', 'Sources',
];

const PLATFORM_GROUP = {
  WordPress: 'wordpress', 'Mixed (WordPress plus legacy)': 'mixed-legacy', 'Legacy platform': 'legacy-platform', 'Gov contractor': 'gov-contractor',
};
const digits = (value) => String(value ?? '').replace(/\D/g, '').slice(-10);
const personLabel = (person) => (person.title ? `${person.name} (${person.title})` : person.name);

/**
 * Who the lead is. The agency's top decision-maker is the lead when the email is theirs or there is no email (phone
 * only). A personal address that belongs to another named person makes that person the lead. A shared inbox
 * (info@, hello@) or an address that fits nobody named makes the office the lead, with the decision-maker kept beside.
 */
export function chooseLead(row) {
  const people = parsePeople(row.people);
  const email = String(row.email || '').trim().toLowerCase();
  const kind = emailKind(email, row.name);
  const top = people[0] || null;
  if (!top) return { person: null, people, office: true, reason: '' };
  if (!email) return { person: top, people, office: false, reason: '' };
  if (kind === 'role') return { person: null, people, office: true, reason: `The email is a shared inbox; ${personLabel(top)} is the decision-maker.` };
  if (emailFitsPerson(email, top)) return { person: top, people, office: false, reason: '' };
  const owner = people.find((person) => emailFitsPerson(email, person));
  if (owner) return { person: owner, people, office: false, reason: owner.rank > top.rank ? `The email is ${owner.name}'s; ${personLabel(top)} is the decision-maker.` : '' };
  // A free-mail address with one person named is almost always that person's own (a solo shop's Gmail).
  if (kind === 'webmail' && people.length === 1) return { person: top, people, office: false, reason: '' };
  return { person: null, people, office: true, reason: `The email may not be ${top.name}'s; check who reads it before writing.` };
}

const truthy = (value) => String(value ?? '').trim() === 'yes';

/** One import row for one shortlisted agency. `companyName`, `phone` and `email` are already unique in the file. */
export function agencyRow(r, { companyName = readableName(r.name), phone = r.phone, email = r.email } = {}) {
  const lead = chooseLead(r);
  const others = lead.people.filter((person) => person !== lead.person).map(personLabel);
  const tags = [
    'agency', r.wave, r.opener_group, r.tier ? `tier-${String(r.tier).toLowerCase()}` : '', String(r.state || '').toUpperCase(),
    PLATFORM_GROUP[r.segment] || '', truthy(r.healthcare) ? 'healthcare' : '', truthy(r.public_sector_clients) ? 'public-sector' : '',
    truthy(r.drupal10) ? 'drupal10' : '', r.size_band === 'solo' ? 'solo' : '',
    r.how_to_reach && r.how_to_reach !== 'personal email' ? 'find-email' : '',
  ].filter(Boolean);
  const where = [r.metro, r.state].filter(Boolean).join(', ');
  const notes = [
    `${r.segment || 'Web'} agency${where ? ` in ${where}` : ''}. ${r.wave.replace('wave-', 'Wave ')}, ${r.opener_group} opener, promise ${r.promise} (score ${r.score}).`,
    r.how_to_reach ? `How to reach: ${r.how_to_reach}.` : '',
    lead.reason,
    email !== r.email ? 'Its email address is shared with an agency listed above in this file, so it is left off here.' : '',
    'Agency partner prospect: read the angle and their site before writing; nothing has been sent to them.',
  ].filter(Boolean).join('\n');
  const cells = {
    Name: lead.person ? lead.person.name : '',
    Title: lead.person ? lead.person.title : '',
    Email: email || '',
    Phone: phone || '',
    Company: companyName,
    Website: r.url || (r.domain ? `https://${r.domain}/` : ''),
    Industry: 'Web agency',
    Source: SOURCE,
    Tags: tags.join('; '),
    Score: r.score,
    'How to reach': r.how_to_reach || '',
    Notes: notes,
    State: r.state || '',
    Metro: r.metro || '',
    Wave: r.wave,
    'Opener group': r.opener_group,
    'Account tier': r.tier || '',
    'Decision maker': lead.office && lead.people[0] ? personLabel(lead.people[0]) : '',
    'Other people': (lead.office ? others.slice(1) : others).join('; '),
    'Score breakdown': r.score_breakdown,
    Angle: r.angle || '',
    'Care plans': r.care_plans || '',
    Platforms: r.platforms || '',
    'Portfolio link': r.portfolio_url || '',
    'Clients found': r.clients_found || '',
    'Legacy clients': r.legacy_clients && r.legacy_clients !== '0' ? `${r.legacy_clients} of ${r.known_platform_clients} mapped sites` : '',
    'Healthcare clients': r.healthcare_clients && r.healthcare_clients !== '0' ? r.healthcare_clients : '',
    Address: r.address || '',
    Sources: r.sources || '',
  };
  return HEADERS.map((header) => cells[header] ?? '');
}

/**
 * The import table for one wave, in rank order. Company names, phones and emails are kept unique across `seen`
 * (shared by all three files) so the Import tab never treats two agencies as one person.
 */
export function waveTable(scored, wave, seen = { names: new Set(), phones: new Set(), emails: new Set() }) {
  const rows = scored.filter((r) => r.wave === wave && !r.exclusion).sort((a, b) => Number(a.rank) - Number(b.rank)).map((r) => {
    const base = readableName(r.name);
    let companyName = base;
    if (seen.names.has(companyName.toLowerCase())) companyName = `${base} (${[r.metro, r.state].filter(Boolean).join(', ')})`;
    for (let n = 2; seen.names.has(companyName.toLowerCase()); n += 1) companyName = `${base} (${r.state}) ${n}`;
    seen.names.add(companyName.toLowerCase());
    const key = digits(r.phone);
    const phone = key.length >= 7 && seen.phones.has(key) ? '' : r.phone;
    if (key.length >= 7) seen.phones.add(key);
    const mail = String(r.email || '').trim().toLowerCase();
    const email = mail && seen.emails.has(mail) ? '' : r.email;
    if (mail) seen.emails.add(mail);
    return agencyRow(r, { companyName, phone, email });
  });
  return { headers: HEADERS, rows };
}

async function main() {
  const scored = readTable(await readFile(join(OUT_DIR, 'agencies_scored.csv'), 'utf8'));
  const seen = { names: new Set(), phones: new Set(), emails: new Set() };
  for (const wave of WAVES) {
    const table = waveTable(scored, wave, seen);
    const file = join(OUT_DIR, `nexus-agencies-${wave.replace('-', '')}.csv`);
    await writeFile(file, toCsv(table));
    const at = (header) => HEADERS.indexOf(header);
    const named = table.rows.filter((row) => row[at('Name')]).length;
    console.log(`${wave}: ${table.rows.length} leads (${named} named, ${table.rows.length - named} office) written to ${file}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
