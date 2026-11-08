/**
 * THE DESCRIPTION GATE — the sentence that replaced a file name's selection job.
 *
 * WHY IT EXISTS (card `t20261108-193153-57a1`, notes by the lead, 2026-11-08). A reader used to pick an
 * entry cheaply and mechanically: "I am stuck, so I read a MEMORY; I am doing this, so I read a SKILL." The
 * file NAME carried that decision, and the rename took the name away — the type the two names asserted is
 * blurred in the entries themselves, so it was sometimes a FALSE type and an agent selecting on it was
 * misled. What is left is `description`, which was always the real signal ("already the 'when to read this'
 * line", the card says). A description that is a TITLE — "How to prove a browser-enforced policy",
 * "Facts about this Mac as a container host" — selects nothing: it says what the entry IS when the reader's
 * question is WHEN TO OPEN IT. So the rule is not a style preference, it is the load-bearing one, and this
 * gate is its enforceable form.
 *
 * THE RULE, STATED ONCE: a description must OPEN with a WHEN-TO-READ trigger. Three shapes, and the third is
 * a different language's word order rather than a looser rule:
 *
 *   (a) the English form, which puts the VERB first — `Read when …`, `Read before …`, `Read after …`,
 *       `Read at the start of …`, `Read this first`, `Read right after deploying …`. Anything opening with
 *       the verb `Read` passes; the verb IS the trigger.
 *   (b) the Chinese OPening form — `读…`, `什么时候该读…`, `何时读…`, `先读…`.
 *   (c) the Chinese form, which puts the CONDITION first and the verb last — `负载下门红了、要判断它是真是假时读
 *       —— …`, `在把「名字被占了」当成结论告诉他之前读它 —— …`. The trigger clause ends in the reading verb and is
 *       followed by a dash, a colon or the end of the line. This is not a weakening: it is how the language
 *       says the same thing, and a rule that demanded the verb first would refuse correct Chinese prose.
 *
 * WHAT DOES NOT PASS: a title ("How to X", "Writing X", "Handing work to X"), a status word ("RETIRED
 * SUBJECT - …", "FIXED 2026-10-18 - …", "Measured facts about …"), and a bare summary of what the entry
 * holds. Those are the shapes that were found on this tree and fixed rather than exempted — see the card's
 * report: 694 entry files judged, 25 failed, all 25 rewritten to open with their trigger.
 *
 * WHAT IS NOT JUDGED, and why each is the READER's own scope and not an exemption invented to pass:
 *
 *   probes    `loom/library.ts`'s `NOT_ENTRIES`: where an entry keeps the MEASUREMENT INPUTS instead of
 *             entries, one of them malformed ON PURPOSE (an audit quotes its exact bytes). A gate that reds
 *             on a fixture is a gate somebody switches off, and nothing offers a probe to a reader.
 *   _removed  the library's RETIREMENT folder. `search` skips a directory named `_removed` WHOLE, so no
 *             reader is ever offered one of its entries; their descriptions open with a tombstone ("REMOVED
 *             2026-10-20, out of circulation"), which is the honest sentence for a retired entry and the
 *             wrong one to force into a trigger.
 *
 * The gate REFUSES rather than reports: `deno run -A tools/description_gate.ts` exits 1 and prints every
 * description it refused with its file, because the repair is an edit to that file's one line.
 */
import { join } from "@std/path";
import { frontMatter } from "../loom/front_matter.ts";
import { BUILTIN_DIR, libraryRoots, NOT_ENTRIES, userLibrary } from "../loom/library.ts";

/** The directory search skips whole: a retired entry is read by NO reader (see `loom/search.ts`). */
const RETIRED_DIR = "_removed";

/** A description's opening, one entry per shape of the rule stated at the top of this file. */
export const TRIGGERS: readonly { readonly shape: string; readonly test: RegExp }[] = [
  { shape: "(a) opens with the verb Read", test: /^\s*read\b/i },
  {
    shape: "(b) a Chinese opening: 读…, 什么时候该读…, 先读…",
    test: /^\s*(读|什么时候该读|何时读|先读)/,
  },
  {
    shape: "(c) a Chinese trigger clause ending in the reading verb",
    test: /(之前读|以前读|的时候读|时读|前读)(它|这篇|这个|一遍)?\s*(—|–|-|:|：|。|，|,|$)/,
  },
];

