// THE CLI'S PROVIDER SURFACE, end to end: what `--provider` means, what the two overrides do, where the
// context window comes from, the wizard a bare `loom` runs, and the de-facto environment triple.
//
// WHAT THIS FILE IS FOR. Every one of these is a RULE rather than an implementation detail, and each was
// a decision (Xiaohu, 2026-10-05):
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
import { childEnv } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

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
  // reader (a sub-agent, a resume, loomd) picks the numbers up from the session options this builds.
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
  // NO ENTRY AT ALL is the ordinary case for a one-off spec, a loomd with no config and every unit test:
  // it must behave exactly as it did before the entry existed.
  assertEquals(sessionOptions(parseFlags([]), ctx).maxTokens, undefined);
});

Deno.test("the zero-config triple: OPENAI_API_KEY + OPENAI_BASE_URL + --model, with NO file", () => {
  const path = "/tmp/loom-zero/config.json";
  const env = (m: Record<string, string>) => (name: string) => m[name];
  const key = env({ OPENAI_API_KEY: "sk-from-the-environment" });
  const both = env({ OPENAI_API_KEY: "sk-x", OPENAI_BASE_URL: "http://localhost:9/v1" });
  // THE DE-FACTO STANDARD TRIPLE: every OpenAI-compatible tool reads these names, so a machine that has
  // exported them can run without writing anything.
  const r = resolveProvider({ config: emptyConfig(), path, env: both, model: "gpt-4o-mini" });
  assertEquals(r.ok && r.choice.spec, "env:gpt-4o-mini@http://localhost:9/v1");
  assertEquals(r.ok && r.choice.source, "env", "reported as the environment, not as a file");
  assertEquals(r.ok && r.choice.entry?.protocol, "openai");
  // THE ENDPOINT EVERY OPENAI CLIENT DEFAULTS TO, when `OPENAI_BASE_URL` is unset - the one address this
  // module invents, and it is the convention rather than a guess.
  const bare = resolveProvider({ config: emptyConfig(), path, env: key, model: "gpt-4o-mini" });
  assertEquals(bare.ok && bare.choice.spec, "env:gpt-4o-mini@" + OPENAI_DEFAULT_URL);
  // IT IS A KEY LIKE ANY OTHER: the name joins the scrub list, because a credential the harness READ must
  // not reach a process the agent chooses. `resolveKey` reports it from the ENVIRONMENT, honestly.
  assertEquals(r.ok && r.choice.entry?.keyEnv, "OPENAI_API_KEY");
  // NO MODEL IS GUESSABLE, and the refusal says which flag fixes it rather than asking for a file.
  const noModel = resolveProvider({ config: emptyConfig(), path, env: key });
  assert(!noModel.ok);
  assertStringIncludes(noModel.message, "--model");
  assertStringIncludes(noModel.message, "OPENAI_API_KEY");
  // ...and with no key either, this is the ordinary "nothing chose a provider" case.
  const nothing = resolveProvider({ config: emptyConfig(), path, env: () => undefined });
  assert(!nothing.ok);
  assertStringIncludes(nothing.message, "--provider is required");
  // THE FILE STILL WINS over the environment: a configured machine is not silently re-pointed by a
  // variable somebody exported for another tool.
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
      // (Xiaohu, 2026-10-05), and the ONE question replaces it.
      assert(
        asked.some((q) => q.includes("variable name") && q.includes("ANTHROPIC_API_KEY")),
        "the variable's name is asked, with the protocol's own offered: " + asked.join("|"),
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
      assertEquals(config.providers.anthropic.keyEnv, "ANTHROPIC_API_KEY");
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
// wizard configures the variable a key is IN and nothing else (Xiaohu, 2026-10-05).
const FIVE = ["2", "gpt-4o-mini", "https://example.test/v1", "MY_OWN_KEY_VAR", ""];

Deno.test("wizard: the key question asks for a VARIABLE NAME — no menu, no secret, and no key in the file", async () => {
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
    const q = asked.find((x) => x.startsWith("variable name"));
    assert(q !== undefined, "the variable's name is asked: " + asked.join("|"));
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
    assertEquals(config.providers.openai.keyEnv, "MY_OWN_KEY_VAR");
    assert(
      !("key" in config.providers.openai),
      "a key VALUE reached the file: " + JSON.stringify(config.providers.openai),
    );
    // THE FILE IS STILL 0600: the mode is a rule about this file, not about what happens to be in it.
    assertEquals(((await Deno.stat(configPath(home)!)).mode ?? 0) & 0o777, 0o600);
  });
  // AND AN EMPTY ANSWER TAKES THE PROTOCOL'S OWN, which is what the question offered in brackets: nothing is
  // written for keyEnv and the adapter's variable is what a session reads - the entry an empty box on the page
  // produces. ITS OWN HOME, because the run above left an entry behind and a machine with entries is asked a
  // different question entirely (which one to use).
  await withHome(async (home) => {
    const { io: bare, asked } = fakeIO(["2", "gpt-4o-mini", "https://example.test/v1", "", ""]);
    assertEquals((await runWizard({ ...bare, home }))?.name, "openai");
    // IT WRITES THE PROTOCOL'S OWN by name, which is what the question's brackets promised: the entry then
    // says out loud which variable a session reads rather than leaning on the adapter's convention - and no
    // secret is written either way.
    assertEquals(readConfig({ home }).providers.openai.keyEnv, "OPENAI_API_KEY");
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
    assertEquals(config.providers.second.keyEnv, "MY_OWN_KEY_VAR");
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
  // ONE OVERRIDE FLAG, NOT TWO (Xiaohu, 2026-10-05): pointing at another endpoint means using another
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
      // one and `--key` does not exist - argv is world-readable, which is why loomd's own key is a file.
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

Deno.test("legacy `url`: an entry with it RUNS, and the run rewrites the file and says so once", async () => {
  await withHome(async (home) => {
    const workdir = await scratchDir("loom-legacy-");
    try {
      const script = join(workdir, "turn.json");
      await Deno.writeTextFile(script, JSON.stringify([{ final: "LEGACY" }]));
      // A FILE IN THE OLD SPELLING, and a run that comes in through a BARE NAME - so the file has to be
      // read, the entry has to be found, and the endpoint has to survive all the way to the spec. The
      // ENDPOINT ITSELF is proved to reach the factory in provider_config_test ("the LEGACY `url`
      // spelling"); what this adds is the whole CLI: resolve, run, rewrite, and one line saying so.
      const path = configPath(home)!;
      await Deno.mkdir(dirname(path), { recursive: true });
      await Deno.writeTextFile(
        path,
        JSON.stringify(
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
        ) + "\n",
      );
      const r = await new Deno.Command(Deno.execPath(), {
        args: ["run", "-A", root + "loom/main.ts", "go"],
        cwd: workdir,
        env: childEnv({ HOME: home }),
        stdout: "piped",
        stderr: "piped",
      }).output();
      const err = new TextDecoder().decode(r.stderr);
      assertEquals(r.code, 0, err);
      assertEquals(new TextDecoder().decode(r.stdout).trim(), "LEGACY", "the entry RAN");
      // SAID ONCE, naming the file and the field it moved.
      assertStringIncludes(err, "rewrote providers.deepseek.url -> baseUrl");
      assertStringIncludes(err, path);
      assertEquals(
        err.split("\n").filter((l) => l.includes("baseUrl")).length,
        1,
        "said exactly once: " + err,
      );
      // AND THE FILE IS THE HOUSE SPELLING NOW, with the entry that just ran still in it.
      const after = await Deno.readTextFile(path);
      assertStringIncludes(after, '"baseUrl"');
      assertEquals(after.includes('"url"'), false);
      assertEquals((JSON.parse(after).providers.deepseek as { model: string }).model, script);
      // THE SECOND RUN HAS NOTHING TO REWRITE, so it says nothing about it.
      const again = await new Deno.Command(Deno.execPath(), {
        args: ["run", "-A", root + "loom/main.ts", "go"],
        cwd: workdir,
        env: childEnv({ HOME: home }),
        stdout: "piped",
        stderr: "piped",
      }).output();
      assertEquals(again.code, 0, new TextDecoder().decode(again.stderr));
      assertEquals(new TextDecoder().decode(again.stderr).includes("rewrote"), false);
    } finally {
      await Deno.remove(workdir, { recursive: true }).catch(() => {});
    }
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
