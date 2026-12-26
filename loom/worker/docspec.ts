// Tool specs for a MOUNTED module, derived from its source via `deno doc --json`.
//
// Only for `loadTools(name, path)` — a file the AGENT wrote in its workdir. loom's own tools and
// in-code helpers declare Zod schemas instead (`worker/agent.ts`, `repl/js_repl.ts`), which is the
// better trade wherever loom owns the source: the schema is a value, it validates, and no subprocess is
// involved. It is the wrong trade here, because it would mean a skill's own tools could not be documented
// without the agent importing a dependency into a throwaway helper file. JSDoc costs it nothing.
//
// This runs in the HARNESS, never in the repl, and that is the whole point. `deno doc` is a
// subprocess, and the one binary a repl must never be allowed to spawn is `deno` itself — a scoped
// `--allow-run=deno` reads like a narrow exception and is actually total escape, since `deno run -A`
// lets the child pick its own permissions. The harness already runs with `-A`, so it can do this work
// and hand back data; the repl gets the answer over the bridge and needs no `run` grant at all. Same
// split as `read()`, where the file is proved on one side of the boundary and only its path crosses it.
//
// What it recovers that nothing else can: TS types, per-parameter optionality, and the MEMBERS of an
// options object. A function object at runtime carries only `length`, `name` and `prototype` — JSDoc is
// stripped from `toString()`, types are erased, and `length` stops at the first default. So a mounted
// module either declares a `spec` or gets this; there is no third source.
import { resolve, SEPARATOR } from "@std/path";
// WHICH DENO knows `doc`. Inside a compiled artifact `Deno.execPath()` is the artifact, which does not:
// every mount then silently derived NOTHING, which is this module's failure mode anyway (the specs are
// a nicety on top of the source), so the one helper decides and a refusal degrades to no specs.
import { denoCommand } from "../deno_cli.ts";

// deno-lint-ignore no-explicit-any
type Node = Record<string, any>;

/** What one `deno doc` run says of a module: a spec per export, and the module's own doc (its `@module`
 * comment), which is how `help(tools)` says what the module is for. */
export interface ModuleDoc {
  specs: Record<string, DerivedSpec>;
  module?: string;
}

/** Specs by `path:mtime:size`, so an unchanged file is never re-read. Bounded; see `docSpecs`. */
const docCache = new Map<string, ModuleDoc>();

/** The shape `loadTools` already understands, keyed by export name. */
interface DerivedSpec {
  description?: string;
  positional?: string[];
  /** `@returns` — what the value IS, which the agent needs to know before it writes `return`. */
  returns?: string;
  /** `@throws` — the condition, not the type. `edit` throwing unless it matched once is a CONTRACT. */
  throws?: string;
  // deno-lint-ignore no-explicit-any
  inputSchema?: any;
}

/**
 * A JSDoc description as prose: source line-wrapping undone, paragraph breaks kept.
 *
 * Both halves matter. A description wrapped across source lines arrives with newlines that render as
 * broken, unindented lines. But a BLANK line is a real paragraph break — `repl_run`'s async contract is
 * several paragraphs, and a blanket `\s+ -> " "` flattened all of it into one wall of text.
 */
function prose(doc: string): string {
  // Single newlines are KEPT. A JSDoc description cannot distinguish "the author wrapped this" from "the
  // author meant a line break", so the convention is that agent-facing JSDoc is written one line per
  // logical line, however long — `deno fmt` does not reflow comment text. Unwrapping instead collapsed
  // `repl_run`'s finished/promoted bullets into one run-on sentence, which is the pair the async
  // contract exists to distinguish.
  return doc.split(/\n[ \t]*\n+/)
    .map((para) => para.split("\n").map((l) => l.trim()).filter(Boolean).join("\n"))
    .filter(Boolean)
    .join("\n\n");
}

/**
 * JSON Schema's vocabulary from a TS type NODE, as the fragment to spread into a property.
 *
 * The node, not its printed form: an array arrives as `{kind: "array", value: <element>}` with no
 * top-level `repr` at all, so matching on a `"string[]"` string never fires — it silently produced an
 * untyped property until a test asked what `string[]` mapped to.
 *
 * Anything unrecognised stays UNTYPED rather than being guessed at. A wrong `type` is worse for the
 * agent than none: it will be trusted, and the wrong shape gets passed.
 */
