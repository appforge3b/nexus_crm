/**
 * Rules for which published email addresses are safe to keep for an agency, and what kind each one is.
 * Pure functions, shared by the crawler (new crawls) and the scorer (which re-checks cached results).
 */

const ADDRESS = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

const WEBMAIL_DOMAINS = new Set([
  'gmail.com', 'yahoo.com', 'ymail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'aol.com', 'icloud.com', 'me.com',
  'comcast.net', 'att.net', 'sbcglobal.net', 'bellsouth.net', 'verizon.net', 'cox.net', 'charter.net', 'earthlink.net', 'protonmail.com',
]);

// Addresses that come from page furniture, not from the agency: image names, placeholders, error trackers, site builders,
// and the font and web-design credits that appear inside embedded licence text.
const JUNK = new RegExp([
  '\\.(png|jpe?g|gif|webp|svg)$', 'example\\.', 'sentry', 'wixpress', '@domain\\.com$', '@email\\.com$', 'yourdomain', 'godaddy',
  'wordpress\\.(org|com)', 'schema\\.org', 'no-?reply', '@build\\.version$', 'typedesign', 'typeset', 'fonts?@', '@.*fonts?\\.',
  'webmaster@', 'webdesign', 'websitedesign',
].join('|'), 'i');

const ROLE_LOCAL_PARTS = new Set([
  'info', 'information', 'admin', 'administrator', 'contact', 'contactus', 'intake', 'office', 'support', 'hr', 'jobs', 'careers',
  'hello', 'help', 'mail', 'email', 'inquiry', 'inquiries', 'enquiries', 'referral', 'referrals', 'billing', 'care', 'team', 'staff',
  'frontdesk', 'reception', 'service', 'services', 'customerservice', 'marketing', 'sales', 'general', 'main', 'homehealth', 'hospice',
  'nursing', 'scheduling', 'admissions', 'compliance', 'privacy',
]);

export function cleanEmail(value) {
  const email = String(value ?? '').trim().toLowerCase();
  return ADDRESS.test(email) ? email : '';
}

export function emailDomain(email) {
  return String(email).split('@')[1] ?? '';
}

export function isWebmail(email) {
  return WEBMAIL_DOMAINS.has(emailDomain(email));
}

export function isOwnDomain(email, siteDomain) {
  const domain = emailDomain(email);
  const site = String(siteDomain ?? '').toLowerCase().replace(/^www\./, '');
  return Boolean(site) && (domain === site || domain.endsWith(`.${site}`) || site.endsWith(`.${domain}`));
}

/** An address is kept only if it is on the agency's own website domain, or is a webmail address. Never a third party's. */
export function isAcceptableEmail(value, siteDomain) {
  const email = cleanEmail(value);
  if (!email || JUNK.test(email)) return false;
  return isOwnDomain(email, siteDomain) || isWebmail(email);
}

/** 'role' for shared inboxes such as info@, 'webmail' for personal-provider addresses, otherwise 'named'. */
export function classifyEmail(value) {
  const email = cleanEmail(value);
  if (!email) return '';
  const local = email.split('@')[0].replace(/[._-]/g, '').replace(/\d+$/, '');
  if (ROLE_LOCAL_PARTS.has(local)) return 'role';
  if (isWebmail(email)) return 'webmail';
  return 'named';
}

/** Best address from a page's candidates: own-domain before webmail, and a named person before a shared inbox. */
export function pickEmail(candidates, siteDomain) {
  const usable = [...new Set(candidates.map(cleanEmail))].filter((email) => isAcceptableEmail(email, siteDomain));
  const rank = (email) => (isOwnDomain(email, siteDomain) ? 0 : 2) + (classifyEmail(email) === 'named' ? 0 : 1);
  return usable.sort((a, b) => rank(a) - rank(b))[0] ?? '';
}

/** Addresses to try from raw HTML: mailto links, plus visible text with scripts, styles and comments removed. */
export function emailCandidates(html) {
  const found = [];
  const body = String(html ?? '');
  for (const match of body.matchAll(/mailto:([^"'?\s<>]+)/gi)) {
    try {
      found.push(decodeURIComponent(match[1]));
    } catch {
      found.push(match[1]);
    }
  }
  const visible = body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  for (const match of visible.matchAll(/\b([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\b/gi)) found.push(match[1]);
  return found;
}

/** Blanks any address that appears on more than one website: a shared address belongs to a vendor, not the agency. */
export function dropSharedEmails(rows, field = 'published_email') {
  const counts = new Map();
  for (const row of rows) if (row[field]) counts.set(row[field], (counts.get(row[field]) ?? 0) + 1);
  let dropped = 0;
  for (const row of rows) {
    if (row[field] && counts.get(row[field]) > 1) {
      row[field] = '';
      dropped += 1;
    }
  }
  return dropped;
}

/**
 * Whether a rep may email this account yet. Agreed 10 Dec 2026:
 *  - providers on the 2028 deadline are held for nurture, out of rep queues;
 *  - a first email needs an own-domain address (a named person or a shared inbox), a named administrator to address,
 *    and a website confirmed against CMS by phone or address;
 *  - anything else goes to research, with the list of what is missing.
 * A scan result is not required: the rep decides at send time whether to include one.
 */
export function readiness({ sizeTier, email, emailKind, mxOk, personName, websiteVerifiedBy }) {
  if (sizeTier === 'tier-2028') return { status: 'nurture', needs: [] };
  const needs = [];
  // "name+city": the site carries the organisation's name and its city or zip, found by search. A bare "name" match does not count.
  if (!/phone|address|name\+city/i.test(websiteVerifiedBy || '')) needs.push('website-check');
  if (!email) needs.push('email');
  else if (emailKind === 'webmail') needs.push('better-email');
  else if (mxOk === 'no') needs.push('working-email');
  if (!personName) needs.push('person');
  return { status: needs.length ? 'research' : 'sendable', needs };
}
