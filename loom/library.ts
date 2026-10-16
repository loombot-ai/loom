// The LIBRARY — what a workdir teaches an agent, discovered from the filesystem.
//
// The harness does almost nothing here. There are TWO roots, each an entry in its own right:
//
//   <system>/SKILL.md          loom's own, or ASD's CANDIDATE — addressed by path, never copied
//   ~/.loom/library/SKILL.md   the user's, across every workdir. Starts EMPTY.
//
// **A THIRD DEFAULT ROOT — `<workdir>/.loom/library` — was deleted on 2026-10-01** (Xiaohu; the spec is
// `tracking:one-library-and-sessions-instead-of-workspaces`). The library is
// KNOWLEDGE, and knowledge compounds only when a fact learned in one project is there for the next: five
// clones of related repos gave five divergent libraries, while the benefit that justified the split — a
// project's own knowledge committed with the project — was largely theoretical, since this repo
// GITIGNORES `.loom/` entirely.
//
// **THE USER LIBRARY IS THE ONE WRITABLE ROOT, AND `--library` NAMES IT** (Xiaohu, 2026-10-05). There
// are two roots and no third: the SYSTEM tree, which is read-only and is never what a flag points at,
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
// **One concept, two file names.** An entry is a folder holding either a `SKILL.md` — how to do
// something — or a `MEMORY.md` — something learned that a later run should know. Nothing in the
// mechanism distinguishes them: both are found the same way, listed the same way, and read with the
// same verb, because "when to read this" is the same sentence whether the answer is a procedure or an
// observation.
//
// **The FILE NAME carries the kind, and that is why there is no `kind:` field.** A front-matter type
// was proposed and rejected: Xiaohu's counter-example is that a skill expires too — "we were using k8s
// and then migrated to ExampleCluster" — so type predicts nothing about staleness, which was the only thing
// it was supposed to buy. The name costs nothing to maintain, shows up in `ls`, and cannot drift from
// the file it describes.
//
// **No special case for the top.** A folder is an entry at every level, so the top of each tree is
// just an entry whose body points at its children.
//
// **SKILLS AND MEMORY ARE ONE MECHANISM**, which is why the module and the tree are both called a LIBRARY:
// a name that separates them says something untrue about what they are.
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
// **There is no verbatim memory section.** `.loom/MEMORY.md` used to be pasted into every prompt on
// the grounds that "always relevant" distinguished it from a skill. It does not: a memory is chosen the
// same way a skill is, by reading a description that says when it matters. Pasting also made the one
// unbounded thing in the prompt the thing nobody could see growing — paid on every request, forever,
// and stale in silence. Memory is now an entry like any other, found and read.
import { type HomeArg, homeOf } from "./home.ts";
import { frontMatter as readFrontMatter } from "./front_matter.ts";
import { join, resolve } from "@std/path";
import { systemPath } from "./system_library.ts";

const DIR = ".loom/library";
/** A tree's own entry, pasted (the system tree) or named (the other two). A tree explains itself as a SKILL. */
const ROOT = "SKILL.md";
/**
 * The file names an entry may use, in the order tried.
 *
 * `SKILL.md` first because it is the commoner case, so it leads when a folder holds both.
 *
 * A folder holding BOTH is legitimate, and both files are read and listed. An earlier version called it
 * "an authoring mistake" and let the first match win, which silently dropped the `MEMORY.md` — from the
 * repl, indistinguishable from an entry that has no memory, so the one thing a later run was meant to
 * find was the thing that disappeared. The pairing is the natural end state of a real entry, too: a
 * procedure that has been run a few times accretes facts about the world it runs in
 * (`markdown-rendering` is a MEMORY today and will want a SKILL beside it), and "one folder is one
 * entry" is about the FOLDER being the unit of naming and discovery, which it still is — one listing
 * line, one place to look. Nothing was ever gained by hiding half of it.
 */
const ENTRY_FILES = [ROOT, "MEMORY.md"] as const;
/** The personal default, as PROSE: the one place the prompt names a path it did not resolve. */
const DEFAULT_USER_LIBRARY_NOTE = "~/.loom/library";

/**
 * The system tree, as it lies in THIS build — the default for `--library`.
 *
 * It lives under `loom/` so it travels with the code: `deno install` reads it in place and the Harbor
 * adapter uploads that directory, so a container needs no separate seeding step. Nothing copies it.
 *
 * **EXCEPT WHEN IT IS EMBEDDED, AND THEN IT IS COPIED** (`./system_library.ts`). A compiled artifact
 * embeds the tree at its absolute BUILD path, where only the artifact's own Deno can read it - fine for
 * this harness, fatal for the PROGRAMS in the tree, which an agent starts as a child `deno run`: the file
 * viewer, the task board and the app server all died with `Module not found` on brew and on the 0.2.4
 * release, and the path this constant handed the prompt was a directory on the build machine. So a
 * compiled loom writes the tree out under its state root and THIS is the copy: a real path, read by the
 * repl child's `read`, by `search`, and by every server the agent launches from it. Off a compiled
 * artifact there is nothing to do and this is exactly the path it has always been, as before.
 */
