import type { ChatMessage } from "./providers/types.ts";
import { AGENT_FILE, ENTRY_FILE_SET, ENTRY_FILES, README_FILE } from "./entry_files.ts";
import { parse } from "@std/yaml";
// The LIBRARY — what a workdir teaches an agent, discovered from the filesystem.
//
// The harness does almost nothing here. There are TWO roots, each an entry in its own right:
//
//   <system>/README.md          loom's own, or ASD's CANDIDATE — addressed by path, never copied
//   ~/.loom/library/README.md   the user's, across every workdir. Starts EMPTY.
//
// **THERE IS NO PER-WORKDIR ROOT** (Xiaohu, 2026-10-01; the spec is
// `tracking:one-library-and-sessions-instead-of-workspaces`). The library is
// KNOWLEDGE, and knowledge compounds only when a fact learned in one project is there for the next: five
// clones of related repos gave five divergent libraries, while the benefit that would justify such a
// root — a project's own knowledge committed with the project — is not available here, since this repo
// GITIGNORES `.loom/` entirely.
//
// **THE USER LIBRARY IS THE ONE WRITABLE ROOT, AND `--library` NAMES IT** (Xiaohu, 2026-10-05). There
// are two roots and no third: the SYSTEM ROOT, which is read-only and is never what a flag points at,
// and the USER library, which every run is told to write to and which is `~/.loom/library` unless
// `--library PATH` says otherwise. Naming one REPLACES the default rather than stacking another root
// beside it - ONE user library at a time - and that is what an isolated run is now made of:
// `--no-global-update` retired with this change, because a run that names its own user library cannot
// see the machine's, which was the whole of what the flag bought.
//
// **A SUB-AGENT INHERITS ITS PARENT'S USER LIBRARY**, the same path, writable - not an extra root beside
// the personal one. `<loomDir>/library` belongs to the LOG folder and names no library.
//
// **A WRITABLE USER LIBRARY IS A REQUIREMENT.** The directory is created when it is absent (`ensureUser// Library`), and when it cannot be written the run says so in ONE line naming the path and what to do
// about it, rather than proceeding with a destination the prompt promises and the sandbox refuses.
//
// **THE LAYOUT IS THE AGENT'S CALL, NOT A RULE** (Xiaohu, 2026-10-01). No code enforces a folder per
// project and nothing enumerates one: the personal root is a TREE, and the agent groups an entry under a
// project folder when that helps and leaves it at the top level when the entry holds wherever it works.
// A taxonomy the harness imposes would be wrong exactly where it matters — only the writer knows whether
// what it just learned belongs to one project or to all of them — and the entry's `description` is what
// decides whether a later run reads it at all.
//
// **ONE ENTRY FILE, AND IT IS CALLED `README.md`** (owner, 2026-11-08; card `t20261108-193153-57a1`).
// An entry is a folder holding a `README.md`: what it is and how to USE it, read by a person and by an
// agent, because an agent using an entry is using it. The two names this replaced asserted a TYPE in a
// file name — this one a procedure, that one a fact — and the boundary between those two is blurred in
// the entries themselves: a procedure accretes the facts it was run against, and a fact often arrives
// with the procedure that proved it. So the name sometimes asserted a FALSE type, and an agent
// selecting on it ("stuck, so read a memory; doing this, so read a skill") was misled by the very thing
// it selected on. GitHub has one word for the file that introduces a folder, and there is no reason for
// this library to invent a second.
//
// **`description` CARRIES THE SELECTION JOB THE FILE NAME USED TO DO, and that is why it must read as
// WHEN TO READ the entry** — the sentence an entry could always have written, now the only one that
// says what kind of thing the reader is picking up. `tools/description_gate.ts` is the enforceable
// form of it; a description that is a title is a description that selects nothing.
//
// **`as_of` IS REQUIRED ON EVERY ENTRY** (owner, 2026-11-08), and it is a MAINTENANCE claim: the date
// the person who maintains the entry last checked it and still agreed with it. It used to be demanded
// only of a fact, on the argument that a fact can go stale; the owner's answer is that a procedure goes
// stale the same way, and a dated entry can at least be re-read on evidence. Nothing here invents a
// date: `tools/entry_file_gate.ts` refuses an entry with none, and the migration that introduced the
// rule filled the gaps from each file's own mtime.
//
// **Still no `kind:` field, and now for a plainer reason.** A front-matter type was proposed and
// rejected before the rename: Xiaohu's counter-example is that a skill expires too — "we were using k8s
// and then migrated to ExampleCluster" — so type predicts nothing about staleness, which was the only
// thing it was supposed to buy. Nothing declares one and nothing reads one, so requiring one would be a
// field with no writer and no reader.
//
// **No special case for the top.** A folder is an entry at every level, so the top of each tree is
// just an entry whose body points at its children.
//
// **THEY WERE ALWAYS ONE MECHANISM**, which is why the module and the tree are both called a LIBRARY —
// and why one file name is enough. The old pair shared every part of the mechanism (found the same way,
// listed the same way, read with the same verb) and differed only in the word, which is the whole of
// what the rename retired.
//
// **The system tree is READ WHERE IT LIES.** A copy under `~/.loom/library` would be a machine-global
// mutable directory in the middle of a prompt-optimization loop. Two consequences, and the second is the
// one that matters most:
//
//   - a forgotten `deno task install` meant a run read the PREVIOUS tree, so an edited skill looked
//     like a skill that changed nothing — a stale measurement indistinguishable from a real result;
//   - two concurrent rollouts carrying DIFFERENT candidate trees clobbered each other, so the design
//     could not evaluate two libraries at once on one machine at any level of care.
//
// Passing the path removes both: each rollout points at its own tree, nothing is shared, and editing
// `loom/library/` takes effect on the next run. What it costs is that the system tree is only as
// readable as the sandbox allows — so whoever spawns a repl must grant it (`readAlso` in `rollout.ts`),
// or the prompt would name a root the agent cannot open, which is the one failure this file exists to
// prevent.
//
// **loom names the roots and stops.** No index is generated and no front matter is parsed here: the
// prompt carries paths, and the agent reads a root and follows it to whichever child it names. So the
// section's length does not depend on how many skills exist, and adding one needs no harness change.
//
// **THERE IS NO VERBATIM MEMORY SECTION.** "Always relevant" does not distinguish a memory from a
// skill: a memory is chosen the same way a skill is, by reading a description that says when it matters.
// Pasting one also makes the unbounded thing in the prompt the thing nobody can see growing — paid on
// every request, forever, and stale in silence. Memory is an entry like any other, found and read.
import { type HomeArg, homeOf } from "./home.ts";
import { frontMatter as readFrontMatter, frontMatterList } from "./front_matter.ts";
import { join, resolve } from "@std/path";
import { rootPath } from "./root.ts";

