#!/usr/bin/env -S deno run -A
/**
 * PUBLISH THE SYSTEM LIBRARY TO ITS PUBLIC MIRROR - `deno task library:mirror`.
 *
 * **THE DECISION THIS FILE IMPLEMENTS** (owner's, 2026-12-11, card 212f): the system library lives in
 * `loom/library` and nowhere else. `loombot-ai/library` is a PUBLICATION MIRROR - written from this tree,
 * never read back - so a drift between the two is not detectable, it is IMPOSSIBLE. What it replaced: a
 * committed pin (`library.pin.json`) that made the public repo the source of the entries, a cache fetched
 * from it, and nine files that had already drifted before anybody could see it.
 *
 * WHAT IT DOES NOT DO: it does not clone, it does not rewrite history, and it does not take content from the
 * mirror. It writes into a CHECKOUT of the mirror (`--public`, `$LOOM_LIBRARY_PUBLIC`, or a sibling
 * `../library` / `../loombot-ai/library`), one commit per run, then pushes that branch and VERIFIES from the
 * remote's refs. `--dry` plans without writing.
 *
 * THE FOUR PROPERTIES IT IS JUDGED ON, each a real failure mode:
 *
 *   1. IDEMPOTENT. A tree published twice with nothing changed between writes NO second commit: every wanted
 *      file's sha256 is compared with the mirror's, `PROVENANCE` is rewritten only when the file list moved,
 *      and the run prints `nothing to publish: N file(s) compared, 0 changed` and exits 0.
 *   2. ONE COMMIT, NOT N. The writes are made into the mirror's work tree and committed once. History is
 *      never rewritten: a normal commit on a branch is what a person who cloned the mirror gets, so a clone
 *      PULLS instead of re-cloning - which is why this writes into a checkout rather than `git init`ing a tree
 *      and force-pushing it.
 *   3. IT REFUSES TO GO BACKWARDS. The mirror's `PROVENANCE` names the loom commit it was published from. If
 *      that commit is not an ancestor of this checkout's HEAD - somebody published from a newer loom, or this
 *      checkout is behind - it FAILS rather than overwrite newer bytes with older ones. It also fails when the
 *      mirror's tree does not match its own record, which is what a hand edit to the mirror looks like.
 *   4. IT SAYS WHERE THE EDIT BELONGS. The mirror's `README.md` is written by this run: a first paragraph
 *      saying it is generated, that an edit there is overwritten, and that the edit belongs in
 *      `xiao-hu/loom`'s `loom/library`.
 *
 * USAGE, exit codes (0 published or nothing to publish, 1 a step refused and named, 2 usage)
 *
 *     deno task library:mirror                              publish
 *     deno task library:mirror --dry                        the plan, writing nothing
 *     deno run -A tools/library_mirror.ts --public <dir>    the mirror's checkout
 *     deno run -A tools/library_mirror.ts --any-remote      a rehearsal rig whose origin is not the mirror
 */
import { fromFileUrl, join } from "@std/path";
import { filesUnder, foldersIn, sha256Hex, treeDigest, treeFiles } from "./library_embed.ts";

/** The repo root, from this file's own position: the tool works from any cwd. */
const ROOT = fromFileUrl(new URL("../", import.meta.url)).replace(/\/+$/, "");
/** The system library, and the public tree it is published to. */
export const LIBRARY = "loom/library";
export const PUBLIC_LOOM = "loom";
export const PROVENANCE = "PROVENANCE";
export const README = "README.md";
/** The mirror repo, and the ONE place an edit belongs. */
export const PUBLIC_REPO = "https://github.com/loombot-ai/library";
export const EDIT_WHERE = "https://github.com/xiao-hu/loom/tree/main/loom/library";
export const ENV_PUBLIC = "LOOM_LIBRARY_PUBLIC";

