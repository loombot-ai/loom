import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { dirname, fromFileUrl, join } from "@std/path";
import {
  checkBrokenRefs,
  checkDates,
  checkDuplicates,
  checkFrontMatter,
  checkNotRead,
  checkStale,
  checkWrongRoot,
  citedPaths,
  indexRepo,
  type LibRoot,
  loadEntries,
  referenceFiles,
} from "../loom/doctor_library.ts";
import { citedFileRepo, gitIn } from "./fixtures/git_fixture.ts";
import { removeScratchAtEnd, scratchDirSync } from "./fixtures/scratch.ts";
import { childEnv } from "./spawned.ts";

/**
 * THE LIBRARY CHECKS — one test per check, each on a fixture library built in a temp dir, each with the case
 * it must flag AND the neighbour it must not (so a check that flags everything fails as surely as one that
 * flags nothing). The last two are about the WHOLE report, and about `loom --doctor` — the one door onto
 * these facts, with the machine-readable form in .loom/doctor/report.json, now that `loom-doctor --library`
 * is gone (2026-10-05). The calibration
 * against the real backups is in tracking:library-design-review.
 */

const NOW = Date.parse("2026-09-27T12:00:00");
const DAY = 86_400_000;

function tmp(): string {
  return Deno.realPathSync(scratchDirSync("doclib-"));
}

function write(path: string, text: string) {
  Deno.mkdirSync(dirname(path), { recursive: true });
  Deno.writeTextFileSync(path, text);
}

function entry(
  root: string,
  name: string,
  fm: Record<string, string>,
  body: string,
  file = "README.md",
) {
  const head = Object.entries(fm).map(([k, v]) => k + ": " + v).join("\n");
  write(join(root, name, file), "---\n" + head + "\n---\n\n" + body + "\n");
}

Deno.test("stale entries: a cited file changed after as_of is reported with its commit; one changed before is not", async () => {
  const top = await citedFileRepo();
  const lib = join(top, ".loom", "library");
  const outside = tmp(); // not a git repo
  entry(
    lib,
    "old-fact",
    { name: "old-fact", description: "d", as_of: "2026-02-01" },
    "See `src/a.ts`.",
    "README.md",
  );
  entry(
    lib,
    "fresh-fact",
    { name: "fresh-fact", description: "d", as_of: "2026-04-01" },
    "See `src/a.ts`.",
    "README.md",
  );
  entry(
    lib,
    "still-true",
    { name: "still-true", description: "d", as_of: "2026-02-01" },
    "See `src/b.ts`.",
    "README.md",
  );
  entry(
    lib,
    "moved-fact",
    { name: "moved-fact", description: "d", as_of: "2026-02-01" },
    "In src/gone.ts there.",
    "README.md",
  );
  entry(
    lib,
    "abs-fact",
    { name: "abs-fact", description: "d", as_of: "2026-02-01" },
    "At " + join(top, "src/a.ts") + " too.",
    "README.md",
  );
  entry(
    lib,
    "nowhere",
    { name: "nowhere", description: "d", as_of: "2026-02-01" },
    "At `" + join(outside, "x.ts") + "`.",
    "README.md",
  );
  const entries = loadEntries([{ kind: "workdir", dir: lib }]);
  const g = await checkStale(entries, { workdirRepo: await indexRepo(top, lib), scratch: /^$/ });
  const by = (n: string) => g.items.find((i) => i.path.includes("/" + n + "/"));
  assertStringIncludes(by("old-fact")!.reason, "1 cited path(s) changed since as_of 2026-02-01");
  assertStringIncludes(by("old-fact")!.detail!.join("\n"), "change a");
  assertStringIncludes(by("abs-fact")!.detail!.join("\n"), "change a");
  assertStringIncludes(by("moved-fact")!.reason, "no longer exist");
  assertStringIncludes(by("moved-fact")!.detail!.join("\n"), "drop gone");
  assertStringIncludes(by("nowhere")!.reason, "cannot tell");
  assertEquals(by("fresh-fact"), undefined, "a change BEFORE as_of is not stale");
  assertEquals(by("still-true"), undefined, "a file untouched since as_of is not stale");
});