/**
 * A tree's own entry, pasted (the system tree) or named the other two. A tree explains itself in the same
 * file every entry uses — its `README.md`, which says what the tree is and how to use it.
 */
const ROOT = README_FILE;
/**
 * The file names an entry may use, in the order tried.
 *
 * `README.md` first: it is an entry's OWN file, the one to read first, so it leads when a folder holds
 * both. `AGENT.md` is the second and is only ever beside CODE — the file to read before CHANGING
 * something — which is why a library root's listing rarely shows one (`loom/library/AGENT.md` is the
 * system tree's own, about changing the tree).
 *
 * A folder holding BOTH is legitimate, and both are read and listed: a library folder that is also a
 * place where code lives keeps its `AGENT.md` beside its `README.md`, and the two answer different
 * questions ("use this" and "change this"). Neither is dropped for the other's sake — a version that
 * let the first match win silently dropped the second file, which from the repl was indistinguishable
 * from a folder that had never had one.
 */
// ONE LIST, TWO NAMES (`search.ts` has the same set for a different question: which FILES are entries at
// all). `AGENT.md` sits beside the code it is about, so it rarely appears in a library root's listing - it
// is here because the TYPE has to admit every name the doctor and the search accept.
/** The personal default, as PROSE: the one place the prompt names a path it did not resolve. */
const DEFAULT_USER_LIBRARY_NOTE = "~/.loom/library";

/**
 * The system root, as it lies in THIS build — the default for `--library`.
 *
 * It lives under `loom/` so it travels with the code, and every layout reads it IN PLACE: a checkout,
 * `deno install`, and the shipped bundle, whose tarball carries `loom/library/` with the files the
 * tree's PROGRAMS need beside it (`tools/package.ts` `RUNTIME_FILES`).
 *
 * NOTHING COPIES IT AT RUN TIME, and nothing writes beside it. The one copy a build makes happens AT BUILD
 * TIME, and since 2026-12-11 (card 212f) it is a copy of THIS TREE: `tools/library_embed.ts` `stageLibrary`
 * writes every folder - the entries and the programs, with nothing fetched and no pin - into the stage, and
 * the tarball carries `loom/library/TREE.json` (the file list and one digest) so a bundle can prove what it
 * holds. So this path holds the same tree in a checkout and in a tarball, and no runtime - here or in a
 * child those programs are started from - ever reaches the network.
 *
 * THAT IS THE WHOLE REQUIREMENT, and it is not a detail: the tree holds PROGRAMS — an agent starts
 * `loom/library/file-viewer/viewer_mcp.ts` with `deno run`, and the task board's and the app server's
 * the same way — and a child process can only open paths that are real on disk. A path inside a `deno
 * compile`d artifact's embedded filesystem is readable by the artifact's own Deno and by nothing it
 * SPAWNS, which is what once cost the file viewer and both servers a `Module not found` on a release,
 * and why this constant used to travel through `./system_library.ts` to name a copy written at install
 * time. No artifact of that shape ships (`docs/release.md`), so this is the path on disk — and it must
 * stay one: a build that puts the tree where a second process cannot open it breaks every server the
 * agent launches, silently.
 */
export const BUILTIN_DIR = rootPath("loom/library/");

/**
 * THE ENTRY A TASK READS FIRST: advice for a run whose first message is the whole job and nobody will answer.
 * A task is what a run with a TIME LIMIT is, on either front end — CLI task mode always has one, `loom acp`
 * when the client sets one — so both put `taskEntryRead` in the root's opening (`AgentWorker.#opening`), and
 * an interactive session reads nothing.
 */
const TASK_ENTRY = "unattended-task";

/** The opening call that reads `TASK_ENTRY` — or none when this system library lacks it (a candidate under evaluation
 * may), or when `history` already made this very call (a resumed or loaded conversation: once per conversation). */
export function taskEntryRead(
  systemLibraryDir: string = BUILTIN_DIR,
  history: ChatMessage[] = [],
): string[] {
  // Only where the repl's FIRST library root IS this system root (`libraryRoots` lists it only when it has a root
  // README), so `loom.libraries[0]` below can only mean it.
  if (!hasRoot(systemLibraryDir)) return [];
  const entry = join(systemLibraryDir, TASK_ENTRY);
  try {
    if (Deno.statSync(join(entry, "README.md")).isFile) {
      // ADDRESSED FROM THE SYSTEM ROOT the repl was given (`loom.libraries[0]`, `libraryRoots`), never by this
      // install's absolute path: the bytes are then the same on every machine, which the prompt cache needs.
      // The entry's README FILE, not its folder: a folder's read opens with a line naming its absolute path.
      const call = `return await read(loom.libraries[0] + ${
        JSON.stringify("/" + TASK_ENTRY + "/README.md")
      });`;
      const made = history.some((m) =>
        m.tool_calls?.some((c: { function: { arguments: string } }) => {
          try {
            return JSON.parse(c.function.arguments).code === call;
          } catch {
            return false;
          }
        })
      );
      return made ? [] : [call];
    }
  } catch { /* absent */ }
  return [];
}

/**
 * The personal root: every workdir on this machine sees it, and it is the ONE library an entry is kept
 * in.
 *
 * It used to start empty and stay unreachable — loom never wrote it, and it lay outside every repl's
 * `--allow-write`, so a personal skill was something only a person put there. That is not what it is any
 * more: with ONE library it is the root every run is told to write to (`writeAlso` in `rollout.ts`), and
 * `--no-global-update` is the switch that denies an agent that write — by `--deny-write`, which outranks
 * `--allow-write`, rather than by leaving the path out of the grant list.
 *
 * `undefined` when there is no HOME (`home.ts`): no home, no root. `home` is whose: omitted, this
 * process's HOME; `null`, nobody's (`HomeArg`).
 */
