import { companyKey } from './migrate.js';
import { readXlsx } from './xlsx.js';

/**
 * Importing a list of leads from a CSV or Excel file with any column layout.
 * Everything here is pure: parse the file, guess what each column holds, then plan the changes
 * (new leads, updates to people already in the workspace, duplicates, rows that can't be used)
 * so the user can review the result before anything is saved.
 */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TAG_COLORS = ['#6366f1', '#14b8a6', '#3b82f6', '#f59e0b', '#ef4444', '#8b5cf6', '#10b981', '#f97316'];

/** What a column can be mapped to. `custom` keeps the column as an extra field on the lead; `skip` drops it. */
export const IMPORT_TARGETS = [
  ['name', 'Full name'],
  ['firstName', 'First name'],
  ['lastName', 'Last name'],
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['company', 'Company'],
  ['title', 'Job title'],
  ['linkedin', 'LinkedIn link'],
  ['website', 'Company website'],
  ['industry', 'Industry'],
  ['source', 'Source'],
  ['tags', 'Tags'],
  ['score', 'Score (0 to 100)'],
  ['notes', 'Notes'],
  ['custom', 'Keep as extra field'],
  ['skip', 'Do not import'],
];

const ALIASES = {
  name: ['name', 'full name', 'fullname', 'contact', 'contact name', 'person', 'lead', 'lead name'],
  firstName: ['first name', 'firstname', 'first', 'given name'],
  lastName: ['last name', 'lastname', 'last', 'surname', 'family name'],
  email: ['email', 'e mail', 'email address', 'work email', 'mail'],
  phone: ['phone', 'phone number', 'mobile', 'mobile number', 'telephone', 'tel', 'cell', 'direct phone', 'work phone'],
  company: ['company', 'company name', 'organisation', 'organization', 'account', 'account name', 'business', 'business name', 'employer'],
  title: ['title', 'job title', 'position', 'role', 'designation'],
  linkedin: ['linkedin', 'linkedin url', 'linkedin profile', 'person linkedin url', 'linkedin link'],
  website: ['website', 'web', 'url', 'domain', 'company website', 'site', 'company domain'],
  industry: ['industry', 'sector', 'vertical', 'category'],
  source: ['source', 'lead source'],
  tags: ['tags', 'tag', 'labels'],
  score: ['score', 'lead score', 'priority score'],
  notes: ['notes', 'note', 'comments', 'comment', 'description'],
};

/** Fallbacks for headers that only contain a telling word, such as "Contact Email" or "Owner LinkedIn". */
const LOOSE = [
  ['email', /\be ?mail\b/],
  ['linkedin', /linkedin/],
  ['phone', /\b(phone|mobile|telephone)\b/],
  ['website', /\b(website|domain)\b/],
];

const normalHeader = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const clean = (value) => (value == null ? '' : value instanceof Date ? value.toISOString().slice(0, 10) : String(value).trim());

/** RFC 4180 CSV with quoted fields, either line ending, a leading BOM, and `,` `;` or tab as the separator. */
export function parseCsv(text) {
  const source = String(text ?? '').replace(/^﻿/, '');
  const firstLine = source.slice(0, source.search(/\r|\n|$/));
  const delimiter = [',', ';', '\t'].map((char) => [char, firstLine.split(char).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += char;
    } else if (char === '"' && field === '') quoted = true;
    else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => String(cell).trim() !== ''));
}

/** Splits parsed rows into a header row and data rows, padding short rows. */
export function toTable(rows) {
  const filled = rows.filter((cells) => cells.some((cell) => clean(cell) !== ''));
  if (!filled.length) return { headers: [], rows: [] };
  const width = Math.max(...filled.map((cells) => cells.length));
  const headers = Array.from({ length: width }, (_, index) => clean(filled[0][index]) || `Column ${index + 1}`);
  return { headers, rows: filled.slice(1).map((cells) => Array.from({ length: width }, (_, index) => clean(cells[index]))) };
}

