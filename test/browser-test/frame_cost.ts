#!/usr/bin/env -S deno run -A
// rig: account measures — needs the test account and the deployed relay
/**
 * THE APP PANEL, END TO END, AND WHAT A FRAME COSTS — one command. A copy of `board_repro.ts` (the lane
 * that made the frame a real URL) with the cost measurements this card asked for added as step 9: the
 * frame's own `performance` entries, the asks the worker made (counted on the page), and the same readings
 * for a SECOND tab open on the same origin. `--assets <dir>` and `--before <sw.js>` let one run measure both
 * the old worker and the new one against the SAME loombot, session and app.
 *
 *   deno run -A test/browser-test/rig.ts [--port 7791] [--rig <dir>] [--keep] [--evidence <dir>]
 *
 * What it stands up, and why each step is needed, is in `AGENT.md` beside this file. In one breath: a loombot
 * of its OWN on a REAL pty in a scratch workdir with a scratch HOME; a browser paired to it; the test user
 * signed in to PRODUCTION; that machine bound to the account and dialled into `relay.loombot.ai`; a session
 * created on it; the relay client connected through the account's Connect; an app registered on that session
 * and opened in the panel; and a screenshot of the frame with the app's own page in it.
 *
 * NOTHING OF THE PERSON'S IS TOUCHED, and this is the property to check before believing any other one:
 *
 *   - `<rig>/work` is loombot's cwd, which IS its scope (`<scope>/.loom/relay.json` and `lease.json`): a fresh
 *     directory, so a fresh device key, so a fresh machine row on the account and no eviction of the live one.
 *   - `<rig>/home` is loombot's HOME: the device table and the account credential (the session list is the
 *     folders under `<rig>/work/.loom/sessions/` since 2026-11-08), and
 *     the account credential all live under HOME, so this is the second half of the isolation. Only
 *     `{providers, default}` is copied into it — NOT the `relay` section, which in an old home-level config
 *     is somebody's live device key.
 *   - `--port` must be free, and the rig refuses rather than sharing one.
 *
 * THE MODEL IS CANNED, AND THAT IS THE ONE FAKE. An app is registered by an MCP server an AGENT starts
 * (`loombot/registered.ts`: "loombot does not discover apps"), so a session has to exist and an agent has to act
 * in it — which needs a provider. `startCannedModel` below is an OpenAI-compatible endpoint that answers the
 * first request with ONE tool call (`startWorker.mcp` on the library's `app_mcp.ts`) and every request after
 * it with a sentence. Real loombot, real relay, real Chrome, real app frame; a puppet where the model would be.
 */
import {
  evaluate,
  fill,
  navigate,
  pressSelector,
  screenshot,
  setCookie,
  until,
} from "./lib/cdp.ts";
import { type Chrome2, launch as launchChrome } from "./lib/cdp_events.ts";
// THE ADDRESS IS READ THE WAY THE CODE READS IT (`relay/device_url.ts`), never by spelling the mount here.
import { storedDeviceId } from "../../relay/device_url.ts";
import { TEST_IDENTITY } from "./lib/test_account.ts";

const DENO = Deno.execPath();
/** `test/browser-test/` and the repository root, both as plain paths: `script` and `Deno.Command` want one. */
const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);
const REPO = decodeURIComponent(new URL("../../", import.meta.url).pathname);
/** The library's own app server: the thing an agent starts, and the only way an app exists. */
const APP_MCP = REPO + "loom/library/building-a-loom-app/app_mcp.ts";
/**
 * THE APP UNDER TEST: the library's own task board, whose page is 18473 bytes with ONE `<style>` block, a
 * `<link rel="stylesheet" href="/assets/theme.css">` before it, and `<script src="app.js" type="module">` at the
 * end. It is started the same way the rig app is (`startWorker.mcp` through the bridge) and differs from
 * it in exactly the ways this card is about: its own CSS is BIG, it LINKS a path, and it LOADS an external
 * module — three things the rig app (one small self-contained file) never did.
 */
const BOARD_MCP = REPO + "loom/library/task-board/board_mcp.ts";

/** PRODUCTION. The whole point of the card: not a dev rig, the deployed account and the deployed relay. */
const ORIGIN = Deno.env.get("ACCOUNT_ORIGIN") ?? "https://loombot.ai";

