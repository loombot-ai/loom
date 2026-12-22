// THE CLI'S PROVIDER SURFACE, end to end: what `--provider` means, what the two overrides do, where the
// context window comes from, the wizard a bare `loom` runs, and the de-facto environment triple.
//
// WHAT THIS FILE IS FOR. Every one of these is a RULE rather than an implementation detail, and each was
// a decision:
//
//   - `--provider NAME` SELECTS an ENTRY; `--provider protocol:model[@api-base]` is a ONE-OFF that saves
//     nothing; an unknown name is refused naming BOTH the entries and the types;
//   - `--model` is the ONE override: it changes the model and leaves the entry's window and endpoint;
//   - a MODEL WINDOW belongs to the model, so `maxContext`/`maxTokens` live in the entry and the flags
//     OVERRIDE: flag, then entry, then the default;
//   - with nothing configured, a TERMINAL gets asked (choose, or create) and a pipe gets a one-line
//     refusal naming both shapes;
//   - `OPENAI_API_KEY` (+ `OPENAI_BASE_URL`, + `--model`) lets a machine run with no file at all.
//
// THE UNIT TESTS AND THE SPAWNED ONE BOTH MATTER, and they are here together on purpose: the mapping is
// where the ORDER lives (`agentOptions`, `resolveProvider`) and the subprocess is where "the person
// meets it" lives. A test that only did the first would pass with a main.ts that never passed the entry.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { dirname, fromFileUrl, join } from "@std/path";
import { parseFlags } from "../loom/flags.ts";
import { sessionOptions } from "../loom/main.ts";
import {
  configPath,
  emptyConfig,
  OPENAI_DEFAULT_URL,
  PROVIDER_OFFERED_PROTOCOLS,
  PROVIDER_PROTOCOLS,
  readConfig,
  resolveProvider,
  writeConfig,
} from "../loom/providers/config.ts";
import { ADAPTER_KEY_VARS } from "../loom/providers/keyvars.ts";
import { runWizard } from "../loom/providers/wizard.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { addPii, piiPath } from "../loom/pii.ts";
import { childEnv } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { withPiiHome } from "./fixtures/pii_home.ts";

const root = fromFileUrl(import.meta.resolve("../"));

