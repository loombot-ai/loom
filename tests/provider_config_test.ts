// THE CONFIG FILE AND THE REGISTRY UNDER IT - `~/.loom/config.json` (milestone 1 of `tracking:provider-management`).
//
// What this file is for, in one line: after it, a machine can be pointed at a model ONCE, and the flag is
// optional. So the things that have to be true are the things that make that safe rather than merely
// convenient - the file is private (0600, and its directory 0700), it is written atomically (a temp file and a
// rename, so an interrupted save cannot leave a half-written config behind), a file that is WRONG says which
// file and which field rather than quoting a JSON parser, the file NAMES the variable a key is read from and
// NEVER HOLDS THE VALUE, and such a name is kept out of every process the agent starts -
// it is data a page writes, so no static list knows it.
//
// EVERY TEST PASSES ITS OWN HOME (`HomeArg`), and that is not a style choice: `deno test --parallel` runs
// every test file in ONE process with ONE environment, so a test that moved `HOME` would move it for a
// sibling (`tests/env_isolation_test.ts` is the guard, and it scans this file too). The two process-global
// things this module owns - the provider registry and the registered key names - are cleared in a `finally`
// for the same reason.
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { dirname, fromFileUrl, join } from "@std/path";
import {
  ANTHROPIC_URL,
  clearProviderRegistry,
  ConfigError,
  configPath,
  keyEntryNames,
  keyForSpec,
  keySourceLabel,
  loadConfig,
  missingKeyEntry,
  noKeySentence,
  parseConfig,
  piiKeyLookup,
  PROTOCOL_INFO,
  PROVIDER_OFFERED_PROTOCOLS,
  PROVIDER_PROTOCOLS,
  providersReport,
  readConfig,
  resolveKey,
  resolveProvider,
  resolveSpec,
  writeConfig,
  writeProvider,
} from "../loom/providers/config.ts";
import { makeProvider } from "../loom/providers/factory.ts";
import { ADAPTER_KEY_VARS, mustScrub } from "../loom/providers/keyvars.ts";
import { addPii, editPii, piiPath } from "../loom/pii.ts";
import { withEnvWindow } from "./fixtures/env_window.ts";
import { withPiiHome } from "./fixtures/pii_home.ts";
import { UsageError } from "../loom/usage_error.ts";
import { childEnv, withSpawned } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const root = fromFileUrl(import.meta.resolve("../"));

