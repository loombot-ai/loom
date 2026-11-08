/**
 * TYPE-CHECK EVERY `.ts` FILE THE REPOSITORY OWNS, MINUS A NAMED, REASONED FEW.
 *
 * WHY THIS EXISTS, MEASURED (2026-10-19, card t20261019-101809-592b). The gate's type check was ONE entry
 * point — `deno check relay/peer/dev_check.ts` — and `deno test` loads what its 189 test files import. Of
 * the 440 `.ts`/`.tsx` files this tree owned that night, **54 were reached by NEITHER**: `loombot/main.ts`
 * (the daemon's own binary), `loom/repl/js_repl.ts` (the program every repl child runs), the twelve
 * `tests/fixtures/*.ts` a test spawns rather than imports, the MCP servers, the hand-run tools, the library
 * entries `loadTools` loads, the type-only modules, and `relay/peer/client.ts`. `deno check loombot/main.ts`
 * was GREEN that day — so nothing was broken; the hole was that nothing WOULD have said so.
 *
 * The fix is not a longer list of entry points: it is to stop asking about reachability at all. Every file
 * is a ROOT here, in ONE `deno check` invocation, so a file that nothing imports and nothing spawns cannot
 * hide — which is exactly the shape that killed `tests/fixtures/relay_worker_fakes.ts` (10,492 B, zero
 * importers, `deno check` on it red with TS2307, and invisible to every gate for as long as it sat there;
 * see the library entry `a-file-nothing-imports-passes-every-gate`).
 *
 * THE EXCLUSIONS ARE THE POINT OF THIS FILE, AND EACH ONE CARRIES ITS REASON — a silent exclusion is what
 * produced the card. There are two kinds, and both are printed by a run rather than left implicit:
 *
 *   - `EXCLUDED`: files that CANNOT be type-checked, because they are plain JavaScript inside a `.ts` file
 *     (they are loaded by the repl's `loadTools`, which is a dynamic `import()` of a runtime-built URL —
 *     Deno TRANSPILES that without type-checking it). `tests/check_tree_test.ts` asserts that each one
 *     still EXISTS and still FAILS `deno check`, so an exclusion that has become checkable fails the suite
 *     and gets removed instead of rotting.
 *   - `deno.json`'s own `exclude` list, which this walk honours and PRINTS. That list is the other place a
 *     file can vanish from every gate — and it is the STRONGER of the two, measured 2026-10-19: naming a
 *     file under an excluded directory as an argument to `deno check` does not check it. Deno answers
 *     `Warning No matching files found` and EXITS 0, so an excluded file is invisible even when a person
 *     asks for it by name. `gym/harbor` (96 tracked files, 19 `.ts`) is excluded because two of its
 *     fixtures are container-only and fail type-check on a laptop (measured 2026-10-13: `--ignore` replaced
 *     the config's `exclude`, put the directory back into the suite, and they started failing).
 *
 * WHAT IT DOES NOT COVER, named rather than discovered later: `deno fmt --check` and `deno lint` run over
 * the whole tree before this (in `deno task check`) and read every file; a `.js` file is not type-checked
 * by anything (deno check transpiles it and says nothing about its types) — `client/*.js` is the built page,
 * and `client/platform.relay.js` is what reaches `relay/peer/client.ts`, which is why that file has a
 * reader in the OTHER repository's build and none here.
 *
 * COST, measured on this tree 2026-10-19 with a warm DENO_DIR: 437 roots in ONE invocation, 9.6 s, against
 * 1.6 s for `deno check relay/peer/dev_check.ts` alone — the graphs are shared, so the tree costs about what
 * its largest graph costs. That is ~1.5% of `deno task check` (691 s measured for the whole gate).
 *
 * REPRODUCING THE 54, the number this replaced: `deno info --json --no-lock` over
 * `relay/peer/dev_check.ts` plus each of the 189 `*_test.ts` files the suite discovers, following every
 * dependency that carries a `code` OR a `type` specifier. A type-only edge loads nothing at run time, but
 * `deno check` DOES check the file it points at — the first reading here counted only `code` edges and
 * reported 56 unreached, two of which (`loom/providers/types.ts`, `loom/worker/types.ts`) were
 * `import type` targets that had been checked all along. Nothing in the tree uses that graph any more.
 *
 * Usage: deno task typecheck            what the gate runs
 *        deno task typecheck --explain  the exclusions with their full reasons, and nothing else
 *        deno task typecheck --list     the files it would hand to `deno check`, one per line
 */
import { fromFileUrl } from "@std/path";

export type Exclusion = { path: string; reason: string };