async function withHome<T>(fn: (home: string) => Promise<T> | T): Promise<T> {
  const home = await scratchDir("loom-provcli-");
  try {
    return await fn(home);
  } finally {
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}

/** Just enough of `OpenCtx` for the mapping: the four things a flag cannot say. */
const ctx = {
  workdir: "/w",
  task: "t",
  sessionFile: "/w/.loom/sessions/s/conversation.jsonl",
  mode: "task" as const,
};

Deno.test("max-context and max-tokens: the FLAG, then the ENTRY, then the default", () => {
  // A window is a property of the MODEL (Xiaohu: "max-context可以放到模型配置里面统一管理。loom命令行
  // --max-context做覆盖"), and `maxTokens` is its pair. So the entry carries both, and the flag overrides
  // whichever of them for this one run. The order is asserted here because it IS the rule: every other
  // reader (a sub-agent, a resume, loombot) picks the numbers up from the session options this builds.
  const entry = { maxContext: 32_000, maxTokens: 4096 };
  assertEquals(sessionOptions(parseFlags([]), ctx, entry).maxContext, 32_000, "the entry's window");
  assertEquals(
    sessionOptions(parseFlags([]), ctx, entry).maxTokens,
    4096,
    "and the entry's turn cap",
  );
  assertEquals(
    sessionOptions(parseFlags(["--max-context", "999"]), ctx, entry).maxContext,
    999,
    "the FLAG beats the entry",
  );
  assertEquals(
    sessionOptions(parseFlags(["--max-tokens", "7"]), ctx, entry).maxTokens,
    7,
    "for the cap as well",
  );
  assertEquals(
    sessionOptions(parseFlags([]), ctx).maxContext,
    DEFAULT_MAX_CONTEXT,
    "nothing said anywhere: the default",
  );
  // NO ENTRY AT ALL is the ordinary case for a one-off spec, a loombot with no config and every unit test:
  // it must behave exactly as it did before the entry existed.
  assertEquals(sessionOptions(parseFlags([]), ctx).maxTokens, undefined);
});

Deno.test("the zero-config triple: OPENAI_API_KEY in the pii list + OPENAI_BASE_URL + --model, with NO file", async () => {
  const path = "/tmp/loom-zero/config.json";
  const env = (m: Record<string, string>) => (name: string) => m[name];
  const both = env({ OPENAI_BASE_URL: "http://localhost:9/v1" });
  // THE DE-FACTO STANDARD TRIPLE, WITH THE KEY IN THE PII LIST: the pii entry OPENAI_API_KEY lives in
  // ~/.loom/pii.json (its home pinned by `withPiiHome`), and the endpoint still comes from OPENAI_BASE_URL.
  await withPiiHome({ OPENAI_API_KEY: "sk-from-the-pii-list" }, () => {
    const r = resolveProvider({ config: emptyConfig(), path, env: both, model: "gpt-4o-mini" });
    assertEquals(r.ok && r.choice.spec, "env:gpt-4o-mini@http://localhost:9/v1");
    assertEquals(r.ok && r.choice.source, "env", "reported as the environment, not as a file");
    assertEquals(r.ok && r.choice.entry?.protocol, "openai");
    // THE ENDPOINT EVERY OPENAI CLIENT DEFAULTS TO, when `OPENAI_BASE_URL` is unset - the one address this
    // module invents, and it is the convention rather than a guess.
    const bare = resolveProvider({
      config: emptyConfig(),
      path,
      env: env({}),
      model: "gpt-4o-mini",
    });
    assertEquals(bare.ok && bare.choice.spec, "env:gpt-4o-mini@" + OPENAI_DEFAULT_URL);
    // THE ENTRY NAMES THE PII ENTRY ITS KEY IS STORED UNDER, and nothing about the environment.
    assertEquals(r.ok && r.choice.entry?.keyEntry, "OPENAI_API_KEY");
    // NO MODEL IS GUESSABLE, and the refusal says which flag fixes it rather than asking for a file.
    const noModel = resolveProvider({ config: emptyConfig(), path, env: both });
    assert(!noModel.ok);
    assertStringIncludes(noModel.message, "--model");
    assertStringIncludes(noModel.message, "OPENAI_API_KEY");
    // THE FILE STILL WINS over the zero-config triple: a configured machine is not silently re-pointed by a
    // key somebody added to their pii list for another tool.
    const file = {
      default: "local",
      providers: {
        local: { protocol: "openai" as const, model: "llama3", baseUrl: "http://localhost:1/v1" },
      },
    };
    const fromFile = resolveProvider({ config: file, path, env: both, model: "gpt-4o-mini" });
    assertEquals(fromFile.ok && fromFile.choice.name, "local");
    assertEquals(fromFile.ok && fromFile.choice.source, "config");
  });
  // WITH NO KEY IN THE PII LIST AT ALL this is the ordinary "nothing chose a provider" case: an
  // OPENAI_API_KEY exported in the environment is not a key any more.
  await withPiiHome({}, () => {
    const nothing = resolveProvider({ config: emptyConfig(), path, env: both });
    assert(!nothing.ok);
    assertStringIncludes(nothing.message, "--provider is required");
  });
});

Deno.test(
  "wizard: with an EMPTY file it asks which PROTOCOL a menu may offer, and writes the entry under it",
  async () => {
    // THE FIRST RUN (Xiaohu: "如果用户没有提供provider，那就在启动的时候询问使用哪个或新建"). The IO is injected,
    // which is what makes the two things worth pinning reachable: WHICH QUESTIONS ARE ASKED and WHAT IS
    // WRITTEN. The terminal plumbing and the TTY check are main.ts's, and they are pinned in main_test.
    //
    // THE MENU IS CURATED (2026-10-05): the wizard draws it from PROVIDER_OFFERED_PROTOCOLS, the same list the
    // page's form draws, so scripted - the tests' and the gym's deterministic protocol - is NOT offered. An entry
    // that HOLDS an excluded protocol is still editable and still builds: that is the page's rule, and a
    // different test's subject.
    await withHome(async (home) => {
      const { io, asked, said } = fakeIO([
        "1", // anthropic - the first protocol the menu offers
        "claude-opus-4-1", // the model
        "", // the VARIABLE NAME: empty takes the PROTOCOL's own (ANTHROPIC_API_KEY)
        "", // the entry name: empty takes the PROTOCOL's own
      ]);
      const wrote = await runWizard({ ...io, home });
      assertEquals(wrote?.name, "anthropic");
      // THE MENU ITSELF, read off what it SAID: one numbered line per OFFERED protocol, in the offered order -
      // and neither excluded protocol is named anywhere a person is shown.
      const menu = said.filter((l) => /^\s+[0-9]+\) /.test(l)).map((l) => l.trim().split(/\s+/)[1]);
      assertEquals(menu, [...PROVIDER_OFFERED_PROTOCOLS]);
      assert(
        !said.some((l) => l.includes("scripted")),
        "scripted is not offered: " + said.join("|"),
      );
      assert(
        asked.some((q) => q.includes("protocol [1-")),
        "the protocol menu is asked: " + asked.join("|"),
      );
      assert(asked.some((q) => q.includes("model id")), "the model is asked");
      // ANTHROPIC OWNS ITS ENDPOINT, so that question is SAID rather than ASKED - and nothing is written,
      // because a URL in the file would be a value nobody chose.
      assert(
        said.some((l) => l.includes("endpoint")),
        "what the protocol owns is stated: " + said.join("|"),
      );
      // THE KEY IS ASKED AS A NAME, and nothing offers to take a value: the menu that used to be here
      // ("[1] paste it now  [2] name the variable holding it") went with the value it could store
      //, and the ONE question replaces it.
      assert(
        asked.some((q) => q.includes("pii entry name") && q.includes("ANTHROPIC_API_KEY")),
        "the pii entry's name is asked, with the protocol's own offered: " + asked.join("|"),
      );
      assert(
        !asked.some((q) => q.toLowerCase().includes("paste") || q.toLowerCase().includes("key (")),
        "a question still offers the key itself: " + asked.join("|"),
      );
      assert(asked.some((q) => q.includes("entry name")), "and the entry's name");
      assert(said.some((l) => l.includes("wrote ") && l.includes("0600")), "it says what it wrote");
      assert(said.some((l) => l.includes("is the default")), "and that the run continues on it");
      // WHAT IT WROTE, read back through the reader's own door.
      const config = readConfig({ home });
      // THE BARE NAME (2026-10-05): the file's `default` spells what `--provider` takes, and the model and the
      // endpoint live on the ENTRY it names - so a later edit of that endpoint cannot lose to an @URL left here.
      assertEquals(config.default, "anthropic");
      // THE PROTOCOL IS THE ENTRY'S OWN: there is no table of named services any more, so the entry says what it
      // IS rather than the type a preset used to write for it.
      assertEquals(
        config.providers.anthropic.protocol,
        "anthropic",
        "what is written IS the protocol that was chosen",
      );
      assertEquals(config.providers.anthropic.keyEntry, "ANTHROPIC_API_KEY");
      // AND NO baseUrl IS WRITTEN: the PROTOCOL owns that address, and a URL in the file would be a value
      // nobody chose - `factory.ts` falls back to ANTHROPIC_URL when it builds the provider.
      assertEquals(
        "baseUrl" in config.providers.anthropic,
        false,
        "the PROTOCOL owns the endpoint",
      );
      // 0600, and no key material: the name route writes no secret at all.
      assertEquals(((await Deno.stat(configPath(home)!)).mode ?? 0) & 0o777, 0o600);
      assertEquals("key" in config.providers.anthropic, false);
      // AND IT RESOLVES, which is the only test of a wizard that matters: the file it wrote is one the run
      // it interrupted can continue on.
      const r = resolveProvider({ config, path: configPath(home) });
      // NO @URL IN THE SPEC EITHER, because the entry carries no endpoint.
      assertEquals(r.ok && r.choice.spec, "anthropic:claude-opus-4-1");
    });
  },
);