/** Reads a .csv or .xlsx file (first sheet with data) into `{ headers, rows }`. */
export async function readLeadFile({ name = '', text, bytes }) {
  if (/\.xlsx$/i.test(name)) {
    const workbook = await readXlsx(await bytes());
    const sheet = workbook.sheets.find((item) => item.rows.some((cells) => cells.some((cell) => clean(cell) !== '')));
    return toTable(sheet ? sheet.rows : []);
  }
  return toTable(parseCsv(await text()));
}

/**
 * The emails, names and company names in a file, exactly as the planner will derive them,
 * so the server can be asked which of them already exist.
 */
export function importKeys({ rows, mapping }) {
  const column = (target) => mapping.indexOf(target);
  const get = (cells, target) => (column(target) < 0 ? '' : clean(cells[column(target)]));
  const emails = new Set();
  const names = new Set();
  const companies = new Set();
  for (const cells of rows) {
    const email = get(cells, 'email').toLowerCase();
    if (email) emails.add(email);
    const company = get(cells, 'company').replace(/\s+/g, ' ');
    if (company) companies.add(company);
    const name = get(cells, 'name') || [get(cells, 'firstName'), get(cells, 'lastName')].filter(Boolean).join(' ') || (company ? `${get(cells, 'company')} (office)` : '');
    if (name) names.add(name);
  }
  return { emails: [...emails], names: [...names], companies: [...companies] };
}

/** Best guess at what each column holds, from its header. Each target is used once; the rest are kept as extra fields. */
export function guessMapping(headers) {
  const used = new Set();
  return headers.map((header) => {
    const key = normalHeader(header);
    const target = Object.keys(ALIASES).find((name) => !used.has(name) && ALIASES[name].includes(key))
      || LOOSE.find(([name, pattern]) => !used.has(name) && pattern.test(key))?.[0];
    if (!target) return key ? 'custom' : 'skip';
    used.add(target);
    return target;
  });
}

export function emailDomain(email) {
  const at = String(email ?? '').lastIndexOf('@');
  return at < 0 ? '' : String(email).slice(at + 1).toLowerCase();
}

export function websiteDomain(value) {
  return String(value ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0];
}

const phoneKey = (value) => {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length >= 7 ? digits.slice(-10) : '';
};
/** A whole number from 0 to 100, or null when the cell holds anything else. */
const scoreOf = (value) => {
  const number = Number(String(value ?? '').trim());
  return String(value ?? '').trim() !== '' && Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : null;
};
const nameKey = (name, company) => `${String(name).trim().toLowerCase()}|${companyKey(company)}`;

/** True when an address is on the workspace's never-contact list (a full email or a whole domain). */
export function isSuppressed(email, suppression = []) {
  const value = String(email ?? '').trim().toLowerCase();
  if (!value) return false;
  const domain = emailDomain(value);
  return suppression.some((entry) => {
    const item = String(entry ?? '').trim().toLowerCase().replace(/^@/, '');
    return item && (item === value || item === domain);
  });
}

/**
 * Plans an import without changing anything.
 * `mapping[i]` is the target for column i. Existing people are matched by email, then phone, then name + company;
 * a match only fills in what is blank and adds tags and lists, so nothing already recorded is overwritten.
 */
