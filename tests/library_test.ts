// Skills and memory: what a workdir teaches an agent. Pure — the prompt section, with no rollout
// and no model.
//
// There is no index to test and, since the system tree stopped being copied, no seeding either. What
// is left to pin: the roots that EXIST get named and the ones that do not are left out, the section
// does not grow with the number of skills, a candidate tree can be pointed at, and a workdir using
// none of this pays nothing.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import {
  BUILTIN_DIR,
  fillRoots,
  globalDir,
  hasRoot,
  libraryContext,
  libraryRoots,
  userLibrary,
} from "../loom/library.ts";
import type { HomeArg } from "../loom/home.ts";
import { removeScratchAtEnd, scratchDirSync } from "./fixtures/scratch.ts";

/**
 * The home this file's library calls name: omitted (the process's HOME) unless a test is inside
 * `withHome` or `withNoHome`. THIS FILE's state, handed to `libraryContext`/`libraryRoots`/`globalDir` as
 * their `home` — never the process-wide HOME, which `--parallel` shares with every sibling file: a HOME
 * moved here was the HOME another file's session built its prompt from (a-test-leaks-its-temporary-home).
 * Tests in one file run one at a time, so a module variable is enough.
 */
let testHome: HomeArg = undefined;
/**
 * The two roots these calls name (2026-10-05): the system tree, and THE USER LIBRARY - `undefined` for
 * the second means "resolve the personal default under this file's home", which is what production
 * passes when nobody typed `--library`. `named` is whether a caller named it, and it is the only thing
 * that changes the prompt's claim about REACH.
 */
// The user root is RESOLVED BY THE CALLER, exactly as `Rollout` does it: `--library`'s path when one
// was named, else the personal default under this file's home. An explicit `user` always wins, so a
// test can name one; the `named` flag only says which of the two sentences the prompt should use.
const contextFor = (system?: string, user?: string, named = false) =>
  libraryContext(system, user ?? (named ? undefined : personalDir()), named);
const rootsFor = (system?: string, user?: string) => libraryRoots(system, user ?? personalDir());
/** The personal default under the test's home, exactly as a run that passed no `--library` resolves it. */
const personalDir = () => userLibrary(undefined, testHome);

/** Run with a throwaway home, so a test can never read the real `~/.loom`. */
function withHome<T>(fn: (home: string) => T): T {
  const home = scratchDirSync("loom-home-");
  return within(home, () => fn(home));
}

/** Run as if there were no HOME at all (`null`: nobody's home). */
function withNoHome<T>(fn: () => T): T {
  return within(null, fn);
}

function within<T>(home: HomeArg, fn: () => T): T {
  const was = testHome;
  testHome = home;
  try {
    return fn();
  } finally {
    testHome = was;
  }
}

function ws(files: Record<string, string>): string {
  const dir = scratchDirSync("loom-skills-");
  for (const [rel, body] of Object.entries(files)) {
    const path = join(dir, rel);
    Deno.mkdirSync(join(path, ".."), { recursive: true });
    Deno.writeTextFileSync(path, body);
  }
  return dir;
}

/** A candidate library: a tree somewhere else entirely, which is the shape ASD evaluates. */
function tree(files: Record<string, string>): string {
  return ws(files);
}

Deno.test("skills: the prompt names the roots AND lists every skill with its path", () => {
  // Until 2026-09-13 this asserted the opposite — roots only, no per-skill line, constant length. That
  // design was measured and it failed in the only way that matters: the agent never looked. A mounted
  // lister went uncalled across four GAIA trials and a local repro, while a skill written for the
  // obstacle it was failing on sat unread in its own prompt. Asked outright it used the lister first
  // try, so the barrier was not capability — it is that a skill's worth cannot be judged before
  // reading it, which makes "should I look?" a question with no good answer.
  withHome((home) => {
    const ctx = contextFor();
    assertStringIncludes(ctx, join(BUILTIN_DIR, "README.md"), "the system root, by absolute path");
    assertStringIncludes(
      ctx,
      join(home, ".loom", "library", "README.md"),
      "and the personal root, which IS the library since 2026-10-01",
    );
    assert(
      !rootsNamed(ctx).includes(".loom/library"),
      `no per-workdir root is named unless a caller names one: ${rootsNamed(ctx)}`,
    );
    assertStringIncludes(ctx, "reading-code", "every skill is named");
    // THE LISTED PATH IS THE FOLDER since card `t20261108-222122-10d2`: `read(<folder>)` is the call,
    // and it returns the entry's own text plus what is directly under it.
    assertStringIncludes(
      ctx,
      join(BUILTIN_DIR, "reading-code"),
      "with the path to read it from, so no verb is needed to find it",
    );
    assert(!ctx.includes("## Memory"), "no memory section without README.md");
  });
});

