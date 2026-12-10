/**
 * What an earlier crawl noticed on a lead's own website, turned into one plain sentence a rep may drop into an email.
 * The notes come from the import's "Site signals" field: a one-off check that may be out of date, so the Queue only lets
 * a rep add a sentence after they have looked at the site themselves. Pure: no DOM, no storage.
 *
 * All the wording lives here so it is easy to review and change. Each sentence is an observation and what it means
 * for a patient using a screen reader: no legal conclusions, no dates, no "fails" or "violates", and counts above 10
 * are rounded down ("more than 30") so a sentence stays true if the site changed a little since the crawl.
 */

export const FINDING_KINDS = ['overlay', 'pdf_forms', 'unlabelled_inputs', 'images_without_alt', 'missing_lang'];

/** The field the import put the crawl notes in. */
export const SIGNALS_FIELD = 'Site signals';

/** How each kind is written in the notes, now and in older imports. A count, when there is one, is the first number. */
const PATTERNS = [
  ['overlay', /\boverlay\b/i],
  ['pdf_forms', /\bpdf forms?\b|\bpdf form\(s\)/i],
  ['unlabelled_inputs', /\b(unlabell?ed (inputs?|fields?)|form fields? without labels?)\b/i],
  ['images_without_alt', /\b(imgs?|images?) without alt\b/i],
  ['missing_lang', /\bmissing html lang\b|\bno html lang\b/i],
];

const COUNTED = new Set(['pdf_forms', 'unlabelled_inputs', 'images_without_alt']);

/** "4", or "more than 30" for anything above 10, so the sentence stays true if the real count is a little lower. */
export function aboutCount(count) {
  const n = Math.floor(Number(count));
  if (!Number.isFinite(n) || n < 1) return '';
  if (n <= 10) return String(n);
  const step = n > 100 ? 100 : 10;
  return `more than ${Math.floor((n - 1) / step) * step}`;
}

/** The sentence for one kind. `count` matters only for the kinds that are counted; returns '' when it cannot be said. */
export function findingSentence(kind, count = 0) {
  const n = Math.floor(Number(count)) || 0;
  const about = aboutCount(n);
  const one = n === 1;
  switch (kind) {
    case 'overlay':
      return 'I noticed your site uses an accessibility overlay widget, which changes how pages look but not how they are built, so patients using screen readers can still run into the same problems.';
    case 'pdf_forms':
      if (!about) return '';
      return one
        ? 'I noticed 1 of the forms on your site is a PDF, which can be hard or impossible to fill in for someone using a screen reader.'
        : `I noticed ${about} of the forms on your site are PDFs, which can be hard or impossible to fill in for someone using a screen reader.`;
    case 'unlabelled_inputs':
      if (!about) return '';
      return one
        ? 'I noticed 1 field in the forms on your site has no label, so someone using a screen reader cannot tell what to type in it.'
        : `I noticed ${about} fields in the forms on your site have no label, so someone using a screen reader cannot tell what to type in them.`;
    case 'images_without_alt':
      if (!about) return '';
      return one
        ? 'I noticed 1 image on your site has no text description, so someone using a screen reader cannot tell what it shows.'
        : `I noticed ${about} images on your site have no text description, so someone using a screen reader cannot tell what they show.`;
    case 'missing_lang':
      return 'I noticed your pages do not say which language they are written in, so a screen reader may read them aloud with the wrong pronunciation.';
    default:
      return '';
  }
}

/**
 * Turns the notes ("12 PDF form(s); accessibility overlay widget; 33 unlabelled inputs") into findings
 * `{ kind, count, sentence }`, one per kind, in a fixed order. Anything it does not recognise is left out, never shown raw.
 */
