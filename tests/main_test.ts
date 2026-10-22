// The CLI's `--help` text, against the values it quotes.
//
// Every default in `USAGE` is interpolated from the constant that supplies it — Bedrock's output cap
// included, from `providers/bedrock_limits.ts`, the import-free file both main.ts and BedrockProvider read.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { moduleGraph } from "./module_graph.ts";
import { childEnv } from "./spawned.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

const root = fromFileUrl(import.meta.resolve("../"));

Deno.test("cli: --help's bedrock default matches BedrockProvider's, and main.ts never loads the provider", async () => {
  const { BedrockProvider } = await import("../loom/providers/bedrock.ts");
  const help = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", root + "loom/main.ts", "--help"],
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const text = new TextDecoder().decode(help.stdout) + new TextDecoder().decode(help.stderr);
  assertStringIncludes(
    text,
    "(bedrock/anthropic; default " + BedrockProvider.DEFAULT_MAX_TOKENS + ")",
    "--help quotes a bedrock max-tokens default that BedrockProvider does not use",
  );
  // One number for both Claude paths: the Messages provider takes its default from the same file.
  const { AnthropicProvider } = await import("../loom/providers/anthropic.ts");
  assertEquals(AnthropicProvider.DEFAULT_MAX_TOKENS, BedrockProvider.DEFAULT_MAX_TOKENS);
  // The reason the number lives in its own file: a static import of bedrock.ts from main.ts would load the
  // AWS SDK into every run. Asserted on the module GRAPH, below, not on main.ts's text.
});

Deno.test("cli: no --provider is BAD USAGE (exit 2), not a default to somebody's API", async () => {
  // A default provider would have to name a concrete model, so a bare `loom` reaches for somebody's
  // API and fails on a key nobody configured — an error reading as credentials rather than as "you have
  // not chosen a model". Caught as usage instead, BEFORE the workdir or the provider is touched.
  // Exit 2 is the distinction: 1 is a run that failed, 2 is a command that was wrong.
  // ITS OWN HOME, and the reason is new: `~/.loom/config.json` can supply a DEFAULT now, so a bare `loom`
  // on a machine that has one never reaches the refusal this test is about. HOME is the only thing that
  // decides it (the flag is absent by construction here), so the test names its own instead of inheriting
  // whatever the person running the suite has configured.
  const home = await Deno.makeTempDir({ prefix: "loom-noprovider-" });
  const run = async (args: string[]) => {
    const cmd = new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", root + "loom/main.ts", ...args],
      stdout: "piped",
      stderr: "piped",
      // Cleared so the check does not pass merely because this machine happens to have one set.
      env: childEnv({ HOME: home, OPENAI_API_KEY: "" }),
    });
    const { code, stderr } = await cmd.output();
    return { code, err: new TextDecoder().decode(stderr) };
  };

  const missing = await run(["do a thing"]);
  assertEquals(missing.code, 2, "a missing --provider must be exit 2 (bad usage)");
  assertStringIncludes(missing.err, "--provider is required");
  // THE TWO SHAPES IT ACCEPTS (2026-10-05), and nothing else: a NAME in the file, or a one-off
  // `type:model[@api-base]`. The message has to show both, or the person reading it learns one of the
  // two things they are allowed to type.
  assertStringIncludes(missing.err, "--provider work", "an entry's NAME");
  assertStringIncludes(missing.err, "openai:MODEL@URL", "and a one-off protocol spec");
  assertStringIncludes(missing.err, "OPENAI_API_KEY", "and the zero-config path");
  // NO PROMPT WITHOUT A TERMINAL. `run` above spawns with a piped stdin, which is the case that matters:
  // a wizard that blocks a CI job is worse than a usage error, so this refuses instead of reading a line
  // nobody will type. Asserted by the ABSENCE of every question the wizard asks.
  for (const question of ["protocol [1-", "model id", "entry name", "which?"]) {
    assertEquals(
      missing.err.includes(question),
      false,
      "loom PROMPTED with no terminal on stdin: " + question,
    );
  }

  // AN UNKNOWN NAME - one with no colon, so an ENTRY - refused with the entries that ARE there (none,
  // here) and the one-off shapes beside them: the reader may have meant either, and a list of one set is
  // half a remedy.
  const neither = await run(["--provider", "wrok", "do a thing"]);
  assertEquals(neither.code, 2);
  assertStringIncludes(neither.err, "is not an entry in");
  assertStringIncludes(neither.err, "Protocols:");
  assertStringIncludes(neither.err, "scripted");

  // AND THE ONE-OFF SPEC STILL WORKS, which is what keeps every hermetic test in this repo on the
  // spelling it already had. `scripted:PATH` is the case the whole suite runs on.
  const oneOff = await run(["--provider", "scripted:/nonexistent/s.json", "go"]);
  assertEquals(oneOff.code, 2, "a one-off spec whose script cannot be read is bad usage");
  assertStringIncludes(oneOff.err, "cannot read it");

  await Deno.remove(home, { recursive: true }).catch(() => {});
});