Deno.test("skills: the section grows with TOP-LEVEL skills, which is the price of being read", () => {
  // The trade, stated as a test so nobody re-optimises it back by accident. A constant-length section
  // was the old goal and it bought a prompt that cost nothing and taught nothing. The cap asked for by
  // that older comment now exists and is depth 1 — see the nesting test below — so this pins the half
  // that must still grow: every skill at the top level earns its line.
  withHome(() => {
    // Built in the SYSTEM tree, because that is the only one listed — see the writable-roots test.
    const root = { "README.md": "---\nname: skills\ndescription: root\n---\n" };
    const many: Record<string, string> = { ...root };
    for (let i = 0; i < 20; i++) {
      many[`s${i}/README.md`] = `---\nname: s${i}\ndescription: number ${i}\n---\n`;
    }
    const small = contextFor(tree(root));
    const big = contextFor(tree(many));
    assert(big.length > small.length, "twenty skills cost more than none");
    for (let i = 0; i < 20; i++) {
      assertStringIncludes(big, `**s${i}**`, `skill s${i} is listed`);
      assertStringIncludes(big, `number ${i}`, `with its own description`);
    }
  });
});

Deno.test("skills: a CANDIDATE tree can be pointed at, and is the one named", () => {
  // The knob prompt optimization turns. The system tree is read where it lies, so evaluating a
  // candidate library is passing a different path — no copy, nothing machine-global, and therefore two
  // rollouts can carry different libraries at the same time. That last part is what the old
  // install-time copy made impossible, since it wrote one shared directory.
  withHome(() => {
    const candidate = tree({ "README.md": "---\nname: skills\ndescription: a candidate\n---\n" });
    const ctx = contextFor(candidate);
    assertStringIncludes(ctx, join(candidate, "README.md"), "the candidate root is named");
    assert(
      !ctx.includes(join(BUILTIN_DIR, "README.md")),
      "and the build's own tree is NOT — one system root, whichever was asked for",
    );

    // Two candidates in the same process do not interfere: the path is an argument, not global state.
    const other = tree({ "README.md": "---\nname: skills\ndescription: another\n---\n" });
    assertStringIncludes(contextFor(other), join(other, "README.md"));
    assertStringIncludes(contextFor(candidate), join(candidate, "README.md"));
  });
});

Deno.test("skills: an absent SYSTEM root is not named, but the personal one always is", () => {
  // The asymmetry, and the rule is what the root is FOR. A missing system tree means there is nothing
  // to read and naming it costs a turn to discover — the surface told must equal the surface had
  // (AGENTS.md). A missing personal tree means there is nothing YET, and the line naming it is the
  // instruction to create it, so it appears with no directory behind it.
  //
  // It is now the ONLY root named that way, because the per-workdir root stopped being a default
  // (2026-10-01): a run that names no root is told about the two it has and nothing else.
  //
  // The personal root used to be gated on `hasRoot` like the system one, which was backwards: the
  // agent could not learn the root existed until something was already in it, so the one fact needed
  // to START a personal library was withheld until it had one.
  withHome(() => {
    assertEquals(hasRoot(globalDir(testHome)), false, "a throwaway HOME has no personal tree");
    // No system tree, and nothing pasted — the section survives on the two writable roots alone,
    // which are named whether or not they exist.
    const ctx = contextFor(tree({}));
    assert(!ctx.includes("THE SYSTEM LIBRARY"), `no system root named: ${ctx}`);
    // THE PATH IS THE FACT the assertion is about -- the root is named whether or not it exists. Which
    // words introduce it is copy, so what is pinned is the one root the section names.
    assertStringIncludes(
      ctx,
      join(globalDir(testHome)!, "README.md"),
      "the personal root is named",
    );
    assertEquals(rootsNamed(ctx).length, 1, `and no other root is: ${ctx}`);
  });
});