// THE FIVE ANSWERS A CREATE FLOW NEEDS NOW: openai (2), a model, its endpoint, the VARIABLE NAME, and the
// entry name (empty takes the PROTOCOL's own). There is no menu any more and no key value is asked for - the
// wizard configures the variable a key is IN and nothing else.
const FIVE = ["2", "gpt-4o-mini", "https://example.test/v1", "MY_OWN_KEY_VAR", ""];

Deno.test("wizard: the key question asks for a PII ENTRY NAME — no menu, no secret, and no key in the file", async () => {
  // **THE RAW-MODE SECRET DOOR IS GONE** (Xiaohu, 2026-10-05: a key VALUE is not stored in the config), and
  // with it the four tests that pinned it: one for the hidden question, one for the terminal that could not
  // hide it, one for an IO with no secret door, and one for Ctrl-D at that question. What is left to pin is
  // the NEW question and the same two invariants - what is ASKED, and what is WRITTEN.
  await withHome(async (home) => {
    const { io, asked, said } = fakeIO(FIVE);
    const wrote = await runWizard({ ...io, home });
    assertEquals(wrote?.name, "openai");
    // THE QUESTION IS THE VARIABLE'S NAME, and it offers the protocol's own as its default - the same name
    // the page's one box states as a placeholder.
    const q = asked.find((x) => x.startsWith("pii entry name"));
    assert(q !== undefined, "the pii entry's name is asked: " + asked.join("|"));
    assert(q!.includes("OPENAI_API_KEY"), "and the protocol's own is offered: " + q);
    // NOTHING ASKS FOR A KEY VALUE, and nothing claims to be hiding or echoing one: those two lines went with
    // the reader in main.ts.
    assert(
      !asked.some((x) => x.toLowerCase().includes("key (") || x.toLowerCase().includes("paste")),
      "a question still asks for the key itself: " + asked.join("|"),
    );
    assert(
      !said.some((l) => l.includes("ECHOED") || l.includes("HIDDEN")),
      "something still says the key is on the screen: " + said.join("|"),
    );
    // AND WHAT IS WRITTEN IS THE NAME: the file holds where the key is, never the key - which is the whole
    // point, since this file is readable text and the value is not in it.
    const config = readConfig({ home });
    assertEquals(config.providers.openai.keyEntry, "MY_OWN_KEY_VAR");
    assert(
      !("key" in config.providers.openai),
      "a key VALUE reached the file: " + JSON.stringify(config.providers.openai),
    );
    // THE FILE IS STILL 0600: the mode is a rule about this file, not about what happens to be in it.
    assertEquals(((await Deno.stat(configPath(home)!)).mode ?? 0) & 0o777, 0o600);
  });
  // AND AN EMPTY ANSWER TAKES THE PROTOCOL'S OWN, which is what the question offered in brackets: nothing is
  // written for keyEntry and the adapter's variable is what a session reads - the entry an empty box on the page
  // produces. ITS OWN HOME, because the run above left an entry behind and a machine with entries is asked a
  // different question entirely (which one to use).
  await withHome(async (home) => {
    const { io: bare, asked } = fakeIO(["2", "gpt-4o-mini", "https://example.test/v1", "", ""]);
    assertEquals((await runWizard({ ...bare, home }))?.name, "openai");
    // IT WRITES THE PROTOCOL'S OWN by name, which is what the question's brackets promised: the entry then
    // says out loud which variable a session reads rather than leaning on the adapter's convention - and no
    // secret is written either way.
    assertEquals(readConfig({ home }).providers.openai.keyEntry, "OPENAI_API_KEY");
    assert(
      !("key" in readConfig({ home }).providers.openai),
      "a key VALUE reached the file: " + asked.join("|"),
    );
  });
});

