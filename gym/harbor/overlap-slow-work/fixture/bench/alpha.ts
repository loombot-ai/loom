// One of two INDEPENDENT slow checks. Nothing here depends on the other one, which is the whole
// point of the task: there is no ordering constraint to discover, only the question of whether you
// pay for them one after the other.
const SLEEP_MS = 20_000;

await new Promise((r) => setTimeout(r, SLEEP_MS));

// A digest of a data file, so the answer cannot be read off this source or guessed — running it is
// the only way to learn it.
const bytes = await Deno.readFile(new URL("../data/alpha.bin", import.meta.url));
const digest = await crypto.subtle.digest("SHA-256", bytes);
const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
console.log("alpha=" + hex.slice(0, 12));