export function planLeadImport({ headers, rows, mapping }, state, options = {}) {
  const {
    now = new Date(), newId = () => crypto.randomUUID(), batchId = newId(),
    tagIds = [], tagNames = [], listId = null, ownerId = null, source = '', suppression = [],
  } = options;
  const stamp = now.toISOString();
  const column = (target) => mapping.indexOf(target);
  const customColumns = mapping.map((target, index) => (target === 'custom' ? index : -1)).filter((index) => index >= 0);
  const counts = { rows: rows.length, created: 0, updated: 0, unchanged: 0, duplicates: 0, skipped: 0, suppressed: 0, badEmails: 0, companies: 0, tags: 0 };
  const problems = [];

  const tags = new Map(state.tags.map((tag) => [tag.name.trim().toLowerCase(), tag]));
  const companies = new Map(state.companies.map((company) => [companyKey(company.name), company]));
  const byEmail = new Map();
  const byPhone = new Map();
  const byName = new Map();
  const index = (contact) => {
    if (contact.email) byEmail.set(String(contact.email).trim().toLowerCase(), contact);
    const phone = phoneKey(contact.phone);
    if (phone && !byPhone.has(phone)) byPhone.set(phone, contact);
    const key = nameKey(contact.name, contact.company);
    if (!byName.has(key)) byName.set(key, contact);
  };
  state.contacts.forEach(index);

  const changed = { tags: new Map(), companies: new Map(), contacts: new Map() };
  const fresh = new Set();
  const touched = new Set();
  // For leads already in the workspace: which fields this import sets, so the server merges just those into its
  // current copy instead of saving the copy fetched for the preview over whatever changed since.
  const patched = new Map();
  const note = (id, ...names) => {
    if (!patched.has(id)) patched.set(id, new Set());
    for (const name of names) patched.get(id).add(name);
  };

  function tagFor(name) {
    const key = name.trim().toLowerCase();
    if (!key) return null;
    let tag = tags.get(key);
    if (!tag) {
      tag = { id: newId(), name: name.trim().slice(0, 40), color: TAG_COLORS[tags.size % TAG_COLORS.length], createdAt: stamp, updatedAt: stamp };
      tags.set(key, tag);
      changed.tags.set(tag.id, tag);
      counts.tags += 1;
    }
    return tag.id;
  }

  function companyFor(name, website, industry) {
    const key = companyKey(name);
    if (!key) return null;
    let company = companies.get(key);
    if (!company) {
      company = { id: newId(), name: name.trim().replace(/\s+/g, ' '), website: website || '', industry: industry || '', notes: '', domain: websiteDomain(website), importBatchId: batchId, createdAt: stamp, updatedAt: stamp };
      companies.set(key, company);
      changed.companies.set(company.id, company);
      counts.companies += 1;
    } else if ((website && !company.website) || (industry && !company.industry)) {
      const next = { ...company, website: company.website || website, industry: company.industry || industry, domain: company.domain || websiteDomain(company.website || website), updatedAt: stamp };
      companies.set(key, next);
      changed.companies.set(next.id, next);
      company = next;
    }
    return company;
  }

  const batchTags = [...tagIds, ...tagNames.map((name) => tagFor(name)).filter(Boolean)];

  rows.forEach((cells, rowIndex) => {
    const get = (target) => (column(target) < 0 ? '' : clean(cells[column(target)]));
    const line = rowIndex + 2;
    let email = get('email').toLowerCase();
    if (email && !EMAIL.test(email)) {
      counts.badEmails += 1;
      problems.push({ row: line, message: `“${email}” is not a valid email, so it was left blank` });
      email = '';
    }
    const companyName = get('company');
    const name = get('name') || [get('firstName'), get('lastName')].filter(Boolean).join(' ') || (companyName ? `${companyName} (office)` : '');
    if (!name) {
      counts.skipped += 1;
      problems.push({ row: line, message: 'No name or company, so this row was skipped' });
      return;
    }
    if (isSuppressed(email, suppression)) {
      counts.suppressed += 1;
      problems.push({ row: line, message: `${email} is on your never-contact list, so this row was skipped` });
      return;
    }

    const company = companyFor(companyName, get('website'), get('industry'));
    const rowTags = [...batchTags, ...get('tags').split(/[;,]/).map((item) => tagFor(item)).filter(Boolean)];
    const fields = {};
    for (const at of customColumns) {
      const value = clean(cells[at]);
      if (value) fields[headers[at]] = value;
    }
    const incoming = {
      name, email, phone: get('phone'), title: get('title'), linkedin: /^https?:\/\//i.test(get('linkedin')) ? get('linkedin') : '',
      company: company?.name || '', companyId: company?.id ?? null, source: get('source') || source, notes: get('notes'),
    };

    const score = scoreOf(get('score'));
    const phone = phoneKey(incoming.phone);
    const match = (email && byEmail.get(email)) || (phone && byPhone.get(phone)) || byName.get(nameKey(name, incoming.company)) || null;
    if (match && touched.has(match.id)) counts.duplicates += 1;

    if (!match) {
      const contact = {
        id: newId(), ...incoming, ...(score == null ? {} : { score }), tags: [...new Set(rowTags)], status: 'prospect', leadStatus: 'new', ownerId: ownerId || null,
        listIds: listId ? [listId] : [], fields, importBatchId: batchId, createdAt: stamp, updatedAt: stamp,
      };
      changed.contacts.set(contact.id, contact);
      fresh.add(contact.id);
      touched.add(contact.id);
      index(contact);
      counts.created += 1;
      return;
    }

    const current = changed.contacts.get(match.id) || match;
    const next = { ...current };
    let dirty = false;
    for (const key of ['email', 'phone', 'title', 'linkedin', 'source', 'notes']) {
      if (!String(current[key] ?? '').trim() && incoming[key]) {
        next[key] = incoming[key];
        note(match.id, key);
        dirty = true;
      }
    }
    if (score && !Number(current.score)) {
      next.score = score;
      note(match.id, 'score');
      dirty = true;
    }
    if (!current.companyId && incoming.companyId) {
      next.companyId = incoming.companyId;
      next.company = incoming.company;
      note(match.id, 'companyId', 'company');
      dirty = true;
    }
    const mergedTags = [...new Set([...(current.tags || []), ...rowTags])];
    if (mergedTags.length !== (current.tags || []).length) {
      next.tags = mergedTags;
      note(match.id, 'tags');
      dirty = true;
    }
    if (listId && !(current.listIds || []).includes(listId)) {
      next.listIds = [...(current.listIds || []), listId];
      note(match.id, 'listIds');
      dirty = true;
    }
    if (ownerId && !current.ownerId) {
      next.ownerId = ownerId;
      note(match.id, 'ownerId');
      dirty = true;
    }
    const mergedFields = { ...fields, ...(current.fields || {}) };
    if (Object.keys(mergedFields).length !== Object.keys(current.fields || {}).length) {
      next.fields = mergedFields;
      note(match.id, 'fields');
      dirty = true;
    }
    if (!touched.has(match.id)) {
      touched.add(match.id);
      if (dirty) counts.updated += 1;
      else counts.unchanged += 1;
    }
    if (dirty) {
      next.updatedAt = stamp;
      changed.contacts.set(next.id, next);
      index(next);
    }
  });

  const ops = [];
  for (const collection of ['tags', 'companies', 'contacts']) {
    for (const data of changed[collection].values()) {
      const merge = collection === 'contacts' && !fresh.has(data.id) && patched.has(data.id);
      ops.push({ op: 'upsert', collection, id: data.id, data, ...(merge ? { fields: [...patched.get(data.id)] } : {}) });
    }
  }
  const sample = [...changed.contacts.values()].filter((contact) => fresh.has(contact.id)).slice(0, 5);
  return { batchId, ops, counts, problems, sample };
}

