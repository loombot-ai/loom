// Which lines are commands — the question that was answered in three places and got a different
// answer in each.
//
// The bug this pins: ` /promt` (one leading space) failed `startsWith("/")` everywhere, so it was
// not dispatched, not rejected, and was sent to the model as a question. A leading space is
// invisible in the input box and a paste produces one for free, so it must not change meaning.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { applyKey, decode, type Edit, emptyEdit } from "../loom/cli/editor.ts";
import { pagerKey, type PagerMode } from "../loom/cli/tui.tsx";
import {
  type CommandResult,
  COMMANDS,
  type Ctx,
  dispatch,
  forModel,
  HELP,
  modelReport,
  nearest,
  parseCommand,
  switchModel,
} from "../loom/cli/commands.ts";
import { configPath, readConfig, resolveSpec, writeConfig } from "../loom/providers/config.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

Deno.test("parseCommand: a leading space does not stop a line being a command", () => {
  // The regression. Every one of these is a command a person clearly meant.
  for (const line of ["/prompt", " /prompt", "  /prompt", "\t/prompt"]) {
    assertEquals(parseCommand(line)?.word, "prompt", `${JSON.stringify(line)} is a command`);
  }
});

Deno.test("parseCommand: word and argument split, whatever the spacing", () => {
  assertEquals(parseCommand("/resume 3"), { word: "resume", arg: "3" });
  assertEquals(parseCommand("  /resume   3  "), { word: "resume", arg: "3" });
  assertEquals(parseCommand("/prompt"), { word: "prompt", arg: "" });
});

Deno.test("parseCommand: what is NOT a command still reaches the model", () => {
  // The escape hatch has to keep working, or you cannot talk to the model about slashes.
  assertEquals(parseCommand("//prompt"), null, "// is the documented escape");
  assertEquals(parseCommand(" //prompt"), null, "and survives a leading space too");
  assertEquals(parseCommand("hello"), null);
  assertEquals(parseCommand("what does /prompt do"), null, "a slash mid-line is prose");
  assertEquals(parseCommand(""), null);
});

Deno.test("forModel: the escape is stripped exactly once", () => {
  assertEquals(forModel("//prompt"), "/prompt", "the model sees one slash");
  assertEquals(forModel(" //prompt"), "/prompt", "even indented");
  assertEquals(forModel("hello"), "hello", "ordinary text is untouched");
  // Not trimmed in general: a message's own leading whitespace may be deliberate (code).
  assertEquals(forModel("  indented code"), "  indented code");
});

Deno.test("dispatch: a typo is rejected, never forwarded", async () => {
  const ctx = { session: {}, arg: "" };
  for (const line of ["/promt", " /promt", "/PROMPT", "/nope"]) {
    // deno-lint-ignore no-explicit-any
    const r = await dispatch(line, ctx as any);
    assert(r !== null, `${JSON.stringify(line)} must not reach the model`);
    assert(r!.text?.startsWith("[loom] no command"), `got: ${r!.text}`);
  }
});

Deno.test("dispatch: the rejection suggests the command that was meant", () => {
  // A one-character slip is the common case and the list alone does not point at the fix.
  assertEquals(nearest("promt"), "prompt");
  assertEquals(nearest("prompt"), "prompt");
  assertEquals(nearest("resum"), "resume");
  assertEquals(nearest("hlep"), "help");
  // But a confidently wrong guess is worse than none: nothing close, no suggestion.
  assertEquals(nearest("xyzzy"), undefined, "not everything has a near miss");
});

Deno.test("dispatch: every command in the table is reachable by its own name", () => {
  // The menu offers these names, so a name the dispatcher would reject is a dead entry.
  for (const c of COMMANDS) {
    assertEquals(parseCommand("/" + c.name)?.word, c.name);
  }
});

Deno.test("commands: a REPORT pages, an EVENT goes to the log", () => {
  // The line is report vs event, not length. `/help` and `/jobs` used to `notice` their output into
  // the conversation log, where it scrolled away with the conversation, could not be searched, and sat
  // in the scrollback as though the agent had said it. Reports go to the pager on the alternate screen
  // now; one-line events — "switching to …", "not started" — stay in the log, which is the record.
  const help = COMMANDS.find((c) => c.name === "help")!.run({} as Ctx) as CommandResult;
  assert(help.page && !help.text, "/help is a report");
  assertEquals(help.title, "help", "and the pager needs a title to head it with");
  // Every command that builds a multi-line body must page it rather than append it.
  for (const name of ["help", "prompt", "jobs"]) {
    const c = COMMANDS.find((x) => x.name === name)!;
    assert(
      /\bpage:/.test(c.run.toString()),
      `/${name} is reference material and belongs in the pager`,
    );
  }
});