/** A private home, removed however the test ends. */
async function withHome<T>(body: (home: string) => Promise<T> | T): Promise<T> {
  const home = await scratchDir("loom-config-");
  try {
    return await body(home);
  } finally {
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}

const local = { protocol: "openai", baseUrl: "http://localhost:8000/v1" } as const;

Deno.test("config: a round trip keeps every field, and the path is <home>/.loom/config.json", async () => {
  await withHome(async (home) => {
    const entry = {
      protocol: "bedrock",
      region: "us-east-1",
      profile: "aws-work",
      baseUrl: "https://bedrock.us-east-1.amazonaws.com",
      keyEntry: "BEDROCK_TEST_KEY",
    } as const;
    const path = writeProvider("work", entry, { home });
    assertEquals(path, configPath(home));
    assertEquals(path, join(home, ".loom", "config.json"));
    const config = readConfig({ home });
    assertEquals(config.providers.work, entry);
    // And through the real bytes: a field that survives `readConfig` but not the file would be a field the
    // page (milestone 3) cannot rely on.
    assertEquals(JSON.parse(await Deno.readTextFile(path)).providers.work, entry);
    // A second entry does not disturb the first, which is the whole point of read-modify-write here.
    writeProvider("local", local, { home });
    const both = readConfig({ home });
    assertEquals(Object.keys(both.providers).sort(), ["local", "work"]);
    // AND NO KEY VALUE IS WRITTEN BY A ROUND TRIP: the entry has no such field, and a
    // write that invented one would be the thing this whole round removed.
    assert(
      !("key" in both.providers.work),
      "a key VALUE survived the file: " + JSON.stringify(both),
    );
  });
});

Deno.test("config: the file is 0600 and ~/.loom is 0700 - and a looser directory is TIGHTENED", async () => {
  await withHome(async (home) => {
    const dir = join(home, ".loom");
    const path = writeProvider("local", local, { home });
    assertEquals(((await Deno.stat(path)).mode ?? 0) & 0o777, 0o600, "the machine's config: 0600");
    assertEquals(((await Deno.stat(dir)).mode ?? 0) & 0o777, 0o700, "~/.loom holds the file: 0700");
    // MUTANT, measured: `mkdir` with `mode` and nothing else. It does nothing to a directory that already
    // exists, so a `~/.loom` a person made with the default umask stays world-readable while the file inside
    // it claims otherwise. Widened by hand here, because the umask on this machine may already be 077.
    await Deno.chmod(dir, 0o755);
    writeProvider("local", local, { home });
    assertEquals(
      ((await Deno.stat(dir)).mode ?? 0) & 0o777,
      0o700,
      "a loose ~/.loom was left loose",
    );
  });
});

Deno.test("config: a write REPLACES the file - and a refused write does not touch it", async () => {
  await withHome(async (home) => {
    const path = writeProvider("local", local, { home });
    const before = await Deno.stat(path);
    writeProvider("local", { ...local, baseUrl: "http://localhost:9999/v1" }, { home });
    const after = await Deno.stat(path);
    // THE ATOMICITY, measured the only way a single process can: an in-place truncate-and-write keeps the
    // inode, a temp file plus `rename` gives a NEW one. Same inode means the window in which a crash leaves a
    // half-written config - the only copy of a key - was open.
    assert(before.ino !== undefined && after.ino !== undefined, "this platform reports no inode");
    assert(before.ino !== after.ino, "the file was rewritten in place, not replaced by a rename");
    // No scratch file left behind, in the directory the temp file has to live in for the rename to be atomic.
    const names: string[] = [];
    for await (const e of Deno.readDir(join(home, ".loom"))) names.push(e.name);
    assertEquals(names, ["config.json"], "a temp file survived the write");
    // A REFUSED write: the entry is checked through the reader's own validation BEFORE anything is written,
    // so the file on disk is byte-for-byte what it was.
    const bytes = await Deno.readTextFile(path);
    // Parsed, because that is how a page's entry arrives - and because the point is that the refusal happens
    // on the way IN, before any bytes are written.
    assertThrows(
      () => writeProvider("bad", JSON.parse('{ "protocol": "not-a-protocol" }'), { home }),
      ConfigError,
      "is not a provider protocol",
    );
    assertEquals(await Deno.readTextFile(path), bytes);
  });
});

Deno.test("config: a missing file is an empty config, not an error", async () => {
  await withHome((home) => {
    assertEquals(readConfig({ home }), { providers: {} });
    // No HOME at all is the same answer - and the honest one: there is nowhere for the file to be.
    assertEquals(readConfig({ home: null }), { providers: {} });
    assertEquals(configPath(null), undefined);
  });
});

Deno.test("config: malformed JSON names the FILE, not a parser position", async () => {
  await withHome(async (home) => {
    const path = configPath(home);
    await Deno.mkdir(join(home, ".loom"), { recursive: true });
    await Deno.writeTextFile(path!, '{ "providers": { "local": { "protocol": } } }');
    const e = assertThrows(() => readConfig({ home }), ConfigError);
    assertStringIncludes(e.message, path!, "the file it read has to be in the message");
    assertStringIncludes(e.message, "not valid JSON");
    // The remedy, because the person reading this is looking at a page or an editor and not at a position.
    assertStringIncludes(e.message, "or delete it");
  });
});

Deno.test("config: an unknown protocol, an unknown field and a bad keyEntry each name the file AND the field", () => {
  const path = "/tmp/loom-config-test/config.json";
  const protocol = assertThrows(
    () => parseConfig('{ "providers": { "local": { "protocol": "vllm" } } }', path),
    ConfigError,
  );
  assertStringIncludes(protocol.message, path);
  assertStringIncludes(protocol.message, "providers.local.protocol");
  assertStringIncludes(protocol.message, "vllm");
  const field = assertThrows(
    () =>
      parseConfig('{ "providers": { "local": { "protocol": "openai", "baseURL": "x" } } }', path),
    ConfigError,
  );
  assertStringIncludes(field.message, "providers.local.baseURL");
  // A variable NAME is not a variable: `MY KEY=1` never sets anything, and a name that cannot be exported
  // is a config that fails silently at the first turn instead of at the save.
  const name = assertThrows(
    () =>
      parseConfig('{ "providers": { "a": { "protocol": "openai", "keyEntry": "MY KEY" } } }', path),
    ConfigError,
  );
  assertStringIncludes(name.message, "providers.a.keyEntry");
  // A name the OLD pii rule allowed reads as the entry it is renamed to (`piiName`), so the key is still found.
  assertEquals(
    parseConfig('{ "providers": { "a": { "protocol": "openai", "keyEntry": "my-key" } } }', path)
      .providers?.a?.keyEntry,
    "my_key",
  );
  // And a `providers` entry with no protocol at all - the field a page must always write.
  const missing = assertThrows(
    () => parseConfig('{ "providers": { "a": { "baseUrl": "http://x/v1" } } }', path),
    ConfigError,
  );
  assertStringIncludes(missing.message, "providers.a.protocol");
  assertStringIncludes(missing.message, "missing");
  // A local server is legitimate, so this one must PARSE rather than be refused for being plain HTTP.
  assertEquals(
    parseConfig(
      '{ "providers": { "a": { "protocol": "openai", "baseUrl": "http://x/v1" } } }',
      path,
    )
      .providers.a.baseUrl,
    "http://x/v1",
  );
});

Deno.test("precedence: the flag beats the file's default, the default is used when there is no flag, and neither is a message that teaches both shapes", () => {
  const path = "/tmp/loom-config-test/config.json";
  const entry = { ...local, model: "llama3" };
  const config = { default: "local", providers: { local: entry } };
  // AN ENTRY'S NAME: the model comes from the ENTRY (2026-10-05), which is what makes `--provider local`
  // a whole answer rather than half of one.
  const flag = resolveSpec({ flag: "local", config, path });
  assertEquals(flag.ok && flag.choice, {
    // THE ENDPOINT RIDES IN THE SPEC, for every protocol: it is the one channel that reaches the adapter with
    // an endpoint that is not the file's - a one-off spec carries its own, and there is no flag for it.
    spec: "local:llama3@http://localhost:8000/v1",
    source: "flag",
    name: "local",
    entry,
    model: "llama3",
    baseUrl: "http://localhost:8000/v1",
  });
  // AN ENTRY WITH NO MODEL IS REFUSED, and the message names the field that is missing and both ways to
  // fill it - the model is what goes on the wire and nothing can guess it.
  const noModel = resolveSpec({
    flag: "local",
    config: { providers: { local: { ...local } } },
    path,
  });
  assert(!noModel.ok);
  assertStringIncludes(noModel.message, "has no model");
  assertStringIncludes(noModel.message, "--model");
  // A ONE-OFF PROTOCOL with an inline model, which is what the whole test suite runs on: the entry lookup
  // finds nothing called `scripted`, so the first segment is read as a PROTOCOL.
  const oneOff = resolveSpec({ flag: "scripted:/tmp/x.json", config, path });
  assertEquals(oneOff.ok && oneOff.choice, {
    spec: "scripted:/tmp/x.json",
    source: "flag",
    name: "scripted",
    model: "/tmp/x.json",
  });
  // THE FILE'S DEFAULT, which is a bare NAME and resolves through the same entry.
  const def = resolveSpec({ config, path });
  assertEquals(def.ok && def.choice.spec, "local:llama3@http://localhost:8000/v1");
  assertEquals(def.ok && def.choice.source, "config");
  const blank = resolveSpec({ flag: "   ", config, path });
  assertEquals(blank.ok && blank.choice.source, "config", "a blank flag is not a choice");
  const none = resolveSpec({ config: { providers: {} }, path });
  assert(!none.ok);
  assertStringIncludes(none.message, "--provider is required");
  assertStringIncludes(none.message, path, "the message must name the file as the other way");
  assertStringIncludes(none.message, "--provider work", "an ENTRY");
  assertStringIncludes(none.message, "openai:MODEL@URL", "and a ONE-OFF");
  assertStringIncludes(none.message, '"default"', "the message must show the config's shape");
  // A default that names nothing is refused BY NAME - a typo here is otherwise a boot failure about a spec
  // nobody typed.
  const typo = resolveSpec({ config: { default: "silcionflow:m", providers: {} }, path });
  assert(!typo.ok);
  assertStringIncludes(typo.message, path + ": default:");
  assertStringIncludes(typo.message, "silcionflow");
  // ...and a default that names a BUILT-IN type needs no entry, which is the escape hatch for a machine
  // that wants one model and no names.
  const builtin = resolveSpec({ config: { default: "bedrock:model-id", providers: {} }, path });
  assertEquals(builtin.ok && builtin.choice.name, "bedrock");
});

Deno.test("precedence: THE COLON IS THE DISCRIMINATOR — a bare name is an ENTRY, a colon is a one-off PROTOCOL", () => {
  // Xiaohu, 2026-10-05: "一次性 --provider protocol:model[@api-base] 里面 protocol 只是类型，不是条目名，也不保存
  // 条目，不支持 api_key". There is no precedence rule to get wrong, because the two forms cannot
  // collide: `parseEntry` refuses an entry NAME holding ':' or '@', so a colon can only ever mean the
  // one-off. What the one-off gives up is the ONLY thing it could not have anyway - a key, because argv
  // is world-readable.
  const path = "/tmp/loom-config-test/config.json";
  const config = {
    providers: {
      siliconflow: {
        protocol: "openai" as const,
        model: "deepseek-ai/DeepSeek-V3",
        baseUrl: "https://api.siliconflow.com/v1",
        keyEntry: "SILICONFLOW_API_KEY",
      },
      local: { protocol: "openai" as const, model: "llama3", baseUrl: "http://localhost:8000/v1" },
    },
  };
  // A BARE NAME: the ENTRY, and its own model, endpoint and key variable.
  const named = resolveProvider({ flag: "siliconflow", config, path });
  assertEquals(
    named.ok && named.choice.spec,
    "siliconflow:deepseek-ai/DeepSeek-V3@https://api.siliconflow.com/v1",
  );
  assertEquals(named.ok && named.choice.entry?.keyEntry, "SILICONFLOW_API_KEY");
  assertEquals(named.ok && named.choice.source, "flag");
  // `--model` IS THE ONE OVERRIDE the command line has, and this is why it exists: the ENTRY supplies
  // the key (SILICONFLOW_API_KEY here) while the model changes for one run. The one-off CANNOT do this -
  // `openai:m2@https://api.siliconflow.com/v1` would read OPENAI_API_KEY instead (2026-10-05).
  const overridden = resolveProvider({ flag: "siliconflow", model: "m2", config, path });
  assertEquals(
    overridden.ok && overridden.choice.spec,
    "siliconflow:m2@https://api.siliconflow.com/v1",
    "the model moves, the entry's endpoint does not",
  );
  // AND THE WINDOW STAYS THE ENTRY'S, which is the resolution detail that goes with `--model`: a window
  // is never guessed for a model nobody described, so the session's number is the entry's own.
  assertEquals(
    overridden.ok && overridden.choice.entry?.maxContext,
    undefined,
    "the entry has no window here",
  );
  // A ONE-OFF PROTOCOL: the file is NOT consulted, even though an entry stands there with the same protocol.
  const oneOff = resolveProvider({
    flag: "openai:gpt-4o-mini@https://api.openai.com/v1",
    config,
    path,
  });
  assertEquals(oneOff.ok && oneOff.choice, {
    spec: "openai:gpt-4o-mini@https://api.openai.com/v1",
    source: "flag",
    name: "openai",
    model: "gpt-4o-mini",
    baseUrl: "https://api.openai.com/v1",
  });
  assertEquals(
    oneOff.ok && oneOff.choice.entry,
    undefined,
    "a one-off carries no entry: nothing is saved",
  );
  // `scripted:` IS a type, which is what keeps every hermetic test in this repo on the spelling it had.
  const scripted = resolveProvider({ flag: "scripted:/abs/path.json", config, path });
  assertEquals(scripted.ok && scripted.choice.spec, "scripted:/abs/path.json");
  assertEquals(scripted.ok && scripted.choice.entry, undefined);
  // A PROTOCOL IS NOT AN ENTRY, AND THIS IS THE MESSAGE A PERSON'S OWN FINGERS MEET FIRST. `siliconflow` above
  // is an ENTRY THE FILE NAMES - one of the person's own, of protocol `openai` - so this spec names something
  // that is NOT a PROTOCOL, and it is refused in exactly the words every other non-protocol is refused
  // in. It said
  // "siliconflow is a KIND an entry may have" until that kind was deleted (2026-10-05): a paragraph for one
  // service is how that protocol came to exist at all.
  const habit = resolveProvider({ flag: "siliconflow:deepseek-ai/DeepSeek-V3", config, path });
  assert(!habit.ok);
  assertStringIncludes(habit.message, '"siliconflow" is not a PROTOCOL');
  assertStringIncludes(
    habit.message,
    "Protocols: " + PROVIDER_PROTOCOLS.join(", "),
    "and the types a one-off MAY name",
  );
  assertStringIncludes(
    habit.message,
    "Anything with an endpoint or a key of its own is an ENTRY: --provider NAME",
    "and it says what to do instead",
  );
  assert(
    !habit.message.includes("SILICONFLOW"),
    "the refusal must not name a service: the VALUE is what is wrong here, not a vendor",
  );
  // THE FILE IS READ MORE WIDELY THAN THE FLAG, in ONE direction, and this is the half loombot depends on:
  // its page writes `"default": "<entry>:<model>@<url>"` (it is how the row it just saved remembers its own
  // model), so a default WITH a colon resolves the ENTRY, with the spec's model as an override. The page
  // should move to the bare name; until it does, a file it wrote must still resolve - and an asymmetry
  // nobody tested is an asymmetry nobody knew about.
  const page = resolveProvider({
    config: {
      default: "siliconflow:another-model@https://api.siliconflow.com/v1",
      providers: config.providers,
    },
    path,
  });
  assertEquals(
    page.ok && page.choice.spec,
    "siliconflow:another-model@https://api.siliconflow.com/v1",
  );
  assertEquals(page.ok && page.choice.source, "config");
  assertEquals(
    page.ok && page.choice.entry?.keyEntry,
    "SILICONFLOW_API_KEY",
    "the entry came along",
  );
  // ...and a default naming a PROTOCOL needs no entry at all, which is the escape hatch for a machine that
  // wants one model and no names.
  const hatch = resolveProvider({
    config: { default: "scripted:/tmp/s.json", providers: {} },
    path,
  });
  assertEquals(hatch.ok && hatch.choice.spec, "scripted:/tmp/s.json");
  assertEquals(hatch.ok && hatch.choice.entry, undefined);

  // AN UNKNOWN BARE NAME: refused with the entries that ARE there and the one-off shapes beside them.
  const neither = resolveProvider({ flag: "wrok", config, path });
  assert(!neither.ok);
  assertStringIncludes(neither.message, "is not an entry in");
  assertStringIncludes(neither.message, "siliconflow", "the entries the file holds");
  assertStringIncludes(neither.message, "scripted:/path/replay.json", "and the one-off shapes");
});

Deno.test("key precedence: the entry's keyEntry is a pii ENTRY NAME, else the adapter's own name, else nothing", async () => {
  // 1. THE NAME THE ENTRY NAMES, when the list holds a value: the only key a config can point at - and it
  // WINS over the protocol's default name, which is in the same list with another value.
  await withPiiHome({ MINE: "from-pii", OPENAI_API_KEY: "the-default" }, () => {
    assertEquals(
      resolveKey({ keyEntry: "MINE" }, "openai"),
      { value: "from-pii", entry: "MINE", source: "pii" },
    );
    // 3. NOTHING IN THE ENTRY: the adapter's own default NAME, the same one a bare `--provider` uses.
    assertEquals(
      resolveKey({}, "openai"),
      { value: "the-default", entry: "OPENAI_API_KEY", source: "pii" },
    );
  });
  // 2. NAMED BUT ABSENT: the answer is `none`, and the NAME is still the entry's - that is what has to be
  // added to get a key.
  await withPiiHome({}, () => {
    assertEquals(resolveKey({ keyEntry: "MINE" }, "openai"), { entry: "MINE", source: "none" });
    // 4. NOTHING ANYWHERE: `none`, with the name the adapter would have read, so the caller can say it.
    assertEquals(resolveKey({}, "openai"), { entry: "OPENAI_API_KEY", source: "none" });
    // ...and a protocol that reads no name at all answers the same way without inventing one.
    assertEquals(resolveKey({}, "bedrock"), { source: "none" });
  });
  // THE PHRASE A PAGE OR A REPORT PRINTS, from the same two answers.
  assertEquals(keySourceLabel({ value: "k", entry: "MINE", source: "pii" }), "pii");
  assertEquals(keySourceLabel({ entry: "MINE", source: "none" }), "not set");
});

Deno.test("NO PROVIDER KEY IS READ FROM THE ENVIRONMENT: an exported OPENAI_API_KEY is ignored", async () => {
  // THE MUTANT THIS KILLS: `resolveKey` (or `piiKeyLookup`) falling back to `Deno.env` when the pii list
  // holds nothing. With both names EXPORTED and the list EMPTY, every answer is `none` - an exported value
  // is not a key - and with a value in the list the list's wins.
  await withEnvWindow(["OPENAI_API_KEY", "ANTHROPIC_API_KEY"], async () => {
    Deno.env.set("OPENAI_API_KEY", "sk-from-the-shell");
    Deno.env.set("ANTHROPIC_API_KEY", "sk-from-the-shell");
    await withPiiHome({}, () => {
      assertEquals(resolveKey({}, "openai"), { entry: "OPENAI_API_KEY", source: "none" });
      assertEquals(resolveKey({}, "anthropic"), { entry: "ANTHROPIC_API_KEY", source: "none" });
      assertEquals(
        resolveKey({ keyEntry: "OPENAI_API_KEY" }, "openai").value,
        undefined,
        "an exported OPENAI_API_KEY answered for a pii entry of that name",
      );
      assertEquals(
        missingKeyEntry({ protocol: "openai" }),
        "OPENAI_API_KEY",
        "an exported key must not silence the missing-entry refusal",
      );
    });
    await withPiiHome({ OPENAI_API_KEY: "sk-from-pii" }, () => {
      assertEquals(resolveKey({}, "openai"), {
        value: "sk-from-pii",
        entry: "OPENAI_API_KEY",
        source: "pii",
      });
    });
  });
});

Deno.test("piiKeyLookup: the pii entry's literal, and the home a registry was loaded from when none is named", () => {
  return withHome((home) => {
    const path = piiPath(home)!;
    // BEFORE ANYTHING IS ADDED: the list does not exist and every name has no value.
    assertEquals(piiKeyLookup(home)("OPENAI_API_KEY"), undefined);
    assertEquals(addPii("OPENAI_API_KEY", "sk-pii-1234567890abcdef", path).code, 0);
    assertEquals(piiKeyLookup(home)("OPENAI_API_KEY"), "sk-pii-1234567890abcdef");
    // `loadConfig({ home })` PINS THE HOME: `piiKeyLookup()` with no argument is that one - the single home
    // story every product caller reads.
    loadConfig({ home });
    try {
      assertEquals(piiKeyLookup()("OPENAI_API_KEY"), "sk-pii-1234567890abcdef");
    } finally {
      clearProviderRegistry();
    }
    // A NAME THE LIST DOES NOT HOLD has no value.
    assertEquals(piiKeyLookup(home)("ANTHROPIC_API_KEY"), undefined);
  });
});

Deno.test("keyEntryNames: the ADAPTER_KEY_VARS table ALWAYS, plus every entry's own - nothing inferred", async () => {
  // **A FIXED TABLE, NOT AN INFERENCE FROM THE CONFIG**: `--provider openai:MODEL` / `anthropic:MODEL` is
  // a ONE-OFF that reads `ADAPTER_KEY_VARS[protocol]` for ANY run (`oneOff`), whatever the file holds - so
  // both protocol names are on the list on every machine, and each entry adds its own name.
  const TABLE = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"];
  await withHome((home) => {
    // NO FILE AT ALL.
    assertEquals(keyEntryNames(home).sort(), TABLE);
    // THE SHAPE THE TABLE IS FOR: a file holding only `work` (keyEntry WORK_KEY) still reads BOTH protocol
    // names for a one-off spec - the list is never ["WORK_KEY"].
    writeConfig(
      {
        default: "work:gpt-4o-mini",
        providers: { work: { protocol: "openai", keyEntry: "WORK_KEY" } },
      },
      { home },
    );
    assertEquals(keyEntryNames(home).sort(), ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "WORK_KEY"]);
    // AN ENTRY WITH NO keyEntry adds its protocol's default name - which is already in the table, once.
    writeConfig(
      {
        providers: {
          bare: { protocol: "anthropic" },
          mine: { protocol: "openai", keyEntry: "MINE_KEY" },
        },
      },
      { home },
    );
    assertEquals(keyEntryNames(home).sort(), [
      "ANTHROPIC_API_KEY",
      "MINE_KEY",
      "OPENAI_API_KEY",
    ]);
    // A FILE THAT CANNOT BE READ STILL ANSWERS WITH THE TABLE - a broken config must not weaken the guard.
    Deno.writeTextFileSync(configPath(home)!, "{ not json");
    assertEquals(keyEntryNames(home).sort(), TABLE);
  });
});