Deno.test("skills: a NAMED user library REPLACES the personal one, and the prompt says which", () => {
  // 2026-10-05 (Xiaohu: "我觉得不需要做隔离"). There is ONE user library, and `--library` NAMES it - it is
  // not a third root read beside the personal one. REACH is the only thing the two sentences differ in:
  // the personal default is read in EVERY workdir of yours, while a named library is this run's.
  // Writability is not a distinction any more - both are writable, which is why "Read-only in this run"
  // and the switch that produced it are gone.
  withHome((home) => {
    const mine = contextFor();
    assertEquals(
      rootsNamed(mine),
      [BUILTIN_DIR.replace(/\/+$/, ""), join(home, ".loom", "library")],
      "the personal default names the system tree and the personal one",
    );
    assert(!mine.includes("Read-only in this run"), "nothing denies the user library any more");
    // A NAMED library REPLACES the personal one, and that is a root list, not a sentence: ONE root, and it
    // is the one the caller named. THE USER LIBRARY is the marker that says which kind it is.
    const named = contextFor(undefined, "/w/lib", true);
    assertEquals(userRootsNamed(named), ["/w/lib"], "and the personal one is not read at all");
    assertStringIncludes(named, "THE USER LIBRARY", "and it says which kind of root it is");
    assert(
      !named.includes(join(home, ".loom", "library")),
      `a NAMED library REPLACES the personal default, so it must not be read too: ${named}`,
    );
  });
});

Deno.test("skills: the user library is named even when it does not exist yet", () => {
  // Naming a root that does not exist is safe here in a way it is not for the SYSTEM tree: an absent
  // library reads as "nothing kept yet" rather than as a broken path, and the sentence naming it is an
  // instruction to create it - which is also why `ensureUserLibrary` makes the directory.
  withHome(() => {
    assertEquals(hasRoot(globalDir(testHome)), false, "the throwaway HOME has no personal tree");
    const ctx = contextFor();
    assertStringIncludes(ctx, join(globalDir(testHome)!, "README.md"), "and it is named anyway");
    const named = contextFor(undefined, "/w/lib", true);
    assertStringIncludes(named, "/w/lib/README.md", "a named library too");
    assertEquals(
      userRootsNamed(named),
      ["/w/lib"],
      "and it is the only user library this run reads",
    );
  });
});

Deno.test("library: a folder is an entry exactly when it holds README.md or README.md", () => {
  // The rule that makes a `tools/` convention unnecessary: code that is not an entry is a folder
  // holding neither file, and nothing else has to mark it. Stated in the prompt because the agent
  // writes into this tree and needs to know what it is making — and it must name BOTH files, or the
  // agent has no way to know it may keep a memory.
  withHome(() => {
    const ctx = contextFor();
    // THE RULE IS THE TWO NAMES, not the sentence that introduces them: a folder is an entry when it
    // holds either file, so the prompt has to carry BOTH spellings. (It used to name README.md twice,
    // which the prose assertion above hid.)
    assertStringIncludes(ctx, "README.md", "the prompt names the entry file");
    assertStringIncludes(ctx, "AGENT.md", "and the file beside CODE, or that name is unreachable");
  });
});

Deno.test("skills: no HOME means no personal root, and the run still works", () => {
  // Silent by design: an absent HOME must not stop a run, and the system tree does not depend on it
  // any more — which it did when the tree was a copy under `~/.loom`.
  withNoHome(() => {
    assertEquals(globalDir(testHome), undefined);
    assertEquals(hasRoot(globalDir(testHome)), false, "no HOME, no personal root, no throw");
    const ctx = contextFor();
    assertStringIncludes(ctx, join(BUILTIN_DIR, "README.md"), "the system root still works");
    assert(!ctx.includes(".loom/library/README.md\n- "), "and no personal root is named");
  });
});

Deno.test("library: nothing to say means nothing said", () => {
  // No system tree and no HOME: nothing to name, so the section is empty and the prompt is
  // byte-identical to one from before any of this existed.
  withNoHome(() => {
    assertEquals(contextFor(tree({})), "");
  });
});

