// THE WORDS A SPAN IS SAID IN - the ladder `client/panel.js` prints every duration with, here so a row drawn
// anywhere says a day the same way. NOTHING HERE TOUCHES THE DOM.

export const MINUTE_S = 60;
export const HOUR_S = 60 * MINUTE_S;
export const DAY_S = 24 * HOUR_S;
export const MONTH_S = 30 * DAY_S;

/**
 * A WALL-CLOCK INSTANT THIS PAGE MAY MEASURE FROM, or null when the record carries none. An absent timestamp is
 * not time zero: `registry.list` answers 0 for one, and `Date.now() - 0` would print "498327h".
 */
export function instantAt(at) {
  return typeof at === "number" && isFinite(at) && at > 0 ? at : null;
}

/** The date part, in this reader's own zone: how a span past a month is said. */
export function ymd(at) {
  const d = new Date(at);
  const pad = function (n) {
    return (n < 10 ? "0" : "") + n;
  };
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

/** 1 minute, 4 minutes - never 1 minutes. */
export function counted(n, unit) {
  return n + " " + unit + (n === 1 ? "" : "s");
}

/**
 * A SPAN, AS THE WORDS FOR IT: `{ dated: false, words: "less than a minute" | "4 minutes" | "5 hours" |
 * "3 days" }`, or `{ dated: true, words: "2026-10-19" }` - or NULL when there is no instant to measure from.
 *
 * ONE LADDER FOR EVERY DURATION THIS PRODUCT PRINTS, so two renderers cannot disagree about what a day is.
 */
export function spanWords(at) {
  const from = instantAt(at);
  if (from === null) return null;
  const s = Math.max(0, Math.round((Date.now() - from) / 1000));
  if (s < MINUTE_S) return { dated: false, words: "less than a minute" };
  if (s < HOUR_S) return { dated: false, words: counted(Math.round(s / MINUTE_S), "minute") };
  if (s < DAY_S) return { dated: false, words: counted(Math.round(s / HOUR_S), "hour") };
  if (s < MONTH_S) return { dated: false, words: counted(Math.round(s / DAY_S), "day") };
  return { dated: true, words: ymd(from) };
}

/** LAST ACTIVITY in the words a person reads at a glance: how long ago, never a timestamp. */
export function since(at) {
  const span = spanWords(at);
  if (span === null) return "nothing said yet";
  return span.dated ? span.words : span.words + " ago";
}

/** WHEN IT BEGAN, in short absolute words - the stable identity a name is not. */
export function began(at) {
  if (!at) return "unknown";
  const d = new Date(at);
  const pad = function (n) {
    return (n < 10 ? "0" : "") + n;
  };
  const clock = pad(d.getHours()) + ":" + pad(d.getMinutes());
  if (d.toDateString() === new Date().toDateString()) return clock;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " + clock;
}
