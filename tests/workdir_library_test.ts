// A sub-agent's workdir library is the one its PARENT tells it — through a real repl, granted as well
// as named. Xiaohu, 2026-09-27, replacing the upward walk of 0368118: a human run's loom folder is
// <cwd>/.loom, always; a sub-agent's is startWorker.agent(name, dir, task, { loomDir }), defaulting to
// its parent's, handed down like the log folder. This file pins that the repl can then READ and WRITE
// <loomDir>/library (the failure mode is NotCapable, which no mock can show) and nothing beside it, and
// that a human run does NOT reach up to a library above its workdir.
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { join } from "@std/path";
import { DEFAULT_MAX_CONTEXT, resolveLoomDir } from "../loom/worker/rollout.ts";
import { js, run, textOf } from "./rollout_fixtures.ts";
import { LOOM_FACTS } from "../loom/repl/verbspecs.ts";
import { removeScratchAtEnd, scratchDir, scratchDirSync } from "./fixtures/scratch.ts";

const exists = (p: string) => Deno.stat(p).then(() => true, () => false);

/**
 * The probe an agent runs: read an entry in LIB, write one there, and try a write BESIDE it (a file in
 * the same loom folder, outside its library). Both are JS EXPRESSIONS evaluated in the repl, because a
 * sub-agent's paths are only known at run time.
 */
function probe(lib: string, beside: string): string {
  return [
    "const root = " + lib + ";",
    "const beside = " + beside + ";",
    "const out = [];",
    "try { out.push('READ ' + (await read(root + '/proj-entry/README.md')).includes('PROJECT BODY')); }",
    // read() throws NotFound for an absent entry where readLib (removed) answered with text: both mean "not here".
    "catch (e) { out.push('READ ' + (e.name === 'NotFound' ? false : e.name)); }",
    "try { await Deno.mkdir(root + '/learned', { recursive: true });",
    "  await Deno.writeTextFile(root + '/learned/README.md', 'x'); out.push('WROTE'); }",
    "catch (e) { out.push('WRITE ' + e.name); }",
    "try { await Deno.writeTextFile(beside, 'x'); out.push('BESIDE WROTE'); }",
    "catch (e) { out.push('BESIDE ' + e.name); }",
    "return 'PROBE:' + out.join('|');",
  ].join("\n");
}

const BODY = "---\nname: proj-entry\ndescription: d\n---\nPROJECT BODY\n";
const OK = "PROBE:READ true|WROTE|BESIDE NotCapable";

/** The probe's RESULT in a transcript, not the echoed code (which contains 'PROBE:' then a quote). */
function probed(transcript: unknown): string | undefined {
  return JSON.stringify(transcript).match(/PROBE:[A-Za-z |]+/g)?.find((m) => m.includes("READ"));
}

// deno-lint-ignore no-explicit-any
function transcriptOf(rollout: any, name: string): any[] {
  // deno-lint-ignore no-explicit-any
  const w = [...rollout.workers.values()].find((w: any) => w.name === name);
  assert(w, "no worker named " + name);
  return w.transcript ?? [];
}

/** The relative path a workdir root is named by WHEN a caller names one — and it is not named at
 * all by default any more (2026-10-01), so the tests below assert its ABSENCE as often as its presence. */
const workdirRoot = ".loom/library";
/** The line the prompt gives the UNNAMED user library (libraryContext): the RUN has ONE, read in
 * every workdir and WRITABLE - "read only in THIS workdir" was the per-workdir root, retired with
 * it on 2026-10-05. */
const userLibLine = (lib: string) =>
  "- \u0060" + join(lib, "README.md") + "\u0060 — read in EVERY workdir";
/** The user library of a run whose HOME the test handed it, as userLibrary() resolves it. */
const homeLib = (home: string) => join(home, ".loom", "library");

/**
 * A temp home, HANDED to each run (`home`) rather than set as the process's HOME: `--parallel` runs every
 * file in one process, so a HOME moved here was the HOME a sibling file's prompt was built from.
 */
async function withHome<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const home = await scratchDir("loom-wl-home-");
  try {
    return await fn(home);
  } finally {
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}

