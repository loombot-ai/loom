/**
 * EVERY PATH A COMMENT OR A STRING NAMES, `ls`ed — a REPORT, NOT A GATE, and the reason is measured.
 *
 * WHY IT IS NOT A TEST (card t20261019-101809-592b, question 3: "if that can be a test rather than a run").
 * Measured on this tree 2026-10-19, the day after the sweep that cleared 26 dead names (card 9bb7):
 *
 *     cited sites   1257 in comments + 370 in strings   (457 .ts/.js files)
 *     distinct      332 in comments + 150 in strings
 *     ABSENT          31 in comments (78 sites) + 28 in strings (65 sites)
 *
 * A guard would have to fail on those 31 — and most of them must STAY absent:
 *
 *   - FIXTURE NAMES. `tests/a.ts`, `tests/.wsreal.ts`, `docs/a.md`, `loom/tiny.ts`, `loombot/.ts` are written
 *     into a temp dir by the test that names them, which is why they are absent from the tree and correct.
 *   - DATED RECORDS. `loombot/game.ts`, `loombot/master_key.ts`, `tools/lanes.ts`, `tests/game_test.ts` are
 *     `deleted 2026-10-01` in prose; `client/remote.js`, `relay/peer/main.ts`, `relay/peer_page.ts` and the
 *     `docs/tracking/` entries are records of what was true on a date. The tree's own idiom for these is a
 *     citation that names the COMMIT (loom/worker/worker.ts:214) — the path is history, not a claim.
 *   - THE SIBLING REPO. `loom-hq/apps/loom-relay/...` is invisible here BY CONSTRUCTION (the lookbehind
 *     refuses a match preceded by `/`), so a citation that moved there is not counted at all — but
 *     `tests/relay_worker_test.ts` and `loom/repl/js_repl.js` (a name that exists only in a PACKAGED tree)
 *     are absent here and true where they point.
 *   - And a path in a STRING is usually a name a test writes, not a citation at all.
 *
 * So an allowlist of ~25 entries would be the maintenance, and that allowlist would itself be the next
 * silent exclusion — the disease this card is about, wearing the guard's uniform. What a test CANNOT do is
 * the judgement the sweep actually needed: FIX when the sentence is a live claim the code disagrees with,
 * LEAVE when it is a record (see the library entry `sweeping-a-tree-for-dead-paths`, which has the three
 * false-positive traps and the before/after numbers). Hence: a RUN, a second long, that prints the worklist
 * with the sites and lets a person decide. Run it when you touch prose, or when a card asks what the tree
 * still claims.
 *
 * Usage: deno task paths:prose             comments first (the prose a reader follows), then strings
 *        deno task paths:prose --json      the same reading as JSON, for a script
 */
import { fromFileUrl } from "@std/path";

/**
 * A tree-looking path. THE LOOKBEHIND IS THE WHOLE TRICK: without `/` in it, `~/.loom/loombot/x.json` and
 * `loom-hq/docs/x.md` match the tree path `loombot/x.json` / `docs/x.md` and the report fills with foreign
 * paths (3 of the 80 "absent" paths in the first sweep were exactly that, in ~8 sites).
 */
const PATH_RX =
  /(?<![.\w/-])((?:relay|loombot|client|shared|loom|tools|tests|docs|servers)\/[A-Za-z0-9_@./-]*\.(?:ts|tsx|js|json|md|toml|html|css))(?![A-Za-z0-9_])/g;

/** Directory names that are never walked: not the repository's source. */
const SKIP_ALWAYS = new Set([".git", "node_modules"]);

/**
 * Files this report does not scan, and the reason is the tool's own shape: THIS file's header names the
 * absent paths it is explaining (that is what a header is for), so scanning it made every one of them read
 * as one more live citation, from a file whose whole subject is that they are not. One name, and it is this
 * file: a report of dead paths does not have to be told that its own examples are dead.
 */
const NAMES_THE_EXAMPLES = new Set(["tools/prose_paths.ts"]);

type Site = { file: string; line: number; text: string };