/** A report to drive the pager over, and a buffer with text in it. */
const PAGE: PagerMode = {
  kind: "pager",
  title: "t",
  top: 0,
  lines: Array.from({ length: 40 }, (_, i) => `line ${i}`),
};
const withText = (text: string): Edit => ({ ...emptyEdit(), text, cur: text.length });

Deno.test("help: every key it advertises is actually bound", () => {
  // The commands half of /help cannot drift — it is generated from the table. The KEYS half is prose,
  // and prose is exactly what drifts: this is the same rule the prompt lives under (the surface you are
  // told about must equal the surface you have), applied to the one page a person reads to learn them.
  const help = HELP();
  // "Bound" has to be tried from BOTH ends: `k` at the top clamps and changes nothing, which is not the
  // same as doing nothing. A key is bound if it moves the mode from somewhere.
  const bound = (key: { text?: string; name?: string }, m = PAGE) =>
    [0, 15].some((top) => {
      const from = { ...m, top };
      return JSON.stringify(pagerKey(from, key, 10, 80)) !== JSON.stringify(from);
    });

  // A report's keys, driven through the reducer rather than grepped for.
  assertStringIncludes(help, "j/k, d/u half, space/b page, g/G");
  for (const text of ["j", "k", "d", "u", " ", "b", "g", "G", "/", "q"]) {
    assert(bound({ text }), `/help promises ${JSON.stringify(text)} in a report`);
  }
  assertStringIncludes(help, "/ to search and n/N between matches");
  const found = { ...PAGE, find: { q: "line 9", typing: false } };
  assert(bound({ text: "n" }, found) && bound({ text: "N" }, found), "n/N walk the matches");
  assertStringIncludes(help, "q, Esc or");
  for (const name of ["escape", "cancel"]) {
    assertEquals(pagerKey(PAGE, { name }, 10, 80).kind, "input", `${name} leaves a report`);
  }

  // The input box's keys, where the claim is about which key does what — the pair that moved.
  assertStringIncludes(help, "Ctrl-C      interrupt the turn in flight");
  assertStringIncludes(help, "Esc         dismiss the menu");
  assertStringIncludes(help, "Ctrl-U clears the line");
  assertEquals(applyKey(withText("some text"), { name: "cancel" }).next.text, "some text");
  assertEquals(applyKey(withText("some text"), { name: "killToStart" }).next.text, "");
  // Ctrl-D exits only on an empty line, exactly as it says.
  assertStringIncludes(
    help,
    "Ctrl-D      end the conversation (on an empty line; twice to quit mid-turn)",
  );
  assertEquals(applyKey(emptyEdit(), { name: "eof" }).eof, true);
  assertEquals(applyKey(withText("x"), { name: "eof" }).eof, undefined);

  // Ctrl-Z is advertised, so the byte must decode — the rest of it (restore tty, SIGTSTP, re-arm on
  // SIGCONT) is the driver's and is pinned in tui_layout_test. Here: the key exists, and it does not
  // secretly disturb the line it is advertised as leaving alone.
  assertStringIncludes(help, "Ctrl-Z      background loom; 'fg' brings it back");
  assertEquals(decode("\x1a", { pasting: false }), [{ name: "suspend" }]);
  assertEquals(applyKey(withText("kept"), { name: "suspend" }).next.text, "kept");
});

Deno.test("help: /doctor is gone, and the flag it pointed at is still discoverable", () => {
  // `/doctor` was a REPORT and nothing else, removed 2026-09-24 (Xiaohu): another door ran the same scan
  // over the same workdir, so the command bought a keystroke. What it ALSO bought was discovery — that
  // page was where a person learned the report exists — so the pointer moved onto this one, and a pointer
  // in prose is exactly what drifts (the reason the test above exists). It names no kill: the doctor has
  // had none since 2026-10-05, when it became `loom --doctor`.
  assertEquals(
    COMMANDS.find((c) => c.name === "doctor"),
    undefined,
    "the table IS the help text, so a removed command has to leave the table",
  );
  assertEquals(HELP().includes("/doctor"), false, "/help must not list a command that is gone");
  assertStringIncludes(HELP(), "loom --doctor");
});

