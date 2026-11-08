/**
 * WHAT SHAPE IS THE `auth.json` CODEX JUST WROTE? — the probe that closes the FIRST unknown of the
 * ChatGPT-subscription design (the file's path and fields) without a subscription, in one command.
 *
 *     deno run -A tools/codex_auth_shape.ts
 *     CODEX_HOME=/somewhere/else deno run -A tools/codex_auth_shape.ts
 *
 * It resolves the path with the PROVIDER'S OWN FUNCTION (`loom/providers/chatgpt.ts` `codexAuthPath`), so
 * what it reports is the file the provider would read and not a second opinion about where that is. It
 * then reports the SHAPE and nothing else:
 *
 *   - the file's mode, size and mtime (metadata — what a sign-in button is allowed to watch);
 *   - its top-level keys, with a value only for the three that are not secrets (`auth_mode`,
 *     `OPENAI_API_KEY` as null / not-null, `last_refresh`);
 *   - the keys under `tokens`, which of them are JWTs, their decoded claim NAMES, and each one's `exp` as a
 *     time and as time remaining — which is the fact the expiry rule is built on;
 *   - whether a `refresh_token` is present and whether it is opaque or a JWT (never its bytes);
 *   - WHERE a plan or an account id can be read from, and the plan's value (`"plus"` and friends), since
 *     that is a claim name every reader of the design needs and none of them can guess.
 *
 * **IT NEVER PRINTS A TOKEN BYTE, AND THAT IS STRUCTURAL RATHER THAN CAREFUL.** No string value from any
 * token field is ever formatted into the report: the report is built from KEYS, booleans, timestamps and a
 * two-value allowlist (`chatgpt_plan_type`, and `email` reduced to "present"). Adding a `console.log(jwt)`
 * would be a code change a reviewer sees, not a slip.
 *
 * WHY A SCRIPT IN `tools/` RATHER THAN A TEST. It needs a real signed-in machine, which no test may
 * assume; and it must be runnable the minute the file appears, before anybody has decided the parser is
 * right. The one-reader rule that `tests/chatgpt_provider_test.ts` walks (`loom/`, `loombot/`, `shared/` and
 * exactly one reader) is about the PRODUCT's access to this file; a diagnostic that a person runs by hand
 * is a different thing, and it says so here rather than hiding it.
 */

import { codexAuthPath, jwtClaims } from "../loom/providers/chatgpt.ts";

// deno-lint-ignore no-explicit-any
type Json = Record<string, any>;

const line = (label: string, value: string) => console.log("  " + label.padEnd(24) + " " + value);
const isJwt = (v: unknown) => typeof v === "string" && v.split(".").length === 3;
const uuidish = (v: unknown) =>
  typeof v === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** `exp` as a time and as time left — the two forms the expiry rule reasons about. */
function expiry(ms: number | undefined): string {
  if (ms === undefined) return "no `exp` claim";
  const left = Math.round((ms - Date.now()) / 60_000);
  const at = new Date(ms).toISOString();
  if (left >= 0) return at + " (in " + left + " min)";
  return at + " (EXPIRED " + -left + " min ago)";
}

/** A JWT's claim names, with a nested object's own keys named in full — the map, never the territory. */
function claimNames(claims: Json | undefined): string[] {
  if (!claims) return [];
  return Object.entries(claims).map(([k, v]) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return k + " -> " + Object.keys(v as Json).join(", ");
    }
    return k;
  });
}

/** Where a plan or an account id lives inside a decoded token, if it does at all. */
function planAndAccount(label: string, claims: Json | undefined): void {
  if (!claims) return;
  for (const [k, v] of Object.entries(claims)) {
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const o = v as Json;
    for (const [field, value] of Object.entries(o)) {
      if (/plan/i.test(field)) {
        line(label + "." + field, JSON.stringify(value) + "  (" + k + ")");
      } else if (/account/i.test(field) || /user_id$/i.test(field)) {
        line(label + "." + field, (uuidish(value) ? "uuid-shaped" : "present") + "  (" + k + ")");
      }
    }
  }
}

