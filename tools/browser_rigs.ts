/**
 * THE BROWSER RIGS, ALL OF THEM, AND ONE LINE EACH (`deno task browser-rigs`).
 *
 * WHY THIS EXISTS. `test/browser-test/` holds rigs that drive a REAL headless Chrome over CDP against the page
 * loombot ships. None of them is in `deno task check` (a gate that needs a browser is red on a machine without
 * one), so a markup change could leave a rig red for weeks with nothing saying so: on 2026-12-20 three of them
 * (`role_gate.ts`, `settings_page_shots.ts`, `model_dialog_rig.ts`) were found red on main from markup moves
 * nobody re-ran them after. This runner is the one command that says which rigs hold on THIS tree, and
 * `RIGS` below is the inventory: `tests/browser_rigs_manifest_test.ts` fails the normal gate when a `.ts` file
 * in `test/browser-test/` is not listed here, so a new rig cannot be added without saying how it is run.
 *
 * WHAT A ROW SAYS. Every rig is run as `deno run -A <file> <args>` from the tree root, with its output in
 * `<evidence>/<name>.log`. Its verdict is:
 *
 *   held     exit 0 - every claim the rig makes held
 *   ran      exit 0 from a rig marked `measures`: it measured and wrote its report, and it asserts nothing
 *   failed   exit non-zero, and the log does not hold an uncaught error - a claim was false
 *   crash    an uncaught error, or the run was killed at its timeout - the rig never reached its verdict
 *   skipped  the rig needs something this machine is not given (`needs` says what); it is NOT run
 *
 * THE KINDS. `local` rigs need Chrome and this tree, nothing else - they are the default set. `long` rigs are
 * local but measure a long window (an hour idle); `--long` adds them. `account` rigs sign in to the deployed
 * account service and bind to the deployed relay with a TEST account whose password is not in this
 * repository; `edge` rigs stand up a local relay edge from the relay's own (separate) repository with
 * `wrangler`. Both are listed so the inventory is whole, and are run only with `--all` on a machine set up
 * for them. `helper` files are modules other rigs import and are never run.
 *
 * USAGE
 *   deno task browser-rigs                         every local rig, one at a time, and the table
 *   deno task browser-rigs -- --only role_gate     one rig (repeatable, or comma-separated)
 *   deno task browser-rigs -- --jobs 3             three at a time (timings get noisier)
 *   deno task browser-rigs -- --long --all         add the long and the account/edge rigs
 *   deno task browser-rigs -- --json out.json      the rows as JSON as well
 *   deno task browser-rigs -- --list               the inventory, nothing run
 *
 * `deno task build` runs first (most rigs serve the BUILT bundle, `loombot/page_assets.json`). Exit 0 only
 * when every rig that ran held. `CHROME=/path` overrides the browser, as it does in each rig.
 */
import { join } from "@std/path";

export type RigKind = "local" | "long" | "account" | "edge" | "helper";

export interface Rig {
  /** The file, relative to `test/browser-test/`. */
  readonly file: string;
  readonly kind: RigKind;
  /** Arguments, given the tree root and a scratch directory of the rig's own. */
  readonly args?: (tree: string, scratch: string) => string[];
  /** Seconds before the run is killed and called a crash. */
  readonly timeoutSec?: number;
  /** What a skipped rig needs, or what a helper is for. */
  readonly needs?: string;
  /**
   * A PROBE, NOT A GATE: it MEASURES (writes its numbers to a report) and asserts nothing, so exit 0 means it ran
   * to the end and NOT that something held. Its row says `ran`, and it is counted apart, so a table of these never
   * reads as a table of passes. Turning one into a gate is giving it claims; until then this flag says so.
   */
  readonly measures?: true;
}

const ev = (_t: string, s: string): string[] => ["--evidence", join(s, "evidence")];
const checkout = (
  t: string,
  s: string,
): string[] => ["--checkout", t, "--rig", s, "--evidence", join(s, "evidence")];
const positional = (t: string, s: string): string[] => [t, join(s, "out.json")];

