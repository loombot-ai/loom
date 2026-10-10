/** Truncate to `limit` characters, appending an ellipsis when it had to cut. */
export function truncate(s: string, limit: number): string {
  if (s.length <= limit) return s;
  // BUG: cuts one character too many. `limit` is the budget for the RESULT, and the ellipsis is part
  // of it, so the slice should be `limit - 1`... but only when the ellipsis is added.
  return s.slice(0, limit - 2) + "…";
}