export const BUILTIN_DIR = systemPath("loom/library/");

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
 * A root's `SKILL.md`, front matter stripped, or empty.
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

/** One skill: what it is called, when to read it, and where its body is. */
interface EntryLine {
  name: string;
  description: string;
  path: string;
}

/**
 * `name` and `description` out of YAML front matter — the ONE reader (`frontMatter` in
 * `loom/front_matter.ts`): `@std/yaml`, plus the two things YAML does not do, finding the block and
 * putting a scalar back as the one line a listing has room for.
 *
 * This used to say "not a YAML parser, because a dependency to read two fields would be the tail
 * wagging the dog". That was a fair call while this was the only reader. It is not one any more: the
 * same bytes are read here, by `search` and by `--doctor`, and with escapes in a quoted value the three
 * disagreed — the backslashes stayed in. One parser is the tail; three is the dog.
 */
function frontMatter(body: string): { name?: string; description?: string } {
  const fm = readFrontMatter(body) ?? {};
  return { name: fm.name, description: fm.description };
}

/**
 * The skills DIRECTLY under `dir` — a folder IS a skill exactly when it holds a `SKILL.md`.
 *
 * The root itself is excluded by starting one level down: the system root is already pasted into the
 * prompt, and what the agent needs from this is the CHILDREN it has not been told about.
 *
 * **Depth 1, deliberately — it used to walk the whole tree.** Listing every leaf made the section
 * grow with the TOTAL number of skills: four skills is eight lines, fifty is a hundred, in every
 * request, forever. Capped here it grows with CATEGORIES instead, and a category's own `SKILL.md`
 * names its children — which is what "a skill is a folder, all the way down" was always for, and it
 * scales the way a directory scales.
 *
 * Safe to cap because the listing is no longer what makes skills get READ. Measured across six
 * framings with the listing suppressed: an imperative in the root got a skill read 3/3, its absence
 * 0/3, and rationale without one did nothing. So discovery is the root's directive; this listing's
 * remaining job is telling near-identical names apart, which needs one line each and not a whole
 * tree.
 */
export function listEntries(dir: string): EntryLine[] {
  if (!dir) return [];
  const found: EntryLine[] = [];
  let entries: Deno.DirEntry[];
  try {
    entries = [...Deno.readDirSync(dir)];
  } catch {
    return found; // absent or unreadable: an empty tree is not an error
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isDirectory) continue;
    const child = join(dir, e.name);
    // Either file name makes the folder an entry, and BOTH are listed when both exist — one line
    // each, so a folder that has accreted a memory beside its skill advertises the memory. The
    // folder stays the unit of naming: both lines carry the same `name`, and their paths differ only
    // in the file, which is what tells a reader which kind each is; `read` opens either.
    for (const file of ENTRY_FILES) {
      const path = join(child, file);
      let body: string;
      try {
        body = Deno.readTextFileSync(path);
      } catch {
        continue; // not this name; try the other
      }
      const fm = frontMatter(body);
      found.push({ name: fm.name || e.name, description: fm.description ?? "", path });
    }
    // A folder with neither is not an entry and is not descended into: a category is reached through
    // its own entry file, and a plain folder of files is the author's business to point at.
  }
  return found;
}