/** THE RULE, as one sentence, for a message and for a doc that has to state it in one line. */
export const RULE =
  "a `description` must OPEN with a when-to-read trigger: `Read when/before/after/at …` (English puts the " +
  "verb first), or a Chinese trigger — 读…, 什么时候该读…, 先读… at the opening, or a clause ending in 的时候读 / " +
  "之前读它 / 时读 followed by a dash or the line's end";

/** Does this description open with a when-to-read trigger — i.e. does it say WHEN to read the entry? */
export function readsAsWhenToRead(description: string): boolean {
  return TRIGGERS.some((t) => t.test.test(description));
}

/** Which shape it matched, or `null` — for a report that can show a good example beside a bad one. */
export function triggerShape(description: string): string | null {
  return TRIGGERS.find((t) => t.test.test(description))?.shape ?? null;
}

/** One entry whose description does not say when to read it. */
export interface Refused {
  readonly path: string;
  readonly description: string;
}

/** What a scan judged, what it refused, and what it never looked at. */
export interface DescriptionScan {
  readonly roots: readonly string[];
  readonly judged: number;
  readonly passed: number;
  readonly refused: readonly Refused[];
  readonly skipped: readonly string[];
}

/** Every entry file under every root, judged by `readsAsWhenToRead`. */
export function scanDescriptions(roots: readonly string[]): DescriptionScan {
  let judged = 0;
  const refused: Refused[] = [];
  const skipped = new Set<string>();
  const walk = (dir: string): void => {
    let items: Deno.DirEntry[];
    try {
      items = [...Deno.readDirSync(dir)];
    } catch {
      return; // absent or unreadable: an empty root is not an error
    }
    // EVERY DIRECTORY'S OWN ENTRY FILES, the ROOT'S INCLUDED: a tree explains itself in the same file every
    // entry uses ("No special case for the top", `loom/library.ts`), the system root's is pasted into every
    // prompt whole, and `read()` opens it like any other entry - so its description selects a reader exactly
    // as much as a leaf's. One pass, so every file is judged once.
    for (const e of items) {
      if (!e.isFile || (e.name !== "README.md" && e.name !== "AGENT.md")) continue;
      const path = join(dir, e.name);
      let body: string;
      try {
        body = Deno.readTextFileSync(path);
      } catch {
        continue;
      }
      judged++;
      const description = (frontMatter(body)?.description ?? "").trim();
      // AN EMPTY DESCRIPTION IS ALSO A FINDING OF `loom/doctor_library.ts`'s `checkFrontMatter`, and it
      // cannot satisfy this rule either: a description nobody wrote says nothing about when to read.
      if (description === "" || !readsAsWhenToRead(description)) {
        refused.push({ path, description });
      }
    }
    for (const e of items) {
      if (!e.isDirectory) continue;
      if (e.name.startsWith(".")) continue;
      if (NOT_ENTRIES.has(e.name) || e.name === RETIRED_DIR) {
        skipped.add(e.name);
        continue;
      }
      walk(join(dir, e.name));
    }
  };
  for (const root of roots) walk(root);
  return { roots, judged, passed: judged - refused.length, refused, skipped: [...skipped].sort() };
}

/** Every refusal as one readable block: what a red says has to name the file and quote the sentence. */
export function report(scan: DescriptionScan): string {
  if (!scan.refused.length) return "";
  const lines = [
    "A DESCRIPTION THAT DOES NOT SAY WHEN TO READ IT, " + scan.refused.length + " of " +
    scan.judged +
    " entry file(s):",
    "",
    RULE,
    "— and a title, a status word or a summary of the contents selects nothing, which is the job this",
    "sentence does now that the file name no longer carries it (card t20261108-193153-57a1).",
    "",
  ];
  for (const r of scan.refused.slice(0, 40)) {
    lines.push("  " + r.path + (r.description === "" ? "  (no description)" : ""));
    if (r.description) lines.push("    " + r.description.slice(0, 160));
  }
  if (scan.refused.length > 40) lines.push("  … and " + (scan.refused.length - 40) + " more");
  return lines.join("\n");
}

if (import.meta.main) {
  const roots = libraryRoots(BUILTIN_DIR, userLibrary(undefined));
  const scan = scanDescriptions(roots);
  const text = report(scan);
  if (text) {
    console.error(text);
    Deno.exit(1);
  }
  console.log(
    "description gate: " + scan.judged + " entry file(s) under " + roots.length +
      " library root(s), every description opens with a when-to-read trigger" +
      (scan.skipped.length ? " (not judged: " + scan.skipped.join(", ") + ")" : "") + ".",
  );
}
