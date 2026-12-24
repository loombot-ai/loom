#!/usr/bin/env -S deno run -A
/**
 * MEASURE WHICH TEST FILES READ THE SHIPPED LIBRARY'S MARKDOWN — the measurement behind
 * `SUPPORT_TREES` in `tools/test_changed.ts`, kept so it can be re-run rather than trusted.
 *
 * It runs the whole suite once with every `.md` under `loom/library/` DENIED to it
 * (`deno test -A --deny-read=<those files> --parallel tests/`): a test that reads one fails. Each failing file is
 * then compared with what `test_changed` already selects on a README edit (the tree's measured `readers` plus
 * its derived `scan`), and every failing file that neither names is printed as MISSING, with exit 1.
 *
 * A failure that has nothing to do with the denial (a flake) shows up as a candidate too: run it again, and add
 * a file to `readers` only when it fails here twice. A whole-suite run: about as long as `deno task test:all`.
 *
 * Usage: deno run -A tools/measure_library_readers.ts
 */
import { join } from "@std/path";
import { newTempRoot, sweepTemp } from "./run_tests.ts";
import { repoRoot, scannedTrees, SUPPORT_TREES, testFiles } from "./test_changed.ts";

/** Every markdown file under `dir`, absolute. */
function markdownUnder(dir: string): string[] {
  const out: string[] = [];
  for (const e of Deno.readDirSync(dir)) {
    const p = join(dir, e.name);
    if (e.isDirectory) out.push(...markdownUnder(p));
    else if (e.isFile && e.name.endsWith(".md")) out.push(p);
  }
  return out;
}

/** The test files a `deno test` report names under FAILURES — `<name> => ./tests/x_test.ts:12:6`. */
export function failingFiles(report: string): string[] {
  // deno-lint-ignore no-control-regex
  const plain = report.replace(/\x1b\[[0-9;]*m/g, "");
  const at = plain.lastIndexOf(" FAILURES ");
  const section = at < 0 ? "" : plain.slice(at);
  const files = new Set<string>();
  for (const m of section.matchAll(/=> \.\/([^:\s]+):\d+:\d+/g)) files.add(m[1]);
  return [...files].sort();
}

async function main(): Promise<number> {
  const root = repoRoot();
  const denied = markdownUnder(join(root, "loom", "library"));
  console.log("measure: " + denied.length + " library .md files denied; running the suite once…");
  const tempRoot = await newTempRoot();
  const out = await new Deno.Command(Deno.execPath(), {
    args: ["test", "-A", "--deny-read=" + denied.join(","), "--parallel", "tests/"],
    cwd: root,
    env: { TMPDIR: tempRoot },
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  console.log("measure: " + await sweepTemp(tempRoot));
  const report = new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr);
  const failing = failingFiles(report);
  const tree = SUPPORT_TREES.find((t) => t.pattern.test("loom/library/x/README.md"));
  const [scanned] = await scannedTrees(root, await testFiles(root), tree ? [tree] : []);
  const known = new Set(scanned?.readers ?? []);
  const missing = failing.filter((f) => !known.has(f));
  console.log("measure: " + failing.length + " test file(s) failed with the library denied:");
  for (const f of failing) {
    console.log("  " + f + (known.has(f) ? "" : "   <- MISSING from SUPPORT_TREES"));
  }
  if (missing.length > 0) {
    console.log(
      "measure: " + missing.length +
        " reader(s) a README edit would NOT select. Add each to `readers` in " +
        "tools/test_changed.ts once it fails here twice (a single failure may be a flake).",
    );
    return 1;
  }
  console.log("measure: every reader is selected by a README edit.");
  return 0;
}

if (import.meta.main) Deno.exit(await main());