function jsonType(t: Node | undefined): Record<string, unknown> {
  if (!t) return {};
  if (t.kind === "array") {
    const item = jsonType(t.value);
    return { type: "array", ...(item.type ? { items: { type: item.type } } : {}) };
  }
  switch (t.repr) {
    case "string":
    case "number":
    case "boolean":
      return { type: t.repr };
    default:
      return {};
  }
}

/**
 * A parameter is either positional or the OPTIONS BAG — the last one whose type is an object literal.
 *
 * Deno wraps a defaulted parameter in `{kind: "assign", left: …}`, so the real node is one level down.
 */
function unwrap(p: Node): Node {
  // A defaulted parameter hides under `left`; a REST parameter hides under `arg`, which cost `img` its
  // name — it derived as `...` with the `paths` dropped, because only `left` was unwrapped.
  if (p.kind === "assign" && p.left) return p.left;
  if (p.kind === "rest" && p.arg) return p.arg;
  return p;
}

function typeLiteral(p: Node): Node[] | undefined {
  const t = unwrap(p).tsType;
  return t?.kind === "typeLiteral" ? t.value?.properties ?? [] : undefined;
}

/**
 * `deno doc --json` for one module, mapped to specs by export name.
 *
 * Resolves nothing and fetches nothing: `--no-remote` plus Deno's own refusal to import remote
 * specifiers without `--allow-import` means a module reaching outside is a FAILURE rather than a
 * network call. Measured: such a module exits 1 with no JSON even under `--no-remote`, which is why
 * every caller needs a fallback rather than treating this as authoritative.
 *
 * Returns no specs (`{ specs: {} }`) on any failure — a missing description is a smaller problem than a mount
 * that throws because a doc tool disagreed with a type checker.
 */
export async function docSpecs(path: string, workdir: string): Promise<ModuleDoc> {
  // Scoped HERE, because the harness has `-A` and would otherwise read anything the agent names. The
  // repl's own grant does not protect this call: the repl is only asking, the harness is reading.
  const abs = resolve(workdir, path);
  let real: string, realWs: string;
  try {
    real = await Deno.realPath(abs);
    realWs = await Deno.realPath(workdir);
  } catch {
    return { specs: {} };
  }
  // Resolved on both sides, so a symlink out of the workdir cannot widen the scope — the hole
  // AGENTS.md §8 documents for the repl's own read checks does not apply to a path checked this way.
  //
  // `SEPARATOR`, not a literal "/": this is the same containment test as `Repl.#image`, and the two
  // were written differently — one portable, one not. Same test, same spelling, or they drift again.
  if (real !== realWs && !real.startsWith(realWs + SEPARATOR)) return { specs: {} };

  // Keyed on mtime+size, which bounds two things at once. `loadTools` cache-busts by design, so an
  // agent re-mounting after every edit is NORMAL and each mount would otherwise spawn `deno doc` again;
  // and a repl denied subprocesses could still make the HARNESS spawn one per call, without limit.
  // Keying on the stat rather than the path means an edited file still gets fresh specs.
  let key: string;
  try {
    const st = await Deno.stat(real);
    key = `${real}:${st.mtime?.getTime() ?? 0}:${st.size}`;
  } catch {
    return { specs: {} };
  }
  const hit = docCache.get(key);
  if (hit) return hit;
  const doc = await parseDoc(real);
  // Bounded, so a long run mounting many files cannot grow this without limit. Oldest out first: a
  // re-mount of the file being worked on is the common case, and it re-inserts.
  if (docCache.size >= 64) docCache.delete(docCache.keys().next().value!);
  docCache.set(key, doc);
  return doc;
}

/** `deno doc` on a path already decided to be readable. */
async function parseDoc(real: string): Promise<ModuleDoc> {
  let out: Deno.CommandOutput;
  try {
    // `denoCommand()` may THROW, and that is caught right here like any other failure to run `deno doc`:
    // a compiled loom with no Deno CLI on PATH cannot document a module, and a mount without types is
    // not a reason to refuse the mount. Nothing here needs the kind of loudness the repl child gets -
    // the repl is how work gets done, a doc string is not.
    out = await new Deno.Command(denoCommand(), {
      args: ["doc", "--json", "--no-remote", "--private", real],
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    }).output();
  } catch {
    return { specs: {} };
  }
  if (!out.success) return { specs: {} };

  return mapDoc(out.stdout);
}