export const RIGS: readonly Rig[] = [
  // ── helpers: imported, never run ────────────────────────────────────────────────────────────────────
  { file: "cdp.ts", kind: "helper", needs: "the CDP client every rig imports" },
  {
    file: "cdp_events.ts",
    kind: "helper",
    needs: "a second launcher with the CDP event stream (frame_cost.ts)",
  },
  {
    file: "test_account.ts",
    kind: "helper",
    needs: "the test identity an account rig refuses to bind without",
  },
  { file: "delete_session.ts", kind: "helper", needs: "a step of rig.ts (run.sh)" },
  { file: "upload_repro.ts", kind: "helper", needs: "a step of rig.ts (run.sh)" },
  { file: "settings_relay.ts", kind: "helper", needs: "a step of rig.ts (run.sh)" },
  { file: "frame_visit.ts", kind: "helper", needs: "a step of rig.ts (run.sh)" },
  {
    file: "first_message_repro.ts",
    kind: "helper",
    needs: "a step of rig.ts (run.sh --first-message)",
  },
  { file: "third_tab.ts", kind: "helper", needs: "a step of rig.ts (run.sh --third-tab)" },
  { file: "tab_comes_back.ts", kind: "helper", needs: "a step of rig.ts (run.sh)" },
  { file: "lock_comes_back.ts", kind: "helper", needs: "a step of rig.ts (run.sh)" },

  // ── account: the deployed account service and relay, a test account this repository does not hold ──
  {
    file: "rig.ts",
    kind: "account",
    needs: "the test account's password and the deployed relay (run.sh)",
  },
  {
    file: "account_link.ts",
    kind: "account",
    needs: "the test account and the deployed account service",
  },
  { file: "frame_cost.ts", kind: "account", needs: "the test account and the deployed relay" },
  {
    file: "lease_renewal_probe.ts",
    kind: "account",
    needs: "the test account and the deployed relay",
  },
  {
    file: "page_switch_cost.ts",
    kind: "account",
    needs: "the test account and the deployed relay",
  },
  { file: "relay_drawer_shots.ts", kind: "account", needs: "the deployed relay's own origin" },
  { file: "storage_probe.ts", kind: "account", needs: "the deployed relay's own origin" },

  // ── edge: a local relay edge from the relay's own repository (LOOM_HQ) and wrangler ──────────────────
  {
    file: "relay_redirect.ts",
    kind: "edge",
    needs: "LOOM_HQ (the relay app's dev_stack.ts) and wrangler",
  },
  {
    file: "delete_session_walk.ts",
    kind: "edge",
    needs: "LOOM_HQ (the relay app's dev_stack.ts) and wrangler",
  },
  { file: "freeze_rig.ts", kind: "edge", needs: "LOOM_RELAY_APP (the relay app) and wrangler" },

  // ── long: local, but the claim is about an hour ───────────────────────────────────────────────────────
  {
    file: "idle_panel_frames.ts",
    kind: "long",
    args: (t, s) => ["--tree", t, "--out", join(s, "out.json")],
    timeoutSec: 4200,
  },

  // ── local: Chrome and this tree ──────────────────────────────────────────────────────────────────────
  { file: "account_row_shots.ts", kind: "local" },
  { file: "app_frames_keep_their_docs.ts", kind: "local", args: ev },
  { file: "bind_dials_same_id.ts", kind: "local" },
  { file: "board_keeps_its_read.ts", kind: "local", args: ev },
  {
    file: "codex_signin_local.ts",
    kind: "local",
    args: (_t, s) => ["--rig", s, "--evidence", join(s, "evidence")],
  },
  { file: "composer_jump_rig.ts", kind: "local", measures: true, args: positional },
  { file: "dialog_shots.ts", kind: "local" },
  { file: "folder_check.ts", kind: "local" },
  { file: "frame_sandbox_console.ts", kind: "local", args: ev },
  { file: "keyboard_close_rig.ts", kind: "local", measures: true, args: positional },
  { file: "model_dialog_rig.ts", kind: "local" },
  { file: "no_machine_retry.ts", kind: "local" },
  { file: "panel_fill_focus.ts", kind: "local", args: ev },
  { file: "panel_fold_reload_repro.ts", kind: "local", args: ev },
  { file: "panel_menu_kept.ts", kind: "local", measures: true, args: checkout },
  { file: "panel_patch_cost.ts", kind: "local", measures: true, args: checkout },
  { file: "picker_local.ts", kind: "local", measures: true, args: checkout },
  {
    file: "preact_rows_probe.ts",
    kind: "local",
    measures: true,
    args: (t, s) => ["--checkout", t, "--evidence", join(s, "evidence")],
  },
  { file: "remote_row_shots.ts", kind: "local" },
  { file: "role_gate.ts", kind: "local" },
  { file: "session_name_rig.ts", kind: "local" },
  { file: "settings_page_shots.ts", kind: "local" },
  {
    file: "stale_session.ts",
    kind: "local",
    measures: true,
    args: (_t, s) => ["--rig", s, "--evidence", join(s, "evidence")],
  },
  {
    file: "statusrow_connect_cases.ts",
    kind: "local",
    measures: true,
    args: (t, s) => [t, join(s, "evidence"), String(freePort()), "1280"],
  },
  { file: "switch_edge_rig.ts", kind: "local", args: positional },
  { file: "unbind_confirm_shots.ts", kind: "local" },
  {
    file: "upload_local.ts",
    kind: "local",
    measures: true,
    args: (t, s) => ["--checkout", t, "--rig", s],
  },
  { file: "viewer_back_check.ts", kind: "local" },
  { file: "viewer_back_reload.ts", kind: "local" },
  { file: "viewer_crumb_row.ts", kind: "local", args: ev },
  { file: "viewer_edit_survives_a_switch.ts", kind: "local", args: ev },
  { file: "viewer_keeps_its_read.ts", kind: "local", args: ev },
  {
    file: "viewer_links_repro.ts",
    kind: "local",
    args: (_t, s) => ["--expect", "after", "--evidence", join(s, "evidence")],
  },
  {
    file: "viewer_menu_check.ts",
    kind: "local",
    args: (_t, s) => ["--rig", s, "--evidence", join(s, "evidence")],
  },
  { file: "viewer_rejoins_after_restart.ts", kind: "local", args: ev },
  { file: "viewer_src_assets.ts", kind: "local", args: ev },
];

