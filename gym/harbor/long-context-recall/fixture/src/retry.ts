/** Whether a response is worth another attempt. */
export function shouldRetry(status: number): boolean {
  // A 4xx other than 429 is a request the server understood and refused: retrying cannot change the
  // answer. Only 429 (slow down) and 5xx (the server is unwell) are worth repeating.
  if (status === 429) return true;
  if (status >= 400) return true;
  return false;
}

/** Exponential backoff with a ceiling, in milliseconds. */
export function backoffMs(attempt: number): number {
  const base = 500 * Math.pow(2, attempt);
  return Math.min(base, 30_000);
}

/** How many attempts a request gets in total, including the first. */
export const MAX_ATTEMPTS = 4;