/**
 * The prompt section: the system root's text, then the library roots.
 *
 * **No `workdir` parameter for READING, and that is the tell that the memory paste is gone.** It took
 * one only to read `.loom/MEMORY.md`. A root a caller NAMED is named by a RELATIVE path when it is the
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
// `readLib` — the verb that returned an entry's text plus a freshly scanned listing of the entries inside
// it — was REMOVED on 2026-09-28 (tracking:search-verb). `read(path)` reads an entry, and
// `search({ in: <its folder>, depth: 1 })` lists it and the entries directly under it, derived from the
// filesystem per call for the reason readLib's listing was: a list written into a file goes stale silently
// (measured 2026-09-15: an entry sat unlisted for two and a half hours in its root's hand-written index).
// Both are verbs rather than mountable tools for readLib's other measured reason: a lister the agent had
// to mount went uncalled across four GAIA trials, and loading one from outside the sandbox was denied.

/**
 * THE PERSONAL DEFAULT, as a sentence rather than a switch - the doc for `globalDir` above carries the
 * argument. `--no-global-update` and `--global-update` RETIRED on 2026-10-05 (Xiaohu: "我觉得不需要做隔离"):
 * a run that must not touch the machine's library names its own with `--library`, which REPLACES this
 * path rather than sitting beside it, so there is nothing left for a grant/deny switch to decide.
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
 * TWO ROOTS, AND THE FLAG MOVES THE SECOND ONE. It used to be three, with `--library` opening a
 * workdir-scoped one beside the personal root; since 2026-10-05 the named path IS the user library, so
 * there is nothing left for a third root to mean. A sub-agent inherits its parent's, which is to say it
 * runs on the same two.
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
  // what a root's own `SKILL.md` naming its children is for. Same split as depth-1: descriptions are
  // pushed only where they cannot go stale.
  const skills = listEntries(system);
  const listing = skills.length
    ? `\n\n### The entries that ship with loom\n\nRead one with \`await read('<path>')\`; \`await search({ in: '<its folder>', depth: 1 })\` \
lists the entries inside it, scanned when you ask. For entries under the other two roots, search that root.\n\n${
      skills.map((s) => `- **${s.name}** — ${s.description || "(no description)"}\n  \`${s.path}\``)
        .join("\n")
    }`
    : "";

  const parts: string[] = [];
  // Before memory and before the root list: this is the always-on half of the instructions, so it
  // reads as part of the prompt rather than as an appendix to a directory listing.
  if (preloaded) parts.push(preloaded);
  // Every root named here is named whether or not it exists yet, and what separates the two is SCOPE:
  // the system tree is this build's and read-only, and the user library is this run's to write in -
  // read in EVERY workdir when it is the personal default, and just here when `--library` named it.
  //
  // The personal one used to be listed only when it already held a `SKILL.md`, which is backwards: the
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
  // `SKILL.md` relative to wherever it happens to be.
  if (user !== undefined) {
    roots.push(
      named
        ? `- \`${join(user, ROOT)}\` — THE USER LIBRARY this run was pointed at with \
--library: read and written for this run's work. The system tree above is read-only; this one is yours, \
and the machine's own ${DEFAULT_USER_LIBRARY_NOTE} is not read at all.`
        : `- \`${join(user, ROOT)}\` — read in EVERY workdir, for what holds wherever \
you are working.`,
    );
  }
  // Nothing to say is decided HERE, after the system and personal roots are known and before a NAMED
  // workdir root is added — because that root alone is not a section worth paying for. It names a path
  // the agent could construct, with no preloaded text and no personal root to reach.
  //
  // This guard used to read `!roots.length && !memory` and sit above, where `memory` was the verbatim
  // paste. Deleting the paste made it fire before these two pushes, so a run with no system tree got
  // no library section at all — caught by "an absent SYSTEM root is not named, but the two writable
  // ones always are".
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
    ? `To keep something, add \`<name>/${ROOT}\` or \`<name>/${
      ENTRY_FILES[1]
    }\` under a writable root — ${keep.join(", ")}. ${layout} The root above says how.`
    : "No root above is writable in this run, so an entry you work out cannot be kept.";

  parts.push(
    `## Your library\n\nAn entry is a folder holding a \`${ROOT}\` — how to do something — or a \
\`${
      ENTRY_FILES[1]
    }\` — something you learned that a later run should know — plus whatever it needs \
beside it: scripts, data, sometimes further entries. A folder **is** an entry exactly when it holds \
at least one of those two files; one without is just files. A folder may hold BOTH — a procedure that \
has accreted facts about the world it runs in — and then both are listed and both are read.\n\n${
      roots.join("\n")
    }\n\n\
${how}${listing}`,
  );
  return parts.join("\n\n");
}

/**
 * WHAT A WORKDIR LOST, SAID ONCE AT START — a `<workdir>/.loom/library` that nothing reads any more.
 *
 * The workdir root stopped being a default on 2026-10-01, and the failure mode of that is SILENT
 * KNOWLEDGE LOSS, the thing this project keeps refusing. So a start says it, where start-time messages
 * already go (`loom/main.ts` `startNotes`: stderr before the UI exists, the run's log after that, and
 * `loomd`'s stderr, which IS its log). NEVER fatal, and never a scan of the tree: one `readDirSync`.
 *
 * A `.loom/library` holding anything is either entries an agent wrote that this run will not read, or a
 * folder somebody just made — and only the first is worth a line, so an empty one stays quiet.
 *
 * `undefined` when there is nothing to say, which is the common case and the one that must stay silent.
 * With no HOME there is no personal root to copy INTO, so the line the CLI already prints about HOME is
 * the one to read, and this stays quiet rather than naming a destination that does not exist.
 */
export function libraryMigrationNotice(workdir: string, home?: HomeArg): string | undefined {
  const personal = globalDir(home);
  if (personal === undefined) return undefined;
  const dir = join(resolve(workdir), DIR);
  let entries: Deno.DirEntry[];
  try {
    entries = [...Deno.readDirSync(dir)];
  } catch {
    return undefined; // no such folder: nothing was lost here
  }
  if (!entries.length) return undefined; // an empty folder is not knowledge
  return `[loom] ${dir} is NOT read any more — the library is ${personal} in every workdir now. ` +
    `Keep what is in it: mkdir -p ${personal} && cp -R ${dir}/. ${personal}/`;
}