Deno.test("dates: missing, malformed, future and implausibly old as_of are reported; a sane one is not", () => {
  const lib = tmp();
  entry(lib, "no-date", { name: "no-date", description: "d" }, "x", "README.md");
  entry(
    lib,
    "bad-date",
    { name: "bad-date", description: "d", as_of: "last week" },
    "x",
    "README.md",
  );
  entry(lib, "future", { name: "future", description: "d", as_of: "2026-12-01" }, "x", "README.md");
  entry(
    lib,
    "ancient",
    { name: "ancient", description: "d", as_of: "2025-06-09" },
    "x",
    "README.md",
  );
  entry(lib, "fine", { name: "fine", description: "d", as_of: "2026-09-20" }, "x", "README.md");
  // A day ahead is how a UTC date looks from a machine behind it — flagged until 2026-10-02, when this
  // system library spent an evening reporting three correct entries as "in the future".
  const ahead = (() => {
    const d = new Date(NOW + 86_400_000);
    const p = (n: number) => String(n).padStart(2, "0");
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  })();
  entry(
    lib,
    "ahead-by-a-day",
    { name: "ahead-by-a-day", description: "d", as_of: ahead },
    "x",
    "README.md",
  );
  // AN ENTRY WITH NO `as_of` IS NOW EVERY ENTRY'S PROBLEM, not one file name's (card
  // t20261108-193153-57a1): the date is a MAINTENANCE claim and is required of all of them, so this row
  // moved from "not flagged" to the flagged list above (`no-date`), and the case that used to say "a
  // SKILL needs no as_of" is pinned as a SECOND undated entry being reported.
  entry(lib, "also-no-date", { name: "also-no-date", description: "d" }, "x", "AGENT.md");
  const g = checkDates(loadEntries([{ kind: "user", dir: lib }]), NOW);
  const flagged = g.items.map((i) => i.path.split("/").at(-2)).sort();
  assertEquals(flagged, ["also-no-date", "ancient", "bad-date", "future", "no-date"]);
  assertStringIncludes(g.items.find((i) => i.path.includes("ancient"))!.reason, "implausibly old");
});

Deno.test("duplicates: a name in two roots says which wins; a similar pair is flagged, an unrelated one is not", () => {
  const g = tmp(), w = tmp();
  entry(
    g,
    "shared-name",
    { name: "shared-name", description: "Deploying the widget service" },
    "x",
  );
  entry(
    w,
    "shared-name",
    { name: "shared-name", description: "Deploying the widget service here" },
    "x",
  );
  entry(g, "rotating-kafka-certificates", {
    name: "rotating-kafka-certificates",
    description: "Rotating the kafka broker TLS certificates without downtime",
  }, "# Rotating kafka broker certificates\n# The truststore trap");
  entry(w, "kafka-certificate-rotation", {
    name: "kafka-certificate-rotation",
    description: "Kafka broker TLS certificate rotation, truststore first",
  }, "# Kafka certificate rotation\n# Truststore before keystore");
  entry(g, "baking-sourdough", {
    name: "baking-sourdough",
    description: "Feeding a starter and proofing dough",
  }, "# Hydration");
  entry(w, "tuning-postgres-vacuum", {
    name: "tuning-postgres-vacuum",
    description: "Autovacuum thresholds for big tables",
  }, "# Bloat");
  const roots: LibRoot[] = [{ kind: "user", dir: g }, { kind: "workdir", dir: w }];
  const r = checkDuplicates(loadEntries(roots));
  const same = r.items.find((i) => i.reason.startsWith("the name shared-name"));
  assert(same, "same name in two roots");
  assertStringIncludes(same.reason, "the workdir entry wins");
  const near = r.items.filter((i) => i.reason.startsWith("similar"));
  assertEquals(near.length, 1, near.map((i) => i.path).join("; "));
  assertStringIncludes(near[0].path, "kafka");
});

Deno.test("wrong root: a user-library entry citing one repo densely is flagged with that repo; a general one is not", async () => {
  const top = await citedFileRepo();
  write(join(top, "src/c.ts"), "c\n");
  write(join(top, "docs/guide.md"), "g\n");
  await gitIn(top, ["add", "-A"]);
  await gitIn(top, ["commit", "-qm", "more"]);
  const g = tmp();
  entry(
    g,
    "about-this-repo",
    { name: "about-this-repo", description: "The repo's traps" },
    "Edit `src/a.ts`, then `src/b.ts`; `src/c.ts` holds the rest, and `docs/guide.md` says why.",
  );
  entry(
    g,
    "general-advice",
    { name: "general-advice", description: "Verify before claiming" },
    // Three citations of the repo, but in 7.6 KB of general text: 0.39 per KB, under the line.
    "Run the test, watch it fail, then fix. ".repeat(200) +
      "E.g. `src/a.ts`, `src/b.ts`, `src/c.ts`.",
  );
  const idx = await indexRepo(top, join(top, ".loom", "library"));
  const r = checkWrongRoot(loadEntries([{ kind: "user", dir: g }]), [idx]);
  assertEquals(r.items.map((i) => i.path.split("/").at(-1)), ["about-this-repo"]);
  assertStringIncludes(r.items[0].reason, top);
  // Since 2026-10-01 a per-workdir library is not read, so the advice names no path inside the repo:
  // a repo-scoped entry is offered a NAMED root (a mount, the only project-scoped library) instead.
  assertStringIncludes(r.items[0].action, "NAMED library root");
});

