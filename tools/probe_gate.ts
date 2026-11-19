/**
 * THE TOMBSTONE GATE: a capability probe on OUR OWN surface is a branch no request can reach.
 *
 * WHY, IN ONE CASE (card t20261108-045557-799a). `client/platform.relay.js`'s `probeLink` asked the link with
 * `alive`, with a fallback `typeof client.ping === "function"` documented as "for a client built before `alive`
 * existed". That branch cannot run: the page and the bundle it rides are deployed together, so there is no
 * older client to fall back to - and the evening spent chasing a reconnect loop was spent in exactly that
 * unreadable place. It was deleted in 33a16e1; this gate is the guard that keeps it from coming back in
 * another spelling.
 *
 * THE TWO KINDS LOOK IDENTICAL IN THE SOURCE, and that is the whole problem: `typeof thing.addEventListener
 * === "function"` and `typeof client.ping === "function"` are the same nine tokens. What tells them apart is
 * not the shape of the check but WHOSE CAPABILITY IS ASKED ABOUT - so this gate resolves that, in this order:
 *
 *   1. PLATFORM - the browser's. The operand is a browser global (`document`, `window`, `navigator`,
 *      `visualViewport`, `crypto`, ...) or the probed member is a DOM/Web API name (`addEventListener`,
 *      `dispatchEvent`, `handleEvent`). A browser really does differ between engines and versions, so this is
 *      the check doing its job. Never ours, never a tombstone.
 *   2. OPTIONAL - our own surface, but our own source SAYS the capability can be absent: it is declared
 *      optional (`removeItem?(key: string): void`) or as one arm of a union. A storage object without
 *      `removeItem` is a thing this tree can be handed; the else-arm is reachable.
 *   3. ALLOWED - our own surface, kept on purpose, and the entry in `ALLOW` carries a PROOF: a snippet this
 *      gate re-reads on every run. A door built without a `press` (the 401's, the four 403s) is the shape -
 *      `client/platform.relay.js` builds both kinds. When the proof text disappears the gate goes red, so an
 *      allowance cannot be a stale sentence.
 *   4. VERSIONED - the card's documented exemption: a comment WITHIN TWO LINES names the deployment or version
 *      the probe protects, AND a test in `tests/` touches the capability. Both are checked; the comment alone
 *      does not buy a pass, because the fallback this gate was written for carried exactly that kind of prose.
 *      The second half of the card's sentence - that a test drives BOTH arms - is what `deno task coverage`
 *      counts for that line: an arm no run took is the report's `ARM`, and a `VERSIONED` probe whose arm is
 *      uncovered is a tombstone with a comment on it.
 *   5. BINDING - a BARE identifier (`typeof katex === "undefined"`), which asks whether a binding EXISTS: a
 *      build define (`PANEL_BOOT`), an optional asset, a rig hook, one arm of a union. That is a different
 *      question from "does one of our objects still have one of our methods", so it is listed and not judged -
 *      the shape the card names, and the shape the lost evening had, is the member probe in 1-4.
 *   6. TOMBSTONE - none of the above. This is the thing that fails the build, and the message says which of the
 *      five justifications is missing.
 *
 * WHY THE RESOLUTION IS TEXT AND NOT A TYPE CHECK: `client/*.js` is not type-checked by anything (it is the
 * built page; tools/check_tree.ts says why), so a gate that needed types could not cover the half of this
 * problem that produced the card. What it does instead is read our own source for the two facts a type would
 * have given it - is this member declared optional, and does an allowance's proof still exist - and it prints
 * every verdict with the file and line it got the fact from.
 *
 * USAGE
 *   deno task probes            the gate, as `deno task check` runs it
 *   deno run -A tools/probe_gate.ts --explain    every probe, its kind, and the evidence for it
 *   deno run -A tools/probe_gate.ts --root DIR   scan another tree (the tests' fixtures use this)
 *
 * Exit 0 when nothing is a tombstone, 1 otherwise. No dependency: a regex pass over the text, and the proof
 * snippets in this file.
 */
import { join, relative } from "@std/path";

