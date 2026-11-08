/**
 * THE LIBRARY TREE PLAN — which personal-library entry moves into which category folder, and what the
 * category's own README.md says.
 *
 * WHAT A CATEGORY IS (measured from the code, not chosen): `listEntries` (`loom/library.ts`) walks ONE
 * level, and a folder holding no entry file is not descended into. So a category is a folder that HAS a
 * README.md of its own, and its children are reached by the names that README.md carries. A category
 * therefore does not need one line of reader code changed — and it is the ONLY thing that appears in the
 * root listing, which is why its README.md has to say why a person would open it rather than index it.
 *
 * THE UNIT IS "THE FOLDER A PERSON WOULD OPEN", ACROSS REPOS (Xiaohu, 2026-10-18). Two relays exist on
 * this machine - `loom/relay/` (the protocol, the peer, the door) and `loom-hq/apps/loom-relay/` (the
 * deployed Worker) - and the person changing one is not the person changing the other.
 *
 *   deno task library:plan                 # the numbers, the categories, the members
 *   deno task library:plan -- --write docs/library-plan.md
 *   deno task library:plan -- --hq <path>  # where the other repo is checked out
 *
 * REGENERATING `docs/library-plan.md` IS NOT A DIFF ANYONE CAN READ — READ THE OUTPUT INSTEAD
 * (measured 2026-10-19, after the area work landed). The committed file was 734 lines / 48,634 bytes;
 * `--write` now gives 807 lines / 56,856 bytes: PLUS 73 LINES AND 8,222 BYTES, 17 PERCENT, in one
 * commit. The growth is STRUCTURAL: a category now prints its members by rule with the citation that
 * placed each one, reads depth (so a category with a README.md of its own is listed rather than hidden),
 * and reports the entries it REFUSED with the description line it refused them on. So do not diff this
 * file and conclude something went wrong: run the command, then READ THE OUTPUT.
 *
 * WHAT IS HAND-CHECKED AND WHAT IS NOT, said plainly. A member placed by HAND was read: its own
 * description says what it is about, and that line is quoted. Everything else is placed by the RULE -
 * the specific path or bare name its text carries, resolved against BOTH repos, where a name that exists
 * in both (`deno.json`, `routes.ts`, `tools/hooks/pre-push`) proves nothing and is ignored. The rule's
 * members are marked `rule` and are to be confirmed when their category comes up; an entry whose text
 * names nothing specific is marked `?` and is NOT moved anywhere.
 */

import { ENTRY_FILES } from "../loom/entry_files.ts";
import { inventory, SOURCE_EXT } from "./library_inventory.ts";
import { compare, defaultBaseline, parseManifest, readTree } from "./library_tree.ts";

// one declaration of "what a source file is": library_inventory.ts's set, read by both tools
const EXT = SOURCE_EXT;

const OWN = new Set<string>(ENTRY_FILES);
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
  /** The README.md `description:` — the one line the root listing shows. */
  description: string;
  /** The README.md body's opening, before the member list. */
  intro: string;
  /** The paths of the repo that feed it by RULE (a specific path resolving into this area). */
  areas: string[];
  /** Hand-checked members, grouped. `why` is what a reader gets from the group. */
  groups?: { title: string; why: string; names: string[] }[];
}

