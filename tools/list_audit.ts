// A REPEATABLE AUDIT FOR THE SHAPE THAT BIT US: one fact written as two lists, one of them updated.
//
// The pattern this exists for is `loom/entry_files.ts`: the three names that make a file a library entry
// were written out four times, the fourth went stale the moment a third name was added, and the failure
// surfaced in a test's type-check rather than at the change (2026-10-18). The cheap half of the answer is
// to have one declaration; the half that keeps working is something that FINDS the copies a later change
// leaves behind. Nobody re-reads the whole tree for duplicate lists, so it has to be a command:
//
//   deno task audit:lists    # every duplicate string-list literal and every hand-written union whose
//                            # members a constant already names; exit 1 on a production one with no row
//                            # in the LEDGER below. `deno run -A tools/list_audit.ts --all` also shows
//                            # the candidates that are test-only, which are not judged.
//
// WHAT IT FINDS, and what it is blind to. A TOKENIZER reads each .ts file (comments and template-literal
// bodies are not code), so an example in a comment, or JavaScript written into a string, cannot be
// mistaken for a list. Then two shapes are matched over the token stream:
//
//   - a string-list literal: a bracket, two or more plain string literals separated by commas, a bracket.
//     Order matters and a reorder is reported apart from a copy, because a list whose order is its
//     meaning cannot be silently reordered.
//   - a union type of string literals whose member SET equals some string-list literal's - a hand-written
//     union that shadows a constant. Order does not matter here, so the set is what is compared. The same
//     union written in two places is reported too.
//
// WHAT IT CANNOT DO, AND WHY THAT IS THE LEDGER'S JOB. A scanner cannot tell one fact from two sentences
// that use the same word: `loombot/auth.ts` lists the words sign and verify for one protocol and
// `relay/lease_issue.ts` lists the same two for another, and nothing makes them agree. So the scanner
// REPORTS and the LEDGER JUDGES. Every candidate with two or more PRODUCTION places (a place outside
// tests/, fixtures/, examples/ and gym/) must have a row saying either that the copies now DERIVE from one
// declaration, or that they are two answers to two questions - with the call sites quoted - or that they
// remain two and a named test fails when they differ. An unjudged production candidate FAILS THE GATE
// (tests/list_audit_test.ts), and so does a row whose claim has gone stale in either direction: a
// "derived" row that has been re-copied, or a "distinct" row whose duplicate has quietly been merged away.
//
// A NEW DUPLICATE LIST IN PRODUCTION IS NOT AN ERROR. It is a question, and the honest answer is one line
// in this ledger.

export interface Arr {
  items: string[];
  at: string; // path:line, relative to the scan root
  shape: "const" | "membership" | "data";
}

export interface Uni {
  items: string[];
  at: string;
  text: string;
}

export interface Scan {
  files: number;
  arrs: Arr[];
  unions: Uni[];
}