Deno.test("a HUMAN run has NO workdir library — never its own, and never a project's above it", async () => {
  // The walk's case, inverted, and since 2026-10-01 the DEFAULT as well: a root started inside a worktree
  // of a project that HAS a `.loom/library`. Neither that library nor its own `<cwd>/.loom/library` is
  // named or granted any more — the library is `~/.loom/library`, which every workdir reads. The probe
  // still writes to `./.loom/library`, which the WORKDIR grant covers whatever the section says; what
  // must fail is the write BESIDE it, into the library above.
  const { Rollout } = await import("../loom/worker/rollout.ts");
  const { ScriptedProvider } = await import("../loom/providers/scripted.ts");
  await withHome(async (home) => {
    const proj = await scratchDir("loom-wl-proj-");
    const projLib = join(proj, ".loom", "library");
    await Deno.mkdir(join(projLib, "proj-entry"), { recursive: true });
    await Deno.writeTextFile(join(projLib, "proj-entry", "README.md"), BODY);
    const wt = join(proj, ".loom", "worktrees", "wt");
    // No library of its OWN yet — the case where a walk would have found the project's instead.
    await Deno.mkdir(wt, { recursive: true });
    const r = new Rollout({
      maxContext: DEFAULT_MAX_CONTEXT,
      home,
      workdir: wt,
      provider: new ScriptedProvider(
        [js(probe("'.loom/library'", JSON.stringify(join(projLib, "stray.txt")))), {
          final: "done",
        }] as never,
      ) as never,
      task: "probe",
      rolloutTtlSec: 60,
    });
    try {
      const result = await r.run();
      assertEquals(
        probed(result.transcript),
        "PROBE:READ false|WROTE|BESIDE NotCapable",
        "nothing was planted where it reads, and the project's library above it is not granted",
      );
      const system = textOf(result.transcript, "system");
      const named = rootsNamed(system);
      assert(
        !named.includes(workdirRoot),
        "no workdir root is named: " + named.join(", "),
      );
      assert(!system.includes(projLib), "and the project's library is not named");
      assertStringIncludes(
        system,
        join(home, ".loom", "library"),
        "the personal root is what its prompt names as the library",
      );
      assert(
        await exists(join(wt, ".loom", "library", "learned", "README.md")),
        "its own workdir is still writable — the grant is the workdir, not the library section",
      );
      assertEquals(await exists(join(projLib, "learned")), false, "and not in the project's");
    } finally {
      await r.close();
    }
  });
});

Deno.test("a SUB-AGENT in a worktree runs on the RUN user library — the same one as its parent", async () => {
  await withHome(async (home) => {
    // The entry it must reach lives in the USER library — outside the workdir, a property of the RUN.
    const lib = homeLib(home);
    await Deno.mkdir(join(lib, "proj-entry"), { recursive: true });
    await Deno.writeTextFile(join(lib, "proj-entry", "README.md"), BODY);
    const { result, rollout, workdir } = await run([
      js("await startWorker.agent('wt', '.loom/worktrees/wt', 'KID: probe'); return 'spawned';"),
      { tool: "wait", args: { seconds: 20 } },
      { final: "done" },
    ], {
      procBudget: 8,
      rollout: { home },
      rolloutTtlSec: 60,
      files: {
        ".loom/worktrees/wt/README": "a worktree-shaped directory",
      },
      routes: {
        "KID: probe": [
          js(probe(JSON.stringify(lib), JSON.stringify(join(home, ".loom", "stray.txt")))),
          { final: "kid done" },
        ],
      },
    });
    const kt = transcriptOf(rollout, "wt");
    assertEquals(
      probed(kt),
      OK,
      "the RUN user library is readable and writable from the worktree, and nothing beside it",
    );
    assertStringIncludes(
      textOf(kt, "system"),
      userLibLine(lib),
      "the child is told the run's user library — not a loom folder of its own",
    );
    const named = rootsNamed(textOf(kt, "system"));
    assertEquals(named.length, 2, "the system tree and the run's one: " + named.join(", "));
    assertEquals(
      named,
      rootsNamed(textOf(result.transcript, "system")),
      "and the child names the same roots as its parent: ONE library for the whole run",
    );
    assert(
      await exists(join(lib, "learned", "README.md")),
      "what it worked out landed in the user library",
    );
    assertEquals(
      await exists(join(workdir, ".loom", "library")),
      false,
      "and the workdir has no library at all — the write went to the run's, not a per-workdir one",
    );
  });
});

