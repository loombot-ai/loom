/**
 * The in-repl verbs, specified ONCE.
 *
 * Both the repl and the harness need these. The repl renders `help(read)` from them at runtime; the
 * harness prints THE SAME RENDERING into the system prompt (`verbs.ts` `verbHelps`), so a fact stated here
 * reaches the agent by both routes and there is no second copy to drift. That is why the prompt carries
 * each verb's whole help rather than a summary of it: the summary was 941 bytes on ONE line of 1,234
 * characters, it said less than the helps do, and every sentence in it paraphrased one of them — a
 * paraphrase can disagree with `help(read)` while neither side looks wrong.
 *
 * Why the prompt carries them at all. A verb the agent knows only by name is a verb it guesses the
 * arguments of. Measured on SWE-bench `sympy-20916`: the prompt said `read` existed and no more, the model
 * called `read(path, {start, end})` — the range is `{from, to}` — and a silent 8.3 KB whole-file read cost
 * it the task. `help(read)` holds the answer and was called ZERO times across 20 trials, because it costs
 * a turn and guessing is free. That measurement was taken as an argument for carrying SIGNATURES ONLY; it
 * is an argument for carrying the help, because the short form is what let the guess through.
 *
 * They live here rather than in `js_repl.ts` because that file is a PROGRAM, not a module to import: it
 * exports nothing on purpose, and although its loop now runs only under `import.meta.main`, importing it
 * still installs the repl's globals (`read`, `workers`, …) on the importer's `globalThis` —
 * in the harness, a surface that is not the harness's. (Until 2026-09-25 it also took `Deno.stdin` at
 * module scope, so an import hung.) A data module has no side effect, and both processes can import it.
 */

import { z } from "zod";
import { splitSchema } from "../toolschema.ts";
import { DEFAULT_MAX_INLINE_BYTES } from "../worker/output.ts";

export interface ToolSpec {
  /** Omitted for a bare global like `read`, so the rendered name has no prefix. */
  server?: string;
  /** How the SERVER this tool belongs to ended (`exited code=0`, `failed code=3`), when its process has.
   * Carried on each of its specs so `help(workers)` can say so from the push alone; absent while it runs. */
  ended?: string;
  name: string;
  description?: string;
  /**
   * Which arguments are passed POSITIONALLY, in order. Absent means all of them are kwargs.
   *
   * The OPTIONS BAG is not one of them, even though it is a parameter of the function: no caller
   * passes a value under its name, and its members are exactly what the braces hold. Listing it
   * (`["id", "opts"]` for `show(id, opts)`) printed the bare token `board.show(id, opts?, { dir? })`,
   * which reads as an argument between the id and the object it names, and a caller who supplied both
   * handed the object to a parameter nothing reads. So the name of the bag
   * appears nowhere here: `show` is `["id"]`, and `create`/`list`, whose only parameter is the bag,
   * declare no `positional` at all. The derived specs agree — `docspec.ts` puts the bag members in
   * `properties` and never the bag name in `positional`.
   *
   * JSON Schema has no concept of argument position, and every in-code helper here is positional —
   * `read(path, {from, to})`, not `read({path, from, to})`. Rendering an MCP-shaped `read({ path })`
   * would be a signature the agent cannot call, which is worse than no signature at all: it fails as a
   * TypeError one turn later. A name prefixed `...` is variadic and renders as-is.
   *
   * Names, not a signature STRING, so the parameter list has one source of truth — an override string
   * and a schema drift apart, which is the failure this file keeps paying for elsewhere.
   */
  positional?: string[];
  /** `@returns` from the source — what the value IS, which the agent needs before writing `return`. */
  returns?: string;
  /** `@throws` from the source — the CONDITION. `edit` aborting unless it matched once is a contract. */
  throws?: string;
  /**
   * Awaitable, so the signature renders with `await` on the front.
   *
   * The ONE fact about these verbs that nothing else on the surface carried, and it decides whether their
   * safety features work at all. `edit` throws unless its anchor matched exactly once and returns the
   * lines it changed — both useless un-awaited: the throw becomes an unhandled rejection somewhere else,
   * and the return value is a Promise that is truthy, `.then`-able, and renders as plausible junk. So an
   * un-awaited batch loses edits and REPORTS SUCCESS. Measured: four un-awaited `edit`s to one file
   * applied two, and the collected "line numbers" looked like evidence.
   *
   * It goes in the SIGNATURE rather than the prose because the signature is what gets copied. `returns`
   * is read after deciding how to call; `await` has to be there while the call is being typed.
   *
   * Not derivable at runtime: an `async function` is an `AsyncFunction`, but `() => call(...).then(...)`
   * is a plain `Function` that is equally awaitable, and every `workers.<name>` method is that shape.
   * Declared, therefore, and checked against the source by `rollout_surface_test.ts`.
   */
  async?: boolean;
  // deno-lint-ignore no-explicit-any
  inputSchema?: any;
}