/** The `deno doc` JSON, mapped to specs by export name. */
function mapDoc(stdout: Uint8Array): ModuleDoc {
  let symbols: Node[];
  let module: string | undefined;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(stdout));
    const first = Object.values(parsed.nodes ?? {})[0] as Node | undefined;
    symbols = first?.symbols ?? [];
    module = first?.module_doc?.doc?.trim() || undefined;
  } catch {
    return { specs: {} };
  }

  const specs: Record<string, DerivedSpec> = {};
  for (const sym of symbols) {
    const dec = sym.declarations?.[0];
    const def = dec?.def;
    if (!def?.params) continue; // not a function

    const doc = dec.jsDoc ?? {};
    // `@param x text` reaches us as a tag ONLY when it sits on its own line; on one line with the
    // prose it is swallowed into `doc`. Nothing here depends on the tags being present.
    const perParam = new Map<string, string>();
    let returns: string | undefined, throws: string | undefined;
    for (const tag of doc.tags ?? []) {
      if (tag.kind === "return") returns ??= tag.doc || undefined;
      if (tag.kind === "throws") throws ??= tag.doc || undefined;
      if (tag.kind !== "param" || !tag.name) continue;
      // Keyed by the NORMALISED name, because that is what the property will be called: a reserved-word
      // escape loses its trailing underscore (`new_` -> `new`) and a rest parameter gains `...`.
      //
      // And by the LAST dot segment, which is the canonical JSDoc spelling for a member of an options
      // object — `@param opts.from`. Verified against `deno doc`, which reports the tag name verbatim as
      // `opts.from`; keying only on the whole string meant the standard form silently documented nothing
      // while the non-standard bare `@param from` worked.
      const raw = String(tag.name).replace(/_$/, "");
      perParam.set(raw, prose(tag.doc ?? ""));
      const leaf = raw.slice(raw.lastIndexOf(".") + 1);
      if (leaf !== raw) perParam.set(leaf, prose(tag.doc ?? ""));
    }

    const positional: string[] = [];
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const raw of def.params as Node[]) {
      const p = unwrap(raw);
      const members = typeLiteral(raw);
      if (members) {
        // The options bag: its MEMBERS are parameters, its own name is not.
        for (const m of members) {
          properties[m.name] = {
            ...jsonType(m.tsType),
            ...(perParam.has(m.name) ? { description: perParam.get(m.name) } : {}),
          };
          if (m.optional === false) required.push(m.name);
        }
        continue;
      }
      // A trailing underscore is a RESERVED-WORD escape in the source (`new_`), and the caller passes
      // positionally — so `new` is the honest thing to show. Deriving it verbatim would hand the agent
      // `edit(path, old, new_, …)`, which is worse than the hand-written spec it replaces.
      const bare = typeof p.name === "string" ? p.name.replace(/_$/, "") : p.name;
      const name = raw.kind === "rest" ? `...${bare ?? ""}` : bare;
      if (!name || name === "...") continue;
      positional.push(name);
      properties[name] = {
        // `raw` first, because a REST parameter carries its type on the outer node while `unwrap` returns
        // the inner identifier — so reading only the unwrapped one left `...paths` untyped, which read as
        // "we could not map this type" when the type was right there.
        ...jsonType(raw.tsType ?? p.tsType),
        // Looked up by the BARE name: the property key may be `...paths` while the tag says `paths`.
        ...(perParam.has(bare) ? { description: perParam.get(bare) } : {}),
      };
      // A defaulted parameter is optional even when its own node says otherwise.
      if (p.optional === false && raw.kind !== "assign") required.push(name);
    }

    specs[sym.name] = {
      ...(doc.doc ? { description: prose(String(doc.doc)) } : {}),
      ...(positional.length ? { positional } : {}),
      ...(returns ? { returns } : {}),
      ...(throws ? { throws } : {}),
      inputSchema: { type: "object", required, properties },
    };
  }
  return { specs, ...(module ? { module } : {}) };
}
