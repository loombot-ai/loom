// Slash commands, as **data returned** rather than text printed.
//
// Under ink a stray `console.log` lands in the middle of a frame, so nothing here writes to
// stdout: a command describes what should happen and `tui.tsx` renders it. That also made the
// commands testable — `/jobs` and `/prompt` are string builders now, with no terminal in sight.
//
// The table IS the help text, so `/help` cannot drift from what exists. Same reason
// `buildSystem(caps)` builds the prompt from config instead of restating it.
import type { Session } from "../session.ts";
import { toolSchemas } from "../worker/agent.ts";
import { listSessions, type SessionInfo, sessionPath } from "../sessions.ts";
import { AgentWorker } from "../worker/agent.ts";
import type { Worker } from "../worker/worker.ts";
import { contentText } from "../content.ts";
import { elapsed } from "./status.ts";
import { metaLine } from "../providers/tool_meta.ts";
import {
  configPath,
  type LoomConfig,
  readConfig,
  specForEntry,
  specName,
  writeConfig,
} from "../providers/config.ts";
import type { HomeArg } from "../home.ts";

export interface Ctx {
  session: Session;
  /** The rest of the line after the command word. */
  arg: string;
}

/** What a command asks the UI to do. Every field is optional; an empty result is a no-op. */
export interface CommandResult {
  /**
   * Append to the log — for an EVENT, which is one line and belongs in the record: "switching to …",
   * "not started", "no command /foo". Not for a report.
   */
  text?: string;
  /**
   * Open the pager on this body — for a REPORT: `/prompt`, `/jobs`, `/help`. A report is transient
   * reference material you read and dismiss, so it goes to the alternate screen and leaves the log
   * alone. In the log it was worse than untidy: it scrolled away with the conversation, it could not
   * be searched, and it sat in the scrollback interleaved with the conversation as if it had been
   * part of it. The pager gives it `less` keys instead — `/` to search, `q` to leave.
   *
   * The dividing line is REPORT vs EVENT, not length, so a one-line report still pages and a
   * multi-line error still lands in the log where it can be scrolled back to.
   */
  page?: string;
  title?: string;
  /** Open the session picker on these. */
  resume?: SessionInfo[];
  /**
   * Switch conversations (`/resume <id|n>`, or a pick).
   *
   * A switch cannot happen inside a command: the transcript belongs to a running worker tree,
   * and swapping it underneath would leave that tree's repls and MCP mounts pointing at a
   * conversation that no longer exists. So a command only *asks*; `chat()` unwinds and
   * `main.ts` closes this session and opens the chosen one.
   */
  switchTo?: string;

  /** Leave for good, abandoning any turn in flight — `/exit`. */
  exit?: boolean;
}

interface Command {
  name: string;
  help: string;
  run(ctx: Ctx): CommandResult | Promise<CommandResult>;
}