Deno.test("keyForSpec: the key a spec would be built with NOW, which is what a changed key rebuilds on", async () => {
  // THE ONE INPUT THE ROTATION MECHANISM READS (`worker/rollout.ts` `#providerFor` compares it).
  await withPiiHome({ OPENAI_API_KEY: "sk-one", ANTHROPIC_API_KEY: "sk-anth" }, (home) => {
    const path = piiPath(home)!;
    assertEquals(
      keyForSpec("openai:m@http://127.0.0.1:1/v1"),
      "sk-one",
      "the protocol's default name",
    );
    assertEquals(keyForSpec("anthropic:claude-x"), "sk-anth");
    assertEquals(
      keyForSpec("bedrock:us.anthropic.claude"),
      undefined,
      "a protocol with no key name",
    );
    assertEquals(keyForSpec("scripted:/tmp/x.json"), undefined);
    assertEquals(keyForSpec("vertex:claude"), undefined, "an unknown prefix");
    // A CHANGED VALUE IS A DIFFERENT ANSWER - the whole of "a save reaches a running session".
    assertEquals(editPii("OPENAI_API_KEY", "OPENAI_API_KEY", "sk-two", path).code, 0);
    assertEquals(keyForSpec("openai:m@http://127.0.0.1:1/v1"), "sk-two");
  });
  // AN ENTRY'S OWN keyEntry IS WHAT IT RESOLVES BY.
  await withPiiHome({ OPENAI_API_KEY: "the-default", MY_KEY: "sk-mine" }, (home) => {
    writeConfig(
      { providers: { svc: { protocol: "openai", baseUrl: "http://x/v1", keyEntry: "MY_KEY" } } },
      { home },
    );
    loadConfig({ home });
    try {
      assertEquals(keyForSpec("svc:model@http://x/v1"), "sk-mine");
    } finally {
      clearProviderRegistry();
    }
  });
});