Deno.test("memory: an entry, NOT a verbatim paste — and README.md makes a folder an entry", () => {
  // `.loom/README.md` used to be read and pasted into every prompt. That is gone: "always relevant" is
  // not what distinguishes a memory from a skill — both are chosen by reading a description that says
  // when they matter — and pasting made the one unbounded thing in the prompt the thing nobody could
  // see growing. So a stray `.loom/README.md` must NOT appear in the prompt.
  withHome(() => {
    const ctx = contextFor(tree({}));
    assert(!ctx.includes("read-only on Fridays"), `memory must not be pasted: ${ctx}`);
    assert(!ctx.includes("## Memory"), "and there is no memory section any more");
  });

  // What DOES reach the prompt is a memory ENTRY, listed exactly like a skill: same discovery, same
  // line, same `read` verb. The file name is the only thing that says which kind it is.
  const system = tree({
    "README.md": "---\nname: root\ndescription: the root\n---\nbody",
    "endpoint/README.md":
      "---\nname: endpoint\ndescription: where the vLLM moved to\n---\nit moved",
    "how-to/README.md": "---\nname: how-to\ndescription: how to do the thing\n---\nsteps",
  });
  const ctx = contextFor(system);
  assertStringIncludes(
    ctx,
    "**endpoint** — where the vLLM moved to",
    "a README.md entry is listed",
  );
  assertStringIncludes(
    ctx,
    join(system, "endpoint"),
    "and its path is the FOLDER — the one `read` takes",
  );
  assertStringIncludes(ctx, "**how-to** — how to do the thing", "beside the README.md entries");
});

Deno.test("skills: the system tree that ships is a real tree, ROOT included", () => {
  // `BUILTIN_DIR` is now read directly rather than copied, so the thing that used to be checked after
  // an install is checked here: the root file exists and names its children, and those children are
  // where it says they are. A root pointing at a missing child would be a broken library.
  assertEquals(hasRoot(BUILTIN_DIR), true, "the build ships a root");
  const root = Deno.readTextFileSync(join(BUILTIN_DIR, "README.md"));
  for (const child of root.matchAll(/`([a-z-]+)\/README\.md`/g)) {
    Deno.statSync(join(BUILTIN_DIR, child[1], "README.md"));
  }
});

Deno.test("skills: the listing stops at depth 1, so a category costs one line and not its subtree", () => {
  // The scaling fix. An unbounded walk made the section proportional to every LEAF: four skills is
  // eight lines, fifty is a hundred, in every request, forever. Capped at depth 1 it is proportional
  // to categories, and a category's own `README.md` names its children — "a skill is a folder, all the
  // way down" is what makes that reachable rather than lost.
  //
  // Safe only because the listing is no longer what makes skills get read: with it suppressed, an
  // imperative in the root got one read 3/3 and its absence 0/3. Discovery is the directive's job now,
  // and this section's job is telling near-identical names apart.
  withHome(() => {
    const ctx = contextFor(tree({
      "README.md": "---\nname: skills\ndescription: root\n---\n",
      "lang/README.md": "---\nname: lang\ndescription: a CATEGORY of skills\n---\n",
      "lang/rust/README.md": "---\nname: rust\ndescription: a NESTED leaf\n---\n",
      "lang/deep/deeper/README.md": "---\nname: deeper\ndescription: deeper still\n---\n",
    }));
    assertStringIncludes(ctx, "**lang**", "the top-level category is listed");
    assert(!ctx.includes("**rust**"), `a nested skill must NOT be listed: ${ctx}`);
    assert(!ctx.includes("**deeper**"), "and nothing below it either");
    // A NESTED ENTRY IS REACHABLE because the root says to READ a listed one: the call is the fact, and
    // the sentence around it is copy.
    assertStringIncludes(
      ctx,
      "await read(",
      "a listed skill must be openable from the root, or a nested one is unreachable",
    );
  });
});

Deno.test("skills: the user library is ALWAYS writable — there is no switch left", () => {
  // `--no-global-update`, `--global-update` and `DEFAULT_GLOBAL_UPDATE` retired on 2026-10-05. A run
  // that must not write the machine's library NAMES ITS OWN (`--library`), which REPLACES it, so there
  // is no second answer left for a flag to give and the sentence is the same at every door.
  // `tests/global_update_test.ts` pins the property that switch existed for - a run that cannot see the
  // machine's personal library - through the mechanism that gives it now.
  withHome(() => {
    const silent = contextFor();
    assertEquals(
      rootsNamed(silent).length,
      2,
      "the personal root is always offered, with the system tree",
    );
    assert(
      !silent.includes("Read-only in this run"),
      `and never claimed read-only: ${silent}`,
    );
    // A NAMED library replaces it: one root, and the personal one is not in the list.
    const named = contextFor(undefined, "/w/lib", true);
    assertEquals(userRootsNamed(named), ["/w/lib"], "and the personal one is not in the list");
  });
});

