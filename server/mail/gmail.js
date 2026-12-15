import { b64urlEncode, encodeText } from '../crypto.js';

/** The small part of the Gmail API that sending and reply-checking need. No library: plain fetch calls. */

export const GMAIL_SCOPES = 'openid email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';

/** What a mailbox that must be connected again says, by why Google refused it. */
export const RECONNECT = 'Google no longer lets NEXUS use this mailbox. Connect it again.';
export const OTHER_APP = 'This mailbox was connected through a different Google app than the one NEXUS uses now. Connect it again.';

export class GmailError extends Error {
  constructor(status, message, { revoked = false, clientFault = false, otherApp = false } = {}) {
    super(message);
    this.status = status;
    /**
     * Google refused this mailbox (invalid_grant, or 401 from Gmail), or its saved access was given to another Google
     * app (otherApp): it must be connected again.
     */
    this.revoked = revoked || otherApp;
    /** What the mailbox shows its owner. */
    this.reconnectReason = otherApp ? OTHER_APP : RECONNECT;
    /** Google refused our OAuth client (wrong or unknown GMAIL_CLIENT_ID or GMAIL_CLIENT_SECRET): a setup fault, not the mailbox. */
    this.clientFault = clientFault;
    /** Worth trying again later: Google was busy or asked us to slow down. */
    this.temporary = status === 429 || status >= 500;
  }
}

/** The OAuth app used for mailboxes. It can be the sign-in app or a separate one owned by the outreach domain. */
export function mailClient(env) {
  return { id: env.GMAIL_CLIENT_ID || env.GOOGLE_CLIENT_ID, secret: env.GMAIL_CLIENT_SECRET || env.GOOGLE_CLIENT_SECRET };
}

export async function accessToken(fetchImpl, env, refreshToken) {
  const client = mailClient(env);
  const response = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: client.id, client_secret: client.secret, refresh_token: refreshToken, grant_type: 'refresh_token' }).toString(),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    // invalid_client: Google does not accept our client id and secret, so no mailbox can work (a setup fault).
    // unauthorized_client: Google accepted them, but this mailbox's saved access was given to another app, for example
    // one NEXUS used before. Only this mailbox is affected; connecting it again fixes it.
    throw new GmailError(response.status, detail.error_description || detail.error || 'Google would not renew access to the mailbox', {
      revoked: detail.error === 'invalid_grant', clientFault: detail.error === 'invalid_client', otherApp: detail.error === 'unauthorized_client',
    });
  }
  return (await response.json()).access_token;
}

