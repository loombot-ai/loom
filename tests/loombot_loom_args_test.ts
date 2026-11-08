// LOOMBOT'S OWN COMMAND LINE: seven flags, refusals that teach, and no second half.
//
// Xiaohu, 2026-10-05: `--scope` IS GONE (the scope is the directory you started it in), THE `--`
// SEPARATOR IS GONE (loombot and loom are two launchers), and loombot accepts ONLY --port, --public-host,
// --add-dir, --max-processes, --max-inline-imgs, --max-tokens, --no-repl-sh (plus --help/--version).
//
// WHAT CHANGED, AND WHY THIS FILE CHANGED WITH IT. The separator existed because loombot did not want a
// copy of loom's flag list (Xiaohu, 2026-09-24: "we can implement loombot <loombot-args> -- <loom-args> and
// move --max-context, --add-dir to loom-args?"). Two of the flags that went behind it turned out to be
// SETTINGS - the provider and the window - and found a better home than any command line: the panel, and
// the model ENTRY it writes. The rest were loombot's own GRANTS AND CAPABILITIES all along, so they came
// back, the separator went, and the two launchers are separate again.
//
// SO THE SUBJECT OF THIS FILE IS THE REFUSALS. Every name that is not loombot's is answered with WHERE THAT
// THING WENT rather than "unknown option", because everyone who types one has a working habit behind it
// and "true and useless" is the one answer this repo keeps refusing to give.
//
// Mostly UNIT tests against `parseLoombotArgv`, which is why it returns a message instead of calling
// `Deno.exit`: a parser that kills the process can only be tested by spawning one, and the refusals are
// the interesting part of this change. `--help` and the BANNER are spawned, because they are the real
// binary's own output and nothing else proves argv reached it.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { isAbsolute, join } from "@std/path";
import { agentSessionOptions, parseLoombotArgv } from "../loombot/serve.ts";
import { childEnv, scriptedProvider } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const LOOMBOT = new URL("../loombot/main.ts", import.meta.url).pathname;

/** The parse that must have SUCCEEDED, failing with whatever the parser said instead. */
function ok(argv: string[], cwd?: string) {
  const p = parseLoombotArgv(argv, cwd);
  if (p.kind !== "ok") {
    throw new Error(
      `expected a parse, got ${p.kind}: ${p.kind === "error" ? p.message : "(usage)"}`,
    );
  }
  return p.args;
}

/** The message a REFUSAL carries, failing if the argv was accepted. */
function refused(argv: string[], cwd?: string): string {
  const p = parseLoombotArgv(argv, cwd);
  if (p.kind !== "error") throw new Error(`expected a refusal, got ${p.kind}`);
  return p.message;
}

/** loombot, run to completion. Only for the paths that EXIT: a refusal, or --help. */
async function ran(args: string[], cwd: string) {
  const out = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", LOOMBOT, ...args],
    stdout: "piped",
    stderr: "piped",
    // Its own cwd and HOME: the cwd is the SCOPE, so a child inheriting the runner's would write
    // .loom/loombot/sessions.json into the repository.
    cwd,
    env: childEnv({ HOME: cwd }),
  }).output();
  const dec = new TextDecoder();
  return { code: out.code, err: dec.decode(out.stderr), out: dec.decode(out.stdout) };
}

