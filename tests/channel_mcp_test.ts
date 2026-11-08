import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { until } from "./poll.ts";
import { childEnv } from "./spawned.ts";
import { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * `channel_mcp.ts`: the Slack channel as an MCP server, driven against a FAKE `slack-mcp`.
 *
 * Nothing here touches the live channel. Two independent reasons it cannot:
 *
 *  - `PATH` is prefixed with a directory holding a fake `slack-mcp`, and that name is how `mcp.ts`
 *    spawns the real one. No real server is ever started, so no Slack credential is in play.
 *  - `HOME` is redirected to a temp directory. That matters more than it looks: `mcp.ts` keeps a
 *    `$HOME/.loom/state/slack-mcp-pids` record and SWEEPS it before spawning, killing what it finds.
 *    Run against the real HOME, a test could kill the process tree of the running channel.
 *
 * THE SUBJECT IS NOT IN THIS REPO, SO THE GATE SAYS WHAT IT SKIPPED. `channel_mcp.ts` lives in the
 * PERSONAL library (`$HOME/.loom/library/slack-channel/`), which a clean checkout does not have. On a
 * machine without it the four tests that spawn that file are IGNORED, and a bare "green" then means a
 * different thing there than on the machine that has it. Ignored tests are still counted in the run total
 * (measured: `deno test` reports "running N tests" with the ignored among them), so the TOTAL does not
 * move — only the pass/skip split does. The last test in this file is the gate own CENSUS: it needs
 * nothing, runs everywhere, prints which of the four did not run and why, and pins the count against this
 * file. Set `LOOM_CHANNEL_MCP=<path>` to judge on another copy — that is the hook a repo fixture would use.
 */

// Stated, not guessed: one path, used both to decide the gate and to spawn the server (`serve`, below).
// The personal library is the default because that is where it is installed; `LOOM_CHANNEL_MCP` is how a
// machine points the gate at a copy it can name.
const CHANNEL_MCP = Deno.env.get("LOOM_CHANNEL_MCP") ??
  `${Deno.env.get("HOME")}/.loom/library/slack-channel/channel_mcp.ts`;
const FAKE = fromFileUrl(new URL("./fixtures/fake_slack_mcp.ts", import.meta.url));
const CH = "CFAKE123";
const TAG = "\u{1F916} [loom]:";
const NOTIFY = "notifications/slack/message";

const installed = await Deno.stat(CHANNEL_MCP).then(() => true, () => false);

/** Every `ignore: !installed` below: the tests that spawn the channel server. The census at the end of this
 * file reads the source and asserts this is still that number, so a fifth gated test cannot arrive unstated. */
const GATED = 4;
/** Gated plus this census test: what this file registers on ANY machine. */
const TOTAL = GATED + 1;

interface Rig {
  dir: string;
  env: Record<string, string>;
  calls: () => Promise<{ name: string; arguments: Record<string, string> }[]>;
  log: () => Promise<string>;
}

async function rig(messages: unknown[]): Promise<Rig> {
  const dir = await scratchDir("loom-channel-mcp-");
  await Deno.mkdir(`${dir}/bin`, { recursive: true });
  // The shim is named `slack-mcp` because that is the argv[0] `mcp.ts` spawns; the real one is a shell
  // wrapper too, so this is the same shape.
  await Deno.writeTextFile(`${dir}/bin/slack-mcp`, `#!/bin/sh\nexec deno run -A "${FAKE}" "$@"\n`);
  await Deno.chmod(`${dir}/bin/slack-mcp`, 0o755);
  await Deno.writeTextFile(`${dir}/messages.json`, JSON.stringify(messages));
  await Deno.writeTextFile(`${dir}/calls.jsonl`, "");
  // Pre-seed the watermark. A first run starts from NOW, which would filter every canned message out;
  // `1` means "deliver everything", and the mark still only moves forward from there.
  await Deno.mkdir(`${dir}/home/.loom/state`, { recursive: true });
  await Deno.writeTextFile(`${dir}/home/.loom/state/slack-mark-mcp-${CH}`, "1");
  return {
    dir,
    env: childEnv({
      HOME: `${dir}/home`,
      PATH: `${dir}/bin:${Deno.env.get("PATH")}`,
      FAKE_SLACK_CALLS: `${dir}/calls.jsonl`,
      FAKE_SLACK_MESSAGES: `${dir}/messages.json`,
      CHANNEL_MCP_LOG: `${dir}/channel.log`,
    }),
    calls: async () =>
      (await Deno.readTextFile(`${dir}/calls.jsonl`)).split("\n").filter((l) => l.trim()).map((l) =>
        JSON.parse(l)
      ),
    log: () => Deno.readTextFile(`${dir}/channel.log`).catch(() => ""),
  };
}

// deno-lint-ignore no-explicit-any
type Frame = Record<string, any>;

interface Server {
  out: string[];
  frames: () => Frame[];
  send: (o: unknown) => Promise<void>;
  /** Bytes, unwrapped: a malformed frame cannot be produced by `JSON.stringify`. */
  sendRaw: (text: string) => Promise<void>;
  waitFor: (what: string, pred: () => boolean) => Promise<void>;
  close: () => Promise<void>;
}

/** Spawn the server on stdio and collect its stdout LINES, unparsed, because purity is a claim about them. */
function serve(r: Rig): Server {
  const proc = new Deno.Command("deno", {
    args: ["run", "-A", CHANNEL_MCP, CH, "1"],
    env: r.env,
    stdin: "piped",
    stdout: "piped",
    // Discarded on purpose: loom mounts with `stderr: "ignore"`, so the test must depend only on what a
    // mounted server really has — stdout and the log file.
    stderr: "null",
  }).spawn();
  const out: string[] = [];
  const reader = (async () => {
    const dec = new TextDecoder();
    let buf = "";
    for await (const chunk of proc.stdout) {
      buf += dec.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        out.push(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    }
    if (buf) out.push(buf);
  })();
  const w = proc.stdin.getWriter();
  const enc = new TextEncoder();
  return {
    out,
    frames: () =>
      out.filter((l) => l.trim()).map((l): Frame => {
        try {
          return JSON.parse(l);
        } catch {
          return { UNPARSEABLE: l };
        }
      }),
    send: (o) => w.write(enc.encode(JSON.stringify(o) + "\n")),
    sendRaw: (text) => w.write(enc.encode(text + "\n")),
    // The suite's one poll, with this fixture's own snapshot as the detail: every frame it has read and
    // the server's log, which is what a timeout here actually needs to show.
    waitFor: (what, pred) =>
      until(
        what,
        pred,
        async () => `stdout was:\n${out.join("\n")}\nlog:\n${await r.log()}`,
        20_000,
      ),
    close: async () => {
      // Closing stdin is the real teardown path: the server sees EOF, exits, and its `unload` handler
      // takes the slack-mcp tree with it. SIGKILL would orphan the stub, which is the leak README.md
      // records for the worker.
      await w.close().catch(() => {});
      const done = await Promise.race([
        proc.status.then(() => true),
        new Promise((res) => setTimeout(() => res(false), 8000)),
      ]);
      if (!done) {
        proc.kill("SIGTERM");
        await proc.status;
      }
      await reader;
    },
  };
}

function notes(s: Server): Frame[] {
  return s.frames().filter((f) => f.method === NOTIFY).map((f) => f.params);
}
const HANDSHAKE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
};

/**
 * The two halves of the proxy, in one drive: the tool call must arrive at `slack-mcp` with the right
 * arguments, and a message sitting in Slack must come back as a notification on our own method.
 *
 * The inbound assertion is EXACT on the text, which is what makes it worth writing: the fake server
 * datamarks like the real one, so `"Here is one\nSecond line"` only comes out right if `unwrap` drops the
 * marker standing in for a newline instead of translating it to a space. The measured bug was a trailing
 * space on every line.
 *
 * The second canned message is loom own, tagged as Slack really returns it (`:robot_face:`, not the
 * emoji, which Slack normalises on the way in). It must produce NO notification and NO reaction: an ack
 * on loom own message is the self-reply leak fingerprint, because both live inside the same branch.
 */
Deno.test({
  name: "channel_mcp: the post tool reaches slack-mcp and inbound becomes a notification",
  ignore: !installed,
  fn: async () => {
    const r = await rig([
      { ts: "1700000001.000100", user: "example", text: "Here is one\nSecond line" },
      {
        ts: "1700000002.000100",
        user: "example",
        text: ":robot_face: [loom]: (2/2) my own continuation",
      },
    ]);
    const s = serve(r);
    try {
      await s.send(HANDSHAKE);
      await s.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      await s.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      await s.waitFor("tools/list", () => s.frames().some((f) => f.id === 2));

      const tools = s.frames().find((f) => f.id === 2)!.result.tools;
      assertEquals(tools.map((t: Frame) => t.name), ["post"], "ONE tool, not post plus upload");
      assertEquals(Object.keys(tools[0].inputSchema.properties).sort(), ["paths", "text"]);
      assertEquals(tools[0].inputSchema.required, ["text"], "paths is the optional one");

      await s.send({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "post", arguments: { text: "hello from the mcp server" } },
      });
      await s.waitFor("the post reply", () => s.frames().some((f) => f.id === 3));
      const rep = s.frames().find((f) => f.id === 3)!.result;
      assertEquals(rep.isError, false, "a clean post is not an error: " + JSON.stringify(rep));
      assert(String(rep.content[0].text).includes("posted"), JSON.stringify(rep));

      const posts = (await r.calls()).filter((c) => c.name === "post_message");
      assertEquals(posts.length, 1, "one post, one Slack call");
      assertEquals(posts[0].arguments.channel, CH, "to the channel it was started for");
      assertEquals(posts[0].arguments.text, `${TAG} hello from the mcp server`, "tagged, once");

      await s.waitFor("the inbound notification", () => notes(s).length >= 1);
      // One more poll interval, so a leaked second delivery would have happened by the assertion below.
      await new Promise((res) => setTimeout(res, 1500));
      const got = notes(s);
      assertEquals(got.length, 1, "the tagged message must not come back: " + JSON.stringify(got));
      assertEquals(got[0].from, "example");
      assertEquals(got[0].ts, "1700000001.000100");
      assertEquals(got[0].text, "Here is one\nSecond line", "datamarks undone, no invented spaces");
      assertEquals(got[0].channel, CH);

      const acks = (await r.calls()).filter((c) => c.name === "add_reaction");
      assertEquals(
        acks.map((a) => a.arguments.timestamp),
        ["1700000001.000100"],
        "no ack on loom own post",
      );
    } finally {
      await s.close();
      await Deno.remove(r.dir, { recursive: true }).catch(() => {});
    }
  },
});

