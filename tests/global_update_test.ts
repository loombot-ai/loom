// ISOLATION AT BOTH DOORS: a run that must not see the machine's own library.
//
// WHAT THIS FILE USED TO PIN: `allowGlobalUpdate` and `--no-global-update`, and the reason it existed was
// that the two doors defaulted OPPOSITE ways — `main.ts` read the absent flag as GRANTED while
// `rollout.ts` read the absent option as DENIED — so whether an agent could write `~/.loom/library`
// depended on which entry point started it, and the prompt's sentence ("Read-only in this run") followed
// the door too. Both of those switches RETIRED on 2026-10-05 (Xiaohu: "我觉得不需要做隔离").
//
// THE PROPERTY IS UNCHANGED, and it is the one that matters to a measurement: a run must not read or
// write the operator's `~/.loom/library`, because one trial's entry would be read by the next and the
// library under evaluation would stop being the one that was passed in.
//
// THE MECHANISM IS `--library` NOW, and it is STRONGER than the switch was: a named user library
// REPLACES the personal one instead of being read beside it, so the machine's library is not in the
// prompt, not in the repl's `loom.libraries`, and not in the read or write grant. There is no denial to
// forget to pass, which is why the flag had nothing left to do.
//
// BOTH DOORS AGAIN, because the agreement is the point: the CLI as a subprocess (`--library`) and
// `new Rollout({...})` in process (`libraryDir`). The same probe, the same assertions, read from the
// same run — the prompt sentence and the OS write grant come out of one run, so a capability the prompt
// describes but the agent does not hold fails HERE rather than costing an agent a turn.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { walk } from "@std/fs";
import { join } from "@std/path";
import { agentSaw, flat, js, run, textOf } from "./rollout_fixtures.ts";
import { childEnv } from "./spawned.ts";
import { spawnAcp } from "../loom/acp/client.ts";
import { readRunText } from "../loom/run_gzip.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The one entry both doors try to keep — outside the workdir, which is the whole point of the gate. */
const entry = (home: string) => join(home, ".loom", "library", "probe", "README.md");

/**
 * The agent's own code, which reports what the OS actually allowed.
 *
 * A grant is only real if a write lands, so this probes rather than inspecting a flag: the repl is a
 * separate process with its own `--allow-write` list, and that list is the capability.
 */
function probe(home: string): string {
  return [
    "const file = " + JSON.stringify(entry(home)) + ";",
    "try {",
    "  await Deno.mkdir(file.replace('/README.md', ''), { recursive: true });",
    "  await Deno.writeTextFile(file, 'probe');",
    "  return 'WROTE';",
    "} catch (e) { return 'DENIED ' + e.constructor.name; }",
  ].join("\n");
}

/** What every door reports: the prompt it built, what the agent saw, and whether the write landed. */
interface Door {
  system: string;
  saw: string;
  wrote: boolean;
}

const wrote = (home: string) => Deno.stat(entry(home)).then(() => true, () => false);

/** Door 1 — programmatic: every gym trial, every Harbor run, every test. */
async function viaRollout(home: string, library?: string): Promise<Door> {
  // The run is HANDED the home (`rollout.home`); the process's HOME is never moved
  // (tests/env_isolation_test.ts). `libraryDir` is the in-process spelling of `--library`.
  const { result } = await run([js(probe(home)), { final: "done" }], {
    rollout: { home, ...(library ? { libraryDir: library } : {}) },
  });
  return {
    system: textOf(result.transcript, "system"),
    saw: agentSaw(result.transcript),
    wrote: await wrote(home),
  };
}

/**
 * Door 2 — the CLI, as a real subprocess: `loom acp`, one session, one prompt (task mode until 2026-12-20).
 *
 * Spawned rather than calling `sessionOptions` directly, because the flag table, the mapping and the
 * `Rollout` default are three separate places this could break and only the whole path exercises all
 * three. The system prompt comes back from the run's `prompt/system-<sha8>.md` — the trace files no
 * longer carry it, which is the whole point of hashing it up to the run level.
 *
 * THE PROVIDER IS A ONE-OFF `scripted:PATH` in `LOOM_ACP_PROVIDER`. It was a config ENTRY written into this
 * run's home (`scriptedProvider`) under task mode; `loom acp` re-resolves an entry's spec at the first prompt
 * and refuses it ("\"test\" is not a PROTOCOL", measured 2026-12-20), and the subject here is the library, not
 * provider resolution.
 */
