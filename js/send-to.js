/**
 * The staging allow-list (STAGING_SEND_TO): which addresses staging may really email. Shared by the server, which
 * decides at sending time, and the Queue, which says beforehand whether an email will really go. Everything is pure.
 */

// Free mail services: listing a whole one would let staging write to anyone with an address there, so a bare
// domain of theirs never counts. A single full address at one (test.nexus2027@gmail.com) is allowed.
export const PUBLIC_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'ymail.com', 'aol.com', 'icloud.com',
  'me.com', 'mac.com', 'proton.me', 'protonmail.com', 'zoho.com', 'gmx.com', 'gmx.net', 'mail.com', 'yandex.com', 'fastmail.com',
  'comcast.net', 'att.net', 'verizon.net', 'sbcglobal.net', 'bellsouth.net', 'hey.com',
]);
// A domain with at least two labels (getnext.website), so a bare "com" or "website" can never match whole top-level domains.
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const ADDRESS = /^[a-z0-9._%+-]+@((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/;

/**
 * The list cleaned: comma-separated domains and/or full addresses. Anything malformed is dropped rather than widened:
 * "*" or any entry with a wildcard, an empty entry, a bare top-level domain, and a whole free mail domain (gmail.com).
 * A full address at a free mail service is kept: it matches only itself and its plus-addresses, compared exactly
 * (no Gmail dot or googlemail.com aliases).
 * Returns { domains, addresses, rejected } with lower-case entries.
 */
export function parseSendTo(value) {
  const domains = new Set();
  const addresses = new Set();
  const rejected = [];
  const entries = Array.isArray(value) ? value : String(value ?? '').split(',');
  for (const raw of entries) {
    const entry = String(raw ?? '').trim().toLowerCase();
    if (!entry) continue;
    const address = ADDRESS.exec(entry);
    if (address) addresses.add(entry);
    else if (!entry.includes('@') && DOMAIN.test(entry) && !PUBLIC_MAIL_DOMAINS.has(entry)) domains.add(entry);
    else rejected.push(entry);
  }
  return { domains, addresses, rejected };
}

/**
 * The list in words for the screen: "getnext.website addresses and test.nexus2027@gmail.com (with its plus-addresses)".
 * A domain is "<domain> addresses"; a full address is itself "with its plus-addresses".
 */
export function describeSendTo(list) {
  const items = (Array.isArray(list) ? list : String(list ?? '').split(',')).map((entry) => String(entry).trim()).filter(Boolean)
    .map((entry) => (entry.includes('@') ? `${entry} (with its plus-addresses)` : `${entry} addresses`));
  return items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items[0] || '';
}

/**
 * True when `to` is on the list: an address listed exactly, or a plus-address of it (puja+lead12@x for puja@x), or any
 * address on a listed domain, plus-addresses included, but not on its subdomains unless those are listed too. Case
 * does not matter. `list` is a STAGING_SEND_TO value or the array /api/mail returns.
 */
export function onSendToList(list, to) {
  const { domains, addresses } = parseSendTo(list);
  if (!domains.size && !addresses.size) return false;
  const value = String(to ?? '').trim().toLowerCase();
  const found = ADDRESS.exec(value);
  if (!found) return false;
  const domain = found[1];
  if (domains.has(domain)) return true;
  const local = value.slice(0, value.lastIndexOf('@'));
  return addresses.has(value) || addresses.has(`${local.split('+')[0]}@${domain}`);
}