Deno.test("cli: --task-ttl 0 is BAD USAGE, because it is the one value that removes the clock", async () => {
  // `rollout.ts` guards its TTL with `if (ttl && Number.isFinite(ttl))` and 0 is falsy, so 0 fell
  // through to an unbounded `await root.done`. Measured before this check: a task-mode run with a wedged
  // turn and `--task-ttl 0` was still alive at 20s with no clock at all.
  //
  // It matters because of WHERE it applies. Interactive has no TTL by design — somebody is sitting there
  // — so the flag is the unattended path's only bound, which is what `--help` and `loom-hq/docs/runner.md` both
  // claim in as many words. A value that silently removes it makes that claim false.
  const script = await Deno.makeTempDir({ prefix: "loom-ttl0-" });
  await Deno.writeTextFile(join(script, "s.json"), JSON.stringify([{ final: "done" }]));
  const run = async (args: string[]) => {
    const cmd = new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", root + "loom/main.ts", ...args],
      stdout: "piped",
      stderr: "piped",
      cwd: script,
    });
    const { code, stderr } = await cmd.output();
    return { code, err: new TextDecoder().decode(stderr) };
  };
  // UNCHANGED SPELLING, and that is the point of the one-off spec: `scripted:PATH` is a PROTOCOL with an
  // inline model, so every hermetic test in this repo still runs exactly as it did (2026-10-05).
  const provider = ["--provider", `scripted:${join(script, "s.json")}`];
  try {
    const zero = await run(["go", ...provider, "--task-ttl", "0"]);
    assertEquals(zero.code, 2, "--task-ttl 0 must be exit 2 (bad usage), not a run with no clock");
    // The message has to say what to do instead, or it reports a rule without a remedy.
    assertStringIncludes(zero.err, "--task-ttl 0");
    assertStringIncludes(zero.err, "no limit");

    // THE OTHER HALF, and the mutant-killing one: an ordinary value must still work, and omitting the
    // flag must still work. A check that refused every `--task-ttl` would pass the assertions above.
    const five = await run(["go", ...provider, "--task-ttl", "5"]);
    assertEquals(five.code, 0, `a real --task-ttl must still run: ${five.err.slice(0, 200)}`);
    const none = await run(["go", ...provider]);
    assertEquals(none.code, 0, `omitting --task-ttl must still run: ${none.err.slice(0, 200)}`);
  } finally {
    await Deno.remove(script, { recursive: true }).catch(() => {});
  }
});

Deno.test("cli: --help does not resolve a provider SDK", async () => {
  // The laziness is the point, and a static import would restore it silently: `--help` must not pay for
  // the AWS SDK or the openai client. Checked on the MODULE GRAPH deno builds for main.ts rather than by
  // timing, because a timing assertion on a warm module cache is a flake waiting to happen. The graph is
  // what the loader actually fetches, so it also catches a provider reached through some OTHER file
  // main.ts imports, which the text check this replaced (grep main.ts for the import line) could not.
  const heavy = (s: string) =>
    /\/loom\/providers\/(bedrock|openai)\.ts$/.test(s) || /^npm:\/?(@aws-sdk\/|openai@)/.test(s);
  const main = await moduleGraph(root + "loom/main.ts");
  assertEquals(main.loaded.filter(heavy), [], "loading main.ts statically loads a provider SDK");
  // ...and the providers are still reachable, lazily, from the factory — or the check above passes
  // because nothing can construct a real provider at all.
  const factory = await moduleGraph(root + "loom/providers/factory.ts");
  assertEquals(factory.loaded.filter(heavy), [], "the factory must not load a provider eagerly");
  for (const p of ["bedrock", "openai"]) {
    assert(
      factory.dynamic.some((s) => s.endsWith("/loom/providers/" + p + ".ts")),
      p + " must load lazily, by a dynamic import in the factory",
    );
  }
});