/**
 * STDOUT IS THE PROTOCOL. Every byte the server writes there must be a valid MCP message.
 *
 * Its own regression test because it is the one that would break everything silently: the thing this
 * server replaces printed a JSON line per message to stdout by design, and one `console.log` left behind
 * — or a library warning, or a traceback — corrupts the stream for good.
 *
 * So the drive deliberately provokes the diagnostic paths: a frame that is not JSON at all, a method the
 * server does not implement, an unknown tool, a tool call with the wrong types, and a real post. Every
 * one of those has something to say, and none of it may appear on stdout. The log file is then checked
 * for the bad frame, which proves the diagnostic was not merely dropped.
 */
Deno.test({
  name: "channel_mcp: every line on stdout is valid JSON-RPC",
  ignore: !installed,
  fn: async () => {
    const r = await rig([{ ts: "1700000003.000100", user: "example", text: "provoke a push" }]);
    const s = serve(r);
    try {
      await s.send(HANDSHAKE);
      await s.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      await s.send({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 99 },
      });
      await s.send({ jsonrpc: "2.0", id: 2, method: "resources/list" });
      await s.send({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "upload", arguments: {} },
      });
      await s.send({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "post", arguments: { text: 7 } },
      });
      await s.send({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "post", arguments: { text: "ok" } },
      });
      await s.send({ jsonrpc: "2.0", id: 6, method: "ping" });
      // Not JSON. Sent last so the frames above are already in flight, and raw so it cannot be mistaken
      // for a valid message.
      await s.sendRaw("{ this is not json");
      await s.waitFor(
        "replies and a push",
        () =>
          notes(s).length >= 1 &&
          [2, 3, 4, 5, 6].every((id) => s.frames().some((f) => f.id === id)),
      );
      // The parse-error reply is the seventh frame, so WAIT FOR IT rather than for 500ms: the
      // assertion below is the condition, and a poll makes the wait exactly as long as it has to be.
      await s.waitFor("all seven frames, the parse-error reply included", () => s.out.length >= 7);
      assert(s.out.length >= 7, `expected several frames, saw ${s.out.length}`);
      for (const line of s.out) {
        if (!line.trim()) continue;
        let f: Frame;
        try {
          f = JSON.parse(line);
        } catch (e) {
          throw new Error(`NOT JSON on stdout: ${JSON.stringify(line.slice(0, 300))} (${e})`);
        }
        assertEquals(f.jsonrpc, "2.0", `no jsonrpc field: ${line.slice(0, 200)}`);
        const answer = f.id !== undefined && (f.result !== undefined || f.error !== undefined);
        const push = typeof f.method === "string" && f.method.startsWith("notifications/");
        assert(answer || push, `neither a response nor a notification: ${line.slice(0, 200)}`);
        assert(!line.includes("\r"), "a frame must be one line");
      }

      // The provoked diagnostics went somewhere, and that somewhere is the log file — the only place they
      // CAN go, since loom ignores an MCP server stderr.
      const log = await r.log();
      assert(log.includes("bad frame"), "the malformed line must be logged, not printed: " + log);
    } finally {
      await s.close();
      await Deno.remove(r.dir, { recursive: true }).catch(() => {});
    }
  },
});
/**
 * A long text becomes several Slack messages, and the attachment goes on the FIRST one.
 *
 * Three claims, and each is a recorded failure rather than a preference:
 *
 *  - EVERY part carries the tag. Slack prefixes only the first chunk of a message it splits itself, so
 *    a continuation arrived untagged and was read as the user — a self-reply loop, twice, once as a
 *    5,853-character post. Splitting HERE is what makes an untagged chunk impossible.
 *  - No part exceeds Slack limit, with the `(n/m)` label counted INSIDE it.
 *  - The upload happens FIRST, carrying part one as its caption, so the caption precedes the file as a
 *    person would write it. That was the one thing the tracking entry left to decide.
 */