Deno.test("help: /kill is gone, and nothing but the agent ends an exec now", async () => {
  // Removed 2026-09-24 (Xiaohu, having asked twice why it was needed: "for /kill, Remove it, you can use
  // a subagent to do it"). The MECHANISM stays — `AgentWorker.stopRepl`, which the agent's `repl_stop`
  // calls — and so does the honest record of what the removal costs: this is a partial regression of
  // tracking:an-exec-can-hang-for-hours-unseen-and-unkillable defect 2, whose State block names the one
  // window that is now uncovered (a provider call in flight, bounded only by the ten-minute backstop).
  // Typing "stop that repl" is the remaining route: a person speaking promotes a running exec within ~5s.
  assertEquals(
    COMMANDS.find((c) => c.name === "kill"),
    undefined,
    "the table IS the help text, so a removed command has to leave the table",
  );
  assertEquals(HELP().includes("/kill"), false, "/help must not offer a command that is gone");
  // And the DISPATCHER refuses the old spelling, which is not implied by the two above: an entry under
  // some other name that still answered `/kill` would pass them both. A rejection naming what exists is
  // what a person who has the habit should get.
  const gone = await dispatch("/kill stuck", {} as Ctx);
  assertStringIncludes(gone?.text ?? "", "no command /kill");
  assert(!gone?.page && !gone?.exit, "an unknown command is an event in the log, nothing else");
});

Deno.test("exit: /exit asks to quit, and it does not need the agent's cooperation", async () => {
  // The typed way out of "I cannot quit loom". It must be a plain data result like every other
  // command — no session poking — because the whole point is that it works when the worker tree is
  // wedged. `chat()` turns `exit` into `outcome.abandoned` so `main.ts` skips the wait (`tui.tsx`).
  const r = await dispatch("/exit", {} as Ctx);
  assertEquals(r?.exit, true);
  assert(!r?.switchTo, "quitting is not a switch: nothing reopens after it");
  assertStringIncludes(HELP(), "/exit");
});

Deno.test("/prompt: an image is [image <type> <path>], a document says nothing, parts one per line", async () => {
  // Pinned before content flattening became one function (simplification 9). The document arm is the
  // CURRENT behaviour (a pasted PDF leaves an empty line), recorded rather than endorsed.
  const content = [{ type: "text", text: "look" }, {
    type: "image",
    media_type: "image/png",
    path: "/x/a.png",
    data: "iVBO",
  }, {
    type: "document",
    format: "pdf",
    media_type: "application/pdf",
    path: "/x/p.pdf",
    data: "JVBE",
  }, { type: "text", text: "end" }];
  const session = { rollout: { root: { transcript: [{ role: "user", content }] } } };
  // deno-lint-ignore no-explicit-any
  const r = await dispatch("/prompt", { session, arg: "" } as any);
  assertStringIncludes(r!.page!, "look\n[image image/png /x/a.png]\n\nend");
});

Deno.test("/prompt: an exec's metadata shows as the `[meta]` line the model receives, after the value", async () => {
  const transcript = [{
    role: "tool",
    name: "repl_run",
    content: [{ type: "text", text: '{"a":1}' }],
    meta: { elapsed_ms: 3, procs_free: 2 },
  }];
  const session = { rollout: { root: { transcript } } };
  // deno-lint-ignore no-explicit-any
  const r = await dispatch("/prompt", { session, arg: "" } as any);
  assertStringIncludes(r!.page!, '{"a":1}\n[meta] {"elapsed_ms":3,"procs_free":2}');
});

// ── `/model`: WHICH ENTRY THE NEXT RUN IS BUILT WITH ──────────────────────────────────────────────────
//
// A provider is built ONCE per run (`session.ts`), and the spec it was built from is written into that
// run's `run.json`, so a switch cannot be a live mutation: it is the NEXT run being built with another
// entry, through the one field that already decides it — `~/.loom/config.json`'s `default`, which `main.ts`
// resolves when `--provider` is absent. Each fact below is a way the command would be worthless: LOOKING
// writes nothing; this run's entry and the next run's are marked apart; a name the file does not have is
// refused WITH the list; and a switch is a write of that field plus the one line that says what it costs.
//
// `home` is passed, not set: `deno test --parallel` runs every file in ONE process, so a test that moved
// `HOME` would move it under every other file in the suite (`providers/config.ts`, `configPath`).
const home = await scratchDir("loom-model-");

/** Two entries, with a default that is NOT the one this run is on — the state a `--provider` run is in. */
function twoEntries(defaultName: string): void {
  writeConfig({
    default: defaultName,
    providers: {
      work: { protocol: "openai", model: "gpt-5", baseUrl: "https://api.openai.com/v1" },
      fast: { protocol: "anthropic", model: "claude-haiku-4-5" },
    },
  }, { home });
}

const RUNNING = "work:gpt-5@https://api.openai.com/v1";