Deno.test("cli: --max-context must be a positive window, because 0 used to mean never compact", async () => {
  // The `--task-ttl 0` case above, one flag over, and with the same shape of consequence. `--max-context 0`
  // was honoured: it set the window to 0, `#maybeCompact` opened with `if (!max) return`, and the run had
  // no compaction at all — so it did not go faster, it grew until the provider refused the request, and a
  // context-length error is not transient so no retry could save the session.
  //
  // Refused rather than clamped, for the reason `--task-ttl 0` is: somebody who types 0 means something.
  // The answer is that it is no longer a thing they can mean (audit item 9 in
  // `tracking:modes-in-loom`), and exit 2 is how loom says a command was wrong rather
  // than that a run failed.
  //
  // THREE bad forms, because they fail differently. 0 is the mode somebody asks for on purpose; `-5`
  // reaches the flag as a value at all only because `--max-context=-5` is one argv word (as a separate
  // word, parseArgs reads `-5` as an unknown option and `main` already refuses that); and `abc` arrives
  // as NaN, the worst of the three, since every threshold comparison against NaN is false — compaction
  // silently off again, by a route no message would have named.
  const script = await Deno.makeTempDir({ prefix: "loom-ctx0-" });
  await Deno.writeTextFile(join(script, "s.json"), JSON.stringify([{ final: "done" }]));
  const run = async (args: string[]) => {
    const cmd = new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", root + "loom/main.ts", ...args],
      stdout: "piped",
      stderr: "piped",
      cwd: script,
    });
    const { code, stderr } = await cmd.output();
    return { code, err: new TextDecoder().decode(stderr) };
  };
  const provider = ["--provider", `scripted:${join(script, "s.json")}`];
  try {
    const zero = await run(["go", ...provider, "--max-context", "0"]);
    assertEquals(
      zero.code,
      2,
      "--max-context 0 must be exit 2 (bad usage), not a run that never compacts",
    );
    // THE MESSAGE'S SHAPE (Xiaohu, 2026-10-05): name the value, name the ACCEPTED form, show an
    // example, stop. It used to carry a sentence about why 0 cannot mean "never compact" - that was
    // history, and history is not a remedy.
    assertStringIncludes(zero.err, "--max-context 0");
    assertStringIncludes(zero.err, "positive number of");
    assertStringIncludes(zero.err, "e.g. --max-context 1000000", "an example of the accepted form");

    const negative = await run(["go", ...provider, "--max-context=-5"]);
    assertEquals(negative.code, 2, "a negative window must be refused too");
    const notANumber = await run(["go", ...provider, "--max-context", "abc"]);
    assertEquals(notANumber.code, 2, "NaN must be refused, not pass through as a window");

    // THE OTHER HALF, and the mutant-killing one: a SMALL window is still legal — it is how the gym and
    // the docs trigger compaction in a second — and omitting the flag must still run on the default. A
    // check that refused every `--max-context` would pass every assertion above.
    const small = await run(["go", ...provider, "--max-context", "20000"]);
    assertEquals(
      small.code,
      0,
      `a small positive window must still run: ${small.err.slice(0, 200)}`,
    );
    const none = await run(["go", ...provider]);
    assertEquals(none.code, 0, `omitting --max-context must still run: ${none.err.slice(0, 200)}`);
  } finally {
    await Deno.remove(script, { recursive: true }).catch(() => {});
  }
});

// THE `--no-global-update` DEFAULT USED TO BE PINNED HERE, and BOTH the default and the flag are gone
// (2026-10-05): isolation is `--library`'s job now, and `tests/global_update_test.ts` is where the
// property those two doors had to agree about is pinned. What the old pin below says in full:
//
// The `--no-global-update` default used to be pinned HERE, on the source text of `main.ts`, asserting
// that an absent flag GRANTS the write — while `tests/library_test.ts` pinned the programmatic default
// as DENY. Two passing tests, opposite defaults, and both the capability and the prompt sentence
// therefore depended on which door a run came through. The CLI's value is the one that survived, but
// it now comes from one constant that both doors read, and the pin is `tests/global_update_test.ts`,
// which runs the same probe through BOTH doors and asserts they agree — behaviourally, where a
// source-text assertion could only ever describe one door, and where the text it asserted is exactly
// what a fix has to change.