export function globalDir(home?: HomeArg): string | undefined {
  const h = homeOf(home);
  return h === undefined ? undefined : join(h, ".loom", "library");
}

/**
 * Is there a tree at this root? Cheapest honest check: its ROOT file is readable.
 *
 * Used to decide whether to NAME a root, because naming one that is not there costs the agent a turn
 * to discover (AGENTS.md: the surface the agent is told about must equal the surface it has).
 */
export function hasRoot(dir: string | undefined): boolean {
  if (!dir) return false; // no HOME: `globalDir()` is undefined, and an absent root has no tree
  try {
    Deno.statSync(join(dir, ROOT));
    return true;
  } catch {
    return false;
  }
}

/**
 * A root's `README.md`, front matter stripped, or empty.
 *
 * The front matter goes because it is metadata for a LISTING — `name` and `description` are how a
 * sibling gets chosen — and this file is not being listed, it is being pasted in. Keeping it would
 * spend tokens telling the agent the name of the thing it is already reading.
 */
function readRoot(dir: string): string {
  try {
    const body = Deno.readTextFileSync(join(dir, ROOT));
    // `---` … `---` only when it opens the file, so a horizontal rule further down is left alone.
    const m = body.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
    return (m ? body.slice(m[0].length) : body).trim();
  } catch {
    return "";
  }
}

/**
 * `name` and `description` out of YAML front matter — the ONE reader (`frontMatter` in
 * `loom/front_matter.ts`): `@std/yaml`, plus the two things YAML does not do, finding the block and
 * putting a scalar back as the one line a listing has room for.
 *
 * A YAML PARSER IS THE DEPENDENCY WORTH HAVING, because the same bytes are read here, by `search` and by
 * `--doctor`: with escapes in a quoted value, three hand-rolled readers disagreed — the backslashes stayed
 * in. One parser is the tail; three is the dog.
 */
function frontMatter(
  body: string,
): { name?: string; description?: string; as_of?: string } {
  const fm = readFrontMatter(body) ?? {};
  return { name: fm.name, description: fm.description, as_of: fm.as_of };
}

/**
 * THE FIELDS THIS TREE DECLARES, AND THE GUARD THAT A `deno fmt` HAS NOT EATEN ONE — every entry file must
 * still carry the fields it declares after the formatter has been over it. Two callers, ONE predicate: the
 * suite (`tests/library_front_matter_guard_test.ts`) and a commit (`tools/entry_front_matter.ts`, which
 * `tools/hooks/pre-commit` runs BEFORE it applies fmt).
 *
 * MEASURED 2026-10-19, the whole trap as three readings of one file (card `t20261019-121452-8e5a`): a
 * `description` holding a bare `: ` makes `deno fmt --check` red on the bytes as written; `deno fmt` then
 * INDENTS the key that follows under that description, and `--check` prints `Checked 1 file` from there; and
 * the reader above, answering through `lineFields` because the block is STILL not YAML, skips the indented
 * line — so `as_of` is gone, `frontMatter()` returns `name` and `description` alone, and nothing in the
 * pipeline says so. The pre-commit hook APPLIES fmt, so the one red reading is the one a writer never sees.
 * The guard therefore cannot live at `fmt --check`; it judges the bytes fmt would leave, which is the only
 * form a committed entry has.
 *
 * WHAT IT REQUIRES, AND WHAT IT DELIBERATELY DOES NOT:
 *
 *  - `name` and `description`, non-empty. They are the two fields a listing line shows.
 *  - EVERY field of `FRONT_MATTER_FIELDS` THAT THE BLOCK DECLARES must come back non-empty. `as_of` is the
 *    mechanism's casualty — the field `deno fmt` eats when a description holds a bare `: ` — so a declared
 *    one that vanishes is what this exists for.
 *  - `as_of` must be DECLARED by EVERY entry (owner, 2026-11-08), the one place "required" is true. It is a
 *    MAINTENANCE claim — the date the person who maintains the entry last checked it and still agreed with
 *    it — so a timeless principle carries a date too, and a procedure goes stale exactly as a fact does.
 *    Before the rename it was demanded only of the file whose name called the entry a fact; with one file
 *    name there is no kind left to exempt. Measured on this tree 2026-11-08: 694 entry files, 24 of them
 *    had never had one, and the migration filled those from each file's own mtime rather than inventing a
 *    date.
 *  - the block must PARSE as YAML rather than come back through `lineFields`. This is what makes the shape
 *    above red BEFORE fmt has touched it, and it is the part the card's prescription misses: `lineFields`
 *    recovers every field from the unindented form, so a field-presence rule alone PASSES the file as
 *    written — measured, stage one below — and the very next fmt run is what turns "the salvage reader is
 *    answering" into "the field is gone".
 *  - `kind` is NOT required, and that is a decision rather than an omission. Nothing declares one (measured
 *    2026-10-19: 0 of the 481 entry files in both roots) and nothing reads one — `kind` in
 *    `tools/library_inventory.ts` included. A field with no writer and no reader cannot be required; a file
 *    that declares one must carry it back, which is the rule above and not a second rule. The rename did
 *    not add one: it REMOVED the place a kind used to live (the file name), and `description` carries the
 *    selection job instead.
 *  - `keywords` is NOT in `FRONT_MATTER_FIELDS`, and that is the same distinction: that list is the
 *    ONE-LINE fields, and `frontMatter` answers a list with the empty string — so the "declared and comes
 *    back empty" rule would red every entry that uses the field. `keywords` has its own reader
 *    (`frontMatterList`), its own two guards below (`keywordProblems` — a word repeated inside the field,
 *    and a copy of the entry's own `name`) and no requirement that an entry declare one.
 *  - a LONG description is NOT this guard's business, and that is the other decision. 500 characters is
 *    LOUD: it is on every listing line, and `loom/doctor_library.ts` already refuses one over
 *    `MAX_DESCRIPTION` with a test of its own. This guard's subject is SILENT loss, so the one shape rule it
 *    carries is that a declared field comes back on ONE line — `front_matter.ts`'s own contract is "a field
 *    is one line in a listing", and a `|` block scalar would break the listing rather than the read.
 */
