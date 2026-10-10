// The escaping class of failed tool calls, by day, per 1,000 tool calls — the counts in
// tracking:writing-a-payload-in-repl-code-is-a-trap.
//
//   deno run -A tools/sessreview/escaping.ts [--json OUT.json] [--list] [--roots A,B] < /dev/null
//
// --roots replaces the machine's sessions roots with any folders holding loom jsonl — e.g. the trial
// traces of an experiment, extracted from its results tarball.
//
// Reads what mine.ts reads (load.ts: every jsonl under every sessions root, deduplicated), READ-ONLY.
// A failure is a tool result, or a `[loom] repl:` message, whose head is an Error; its code is the call's
// own `code`/`cmd` (for a `[loom] repl:` message, the last repl_run in the same file). Classes are decided
// from the CODE, not only from the error text, by `scanCode` below — a small JS tokenizer that finds the
// first place a string or template literal closes and something that cannot follow a string comes next.
import { inventory, loadMessages, sessionRoots } from "./load.ts";

/** The 2026-09-24 mitigations reached main at da586a9 (payload entry covers repl_sh; 23:23 PDT) and
 * 066ee74 (edit splices bytes; 23:18 PDT). UTC, like the message `at` stamps it is compared with. */
export const MITIGATION_AT = Date.parse("2026-09-24T06:23:01Z");

export const NATIVE = /^(repl_list|repl_run|repl_sh|repl_stop|wait)$/;
const KEYWORDS = new Set(
  (
    "return typeof case do else in of instanceof void yield await new throw delete export default " +
    "import from as"
  ).split(" "),
);

export type Scan =
  | { event: "string-closed-early"; quote: string; next: string; line: number }
  | { event: "string-after-word"; word: string; line: number }
  | undefined;

/** Walk `code` as JavaScript far enough to find the FIRST of two impossible shapes on one line:
 * a string/template that closes and is followed by a word, number or another quote (its payload held
 * the delimiter), or a string that opens straight after a plain word (`to": 440` — a corrupted token).
 * Handles comments, `${}` nesting and (heuristically) regex literals. */