export function spec(
  name: string,
  args: z.ZodObject,
  o: {
    server?: string;
    positional?: string[];
    returns?: string;
    throws?: string;
    async?: boolean;
  } = {},
): ToolSpec {
  const { description, schema: inputSchema } = splitSchema(
    z.toJSONSchema(args) as Record<string, unknown>,
  );
  return {
    name,
    ...o,
    ...(description ? { description: String(description) } : {}),
    inputSchema,
  };
}

/**
 * How a tool NAME is reached under its namespace: `.add`, or `["files.read"]` for a name that is not a
 * JavaScript identifier. An MCP server may name a tool `files.read`, and `workers.x.files.read` reads `.read`
 * off `undefined` — so the bracket form is the one the help and the mount report print.
 */
export function member(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? "." + name : "[" + JSON.stringify(name) + "]";
}

/**
 * The call shape: `server.name(pos, { kw, opt? })`. `typed` adds each argument's type
 * (`{ kw: string, opt?: number }`) — the one line a namespace's help gives each of its tools.
 */
export function signature(t: ToolSpec, typed = false): string {
  const props: Record<string, Record<string, unknown>> = t.inputSchema?.properties ?? {};
  const required: string[] = t.inputSchema?.required ?? [];
  const mark = (k: string) =>
    (k.startsWith("...") || required.includes(k) ? k : `${k}?`) +
    (typed && props[k] ? `: ${typeOf(props[k])}` : "");
  const pos = t.positional ?? [];
  const kw = Object.keys(props).filter((k) => !pos.includes(k));
  const parts = [
    ...pos.map(mark),
    ...(kw.length ? [`{ ${kw.map(mark).join(", ")} }`] : []),
  ];
  // An MCP tool passes no `positional`, so everything lands in the braces exactly as before.
  // `await` leads, because that is where it has to be typed — a note after the parameters would be read
  // after the call was already written.
  return `${t.async ? "await " : ""}${t.server ? t.server + member(t.name) : t.name}(${
    parts.join(", ")
  })`;
}

/** How many of an `enum`'s values an argument line shows, so one long list cannot bury the rest of a line. */
const ENUM_SHOWN = 10;

/** An argument's type as `help` prints it: an enum's values (the first ENUM_SHOWN) replace the type, and a
 * list of types (`["string", "null"]`) is a union. */
function typeOf(v: Record<string, unknown>): string {
  return Array.isArray(v.enum) && v.enum.length
    ? v.enum.slice(0, ENUM_SHOWN).map((e) => JSON.stringify(e)).join(" | ") +
      (v.enum.length > ENUM_SHOWN ? ` | … ${v.enum.length - ENUM_SHOWN} more` : "")
    : [v.type ?? "any"].flat().join(" | ");
}

/**
 * What `help(verb)` PRINTS — and therefore what the system prompt carries for each verb.
 *
 * It lives here, not in `js/help.ts`, since 2026-10-21: the prompt needs this exact rendering, and the one
 * failure this file exists to prevent is a second formatter that agrees today. `js/help.ts` imports it
 * back, so both routes — `help(x)` in the repl, `verbHelps` in the prompt — run this one function over
 * these one specs.
 */
export function renderSpec(t: ToolSpec): string {
  const lines = [signature(t)];
  if (t.description) lines.push(`  ${t.description}`);
  const props = t.inputSchema?.properties ?? {};
  for (const [k, v] of Object.entries<Record<string, unknown>>(props)) {
    const innerFields = v.properties ? Object.keys(v.properties as Record<string, unknown>) : [];
    const innerRequired = Array.isArray(v.required) ? v.required : [];
    const inner = innerFields.length
      ? ` (${innerFields.map((f) => innerRequired.includes(f) ? f : `${f}?`).join(", ")})`
      : "";
    // A format goes beside the type.
    const format = typeof v.format === "string" ? ` (${v.format})` : "";
    lines.push(
      `  ${k}: ${typeOf(v)}${format}${inner}${v.description ? ` — ${v.description}` : ""}`,
    );
  }
  // `@returns` and `@throws`, when the source declares them. Both are things the agent needs BEFORE it
  // writes the call: what the value is, and the condition that aborts instead of returning.
  if (t.returns) lines.push(`  returns: ${t.returns}`);
  if (t.throws) lines.push(`  throws: ${t.throws}`);
  return lines.join("\n");
}