export const COMMANDS: Command[] = [
  {
    name: "help",
    help: "this list",
    run: () => ({ page: HELP(), title: "help" }),
  },
  {
    name: "prompt",
    help: "the agent's whole context (system + messages)",
    run: (ctx) => ({ page: renderTranscript(ctx.session), title: "prompt" }),
  },
  {
    name: "jobs",
    help: "the worker tree: workers, their repls, budgets and token use",
    run: (ctx) => {
      const root = ctx.session.rollout.root;
      if (!root) return { text: "[loom] not started" };
      const out: string[] = [];
      // ONE LINE FOR THE WHOLE TREE (Xiaohu, 2026-10-11): the model is resolved per SESSION, so every worker
      // in it shares the root one -- a child may name its own provider -- and a line per worker would say it
      // page agent card, from the same field (`Session.spec`).
      out.push("model: " + ctx.session.spec);
      walk(root, out);
      return { page: out.join("\n"), title: "jobs" };
    },
  },
  {
    name: "model",
    help: "the provider entries in ~/.loom/config.json — /model <n|name> switches the NEXT run",
    run: (ctx) =>
      ctx.arg.trim()
        ? switchModel({ spec: ctx.session.spec, arg: ctx.arg })
        : modelReport({ spec: ctx.session.spec }),
  },
  {
    name: "resume",
    help: "switch to another saved conversation (arrow keys, or /resume <id|n>)",
    run: (ctx) => {
      const dir = ctx.session.rollout.root?.workdir ?? Deno.cwd();
      const all = listSessions(dir);
      if (!all.length) return { text: "[loom] no saved sessions in this workdir" };
      if (!ctx.arg) return { resume: all };
      // An explicit argument skips the picker: faster once you know the id, and it works where
      // there is no terminal to draw a menu on.
      const n = Number(ctx.arg);
      const pick = Number.isInteger(n) && n >= 1 && n <= all.length
        ? n - 1
        : all.findIndex((s) => s.id === ctx.arg || s.id.startsWith(ctx.arg));
      if (pick < 0) return { text: `[loom] no session matching '${ctx.arg}'` };
      const target = all[pick];
      if (target.path === ctx.session.sessionFile) {
        return { text: `[loom] already in ${target.id}` };
      }
      return { switchTo: target.path, text: `[loom] switching to ${target.id}…` };
    },
  },
  {
    name: "new",
    help: "start a new conversation here — the one you are in stays on disk",
    // **IT REPLACED `/clear`** (Xiaohu, 2026-10-01), and the difference is the point: `/clear` archived the
    // conversation and CARRIED ON IN THE SAME SESSION, so the id stayed and its history started again —
    // archaeology that a fresh session does not need. `/new` starts a NEW one: a new id, a new transcript,
    // an empty history, and the conversation you were in still on disk, where `/resume` finds it.
    //
    // ONE PATH, and it is `sessionPath`'s own: `undefined` is exactly what an absent `--resume` flag means,
    // so "a new conversation" cannot come to mean one thing at the keyboard and another on the command
    // line. Nothing is written on disk here: the file appears with the first turn, which is also what names
    // the session (lazy creation, `loom-hq/docs/session-naming.md`).
    run: (ctx) => {
      const dir = ctx.session.rollout.root?.workdir ?? Deno.cwd();
      return {
        switchTo: sessionPath(undefined, dir),
        text: "[loom] starting a new conversation — the one you are in is kept",
      };
    },
  },
  {
    name: "exit",
    help: "quit now, without waiting for the turn in flight",
    // The typed spelling of the second Ctrl-D, and it exists because the reflex is not discoverable:
    // "I cannot quit loom" was reported by someone pressing Ctrl-C and Ctrl-D at a root parked on a
    // stuck sub-agent. A command is in `/help`, where you look when a key has stopped working.
    run: () => ({ exit: true, text: "[loom] exiting…" }),
  },
];

// ---------------------------------------------------------------------------------------------------
// `/model` — WHICH ENTRY THE NEXT RUN IS BUILT WITH
// ---------------------------------------------------------------------------------------------------
//
// NOT A LIVE SWITCH, and that is the shape of the tree rather than a limit taken here: a provider is built
// ONCE per run (`session.ts` `makeProvider(opts.provider)`) and the spec it was built from is written into
// that run's `run.json` (`writeRunStart`), so the string is a RECORD of what answered rather than a knob a
// turn can turn. So a switch is the next run being built with another entry, and the one channel that
// reaches it is the field that already decides it: `~/.loom/config.json`'s `default`, which `main.ts`
// resolves when `--provider` is absent. No new file, no new field, no wizard: `/model` reads that file,
// writes that field and says so.
//
// IT TAKES AN ENTRY'S NAME OR THE NUMBER THE LISTING PRINTED (as `/resume` does), and NOT a one-off
// `TYPE:MODEL[@URL]` spec. `--provider` takes one because it dies with its run; `default` is this machine's
// answer to every future run in every workdir, and a typo'd URL written there outlives the session that
// wrote it, with no command that takes it back out.
//
// BOTH HALVES TAKE `home`, like `providersReport` and for the same reason: `deno test --parallel` runs every
// file in ONE process (`providers/config.ts` says so where `configPath` is defined), so a test that moved
// `HOME` would be moving it under every other file in the suite.