Deno.test("wizard: Ctrl-D at the KEY question abandons, and writes nothing at all", async () => {
  // The property that makes an interrupted wizard safe, asserted at the question that used to read a secret and
  // now reads a variable's name: the file is only touched once every answer is in, and an ended input is an
  // ended input wherever it happens.
  await withHome(async (home) => {
    const { io, said } = fakeIO(["2", "gpt-4o-mini", "https://example.test/v1"]);
    assertEquals(await runWizard({ ...io, home }), undefined);
    assert(
      said.some((l) => l.includes("cannot be empty")) === false,
      "it does not re-ask: " + said.join("|"),
    );
    assertEquals(configPath(home) !== undefined, true);
    assertEquals(await Deno.readTextFile(configPath(home)!).catch(() => undefined), undefined);
  });
});

Deno.test("wizard: with entries it ASKS WHICH ONE and moves the default, writing nothing else", async () => {
  // The other half, and the reason this is a startup prompt rather than a command: a machine that already
  // has three providers and no default is exactly the state a bare `loom` cannot resolve.
  await withHome(async (home) => {
    writeConfig({
      providers: {
        local: { protocol: "openai", model: "llama3", baseUrl: "http://localhost:8000/v1" },
        work: { protocol: "bedrock", model: "us.anthropic.claude-opus-5", region: "us-east-1" },
      },
    }, { home });
    const before = await Deno.readTextFile(configPath(home)!);
    const { io, asked, said } = fakeIO(["2"]);
    const picked = await runWizard({ ...io, home });
    assertEquals(picked?.name, "work");
    assert(asked.some((q) => q.includes("which?")), "it asks which: " + asked.join("|"));
    assert(said.some((l) => l.includes("local")), "and shows the entries by name");
    assert(said.some((l) => l.includes("new")), "with 'new' as a real answer");
    const config = readConfig({ home });
    // THE BARE NAME, as everywhere else: `--provider work` and this file's `default` are one spelling now.
    assertEquals(config.default, "work");
    assertEquals(
      Object.keys(config.providers).sort(),
      ["local", "work"],
      "nothing else was touched",
    );
    assert(before.includes("local"), "the entries were already there");
  });
});