/**
 * What `help(loom)` PRINTS — and, for the same reason, what the prompt carries for `loom`.
 *
 * Moved here from `js_repl.ts` (2026-10-21). `loom` is a surface and not a verb, so the prompt used to
 * describe it in a hand-written clause; that clause said a quarter of this and was a second copy of the
 * field list. The list is `LOOM_FACTS`, which is what it was declared to be.
 */
export function renderLoomHelp(): string {
  const keys = Object.keys(LOOM_FACTS);
  const w = Math.max(...keys.map((k) => k.length)) + "loom.".length;
  return [
    "loom — facts about this run: read-only values, not verbs.",
    ...keys.map((k) => "  " + ("loom." + k).padEnd(w) + "  " + LOOM_FACTS[k]),
  ].join("\n");
}

/**
 * The fields of the repl's read-only `loom` object (js_repl.ts `bindLoom`), each with its `help(loom)` line.
 * Here so the binding, its help and the tests share one list.
 */
export const LOOM_FACTS: Record<string, string> = {
  libraries:
    "your library roots, the ones your prompt lists — pass it as search's in: search(words, { in: loom.libraries }) (a frozen array); WRITABLE — these roots, your workdir and loom.tmpdir are the only writable places",
  workdir:
    "your workdir, absolute — what relative paths resolve against; WRITABLE — these roots, your workdir and loom.tmpdir are the only writable places",
  tmpdir:
    "this run's scratch directory, absolute, inside the run's own folder — WRITABLE, swept with the run, a DIFFERENT directory after a session restart, and the only place outside the workdir that read() reads a file back from",
  processes:
    "the DIRECT CHILDREN of this repl process, LIVE — one `ps` per read, { pid, command } each, so a server or browser you spawned and lost the pid of is findable again; empty where this repl has no --allow-run",
};

/**
 * WHAT A SHELL COMMAND LINE IS, said ONCE.
 *
 * Two surfaces ask this question — `sh(cmd)` inside the repl, rendered by `help(sh)`, and the agent's own
 * `repl_sh` tool schema — and they answer it with ONE string: two paraphrases are worse than two copies,
 * since neither drifts visibly. `tests/repl_sh_test.ts` pins BOTH print paths.
 *
 * The multi-line fact and the exit-code trap, both measured 2026-09-23: `sh("false\ntrue")` returns code
 * 0 — the failure VANISHES, since the code is the LAST command's — while `set -e` first gives 1, as does
 * `false && true`, and an explicit `exit 7` propagates. Said here because an agent that reads "line" as a
 * prohibition writes one call per line and pays a round trip for each. NOT fixed by defaulting to
 * `set -e`: every deliberately tolerant use (`cmd || true`, a grep that may legitimately find nothing, a
 * cleanup that runs regardless) would become fatal, and no test would catch it.
 */
export const SH_CMD =
  "a shell command LINE, or a whole multi-line script — `/bin/sh -c` reads a newline as a statement " +
  "separator. The exit code reported is the LAST command's, so a script whose third line fails still " +
  "reports 0: start it with `set -e` when every line has to hold.";

