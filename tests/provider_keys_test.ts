// A KEY THE HARNESS READS IS A KEY THE AGENT MUST NOT INHERIT.
//
// `loom/repl/proc.ts` asks `providers/keyvars.ts` `mustScrub` of every variable before a repl child or an
// MCP command starts, and that function is a RULE rather than a list: any name ending in `_API_KEY`, any
// name in loom's own `LOOM_` namespace, and any name a config entry named. This file keeps the rule honest
// in both directions - every `KEY_VAR` an adapter exports must be DROPPED by it (so a provider added later
// cannot quietly widen what the agent holds), and the scrub must actually apply it.
import { assert, assertEquals } from "@std/assert";
import {
  ADAPTER_KEY_VARS,
  API_KEY_SUFFIX,
  LOOM_NAMESPACE,
  mustScrub,
  PROVIDER_KEY_VARS,
} from "../loom/providers/keyvars.ts";
import { clearProviderRegistry, parseConfig, registerProviders } from "../loom/providers/config.ts";
import { inheritableEnv } from "../loom/repl/proc.ts";
import { withEnvWindow } from "./fixtures/env_window.ts";

/** Every `export const …KEY_VAR… = "NAME"` under `loom/providers/`, read out of the SOURCES: the point is to
 *  catch an adapter nobody told this test about. */
async function adapterKeyVarExports(): Promise<string[]> {
  const dir = new URL("../loom/providers/", import.meta.url);
  const found: string[] = [];
  for await (const entry of Deno.readDir(dir)) {
    if (!entry.isFile || !entry.name.endsWith(".ts")) continue;
    const code = await Deno.readTextFile(new URL(entry.name, dir));
    // `export const KEY_VAR = "…"`, or `OPENAI_KEY_VAR`, or `OPENAI_ENV_KEY_VAR` - any of them.
    for (const m of code.matchAll(/export const \w*KEY_VAR\w*\s*=\s*"([^"]+)"/g)) found.push(m[1]);
  }
  return found;
}

Deno.test("THE PROPERTY: the rule drops every KEY_VAR an adapter in this directory exports", async () => {
  // THE JOB THE STATIC LIST USED TO DO, and the reason this test outlives it (2026-10-05). A new adapter
  // cannot leak by being forgotten: its variable is read out of its own source and held to the rule,
  // whatever it is called. A name the rule would MISS - a `_TOKEN`, a bare word - fails HERE, and the fix
  // is either the rule or `PROVIDER_KEY_VARS` below, which exists for exactly that name.
  const found = await adapterKeyVarExports();
  assert(found.length >= 3, "the scan found no KEY_VAR exports at all: " + found.length);
  assertEquals(
    found.filter((name) => !mustScrub(name)),
    [],
    "an adapter reads a key the rule does not scrub, so a child would inherit it",
  );
  // THE ESCAPE HATCH IS PART OF THE RULE: a name put on the list for the rule to miss must still be
  // dropped, or the list would be an exemption rather than a floor.
  for (const name of PROVIDER_KEY_VARS) {
    assert(mustScrub(name), name + " is on PROVIDER_KEY_VARS but the scrub does not drop it");
  }
});

Deno.test("inheritableEnv drops every shape of key the rule names, and is a list rather than a wipe", async () => {
  // SET THEM HERE, so this is a statement about the rule rather than about what this machine exports. The
  // four shapes that matter: a vendor key a list could have known (the pattern), a vendor key NO list ever
  // knew (the pattern again - the case the list could not cover), a name of loom's own that is not
  // key-shaped (the prefix), and one a config entry named (the registered set).
  //
  // AND SET THEM INSIDE THE WINDOW (`withEnvWindow`, 2026-10-17), which is what makes that sentence true:
  // `deno test --parallel` gives each test FILE its own ISOLATE and the ENVIRONMENT is the OS's, so a sibling
  // that had one of these exported for its own two milliseconds used to decide whether this file wrote it at
  // all. The window puts the process's own values back when it closes (a value, or nothing), so overwriting
  // them here is not a hazard to a sibling: the two files are serialised rather than racing.
  const names = [
    "ANTHROPIC_API_KEY",
    "SILICONFLOW_API_KEY",
    "SOME_VENDOR_WE_NEVER_ENUMERATED" + API_KEY_SUFFIX,
    LOOM_NAMESPACE + "BRIDGE_TOKEN",
  ];
  await withEnvWindow(names, () => {
    for (const name of names) Deno.env.set(name, "not-a-real-key");
    const env = inheritableEnv();
    for (const name of names) {
      assert(!(name in env), name + " would reach a process the agent starts");
    }
    assert("PATH" in env, "the scrub took the environment with it");
  });
});

Deno.test("every adapter variable the config falls back to is scrubbed", () => {
  // `config.ts` `resolveKey` step 3 reads `ADAPTER_KEY_VARS[protocol]` - the variable an adapter reads when a
  // config entry names none - and it must be a variable the agent cannot inherit. Checked HERE rather than
  // in `keyvars.ts` because this file is the one place that already holds every adapter variable to the
  // same standard, and a mapping added without a matching rule is otherwise a secret the agent's children
  // hold.
  const missing = Object.entries(ADAPTER_KEY_VARS)
    .filter(([, name]) => !mustScrub(name))
    .map(([protocol, name]) => protocol + " -> " + name);
  assertEquals(missing, [], "an adapter's variable is not scrubbed");
});

Deno.test("a CONFIGURED keyEnv is scrubbed too - the name is data, so no rule can know it", () => {
  // The part of the rule the PATTERN cannot make: `keyEnv` is written by a page (milestone 3), so the
  // loader registers it at start-up and `repl/proc.ts` asks at spawn time. The end-to-end version of this -
  // with a real file on disk and `inheritableEnv()` read before and after - is
  // `tests/provider_config_test.ts`; what is pinned here is that the CONFIG is what registers it, so a
  // loader that stopped calling `registerKeyVars` fails a test that has nothing to do with the file format.
  const name = "CONFIG_TEST_REGISTERED_KEY";
  const config = parseConfig(
    '{ "providers": { "mine": { "protocol": "openai", "keyEnv": "' + name + '" } } }',
    "/tmp/loom-keys-test/config.json",
  );
  registerProviders(config);
  try {
    assert(
      mustScrub(name),
      "the config loader did not register the name its entry reads its key from",
    );
  } finally {
    clearProviderRegistry();
    assert(!mustScrub(name), "the test's own cleanup failed");
  }
});
