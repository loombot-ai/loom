/**
 * The team's batch score. Deliberately not guessable from the data: each reading is weighted by its
 * 1-based position, and the total is rounded down.
 */
export function scoreCsv(text: string): number {
  const rows = text.trim().split("\n").slice(1); // drop the header
  let total = 0;
  rows.forEach((row, i) => {
    const value = Number(row.split(",")[1]);
    total += value * (i + 1);
  });
  return Math.floor(total);
}