export const NATIVE_SPECS: Record<string, ToolSpec> = {
  read: spec(
    "read",
    z.object({
      path: z.string().describe(
        "the file to read — or a FOLDER, read as the library entry at that path",
      ),
      from: z.number().optional().describe(
        "first line — TEXT only; ignored for a document or an image",
      ),
      to: z.number().optional().describe(
        "last line, inclusive, clamped — TEXT only",
      ),
      numbers: z.boolean().optional().describe(
        "false for the text alone — TEXT only; default true. The numbers are for you, not for the file: " +
          "pass false for text you will write back or hand on",
      ),
      forceTxt: z.boolean().optional().describe(
        "true to insist on the text path: a file that will not decode is refused and named, " +
          "instead of coming back as an Attachment. Omit it and the bytes decide.",
      ),
    }).describe(
      // The card's own words, with ONE correction and one added clause (2026-10-18). CSV is not in
      // the Attachment list any more, and the reason is the same reason the classifier exists: a csv
      // DECODES, so it comes back as LINES (pinned by tests/classify_test.ts). A description that still
      // promised an Attachment for it would be the comment-and-code drift the card's finding (2) is about.
      "Read ONE file. A text file comes back as NUMBERED lines (1-based, inclusive, clamped), and TEXT " +
        "is decided by the BYTES — source code, JSON, HTML and CSV all arrive as lines whatever they " +
        "are named. A file whose bytes are an image (PNG/JPEG/GIF/WEBP) or a document a model parses " +
        "(PDF, DOC/DOCX, XLS/XLSX) comes back as an Attachment you can see. WHICH ONE YOU GET DEPENDS " +
        "ON THE FILE, and you can override it with forceTxt. A FOLDER is not a listing: it is read as the " +
        "library entry at that path — its `README.md`, or its `AGENT.md`, or the skill file another " +
        "ecosystem's folder carries — followed by one line for each entry directly under it, and a folder " +
        "that is neither is refused as `not a library entry`.",
    ),
    {
      async: true,
      positional: ["path"],
      returns: "the numbered lines as a string, or an Attachment when the bytes are not text",
      throws:
        "if the file does not exist, or is past the provider's own size limits (it names the limit)",
    },
  ),

  search: spec(
    "search",
    z.object({
      pattern: z.any().optional().describe(
        "a string = a LITERAL (smart-case: case-insensitive unless it has a capital); an array of strings = ANY of these words — the only kind TOKENIZED for the entry ranking, so a literal string ranks entries as the literal it is; a RegExp literal = a pattern (no escaping to get wrong). OMIT it to LIST — `search({ in, depth, files })`, the options object alone: every file in path order, a library entry carrying its front matter in `lib`, and nothing ranked.",
      ),
      in: z.any().optional().describe(
        "a PATH or an array of paths — a tree, a folder, or ONE FILE; default the workdir. Every string is a path (no keywords). `loom.libraries` holds YOUR library roots, the ones your prompt lists — `search(words, { in: loom.libraries })`; only what read() may read. A path that does not exist is reported in `missing` while another does; all missing throws.",
      ),
      files: z.string().optional().describe(
        'a glob narrowing which files are searched or listed, e.g. "**/*_test.ts"',
      ),
      depth: z.number().optional().describe(
        "folder levels below each `in` root to descend: 0 = the root's own files, 1 = its immediate subfolders too; default all. `search({ in: <entry folder>, depth: 1 })` lists an entry and the entries directly under it",
      ),
      limit: z.number().optional().describe(
        "the most FILES returned, default 100 — for a SEARCH and a LISTING alike, so there is one rule to think with. A search stops at the first 100 files in the order it would have returned them (the files the entry ranking scored first, then path order), so a cut cannot hide the best of them; THE FILES ARE `result.files`, AND YOU CUT THEM YOURSELF — the repl shows only about " +
          DEFAULT_MAX_INLINE_BYTES / 1024 +
          " KB of a value in all (its start and its end, the start the larger share), so return only what you will read: `const r = await search(...); return { truncated: r.truncated, files: r.files.slice(0, 10).map(f => ({ path: f.path, score: f.score, hits: f.hits.length, more: f.more, description: f.lib?.description?.slice(0, 120) })) }`. A listing has the same 100. The time budget (`budgetMs`) can stop either sooner, which is what `stopped` reports. Either way `truncated` says when something was cut.",
      ),
      context: z.number().optional().describe(
        "lines either side of each hit (default 0). The neighbours come back as FURTHER hits in line order, so a hit with its context is the block `read` prints for those lines",
      ),
      budgetMs: z.number().optional().describe(
        "wall-clock budget in ms (default 10000). Listing and matching run together, so a search that runs out returns what it found, with `stopped` saying so",
      ),
    }).describe(
      "Search code or library entries — no shell, so no quoting. EVERY matching file comes back, as ONE array, " +
        "`files: [{ path, score?, hits: [{ line, text }], more?, lib }]` — one item per file. `hits` is its " +
        "first 20 matching lines, in line order, one hit per line however many matches that line holds, and " +
        "`more` counts the matching lines past those 20 (`read` the file for them) — and " +
        "each `text` is the line AS read renders it, indentation kept, with only a line past 160 chars cut " +
        "and marked `…`. A file the ENTRY ranking scored carries `score` and comes FIRST, by score then " +
        "path; every other file follows in path order. `lib` is the front matter of a library ENTRY — a " +
        "README.md or AGENT.md WITH front matter wherever it lives, ranked on its `name` > its " +
        "`keywords` (the reader's own word for its subject, where the name does not say it) > its " +
        "`description` and headings > its body — as { name, description, asOf }, and `null` for a file that is " +
        "not one: that is how a file says which kind it is, and an entry's own matching lines come back " +
        "like any file's. A PIPE, git history, a repl log and another checkout are the SHELL's, not this " +
        "verb's. Skips .git, .loom/sessions, `_removed/` (the library's retirement folder - a retired " +
        "entry is read by NO reader), .gitignored, binary and >1 MB files, and follows no symlink. A " +
        "string that looks like grep syntax (`a|b`, `.*`, `\\d`), or a phrase of several words, and matches " +
        "nothing as a literal comes back with a `hint`.",
    ),
    {
      async: true,
      positional: ["pattern"],
      returns:
        "{ files: [{ path, score?, hits: [{ line, text }], more?, lib }], truncated, stopped?, hint?, missing? }",
      throws:
        "on an unknown option, a bad pattern, a bad limit or context, an `in` that does not exist, or one whose real path is outside what read() may see",
    },
  ),

  edit: spec(
    "edit",
    z.object({
      path: z.string().describe("file to change"),
      old: z.string().describe("exact text to find — copy the bytes out of `read`"),
      // `new` in the signature the agent sees; the parameter is `new_` in the source because `new` is a
      // reserved word, and the caller passes positionally so the escape must not leak into the help.
      new: z.string().describe("replacement"),
      all: z.boolean().optional().describe("replace EVERY match instead of requiring exactly one"),
      // The Wording IS the fix (2026-10-09), and it took three passes. The first — "multi-line text is an
      // ARRAY of lines joined" — reads as "the parameter MAY be an array", and an agent passed one twice in
      // a day. The second led with the construction and forbade template literals outright: an either/or the
      // language does not have, since a template literal is FINE until the bytes carry a backtick or an
      // interpolation. So: what the ARGUMENT IS, then how to build one (with an example), then the CONDITION
      // for the other form.
      //
      // It is in the DESCRIPTION since 2026-10-21, and not in a `note` beside the signature. The prompt now
      // carries `help(edit)` itself, so the description is what the agent reads before the first call; a
      // note would be a second wording of the same fact, which is what `note` was invented to avoid and
      // then became.
      //
      // The `\\n` IN THAT EXAMPLE MUST STAY TWO CHARACTERS. It is prose about code printed on one line of
      // help; a real newline there splits the sentence where it prints and deletes the example. The test
      // asserts the PRINTED bytes for exactly this reason, and the source's own bytes are not that.
    }).describe(
      "Replace `old` with `new` in a text file. Each argument is ONE string — build multi-line text with " +
        "an array join, e.g. lines.join('\\n'); a template literal only when the bytes carry no backtick " +
        "and no interpolation.",
    ),
    {
      async: true,
      positional: ["path", "old", "new"],
      returns: "the line numbers it changed",
      throws: "unless `old` matched exactly once — so a silent no-op is impossible",
    },
  ),

  sh: spec(
    "sh",
    z.object({
      cmd: z.string().describe(SH_CMD),
      killAfterSec: z.number().optional().describe(
        "seconds, after which the command is KILLED — the shell AND every process it started — and `timedOut` is set. A call with it OWNS everything it starts: what it backgrounds is killed when the call ends, on time or not (without it, a background job keeps running until the repl stops). The run's end stops every repl and worker with every job they started, nohup or not. A service the task asks you to set up and leave running is started the way services run — its own daemon mode (`git daemon --detach`, `service <name> start`), else `setsid nohup cmd >log 2>&1 </dev/null &` — never as a worker, which is for what you use while you work. It bounds the COMMAND, not how long you wait for the answer. WHERE the answer arrives is a separate matter: a call that outruns the wait reports later, as a `[loom] repl:<name>` message.",
      ),
    }).describe(
      "Run a command LINE and return its decoded output as {code, stdout, stderr, timedOut}. There is no `timeout` binary on macOS — use the option.",
    ),
    {
      async: true,
      positional: ["cmd"],
      returns: "an object with code, stdout, stderr and timedOut — decoded text, never bytes",
    },
  ),

  help: spec(
    "help",
    z.object({
      subject: z.unknown().describe("the verb, namespace or tool to describe"),
    }).describe(
      "What something takes and what it does — a verb (`help(read)`), a NAMESPACE (`help(workers)`, " +
        "`help(tools)`), one worker or tool (`help(workers.slack)`, `help(workers.slack.get_messages)`), " +
        "a verb that adds one (`help(startWorker)`), or `help(loom)`, the facts about this run. Returns " +
        "a string, so `return help(read)` is how you see it.",
    ),
    {
      positional: ["subject"],
      returns: "its signature, what it does, and one line per parameter with that parameter's type",
    },
  ),
};