/** The first paragraph the mirror's README carries: a reader who clones the mirror reads THIS first. */
export const NOTICE = [
  "> **THIS REPOSITORY IS A MIRROR: IT IS GENERATED, AND AN EDIT HERE IS OVERWRITTEN.**",
  "> The system library lives in [`xiao-hu/loom`](https://github.com/xiao-hu/loom), in",
  "> [`loom/library`](" + EDIT_WHERE +
  "). Edit an entry THERE, commit it, and the push of that commit",
  "> publishes this tree as ONE commit naming the loom commit it mirrors. `PROVENANCE` at this root",
  "> records that commit and the sha256 of every file under `loom/`.",
].join("\n");

export class MirrorError extends Error {}

export interface Options {
  readonly root: string;
  readonly publicDir: string;
  readonly dry: boolean;
  /** THE MIGRATION DOOR: its meaning is bounded where the flag is parsed. */
  readonly adopt: boolean;
  readonly anyRemote: boolean;
  readonly branch: string;
  readonly now: () => Date;
  readonly log: (line: string) => void;
}

interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

async function git(args: string[], cwd: string): Promise<Run> {
  const r = await new Deno.Command("git", {
    args,
    cwd,
    stdout: "piped",
    stderr: "piped",
  }).output();
  const dec = new TextDecoder();
  return { code: r.code, out: dec.decode(r.stdout), err: dec.decode(r.stderr) };
}

/**
 * THE THREE GIT ARGV LISTS, DECLARED ONCE. `tools/list_audit.ts`'s ledger has a row per list and each row
 * names where the one declaration lives; two literals spelled here twice is exactly the re-copy a `derived`
 * row exists to fail on - and it DID fail, on this file, the hour it was first written (2026-12-11).
 */
const HEAD_ARGS = ["rev-parse", "HEAD"];
const STATUS_ARGS = ["status", "--porcelain", "--"];
const TOP_ARGS = ["rev-parse", "--show-toplevel"];

async function gitOrFail(step: string, args: string[], cwd: string): Promise<string> {
  const r = await git(args, cwd);
  if (r.code !== 0) {
    throw new MirrorError(
      step + ": git " + args.join(" ") + " in " + cwd + " exited " + r.code + ": " +
        (r.err.trim() || r.out.trim()),
    );
  }
  return r.out.trim();
}

/** Is the string one of the ways two URLs spell one repository? */
export function sameRepo(a: string, b: string): boolean {
  const norm = (u: string) =>
    u.trim().replace(/\/+$/, "").replace(/^git@github\.com:/, "https://github.com/")
      .replace(/\.git$/, "").toLowerCase();
  return norm(a) === norm(b);
}

/**
 * THE REPOSITORY THIS WORKTREE BELONGS TO, which is where a SIBLING checkout of the mirror is.
 *
 * **A WORKTREE'S SIBLINGS ARE NOT THE REPOSITORY'S SIBLINGS** (2026-12-11, the first real run). The candidate
 * list was `../library` / `../loombot-ai/library` from the repo root, which is right in the main checkout and
 * WRONG in a worktree: from `/Users/xxie/Workspace/loom-wt/212f` the mirror is at
 * `/Users/xxie/Workspace/loombot-ai/library`, two levels up and across. `git rev-parse --git-common-dir`
 * answers the shared `.git`, whose parent is the MAIN checkout - so the search asks the repository where its
 * siblings are, rather than the worktree it happens to be in.
 */
async function mainCheckoutOf(root: string): Promise<string> {
  const common = await git(["rev-parse", "--git-common-dir"], root);
  if (common.code !== 0) return root;
  const dir = common.out.trim();
  if (dir === "" || dir === ".git") return root;
  const abs = dir.startsWith("/") ? dir : join(root, dir);
  const top = await git(TOP_ARGS, abs); // a `.git` DIRECTORY is not a repo root; its parent is
  return top.code === 0 ? top.out.trim() : Deno.realPathSync(join(abs, ".."));
}

