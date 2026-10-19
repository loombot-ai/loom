/**
 * THE LIBRARY TREE PLAN — which personal-library entry moves into which category folder, and what the
 * category's own SKILL.md says.
 *
 * WHAT A CATEGORY IS (measured from the code, not chosen): `listEntries` (`loom/library.ts`) walks ONE
 * level, and a folder holding no entry file is not descended into. So a category is a folder that HAS a
 * SKILL.md of its own, and its children are reached by the names that SKILL.md carries. A category
 * therefore does not need one line of reader code changed — and it is the ONLY thing that appears in the
 * root listing, which is why its SKILL.md has to say why a person would open it rather than index it.
 *
 * THE UNIT IS "THE FOLDER A PERSON WOULD OPEN", ACROSS REPOS (Xiaohu, 2026-10-18). Two relays exist on
 * this machine - `loom/relay/` (the protocol, the peer, the door) and `loom-hq/apps/loom-relay/` (the
 * deployed Worker) - and the person changing one is not the person changing the other.
 *
 *   deno task library:plan                 # the numbers, the categories, the members
 *   deno task library:plan -- --write docs/library-plan.md
 *   deno task library:plan -- --hq <path>  # where the other repo is checked out
 *
 * WHAT IS HAND-CHECKED AND WHAT IS NOT, said plainly. A member placed by HAND was read: its own
 * description says what it is about, and that line is quoted. Everything else is placed by the RULE -
 * the specific path or bare name its text carries, resolved against BOTH repos, where a name that exists
 * in both (`deno.json`, `routes.ts`, `tools/hooks/pre-push`) proves nothing and is ignored. The rule's
 * members are marked `rule` and are to be confirmed when their category comes up; an entry whose text
 * names nothing specific is marked `?` and is NOT moved anywhere.
 */

import { inventory } from "./library_inventory.ts";