Deno.test("mustScrub: a config's keyEntry is NOT scrubbed - the two static parts are the whole rule now", () => {
  // **THE THIRD PART OF THE RULE IS GONE**. It scrubbed every name a config entry
  // named, because a provider key WAS a variable an adapter read out of the environment. A key is a pii
  // ENTRY now (`~/.loom/pii.json`, read by name, never by `Deno.env`) - so no configured name is a variable
  // an agent's child could ever inherit, and the only names the scrub still owes are the static two.
  assert(mustScrub("SILICONFLOW_API_KEY"), "a *_API_KEY name is still scrubbed");
  assert(mustScrub("LOOM_SOMETHING"), "a LOOM_* name is still scrubbed");
  assert(
    !mustScrub("CONFIG_TEST_PROVIDER_KEY"),
    "a configured keyEntry is no longer scrubbed - it is a pii name, not a variable",
  );
});

/** `loom providers` for real, in a child with its own HOME - the output a person sees. */
async function loomProviders(home: string, extra: Record<string, string> = {}) {
  // `OPENAI_API_KEY`/`SILICONFLOW_API_KEY` are forced EMPTY so a machine's own environment cannot reach the
  // child at all. Since  the report reads no environment variable for a key (it reads the
  // home's pii list), so these are belt-and-braces rather than the thing being tested; a caller that wants a
  // key in the report adds it to the home's pii list.
  return await withSpawned(Deno.execPath(), {
    args: ["run", "-A", root + "loom/main.ts", "providers"],
    cwd: home,
    env: childEnv({ HOME: home, OPENAI_API_KEY: "", SILICONFLOW_API_KEY: "", ...extra }),
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }, async (child) => {
    const out = await child.output();
    const dec = new TextDecoder();
    return { code: out.code, out: dec.decode(out.stdout), err: dec.decode(out.stderr) };
  });
}