Deno.test("not read lately: counts a mention in ANY tool call (read, sh cat), not in prose, and within the window", async () => {
  const lib = tmp(), sessions = tmp();
  for (
    const n of ["read-by-readlib", "read-by-cat", "read-long-ago", "only-in-prose", "never-named"]
  ) {
    entry(lib, n, { name: n, description: "d" }, "x");
  }
  const call = (at: number, code: string) =>
    JSON.stringify({
      role: "assistant",
      at,
      content: "",
      tool_calls: [{
        id: "1",
        type: "function",
        function: { name: "repl_run", arguments: JSON.stringify({ code }) },
      }],
    });
  const lines = [
    call(NOW - DAY, 'await readLib("/x/.loom/library/read-by-readlib")'),
    call(NOW - 2 * DAY, "return (await sh('cat ~/.loom/library/read-by-cat/README.md')).stdout"),
    call(NOW - 60 * DAY, 'await read(".loom/library/read-long-ago/README.md")'),
    JSON.stringify({ role: "user", at: NOW, content: "only-in-prose is a fine entry" }),
    JSON.stringify({
      role: "assistant",
      at: NOW,
      content: "I will read only-in-prose next",
      tool_calls: [],
    }),
    call(NOW, 'await read("never-named-but-longer/x")'), // a longer token is not the name
  ];
  write(join(sessions, "run-1", "trace", "trace.jsonl"), lines.join("\n") + "\n");
  const g = await checkNotRead(loadEntries([{ kind: "workdir", dir: lib }]), [sessions], 30, NOW);
  const flagged = g.items.map((i) => i.path.split("/").at(-1)).sort();
  assertEquals(flagged, ["never-named", "only-in-prose", "read-long-ago"]);
  assertStringIncludes(
    g.items.find((i) => i.path.endsWith("read-long-ago"))!.reason,
    "last 2026-07-29",
  );
});

Deno.test("broken references: every unresolved library mention is listed with where it is; resolved ones are not", async () => {
  const top = await citedFileRepo();
  const home = tmp();
  // THE FIXTURE'S OWN NAMES KEEP THE OLD WORD ON PURPOSE: `in-global` is the NAME OF AN ENTRY under
  // `~/.loom/library`, and a fixture is data - renaming it would only move the same letters about. The
  // REPORT's vocabulary is what changed (`--json`'s `roots[].kind` is `user`, and so is `RefCtx`).
  const userLib = join(home, ".loom", "library");
  const wroot = join(top, ".loom", "library");
  const system = join(top, "loom", "library");
  entry(
    userLib,
    "in-global",
    { name: "in-global", description: "d" },
    "see ~/.loom/library/not-in-global too",
  );
  entry(wroot, "in-workdir", { name: "in-workdir", description: "d" }, "x");
  entry(system, "in-system", { name: "in-system", description: "d" }, "x");
  write(
    join(top, "docs/notes.md"),
    [
      "ok: `.loom/library/in-workdir`, `~/.loom/library/in-global/README.md`, `loom/library/in-system`",
      "ok: `" + home + "/.loom/library/in-global`",
      "bad: `.loom/library/pdf` and `$HOME/.loom/library/gone-global`",
    ].join("\n"),
  );
  write(
    join(top, "tests/t.ts"),
    'new URL("../loom/library/in-system/", import.meta.url); "../loom/library/no-such"',
  );
  await gitIn(top, ["add", "-A"]);
  await gitIn(top, ["commit", "-qm", "refs"]);
  const roots: LibRoot[] = [
    { kind: "system", dir: system },
    { kind: "user", dir: userLib },
    { kind: "workdir", dir: wroot },
  ];
  const g = checkBrokenRefs(await referenceFiles(top, roots), {
    home,
    workdir: top,
    system,
    user: userLib,
    workdirRoot: wroot,
  });
  const got = g.items.map((i) => i.path).sort();
  assertEquals(
    got,
    [
      join(userLib, "gone-global"),
      join(userLib, "not-in-global"),
      join(system, "no-such"),
      join(wroot, "pdf"),
    ].sort(),
  );
  assertStringIncludes(g.items.find((i) => i.path.endsWith("/pdf"))!.reason, "docs/notes.md:3");
});