Deno.test("a SUB-AGENT given an explicit loomDir names NO library — the RUN user library is still the one", async () => {
  await withHome(async (home) => {
    // One user library, and a loomDir does not move it: the entry is planted, then looked for in BOTH
    // places — the run's library (read and written) and the loomDir's tree (under no root at all).
    const lib = homeLib(home);
    await Deno.mkdir(join(lib, "proj-entry"), { recursive: true });
    await Deno.writeTextFile(join(lib, "proj-entry", "README.md"), BODY);
    const { result, rollout, workdir } = await run([
      js(
        "await startWorker.agent('b', 'projB', 'KID: probe', { loomDir: Deno.cwd() + '/projA/.loom' });" +
          " return 'spawned';",
      ),
      { tool: "wait", args: { seconds: 20 } },
      { final: "done" },
    ], {
      procBudget: 8,
      rollout: { home },
      rolloutTtlSec: 60,
      files: {
        "projA/.loom/library/proj-entry/README.md": BODY,
        "projB/README": "another tree",
      },
      routes: {
        "KID: probe": [
          js(probe(JSON.stringify(lib), JSON.stringify(join(home, ".loom", "stray.txt")))),
          { final: "kid done" },
        ],
      },
    });
    const kt = transcriptOf(rollout, "b");
    assertEquals(
      probed(kt),
      OK,
      "the RUN user library is readable and writable; the loomDir's tree is not the library",
    );
    const system = textOf(kt, "system");
    assertStringIncludes(system, userLibLine(lib), "the child is told the run's user library");
    const named = rootsNamed(system);
    assertEquals(
      named,
      rootsNamed(textOf(result.transcript, "system")),
      "the same roots as the root's, whatever loomDir it was handed",
    );
    assert(
      !named.some((r) => r.startsWith(join(workdir, "projA"))),
      "and the loomDir's tree is not a root: " + named.join(", "),
    );
    assert(
      await exists(join(lib, "learned", "README.md")),
      "the write landed in the run's user library",
    );
    assertEquals(
      await exists(join(workdir, "projA", ".loom", "library", "learned")),
      false,
      "and nothing landed in the loomDir's tree, which this run does not read",
    );
  });
});

Deno.test("a GRANDCHILD runs on the SAME user library — no loomDir's tree, and none of its own", async () => {
  // The child is given projA's loom folder explicitly and the grandchild is given nothing; under the
  // one-library model NEITHER names a library, so two levels down the agent is told the same roots the
  // root is — and `sub`, its own directory, has no library of its own.
  await withHome(async (home) => {
    const lib = homeLib(home);
    await Deno.mkdir(join(lib, "proj-entry"), { recursive: true });
    await Deno.writeTextFile(join(lib, "proj-entry", "README.md"), BODY);
    const { result, rollout } = await run([
      js(
        "await startWorker.agent('kid', 'projB', 'KID: delegate', " +
          "{ procBudget: 4, loomDir: Deno.cwd() + '/projA/.loom' }); return 1;",
      ),
      { tool: "wait", args: { seconds: 40 } },
      { final: "done" },
    ], {
      procBudget: 10,
      rollout: { home },
      rolloutTtlSec: 60,
      files: {
        "projA/.loom/library/proj-entry/README.md": BODY,
        "projB/sub/README": "the grandchild's directory",
      },
      routes: {
        "KID: delegate": [
          js("await startWorker.agent('gkid', 'sub', 'GKID: probe'); return 'spawned';"),
          { tool: "wait", args: { seconds: 30 } },
          { final: "kid done" },
        ],
        "GKID: probe": [
          js(probe(JSON.stringify(lib), JSON.stringify(join(home, ".loom", "stray.txt")))),
          { final: "gkid done" },
        ],
      },
    });
    const gt = transcriptOf(rollout, "gkid");
    assertEquals(
      probed(gt),
      OK,
      "two levels down, the RUN user library — readable and writable, and nothing beside it",
    );
    assertStringIncludes(textOf(gt, "system"), userLibLine(lib));
    assertEquals(
      rootsNamed(textOf(gt, "system")),
      rootsNamed(textOf(result.transcript, "system")),
      "the grandchild names the same roots as the root: one library for the whole run",
    );
  });
});