Deno.test("config: a file that still holds a key VALUE is REFUSED, by name, with the fix", () => {
  // **NO BACKWARD COMPATIBILITY, AND NOT SILENT EITHER**. Once a key value is not stored
  // in this file, a reader has three choices about a file that holds one: IGNORE the field (leaving a file
  // that visibly holds a key and a machine that says "no key set" - the silent break), MIGRATE it away
  // (deleting the only working copy on the machines that have one), or REFUSE IT BY NAME. This is the third,
  // and the message has to carry the two things to do, because a person cannot paste that key back in from
  // a page any more - the page has nowhere to put it.
  const path = "/tmp/loom-config-test/config.json";
  const refused = assertThrows(
    () =>
      parseConfig(
        '{ "providers": { "work": { "protocol": "openai", "baseUrl": "http://x/v1", "key": "sk-abc" } } }',
        path,
      ),
    ConfigError,
  );
  assertStringIncludes(refused.message, path);
  assertStringIncludes(refused.message, "providers.work.key");
  assertStringIncludes(refused.message, "not stored in this file any more");
  assertStringIncludes(refused.message, "keyEntry");
  assertStringIncludes(refused.message, "loom pii add NAME -");
  assertStringIncludes(refused.message, "pii.json");
  assertStringIncludes(refused.message, "delete this field");
  // AN EMPTY ONE IS REFUSED TOO: the field is GONE rather than merely empty, and a reader that accepted
  // a `"key": ""` would be the back door this refusal closes.
  assertThrows(
    () => parseConfig('{ "providers": { "work": { "protocol": "openai", "key": "" } } }', path),
    ConfigError,
  );
  // AND IT IS THE FIELD THAT IS REFUSED, NOT THE ENTRY: the same entry without it parses, which is exactly
  // what the message tells a person to produce.
  assertEquals(
    parseConfig(
      '{ "providers": { "work": { "protocol": "openai", "baseUrl": "http://x/v1" } } }',
      path,
    ).providers.work.protocol,
    "openai",
  );
});
Deno.test("loom providers: two entries, and NO key material anywhere in the output", async () => {
  const secret = "sk-live-DO-NOT-PRINT-8f2c1a";
  await withHome(async (home) => {
    writeConfig({
      default: "siliconflow:deepseek-ai/DeepSeek-V4.1-Flash",
      providers: {
        siliconflow: {
          protocol: "openai",
          baseUrl: "https://api.siliconflow.com/v1",
          keyEntry: "SILICONFLOW_API_KEY",
        },
        local: {
          protocol: "openai",
          baseUrl: "http://localhost:8000/v1",
          keyEntry: "CONFIG_TEST_LOCAL_KEY",
        },
      },
    }, { home });
    // THE VALUE IS IN THIS HOME'S PII LIST, which is the only place a provider key lives: the report names
    // the ENTRY and says SET, and the assertion at the end is that the secret
    // itself never appears.
    assertEquals(addPii("SILICONFLOW_API_KEY", secret, piiPath(home)!).code, 0);
    const r = await loomProviders(home);
    const all = r.out + r.err;
    assertEquals(r.code, 0, "a resolvable default is exit 0: " + all);
    assertStringIncludes(all, "loom providers - " + configPath(home));
    assertStringIncludes(all, "protocol openai");
    assertStringIncludes(
      all,
      "spec siliconflow:deepseek-ai/DeepSeek-V4.1-Flash@https://api.siliconflow.com/v1",
    );
    assertStringIncludes(all, "spec local:MODEL@http://localhost:8000/v1");
    assertStringIncludes(all, "SILICONFLOW_API_KEY");
    // The PII LIST's value is what is being reported on here, and `SET` says so - naming the pii ENTRY and
    // never the value.
    assertStringIncludes(all, "SET (pii)");
    assert(
      /CONFIG_TEST_LOCAL_KEY\s+NOT SET/.test(all),
      "an unset variable has to be reported as unset: " + all,
    );
    assertEquals(
      all.includes(secret),
      false,
      "loom providers printed the key itself - the one thing it must never do",
    );
  });
});