/** The three this plan hand-checks first, in the order they will be done. */
export const CATEGORIES: Category[] = [
  {
    folder: "loombot",
    repo: "loom",
    reader:
      "the person changing loombot/ — its pages, its doors, pairing and accounts, its own CLI",
    description:
      "Read before changing anything under loombot/ — the panel and the order it draws in, the doors and " +
      "page tokens, pairing and accounts, the model/provider UI, the assets and the pty: the entries " +
      "behind that change, each with what it cost to learn.",
    intro:
      "The daemon is one process with four faces — the panel, the pages it serves, the doors it admits " +
      "callers through, and the account it is paired to — and every entry here is about one of those " +
      "faces behaving in a way that cost a measurement to find out. Start with the face in front of you.",
    areas: ["loombot"],
    groups: [
      {
        title: "The panel and the pages it serves",
        why:
          "The order a panel draws in, the row above the composer, the composer's own behaviour, and " +
          "the traps in a page script that lives inside a template literal — the entries a change to " +
          "loombot/web.ts or a PANEL_JS string needs first.",
        names: [
          "loombot-panel-order",
          "first-paint-ordering-in-the-loombot-panel",
          "adding-a-part-to-loombot-status-row",
          "loombot-statusrow-phone-visibility",
          "loombot-panel-notices",
          "loombot-composer-and-fold-scroll",
          "loombot-composer-is-shared-page-behaviour",
          "loom-agent-status",
          "panel-js-template-literal-escapes",
          "seeing-inside-inline-page-scripts",
          "inlining-a-module-into-a-loombot-page",
          "proving-a-first-paint-is-not-the-poll",
          "spacing-scale",
          "theme-css-url-has-two-servers",
          "a-long-running-loombot-serves-a-mix",
          // found by READING the `late` pile (its area name was only deep in the body):
          "app-page-registration-and-mobile-layout",
          "reader-place-refresh-vs-rewrite",
          "the-shell-frame-and-the-readers-place",
          "loom-web-page-sources-and-twin-tests",
          "the-page-assets-are-committed-artifacts",
        ],
      },
      {
        title: "Doors, page tokens and sockets",
        why:
          "What a page has to hold to be admitted to an app socket, the Host/Origin name check, and the " +
          "cross-origin case that cannot work — read before touching loombot/routes.ts or anything that " +
          "admits a caller.",
        names: [
          "app-page-token",
          "loombot-door-name-check",
          "loombot-app-socket-page-token-through-relay",
          "a-cross-origin-client-cannot-open-a-session-socket",
          "loom-app-page-reconnect",
          "relay-phone-panel-door",
        ],
      },
      {
        title: "Pairing, accounts and credentials",
        why:
          "A credential here is a paired DEVICE, not a token; the pairing code is a six-digit door that " +
          "wants a terminal; and the account line a phone sees comes from slots. Read before touching " +
          "anything that tells a person how to log in.",
        names: [
          "loombot-credential-is-a-device-not-a-token",
          "loombot-phone-login-pair-code",
          "loombot-pairing-code-is-tty-only",
          "loombot-account-login-needs-a-pty",
          "loombot-account-stacks",
          "one-device-key-one-account",
          "panel-signin-account",
          "phone-account-line-comes-from-slots",
          "loombot-sessions-vs-account-clients",
          "loom-release-one-pairing",
          "two-loombots-fight-over-one-relay-device-slot",
        ],
      },
      {
        title: "The model UI and loombot's own CLI",
        why:
          "The model sheet is not a sheet, the provider surface is where a spec is chosen, and the argv " +
          "and refusals are a surface with tests that spawn loombot — read before changing either.",
        names: [
          "loombot-model-sheet",
          "loombot-model-provider-surface",
          "loombot-command-line",
          "measuring-a-loombot-answer-on-the-wire",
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
          "loombot-panel-rig",
          "probe-the-loombot-panel-in-chrome",
          "real-loombot-page-in-headless-chrome",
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
    reader: "the person changing the system library or one of its apps",
    description:
      "Read before changing the system library or an app in it — the board, the file viewer, building-a-loom-app.",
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

/**
 * THE `late` PILE, READ (2026-10-18). A hit deep in the body is how a technique entry mentions a module
 * it once touched, so the rule's `late` tier is a QUESTION, not a placement. Read one by one against the
 * entry's own `description:` line, 3 of loombot's 41 belong to loombot and 38 do not - and those 38 are
 * listed here rather than quietly dropped. `to` is where each belongs instead, to be confirmed when that
 * category comes up; `why` is the reading. The description is quoted from the file at render time, so a
 * verdict cannot go stale without the quote going with it.
 */
export const NOT_THIS_CATEGORY: { name: string; folder: string; to: string; why: string }[] = [
  {
    name: "a-green-check-is-not-an-answer",
    folder: "loombot",
    to: "",
    why: "how to answer a green - a technique, not a module of the daemon",
  },
  {
    name: "a-pty-is-a-real-terminal",
    folder: "loombot",
    to: "",
    why: "what a tty changes for a command that refuses - a machine fact",
  },
  {
    name: "auditing-a-design-doc",
    folder: "loombot",
    to: "",
    why: "how to audit a long design doc - a technique",
  },
  {
    name: "census-of-unused-exports",
    folder: "loombot",
    to: "",
    why: "how to census unused exports across the repo - not a module",
  },
  {
    name: "chrome-cdp-measurement",
    folder: "loombot",
    to: "tests",
    why: "a headless-Chrome rig - the rigs belong with the suite",
  },
  {
    name: "cleaning-up-a-wrangler-dev-rig",
    folder: "loombot",
    to: "relay",
    why: "killing a wrangler dev rig's processes - the relay worker's rig",
  },
  {
    name: "deno-fetch-keeps-content-encoding",
    folder: "loombot",
    to: "",
    why: "what Deno's fetch does with content-encoding - a runtime fact",
  },
  {
    name: "deno-lint-and-check-output-formats",
    folder: "loombot",
    to: "",
    why: "parsing deno lint/check output - a tooling technique",
  },
  {
    name: "deno-sigusr1-starts-the-inspector",
    folder: "loombot",
    to: "",
    why: "a Deno runtime fact",
  },
  {
    name: "document-open-keeps-the-module-map",
    folder: "loombot",
    to: "",
    why: "a browser fact about document.open",
  },
  {
    name: "loom-relay-phone-page",
    folder: "loombot",
    to: "relay",
    why: "the phone's page as the relay serves it",
  },
  {
    name: "loom-stale-process-sweep",
    folder: "loombot",
    to: "loom",
    why: "the sweep of stale loom processes - loom/, not the daemon",
  },
  {
    name: "loombot-ai-account",
    folder: "loombot",
    to: "loom-hq-account",
    why: "the account service on loombot.ai",
  },
  {
    name: "loombot-business-plan-sources",
    folder: "loombot",
    to: "",
    why: "where the business-plan numbers come from - not code",
  },
  {
    name: "loombot-dev-stack",
    folder: "loombot",
    to: "loom-hq-account",
    why: "the loom-hq dev stack (account + relay + wrangler)",
  },
  {
    name: "phone-check-real-account",
    folder: "loombot",
    to: "relay",
    why:
      "driving the account service from a phone check - loom-hq/apps/loom-relay/tools/dev_stack.ts starts it today",
  },
  {
    name: "phone-page-on-the-account-origin",
    folder: "loombot",
    to: "loom-hq-account",
    why: "wiring the phone's page onto the account service's origin",
  },
  {
    name: "pre-commit-skips-dot-js-so-the-push-refuses-it",
    folder: "loombot",
    to: "the-repo",
    why: "a gate's own blind spot - the repo's hooks",
  },
  {
    name: "putting-something-in-front-of-the-person",
    folder: "loombot",
    to: "loom",
    why: "the file viewer / the attach path - loom/",
  },
  {
    name: "relay-design-decisions",
    folder: "loombot",
    to: "relay",
    why: "the relay's own design decisions",
  },
  {
    name: "relay-lease-keypair-must-be-set-on-both-sides",
    folder: "loombot",
    to: "relay",
    why: "the lease keypair on both sides - relay/",
  },
  {
    name: "relay-phone-account-line",
    folder: "loombot",
    to: "relay",
    why: "the account line the phone shows, as the relay carries it",
  },
  {
    name: "relay-phone-scroll-jump",
    folder: "loombot",
    to: "relay",
    why: "a scroll jump in the phone's page",
  },
  {
    name: "safari-rig-blocked-by-a-peer-use-chrome-cdp",
    folder: "loombot",
    to: "tests",
    why: "a browser rig, and what to use instead",
  },
  {
    name: "safari-rig-device-door-and-request-log",
    folder: "loombot",
    to: "tests",
    why: "a Safari rig",
  },
  { name: "safari-rig-exact-viewports", folder: "loombot", to: "tests", why: "a Safari rig" },
  {
    name: "safari-rig-for-a-real-loombot",
    folder: "loombot",
    to: "tests",
    why: "a Safari rig against a real loombot",
  },
  { name: "safari-rig-pairing-and-timers", folder: "loombot", to: "tests", why: "a Safari rig" },
  {
    name: "safari-rig-pairing-page-error-state",
    folder: "loombot",
    to: "tests",
    why: "a Safari rig",
  },
  {
    name: "shared-machine-pkill-hazard",
    folder: "loombot",
    to: "",
    why: "pkill on a shared machine - this machine, not a module",
  },
  {
    name: "simplification-opportunities",
    folder: "loombot",
    to: "loom",
    why: "loom's internals - the core, not the daemon",
  },
  {
    name: "split-relics-after-a-history-rewrite",
    folder: "loombot",
    to: "the-repo",
    why: "what a history rewrite leaves behind - the repo's own history",
  },
  {
    name: "stale-citations-in-the-loom-repo",
    folder: "loombot",
    to: "the-repo",
    why: "stale citations across the repo",
  },
  {
    name: "test-the-relay-end-to-end-with-my-own-machine",
    folder: "loombot",
    to: "relay",
    why: "an end-to-end relay test on this machine",
  },
  {
    name: "the-via-relay-marker",
    folder: "loombot",
    to: "relay",
    why: "the via-relay marker the relay writes",
  },
  {
    name: "update-docs-with-the-change",
    folder: "loombot",
    to: "",
    why: "a workflow rule about docs",
  },
  {
    name: "where-a-fact-about-the-machine-belongs",
    folder: "loombot",
    to: "",
    why: "a rule about where a fact belongs across lease/route/document - no single folder",
  },
  {
    name: "workdir-is-a-worktree",
    folder: "loombot",
    to: "",
    why: "how to work here without colliding with another session - holds in any repo",
  },
  // the `opening` tier that the reading did NOT put in loombot either - the area name was in the opening,
  // and the entry is still about something else.
  {
    name: "a-check-that-does-not-import-your-file-proves-nothing",
    folder: "loombot",
    to: "",
    why: "what proves a change is verified - a technique; its loombot name is deep in the body",
  },
  {
    name: "driving-the-remote-client-locally",
    folder: "loombot",
    to: "",
    why: "a rig across account + relay + loombot - no single folder; a candidate for tests",
  },
  {
    name: "editing-loom-source-two-terminators",
    folder: "loombot",
    to: "",
    why:
      "the trap of editing source inside a template literal - it applies to loom/ and loombot/ alike (its loombot twin is panel-js-template-literal-escapes)",
  },
  {
    name: "generated-artifacts-in-a-merge",
    folder: "loombot",
    to: "the-repo",
    why: "about merging, not about the asset - the repo's generated artifacts",
  },
  {
    name: "killaftersec-not-shell-timeout",
    folder: "loombot",
    to: "",
    why: "a shell technique on macOS",
  },
  {
    name: "library-app-pages-are-not-built",
    folder: "loombot",
    to: "library",
    why: "an APP's own files and `deno task pages:build`",
  },
  {
    name: "loom-hq-docs-and-board",
    folder: "loombot",
    to: "the-repo",
    why: "WHERE the docs and the board live (loom-hq, not loom) - the two-repo map",
  },
  {
    name: "loom-repo-worktree",
    folder: "loombot",
    to: "",
    why: "editing this repo while another session is live - a workflow rule",
  },
  {
    name: "loom-source-scanning-gates",
    folder: "loombot",
    to: "the-repo",
    why: "the gates that scan loom/ and loombot/ - the repo's own gates",
  },
  {
    name: "phone-path-probe-loombot",
    folder: "loombot",
    to: "relay",
    why: "probing the phone-to-loombot path (relay/peer, loom-hq/apps/loom-relay)",
  },
  {
    name: "relay-dialout-decisions",
    folder: "loombot",
    to: "relay",
    why: "the loombot dial-out side of the relay - relay/dial_out.ts, relay/stream.ts",
  },
  {
    name: "relay-shells-and-the-websocket",
    folder: "loombot",
    to: "relay",
    why: "relay.loombot.ai, the phone client, its service worker",
  },
  {
    name: "reply-images-are-snapshots",
    folder: "loombot",
    to: "loom",
    why: "the reply path - markdown image, the shown/ snapshot, what attach() is for",
  },
  {
    name: "spawning-a-child-on-a-real-terminal",
    folder: "loombot",
    to: "",
    why: "how to give a spawned child a real terminal - a machine fact",
  },
  {
    name: "writing-math-in-loom",
    folder: "loombot",
    to: "loom",
    why: "the delimiters loom's markdown renders",
  },
];

/**
 * THE EXACT BYTES of a category's README.md, and the reason its per-child glosses are load-bearing:
 * `listEntries` does NOT descend into a category (loom/library.ts: "a category is reached through its
 * own entry file"), so the children are invisible in the root listing and this file is the ONLY place a
 * reader learns they exist. Each gloss is the child's own `description:` line, trimmed — its words, not
 * mine, so the file cannot claim something the entry does not say.
 */
export async function skillBytes(c: Category, members: string[], library: string): Promise<string> {
  const gloss = async (name: string) => {
    for (const f of ENTRY_FILES) {
      try {
        const text = await Deno.readTextFile(library + "/" + name + "/" + f);
        const d = (text.match(/^description:\s*(.*)$/m) || [])[1] ?? "";
        const cut = d.replace(
          /^(Read|Read BEFORE|Read before)\s+(BEFORE\s+)?(on |before |about )?/,
          "",
        );
        return cut.length > 132 ? cut.slice(0, 129).trimEnd() + "…" : cut;
      } catch { /* try the other entry file */ }
    }
    return "";
  };
  const out: string[] = [
    "---",
    "name: " + c.folder,
    "description: " + c.description,
    "as_of: " + new Date().toISOString().slice(0, 10),
    "---",
    "",
    "# " + c.folder + " — " + c.reader,
    "",
  ];
  if (c.intro) out.push(c.intro, "");
  const grouped = new Set<string>();
  for (const g of c.groups ?? []) {
    out.push("## " + g.title, "", g.why, "");
    for (const n of g.names) {
      if (!members.includes(n)) continue;
      grouped.add(n);
      out.push("- `" + n + "` — " + (await gloss(n)));
    }
    out.push("");
  }
  const rest = members.filter((n) => !grouped.has(n));
  if (rest.length) {
    out.push(
      "## Also in here",
      "",
      "Placed by a name in their own opening, not yet read against their folder:",
      "",
    );
    for (const n of rest) out.push("- `" + n + "` — " + (await gloss(n)));
    out.push("");
  }
  return out.join("\n");
}

export interface Planned {
  name: string;
  /** "" = the entry stays flat. */
  folder: string;
  how: "hand" | "rule" | "late" | "read" | "?";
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
    const verdict = NOT_THIS_CATEGORY.find((v) => v.name === e.name);
    if (verdict) {
      rows.push({
        name: e.name,
        folder: "",
        how: "read",
        why: verdict.why +
          (verdict.to
            ? " — belongs to " + verdict.to + ", to confirm when that category comes up"
            : ""),
        side,
      });
      continue;
    }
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
    out.push('   README.md description: "' + c.description + '"');
    if (c.intro) out.push("   intro: " + c.intro);
    const rejected = NOT_THIS_CATEGORY.filter((v) => v.folder === c.folder);
    if (rejected.length) {
      out.push(
        "",
        "   READ AND NOT PLACED IN " + c.folder.toUpperCase() + ": " + rejected.length +
          " entries the rule offered it, each read against its own `description:` line before it was refused:",
      );
      for (const v of rejected) out.push("      - " + v.name.padEnd(48) + " " + v.why);
    }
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
    "  Not a preference: `listEntries` walks the library ROOT, so a README.md in another checkout is a file",
    "  no reader ever sees. A category has to be a folder in a library root to be an entry at all, and the",
    "  name is what tells the reader which checkout it is about.",
  );
  return out.join("\n");
}

/** The bytes of one category's README.md and the list of moves that would fill it. Nothing here moves
 * anything: this is the batch Xiaohu approves, rendered so the list and the bytes can be read first. */
export async function batch(c: Category, p: Awaited<ReturnType<typeof plan>>, library: string) {
  const members = p.rows.filter((r) =>
    r.folder === c.folder && (r.how === "hand" || r.how === "rule")
  );
  return {
    members,
    skill: await skillBytes(c, members.map((m) => m.name), library),
    moves: members.map((m) =>
      "mv " + library + "/" + m.name + " " + library + "/" + c.folder + "/" + m.name
    ),
  };
}

if (import.meta.main) {
  const args = Deno.args;
  const flag = (name: string, fallback: string) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const library = flag("--library", (Deno.env.get("HOME") ?? "") + "/.loom/library");
  const loom = flag("--repo", new URL("..", import.meta.url).pathname).replace(/\/+$/, "");
  const hq = flag("--hq", Deno.env.get("LOOM_HQ") ?? "");
  if (hq === "") {
    throw new Error(
      "no loom-hq: pass --hq <path> or set LOOM_HQ - the plan splits entries between this repository and" +
        " loom-hq, which does not live in this repository",
    );
  }
  const p = await plan(library, loom, hq);
  const text = report(p, { list: args.includes("--list") || args.includes("--write") });
  console.log(text);
  const skill = flag("--skill", "");
  if (skill) {
    const c = [...CATEGORIES, ...RULE_ONLY].find((x) => x.folder === skill);
    if (!c) throw new Error("no such category: " + skill);
    const b = await batch(c, p, library);
    const bytes = args.includes("--mv") ? b.moves.join("\n") + "\n" : b.skill;
    const out = flag("--out", "");
    if (out) {
      await Deno.writeTextFile(out, bytes);
      console.log("written to " + out);
    } else console.log(bytes);
  }
  // THE MOVE ITSELF, as one guarded command rather than a list of mvs: it writes the category's own
  // README.md, renames the members in, and then RUNS THE TREE CHECK against the baseline — the before and
  // the after in the same breath, so "the number held" is printed by the command that moved things.
  const category = flag("--category", "");
  if (category && args.includes("--apply")) {
    const c = [...CATEGORIES, ...RULE_ONLY].find((x) => x.folder === category);
    if (!c) throw new Error("no such category: " + category);
    const b = await batch(c, p, library);
    const dir = library + "/" + c.folder;
    let already = 0;
    try {
      already = [...Deno.readDirSync(dir)].length;
    } catch { /* the folder does not exist yet: that is the normal case */ }
    if (already) {
      throw new Error(dir + " is not empty (" + already + " entries) — refusing to move into it");
    }
    console.log("moving " + b.members.length + " entries into " + dir);
    await Deno.mkdir(dir, { recursive: true });
    await Deno.writeTextFile(dir + "/README.md", b.skill);
    for (const m of b.members) await Deno.rename(library + "/" + m.name, dir + "/" + m.name);
    // One default, in library_tree.ts: the snapshot of THIS library, taken in the same breath as the
    // move. `--apply` reads it before the rename and the same tree after, so a stale one shows up as
    // the move it did not see rather than as a loss.
    const baseline = flag("--baseline", defaultBaseline(library));
    const before = parseManifest(await Deno.readTextFile(baseline), library, 0);
    const after = await readTree(library);
    const v = compare(before, after);
    console.log(v.lines.join("\n"));
    if (!v.ok) Deno.exit(1);
  }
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
