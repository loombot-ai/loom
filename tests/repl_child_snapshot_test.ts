// A MERGE MUST NOT REACH A RUNNING HARNESS'S REPLS.
//
// The harness is loaded once; every repl is a fresh `deno run` of `js_repl.ts`. Spawned from the file on
// disk, a repl started after a merge ran the NEW child against the OLD in-memory harness — which is why a
// wire change had to wait for a loombot restart (97 commits held on `next`, 2026-09-25). `replChild`
// (`loom/repl/repl.ts`) snapshots the child's local graph at harness start and spawns from the copy.
//
// The evidence, against a TEMP COPY of the sources (never the real tree): a harness process is started,
// the child's source is changed on disk under it, and the next repl that same process spawns still runs
// the code from its start — while a NEW harness process runs the changed code.
//
// Falsified by spawning from the original path again (`replChild().entry` -> `REPL_SRC` in `#spawn`):
// the second repl of the first harness then reports the changed mark.
import { assert, assertEquals } from "@std/assert";
import { dirname, fromFileUrl, join } from "@std/path";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const REPO = dirname(dirname(fromFileUrl(import.meta.url)));

const DRIVER = [
  'import { Repl, replChild } from "./loom/repl/repl.ts";',
  'import { BEDROCK_LIMITS } from "./loom/providers/attachment_limits.ts";',
  "const child = replChild();",
  'console.log("READY " + JSON.stringify(child));',
  'const dir = Deno.makeTempDirSync({ prefix: "snapdrv-" });',
  "let n = 0;",
  "const dec = new TextDecoder();",
  'let buf = "";',
  "for await (const chunk of Deno.stdin.readable) {",
  "  buf += dec.decode(chunk);",
  '  while (buf.includes("\\n")) {',
  '    const i = buf.indexOf("\\n");',
  "    const cmd = buf.slice(0, i);",
  "    buf = buf.slice(i + 1);",
  '    if (cmd !== "spawn") continue;',
  "    const repl = new Repl({",
  '      name: "r" + ++n, workdir: dir, logDir: dir, bridgeUrl: "http://127.0.0.1:1", token: "t",',
  '      workerId: "w-" + n, attachmentLimits: BEDROCK_LIMITS, onOutput: () => {},',
  "    });",
  '    const out = await repl.run("return String(globalThis.LOOM_CHILD_MARK)", "x" + n, { wake: new Promise(() => {}) });',
  "    await repl.close();",
  '    console.log("RESULT " + JSON.stringify(out));',
  "  }",
  "}",
  "// stdin closed: the harness quits. Deno.exit, so `unload` runs — which is what tidies the snapshot.",
  "Deno.exit(0);",
].join("\n");

/** A harness process: reports its snapshot, then spawns one repl per `spawn` line and reports its mark. */
class Harness {
  #proc: Deno.ChildProcess;
  #lines: AsyncIterator<string>;
  #buf = "";
  #reader: ReadableStreamDefaultReader<string>;
  /**
   * `tmp` is where the CHILD's own temp dirs go, and it has to be a scratch dir of its own rather than a
   * subdirectory of `root`: this test asserts the child runs from a SNAPSHOT and not from `root`, so
   * anything under `root` is the failure it looks for. Without it the driver's `makeTempDirSync` lands in
   * the process-wide TMPDIR, where no line here can remove it — measured 2026-10-23, 2 per run and 52
   * accumulated.
   */
  constructor(root: string, tmp: string) {
    this.#proc = new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", "--config", join(root, "deno.json"), join(root, "driver.ts")],
      cwd: root,
      env: { TMPDIR: tmp },
      stdin: "piped",
      stdout: "piped",
      stderr: "inherit",
    }).spawn();
    this.#reader = this.#proc.stdout.pipeThrough(new TextDecoderStream()).getReader();
    this.#lines = this.#iter();
  }
  async *#iter(): AsyncGenerator<string> {
    while (true) {
      const i = this.#buf.indexOf("\n");
      if (i >= 0) {
        const line = this.#buf.slice(0, i);
        this.#buf = this.#buf.slice(i + 1);
        yield line;
        continue;
      }
      const { value, done } = await this.#reader.read();
      if (done) return;
      this.#buf += value;
    }
  }
  /** The next line starting with `tag`, parsed. */
  async next(tag: string): Promise<unknown> {
    while (true) {
      const r = await this.#lines.next();
      if (r.done) throw new Error(`harness exited before printing ${tag}`);
      if (r.value.startsWith(tag + " ")) return JSON.parse(r.value.slice(tag.length + 1));
    }
  }
  /** Spawn a repl in THIS process and return the mark its child reports. */
  async spawn(): Promise<string> {
    const w = this.#proc.stdin.getWriter();
    await w.write(new TextEncoder().encode("spawn\n"));
    w.releaseLock();
    const out = JSON.stringify(await this.next("RESULT"));
    const m = out.match(/mark=(\w+)/);
    if (!m) throw new Error(`no mark in the repl result: ${out}`);
    return m[1];
  }
  async close(): Promise<void> {
    await this.#proc.stdin.close().catch(() => {});
    await this.#reader.cancel().catch(() => {});
    await this.#proc.status;
  }
}