export function parseSignals(text) {
  const found = new Map();
  for (const part of String(text ?? '').split(/[;\n]/)) {
    const piece = part.trim();
    if (!piece || piece.length > 200) continue;
    const match = PATTERNS.find(([, pattern]) => pattern.test(piece));
    if (!match) continue;
    const [kind] = match;
    const count = COUNTED.has(kind) ? Number((piece.match(/\d+/) || [])[0]) || 0 : 0;
    if (COUNTED.has(kind) && count < 1) continue;
    if (!found.has(kind) || count > found.get(kind)) found.set(kind, count);
  }
  return FINDING_KINDS.filter((kind) => found.has(kind)).map((kind) => {
    const count = found.get(kind);
    return { kind, count, sentence: findingSentence(kind, count) };
  }).filter((finding) => finding.sentence);
}

/** The findings for a lead, from its imported notes. */
export function findingsFor(contact) {
  return parseSignals(contact?.fields?.[SIGNALS_FIELD]);
}

/** The lead's website as a link that opens it, or '' when there is none worth opening. */
export function websiteHref(site) {
  const value = String(site ?? '').trim();
  if (!value || /\s/.test(value)) return '';
  const href = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(href);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch {
    return '';
  }
}

/** The admin's scanner link for this site, with {website} filled in, or '' when there is no scanner or no site. */
export function scannerHref(template, site) {
  const value = String(template ?? '').trim();
  const website = String(site ?? '').trim();
  if (!value || !website || !/^https:\/\//i.test(value)) return '';
  return value.split('{website}').join(encodeURIComponent(website));
}

/** The body as [paragraph, gap, paragraph, gap, …], keeping each gap exactly as written so a removal undoes an insert. */
const tokensOf = (body) => String(body ?? '').replace(/\r\n?/g, '\n').split(/(\n[ \t]*\n+)/);
const paragraphsOf = (body) => tokensOf(body).filter((_, index) => index % 2 === 0);

/**
 * Puts a sentence in as its own paragraph after the greeting (the first paragraph), and after any finding already
 * added there, so several findings read in the order they were added. Returns the body unchanged if it is already in.
 */
export function insertFinding(body, sentence, others = []) {
  const text = String(body ?? '').replace(/\r\n?/g, '\n');
  const line = String(sentence ?? '').trim();
  if (!line || hasFindingParagraph(text, line)) return text;
  if (!text.trim()) return line;
  let tokens = tokensOf(text);
  // No blank line at all: treat the first line as the greeting.
  if (tokens.length === 1 && text.includes('\n')) {
    const at = text.indexOf('\n');
    tokens = [text.slice(0, at), '\n\n', text.slice(at + 1)];
  }
  const known = new Set(others.map((item) => String(item ?? '').trim()).filter(Boolean));
  let at = 2;
  while (at < tokens.length && known.has(tokens[at].trim())) at += 2;
  if (at >= tokens.length) tokens.push('\n\n', line);
  else tokens.splice(at, 0, line, '\n\n');
  return tokens.join('');
}

/** True when the sentence is still in the body as its own, unedited paragraph. */
export function hasFindingParagraph(body, sentence) {
  const line = String(sentence ?? '').trim();
  return Boolean(line) && paragraphsOf(body).some((paragraph) => paragraph.trim() === line);
}

/** Takes out exactly the paragraph that is this sentence, if it is still unedited; anything else is left as it is. */
export function removeFinding(body, sentence) {
  const text = String(body ?? '').replace(/\r\n?/g, '\n');
  const line = String(sentence ?? '').trim();
  const tokens = tokensOf(text);
  const at = tokens.findIndex((token, index) => index % 2 === 0 && line && token.trim() === line);
  if (at < 0) return text;
  if (at + 1 < tokens.length) tokens.splice(at, 2);
  else if (at > 0) tokens.splice(at - 1, 2);
  else tokens.splice(at, 1);
  return tokens.join('');
}

/** The kinds whose sentence is still in the body word for word, to record with the approved email. */
export function findingsInBody(body, findings = []) {
  const text = String(body ?? '').replace(/\s+/g, ' ');
  return findings.filter((finding) => finding.sentence && text.includes(finding.sentence)).map((finding) => finding.kind);
}

/** Only known kinds, each once, in the fixed order. What the server keeps from an approve request. */
export function cleanFindingKinds(value) {
  const list = Array.isArray(value) ? value.map(String) : [];
  return FINDING_KINDS.filter((kind) => list.includes(kind));
}