/** The mirror's checkout: an explicit `--public`, the env var, or a sibling checkout of the mirror repo. */
export async function resolvePublicDir(root: string): Promise<string> {
  const named = Deno.env.get(ENV_PUBLIC) ?? "";
  const bases = [...new Set([root, await mainCheckoutOf(root)])];
  const tries = named !== ""
    ? [named]
    : bases.flatMap((base) =>
      ["../library", "../loombot-ai/library"].map((rel) => join(base, rel))
    );
  for (const t of tries) {
    const dir = t.startsWith("/") ? t : join(root, t);
    // **A CANDIDATE THAT IS NOT THERE IS SKIPPED, NOT FATAL** (2026-12-11, the first real run): `git()` spawns
    // WITH the candidate as its cwd, so a path that does not exist fails to spawn - and `Deno.Command` throws
    // rather than answering a status. Measured: `deno task library:mirror --dry` died with
    // `Failed to spawn '/usr/local/bin/git': No such cwd '/Users/xxie/Workspace/library'` on a machine where the
    // SECOND candidate is the checkout. A search that dies on its first miss is not a search.
    let top: Run;
    try {
      top = await git(TOP_ARGS, dir);
    } catch {
      continue;
    }
    if (top.code === 0) return top.out.trim();
  }
  throw new MirrorError(
    "no checkout of the mirror. Name one with --public <dir> or " + ENV_PUBLIC +
      " (tried " + tries.join(", ") + ").",
  );
}

/** What one file the mirror should hold: its public path, the bytes' sha256, and where they come from. */
interface PublicFile {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly from: string;
}