Deno.test("a relative loomDir is REFUSED through the verb, and nothing is spawned", async () => {
  await withHome(async (home) => {
    const { result, rollout } = await run([
      js(
        "try { await startWorker.agent('x', '.', 'KID: never', { loomDir: '.loom' }); return 'SPAWNED'; }" +
          " catch (e) { return 'REFUSED ' + e.message; }",
      ),
      js("return 'HELP:' + help(startWorker.agent);"),
      { final: "done" },
    ], {
      procBudget: 4,
      rollout: { home },
      rolloutTtlSec: 60,
      routes: { "KID: never": [{ final: "no" }] },
    });
    const t = JSON.stringify(result.transcript);
    assertStringIncludes(t, "REFUSED");
    assertStringIncludes(t, "is relative, which is ambiguous");
    // Documented where the options are: help(startWorker.agent) names it, and states the default.
    assertStringIncludes(t, "loomDir");
    assertStringIncludes(t, "Default: YOUR loom folder");
    // deno-lint-ignore no-explicit-any
    assert(![...rollout.workers.values()].some((w: any) => w.name === "x"), "no worker named x");
  });
});

Deno.test("resolveLoomDir: default is the parent's; absolute and contained, or refused", () => {
  const parent = "/w/proj/.loom";
  const granted = ["/w/proj", "/extra"];
  assertEquals(resolveLoomDir(undefined, parent, granted), parent, "omitted: the parent's own");
  assertEquals(resolveLoomDir("/w/proj/other/.loom", parent, granted), "/w/proj/other/.loom");
  assertEquals(
    resolveLoomDir("/extra/x/.loom/", parent, granted),
    "/extra/x/.loom",
    "an --add-dir",
  );
  assertEquals(
    resolveLoomDir("/w/proj/.loom/sub", parent, []),
    "/w/proj/.loom/sub",
    "inside the parent's own",
  );
  // Either spelling of a granted root: a repl's Deno.cwd() is the REAL path (macOS /private/var).
  const tmp = scratchDirSync("workdir-library-test-sync-");
  const real = Deno.realPathSync(tmp);
  assertEquals(resolveLoomDir(join(real, ".loom"), "/nowhere", [tmp]), join(real, ".loom"));
  assertThrows(
    () => resolveLoomDir(".loom", parent, granted),
    Error,
    "is relative, which is ambiguous",
  );
  assertThrows(() => resolveLoomDir("../x/.loom", parent, granted), Error, "is relative");
  assertThrows(() => resolveLoomDir("", parent, granted), Error, "must be an absolute path string");
  assertThrows(() => resolveLoomDir(5, parent, granted), Error, "must be an absolute path string");
  assertThrows(() => resolveLoomDir("/etc", parent, granted), Error, "is outside my workdir");
  assertThrows(
    () => resolveLoomDir("/w/projX/.loom", parent, granted),
    Error,
    "outside",
    "a prefix is not containment",
  );
});

