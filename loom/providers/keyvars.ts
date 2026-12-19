/**
 * WHAT A PROCESS THE AGENT CHOOSES MUST NOT INHERIT - ONE RULE, IN ONE PLACE.
 *
 * WHY IT EXISTS AT ALL: a key the HARNESS uses is a credential, and an environment variable is inherited by
 * everything the agent runs - a repl child, an MCP `command`, and every `sh` after that. An agent that runs
 * a third-party tool, or that is talked into `env`, would otherwise hold it without ever being granted
 * anything.
 *
 * THE RULE HAS THREE PARTS, and the PATTERN is the load-bearing one:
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
 *   3. EVERY NAME A CONFIG ENTRY NAMED (`keyEnv`). That name is DATA - written into `~/.loom/config.json`
 *      by a page - so no static rule can know it. `config.ts` `loadConfig` registers what it read, in `loom`
 *      and in `loombot` alike, because the door a key ARRIVES through is not the door an agent INHERITS it
 *      through; and it is asked at SPAWN time rather than snapshotted at module load.
 *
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
 * `ADAPTER_KEY_VARS` ANSWERS A DIFFERENT QUESTION and stays a table: which variable an adapter reads when a
 * CONFIG entry names none (see below). `config.ts` `resolveKey` step 3 needs it by PROTOCOL, and a pattern
 * cannot tell one protocol from another.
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
 * THE SAME NAMES BY PROTOCOL: which variable an adapter reads when a CONFIG entry names none.
 *
 * `config.ts` resolves an entry's key in four steps - the entry's `keyEnv` in the environment, the
 * entry's own `key`, then THIS variable, then the adapter's own not-set error - so the third step has to
 * be able to name it without loading the adapter. A static import of `openai.ts` from `config.ts` would
 * pull the openai client into every `loom --help` (`tests/main_test.ts` asserts the module graph does
 * not).
 *
 * `bedrock:` is absent on purpose: it has no API-key variable at all, and answers with a chain instead.
 * `scripted:` reads nothing. A service with a name of its own is not here either - it is the `openai`
 * protocol with its own endpoint, so it reads whatever its entry's `keyEnv` names.
 */
export const ADAPTER_KEY_VARS: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
};

/**
 * THE CONFIGURED NAMES, ON TOP OF THE RULE ABOVE.
 *
 * `~/.loom/config.json` may name ANY variable (`"keyEnv": "MY_TEAM_KEY"`), and that name is DATA rather
 * than code: it sits in a file a page writes, it is chosen at runtime, and no rule can predict it. So the
 * config loader REGISTERS what it read (`config.ts` `loadConfig`, called at the start of both `loom` and
 * `loombot`), and `repl/proc.ts` asks at spawn time instead of holding a set of its own.
 */
const configured = new Set<string>();

/** Add the names a config named. Idempotent; an empty or blank name is ignored. */
export function registerKeyVars(names: Iterable<string>): void {
  for (const name of names) if (name) configured.add(name);
}

/**
 * **THE ONE PLACE THE SCRUB IS DECIDED.** `loom/repl/proc.ts` asks it of every variable - both when it
 * builds what a child inherits (`inheritableEnv`) and when a caller supplies an environment of its own - and
 * `tests/provider_keys_test.ts` holds every `KEY_VAR` an adapter exports to it. So a new part of the rule
 * is a change HERE, and there is no call site that can miss it.
 */
export function mustScrub(name: string): boolean {
  return name.endsWith(API_KEY_SUFFIX) || name.startsWith(LOOM_NAMESPACE) ||
    PROVIDER_KEY_VARS.includes(name) || configured.has(name);
}

/**
 * Drop the configured names. A TEST reset, and `config.ts` `clearProviderRegistry` is its ONLY caller: a test
 * calls that, so the registry and these names are forgotten together. Exported only because the registry lives
 * in another module.
 *
 * The set is MODULE state, so it is per test FILE - `deno test --parallel` gives each file its own isolate and
 * its own copy, and no file can narrow a sibling's. What the reset is for is the tests WITHIN one file: a test
 * that registers a name would otherwise leave it in the scrub list of every test after it in that file.
 * Production never forgets a name (loombot reloads the config when a page writes it, and a name an edit
 * removed is still in its environment, so it must still be scrubbed from a child's).
 */
export function forgetRegisteredKeyVars(): void {
  configured.clear();
}