/** The row the listing printed for an entry: the number, the name, its spec, its marks. */
function row(page: string, name: string): string {
  return page.split("\n").find((l) => l.includes("  " + name + "  ")) ?? "";
}

Deno.test("model: bare /model is a REPORT, marking this run's entry and the next run's apart", () => {
  twoEntries("fast");
  const file = configPath(home)!;
  const before = Deno.readTextFileSync(file);
  const r = modelReport({ spec: RUNNING, home });
  assert(
    r.page && !r.text,
    "/model with no argument is reference material: it pages, it does not append",
  );
  assertEquals(r.title, "model", "and the pager needs a title to head it with");
  const page = r.page!;
  // THE TWO MARKS ARE TWO ANSWERS. A page showing only one of them would hide exactly the state a run
  // started with `--provider` is always in, and that state is the reason the cost line exists.
  assertStringIncludes(row(page, "work"), "(in use)");
  assertEquals(
    row(page, "work").includes("(default)"),
    false,
    "this run is not on the file's default",
  );
  assertStringIncludes(row(page, "fast"), "(default)");
  assertEquals(row(page, "fast").includes("(in use)"), false);
  assertStringIncludes(page, "this run: " + RUNNING);
  assertStringIncludes(page, "/model <n|name>");
  // LOOKING CHANGES NOTHING — the whole file, byte for byte.
  assertEquals(Deno.readTextFileSync(file), before, "a report never writes");
  assertEquals(readConfig({ home }).default, "fast");
});

Deno.test("model: a name the file does not have is refused BY NAME, with the ones it has", () => {
  twoEntries("fast");
  const r = switchModel({ spec: RUNNING, arg: "wrok", home });
  assertStringIncludes(r.text ?? "", "no provider 'wrok'");
  assertStringIncludes(r.text ?? "", "work, fast");
  assertEquals(r.page, undefined, "a refusal is an event, not a report");
  // NO SILENT FALL BACK TO THE DEFAULT: the next run would otherwise be on a provider nobody asked for,
  // while the file said something else.
  assertEquals(readConfig({ home }).default, "fast", "a refusal writes nothing");

  // A one-off `TYPE:MODEL[@URL]` spec is a run's FLAG; this field is the machine's answer to every future
  // run in every workdir, so the spelling is refused and the reason is given.
  const spec = switchModel({
    spec: RUNNING,
    arg: "openai:gpt-5@https://elsewhere.example/v1",
    home,
  });
  assertStringIncludes(spec.text ?? "", "not a TYPE:MODEL[@URL] spec");
  assertEquals(readConfig({ home }).default, "fast");
});

Deno.test("model: a switch writes the file's `default`, names the model, and says what it costs", () => {
  twoEntries("fast");
  // By the NUMBER the listing printed…
  const r = switchModel({ spec: RUNNING, arg: "1", home });
  assertStringIncludes(r.text ?? "", "next run: " + RUNNING);
  assertStringIncludes(r.text ?? "", "this one stays on " + RUNNING);
  assertStringIncludes(r.text ?? "", "cold prompt cache");
  assertStringIncludes(r.text ?? "", "billed at full price");
  assertEquals(r.page, undefined);

  // THE RECORD, as far as this command is responsible for it: the field `main.ts` resolves on the next
  // start. That the resolved spec then reaches `run.json` is `run_shape_test.ts`'s assertion, and this is
  // the string both halves agree on.
  assertEquals(readConfig({ home }).default, "work");
  const choice = resolveSpec({ config: readConfig({ home }) });
  assert(choice.ok, "the file this wrote is one the run door accepts");
  assertEquals(
    choice.ok ? choice.choice.spec : "",
    RUNNING,
    "the next run is built with this spec",
  );

  // …and by NAME, which is the spelling worth typing once you know it.
  const back = switchModel({ spec: RUNNING, arg: "fast", home });
  assertStringIncludes(back.text ?? "", "next run: fast:claude-haiku-4-5");
  assertEquals(readConfig({ home }).default, "fast");

  // A default that already names the entry is SAID rather than rewritten, and there is no cost to report
  // because nothing will change.
  const again = switchModel({ spec: RUNNING, arg: "fast", home });
  assertStringIncludes(again.text ?? "", "is already the default");
  assertEquals(
    again.text!.includes("cold prompt cache"),
    false,
    "no switch, no cold cache to warn about",
  );
});

Deno.test("model: /model is in the help, because the table IS the help text", () => {
  assertStringIncludes(HELP(), "/model");
  assert(
    COMMANDS.some((c) => c.name === "model"),
    "and the table is where a command exists at all",
  );
});

removeScratchAtEnd();