Deno.test({
  name: "channel_mcp: long text is split and tagged, and the attachment lands on the first chunk",
  ignore: !installed,
  fn: async () => {
    const r = await rig([]);
    const shot = `${r.dir}/shot.png`;
    await Deno.writeFile(shot, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    const paras = [1, 2, 3].map((n) => String(n).repeat(3000));
    const text = paras.join("\n");
    const s = serve(r);
    try {
      await s.send(HANDSHAKE);
      await s.send({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "post", arguments: { text, paths: [shot] } },
      });
      await s.waitFor("the post reply", () => s.frames().some((f) => f.id === 2));
      const rep = s.frames().find((f) => f.id === 2)!.result;
      assertEquals(rep.isError, false, JSON.stringify(rep));

      const outbound = (await r.calls()).filter((c) =>
        c.name === "post_message" || c.name === "upload_file"
      );
      assertEquals(
        outbound.length,
        3,
        "one upload plus two remaining parts: " + JSON.stringify(outbound.map((c) => c.name)),
      );

      assertEquals(outbound[0].name, "upload_file", "the file goes with the FIRST chunk");
      assertEquals(outbound[0].arguments.channelId, CH);
      assert(
        String(outbound[0].arguments.filePath).endsWith("/loom-shots/shot.png"),
        "staged into the uploadable directory, by path and never inline: " +
          outbound[0].arguments.filePath,
      );
      const caption = String(outbound[0].arguments.initialComment);
      assert(
        caption.startsWith(`${TAG} (1/3) `),
        "part one IS the caption: " + caption.slice(0, 40),
      );

      const bodies = [caption, ...outbound.slice(1).map((c) => String(c.arguments.text))];
      assertEquals(bodies.length, 3);
      for (const [i, b] of bodies.entries()) {
        assert(
          b.startsWith(`${TAG} (${i + 1}/3) `),
          `part ${i + 1} is untagged or misnumbered: ` + b.slice(0, 40),
        );
        assert(b.length <= 4000, `part ${i + 1} is ${b.length} characters, over Slack limit`);
      }
      // Nothing was lost in the split: the parts, rejoined, ARE the text.
      const rejoined = bodies.map((b) => b.slice(`${TAG} (1/3) `.length)).join("\n");
      assertEquals(rejoined, text, "a split must lose no character");
    } finally {
      await s.close();
      await Deno.remove(r.dir, { recursive: true }).catch(() => {});
    }
  },
});