/** Split a source file into comment text and string text. Deliberately dumb: a scanner, not a parser. */
function spans(src: string) {
  const comments: Site[] = [];
  const strings: Site[] = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  const push = (into: Site[], startLine: number, text: string) =>
    into.push({ file: "", line: startLine, text });
  while (i < n) {
    const c = src[i];
    if (c === "\n") {
      line++;
      i++;
    } else if (c === "/" && src[i + 1] === "/") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      push(comments, line, src.slice(i, stop));
      i = stop;
    } else if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      push(comments, line, src.slice(i, stop));
      line += src.slice(i, stop).split("\n").length - 1;
      i = stop;
    } else if (c === '"' || c === "'" || c === "`") {
      const q = c;
      let j = i + 1;
      while (j < n) {
        if (src[j] === "\\") j += 2;
        else if (src[j] === q) break;
        else j++;
      }
      push(strings, line, src.slice(i, j + 1));
      line += src.slice(i, j + 1).split("\n").length - 1;
      i = j + 1;
    } else i++;
  }
  return { comments, strings };
}

async function walk(root: string, rel = "", out: string[] = []): Promise<string[]> {
  for await (const e of Deno.readDir(root + (rel ? "/" + rel : ""))) {
    const childRel = rel ? rel + "/" + e.name : e.name;
    if (e.isDirectory) {
      if (SKIP_ALWAYS.has(e.name)) continue;
      await walk(root, childRel, out);
    } else if (e.name.endsWith(".ts") || e.name.endsWith(".js")) out.push(childRel);
  }
  return out;
}

if (import.meta.main) {
  const root = fromFileUrl(new URL("..", import.meta.url));
  const cfg = JSON.parse(await Deno.readTextFile(root + "/deno.json")) as { exclude?: string[] };
  const excluded = cfg.exclude ?? [];
  const files = (await walk(root))
    .filter((f) => !excluded.some((d) => f === d || f.startsWith(d + "/")))
    .filter((f) => !NAMES_THE_EXAMPLES.has(f));

  const inComments = new Map<string, Site[]>();
  const inStrings = new Map<string, Site[]>();
  const add = (into: Map<string, Site[]>, file: string, sites: Site[]) => {
    for (const s of sites) {
      for (const m of s.text.matchAll(PATH_RX)) {
        const list = into.get(m[1]) ?? [];
        list.push({ file, line: s.line, text: s.text.replace(/\s+/g, " ").trim().slice(0, 96) });
        into.set(m[1], list);
      }
    }
  };
  for (const f of files) {
    const src = await Deno.readTextFile(root + "/" + f);
    const s = spans(src);
    add(inComments, f, s.comments);
    add(inStrings, f, s.strings);
  }

  const absent = (m: Map<string, Site[]>) => {
    const out: [string, Site[]][] = [];
    for (const [p, sites] of m) {
      try {
        Deno.statSync(root + "/" + p);
      } catch {
        out.push([p, sites]);
      }
    }
    return out.sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  };
  const absentComments = absent(inComments);
  const absentStrings = absent(inStrings);
  const sites = (m: Map<string, Site[]>) => [...m.values()].reduce((s, x) => s + x.length, 0);

  if (Deno.args.includes("--json")) {
    console.log(JSON.stringify(
      {
        files: files.length,
        comments: { distinct: inComments.size, sites: sites(inComments), absent: absentComments },
        strings: { distinct: inStrings.size, sites: sites(inStrings), absent: absentStrings },
      },
      null,
      2,
    ));
    Deno.exit(0);
  }

  console.log(
    `prose paths: ${files.length} files, ${sites(inComments)} path sites in comments ` +
      `(${inComments.size} distinct), ${sites(inStrings)} in strings (${inStrings.size} distinct)`,
  );
  const show = (label: string, list: [string, Site[]][], other: Map<string, Site[]>) => {
    console.log(
      `\n${label}: ${list.length} absent ` +
        `(${list.reduce((s, x) => s + x[1].length, 0)} sites)`,
    );
    for (const [p, where] of list) {
      const files = [...new Set(where.map((w) => w.file))];
      const fixture = other.has(p) ? "  ALSO a string literal — likely a name a test writes" : "";
      console.log(
        `  ${String(where.length).padStart(3)}x  ${p}   [${files.length} file(s)]${fixture}`,
      );
      for (const w of where.slice(0, 2)) console.log(`         ${w.file}:${w.line}  ${w.text}`);
    }
  };
  // Comments FIRST: a path in prose is a claim a reader is meant to follow. A path in a string is usually a
  // name a program writes, which is why the two are never mixed in one list.
  show("ABSENT, cited in a COMMENT", absentComments, inStrings);
  show("ABSENT, cited in a STRING only", absentStrings, inComments);
  console.log(
    "\nFIX the live claims, LEAVE the dated records (`deleted`, `was`, `git show <sha>:<path>`, a PLAN or " +
      "CHANGELOG entry) — see `sweeping-a-tree-for-dead-paths` in the library for the line between them.",
  );
}