Deno.test("library: a human run's section is pinned — the personal default, and the NAMED replacement", () => {
  // The section is PINNED because it is the prefix every root agent's prompt is cached on: a change here
  // is a change to every run's prompt. TWO layouts since 2026-10-05, and the difference is REACH: the
  // personal default is read in every workdir of yours, while a library `--library` named is this run's
  // - and the personal one is not read at all. `workdir` appears in neither: a workdir root stopped
  // being something a caller could open on 2026-10-01, and the flag moves the USER root now.
  withHome((home) => {
    const system = tree({
      "README.md": "---\nname: root\ndescription: r\n---\nROOT TEXT\n",
      "a/README.md": "---\nname: a\ndescription: when a\n---\nA\n",
    });
    const personal = join(home, ".loom", "library");
    // THE ONE-FILE SENTENCE (card t20261108-193153-57a1). It used to describe two names — "how to do
    // something" and "something a later run should know" — and the point of the rename is that ONE file is
    // both, read by a person and by an agent. `AGENT.md` is named beside it because it is the second entry
    // name, the one beside CODE.
    const entry =
      "An entry is a folder holding a \u0060README.md\u0060 — what it is and how to USE it, for a person AND for an agent, because an agent using an entry is using it — plus whatever it needs beside it: scripts, data, sometimes further entries. A folder **is** an entry exactly when it holds that file; one without is just files. \u0060AGENT.md\u0060 is the other name, and it sits beside CODE rather than in a library: it is the file to read before CHANGING the thing it is about.";
    const layout =
      "**The layout inside the library is YOUR call**: no code enforces a folder per project and nothing enumerates one — group an entry in a folder named for the project it is about when that helps, and leave it at the top level when it holds wherever you work.";
    // The DESTINATION sentence is the only thing that differs between the two layouts, and REACH is what
    // the whole 2026-10-05 change is about: one library everywhere, or one this run was pointed at.
    const keep = (destinations: string) =>
      `To keep something, add \u0060<name>/README.md\u0060 under a writable root — ${destinations}. ${layout} The root above says how. An entry's front matter is \u0060name\u0060, \u0060description\u0060 (WHEN TO READ the entry) and \u0060as_of\u0060 (the date you last checked it and still agreed with it); \u0060keywords\u0060 is optional.`;
    const section = (userLine: string, destinations: string) =>
      [
        "ROOT TEXT",
        "",
        "## Your library",
        "",
        entry,
        "",
        "- \u0060<SYSTEM>/README.md\u0060 — THE SYSTEM LIBRARY: loom's own tree; its text is above and the entries below come from here. Read-only.",
        userLine,
        "",
        keep(destinations),
        "",
        "### The entries that ship with loom",
        "",
        "Read one with \u0060await read('<folder>')\u0060 — the entry's own text, then the entries directly under it. \u0060await search({ in: '<folder>', depth: 1 })\u0060 lists the same rows, scanned when you ask. For entries under the other two roots, search that root.",
        "",
        "- **a** — when a",
        "  \u0060<SYSTEM>/a\u0060",
      ].join("\n").replaceAll("<HOME>", home).replaceAll("<SYSTEM>", system);
    const personalLine = "- \u0060" + personal +
      "/README.md\u0060 — read in EVERY workdir, for what holds wherever you are working.";
    assertEquals(
      contextFor(system),
      section(personalLine, "\u0060" + personal + "\u0060 for every workdir"),
    );
    const named = join(home, "elsewhere", "lib");
    assertEquals(
      contextFor(system, named, true),
      section(
        "- \u0060" + join(named, "README.md") +
          "\u0060 — THE USER LIBRARY this run was pointed at with --library: read and written for this run's work. The system root above is read-only; this one is yours, and the machine's own ~/.loom/library is not read at all.",
        "\u0060" + named + "\u0060 for this run",
      ),
    );
  });
});

Deno.test("library: a named user library is named by ABSOLUTE path, and never by a relative one", () => {
  withHome((home) => {
    const told = join(home, "told", "lib");
    const ctx = contextFor(undefined, told, true);
    assertEquals(
      userRootsNamed(ctx),
      [told],
      "the root is the absolute path, and the only user root",
    );
    assertStringIncludes(ctx, "THE USER LIBRARY", "and it says which kind of root it is");
    assert(!ctx.includes("\u0060.loom/library/README.md\u0060"), "and never the relative line");
    assert(
      !ctx.includes("\u0060.loom/library\u0060 for this run"),
      "or the relative destination",
    );
  });
});