/** The trees the rule covers: the page, the relay and the daemon - the three that ship together. */
export const TREES: readonly string[] = ["client", "relay", "loombot"];

/** Extensions that are source here. `client/` is the built page, so it is `.js`. */
const SOURCE_EXTENSIONS: readonly string[] = [".js", ".ts"];

/**
 * THE BROWSER'S NAMES. A probe whose OPERAND ROOT is one of these is asking the platform, not us: the page is
 * read by Chrome, Safari and Firefox, and those really do differ. `globalThis` is here because a page's own
 * `globalThis.__something` is a probe-only hook the rig installs, not a version of ours.
 */
export const BROWSER_GLOBALS: readonly string[] = [
  "document",
  "window",
  "navigator",
  "visualViewport",
  "globalThis",
  "self",
  "location",
  "history",
  "screen",
  "crypto",
  "performance",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "requestIdleCallback",
  "WebSocket",
  "EventSource",
  "DecompressionStream",
  "CompressionStream",
  "MutationObserver",
  "ResizeObserver",
  "IntersectionObserver",
  "AudioContext",
  "Notification",
  "serviceWorker",
  "caches",
  "structuredClone",
];

/**
 * THE DOM/Web API MEMBER NAMES. A probe on `something.addEventListener` is asking whether the thing has the
 * browser's listener surface - a DOM node, a `visualViewport`, a socket standing in for one - and every one of
 * those is the platform's answer to give.
 */
export const PLATFORM_MEMBERS: readonly string[] = [
  "addEventListener",
  "removeEventListener",
  "dispatchEvent",
  "handleEvent",
  "attachEvent",
  "getBoundingClientRect",
  "getContext",
  "scrollTo",
  "scrollIntoView",
  "setSelectionRange",
  "requestFullscreen",
  "querySelector",
  "querySelectorAll",
  "getItem",
  "setItem",
];

/**
 * THE KEPT PROBES ON OUR OWN SURFACE, each with the proof this gate re-reads.
 *
 * `proof.contains` must still be in `proof.file` - that is the whole discipline: an allowance names code that
 * shows the capability really can be absent, and when that code changes the gate goes red rather than
 * continuing to excuse a probe nobody re-examined.
 */
export interface Allowance {
  /**
   * The MEMBER, not `receiver.member`: the capability is what the allowance is about, and the same one arrives
   * on two objects here (`door.press` in `drawAnchor`, `press.press` in the panel's own door check) - two
   * entries for one fact would be two places to forget.
   */
  member: string;
  why: string;
  proof: { file: string; contains: string };
}

export const ALLOW: readonly Allowance[] = [
  {
    member: "press",
    why:
      "a door MAY carry its own press: `client/platform.relay.js` `pressDoor` binds one so the page's one " +
      "navigation runs on a press, and the 401's door (`repairDoor`) and the four 403s (`refusalDoor`) are " +
      "built without one, so the else-arm is the ordinary case for them and following the href is the press",
    proof: {
      file: "client/platform.relay.js",
      contains: "return { href: doorAddress(relayOriginHere()), label: SERVERS_LABEL };",
    },
  },
];

/**
 * THE SIX KINDS, IN THE ORDER THE FILE'S HEADER EXPLAINS THEM, AS ONE DECLARATION: the union below derives from
 * this list rather than repeating it, because a list and a union that must agree by hand is the duplicate
 * `tools/list_audit.ts` refuses (`deno task audit:lists`), and a judge would have to keep them in step forever.
 */
export const KINDS = [
  "platform",
  "optional",
  "allowed",
  "versioned",
  "binding",
  "tombstone",
] as const;

export type Kind = typeof KINDS[number];

export interface Probe {
  /** Relative to the scanned root, `/`-separated. */
  file: string;
  line: number;
  /** Column of the `typeof` that starts the comparison, 1-based. */
  column: number;
  /** The source line, `trim`med. */
  text: string;
  /** `client.ping`, or `document` for a bare identifier. */
  operand: string;
  /** `client`, or `null` when the operand is a bare identifier. */
  receiver: string | null;
  /** `ping`, or `null` for a bare identifier. */
  member: string | null;
  kind: Kind;
  /** One line: why it got that kind, with the file and line the evidence came from. */
  why: string;
}