/** Prepend a line to the COPY's child that makes its version visible to repl code. */
function mark(root: string, value: string, original: string): void {
  Deno.writeTextFileSync(
    join(root, "loom/repl/js_repl.ts"),
    `globalThis.LOOM_CHILD_MARK = "mark=${value}";\n` + original,
  );
}

Deno.test("a repl spawned after its source changed on disk runs the code its harness started with; a new harness runs the new code", async () => {
  const root = await scratchDir("childsnap-");
  // Where the harness processes put their own temp dirs, so they die with this file.
  const tmp = await scratchDir("childsnap-tmp-");
  const harnesses: Harness[] = [];
  try {
    // The copy: the whole `loom/` tree and the config deno discovers beside it.
    const cp = await new Deno.Command("cp", {
      args: ["-R", join(REPO, "loom"), join(REPO, "deno.json"), join(REPO, "deno.lock"), root],
    }).output();
    assert(cp.success, new TextDecoder().decode(cp.stderr));
    await Deno.writeTextFile(join(root, "driver.ts"), DRIVER + "\n");
    const original = await Deno.readTextFile(join(root, "loom/repl/js_repl.ts"));
    mark(root, "OLD", original);

    const first = new Harness(root, tmp);
    harnesses.push(first);
    const snap = await first.next("READY") as { entry: string; config?: string; ms?: number };
    assert(
      !snap.entry.startsWith(root),
      `the harness must spawn from a snapshot, not from the sources it was loaded from: ${snap.entry}`,
    );
    assert(snap.config, "the snapshot carries the config the child is run with");
    console.log(`snapshot took ${snap.ms?.toFixed(1)}ms`);
    assertEquals(
      await first.spawn(),
      "OLD",
      "sanity: the first repl runs the code the harness started with",
    );

    // THE MERGE: the child changes on disk under a running harness.
    mark(root, "NEW", original);
    assertEquals(
      await first.spawn(),
      "OLD",
      "a repl spawned AFTER the change by the SAME harness must run the snapshot — spawned from disk, it " +
        "runs the new child against the old in-memory harness, which is the skew",
    );

    // And a restart picks the change up.
    const second = new Harness(root, tmp);
    harnesses.push(second);
    await second.next("READY");
    assertEquals(
      await second.spawn(),
      "NEW",
      "a NEW harness process snapshots, and runs, the changed code",
    );

    // A clean quit takes its snapshot with it (a killed one leaves a marked run dir for the sweep).
    await first.close();
    let gone = false;
    try {
      Deno.statSync(snap.entry);
    } catch {
      gone = true;
    }
    assert(gone, `a harness that quit cleanly must remove its snapshot: ${snap.entry}`);
  } finally {
    for (const h of harnesses) await h.close();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

// **THE OS MAY DELETE THE SNAPSHOT UNDER A LONG-LIVED HARNESS** (measured 2026-11-26: macOS `dirhelper`
// removes temp entries untouched for 3 days, at 03:39 and at boot; a loombot up for 3.5 days lost
// `repl-child/js_repl.js` and every repl started afterwards died with `Module not found`, while the harness
// looked healthy). `replChild` must therefore REVALIDATE: a cached path that no longer exists is a copy to
// take again, not a fault of the installation.
Deno.test("a snapshot the OS deleted is taken again, not spawned into", async () => {
  const { replChild } = await import("../loom/repl/repl.ts");
  const first = replChild();
  assert(Deno.statSync(first.entry).isFile, "the first call makes a snapshot");
  Deno.removeSync(dirname(first.entry), { recursive: true });
  const second = replChild();
  assert(
    Deno.statSync(second.entry).isFile,
    "the second call makes a new one, because the first is gone",
  );
  assertEquals(second.entry === first.entry, false, "the answer moved: it is not the deleted path");
  Deno.removeSync(dirname(second.entry), { recursive: true });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