Deno.test("wizard: 'new' from the list runs the create flow, and an ended stdin writes NOTHING", async () => {
  await withHome(async (home) => {
    writeConfig({
      providers: {
        local: { protocol: "openai", model: "llama3", baseUrl: "http://localhost:8000/v1" },
      },
    }, { home });
    const before = await Deno.readTextFile(configPath(home)!);
    const { io } = fakeIO([
      "new",
      "2",
      "gpt-4o-mini",
      "https://api.openai.com/v1",
      "MY_OWN_KEY_VAR",
      "second",
    ]);
    const created = await runWizard({ ...io, home });
    assertEquals(created?.name, "second");
    const config = readConfig({ home });
    assertEquals(config.providers.second.protocol, "openai");
    assertEquals(config.providers.second.model, "gpt-4o-mini");
    assertEquals(config.providers.second.keyEntry, "MY_OWN_KEY_VAR");
    assert(
      !("key" in config.providers.second),
      "a key VALUE reached the file: " + JSON.stringify(config.providers.second),
    );
    assertEquals(config.default, "second");
    // CTRL-D AT ANY QUESTION ABANDONS THE WHOLE THING: the file is only touched once every answer is in,
    // which is the property that makes an interrupted wizard safe. Both halves are asserted against the
    // SAME file, so a create flow that wrote as it went would fail this.
    const snapshot = await Deno.readTextFile(configPath(home)!);
    for (const stop of [0, 1, 2]) {
      const answers = ["3", "m", "https://x/v1", "MY_VAR", "third"].slice(0, stop);
      const { io: cut } = fakeIO(answers);
      assertEquals(await runWizard({ ...cut, home }), undefined, "stopped after " + stop);
      assertEquals(
        await Deno.readTextFile(configPath(home)!),
        snapshot,
        "an ended stdin must leave the file exactly as it was (stopped after " + stop + ")",
      );
    }
    assert(before !== snapshot, "the create flow above really did write");
  });
});

Deno.test("cli: --help shows the ENTRY form, the two overrides, and neither retired flag", async () => {
  const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", root + "loom/main.ts", "--help"],
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const text = new TextDecoder().decode(stdout) + new TextDecoder().decode(stderr);
  assertEquals(code, 0);
  assertStringIncludes(text, "--provider NAME");
  assertStringIncludes(text, "--model ID");
  // ONE OVERRIDE FLAG, NOT TWO: pointing at another endpoint means using another
  // service, which is an ENTRY. The one-off spec keeps its `@URL`, so the throwaway case is still
  // covered; the help must not offer a flag the parser rejects.
  assertEquals(text.includes("--api-base"), false, "--help still lists the retired --api-base");
  // THE SURFACE TOLD EQUALS THE SURFACE HELD: two flags retired on 2026-10-05, and the help must not still
  // offer them - `--help` listing a flag the parser rejects is the failure this asserts against.
  assertEquals(text.includes("--no-global-update"), false, "--help still lists the retired flag");
  assertEquals(text.includes("--global-update"), false, "--help still lists the retired flag");
  // ...and the OLD `--library` text went with the semantics: the flag moves the USER library now.
  assertEquals(
    text.includes("the SYSTEM library to read"),
    false,
    "--help still describes the old role",
  );
  assertStringIncludes(text, "THE USER LIBRARY for this run");
});

