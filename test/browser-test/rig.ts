#!/usr/bin/env -S deno run -A
// rig: account measures — needs the test account's password and the deployed relay (run.sh)
/**
 * THE APP PANEL, END TO END, ON THE REAL RELAY — one command.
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
 *   - `<rig>/home` is loombot's HOME: the device table and the account credential live under it, so this is
 *     the second half of the isolation. The SESSION LIST is not there at all — it is the folders under
 *     `<rig>/work/.loom/sessions/` (2026-11-08), so nothing under HOME can empty the panel. Only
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
  type Chrome,
  evaluate,
  fill,
  launchChrome,
  navigate,
  pressSelector,
  screenshot,
  setCookie,
  until,
} from "./lib/cdp.ts";
// THE IMAGE-ACROSS-A-REFRESH SCENARIO (card t20261022-030939-c6a3) lives in its own file, because it is a
// MEASUREMENT rather than a step of the app-panel run: it pastes, refreshes, and records. `--upload` runs it.
import { uploadAcrossRefresh } from "./lib/upload_repro.ts";
// A FIRST MESSAGE WITH A PICTURE, ON THE EDGE'S NEW-SESSION PAGE (card t20261022-043219-09eb): the one page
// in this system that exists only at the edge, and the only place an upload has no session id to be made under.
import { firstMessageOnPicker, serveClientFromTree } from "./lib/first_message_repro.ts";
// THE SETTINGS CLOSE, ON THE RELAY'S OWN SESSION PAGE (card t20261024-110104-aa28): the scroll, the
// transcript's top node and the settings control, read off the deployed page - or this tree's bundle in
// its place. `--settings-probe` runs it.
import { settingsCloseOnRelay } from "./lib/settings_relay.ts";
// THE PAGE AFTER A SESSION IS DELETED (the owner, 2026-11-06): the row's own dots and delete on the relay's
// session page, and the address and the document recorded before and after. `--delete-session` runs it, and
// `--delete-session-tree` serves THIS TREE's bundle in place of the deployed one (owner's report).
import { deleteSessionOnRelay } from "./lib/delete_session.ts";
// A VISIT BEGINS ON THE CONVERSATION (card t20261025-022128-31f0): every door a person opens a session by,
// on BOTH homes, plus the app's own durable memory and its own document. `--frame-visit` runs it.
import { frameVisitOnBothHomes } from "./lib/frame_visit.ts";
// THE TAB THAT WAS ALREADY OPEN (card t20261029-022715-5649): hidden, its machine killed inside the absence,
// brought back without a reload. `--tab-comes-back` runs it.
import { tabComesBack } from "./lib/tab_comes_back.ts";
import { thirdTab } from "./lib/third_tab.ts";
// THE TAB THAT WAS LOCKED AWAY (the owner, 2026-10-29): a lock longer than the client lease, with both sockets
// and the panel's staleness measured. `--lock-comes-back` runs it.
import { lockComesBack } from "./lib/lock_comes_back.ts";
// THE REAL MODULE CACHE, so the rig's loombot does not build a second copy of it (see `DENO_CACHE` below).
import { denoCacheDir } from "../../tests/spawned.ts";
// THE ADDRESS IS READ THE WAY THE CODE READS IT (`relay/device_url.ts`): a rig that spells the mount
// itself is a rig that lies about the machine after the next rename.
import { storedDeviceId } from "../../relay/device_url.ts";
import { TEST_IDENTITY } from "./lib/test_account.ts";

const DENO = Deno.execPath();
/**
 * **THE DENO CACHE IS NOT PART OF THE ISOLATION, AND COPYING IT WAS THE LARGEST THING IN A RIG.**
 *
 * `HOME: home` below is right: the session index, the device table and the account credential all live
 * under HOME, so a rig with the person's HOME would edit the person's loombot. But Deno derives its module
 * cache from HOME as well, so a loombot inside a scratch HOME re-downloads and re-compiles the whole npm tree
 * INSIDE THE RIG. Measured 2026-10-22, with the rig's own HOME and `deno run -A loom/main.ts --help`:
 *
 *     HOME=<scratch>                 114,428 KB   14,567 files   3,706 ms
 *     HOME=<scratch> DENO_DIR=<real>       0 KB        0 files     499 ms
 *
 * and 101 MB / 14,557 of those files are `Library/Caches/deno/npm`, a strict SUBSET of the cache already on
 * disk. The npm cache is content-addressed by version, so pointing at the real one isolates nothing less:
 * `/tmp/rig/home` still holds everything the isolation is FOR.
 */