Deno.test("loom providers: 1 when nothing is configured, 2 when the file is wrong", async () => {
  await withHome(async (home) => {
    // No file at all: nothing is configured, and the report teaches both ways to fix that.
    const none = await providersReport({ home });
    assertEquals(none.code, 1);
    assertStringIncludes(none.lines.join("\n"), "no config file at " + configPath(home));
    assertStringIncludes(none.lines.join("\n"), "--provider openai:MODEL@URL", "the one-off shape");
    assertStringIncludes(none.lines.join("\n"), "--provider work", "and the entry shape");
    // A file with entries but no default: still nothing to run.
    writeConfig({ providers: { local: { ...local } } }, { home });
    assertEquals((await providersReport({ home })).code, 1);
    // A file that cannot be READ is a different fact, and gets the different code.
    await Deno.writeTextFile(configPath(home)!, "{ not json");
    const broken = await providersReport({ home });
    assertEquals(broken.code, 2);
    assertStringIncludes(broken.lines.join("\n"), configPath(home)!);
    // ...and so is a default that resolves to nothing.
    writeConfig({ default: "typo:model", providers: { local: { ...local } } }, { home });
    const typo = await providersReport({ home });
    assertEquals(typo.code, 2);
    assertStringIncludes(typo.lines.join("\n"), "typo");
    // THE CONTROL: the same file with the entry the default names resolves, and exits 0.
    writeConfig({ default: "local:llama3", providers: { local: { ...local } } }, { home });
    const ok = await providersReport({ home });
    assertEquals(ok.code, 0);
    assertStringIncludes(ok.lines.join("\n"), "local:llama3");
  });
});

Deno.test("the registry: a configured NAME is a provider the factory builds, and it wins over the protocol it is spelled like", async () => {
  await withHome(async (home) => {
    const script = join(home, "turn.json");
    await Deno.writeTextFile(script, JSON.stringify([{ final: "hi" }]));
    // A name that is ALSO a built-in prefix, on purpose: the config's names are the person's own, and a
    // config could not name a provider after the protocol it happens to speak otherwise.
    writeConfig({ providers: { openai: { protocol: "scripted" } } }, { home });
    try {
      loadConfig({ home });
      const provider = await makeProvider("openai:" + script);
      assert(provider, "the registry entry did not build a provider");
      // The spec grammar is unchanged, so the model half is still the model half - here, the script's path.
      await assertRejects(
        () => makeProvider("openai:"),
        UsageError,
        "no model after 'openai:'",
      );
      // THE CONTROL: with the registry EMPTY the same spec is the built-in `openai:` prefix again, which
      // needs an endpoint whatever the environment says. This is what "the built-in prefixes still work"
      // means, and it is the assertion that would fail if the registry path had replaced the dispatch.
      clearProviderRegistry();
      await assertRejects(() => makeProvider("openai:" + script), UsageError, "no endpoint");
    } finally {
      clearProviderRegistry();
    }
  });
});

Deno.test("a configured entry with no baseUrl is refused by NAME, before any turn", async () => {
  await withHome(async (home) => {
    writeConfig({ providers: { bare: { protocol: "openai" } } }, { home });
    try {
      loadConfig({ home });
      await assertRejects(() => makeProvider("bare:gpt-4o-mini"), UsageError, "has no baseUrl");
    } finally {
      clearProviderRegistry();
    }
  });
});