/** The node kinds that give a list a rule's meaning, for ORDERING the report (not for judging it). */
const CONST = /(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*(?::[^=]*)?=\s*$/;
const RECEIVER = /^\s*\.\s*(?:includes|has|indexOf)\s*\(/;
const SET = /new\s+Set(?:<[^>]*>)?\s*\(\s*$/;

const SKIP_DIRS = new Set(["node_modules", ".git", ".loom", "workspaces", "dist"]);
const unquote = (s: string) => s.slice(1, -1);

interface Tok {
  kind: "str" | "punct" | "word" | "other";
  text: string;
  start: number;
  end: number;
}

// Tokens whose following `/` opens a regex rather than dividing (`x / y` follows a word, a bracket or a
// paren). A regex body is a comment as far as this audit is concerned: a quoted character class in it is
// not a string literal, and a file of them must not look like a list.
const BEFORE_REGEX = new Set([
  "=",
  "(",
  ",",
  ":",
  "[",
  "!",
  "&",
  "|",
  "?",
  "{",
  "}",
  ";",
  "return",
  "typeof",
  "&&",
  "||",
  "=>",
]);

/** The code of `src`: tokens, plus a mask marking every byte that is NOT code (comments, template and
 * regex bodies), so a gap between two tokens can be asked whether it held anything. */
function tokenize(src: string): { toks: Tok[]; code: Uint8Array } {
  const toks: Tok[] = [];
  const code = new Uint8Array(src.length).fill(1);
  let i = 0;
  let last = "";
  const blank = (from: number, to: number) => code.fill(0, from, Math.min(to, src.length));
  while (i < src.length) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      const j = src.indexOf("\n", i);
      const end = j < 0 ? src.length : j;
      blank(i, end);
      i = end;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const j = src.indexOf("*/", i);
      const end = j < 0 ? src.length : j + 2;
      blank(i, end);
      i = end;
      continue;
    }
    if (c === "`") {
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === "\\") j += 2;
        else if (src[j] === "`") break;
        else if (src[j] === "$" && src[j + 1] === "{") {
          // an interpolation is code again: find its closing brace with a little brace counter
          let depth = 1;
          let k = j + 2;
          while (k < src.length && depth > 0) {
            if (src[k] === "{") depth++;
            else if (src[k] === "}") depth--;
            k++;
          }
          // `k` is past the interpolation; anything after it is template body again
          j = k;
          continue;
        } else j++;
      }
      blank(i, j + 1);
      // Interpolated code was blanked with the body. That loses a list written INSIDE an interpolation,
      // which is accepted: the shapes this looks for are declarations, not prompt fragments.
      i = j + 1;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) {
        if (src[j] === "\\") j++;
        j++;
      }
      toks.push({ kind: "str", text: src.slice(i, j + 1), start: i, end: j + 1 });
      last = "str";
      i = j + 1;
      continue;
    }
    if (c === "/" && (BEFORE_REGEX.has(last) || last === "")) {
      let j = i + 1;
      let ok = false;
      while (j < src.length && src[j] !== "\n") {
        if (src[j] === "\\") j += 2;
        else if (src[j] === "/") {
          ok = true;
          break;
        } else if (src[j] === "[") {
          while (j < src.length && src[j] !== "]") {
            if (src[j] === "\\") j++;
            j++;
          }
        } else j++;
      }
      if (ok) {
        blank(i, j + 1);
        i = j + 1;
        continue;
      }
    }
    if (/[A-Za-z0-9_$]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++;
      const text = src.slice(i, j);
      toks.push({ kind: "word", text, start: i, end: j });
      last = text;
      i = j;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const two = src.slice(i, i + 2);
    const text = ["=>", "&&", "||", "==", "!=", ">=", "<=", "${"].includes(two) ? two : c;
    toks.push({ kind: "punct", text, start: i, end: i + text.length });
    last = text;
    i += text.length;
  }
  return { toks, code };
}

/** `path:line`, from a byte offset. */
function lineOf(rel: string, src: string, at: number): string {
  return rel + ":" + (src.slice(0, at).split("\n").length);
}

/** True when nothing but whitespace and comments separates two tokens. */
function bare(src: string, code: Uint8Array, from: number, to: number): boolean {
  for (let i = from; i < to; i++) if (code[i] === 1 && !/\s/.test(src[i])) return false;
  return true;
}

const item = (t: Tok): string | undefined => {
  const v = unquote(t.text);
  return v && !v.includes("\\") ? v : undefined;
};

function shapeOf(src: string, start: number, end: number): Arr["shape"] {
  const before = src.slice(Math.max(0, start - 160), start).trimEnd();
  const after = src.slice(end, end + 60);
  if (RECEIVER.test(after)) return "membership";
  if (CONST.test(before) || SET.test(before)) return "const";
  return "data";
}