/** `/model` with no argument: the entries, with this run's and the next run's marked. Nothing is written. */
export function modelReport(opts: { spec: string; home?: HomeArg }): CommandResult {
  const path = configPath(opts.home);
  if (path === undefined) {
    return { text: "[loom] no HOME is set, so there is no ~/.loom/config.json to read" };
  }
  let config: LoomConfig;
  try {
    config = readConfig({ home: opts.home });
  } catch (e) {
    return { text: `[loom] ${e instanceof Error ? e.message : String(e)}` };
  }
  const names = Object.keys(config.providers);
  const running = specName(opts.spec);
  const lines = [`model — ${path}`, ""];
  if (!names.length) {
    lines.push("  (the file names no provider — bare 'loom' in a terminal asks you to add one)");
  } else {
    const labels = names.map((name) => labelFor(name, config));
    const w = Math.max(...names.map((n) => n.length));
    const wl = Math.max(...labels.map((l) => l.length));
    names.forEach((name, i) => {
      const marks: string[] = [];
      if (name === running) marks.push("in use");
      if (config.default !== undefined && specName(config.default) === name) marks.push("default");
      const row = `  ${String(i + 1).padStart(2)}  ${name.padEnd(w)}  ${labels[i].padEnd(wl)}`;
      // No trailing spaces on an unmarked row: the padding is for the columns, not for the eye.
      lines.push((marks.length ? `${row}  (${marks.join(", ")})` : row).trimEnd());
    });
  }
  lines.push("");
  lines.push(`  this run: ${opts.spec}`);
  lines.push(
    "  in use = the entry this run was built with · default = the one the NEXT run starts on",
  );
  lines.push("  /model <n|name> switches the next run; a run started with --provider ignores this");
  return { page: lines.join("\n"), title: "model" };
}

/**
 * `/model <n|name>`: the file's `default` becomes that entry, and the lines a person needs — which model the
 * next run will use, and what switching costs.
 */
