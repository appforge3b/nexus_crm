import { PUBLIC_MAIL_DOMAINS, onSendToList, parseSendTo } from '../js/send-to.js';

export { PUBLIC_MAIL_DOMAINS, parseSendTo };

/**
 * Which copy of NEXUS this is. Production leaves APP_ENV unset. The staging site and the staging sending job set
 * APP_ENV = "staging" as a plain variable in their Wrangler config.
 */
export const isStaging = (env) => env?.APP_ENV === 'staging';

/**
 * Whether email goes out to anyone at all: only MAIL_MODE = "live", and never on staging, whatever MAIL_MODE says,
 * so a copied secret or a typo there can never mail a real lead. Who may do what (Run now or Send now) follows this.
 * Whether one particular email really goes is mailMayGo below.
 */
export const mailIsLive = (env) => env?.MAIL_MODE === 'live' && !isStaging(env);

/** The staging allow-list, as shown to people: listed domains and addresses. Empty in production, whatever is set. */
export const sendToLabel = (env) => {
  if (!isStaging(env)) return [];
  const { domains, addresses } = parseSendTo(env.STAGING_SEND_TO);
  return [...domains, ...addresses];
};

/**
 * Whether this one email really goes out. Production: exactly as before, every email when MAIL_MODE is "live", none
 * otherwise; STAGING_SEND_TO is ignored there. Staging: only to the allow-list (see onSendToList); MAIL_MODE is not
 * consulted, and an empty or missing list means nothing is sent, as before.
 */
export const mailMayGo = (env, to) => (isStaging(env) ? onSendToList(env.STAGING_SEND_TO, to) : mailIsLive(env));

/**
 * Whether one approved email really goes when its time comes. Staging: exactly mailMayGo (the allow-list).
 * Production: only when sending is live now and was already live when the person approved it (`approvedLive`).
 * An email approved in test mode stays a test: it is recorded, not sent, even after MAIL_MODE becomes "live".
 */
export const approvedMayGo = (env, to, approvedLive) => (isStaging(env) ? mailMayGo(env, to) : mailIsLive(env) && approvedLive === true);

/** True when staging may really send to someone (the allow-list is not empty). */
export const stagingSends = (env) => sendToLabel(env).length > 0;