Deno.test("loombot resolves a session's MODEL from the file, and names the FILE when there is none", async () => {
  // **THE OTHER DOOR, AND THE WHOLE OF ITS ANSWER** (milestone 2; the flag's removal 2026-10-05): the file's
  // `default`, else nothing at all - and "nothing at all" is NOT a refusal to boot any more. What is asserted
  // here is what `serve.ts` `sessionProvider` answers, with its own HOME, because that is the function a
  // session's creation calls. **THERE IS NO `--provider` AT THIS DOOR ANY MORE**: the PANEL writes this file,
  // so "where does the model come from" has one answer and nothing that could beat it. The message for the
  // empty case is `resolveSpec`'s own, so every way out of it is taught in one place (a second message here
  // would paraphrase it and drift).
  const { sessionProvider } = await import("../loombot/serve.ts");
  await withHome(async (home) => {
    try {
      // NOTHING CONFIGURED: a session cannot start, and the message says how to fix it. The file it names
      // is THIS home's, not the operator's.
      //
      // **AND IT NAMES NO FLAG**. `--provider is required` is `loom`'s half of the
      // story - it is `resolveSpec`'s own default, pinned directly above and through the binary in
      // `tests/main_test.ts` - while LOOMBOT REFUSES that flag by name, and THIS is the first message a fresh
      // loombot shows anybody. A first answer that sends a person to a flag that answers "gone" is the one
      // thing this message must not do.
      const empty = assertThrows(() => sessionProvider({ home }), UsageError);
      assertStringIncludes(empty.message, "no model is configured");
      assertStringIncludes(empty.message, configPath(home)!);
      assertStringIncludes(empty.message, "config.json");
      assertEquals(
        empty.message.includes("--provider"),
        false,
        "no gone flag in the loombot refusal",
      );
      assertEquals(empty.message.includes("--model"), false, "nor the other one loombot refuses");
      assertStringIncludes(empty.message, "open /settings, press 'add model'");
      assertStringIncludes(empty.message, "with no restart", "the fix, rather than homework");

      // THE FILE ANSWERS, and it is the only thing that can...
      writeConfig({ default: "local:tiny", providers: { local: local } }, { home });
      // THE SPEC CARRIES THE ENDPOINT now, exactly as `loom providers` prints it: the entry's baseUrl
      // rides in the spec, so one string says where a run goes without consulting the file again.
      const chosen = sessionProvider({ home });
      assertEquals(chosen.spec, "local:tiny@http://localhost:8000/v1");
      // ...AND THE ENTRY RIDES WITH IT: the window and the turn cap are properties of the MODEL, so a
      // session cannot be given the spec without them (`serve.ts` `agentSessionOptions`).
      assertEquals(chosen.entry?.baseUrl, "http://localhost:8000/v1");
      assertEquals(chosen.source, "config", "and the answer says where it came from");

      // A BROKEN FILE IS NOT a silent fallback: it names the file and the field rather than resolving to
      // something nobody chose.
      await Deno.writeTextFile(configPath(home)!, "{ not json");
      const broken = assertThrows(() => sessionProvider({ home }), UsageError);
      assertStringIncludes(broken.message, configPath(home)!);
      assertStringIncludes(broken.message, "cannot be read");
    } finally {
      clearProviderRegistry();
    }
  });
});

Deno.test("the protocols a form may OFFER are the offered list, and every protocol the file ACCEPTS is one factory.ts dispatches on", async () => {
  // TWO LISTS, and the difference between them is a fact since 2026-10-05: `PROVIDER_PROTOCOLS` is what an
  // entry's `protocol` field may SAY, and `PROVIDER_OFFERED_PROTOCOLS` is what a MENU may draw. A protocol in the
  // first and not the second is one a file may hold and a person must not be handed - today that is
  // `scripted` alone, the tests' and the gym's deterministic protocol.
  //
  // A SOURCE SCAN, and knowingly: `factory.ts` exports no list (it cannot be edited from here either), so
  // its dispatch - `inner`'s `spec.startsWith("<protocol>:")` chain and `fromEntry`'s `case "<protocol>":`
  // switch - IS the definition. THREE directions are checked, because the three ways to be wrong cost
  // different things: an OFFERED protocol with no adapter is a broken button; a protocol the file ACCEPTS and
  // nothing dispatches on is an entry that saves and then fails; and a prefix `factory.ts` dispatches on
  // that the file refuses is a provider nobody can configure.
  const factory = await Deno.readTextFile(new URL("../loom/providers/factory.ts", import.meta.url));
  const dispatches = (protocol: string) =>
    factory.includes('startsWith("' + protocol + ':")') ||
    factory.includes('case "' + protocol + '":');
  for (const protocol of PROVIDER_OFFERED_PROTOCOLS) {
    assert(
      dispatches(protocol),
      "factory.ts dispatches on no " + protocol + ", so a menu must not offer it",
    );
  }
  for (const protocol of PROVIDER_PROTOCOLS) {
    assert(
      dispatches(protocol),
      "the file ACCEPTS " + protocol + " but factory.ts dispatches on no such prefix",
    );
  }
  const dispatched = new Set(
    [...factory.matchAll(/spec\.startsWith\("([a-z]+):"\)/g)].map((m) => m[1]),
  );
  // THE SCAN FOUND SOMETHING TO CHECK AGAINST: the one-off chain is still there. It is the FOUR protocols and
  // nothing else since 2026-10-05 - a service with a name of its own is the `openai` protocol plus the endpoint
  // its entry names, so it has no prefix to dispatch on and no `case` in `fromEntry`.
  assert(
    dispatched.size >= PROVIDER_OFFERED_PROTOCOLS.length,
    "the scan found nothing to check against",
  );
  assert(dispatched.has("scripted"), "the one-off chain the hermetic tests run on is still there");
  for (const name of dispatched) {
    assert(
      (PROVIDER_PROTOCOLS as readonly string[]).includes(name),
      "factory.ts dispatches on " + name +
        ", which PROVIDER_PROTOCOLS refuses - a provider nobody can configure",
    );
  }
});

Deno.test("PROTOCOL_INFO: every protocol has ONE line, and the endpoints and variables are the protocols' own", () => {
  // THE MENU'S ONE SOURCE (`config.ts` `PROTOCOL_INFO`, read by the wizard and by loombot's page): a protocol with
  // no line is a row that cannot be drawn, and a line that is two lines is a menu that breaks its shape.
  assertEquals(Object.keys(PROTOCOL_INFO).sort(), [...PROVIDER_PROTOCOLS].sort());
  for (const protocol of PROVIDER_PROTOCOLS) {
    assert(PROTOCOL_INFO[protocol].about.length > 0, "no line at all for " + protocol);
    assert(!PROTOCOL_INFO[protocol].about.includes("\n"), "the line must be ONE line: " + protocol);
  }
  // THE ONE ENDPOINT A PROTOCOL OWNS. `openai` has NONE on purpose: that protocol IS 'aim at your own server',
  // so an entry (and the wizard) must name one - a stored default would be an address nobody chose. A
  // service with a name of its own is that protocol plus its endpoint, never a protocol of its own (2026-10-05).
  assertEquals(PROTOCOL_INFO.anthropic.baseUrl, ANTHROPIC_URL);
  assertEquals(PROTOCOL_INFO.openai.baseUrl, undefined);
  // AND THE VARIABLES COME FROM `keyvars.ts`, one table rather than two, so a name read in one place is
  // the name the scrub drops in the other.
  assertEquals(PROTOCOL_INFO.anthropic.keyEntry, ADAPTER_KEY_VARS.anthropic);
  assertEquals(PROTOCOL_INFO.bedrock.keyEntry, undefined, "bedrock resolves a chain instead");
  assertEquals(PROTOCOL_INFO.scripted.keyEntry, undefined, "a script reads nothing");
});

