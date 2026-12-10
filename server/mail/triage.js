/**
 * Sorts a reply into a category with plain, readable rules: no AI and nothing sent anywhere.
 * The rules are deliberately cautious. A reply that matches more than one kind, or none clearly, is "other"
 * (or "question" when it asks something), so a rep reads it rather than trusting a wrong label.
 * The category only suggests what to do next. Nothing here changes a lead: even "opt_out" waits for the rep to confirm.
 */

export const REPLY_CATEGORIES = ['interested', 'question', 'not_now', 'not_interested', 'wrong_person', 'opt_out', 'other'];

export const REPLY_CATEGORY_LABELS = {
  interested: 'Interested',
  question: 'Question',
  not_now: 'Not now',
  not_interested: 'Not interested',
  wrong_person: 'Wrong person',
  opt_out: 'Asked to stop',
  other: 'Other',
};

/** Asking us to stop always wins: missing one is worse than a rep un-ticking it. Our own opt-out line asks for "no thanks". */
const OPT_OUT = [
  /\bunsubscribe\b/,
  /\bremove (me|us|my (email|address|name))\b/,
  /\btake (me|us) off\b/,
  /\boff (of )?your (mailing |email |contact )?list\b/,
  /\b(stop|quit|cease) (emailing|e-mailing|contacting|writing|sending)\b/,
  /\bdo not (email|e-mail|contact|write|send)\b/,
  /\bdon'?t (email|e-mail|contact|write to|send)\b/,
  /\bnever (contact|email|e-mail|write to) (me|us)\b/,
  /\bopt(ing)?[- ]?out\b/,
  /^\s*no,? thanks?( you)?[\s.!]*$/,
  /^\s*no thank you[\s.!]*$/,
  /\bplease stop\b/,
];

const RULES = {
  wrong_person: [
    /\bwrong (person|contact|email|address|office|practice)\b/,
    /\bnot the (right|correct|best) (person|contact)\b/,
    /\bno longer (with|at|employed|works?|working)\b/,
    /\bnot (employed|working) (at|for|here|there)\b/,
    /\b(has|have) (left|retired)\b/,
    /\b(doesn'?t|does not|don'?t|do not) work (here|there|at)\b/,
    /\bi('?m| am) not (the|in charge|responsible)\b/,
    /\bnot responsible for\b/,
  ],
  not_interested: [
    /\bnot interested\b/,
    /\bno longer interested\b/,
    /\b(we'?re|we are|i'?m|i am) (all set|good|covered|fine)\b/,
    /\b(already|currently) (have|has|use|using|work with|working with)\b/,
    /\bno need\b/,
    /\bnot (something|anything) we\b/,
    /\bnot a (fit|priority) for us\b/,
    /\bwe('?ll| will) pass\b/,
    /\bno,? thank(s| you)\b/,
  ],
  not_now: [
    /\bnot (right )?now\b/,
    /\bnot at (this|the moment|the present)( time)?\b/,
    /\bmaybe (later|next)\b/,
    /\b(next|in the new|after the new) (year|quarter|month)\b/,
    /\b(reach|circle|check|follow) (back|up) (in|after|next|later|with me (in|after))\b/,
    /\b(reach|get) (back )?out (again )?(in|after)\b/,
    /\bafter the (holidays|new year|first of the year)\b/,
    /\b(too )?busy (right now|at the moment|this (week|month))\b/,
    /\bnot a good time\b/,
    /\bin a (few|couple of) (weeks|months)\b/,
  ],
  interested: [
    /\b(i'?m|i am|we'?re|we are|would be|i'?d be|we'?d be) (very |definitely |somewhat )?interested\b/,
    /\b(sounds|looks) (good|great|interesting)\b/,
    /\blet'?s (talk|chat|connect|set (something|a time) up|schedule|do it)\b/,
    /\b(happy|glad|open) to (talk|chat|connect|meet|hop on|discuss)\b/,
    /\b(set|schedule|book) (up )?(a|the) (call|meeting|time|chat)\b/,
    /\b(call|phone|reach) me\b/,
    /\bmy (cell|phone|number|direct line) is\b/,
    /\bwhat (times?|days?) (work|are you|is good)\b/,
    /\b(i'?m|i am|we'?re|we are) (free|available)\b/,
    /\b(tell|send) me more\b/,
    /\bmore (info|information|details)\b/,
    /\byes,? please\b/,
  ],
};

/** The words of a reply that count: lower case, curly quotes straightened, spaces collapsed. */
function normalise(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Picks the category for a reply's text (already trimmed of the quoted email). */
export function triageReply(text) {
  const words = normalise(text);
  if (!words) return 'other';
  if (OPT_OUT.some((pattern) => pattern.test(words))) return 'opt_out';
  // "not interested" must not also read as "interested".
  const forInterest = words.replace(/\b(not|no longer|never|isn'?t|aren'?t|wasn'?t)( (really|very|currently|at all))? interested\b/g, ' ');
  const matched = Object.entries(RULES)
    .filter(([category, patterns]) => patterns.some((pattern) => pattern.test(category === 'interested' ? forInterest : words)))
    .map(([category]) => category);
  if (matched.length === 1) return matched[0];
  if (matched.length > 1) return 'other';
  return /\?/.test(words) ? 'question' : 'other';
}
