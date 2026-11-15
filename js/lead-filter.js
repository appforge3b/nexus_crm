/**
 * The one definition of a lead filter, shared by the browser and the server.
 * The browser builds and stores these (saved segments, the URL); the server turns them into SQL (server/leads.js);
 * small workspaces run them in memory with `matchesLead`.
 */

export const LEAD_STATUSES = ['new', 'working', 'replied', 'interested', 'meeting', 'not_interested', 'bad_data'];

export const LEAD_STATUS_LABELS = {
  new: 'New',
  working: 'Working',
  replied: 'Replied',
  interested: 'Interested',
  meeting: 'Meeting booked',
  not_interested: 'Not interested',
  bad_data: 'Bad data',
};

/** Activity types that count as reaching out to someone. */
export const TOUCH_TYPES = ['call', 'email', 'meeting', 'whatsapp', 'linkedin'];

export const CONTACT_STATUSES = ['prospect', 'active', 'customer', 'inactive'];
const HAS = ['email', 'phone', 'linkedin'];
const MAX_VALUES = 50;

function strings(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item) => typeof item === 'string' && item && item.length <= 100))].slice(0, MAX_VALUES);
}

function oneOf(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

function isoDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value : '';
}

/** Returns a filter with every field present and well-typed; unknown fields are dropped. */
export function normalizeLeadFilter(raw) {
  const f = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const score = Number(f.scoreMin);
  return {
    q: typeof f.q === 'string' ? f.q.trim().slice(0, 200) : '',
    tagsAll: strings(f.tagsAll),
    tagsAny: strings(f.tagsAny),
    tagsNone: strings(f.tagsNone),
    lists: strings(f.lists),
    owners: strings(f.owners),
    leadStatus: strings(f.leadStatus).filter((value) => LEAD_STATUSES.includes(value)),
    status: strings(f.status).filter((value) => CONTACT_STATUSES.includes(value)),
    has: strings(f.has).filter((value) => HAS.includes(value)),
    touched: oneOf(f.touched, ['never', 'yes'], ''),
    lastTouchBefore: isoDate(f.lastTouchBefore),
    lastTouchAfter: isoDate(f.lastTouchAfter),
    dnc: oneOf(f.dnc, ['exclude', 'only'], ''),
    source: typeof f.source === 'string' ? f.source.slice(0, 200) : '',
    importBatch: typeof f.importBatch === 'string' ? f.importBatch.slice(0, 100) : '',
    campaign: typeof f.campaign === 'string' ? f.campaign.slice(0, 100) : '',
    campaignState: oneOf(f.campaignState, ['active', 'paused', 'finished', 'stopped'], ''),
    notCampaign: typeof f.notCampaign === 'string' ? f.notCampaign.slice(0, 100) : '',
    scoreMin: f.scoreMin == null || f.scoreMin === '' || !Number.isFinite(score) ? null : score,
  };
}

/** Drops empty fields, so a filter serialises to a short, stable string for URLs and saved segments. */
export function compactLeadFilter(raw) {
  const filter = normalizeLeadFilter(raw);
  const out = {};
  for (const [key, value] of Object.entries(filter)) {
    if (Array.isArray(value) ? value.length : value !== '' && value != null) out[key] = value;
  }
  return out;
}

export function isEmptyLeadFilter(raw) {
  return Object.keys(compactLeadFilter(raw)).length === 0;
}

function words(text) {
  return String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
}

/**
 * In-memory version of the server query, for the demo and small workspaces.
 * `lead` has the shape the API returns: contact fields plus touchCount, lastTouchAt, tags and lists.
 */
export function matchesLead(lead, rawFilter, { userId = null } = {}) {
  const f = normalizeLeadFilter(rawFilter);
  const tags = lead.tags || [];
  const lists = lead.lists || [];
  if (f.q) {
    const haystack = words([lead.name, lead.company, lead.email, lead.title].join(' '));
    if (!words(f.q).every((word) => haystack.some((candidate) => candidate.startsWith(word)))) return false;
  }
  if (!f.tagsAll.every((tag) => tags.includes(tag))) return false;
  if (f.tagsAny.length && !f.tagsAny.some((tag) => tags.includes(tag))) return false;
  if (f.tagsNone.some((tag) => tags.includes(tag))) return false;
  if (f.lists.length && !f.lists.some((list) => lists.includes(list))) return false;
  if (f.owners.length) {
    const owner = lead.ownerId || null;
    const wanted = f.owners.map((id) => (id === 'me' ? userId : id));
    if (!(owner ? wanted.includes(owner) : f.owners.includes('none'))) return false;
  }
  if (f.leadStatus.length && !f.leadStatus.includes(lead.leadStatus || 'new')) return false;
  if (f.status.length && !f.status.includes(lead.status || 'prospect')) return false;
  if (f.has.some((field) => !lead[field])) return false;
  if (f.touched === 'never' && (lead.touchCount || 0) > 0) return false;
  if (f.touched === 'yes' && !(lead.touchCount > 0)) return false;
  if (f.lastTouchBefore && !(lead.lastTouchAt && lead.lastTouchAt < f.lastTouchBefore)) return false;
  if (f.lastTouchAfter && !(lead.lastTouchAt && lead.lastTouchAt >= f.lastTouchAfter)) return false;
  if (f.dnc === 'exclude' && lead.doNotContact) return false;
  if (f.dnc === 'only' && !lead.doNotContact) return false;
  if (f.source && lead.source !== f.source) return false;
  if (f.importBatch && lead.importBatchId !== f.importBatch) return false;
  if (f.scoreMin != null && !((lead.score || 0) >= f.scoreMin)) return false;
  const outreach = lead.outreach || {};
  if (f.campaign && !outreach[f.campaign]) return false;
  if (f.campaign && f.campaignState && outreach[f.campaign]?.state !== f.campaignState) return false;
  if (f.notCampaign && outreach[f.notCampaign]) return false;
  return true;
}