/** Files that cannot be type-checked, each with the reason and the measurement behind it. */
export const EXCLUDED: Exclusion[] = [
  {
    path: "loom/library/browser-for-online-tasks/chrome.ts",
    reason:
      "plain JavaScript in a `.ts` file, loaded by the repl's `loadTools` — a dynamic `import()` of a " +
      "runtime-built URL, which Deno transpiles without type-checking it. Measured 2026-10-19: importing " +
      "it from a repl succeeds (`LOADED attach,close,dispose,ev,goto,launch,shot,wait`) while " +
      "`deno check loom/library/browser-for-online-tasks/chrome.ts` reports implicit-`any` errors " +
      "(TS7034/TS7006). See MEMORY.md and SKILL.md beside it.",
  },
  {
    path: "loom/library/browser-for-online-tasks/safari.ts",
    reason:
      'the same shape as chrome.ts, and its own header says so: "Plain JS inside a .ts file on purpose: ' +
      'nothing to type-strip wrongly when loadTools loads it". `loadTools` transpiles it; `deno check` ' +
      "cannot.",
  },
];

/** Directory names that are never walked, whatever the config says: not the repository's source. */
const SKIP_ALWAYS = new Set([".git", "node_modules"]);

type Config = { exclude?: string[] };

/** The dirs `deno.json` excludes, which this walk skips: the second kind of exclusion, printed by a run. */
export async function configExcludes(root: string): Promise<string[]> {
  const cfg = JSON.parse(await Deno.readTextFile(root + "/deno.json")) as Config;
  return cfg.exclude ?? [];
}

const under = (rel: string, dir: string) => rel === dir || rel.startsWith(dir + "/");

/** Every `.ts`/`.tsx` the repository owns: the walk's answer, with no reachability in it. */
export async function treeFiles(root: string): Promise<string[]> {
  const excluded = await configExcludes(root);
  const out: string[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    for await (const e of Deno.readDir(dir)) {
      const childRel = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory) {
        if (SKIP_ALWAYS.has(e.name) || excluded.some((x) => under(childRel, x))) continue;
        await walk(dir + "/" + e.name, childRel);
      } else if (e.name.endsWith(".ts") || e.name.endsWith(".tsx")) out.push(childRel);
    }
  };
  await walk(root, "");
  return out.sort();
}

/** How many files the skipped directories hold, so a skip prints a size rather than a silence. */
async function skippedCount(root: string, dir: string): Promise<number> {
  let n = 0;
  const walk = async (d: string): Promise<void> => {
    for await (const e of Deno.readDir(d)) {
      if (e.isDirectory) await walk(d + "/" + e.name);
      else if (e.name.endsWith(".ts") || e.name.endsWith(".tsx")) n++;
    }
  };
  try {
    await walk(root + "/" + dir);
  } catch {
    // a directory that is not in this checkout (workspaces, dist) is simply nothing
  }
  return n;
}

if (import.meta.main) {
  const root = fromFileUrl(new URL("..", import.meta.url));
  const files = await treeFiles(root);
  const excluded = new Set(EXCLUDED.map((e) => e.path));
  const toCheck = files.filter((f) => !excluded.has(f));

  for (const e of EXCLUDED) {
    try {
      await Deno.stat(root + "/" + e.path);
    } catch {
      throw new Error(
        `check_tree: ${e.path} is excluded here and DOES NOT EXIST — a stale exclusion is a silent one. ` +
          `Remove it from EXCLUDED in tools/check_tree.ts.`,
      );
    }
  }

  const configDirs = (await configExcludes(root)).filter((d) => !SKIP_ALWAYS.has(d));
  const skipped: string[] = [];
  for (const d of configDirs) skipped.push(`${d} (${await skippedCount(root, d)} .ts)`);

  if (Deno.args.includes("--explain")) {
    for (const e of EXCLUDED) console.log(`excluded  ${e.path}\n          ${e.reason}`);
    console.log(
      `\nskipped — deno.json's \`exclude\`, which deno check honours even when a file is named by hand ` +
        `(\`Warning No matching files found\`, exit 0): ${skipped.join(", ") || "nothing"}`,
    );
    console.log(
      "skipped — never source: .git, node_modules\n" +
        `\nchecked: ${toCheck.length} files, each as a ROOT of one \`deno check\` invocation. ` +
        "See the header of tools/check_tree.ts for why.",
    );
    Deno.exit(0);
  }

  if (Deno.args.includes("--list")) {
    for (const f of toCheck) console.log(f);
    Deno.exit(0);
  }

  console.log(
    `typecheck: ${toCheck.length} files as entry points, ${EXCLUDED.length} excluded by name ` +
      `(${
        EXCLUDED.map((e) => e.path).join(", ")
      }), ${skipped.length} dirs skipped by deno.json's exclude ` +
      `(${skipped.join(", ")}).`,
  );
  console.log("           why, per file: `deno task typecheck --explain`");

  const cmd = new Deno.Command(Deno.execPath(), {
    args: ["check", ...toCheck],
    cwd: root,
    stdin: "null",
    stdout: "inherit",
    stderr: "inherit",
  });
  Deno.exit((await cmd.spawn().status).code);
}