function freePort(): number {
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (l.addr as Deno.NetAddr).port;
  l.close();
  return port;
}

export type Verdict = "held" | "ran" | "failed" | "crash" | "skipped";

export interface Row {
  readonly name: string;
  readonly kind: RigKind;
  readonly verdict: Verdict;
  readonly ms: number;
  readonly code: number | null;
  /** The last meaningful line of the log, or what a skipped rig needs. */
  readonly note: string;
  readonly log?: string;
}

/** A terminal's colour codes, removed: ESC built from its char code so the pattern holds no control character. */
const ANSI = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g");
export function stripAnsi(s: string): string {
  return s.replace(ANSI, "");
}

/** An uncaught error is a crash, not a claim: the rig never reached its verdict. */
export function verdictOf(code: number, timedOut: boolean, raw: string): Verdict {
  if (timedOut) return "crash";
  // Deno colours "error: Uncaught", and the colour codes sit between the two words.
  const out = stripAnsi(raw);
  if (code === 0) return "held";
  // EXIT 3 IS A RIG SAYING ITS PRECONDITION IS MISSING ON THIS MACHINE (a CLI it uses as its oracle, say): it never
  // got to a claim, so it is neither held nor failed.
  if (code === 3 && /^PRECONDITION: /m.test(out)) return "skipped";
  return /error: Uncaught|^Uncaught |Check file:.*\n.*error|TS\d{4} \[ERROR\]/m.test(out)
    ? "crash"
    : "failed";
}

async function runOne(tree: string, evidence: string, rig: Rig): Promise<Row> {
  const name = rig.file.replace(/\.ts$/, "");
  const scratch = await Deno.makeTempDir({ prefix: "loom-rig-" + name + "-" });
  const args = rig.args ? rig.args(tree, scratch) : [];
  const logPath = join(evidence, name + ".log");
  const t0 = performance.now();
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", join("test/browser-test", rig.file), ...args],
    cwd: tree,
    stdout: "piped",
    stderr: "piped",
    stdin: "null",
  }).spawn();
  let timedOut = false;
  const limit = (rig.timeoutSec ?? 420) * 1000;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      child.kill("SIGKILL");
    } catch { /* already gone */ }
  }, limit);
  const out = await child.output();
  clearTimeout(timer);
  const ms = Math.round(performance.now() - t0);
  const text = new TextDecoder().decode(out.stdout) + "\n--- stderr ---\n" +
    new TextDecoder().decode(out.stderr);
  await Deno.writeTextFile(logPath, text);
  const judged = verdictOf(out.code, timedOut, text);
  const verdict: Verdict = judged === "held" && rig.measures ? "ran" : judged;
  const lines = stripAnsi(text).split("\n").map((l) => l.trim()).filter((l) =>
    l && l !== "--- stderr ---"
  );
  const tell = verdict === "held" || verdict === "ran"
    ? lines.filter((l) => !/^\s*at /.test(l)).at(-1) ?? ""
    : lines.find((l) =>
      /PRECONDITION|FAIL|FAILED|error|Error|✗|refus/i.test(l) && !/^\s*at /.test(l)
    ) ?? lines.at(-1) ?? "";
  return {
    name,
    kind: rig.kind,
    verdict,
    ms,
    code: timedOut ? null : out.code,
    note: (timedOut ? "killed at " + limit / 1000 + "s; " : "") + tell.slice(0, 160),
    log: logPath,
  };
}