export const FRONT_MATTER_FIELDS = ["name", "description", "as_of", "kind"] as const;

/**
 * The block's own text — THE SAME BOUNDARY `front_matter.ts` reads, written a second time on purpose. That
 * module exports the reader and not its boundary, and the question here ("did the reader PARSE this block,
 * or salvage it?") is a question about the same bytes, which only the boundary can answer.
 */
const FM_BLOCK = /^---\r?\n([\s\S]*?)\r?\n---/;

/** A one-line key, AT ANY INDENTATION: `  as_of:` is exactly what an fmt'd description leaves behind. */
const FM_KEY = /^[ \t]*(name|description|as_of|kind)[ \t]*:/;

/**
 * Directories no walk here descends into, BY NAME, and the list is deliberately one name long.
 *
 * `probes` is where an entry keeps the INPUTS to a measurement instead of entries, and the tree says so
 * itself (`hand-rolled-vs-the-real-thing/README.md`: the probes and their inputs are in `probes/`, moved
 * there from a session tmpdir that would have swept them). One of them is malformed ON PURPOSE —
 * `probes/probe-fm3/three/README.md`, whose `description` is the exact bytes a 2026-10-09 audit quotes — and a
 * guard that reds on a fixture is a guard somebody switches off. What it costs is said rather than hidden: a
 * real entry under a folder named `probes` is not read by this. `tools/description_gate.ts` and
 * `tools/entry_file_gate.ts` carry the same one-name exemption, for the same reason.
 */
export const NOT_ENTRIES: ReadonlySet<string> = new Set(["probes"]);

/**
 * WHAT IS WRONG WITH AN ENTRY'S `keywords:` — one line per finding, `[]` for a field that is fine.
 *
 * AN AGENT MAY USE A KEYWORD TO STRENGTHEN RANKING, AND THAT IS THE FIELD'S JOB. `keywords` weighs 4 against
 * the body's 1, so a subject word MAY repeat the prose: that repetition is exactly how the entry the word is
 * ABOUT outranks an entry that merely mentions it in passing (presence / heartbeat / liveness / 心跳 are one
 * subject, and an entry about presence may carry all four). The stricter rule this replaced — "a keyword must
 * not appear in the body" — never shipped, and it is WRONG for the same reason: it forbids the one thing the
 * field is for. Do not reinstate it.
 *
 * TWO GUARDS, AND NO THIRD ONE:
 *
 *  - (a) NO REPEAT INSIDE THE FIELD. `心跳, 心跳` is one word written twice: it adds no rank over the single
 *    entry, so the field is longer and says less. An EXACT repeat never reaches here — `frontMatterList`
 *    folds it into one word, which is also what keeps BM25 from counting it twice — so what this guard
 *    catches is the repeat that differs only in CASE (`心跳, 心跳` is caught at read; `Heartbeat, heartbeat`
 *    is caught here, and it is the one that would have doubled the rank of a word said once).
 *  - (b) NO COPY OF THE ENTRY'S OWN `name`. The name already ranks at 6, above every keyword, and `search`
 *    matches the name's text anyway — so a keyword that IS the name adds no rank at all, and it is the one
 *    shape that looks like curation and does nothing. A word INSIDE the name is not the name: an entry called
 *    `relay-presence` may carry `presence`, because that is a word a reader types and the name only spells it
 *    as a fragment.
 *
 * Both are compared case-insensitively and trimmed, because that is how the ranking compares them.
 */
export function keywordProblems(name: string, keywords: readonly string[]): string[] {
  const problems: string[] = [];
  const said = new Set<string>();
  const title = name.trim().toLowerCase();
  for (const raw of keywords) {
    const word = raw.trim();
    const key = word.toLowerCase();
    if (key === "") continue;
    if (said.has(key)) {
      problems.push(
        'front matter: `keywords:` says "' + word +
          '" twice - one word once is the rule: a repeat adds no rank over the single entry and makes the' +
          " field longer while saying less",
      );
    }
    said.add(key);
    if (title !== "" && key === title) {
      problems.push(
        'front matter: `keywords:` says "' + word +
          "\", which is this entry's own `name` copied verbatim - the name already ranks above every keyword" +
          " and its text is matched anyway, so the copy adds no rank; a keyword is the word a reader would" +
          " type INSTEAD of the name",
      );
    }
  }
  return problems;
}

/**
 * What is wrong with ONE entry file's front matter, one line per finding — `[]` for an entry that is fine.
 *
 * `file` is the entry's own file name (`README.md` or `AGENT.md`), kept because a caller prints these
 * lines under the path they belong to; NO rule below reads it any more. The one that did demanded `as_of`
 * of an entry whose old name called it a fact, and `as_of` is now required of every entry.
 */