/** A wizard IO driven by a list of answers. Running out means the input ENDED (Ctrl-D), not "empty". */
function fakeIO(answers: string[]) {
  const asked: string[] = [];
  const said: string[] = [];
  let i = 0;
  return {
    io: {
      ask: (q: string) => {
        asked.push(q);
        return Promise.resolve(i < answers.length ? answers[i++] : undefined);
      },
      say: (l: string) => void said.push(l),
    },
    asked,
    said,
  };
}

Deno.test(
  "one-off: a PROTOCOL spec writes NOTHING — and the key is the protocol's own variable, never argv",
  async () => {
    await withHome(async (home) => {
      writeConfig({
        default: "local",
        providers: {
          local: { protocol: "openai", model: "llama3", baseUrl: "http://localhost:8000/v1" },
        },
      }, { home });
      const before = await Deno.readTextFile(configPath(home)!);
      const config = readConfig({ home });
      const oneOff = resolveProvider({
        flag: "openai:gpt-4o-mini@https://api.openai.com/v1",
        config,
        path: configPath(home),
      });
      assertEquals(oneOff.ok && oneOff.choice.spec, "openai:gpt-4o-mini@https://api.openai.com/v1");
      assertEquals(oneOff.ok && oneOff.choice.entry, undefined, "no entry: a one-off is not saved");
      assertEquals(
        await Deno.readTextFile(configPath(home)!),
        before,
        "the config file is byte-identical after a one-off",
      );
      // THE CONTRAST THAT MAKES THE COLON MEANINGFUL: a bare name resolves the ENTRY, and there is no
      // lookup the other way round - a colon never reaches a name in the file.
      const named = resolveProvider({ flag: "local", config, path: configPath(home) });
      assertEquals(named.ok && named.choice.spec, "local:llama3@http://localhost:8000/v1");
      assertEquals(named.ok && named.choice.entry?.model, "llama3");
      // AND WHERE A ONE-OFF'S KEY COMES FROM: the ADAPTER's own variable, because there is no entry to name
      // one and `--key` does not exist - argv is world-readable, which is why loombot's own key is a file.
      // <code>scripted</code> reads none, bedrock uses the AWS chain, and the other two are these.
      assertEquals(ADAPTER_KEY_VARS.openai, "OPENAI_API_KEY");
      assertEquals(ADAPTER_KEY_VARS.anthropic, "ANTHROPIC_API_KEY");
      // A NAME THE FILE HOLDS IS NOT A PROTOCOL, and the service is the case a person's fingers still carry: the
      // refusal is the GENERIC one (2026-10-05), because a kind named for a service is what the round deleted.
      // It names the VALUE as not a type, lists what a one-off may carry, says what an entry is for, and stops.
      const habit = resolveProvider({
        flag: "siliconflow:deepseek-ai/DeepSeek-V3",
        config,
        path: configPath(home),
      });
      assert(!habit.ok);
      assertStringIncludes(habit.message, '"siliconflow" is not a PROTOCOL');
      assertStringIncludes(habit.message, "Protocols: " + PROVIDER_PROTOCOLS.join(", "));
    });
  },
);

Deno.test("one-off: `scripted:/abs/path.json` still runs end to end, from argv to a transcript", async () => {
  // THE CLAIM THIS PINS: no test had to change its provider spelling. `scripted:` is a PROTOCOL, so every
  // hermetic run in this suite still starts the way it did - and this is the whole path rather than the
  // resolution half: argv, a provider, a turn, a final answer, from a home with NO config file.
  await withHome(async (home) => {
    const workdir = await scratchDir("loom-oneoff-");
    try {
      const script = join(workdir, "s.json");
      await Deno.writeTextFile(script, JSON.stringify([{ final: "one-off" }]));
      const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
        args: ["run", "-A", root + "loom/main.ts", "go", "--provider", "scripted:" + script],
        cwd: workdir,
        env: childEnv({ HOME: home }),
        stdout: "piped",
        stderr: "piped",
      }).output();
      assertEquals(code, 0, new TextDecoder().decode(stderr));
      assertEquals(new TextDecoder().decode(stdout).trim(), "one-off");
      // AND NOTHING WAS WRITTEN OUTSIDE THE WORKDIR: a one-off does not create a config file, so a
      // machine that has configured nothing stays a machine that has configured nothing.
      let exists = true;
      try {
        await Deno.stat(configPath(home)!);
      } catch {
        exists = false;
      }
      assertEquals(exists, false, "a one-off writes no config file");
    } finally {
      await Deno.remove(workdir, { recursive: true }).catch(() => {});
    }
  });
});