Deno.test("a sub-agent's COMPACTOR is given the same loom folder, so the fork's prompt and grant match it", async () => {
  // The fork must be sent the parent's exact system prompt (the provider cache anchors on it). Since
  // 2026-10-05 the library section is a property of the RUN rather than of a (workdir, loom folder), so
  // every worker in the tree is told the SAME user library — checked on what the spawner hands the fork.
  const { Rollout } = await import("../loom/worker/rollout.ts");
  const { ScriptedProvider } = await import("../loom/providers/scripted.ts");
  await withHome(async (home) => {
    const workdir = await scratchDir("loom-wl-fork-");
    await Deno.mkdir(join(workdir, "projB"), { recursive: true });
    const loomDir = join(workdir, "projA", ".loom");
    const r = new Rollout({
      maxContext: DEFAULT_MAX_CONTEXT,
      home,
      workdir,
      provider: new ScriptedProvider(
        Array.from({ length: 8 }, () => ({ final: "ok" })) as never,
      ) as never,
      task: "idle",
      mode: "interactive",
      rolloutTtlSec: 60,
    });
    try {
      const root = r.start();
      const kid = await r.spawn({ name: "kid", dir: "projB", task: "t", opts: { loomDir } }, root);
      // deno-lint-ignore no-explicit-any
      const init = (kid as any).init;
      const fork = await init.compactor({
        name: "compact-kid",
        resume: [],
        task: "summarise",
        ttlSec: 5,
        onHandoff: () => {},
      });
      assertStringIncludes(
        init.context,
        userLibLine(join(home, ".loom", "library")),
        "the child is told the RUN user library — a loomDir names no library any more",
      );
      assert(
        !init.context.includes(join(loomDir, "library")),
        "and nothing named after the folder it was handed",
      );
      // THE SECTION AND THE GRANT BELONG TO THE RUN, so WHO ASKS cannot change what they name. The ROOT
      // is a different workdir AND a different loom folder (its own `.loom`, not the projA one this child
      // was handed), and the two must come out identical. A library derived from the (workdir, loom folder)
      // — the model retired on 2026-10-05 — is what makes them differ. MUTANTS, measured failing here:
      // the child's section built from its own loom folder (the assertStringIncludes above), a per-child
      // section that names nothing there (the equality), and a per-child writable root (the grant one).
      //
      // ONE STRING PER RUN is why an equality between a fork's context and its parent's cannot fail: they
      // share it by construction. What a fork can still get wrong is its PLACE, and that is pinned by the one
      // assertion below that a wrong folder moves: `fork.loomDir`.
      // deno-lint-ignore no-explicit-any
      const rinit = (root as any).init;
      assertEquals(
        init.context,
        rinit.context,
        "the child's library section is the ROOT's: the folder it was handed changes nothing",
      );
      assertEquals(init.writeAlso, rinit.writeAlso, "and so are the roots it may write");
      assertEquals(
        fork.loomDir,
        kid.loomDir,
        "the fork is built with the CHILD's loom folder, not the root's",
      );
    } finally {
      await r.close();
    }
  });
});

/** The `- \u0060<root>/README.md\u0060 — ...` lines of a system prompt's library section: the roots it NAMES. */
function rootsNamed(system: string): string[] {
  const section = system.slice(system.indexOf("## Your library"));
  return [...section.matchAll(/^- \u0060(.+)\/README\.md\u0060 — /gm)].map((m) => m[1]);
}
// deno-lint-ignore no-explicit-any
function libProbe(transcript: any): any {
  // The RESULT, not the echoed code (whose marker is followed by a quote, not a brace).
  const m = [...JSON.stringify(transcript).matchAll(/LIB<(.*?)>LIB/g)].map((x) => x[1])
    .find((x) => x.startsWith("{"));
  return m ? JSON.parse(JSON.parse('"' + m + '"')) : undefined;
}

/**
 * `loom` in a real repl: `loom.libraries` is this agent's library roots — EXACTLY the roots its own prompt names —
 * for the root and for a sub-agent in a worktree alike — the system tree and the RUN user library, and
 * no workdir root (2026-10-01); a child is told the SAME two, because the library is a property of the
 * RUN (2026-10-05) and no longer of the loom folder it was handed;
 * `loom.workdir` is each one's OWN workdir, absolute. `loom.tmpdir` (2026-10-02) is the scratch directory
 * the harness handed this run as `tmpDir:` — absolute, existing, writable, outside the workdir, what
 * `read()` reads a file back from, and the same directory the child is handed as `TMPDIR`.
 * (A session names `<runDir>/tmp`; this fixture's bare Rollout is handed one the TEST makes, so what is
 * pinned here is the VALUE and never the layout.)
 * `loom.processes` is the LIVE fact: a GETTER, so a `sleep` this probe spawns and does NOT keep the pid of
 * is found by what it runs, the scanning `ps` is not listed as its own child, and two reads agree. Nothing
 * about `loom` can change: the object and the array are frozen, the global is non-writable and
 * non-configurable, and a getter is no more assignable than a field. `LIBRARY`, which it replaced, is gone.
 * MUTANTS, measured failing here: the child's init not forwarding `library` (roots empty); the hello not
 * carrying `workdir` (falls back to the resolved cwd — see the report); `Object.freeze(facts)` dropped (setField
 * held); the global `writable: true` (assign CHANGED); a `LIBRARY` binding restored; `processes` a plain
 * FIELD rather than a getter (the sleeper is simply absent — `seen` false); the scanning `ps` left in its own
 * answer (`noSelf` false: it is a child of its own read, and its pid differs on the next one — `sameTwice`).
 * NOT caught here, and said so
 * because it looks caught: a hello with no `tmpdir`, whose fallback is the child's own `TMPDIR` — the harness
 * points that at the SAME directory, so this pins the VALUE and not which of the two sources gave it.
 */