export function frontMatterProblems(body: string): string[] {
  const block = body.match(FM_BLOCK)?.[1];
  if (block === undefined) {
    return [
      "front matter: the file does not open with a `---` block, so `search` does not see it as an entry",
    ];
  }
  const fields: Record<string, string> = readFrontMatter(body) ?? {};
  const problems: string[] = [];

  let parsed = true;
  try {
    parse(block, { schema: "core" });
  } catch {
    parsed = false;
  }
  if (!parsed) {
    problems.push(
      "front matter is not YAML - a bare `: ` inside a value (a `description` is where it happens) is the " +
        "cause, and the value has to be QUOTED; `deno fmt` indents the keys under that description, and the " +
        "reader then drops every key it indented",
    );
  }

  if (!(fields.name ?? "").trim()) problems.push("front matter: `name` is missing or empty");
  if (!(fields.description ?? "").trim()) {
    problems.push("front matter: `description` is missing or empty");
  }

  const declared = new Set<string>();
  for (const line of block.split(/\r?\n/)) {
    const key = FM_KEY.exec(line)?.[1];
    if (key !== undefined) declared.add(key);
  }
  for (const field of FRONT_MATTER_FIELDS) {
    if (declared.has(field) && !(fields[field] ?? "").trim()) {
      problems.push(
        "front matter: `" + field +
          ":` is declared and comes back EMPTY - it is indented under the " +
          "description, which is what `deno fmt` leaves behind and what the reader skips",
      );
    }
  }
  // A KEYWORD STRENGTHENS RANKING, AND ONLY INTERNAL REPETITION IS WRONG — `keywordProblems` above carries
  // the argument. Both shapes of the field are read here, so a YAML list is judged exactly like a
  // comma-separated string.
  for (const problem of keywordProblems(fields.name ?? "", frontMatterList(body, "keywords"))) {
    problems.push(problem);
  }
  if ((fields.description ?? "").includes("\n")) {
    problems.push(
      "front matter: `description` comes back on more than one line, which is not one line in a listing",
    );
  }
  // `as_of` IS REQUIRED OF EVERY ENTRY, not of one kind of them (owner, 2026-11-08): it is the date the
  // person who maintains the entry last checked it and still agreed with it — a MAINTENANCE claim, so a
  // timeless principle carries a date too. The rule used to read `/^MEMORY\.md$/` and demanded it only
  // where the old name called the entry a FACT; with the name gone there is no "kind of entry" left to
  // exempt, and a procedure goes stale exactly as a fact does.
  if (!declared.has("as_of")) {
    problems.push(
      "front matter: no `as_of`, so nothing can tell when this entry was last checked — write the date " +
        "the person maintaining it last agreed with it (YYYY-MM-DD)",
    );
  }
  return problems;
}

/** One entry file a walk read, and what was wrong with it. */
export interface FrontMatterProblem {
  path: string;
  problems: string[];
}

/** What a walk READ as well as what it found: `checked` is what keeps an empty walk from passing as a clean one. */
export interface FrontMatterScan {
  roots: string[];
  checked: string[];
  problems: FrontMatterProblem[];
}

/**
 * EVERY ENTRY FILE UNDER EVERY ROOT, read with the reader above and judged by `frontMatterProblems`.
 *
 * RECURSIVE, because a root is a tree: a folder holding an entry file is an entry ("a category's own
 * `README.md` names its children") and is still descended into, since an entry may hold another beside it —
 * `~/.loom/library/loombot/` is both. Hidden directories are skipped (`.git`, an editor's junk) and so are the
 * names in `NOT_ENTRIES`; NOTHING ELSE IS PRUNED, because a name this walk skipped is a name an entry could
 * hide behind.
 *
 * A root that is absent or unreadable is not an error: `libraryRoots` already drops a system root that is not
 * there, and a machine with no user library is a normal machine.
 */
export function libraryFrontMatterProblems(roots: readonly string[]): FrontMatterScan {
  const checked: string[] = [];
  const problems: FrontMatterProblem[] = [];
  const walk = (dir: string): void => {
    let items: Deno.DirEntry[];
    try {
      items = [...Deno.readDirSync(dir)];
    } catch {
      return; // absent or unreadable: an empty tree is not an error
    }
    for (const e of items.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isDirectory) {
        if (!e.name.startsWith(".") && !NOT_ENTRIES.has(e.name)) walk(join(dir, e.name));
        continue;
      }
      if (!ENTRY_FILE_SET.has(e.name)) continue;
      const path = join(dir, e.name);
      let body: string;
      try {
        body = Deno.readTextFileSync(path);
      } catch {
        continue; // unreadable: nothing to judge
      }
      checked.push(path);
      const found = frontMatterProblems(body);
      if (found.length > 0) problems.push({ path, problems: found });
    }
  };
  for (const root of roots) {
    if (root) walk(root.replace(/\/+$/, "") || root);
  }
  return { roots: [...roots], checked, problems };
}

/**
 * One sub-entry — the FOUR fields a row carries, and nothing else. A child's body is never here: a row is
 * what a reader chooses BY, and a child's text is a second `read`.
 *
 * `as_of` is the empty string for a child whose front matter does not say (a README written before `as_of`
 * was required, or one from outside this tree) rather than a row that vanishes: the row is a fact about a
 * folder, and its date is a separate fact.
 */
export interface SubEntry {
  path: string;
  name: string;
  description: string;
  as_of: string;
}

/**
 * THE ENTRIES DIRECTLY UNDER `dir` — the ONE walker: the rows `read(<folder>)` prints, the rows the
 * prompt's `### The entries that ship with loom` section is built from, and the rows the public library
 * page renders under "In this entry" (`path · name · description · as_of`).
 *
 * IT WAS TWO FUNCTIONS, AND THAT WAS THE BUG (card `t20261108-222122-10d2`). `listEntries` answered "what
 * is an entry in this folder" one FILE per line, for the prompt and for the tools; this one answered it one
 * FOLDER per line, for `read(<folder>)`. Two walks, two granularities, two truths: a folder holding both
 * `README.md` and `AGENT.md` was TWO lines in every prompt and ONE row in a folder read. `listEntries` is
 * DELETED rather than kept as a caller: the tools that need FILE-level counts (`tools/library_tree.ts`,
 * `tools/library_inventory.ts`) expand a folder with their own `ENTRY_FILES` loop, because that is a
 * question about one folder's files and not a second answer to "what is an entry".
 *
 * A SUB-ENTRY IS A CHILD FOLDER HOLDING AN ENTRY FILE (`ENTRY_FILES`) — the same rule `search`'s `entryOf`
 * and the doctor walk by — so an asset folder beside an entry (`scripts/`, `fixtures/`) is not a row, and a
 * folder that holds an entry file IS one however little it says. ONE ROW PER FOLDER, never two, and
 * `README.md` — the entry's own file, first in `FOLDER_ENTRY_FILES` — is the one whose front matter names
 * it when a folder holds `AGENT.md` as well.
 *
 * ONE LEVEL, NEVER A TREE. A collection lists what is one step in; a deeper entry is reached by reading the
 * child, and that is also what keeps a listing from growing with the whole library instead of with the one
 * folder asked about. THE PROMPT'S SECTION DEPENDS ON THAT (it is built from these rows): its length grows
 * with the CATEGORIES under the system root, not with every leaf beneath them — a property `listEntries` was
 * capped for too, now a property of the walker itself, where nothing can un-cap it again.
 *
 * `as_of` is read out of the CHILD's own front matter, so a sub-entry revised after its parent still dates
 * itself; it is "" for a child whose front matter does not say (a README written before `as_of` was
 * required, or one from outside this tree) rather than a row that vanishes — the row is a fact about a
 * folder and its date is a separate fact. The PROMPT deliberately does not render it: one line each is
 * what tells near-identical names apart, and a maintenance date is not a selection word.
 *
 * The path is built from `dir` as given — pass an absolute directory and the rows are absolute, strings a
 * caller can hand straight back to `read`. A symlink is not followed (`isDirectory` is lstat's answer, not
 * stat's), which is the rule `search` walks by: a listing is not a way out of the sandbox.
 */
