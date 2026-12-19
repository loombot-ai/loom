/**
 * EVERY BROWSER RIG, RUN ONE AT A TIME AND SUMMARISED (`deno task browser-rigs [-- name ...]`).
 *
 * The rigs in `test/browser-test/*.ts` (not `lib/`) drive a real headless Chrome, so they are not in `deno task
 * check`. A rig's EXIT CODE is its verdict: 0 held, 1 failed, 3 skipped (it checked its own preconditions - the
 * account service, a test account, wrangler, the real CLI, an hour with RIG_LONG=1 - and said `PRECONDITION:`),
 * anything else (an uncaught signal, the timeout) a crash. It builds first; each log is kept in a folder it prints.
 */
import { join } from "@std/path";

const ROOT = decodeURIComponent(new URL("..", import.meta.url).pathname);
const RIG_DIR = join(ROOT, "test/browser-test");
const VERDICT: Record<number, string> = { 0: "held", 1: "failed", 3: "skipped" };
const LIMIT_MS = (Deno.env.get("RIG_LONG") === "1" ? 90 : 15) * 60_000;

const only = Deno.args.map((a) => a.replace(/\.ts$/, ""));
const rigs = [...Deno.readDirSync(RIG_DIR)].filter((e) => e.isFile && e.name.endsWith(".ts"))
  .map((e) => e.name.slice(0, -3)).filter((n) => only.length === 0 || only.includes(n)).sort();
if (!(await new Deno.Command("deno", { args: ["task", "build"], cwd: ROOT }).output()).success) {
  throw new Error("deno task build failed");
}
const logs = await Deno.makeTempDir({ prefix: "browser-rigs-" });
const rows: string[] = [];
for (const name of rigs) {
  const t0 = Date.now();
  const child = new Deno.Command("deno", {
    args: ["run", "-A", join(RIG_DIR, name + ".ts")],
    cwd: ROOT,
    env: { NO_COLOR: "1" },
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const timer = setTimeout(() => child.kill("SIGKILL"), LIMIT_MS);
  const out = await child.output();
  clearTimeout(timer);
  const log = new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr);
  await Deno.writeTextFile(join(logs, name + ".log"), log);
  const lines = log.split("\n").map((l) => l.trim());
  const note = lines.find((l) => /FAILED:|^RIG FAILED|PRECONDITION:/.test(l)) ??
    lines.find((l) => l.startsWith("error: ")) ?? "";
  const verdict = out.signal ? "crash" : VERDICT[out.code] ?? "crash";
  const secs = ((Date.now() - t0) / 1000).toFixed(1).padStart(7);
  rows.push(`${verdict.padEnd(8)} ${secs}s  ${name}  ${note.slice(0, 160)}`);
  console.log(rows.at(-1));
}
console.log("\nlogs: " + logs + "\n" + rows.join("\n"));
Deno.exit(rows.some((r) => /^(failed|crash)/.test(r)) ? 1 : 0);