Deno.test("cli: --no-repl-net is REJECTED, while --no-repl-sh is still accepted", async () => {
  // The flag was REMOVED on 2026-09-22 (Xiaohu: a feature maintained for benchmarks only; a benchmark
  // that may not reach the network denies it from the container side). This is the removal test, and it
  // has to be a SUBPROCESS: `main.ts` treats an unknown flag as a hard error, so what proves the flag is
  // gone from the parser is a command that used to work and now exits 2. A source-text grep could not —
  // it would pass against a `parseArgs` that still declared the flag and merely ignored it, which is the
  // failure mode `main.ts` calls out by name: `--no-allow-run` was once accepted, ignored, and the run
  // proceeded WITH the capability the operator meant to deny.
  //
  // `--no-repl-sh` in the same shape is the control. Without it this test would pass against a parser
  // that rejected every flag, and the asymmetry is the whole point of the change: shell denial stays
  // because a container cannot deny subprocesses to the agent while letting loom spawn its own, and
  // network denial goes because a container CAN deny the network from outside.
  const help = async (args: string[]) => {
    const cmd = new Deno.Command(Deno.execPath(), {
      // `--help` so no provider is resolved and no run starts: flag parsing is what is under test,
      // and it happens before anything else (the unknown-flag throw comes out of `parseFlags`).
      args: ["run", "-A", root + "loom/main.ts", ...args, "--help"],
      stdout: "piped",
      stderr: "piped",
    });
    const { code, stdout, stderr } = await cmd.output();
    const dec = new TextDecoder();
    return { code, out: dec.decode(stdout), err: dec.decode(stderr) };
  };

  const gone = await help(["--no-repl-net"]);
  assertEquals(gone.code, 2, `--no-repl-net must be bad usage now: ${gone.err}`);
  assertStringIncludes(gone.err, "unknown option --no-repl-net");

  const kept = await help(["--no-repl-sh"]);
  assertEquals(kept.code, 0, `--no-repl-sh must still be accepted: ${kept.err}`);
  // And the help text must not advertise what the parser refuses — the surface told equals the surface
  // held, applied to the CLI. `--no-repl-sh` is in the same output, so this cannot pass by the usage
  // text having gone missing altogether.
  assertStringIncludes(kept.out, "--no-repl-sh");
  assertEquals(
    kept.out.includes("--no-repl-net"),
    false,
    "--help still lists a flag the parser rejects",
  );
});

Deno.test("cli: --doctor is a flag of loom AGAIN, and --doctor-kill is gone for good", async () => {
  // It LEFT loom for a binary of its own on 2026-09-23 (Xiaohu: "do not add them to loom") and came BACK
  // on 2026-10-05 ("我想的是loom-doctor能不能简化合并到loom --doctor?"). This is a SUBPROCESS for the reason the
  // `--no-repl-net` one above is: what proves a flag reached the PARSER is a command a person would type
  // exiting 0, and what proves the kill is gone is that same flag exiting 2.
  const loom = async (args: string[]) => {
    const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
      // `--help` so no provider is resolved and no run starts — and, here, so a flag that was NOT
      // rejected would exit 0 and be caught, rather than going on to want a provider and exit 2 anyway.
      args: ["run", "-A", root + "loom/main.ts", ...args, "--help"],
      stdout: "piped",
      stderr: "piped",
    }).output();
    const dec = new TextDecoder();
    return { code, out: dec.decode(stdout), err: dec.decode(stderr) };
  };

  // THE KILL HALF LEFT LOOM AND IS NOT COMING BACK (2026-10-05: the merge drops everything that acts on a
  // finding). Not an alias, not a second spelling: an unknown option, which is this CLI's standing answer
  // to a name that is gone.
  for (const flag of ["--doctor-kill", "--doctor-kill=2409"]) {
    const gone = await loom([flag]);
    assertEquals(gone.code, 2, flag + " must be bad usage now: " + gone.out);
    assertEquals(gone.out.includes("scanned"), false, flag + " still RAN the doctor");
  }

  // The control, and it is a POSITIVE one now: `--doctor` is accepted, `--help` beside it prints the page
  // that documents it, and the page does not scan — a help text that walked 1000 processes to print itself
  // would be doing the thing it documents.
  const help = await loom(["--doctor"]);
  assertEquals(help.code, 0, "--doctor --help must be accepted: " + help.err);
  assertStringIncludes(help.out, "--doctor");
  assertEquals(help.out.includes("scanned"), false, "--help must not run the report");
  assertStringIncludes(help.out, "--task-file");
  // A .jsonl --task-file is a conversation, and the one thing it cannot check — said where the sample
  // author reads it (trap 2). MUTANT: drop the .jsonl sentence from USAGE; restore a --history line.
  assertStringIncludes(help.out, "FILE ending in .jsonl is a CONVERSATION");
  assertStringIncludes(help.out, "LAST message must be a user message");
  assertStringIncludes(help.out, "NOT checked: that the");
  assertStringIncludes(help.out, "conversation matches the disk");
  assertEquals(help.out.includes("--history"), false, "--help still lists the removed --history");
  // The same control for --max-inline-bytes, deleted beside a prompt that hard-codes "about 8 KB".
  assertEquals(
    help.out.includes("--max-inline-bytes"),
    false,
    "--help still lists --max-inline-bytes",
  );
});