export function scanCode(code: string, onString?: (raw: string) => void): Scan {
  const stack: ("brace" | "tpl")[] = [];
  let prev = ""; // last significant token: a word, "v" for a value, or a punctuator
  let line = 1;
  let i = 0;
  const n = code.length;
  const isWord = (c: string) => /[A-Za-z0-9_$]/.test(c);
  const afterClose = (quote: string, j: number): Scan => {
    let k = j;
    while (k < n && (code[k] === " " || code[k] === "\t")) k++;
    const c = code[k] ?? "";
    if (!(isWord(c) || c === "'" || c === '"' || c === "`")) return undefined;
    const word = code.slice(k).match(/^[A-Za-z_$][\w$]*/)?.[0] ?? "";
    if (KEYWORDS.has(word)) return undefined;
    return { event: "string-closed-early", quote, next: code.slice(k, k + 20), line };
  };
  // Scan a template body from i (just after the opening backtick or a closing `}` of `${}`).
  const template = (): Scan | "expr" | "done" => {
    const from = i;
    while (i < n) {
      const c = code[i];
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "\n") line++;
      if (c === "`") {
        onString?.(code.slice(from, i));
        i++;
        prev = "v";
        return afterClose("`", i) ?? "done";
      }
      if (c === "$" && code[i + 1] === "{") {
        onString?.(code.slice(from, i));
        i += 2;
        stack.push("tpl");
        prev = "(";
        return "expr";
      }
      i++;
    }
    return "done";
  };
  while (i < n) {
    const c = code[i];
    if (c === "\n") {
      line++;
      i++;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      i++;
      continue;
    }
    if (c === "/" && code[i + 1] === "/") {
      while (i < n && code[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && code[i + 1] === "*") {
      const e = code.indexOf("*/", i + 2);
      const end = e < 0 ? n : e + 2;
      line += (code.slice(i, end).match(/\n/g) ?? []).length;
      i = end;
      continue;
    }
    if (c === "'" || c === '"') {
      if (prev && prev !== "v" && /^[A-Za-z_$]/.test(prev) && !KEYWORDS.has(prev)) {
        return { event: "string-after-word", word: prev, line };
      }
      i++;
      const from = i;
      while (i < n && code[i] !== c && code[i] !== "\n") i += code[i] === "\\" ? 2 : 1;
      onString?.(code.slice(from, i));
      if (code[i] !== c) {
        prev = "v";
        continue; // unterminated: the engine reports it, the shape is not one of ours
      }
      i++;
      prev = "v";
      const s = afterClose(c, i);
      if (s) return s;
      continue;
    }
    if (c === "`") {
      i++;
      const r = template();
      if (r && r !== "expr" && r !== "done") return r;
      continue;
    }
    if (c === "/") {
      const regexStart = !prev || /^[(,=:[!&|?{};+\-*%<>~^]$/.test(prev) || KEYWORDS.has(prev);
      if (regexStart) {
        i++;
        let cls = false;
        while (i < n && code[i] !== "\n") {
          const d = code[i];
          if (d === "\\") {
            i += 2;
            continue;
          }
          if (d === "[") cls = true;
          else if (d === "]") cls = false;
          else if (d === "/" && !cls) break;
          i++;
        }
        i++;
        while (i < n && /[a-z]/.test(code[i])) i++;
        prev = "v";
        continue;
      }
      prev = "/";
      i++;
      continue;
    }
    if (c === "{") {
      stack.push("brace");
      prev = "{";
      i++;
      continue;
    }
    if (c === "}") {
      const top = stack.pop();
      i++;
      if (top === "tpl") {
        const r = template();
        if (r && r !== "expr" && r !== "done") return r;
        continue;
      }
      prev = "}";
      continue;
    }
    if (isWord(c)) {
      const w = code.slice(i).match(/^[\w$]+/)![0];
      i += w.length;
      prev = /^\d/.test(w) ? "v" : w;
      continue;
    }
    prev = c === ")" || c === "]" ? "v" : c;
    i++;
  }
  return undefined;
}

export interface Failure {
  at: number;
  file: string;
  tool: string;
  head: string;
  code: string;
}

/** Classify one failure. `assignedBefore` holds every name an earlier call in the same file assigned,
 * which is what separates a LOST INTERPOLATION (`${dir}` meant as text) from a variable that simply
 * did not survive between calls (`${W}` meant as W). */
export function classify(f: Failure, assignedBefore: Set<string>): string {
  const ref = f.head.match(/ReferenceError: ([\w$]+) is not defined/);
  if (ref) {
    const x = ref[1];
    if (NATIVE.test(x)) return "native-tool-in-repl";
    const at = new RegExp("\\$\\{" + x.replace(/\$/g, "\\$") + "\\b").exec(f.code);
    if (!at) return "not-escaping";
    // Meant as TEXT when nothing ever assigned it, or when it sits in a shell's single quotes, or is
    // written in shell-only syntax (${X[0]}, ${X:-d}, ${X#p}, ${X%p}).
    const lineHead = f.code.slice(f.code.lastIndexOf("\n", at.index) + 1, at.index);
    const quoted = (lineHead.match(/'/g) ?? []).length % 2 === 1;
    const shellOnly = /^[\w$]+(\[|:-|:=|#|%)/.test(f.code.slice(at.index + 2));
    const assigned = assignedBefore.has(x) || assigns(f.code).has(x);
    return !assigned || quoted || shellOnly ? "lost-interpolation" : "not-escaping";
  }
  if (!/SyntaxError/.test(f.head) || /does not provide an export|JSON/.test(f.head)) {
    return "not-escaping";
  }
  if (/Missing } in template|Unterminated template/.test(f.head)) return "template-interpolation";
  const s = scanCode(f.code);
  if (s?.event === "string-closed-early") {
    return s.quote === "`" ? "backtick-in-template" : "quote-in-string";
  }
  if (s?.event === "string-after-word") return "corrupted-token";
  // The scanner found no impossible shape, but the code was visibly fighting the escaping — an escaped
  // backtick or ${, a String.raw, a backtick spelled as a char code. Counted apart, as the upper bound.
  if (/\\`|\\\$\{|String\.raw`|fromCharCode\(96\)|\\x60/.test(f.code)) return "escape-suspect";
  return "other-syntax";
}

/** Names a piece of code assigns: `x =`, `const/let/var x`, destructured `const [a, b] =`. */
export function assigns(code: string): Set<string> {
  const out = new Set<string>();
  for (const m of code.matchAll(/(?:^|[;\s{(])([A-Za-z_$][\w$]*)\s*=(?!=)/g)) out.add(m[1]);
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([\[{][^=]*|[A-Za-z_$][\w$]*)/g)) {
    for (const w of m[1].matchAll(/[A-Za-z_$][\w$]*/g)) out.add(w[0]);
  }
  return out;
}

/** A SILENT member of the class: repl_run code handing a shell `\|` through a JS string, where it becomes
 * `|` (Phase 1 of tracking:library-grep-measurement). Nothing fails; the pattern just matches something else. */
export function mangledPipe(code: string): boolean {
  if (!/\bsh\(/.test(code)) return false;
  let hit = false;
  scanCode(code, (raw) => {
    if (/\b(grep|sed)\b/.test(raw) && /(?<!\\)\\\|/.test(raw)) hit = true;
  });
  return hit;
}

/** The escaping class proper: a payload's delimiter or `${` read by the enclosing JavaScript. */
export const ESCAPING = [
  "backtick-in-template",
  "template-interpolation",
  "lost-interpolation",
  "quote-in-string",
  "mangled-pipe (silent)",
];
/** The rest of the doc's own family ("The same family, all measured the same day"). */
export const FAMILY = ["corrupted-token", "native-tool-in-repl"];

export const CLASSES = [
  "backtick-in-template",
  "template-interpolation",
  "lost-interpolation",
  "quote-in-string",
  "corrupted-token",
  "native-tool-in-repl",
  "mangled-pipe (silent)",
  "escape-suspect",
  "other-syntax",
];

const day = (at: number) => new Date(at).toISOString().slice(0, 10);
const runAt = (p: string) => {
  const m = p.match(/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/);
  return m ? Date.parse(m[1] + "-" + m[2] + "-" + m[3] + "T" + m[4] + ":" + m[5] + ":00Z") : 0;
};

export async function escaping(roots?: string[]) {
  const msgs = await loadMessages(await inventory(roots ?? await sessionRoots()));
  const errHead = /^(?:Uncaught )?[A-Za-z]*(?:Error|Capable|Denied|NotFound)\b[^\n]*/m;
  const callCode = new Map<string, { code: string; tool: string }>();
  const lastRun = new Map<string, string>();
  const assigned = new Map<string, Set<string>>();
  const calls: { at: number; tool: string }[] = [];
  const seen = new Set<string>();
  const hits: (Failure & { cls: string })[] = [];
  for (const m of msgs) {
    const at = m.at ?? runAt(m.file);
    const names = assigned.get(m.file) ?? new Set<string>();
    assigned.set(m.file, names);
    for (const c of m.calls) {
      let code = "";
      try {
        const a = JSON.parse(c.function?.arguments ?? "{}");
        code = String(a.code ?? a.cmd ?? "");
      } catch { /* unparsable arguments */ }
      const tool = c.function?.name ?? "?";
      callCode.set(m.file + "#" + c.id, { code, tool });
      calls.push({ at, tool });
      if (tool === "repl_run") {
        lastRun.set(m.file, code);
        if (mangledPipe(code)) {
          hits.push({
            at,
            file: m.file,
            tool,
            head: "(no error)",
            code,
            cls: "mangled-pipe (silent)",
          });
        }
      }
    }
    let text = "", code = "", tool = "";
    if (m.role === "tool") {
      const c = callCode.get(m.file + "#" + m.id);
      text = m.text;
      code = c?.code ?? "";
      tool = c?.tool ?? m.name ?? "?";
    } else if (m.role === "user" && /^\[loom\] repl:/.test(m.text)) {
      text = m.text.split("\n").slice(1).join("\n");
      code = lastRun.get(m.file) ?? "";
      tool = "repl_run";
    }
    // The error must be the result's FIRST line: a result that merely PRINTS an error (a log, a grep of
    // traces) is not a failed call.
    const first = text.split("\n").find((l) => l.trim()) ?? "";
    const head = first.match(errHead)?.[0];
    if (head) {
      const key = head + "\u0000" + code;
      if (!seen.has(key)) {
        seen.add(key);
        const f = { at, file: m.file, tool, head, code };
        const cls = classify(f, names);
        if (cls !== "not-escaping") hits.push({ ...f, cls });
      }
    }
    for (const c of m.calls) {
      const e = callCode.get(m.file + "#" + c.id);
      if (e) { for (const x of assigns(e.code)) names.add(x); }
    }
  }
  const dedupHits = hits.filter((h, i) =>
    h.cls !== "mangled-pipe (silent)" ||
    hits.findIndex((o) => o.cls === h.cls && o.code === h.code) === i
  );
  const byDay: Record<string, Record<string, number>> = {};
  for (const c of calls) {
    const d = c.at ? day(c.at) : "unknown";
    (byDay[d] ??= { calls: 0 }).calls++;
  }
  for (const h of dedupHits) {
    const d = h.at ? day(h.at) : "unknown";
    const r = byDay[d] ??= { calls: 0 };
    r[h.cls] = (r[h.cls] ?? 0) + 1;
  }
  const period = (pred: (at: number) => boolean) => {
    const r: Record<string, number> = { calls: calls.filter((c) => c.at && pred(c.at)).length };
    for (const h of dedupHits) if (h.at && pred(h.at)) r[h.cls] = (r[h.cls] ?? 0) + 1;
    return r;
  };
  return {
    toolCalls: calls.length,
    byDay,
    before: period((at) => at < MITIGATION_AT),
    after: period((at) => at >= MITIGATION_AT),
    hits: dedupHits.map((h) => ({
      day: h.at ? day(h.at) : "unknown",
      cls: h.cls,
      head: h.head.slice(0, 100),
      file: h.file,
      code: h.code.slice(0, 400),
    })),
  };
}

const per1k = (n: number, calls: number) => calls ? (1000 * n / calls).toFixed(1) : "-";

/** The table the tracking doc carries: one row per day, then BEFORE / AFTER. */
export function table(r: Awaited<ReturnType<typeof escaping>>): string {
  const short = ["bt", "tpl", "interp", "quote", "token", "native", "pipe", "suspct", "other"];
  const sum = (v: Record<string, number>, ks: string[]) => ks.reduce((s, k) => s + (v[k] ?? 0), 0);
  const head = ["day       ", " calls", ...short.map((s) => s.padStart(6)), " esc/1k", " fam/1k"]
    .join(" ");
  const row = (label: string, v: Record<string, number>) =>
    [
      label.padEnd(10),
      String(v.calls ?? 0).padStart(6),
      ...CLASSES.map((k) => String(v[k] ?? 0).padStart(6)),
      per1k(sum(v, ESCAPING), v.calls ?? 0).padStart(7),
      per1k(sum(v, [...ESCAPING, ...FAMILY]), v.calls ?? 0).padStart(7),
    ].join(" ");
  const days = Object.keys(r.byDay).sort();
  return [
    head,
    ...days.map((d) => row(d, r.byDay[d])),
    row("BEFORE", r.before),
    row("AFTER", r.after),
  ].join("\n");
}

if (import.meta.main) {
  const j = Deno.args.indexOf("--roots");
  const r = await escaping(j >= 0 ? Deno.args[j + 1].split(",") : undefined);
  const i = Deno.args.indexOf("--json");
  if (i >= 0) await Deno.writeTextFile(Deno.args[i + 1], JSON.stringify(r, null, 1));
  console.log(table(r));
  if (Deno.args.includes("--list")) {
    for (const h of r.hits) console.log(h.day, h.cls.padEnd(22), h.head, "\n   ", h.file);
  }
}
