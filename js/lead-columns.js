/**
 * The columns of the Leads grid: what each one shows, how wide it is, whether the server can sort by it, and
 * whether it is always shown, on by default or picked by hand. Also the per-device layout preference
 * (grid or list, chosen columns, filter panel open), kept in localStorage under `nexus:leads-view`.
 * Pure apart from the storage helpers, which take the storage object they should use.
 */
import { esc } from './markup.js';
import { formatRelativeTime } from './format.js';
import { LEAD_STATUS_LABELS } from './lead-filter.js';
import { parseSignals } from './findings.js';

export const LEADS_VIEW_KEY = 'nexus:leads-view';
/** Below this width the screen always uses the list: a wide grid does not work on a phone. */
export const GRID_MIN_WIDTH = 768;

const field = (key) => (lead) => String(lead.fields?.[key] ?? '').trim();
const plainDay = (value) => (value ? String(value).slice(0, 10) : '');

const SIGNAL_SHORT = {
  overlay: () => 'overlay',
  pdf_forms: (count) => `${count} PDF`,
  unlabelled_inputs: (count) => `${count} unlabelled`,
  images_without_alt: (count) => `${count} no alt`,
  missing_lang: () => 'no lang',
};

/** "overlay · 3 PDF · 12 unlabelled" from the imported site notes. Unknown notes are left out. */
export function signalsLabel(lead) {
  return parseSignals(lead.fields?.['Site signals']).map((finding) => SIGNAL_SHORT[finding.kind](finding.count)).join(' · ');
}

function websiteHref(site) {
  const value = String(site ?? '').trim();
  if (!value || /\s/.test(value)) return '';
  const href = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    return /^https?:$/.test(new URL(href).protocol) ? href : '';
  } catch {
    return '';
  }
}

function campaignStep(lead) {
  const entry = lead.campaign;
  if (!entry) return '';
  const step = `step ${Number(entry.step) + 1}${entry.steps ? ` of ${entry.steps}` : ''}`;
  const due = entry.state === 'active' && entry.nextDueAt ? ` · due ${plainDay(entry.nextDueAt)}` : '';
  return `${entry.name || 'Campaign'} · ${step}${entry.state === 'paused' ? ' (paused)' : due}`;
}

/**
 * Every column the grid knows. `text(lead, ctx)` is the plain value (also the tooltip); `cell(lead, ctx)` returns
 * markup when a column needs more than text. `extras: true` means the value comes from GET /api/leads?extras=1.
 * `cls` keeps the class names the list used, so selectors such as `.col-owner` and `.col-touch` still work.
 */
export const LEAD_COLUMNS = [
  { id: 'select', label: 'Select', always: true, frozen: true, width: 34, cls: 'col-check' },
  { id: 'lead', label: 'Lead', always: true, frozen: true, sort: 'name', width: 210, cls: 'col-name' },
  { id: 'score', label: 'Score', always: true, sort: 'score', width: 62, cls: 'col-score', text: (lead) => (lead.score ? String(lead.score) : '') },
  { id: 'company', label: 'Company', always: true, sort: 'company', width: 190, cls: 'col-company', text: (lead) => lead.company || '' },
  { id: 'email', label: 'Email', always: true, width: 210, cls: 'col-email', text: (lead) => lead.email || '' },
  { id: 'status', label: 'Status', always: true, width: 130, cls: 'col-status' },
  { id: 'phone', label: 'Phone', default: true, width: 130, cls: 'col-phone', text: (lead) => lead.phone || '' },
  { id: 'title', label: 'Title', default: true, width: 170, cls: 'col-title', text: (lead) => lead.title || '' },
  { id: 'website', label: 'Website', default: true, extras: true, width: 170, cls: 'col-website', text: (lead) => String(lead.website || lead.fields?.Website || '').replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '') },
  { id: 'type', label: 'Type', extras: true, width: 140, cls: 'col-type', text: (lead) => lead.industry || field('Industry')(lead) || field('Type')(lead) },
  { id: 'state', label: 'State', extras: true, width: 64, cls: 'col-state', text: field('State') },
  { id: 'city', label: 'City', extras: true, width: 120, cls: 'col-city', text: (lead) => field('City')(lead) || field('Metro')(lead) },
  { id: 'signals', label: 'Seen on site', extras: true, width: 170, cls: 'col-signals', text: signalsLabel },
  { id: 'platform', label: 'Platform', extras: true, width: 110, cls: 'col-platform', text: (lead) => field('Site platform')(lead) || field('Platforms')(lead) },
  { id: 'deadline', label: 'Deadline', extras: true, width: 120, cls: 'col-deadline', text: field('Deadline tier') },
  { id: 'accountTier', label: 'Account tier', extras: true, width: 100, cls: 'col-tier', text: field('Account tier') },
  { id: 'emailKind', label: 'Email kind', extras: true, width: 100, cls: 'col-email-kind', text: field('Email kind') },
  { id: 'owner', label: 'Owner', remoteOnly: true, width: 140, cls: 'col-owner' },
  { id: 'campaignStep', label: 'Campaign step', extras: true, width: 180, cls: 'col-campaign', text: campaignStep },
  { id: 'nextDue', label: 'Next due', sort: 'nextDue', width: 100, cls: 'col-due', text: (lead) => plainDay(lead.nextDueAt) },
  { id: 'lastContact', label: 'Last contact', sort: 'lastTouch', width: 120, cls: 'col-touch', text: (lead, ctx) => (lead.lastTouchAt ? formatRelativeTime(lead.lastTouchAt, ctx.now) : 'Never') },
  { id: 'touches', label: 'Touches', sort: 'touches', width: 74, cls: 'col-touches', text: (lead) => String(lead.touchCount || 0) },
  { id: 'tags', label: 'Tags', width: 200, cls: 'col-tags', text: (lead, ctx) => lead.tags.map((id) => ctx.tagMap.get(id)?.name).filter(Boolean).join(', ') },
  { id: 'source', label: 'Source', width: 140, cls: 'col-source', text: (lead) => lead.source || '' },
];