Deno.test("flags: a numeric flag that is not a number is REFUSED, not turned into NaN", async () => {
  // --task-ttl 10m became NaN, and rollout.ts's `if (ttl && Number.isFinite(ttl))` then ran with NO clock —
  // the mode --task-ttl 0 is refused for. A NaN --max-processes gave unlimited repls and no workers.
  const { checkFlagValues, parseFlags } = await import("../loom/flags.ts");
  for (
    const [flag, v] of [["task-ttl", "10m"], ["max-processes", "lots"], ["max-tokens", "32k"], [
      "max-inline-imgs",
      "",
    ]]
  ) {
    const bad = checkFlagValues(parseFlags(["--" + flag + "=" + v]), "loom");
    assert(
      bad?.includes("--" + flag),
      flag + "=" + JSON.stringify(v) + " must be refused, got " + bad,
    );
  }
  for (
    const [flag, v] of [["task-ttl", "5"], ["max-processes", "4"], ["max-tokens", "8192"], [
      "max-inline-imgs",
      "2",
    ]]
  ) {
    assertEquals(
      checkFlagValues(parseFlags(["--" + flag, v]), "loom"),
      undefined,
      flag + " " + v + " is fine",
    );
  }
});

Deno.test("flags: --max-inline-bytes LEFT the CLI — an unknown option, like any other gone flag", async () => {
  // Nobody passed it (0 sites in tests/, loom_harbor/, gym/, eval/, tasks/, tools/), and repl_run's own
  // description hard-codes "about 8 KB survives", so a run started with it was told a false number.
  // `maxInlineBytes` stays as a PROGRAMMATIC option (rollout_e2e_repl_test sets it); only the flag goes.
  const { parseFlags } = await import("../loom/flags.ts");
  for (const argv of [["--max-inline-bytes", "200"], ["--max-inline-bytes=200"]]) {
    let err = "";
    try {
      parseFlags(argv);
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }
    assertStringIncludes(
      err,
      "unknown option --max-inline-bytes",
      argv.join(" ") + " must be refused",
    );
  }
});

Deno.test("flags: --no-cache and --cache LEFT the CLI — the prompt cache is always on (round-2 D3)", async () => {
  // MUTANT, measured failing: "cache" back in flags.ts's boolean + negatable lists — both parse again.
  const { parseFlags } = await import("../loom/flags.ts");
  for (const flag of ["--no-cache", "--cache"]) {
    let err = "";
    try {
      parseFlags([flag]);
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }
    assertStringIncludes(err, "unknown option " + flag, flag + " must be refused");
  }
});

Deno.test("flags: --prod and --no-prod LEFT the CLI — prod mode is the environment now", async () => {
  // Deleted 2026-10-02 (Xiaohu, 2026-10-02, board): `LOOM_PROD=1` turns prod mode
  // on and `LOOM_PROD=0` turns it off — including on a compiled artifact, which is otherwise prod by DEFAULT
  // — so a deployment sets a VARIABLE and there is no flag left to declare, negate or help-list. Same removal
  // shape as `--no-cache` above, plus the SUBPROCESS half: what proves a flag is gone is a command that used
  // to work and now exits 2, and the usage text must not advertise what the parser refuses.
  //
  // MUTANT, measured failing: "prod" back in flags.ts's boolean + negatable lists — both parse again and
  // `--help` lists one.
  const { parseFlags } = await import("../loom/flags.ts");
  for (const flag of ["--prod", "--no-prod"]) {
    let err = "";
    try {
      parseFlags([flag]);
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }
    assertStringIncludes(err, "unknown option " + flag, flag + " must be refused");
  }

  const loom = async (args: string[]) => {
    const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
      // `--help` so no provider is resolved and no run starts: parsing is what is under test, and it happens
      // before anything else (the unknown-flag throw comes out of `parseFlags`).
      args: ["run", "-A", root + "loom/main.ts", ...args, "--help"],
      stdout: "piped",
      stderr: "piped",
    }).output();
    const dec = new TextDecoder();
    return { code, out: dec.decode(stdout), err: dec.decode(stderr) };
  };
  const gone = await loom(["--prod"]);
  assertEquals(gone.code, 2, "--prod must be bad usage now: " + gone.err);
  assertStringIncludes(gone.err, "unknown option --prod");

  // The control, without which a usage text that had gone missing altogether would pass the half above.
  const help = await loom([]);
  assertEquals(help.code, 0, "loom --help must still work: " + help.err);
  assertStringIncludes(help.out, "--no-repl-sh");
  assertEquals(
    help.out.includes("--prod"),
    false,
    "--help still lists a flag the parser rejects",
  );
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