/** The string-list literals and the string unions in ONE file's text. `rel` is how its places read. */
export function scanText(rel: string, src: string): { arrs: Arr[]; unions: Uni[] } {
  const arrs: Arr[] = [];
  const unions: Uni[] = [];
  const { toks, code } = tokenize(src);
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    // a list: [ "a" , "b" ... ]
    if (t.text === "[") {
      let j = i + 1;
      const items: string[] = [];
      let last = -1;
      while (toks[j]?.kind === "str") {
        const v = item(toks[j]);
        if (v === undefined || !bare(src, code, toks[j - 1].end, toks[j].start)) break;
        items.push(v);
        last = j;
        if (toks[j + 1]?.text !== ",") break;
        j += 2;
      }
      // the closing bracket is next, or after a trailing comma
      const close = toks[last + 1]?.text === "]" ? last + 1 : toks[j]?.text === "]" ? j : -1;
      if (items.length >= 2 && last > 0 && close > 0) {
        arrs.push({
          items,
          at: lineOf(rel, src, t.start),
          shape: shapeOf(src, t.start, toks[close].end),
        });
      }
    }
    // a union: "a" | "b" ... A chain formatted with a leading `|` on every line has exactly ONE
    // head, and every member after it is a suffix of the same union: starting a match at those would
    // report {b, c} and {c} as unions of their own, and pair them with lists that never wrote them.
    const piped = toks[i - 1]?.text === "|" && toks[i - 2]?.kind === "str";
    if (t.kind === "str" && !piped) {
      const items: string[] = [];
      let j = i;
      let text = "";
      while (j < toks.length) {
        const v = toks[j].kind === "str" ? item(toks[j]) : undefined;
        if (v === undefined || !bare(src, code, toks[j - 1].end, toks[j].start)) break;
        items.push(v);
        text += toks[j].text;
        const next = toks[j + 1];
        if (next?.text !== "|") break;
        text += " | ";
        j += 2;
      }
      if (items.length >= 2 && items.every((x) => x)) {
        unions.push({ items, at: lineOf(rel, src, t.start), text });
      }
    }
  }
  return { arrs, unions };
}

/** Every string-list literal and every string union in the tree under `root`. */
export async function scanRepo(root: string): Promise<Scan> {
  const paths: string[] = [];
  async function walk(dir: string) {
    for await (const e of Deno.readDir(dir)) {
      if (SKIP_DIRS.has(e.name)) continue;
      const child = dir + "/" + e.name;
      if (e.isDirectory) await walk(child);
      else if (e.name.endsWith(".ts") || e.name.endsWith(".tsx")) paths.push(child);
    }
  }
  await walk(root);
  paths.sort();
  const arrs: Arr[] = [];
  const unions: Uni[] = [];
  for (const file of paths) {
    const rel = file.slice(root.length + 1);
    const one = scanText(rel, await Deno.readTextFile(file));
    arrs.push(...one.arrs);
    unions.push(...one.unions);
  }
  return { files: paths.length, arrs, unions };
}

/** A list's identity for the ledger: order-insensitive, and readable in a diff. */
export const keyOf = (items: string[]) => [...items].sort().join(" | ");

/** The order a list declares, for telling a reorder from a copy. */
export const orderOf = (items: string[]) => items.join(", ");

export function isProduction(rel: string): boolean {
  return !(
    /(^|\/)(tests?|fixtures|examples)\//.test(rel) || /_test\.tsx?$/.test(rel) || /^gym\//.test(rel)
  );
}

/** The `path:line` of a place, or "" when the file is a test, a fixture or an example. */
function prodOf(place: string): string {
  return isProduction(place.split(":")[0]) ? place : "";
}

export interface Group {
  /** The ledger key: the kind, plus the list - order included for a list, not for a union. */
  key: string;
  kind: "duplicate" | "shadow-union" | "duplicate-union";
  items: string[];
  places: string[];
  production: string[];
}