function main(): number {
  let path: string;
  try {
    path = codexAuthPath();
  } catch (e) {
    console.log("no path: " + (e instanceof Error ? e.message : String(e)));
    return 2;
  }
  console.log("");
  console.log("codex auth.json — the SHAPE of the file, never a token byte");
  console.log("");

  let text: string;
  let st: Deno.FileInfo | undefined;
  try {
    st = Deno.statSync(path);
    text = Deno.readTextFileSync(path);
  } catch (e) {
    line("file", path);
    line("state", e instanceof Deno.errors.NotFound ? "ABSENT" : "cannot read: " + String(e));
    line("means", "not signed in — run `codex login`, then this command again");
    console.log("");
    return 2;
  }

  line("file", path);
  line("mode", (st.mode ?? 0).toString(8).slice(-3));
  line("bytes", String(st.size));
  line("written", (st.mtime ?? new Date(0)).toISOString());
  console.log("");

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    line("state", "NOT JSON: " + (e instanceof Error ? e.message : String(e)));
    line("means", "`codex login` did not finish writing, or this is not Codex's file");
    console.log("");
    return 2;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    line("state", "not a JSON object");
    console.log("");
    return 2;
  }
  const file = raw as Json;

  line("top-level keys", Object.keys(file).join(", ") || "(none)");
  // The three non-secret top-level values. Everything else is reported by KEY only.
  if ("auth_mode" in file) line("auth_mode", JSON.stringify(file.auth_mode));
  if ("OPENAI_API_KEY" in file) {
    line("OPENAI_API_KEY", file.OPENAI_API_KEY ? "PRESENT (an API key, not a sign-in)" : "null");
  }
  if ("last_refresh" in file) line("last_refresh", JSON.stringify(file.last_refresh));
  console.log("");

  const tokens = (file.tokens ?? {}) as Json;
  const tokenKeys = Object.keys(tokens);
  line("tokens keys", tokenKeys.join(", ") || "(none — an apikey-mode file)");
  const decoded: Record<string, Json | undefined> = {};
  for (const key of tokenKeys) {
    const value = tokens[key];
    if (isJwt(value)) {
      const claims = jwtClaims(value);
      decoded[key] = claims;
      const exp = typeof claims?.exp === "number" ? claims.exp * 1000 : undefined;
      line(key, "JWT — " + expiry(exp));
      line("  claims", claimNames(claims).join(", ") || "(unreadable payload)");
    } else if (typeof value === "string") {
      // `account_id` is an identifier rather than a credential, and calling it "opaque" reads as a
      // warning about a secret that is not one.
      const what = key === "account_id"
        ? (uuidish(value) ? "present (uuid)" : "present (not a uuid)")
        : (value ? "present, NOT a JWT (opaque)" : "present but EMPTY");
      line(key, what);
    } else {
      line(key, value === null ? "null" : typeof value);
    }
  }
  if (typeof tokens.account_id === "string") {
    line("account_id shape", uuidish(tokens.account_id) ? "uuid" : "not a uuid");
  }
  console.log("");

  console.log("  WHERE THE PLAN AND THE ACCOUNT LIVE");
  for (const [key, claims] of Object.entries(decoded)) planAndAccount(key, claims);
  if (!Object.values(decoded).some((c) => c && JSON.stringify(c).match(/plan/i))) {
    line("plan", "NOT FOUND in any token's claims");
  }
  if (
    !tokenKeys.includes("account_id") &&
    !Object.values(decoded).some((c) => JSON.stringify(c).match(/account_id/i))
  ) {
    line("account id", "NOT FOUND");
  }
  console.log("");

  console.log("  WHAT THE PROVIDER WOULD DO WITH IT");
  const access = typeof tokens.access_token === "string" ? tokens.access_token : "";
  line("access_token", access ? "present" : "MISSING — the provider would refuse this file");
  const exp = decoded.access_token?.exp;
  line(
    "expiry",
    typeof exp === "number"
      ? expiry(exp * 1000)
      : "no readable `exp` — the endpoint's 401 is the first honest word about it",
  );
  line(
    "refresh_token",
    tokens.refresh_token ? "present, deliberately UNUSED (see the README)" : "absent",
  );
  console.log("");
  console.log("  Nothing above is a secret: keys, timestamps, booleans and the plan's own value.");
  console.log("");
  return 0;
}

if (import.meta.main) Deno.exit(main());