/** Rows as a markdown table: the shape a PR body and a person both read. */
export function table(rows: readonly Row[]): string {
  const head = "| rig | kind | verdict | seconds | note |\n|---|---|---|---:|---|";
  return head + "\n" +
    rows.map((r) =>
      `| ${r.name} | ${r.kind} | ${r.verdict} | ${
        r.verdict === "skipped" ? "-" : (r.ms / 1000).toFixed(1)
      } | ${r.note.replaceAll("|", "\\|")} |`
    ).join("\n");
}

async function main(): Promise<number> {
  const argv = Deno.args;
  const value = (n: string): string[] =>
    argv.flatMap((a, i) => (a === n && i + 1 < argv.length ? argv[i + 1].split(",") : []));
  const only = value("--only").map((n) => n.replace(/\.ts$/, ""));
  const jobs = Math.max(1, Number(value("--jobs")[0] ?? 1));
  const jsonOut = value("--json")[0];
  const long = argv.includes("--long");
  const all = argv.includes("--all");
  const tree = decodeURIComponent(new URL("..", import.meta.url).pathname).replace(/\/$/, "");
  const chosen = RIGS.filter((r) => r.kind !== "helper").filter((r) =>
    only.length ? only.includes(r.file.replace(/\.ts$/, "")) : true
  );
  if (argv.includes("--list")) {
    console.log(
      RIGS.map((r) => `${r.kind.padEnd(8)} ${r.file}${r.needs ? "  - " + r.needs : ""}`).join("\n"),
    );
    return 0;
  }
  const evidence = value("--evidence")[0] ??
    await Deno.makeTempDir({ prefix: "loom-browser-rigs-" });
  await Deno.mkdir(evidence, { recursive: true });
  const build = await new Deno.Command(Deno.execPath(), {
    args: ["task", "build"],
    cwd: tree,
    stdout: "null",
  })
    .output();
  if (build.code !== 0) {
    console.error("deno task build failed; the rigs would measure a stale bundle");
    return 1;
  }
  const runs = (r: Rig): boolean =>
    only.length > 0 || r.kind === "local" || (r.kind === "long" && long) ||
    ((r.kind === "account" || r.kind === "edge") && all);
  const queue = chosen.filter(runs);
  const rows = new Map<string, Row>();
  for (const r of chosen.filter((r) => !runs(r))) {
    rows.set(r.file, {
      name: r.file.replace(/\.ts$/, ""),
      kind: r.kind,
      verdict: "skipped",
      ms: 0,
      code: null,
      note: r.kind === "long" ? "pass --long (an hour)" : "needs " + (r.needs ?? "?"),
    });
  }
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < queue.length) {
      const rig = queue[next++];
      const row = await runOne(tree, evidence, rig);
      rows.set(rig.file, row);
      console.error(
        `${row.verdict.padEnd(7)} ${(row.ms / 1000).toFixed(1).padStart(6)}s  ${row.name}`,
      );
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, worker));
  const ordered = chosen.map((r) => rows.get(r.file)).filter((r): r is Row => r !== undefined);
  console.log(table(ordered));
  const ran = ordered.filter((r) => r.verdict !== "skipped");
  const held = ran.filter((r) => r.verdict === "held" || r.verdict === "ran").length;
  const probes = ran.filter((r) => r.verdict === "ran").length;
  console.log(
    `\n${held - probes} of ${
      ran.length - ran.filter((r) => RIGS.find((g) => g.file === r.name + ".ts")?.measures).length
    } gates held` +
      `, ${probes} probe(s) ran to the end (they assert nothing); logs in ${evidence}`,
  );
  if (jsonOut) await Deno.writeTextFile(jsonOut, JSON.stringify(ordered, null, 2) + "\n");
  return held === ran.length ? 0 : 1;
}

if (import.meta.main) Deno.exit(await main());