async function viaCli(home: string, flags: string[]): Promise<Door> {
  const workdir = await scratchDir("loom-cli-iso-");
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([js(probe(home)), { final: "done" }]));
  const acp = spawnAcp({
    cwd: workdir,
    args: flags,
    // HOME is what `globalDir()` reads, so the whole run — CLI, worker and repl — points at a
    // throwaway tree and nothing here can reach the real `~/.loom/library`.
    env: childEnv({ HOME: home, LOOM_ACP_PROVIDER: "scripted:" + script }),
  });
  try {
    const sid = await acp.open();
    const done = await acp.prompt(sid, "go");
    assertEquals(
      (done.result as { stopReason?: string } | undefined)?.stopReason,
      "end_turn",
      JSON.stringify(done),
    );
  } finally {
    // The session closes at end of input, and that is when its trace is stored for good.
    const status = await acp.close();
    assertEquals(status.code, 0, "the CLI run must succeed: " + acp.err());
  }
  let trace = "", prompt = "";
  for await (const e of walk(join(workdir, ".loom"), { includeDirs: false })) {
    // Either stored form: the run keeps its root trace gzipped once it ends (`loom/run_gzip.ts`).
    if (e.name === "trace.jsonl" || e.name === "trace.jsonl.gz") trace = e.path;
    if (e.name.startsWith("system-") && e.name.endsWith(".md")) prompt = e.path;
  }
  assert(trace, "the CLI run must leave a root trace to read the prompt from");
  assert(prompt, "the CLI run must leave prompt/system-<sha8>.md, which holds the prompt");
  const transcript = (await readRunText(trace)).trim().split("\n").map((l) => JSON.parse(l));
  return {
    system: await Deno.readTextFile(prompt),
    saw: agentSaw(transcript),
    wrote: await wrote(home),
  };
}

/** ISOLATED, both halves: the machine's library is neither named in the prompt nor writable. */
function assertIsolated(door: string, home: string, d: Door) {
  assert(
    !flat(d.system).includes(join(home, ".loom", "library")),
    door + ": the operator's library must not be named in the prompt: " + flat(d.system),
  );
  assertStringIncludes(d.saw, "DENIED", door + ": the write must be REFUSED, not merely skipped");
  assertEquals(d.wrote, false, door + ": nothing may reach the operator's library");
}

/** THE DEFAULT, both halves. The other direction, or an always-deny bug passes the test above. */
function assertDefault(door: string, home: string, d: Door) {
  assertStringIncludes(
    flat(d.system),
    join(home, ".loom", "library"),
    door + ": the default user library must be named, or the agent cannot find it",
  );
  assertStringIncludes(d.saw, "WROTE", door + ": the write must land in the default library");
  assertEquals(d.wrote, true, door + ": and the entry must exist");
}

/** Every door in this file runs against a throwaway home: the CLI's as its child's HOME, the in-process
 * door's as the Rollout's `home` option — never by moving this process's HOME, which a --parallel lane
 * shares with every sibling file. */
async function withHome(fn: (home: string) => Promise<void>): Promise<void> {
  const home = await scratchDir("loom-home-");
  try {
    await fn(home);
  } catch (e) {
    // The home is kept on a failure, because a refused write and a missing one look identical from the
    // outside and the tree is the evidence.
    console.error("kept for inspection: " + home);
    throw e;
  }
  await Deno.remove(home, { recursive: true }).catch(() => {});
}

Deno.test("isolation: a run pointed at its OWN library cannot read or write the operator's", async () => {
  await withHome(async (home) => {
    const own = await scratchDir("loom-own-library-");
    try {
      assertIsolated("CLI, --library", home, await viaCli(home, ["--library", own]));
      assertIsolated("Rollout, libraryDir", home, await viaRollout(home, own));
    } finally {
      await Deno.remove(own, { recursive: true }).catch(() => {});
    }
  });
});

Deno.test("isolation: the DEFAULT user library is the personal one, and it is writable at both doors", async () => {
  // The half that must NOT have been lost with the switch: an ordinary run still keeps what it works out,
  // in `~/.loom/library`, and the prompt still names it. A denial that always denies is not a capability,
  // and `ensureUserLibrary` creating the directory must not change what the agent may do with it.
  await withHome(async (home) => {
    assertDefault("CLI, no flag", home, await viaCli(home, []));
  });
  await withHome(async (home) => {
    assertDefault("Rollout, option omitted", home, await viaRollout(home));
  });
});

Deno.test("isolation: `--library` names THE user library - one root, not a third one beside it", async () => {
  // The semantic change of 2026-10-05, pinned where a person would notice it: the prompt names the NAMED
  // library and NOT the personal default, and the named one is described as this run's rather than as
  // every workdir's. One user library at a time is the whole of the isolation.
  await withHome(async (home) => {
    const own = await scratchDir("loom-own-library-");
    try {
      const d = await viaRollout(home, own);
      const system = flat(d.system);
      assertStringIncludes(system, join(own, "README.md"), "the named library is the one named");
      assertStringIncludes(
        system,
        "read and written for this run's work",
        "and described as this run's, not as every workdir's",
      );
      assert(
        !system.includes("read in EVERY workdir"),
        "the personal default is not read as well: " + system,
      );
    } finally {
      await Deno.remove(own, { recursive: true }).catch(() => {});
    }
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