Deno.test("a bedrock entry's diagnostics are ONE string, shared by the report and the page", async () => {
  // DECIDED 5: the sheet shows diagnostics INSTEAD of a key field for bedrock, and it must not grow a second
  // opinion about which region and profile are in play. `bedrockDiagnostics` is the report's own string, with
  // a deadline the caller owns because a person may be watching it; the chain itself is given 1ms here, so
  // this test never reaches SSO or the network - what it pins is that region and profile are reported and that
  // the credential is resolved rather than printed.
  const { bedrockDiagnostics } = await import("../loom/providers/config.ts");
  const line = await bedrockDiagnostics(
    { protocol: "bedrock", region: "us-east-1", profile: "loom-test-profile" },
    { deadlineMs: 1 },
  );
  assertStringIncludes(line, "aws  ");
  assertStringIncludes(line, "region us-east-1");
  assertStringIncludes(line, "profile loom-test-profile");
  assert(
    line.includes("chain resolves") || line.includes("chain does NOT resolve"),
    "the chain's answer must be said either way: " + line,
  );
});

Deno.test("the OLD spellings `url` and `kind`: a file holding one is REFUSED, by name", async () => {
  // THEY WERE READ ONCE (2026-10-05) and rewritten in place by `migrateConfigFile`, so that a real
  // `~/.loom/config.json` spelling its endpoint `url` still worked. The reader and the rewriter are both
  // GONE (2026-11-04) - one machine, one spelling - and what stands here is the pair of facts that replaces
  // them: the house spelling loads, and an old one STOPS AT THE READ, naming the file, the field and the
  // fields an entry takes. Silently ignoring it would leave an entry with no endpoint at all, which with
  // protocol `openai` is a provider that never runs and never says why - the failure this once avoided by
  // translating.
  await withHome(async (home) => {
    const path = configPath(home)!;
    const write = async (doc: unknown) => {
      await Deno.mkdir(dirname(path), { recursive: true });
      await Deno.writeTextFile(path, JSON.stringify(doc, null, 2) + "\n");
      await Deno.chmod(path, 0o600);
    };
    await write({
      providers: {
        deepseek: {
          protocol: "openai",
          model: "deepseek-ai/DeepSeek-V4.1-Flash",
          url: "https://api.siliconflow.com/v1",
        },
      },
      default: "deepseek",
    });
    const refusal = assertThrows(
      () => readConfig({ home }),
      ConfigError,
      "unknown field - an entry takes only",
    );
    assertStringIncludes(refusal.message, path);
    assertStringIncludes(refusal.message, "providers.deepseek.url", "and the field, by name");
    assertStringIncludes(refusal.message, "baseUrl", "beside the fields an entry does take");

    // AND `kind` - the other old spelling, of the field now called `protocol` - goes the same way.
    await write({
      providers: {
        deepseek: { kind: "openai", model: "m", baseUrl: "https://api.siliconflow.com/v1" },
      },
      default: "deepseek",
    });
    const second = assertThrows(
      () => readConfig({ home }),
      ConfigError,
      "unknown field - an entry takes only",
    );
    assertStringIncludes(second.message, "providers.deepseek.kind");

    // THE HOUSE SPELLINGS STILL LOAD: this is the half that must not have been loosened.
    await write({
      providers: {
        deepseek: { protocol: "openai", model: "m", baseUrl: "https://api.siliconflow.com/v1" },
      },
      default: "deepseek",
    });
    const config = readConfig({ home });
    assertEquals(config.providers.deepseek.baseUrl, "https://api.siliconflow.com/v1");
    assertEquals(config.providers.deepseek.protocol, "openai");
  });
});

Deno.test("missingKeyEntry: the entry's OWN pii name, and nothing else is consulted", async () => {
  // THE RULE THE REFUSAL IS BUILT ON (card t20261108-160706-4711), as a table rather than a story: an entry
  // that names a pii entry and has no value for it is the refusal; everything else is not this function's
  // business. THE FALLBACK IS THE POINT OF THE FIFTH LINE - `resolveKey` would answer with the adapter's own
  // name, which is how a key for one service met an endpoint for another and answered `401 Token is
  // invalid`.
  await withPiiHome({}, () => {
    assertEquals(missingKeyEntry({ keyEntry: "A_KEY" }), "A_KEY", "named and absent");
    assertEquals(
      missingKeyEntry({ protocol: "openai" }),
      "OPENAI_API_KEY",
      "no keyEntry: the adapter's own default name, and it is the name to report",
    );
    assertEquals(
      missingKeyEntry({}),
      undefined,
      "no name at all: no protocol to take a default from",
    );
    assertEquals(missingKeyEntry(undefined), undefined);
  });
  // PRESENT: not missing - and ANOTHER name with a value is not this entry's key.
  await withPiiHome({ A_KEY: "k" }, () => {
    assertEquals(missingKeyEntry({ keyEntry: "A_KEY" }), undefined, "named and present");
    assertEquals(
      missingKeyEntry({ keyEntry: "A_OTHER" }),
      "A_OTHER",
      "another key is not this entry's key",
    );
  });
  await withPiiHome({ OPENAI_API_KEY: "k" }, () => {
    assertEquals(
      missingKeyEntry({ keyEntry: "A_KEY" }),
      "A_KEY",
      "a value under another name is not this entry's key",
    );
    assertEquals(
      missingKeyEntry({ protocol: "openai" }),
      undefined,
      "the protocol's default name HAS a value",
    );
  });
});

Deno.test("noKeySentence: one sentence, the variable's name, and the door's own next step", () => {
  // PRODUCT WORDS: no file path, no `keyEntry`, no mechanism - the name, the shell, and what to do after. The two
  // doors differ in the LAST clause only, which is why it is a parameter: `loom` is a command somebody typed
  // and `loombot` is a process that has to be started again.
  const said = noKeySentence(
    "SILICONFLOW_API_KEY",
    "add it with `loom pii add SILICONFLOW_API_KEY <your key>`, then run loom again",
  );
  assertEquals(
    said,
    "SILICONFLOW_API_KEY has no value in ~/.loom/pii.json, so there is no key to send - add it with `loom pii add SILICONFLOW_API_KEY <your key>`, then run loom again.",
  );
  assert(!said.includes("keyEntry"), "the mechanism stays out of the sentence");
  assert(!said.includes("export"), "and so does the old shell-export advice");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