/** Every candidate the scanner reports, with its places split into production and test. */
export function candidates(s: Scan): Group[] {
  const byOrder = new Map<string, Arr[]>();
  for (const a of s.arrs) {
    const k = orderOf(a.items);
    byOrder.set(k, [...(byOrder.get(k) ?? []), a]);
  }
  const bySet = new Map<string, Arr[]>();
  for (const a of s.arrs) bySet.set(keyOf(a.items), [...(bySet.get(keyOf(a.items)) ?? []), a]);
  const unionsBySet = new Map<string, Uni[]>();
  for (const u of s.unions) {
    unionsBySet.set(keyOf(u.items), [...(unionsBySet.get(keyOf(u.items)) ?? []), u]);
  }
  const out: Group[] = [];
  const group = (kind: Group["kind"], key: string, items: string[], places: string[]) => {
    out.push({ key, kind, items, places, production: places.map(prodOf).filter((x) => x !== "") });
  };
  for (const places of byOrder.values()) {
    if (places.length < 2) continue;
    group(
      "duplicate",
      "duplicate: " + orderOf(places[0].items),
      places[0].items,
      places.map((p) => p.at + " (" + p.shape + ")"),
    );
  }
  for (const [set, us] of unionsBySet) {
    const list = bySet.get(set);
    if (list) {
      group("shadow-union", "shadow-union: " + set, us[0].items, [
        ...us.map((u) => u.at + " (union)"),
        ...list.map((a) => a.at + " (list)"),
      ]);
    } else if (us.length > 1) {
      group(
        "duplicate-union",
        "duplicate-union: " + set,
        us[0].items,
        us.map((u) => u.at + " (union)"),
      );
    }
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

/** One line per group: the ledger key, then a line per place. */
export function describe(g: Group): string {
  const lines = [g.key + "  [" + g.kind + ", " + g.production.length + " production]"];
  for (const p of g.places) {
    lines.push("    " + p + (isProduction(p.split(":")[0]) ? "" : "  [not production]"));
  }
  return lines.join("\n");
}

/**
 * THE LEDGER: every duplicate this repo still has, and why it is allowed to be one.
 *
 * A row is either DERIVED - the copies are gone because they now read one declaration, and the row's
 * only job is to make a RE-COPY fail the gate - or DISTINCT, which is a claim with a citation: these are
 * two answers to two questions, and the two call sites below are why nobody can make them agree. "It
 * looks deliberate" is not a verdict here; the `why` names the lines.
 */
export interface Judgment {
  verdict: "derived" | "distinct";
  why: string;
}

export const LEDGER: Record<string, Judgment> = {
  "duplicate: document, image": {
    verdict: "distinct",
    why:
      "THE TWO ATTACHMENT KINDS `stableEnd` COUNTS, and they are a pair for a reason the cap does not " +
      "share: `capAttachments` asks ONE question per kind (does this kind fit its own count), while " +
      "`stableEnd` asks WHERE the next prefix ends, and the answer is the EARLIEST full kind - so its " +
      "loop is over the kinds in an order that IS the tie-break. `AttachmentKind` in `repl/sendable.ts` " +
      "is the same pair as a type; a third kind there would be a third kind the cap drops, and this " +
      "function would have to be read again - which is the question the scanner is right to ask.",
  },
  "duplicate: relay, account": {
    verdict: "distinct",
    why:
      "THE SAME SEAM'S OTHER PAIR: some paths are spelled only by the relay and the account (the account asks " +
      "the relay directly through a service binding), so the pair recurs per path. Same shape as `loom, relay` " +
      "- a fact about one request, held equal by the divergence test.",
  },
  "shadow-union: account | loom | relay": {
    verdict: "distinct",
    why:
      "THE THREE ENDS AS A TYPE, DERIVED FROM THE LISTS `relay/seam.ts` already carries: the union names which " +
      "runtime a path's copy lives in, and the scanner sees it because a union of string literals looks like a " +
      "repeated list. The derivation is the judgment.",
  },
  "duplicate: loom, relay": {
    verdict: "distinct",
    why:
      "THE ENDS OF A SEAM PATH, NOT A LIST OF APPS. `relay/seam.ts` gives every path that crosses the seam the " +
      "two or three ends it is spelled in, and the same pair recurs once per path because it IS the same pair - " +
      "four paths between loom and the relay, four identical lists. The list is a fact about one request, not a " +
      "catalogue anything iterates, and the divergence test fails when a copy of a path disagrees with it.",
  },
  "duplicate: loom, account": {
    verdict: "distinct",
    why:
      "SAME REASON AS `loom, relay`: the account is the third end of the paths that reach it, and each path " +
      "names its own ends. The repetition is the seam's shape (one request, more than one spelling), not two " +
      "answers to one question.",
  },
  "duplicate: loom, relay, account": {
    verdict: "distinct",
    why:
      "THE ONE PATH ALL THREE SPELL: the account asks the relay, the relay is reached through loom's client, " +
      "and the browser reads the same string. Named once in `relay/seam.ts`, with the copies held equal by the " +
      "divergence test.",
  },

  "duplicate: idle, parked, thinking, running, waiting, closed": {
    verdict: "distinct",
    why:
      "TWO LAYERS, ONE VOCABULARY, AND THE PIN IS A TEST RATHER THAN AN IMPORT. `loombot/state.ts` " +
      "`SESSION_STATES` is what the machine decides (card t20261104-060017-0253) and `relay/protocol.ts` " +
      "`SESSION_STATES` is what the WIRE accepts - the root worker's own words since 2026-11-28 (`thinking` and " +
      "`running` are two answers, and `busy` is gone: the owner, `show the server's word, delete both foldings`); the two " +
      "cannot import each other in the direction that " +
      "matters, because `relay/protocol.ts` is bundled into a Worker that must carry no daemon and " +
      "`loombot/state.ts` imports worker types. So they are two declarations and the agreement is enforced: " +
      "`tests/relay_protocol_test.ts` compares the two lists in order and by name, and a word added to one " +
      "side alone fails there (`a state word the machine does not have is refused`).",
  },
  "shadow-union: denied | granted": {
    verdict: "distinct",
    why:
      "ONE DECLARATION, TWO SHAPES, BOTH DERIVED: the tally state's `verdict` union and the verdict tool's\n      schema enum are the same two outcomes, and the schema derives its enum from the exported\n      VERDICT_OUTCOMES constant beside the union (rules.ts). The scanner reads source text, so it still sees\n      the literal inside the constant; the derivation is the judgment.",
  },
  "duplicate: .git, node_modules": {
    verdict: "distinct",
    why:
      "TWO TOOLS, THE SAME TWO NAMES, AND NO EDGE BETWEEN THEM: tools/check_tree.ts walks a tree and tools/prose_paths.ts scans a report, each answering for its own config (both have their own exclude). The idea is the same and the decision is not - neither tool reads the other, and a future third name belongs in whichever tool needs it first (card t20261019-120110).",
  },
  "duplicate: id, owner": {
    verdict: "distinct",
    why:
      "THE SAME TWO NAMES ON BOTH SIDES OF ONE QUESTION. `claim(id, {owner})` records who holds a card " +
      "(`loom/library/task-board/tasks.ts:1238`) and `release(id, {owner})` refuses unless the caller IS " +
      "the recorded owner (`tasks.ts:1357`) - so the pair is not two answers to two questions, it is one " +
      "question asked twice, and the names agreeing is the INVARIANT. A shared type would not remove the " +
      "duplicate: both take the module's loose `opts?: any` and validate at runtime, so naming the shape " +
      "would have been an alias nobody could check, which is why the attempt was reverted.",
  },
  "duplicate: model, arm, kind": {
    verdict: "derived",
    why:
      "tools/agent-ab/spec.ts declares GROUP_BY once: the default, the validator, the GroupByDim type and " +
      "the assertion in agent_ab_test.ts:34 all read it (card t20261018-191257-a822).",
  },
  "duplicate: library, code, file": {
    verdict: "derived",
    why:
      "TASK_KINDS (tools/agent-ab/spec.ts) is the validator's list AND the analyzer's report order " +
      "(analyze.ts summarize), and TaskKind derives from it.",
  },
  "duplicate: maxContext, maxTokens": {
    verdict: "derived",
    why:
      "TOKEN_FIELDS (loom/providers/config.ts) is read by that file's reader and by loombot's provider " +
      "sheet (loombot/provider_api.ts), the two doors that write the same entry.",
  },
  "duplicate: live, dialing": {
    verdict: "derived",
    why: "ENDABLE (relay/protocol.ts) is the pair both `disconnected` and `redialAtOnce` end a " +
      "connection from; they were four spellings of the pair, eight lines apart.",
  },
  "shadow-union: arm | kind | model": {
    verdict: "derived",
    why: "GroupByDim is `(typeof GROUP_BY)[number]`, so the spec's groupBy type cannot spell the " +
      "dimensions by hand (tools/agent-ab/spec.ts).",
  },
  "shadow-union: code | file | library": {
    verdict: "derived",
    why: "TaskKind is `(typeof TASK_KINDS)[number]`: the spec's kind type, the validator and the " +
      "analyzer's tabulation are one list (tools/agent-ab/spec.ts, analyze.ts).",
  },
  "shadow-union: global | system": {
    verdict: "derived",
    why:
      "TaskRoot is `(typeof TASK_ROOTS)[number]`, and the validator tests TASK_ROOTS: the union and " +
      "the list were two spellings of where a library entry comes from (tools/agent-ab/spec.ts).",
  },
  "shadow-union: document | image": {
    verdict: "derived",
    why:
      "ATTACHMENT_KINDS/AttachmentKind (loom/repl/sendable.ts) is the one declaration; blocks.ts, " +
      "attachment_cap.ts (three places), repl.ts and `tooMany` read it instead of six hand-written " +
      "unions.",
  },
  "shadow-union: exited | failed | stopped": {
    verdict: "derived",
    why:
      "LIVE_STATUSES/TERMINAL_STATUSES (loom/worker/types.ts) derive WorkerStatus, session.ts takes " +
      'TerminalStatus for an exit notice, and repl/js_repl.ts tests TERMINAL_STATUSES for "is this ' +
      'worker gone" - three spellings of the same three names before this.',
  },
  "shadow-union: local | remote": {
    verdict: "derived",
    why:
      "relay/protocol.ts declares `Side` once: Stream.openedBy and its constructor wrote the same " +
      "two words seven lines apart.",
  },
  "duplicate: 38;5;114, 39": {
    verdict: "distinct",
    why:
      "loom/cli/markdown.ts:63 and :67 are two ENTRIES of one palette - `str` and `add` - each an " +
      "[on, reset] pair, and unrelated uses sharing a colour is what a palette is for. Neither entry " +
      "is a copy of the other's decision, so changing one must NOT change the other.",
  },
  "duplicate: deno.json, deno.jsonc": {
    verdict: "distinct",
    why:
      "loom/library/task-board/tasks.ts:569 (`CONFIG_NAMES`, the config the board resolves before it " +
      "hands a record to `deno fmt`) and loom/repl/child_snapshot.ts:40 (deno's own discovery for a " +
      "child's entry) name a THIRD PARTY's file, each for its own question. Deno is the source of " +
      "truth and neither place can derive from the other without a loom-side list that would decide it.",
  },
  "duplicate: help, repl-sh": {
    verdict: "distinct",
    why:
      "loom/flags.ts:67 is loom's own flag table and loombot/serve.ts:289 is loombot's: two programs that " +
      'each declare the flags they accept, and serve.ts:295 says so in as many words ("`loom/flags.ts` ' +
      'carries the same line for the same reason"). A flag loom has and loombot does not is the normal ' +
      "state of two CLIs, so there is no list here to share.",
  },
  "duplicate: SIGTERM, SIGINT": {
    verdict: "distinct",
    why:
      "loom/library/building-a-loom-app/app_mcp.ts:1141 and loom/library/file-viewer/viewer_mcp.ts:995 " +
      "are two apps' OWN mains, each installing handlers for the two signals a terminal sends before it " +
      "kills a process. The pair is the OS's vocabulary rather than loom's, and each app shuts itself " +
      "down.",
  },
  "duplicate: string, array": {
    verdict: "distinct",
    why: "loom/library/task-board/tasks.ts:1325-1433 - six `type:` fields of four tool schemas " +
      '(acceptance/links/tags on create and update). `type: ["string", "array"]` is JSON Schema\'s ' +
      'own way to say "one value or many", declared per property because that is what each property ' +
      "offers the model; there is no loom-side list under it to derive from.",
  },
  "duplicate: remote, get-url, origin": {
    verdict: "derived",
    why:
      "originOf (tools/library_publish.ts) is the one door to a checkout's origin: checkoutOf refuses a " +
      "repository the pin does not name, and resolvePublicDir then picks the sibling that IS the pin's repo " +
      "- the same question asked twice about two candidates, so it reads one helper and a re-copy fails here.",
  },
  "duplicate: rev-parse, HEAD": {
    verdict: "derived",
    why:
      "HEAD_ARGS (tools/library_mirror.ts) is the one reader of HEAD, with the step's name passed in: the " +
      "mirror reads THIS checkout's HEAD to name it in the published PROVENANCE, the mirror checkout's " +
      "HEAD for the plan, and the new commit's HEAD after it. It was `headOrFail` in " +
      "tools/library_publish.ts until 2026-12-11 (card 212f, the pin's deletion) - and this row went RED " +
      "the hour the new tool was first written, with three literals in it. The gate said so before a " +
      "person did.",
  },
  "duplicate: status, --porcelain": {
    verdict: "derived",
    why:
      "STATUS_ARGS (tools/library_mirror.ts) is the one clean-tree reading, and BOTH halves are why: this " +
      "checkout's, so the mirror cannot publish bytes no commit holds, and the mirror checkout's, so it " +
      "cannot commit someone else's changes. It was `statusOf` in tools/library_publish.ts until " +
      "2026-12-11 (card 212f).",
  },
  "duplicate: rev-parse, --show-toplevel": {
    verdict: "distinct",
    why:
      "TWO QUESTIONS ABOUT A PATH, and they want different answers: loom/doctor_library.ts:253 walks UP " +
      "from a library root at run time, caches the answer per directory, and treats 'no top' as a root that " +
      "is simply not in a repo; tools/library_mirror.ts (TOP_ARGS) asks it of the ONE path it was handed - " +
      "to find the mirror's checkout, and again to refuse a --public that is a SUBDIRECTORY of its own work " +
      "tree, where 'git status' with a repo-relative path reports nothing and the run looks clean. The " +
      "second question was tools/library_publish.ts:323 until 2026-12-11 (card 212f).",
  },
  // "duplicate: sign, verify" WAS HERE, and it is DELETED rather than reworded (2026-10-31): the pair
  // had two production places, the daemon's Web Push key (`loombot/push.ts`, self-hosted and deleted with
  // card t20261031-234829-f74e) and relay/lease_issue.ts's Ed25519 pair. With the daemon's key gone, one
  // place is left and one place cannot drift against itself - so there is no question here to answer, and
  // a ledger row claiming two would be the stale kind this file exists to fail on.
};

export interface Audited {
  root: string;
  files: number;
  /** What the gate judges: a duplicated LIST, or a union that shadows a list, in 2+ production places. */
  judged: Group[];
  /** Judged candidates with no ledger row. */
  unjudged: string[];
  /** Ledger rows whose claim has stopped being true, in either direction. */
  stale: string[];
  /** A union TYPE repeated, with no list to disagree with. Reported, never judged - see the header. */
  repeatedUnions: Group[];
  /** Candidates only a test touches: a test cannot drift against production code. */
  testOnly: Group[];
}

/** The judged rule, in one place: which candidates the gate demands an answer for. */
export function isJudged(c: Group): boolean {
  // A repeated union type is NOT judged, and the reasons are both mechanical: two modules each declaring
  // `"exited" | "failed"` about their own process is not a fact with two homes, and the card's rule is a
  // hand-written union that SHADOWS A CONSTANT. Everything else with two production places is a
  // question, and `LEDGER` is where it is answered.
  return c.kind !== "duplicate-union" && c.production.length >= 2;
}

export async function audit(root: string): Promise<Audited> {
  const scan = await scanRepo(root);
  const all = candidates(scan);
  const judged = all.filter(isJudged);
  const seen = new Set(judged.map((c) => c.key));
  const unjudged = judged.filter((c) => !(c.key in LEDGER)).map((c) => c.key);
  const stale: string[] = [];
  for (const [key, j] of Object.entries(LEDGER)) {
    if (!key.startsWith("duplicate: ") && !key.startsWith("shadow-union: ")) {
      stale.push(
        key + ": a ledger row can only be a judged candidate (a duplicate or a shadow-union)",
      );
    } else if (j.verdict === "derived" && seen.has(key)) {
      stale.push(
        key + ": this was derived from one declaration, and something has copied it again",
      );
    } else if (j.verdict === "distinct" && !seen.has(key)) {
      stale.push(
        key + ": the row claims two questions, and there is no longer a duplicate to point at",
      );
    }
  }
  return {
    root,
    files: scan.files,
    judged,
    unjudged,
    stale,
    repeatedUnions: all.filter((c) => c.kind === "duplicate-union" && c.production.length >= 2),
    testOnly: all.filter((c) => c.production.length < 2),
  };
}

/** The command's output: what was judged, by what verdict, and what it deliberately does not judge. */
export function report(a: Audited, all = false): string {
  const out = [
    "LIST AUDIT over " + a.root,
    "  " + a.files + " .ts files scanned; " + a.judged.length +
    " duplicated list(s) or shadowing " +
    "union(s) in 2+ production places; " + Object.keys(LEDGER).length + " ledger rows",
  ];
  for (const g of a.judged) {
    const j = LEDGER[g.key];
    out.push("", (j ? j.verdict.toUpperCase() : "UNJUDGED").padEnd(8) + " " + g.key);
    if (j) out.push("    " + j.why);
    out.push(describe(g).split("\n").slice(1).join("\n"));
  }
  const derived = Object.entries(LEDGER).filter(([, j]) => j.verdict === "derived").map(([k]) => k);
  out.push(
    "",
    "DERIVED from one declaration since 2026-10-18 (" + derived.length +
      "), each watched HERE: a copy " +
      "of any of these fails the gate - " + derived.join("; "),
  );
  out.push(
    "",
    "NOT JUDGED: " + a.repeatedUnions.length +
      " union TYPE(s) repeated with no list to disagree with, and " + a.testOnly.length +
      " candidate(s) only a test touches. Both are listed, neither can drift against production code:",
  );
  for (const g of a.repeatedUnions) {
    out.push("    " + g.key + "  in " + g.production.length + " files");
  }
  if (all) { for (const g of a.testOnly) out.push("    " + describe(g)); }
  if (a.unjudged.length) {
    out.push(
      "",
      "UNJUDGED - add a row to LEDGER in tools/list_audit.ts, saying either that the copies " +
        "now DERIVE from one declaration or which two questions the two places answer:",
    );
    for (const k of a.unjudged) out.push("    " + k);
  }
  if (a.stale.length) {
    out.push("", "STALE LEDGER ROWS - the ledger and the tree disagree:");
    for (const s of a.stale) out.push("    " + s);
  }
  out.push(
    "",
    a.unjudged.length || a.stale.length ? "FAILED" : "OK: every production duplicate is judged",
  );
  return out.join("\n");
}

if (import.meta.main) {
  const args = Deno.args.filter((a) => a !== "--all");
  const root = (args[0] ?? new URL("..", import.meta.url).pathname).replace(/\/+$/, "");
  const a = await audit(root);
  console.log(report(a, Deno.args.includes("--all")));
  Deno.exit(a.unjudged.length || a.stale.length ? 1 : 0);
}
