/**
 * WHAT A PROCESS THE AGENT CHOOSES MUST NOT INHERIT - ONE RULE, IN ONE PLACE.
 *
 * WHY IT EXISTS AT ALL: a key the HARNESS uses is a credential, and an environment variable is inherited by
 * everything the agent runs - a repl child, an MCP `command`, and every `sh` after that. An agent that runs
 * a third-party tool, or that is talked into `env`, would otherwise hold it without ever being granted
 * anything.
 *
 * THE RULE HAS TWO PARTS, and the PATTERN is the load-bearing one:
 *
 *   1. ANY NAME ENDING IN `_API_KEY`. A credential is named for what it is, so loom does not have to be
 *      told about a service to keep ITS key out of a child. `SILICONFLOW_API_KEY` is the case that taught
 *      this: MEASURED 2026-10-02, from inside a repl child, it and `ANTHROPIC_API_KEY` were VISIBLE while
 *      the adapter's own variable was not - and a list of known names is the thing that can always be one
 *      service behind. (That variable was `LOOM_OPENAI_API_KEY`; it is `OPENAI_API_KEY` since 2026-10-05,
 *      and the measurement still holds: the name the ADAPTER reads is scrubbed, which is what the rule is
 *      for.)
 *   2. ANY NAME STARTING WITH `LOOM_`. Loom's own namespace, and what covers a name of ours that is NOT
 *      key-shaped: `LOOM_BRIDGE_URL` and `LOOM_BRIDGE_TOKEN`, when loom itself runs under a loom.
 * **THE TRADE-OFF IS DELIBERATE AND IT IS THE REASON FOR THE PATTERN: A PATTERN OVER-SCRUBS.** It will also
 * take away a variable the AGENT itself might have used - `BRAVE_API_KEY` for an MCP server the person
 * configured - and the symptom will be a tool with no credentials, which is a puzzle rather than a leak.
 * That is the ACCEPTED COST of never leaking a key we did not enumerate. THE COMPLETE ANSWER IS A
 * WHITELIST - the names a child MAY inherit - rather than a blacklist of what it may not, so that an
 * unenumerated name is dropped because nobody allowed it. It is RECORDED and NOT DONE HERE: it changes what
 * every child process starts with, which is a change of its own.
 *
 * `PROVIDER_KEY_VARS` IS THE ESCAPE HATCH, NOT THE RULE. It is for a variable the PATTERN WOULD MISS - an
 * adapter whose key variable is a `_TOKEN` or a bare word - and it is EMPTY today, because every adapter in
 * this directory exports a name the rule already drops. `tests/provider_keys_test.ts` is what keeps it
 * honest: it scans this directory for `KEY_VAR` exports and requires the rule to drop every one, so a
 * leaking provider turns the suite red instead of shipping.
 *
 * `ADAPTER_KEY_VARS` ANSWERS A DIFFERENT QUESTION and stays a table: which PII entry name an adapter's key
 * is read from when a CONFIG entry names none (see below). `config.ts` `resolveKey` step 2 needs it by
 * PROTOCOL, and a pattern cannot tell one protocol from another.
 */

/** The suffix the first part of the rule looks for - spelled once, so the rule and its test cannot drift. */
export const API_KEY_SUFFIX = "_API_KEY";
/** The prefix the second part of the rule looks for: loom's own namespace. */
export const LOOM_NAMESPACE = "LOOM_";

/**
 * NAMES THE PATTERN WOULD MISS, and nothing else: every entry is a variable an adapter reads whose name is
 * not `_API_KEY`-shaped and not loom's own. EMPTY TODAY - and it stays exported, because the next adapter
 * whose key variable is named otherwise belongs here, and `tests/provider_keys_test.ts` is what says so.
 */
export const PROVIDER_KEY_VARS: readonly string[] = [];

/**
 * THE SAME NAMES BY PROTOCOL: which PII entry name an adapter's key is read from when a CONFIG entry
 * names none.
 *
 * `config.ts` resolves an entry's key from the pii list by name - the entry's `keyEntry` (a pii entry
 * name in `~/.loom/pii.json`), else THIS name - so the fallback has to be able to name it without
 * loading the adapter. A static import of `openai.ts` from `config.ts` would pull the openai client
 * into every `loom --help` (`tests/main_test.ts` asserts the module graph does not).
 *
 * `bedrock:` is absent on purpose: it has no API-key variable at all, and answers with a chain instead.
 * `scripted:` reads nothing. A service with a name of its own is not here either - it is the `openai`
 * protocol with its own endpoint, so it reads whatever its entry's `keyEntry` names.
 */
export const ADAPTER_KEY_VARS: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
};

export function mustScrub(name: string): boolean {
  return name.endsWith(API_KEY_SUFFIX) || name.startsWith(LOOM_NAMESPACE) ||
    PROVIDER_KEY_VARS.includes(name);
}