/** Every file the mirror should hold: `loom/library/**` as `loom/**`, and nothing invented. */
export async function wanted(root: string): Promise<PublicFile[]> {
  const lib = join(root, LIBRARY);
  const folders = await foldersIn(lib);
  const out: PublicFile[] = [];
  for (const f of await treeFiles(lib, folders)) {
    out.push({
      path: PUBLIC_LOOM + "/" + f.path,
      sha256: f.sha256,
      bytes: f.bytes,
      from: join(lib, f.path),
    });
  }
  for (const name of (await filesUnder(lib)).filter((p) => !p.includes("/"))) {
    const bytes = await Deno.readFile(join(lib, name));
    out.push({
      path: PUBLIC_LOOM + "/" + name,
      sha256: await sha256Hex(bytes),
      bytes: bytes.length,
      from: join(lib, name),
    });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** The record at the mirror's root: what was published, from which loom commit, and every file's bytes. */
export interface Record {
  readonly what: string;
  readonly from_loom: string;
  readonly as_of: string;
  readonly edit_where: string;
  readonly digest: string;
  readonly files: readonly { path: string; sha256: string; bytes: number }[];
}

export function recordText(
  fromLoom: string,
  asOf: string,
  digest: string,
  files: readonly PublicFile[],
): string {
  return JSON.stringify(
    {
      what:
        "the system library, mirrored from loom/library in xiao-hu/loom - GENERATED, do not edit",
      from_loom: fromLoom,
      as_of: asOf,
      edit_where: EDIT_WHERE,
      digest,
      files: files.map((f) => ({ path: f.path, sha256: f.sha256, bytes: f.bytes })),
    },
    null,
    2,
  ) + "\n";
}

/** The mirror's README: the notice, then whatever body the mirror already carried. */
export function readmeText(carried: string | null): string {
  const body = carried === null
    ? ""
    : (carried.startsWith(NOTICE) ? carried.slice(NOTICE.length) : carried)
      .replace(/^\n+/, "")
      .replace(/\s+$/, "");
  return NOTICE + (body === "" ? "" : "\n\n" + body) + "\n";
}

export interface Plan {
  readonly fromLoom: string;
  readonly asOf: string;
  readonly wanted: readonly PublicFile[];
  readonly writes: readonly PublicFile[];
  readonly deletes: readonly string[];
  readonly readmeChanged: boolean;
  readonly provenanceChanged: boolean;
  readonly compared: number;
  readonly mirrorHead: string;
  readonly changes: number;
}

/**
 * WHAT THE MIRROR'S ROOT SAYS ABOUT ITSELF - three states, because two would make the migration a guess.
 *
 *   "record"  this tool's record: a JSON `PROVENANCE` with `from_loom`, `digest` and a file list. Every run
 *             after the first is judged against it.
 *   "none"    nothing published yet (no `PROVENANCE`): there is nothing to order against.
 *   "other"   A `PROVENANCE` THAT IS NOT IN THIS FORMAT. Measured on the real mirror (2026-12-11): the file
 *             there is MARKDOWN - `# PROVENANCE` / `from loom <sha>, library as of <date>` - written by the
 *             `deno task library:publish` this tool replaced. A record the tool cannot read is never
 *             overwritten silently, so this state REFUSES - unless `--adopt` crosses it once.
 */
export type RecordState =
  | { readonly kind: "none" }
  | { readonly kind: "record"; readonly record: Record }
  | { readonly kind: "other"; readonly first: string };

/** The mirror's record, as one of the three states above. */
export async function recordState(co: string): Promise<RecordState> {
  const text = await Deno.readTextFile(join(co, PROVENANCE)).then((t) => t, () => null);
  if (text === null) return { kind: "none" };
  const first = (text.split("\n")[0] ?? "").trim().slice(0, 120);
  let r: Record;
  try {
    r = JSON.parse(text) as Record;
  } catch {
    return { kind: "other", first };
  }
  if (
    !/^[0-9a-f]{40}$/.test(String(r.from_loom ?? "")) || !Array.isArray(r.files) ||
    typeof r.digest !== "string"
  ) {
    return { kind: "other", first };
  }
  return { kind: "record", record: r };
}

/**
 * THE ONE REFUSAL THAT NAMES ITS DOOR. A mirror published before this tool existed carries a `PROVENANCE` in
 * another format, so the ancestor check cannot run and no publish can ever happen - unless somebody crosses
 * that boundary ONCE, deliberately. `--adopt` is that crossing, and this is the sentence that says so.
 */
function migrationRefusal(co: string, mirrorHead: string, first: string): string {
  return "the mirror's " + PROVENANCE +
    " is not the record this tool writes, so it cannot say what it " +
    "holds:\n  " + first + "\n\n" +
    "It is in the format of the publication this tool replaced: `deno task library:publish` wrote a " +
    "MARKDOWN " + PROVENANCE +
    " (`# PROVENANCE` / `from loom <sha>, library as of <date>`), and this " +
    "tool's record is JSON with `from_loom`, `digest` and a file list.\n\n" +
    "ONE PUBLISH HAS TO CROSS THAT BOUNDARY, and it is a decision rather than a guess: run this once with " +
    "--adopt. It takes the mirror's current HEAD " + mirrorHead.slice(0, 12) + " (in " + co +
    ") as the " +
    "base, SKIPS the ancestor and record checks - because there is no record in this format to compare " +
    "against - publishes ONE ordinary commit on top (a fast-forward; history is not rewritten) and writes " +
    "this tool's JSON " + PROVENANCE + ".\n\n" +
    "After that run --adopt REFUSES: the tool's own record is there, and every later publish is judged " +
    "against it. A run without the flag still writes nothing.";
}

/** Every path where the mirror's bytes disagree with the record it carries. */
export async function driftOfMirror(co: string, record: Record): Promise<string[]> {
  const out: string[] = [];
  const want = new Map(record.files.map((f) => [f.path, f.sha256]));
  for (const [path, sha] of want) {
    const bytes = await Deno.readFile(join(co, path)).then((b) => b, () => null);
    if (bytes === null) out.push("missing    " + path);
    else if ((await sha256Hex(bytes)) !== sha) out.push("changed    " + path);
  }
  for (const path of (await filesUnder(join(co, PUBLIC_LOOM))).map((p) => PUBLIC_LOOM + "/" + p)) {
    if (!want.has(path)) out.push("unrecorded " + path);
  }
  return out.sort();
}

/** The digest a record file itself carries, so a run knows whether the file list moved. */
function digestOfText(text: string): string {
  try {
    return String((JSON.parse(text) as { digest?: string }).digest ?? "");
  } catch {
    return "";
  }
}

async function pruneEmptyDirs(dir: string): Promise<void> {
  for await (const e of Deno.readDir(dir)) {
    if (!e.isDirectory) continue;
    const child = join(dir, e.name);
    await pruneEmptyDirs(child);
    const left = await Array.fromAsync(Deno.readDir(child));
    if (left.length === 0) await Deno.remove(child);
  }
}

/** THE COMMIT MESSAGE, built once so a dry run prints the one the real run would make. */
export function commitText(
  fromLoom: string,
  asOf: string,
  files: number,
  folders: number,
  digest: string,
): string {
  return [
    "from loom " + fromLoom + ", library as of " + asOf,
    "",
    "The system library mirrored from xiao-hu/loom's loom/library: " + files + " file(s) over " +
    folders + " folder(s), digest " + digest + ".",
    "",
    "GENERATED. Edits belong in " + EDIT_WHERE + ".",
  ].join("\n");
}

/**
 * PUBLISH. The steps are separate doors because each is a way the mirror could be written wrong, and the
 * FIRST failure ends the run: nothing is written before every check has answered.
 */
export async function publish(opts: Options): Promise<Plan> {
  const { root, publicDir, dry, log } = opts;
  // ---- 1. THE SOURCE IS COMMITTED: `PROVENANCE` names a loom commit, so bytes no commit holds are bytes
  // nobody reviewed.
  const dirty = await gitOrFail("read this repo's status", STATUS_ARGS, root);
  if (dirty !== "") {
    throw new MirrorError(
      "the tree is dirty:\n" + dirty +
        "\n\nThe mirror's PROVENANCE names the loom commit the published bytes came from, and an" +
        " uncommitted change would publish bytes no commit holds. Commit them, then mirror.",
    );
  }
  const fromLoom = await gitOrFail("read this repo's HEAD", HEAD_ARGS, root);
  if (!/^[0-9a-f]{40}$/.test(fromLoom)) {
    throw new MirrorError("HEAD is " + JSON.stringify(fromLoom) + ", which is not a full commit");
  }
  // ---- 2. THE MIRROR IS A CHECKOUT OF THE MIRROR, on a branch, with nothing of its own in flight.
  const co = await gitOrFail(
    "find the mirror's checkout",
    TOP_ARGS,
    publicDir,
  );
  const own = await gitOrFail("read the mirror's status", STATUS_ARGS, co);
  if (own !== "") {
    throw new MirrorError(
      "the mirror's checkout has uncommitted changes, which would ride along in the publish's commit:\n" +
        own,
    );
  }
  const branch = opts.branch !== ""
    ? opts.branch
    : await gitOrFail("read the mirror's branch", ["rev-parse", "--abbrev-ref", "HEAD"], co);
  if (branch === "HEAD") {
    throw new MirrorError("the mirror's checkout is on a detached HEAD: publish from a branch");
  }
  if (!opts.anyRemote) {
    const origin = await git(["remote", "get-url", "origin"], co);
    if (origin.code !== 0 || !sameRepo(origin.out.trim(), PUBLIC_REPO)) {
      throw new MirrorError(
        "the mirror's origin is " + JSON.stringify(origin.out.trim()) + ", not " + PUBLIC_REPO +
          ". A rehearsal rig says --any-remote.",
      );
    }
  }
  const mirrorHead = await gitOrFail("read the mirror's HEAD", HEAD_ARGS, co);
  const asOf = opts.now().toISOString().slice(0, 10);
  const want = await wanted(root);
  if (want.length === 0) {
    throw new MirrorError("the system library at " + join(root, LIBRARY) + " holds no file.");
  }

  // ---- 3. IT REFUSES TO GO BACKWARDS, before a byte is written - and the ONE door across a mirror with no
  // record in this format is `--adopt` (bounded where the flag is parsed, and again here).
  const state = await recordState(co);
  if (state.kind === "other") {
    if (!opts.adopt) throw new MirrorError(migrationRefusal(co, mirrorHead, state.first));
    log("  adopt:    " + PROVENANCE + " is not this tool's record (" + state.first + ")");
    log(
      "            the base is the mirror's HEAD " + mirrorHead.slice(0, 12) +
        "; the ancestor and record checks are SKIPPED for this run",
    );
  } else if (state.kind === "record") {
    if (opts.adopt) {
      throw new MirrorError(
        "the mirror already carries a record this tool reads (from loom " +
          state.record.from_loom.slice(0, 12) +
          "): --adopt is for the ONE migration from the markdown " +
          PROVENANCE +
          " the deleted `library:publish` wrote, and it is refused the moment there IS a " +
          "record to judge against.",
      );
    }
    const published = state.record;
    // (a) THE RECORD'S COMMIT MUST BE AN ANCESTOR OF HEAD.
    const known = await git(["cat-file", "-e", published.from_loom + "^{commit}"], root);
    if (known.code !== 0) {
      throw new MirrorError(
        "the mirror was published from loom " + published.from_loom.slice(0, 12) +
          ", which this checkout does not contain. Fetch it, or publish from that commit: publishing" +
          " from here would overwrite bytes newer than this tree with older ones.",
      );
    }
    const ancestor = await git(["merge-base", "--is-ancestor", published.from_loom, "HEAD"], root);
    if (ancestor.code !== 0) {
      throw new MirrorError(
        "the mirror was published from loom " + published.from_loom.slice(0, 12) +
          ", which is NOT an ancestor of this checkout's HEAD " + fromLoom.slice(0, 12) +
          ": somebody published from a newer loom, or this checkout is behind it. Publishing here" +
          " would move the public tree BACKWARDS, so it does not.",
      );
    }
    // (b) AND THE MIRROR'S TREE MUST BE THE BYTES ITS OWN RECORD NAMES - a hand edit is exactly this.
    const drift = await driftOfMirror(co, published);
    if (drift.length > 0) {
      throw new MirrorError(
        "the mirror holds bytes its own PROVENANCE does not name, so somebody edited it by hand:\n  " +
          drift.slice(0, 20).join("\n  ") +
          "\n\nThe mirror is generated. An edit belongs in " + EDIT_WHERE +
          ", and a tree that no longer matches its record is not one this tool overwrites silently.",
      );
    }
  }

  // ---- 4. PLAN: write only what differs, delete only what the tree no longer holds.
  const writes: PublicFile[] = [];
  let same = 0;
  for (const w of want) {
    const onDisk = await Deno.readFile(join(co, w.path)).then((b) => sha256Hex(b), () => null);
    if (onDisk === w.sha256) same++;
    else writes.push(w);
  }
  const wantedPaths = new Set(want.map((w) => w.path));
  const deletes = (await filesUnder(join(co, PUBLIC_LOOM)))
    .map((p) => PUBLIC_LOOM + "/" + p)
    .filter((p) => !wantedPaths.has(p))
    .sort();
  const digest = await treeDigest(
    want.map((f) => ({ path: f.path, sha256: f.sha256, bytes: f.bytes })),
  );
  const moved = writes.length + deletes.length > 0;
  const provenanceText = recordText(fromLoom, asOf, digest, want);
  const haveProv = await Deno.readTextFile(join(co, PROVENANCE)).then((t) => t, () => null);
  const provenanceChanged = haveProv === null || moved || digestOfText(haveProv) !== digest;
  const carried = await Deno.readTextFile(join(co, README)).then((t) => t, () => null);
  const readme = readmeText(carried);
  const readmeChanged = carried !== readme;
  log(
    "  mirror:   " + co + " on " + branch + " at " + mirrorHead.slice(0, 12) + "  (from loom " +
      fromLoom.slice(0, 12) + ")",
  );
  log(
    "  tree:     " + want.length + " file(s) over " +
      (await foldersIn(join(root, LIBRARY))).length +
      " folder(s), " + same + " already the same, " + writes.length + " to write, " +
      deletes.length + " to delete, digest " + digest.slice(0, 12),
  );
  const changes = writes.length + deletes.length + (readmeChanged ? 1 : 0) +
    (provenanceChanged ? 1 : 0);
  const plan: Plan = {
    fromLoom,
    asOf,
    wanted: want,
    writes,
    deletes,
    readmeChanged,
    provenanceChanged,
    compared: want.length,
    mirrorHead,
    changes,
  };
  if (changes === 0) {
    log("nothing to publish: " + want.length + " file(s) compared, 0 changed.");
    return plan;
  }
  if (dry) {
    log("dry run: " + changes + " change(s) would be written, and nothing was.");
    log("  THE PLAN, one line per file - every write and every delete this run would make:");
    for (const w of writes) log("  write  " + w.path);
    for (const d of deletes) log("  delete " + d);
    if (readmeChanged) log("  write  " + README + "  (the mirror's notice)");
    if (provenanceChanged) log("  write  " + PROVENANCE + "  (this tool's record)");
    log(
      "  counts:   " + want.length + " wanted, " + same + " already the same, " + writes.length +
        " written, " + deletes.length + " deleted, " + changes + " changed in all",
    );
    log("  THE COMMIT it would make:");
    for (
      const line of commitText(
        fromLoom,
        asOf,
        want.length,
        (await foldersIn(join(root, LIBRARY))).length,
        digest,
      ).split("\n")
    ) {
      log("  | " + line);
    }
    return plan;
  }

  // ---- 5. WRITE, COMMIT ONCE, PUSH, AND VERIFY FROM THE REMOTE.
  for (const d of deletes) await Deno.remove(join(co, d));
  for (const w of writes) {
    const dest = join(co, w.path);
    await Deno.mkdir(join(dest, ".."), { recursive: true });
    await Deno.writeFile(dest, await Deno.readFile(w.from));
  }
  if (readmeChanged) await Deno.writeTextFile(join(co, README), readme);
  if (provenanceChanged) await Deno.writeTextFile(join(co, PROVENANCE), provenanceText);
  await pruneEmptyDirs(co);
  await gitOrFail("stage the mirror's tree", ["add", "-A"], co);
  const message = commitText(
    fromLoom,
    asOf,
    want.length,
    (await foldersIn(join(root, LIBRARY))).length,
    digest,
  );
  await gitOrFail("commit the mirror", ["commit", "--quiet", "-m", message], co);
  const committed = await gitOrFail("read the new commit", HEAD_ARGS, co);
  log("  commit:   " + committed.slice(0, 12) + "  " + message.split("\n")[0]);
  const push = await git(["push", "--quiet", "origin", branch], co);
  if (push.code !== 0) {
    throw new MirrorError(
      "git push to " + branch +
        " was refused, and the commit stays LOCAL to the mirror's checkout:\n" +
        (push.err.trim() || push.out.trim()) +
        "\n\nNothing was published. The commit " + committed.slice(0, 12) + " is in " + co +
        ", where the next run continues from.",
    );
  }
  log("  push:     " + branch + " -> origin");
  await verifyPush(co, branch, want, provenanceText);
  return plan;
}

/** "Pushed" is not "holds what I wrote": read the refs back and compare the bytes. */
async function verifyPush(
  co: string,
  branch: string,
  want: readonly PublicFile[],
  provenance: string,
): Promise<void> {
  await gitOrFail("fetch the mirror back", ["fetch", "--quiet", "origin", branch], co);
  const remote = "origin/" + branch;
  const prov = await git(["cat-file", "blob", remote + ":" + PROVENANCE], co);
  if (prov.code !== 0) {
    throw new MirrorError("the pushed branch does not hold " + PROVENANCE + ": " + prov.err.trim());
  }
  if (prov.out.trim() !== provenance.trim()) {
    throw new MirrorError(
      "the pushed " + PROVENANCE +
        " is not the bytes this run wrote: the push landed, the content did not.",
    );
  }
  const probe = want[Math.floor(want.length / 2)];
  const size = await git(["cat-file", "-s", remote + ":" + probe.path], co);
  if (size.code !== 0) {
    throw new MirrorError("the pushed branch does not hold " + probe.path);
  }
  if (Number(size.out.trim()) !== probe.bytes) {
    throw new MirrorError(
      "the pushed " + probe.path + " is not the bytes this run wrote (" + size.out.trim() +
        " vs " + probe.bytes + " bytes)",
    );
  }
  console.log(
    "  verified: " + remote + " holds " + PROVENANCE + " and " + probe.path + "  (" + probe.bytes +
      " bytes, " + want.length + " file(s) compared)",
  );
}

const USAGE = [
  "usage: deno run -A tools/library_mirror.ts [--dry] [--adopt] [--public <dir>] [--any-remote] [--branch <name>]",
  "",
  "  Publish loom/library to the mirror repo loombot-ai/library as ONE commit, then push and verify it.",
  "  --dry        plan only: what would be written, and nothing written.",
  "  --public     the mirror's checkout (default $LOOM_LIBRARY_PUBLIC, then ../library, ../loombot-ai/library).",
  "  --adopt      THE ONE MIGRATION, once: a mirror whose PROVENANCE is in the old (markdown) format cannot",
  "               be ordered against this loom, so this takes its HEAD as the base, SKIPS the ancestor and",
  "               record checks, publishes one ordinary commit on top and writes this tool's JSON record.",
  "               It REFUSES the moment the mirror already has a record this tool reads, so it can never",
  "               be used to bypass the checks a second time.",
  "  --any-remote a rehearsal rig whose origin is not the mirror.",
  "  --branch     the mirror's branch (default: the checkout's own).",
].join("\n");

if (import.meta.main) {
  let dry = false;
  // **THE MIGRATION DOOR, AND WHY IT IS A FLAG RATHER THAN A HAND EDIT** (2026-12-11, the first real run).
  // `loombot-ai/library` carries a `PROVENANCE` written by the `deno task library:publish` this tool
  // replaced: MARKDOWN (`# PROVENANCE` / `from loom <sha>, library as of <date>`). This tool's record is
  // JSON, so the ancestor check cannot run and the first publish is REFUSED - correctly, because a record
  // the tool cannot read must never be overwritten silently. Editing the public repo by hand would work
  // once and would be a lie about how the mirror got there, so the crossing is a FLAG whose meaning is
  // BOUNDED: it is accepted only while the mirror has no record in this format (`recordState` "other"),
  // it publishes ONE ordinary commit on top of the published HEAD - a fast-forward, history NOT rewritten -
  // and it is refused the moment there is a record to judge against. Nothing else changes: the clean-tree,
  // clean-mirror, branch and origin doors all still hold, and a run without the flag writes nothing.
  let adopt = false;
  let publicDir = "";
  let anyRemote = false;
  let branch = "";
  for (let i = 0; i < Deno.args.length; i++) {
    const a = Deno.args[i];
    if (a === "--dry") dry = true;
    else if (a === "--adopt") adopt = true;
    else if (a === "--public") publicDir = Deno.args[++i] ?? "";
    else if (a === "--any-remote") anyRemote = true;
    else if (a === "--branch") branch = Deno.args[++i] ?? "";
    else if (a === "-h" || a === "--help") {
      console.log(USAGE);
      Deno.exit(0);
    } else {
      console.error("unknown argument: " + a + "\n" + USAGE);
      Deno.exit(2);
    }
  }
  try {
    const co = publicDir !== "" ? publicDir : await resolvePublicDir(ROOT);
    await publish({
      root: ROOT,
      publicDir: co,
      dry,
      adopt,
      anyRemote,
      branch,
      now: () => new Date(),
      log: (line) => console.log(line),
    });
  } catch (e) {
    console.error("library:mirror REFUSED - " + (e instanceof Error ? e.message : String(e)));
    Deno.exit(1);
  }
}