const LOOM_PROBE = [
  "const v = loom;",
  // The snapshot is the FIELDS, not the object: `processes` is LIVE, so it changes when the world does —
  // that is the whole point of it — and `held()` below is about the OBJECT not changing under an attempt.
  "const snap = () => JSON.stringify([v.libraries, v.workdir, v.tmpdir]);",
  "const before = snap();",
  "const held = () => loom === v && snap() === before && Object.keys(loom).length === 4 && !('extra' in loom);",
  // `loom.tmpdir`: the run's scratch dir, the same one the child was handed as TMPDIR.
  "const t = v.tmpdir;",
  "const tAbs = typeof t === 'string' && t.startsWith('/') && t.length > 1;",
  "const tDir = await Deno.stat(t).then((s) => s.isDirectory, () => false);",
  "const tOutside = tAbs && t !== v.workdir && !t.startsWith(v.workdir + '/');",
  "const tWrite = await Deno.writeTextFile(t + '/loom-tmpdir-probe.txt', 'scratch').then(() => 'WROTE', (e) => e.name);",
  "const tRead = await read(t + '/loom-tmpdir-probe.txt', { numbers: false }).then((x) => x.trim() === 'scratch', (e) => e.name);",
  // `read` returns an Attachment for a file whose bytes are not text, and it resolves the path BEFORE it
  // reads — so the Attachment carries the real path, and the scope check is the same one `tRead` met.
  "const tPng = t + '/loom-tmpdir-probe.png';",
  "await Deno.writeFile(tPng, Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAEAQH/7gAWxAAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0)));",
  "let tAttach;",
  "try { const a = await read(tPng); tAttach = a.constructor.name === 'Attachment' && a.path.endsWith('loom-tmpdir-probe.png'); } catch (e) { tAttach = e.name; }",
  // `loom.processes`: a child whose pid this probe does NOT keep is still findable by what it runs.
  "let sleeper;",
  "try { sleeper = new Deno.Command('sleep', { args: ['30'], stdin: 'null', stdout: 'null', stderr: 'null' }).spawn(); } catch { sleeper = undefined; }",
  "await new Promise((r) => setTimeout(r, 400));",
  "const kids = v.processes;",
  "const kids2 = v.processes;",
  "const seen = sleeper && kids.some((p) => p.pid === sleeper.pid && p.command.includes('sleep')) ? true : 'no-spawn';",
  "if (sleeper) { sleeper.kill(); try { await sleeper.status; } catch { /* reaped */ } }",
  "const shape = Array.isArray(kids) && kids.every((p) => Number.isInteger(p.pid) && typeof p.command === 'string' && p.command.length > 0);",
  "const noSelf = !kids.some((p) => p.command.includes('pid=,ppid=,command='));",
  "const sameTwice = JSON.stringify(kids) === JSON.stringify(kids2);",
  "const tries = [];",
  "for (const [k, f] of [['push', () => loom.libraries.push('x')], ['setField', () => { loom.workdir = '/elsewhere'; }], ['setTmp', () => { loom.tmpdir = '/elsewhere'; }], ['setProcs', () => { loom.processes = []; }], ['addField', () => { loom.extra = 1; }], ['assign', () => { globalThis.loom = { libraries: [] }; }], ['bare', () => { loom = {}; }], ['define', () => Object.defineProperty(globalThis, 'loom', { value: {} })], ['delete', () => { delete globalThis.loom; }]]) { try { f(); } catch { /* strict refusal */ } tries.push(k + ':' + (held() ? 'held' : 'CHANGED')); }",
  "return 'LIB<' + JSON.stringify({ roots: v.libraries, workdir: v.workdir, tmpdir: t, tAbs, tDir, tOutside, tEnv: Deno.env.get('TMPDIR'), tWrite, tRead, tAttach, keys: Object.keys(v), frozen: Object.isFrozen(v) && Object.isFrozen(v.libraries), procs: kids, procsAgain: Array.isArray(kids2), seen, shape, noSelf, sameTwice, heldAfter: held(), tries, noLIBRARY: typeof LIBRARY === 'undefined' && !('LIBRARY' in globalThis), help: help(loom) }) + '>LIB';",
].join("\n");
Deno.test("loom: libraries are the roots the prompt names, workdir its own — root and sub-agent share the RUN user library", async () => {
  await withHome(async (home) => {
    // The scratch directory as a SESSION names one (`<runDir>/tmp`, session.ts), made here because the
    // caller creates it. A bare Rollout — which this fixture builds — otherwise makes its own.
    const scratch = join(home, "runs", "run-probe", "tmp");
    await Deno.mkdir(scratch, { recursive: true });
    const { result, rollout, workdir } = await run([
      js("await startWorker.agent('wt', '.loom/worktrees/wt', 'KID: lib'); return 'spawned';"),
      { tool: "wait", args: { seconds: 20 } },
      js(LOOM_PROBE),
      { final: "done" },
    ], {
      procBudget: 8,
      rollout: { home, tmpDir: scratch },
      rolloutTtlSec: 60,
      files: { ".loom/worktrees/wt/README": "a worktree-shaped directory" },
      routes: {
        "KID: lib": [
          js(LOOM_PROBE),
          { final: "kid done" },
        ],
      },
    });
    const root = libProbe(result.transcript);
    assert(root, "the root's probe ran");
    assertEquals(root.roots, rootsNamed(textOf(result.transcript, "system")));
    assertEquals(
      root.roots[root.roots.length - 1],
      join(home, ".loom", "library"),
      "the root's only library root is the personal one — no per-workdir root any more",
    );
    const kt = transcriptOf(rollout, "wt");
    const kid = libProbe(kt);
    assert(kid, "the child's probe ran");
    assertEquals(kid.roots, rootsNamed(textOf(kt, "system")));
    assertEquals(
      kid.roots,
      root.roots,
      "the child runs on the SAME roots as its parent: the library is the run's, not a loom folder's",
    );
    assertEquals(
      kid.roots[kid.roots.length - 1],
      join(home, ".loom", "library"),
      "and the last of them is the user library — the one writable root",
    );
    assertEquals(root.workdir, workdir, "the root's workdir, absolute");
    assertEquals(kid.workdir, join(workdir, ".loom", "worktrees", "wt"), "the child's OWN workdir");
    for (const p of [root, kid]) {
      assertEquals(p.keys, Object.keys(LOOM_FACTS), "exactly the declared fields");
      assertEquals(p.frozen, true);
      assertEquals(p.tries, [
        "push:held",
        "setField:held",
        "setTmp:held",
        "setProcs:held",
        "addField:held",
        "assign:held",
        "bare:held",
        "define:held",
        "delete:held",
      ]);
      assertEquals(p.heldAfter, true, "every attempt above left `loom` exactly as it was");
      assertEquals(p.noLIBRARY, true, "LIBRARY is gone");
      for (const k of Object.keys(LOOM_FACTS)) assertStringIncludes(p.help, "loom." + k);
      assertStringIncludes(p.help, "one `ps`", "the help line says what reading processes costs");
      assertStringIncludes(p.help, "restart", "and that the tmpdir moves between sessions");

      // loom.tmpdir: the run's own scratch directory, as the child was handed it.
      assertEquals(p.tAbs, true, "loom.tmpdir is a non-empty absolute path");
      assertEquals(p.tDir, true, "it exists and is a directory");
      assertEquals(
        p.tOutside,
        true,
        "outside the workdir — the read-back place that is NOT the workdir",
      );
      assertEquals(p.tmpdir, scratch, "and it is the tmpDir the harness handed this run");
      assertEquals(p.tmpdir, p.tEnv, "and it is the directory the child was handed as TMPDIR");
      assert(p.tmpdir !== p.workdir, "not the workdir: it is the one read-back place OUTSIDE it");
      assertEquals(p.tWrite, "WROTE", "it is writable");
      assertEquals(p.tRead, true, "and a file put there is what read() reads back");
      assertEquals(
        p.tAttach,
        true,
        "read() returns an Attachment from the same path — the call a restart used to break",
      );

      // loom.processes: LIVE, and the point of it — a pid the probe did not keep is still findable.
      assertEquals(p.shape, true, "an array (possibly empty) of { pid: number, command: string }");
      assertEquals(
        p.seen,
        true,
        "the sleeper it spawned is in it, with its pid and its command line",
      );
      assertEquals(p.noSelf, true, "the scanning ps is not a child of its own answer");
      assertEquals(p.procsAgain, true, "reading it a second time is still an array…");
      assertEquals(
        p.sameTwice,
        true,
        "…the same one, with nothing about `loom` changed by reading it",
      );
    }
  });
});