/** A one-step scripted provider on disk. Local, as in `mcp_notify_test.ts`. */
async function scriptFile(dir: string, steps: unknown[]): Promise<string> {
  const p = `${dir}/script.json`;
  await Deno.writeTextFile(p, JSON.stringify(steps));
  return p;
}

/**
 * The whole point, in real loom: a Slack message arrives and the AGENT sees it.
 *
 * `notifications/slack/message` is a method loom has never heard of, so it can only arrive through
 * `fallbackNotificationHandler` (df1b7fd) as `[loom] mcp:channel`. Asserted on the ROOT TRANSCRIPT, not
 * the queue: the queue is a conveyor an idle root drains, so draining it here would race loom for the
 * same messages.
 */
Deno.test({
  name: "channel_mcp: an inbound Slack message reaches the agent through loom",
  ignore: !installed,
  fn: async () => {
    const r = await rig([{ ts: "1700000009.000100", user: "example", text: "MOUNTED-PUSH-1" }]);
    const workdir = await scratchDir("loom-channel-mount-");
    const session = await Session.open({
      maxContext: DEFAULT_MAX_CONTEXT,
      task: "probe",
      workdir,
      provider: "scripted:" + await scriptFile(workdir, [{ final: "idle" }]),
      mode: "interactive",
    });
    try {
      const root = session.start();
      const tools = await session.rollout.bridge.mcp!.mount("channel", {
        command: "deno",
        args: ["run", "-A", CHANNEL_MCP, CH, "1"],
        env: r.env,
      });
      assertEquals(tools.map((t) => t.name), ["post"], "the channel mounts as one tool");

      const pushed = () =>
        root.transcript.filter((m) => JSON.stringify(m).includes("[loom] mcp:channel"));
      const deadline = Date.now() + 25_000;
      while (Date.now() < deadline && pushed().length < 1) {
        await new Promise((res) => setTimeout(res, 50));
      }
      const seen = pushed().map((m) => JSON.stringify(m)).join("\n");
      assert(
        pushed().length >= 1,
        "the Slack message must reach the transcript; log:\n" + await r.log(),
      );
      assert(seen.includes("MOUNTED-PUSH-1"), "carrying the message text: " + seen);
      assert(seen.includes(NOTIFY), "on its own method: " + seen);
      assert(seen.includes("1700000009.000100"), "and its Slack ts: " + seen);
    } finally {
      await session.close();
      await Deno.remove(r.dir, { recursive: true }).catch(() => {});
      await Deno.remove(workdir, { recursive: true }).catch(() => {});
    }
  },
});