export function switchModel(opts: { spec: string; arg: string; home?: HomeArg }): CommandResult {
  const path = configPath(opts.home);
  if (path === undefined) {
    return { text: "[loom] no HOME is set, so there is no ~/.loom/config.json to write" };
  }
  let config: LoomConfig;
  try {
    config = readConfig({ home: opts.home });
  } catch (e) {
    return { text: `[loom] ${e instanceof Error ? e.message : String(e)}` };
  }
  const names = Object.keys(config.providers);
  const arg = opts.arg.trim();
  const n = Number(arg);
  // THE NAME FIRST, the number second: an entry actually called `2` wins over the second entry.
  const name = names.includes(arg)
    ? arg
    : Number.isInteger(n) && n >= 1 && n <= names.length
    ? names[n - 1]
    : undefined;
  if (name === undefined) {
    // REFUSED BY NAME, WITH THE LIST — never a silent fall back to the default, which would leave the next
    // run on a provider nobody asked for while the file said something else.
    const specNote = arg.includes(":")
      ? " /model takes an entry's name, not a TYPE:MODEL[@URL] spec: that spelling belongs to --provider," +
        " where it dies with its run."
      : "";
    return {
      text: names.length
        ? `[loom] no provider '${arg}' in ${path}: it has ${
          names.join(", ")
        } — /model lists them.${specNote}`
        : `[loom] no provider '${arg}': ${path} names none, so bare 'loom' in a terminal asks you to add one.`,
    };
  }
  const label = labelFor(name, config);
  // A default that already names this entry is not rewritten: the file is not churned to say what it says.
  const already = config.default !== undefined && specName(config.default) === name;
  if (!already) {
    config.default = name;
    try {
      writeConfig(config, { home: opts.home });
    } catch (e) {
      return { text: `[loom] not switched: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
  const lines = [
    already
      ? `[loom] ${label} is already the default, so the next run uses it`
      : `[loom] next run: ${label} — this one stays on ${opts.spec} until it ends`,
  ];
  // NO MODEL IN THE ENTRY is the one state where "next run: NAME" would be a lie, because that run refuses
  // before it builds anything (`noModelMessage`).
  if (config.providers[name].model === undefined) {
    lines.push(`[loom] ${name}'s entry names no model, so that run needs --model to start`);
  }
  if (!already) {
    // THE COST, in one line and said before it is paid: nothing carries over between two providers.
    lines.push(
      "[loom] a switch starts a cold prompt cache, so the next run's first turn is billed at full price",
    );
  }
  return { text: lines.join("\n") };
}

/**
 * What the next run would be built from, on a line a person reads: `NAME:MODEL` when the entry says which
 * model, and the bare name when it does not — `modelFor` answers the placeholder `MODEL` there, and printing
 * a placeholder as though it were the model a turn will use is the one lie this command cannot afford.
 */
function labelFor(name: string, config: LoomConfig): string {
  const spec = specForEntry(name, config.providers[name], config);
  return spec.endsWith(":MODEL") ? name : spec;
}

/** Generated from the table, so it cannot list a command that does not exist. */
export function HELP(): string {
  const w = Math.max(...COMMANDS.map((c) => c.name.length));
  return [
    "",
    ...COMMANDS.map((c) => `  /${c.name.padEnd(w)}  ${c.help}`),
    "",
    "  Enter       send · Ctrl-J newline · //text sends a leading slash",
    "  Ctrl-C      interrupt the turn in flight (the session stays alive)",
    "  Esc         dismiss the menu, or leave a report or the picker",
    "  Ctrl-D      end the conversation (on an empty line; twice to quit mid-turn)",
    "  Ctrl-Z      background loom; 'fg' brings it back, mid-turn included",
    "  Ctrl-A/E    start / end of line · Opt-←/→ by word",
    "  Ctrl-W/U/K  delete word / to start / to end (Ctrl-U clears the line)",
    "  ↑ / ↓       previous / next message you sent, down to your unsent draft",
    "",
    // Said here because this page is itself one of them: whatever you are reading it in is the pager.
    "  A report (/help, /prompt, /jobs) and the /resume picker take the whole screen",
    "  and share `less`'s keys — j/k, d/u half, space/b page, g/G, and q, Esc or",
    "  Ctrl-C to leave. A report also has / to search and n/N between matches.",
    "",
    // What the `/doctor` command was actually for, kept after it went (2026-09-24). The REPORT was
    // never the scarce thing — `loom --doctor` prints the same one over the same workdir — but knowing
    // the flag exists was, and this page is where a person looks for it. One line here rather than three
    // across the README and the sweep, and it names no kill: the report has had none since 2026-10-05.
    "  Processes loom left on this machine: `loom --doctor` reports them, and",
    "  tells you which are yours and that nobody will ever reap them.",
  ].join("\n");
}

/**
 * Is this line a command, and which one — the SINGLE definition of that question.
 *
 * It was answered in three places (`dispatch`, `tui.runCommand`, the send path) and they
 * disagreed about leading whitespace: ` /promt` failed every `startsWith("/")` test and went to
 * the model as a question, which is the one outcome a mistyped command must never have. A leading
 * space is invisible on screen and trivially produced by a paste, so it is trimmed here rather
 * than guarded against three times.
 *
 * `//` stays the documented escape for sending the model a literal slash.
 */
export function parseCommand(line: string): { word: string; arg: string } | null {
  const s = line.trim();
  if (!s.startsWith("/") || s.startsWith("//")) return null;
  const [word, ...rest] = s.slice(1).split(/\s+/);
  return { word, arg: rest.join(" ") };
}

/** What the model should receive for a line that is not a command (`//x` → `/x`). */
export function forModel(line: string): string {
  const s = line.trimStart();
  return s.startsWith("//") ? s.slice(1) : line;
}

/**
 * The closest command name, for a typo worth guessing at.
 *
 * Bounded, because a confidently wrong "did you mean" is worse than no guess at all — but the
 * bound rounds UP, since the commonest slip is a transposition ("hlep") and that is already
 * distance 2 on a four-letter word. `xyzzy` still matches nothing.
 */
export function nearest(word: string): string | undefined {
  const scored = COMMANDS
    .map((c) => ({ name: c.name, d: distance(word.toLowerCase(), c.name) }))
    .sort((a, b) => a.d - b.d);
  const best = scored[0];
  return best && best.d <= Math.max(1, Math.ceil(word.length / 3)) ? best.name : undefined;
}

/** Levenshtein, iterative and tiny — the command table has four entries. */
function distance(a: string, b: string): number {
  let prev = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        prev[j] + 1,
        row[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = row;
  }
  return prev[b.length];
}

/**
 * A command, or not: `null` means the line was not one and belongs to the agent.
 *
 * A typo is reported rather than forwarded — asking the model about `/promt` wastes a turn and
 * teaches it nothing.
 */
export async function dispatch(line: string, ctx: Ctx): Promise<CommandResult | null> {
  const parsed = parseCommand(line);
  if (!parsed) return null;
  const cmd = COMMANDS.find((c) => c.name === parsed.word);
  if (!cmd) {
    const did = nearest(parsed.word);
    const known = COMMANDS.map((c) => "/" + c.name).join(" ");
    return {
      text: `[loom] no command /${parsed.word}.${did ? ` Did you mean /${did}?` : ""} ${known}`,
    };
  }
  return await cmd.run({ ...ctx, arg: parsed.arg });
}

/**
 * The worker tree: one line per worker, its own details beneath it, its children under those.
 *
 * Details are marked `·` and children `└─`, because indentation alone cannot say which is
 * which. It read as `repl > worker` — implying a repl owned the children spawned from it, which
 * is wrong twice over: a child's parent is the AGENT (`bridge.spawn` takes a `Worker`), so
 * stopping a repl leaves its children running, and every repl of that agent sees all of them.
 *
 * No `(kind)` any more: every worker is a sub-agent, so printing it said nothing.
 */
export function walk(w: Worker, out: string[], pad = "", glyph = ""): void {
  const budget = `${w.procSpent}/${w.procBudget}`;
  out.push(`${pad}${glyph}${w.id} ${w.name} ${w.status} · procs ${budget}`);
  const d = `${pad}${" ".repeat(glyph.length)}  `;
  out.push(`${d}· logs ${w.logDir}`);
  const u = w.usage;
  if (u && (u.turns || u.llmMs || u.execMs)) {
    out.push(
      `${d}· tokens ${u.input} in / ${u.output} out over ${u.turns} turns · context ${u.lastInput}`,
    );
    // Where the wall clock went. "It felt slow" is otherwise unanswerable: model time and the
    // time its own commands took are the two halves, and they call for opposite fixes.
    const s = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
    out.push(
      `${d}· time ${s(u.llmMs)} model / ${s(u.execMs)} exec · ${
        u.turns ? s(u.llmMs / u.turns) : "0.0s"
      } per turn`,
    );
  }
  if (w instanceof AgentWorker) {
    for (const r of w.repls) {
      // The repl's folder is INSIDE the worker's, already printed above, so its bare name is
      // enough to find it — printing the whole path again would be the same prefix twice.
      // WITH THE ELAPSED, both ways round. Bare `RUNNING` reads as healthy work whether the exec
      // started two seconds or thirteen hours ago, and one that had been outstanding for 13.5 hours is
      // what this line failed to say (tracking:an-exec-can-hang-for-hours-unseen-and-unkillable).
      // Exactly one clock arrives per repl — `busyForSec` while running, `idleForSec` while not — so
      // the number here cannot mean the other thing.
      const clock = r.busyForSec !== undefined
        ? `RUNNING ${elapsed(r.busyForSec)}`
        : `idle ${elapsed(r.idleForSec ?? 0)}`;
      out.push(`${d}· repl:${r.name} ${clock}`);
    }
  }
  // THE COMPACTOR, before the children and marked differently, because it is not one.
  //
  // It is deliberately absent from `children` — that is the accounting guarantee (`procSpent` sums
  // children, `#makeRoom` evicts them), so a tree walk cannot reach it and `/jobs` showed nothing while a
  // compaction was running. Xiaohu's call that visibility wins here: `/jobs` exists for a human debugging,
  // and a compactor does belong to an agent in the sense a person cares about — it is compacting THAT
  // agent's conversation.
  //
  // BRACKETED rather than given a `└─`, so the line cannot be misread as a child: the brackets say "runs
  // for this agent, is not owned by it". No procs figure either, deliberately — it holds a process that
  // `procBudget` does not govern, and printing a budget beside it would imply one that does not exist.
  if (w instanceof AgentWorker) {
    const k = w.compactorWorker;
    if (k) out.push(`${d}[compacting] ${k.id} ${k.status} · not a child, off the process quota`);
  }
  for (const c of w.children) walk(c, out, d, "└─ ");
}

/** The transcript as the model sees it, laid out to be read by a person. */
function renderTranscript(session: Session): string {
  const root = session.rollout.root;
  if (!root) return "[loom] not started";
  const out: string[] = [];
  // The TOOL SCHEMAS first, because they are half of what the agent is actually told and `/prompt`
  // showed none of it. That blind spot is not hypothetical: `repl_run`'s schema described the old
  // promotion rule and still said "exec"/"timeout" long after both were retired, and nothing here
  // would have revealed it. A schema is sent with every request exactly like the system prompt.
  out.push(`${"═".repeat(3)} tool schemas (sent with every request) ${"═".repeat(36)}`);
  for (const t of toolSchemas()) {
    const props = Object.entries(
      (t.parameters?.properties ?? {}) as Record<string, { type?: string }>,
    );
    const args = props.map(([k, v]) => `${k}: ${v.type ?? "?"}`).join(", ");
    out.push(`── ${t.name}(${args})`);
    out.push(t.description);
    for (const [k, v] of props) {
      const d = (v as { description?: string }).description;
      if (d) out.push(`    ${k} — ${d}`);
    }
    out.push("");
  }
  root.transcript.forEach((m, i) => {
    // deno-lint-ignore no-explicit-any
    const msg = m as any;
    const calls = (msg.tool_calls ?? []).map((c: { function?: { name?: string } }) =>
      c.function?.name ?? "?"
    );
    const label = [`${i}`, msg.role, msg.name, calls.length ? `→ ${calls.join(", ")}` : ""]
      .filter(Boolean).join("  ");
    out.push(`${"─".repeat(3)} ${label} ${"─".repeat(Math.max(3, 72 - label.length))}`);
    out.push(text(msg.content));
    // An exec's METADATA is a field, not content (`../providers/tool_meta.ts`); shown here as the line the
    // model receives, because `/prompt` is what the agent is told.
    const meta = metaLine(msg.meta);
    if (meta) out.push(meta);
    for (const c of msg.tool_calls ?? []) {
      const a = c.function?.arguments ?? "";
      out.push(`  ${c.function?.name}(${a.length > 400 ? a.slice(0, 400) + "…" : a})`);
    }
    out.push("");
  });
  return out.join("\n");
}

/** `/prompt` shows an image as its type and path; a document contributes nothing (as it always has). */
function text(content: unknown): string {
  return contentText(content, {
    image: (b) => `[image ${b.media_type}${b.path ? ` ${b.path}` : ""}]`,
  });
}
