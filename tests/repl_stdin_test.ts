import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { Repl } from "../loom/repl/repl.ts";
import { TEST_LIMITS } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

// tracking:repl-sh-inherits-request-pipe, and tracking:repl-protocol-shares-stdio after it.
//
// The repl host used to read its requests as newline-delimited JSON on fd 0 and write its events on fd 1,
// both of which every child inherits. Measured 2026-09-25 before the fixes: `sh("head -n 1")` returned the
// NEXT exec's request JSON as its stdout; a `.spawn()`ed child printing one result-shaped line ENDED the
// exec with its own value at 98 ms, and its plain line vanished. Now the frames travel on a WebSocket to
// the bridge (`loom/repl/channel.ts`), stdin carries one line of credentials and then EOF, and stdout is
// plain output the harness logs.

function makeRepl(dir: string, seen: string[]): Repl {
  return new Repl({
    name: "stdin",
    workdir: dir,
    logDir: dir,
    bridgeUrl: "http://127.0.0.1:1",
    token: "t",
    workerId: "w-1",
    attachmentLimits: TEST_LIMITS,
    onOutput: (b) => seen.push(JSON.stringify(b)),
    onPromotedMs: () => {},
  });
}

function text(value: unknown): string {
  const blocks = value as Array<{ type: string; text?: string }> | undefined;
  return blocks?.map((b) => b.text ?? "").join("") ?? "";
}

const settle = { waitMs: 250, maxWaitMs: 10_000, wake: new Promise(() => {}) };

Deno.test("a child of sh() that reads stdin sees EOF and cannot take the next request", async () => {
  const dir = await scratchDir("loom-replstdin-");
  const seen: string[] = [];
  const repl = makeRepl(dir, seen);
  try {
    // `cat` reads to EOF. With stdin null it gets EOF at once; inheriting the request pipe it would block
    // until it had swallowed whatever the harness sends next. WAIT FOR IT TO FINISH rather than looking
    // once at a fixed 3s and promoting: `{waitMs: 3000, wake: Promise.resolve()}` made "it finished" a claim
    // about how fast THIS MACHINE starts a repl child, and under the 8-job suite — where an exec is a
    // measured 2-5x slower — this test went red while the whole file passed alone (2026-10-09).
    // `maxWaitMs` is the hang detector it should always have been: a `cat` on the request pipe never
    // finishes, so the ceiling fires and `finished` is false.
    const first = await repl.run(
      'const r = await sh("cat; echo CAT-DONE"); return "CAT:[" + r.stdout + "]";',
      "e1",
      { waitMs: 250, maxWaitMs: 20_000, wake: new Promise(() => {}) },
    );
    // The marker request: harmless if stolen, and unmistakable in a stolen child's stdout.
    const second = await repl.run('return "MARKER-" + "7f3a";', "e2", settle);
    const all = text(first.value) + "\n" + seen.join("\n");
    assert(first.finished, 'sh("cat") must FINISH, not sit on the request pipe: ' + all);
    assertEquals(text(first.value).trim(), "CAT:[CAT-DONE\n]", "cat must read nothing at all");
    assert(second.finished, "the next request must reach the repl: " + all);
    assertEquals(text(second.value).trim(), "MARKER-7f3a");
  } finally {
    await repl.close();
  }
});

// The other door: agent code calling `new Deno.Command(...)` itself, which the system prompt invites.
// `.spawn()`'s default stdin is "inherit". There is no guard rewriting it any more (js/stdin_guard.ts went
// with the stdio protocol): the repl's own fd 0 is at EOF, so the inherited stdin reads nothing — which
// the bare `cat` below checks — and a piped one still works.
Deno.test("agent code calling Deno.Command directly cannot take the next request either", async () => {
  const dir = await scratchDir("loom-replstdin-");
  const seen: string[] = [];
  const repl = makeRepl(dir, seen);
  try {
    const first = await repl.run(
      [
        'const o = await new Deno.Command("cat", { stdout: "piped" }).spawn().output();',
        'const i = await new Deno.Command("cat", { stdin: "inherit", stdout: "piped" }).spawn().output();',
        'const c = new Deno.Command("cat", { stdin: "piped", stdout: "piped" }).spawn();',
        'const w = c.stdin.getWriter(); await w.write(new TextEncoder().encode("PIPED-OK")); await w.close();',
        "const p = await c.output();",
        "const d = new TextDecoder();",
        'return "RAW:[" + d.decode(o.stdout) + "] INH:[" + d.decode(i.stdout) + "] " + d.decode(p.stdout) +',
        '  " " + Deno.Command.name;',
      ].join("\n"),
      "e1",
      { waitMs: 250, maxWaitMs: 20_000, wake: new Promise(() => {}) },
    );
    const second = await repl.run('return "MARKER-" + "9b1c";', "e2", settle);
    const all = text(first.value) + "\n" + seen.join("\n");
    assert(first.finished, 'a bare Deno.Command("cat") must see EOF, not the request pipe: ' + all);
    assertEquals(text(first.value).trim(), "RAW:[] INH:[] PIPED-OK Command");
    assert(second.finished, "the next request must reach the repl: " + all);
    assertEquals(text(second.value).trim(), "MARKER-9b1c");
  } finally {
    await repl.close();
  }
});

