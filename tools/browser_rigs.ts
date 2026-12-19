/**
 * EVERY BROWSER RIG, RUN AND SUMMARISED (`deno task browser-rigs`).
 *
 * The rigs in `test/browser-test/` drive a real headless Chrome and are not in `deno task check` (a gate that
 * needs a browser is red on a machine without one), so a markup move could leave one red for weeks with nothing
 * saying so. This runs them and says which hold on THIS tree.
 *
 * A RIG SAYS HOW IT IS RUN ON ITS FIRST LINE (after a shebang): `// rig: <words> [— needs <what>]`, the words from
 * `local` (Chrome and this tree, nothing else - the default set), `long` (an hour; `--long`), `account` (the
 * deployed account service and a test account) and `edge` (a local relay edge with wrangler) - both `--all` - and
 * `measures` (it writes numbers and asserts nothing). A rig needs no arguments: each defaults its own evidence to a
 * temporary directory (`lib/rig.ts`). The helpers it imports live in `lib/`, which is not globbed.
 * `tests/browser_rigs_markup_test.ts` fails the normal gate when a rig has no header.
 *
 * A ROW IS ONE OF
 *   held     exit 0, and the rig printed `<n> claims judged` with n > 0
 *   ran      exit 0 from a rig that `measures`: it ran to the end, which is not a pass
 *   failed   exit non-zero: a claim was false
 *   crash    an uncaught error, the timeout, or exit 0 with no claims judged - the rig proved nothing
 *   skipped  a kind not asked for, or exit 3 with `PRECONDITION:` (this machine lacks what it needs)
 *
 *   deno task browser-rigs [-- [--long] [--all] [name ...]]
 *
 * It builds first (most rigs serve the built bundle). Exit 0 only when every rig that ran held or ran. One at a
 * time, about 30 minutes for the local set; each log is kept in a temporary directory it prints.
 */
import { join } from "@std/path";

const ROOT = decodeURIComponent(new URL("..", import.meta.url).pathname);
export const RIG_DIR = join(ROOT, "test/browser-test");
const KINDS = ["local", "long", "account", "edge", "measures"];

export interface Rig {
  name: string;
  file: string;
  words: string[];
  needs: string;
}

/** The header of one rig's source, or null when it has none (or one with a word that is not a kind). */
export function header(src: string): { words: string[]; needs: string } | null {
  const line = src.split("\n").find((l) => !l.startsWith("#!")) ?? "";
  const m = line.match(/^\/\/ rig: ([a-z ]+?)(?: — needs (.+))?$/);
  if (!m) return null;
  const words = m[1].split(" ");
  return words.every((w) => KINDS.includes(w)) ? { words, needs: m[2] ?? "" } : null;
}

export function rigs(): (Rig | { name: string; file: string; words: null })[] {
  return [...Deno.readDirSync(RIG_DIR)].filter((e) => e.isFile && e.name.endsWith(".ts")).map((e) =>
    e.name
  )
    .sort().map((file) => {
      const h = header(Deno.readTextFileSync(join(RIG_DIR, file)));
      return h
        ? { name: file.slice(0, -3), file, ...h }
        : { name: file.slice(0, -3), file, words: null };
    });
}

/** One rig's verdict, from its exit and its log. */
export function verdict(rig: Rig, code: number, timedOut: boolean, log: string): [string, string] {
  // Deno colours its own error lines; the verdict reads the words.
  // deno-lint-ignore no-control-regex
  log = log.replace(/\x1b\[[0-9;]*m/g, "");
  const lines = log.split("\n").map((l) => l.trim()).filter(Boolean);
  const said = (re: RegExp) => lines.find((l) => re.test(l));
  const failLine = said(/^RIG FAILED|(^|\] )FAILED:/) ?? said(/^FAIL\b/) ?? lines.at(-1) ?? "";
  if (timedOut) return ["crash", "killed at the timeout; last: " + (lines.at(-1) ?? "")];
  if (code === 3 && /PRECONDITION:/.test(log)) return ["skipped", said(/PRECONDITION:/) ?? ""];
  if (/error: Uncaught/.test(log)) return ["crash", said(/error: Uncaught/) ?? ""];
  if (code !== 0) return ["failed", failLine];
  if (rig.words.includes("measures")) return ["ran", lines.at(-1) ?? ""];
  const n = [...log.matchAll(/^(\d+) claims judged$/gm)].map((m) => Number(m[1])).at(-1);
  if (!n) {
    return [
      "crash",
      n === 0 ? "exit 0 with 0 claims judged" : "exit 0 with no `claims judged` line",
    ];
  }
  return ["held", n + " claims judged"];
}

if (import.meta.main) {
  const args = Deno.args;
  const asked = new Set(["local", ...(args.includes("--long") ? ["long"] : [])]);
  if (args.includes("--all")) ["long", "account", "edge"].forEach((k) => asked.add(k));
  const only = args.filter((a) => !a.startsWith("--")).flatMap((a) => a.split(","));
  const all = rigs().filter((r) => only.length === 0 || only.includes(r.name));
  const build = await new Deno.Command("deno", { args: ["task", "build"], cwd: ROOT }).output();
  if (!build.success) {
    throw new Error("deno task build failed:\n" + new TextDecoder().decode(build.stderr));
  }
  const logs = await Deno.makeTempDir({ prefix: "browser-rigs-" });
  const rows: string[][] = [];
  for (const r of all) {
    if (r.words === null) {
      rows.push([r.name, "crash", "0", "no `// rig:` header on its first line"]);
      continue;
    }
    const where = r.words.find((w) => w !== "measures" && w !== "local") ?? "local";
    if (!asked.has(where)) {
      rows.push([r.name, "skipped", "0", where + (r.needs ? " - needs " + r.needs : "")]);
      continue;
    }
    const t0 = Date.now();
    const child = new Deno.Command("deno", {
      args: ["run", "-A", join(RIG_DIR, r.file)],
      cwd: ROOT,
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, (where === "long" ? 80 : 10) * 60_000);
    const out = await child.output();
    clearTimeout(timer);
    const log = new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr);
    await Deno.writeTextFile(join(logs, r.name + ".log"), log);
    const [v, note] = verdict(r, out.code, timedOut, log);
    rows.push([r.name, v, ((Date.now() - t0) / 1000).toFixed(1), note.slice(0, 160)]);
    console.log(
      v.padEnd(8) + " " + rows.at(-1)![2].padStart(6) + "s  " + r.name + "  " + rows.at(-1)![3],
    );
    for (const l of log.split("\n")) {
      if (l.startsWith("RETIRED ")) console.log("           " + l.slice(0, 200));
    }
  }
  console.log("\nlogs: " + logs);
  const count = (v: string) => rows.filter((r) => r[1] === v).length;
  console.log(
    ["held", "ran", "failed", "crash", "skipped"].map((v) => count(v) + " " + v).join(", "),
  );
  for (const r of rows.filter((r) => r[1] === "failed" || r[1] === "crash")) {
    console.log(r[1].padEnd(8) + " " + r[0] + "  " + r[3]);
  }
  Deno.exit(count("failed") + count("crash") === 0 ? 0 : 1);
}
