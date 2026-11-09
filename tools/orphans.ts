// THE PROCESSES WE LEAVE BEHIND, AND THE ONE COMMAND THAT TAKES THEM AWAY.
//
// MEASURED 2026-11-08 at the end of one night: 23 of them. Seven `esbuild --service` processes (the oldest 8
// DAYS old), six `workerd` children of `wrangler dev` (one of them a day old, one holding port 8797 for five
// hours and answering another lane's rig health check), and one `wrangler` CLI whose parent had died. None of
// them was doing anything; all of them held memory, ports and file handles, and one of them silently made a
// lane measure ANOTHER checkout's database.
//
// WHY THEY SURVIVE, and each reason has its own fix:
//   1. A RIG THAT BOOTS A DEV SERVER AND IS KILLED. `wrangler dev` forks `workerd`; when the shell that
//      started it dies (a test runner's SIGSEGV, a lane that ran out of budget, `sh`'s killAfterSec), the
//      child is reparented to pid 1 and keeps the port. Fix: a rig tears its server down in a `finally`, and
//      refuses to boot when something already answers on its port (`worker/profile_states_check.ts` does).
//   2. ESBUILD'S SERVICE PROCESS. It lingers after the parent build dies. Fix: this tool.
//   3. NOBODY LOOKS. There is no gate for "what did we leave running", so it accumulates across nights.
//
// WHAT IT DOES NOT DO: it never kills a process this machine did not start (it matches our own commands by
// pattern), and it never kills anything younger than `MIN_AGE_S` - a build that is running right now looks
// exactly like a leftover, and the difference is time.

const PATTERNS = [
  /@cloudflare\/workerd-darwin.*workerd serve/,
  /@esbuild\/darwin.*esbuild --service/,
  /node_modules\/wrangler\/wrangler-dist\/cli/, // A LANE'S OWN LOAD GENERATOR: the spinners a lane pins on every core to prove a test is not fighting the
  // clock. Measured 2026-11-09: one was still spinning 4h40m after its lane reported, and it is a `while :`
  // shell in $TMPDIR - a shape invisible to every other check here.
  /while :/,
];

/** Anything younger than this is probably a build someone started a moment ago. */
const MIN_AGE_S = 600;

interface Row {
  readonly pid: number;
  readonly age: number;
  readonly command: string;
}

/** Parent-1 processes matching our patterns, older than `MIN_AGE_S`. */
async function orphans(): Promise<Row[]> {
  const p = new Deno.Command("ps", { args: ["-eo", "pid,ppid,etime,command"] });
  const out = await p.output();
  const text = new TextDecoder().decode(out.stdout);
  const rows: Row[] = [];
  for (const line of text.split("\n").slice(1)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const [, pidText, ppid, etime, command] = m;
    if (ppid.trim() !== "1") continue;
    if (!PATTERNS.some((re) => re.test(command))) continue;
    rows.push({ pid: Number(pidText), age: secondsOf(etime), command: command.trim() });
  }
  return rows.sort((a, b) => b.age - a.age);
}

/** `[DD-]HH:MM:SS` -> seconds. */
function secondsOf(etime: string): number {
  const days = /^(\d+)-/.exec(etime);
  const clock = etime.slice(etime.lastIndexOf("-") + 1).split(":").map(Number);
  const [h, m, s] = clock.length === 3 ? clock : [0, clock[0], clock[1]];
  return (days ? Number(days[1]) * 86_400 : 0) + h * 3_600 + m * 60 + s;
}

const kill = Deno.args.includes("--kill");
const all = await orphans();
const old = all.filter((r) => r.age >= MIN_AGE_S);
if (all.length === 0) {
  console.log("orphans: none - no dev server or bundler service outlived its parent");
  Deno.exit(0);
}
console.log(
  "orphans: " + all.length + " process(es) whose parent is gone" +
    (kill ? "" : " - run with --kill to take the ones older than " + MIN_AGE_S / 60 + " min away"),
);
for (const r of all) {
  const mark = r.age >= MIN_AGE_S ? "old " : "new ";
  console.log(
    "  " + mark + String(r.age).padStart(7) + "s  " + r.pid + "  " + r.command.slice(0, 90),
  );
}
if (!kill) Deno.exit(0);
for (const r of old) {
  try {
    Deno.kill(r.pid, "SIGKILL");
  } catch { /* already gone is the outcome we wanted */ }
}
console.log(
  "orphans: killed " + old.length + " of " + all.length + " (the newer ones were left alone)",
);