const DENO_CACHE = denoCacheDir();
/** `test/browser-test/` and the repository root, both as plain paths: `script` and `Deno.Command` want one. */
const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);
const REPO = decodeURIComponent(new URL("../../", import.meta.url).pathname);
/** The library's own app server: the thing an agent starts, and the only way an app exists. */
const APP_MCP = REPO + "loom/library/building-a-loom-app/app_mcp.ts";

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
  /**
   * WAIT FOR A LINE THE TRANSCRIPT DOES NOT ALREADY HOLD: everything after index `mark`.
   *
   * `wait` above scans from the first line, which is right for a machine that has said each thing once and
   * wrong for one that has been RESTARTED inside the run: a second loombot says `relay: connected` again, and a
   * search from the top matches the FIRST one and returns before the second has even started.
   */
  async waitFrom(mark: number, re: RegExp, why: string, ms = 60_000): Promise<string> {
    const deadline = Date.now() + ms;
    for (;;) {
      for (const line of this.raw.slice(mark)) if (re.test(line)) return line;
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
    value: lines[at].slice(key.length + 1).trim().replace(/^["']|["']$/g, ""),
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
function startCannedModel(opts: { appDir: string; appName: string }): {
  port: number;
  requests: number;
  /**
   * **WHAT THE AGENT WAS ACTUALLY GIVEN**, which no reading on the page can answer: every request body this
   * endpoint received, in order. A message that carried a picture reaches here as a `content` ARRAY with an
   * `image_url` part; words alone arrive as a string (`loom/providers/openai.ts`). Recorded because card
   * t20261022-043219-09eb is about the difference between the two, and the page's own words are not evidence
   * of it.
   */
  bodies: () => Array<Record<string, unknown>>;
  stop: () => void;
} {
  // THE CODE THE AGENT RUNS, built here rather than typed into a prompt: one call, and its arguments are
  // the library's app server in ITS OWN argv form. A comma-less list is what a hand-built string gets wrong —
  // measured: the first version joined the argv with newlines and the repl answered "SyntaxError: Unexpected
  // string", which reads like a loom bug and was a rig bug.
  const argv = [
    "run",
    "-A",
    "--config",
    REPO + "deno.json",
    APP_MCP,
    "--dir",
    opts.appDir,
    "--app",
    opts.appName,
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
  const bodies: Array<Record<string, unknown>> = [];
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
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
    // THE BODY IS READ BEFORE ANYTHING ELSE: a refusal here would be the rig reporting its own silence as
    // "the agent was given nothing".
    const raw = await req.text();
    try {
      bodies.push(JSON.parse(raw) as Record<string, unknown>);
    } catch {
      bodies.push({ unparsed: raw.slice(0, 400) });
    }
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
    bodies: () => bodies,
    stop: () => {
      void server.shutdown();
    },
  };
}

/**
 * ONE FIRST MESSAGE ON A SESSION'S SOCKET, answered by the machine's own `sent` frame rather than by a sleep.
 * The socket closes; the agent it started does not — a conversation socket is one tab's view.
 */
async function sendFirstMessage(
  port: number,
  cookie: string,
  id: string,
  text: string,
): Promise<void> {
  const socket = new WebSocket(
    `ws://127.0.0.1:${port}/session/${encodeURIComponent(id)}/ws`,
    { headers: { cookie } },
  );
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the session's socket never opened")), 10_000);
    socket.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    socket.onerror = () => {
      clearTimeout(timer);
      reject(new Error("the session's socket was refused"));
    };
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("the first message was never taken")),
        60_000,
      );
      socket.onmessage = (e) => {
        let frame: { type?: string } = {};
        try {
          frame = JSON.parse(String(e.data)) as { type?: string };
        } catch { /* a frame that is not JSON is not the answer */ }
        if (frame.type !== "sent" && frame.type !== "refused") return;
        clearTimeout(timer);
        resolve();
      };
      socket.send(JSON.stringify({ type: "send", id: "rig-first", text }));
    });
  } finally {
    socket.close();
  }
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

  let chrome: Chrome | undefined;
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
   * THE MACHINE, STARTED AND STOPPED BY ONE PAIR OF HANDS.
   *
   * Step 1 started it inline and the teardown stopped it inline, which was enough while a run had one machine
   * and one life. A case about a tab that OUTLIVES its machine needs it back INSIDE the run — on the same
   * workdir, so the same device key and the same row on the account, because a second loombot would be a second
   * device and would measure nothing about this one.
   *
   * **`script` IS THE PTY.** A pipe is not a terminal, and a loombot whose stdout is not a terminal mints no
   * code at all (`loombot/pair_code.ts` `PAIR_CODE_NEEDS_TTY`), so the pairing step needs it; and its lines are
   * where `relay: connected` is read from.
   */
  const spawnLoombot = (): void => {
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
        DENO_DIR: DENO_CACHE,
        NO_COLOR: "1",
        RIG_MODEL_KEY: "rig-canned",
        ACCOUNT_ORIGIN: ORIGIN,
      },
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    loombotIn = loombot.stdin.getWriter();
    pump(loombot.stdout, transcript);
    pump(loombot.stderr, transcript);
  };

  /** THE ^C A PERSON GIVES IT, then the patience the teardown has always had, and nothing else changes. */
  const stopLoombot = async (): Promise<void> => {
    const held = loombot;
    if (!held) return;
    try {
      await loombotIn?.write(new TextEncoder().encode("\u0003"));
    } catch { /* its stdin is already gone */ }
    const gone = await Promise.race([
      held.status.then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), 15_000)),
    ]);
    if (!gone) {
      try {
        held.kill("SIGTERM");
      } catch { /* already gone */ }
    }
    await held.status.catch(() => {});
    loombot = undefined;
    loombotIn = undefined;
  };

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
    await stopLoombot();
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

    cloud = startCannedModel({ appDir: HERE + "app", appName: "rig" });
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

    // THE PTY, THE WORKDIR AND THE ISOLATED HOME ARE ALL IN `spawnLoombot` ABOVE, because the machine has to be
    // startable a second time in the same run (see the tab-comes-back case below).
    spawnLoombot();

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
    const view: Chrome = await launchChrome();
    chrome = view;
    await setCookie(view, {
      name: m[1],
      value: m[2],
      domain: ".loombot.ai",
      path: "/",
      secure: true,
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
      `cookie ${m[1]} planted for .loombot.ai (Xiaohu's session is never read or used)`,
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
    await until(view, "location.host === 'loombot.ai'", {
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

    // ── 4a. THE THIRD TAB ON ONE MACHINE (card t20261103-162746-54c1). Opt-in, because it opens two more real
    // tabs and then waits up to two minutes on the page's own asking cadence.
    //
    // THE QUESTION IS THE DESIGN: "the full-map question is not loombot's to answer - the relay already knows the
    // real socket count". So the tab past the ceiling must be refused by the RELAY with 4006 and its account-page advice,
    // NEVER with "the device ended this session" (a terminal sentence loombot used to buy with a `drop` frame),
    // and a slot that frees must bring it back without a reload. The count is `MAX_CLIENT_SOCKETS_PER_DEVICE`'s
    // (three since 2026-11-08), so the rig admits three tabs and refuses the fourth.
    if (has("--third-tab")) {
      const third = await thirdTab({
        chrome: view,
        // THE RELAY'S ORIGIN, off the section the bind wrote: this case runs BEFORE the account's Connect has
        // minted `ticketUrl`, and it needs the origin rather than a ticket - every tab asks for its own ticket.
        relay: new URL(section.url).origin,
        // THE ACCOUNT'S OWN CONNECT DOOR, ONCE PER TAB: each tab needs a ticket of its own, and a fresh tab has
        // no lease (it lives in sessionStorage, which is that tab's). This is the press a person makes for a
        // second tab, done by the rig because the rig is the hands.
        connect: async () => {
          const again = await fetch(`${ORIGIN}/account/devices/${encodeURIComponent(device)}/use`, {
            method: "POST",
            headers: { cookie: `loom_acct=${m[2]}` },
            redirect: "manual",
          });
          const to = again.headers.get("location") ?? "";
          if (again.status !== 303 || to === "") {
            throw new Error(`Connect for another tab answered ${again.status} with no location`);
          }
          return to;
        },
        machineLines: () => transcript.clean,
        evidence,
      });
      // THE READINGS GO INTO THE STEP'S OWN LINES, so a failed run still prints them: `third.evidence` is the
      // whole of what this case says, and `third.readings` is in the step's report when the step passes.
      step(6.5, "four tabs on one machine: the fourth gets 4006 and comes back when a slot frees", [
        ...third.evidence,
      ]);
      if (!third.ok) {
        throw new Error(
          "the fourth tab did not behave: " + JSON.stringify(third.readings).slice(0, 1200),
        );
      }
    }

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
      body: JSON.stringify({ text: "start the rig app" }),
    });
    const session = await created.json() as { ok?: boolean; id?: string; reason?: string };
    if (!session.ok || !session.id) {
      throw new Error("loombot refused a session: " + (session.reason ?? "?"));
    }
    const sessionId = session.id;
    // **AND THE FIRST MESSAGE IS SENT THE WAY A PAGE SENDS ONE** (2026-10-22, card t20261022-043219-09eb).
    // `POST /apis/sessions` creates the row and delivers nothing now — that is what lets a first message carry a
    // picture — so the turn that registers the app is started on the session's own socket, with the cookie the
    // browser already holds. Waiting for an app after only the POST waits for a turn nobody asked for: measured
    // here, `the canned model was asked 0 time(s)`.
    await sendFirstMessage(port, loombotCookie, sessionId, "start the rig app");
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

    // ── 6b. A FIRST MESSAGE WITH A PICTURE, ON THE EDGE'S PICKER (card t20261022-043219-09eb). Opt-in,
    // because it is a different question from the app panel's. The tab is ON THE PICKER at this moment —
    // Connect landed it there and step 7 is what sends it on to a session — so this is the one window in
    // which the page has no session in it, which is exactly the state the card is about.
    let firstMessage: Record<string, unknown> | null = null;
    let servedClient: Record<string, unknown> | null = null;
    if (has("--first-message")) {
      // **A DEPLOYED CLIENT IS NOT THE TREE'S CLIENT, AND THE GAP IS THE POINT OF THIS SWITCH** (2026-10-22):
      // the edge serves the bundle it was released with, so `--first-message` measures what a person is running
      // TODAY and `--first-message-tree` serves this checkout's bundle in its place (CDP `Fetch`), which is how
      // a change under `client/` is measured end to end BEFORE anybody deploys it.
      let substituted: (() => number) | null = null;
      if (has("--first-message-tree")) {
        const served = await serveClientFromTree(view, REPO);
        servedClient = { url: served.url, bytes: served.bytes };
        substituted = served.served;
      }
      const repro = await firstMessageOnPicker({
        chrome: view,
        relay: new URL(ticketUrl).origin,
        panel: new URL(ticketUrl).origin + new URL(ticketUrl).pathname.replace(/\/+$/, ""),
        work,
        home,
        port,
        loombotCookie: loombotCookieValue,
        evidence,
        modelBodies: () => cloud?.bodies() ?? [],
      });
      firstMessage = repro.readings as Record<string, unknown>;
      // **HOW MANY SCRIPTS THE BROWSER ACTUALLY TOOK FROM THIS TREE**, read AFTER the scenario: zero would mean
      // the run measured the DEPLOYED client while believing it measured the tree's, which is the one thing this
      // switch must not do.
      if (servedClient !== null) {
        servedClient.substituted = substituted?.() ?? 0;
      }
      const readings = repro.readings as {
        machine?: { newSessions?: string[] };
        agent?: { turnsCarryingTheProbe?: Array<Record<string, unknown>> };
        control?: Record<string, unknown>;
      };
      const turns = readings.agent?.turnsCarryingTheProbe ?? [];
      steps.push({
        n: 61,
        name: "a first message with a picture, on the edge's new-session page",
        ok: repro.ok,
        evidence: [
          `the picker pasted and pressed: session(s) ${
            JSON.stringify(readings.machine?.newSessions ?? [])
          }`,
          `what the AGENT was given, carrying the probe: ${JSON.stringify(turns)}`,
          `the no-picture control: ${JSON.stringify(readings.control?.requests ?? null)}`,
          ...repro.evidence,
        ],
      });
      say(
        "6b/8 a picture pasted on the new-session page",
        `session(s) ${JSON.stringify(readings.machine?.newSessions ?? [])}; the agent was handed ` +
          `${turns.length} turn(s) carrying the probe: ${JSON.stringify(turns)}`,
      );
    }

    const relayOrigin = new URL(ticketUrl).origin;
    // THE PANEL'S OWN ADDRESS, OFF THE TICKET'S PATH: `<relay>/server/<id>`, no trailing slash. A session is
    // below it (`/session/<id>`), and the picker IS it - the bare `/s/<id>` and `/client/` are not addresses
    // this edge serves any more (2026-11-16).
    const panel = relayOrigin + new URL(ticketUrl).pathname.replace(/\/+$/, "");
    // ── 7. OPEN THE APP IN THE PANEL, and take the picture.
    // THE TICKET'S TAB CLAIMS THE LEASE AND KEEPS IT IN sessionStorage, which is per ORIGIN — so the session
    // page is the relay's own `/server/<id>/session/<id>` on the same origin, in the same tab.
    await navigate(view, panel + "/session/" + encodeURIComponent(sessionId), {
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
        if (text.toLowerCase().indexOf("rig app") < 0) return null;
        const t = d.getElementById("token");
        const resources = performance.getEntriesByType("resource")
          .map((e) => e.name).filter((n) => n.indexOf("/app/") >= 0);
        return { src: f.src, text: text.slice(0, 160), token: t ? t.textContent : "", resources };
      })()`,
      { what: "the app's own page inside the frame", timeoutMs: 45_000 },
    );
    await new Promise((r) => setTimeout(r, 500));
    const shot = evidence + "/app-panel.png";
    const bytes = await screenshot(view, shot);
    // AND THE SAME PATH ASKED OF THE MACHINE ITSELF, which is the half a `blob:` URL cannot show: the
    // app's page at `/session/<session>/app/<name>/` on loombot's own port, with the token spliced into the bytes.
    const machinePath = `/session/${encodeURIComponent(sessionId)}/app/rig/`;
    const direct = await fetch(`http://127.0.0.1:${port}${machinePath}`, {
      headers: { cookie: loombotCookieValue },
    });
    const directBody = await direct.text();
    const spliced = /loomApp\s*=/.test(directBody);
    step(7, "the app panel open, an app's own page in the frame", [
      `the machine serves ${machinePath} → ${direct.status}, ` +
      `${spliced ? "with the token spliced" : "WITH NO TOKEN (not a loombot-served app page)"}`,
      `the page fetched those bytes over its own tunnel socket and handed the frame ` +
      `${frameInfo.src.slice(0, 46)}… (a blob: URL — NOT a path, which is the trap)`,
      `the app's own words in the frame: "${frameInfo.text.slice(0, 60)}…"`,
      `the token loombot spliced: ${frameInfo.token}`,
      `screenshot ${shot} (${bytes} bytes)`,
    ]);

    // ── 7a. THE TAB THAT WAS ALREADY OPEN (card t20261029-022715-5649). Opt-in, because it kills the machine
    // twice and waits for it twice — a minute of measurement rather than a step of the app panel's run. It runs
    // AFTER step 7 because it RESTARTS loombot, and a restarted loombot has no apps registered (the agent that
    // registered them is gone): the app panel's step has to be measured on the machine that has them.
    //
    // THE QUESTION IT ASKS IS THE OWNER'S: "现在我经常会去一个已经打开的tab会连不上，需要我刷新". The tab is
    // real, the socket is the relay's, the machine is this rig's own loombot — and the only thing faked is the
    // hiding (see `tab_comes_back.ts`, which says exactly what it emulates and what it does not).
    let tabComesBackReadings: Record<string, unknown> | null = null;
    if (has("--tab-comes-back")) {
      // **THE DEPLOYED CLIENT IS NOT THIS TREE'S** (`--first-message-tree`'s note, the same mechanism): the edge
      // serves the bundle it was released with, so a change under `client/` is invisible to a run that does not
      // substitute it. The DOCUMENT stays the deployed one — only the script is replaced — so `location.origin`
      // is still the relay's and the socket still goes to the real thing.
      let substituted: (() => number) | null = null;
      if (has("--tab-tree")) {
        const served = await serveClientFromTree(view, REPO);
        substituted = served.served;
      }
      const repro = await tabComesBack({
        chrome: view,
        relay: relayOrigin,
        session: sessionId,
        device,
        evidence,
        stopMachine: stopLoombot,
        repairPairing: async () => {
          // THE BROWSER'S SESSION IN THE MACHINE IS IN MEMORY, so the one this run paired with died with the
          // first loombot. One navigate to the pairing page is the door a person uses; the machine already holds a
          // device key, so it usually signs the browser in without a code.
          const cookies = async (): Promise<string> => {
            const r = await view.cdp.send("Network.getCookies", {
              urls: [`http://127.0.0.1:${port}/`],
            });
            const jar =
              (r.result as { cookies?: Array<{ name: string; value: string }> })?.cookies ?? [];
            return jar.map((c) => c.name + "=" + c.value).join("; ");
          };
          const landed = async (): Promise<boolean> => {
            try {
              await until(
                view,
                `location.pathname === "/" && !!document.getElementById("in")`,
                { what: "the panel after pairing", timeoutMs: 15_000 },
              );
              return true;
            } catch {
              return false;
            }
          };
          // THE OLD COOKIE GOES FIRST: a stale session is what the machine answers 401 to.
          await view.cdp.send("Network.clearBrowserCookies", {});
          await navigate(view, `http://127.0.0.1:${port}/pairing`, { timeoutMs: 30_000 });
          if (await landed()) {
            loombotCookieValue = await cookies();
            return "the restarted machine signed the browser in with the device key it already held";
          }
          const mark = transcript.raw.length;
          const line = await transcript.waitFrom(
            mark,
            /phone login: code \d{6}/,
            "the restarted loombot's pairing code",
            30_000,
          );
          const code = line.match(/code (\d{6})/)?.[1] ?? "";
          if (code === "") {
            throw new Error("the restarted loombot printed no six-digit code: " + line);
          }
          await fill(view, "#digits", code);
          await pressSelector(view, "#go");
          if (!await landed()) {
            throw new Error("the pairing page refused the restarted machine's code");
          }
          loombotCookieValue = await cookies();
          return "re-paired with the restarted machine, code ······, and its cookie is the one the teardown uses";
        },
        startMachine: async () => {
          // THE LINE MUST BE A NEW ONE: a restarted loombot says `relay: connected` again, and a search from the
          // top of the transcript would match the first machine's line and return before this one started.
          const mark = transcript.raw.length;
          spawnLoombot();
          return await transcript.waitFrom(
            mark,
            /relay: connected/,
            "a restarted loombot's relay: connected",
            120_000,
          );
        },
      });
      tabComesBackReadings = repro.readings;
      if (substituted) tabComesBackReadings.substituted = substituted();
      steps.push({
        n: 61,
        name: "a tab that was already open comes back by itself, with no reload",
        ok: repro.ok,
        evidence: repro.evidence,
      });
      say(
        "7a/8 the tab that was already open",
        (repro.ok ? "ok — " : "FAILED — ") + repro.evidence.slice(0, 2).join("; "),
      );
    }

    // ── 7a-bis. THE TAB THAT WAS LOCKED AWAY (the owner, 2026-10-29). Opt-in, because it waits REAL minutes:
    // a lock longer than `CLIENT_LEASE_MS` (15 min) is the step no run tonight crossed, and the tab is frozen
    // rather than merely hidden so its timers stop — which is what a locked phone or a shut lid is.
    //
    // "现在我离开relay页面，锁屏一段时间再回来，还会出现连不上的情况吗？" and, after a screenshot, "不只是消息发不出去，
    // 页面内容也是过时的". So each case records BOTH sockets, a send typed the instant the tab is back, a second
    // one 20 s later, and when the panel's rows become fresh again (the machine's list is changed behind the
    // frozen tab's back, so staleness is measured rather than assumed).
    let lockReadings: Record<string, unknown> | null = null;
    if (has("--lock-comes-back")) {
      // THIS TREE'S BUNDLE, the same mechanism and for the same reason as `--tab-tree`: the edge serves the
      // release it was deployed with, so a change under `client/` is invisible without this.
      let substituted: (() => number) | null = null;
      if (has("--lock-tree")) {
        const served = await serveClientFromTree(view, REPO);
        substituted = served.served;
      }
      // `name:awaySeconds:restartAfterSeconds:dial[:open]` — `open` is the case this card is about: the tab is
      // left VISIBLE AND CONNECTED for the whole idle, with no lock at all, so nothing but the page's own clock
      // can renew the credential. The restart is where inside the idle the machine is signalled, and `dial`
      // adds one forced dial at the end.
      const lockCases = (flag("--lock-cases") ??
        "short:120,open:960::dial,long:1200,restart:1200:300")
        .split(",")
        .map((spec) => {
          const [name, lock, restart, dial, how] = spec.split(":");
          return {
            name,
            freezeMs: Math.round(Number(lock) * 1000),
            open: how === "open",
            restartAtMs: restart === undefined || restart === ""
              ? null
              : Math.round(Number(restart) * 1000),
            forcedDial: dial === "dial",
          };
        });
      const repro = await lockComesBack({
        chrome: view,
        relay: relayOrigin,
        panel,
        session: sessionId,
        evidence,
        port,
        // READ LIVE, FROM THE BROWSER, AT THE MOMENT THE MUTATION NEEDS IT: loombot's door session is minutes
        // long and the value captured at pairing was answering 401 twenty minutes later, which silently turned
        // a staleness measurement into no measurement at all (measured 2026-10-29, cases long + restart).
        loombotCookie: async () => {
          const r = await view.cdp.send("Network.getCookies", {
            urls: [`http://127.0.0.1:${port}/`],
          });
          const jar = (r.result as { cookies?: Array<{ name: string; value: string }> })?.cookies ??
            [];
          return jar.map((c) => c.name + "=" + c.value).join("; ");
        },
        // THE MACHINE IS ENDED WITH A SIGNAL AND ITS PID IS RECORDED. ^C through the pty is what a person's
        // restart is and it is the only form that takes the `script` child with it (a SIGTERM to the wrapper
        // can leave deno dialled in, and two loombots on one device key replace each other at the relay).
        killMachine: async () => {
          const pid = loombot?.pid ?? -1;
          await stopLoombot();
          return "pid " + String(pid) + " ended with ^C (SIGINT through the pty)";
        },
        startMachine: async () => {
          const mark = transcript.raw.length;
          spawnLoombot();
          return await transcript.waitFrom(
            mark,
            /relay: connected/,
            "a restarted loombot's relay: connected",
            120_000,
          );
        },
        repairPairing: async () => {
          const cookies = async (): Promise<string> => {
            const r = await view.cdp.send("Network.getCookies", {
              urls: ["http://127.0.0.1:" + port + "/"],
            });
            const jar =
              (r.result as { cookies?: Array<{ name: string; value: string }> })?.cookies ?? [];
            return jar.map((c) => c.name + "=" + c.value).join("; ");
          };
          const landed = async (): Promise<boolean> => {
            try {
              await until(
                view,
                `location.pathname === "/" && !!document.getElementById("in")`,
                { what: "the panel after pairing", timeoutMs: 15_000 },
              );
              return true;
            } catch {
              return false;
            }
          };
          await view.cdp.send("Network.clearBrowserCookies", {});
          await navigate(view, `http://127.0.0.1:${port}/pairing`, { timeoutMs: 30_000 });
          if (await landed()) {
            loombotCookieValue = await cookies();
            return "the restarted machine signed the browser in with the device key it already held";
          }
          const mark = transcript.raw.length;
          const line = await transcript.waitFrom(
            mark,
            /phone login: code \d{6}/,
            "the restarted loombot's pairing code",
            30_000,
          );
          const code = line.match(/code (\d{6})/)?.[1] ?? "";
          if (code === "") {
            throw new Error("the restarted loombot printed no six-digit code: " + line);
          }
          await fill(view, "#digits", code);
          await pressSelector(view, "#go");
          if (!await landed()) {
            throw new Error("the pairing page refused the restarted machine's code");
          }
          loombotCookieValue = await cookies();
          return "re-paired with the restarted machine (code ······)";
        },
        cases: lockCases,
      });
      lockReadings = repro.readings;
      if (substituted) lockReadings.substituted = substituted();
      steps.push({
        n: 62,
        name: "a tab locked away for longer than the client lease comes back by itself",
        ok: repro.ok,
        evidence: repro.evidence,
      });
      say(
        "7a-bis/8 the tab that was locked away",
        (repro.ok ? "ok — " : "FAILED — ") + repro.evidence.join("; "),
      );
    }

    // ── 7b. AN IMAGE PASTED, THEN THE CLIENT REFRESHED (card t20261022-030939-c6a3). Opt-in, because it is a
    // different question from the app panel's and it waits a minute to ask half of it.
    let uploadReadings: unknown = null;
    if (has("--upload")) {
      const repro = await uploadAcrossRefresh({
        chrome: view,
        sessionId,
        port,
        loombotCookie: loombotCookieValue,
        evidence,
        rig,
      });
      uploadReadings = repro.readings;
      steps.push({
        n: 70,
        name: "an image pasted, then the page REFRESHED: the picture still came down the tunnel",
        ok: repro.ok,
        evidence: repro.evidence,
      });
      say(
        "7b/8 image pasted, then refreshed",
        (repro.ok ? "ok — " : "FAILED — ") +
          (String(repro.readings.why ?? "the picture came down the tunnel")),
      );
    }

    // ── 7c. THE SETTINGS CLOSE, MEASURED ON THE RELAY'S SESSION PAGE (card t20261024-110104-aa28).
    // Opt-in, because it is a measurement and not a step of the app-panel run: the scroll the reader had,
    // the transcript's top NODE, the settings control's state, and whether the browser navigated - read
    // before and after one open and one close, on the deployment (`--settings-probe`) or on this tree's
    // bundle served in its place (`--settings-tree`).
    let settingsClose: unknown = null;
    if (has("--settings-probe")) {
      let substituted: (() => number) | null = null;
      if (has("--settings-tree")) {
        const served = await serveClientFromTree(view, REPO);
        substituted = served.served;
      }
      const probe = await settingsCloseOnRelay({
        chrome: view,
        relay: relayOrigin,
        panel,
        session: sessionId,
        evidence,
      });
      settingsClose = probe.readings as Record<string, unknown>;
      if (substituted) (settingsClose as Record<string, unknown>).substituted = substituted();
      steps.push({
        n: 71,
        name: "the settings close on the relay's session page: scroll, node, button, navigation",
        ok: probe.ok,
        evidence: probe.evidence,
      });
      say(
        "7c/8 the settings close on the relay",
        (probe.ok ? "ok — " : "FAILED — ") +
          JSON.stringify((probe.readings.after ?? {}) as Record<string, unknown>).slice(0, 400),
      );
    }

    // ── 7d. A VISIT BEGINS ON THE CONVERSATION (card t20261025-022128-31f0). Opt-in, because it is a
    // measurement rather than a step: the doors a person opens a session by — the address, a reload, a row
    // in the session list — and the two halves of the state they must not confuse, on the machine's own
    // page AND on the relay's, in a 390x844 window (the phone the report came from).
    //
    // IT NEEDS A SECOND SESSION, with no app of its own: the row this measurement switches away to, which is
    // the only way to see "a switch is not a put-away" (come back and the frame is as you left it). It is
    // created the way the picker creates one, and nothing is sent to it — a session with an empty
    // conversation is exactly what a row press has to land on.
    let frameVisit: unknown = null;
    if (has("--frame-visit")) {
      const other = await (async () => {
        const r = await fetch(`http://127.0.0.1:${port}/apis/sessions`, {
          method: "POST",
          headers: { cookie: loombotCookieValue, "content-type": "application/json" },
          body: JSON.stringify({ text: "a second session: the row to switch away to" }),
        });
        const body = await r.json().catch(() => ({})) as { ok?: boolean; id?: string };
        if (!body.ok || !body.id) throw new Error(`a second session was refused: ${r.status}`);
        return body.id;
      })();
      const visit = await frameVisitOnBothHomes({
        chrome: view,
        machine: `http://127.0.0.1:${port}`,
        relay: relayOrigin,
        device,
        session: sessionId,
        other,
        evidence,
        tree: REPO,
        apps: async () => {
          const r = await fetch(
            `http://127.0.0.1:${port}/session/${encodeURIComponent(sessionId)}/apps`,
            {
              headers: { cookie: loombotCookieValue },
            },
          );
          const body = await r.json().catch(() => ({})) as {
            apps?: Array<Record<string, unknown>>;
          };
          return (body.apps ?? []).map((a) => ({
            name: a.name,
            reveal: a.reveal,
            version: a.version,
          }));
        },
      });
      frameVisit = visit.readings;
      steps.push({
        n: 72,
        name: "a visit begins on the conversation, on both homes",
        ok: visit.ok,
        evidence: visit.evidence,
      });
      const checks = (visit.readings.checks ?? []) as Array<{ name: string; ok: boolean }>;
      say(
        "7d/8 a visit begins on the conversation",
        (visit.ok ? "ok — " : "FAILED — ") +
          `${checks.filter((c) => c.ok).length}/${checks.length} checks`,
      );
    }

    // ── 7e. WHAT THE BROWSER IS ON AFTER A SESSION IS DELETED (the owner, 2026-11-06). Opt-in, because it ends
    // the run's session: it creates one of its own, opens it on the edge, and DELETES it, which is the act under
    // measurement. The deployment is what a person runs unless `--delete-session-tree` says to serve this
    // tree's bundle in its place.
    let deleteSession: unknown = null;
    if (has("--delete-session")) {
      let substituted: (() => number) | null = null;
      if (has("--delete-session-tree")) {
        const served = await serveClientFromTree(view, REPO);
        substituted = served.served;
      }
      const walk = await deleteSessionOnRelay({
        chrome: view,
        relay: relayOrigin,
        device,
        port,
        loombotCookie: loombotCookieValue,
        evidence,
      });
      deleteSession = walk.readings;
      if (substituted) {
        (deleteSession as Record<string, unknown>).substituted = substituted();
      }
      steps.push({
        n: 73,
        name: "the page after a delete: the address and the document",
        ok: walk.ok,
        evidence: walk.evidence,
      });
      say(
        "7e/8 the page after a delete",
        (walk.ok ? "ok — " : "FAILED — ") +
          String((walk.readings.after as { url?: string } | undefined)?.url ?? "?"),
      );
    }

    await Deno.writeTextFile(evidence + "/loombot.log", transcript.text());
    await Deno.writeTextFile(
      evidence + "/report.json",
      JSON.stringify(
        {
          port,
          rig,
          steps,
          device,
          session: sessionId,
          apps,
          upload: uploadReadings,
          firstMessage,
          settingsClose,
          frameVisit,
          deleteSession,
          tabComesBack: tabComesBackReadings,
          servedClient,
          frame: {
            src: frameInfo.src,
            machinePath,
            directStatus: direct.status,
            spliced,
            text: frameInfo.text,
            token: frameInfo.token,
          },
        },
        null,
        2,
      ),
    );
    console.log("\nEVIDENCE " + shot);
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
    if (chrome) {
      console.error(
        "[rig] and the browser's profile, kept with it (removeProfile is not called on this path): " +
          chrome.profile,
      );
    }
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

  // **AND THE BROWSER'S PROFILE, WHICH IS THE OTHER HALF OF A RIG'S 250 MB.** `<rig>/home` stopped
  // re-downloading the Deno cache above; this is the 133-146 MB Chrome leaves in `loom-browser-rig-*` and
  // that NOTHING removed — `launchChrome` makes it, `stop()` only kills the process. It goes here, AFTER
  // `teardown()` has closed Chrome (the profile is written to until then), and only on the paths that are
  // not keeping evidence: a FAILED run exits through the `catch` above and keeps it, deliberately, and
  // `--keep` keeps it too.
  if (!keep && chrome) {
    const gone = await chrome.removeProfile();
    console.log(
      gone
        ? "[rig] torn down; the browser's profile removed " + chrome.profile
        : "[rig] the browser's profile was NOT removed: " + chrome.profile,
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