export function subEntries(dir: string): SubEntry[] {
  if (!dir) return [];
  const rows: SubEntry[] = [];
  let children: Deno.DirEntry[];
  try {
    children = [...Deno.readDirSync(dir)];
  } catch {
    return rows; // absent or unreadable: an empty tree is not an error
  }
  for (const child of children.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!child.isDirectory || child.name.startsWith(".")) continue;
    const path = join(dir, child.name);
    let body: string | undefined;
    for (const file of ENTRY_FILES) {
      try {
        body = Deno.readTextFileSync(join(path, file));
        break;
      } catch {
        continue; // not this name; try the next
      }
    }
    if (body === undefined) continue; // no entry file: an ASSET folder, not a sub-entry
    const fm = frontMatter(body);
    rows.push({
      path,
      name: fm.name || child.name,
      description: fm.description ?? "",
      as_of: fm.as_of ?? "",
    });
  }
  return rows;
}

/**
 * THE FILE A FOLDER IS READ THROUGH, IN ORDER, AND WHY THE ORDER IS THAT ONE.
 *
 * 1. `README.md` — how to USE it: our entry file, and the file the public library stores.
 * 2. `AGENT.md` — how to CHANGE it: our other entry file, the one beside the code it is about.
 * 3. the skill file, ASSEMBLED below — the industry convention another ecosystem's skill folder carries, so
 *    a folder a person downloaded is readable with no conversion. The ONE lateral case.
 *
 * OUR OWN TWO NAMES COME FIRST and the foreign one last: a folder that is one of ours must never be read
 * through a convention it does not keep, and the substitution is never silent — `read(<folder>)` names the
 * file it read in its first line, so a foreign skill folder cannot look like our own entry.
 *
 * THE MEMORY FILE IS DELIBERATELY NOT IN THE CHAIN. Third-party codebases do not carry it, so it would be a
 * fallback with no case to serve — and it is the one name this tree's gate keeps out of our own entries.
 *
 * The third name is ASSEMBLED from its stem and its extension because `tools/entry_file_gate.ts` forbids
 * that whole name in this tree's text: it is a RETIRED name of OURS, and here it is somebody else's
 * convention, which is exactly the distinction a comment cannot make to a grep.
 */
const SKILL_FILE = "SKILL" + ".md";

/** The files a folder is read through, in order. See above for why the order is that one. */
export const FOLDER_ENTRY_FILES: readonly string[] = [README_FILE, AGENT_FILE, SKILL_FILE];

/**
 * The prompt section: the system root's text, then the library roots.
 *
 * **No `workdir` parameter for READING, and that is the tell that the memory paste is gone.** It took
 * one only to read `.loom/README.md`. A root a caller NAMED is named by a RELATIVE path when it is the
 * workdir's own `.loom/library` — a repl runs with `cwd=workdir`, so an absolute path would say nothing
 * extra — and by its absolute path otherwise.
 *
 * `system` defaults to this build's tree; a rollout evaluating a candidate library passes its own.
 *
 * A NAMED root is named even when absent, because the sentence naming it is an instruction to CREATE it,
 * unlike the system one, where a missing tree means there is nothing to read. With no root named — the
 * default, and every human run — there is no workdir line at all: `~/.loom/library` is the library.
 *
 * Empty when there is nothing at all to say, so a workdir using none of this produces a
 * byte-identical prompt to one from before any of it existed.
 */
// READING AND LISTING AN ENTRY ARE TWO VERBS, NOT ONE TOOL (tracking:search-verb). `read(path)` reads an
// entry, and `search({ in: <its folder>, depth: 1 })` lists it and the entries directly under it. Both
// derive the listing from the filesystem per call, because a list written into a file goes stale silently
// (measured 2026-09-15: an entry sat unlisted for two and a half hours in its root's hand-written index).
// Verbs rather than mountable tools for a second measured reason: a lister the agent had to mount went
// uncalled across four GAIA trials, and loading one from outside the sandbox was denied.

/**
 * THE PERSONAL DEFAULT, as a sentence rather than a switch - the doc for `globalDir` above carries the
 * argument (Xiaohu: "我觉得不需要做隔离"). A run that must not touch the machine's library names its own with
 * `--library`, which REPLACES this path rather than sitting beside it, so a grant/deny switch over this
 * one would have nothing to decide.
 */

/**
 * The system root's placeholders, replaced with this agent's library roots: {{ROOTS}} with all of them as a
 * JS array body — `"<system>", "<global>"`, plus the root a CALLER named — for the search instruction,
 * {{GLOBAL}} {{WORKDIR}} with one path each.
 * An absent root takes its placeholder AND the space before it, so the command never names an empty path.
 * The named root may be relative (`.loom/library`, when the caller asked for the workdir's own): the
 * shell the agent greps from runs in its workdir.
 */
export function fillRoots(
  text: string,
  system: string,
  global: string | undefined,
  workdir: string | undefined,
): string {
  const put = (t: string, key: string, v: string | undefined) =>
    v === undefined
      ? t.replaceAll(" {{" + key + "}}", "").replaceAll("{{" + key + "}}", "")
      : t.replaceAll("{{" + key + "}}", v.replace(/\/+$/, ""));
  const clean = (v: string) => v.replace(/\/+$/, "");
  const roots = [system, global, workdir].filter((v): v is string => v !== undefined)
    .map((v) => JSON.stringify(clean(v))).join(", ");
  return put(
    put(put(text.replaceAll("{{ROOTS}}", roots), "SYSTEM", system), "GLOBAL", global),
    "WORKDIR",
    workdir,
  );
}
/**
 * THE USER LIBRARY THIS RUN READS AND WRITES: the path a caller NAMED (`--library`), else
 * `~/.loom/library`. ONE of them and never both, which is the 2026-10-05 rule - naming a library
 * REPLACES the personal default rather than stacking a second root beside it, and that replacement is
 * what gives an isolated run its isolation now that `--no-global-update` has retired.
 *
 * A NAMED PATH NEEDS NO HOME: `--library /tmp/lib` works in a container with no HOME at all, which is
 * exactly the case an isolated run is. `undefined` means there is neither.
 */
