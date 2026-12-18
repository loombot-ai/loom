// Session-review loader: every file loom wrote under every sessions root on this machine, and every
// message in them, deduplicated. A library for mine.ts; see README.md in this folder.
import { walk } from "@std/fs";
import { readRunText } from "../../loom/run_gzip.ts";

export const HOME = Deno.env.get("HOME") ?? "";

export type Kind = "jsonl" | "handoff" | "stderr" | "stdout" | "meta" | "run" | "other";
export interface FileRec {
  root: string;
  path: string;
  kind: Kind;
}
export interface Call {
  id?: string;
  function?: { name?: string; arguments?: string };
}
export interface Msg {
  file: string;
  root: string;
  session: string;
  role: string;
  at?: number;
  text: string;
  calls: Call[];
  id?: string;
  name?: string;
  meta?: Record<string, unknown>;
}
export interface Pair extends Msg {
  tool?: string;
  code: string;
}

/** Every workspace's .loom/sessions under `workspace`, plus ~/.loom/sessions. */
export async function sessionRoots(workspace = HOME + "/workspace"): Promise<string[]> {
  const roots: string[] = [];
  const isDir = async (p: string) => {
    try {
      return (await Deno.stat(p)).isDirectory;
    } catch {
      return false;
    }
  };
  for await (const e of Deno.readDir(workspace)) {
    const p = workspace + "/" + e.name + "/.loom/sessions";
    if (e.isDirectory && await isDir(p)) roots.push(p);
  }
  if (await isDir(HOME + "/.loom/sessions")) roots.push(HOME + "/.loom/sessions");
  return roots.sort();
}

function kindOf(base: string): Kind {
  if (base.endsWith(".jsonl") || base.includes(".jsonl.")) return "jsonl";
  if (base === "handoff.log") return "handoff";
  if (base === "stderr" || base === "stdout" || base === "run") return base as Kind;
  if (base === "meta.json") return "meta";
  if (base === "run.json") return "run";
  return "other";
}

export async function inventory(roots: string[]): Promise<FileRec[]> {
  const files: FileRec[] = [];
  for (const root of roots) {
    for await (const e of walk(root, { includeDirs: false, followSymlinks: false })) {
      files.push({ root, path: e.path, kind: kindOf(e.name) });
    }
  }
  return files;
}

function textOf(c: unknown): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c.map((p) => (p && typeof p.text === "string" ? p.text : "")).join("\n");
  }
  return "";
}

/** Messages from every jsonl — conversations, traces, compacted and quarantined archives, backups —
 * deduplicated by (role, at, ids, head of text), since those files repeat each other. First copy wins. */
export async function loadMessages(files: FileRec[]): Promise<Msg[]> {
  const seen = new Set<string>();
  const out: Msg[] = [];
  for (const f of files.filter((f) => f.kind === "jsonl")) {
    let txt: string;
    try {
      txt = await readRunText(f.path); // a `.jsonl.gz` is a run file kept gzipped (loom/run_gzip.ts)
    } catch {
      continue;
    }
    for (const line of txt.split("\n")) {
      if (!line.trim()) continue;
      // deno-lint-ignore no-explicit-any
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (!m || typeof m !== "object" || !m.role) continue;
      const text = textOf(m.content);
      const calls: Call[] = Array.isArray(m.tool_calls) ? m.tool_calls : [];
      const key = [
        m.role,
        m.at ?? "",
        m.tool_call_id ?? "",
        calls.map((c) => c.id).join(","),
        text.slice(0, 300),
      ].join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      const session = f.root + "/" + f.path.slice(f.root.length + 1).split("/")[0];
      out.push({
        file: f.path,
        root: f.root,
        session,
        role: m.role,
        at: m.at,
        text,
        calls,
        id: m.tool_call_id,
        name: m.name,
        meta: m.meta,
      });
    }
  }
  return out;
}

/** Each tool result with the code or command that asked for it (same file, by call id). */
export function pairCalls(msgs: Msg[]): Pair[] {
  const byId = new Map<string, Call>();
  for (const m of msgs) for (const c of m.calls) byId.set(m.file + "#" + c.id, c);
  const pairs: Pair[] = [];
  for (const m of msgs) {
    if (m.role !== "tool") continue;
    const call = byId.get(m.file + "#" + m.id);
    let code = "";
    try {
      const a = JSON.parse(call?.function?.arguments ?? "{}");
      code = String(a.code ?? a.cmd ?? "");
    } catch { /* unparsable arguments */ }
    pairs.push({ ...m, tool: m.name ?? call?.function?.name, code });
  }
  return pairs;
}
