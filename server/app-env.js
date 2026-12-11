/**
 * Which copy of NEXUS this is. Production leaves APP_ENV unset. The staging site and the staging sending job set
 * APP_ENV = "staging" as a plain variable in their Wrangler config.
 */
export const isStaging = (env) => env?.APP_ENV === 'staging';

/**
 * Whether email really goes out. Only MAIL_MODE = "live" sends, and never on staging, whatever MAIL_MODE says,
 * so a copied secret or a typo there can never mail a real lead.
 */
export const mailIsLive = (env) => env?.MAIL_MODE === 'live' && !isStaging(env);
