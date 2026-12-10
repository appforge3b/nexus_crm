/**
 * Turns a Gmail message (format=full) into the plain text a rep needs to read: the reply itself, without the
 * quoted email underneath it. Everything here is pure. Reply text is written by strangers: it is only ever
 * stored and shown as text, never as HTML.
 */

export const MAX_REPLY_CHARS = 20_000;

function decodeBase64Url(data) {
  try {
    const base = String(data).replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base + '='.repeat((4 - (base.length % 4)) % 4));
    return new TextDecoder('utf-8', { fatal: false }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  } catch {
    return '';
  }
}

/** The first part of a type, searching nested multiparts depth first. Attachments (with a filename) are skipped. */
function findPart(part, type) {
  if (!part) return null;
  if (String(part.mimeType || '').toLowerCase() === type && part.body?.data && !part.filename) return part;
  for (const child of part.parts || []) {
    const found = findPart(child, type);
    if (found) return found;
  }
  return null;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Visible text of an HTML email: tags removed, line breaks kept, common entities decoded. */
export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<(script|style|head|title)[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<blockquote[\s\S]*?<\/blockquote\s*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (match, code) => {
      if (code[0] === '#') {
        const value = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(value) && value > 0 && value < 0x110000 ? String.fromCodePoint(value) : '';
      }
      return ENTITIES[code.toLowerCase()] ?? match;
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

/** Lines that start the quoted earlier email in common mail programs. Everything from such a line down is the quote. */
const QUOTE_START = [
  /^On .{1,200}wrote:\s*$/i,
  /^-{2,}\s*Original Message\s*-{2,}/i,
  /^_{5,}\s*$/,
  /^Sent from my (iPhone|iPad|Android|mobile)/i,
];

/**
 * The new text of a reply: quoted lines (starting with ">") and the quoted original below an "On … wrote:" line are
 * removed. Only cut where it is clearly a quote; if cutting would leave nothing, keep the text as it was.
 */
export function trimQuoted(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const kept = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    // "On Tue, 10 Dec 2026 at 09:14, Puja <p@x>\nwrote:" is sometimes wrapped over two lines.
    const joined = index + 1 < lines.length ? `${line} ${lines[index + 1]}` : line;
    // Outlook: "From: … / Sent: … / To: … / Subject: …" heads the quoted email.
    const outlook = /^From:\s.+/i.test(line.trim()) && lines.slice(index + 1, index + 4).some((next) => /^(Sent|Date):\s/i.test(next.trim()));
    if (outlook || QUOTE_START.some((pattern) => pattern.test(line.trim())) || (/^On\s/i.test(line.trim()) && /wrote:\s*$/i.test(joined.trim()) && line.length < 200)) break;
    if (/^\s*>/.test(line)) continue;
    kept.push(line);
  }
  const result = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return result || String(text ?? '').trim();
}

/** The readable text of a Gmail message: text/plain if there is one, otherwise the HTML part as text, then the snippet. */
export function replyText(message, { limit = MAX_REPLY_CHARS } = {}) {
  const payload = message?.payload;
  const plain = findPart(payload, 'text/plain');
  let text = plain ? decodeBase64Url(plain.body.data) : '';
  if (!text.trim()) {
    const html = findPart(payload, 'text/html');
    if (html) text = htmlToText(decodeBase64Url(html.body.data));
  }
  if (!text.trim()) text = String(message?.snippet ?? '');
  return trimQuoted(text).slice(0, limit);
}

/** "Asha Rao <asha@acme.example>" → { name: 'Asha Rao', email: 'asha@acme.example' }. */
export function parseAddress(value) {
  const text = String(value ?? '').trim();
  const angled = /^(.*)<([^>]+)>\s*$/.exec(text);
  const email = (angled ? angled[2] : text).trim().toLowerCase();
  const name = angled ? angled[1].trim().replace(/^"|"$/g, '').trim() : '';
  return { name: name.slice(0, 200), email: email.slice(0, 320) };
}