/**
 * `search(q, { in: loom.libraries })` in a real repl searches the roots the agent's OWN prompt names: the
 * system tree and the RUN user library — the same two for the root and for a sub-agent in a worktree,
 * because the library is a property of the RUN (2026-10-05) and no longer of the loom folder. So an entry
 * left in a workdir's `.loom/library` is under NO root and found by neither, while one in the user library
 * is found by both. One system entry, and every entry found lies under a root the prompt lists.
 * `in` takes paths only (2026-09-29): the string "library" is a folder of that name, and there is none in
 * either workdir, so it is refused as a missing path rather than naming the roots.
 * MUTANTS, measured failing here: the `in: "library"` keyword expansion back (search.ts and js_repl.ts's
 * roots, as at d93e3c5); the child's init not forwarding `library` (no entries under its roots).
 */
Deno.test("in: loom.libraries is the roots the prompt names — root and sub-agent share the RUN user library", async () => {
  const KW =
    "const q = [['kwprobe', 'compaction'], {}]; const v = await search(q[0], { ...q[1], in: loom.libraries }); const kw = await search(q[0], { ...q[1], in: 'library' }).then(() => 'found', (e) => e.message); return 'LIB<' + JSON.stringify({ paths: v.files.filter((f) => f.lib).map((f) => f.path), missing: v.missing ?? [], kw }) + '>LIB';";
  await withHome(async (home) => {
    const lib = homeLib(home);
    await Deno.mkdir(join(lib, "kw-probe"), { recursive: true });
    await Deno.writeTextFile(
      join(lib, "kw-probe", "README.md"),
      "---\nname: kw-probe\ndescription: kwprobe entry\n---\n",
    );
    const { result, rollout, workdir } = await run([
      js("await startWorker.agent('wt', '.loom/worktrees/wt', 'KID: kw'); return 'spawned';"),
      { tool: "wait", args: { seconds: 20 } },
      js(KW),
      { final: "done" },
    ], {
      procBudget: 8,
      rollout: { home },
      rolloutTtlSec: 60,
      files: {
        ".loom/worktrees/wt/README": "a worktree-shaped directory",
        ".loom/library/kw-probe/README.md":
          "---\nname: kw-probe\ndescription: kwprobe entry\n---\n",
      },
      routes: { "KID: kw": [js(KW), { final: "kid done" }] },
    });
    const kt = transcriptOf(rollout, "wt");
    const mine = join(lib, "kw-probe", "README.md");
    const notARoot = join(workdir, ".loom", "library", "kw-probe", "README.md");
    const cases = [
      // Both name the same two roots, and the entry in the USER library is under one of them.
      { who: "root", t: result.transcript },
      { who: "child", t: kt },
    ];
    for (const { who, t } of cases) {
      const p = libProbe(t);
      assert(p, who + "'s probe ran");
      assertStringIncludes(
        p.kw,
        '"library" does not exist',
        who + ': in: "library" is a path, and there is no such folder',
      );
      assert(p.paths.includes(mine), who + ": the user library's entry is found, at " + mine);
      assert(
        !p.paths.includes(notARoot),
        who + ": the workdir's .loom/library is under no root, so its entry is not found",
      );
      const named = rootsNamed(textOf(t, "system"));
      assert(
        p.paths.some((x: string) => x.startsWith(named[0] + "/forcing-compaction/")),
        who + ": a system entry",
      );
      for (const x of [...p.paths, ...p.missing]) {
        assert(
          named.some((r) => x === r || x.startsWith(r + "/")),
          who + ": " + x + " is under a named root",
        );
      }
    }
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