/**
 * THE GATE CENSUS. The four tests above spawn `channel_mcp.ts`, which lives in a developer personal
 * library rather than in this repo — so on a machine without it they are IGNORED, and "the gate is green"
 * is then a sentence about the machine as much as about the product. This test needs nothing, so it runs
 * on every machine, and it is where that difference is SAID out loud instead of inferred from a count:
 *
 *  - its NAME carries the arithmetic, so it survives six parallel jobs interleaving their stdout — a test
 *    name and result are in the output of every run;
 *  - it PRINTS which side of the gate this machine is on, the path the judgement was made on, and the env
 *    var that would change it;
 *  - it READS this file and asserts the number of gated tests is the number reported above, so adding a
 *    fifth one without saying so is a red rather than a silently moving count.
 *
 * Not a string `ignore: "<reason>"`: Deno 2.9.7 takes one at runtime but `deno test` type check rejects it
 * (measured), and neither the pretty reporter nor `--junit-path` prints the reason anyway.
 */
Deno.test({
  name:
    `channel_mcp: the gate accounts for itself — ${GATED} of ${TOTAL} tests need the channel server`,
  fn: async () => {
    // Counted from THIS FILE — every line of the region before this census, so a gated test is found
    // however it is written. Not everything is caught: a test gated on some OTHER predicate (another flag,
    // a second missing file) would need its own sentence here, and nothing but a reviewer makes that
    // happen. A runner-side count would be exact where this is textual, and costs a child deno test.
    const src = await Deno.readTextFile(new URL(import.meta.url));
    const gatedRegion = src.slice(0, src.indexOf("THE GATE CENSUS"));
    const gatedInSource = gatedRegion.split("\n").filter((l) => {
      const t = l.trim();
      // Comments are not tests: this file says the pattern out loud in prose at least twice.
      return !t.startsWith("/") && !t.startsWith("*") && t.includes("ignore: !installed");
    }).length;
    assertEquals(
      gatedInSource,
      GATED,
      "the number in this test name is the gate own count: a gated test was added or removed",
    );
    if (installed) {
      console.log(
        `channel_mcp: all ${GATED} gated tests RUN — the channel server is at ${CHANNEL_MCP}`,
      );
    } else {
      console.log(
        `channel_mcp: ${GATED} of ${TOTAL} tests in this file are SKIPPED — no channel server at ` +
          `${CHANNEL_MCP}. It is a PERSONAL library file, not part of this repo, so a clean checkout has ` +
          `no copy and a green run here says nothing about it. Install it, or set LOOM_CHANNEL_MCP=<path> ` +
          `to judge on another copy, and all ${TOTAL} run.`,
      );
    }
  },
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