export function userLibrary(library: string | undefined, home?: HomeArg): string | undefined {
  if (library !== undefined && library.trim()) return resolve(library);
  return globalDir(home);
}

/**
 * MAKE THE USER LIBRARY EXIST, AND PROVE IT IS WRITABLE - the requirement the prompt makes when it tells
 * the agent to keep what it works out there.
 *
 * THE PROOF IS A WRITE, not a mode check: a read-only mount is `stat`-able and can look writable, and
 * the failure it causes arrives much later as a refused edit with nothing pointing at why. One empty
 * file, removed immediately, is the only honest answer to "may I write here".
 *
 * `ok: false` carries ONE LINE naming the path, the reason, and the flag that fixes it, because the
 * caller's whole job with it is to print it and stop.
 */
export function ensureUserLibrary(
  dir: string | undefined,
): { ok: true } | { ok: false; message: string } {
  if (dir === undefined) {
    return {
      ok: false,
      message:
        "no HOME is set, so there is no user library - name one with --library PATH (loom creates it)",
    };
  }
  try {
    Deno.mkdirSync(dir, { recursive: true });
    const probe = join(dir, ".loom-write-probe-" + String(Deno.pid));
    Deno.writeTextFileSync(probe, "");
    Deno.removeSync(probe);
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      message: "the user library " + dir + " cannot be written (" +
        (e instanceof Error ? e.message : String(e)) +
        ") - a run keeps what it learns there; point --library at a writable directory",
    };
  }
}

/**
 * THIS agent's library roots - the ones its prompt names, in the prompt's order: the system tree (when
 * it exists) and the user library (when there is one). The repl binds this as `loom.libraries`.
 *
 * TWO ROOTS, AND THE FLAG MOVES THE SECOND ONE. The named path IS the user library (Xiaohu, 2026-10-05),
 * not a workdir-scoped root beside the personal one, so there is nothing a third root could mean. A
 * sub-agent inherits its parent's, which is to say it runs on the same two.
 */
export function libraryRoots(system: string = BUILTIN_DIR, user?: string): string[] {
  return [
    ...(hasRoot(system) ? [system] : []),
    ...(user !== undefined ? [user] : []),
  ].map((r) => r.replace(/\/+$/, ""));
}