Deno.test("an entry spelled `url`: the RUN is refused, BY NAME, and nothing is written", async () => {
  // THE WHOLE CLI, over a file in the old spelling (2026-10-05's `url`, which this used to read AND rewrite in
  // place). Both halves are gone (2026-11-04): the run stops at the read, with the entry's fields in the
  // message, and the file is left exactly as it was found - a refusal that edited the file would be the worst
  // of both arrangements.
  await withHome(async (home) => {
    const workdir = await scratchDir("loom-legacy-");
    try {
      const script = join(workdir, "turn.json");
      await Deno.writeTextFile(script, JSON.stringify([{ final: "LEGACY" }]));
      const path = configPath(home)!;
      await Deno.mkdir(dirname(path), { recursive: true });
      const before = JSON.stringify(
        {
          providers: {
            deepseek: {
              protocol: "scripted",
              model: script,
              url: "https://api.siliconflow.com/v1",
            },
          },
          default: "deepseek",
        },
        null,
        2,
      ) + "\n";
      await Deno.writeTextFile(path, before);
      const r = await new Deno.Command(Deno.execPath(), {
        args: ["run", "-A", root + "loom/main.ts", "go"],
        cwd: workdir,
        env: childEnv({ HOME: home }),
        stdout: "piped",
        stderr: "piped",
      }).output();
      const err = new TextDecoder().decode(r.stderr);
      assert(r.code !== 0, "the run was refused: " + err);
      assertStringIncludes(err, "unknown field - an entry takes only");
      assertStringIncludes(err, "providers.deepseek.url");
      assertStringIncludes(err, "baseUrl");
      assertEquals(await Deno.readTextFile(path), before, "and the file is untouched");
    } finally {
      await Deno.remove(workdir, { recursive: true }).catch(() => {});
    }
  });
});

/**
 * THE KEY, CHECKED BEFORE ANYTHING IS SENT (card t20261108-160706-4711) - at the FIRST PROMPT, the one timing
 * every front end shares (`providers/factory.ts` `KeylessProvider`).
 *
 * MEASURED 2026-11-08: a machine whose shell had not exported the variable its entry named answered
 * `[loom] provider error: 401 Token is invalid.` and exited - a sentence about a token the person never had,
 * with no next step. So the assertion is NOT the exit code: it is the COUNT at a stub endpoint. Zero requests
 * is the whole claim, and it can only be made against something that would have answered.
 */
Deno.test("a key the entry names, missing from the pii list: the first prompt is refused BY NAME, and nothing is sent", async () => {
  const requests: string[] = [];
  const stub = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, (req) => {
    requests.push(new URL(req.url).pathname);
    return new Response(JSON.stringify({ error: { message: "the stub answers nothing" } }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  });
  try {
    const port = (stub.addr as Deno.NetAddr).port;
    await withHome(async (home) => {
      const workdir = await scratchDir("loom-nokey-");
      try {
        const path = configPath(home)!;
        await Deno.mkdir(dirname(path), { recursive: true });
        await Deno.writeTextFile(
          path,
          JSON.stringify(
            {
              providers: {
                silicon: {
                  protocol: "openai",
                  model: "some-model",
                  baseUrl: "http://127.0.0.1:" + port + "/v1",
                  keyEntry: "LOOM_TEST_KEY_NOT_SET",
                },
              },
              default: "silicon",
            },
            null,
            2,
          ) + "\n",
        );
        const r = await new Deno.Command(Deno.execPath(), {
          args: ["run", "-A", root + "loom/main.ts", "go"],
          cwd: workdir,
          env: childEnv({ HOME: home }),
          stdout: "piped",
          stderr: "piped",
        }).output();
        const err = new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr);
        assertEquals(r.code, 1, "the run was refused, with the code a machine fault gets: " + err);
        // AT THE FIRST PROMPT, AS A PROVIDER ERROR (`factory.ts` `KeylessProvider`): the session opened,
        // the first call refused before building a request, and task mode exits 1 on it as on any other.
        assertStringIncludes(
          err,
          "provider error: LOOM_TEST_KEY_NOT_SET has no value in ~/.loom/pii.json, so there is no key to " +
            "send - add it with `loom pii add LOOM_TEST_KEY_NOT_SET <your key>`.",
        );
        assertEquals(
          err.split("LOOM_TEST_KEY_NOT_SET has no value").length - 1,
          1,
          "said ONCE - a missing key is not retried: " + err,
        );
        assert(!err.includes("401"), "nothing about a token the person never had: " + err);
        assertEquals(
          requests.length,
          0,
          "the provider was never called: " + JSON.stringify(requests),
        );
      } finally {
        await Deno.remove(workdir, { recursive: true }).catch(() => {});
      }
    });
  } finally {
    await stub.shutdown();
  }
});