// Importing `js_repl.ts` used to RUN it: its request loop took `Deno.stdin` at module scope, so a test
// that imported it under `sh("deno task test")` read and EXECUTED the repl's requests (measured
// 2026-09-25), and with a never-closing stdin it hung. The loop is under `import.meta.main` now. Imported
// in a CHILD, with stdin left open for ever, because that is the case that used to hang.
Deno.test("importing js_repl.ts starts nothing", async () => {
  const src = fromFileUrl(new URL("../loom/repl/js_repl.ts", import.meta.url));
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "eval",
      "await import(" + JSON.stringify("file://" + src) + "); console.log('IMPORTED', typeof sh);",
    ],
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
  const out = await child.output();
  clearTimeout(timer);
  await child.stdin.close().catch(() => {});
  const said = new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr);
  assertEquals(out.code, 0, "the import must return and the process exit on its own: " + said);
  assertEquals(said.trim(), "IMPORTED function", "and console.log must still be the real one");
});

// A value or a log line past the channel's 64 MiB frame limit used to close the socket and KILL the repl —
// its globals and every sibling exec with it — and the agent was told only "repl died". Measured 2026-09-25:
// delivered at 64 MiB - 200, dead at 64 MiB - 60. Now the value is refused by size and the line is split.
Deno.test("a value or a log line past the channel frame limit is refused or split, and the repl lives", async () => {
  const dir = await scratchDir("loom-replframe-");
  const seen: string[] = [];
  const repl = makeRepl(dir, seen);
  try {
    const big = await repl.run(
      'kept = 41; return "x".repeat(64 * 1024 * 1024 + 1);',
      "e1",
      settle,
    );
    assert(big.finished, "the oversized exec must finish");
    assert(!repl.dead, "an oversized value must not kill the repl: " + big.error);
    assertStringIncludes(big.error ?? "", "ran to completion");
    assertStringIncludes(big.error ?? "", "64 MiB");
    const logged = await repl.run(
      'console.log("y".repeat(65 * 1024 * 1024)); return kept + 1;',
      "e2",
      settle,
    );
    assert(!repl.dead, "an oversized console.log must not kill the repl");
    assertEquals(text(logged.value).trim(), "42", "and the state from before it survives");
    const log = await Deno.readTextFile(dir + "/stdout");
    // Counted by hand: a regex over a 65 MiB string overflows the stack.
    let ys = 0;
    for (const l of log.split("\n")) if (l.startsWith("yyyy") && l.endsWith("yyyy")) ys += l.length;
    assertEquals(
      ys,
      65 * 1024 * 1024,
      "every byte of the line reaches the log",
    );
  } finally {
    await repl.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// Deno splits a permission flag on commas with no escape, so a workdir `<root>/a,b` granted `<root>/a` — a
// SIBLING — and not the workdir itself (measured: `own.txt` denied, `../a/secret.txt` read). Refused now,
// before any process, channel or log file is left open (the test sanitizers check the last two).
Deno.test("a workdir whose path holds a comma is refused, not granted as a sibling", async () => {
  const root = await scratchDir("loom-comma-");
  const wd = root + "/a,b";
  await Deno.mkdir(wd);
  try {
    let err = "";
    try {
      await makeRepl(wd, []).close();
    } catch (e) {
      err = String(e);
    }
    assertStringIncludes(err, "comma", "the spawn must be refused, naming why");
    // And refused BEFORE its channel server opened: a process that saw the refusal must still exit on its
    // own. Measured with the flags built after the channel: held open until killed; after: 71ms.
    const repl = new URL("../loom/repl/repl.ts", import.meta.url).href;
    const child = new Deno.Command(Deno.execPath(), {
      args: [
        "eval",
        "const { Repl } = await import(" + JSON.stringify(repl) + ");" +
        "try { new Repl({ name: 't', workdir: " + JSON.stringify(wd) + ", logDir: " +
        JSON.stringify(root) +
        ", bridgeUrl: 'http://127.0.0.1:1', token: 't', workerId: 'w', onOutput() {}, onPromotedMs() {} }); }" +
        " catch { console.log('refused'); }",
      ],
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    const out = await child.output();
    clearTimeout(timer);
    assertEquals(new TextDecoder().decode(out.stdout).trim(), "refused");
    assert(
      out.success,
      "a refused Repl left something open, so the process did not exit within 5s",
    );
  } finally {
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