function flag(name: string): string | undefined {
  const at = Deno.args.indexOf(name);
  return at < 0 ? undefined : Deno.args[at + 1];
}
function has(name: string): boolean {
  return Deno.args.includes(name);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function say(step: string, text: string): void {
  console.log(`[rig ${step}] ${text}`);
}

/**
 * LOOMBOT'S OWN WORDS, KEPT IN TWO COLUMNS: `raw` is what the process said, `clean` is what this run may leave
 * on disk.
 *
 * **A PAIRING CODE IS A CREDENTIAL AND A LOG FILE IS FOREVER.** Six digits on the pty are a five-minute way
 * into this machine, so the evidence file the rig keeps has them replaced. `raw` is never printed and never
 * written; it exists because the pairing step has to read the code the moment it appears.
 */
class Transcript {
  readonly raw: string[] = [];
  readonly clean: string[] = [];
  add(line: string): void {
    const text = line.replace(/\r/g, "");
    if (text.trim() === "") return;
    this.raw.push(text);
    this.clean.push(text.replace(/(code )\d{6}/g, "$1······"));
  }
  /** Wait for a line matching `re`, answering the RAW line: the caller decides what is safe to keep. */
  async wait(re: RegExp, why: string, ms = 60_000): Promise<string> {
    const deadline = Date.now() + ms;
    for (;;) {
      for (const line of this.raw) if (re.test(line)) return line;
      if (Date.now() > deadline) {
        throw new Error(
          `waited ${
            Math.round(ms / 1000)
          }s for ${why}, and loombot never said it. Last lines:\n  ` +
            this.clean.slice(-12).join("\n  "),
        );
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  text(): string {
    return this.clean.join("\n") + "\n";
  }
}

/** Read lines out of a piped stdout/stderr into the transcript, forever, and never throw. */
function pump(stream: ReadableStream<Uint8Array>, into: Transcript): () => void {
  const dec = new TextDecoder();
  let buf = "";
  let open = true;
  void (async () => {
    const reader = stream.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          into.add(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      }
    } catch {
      /* the process is gone; what it said is already in the transcript */
    } finally {
      open = false;
      if (buf !== "") into.add(buf);
    }
  })();
  return () => {
    if (open) return;
  };
}

/** A port nothing is listening on, checked rather than assumed: an answering port is a DIFFERENT loombot. */
async function portFree(port: number): Promise<boolean> {
  try {
    const conn = await Deno.connect({ hostname: "127.0.0.1", port });
    conn.close();
    return false;
  } catch {
    return true;
  }
}

/**
 * THE TEST USER'S PASSWORD, READ THE WAY THE STORE WRITES IT — the value under the key, and the LABEL above it
 * (the comment lines up to a bare `#`), which is what a refusal has to name.
 *
 * `~/.loom.dev.vars` is loom's one dev store and the label on `DEV_LOGIN` says PRODUCTION + LOCAL. The two
 * files that LOOK like the answer, `~/.loom/secrets/account-dev-login{,-local}.txt`, are stale: measured
 * 2026-10-21, production answers `401 bad_dev_password` to both.
 */
async function devLogin(storePath: string): Promise<{ value: string; label: string; key: string }> {
  const text = await Deno.readTextFile(storePath).catch(() => "");
  if (text === "") {
    throw new Error("no " + storePath + " on this machine, so there is no test user here");
  }
  const lines = text.split("\n");
  const key = "DEV_LOGIN";
  const at = lines.findIndex((line) => line.startsWith(key + "="));
  if (at < 0) throw new Error(storePath + " has no " + key + " line");
  const label: string[] = [];
  for (let i = at - 1; i >= 0; i--) {
    if (!lines[i].startsWith("#") || /^#[ \t]*$/.test(lines[i])) break;
    label.unshift(lines[i].replace(/^#\s?/, ""));
  }
  return {
    key,
    // A STACK THAT IS NOT PRODUCTION HAS ITS OWN DEV PASSWORD, and the store holds production's: the dev
    // stack starts the account with `--var DEV_LOGIN:1` (`tools/dev_stack.ts`, and its own print says so), so
    // a run against `ACCOUNT_ORIGIN=http://127.0.0.1:...` states it here rather than editing the store.
    value: Deno.env.get("RIG_DEV_LOGIN") ??
      lines[at].slice(key.length + 1).trim().replace(/^["']|["']$/g, ""),
    label: label.join(" ").trim(),
  };
}

/**
 * THE CANNED MODEL: an OpenAI-compatible `/v1/chat/completions` that answers ONE scripted turn.
 *
 * First request → a `repl_run` tool call whose code starts the library's app server with `startWorker.mcp`.
 * Every request after it → a sentence, so the agent parks instead of calling a tool it does not have.
 * The shape is `loom/providers/openai.ts` `assembleCompletion`'s contract, read rather than guessed: `delta`
 * fragments keyed by `index`, a `finish_reason` on the last choice chunk, and `data: [DONE]`.
 */
function startCannedModel(opts: { appDir: string; appName: string; boardDir?: string }): {
  port: number;
  requests: number;
  stop: () => void;
} {
  // THE CODE THE AGENT RUNS, built here rather than typed into a prompt: one call, and its arguments are
  // the library's app server in ITS OWN argv form. A comma-less list is what a hand-built string gets wrong —
  // measured: the first version joined the argv with newlines and the repl answered "SyntaxError: Unexpected
  // string", which reads like a loom bug and was a rig bug.
  // TWO APPS, ONE CODE PATH: the flags differ, the registration does not. `board_mcp.ts` supplies --dir,
  // --app and --rules itself for the ones not on argv, so `--board` is the only flag this needs to add.
  const argv = opts.boardDir === undefined
    ? [
      "run",
      "-A",
      "--config",
      REPO + "deno.json",
      APP_MCP,
      "--dir",
      opts.appDir,
      "--app",
      opts.appName,
    ]
    : [
      "run",
      "-A",
      "--config",
      REPO + "deno.json",
      BOARD_MCP,
      "--board",
      opts.boardDir,
    ];
  const appCode = "const surface = await startWorker.mcp(" +
    JSON.stringify(opts.appName) +
    ", " +
    JSON.stringify(DENO) +
    ", " +
    JSON.stringify(argv) +
    ");\nreturn surface;";
  const args = JSON.stringify({ code: appCode });

  let requests = 0;
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, (req) => {
    const url = new URL(req.url);
    if (!url.pathname.endsWith("/chat/completions")) {
      return Response.json(
        { error: { message: "the rig's canned model has no " + url.pathname } },
        {
          status: 404,
        },
      );
    }
    const n = ++requests;
    const base = {
      id: "chatcmpl-rig-" + n,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: "rig-canned",
    };
    const chunks: unknown[] = n === 1
      ? [
        {
          ...base,
          choices: [{
            index: 0,
            delta: {
              role: "assistant",
              content: null,
              tool_calls: [{
                index: 0,
                id: "call_rig_1",
                type: "function",
                function: { name: "repl_run", arguments: args },
              }],
            },
            finish_reason: null,
          }],
        },
        { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
      ]
      : [
        {
          ...base,
          choices: [{
            index: 0,
            delta: { role: "assistant", content: "rig: the app is registered." },
            finish_reason: null,
          }],
        },
        { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        {
          ...base,
          choices: [],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        },
      ];
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode("data: " + JSON.stringify(chunk) + "\n\n"));
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  });
  return {
    port: (server.addr as Deno.NetAddr).port,
    get requests() {
      return requests;
    },
    stop: () => {
      void server.shutdown();
    },
  };
}

/** The report the run leaves behind: every step with the evidence it produced, and what it could not do. */
interface Step {
  n: number;
  name: string;
  ok: boolean;
  evidence: string[];
}

/**
 * WHAT THE TEARDOWN MEASURED, so the run can report the account's answer instead of assuming it. `gone` is
 * the only one that is a verdict: loombot's own 409 used to say "the account has no machine of this id any
 * more" while the row was still there (card t20261021-185514-a6a4), so the panel's word is not evidence.
 */
interface Teardown {
  /** loombot's Unbind answer: the status, or why it was not attempted. */
  unbind: string;
  /** The account's live machine ids after it, or null when the list could not be read. */
  liveAfter: string[] | null;
  /** Whether THIS run's machine is off that list - null when it could not be read. */
  gone: boolean | null;
  /** A row that had to be revoked here because the unbind did not: the run FAILED if this is true. */
  leftBehind: boolean;
}

/** A recursive copy, for the board the app is allowed to read (it is never the real one). */
async function copyTree(from: string, to: string): Promise<void> {
  await Deno.mkdir(to, { recursive: true });
  for await (const e of Deno.readDir(from)) {
    if (e.isDirectory) await copyTree(from + "/" + e.name, to + "/" + e.name);
    else if (e.isFile) await Deno.copyFile(from + "/" + e.name, to + "/" + e.name);
  }
}

/** A FIXTURE BOARD, so the rig is self-contained: the library's own task-board module writes real records
 * into a scratch directory, and no machine's own board is ever read or written. 164 is the size of the
 * board this rig was built against (CHANGELOG, 2026-10-25: 164 cards), so the page carries the weight the
 * frame cost was measured against. */
async function seedBoard(dir: string, count: number): Promise<void> {
  const { create } = await import("file://" + REPO + "loom/library/task-board/tasks.ts");
  for (let i = 1; i <= count; i++) {
    await create({
      dir,
      title: "fixture card " + i + ": fills the board the rig measures",
      why: "seeded by test/browser-test/frame_cost.ts so a fresh clone needs no machine state",
      acceptance: ["the record renders in the board app's page"],
      source: { who: "frame_cost", words: "seed the fixture board" },
    });
  }
}

/**
 * ── THE COST OF A FRAME, MEASURED (this lane, 2026-10-22) ────────────────────────────────────────────────
 *
 * THREE NUMBERS, all of them about the SAME frame load:
 *
 *   1. `window.__asks` on the page that carries it - one entry per ASK the worker made, which is one entry
 *      per TUNNEL ROUND TRIP. It is a second listener on the channel `carryFor` answers on, so nothing in
 *      the shipped page is touched to take it.
 *   2. the frame's own `performance` entries: every request it made, how long it took and how many bytes
 *      came back (a service worker's answer reports `decodedBodySize` and a transferSize of 0, which is
 *      itself the reason the tunnel's bytes are worth counting here).
 *   3. WHAT THE FRAME DREW - the app's own heading, or this worker's JSON refusal in its place.
 *
 * AND A SECOND TAB. A page the worker is allowed to ask and, in the first version of it, asked for EVERY
 * asset: with two tabs open one asset cost two asks and two downloads. The second tab is opened on its own
 * debugger socket so the asks that reach IT can be counted too.
 */

/** One frame's requests, from the frame's own point of view. */
const FRAME_PERF = `(() => {
  const f = document.querySelector("#appframes > iframe:not([hidden])");
  const d = f && f.contentDocument;
  if (!d || d.readyState !== "complete" || !d.body) return null;
  const one = (e) => ({
    name: String(e.name),
    initiator: e.initiatorType,
    status: e.responseStatus === undefined ? null : e.responseStatus,
    start: Math.round(e.startTime * 10) / 10,
    ms: Math.round(e.duration * 10) / 10,
    decoded: e.decodedBodySize || 0,
  });
  const w = d.defaultView;
  const nav = w.performance.getEntriesByType("navigation")[0];
  const text = (d.body.textContent || "").replace(/\\s+/g, " ").trim();
  return {
    src: f.src,
    document: nav ? one(nav) : null,
    resources: w.performance.getEntriesByType("resource").map(one),
    sheets: Array.from(d.styleSheets).map((s) => ({
      href: s.href,
      rules: (() => { try { return s.cssRules.length; } catch (e) { return "throws"; } })(),
    })),
    text: text.slice(0, 200),
  };
})()`;

/** The counter, installed only where there is none: see `countAsks`. */
const ASK_COUNTER_IF_ABSENT = `(() => {
  if (Array.isArray(window.__asks)) return "already counting";
  window.__asks = [];
  navigator.serviceWorker.addEventListener("message", (event) => {
    const data = event.data;
    if (data && data.loom === "carry") window.__asks.push(String(data.path));
  });
  return "counting";
})()`;

/** Install the counter in a page: one entry per ask, from this moment on. */
async function countAsks(view: Chrome2): Promise<void> {
  // IDEMPOTENT: the counter is put in every document before it runs (`Page.addScriptToEvaluateOnNewDocument`),
  // and the panel RESTORES the last app it had open - so a page load can be asked for a frame before this is
  // called, and a second install that cleared the list would throw that answer away.
  await evaluate(view, ASK_COUNTER_IF_ABSENT);
}

/**
 * OPEN THE APP IN THE PANEL, the way a person does: the list lives inside the menu, so the menu is opened
 * first — a press aimed at a row of a hidden menu is a press at (0,0) (measured on this rig).
 */
async function openApp(view: Chrome2): Promise<void> {
  if (await evaluate<boolean>(view, `document.body.dataset.app === "on"`)) return;
  await pressSelector(view, "#appmenubtn");
  await until(
    view,
    `(() => { const m = document.getElementById("appmenu"); return !!m && !m.hidden; })()`,
    { what: "the app menu to open", timeoutMs: 10_000 },
  );
  await pressSelector(view, "#tabs a");
}

/** One page's asks, as the paths it was asked to carry. */
const ASKS = `window.__asks || []`;

/** A path as a word: the document's path ends in "/", so its last segment is empty. */
function label(path: string): string {
  const last = String(path).split("/").filter((one) => one !== "");
  return last.length === 0 ? "the document" : last[last.length - 1];
}

interface FrameReading {
  perf: Record<string, unknown> | null;
  asks: string[];
  second?: string[];
}

/** The frame's requests and the asks its page answered - the two halves of what a frame load cost. */
async function reading(
  view: Chrome2,
  second?: { evaluate: (expression: string) => Promise<unknown> },
): Promise<FrameReading> {
  const perf = await evaluate<Record<string, unknown> | null>(view, FRAME_PERF);
  const asks = await evaluate<string[]>(view, ASKS);
  const other = second ? await second.evaluate(ASKS) as string[] : undefined;
  return { perf, asks, second: other };
}

/**
 * THE FRAME AGAIN, AT THE SAME ADDRESS, with the asks reset - which is what the panel does when an app
 * republishes (`conversation.js` assigns `appFrame.src` again). It waits for ANY complete document rather
 * than for the app's own heading: a frame answered with a refusal IS a reading, and the interesting one.
 */
async function reloadFrame(view: Chrome2): Promise<void> {
  await evaluate(
    view,
    `(() => {
    const f = document.querySelector("#appframes > iframe:not([hidden])");
    window.__frameAddress = f.src;
    f.src = "about:blank";
    window.__asks = [];
    return true;
  })()`,
  );
  // THE BLANK MUST HAVE SETTLED BEFORE THE ADDRESS GOES BACK IN, or "complete" below is answered by the
  // document that was already there and the reading is of two loads at once.
  await until(
    view,
    `(() => {
      const f = document.querySelector("#appframes > iframe:not([hidden])");
      const d = f && f.contentDocument;
      return !!d && d.URL === "about:blank" && d.readyState === "complete";
    })()`,
    { what: "the blank document in the frame", timeoutMs: 30_000 },
  );
  await evaluate(
    view,
    `(() => {
      window.__asks = [];
      document.querySelector("#appframes > iframe:not([hidden])").src = window.__frameAddress;
      return true;
    })()`,
  );
  await until(
    view,
    `(() => {
      const f = document.querySelector("#appframes > iframe:not([hidden])");
      const d = f && f.contentDocument;
      return !!d && d.readyState === "complete" && d.URL !== "about:blank" && !!d.body;
    })()`,
    { what: "the frame's document, complete", timeoutMs: 60_000 },
  );
  // A BEAT FOR THE SECOND SCRIPT: `app.js` is a module requested by the frame's own parser, so "complete"
  // can arrive before it has been asked for.
  await new Promise((r) => setTimeout(r, 750));
}

/** A TAB OF ITS OWN, on its own debugger socket, so the asks that reach it can be counted. */
interface Tab {
  id: string;
  evaluate: (expression: string) => Promise<unknown>;
  close: () => Promise<void>;
}

async function openTab(view: Chrome2, url: string): Promise<Tab> {
  // BLANK FIRST: a tab created AT the address has already run its own scripts before a socket exists to
  // inject into, and this page redirects itself when it has no lease - which is exactly the case being
  // measured. The counter goes in for every document it will ever load, then it is sent to the address.
  const created = await view.cdp.send("Target.createTarget", { url: "about:blank" });
  const made = created.result as { targetId?: string } | undefined;
  const id = String(made?.targetId ?? "");
  if (id === "") throw new Error("Chrome opened no second tab");
  let socket = "";
  for (let i = 0; i < 100 && socket === ""; i++) {
    const list = await (await fetch("http://127.0.0.1:" + view.port + "/json/list"))
      .json() as Array<{
        id: string;
        webSocketDebuggerUrl?: string;
      }>;
    socket = list.find((one) => one.id === id)?.webSocketDebuggerUrl ?? "";
    if (socket === "") await new Promise((r) => setTimeout(r, 100));
  }
  if (socket === "") throw new Error("the second tab never appeared on the debugger port");
  const ws = new WebSocket(socket);
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("could not open a CDP socket to the second tab"));
  });
  const waiting = new Map<number, (value: Record<string, unknown>) => void>();
  let next = 1;
  ws.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as { id?: number };
    if (typeof message.id !== "number") return;
    const done = waiting.get(message.id);
    if (done === undefined) return;
    waiting.delete(message.id);
    done(message);
  };
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((res) => {
      const n = next++;
      waiting.set(n, res);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  await send("Runtime.enable");
  const evaluateIn = async (expression: string): Promise<unknown> => {
    const message = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    const result = message.result as { result?: { value?: unknown } } | undefined;
    return result?.result?.value;
  };
  await send("Page.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: ASK_COUNTER_IF_ABSENT });
  await send("Page.navigate", { url });
  for (let i = 0; i < 150; i++) {
    if (await evaluateIn("document.readyState") === "complete") break;
    await new Promise((r) => setTimeout(r, 200));
  }
  // AND WHAT THE TAB IS: a page the worker may ask must be one it CONTROLS, and a redirect out of the origin
  // is the difference between two tabs and one.
  const where = await evaluateIn(
    'location.href + " | controlled: " + String(!!navigator.serviceWorker.controller)',
  );
  console.log("[rig] second tab at " + String(where));
  return {
    id,
    evaluate: evaluateIn,
    close: async () => {
      await view.cdp.send("Target.closeTarget", { targetId: id });
      ws.close();
    },
  };
}

/**
 * MAKE THE BROWSER TAKE THE WORKER THAT IS NOW ON DISK. A registration re-reads `/sw.js` at a navigation
 * with its own 24-hour rule, so this asks for the check and then waits for a controller: an update that has
 * not activated yet would measure the OLD worker and report it as the new one.
 */
async function recheckWorker(view: Chrome2): Promise<string> {
  return await evaluate<string>(
    view,
    `(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return "no registration";
    const changed = new Promise((resolve) => {
      navigator.serviceWorker.addEventListener("controllerchange", () => resolve("the controller changed"),
        { once: true });
      setTimeout(() => resolve("no controller change"), 30000);
    });
    await reg.update();
    return await changed;
  })()`,
  );
}

async function main(): Promise<void> {
  const port = Number(flag("--port") ?? 7791);
  const keep = has("--keep");
  const rig = flag("--rig") ?? await Deno.makeTempDir({ prefix: "loom-app-rig-" });
  const realHome = Deno.env.get("HOME") ?? "";
  const work = rig + "/work";
  const home = rig + "/home";
  const evidence = flag("--evidence") ?? rig + "/evidence";
  const steps: Step[] = [];
  const step = (n: number, name: string, evidenceLines: string[]): void => {
    steps.push({ n, name, ok: true, evidence: evidenceLines });
    say(`${n}/8 ${name}`, "ok — " + evidenceLines.join("; "));
  };

  await Deno.mkdir(work, { recursive: true });
  await Deno.mkdir(home + "/.loom", { recursive: true });
  await Deno.mkdir(evidence, { recursive: true });
  // **THE BOARD THE APP READS IS NEVER A REAL ONE**: `--board-src` (or `LOOM_BOARD_SRC`) names a directory
  // to copy when the measurement must match a particular board; without one the rig seeds a fixture board
  // with the library's own task-board module, so a fresh clone needs no machine state at all.
  const boardDir = rig + "/board";
  const boardSrc = flag("--board-src") ?? Deno.env.get("LOOM_BOARD_SRC");
  if (boardSrc) await copyTree(boardSrc, boardDir);
  else await seedBoard(boardDir, 164);

  // ── 0. THE GROUND: a port of our own, a config with providers and NO relay section, and a HOME of our own.
  if (!await portFree(port)) {
    throw new Error(
      `port ${port} already answers — another loombot is on it, and this rig will not share one. Pick --port.`,
    );
  }
  const realConfig = JSON.parse(
    await Deno.readTextFile(realHome + "/.loom/config.json").catch(() => "{}"),
  ) as { providers?: Record<string, unknown>; default?: string };
  if (!realConfig.providers || Object.keys(realConfig.providers).length === 0) {
    throw new Error(
      realHome +
        "/.loom/config.json carries no providers, so a session could not start on this rig's loombot",
    );
  }

  let chrome: Chrome2 | undefined;
  let loombot: Deno.ChildProcess | undefined;
  // THE PTY'S INPUT SIDE, KEPT: a `WritableStream` has no `write`, and the ^C this rig stops with is bytes
  // on this writer rather than a signal to `script`.
  let loombotIn: WritableStreamDefaultWriter<Uint8Array> | undefined;
  /** The browser's session on the rig's loombot, once it has one: the teardown's Unbind needs it. */
  let loombotCookieValue = "";
  /** The test user's account session and the rig's own device id: what the teardown revokes with. */
  let accountCookie = "";
  let device = "";
  /** The account's LIVE machine list before this run bound anything: what the teardown compares against. */
  let liveBefore: string[] | null = null;
  let cloud: ReturnType<typeof startCannedModel> | undefined;
  const transcript = new Transcript();

  /**
   * THE ACCOUNT'S LIVE SERVERS, read with the test user's own cookie. `GET /apis/servers` answers EVERY row the
   * account has ever held, each with its `revoked` flag, and the page draws only the live ones (`account`
   * `src/flow.ts` `listServers`) - so "live" is filtered here rather than assumed to be the whole answer.
   * THE ROWS ARE THE RELAY'S DEVICE IDS (`devices`, `deviceId`), which is the SEAM's word and not a stale one:
   * each id is what the relay mounts at `/server/<device>/` and what `idFromName` names, so it does not move.
   *
   * THIS IS THE LIST THE CARD IS ABOUT: it is what a person reads to decide whether their servers are safe,
   * and a row left on it is a row left on it. So it is measured before the run and again after the unbind,
   * rather than trusting the panel's word for what happened.
   */
  const liveServers = async (): Promise<string[]> => {
    const r = await fetch(ORIGIN + "/apis/servers", { headers: { cookie: accountCookie } });
    const body = await r.json().catch(() => ({})) as {
      devices?: Array<{ id: string; revoked?: boolean }>;
      error?: string;
    };
    if (!r.ok) {
      throw new Error(
        `the account would not list its servers: ${r.status} ${body.error ?? ""}`,
      );
    }
    return (body.devices ?? []).filter((d) => d.revoked !== true).map((d) => d.id);
  };

  const teardown = async (): Promise<Teardown> => {
    // **THE TIDY STOP IS A CTRL-C, NOT A KILL.** loombot flushes traces and cascades its own worker tree on
    // SIGINT; what it gets here is the ^C byte written to the pty, which is the same signal a person's
    // press produces. A SIGKILL would leave the relay socket and every spawned agent behind.
    const measured: Teardown = {
      unbind: "not attempted",
      liveAfter: null,
      gone: null,
      leftBehind: false,
    };
    // **UNBIND FIRST, OR THE TEST ACCOUNT GAINS A MACHINE ROW PER RUN.** This is an account act (it revokes
    // the device on the server), so it has to happen while the browser's session on this loombot is still live
    // and the account is still reachable. Best-effort on purpose: a teardown that fails is worse than an
    // unbind that could not be sent, and the failure is printed either way.
    //
    // AND IT IS THE ACT UNDER TEST, NOT A FORMALITY: loombot's Unbind asks the account to revoke this machine
    // with the machine's OWN device session, and the row going away is the whole of what a working Unbind
    // means. Card t20261021-185514-a6a4 is what happens when it is only assumed - seven rows, one per run.
    if (loombot && loombotCookieValue !== "") {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/apis/account/unbind`, {
          method: "POST",
          headers: { cookie: loombotCookieValue },
          redirect: "manual",
        });
        const said = (await r.text()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(
          0,
          300,
        );
        measured.unbind = String(r.status);
        console.log(`[rig teardown] loombot unbind → ${r.status} ${said}`);
      } catch (e) {
        measured.unbind = "threw: " + message(e);
        console.log("[rig teardown] loombot unbind failed: " + message(e));
      }
    }
    // **AND THEN THE ONLY ANSWER THAT COUNTS: THE ACCOUNT'S OWN LIST.** The panel's word is not evidence - the
    // bug this rig found was loombot answering `409 the account has no machine of this id any more` while
    // leaving the row on the list - so what is asked here is whether THIS device is off that account's live
    // list. A row still there FAILS the run (and is reported), and is then removed here as a safety net: the
    // account's list is production, and a failing run must not leak a row into it.
    if (device !== "" && accountCookie !== "") {
      try {
        measured.liveAfter = await liveServers();
        measured.gone = !measured.liveAfter.includes(device);
        if (measured.gone) {
          console.log(
            `[rig teardown] ${device} is off the account's list (${measured.liveAfter.length} live)`,
          );
        } else {
          measured.leftBehind = true;
          console.error(
            `[rig teardown] THE UNBIND LEFT ${device} ON THE ACCOUNT'S LIST ` +
              `(${measured.liveAfter.length} live) — loombot's unbind answered ${measured.unbind}`,
          );
          // THE SAME CALL THE ACCOUNT PAGE'S OWN BUTTON MAKES. It is the safety net, not the act under test.
          const r = await fetch(`${ORIGIN}/devices/${encodeURIComponent(device)}/revoke`, {
            method: "POST",
            headers: { cookie: accountCookie },
          });
          console.error(`[rig teardown] took the row off at the account instead → ${r.status}`);
        }
      } catch (e) {
        console.log("[rig teardown] could not read the account's machine list: " + message(e));
      }
    }
    if (loombot) {
      try {
        await loombotIn?.write(new TextEncoder().encode("\u0003"));
      } catch { /* its stdin is already gone */ }
      const gone = await Promise.race([
        loombot.status.then(() => true),
        new Promise<boolean>((r) => setTimeout(() => r(false), 15_000)),
      ]);
      if (!gone) {
        try {
          loombot.kill("SIGTERM");
        } catch { /* already gone */ }
      }
      await loombot.status.catch(() => {});
    }
    cloud?.stop();
    await chrome?.stop();
    return measured;
  };

  try {
    // ── 1. A LOOMBOT ON A REAL PTY, in its own workdir and its own HOME.
    const wroteConfig = { providers: realConfig.providers, default: realConfig.default };
    await Deno.writeTextFile(
      home + "/.loom/config.json",
      JSON.stringify(wroteConfig, null, 1) + "\n",
    );

    cloud = startCannedModel({ appDir: HERE + "app", appName: "board", boardDir });
    // THE CANNED MODEL IS THE SESSION'S PROVIDER, and `keyEnv` is how loom gets a key: a name, never a value.
    const cfg = JSON.parse(await Deno.readTextFile(home + "/.loom/config.json")) as Record<
      string,
      unknown
    >;
    cfg.providers = {
      rig: {
        protocol: "openai",
        model: "rig-canned",
        baseUrl: `http://127.0.0.1:${cloud.port}/v1`,
        keyEnv: "RIG_MODEL_KEY",
        maxContext: 200000,
      },
    };
    cfg.default = "rig";
    await Deno.writeTextFile(home + "/.loom/config.json", JSON.stringify(cfg, null, 1) + "\n");

    // **`script` IS THE PTY.** A pipe is not a terminal, and a loombot whose stdout is not a terminal MINTS NO
    // CODE AT ALL (`loombot/pair_code.ts` `PAIR_CODE_NEEDS_TTY`, pinned by `tests/loombot_pair_code_test.ts`).
    // `script -q /dev/null <cmd>` puts the child on a real pty and throws the transcript away; the mirror on
    // this process's stdout is where the code is read from, so no file holds it.
    loombot = new Deno.Command("script", {
      args: [
        "-q",
        "/dev/null",
        DENO,
        "run",
        "-A",
        "--config",
        REPO + "deno.json",
        REPO + "loombot/main.ts",
        "--port",
        String(port),
        // NOT OPTIONAL: without it loombot refuses every request that arrives through the tunnel.
        "--public-host",
        `127.0.0.1:${port}`,
      ],
      cwd: work,
      env: {
        ...Deno.env.toObject(),
        HOME: home,
        NO_COLOR: "1",
        RIG_MODEL_KEY: "rig-canned",
        ACCOUNT_ORIGIN: ORIGIN,
        // AND WHERE THE RELAY IS, WHEN IT IS NOT PRODUCTION'S (2026-10-22). loombot derives its dial-out address
        // from `RELAY_ORIGIN` (`loombot/account.ts` `relayOrigin`), whose default is `wss://relay.loombot.ai` - MEASURED:
        // a rig run against the local dev stack wrote that production address into `work/.loom/relay.json` and
        // dialled PRODUCTION with a device the LOCAL account had just bound, so the dial was refused and
        // `relay: connected` never came. On the one-origin stack the relay is the same origin, over ws.
        ...(new URL(ORIGIN).hostname === "loombot.ai"
          ? {}
          : { RELAY_ORIGIN: ORIGIN.replace(/^http/, "ws") }),
      },
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    loombotIn = loombot.stdin.getWriter();
    pump(loombot.stdout, transcript);
    pump(loombot.stderr, transcript);

    await transcript.wait(/Listening on/, "the listening line", 120_000);
    const workdirLine = await transcript.wait(
      /workdir .* every session may read and write there/,
      "the workdir line",
      20_000,
    );
    if (!workdirLine.includes(work)) {
      throw new Error(
        "loombot took a DIFFERENT workdir than the rig's (" + workdirLine +
          "), so its device key and its " +
          "lease would be somebody else's. Nothing further is safe to run.",
      );
    }
    // AND THE PROOF THAT THE MACHINE IS NEW: a fresh workdir has no relay section, so this loombot derives its
    // own device key and cannot evict the live one.
    let fresh = true;
    try {
      await Deno.stat(work + "/.loom/relay.json");
      fresh = false;
    } catch { /* absent, which is the point */ }
    if (!fresh) {
      throw new Error(work + "/.loom/relay.json already exists — that is not a fresh workdir");
    }
    step(1, "loombot on a real pty, own workdir + own HOME", [
      workdirLine.trim(),
      `port ${port}, HOME ${home}, no .loom/relay.json (a new device)`,
    ]);

    // ── 2. THE TEST USER, AGAINST PRODUCTION.
    const store = await devLogin(realHome + "/.loom.dev.vars");
    const login = await fetch(ORIGIN + "/auth/dev", {
      method: "POST",
      headers: { authorization: "Bearer " + store.value, "content-type": "application/json" },
      body: "{}",
    });
    const who = await login.json().catch(() => ({})) as {
      user?: string;
      identity?: string;
      entitled?: boolean;
      error?: string;
      message?: string;
    };
    if (!login.ok || typeof who.user !== "string") {
      throw new Error(
        `the development door refused this machine's DEV_LOGIN (${login.status} ${
          who.error ?? ""
        }) ` +
          `${
            who.message ?? ""
          }. The store it came from is ${realHome}/.loom.dev.vars, key DEV_LOGIN, ` +
          `labelled "${store.label}". The files ~/.loom/secrets/account-dev-login{,-local}.txt are NOT ` +
          `that value (measured: production answers 401 bad_dev_password to both).`,
      );
    }
    const cookie = (login.headers.getSetCookie?.() ?? [])[0] ?? "";
    const m = cookie.match(/^([^=]+)=([^;]*)/);
    if (!m) throw new Error("the account service set no session cookie");
    accountCookie = `${m[1]}=${m[2]}`;
    // THE COOKIE IS PLANTED BEFORE THE FIRST .loombot.ai REQUEST, so the approval page is a signed-in one:
    // Chrome is driven from here on, and this is the whole of the rig's use of the test user's session.
    const view: Chrome2 = await launchChrome();
    chrome = view;
    // **WHAT THE PAGE ITSELF SAID, KEPT.** A refused inline style, a module that never loaded and a
    // stylesheet that 404s are all invisible to a rig that only reads the DOM: each is a console or Log
    // entry whose text names the directive or the URL, and that text is half the deliverable.
    const consoleText: string[] = [];
    const keepEvent = (kind: string) => (p: Record<string, unknown>) => {
      consoleText.push(kind + " :: " + JSON.stringify(p));
    };
    for (
      const m of [
        "Log.entryAdded",
        "Runtime.consoleAPICalled",
        "Runtime.exceptionThrown",
        "Network.loadingFailed",
      ]
    ) view.on(m, keepEvent(m));
    const appResponses: Array<Record<string, unknown>> = [];
    view.on("Network.responseReceived", (p) => {
      const r = (p.response ?? {}) as {
        url?: string;
        status?: number;
        mimeType?: string;
        headers?: Record<string, string>;
      };
      const u = String(r.url ?? "");
      if (u.indexOf("/app/") < 0 && u.indexOf("theme.css") < 0 && u.indexOf("app.js") < 0) return;
      appResponses.push({
        url: u,
        status: r.status,
        mimeType: r.mimeType,
        contentLength: (r.headers ?? {})["content-length"] ?? (r.headers ?? {})["Content-Length"] ??
          null,
      });
    });
    // THE DOMAIN IS THE ORIGIN'S, NOT A LITERAL: a run against the LOCAL dev stack (`ACCOUNT_ORIGIN=` a
    // 127.0.0.1 origin) plants the same cookie for that host, over http and without a leading dot. Measured:
    // with the literal `.loombot.ai` the browser sent nothing to `localhost`, and the approval page answered
    // "this browser has none, so sign in first" - a rig failure that reads exactly like a refused bind.
    const here = new URL(ORIGIN);
    await setCookie(view, {
      name: m[1],
      value: m[2],
      domain: here.hostname === "loombot.ai" ? ".loombot.ai" : here.hostname,
      path: "/",
      secure: here.protocol === "https:",
    });
    if (who.identity !== TEST_IDENTITY) {
      throw new Error(
        "this session is " + String(who.identity) + ", not the test account — refusing to bind",
      );
    }
    // **THE LIST BEFORE THE RUN**, read with that cookie: what the teardown compares against, and what makes
    // "the machine left the list" a measurement rather than a claim.
    liveBefore = await liveServers();
    step(2, "signed in as the TEST user against production", [
      `${ORIGIN}/auth/dev → ${login.status}, identity ${who.identity}, account ${who.user}, ` +
      `entitled ${String(who.entitled)}`,
      `cookie ${m[1]} planted for ${here.hostname} (Xiaohu's session is never read or used)`,
      `the account lists ${liveBefore.length} live machine(s) before this run`,
    ]);

    // ── 3. PAIR THE BROWSER TO THIS LOOMBOT: the pty prints the code, the page types it.
    await navigate(view, `http://127.0.0.1:${port}/pairing`);
    const codeLine = await transcript.wait(
      /phone login: code \d{6}/,
      "the pairing code on the pty",
      30_000,
    );
    const code = codeLine.match(/code (\d{6})/)?.[1];
    if (!code) throw new Error("the pty printed a pairing line with no six digits: " + codeLine);
    // **WAIT FOR THE BOX, NOT JUST FOR THE PAGE.** The pairing page runs a sign-in FIRST (it may already hold
    // a device key) and only reveals the code field when that fails — so at load time `#go` is a 0x0 element
    // at (0,0), and a press aimed at its centre lands on the top-left corner of the document. Measured: a rig
    // that presses immediately pairs nothing and looks like a server that refuses its own code.
    await until(
      view,
      `(() => { const g = document.getElementById("go");
        if (!g) return false;
        const r = g.getBoundingClientRect();
        return r.width > 0 && r.height > 0; })()`,
      { what: "the pairing box", timeoutMs: 20_000 },
    );
    await fill(view, "#digits", code);
    // THE BUTTON IS `#go`, AND ITS CLICK IS A REAL PRESS: the page's script asks for the device's own key
    // and signs a nonce, which a synthetic `click()` does not forbid but a rig that never presses anything
    // does not test either.
    await pressSelector(view, "#go");
    await until(view, "location.pathname === '/' && !!document.getElementById('in')", {
      what: "the panel after pairing",
      timeoutMs: 30_000,
    });
    step(3, "paired (the code came off a real pty)", [
      "the pty printed `phone login: code ······` — a pipe would have printed PAIR_CODE_NEEDS_TTY instead",
      "the page at /pairing typed it, and the browser landed on the panel at /",
    ]);

    // ── 4. BIND: the machine becomes a relay device of the test account.
    await pressSelector(view, 'form[action="/apis/account/bind"] button');
    const accountHost = new URL(ORIGIN).host;
    await until(view, "location.host === " + JSON.stringify(accountHost), {
      what: "the account's approval page",
      timeoutMs: 30_000,
    });
    const approval = await evaluate<{ url: string; form: boolean }>(
      view,
      `({ url: location.href, form: !!document.querySelector('form[action="/account/device/approve"]') })`,
    );
    const userCode = new URL(approval.url).searchParams.get("user_code") ?? "";
    if (userCode === "") {
      throw new Error(
        "the account's approval page carries no ?user_code= — nothing to approve: " + approval.url,
      );
    }
    // **A PERSON'S HALF, AND THE TWO WAYS IT CAN BE DONE — the page's own form if it is there, and the same
    // route with the same cookie from here if it is not.**
    //
    // THE PAGE CANNOT BE SCRIPTED FROM INSIDE, and that is a measurement rather than a preference: the
    // account's documents carry `content-security-policy: default-src 'none'` with no `connect-src`, so a
    // `fetch()` in that page is refused by the browser and reports "TypeError: Failed to fetch" — which
    // reads exactly like a dead host. A FORM POST is a navigation rather than a fetch, so it is allowed.
    let approvedBy: string;
    if (approval.form) {
      await pressSelector(view, 'form[action="/account/device/approve"] button');
      approvedBy = "the approval page's own form, pressed in the browser";
    } else {
      const r = await fetch(ORIGIN + "/account/device/approve", {
        method: "POST",
        headers: {
          cookie: `${m[1]}=${m[2]}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "user_code=" + encodeURIComponent(userCode),
        redirect: "manual",
      });
      approvedBy =
        `POST ${ORIGIN}/account/device/approve with the browser's own cookie → ${r.status}`;
    }
    await transcript.wait(/account: bound device/, "loombot's bound line", 60_000);
    await transcript.wait(/relay: connected/, "loombot's relay: connected", 90_000);
    const section = JSON.parse(await Deno.readTextFile(work + "/.loom/relay.json")) as {
      url: string;
    };
    device = storedDeviceId(section.url) ?? "";
    // AND THE ROW IS ON THE ACCOUNT'S LIST NOW, which is the state the teardown has to undo: the same read
    // as before, so a machine that never made it there is a failed bind rather than a failed unbind.
    const afterBind = await liveServers();
    if (!afterBind.includes(device)) {
      throw new Error(
        `the bind said bound, but ${device} is not on the account's live list ` +
          `(${afterBind.length} live): ${afterBind.join(", ")}`,
      );
    }
    step(4, "bound: this machine is a relay device of the test account", [
      `approved user_code ${userCode} — ${approvedBy}`,
      `work/.loom/relay.json device ${device}, work/.loom/account.json + lease.json written`,
      `work/.loom/lease.json renewed against ${ORIGIN}`,
      `the account lists ${afterBind.length} live machine(s), ${device} among them`,
      "loombot said `relay: connected`",
    ]);

    // ── 5. CATCH UP: a session on this loombot, and an app registered on it.
    //
    // A session is created by sending a request, and this is what the picker page's composer does. The agent
    // in it is answered by the canned model, whose first turn starts the library's app server — which is the
    // ONLY way an app exists (loombot does not scan for them).
    loombotCookieValue = await (async () => {
      const r = await view.cdp.send("Network.getCookies", { urls: [`http://127.0.0.1:${port}/`] });
      const jar = (r.result as { cookies?: Array<{ name: string; value: string }> })?.cookies ?? [];
      return jar.map((c) => c.name + "=" + c.value).join("; ");
    })();
    const loombotCookie = loombotCookieValue;
    if (loombotCookie === "") {
      throw new Error("no loombot session cookie in the browser, so the API is closed to us");
    }
    const created = await fetch(`http://127.0.0.1:${port}/apis/sessions`, {
      method: "POST",
      headers: { cookie: loombotCookie, "content-type": "application/json" },
      body: JSON.stringify({ text: "start the board app" }),
    });
    const session = await created.json() as { ok?: boolean; id?: string; reason?: string };
    if (!session.ok || !session.id) {
      throw new Error("loombot refused a session: " + (session.reason ?? "?"));
    }
    const sessionId = session.id;
    let apps: Array<{ name: string }> = [];
    for (let i = 0; i < 120; i++) {
      const got = await fetch(
        `http://127.0.0.1:${port}/session/${encodeURIComponent(sessionId)}/apps`,
        {
          headers: { cookie: loombotCookie },
        },
      );
      const body = await got.json().catch(() => ({})) as { apps?: Array<{ name: string }> };
      if (body.apps && body.apps.length > 0) {
        apps = body.apps;
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (apps.length === 0) {
      throw new Error(
        "the session exists but no app registered on it. The canned model was asked " +
          `${cloud.requests} time(s); loombot's own lines are in ${evidence}/loombot.log`,
      );
    }
    step(5, "a session with a registered app", [
      `session ${sessionId}, apps: ${apps.map((a) => a.name).join(", ")}`,
      `registered by app_mcp through the bridge, ${cloud.requests} canned model request(s)`,
    ]);

    // ── 6. CONNECT: the account mints a client ticket and sends the browser to the relay's own client page.
    const use = await fetch(`${ORIGIN}/account/devices/${encodeURIComponent(device)}/use`, {
      method: "POST",
      headers: { cookie: `loom_acct=${m[2]}` },
      redirect: "manual",
    });
    const ticketUrl = use.headers.get("location") ?? "";
    if (use.status !== 303 || ticketUrl === "") {
      throw new Error(`Connect answered ${use.status} with no location — nothing to open`);
    }
    await navigate(view, ticketUrl, { timeoutMs: 60_000 });
    await transcript.wait(/relay: peer=.* joined/, "a peer joining the device", 90_000);
    step(6, "connected through the relay", [
      `Connect → ${use.status} → ${ticketUrl.replace(/ticket=[^&]+/, "ticket=…")}`,
      "loombot said `relay: peer=… joined` — the browser is on the device",
    ]);

    // ── 7. OPEN THE APP IN THE PANEL, and take the picture.
    // THE TICKET'S TAB CLAIMS THE LEASE AND KEEPS IT IN sessionStorage, which is per ORIGIN — so the session
    // page is the relay's own `/server/<id>/session/<id>` on the same origin, in the same tab.
    const relayOrigin = new URL(ticketUrl).origin;
    // THE PANEL'S OWN PATH, taken off the ticket's address: `/server/<id>`. A session is below it.
    const panelPath = new URL(ticketUrl).pathname.replace(/\/+$/, "");
    await navigate(view, relayOrigin + panelPath + "/session/" + encodeURIComponent(sessionId), {
      timeoutMs: 60_000,
    });
    // THE STRIP HAS TO HAVE THE APP IN IT FIRST, and that is a statement about the TUNNEL rather than about
    // the page: the strip is drawn from loombot's own `/session/<session>/apps`, fetched by this page through the
    // relay. `body[data-apps="some"]` is that fetch having answered with something.
    await until(
      view,
      `document.body.dataset.apps === "some"`,
      { what: "the app strip to hold an app", timeoutMs: 45_000 },
    );
    // **THE APP DOES NOT OPEN ITSELF ON A PAGE THAT ARRIVES LATE.** `app_mcp` registers with `reveal: true`
    // and loombot opens the panel for the FIRST registration — but only on a page that was already watching
    // that session when it happened. This page came afterwards, so the press is the rig's own: the first row
    // of `#tabs`, which is the control `openApp` is bound to (the `#appmenubtn` menu holds the app's
    // "open in tab"/"close", not its list).
    // ── THE ASKS, COUNTED ON THE PAGE (this lane). `carryFor` is one listener on this page's service-worker
    // channel and this is a second one, so `window.__asks` is exactly the number of TUNNEL round trips the
    // worker made for the frame about to load. Installed BEFORE the app is pressed, because the first ask is
    // the frame's own document.
    await countAsks(view);

    if (!await evaluate<boolean>(view, `document.body.dataset.app === "on"`)) {
      // **THE APP LIST IS INSIDE THE MENU, SO THE ROW HAS NO SIZE UNTIL THE MENU IS OPEN** — `#tabs` lives in
      // `#appmenu` ("the app list and its two controls are inside it", client/conversation.js), and a press
      // aimed at a row of a hidden menu is a press at (0,0). Measured twice on this rig before it was read.
      await pressSelector(view, "#appmenubtn");
      await until(
        view,
        `(() => { const m = document.getElementById("appmenu"); return !!m && !m.hidden; })()`,
        {
          what: "the app menu to open",
          timeoutMs: 10_000,
        },
      );
      await pressSelector(view, "#tabs a");
    }
    // **THE FRAME'S `src` IS NOT THE TUNNEL PATH, AND THAT IS THE TRAP.** `platform.assetUrl` on the relay
    // FETCHES the machine's path down the tunnel and hands the frame a `blob:` URL of the bytes
    // (client/platform.relay.js): so `iframe.src` reads `blob:https://relay.loombot.ai/<uuid>` while the
    // request that filled it was `/server/<device>/session/<session>/app/rig/`. A rig that asserts on `src`
    // therefore reports "the frame never loaded" about a frame that is showing the app perfectly.
    const frameInfo = await until<{
      src: string;
      text: string;
      token: string;
      resources: string[];
    }>(
      view,
      `(() => {
        const f = document.querySelector("#appframes > iframe:not([hidden])");
        if (!f || !f.src) return null;
        let d = null;
        try { d = f.contentDocument; } catch (e) { return null; }
        if (!d || d.readyState !== "complete" || !d.body) return null;
        const text = (d.body.textContent || "").replace(/\\s+/g, " ").trim();
        // THE APP'S OWN WORDS, CASE-INSENSITIVE: the page says "RIG APP" in its tag line, and an exact
        // comparison against "rig app" reported "the frame never loaded" about a frame that was showing it.
        // THE BOARD'S OWN WORD, and it is the one Xiaohu's screenshot shows: <h1>Tasks</h1>.
        if (text.indexOf("Tasks") < 0) return null;
        // THE FRAME'S OWN window, not a DOM node: whether the spliced inline script RAN is the question,
        // and window.loomApp.token only exists if it did.
        const t = {
          textContent: (() => {
            try {
              const w = f.contentWindow;
              return String((w.loomApp && w.loomApp.token) || "absent");
            } catch (e) { return "unreadable: " + e.name; }
          })(),
        };
        // THE FRAME'S OWN resource list, which is how "did the module fetch?" is answered.
        const resources = d.defaultView.performance.getEntriesByType("resource")
          .map((e) => e.name + " :: " + e.initiatorType);
        return { src: f.src, text: text.slice(0, 160), token: t ? t.textContent : "", resources };
      })()`,
      { what: "the app's own page inside the frame", timeoutMs: 45_000 },
    );
    // ── 7a. THE MEASUREMENT INSIDE THE FRAME, and then the two pictures.
    //
    // **THE BYTES ARE COUNTED FROM THE FRAME ITSELF.** `fetch(f.src)` on the blob: URL the panel handed it
    // returns exactly the document it is rendering, so the count below is of the SERVED page and not of a
    // file on this disk. Then the same document is asked what its styles are — because "it looks unstyled"
    // and "no stylesheet applied" are different claims, and only the second one can be proven.
    const FRAME = `(async () => {
  const f = document.querySelector("#appframes > iframe:not([hidden])");
  if (!f || !f.src) return null;
  let d = null;
  try { d = f.contentDocument; } catch (e) { return null; }
  if (!d || d.readyState !== "complete" || !d.body) return null;
  const w = d.defaultView;
  const gcs = w.getComputedStyle.bind(w);
  const some = (el, props) => {
    if (!el) return null;
    const cs = gcs(el);
    const o = {};
    for (const p of props) o[p] = cs.getPropertyValue(p);
    return o;
  };
  const ruleCount = (s) => { try { return s.cssRules.length; } catch (e) { return "throws: " + e.name; } };
  let served = {};
  try {
    const res = await fetch(f.src);
    const buf = await res.arrayBuffer();
    const text = new TextDecoder().decode(buf);
    served = {
      status: res.status,
      bytes: buf.byteLength,
      chars: text.length,
      hasStyleBlock: text.indexOf("<style") >= 0,
      styleOpenAt: text.indexOf("<style"),
      styleCloseAt: text.indexOf("</style>"),
      hasLinkTheme: text.indexOf("/assets/theme.css") >= 0,
      hasListElement: text.indexOf('id="list"') >= 0,
      hasAppScript: text.indexOf('src="app.js"') >= 0,
      firstBytes: text.slice(0, 80),
    };
  } catch (e) { served = { error: String(e) }; }
  const h1 = d.querySelector("h1");
  const btn = d.querySelector("button");
  return {
    src: f.src,
    readyState: d.readyState,
    served: served,
    viewport: { top: innerWidth + "x" + innerHeight, frame: w.innerWidth + "x" + w.innerHeight },
    styleElements: Array.from(d.querySelectorAll("style")).map((s) => s.textContent.length),
    styleSheets: Array.from(d.styleSheets).map((s) => ({
      href: s.href,
      owner: s.ownerNode ? s.ownerNode.nodeName : null,
      rules: ruleCount(s),
    })),
    links: Array.from(d.querySelectorAll("link")).map((l) => l.href),
    headings: Array.from(d.querySelectorAll("h1")).map((e) => e.textContent.trim()),
    computed: {
      h1: some(h1, ["font-family", "font-size", "font-weight", "margin-top"]),
      button: some(btn, ["font-family", "font-size", "background-color", "border-top-width", "padding"]),
      body: some(d.body, ["font-family", "background-color", "color", "margin-top"]),
      details: some(d.querySelector("details"), ["display", "border-top-width"]),
      summary: some(d.querySelector("summary"), ["list-style-type", "display"]),
    },
    listChildren: d.getElementById("list") ? d.getElementById("list").childElementCount : null,
    listText: ((d.getElementById("list") || {}).textContent || "").slice(0, 160),
    channel: ((d.getElementById("channel") || {}).textContent || "").slice(0, 200),
    loomAppToken: (() => {
      try { return String((w.loomApp && w.loomApp.token) || "absent"); } catch (e) { return "unreadable"; }
    })(),
    resources: w.performance.getEntriesByType("resource").map((e) => e.name + " :: " + e.initiatorType),
    domTextLength: (d.documentElement.outerHTML || "").length,
  };
})()`;

    await until<Record<string, unknown>>(view, FRAME, {
      what: "the board's own frame, measured",
      timeoutMs: 45_000,
    });
    await new Promise((r) => setTimeout(r, 900));
    const frameDesktop2 = await evaluate<Record<string, unknown>>(view, FRAME);
    const shotDesktop = evidence + "/board-desktop-1400x900.png";
    const bytesDesktop = await screenshot(view, shotDesktop);

    // **THE PHONE IS THE REPORTED CASE, and it is the SAME PANEL, the SAME FRAME and the SAME BYTES** — the
    // one difference is the viewport (`Emulation.setDeviceMetricsOverride`, the same lever cdp.ts uses at
    // launch), so anything that differs between the two pictures is caused by the width and nothing else.
    await view.cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await new Promise((r) => setTimeout(r, 1500));
    const framePhone = await evaluate<Record<string, unknown>>(view, FRAME);
    const shotPhone = evidence + "/board-phone-390x844.png";
    const bytesPhone = await screenshot(view, shotPhone);
    await view.cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1400,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await new Promise((r) => setTimeout(r, 400));

    // WHAT THE FRAME HAS, AS TEXT, so it can be compared with the file byte for byte in this process.
    const frameText = await evaluate<string>(
      view,
      `fetch(document.querySelector("#appframes > iframe:not([hidden])").src).then((r) => r.text())`,
    );

    // ── 7c. **THE CONTROL, AND IT DIFFERS IN ONE THING: HOW THE PAGE IS ADDRESSED.**
    // The same app, the same loombot, the same session, the same viewport, the same bytes — opened at the
    // machine's own path (`http://127.0.0.1:<port>/session/<session>/app/board/`) instead of being fetched down
    // the tunnel and handed to the frame as a `blob:`. If the page's own CSS and its two external resources
    // work HERE and not there, then the `blob:` base URL is the cause and nothing else in the path is.
    const DIRECT = `(() => {
  const gcs = getComputedStyle.bind(window);
  const some = (el, props) => {
    if (!el) return null;
    const cs = gcs(el);
    const o = {};
    for (const p of props) o[p] = cs.getPropertyValue(p);
    return o;
  };
  const ruleCount = (s) => { try { return s.cssRules.length; } catch (e) { return "throws: " + e.name; } };
  return {
    where: location.href,
    title: document.title,
    viewport: innerWidth + "x" + innerHeight,
    styleSheets: Array.from(document.styleSheets).map((s) => ({
      href: s.href,
      owner: s.ownerNode ? s.ownerNode.nodeName : null,
      rules: ruleCount(s),
    })),
    styleElements: Array.from(document.querySelectorAll("style")).map((s) => s.textContent.length),
    computed: {
      h1: some(document.querySelector("h1"), ["font-family", "font-size", "font-weight"]),
      button: some(document.querySelector("#refresh"), [
        "font-family",
        "font-size",
        "background-color",
        "border-top-width",
        "padding",
      ]),
      body: some(document.body, ["font-family", "background-color", "color"]),
      summary: some(document.querySelector("summary"), ["list-style-type", "display"]),
    },
    listChildren: document.getElementById("list") ? document.getElementById("list").childElementCount : null,
    listText: ((document.getElementById("list") || {}).textContent || "").slice(0, 200),
    channel: ((document.getElementById("channel") || {}).textContent || "").slice(0, 200),
    resources: performance.getEntriesByType("resource").map((e) => e.name + " :: " + e.initiatorType),
    rows: document.querySelectorAll("#list details, #list section").length,
  };
})()`;

    const machineUrl = `http://127.0.0.1:${port}/session/${
      encodeURIComponent(sessionId)
    }/app/board/`;
    await navigate(view, machineUrl, { timeoutMs: 30_000 });
    await new Promise((r) => setTimeout(r, 2500));
    const machinePage = await evaluate<Record<string, unknown>>(view, DIRECT);
    const shotMachine = evidence + "/board-machine-1400x900.png";
    const bytesMachine = await screenshot(view, shotMachine);
    await view.cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await new Promise((r) => setTimeout(r, 1500));
    const machinePagePhone = await evaluate<Record<string, unknown>>(view, DIRECT);
    const shotMachinePhone = evidence + "/board-machine-390x844.png";
    const bytesMachinePhone = await screenshot(view, shotMachinePhone);
    await view.cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1400,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    // AND THE SAME PATH ASKED OF THE MACHINE ITSELF, which is the half a `blob:` URL cannot show: the
    // app's page at `/session/<session>/app/<name>/` on loombot's own port, with the token spliced into the bytes.
    const machinePath = `/session/${encodeURIComponent(sessionId)}/app/board/`;
    const direct = await fetch(`http://127.0.0.1:${port}${machinePath}`, {
      headers: { cookie: loombotCookieValue },
    });
    const directBytes = new Uint8Array(await direct.arrayBuffer());
    const directBody = new TextDecoder().decode(directBytes);
    const spliced = /loomApp\s*=/.test(directBody);

    // ── 7b. THE BYTES, COUNTED. THREE COPIES OF ONE PAGE, AND EACH ONE IS A DIFFERENT SUBJECT:
    //   the FILE     the app's own bytes on this disk, which is what the page is supposed to be;
    //   the MACHINE  loombot's answer at the path the frame asked for, through its own door;
    //   the FRAME    the copy the relay's panel actually handed the `blob:` URL, read back off that URL.
    // A difference between them is the whole answer, and it is a COUNT rather than an impression.
    const pageFile = REPO + "loom/library/task-board/assets/index.html";
    const fileBody = await Deno.readTextFile(pageFile);
    const enc = new TextEncoder();
    const served = (frameDesktop2 as { served?: Record<string, unknown> }).served ?? {};
    const fm = frameDesktop2 as {
      styleSheets?: unknown;
      styleElements?: unknown;
      computed?: Record<string, unknown>;
      listChildren?: number | null;
      channel?: string;
      resources?: string[];
    };
    // WHERE TWO TEXTS PART COMPANY: the first index that differs and both sides of it, so a truncation
    // names its own offset instead of being described.
    const firstDiff = (a: string, b: string) => {
      const n = Math.min(a.length, b.length);
      for (let i = 0; i < n; i++) {
        if (a[i] !== b[i]) return { at: i, served: a.slice(i, i + 40), file: b.slice(i, i + 40) };
      }
      if (a.length === b.length) return null;
      return { at: n, served: a.slice(n, n + 40), file: b.slice(n, n + 40) };
    };
    const cmp = {
      file: {
        path: pageFile,
        bytes: enc.encode(fileBody).length,
        hasStyleBlock: fileBody.indexOf("<style") >= 0,
        styleOpenAt: fileBody.indexOf("<style"),
        styleCloseAt: fileBody.indexOf("</style>"),
        hasAppScript: fileBody.indexOf('src="app.js"') >= 0,
        hasThemeLink: fileBody.indexOf("/assets/theme.css") >= 0,
      },
      machine: {
        status: direct.status,
        bytes: directBytes.length,
        hasStyleBlock: directBody.indexOf("<style") >= 0,
        equalsFile: directBody === fileBody,
        spliced,
        difference: firstDiff(directBody, fileBody),
      },
      frameServed: served,
      frameEqualsFile: frameText === fileBody,
      frameEqualsMachine: frameText === directBody,
      frameDifference: firstDiff(frameText, fileBody),
    };
    const consoleForReport = consoleText.map((t) => t.length > 900 ? t.slice(0, 900) + "…" : t);
    // ONE LINE EACH FOR THE TWO ADDRESSES THE SAME PAGE WAS READ AT, so the difference is visible
    // without opening two JSON blobs.
    const digest = (o: Record<string, unknown> | undefined) =>
      JSON.stringify({
        sheets: o?.styleSheets ?? null,
        h1: ((o?.computed ?? {}) as Record<string, unknown>).h1 ?? null,
        list: o?.listChildren ?? null,
        rows: o?.rows ?? null,
      });

    step(7, "the board app in the panel, and the bytes it was given", [
      `the file on disk: ${cmp.file.bytes} bytes, <style> at byte ${cmp.file.styleOpenAt}`,
      `the machine serves ${machinePath} → ${direct.status}: ${cmp.machine.bytes} bytes, ` +
      `<style> ${
        cmp.machine.hasStyleBlock ? "present" : "ABSENT"
      }, identical to the file: ${cmp.machine.equalsFile}`,
      `the frame's own copy (read back off its blob: URL): ${String(served.bytes)} bytes, ` +
      `<style> ${
        served.hasStyleBlock ? "present" : "ABSENT"
      }, identical to the file: ${cmp.frameEqualsFile}`,
      `the frame's src ${
        frameInfo.src.slice(0, 52)
      }… — the token the spliced script set: ${frameInfo.token}`,
      `desktop 1400x900 → ${shotDesktop} (${bytesDesktop} bytes)`,
      `phone 390x844 → ${shotPhone} (${bytesPhone} bytes)`,
      `THE CONTROL — the same page at ${machineUrl} (no tunnel, no blob:), 1400x900 → ` +
      `${shotMachine}: ${digest(machinePage)}`,
      `THE CONTROL at 390x844 → ${shotMachinePhone}: ${digest(machinePagePhone)}`,
    ]);
    step(8, "what the frame's own styles are, and what it said in the console", [
      `document.styleSheets ${JSON.stringify(fm.styleSheets)}`,
      `<style> elements (chars of CSS each) ${JSON.stringify(fm.styleElements)}`,
      `h1 ${JSON.stringify(fm.computed?.h1)}`,
      `button ${JSON.stringify(fm.computed?.button)}`,
      `body ${JSON.stringify(fm.computed?.body)}`,
      `#list children ${String(fm.listChildren)}, #channel "${String(fm.channel).slice(0, 120)}"`,
      `frame resources ${JSON.stringify(fm.resources)}`,
      `console/Log entries kept: ${consoleText.length}; responses seen: ${appResponses.length}`,
    ]);

    // ── 9. WHAT ONE FRAME COSTS, REQUEST BY REQUEST, AND HOW MANY ASKS IT TOOK.
    //
    // STEP 7's CONTROL NAVIGATED THIS TAB TO THE MACHINE'S OWN ADDRESS, so every reading below starts by
    // bringing the page back to the RELAY's and pressing the app again. That is what makes the two halves -
    // this worker, then the other one after the swap - the same question asked twice.
    const costs: Record<string, unknown> = {};
    const cost: Record<string, unknown> = {};
    const relayAddress = relayOrigin + panelPath + "/session/" + encodeURIComponent(sessionId);
    const FRAME_READY = `(() => {
      const f = document.querySelector("#appframes > iframe:not([hidden])");
      const d = f && f.contentDocument;
      return !!d && d.readyState === "complete" && !!d.body;
    })()`;
    const ADDRESS = `(() => {
      const f = document.querySelector("#appframes > iframe:not([hidden])");
      return f && f.src ? f.src : null;
    })()`;
    /** The relay's page, the app pressed, the frame's document complete - the state every reading starts in. */
    const openInPanel = async (): Promise<string> => {
      await navigate(view, relayAddress, { timeoutMs: 60_000 });
      await until(view, `document.body.dataset.apps === "some"`, {
        what: "the app strip on the relay's page",
        timeoutMs: 60_000,
      });
      await countAsks(view);
      await openApp(view);
      const address = await until<string>(view, ADDRESS, {
        what: "the frame's address",
        timeoutMs: 60_000,
      });
      await until(view, FRAME_READY, { what: "the frame's document, complete", timeoutMs: 60_000 });
      // A BEAT FOR THE MODULE: `app.js` is requested by the frame's own parser after its document is
      // complete, so a reading taken the instant the document is ready would miss the ask it costs.
      await new Promise((r) => setTimeout(r, 1200));
      return address;
    };

    // (a) COLD, ONE TAB: the first load of this app in a freshly loaded page.
    // AND THE COUNTER IS PUT IN EVERY DOCUMENT BEFORE IT RUNS, not after it loads: the panel RESTORES the
    // last app it had open, so a fresh page load asks for the frame before any script of the rig's could
    // install a listener. `Page.addScriptToEvaluateOnNewDocument` is the one place that is early enough.
    await view.cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: ASK_COUNTER_IF_ABSENT,
    });
    const frameAddress = await openInPanel();
    const cold = await reading(view);
    Object.assign(cost, { frameAddress, cold });
    console.log("\n── WHAT A FRAME COSTS");
    console.log(
      "cold, one tab: asks " + cold.asks.length + " — " +
        cold.asks.map(label).join(", "),
    );
    console.log("cold, document: " + JSON.stringify(cold.perf?.document));
    console.log("cold, resources: " + JSON.stringify(cold.perf?.resources));

    // (b) THE SAME FRAME AGAIN, one tab: what the panel's own reload of an app costs when nothing is held.
    await reloadFrame(view);
    const warm = await reading(view);
    cost.warmOneTab = warm;
    console.log(
      "warm, one tab: asks " + warm.asks.length + " (" + warm.asks.map(label).join(", ") +
        ") — " + JSON.stringify(warm.perf?.resources),
    );

    // (c) A SECOND TAB ON THE SAME ORIGIN - a page the worker is allowed to ask, and (in the first version of
    // it) asked for every asset - and then the same frame again, with the asks counted on BOTH pages.
    const second = await openTab(view, relayAddress);
    await reloadFrame(view);
    const withSecond = await reading(view, second);
    cost.secondTab = {
      tab: second.id,
      asks: withSecond.asks,
      asksToSecond: withSecond.second,
      drew: withSecond.perf?.text,
      resources: withSecond.perf?.resources,
    };
    console.log(
      "warm, TWO tabs: this page was asked " + withSecond.asks.length + ", the second tab " +
        String(withSecond.second?.length) + " — the frame drew " +
        JSON.stringify(String(withSecond.perf?.text ?? "").slice(0, 60)),
    );
    await second.close();

    // (d) THE SAME THREE READINGS AGAINST THE OTHER WORKER, on the SAME loombot, session, device and app.
    // `--swap` names the `sw.js` to put in the stack's asset directory; the registration is made to re-read
    // it and the page is reloaded, so what is measured afterwards is that worker and not the old one.
    const swap = flag("--swap") ?? "";
    const assetsDir = flag("--assets") ?? "";
    if (swap !== "" && assetsDir !== "") {
      await Deno.copyFile(swap, assetsDir + "/sw.js");
      await navigate(view, relayAddress, { timeoutMs: 60_000 });
      const swapped = await recheckWorker(view);
      const theirCold = await (async () => {
        const address = await openInPanel();
        return { address, ...(await reading(view)) };
      })();
      cost.swapped = { worker: swapped, cold: theirCold };
      console.log(
        "\nSWAP in " + swap + ": " + swapped + "\ncold, one tab: asks " + theirCold.asks.length +
          " (" +
          theirCold.asks.map(label).join(", ") + ")\n  document: " +
          JSON.stringify(theirCold.perf?.document) + "\n  resources: " +
          JSON.stringify(theirCold.perf?.resources) + "\n  the frame drew " +
          JSON.stringify(String(theirCold.perf?.text ?? "").slice(0, 60)),
      );
      const again = await openTab(view, relayAddress);
      await reloadFrame(view);
      const theirTwo = await reading(view, again);
      (cost.swapped as Record<string, unknown>).twoTabs = {
        asks: theirTwo.asks,
        asksToSecond: theirTwo.second,
        drew: theirTwo.perf?.text,
        resources: theirTwo.perf?.resources,
      };
      console.log(
        "warm, TWO tabs: this page was asked " + theirTwo.asks.length + ", the second tab " +
          String(theirTwo.second?.length) + " — the frame drew " +
          JSON.stringify(String(theirTwo.perf?.text ?? "").slice(0, 60)),
      );
      await again.close();
    }
    Object.assign(costs, cost);

    await Deno.writeTextFile(evidence + "/loombot.log", transcript.text());
    await Deno.writeTextFile(
      evidence + "/report.json",
      JSON.stringify(
        {
          port,
          rig,
          boardDir,
          steps,
          device,
          session: sessionId,
          apps,
          frame: {
            src: frameInfo.src,
            machinePath,
            directStatus: direct.status,
            spliced,
            text: frameInfo.text,
            token: frameInfo.token,
          },
          bytes: cmp,
          measured: {
            desktop: frameDesktop2,
            phone: framePhone,
            machine: machinePage,
            machinePhone: machinePagePhone,
          },
          console: consoleForReport,
          responses: appResponses,
          costs,
          screenshots: {
            desktop: shotDesktop,
            phone: shotPhone,
            control1400: shotMachine,
            control390: shotMachinePhone,
            controlBytes: [bytesMachine, bytesMachinePhone],
          },
        },
        null,
        2,
      ),
    );
    console.log("\nEVIDENCE " + shotDesktop);
    console.log("EVIDENCE " + shotPhone);
    console.log("EVIDENCE " + evidence + "/loombot.log");
    console.log("EVIDENCE " + evidence + "/report.json");
  } catch (e) {
    // **A FAILED RUN LEAVES ITS WORK BEHIND.** The whole point of the log is the run that went wrong, so the
    // rig directory is kept, its path is printed, and the teardown still happens.
    // **A FAILED RUN KEEPS A PICTURE OF WHERE IT STOOD.** The page's own words and the pixels are what tell
    // "the frame never loaded" from "the frame loaded the wrong document", and neither is in a log line.
    if (chrome) {
      try {
        const said = await evaluate<string>(
          chrome,
          "document.body ? document.body.innerText.slice(0, 1200) : '(no body)'",
        );
        await screenshot(chrome, evidence + "/failure.png");
        console.error("[rig] the page said: " + said.replace(/\n+/g, " | "));
        console.error("[rig] a picture of it: " + evidence + "/failure.png");
      } catch { /* the browser is gone too; the log is what is left */ }
    }
    await Deno.writeTextFile(evidence + "/loombot.log", transcript.text()).catch(() => {});
    await Deno.writeTextFile(
      evidence + "/report.json",
      JSON.stringify({ port, rig, steps, failed: message(e) }, null, 2),
    ).catch(() => {});
    console.error("\n[rig] FAILED: " + message(e));
    console.error("[rig] loombot's own words: " + evidence + "/loombot.log");
    console.error("[rig] rig kept at: " + rig);
    await teardown();
    Deno.exit(1);
  }

  // **8. THE MEASUREMENT THIS CARD IS ABOUT, MADE END TO END AND LAST.** The teardown unbinds through the
  // panel's own route with the machine's own device session, and then reads the account's list: this step is
  // not a claim that the button was pressed, it is whether the machine left the list a person reads.
  const torn = await teardown();
  const before = liveBefore === null
    ? "the account's live machine list before the run: NOT READ"
    : `the account listed ${liveBefore.length} live machine(s) before the run` +
      (liveBefore.length === 0 ? "" : ": " + liveBefore.join(", "));
  const after = torn.gone === null
    ? "the account's list could not be read afterwards, so this is UNMEASURED"
    : `the account lists ${
      torn.liveAfter?.length ?? "?"
    } live machine(s) afterwards, and ${device} is ` +
      (torn.gone ? "NOT among them" : "STILL AMONG THEM");
  steps.push({
    n: 8,
    name: "unbound AS THE DEVICE: the machine left the account's list",
    ok: torn.gone === true,
    evidence: [
      before,
      `POST /apis/account/unbind on the rig's own loombot → ${torn.unbind}`,
      after,
      ...(torn.leftBehind
        ? [
          "THE UNBIND FAILED: the row was taken off at the account as a safety net, so production is clean " +
          "and this run still FAILED",
        ]
        : []),
    ],
  });
  say(
    "8/8 unbound AS THE DEVICE: the machine left the account's list",
    torn.gone === true
      ? `ok — ${device} is off the list, ${torn.liveAfter?.length ?? "?"} live`
      : `FAILED — the account still lists ${device} (loombot's unbind answered ${torn.unbind})`,
  );
  // AND THE REPORT IS REWRITTEN, because step 8 happens after the file was first written: one that stopped
  // at step 7 would be a report that never says whether the row went away.
  const reportPath = evidence + "/report.json";
  const reportText = await Deno.readTextFile(reportPath).catch(() => "{}");
  let report: Record<string, unknown> = {};
  try {
    report = JSON.parse(reportText) as Record<string, unknown>;
  } catch { /* an empty report is still better than a missing one */ }
  report.steps = steps;
  report.unbind = { ...torn, liveBefore };
  await Deno.writeTextFile(reportPath, JSON.stringify(report, null, 2)).catch(() => {});

  if (!keep) {
    // **THE RIG'S DIRECTORIES WERE THE CREDENTIAL, AND THEY GO.** The lease, the account session and the
    // browser's own device key lived in them; the unbind and the revoke above are what make removing them a
    // tidy-up rather than a way to leave a live machine behind. A directory that holds the evidence the run
    // was asked for is kept and NAMED, because deleting the picture to tidy up would be the one thing worse
    // than the mess.
    const inside = (evidence + "/").startsWith(rig + "/");
    if (inside) {
      for (const gone of ["/work", "/home"]) {
        await Deno.remove(rig + gone, { recursive: true }).catch(() => {});
      }
      console.log(
        `[rig] torn down; ${rig}/work and ${rig}/home removed, ${rig} kept because the evidence is in it`,
      );
    } else {
      await Deno.remove(rig, { recursive: true }).catch(() => {});
      console.log(`[rig] torn down; ${rig} removed, evidence kept at ${evidence}`);
    }
  } else {
    console.log(
      "[rig] torn down; rig kept at " + rig + " (it holds a live lease — delete it when done)",
    );
  }

  // **A ROW THAT HAD TO BE REMOVED HERE IS A FAILED RUN, WHATEVER ELSE IT SHOWED.** The panel's Unbind is the
  // act under test; if it did not take the machine off the account's list, the account was cleaned up by the
  // safety net and this rig still exits non-zero - which is how the seven rows before it went unnoticed.
  if (torn.leftBehind) {
    console.error(
      "\n[rig] FAILED: the panel's Unbind did not take this machine off the account's list — card " +
        "t20261021-185514-a6a4. The row was removed at the account so production is not left with it.",
    );
    Deno.exit(1);
  }
}

if (import.meta.main) await main();