// The library instruction is EXACTLY the sentence measured as arm LS (Haiku 24/30 vs the keyword's 19/30, Opus
// 10/10; tracking:search-verb, "Can the keyword go?"): a search() with `in: loom.libraries` — the value holding
// this agent's roots; `in` takes paths only. Rewording it is a new measurement, not an edit — and it was
// reworded ONCE, deliberately, on 2026-10-19 (card t20261019-055831-dbf5), because the sentence inlined into
// every prompt has to name what search can be POINTED AT (a literal string across a tree, a folder or ONE FILE,
// an array of words, or a RegExp: every matching line with its number) and the BOUNDARY (a pipe,
// git history, a repl log, another checkout are the shell's). The library half is unchanged — same call, same
// roots, same promise that the entries come back RANKED. MUTANT: the root text naming readLib/grep again -> red;
// the instruction's `in` back to the "library" keyword -> red.
const ARM_LS =
  'Before your first substantive action, search the library for your task\'s key words and read what matches: `await search(["word1", "word2"], { in: loom.libraries })` ranks its entries. `await search(pattern, { in, context })` searches code the same way — a literal string across a tree, a folder or ONE FILE, an array of words, or a RegExp: every matching line with its number; for a pipe, git history, a repl log or another checkout, use the shell.';
Deno.test("library: the root's instruction is arm LS's sentence — in: loom.libraries, no placeholder, no grep", () => {
  const ctx = contextFor(undefined, "/p/.loom/library", true);
  const line = ctx.split("\n").find((l) =>
    l.startsWith("Before your first substantive action, search")
  );
  assert(line, "the instruction is in the prompt");
  assert(!/\{\{(ROOTS|SYSTEM|GLOBAL|WORKDIR)\}\}/.test(ctx), "no placeholder survives");
  assert(!ctx.includes("grep -rils"), "the grep command is gone");
  assertEquals(line, ARM_LS);
  assert(!ctx.includes("readLib"), "readLib is not named");
});

/** The roots a prompt NAMES: the `- \u0060<root>/README.md\u0060 — ...` lines of its library section. */
function rootsNamed(ctx: string): string[] {
  const section = ctx.slice(ctx.indexOf("## Your library"));
  return [...section.matchAll(/^- \u0060(.+)\/README\.md\u0060 — /gm)].map((m) => m[1]);
}

/** The USER roots a prompt names: the same list without the read-only system tree. */
function userRootsNamed(ctx: string): string[] {
  const builtin = BUILTIN_DIR.replace(/\/+$/, "");
  return rootsNamed(ctx).filter((r) => r !== builtin);
}

// loom.libraries (the repl's value) and the prompt come from ONE function, so they name the same roots in
// every layout: NOTHING named (the DEFAULT since 2026-10-01 — the system tree and the personal root, and
// nothing else), a root a CALLER named (relative when it is the workdir's own, absolute otherwise), no
// HOME, and a NAMED root that IS the personal one (which is named once). MUTANT: libraryRoots keeping an
// unnamed workdir root, or dropping the system one -> red.
Deno.test("library: libraryRoots equals the roots the prompt names, in every layout", () => {
  withHome(() => {
    // The two layouts (2026-10-05): nothing named, and a library named. `workdir` is not an argument any
    // more - the user library is a property of the RUN - so the cases are the flag's, not the cwd's.
    for (const [user, named] of [["/w/lib", true], [undefined, false]] as const) {
      assertEquals(
        rootsFor(undefined, user),
        rootsNamed(contextFor(undefined, user, named)),
        JSON.stringify([user, named]),
      );
    }
    assertEquals(rootsFor(undefined, "/w/lib"), [BUILTIN_DIR.replace(/\/+$/, ""), "/w/lib"]);
    assertEquals(rootsFor(undefined, undefined).length, 2, "system and the personal default");
  });
  withNoHome(() => {
    assertEquals(
      rootsFor(undefined, undefined).length,
      1,
      "no HOME and nothing named: system alone",
    );
    assertEquals(rootsFor(undefined, undefined), rootsNamed(contextFor(undefined, undefined)));
  });
});

Deno.test("library: fillRoots leaves out a root the agent does not have, rather than naming an empty path", () => {
  const text = "in: [{{ROOTS}}] / {{SYSTEM}} {{GLOBAL}} {{WORKDIR}}";
  assertEquals(
    fillRoots(text, "/s/", undefined, ".loom/library"),
    'in: ["/s", ".loom/library"] / /s .loom/library',
  );
  assertEquals(fillRoots(text, "/s", "/g", undefined), 'in: ["/s", "/g"] / /s /g');
  assertEquals(fillRoots(text, "/s", "/g", "/w"), 'in: ["/s", "/g", "/w"] / /s /g /w');
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