async function call(fetchImpl, token, path, init = {}) {
  const response = await fetchImpl(`${GMAIL_API}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers || {}) } });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new GmailError(response.status, detail.error?.message || `Gmail answered ${response.status}`, { revoked: response.status === 401 });
  }
  return response.json();
}

const headerText = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
const encodeWord = (value) => (/^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${btoa(String.fromCharCode(...encodeText(value)))}?=`);

function base64Lines(text) {
  const bytes = encodeText(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/(.{76})/g, '$1\r\n');
}

/**
 * A plain-text email as Gmail wants it. `messageId` is ours, so a later follow-up can refer to it;
 * `inReplyTo` and `references` put a follow-up in the same conversation as the first email.
 */
export function buildMime({ from, fromName = '', to, subject, body, messageId, inReplyTo = '', references = '' }) {
  const sender = fromName ? `${encodeWord(headerText(fromName).replace(/["<>]/g, ''))} <${headerText(from)}>` : headerText(from);
  const lines = [
    `From: ${sender}`,
    `To: ${headerText(to)}`,
    `Subject: ${encodeWord(headerText(subject))}`,
    `Message-ID: ${messageId}`,
    ...(inReplyTo ? [`In-Reply-To: ${headerText(inReplyTo)}`, `References: ${headerText(references || inReplyTo)}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(String(body).replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n')),
  ];
  return lines.join('\r\n');
}

export async function sendMessage(fetchImpl, token, { mime, threadId = null }) {
  return call(fetchImpl, token, '/messages/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ raw: b64urlEncode(encodeText(mime)), ...(threadId ? { threadId } : {}) }),
  });
}

export const profile = (fetchImpl, token) => call(fetchImpl, token, '/profile');

/**
 * One page of new inbox messages since `historyId`, in the order Gmail recorded them. Each history record carries its
 * own id, which is a safe place to restart from once all its messages are dealt with, and each message its conversation.
 * Returns `{ records: [{ id, messages: [{ id, threadId }] }], historyId, nextPageToken, expired }`. `expired` means
 * Gmail no longer keeps history that far back.
 */
export async function inboxHistory(fetchImpl, token, historyId, pageToken = null) {
  try {
    const result = await call(fetchImpl, token, `/history?startHistoryId=${encodeURIComponent(historyId)}&historyTypes=messageAdded&labelId=INBOX&maxResults=500${
      pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`);
    const records = (result.history || []).map((item) => ({
      id: item.id ? String(item.id) : null,
      messages: (item.messagesAdded || []).map((added) => added.message).filter((message) => message?.id)
        .map((message) => ({ id: message.id, threadId: message.threadId || null })),
    }));
    return { records, historyId: result.historyId ? String(result.historyId) : historyId, nextPageToken: result.nextPageToken || null, expired: false };
  } catch (error) {
    if (error.status === 404) return { records: [], historyId: null, nextPageToken: null, expired: true };
    throw error;
  }
}

/** One page of inbox messages received after `after` (a Date), newest first: `{ messages: [{ id, threadId }], nextPageToken }`. */
export async function inboxSince(fetchImpl, token, after, pageToken = null) {
  const query = encodeURIComponent(`after:${Math.floor(after.getTime() / 1000)}`);
  const result = await call(fetchImpl, token, `/messages?labelIds=INBOX&maxResults=500&q=${query}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`);
  return { messages: (result.messages || []).filter((message) => message?.id).map((message) => ({ id: message.id, threadId: message.threadId || null })), nextPageToken: result.nextPageToken || null };
}

/** The thread and the few headers needed to tell a reply from a bounce or an out-of-office note. */
export async function messageSummary(fetchImpl, token, id) {
  const names = ['From', 'Subject', 'Message-ID', 'Auto-Submitted', 'X-Failed-Recipients', 'X-Autoreply', 'Precedence'];
  const result = await call(fetchImpl, token, `/messages/${encodeURIComponent(id)}?format=metadata${names.map((name) => `&metadataHeaders=${name}`).join('')}`);
  const headers = Object.fromEntries((result.payload?.headers || []).map((header) => [header.name.toLowerCase(), header.value]));
  return { id: result.id, threadId: result.threadId, labels: result.labelIds || [], headers, snippet: result.snippet || '', internalDate: result.internalDate || null };
}

/** The whole message, for reading a reply's text. One request; attachments are not downloaded. */
export const fullMessage = (fetchImpl, token, id) => call(fetchImpl, token, `/messages/${encodeURIComponent(id)}?format=full`);

/**
 * What an incoming message in one of our conversations is. `ownAddress` is the mailbox's own address: an email it sent
 * to itself (a lead at a plus-address of the same account, puja+lead1@x for puja@x) comes back with both SENT and
 * INBOX labels and From the mailbox, and is ours, not the lead replying. The same holds for anything else From it.
 */
export function classifyIncoming({ headers, labels = [] }, ownAddress = '') {
  if (labels.includes('SENT') && !labels.includes('INBOX')) return 'ours';
  const from = String(headers.from || '').toLowerCase();
  const own = String(ownAddress || '').trim().toLowerCase();
  if (own && (/<([^>]+)>/.exec(from)?.[1] || from).trim() === own) return 'ours';
  if (headers['x-failed-recipients'] || /mailer-daemon|postmaster@|mail delivery (sub)?system/.test(from)) return 'bounce';
  const auto = String(headers['auto-submitted'] || '').toLowerCase();
  if ((auto && auto !== 'no') || headers['x-autoreply'] || /auto[_-]?reply|bulk|junk/.test(String(headers.precedence || '').toLowerCase())) return 'auto';
  return 'reply';
}