const EXT = new Set([
  "ts",
  "tsx",
  "js",
  "mjs",
  "jsx",
  "json",
  "jsonc",
  "md",
  "html",
  "css",
  "sh",
  "toml",
  "yaml",
  "yml",
  "lock",
]);
const OWN = new Set(["SKILL.md", "MEMORY.md", "AGENT.md"]);
const TOKEN = /[A-Za-z0-9_.@\/*-]+/g;

export interface RepoIndex {
  root: string;
  files: Set<string>;
  dirs: Set<string>;
  byBase: Map<string, string[]>;
}

export async function indexRepo(root: string): Promise<RepoIndex> {
  const files = new Set<string>();
  const dirs = new Set<string>();
  const byBase = new Map<string, string[]>();
  async function walk(dir: string, rel: string) {
    for await (const e of Deno.readDir(dir)) {
      if ([".git", "node_modules", ".loom", "dist", "workspaces", "shots"].includes(e.name)) {
        continue;
      }
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory) {
        dirs.add(r);
        await walk(dir + "/" + e.name, r);
      } else {
        files.add(r);
        byBase.set(e.name, [...(byBase.get(e.name) ?? []), r]);
      }
    }
  }
  await walk(root, "");
  return { root, files, dirs, byBase };
}

export interface Placement {
  loom: string[];
  hq: string[];
}

/** Which repo a piece of text can be PLACED in — and a name that fits both places nowhere. */
export function placeIn(text: string, loom: RepoIndex, hq: RepoIndex): Placement {
  const out: Placement = { loom: [], hq: [] };
  for (const m of text.matchAll(TOKEN)) {
    const raw = m[0];
    if (!/[A-Za-z]/.test(raw) || raw.includes("://")) continue;
    if (raw.includes("/")) {
      const clean = raw.replace(/^[^A-Za-z0-9_.]+/, "").replace(/[^A-Za-z0-9_/*-]+$/, "");
      if (clean.startsWith("~/") || clean.startsWith("/")) continue;
      const c = clean.replace(/\/$/, "");
      const inL = loom.files.has(c) || loom.dirs.has(c);
      const inH = hq.files.has(c) || hq.dirs.has(c);
      if (inL && !inH) out.loom.push(clean);
      else if (inH && !inL) out.hq.push(clean);
    } else {
      const base = raw.replace(/[^A-Za-z0-9_.-]+$/, "");
      if (OWN.has(base) || !EXT.has(base.split(".").pop()!.toLowerCase())) continue;
      const inL = loom.byBase.has(base);
      const inH = hq.byBase.has(base);
      if (inL && !inH) out.loom.push(base);
      else if (inH && !inL) out.hq.push(base);
    }
  }
  return out;
}

export interface Category {
  /** The folder in the library root. */
  folder: string;
  /** The repo its entries are about — the reader is in THAT checkout. */
  repo: "loom" | "loom-hq";
  /** Who opens it. One line, for the report. */
  reader: string;
  /** The SKILL.md `description:` — the one line the root listing shows. */
  description: string;
  /** The SKILL.md body's opening, before the member list. */
  intro: string;
  /** The paths of the repo that feed it by RULE (a specific path resolving into this area). */
  areas: string[];
  /** Hand-checked members, grouped. `why` is what a reader gets from the group. */
  groups?: { title: string; why: string; names: string[] }[];
}

/** The three this plan hand-checks first, in the order they will be done. */
export const CATEGORIES: Category[] = [
  {
    folder: "loomd",
    repo: "loom",
    reader: "the person changing loomd/ — its pages, its doors, pairing and accounts, its own CLI",
    description:
      "Read before changing anything under loomd/ — the panel and the order it draws in, the doors and " +
      "page tokens, pairing and accounts, the model/provider UI, the assets and the pty: the entries " +
      "behind that change, each with what it cost to learn.",
    intro:
      "The daemon is one process with four faces — the panel, the pages it serves, the doors it admits " +
      "callers through, and the account it is paired to — and every entry here is about one of those " +
      "faces behaving in a way that cost a measurement to find out. Start with the face in front of you.",
    areas: ["loomd"],
    groups: [
      {
        title: "The panel and the pages it serves",
        why:
          "The order a panel draws in, the row above the composer, the composer's own behaviour, and " +
          "the traps in a page script that lives inside a template literal — the entries a change to " +
          "loomd/web.ts or a PANEL_JS string needs first.",
        names: [
          "loomd-panel-order",
          "first-paint-ordering-in-the-loomd-panel",
          "adding-a-part-to-loomd-status-row",
          "loomd-statusrow-phone-visibility",
          "loomd-panel-notices",
          "loomd-composer-and-fold-scroll",
          "loomd-composer-is-shared-page-behaviour",
          "loom-agent-status",
          "panel-js-template-literal-escapes",
          "seeing-inside-inline-page-scripts",
          "inlining-a-module-into-a-loomd-page",
          "proving-a-first-paint-is-not-the-poll",
          "spacing-scale",
          "theme-css-url-has-two-servers",
          "a-long-running-loomd-serves-a-mix",
        ],
      },
      {
        title: "Doors, page tokens and sockets",
        why:
          "What a page has to hold to be admitted to an app socket, the Host/Origin name check, and the " +
          "cross-origin case that cannot work — read before touching loomd/routes.ts or anything that " +
          "admits a caller.",
        names: [
          "app-page-token",
          "loomd-door-name-check",
          "loomd-app-socket-page-token-through-relay",
          "a-cross-origin-client-cannot-open-a-session-socket",
          "loom-app-page-reconnect",
        ],
      },
      {
        title: "Pairing, accounts and credentials",
        why:
          "A credential here is a paired DEVICE, not a token; the pairing code is a six-digit door that " +
          "wants a terminal; and the account line a phone sees comes from slots. Read before touching " +
          "anything that tells a person how to log in.",
        names: [
          "loomd-credential-is-a-device-not-a-token",
          "loomd-phone-login-pair-code",
          "loomd-pairing-code-is-tty-only",
          "loomd-account-login-needs-a-pty",
          "loombot-account-stacks",
          "one-device-key-one-account",
          "panel-signin-account",
          "phone-account-line-comes-from-slots",
          "loomd-sessions-vs-account-clients",
          "loo\
m-release-one-pairing",
          "two-loomds-fight-over-one-relay-device-slot",
        ],
      },
      {
        title: "The model UI and loomd's own CLI",
        why:
          "The model sheet is not a sheet, the provider surface is where a spec is chosen, and the argv " +
          "and refusals are a surface with tests that spawn loomd — read before changing either.",
        names: [
          "loomd-model-sheet",
          "loomd-model-provider-surface",
          "loomd-command-line",
          "measuring-a-loomd-answer-on-the-wire",
          "design-review-2026-09-25",
        ],
      },
    ],
  },
  {
    folder: "tests",
    repo: "loom",
    reader: "the person changing or trusting the suite — a red gate, a flake, a rig",
    description:
      "Read before trusting a red gate, fixing a flake, or writing a rig that drives a page or a pty: " +
      "how this suite fails, what a green means, and how to see a page rather than assert it.",
    intro:
      "This repo's suite is one process, it measures the machine it runs on, and a red under load is a " +
      "question about the test before it is a question about the change. The entries here are the ones " +
      "that decide what to believe.",
    areas: ["tests"],
    groups: [
      {
        title: "A red is a question, not a verdict",
        why: "The four ways a red here has been wrong, and what to run before believing one.",
        names: [
          "a-red-gate-is-not-a-verdict",
          "a-red-that-only-happens-under-load",
          "judging-a-red-under-load",
          "whose-failing-test-is-this",
          "a-gate-can-be-red-from-someone-elses-half-written-tree",
          "what-counts-as-evidence-for-a-fix",
        ],
      },
      {
        title: "Green alone, red in the suite",
        why:
          "One process, shared cwd, module-level state, a spawned child — the four mechanisms that make " +
          "a test pass alone and fail in the full run.",
        names: [
          "a-flaky-test-may-be-telling-the-truth",
          "a-test-that-measures-the-machine",
          "flakes-from-a-shared-process",
          "suite-flakes-that-are-not-inter-file",
          "one-process-cwd-breaks-tests-in-the-suite",
          "importing-a-test-file-registers-its-tests",
          "deno-parallel-test-isolates",
          "teardown-must-wait-for-the-child",
        ],
      },
      {
        title: "The gates themselves",
        why:
          "What the pre-commit and pre-push hooks run, why a check whose count depends on the machine is " +
          "not a check, and why a mutation needs `--no-check`.",
        names: [
          "pre-push-gate",
          "per-commit-gate",
          "a-random-gate-is-a-broken-gate",
          "dont-touch-the-tree-while-the-gate-runs",
          "a-gate-whose-count-depends-on-the-machine",
          "run-the-test-that-pins-your-contract",
          "undo-to-red-mutations",
          "mutations-need-no-check",
          "loom-test-lanes",
          "loom-test-changed-edge-kinds",
          "loom-test-disk-gate",
        ],
      },
      {
        title: "Seeing a page, driving a pty",
        why:
          "The rigs that look at a real page in Chrome or Safari, and the two that drive a terminal — " +
          "read before claiming what a page or a prompt does.",
        names: [
          "loomd-panel-rig",
          "probe-the-loomd-panel-in-chrome",
          "real-loomd-page-in-headless-chrome",
          "headless-chrome-cdp-page-check",
          "measuring-an-app-pages-layout-in-chrome",
          "loom-page-tests",
          "screenshot-a-loom-app-page-without-a-session",
          "pick-a-test-element-by-href",
          "driving-a-pty-from-deno",
          "xterm-headless-screen-is-a-viewport",
          "relay-client-page-rig-screen-races",
          "deduping-a-monolith-test-file",
          "splitting-a-monolith-test-file",
          "tests-named-by-subject",
        ],
      },
    ],
  },
  {
    folder: "loom",
    repo: "loom",
    reader:
      "the person changing loom's core — the CLI, the worker and the repl, providers, the library model",
    description:
      "Read before changing loom's core — a flag, the repl's verbs, the worker's status, the provider " +
      "surface, compaction, or where a run writes: the entries behind loom/, loom/worker and loom/repl.",
    intro:
      "Everything here is about the program itself rather than about the daemon or the relay: what a " +
      "flag means, what a repl may do, how a session hands over, how the model is chosen, and what a " +
      "release does differently from a checkout.",
    areas: ["loom"],
    groups: [
      {
        title: "The repl and its verbs",
        why:
          "What the repl binds, what `edit` takes, what `help` renders, and where the scratch root is.",
        names: [
          "edit-takes-two-strings",
          "help-signature-from-positional",
          "repl-loom-object",
          "repl-resource-report-and-procs-free-are-deltas",
          "a-repls-env-is-scrubbed",
          "writing-a-payload-in-repl-code-is-a-trap",
          "editing-a-file-by-range",
          "where-a-repl-may-write",
          "writing-files-outside-the-repl-scope",
          "compiled-loom-repl",
          "validating-a-tool-surface-change-with-a-real-model",
        ],
      },
      {
        title: "Sessions, flags and where a run writes",
        why:
          "The handover, the run's scratch, the flags that make one entry point behave two ways.",
        names: [
          "loom-session-handover",
          "loom-run-scratch-is-taken-at-stop-and-start",
          "os-temp-loom-run-dirs-are-live",
          "on-disk-layout",
          "modes-in-loom",
          "modes-in-loom-round-2",
          "prod-mode-is-environment-only",
          "real-session-teardown-is-milliseconds",
          "spawn-record-reclamation",
          "disk-full-stops-loom-and-every-agent",
        ],
      },
      {
        title: "Models, providers and the prompt",
        why:
          "Which model a sub-agent runs on, what the key file is, what a provider refuses, and what caching costs.",
        names: [
          "agent-can-read-the-provider-key-file",
          "which-model-a-subagent-runs-on",
          "siliconflow-refuses-file-parts",
          "attachment-document-blocks",
          "prompt-cache-cost-and-ttl",
          "loom-compaction-header",
          "search-verb-measurement",
          "cache-hit-percent-and-images",
        ],
      },
      {
        title: "The library model and the doctor",
        why: "How entries are found, which root one belongs to, and what the doctor proves.",
        names: [
          "loom-one-library-model",
          "library-design-review",
          "a-nested-library-entry-is-invisible",
          "front-matter-one-reader",
          "system-library-name",
          "doctor-citedpaths-rooted",
          "loom-doctor-merged-into-the-cli",
          "compiled-door-cannot-run-the-shipped-apps",
          "loom-cli-messages",
          "what-counts-as-evidence-for-a-fix",
        ],
      },
    ],
  },
];

/** A rule-only category: proposed by the area its entries name, to be hand-checked when it comes up. */
export const RULE_ONLY: Category[] = [
  {
    folder: "relay",
    repo: "loom",
    reader: "the person changing loom's relay — the protocol, the peer, the door, the lease",
    description:
      "Read before changing loom/relay/ — the frame format, the peer's dial, the lease, and the doors a device comes in by.",
    intro: "",
    areas: ["relay"],
  },
  {
    folder: "client",
    repo: "loom",
    reader: "the person changing the phone's page (client/panel.js and the relay shell page)",
    description:
      "Read before changing the phone's page — the panel, the session list, the lease in sessionStorage.",
    intro: "",
    areas: ["client"],
  },
  {
    folder: "tools",
    repo: "loom",
    reader:
      "the person changing the build and the harness — pages:build, test_changed, package, agent-ab",
    description:
      "Read before changing the build or the harness — page_build, test_changed, package, the agent-ab runs.",
    intro: "",
    areas: ["tools"],
  },
  {
    folder: "library",
    repo: "loom",
    reader: "the person changing the shipped library or one of its apps",
    description:
      "Read before changing the shipped system library or an app in it — the board, the file viewer, building-a-loom-app.",
    intro: "",
    areas: ["loom/library"],
  },
  {
    folder: "the-repo",
    repo: "loom",
    reader:
      "the person working IN this repo — its history, its gates, its worktrees, the two-repo map",
    description:
      "Read before doing repo work here — the rewrites and the references they invalidated, the gates, worktrees, and which repo you are in.",
    intro: "",
    areas: ["docs", "tools/hooks"],
  },
  {
    folder: "loom-hq-relay",
    repo: "loom-hq",
    reader: "the person changing the DEPLOYED relay worker (loom-hq/apps/loom-relay)",
    description:
      "Read before changing the deployed relay Worker — the Durable Object, the mux, the client→account migration seam.",
    intro: "",
    areas: ["apps/loom-relay"],
  },
  {
    folder: "loom-hq-account",
    repo: "loom-hq",
    reader: "the person changing the account service (loom-hq/apps/loom-account)",
    description:
      "Read before changing the account service — its pages, its D1 schema, the operator door, the dev stack.",
    intro: "",
    areas: ["apps/loom-account"],
  },
  {
    folder: "loom-hq-pages",
    repo: "loom-hq",
    reader: "the person changing what loombot.ai serves — the homepage, the shared CSS, the icons",
    description:
      "Read before changing the homepage or the shared page CSS — spacing, the icon marks, the landing build's root refs.",
    intro: "",
    areas: ["apps/loombot-homepage", "apps/shared"],
  },
];

export interface Planned {
  name: string;
  /** "" = the entry stays flat. */
  folder: string;
  how: "hand" | "rule" | "late" | "?";
  /** What the placement rests on: the entry's own description for a hand placement, the token for a rule. */
  why: string;
  side: "loom" | "loom-hq" | "both" | "";
}

/** The category a repo path belongs to: the LONGEST area prefix that matches, so `loom/library` wins over
 * `loom`. Areas are spelled per category, and a `loom-hq` category matches in the other repo's index. */
export function areaOwner(token: string, cats: Category[]): string {
  const t = token.replace(/\/$/, "");
  let best = "";
  let bestLen = 0;
  for (const c of cats) {
    for (const a of c.areas) {
      if ((t === a || t.startsWith(a + "/")) && a.length > bestLen) {
        best = c.folder;
        bestLen = a.length;
      }
    }
  }
  return best;
}
export async function plan(library: string, loomRoot: string, hqRoot: string) {
  const loom = await indexRepo(loomRoot);
  const hq = await indexRepo(hqRoot);
  const inv = await inventory(library, loomRoot);
  const all = [...CATEGORIES, ...RULE_ONLY];
  const hand = new Map<string, string>();
  for (const c of all) {
    for (const g of c.groups ?? []) for (const n of g.names) hand.set(n, c.folder);
  }
  const rows: Planned[] = [];
  for (const e of inv.entries) {
    if (e.verdict === "out") {
      rows.push({
        name: e.name,
        folder: "",
        how: "?",
        why: "not about a repo (judged out)",
        side: "",
      });
      continue;
    }
    const p = placeIn(e.text, loom, hq);
    const side = p.loom.length && p.hq.length
      ? "both"
      : p.loom.length
      ? "loom"
      : p.hq.length
      ? "loom-hq"
      : "";
    const h = hand.get(e.name);
    if (h) {
      const d = (e.text.match(/^description:\s*(.*)$/m) || [])[1] ?? "";
      rows.push({ name: e.name, folder: h, how: "hand", why: d.slice(0, 120), side });
      continue;
    }
    let folder = "";
    let why = "";
    // A hit DEEP in the body is how a technique entry mentions a module it once touched; it is not what
    // the entry is about. So the rule only places an entry whose hit is in the description or the
    // opening 12 lines - the place a writer says what the entry IS. The rest are listed for a look.
    const opening = ((e.text.match(/^description:\s*(.*)$/m) || [])[1] ?? "") + "\n" +
      e.text.split("\n").slice(0, 12).join("\n");
    const po = placeIn(opening, loom, hq);
    for (const c of all) {
      const from = c.repo === "loom-hq" ? po.hq : po.loom;
      const hit = from.map((tok) => ({ tok, owner: areaOwner(tok, all) })).find((x) =>
        x.owner === c.folder
      );
      if (hit) {
        folder = c.folder;
        why = hit.tok + " (in its opening)";
        break;
      }
    }
    if (!folder) {
      // Nothing specific in the opening. The entry still NAMES something of one repo somewhere, which is
      // worth showing - but it is a suggestion to confirm by reading, not a placement.
      for (const c of all) {
        const from = c.repo === "loom-hq" ? p.hq : p.loom;
        const hit = from.find((tok) => areaOwner(tok, all) === c.folder);
        if (hit) {
          folder = c.folder;
          why = hit + " (named deep in the body — unconfirmed)";
          break;
        }
      }
    }
    rows.push({
      name: e.name,
      folder,
      how: folder ? (why.includes("unconfirmed") ? "late" : "rule") : "?",
      why,
      side,
    });
  }
  return { rows, inv, loom, hq };
}

/** The report: the numbers first, then one section per category, then what is NOT moved and why. */
export function report(p: Awaited<ReturnType<typeof plan>>, opts: { list?: boolean } = {}): string {
  const { rows } = p;
  const out: string[] = [];
  const cats = [...CATEGORIES, ...RULE_ONLY];
  const inCat = (f: string) => rows.filter((r) => r.folder === f);
  out.push("LIBRARY TREE PLAN over " + p.inv.library);
  out.push("  loom   " + p.loom.root);
  out.push("  loom-hq " + p.hq.root);
  out.push("");
  const about = rows.filter((r) => r.side);
  const side = (s: string) => about.filter((r) => r.side === s).length;
  out.push("  " + rows.length + " entries; " + about.length + " can be PLACED by a specific name:");
  out.push(
    "    loom only  " + side("loom") + "   loom-hq only  " + side("loom-hq") +
      "   BOTH  " + side("both") + "   no specific name  " + (rows.length - about.length),
  );
  out.push("");
  out.push("  THE CATEGORIES, and how many entries each would take:");
  for (const c of cats) {
    const mine = inCat(c.folder);
    out.push(
      "    " + c.folder.padEnd(15) + String(mine.length).padStart(4) + "   (" +
        mine.filter((r) => r.how === "hand").length + " hand-checked, " +
        mine.filter((r) => r.how === "rule").length + " by a name in the opening, " +
        mine.filter((r) => r.how === "late").length + " by a name deep in the body)   " + c.repo +
        " — " + c.reader,
    );
  }
  const flat = rows.filter((r) => !r.folder);
  out.push(
    "",
    "  NOT MOVED: " + flat.length + " entries stay where they are — " +
      flat.filter((r) => r.side === "").length + " judged not about a repo, " +
      flat.filter((r) => r.side).length + " whose own text names no specific file or part of one.",
  );
  for (const c of cats) {
    out.push("", "== " + c.folder + " (" + c.repo + ") — " + c.reader);
    const mine = inCat(c.folder);
    out.push('   SKILL.md description: "' + c.description + '"');
    if (c.intro) out.push("   intro: " + c.intro);
    if (c.groups) {
      for (const g of c.groups) {
        out.push("", "   ## " + g.title);
        out.push("      " + g.why);
        for (const n of g.names) out.push("      - " + n);
      }
      const extra = mine.filter((r) => r.how === "rule");
      if (extra.length) {
        out.push(
          "",
          "   (by rule, to be checked when this category comes up: " +
            extra.map((r) => r.name + " <- " + r.why).join("; ") + ")",
        );
      }
    } else {
      out.push("", "   members by rule (this category is PROPOSED, not hand-checked yet):");
      for (const r of mine) out.push("      - " + r.name.padEnd(52) + " <- " + r.why);
    }
  }
  if (opts.list) {
    out.push("", "EVERY ENTRY");
    for (const r of rows) {
      out.push("  " + (r.folder || "(stays flat)").padEnd(15) + r.how.padEnd(6) + r.name);
    }
  }
  out.push("", "WHERE THE TWO loom-hq CATEGORIES LIVE: in THIS library, named `loom-hq-…`.");
  out.push(
    "  Not a preference: `listEntries` walks the library ROOT, so a SKILL.md in another checkout is a file",
    "  no reader ever sees. A category has to be a folder in a library root to be an entry at all, and the",
    "  name is what tells the reader which checkout it is about.",
  );
  return out.join("\n");
}

if (import.meta.main) {
  const args = Deno.args;
  const flag = (name: string, fallback: string) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const library = flag("--library", (Deno.env.get("HOME") ?? "") + "/.loom/library");
  const loom = flag("--repo", new URL("..", import.meta.url).pathname).replace(/\/+$/, "");
  const hq = flag("--hq", "/Users/xxie/Workspace/loombot-ai/loom-hq");
  const p = await plan(library, loom, hq);
  const text = report(p, { list: args.includes("--list") || args.includes("--write") });
  console.log(text);
  const write = flag("--write", "");
  if (write) {
    await Deno.writeTextFile(
      write,
      "<!-- generated by `deno task library:plan -- --write " + write +
        "`; the plan, not the move — nothing in the library has been touched -->\n\n```\n" + text +
        "\n```\n",
    );
    console.log("\nwritten to " + write);
  }
}