/**
 * `typeof X.y === "function"` and its three siblings (`!==`, `"undefined"`, `!== "undefined"`), as ONE pass
 * over the text. The operand may be a path (`crypto.subtle`) and the quote may be either kind, because both
 * are in this tree already.
 */
const PROBE =
  /\btypeof\s+([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*(===|!==)\s*(["'])(function|undefined)\3/g;

/** Words that make a comment name a DEPLOYMENT or a VERSION rather than merely explain itself. */
const VERSION_WORDS =
  /\b(before|older|newer|version|deploy(?:ed|ment)?|bundle|legacy|backwards?|compat\w*|prior)\b/i;

/** A member declared optional by our own source: `removeItem?(key: string): void;`. */
const OPTIONAL_MEMBER = /\b([A-Za-z_$][\w$]*)\?\s*[:(]/;

/** One arm of a union type: `| { handleEvent(event: X): void }`. */
const UNION_MEMBER = /\|\s*\{\s*([A-Za-z_$][\w$]*)\s*\(/;

/** Directories that are never source. */
const SKIP_DIRS = new Set(["node_modules", "vendor", ".git", ".loom", "dist", "workspaces"]);

/** Every source file under `trees`, relative to `root`, in path order. */
export async function sourceFiles(
  root: string,
  trees: readonly string[] = TREES,
): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    let entries: Deno.DirEntry[];
    try {
      entries = [];
      for await (const e of Deno.readDir(join(root, rel))) entries.push(e);
    } catch {
      return; // a tree that is not in this checkout is simply nothing
    }
    for (const e of entries) {
      const path = rel + "/" + e.name;
      if (e.isDirectory) {
        if (SKIP_DIRS.has(e.name)) continue;
        await walk(path);
      } else if (SOURCE_EXTENSIONS.some((ext) => e.name.endsWith(ext))) out.push(path);
    }
  };
  for (const tree of trees) await walk(tree);
  return out.sort();
}

/**
 * THE OPTIONAL DECLARATIONS OUR OWN SOURCE MAKES, as `member -> file:line`.
 *
 * A member declared `x?:` (or as one arm of a union) can be absent from an object this tree is handed, so
 * a probe on it is asking a live question. Comments are skipped: a `?` in prose is not a declaration, and a
 * gate that excused a tombstone because a comment happened to contain `member?` would be worse than no gate.
 */
export async function optionalDeclarations(
  root: string,
  trees: readonly string[] = TREES,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const file of await sourceFiles(root, trees)) {
    const tree = file.split("/")[0];
    const lines = (await Deno.readTextFile(join(root, file))).split("\n");
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i].trim();
      if (text.startsWith("//") || text.startsWith("*") || text.startsWith("/*")) continue;
      const hit = OPTIONAL_MEMBER.exec(text) ?? UNION_MEMBER.exec(text);
      if (hit === null) continue;
      const where = file + ":" + (i + 1) + "  " + text;
      // TWO KEYS, and the narrower one wins: a declaration in the probe's OWN FILE is about the object the
      // probe holds; one elsewhere in the same tree is only a candidate, and the run prints which it used.
      if (!out.has(file + "|" + hit[1])) out.set(file + "|" + hit[1], where);
      if (!out.has(tree + "|" + hit[1])) out.set(tree + "|" + hit[1], where);
    }
  }
  return out;
}

/** The `typeof` comparisons in one file, unclassified: `kind`/`why` are filled in by `classify`. */
/**
 * BYTE FOR BYTE, WHICH CHARACTERS OF `text` ARE CODE: 1 for code, 0 inside a comment or a string literal.
 *
 * THE GATE MUST NOT READ A SENTENCE ABOUT A PROBE AS A PROBE, and this was MEASURED on the gate itself the first
 * day: the note written beside the deleted `client.stop` guard quotes `typeof client.stop === "function"` to say
 * what was removed, and the gate redded on its own explanation - a rule that would forbid saying why a probe was
 * deleted, which is the opposite of what this file is for. A probe in a string is the same thing: a sentence.
 *
 * ONLY THE `typeof` ITSELF IS CHECKED AGAINST THE MASK, not the whole comparison: `"function"` is a string
 * literal by construction, so a match is accepted when it BEGINS in code - which is exactly the question.
 */
export function codeMask(text: string): Uint8Array {
  const mask = new Uint8Array(text.length);
  let i = 0;
  let quote = ""; // the open string delimiter, or "" outside one
  let block = false; // inside a /* */ comment
  while (i < text.length) {
    const c = text[i];
    const two = text.slice(i, i + 2);
    if (block) {
      if (two === "*/") {
        block = false;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (quote !== "") {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === quote) quote = "";
      i += 1;
      continue;
    }
    if (two === "//") {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (two === "/*") {
      block = true;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      i += 1;
      continue;
    }
    mask[i] = 1;
    i += 1;
  }
  return mask;
}

/** The `typeof` comparisons in one file, unclassified: `kind`/`why` are filled in by `classify`. */
export function probesIn(relFile: string, text: string): Probe[] {
  const out: Probe[] = [];
  const lines = text.split("\n");
  const mask = codeMask(text);
  let lineStart = 0;
  for (let i = 0; i < lines.length; i++) {
    PROBE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = PROBE.exec(lines[i])) !== null) {
      // a match that begins in a comment or a string is a sentence ABOUT a probe, not one
      if (mask[lineStart + m.index] !== 1) continue;
      const operand = m[1].replace(/\s+/g, "");
      const dot = operand.lastIndexOf(".");
      out.push({
        file: relFile,
        line: i + 1,
        column: m.index + 1,
        text: lines[i].trim(),
        operand,
        receiver: dot === -1 ? null : operand.slice(0, dot),
        member: dot === -1 ? null : operand.slice(dot + 1),
        kind: "tombstone",
        why: "",
      });
    }
    lineStart += lines[i].length + 1;
  }
  return out;
}

/** A trailing character that leaves a statement unfinished: `= ? : , ( [ { & | + \`. */
const CONTINUES = /[=?:,(\[{&|+\\]$/;

/** A leading character that continues the line above: `? : . ) ] } && ||`. */
const CONTINUED = /^[?:.)\]}]|^&&|^\|\|/;

/**
 * THE FIRST LINE OF THE STATEMENT A PROBE SITS IN (1-based), because a justification comment belongs ABOVE THE
 * STATEMENT - not above whichever arm of a six-line ternary the probe happens to be on.
 *
 * MEASURED: the fallback this gate was written for is `const ask = client === null ? null : typeof client.alive
 * === "function" ... : typeof client.ping === "function" ... : null`, so its comment sits THREE lines above the
 * `alive` arm and FIVE above the `ping` one. Measured from the probe line, a two-line window reaches neither and
 * the gate would be a rule about nothing; measured from the statement's own first line, two lines above it hold
 * that comment for every arm - the card's number and the code's shape at once.
 */
export function statementHead(lines: string[], line: number): number {
  let i = line - 1; // the 0-based index of the probe's own line
  while (i > 0) {
    const above = lines[i - 1].trim();
    if (above === "") break;
    if (CONTINUES.test(above) || CONTINUED.test(lines[i].trim())) i -= 1;
    else break;
  }
  return i + 1;
}

/**
 * THE COMMENT LINES THAT COULD JUSTIFY THE PROBE: two above its STATEMENT'S first line, two below the probe line
 * itself - a trailing comment is how most probes in this tree are explained, so the window has to reach it.
 */
function commentsNear(lines: string[], line: number): string[] {
  const head = statementHead(lines, line);
  const out: string[] = [];
  for (let i = Math.max(0, head - 3); i < Math.min(lines.length, line + 2); i++) {
    const text = lines[i].trim();
    if (text.startsWith("//") || text.startsWith("*") || text.startsWith("/*")) out.push(text);
  }
  return out;
}

/** Whether any file under `tests/` mentions `needle`; the proof that a kept probe has a reader. */
async function testMentions(root: string, needle: string): Promise<string | null> {
  const walk = async (rel: string): Promise<string | null> => {
    let entries: Deno.DirEntry[];
    try {
      entries = [];
      for await (const e of Deno.readDir(join(root, rel))) entries.push(e);
    } catch {
      return null;
    }
    for (const e of entries) {
      const path = rel + "/" + e.name;
      if (e.isDirectory) {
        const hit = await walk(path);
        if (hit !== null) return hit;
      } else if (e.name.endsWith("_test.ts") || e.name.endsWith("_test.js")) {
        if ((await Deno.readTextFile(join(root, path))).includes(needle)) return path;
      }
    }
    return null;
  };
  return await walk("tests");
}

/**
 * THE VERDICT FOR ONE PROBE, in the order the file's header states. Every branch names the file and line its
 * evidence came from, so a reader can check the gate rather than trust it.
 */
export async function classify(
  root: string,
  probe: Probe,
  optional: Map<string, string>,
): Promise<Probe> {
  const rootName = probe.operand.split(".")[0];
  if (BROWSER_GLOBALS.includes(rootName)) {
    return { ...probe, kind: "platform", why: "the browser owns `" + rootName + "`" };
  }
  if (probe.member !== null && PLATFORM_MEMBERS.includes(probe.member)) {
    return { ...probe, kind: "platform", why: "`" + probe.member + "` is a DOM/Web API member" };
  }
  const member = probe.member ?? probe.operand;
  const tree = probe.file.split("/")[0];
  const declared = optional.get(probe.file + "|" + member) ?? optional.get(tree + "|" + member);
  if (declared !== undefined) {
    return {
      ...probe,
      kind: "optional",
      why: "our own source declares `" + member + "` optional at " + declared,
    };
  }
  const allowance = ALLOW.find((a) => a.member === member);
  if (allowance !== undefined) {
    let text = "";
    try {
      text = await Deno.readTextFile(join(root, allowance.proof.file));
    } catch {
      // handled below: a proof that cannot be read is a proof that no longer holds
    }
    if (text.includes(allowance.proof.contains)) {
      return {
        ...probe,
        kind: "allowed",
        why: allowance.why + " (proof re-read: " + allowance.proof.file + " still has `" +
          allowance.proof.contains + "`)",
      };
    }
    return {
      ...probe,
      kind: "tombstone",
      why: "ALLOW names it, but its proof is gone: `" + allowance.proof.contains + "` is not in " +
        allowance.proof.file + " any more - re-examine the probe instead of re-pointing the proof",
    };
  }
  const near = commentsNear(
    (await Deno.readTextFile(join(root, probe.file))).split("\n"),
    probe.line,
  );
  const versioned = near.find((c) => VERSION_WORDS.test(c));
  if (versioned !== undefined) {
    const test = await testMentions(root, probe.operand);
    if (test !== null) {
      return {
        ...probe,
        kind: "versioned",
        why: "the comment at line " + probe.line + " names a deployment (`" +
          versioned.slice(0, 80) +
          "`) and " + test + " exercises it",
      };
    }
    return {
      ...probe,
      kind: "tombstone",
      why: "a version comment is there (`" + versioned.slice(0, 80) +
        "`) but NO test under tests/ mentions `" +
        probe.operand +
        "` - nothing exercises either arm, so the comment is a story about a branch nobody runs",
    };
  }
  if (probe.receiver === null) {
    return {
      ...probe,
      kind: "binding",
      why:
        "a bare identifier: it asks whether a BINDING exists (a build define, an optional asset, a rig hook, " +
        "an arm of a union), not whether one of our objects still has one of our methods",
    };
  }
  return {
    ...probe,
    kind: "tombstone",
    why:
      "our own surface, declared unconditionally (or not at all) by our source, and no comment within two " +
      "lines names a deployment it protects",
  };
}

/** Every probe in `trees` under `root`, classified. */
export async function scanTree(root: string, trees: readonly string[] = TREES): Promise<Probe[]> {
  const optional = await optionalDeclarations(root, trees);
  const out: Probe[] = [];
  for (const file of await sourceFiles(root, trees)) {
    const text = await Deno.readTextFile(join(root, file));
    for (const probe of probesIn(file, text)) out.push(await classify(root, probe, optional));
  }
  return out;
}

/** The probes this gate refuses. */
export function tombstones(probes: readonly Probe[]): Probe[] {
  return probes.filter((p) => p.kind === "tombstone");
}

/** The one-line table a run prints, and `--explain` prints one row per probe. */
export function report(probes: readonly Probe[], root: string): string {
  const counts = new Map<Kind, number>();
  for (const p of probes) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1);
  const lines = [
    `probes: ${probes.length} ` +
    `\`typeof\` comparisons in ${TREES.join("/, ")}/ (${relative(root, root) || "."}) - ` +
    [...counts.entries()].map(([k, n]) => `${k} ${n}`).join(", "),
  ];
  for (const p of probes) {
    lines.push(`  ${p.kind.padEnd(9)} ${p.file}:${p.line}  \`${p.operand}\`  - ${p.why}`);
  }
  return lines.join("\n");
}

/** The refusal, in full: a tombstone is a branch no request can reach, and the sentence says which fix. */
export function refusals(probes: readonly Probe[]): string {
  const dead = tombstones(probes);
  if (dead.length === 0) return "";
  const out: string[] = [
    "",
    `probe gate: ${dead.length} TOMBSTONE probe(s) - a capability check on OUR OWN surface that no deployment`,
    "  can answer false. THE PAGE, ITS BUNDLE AND THE DAEMON SHIP TOGETHER (client/AGENT.md), so a branch for an",
    "  older one of ours is a branch nothing can reach, and it reads exactly like a live one.",
    "",
  ];
  for (const p of dead) {
    out.push(`  ${p.file}:${p.line}: \`${p.operand}\``);
    out.push(`    ${p.why}`);
    out.push(`    ${p.text}`);
  }
  out.push(
    "",
    "  WHAT TO DO - one of three, in this order:",
    "    DELETE IT. If our own source says the capability is always there (a class method, an assignment in the",
    "      one place the object is built), the false arm is dead: call it and let a TypeError be a bug report.",
    "    PROVE IT ABSENT. If our own source says it CAN be absent (an optional member, a union arm, a door the",
    "      platform builds without a press), the gate takes that - add an `ALLOW` entry in tools/probe_gate.ts",
    "      whose `proof` names the line that builds the object without the capability.",
    "    NAME THE DEPLOYMENT. Only for a probe that really protects an older deployment: the comment within two",
    "      lines names it AND a test under tests/ exercises the capability. Both, not either.",
    "",
    "  `deno task probes --explain` prints every probe with the evidence behind its kind.",
    "",
  );
  return out.join("\n");
}

if (import.meta.main) {
  const args = Deno.args.filter((a) => a !== "--");
  const explain = args.includes("--explain");
  const rootArg = args.find((a) => a.startsWith("--root="));
  const root = rootArg === undefined
    ? join(import.meta.dirname!, "..")
    : rootArg.slice("--root=".length);

  const probes = await scanTree(root);
  if (explain) {
    console.log(report(probes, root));
  } else {
    const counts = new Map<Kind, number>();
    for (const p of probes) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1);
    const names = KINDS;
    console.log(
      `probe gate: ${probes.length} \`typeof\` comparisons in ${TREES.join("/, ")}/ - ` +
        names.map((k) => `${k} ${counts.get(k) ?? 0}`).join(", "),
    );
    for (const p of probes) {
      if (p.kind === "platform" || p.kind === "binding") continue;
      console.log(`  ${p.kind.padEnd(9)} ${p.file}:${p.line}  \`${p.operand}\`  - ${p.why}`);
    }
    console.log("           every probe, with its evidence: `deno task probes --explain`");
  }
  const refusal = refusals(probes);
  if (refusal !== "") {
    console.error(refusal);
    Deno.exit(1);
  }
  Deno.exit(0);
}
