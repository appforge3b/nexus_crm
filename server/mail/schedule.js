/**
 * When an approved email goes out. Each mailbox sends inside a daily window in the recipients' time zone,
 * on working days only, spread across the window, and never more than its cap for the day.
 * A new mailbox starts low and grows week by week. Everything here is pure.
 */

export const DEFAULT_WINDOW = { timeZone: 'America/New_York', start: '08:00', end: '13:00', days: [1, 2, 3, 4, 5] };
export const RAMP_STEP = 10;
export const MAX_DAILY_CAP = 40;
const LOOK_AHEAD_DAYS = 45;
const MIN_LEAD_MS = 2 * 60_000;
const MAX_JITTER_MS = 3 * 60_000;

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formatters = new Map();
function formatter(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return formatters.get(timeZone);
}

/** The wall-clock reading of an instant in a time zone. */
export function zoned(date, timeZone) {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(date).map((part) => [part.type, part.value]));
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: WEEKDAYS[parts.weekday],
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    asUtc: Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second)),
  };
}

/** The instant at which a time zone's clock reads `day` (YYYY-MM-DD) and `minutes` past midnight. */
export function fromZoned(day, minutes, timeZone) {
  const [year, month, date] = day.split('-').map(Number);
  const wanted = Date.UTC(year, month - 1, date, 0, minutes);
  let guess = wanted;
  for (let round = 0; round < 3; round += 1) guess += wanted - zoned(new Date(guess), timeZone).asUtc;
  return new Date(guess);
}

function nextDay(day) {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10);
}

const toMinutes = (clock) => {
  const [hours, minutes] = String(clock).split(':').map(Number);
  return hours * 60 + (minutes || 0);
};

/**
 * How many emails a mailbox may send on a day: 10 a day in its first week, 20 in its second, up to its own cap.
 * Weeks count from `mailbox.rampStart`, the day of its first real send (see mailboxRow). A mailbox that has never
 * really sent has no rampStart and is in its first week, however long ago it was connected.
 */
export function capFor(mailbox, day) {
  const ceiling = Math.max(1, Math.min(MAX_DAILY_CAP, Number(mailbox.dailyCap) || MAX_DAILY_CAP));
  const started = Date.parse(`${mailbox.rampStart}T00:00:00Z`);
  const today = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(started) || today < started) return Math.min(ceiling, RAMP_STEP);
  return Math.min(ceiling, RAMP_STEP * (Math.floor((today - started) / (7 * 86_400_000)) + 1));
}

/**
 * The next free sending time for a mailbox. `taken` holds the times already given out (ISO strings).
 * Returns a Date, or null if nothing is free in the weeks ahead.
 */
export function nextSlot({ now, mailbox, taken = [], window = DEFAULT_WINDOW, random = Math.random }) {
  const { timeZone } = window;
  const opens = toMinutes(window.start);
  const closes = toMinutes(window.end);
  const byDay = new Map();
  for (const time of taken) {
    const at = new Date(time);
    const key = zoned(at, timeZone).day;
    const entry = byDay.get(key) || { count: 0, last: 0 };
    entry.count += 1;
    entry.last = Math.max(entry.last, at.getTime());
    byDay.set(key, entry);
  }
  let day = zoned(now, timeZone).day;
  for (let ahead = 0; ahead < LOOK_AHEAD_DAYS; ahead += 1, day = nextDay(day)) {
    const open = fromZoned(day, opens, timeZone);
    if (!window.days.includes(zoned(open, timeZone).weekday)) continue;
    const cap = capFor(mailbox, day);
    const used = byDay.get(day) || { count: 0, last: 0 };
    if (used.count >= cap) continue;
    const close = fromZoned(day, closes, timeZone).getTime();
    const gap = (close - open.getTime()) / cap;
    // Each email has its own place in the window (the nth goes n gaps after opening), moved a little so the times
    // do not look machine-made. Approvals that arrive later in the day follow on from now, still spaced apart.
    const earliest = Math.max(open.getTime() + used.count * gap, now.getTime() + MIN_LEAD_MS, used.last ? used.last + gap * 0.75 : 0);
    const slot = earliest + Math.floor(random() * Math.min(gap / 4, MAX_JITTER_MS));
    if (slot < close) return new Date(slot);
  }
  return null;
}