Deno.test("front matter: missing name, missing description and an over-long description; a good one passes", () => {
  const lib = tmp();
  entry(lib, "no-name", { description: "d" }, "x");
  entry(lib, "no-desc", { name: "no-desc" }, "x");
  entry(lib, "long-desc", { name: "long-desc", description: "w".repeat(351) }, "x");
  entry(lib, "just-right", { name: "just-right", description: "w".repeat(350) }, "x");
  const g = checkFrontMatter(loadEntries([{ kind: "workdir", dir: lib }]));
  const by = (n: string) =>
    g.items.filter((i) => i.path.includes("/" + n + "/")).map((i) => i.reason);
  assertStringIncludes(by("no-name").join(), "no name");
  assertStringIncludes(by("no-desc").join(), "no description");
  assertStringIncludes(by("long-desc").join(), "351 chars");
  assertEquals(by("just-right"), []);
  assertEquals(g.items.length, 3);
});

Deno.test("citedPaths: code paths and bare code files, not URLs, ratios, placeholders or library paths", () => {
  const got = citedPaths(
    "Edit `loom/doctor.ts` and tests/x_test.ts, see compact_test.ts; not https://a.b/c, 2/3, <root>/README.md, " +
      "~/.loom/library/foo, or loom/library/bar.",
  );
  assertEquals(got.sort(), ["compact_test.ts", "loom/doctor.ts", "tests/x_test.ts"]);
});

Deno.test("loom --doctor: the roots, and the workdir root is <cwd>/.loom/library", async () => {
  // A human run's loom folder is the cwd's, and the doctor reports what that run would be told. From
  // <repo>/.loom/worktrees/<name> that is the worktree's own (empty) root, not the repo's.
  const top = await citedFileRepo();
  const home = tmp();
  entry(join(top, ".loom", "library"), "proj", { name: "proj", description: "d" }, "x");
  const wt = join(top, ".loom", "worktrees", "wt");
  Deno.mkdirSync(join(wt, ".loom", "library"), { recursive: true });
  const main = fromFileUrl(new URL("../loom/main.ts", import.meta.url));
  const r = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", main, "--doctor"],
    cwd: wt,
    env: childEnv({ HOME: home }),
    stdout: "piped",
    stderr: "piped",
  }).output();
  assertEquals(r.code, 0, new TextDecoder().decode(r.stderr));
  // THE MACHINE-READABLE FORM IS A FILE, NOT STDOUT (2026-10-05): every run writes
  // <workdir>/.loom/doctor/report.json, and the report for a person goes to the screen. Nothing parses
  // stdout any more, here or in the packaging gate.
  const j = JSON.parse(
    await Deno.readTextFile(join(wt, ".loom", "doctor", "report.json")),
  ) as {
    roots: { kind: string; dir: string; entries?: number }[];
    entries?: number;
    userLibrary: { path: string | null };
  };
  assertEquals(
    await Deno.realPath(j.roots.find((x) => x.kind === "workdir")?.dir ?? ""),
    await Deno.realPath(join(wt, ".loom", "library")),
    "the workdir root is the CWD's — never a project library above it",
  );
  // AND THE ROOT THE FLAGS CALL 'the user library' IS THE ONE report.json CALLS `user` (2026-10-05): the word
  // `global` retired with `--global-root`, and a person reading the answer must not meet it describing this
  // root. The literals below are the SHAPE OF THE ANSWER, which is what the rename is about.
  assertEquals(
    j.roots.map((r) => r.kind),
    ["system", "user", "workdir"],
    "the three root kinds are system, user and workdir, in that order",
  );
  assertEquals(j.roots.some((r) => r.kind === "global"), false, "and nothing says global any more");
  assertEquals(
    j.userLibrary.path,
    await Deno.realPath(join(home, ".loom", "library")),
    "the userLibrary field names the root the flags call 'the user library'",
  );
  // PER-ROOT COUNTS, not one total (2026-10-05): the packaging gate reads the SYSTEM root's number, and
  // a total that mixed three roots would let a binary with NO library of its own pass on somebody's
  // personal entries. The workdir root here is empty, which is what makes that visible.
  assertEquals(j.roots.find((r) => r.kind === "workdir")?.entries, 0);
  assertEquals(typeof j.entries, "number");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