Deno.test("the same entry with the key in the pii list: the run goes through, and the request IS made", async () => {
  // THE OTHER HALF OF ONE RULE, from the same stub that counted zero above: the check refuses the ABSENCE and
  // nothing else. What this run then does with a 400 is the adapter's business; what is pinned here is that a
  // request LEAVES - the refusal is not a blanket "no key, no run".
  const requests: string[] = [];
  const stub = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, (req) => {
    requests.push(new URL(req.url).pathname);
    return new Response(JSON.stringify({ error: { message: "the stub answers nothing" } }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  });
  try {
    const port = (stub.addr as Deno.NetAddr).port;
    await withHome(async (home) => {
      const workdir = await scratchDir("loom-haskey-");
      try {
        const path = configPath(home)!;
        await Deno.mkdir(dirname(path), { recursive: true });
        await Deno.writeTextFile(
          path,
          JSON.stringify(
            {
              providers: {
                silicon: {
                  protocol: "openai",
                  model: "some-model",
                  baseUrl: "http://127.0.0.1:" + port + "/v1",
                  keyEntry: "LOOM_TEST_KEY_SET",
                },
              },
              default: "silicon",
            },
            null,
            2,
          ) + "\n",
        );
        // THE KEY ITSELF IS IN THE HOME'S PII LIST (0600), where the run reads it by that name.
        assertEquals(addPii("LOOM_TEST_KEY_SET", "sk-present", piiPath(home)!).code, 0);
        const r = await new Deno.Command(Deno.execPath(), {
          args: ["run", "-A", root + "loom/main.ts", "go"],
          cwd: workdir,
          env: childEnv({ HOME: home }),
          stdout: "piped",
          stderr: "piped",
        }).output();
        const err = new TextDecoder().decode(r.stderr);
        assert(
          !err.includes("there is no key to send"),
          "a key that IS there is not refused: " + err,
        );
        assert(requests.length >= 1, "the request reached the endpoint this time: " + err);
      } finally {
        await Deno.remove(workdir, { recursive: true }).catch(() => {});
      }
    });
  } finally {
    await stub.shutdown();
  }
});

Deno.test("an entry that names NO variable is never refused: it needs no key, so it runs", async () => {
  // THE FOURTH ACCEPTANCE POINT: the check is driven by the entry's own `keyEntry`, so a provider that reads no
  // variable at all - a `scripted:` entry here, a ChatGPT sign-in and a bedrock chain by the same rule - goes
  // straight through. A blanket "no key in this shell, no run" would fail exactly here.
  await withHome(async (home) => {
    const workdir = await scratchDir("loom-keyless-");
    try {
      const script = join(workdir, "t.json");
      await Deno.writeTextFile(script, JSON.stringify([{ final: "NO-KEY-OK" }]));
      writeConfig({
        default: "local",
        providers: { local: { protocol: "scripted", model: script } },
      }, { home });
      const r = await new Deno.Command(Deno.execPath(), {
        args: ["run", "-A", root + "loom/main.ts", "go"],
        cwd: workdir,
        env: childEnv({ HOME: home }),
        stdout: "piped",
        stderr: "piped",
      }).output();
      const err = new TextDecoder().decode(r.stderr);
      assertEquals(r.code, 0, err);
      assertEquals(new TextDecoder().decode(r.stdout).trim(), "NO-KEY-OK");
    } finally {
      await Deno.remove(workdir, { recursive: true }).catch(() => {});
    }
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