/**
 * What undoing an import removes: the leads it created that nobody has worked since (no activity, no deal,
 * not a customer), and the companies it created that are left with no people. Returns `{ deletes, kept }`.
 */
export function planImportUndo(state, batchId) {
  const busy = new Set();
  for (const activity of state.activities) if (activity.contactId) busy.add(activity.contactId);
  for (const deal of state.deals) {
    if (deal.contactId) busy.add(deal.contactId);
    for (const entry of deal.stakeholders || []) if (entry?.contactId) busy.add(entry.contactId);
  }
  for (const customer of state.customers) if (customer.contactId) busy.add(customer.contactId);

  const deletes = [];
  const removed = new Set();
  let kept = 0;
  for (const contact of state.contacts) {
    if (contact.importBatchId !== batchId) continue;
    if (busy.has(contact.id)) {
      kept += 1;
      continue;
    }
    removed.add(contact.id);
    deletes.push({ collection: 'contacts', id: contact.id });
  }
  const stillUsed = new Set(state.contacts.filter((contact) => !removed.has(contact.id) && contact.companyId).map((contact) => contact.companyId));
  for (const deal of state.deals) if (deal.companyId) stillUsed.add(deal.companyId);
  for (const company of state.companies) {
    if (company.importBatchId === batchId && !stillUsed.has(company.id)) deletes.push({ collection: 'companies', id: company.id });
  }
  return { deletes, kept };
}