Deno.test("loombot: the grants and capabilities it takes reach every agent", async () => {
  // **THE FIVE THAT STAYED**, and the reason they did: each one changes what an agent may DO, and none of
  // them is a setting anything else could hold. They are loombot's own flags now (there is nothing to
  // forward them to), and they go through LOOM'S OWN MAPPING - `agentOptions` - so `--add-dir` cannot mean
  // one thing typed at `loom` and another typed at `loombot`.
  const root = await scratchDir("loombot-args-grant-");
  await Deno.mkdir(join(root, "pkg"));
  try {
    const args = ok([
      "--add-dir",
      "pkg",
      "--max-processes",
      "5",
      "--max-inline-imgs",
      "3",
      "--max-tokens",
      "999",
      "--no-repl-sh",
    ], root);
    assertEquals(args.agent.maxProcesses, 5, "the budget an agent tree runs inside");
    assertEquals(args.agent.maxInlineImages, 3, "the limit on images pasted into a turn");
    assertEquals(args.agent.maxTokens, 999, "one turn's cap");
    assertEquals(args.agent.allowSh, false, "a CAPABILITY - dropping this fails open");
    const granted = args.agent.addDirs ?? [];
    assertEquals(granted.length, 1, "a GRANT, and one line went in");
    assert(isAbsolute(granted[0]), `a relative --add-dir must arrive absolute, got ${granted[0]}`);
    assert(granted[0].endsWith("/pkg"), granted[0]);
    assert(Deno.statSync(granted[0]).isDirectory, "and it names the directory that was meant");

    // **THE DEFAULT IS STILL A SHELL.** `--no-repl-sh` is the only way to lose one, and an absent flag
    // must not be read as one: `parseArgs` gives a declared boolean `false` when its flag is absent
    // (measured, @std/cli 1.0.32), so loombot's spec carries `default: { "repl-sh": true }`. Without it
    // every agent a bare `loombot` starts would have no shell - a capability denied by omission.
    assertEquals(
      ok([]).agent.allowSh,
      true,
      "no flag means the default, and the default is a shell",
    );
    assertEquals(
      ok(["--repl-sh"]).agent.allowSh,
      true,
      "and the positive spelling is accepted too",
    );

    // And into the object every session's agent is opened with, because that is all the registry is
    // given. THE PROVIDER IS AN ARGUMENT (resolved per session, `serve.ts` `sessionProvider`), so this
    // passes one: what is under test is that the flags reach the agent at all.
    const opts = agentSessionOptions(args.agent, "scripted:none");
    assertEquals(opts.maxInlineImages, 3);
    assertEquals(opts.allowSh, false);
    assertEquals(
      opts.mode,
      "interactive",
      "loombot still decides the mode: an agent here is a conversation",
    );
    assertEquals(opts.workdir, "", "and leaves the workdir to the scope the process started in");
  } finally {
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

Deno.test("loombot: a flag that is not its own is refused with WHERE THAT THING WENT", () => {
  // **THE WHOLE OF THE FOURTH DECISION.** Each name below was a loombot flag or reached loombot through the
  // separator, so each has a working habit behind it - and the answer a person needs is the place to go,
  // not the news that they typed it at the wrong door.
  //
  // MUTANT: drop the `ELSEWHERE` scan. Each of these becomes `notALoombotFlag`'s generic paragraph, which
  // opens with the SAME words now ("<flag> is not a loombot flag") and carries the same four
  // destinations — so what pins the table is the assertion on the SPECIFIC destination, and that is the
  // reason each case carries one.
  const cases: Array<[string[], string, string]> = [
    [
      ["--scope", "/tmp"],
      "--scope is not a loombot flag",
      "IS the directory you started loombot in",
    ],
    [["--scope=/tmp"], "--scope is not a loombot flag", "WorkingDirectory"],
    [["--provider", "bedrock:x"], "--provider is not a loombot flag", "configured in the panel"],
    [["--provider=bedrock:x"], "--provider is not a loombot flag", "~/.loom/config.json"],
    [["--model", "x"], "--model is not a loombot flag", "chosen in the panel"],
    [
      ["--max-context", "400000"],
      "--max-context is not a loombot flag",
      "belongs to the MODEL ENTRY",
    ],
    [["--max-context=0"], "--max-context is not a loombot flag", "maxContext"],
    [["--host", "0.0.0.0"], "--host is not a loombot flag", "tailscale serve"],
    [["--host=0.0.0.0"], "--host is not a loombot flag", "cloudflared"],
    [["--resume", "other"], "--resume is not a loombot flag", "conversation.jsonl"],
    [["--task-file", "t.md"], "--task-file is not a loombot flag", "conversation you talk to"],
  ];
  for (const [argv, names, where] of cases) {
    const msg = refused(argv);
    assertStringIncludes(msg, names, `the refusal names the flag as it was typed: ${argv[0]}`);
    assertStringIncludes(msg, where, `and says where the thing went: ${argv[0]}`);
  }

  // **AND A NAME THE TABLE DOES NOT HOLD IS NOT "unknown option" EITHER.** A flag that belongs to `loom`
  // (`--library`), a typo (`--max-contxt`), and a flag deleted altogether (`--prod`, environment-only
  // since 2026-10-02) all get the same shape: what was typed, what loombot does take, and the four places
  // everything else lives. That is decision 4's "never say unknown option alone".
  for (
    const argv of [["--library", "/x"], ["--max-contxt", "4"], ["--prod"], ["--no-prod"], ["-p"]]
  ) {
    const msg = refused(argv);
    assertStringIncludes(
      msg,
      argv[0] + " is not a loombot flag",
      "naming what was typed: " + argv[0],
    );
    assertStringIncludes(
      msg,
      "loombot takes: --port, --public-host, --add-dir",
      "and what it does take",
    );
    assertStringIncludes(msg, "the panel at this loombot's own page", "and where the model went");
    assertStringIncludes(msg, "the context window is in the", "and the window");
    assertStringIncludes(
      msg,
      "'loom', which is a different launcher",
      "and where a loom flag goes",
    );
    assertStringIncludes(msg, "Run 'loombot --help' for the list.");
  }
});

Deno.test("loombot: -- is not a separator - loombot and loom are TWO LAUNCHERS", () => {
  // **THE SECOND DECISION.** The old shape was `loombot <loombot-args> -- <loom-args>`, and a person who
  // typed it is not making a typo: they are using a command line that worked yesterday. So the refusal
  // says which shape replaced it, carries the same four destinations, and points at `loom` for what is
  // genuinely loom's.
  for (
    const argv of [
      ["--port", "7777", "--", "--provider", "bedrock:x"],
      ["--", "--add-dir", "/tmp"],
      ["--"],
    ]
  ) {
    const msg = refused(argv);
    assertStringIncludes(msg, "-- is not a separator here");
    assertStringIncludes(msg, "TWO LAUNCHERS");
    assertStringIncludes(msg, "loombot does not start loom");
    assertStringIncludes(msg, "loombot takes: --port, --public-host, --add-dir");
    assertStringIncludes(msg, "the panel at this loombot's own page");
    assertStringIncludes(msg, "start 'loom' yourself", "and where a terminal agent starts");
  }

  // A POSITIONAL IS NOT A TASK HERE: loombot has no task to give an agent. Refused rather than ignored,
  // the same rule as every flag above.
  const task = refused(["fix the tests"]);
  assertStringIncludes(
    task,
    "fix the tests",
    "quoting what was typed, so it is findable in a long command",
  );
  assertStringIncludes(task, "conversation you start and talk to");

  // A SEPARATOR IS NOT A PREFIX EITHER: `--port 7777 --` is the same refusal rather than a parse of
  // whatever came after it, which is the whole point of the check running before `parseArgs`.
  assertStringIncludes(refused(["--port", "7777", "--"]), "-- is not a separator here");
});

Deno.test("loombot --add-dir: a path that is not there is refused, not granted to nothing", async () => {
  // RESOLVED AT LOOMBOT'S PARSE TIME, against loombot's cwd (`loom/main.ts` precedent: a relative path would
  // be read against the harness's cwd and granted against the repl's, and those differ). Through loombot
  // the gap is wider: loombot's cwd is wherever it was started, and every session works there.
  //
  // A TYPO IS THE WORST OF THE THREE OUTCOMES if it is granted anyway: the prompt tells the agent it may
  // read and write a path it cannot open, and whoever typed it believes the grant worked.
  const root = await scratchDir("loombot-args-adddir-");
  await Deno.writeTextFile(join(root, "file.txt"), "not a package");
  try {
    const gone = refused(["--add-dir", "pkgg"], root);
    assertStringIncludes(gone, "pkgg", "the refusal quotes what was typed");
    assertStringIncludes(gone, "resolved to", "and shows what the relative path became");
    assertStringIncludes(gone, "READ AND WRITE", "and says what was being granted");
    // A FILE is not a package either: what this grants is a directory.
    assertStringIncludes(refused(["--add-dir", "file.txt"], root), "is not a directory");
  } finally {
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

Deno.test("loombot: a capability that is not a number is refused in LOOM'S OWN WORDS", () => {
  // THE VALUE REFUSALS ARE `loom/flags.ts` `checkFlagValues` - the function `loom` asks - because loombot
  // builds an object of the shape loom's parser returns and hands it to the same two functions. So
  // `--max-processes lots` cannot be refused one way by one launcher and another way by the other, and
  // "pass a plain non-negative number" is written once.
  //
  // WHY IT MATTERS HERE: `Number()` makes these NaN, and NaN reaches each consumer as a different silent
  // mode (the file's own comment has the measurements), so a typo would be an agent with no budget, no
  // cap, or no limit at all.
  for (const flag of ["--max-processes", "--max-inline-imgs", "--max-tokens"]) {
    const msg = refused([flag, "lots"]);
    assertStringIncludes(msg, "loombot: " + flag, "the refusal is loombot's own voice: " + flag);
    assertStringIncludes(msg, "is not a number of");
    assertStringIncludes(msg, "pass a plain non-negative number");
    // A NEGATIVE, in the `=` spelling: as two words `parseArgs` reads `-5` as an option.
    assertStringIncludes(refused([flag + "=-5"]), "is not a number of", flag + "=-5");
    // AND A MISSING VALUE is not silently the default: `parseArgs` gives the empty string, which is not a
    // number either.
    assertStringIncludes(refused([flag]), "is not a number of", flag + " with no value");
  }
});

Deno.test("loombot: a port that is not a whole number is a usage error, not a crash in Deno.serve", () => {
  // Found in the loombot review (2026-09-25): `--port 1.5` passed `Number.isFinite`, and `Deno.serve` then
  // threw "Invalid port: 1.5", a TypeError `main` does not catch - a stack trace for a typo.
  //
  // MUTANT: `Number.isFinite(port)` back in place of `Number.isInteger(port)`. Fails here.
  for (const bad of ["1.5", "80.25", "1e-3"]) {
    assertStringIncludes(refused(["--port", bad]), "--port wants a port", bad);
  }
  // No value at all arrives as the empty string, which is not a port either.
  assertStringIncludes(refused(["--port"]), "--port wants a port");
  assertEquals(ok(["--port", "7778"]).port, 7778);
  assertEquals(ok([]).port, 7777, "and the default is still 7777");
});

Deno.test("loombot: --help covers the whole command line, and the banner names what was granted", async () => {
  const root = await scratchDir("loombot-banner-");
  await Deno.mkdir(join(root, "pkg"));
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(root, "s.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  // THE MODEL, AND THE WINDOW, BOTH FROM THE FILE (2026-10-05): the entry names the script the adapter
  // reads and the window compaction works against, and the file's `default` names the entry.
  scriptedProvider(home, script, "test", { maxContext: 4242 });
  // `--add-dir` grants READ AND WRITE, and through loombot it grants it in every session, so the RESOLVED
  // path has to be on screen: argv is not, for a loombot started from a shell alias, a plist or a detached
  // shell.
  const pkg = await Deno.realPath(join(root, "pkg"));

  const help = await ran(["--help"], root);
  assertEquals(help.code, 0, help.err);
  for (
    const flag of [
      "--port N",
      "--public-host NAME",
      "--add-dir DIR",
      "--max-processes N",
      "--max-inline-imgs N",
      "--max-tokens N",
      "--no-repl-sh",
      "--version",
      "--help",
    ]
  ) {
    assertStringIncludes(help.out, flag, "the usage lists every flag the parser takes: " + flag);
  }
  // AND IT DOES NOT DOCUMENT WHAT IT REFUSES, nor the shape that is gone.
  for (const gone of ["--provider SPEC", "--scope DIR", "EVERYTHING AFTER -- IS LOOM'S"]) {
    assertEquals(help.out.includes(gone), false, "the usage must not still offer " + gone);
  }
  // THE REASONS ARE NOT IN THE HELP ANY MORE (Xiaohu, 2026-10-05: it was 114 lines and is 19). One
  // line per flag with no argument in it, then ONE pointer at where the why lives: every refusal in
  // `parseLoombotArgv` says where the thing it named WENT, and the prose that used to be printed here is
  // in the docs. A usage text that argues is a usage text nobody reads.
  assertStringIncludes(help.out, "loom-hq/docs/runner.md", "the usage points at the docs instead");
  assertStringIncludes(help.out, "loom-hq/docs/remote-access.md", "both docs, not just one");
  for (const gone of ["WHY THIS LIST", "GRANT OR A CAPABILITY", "THE KEY, AND WHERE IT LIVES"]) {
    assertEquals(help.out.includes(gone), false, "the reasons moved to the docs: " + gone);
  }

  // THE SOURCE HALF OF THE SAME CLAIM: the separator and the scope are not merely undocumented.
  const serve = await Deno.readTextFile(new URL("../loombot/serve.ts", import.meta.url));
  assertEquals(serve.includes("<loom flags for every agent>"), false, "the second half is gone");

  // A REAL loombot, on a port the OS picked and released, because the banner is printed after the bind.
  const probe = Deno.listen({ port: 0 });
  const port = (probe.addr as Deno.NetAddr).port;
  probe.close();
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      LOOMBOT,
      "--port",
      String(port),
      "--add-dir",
      "pkg",
      "--max-processes",
      "6",
      "--no-repl-sh",
    ],
    stdout: "piped",
    stderr: "piped",
    cwd: root,
    env: childEnv({ HOME: home }),
  }).spawn();
  try {
    // Read stderr until the address line rather than sleeping: startup is a compile plus a bind, and a
    // fixed sleep is either flaky under load or slow for everyone.
    const reader = child.stderr.pipeThrough(new TextDecoderStream()).getReader();
    let seen = "";
    const deadline = Date.now() + 60_000;
    while (!seen.includes("Ctrl-C to stop") && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += value;
    }
    await reader.cancel();
    const real = await Deno.realPath(root);
    assertStringIncludes(
      seen,
      `[loombot] workdir ${real}`,
      `the scope, and it came from the cwd: ${seen}`,
    );
    assertStringIncludes(
      seen,
      `--add-dir ${pkg} — READ AND WRITE for every agent, in every session`,
      `the RESOLVED grant, not the relative spelling: ${seen}`,
    );
    assertStringIncludes(
      seen,
      "--max-processes 6 — live subprocesses per agent tree",
      `the budget it was started with: ${seen}`,
    );
    assertStringIncludes(
      seen,
      "--no-repl-sh — every agent has no shell",
      `and the capability that was taken away: ${seen}`,
    );
    assertStringIncludes(
      seen,
      `a new session runs on test:${script}`,
      // The spec is the ENTRY's name and its model - "test:<script>" - which is what the file holds and
      // what the panel writes into `default`.
      `the model, out of the file: ${seen}`,
    );
    assertStringIncludes(
      seen,
      "context window 4242 tokens",
      `and the WINDOW, out of the model entry rather than any flag: ${seen}`,
    );
    assertEquals(
      seen.includes("loom flags for every agent"),
      false,
      "there is no forwarded half to report any more: " + seen,
    );
  } finally {
    child.kill("SIGKILL");
    await child.status;
    await child.stdout.cancel();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

Deno.test("loombot --help: TLS goes IN FRONT of the port, and the warning says what is at stake", async () => {
  // WHY THIS SENTENCE IS IN THE HELP AT ALL (card 28e8). `--help` is reasons-free ON PURPOSE: on
  // 2026-10-05 it went from 114 lines to 19, one line per flag, with each flag's WHY living in its own
  // refusal or in the docs - and the test above pins three headings that must not come back. This is the
  // one exception, because the shape it warns about is not a flag spelled wrongly: it is a loombot on a
  // public interface, which is exactly the configuration a phone reported as
  // `Not Secure - 73.169.158.72:7777`. The rest of the record is `loom-hq/docs/remote-access.md` (the tunnels),
  // which this text already points at by name.
  //
  // WHAT THE WARNING MAY NOT CLAIM (Xiaohu, 2026-10-10: "launcher `--allow-all` does not mean the agent can
  // do anything"). Deno's grant is ONE LAYER - network, files, subprocesses, the environment. ABOVE it sit
  // loom's own tool surface (an agent acts through `read`/`search`/`edit`/`sh`/`workers`), `--add-dir`
  // (which directories a session may touch), the harness's own refusals (`allowSh`, `allowGlobalUpdate`),
  // and the model's own judgement. So "the agent can do anything", "unrestricted" and "no sandbox" are all
  // claims this help must not make: the last is jargon for one layer of the stack. What IS true, and what
  // the sentence says in Xiaohu's words, is that whoever gets past the door drives an agent that has access
  // to your system.
  //
  // AND THIS IS NOT AN ASSERTION ABOUT THE WORDS: the sentence must be there, it must put something of the
  // READER's at stake, and it must not shrink that stake. It does not have to mention `--allow-all` at all -
  // it deliberately does not, so that nobody has to know what Deno's flags are to read the warning - and if
  // it ever mentions the flag again, THAT mention has to name Deno.
  const root = await scratchDir("loombot-help-tls-");
  const help = await ran(["--help"], root);
  assertEquals(help.code, 0, help.err);
  // THE SENTENCE, NOT THE LINE BREAKS: the usage is hand-wrapped, so a phrase that happens to fall across
  // a wrap would fail an assertion that the reader's eye passes over without noticing. A wrapped line is
  // not a claim; the sentence is.
  const said = help.out.replace(/\s+/g, " ");
  assertStringIncludes(
    said,
    "Put TLS IN FRONT of it",
    "a loombot is reached through a TLS terminator, and the help has to say so: " + said,
  );
  assertStringIncludes(
    said,
    "never expose this port to the network",
    "and the port itself is not the door: " + said,
  );
  const at = said.indexOf("Put TLS IN FRONT of it");
  const warning = said.slice(at, said.indexOf(". ", at) + 1);
  // 1. THE STAKE, WHICH IS THE HALF THAT MAKES IT A WARNING. Not Xiaohu's phrase: that the cost lands on
  // the reader (`your`) or names the kind of thing an agent with a Deno grant can reach - and that it is
  // not SHRUNK by a quantifier, which is the shape "access to some files" has.
  assert(
    /\byour\b|\b(system|machine|computer|laptop|desktop|files|data|disk|secrets|keys|account)\b/
      .test(warning),
    "the warning has to say what is at stake: " + warning,
  );
  assertEquals(
    /\b(some|certain|a few|several|part of|a handful of)\b/.test(warning),
    false,
    "and must not shrink the stake: " + warning,
  );
  // 2. AND IT MUST NOT OVERCLAIM THE OTHER WAY: the grant is a layer, not a licence, so the help must not
  // tell a reader that the agent can do anything at all.
  assertEquals(
    /\b(anything|everything|unrestricted|unlimited|full access|can do whatever)\b/i.test(said),
    false,
    "the grant is one layer, and the tool surface, --add-dir and the refusals bound the agent above it: " +
      said,
  );
  // 3. IF A MENTION OF `--allow-all` IS THERE AT ALL, IT NAMES ITS OWNER. There is none today, on purpose;
  // a mention with no Deno in its own sentence reads as a flag of ours, which is what this line used to say.
  // NO MINIMUM COUNT: a sentence that stops naming the flag has not claimed anything false.
  for (const mention of said.matchAll(/--allow-all/g)) {
    const m = mention.index ?? 0;
    const from = said.lastIndexOf(". ", Math.max(0, m - 1)) + 1;
    const to = said.indexOf(". ", m);
    const sentence = said.slice(from, to < 0 ? said.length : to + 1);
    assertStringIncludes(
      sentence,
      "Deno",
      "a mention of --allow-all has to name whose flag it is: " + sentence,
    );
  }
  // 4. AND IT IS NOT SPELLED AS ONE OF OURS: not beside `loombot`, and not as a row of the flag list.
  assertEquals(
    /\bloombot\b[^.]{0,80}--allow-all/.test(said),
    false,
    "the usage must not put --allow-all beside loombot: " + said,
  );
  assertEquals(
    /^\s*--allow-all\b/m.test(help.out),
    false,
    "and must not list it as a flag: " + help.out,
  );
  // 5. THE FACTS THE WARNING RESTS ON, NEITHER OF THEM IN THE WARNING: the word it used to name is not a
  // flag of ours (`loombot` refuses it), and the grant it is about really exists - Deno's, baked into the
  // launchers where they are built, with no runtime switch. That is why a released loombot behind one login
  // is the thing not to expose.
  const refused = parseLoombotArgv(["--allow-all"]);
  assertEquals(refused.kind, "error", "--allow-all is not a loombot flag");
  if (refused.kind === "error") {
    assertStringIncludes(
      refused.message,
      "--allow-all",
      "and the refusal names what was typed: " + refused.message,
    );
  }
  // THE ONE PLACE THE SHIPPED PATH GRANTS IT is the launcher a bundle carries: it runs both programs with
  // `--allow-all`, exactly as the checkout launcher does, so a released loombot behind one login is the thing
  // not to expose. (It was the `deno compile` line in tools/package.ts until the compiled flavour was deleted
  // on 2026-10-22; there is no baked-in grant left anywhere.)
  const launcher = await Deno.readTextFile(new URL("../packaging/loom.sh", import.meta.url));
  assertStringIncludes(
    launcher,
    "run --allow-all",
    "the grant the warning is about, in the one place that gives it",
  );
  // 6. AND THE HELP DOES NOT OFFER THE SHAPE. `--host` is gone and a non-loopback bind is unrepresentable;
  // a usage text that spelled `0.0.0.0` would be the invitation its removal exists to withdraw.
  assertEquals(
    help.out.includes("0.0.0.0"),
    false,
    "the help must not offer a non-loopback bind: " + help.out,
  );
});
Deno.test("loombot: LOOM_PROD in loombot's OWN environment decides the RELEASE, and --prod is a typo", () => {
  // prod mode is ENVIRONMENT-ONLY since 2026-10-02 (Xiaohu), and loombot is exactly where that matters:
  // `agentOptions` runs in LOOMBOT's process, so the variable is resolved ONCE, here, and then travels as a
  // session option (`prod`) - which `serve.ts` reads as the one answer to "is this host a release?": the
  // page half it serves and whether the dev-only close route is registered. Nothing is passed on the
  // command line for it - there is no flag to pass. Since 2026-10-29 it no longer reaches the SYSTEM
  // PROMPT (the field's own note is in `loom/worker/rollout.ts`); the prompt is pinned, build-shape and
  // all, in `tests/rollout_surface_test.ts`.
  //
  // MUTANT: read the flag again (`resolveProd(args.prod, ...)`) - the first assertion has nothing to
  // read, and the second pair are refused instead of being accepted.
  const before = Deno.env.get("LOOM_PROD");
  try {
    Deno.env.set("LOOM_PROD", "1");
    const on = ok([]);
    assertEquals(
      on.agent.prod,
      true,
      "the environment loombot was started with must reach the agent",
    );
    assertEquals(
      agentSessionOptions(on.agent, "scripted:none").prod,
      true,
      "and into the options every session is opened with",
    );
    // The escape hatch for debugging ONE release travels the same way.
    Deno.env.set("LOOM_PROD", "0");
    assertEquals(ok([]).agent.prod, false, "LOOM_PROD=0 must turn it off again, in loombot too");
  } finally {
    if (before === undefined) Deno.env.delete("LOOM_PROD");
    else Deno.env.set("LOOM_PROD", before);
  }
  // And the flag is GONE: refused by `ELSEWHERE`'s generic paragraph, which names it and says that a flag
  // belonging to a terminal agent goes to `loom`.
  for (const flag of ["--prod", "--no-prod"]) {
    const msg = refused([flag]);
    assertStringIncludes(msg, flag + " is not a loombot flag");
    assertStringIncludes(msg, "'loom', which is a different launcher");
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