export function libraryContext(
  system = BUILTIN_DIR,
  /**
   * THE USER LIBRARY, already resolved (`userLibrary`): `--library`'s path when one was named, else
   * `~/.loom/library`. `undefined` is no HOME and no flag, which is the one run that has no second root.
   */
  user?: string,
  /**
   * WAS IT NAMED, or is it the personal default? The only thing it changes is REACH: the personal root is
   * read in every workdir of yours, while one `--library` named is this run's. Naming it `global` would
   * be a false claim about a directory nothing else on the machine reads.
   */
  named = false,
): string {
  const roots: string[] = [];
  // The system root is PRELOADED, not merely named — the one root that is, and the reason is
  // attribution rather than convenience. Everything in it is true of every task, so an agent that has
  // to choose to read it either spends a turn or does not read it at all, and a reward then cannot be
  // told apart from "it never opened the file". Preloading removes that confound, which is what makes
  // this file the thing prompt optimization can actually measure.
  //
  // Only this one. The other roots are the agent's and the user's, they can hold anything, and pasting
  // them in would put unbounded text in every request.
  // The root's library instruction names the two roots by placeholder, filled here with THIS agent's
  // paths. It was a grep command (tools/libmeasure arm b2: the target entry read 30/30, and 9/9 on the
  // tasks worded with none of the entry's words, against 25/30 and 5/9 without it) and is now a search()
  // call over the same roots (tracking:search-verb-measurement: Haiku pass 36/60 -> 48/60). A root this
  // agent does not have (no HOME and no --library, or no system tree) is left out rather than named
  // empty. `{{WORKDIR}}` has had nothing to fill since 2026-10-05: the flag moves the USER root now.
  const preloaded = hasRoot(system) ? fillRoots(readRoot(system), system, user, undefined) : "";
  if (hasRoot(system)) {
    roots.push(
      `- \`${
        join(system, ROOT)
      }\` — THE SYSTEM LIBRARY: loom's own tree; its text is above and the entries \
below come from here. Read-only.`,
    );
  }
  // The skills are LISTED here, not left to be discovered. Measured, and it is why this section looks
  // the way it does: with a lister the agent had to mount and call, it never did — four GAIA trials and
  // a local repro, zero calls, while a skill written for the exact obstacle it was failing on sat
  // unread in its own prompt. Asked directly it managed the whole two-step path first time, so the
  // barrier was never capability. It was that **the value of a skill is invisible until you read it**,
  // which makes "decide whether to look" a decision that cannot be taken well.
  //
  // So the names and descriptions are in context whether or not the agent goes looking, and the PATH
  // is here too — which means reading one is the `read` verb it already has, with no mount, no new
  // namespace, and no second decision. Length is proportional to the number of top-level
  // CATEGORIES — not constant, as the roots-only design wanted, but not proportional to every leaf
  // either, which is what an unbounded walk cost. A section whose length never grows and whose
  // contents are never read is free and useless; one that grows without bound is a bill that arrives
  // later.
  // ONLY the system tree is listed, and the reason is that this string is built ONCE — in the
  // `Rollout` constructor — and then serves as the system prompt for every turn of every worker.
  //
  // The system tree is fixed for the run and read-only, so a snapshot of it stays true. The other two
  // roots are WRITABLE, which makes listing them wrong twice over: a skill the agent writes mid-session
  // never appears (so it cannot see its own work, which is the one listing it can be sure is relevant),
  // and the section goes on asserting a set that has changed. A prompt that is confidently out of date
  // is worse than one that says where to look.
  //
  // So the dynamic roots are NAMED and read on demand — which is what the roots list above is for, and
  // what a root's own `README.md` naming its children is for. Same split as depth-1: descriptions are
  // pushed only where they cannot go stale.
  //
  // ONE WALKER, AND IT IS `subEntries`: the rows below are that function's, rendered as bullets — a FOLDER
  // path, a name, a description. The listing used to be its own walk (`listEntries`, one line per entry
  // FILE), which is how one folder holding both entry files became two lines in every prompt while
  // `read(<folder>)` showed it once (card `t20261108-222122-10d2`). The prompt calls the ROW function and
  // not `read`: `read(<folder>)` is a RENDERING (numbered lines, then a `Sub-entries (N):` block), the
  // root's own `README.md` is already pasted in whole above, and every digit of that numbering is a token a
  // system prompt should not pay for twice.
  //
  // Depth is still ONE LEVEL — `subEntries` is — and that is what keeps the section's length proportional
  // to the CATEGORIES under the system root rather than to every leaf beneath them. `as_of` is left out on
  // purpose: this listing's job is telling near-identical names apart, which needs one line each.
  const entries = subEntries(system);
  const listing = entries.length
    ? `\n\n### The entries that ship with loom\n\nRead one with \`await read('<folder>')\` — the entry's \
own text, then the entries directly under it. \`await search({ in: '<folder>', depth: 1 })\` lists the same \
rows, scanned when you ask. For entries under the other two roots, search that root.\n\n${
      entries.map((s) =>
        `- **${s.name}** — ${s.description || "(no description)"}\n  \`${s.path}\``
      )
        .join("\n")
    }`
    : "";

  const parts: string[] = [];
  // Before memory and before the root list: this is the always-on half of the instructions, so it
  // reads as part of the prompt rather than as an appendix to a directory listing.
  if (preloaded) parts.push(preloaded);
  // Every root named here is named whether or not it exists yet, and what separates the two is SCOPE:
  // the system root is this build's and read-only, and the user library is this run's to write in -
  // read in EVERY workdir when it is the personal default, and just here when `--library` named it.
  //
  // The personal one used to be listed only when it already held a `README.md`, which is backwards: the
  // agent could not learn the root existed until something was already in it, so the one thing it
  // needed to know in order to start a personal library was the thing withheld until it had. It also
  // described itself as "Read-only to you", making WRITABILITY the distinguishing feature — Xiaohu's
  // correction, and right: reach (every workdir, or just one) is not writability, which is a separate
  // axis that a flag controls.
  //
  // Naming a root that does not exist is safe here in a way it is not for the SYSTEM root: these two
  // say they start empty, so an absent file reads as "nothing kept yet" rather than as a broken path,
  // and `Deno.mkdir` is what the root skill already tells the agent to use. The system root stays
  // gated on `hasRoot`, because a missing tree there means a build with no skills at all.
  // Guarded on the DIRECTORY being resolvable, not on the file existing: with no `HOME` (and no
  // `USERPROFILE`) `globalDir()` is undefined, and naming `join("", ROOT)` would point the agent at a bare
  // `README.md` relative to wherever it happens to be.
  if (user !== undefined) {
    roots.push(
      named
        ? `- \`${join(user, ROOT)}\` — THE USER LIBRARY this run was pointed at with \
--library: read and written for this run's work. The system root above is read-only; this one is yours, \
and the machine's own ${DEFAULT_USER_LIBRARY_NOTE} is not read at all.`
        : `- \`${join(user, ROOT)}\` — read in EVERY workdir, for what holds wherever \
you are working.`,
    );
  }
  // Nothing to say is decided HERE, after the system and personal roots are known and before a NAMED
  // workdir root is added — because that root alone is not a section worth paying for. It names a path
  // the agent could construct, with no preloaded text and no personal root to reach.
  //
  // IT SITS BELOW THE TWO PUSHES, not above them: a run with no system tree still has the two writable
  // roots named, and a guard above would return "" and drop the section entirely — "an absent SYSTEM root
  // is not named, but the two writable ones always are".
  if (!roots.length) return "";
  // WHERE TO WRITE, and it is ONE root: the user library, which every run is told to write to and
  // `ensureUserLibrary` has already proved writable. There is no denial to describe any more — the way
  // to keep a run off the machine's personal library is to NAME another one (`--library`), and then the
  // line above says which library this run has and the one it does not read.
  const keep: string[] = [];
  if (user !== undefined) {
    keep.push(named ? `\`${user}\` for this run` : `\`${user}\` for every workdir`);
  }
  // THE LAYOUT IS THE AGENT'S CALL (Xiaohu, 2026-10-01), and the sentence below is the whole of it: no
  // code enforces a folder per project and nothing enumerates one. Said HERE, beside the destination,
  // because that is where the decision is made — and it is ONE string for the life of a rollout, so a
  // rewording moves the prompt's cached prefix: a diff worth reading rather than a tweak.
  const layout =
    "**The layout inside the library is YOUR call**: no code enforces a folder per project and nothing enumerates one — group an entry in a folder named for the project it is about when that helps, and leave it at the top level when it holds wherever you work.";
  const how = keep.length
    ? `To keep something, add \`<name>/${ROOT}\` under a writable root — ${
      keep.join(", ")
    }. ${layout} The \
root above says how. An entry's front matter is \`name\`, \`description\` (WHEN TO READ the entry) and \
\`as_of\` (the date you last checked it and still agreed with it); \`keywords\` is optional.`
    : "No root above is writable in this run, so an entry you work out cannot be kept.";

  parts.push(
    `## Your library\n\nAn entry is a folder holding a \`${ROOT}\` — what it is and how to USE it, for a \
person AND for an agent, because an agent using an entry is using it — plus whatever it needs beside it: \
scripts, data, sometimes further entries. A folder **is** an entry exactly when it holds that file; one \
without is just files. \`${AGENT_FILE}\` is the other name, and it sits beside CODE rather than in a \
library: it is the file to read before CHANGING the thing it is about.\n\n${roots.join("\n")}\n\n\
${how}${listing}`,
  );
  return parts.join("\n\n");
}
