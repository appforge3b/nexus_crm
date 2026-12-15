/**
 * Checks every email must pass before a person can approve it, and the footer the law requires.
 * The rules come from the campaign playbook: plain text, at most one link, a postal address and a way to opt out,
 * and none of the promises we must never make. Everything here is pure, and shared: the server checks every email
 * with it, and the Queue uses it to show which emails in a batch cannot be approved.
 */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LINK = /\bhttps?:\/\/[^\s<>()]+|\bwww\.[^\s<>()]+/gi;
export const BANNED = [
  ['compliant', /\bcompliant\b/i],
  ['certified', /\bcertified\b/i],
  ['guaranteed', /\bguarantee[ds]?\b/i],
  ['lawsuit-proof', /\blawsuit[- ]?proof\b/i],
];
export const MAX_SUBJECT = 120;
export const MAX_BODY = 6000;
export const MAX_SIGNATURE = 500;
export const MAX_SIGNATURE_LINES = 8;
/** Where a campaign email or an answer wants the mailbox's signature. Without it, the signature goes at the end. */
export const SIGNATURE_SPOT = '{signature}';

export const defaultMailSettings = () => ({ postalAddress: '', optOutLine: 'If you would rather not hear from me, reply "no thanks" and I will not write again.', paused: false, scannerUrl: '' });

/**
 * Why a scanner link cannot be used, or '' when it can (blank means no scanner). It must be an https address;
 * {website} in it is replaced by the lead's site when a rep opens it.
 */
export function scannerUrlProblem(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (text.length > 500 || /\s/.test(text)) return 'The scanner link must be a single https address.';
  try {
    if (new URL(text.split('{website}').join('example.com')).protocol !== 'https:') return 'The scanner link must start with https://';
  } catch {
    return 'The scanner link must be a single https address.';
  }
  return '';
}

export function cleanMailSettings(value = {}) {
  const base = defaultMailSettings();
  const text = (input, limit) => String(input ?? '').replace(/\r\n?/g, '\n').trim().slice(0, limit);
  return {
    postalAddress: text(value.postalAddress, 300),
    optOutLine: 'optOutLine' in value ? text(value.optOutLine, 300) : base.optOutLine,
    paused: value.paused === true,
    scannerUrl: scannerUrlProblem(value.scannerUrl) ? '' : text(value.scannerUrl, 500),
  };
}

/** A signature as it is saved: plain text, Windows line ends made plain, no blank lines at either end. */
export function cleanSignature(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').split('\n').map((line) => line.trimEnd()).join('\n').trim();
}

/**
 * Why a signature cannot be saved, in plain words. An empty list means it can. The same rules as an email: plain text,
 * none of the words we never use. A link in it counts towards an email's one link, so it may hold one at most.
 */
export function signatureProblems(value) {
  const text = cleanSignature(value);
  const problems = [];
  if (text.length > MAX_SIGNATURE) problems.push(`Keep the signature under ${MAX_SIGNATURE} characters.`);
  if (text.split('\n').length > MAX_SIGNATURE_LINES) problems.push(`Keep the signature to ${MAX_SIGNATURE_LINES} lines or fewer.`);
  if (/<\/?[a-z][^>]*>/i.test(text)) problems.push('Use plain text only, with no HTML. Images and animations cannot be used.');
  if (/\{[\w:. -]+\}/.test(text)) problems.push('A signature cannot hold {placeholders}. Write the words out.');
  for (const [word, pattern] of BANNED) if (pattern.test(text)) problems.push(`Remove the word “${word}”. We never promise that.`);
  const links = text.match(LINK) || [];
  if (links.length > 1) problems.push(`Use one link at most (this has ${links.length}).`);
  return problems;
}

/**
 * An email's text with the mailbox's signature: where {signature} is, or else under the text. With no signature,
 * {signature} is simply taken out.
 */
export function withSignature(body, signature) {
  const text = String(body ?? '').replace(/\r\n?/g, '\n');
  const sign = cleanSignature(signature);
  if (text.includes(SIGNATURE_SPOT)) return text.split(SIGNATURE_SPOT).join(sign).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return sign ? `${text.trim()}\n\n${sign}` : text.trim();
}

/** Problems with the signed email, each one that only the signature causes saying so, so the rep knows where to look. */
export function signedProblems(withIt, without, mailbox) {
  return withIt.map((problem) => (without.includes(problem) ? problem : `${problem} This comes from the signature of ${mailbox.email}.`));
}

/** The lines added under every email: who sent it, where they are, and how to stop hearing from them. */
export function footer(settings) {
  return [settings.optOutLine, settings.postalAddress].map((line) => String(line ?? '').trim()).filter(Boolean).join('\n');
}

export function withFooter(body, settings) {
  return `${String(body ?? '').replace(/\r\n?/g, '\n').trim()}\n\n--\n${footer(settings)}`;
}

/**
 * Problems that stop an email being approved, in plain words. An empty list means it may go.
 * `footer: false` is for answering a reply: a conversation the lead started needs no opt-out footer or postal address.
 */
export function lintEmail({ subject, body, to, settings = {}, footer: needsFooter = true }) {
  const problems = [];
  const text = `${subject ?? ''}\n${body ?? ''}`;
  if (!EMAIL.test(String(to ?? '').trim())) problems.push('The lead has no valid email address.');
  if (!String(subject ?? '').trim()) problems.push('Add a subject line.');
  else if (String(subject).length > MAX_SUBJECT) problems.push(`The subject is longer than ${MAX_SUBJECT} characters.`);
  if (/[\r\n]/.test(String(subject ?? '').trim())) problems.push('The subject must be a single line.');
  if (!String(body ?? '').trim()) problems.push('The message is empty.');
  else if (String(body).length > MAX_BODY) problems.push(needsFooter ? 'The message is too long for a first-contact email.' : 'The answer is too long.');
  const unfilled = [...new Set(text.match(/\{[\w:. -]+\}/g) || [])].filter((spot) => spot !== SIGNATURE_SPOT);
  if (unfilled.length) problems.push(`Fill in or remove: ${unfilled.join(', ')}.`);
  for (const [word, pattern] of BANNED) if (pattern.test(text)) problems.push(`Remove the word “${word}”. We never promise that.`);
  if (/<\/?[a-z][^>]*>/i.test(String(body ?? ''))) problems.push('Use plain text only, with no HTML.');
  const links = String(body ?? '').match(LINK) || [];
  if (links.length > 1) problems.push(`Use one link at most (this has ${links.length}).`);
  if (!needsFooter) return problems;
  if (!String(settings.postalAddress ?? '').trim()) problems.push('An admin must add the business postal address in the sending settings first.');
  if (!String(settings.optOutLine ?? '').trim()) problems.push('An admin must add the opt-out line in the sending settings first.');
  return problems;
}

/** True when an address is on the never-contact list (a full email or a whole domain). */
export function isSuppressed(email, suppression = []) {
  const value = String(email ?? '').trim().toLowerCase();
  if (!value) return false;
  const domain = value.slice(value.lastIndexOf('@') + 1);
  return suppression.some((entry) => {
    const item = String(entry ?? '').trim().toLowerCase().replace(/^@/, '');
    return item && (item === value || item === domain);
  });
}