const BY_ID = new Map(LEAD_COLUMNS.map((column) => [column.id, column]));
export const PICKABLE = LEAD_COLUMNS.filter((column) => !column.always);
export const DEFAULT_COLUMNS = LEAD_COLUMNS.filter((column) => column.default).map((column) => column.id);

/** Only known, pickable column ids, each once. Unknown ids (from an older version) are dropped. */
export function cleanColumns(ids) {
  if (!Array.isArray(ids)) return [...DEFAULT_COLUMNS];
  return [...new Set(ids.filter((id) => BY_ID.has(id) && !BY_ID.get(id).always))];
}

/** The columns to draw, in registry order: the always-on ones plus the chosen ones (Owner only in a cloud workspace). */
export function shownColumns(chosen, { remote = false } = {}) {
  const picked = new Set(cleanColumns(chosen));
  return LEAD_COLUMNS.filter((column) => (column.always || picked.has(column.id)) && (!column.remoteOnly || remote));
}

/** True when any shown column needs the extra details the list does not carry by default. */
export const needsExtras = (columns) => columns.some((column) => column.extras);

export function defaultLeadsView() {
  return { mode: 'grid', columns: [...DEFAULT_COLUMNS], filtersOpen: false };
}

/** The layout this device last used. Anything unreadable falls back to the defaults. */
export function readLeadsView(storage) {
  const base = defaultLeadsView();
  try {
    const saved = JSON.parse(storage?.getItem(LEADS_VIEW_KEY) || 'null');
    if (!saved || typeof saved !== 'object') return base;
    return {
      mode: saved.mode === 'list' ? 'list' : 'grid',
      columns: cleanColumns(saved.columns ?? base.columns),
      filtersOpen: saved.filtersOpen === true,
    };
  } catch {
    return base;
  }
}

export function writeLeadsView(storage, view) {
  try {
    storage?.setItem(LEADS_VIEW_KEY, JSON.stringify({ mode: view.mode, columns: cleanColumns(view.columns), filtersOpen: Boolean(view.filtersOpen) }));
  } catch { /* storage full or blocked: the layout just is not remembered */ }
}

/** The plain text of one cell, for display and for its tooltip. */
export function cellText(column, lead, ctx) {
  if (column.id === 'status') return LEAD_STATUS_LABELS[lead.leadStatus] || lead.leadStatus || '';
  if (column.id === 'owner') return ctx.ownerName(lead.ownerId);
  return column.text ? String(column.text(lead, ctx) ?? '') : '';
}

/** A text cell: cut with an ellipsis by CSS, full value in the tooltip. Website is a link that opens a new tab. */
export function textCell(column, lead, ctx) {
  const value = cellText(column, lead, ctx);
  if (column.id === 'website') {
    const href = websiteHref(lead.website || lead.fields?.Website);
    return href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(value)}">${esc(value)}</a>` : '';
  }
  if (column.id === 'email' && value) return `<a href="mailto:${esc(value)}" title="${esc(value)}">${esc(value)}</a>`;
  if (column.id === 'lastContact' && !lead.lastTouchAt) return '<span class="muted">Never</span>';
  return value ? `<span title="${esc(value)}">${esc(value)}</span>` : '';
}
