/**
 * `channel.ts`: THE APP CHANNEL, written once.
 *
 * An app's channel is everything that happens between a loom app's MCP server and loomd — and it is the
 * same in every app, because loomd is the same. It was implemented TWICE (`app_mcp.ts`, the rules engine;
 * `viewer_mcp.ts`, the file viewer) and the cost was paid per PROTOCOL CHANGE rather than per app: the
 * reconnect-on-clean-close fix, the `say why the socket closed` plumbing and the `notifyWhenIdle` flip each
 * had to be made in two files in one evening (`tracking:one-channel-two-apps`, which carries the
 * line-for-line measurement). This module is the fix: a protocol change is now one edit here.
 *
 * ## What is IN, and it is exactly what both copies duplicated
 *
 *     registration with loomd         `POST /app/register` — what it wants, and what re-registering means
 *     the one socket, and `?player`   the credential registration handed back; a wrong one is a plain 401
 *     the page's own credential       `?cred`, presented by the PAGE — loomd mints and injects it; see
 *                                     THE PAGE CONTRACT below, which is the other half of this socket
 *     clean close vs abnormal         1000 = the last browser left, reconnect ANYWAY; anything else = the ladder
 *     whether anyone is LOOKING       a page's frame says yes; loomd's last-browser-left close says no,
 *                                     until a page speaks again — `watching()`, which `live()` cannot answer
 *     the retry / backoff ladder      bounded, then `app/closed`, because nothing may outlive interest in it
 *     the idle FACTS                  loomd's `reason` verbatim, and WHETHER the owner is announced to
 *     the run-dir log                 one sink, and the only place the layout is spelled
 *     graceful unmount                `player_left`, `close(1000, "player unmounted")`, and the write tail
 *     closing itself (`close`)        notify WHY, unmount, `/app/unregister`, exit — a convenience, not contract
 *
 * ## What is OUT, and must stay out: WHETHER THE AGENT IS ASKED, WHEN, AND ABOUT WHAT
 *
 * That is the app MODEL, and the two callers answer it differently on purpose — `app_mcp` is rules-driven
 * (a browser event goes to `rules.ts`, which answers it or declares it a decision), the viewer is
 * agent-driven (its `show` tool pushes bytes and the page is read-only). So this module has no opinion
 * about tools, no opinion about state, and no opinion about idleness: `notifyWhenIdle` is a CALLER's flag,
 * the module reports the fact and pushes the notification only if it was asked to. The asset manifest is
 * the caller's too — walking a directory is `app_mcp`'s layout convention, not loomd's.
 *
 * ## THE PAGE CONTRACT — the half of the socket this module does not implement, and could not
 *
 * Above is the SERVER half: registration, `?player`, the retry ladder. The other half is the page's: the
 * two rules below are written in the app's own `app.js` — so they are documented here, beside the protocol
 * they belong to, and they are carried with their comments intact in `example/app.js` and
 * `example-ttt/app.js`. Copy one of those. The third thing the page needs is not the app's to write (below).
 *
 * Two rules, and both exist for ONE reason: the day a page is served from ITS OWN ORIGIN (publishing —
 * `tracking:app-publication-and-the-portal`), the session cookie is not sent, nothing same-origin resolves,
 * and the page still has to reach this channel.
 *
 *   * THE SOCKET IS DERIVED from `location.protocol` + `location.host` and NEVER from `location.origin`:
 *     `origin` reads `"null"` in a document with an OPAQUE origin and a socket URL built from it throws
 *     before anything is sent. `protocol` and `host` are facts of the page's own URL, they survive that,
 *     and while loomd serves the page the page IS at loomd — which is why no host is spelled in the app.
 *   * THE TOKEN IS PRESENTED as `?cred=` — `window.loomApp.token`, placed in the `index.html` loomd serves
 *     for this app (`loomd/routes.ts`, `appPageSnippet`). Neither the app nor its server ever sees this
 *     token: it belongs to the registration, and it is the reason a BROWSER socket needs no cookie. Absent
 *     or wrong is the same plain 401 a wrong `?player` gets.
 *
 * AND THE REDIAL IS NOT THE APP'S TO WRITE. Until 2026-10-10 the PAGE half of this socket had no retry of
 * its own (board `t20261010-030308-caf2`): a dropped socket stayed dropped until a human reloaded the tab,
 * so every app said "the channel closed. Reload when loom is back." over a channel that was often one dial
 * away from being back — seen most on a phone (iOS silently kills a backgrounded page's socket) and gone
 * after "switch to another app and back", which reloads the frame and dials once. The ladder, the
 * hidden-page rule and the give-up all live in the injected line (`loomd/routes.ts`, `appPageSnippet`,
 * job 3), so an app WRITES NOTHING for this and an app written before the fix gets it too. What it means for
 * an app is only what `open` and `close` now mean: `open` fires on EVERY dial that succeeds — re-send your
 * `ready` there, and clear whatever you said when you were told the channel was gone (the file viewer
 * already un-greys there) — and `close` means THE HOST HAS STOPPED TRYING, which is when "reload when loom
 * is back" is the truth instead of a shrug. A close the APP asked for is passed through, never redialled.
 *
 * A page also must not reach into `parent` or loomd's document: that compiles while the frame is
 * same-origin and stops compiling the day it is not. The one thing that needs the parent — shutting loomd's
 * app menu when the person clicks inside the page — is done by the same injected line, which posts
 * `{type:"loom/panel-dismiss"}` to the parent.
 * Everything here is closures over one channel's state, so a caller may destructure
 * (`const { reply, toolResult } = ch`) without losing anything: no method reads `this`.
 */

/** A registration manifest: relative path -> text, or bytes as base64. What `/app/register` wants. */
export type Manifest = Record<string, string | { base64: string }>;
export type Rec = Record<string, unknown>;
/** Where a line goes when something looks wrong: the run-dir log file, and stderr as well. */
export type LogSink = (...parts: unknown[]) => void;

const enc = new TextEncoder();

// ── the log: one place that spells the layout ────────────────────────────────────────────────────────

/**
 * WHERE AN APP'S LOG IS: `$TMPDIR/loom-<kind>-<app>.log`.
 *
 * `$TMPDIR` is the RUN DIRECTORY loom gives every process it starts, so an app's log lands beside the
 * session that mounted it and goes away with it. `kind` is the server's own word for itself
 * (`app-mcp`, `viewer`) because one workspace can mount several apps and a human greps for the one that
 * is misbehaving. A caller with a `--log` flag passes that instead; this is only the default, and it is
 * the one that the SKILLs document.
 */
export function logFile(kind: string, app: string): string {
  return (Deno.env.get("TMPDIR") ?? ".").replace(/\/$/, "") + "/loom-" + kind + "-" + app + ".log";
}

/**
 * A log sink on one file. Neither write can be allowed to throw: a log that cannot be written must not
 * take a channel down with it, and stderr is kept at `<agent>/mcp/<server>/stderr` at best and dropped
 * at worst, so the file is the one a human can rely on.
 */
export function openLog(file: string): LogSink {
  return (...parts: unknown[]): void => {
    const text = parts.map((p) => typeof p === "string" ? p : Deno.inspect(p)).join(" ");
    const line = "[" + new Date().toISOString() + "] " + text + "\n";
    try {
      Deno.writeTextFileSync(file, line, { append: true });
    } catch { /* a log that cannot be written must not take the channel down */ }
    try {
      Deno.stderr.writeSync(enc.encode(line));
    } catch { /* ditto */ }
  };
}

/**
 * STDOUT IS THE PROTOCOL — so nothing may print to it.
 *
 * The stdio spec says a server MUST NOT write anything to stdout that is not an MCP message, and one
 * stray `console.log` kills the channel quietly. Every console verb is rebound to the log, and a caller
 * does this BEFORE it imports anything that could print (for `app_mcp` that is the app's own `rules.ts`,
 * which is written by a model and prints while it is being debugged).
 */
export function captureConsole(log: LogSink): void {
  for (const k of ["log", "info", "warn", "debug", "trace", "dir", "error"] as const) {
    (console as unknown as Record<string, unknown>)[k] = (...a: unknown[]) => log(...a);
  }
}

// ── the bridge: the only thing a channel is told about the world ─────────────────────────────────────

export interface Bridge {
  url: string;
  token: string;
}

/**
 * `LOOM_BRIDGE_URL` and `LOOM_BRIDGE_TOKEN`, which loom puts in every MCP server's environment
 * (`loom/session.ts`, at the mount site). The token is the SERVER's, not its agent's: it reaches
 * `/app/register` and `/app/unregister` and nothing else, and it stops working the moment loom closes
 * this connection — which is also what takes the app away.
 *
 * EMPTY MEANS THERE IS NOBODY TO REGISTER WITH, and a caller checks that itself: what to say about it
 * is a usage message listing that program's own flags.
 */
export function bridgeFromEnv(): Bridge {
  return {
    url: Deno.env.get("LOOM_BRIDGE_URL") ?? "",
    token: Deno.env.get("LOOM_BRIDGE_TOKEN") ?? "",
  };
}

// ── the notifications this protocol owns ─────────────────────────────────────────────────────────────

/**
 * THE LAST BROWSER LEFT — and the channel is still up, which is why this is not `app/closed`.
 *
 * A method name is rendered to the agent as text (`loom/session.ts` pushes `<method> <params>`), so
 * calling this `closed` would be a lie the agent then acts on: it would stop an app whose human is making
 * coffee. `idle` says what is true — nobody is watching, everything still works, and the decision to stop
 * is the agent's. SENT ONLY TO AN APP THAT ASKED (`notifyWhenIdle` below).
 */
export const NOTIFY_IDLE = "notifications/app/idle";
/**
 * THE APP IS OVER, and `by` says who ended it. ONE method and ONE shape for every app, so an agent reads
 * the same sentence whichever app it started (`tracking:closing-an-app`):
 *
 *     by: "channel"   loomd went away and the retries ran out. The process is still running, holding
 *                     nothing, so the agent is told unconditionally — not opt-in, because it is the end.
 *     by: "user"      a PERSON pressed the app's own close control (`close()` below). Sent BEFORE the exit.
 *     by: "agent"     the agent asked the app to end itself (an `app_mcp` rule answering its action).
 *
 * `{app, by, reason, text, ...}`: `reason` is the app's own words for WHY (the button, the rule), `text`
 * the sentence a model reads, and an app may add fields of its own (the viewer names the file, and whether
 * unsaved edits were discarded). This notice says WHY; that the process exited is loom's to report, not
 * the app's (loom reporting any MCP server's exit is separate work, and nothing here depends on it).
 */
export const NOTIFY_CLOSED = "notifications/app/closed";

/** What loomd says when it does not know why the last browser went. */
const LAST_BROWSER_LEFT = "the last browser left";

/** The idle FACTS, which is all this module has: no advice, and nothing about what the app is for. */
interface IdleFacts {
  app: string;
  browsers: 0;
  /** True, always: an `app/idle` is pushed AFTER the redial, so it cannot claim a channel that is down. */
  live: true;
  /** loomd's own words (`loomd/serve.ts`, `leavingReason`), verbatim — never this module's paraphrase. */
  reason: string;
}

/** Who ended an app: see NOTIFY_CLOSED. */
type ClosedBy = "channel" | "user" | "agent";

interface ClosedFacts {
  app: string;
  by: ClosedBy;
  /** Only on `by: "channel"`, where it is true: no browser can be reached. */
  browsers?: 0;
  /**
   * WHY. For `channel`, what the last attempt failed with (the close code, or the refused handshake); for
   * `user` and `agent`, the app's own words — "the Close button", "the Quit button".
   */
  reason: string;
}

/** Options on `close()`. Every one has the default a person-pressed close button wants. */
interface CloseOptions {
  /** Who asked. Default "user": `close` exists for the app's own close control. */
  by?: ClosedBy;
  /** Extra fields for the notification's params — app facts beside `{app, by, reason, text}`. */
  data?: Rec;
  /** The sentence a model reads, when the app has more to say than `closedText` (the viewer names the file). */
  text?: string;
  /** False: exit WITHOUT notifying. For an app whose close is not news (say so in its SKILL). Default true. */
  notify?: boolean;
  /** The caller's own tail, awaited after the unregister and before the exit (`app_mcp`'s state file). */
  flush?: () => Promise<unknown>;
}

/** Options on one registration: what loomd is told beyond the app's name and its bytes. */
export interface RegisterOptions {
  /**
   * PUT THIS IN FRONT OF THE HUMAN NOW — and FALSE by default, which is the half that matters.
   *
   * loomd counts reveals per app and a page acts on the count MOVING (`loomd/registered.ts`,
   * `loomd/web.ts` `drawTabs`, `loom/worker/types.ts` `AppRegistration.reveal`), so this is the one bit
   * that distinguishes an agent pushing new bytes from a PERSON having asked to see something. An app that
   * re-registers on every move must not open the panel; an app answering "show me this file" must.
   * The channel carries the flag and has no opinion about when it is true — that is the caller's.
   *
   * THE TWO CALLERS' ANSWERS: `app_mcp.ts` sets it on its FIRST registration (starting an app is somebody
   * wanting to see it; `--no-reveal` opts out) and on `publish({reveal: true})`, never on a plain publish or
   * a `--watch` cycle. The file viewer sets it on every `show({path})` and not at boot.
   */
  reveal?: boolean;
  /**
   * THE TAB LABEL — display only; the app NAME stays the id and the URL. STICKY: a title given here is
   * sent on every later registration too, until another replaces it (`""` goes back to the name), so an
   * app that re-registers on every move does not lose it. Renaming an app is THIS, never a new name: the
   * same bytes under a new title keep loomd's version, so an open panel is relabelled and not reloaded.
   */
  title?: string;
}

/** What loomd handed back, and what a caller could not have worked out for itself. */
export interface Registration {
  id: string;
  /** The tab label loomd stored (trimmed), when there is one. */
  title?: string;
  version: number;
  /** The page URL, so a human can open it without asking anybody. */
  page: string;
  socket: string;
  player: string;
}

/**
 * The default wording of an `app/idle`. A caller may replace it — the viewer names the FILE nobody is
 * looking at, `app_mcp` names where the state is saved — but whatever replaces it carries the same four
 * things, because they are what the agent decides on: WHO is idle, WHY in loomd's words, that the channel
 * is STILL UP, and the verb that stops it.
 */
export function idleText(f: IdleFacts): string {
  return 'app "' + f.app + '": nobody is looking at it. Why, in loomd\'s words: "' + f.reason +
    '". (loomd can name a DELIBERATE panel switch, because the panel is the thing that does it; a ' +
    'closed tab, a reload and a crashed page announce nothing and arrive as "no viewers left".) ' +
    "The channel is STILL UP — already reconnected, so if the human comes back the app works and " +
    'you will hear about it. Call stopWorker("' + f.app + '") if you do not expect them back.';
}

/**
 * The default wording of an `app/closed`. For `channel`: what failed, and the one verb left worth calling.
 * For `user`/`agent`: who closed it and why, and that there is nothing left to stop — the tab is gone and
 * the server exits right after this line; starting it again is the only verb.
 */
export function closedText(f: ClosedFacts): string {
  if (f.by !== "channel") {
    return 'app "' + f.app + '" was closed by ' + (f.by === "user" ? "the user" : "you") + " (" +
      f.reason +
      "): its tab is gone and its server exits now, so there is nothing to stop. Start it " +
      "again if it is wanted.";
  }
  return 'app "' + f.app + '": its channel is gone (' + f.reason + '). Call stopWorker("' + f.app +
    '").';
}

/**
 * THREE, not for ever: a process reconnecting to a loomd that is gone is precisely the thing that outlives
 * interest in the app. When they run out the agent hears about it and can stop it — a channel that cannot
 * reach its page is worth nothing and should not be kept.
 *
 * **WHAT THREE DIALS CAN AND CANNOT DO, because "should they be longer?" is the obvious next question
 * (2026-10-10).** They ride out a socket that died under a loomd that is STILL THERE — an abnormal drop of a
 * connection whose registration is alive. They do NOT bring an app back from a loomd that was REPLACED, and
 * no number of attempts would: this socket redials with the credential `/app/register` handed back, a
 * registration lives in that process's memory and nowhere else (`loomd/registered.ts`: the player credential
 * and the page token "die with the registration"), and loomd's shutdown tears down the MCP servers of every
 * agent (`loomd/serve.ts`, `registry.closeAll`) — so after a restart there is no registration, no valid
 * credential, and no app process left to dial at all. Every dial is then the plain 401 `tests/channel_test.ts`
 * records, which is also exactly what a wrong `?player` looks like. The recovery is the `app/closed`
 * notification below: the agent mounts the app again — a NEW registration, a new version and a fresh page —
 * and that is why the page's own message, once ITS ladder has run out, is "reload when loom is back" rather
 * than a lie. An unbounded ladder here would buy nothing and would keep a process alive for a conversation
 * nobody is having, which is the thing this comment has always been about.
 */
export const MAX_RETRIES = 3;
/**
 * BOUNDED, and this is the trap `tests/authed.ts` records: a REFUSED handshake looks exactly like a slow
 * one — the socket simply never opens — so an unbounded wait for `open` hangs for ever on a 401.
 */
export const HANDSHAKE_MS = 5_000;
/** 250ms, 500ms, 1s: long enough for a loomd that is restarting, short enough that nobody waits. */
export function backoffMs(attempt: number): number {
  return 250 * Math.pow(2, attempt);
}

export interface ChannelInit {
  /** The app NAME: the id, the URL, and what the agent addresses. The tab shows it unless `title` is set. */
  app: string;
  /** The first registration's tab label (see RegisterOptions.title, which can change it later). */
  title?: string;
  log: LogSink;
  /**
   * The app's browser assets, READ AGAIN on every registration — boot, and every re-publish. A function
   * rather than a value because that is what re-registering MEANS: the caller decides what the bytes are
   * (a directory walk, a rendered view held in memory) and loomd swaps them atomically.
   */
  files: () => Manifest | Promise<Manifest>;
  /** One frame from a browser, raw. What it means is the caller's whole business. */
  onFrame?: (text: string) => void | Promise<void>;
  /**
   * **POLICY, AND THE MODULE NEVER DECIDES IT**: does this app's owner want to be woken when the last
   * browser leaves? A boolean, or a thunk for a caller that learns the answer after construction (that is
   * `app_mcp`, which reads `notifyWhenIdle` out of the app's `rules.ts`).
   *
   * Absent means NO, and the default is the point: loomd's panel shows one app at a time, so every tab
   * switch closes an app's socket, and three notifications reached one agent in one evening because a
   * human was reading files in one app and playing a game in another. THE RECONNECT IS NOT CONDITIONAL
   * ON THIS — `do not tell my agent` is not `go away`.
   */
  notifyWhenIdle?: boolean | (() => boolean);
  /** What to log after `nobody is looking` when the app did NOT ask: how to change that, in its terms. */
  idleHint?: string;
  idleText?: (f: IdleFacts) => string;
  closedText?: (f: ClosedFacts) => string;
  /** Defaults to the environment loom mounted this server with. */
  bridge?: Bridge;
  /**
   * Where MCP messages go. Defaults to this process's stdout, which is the protocol; a test passes a
   * collector instead, and being able to is why the channel can be asserted without spawning a server.
   */
  out?: { write(p: Uint8Array): Promise<number> };
  maxRetries?: number;
  handshakeMs?: number;
  /** How `close()` ends the process. Defaults to `Deno.exit`; a test passes a recorder. */
  exit?: (code: number) => void;
}

/**
 * One app's channel. Methods only — the mutable state is closed over, because two channels in one process
 * (a test, or an app that grows a second page) must not share a socket by accident.
 */
export interface Channel {
  readonly app: string;
  /**
   * HAND THE APP TO loomd and take back the page URL, the socket and the credential.
   *
   * Called at boot, and AGAIN for every re-publish: a running app replaces its own bytes without the
   * channel going anywhere (loomd swaps the assets atomically, bumps the version and tells every open
   * page). A re-registration mints a fresh player credential, which the next `connect()` uses — so the old
   * one is revoked by this call and by nothing else.
   *
   * THROWS if loomd refuses (the size cap, a name it will not serve, no index.html). Nothing changed when
   * it does: loomd validates the whole manifest before it swaps anything.
   */
  register(opts?: RegisterOptions): Promise<Registration>;
  /** Open the player socket, and keep it open for the life of the process. Safe to call twice. */
  connect(): void;
  /** Is there a socket to loomd right now? What every `live` field an agent reads comes from. */
  live(): boolean;
  /**
   * IS A BROWSER LOOKING? `undefined` until this channel has anything to go on, then TRUE once a page
   * has sent it a frame, and FALSE once loomd says the last browser left and nothing has spoken since.
   *
   * `live()` cannot answer this one, and the two facts are different: the socket to loomd stays up (and
   * redials within milliseconds) while nobody at all is on the page, so an app that wants to say "nobody
   * is watching" has to report what loomd last told it rather than guess. A page's FIRST FRAME is the
   * only positive signal there is — loomd announces departures and never arrivals.
   */
  watching(): boolean | undefined;
  page(): string;
  version(): number;
  socket(): string;
  /** Broadcast to every BROWSER on this app. False means there was no channel to send it on. */
  toBrowsers(action: string, data?: Rec): boolean;
  send(msg: unknown): void;
  reply(id: unknown, result: unknown): void;
  /** A tool failure goes in the RESULT with `isError`, not as a JSON-RPC error: that is the spec. */
  toolResult(id: unknown, text: string, isError?: boolean): void;
  /** Wake the agent. The only path from this process to a model. */
  notify(method: string, params: Rec): void;
  /** Everything written to stdout has landed. */
  tail(): Promise<void>;
  /**
   * Stop, and TELL THE PAGE WHY — then wait for the write tail, so nothing the agent was told is lost.
   *
   * A socket that simply vanishes leaves a page rendering a live app that answers nothing, so the farewell
   * comes first and the close frame is queued after it. Bounded: a half-dead socket must not hold up a
   * stop. It does NOT exit the process — the caller has its own tail to flush (state, in `app_mcp`'s case)
   * and owns the exit. Two signals arriving together get ONE farewell and the same promise.
   */
  unmount(why: string): Promise<void>;
  unmounting(): boolean;
  /**
   * END THE APP FROM INSIDE — what an app's own Close / Quit button calls. A convenience, not contract: to
   * loom an app is an MCP server it starts and stops, and this is only the app choosing to stop itself.
   *
   * In this order, and the order is the point:
   *
   *     1. notify   NOTIFY_CLOSED `{app, by, reason, text, ...data}` — FIRST, while stdout is still read:
   *                 the agent must hear WHY before the process is gone (`opts.notify: false` skips it)
   *     2. unmount  `player_left` to every page, then the socket closes 1000 — the page says so honestly
   *     3. unregister  `POST /app/unregister`: the TAB LEAVES THE STRIP, as when the agent stops a server
   *     4. flush    the write tail, then the caller's `opts.flush`
   *     5. exit(0)
   *
   * A failed unregister is logged and the exit goes ahead: the process ending takes the app with it anyway,
   * and a close button that leaves the process running because loomd hiccuped is worse. Idempotent: a
   * second call returns the first's promise.
   */
  close(reason: string, opts?: CloseOptions): Promise<void>;
}

/**
 * Build one channel. Nothing happens until `register()`: a caller registers BEFORE it answers the MCP
 * handshake, so the app exists the moment `startWorker.mcp` returns, and connects only AFTER it, because a
 * notification pushed before the client transport settles races it and the first thing lost would be the
 * first thing the user did.
 */
export function channel(init: ChannelInit): Channel {
  const app = init.app;
  const log = init.log;
  const out = init.out ?? Deno.stdout;
  const bridge = init.bridge ?? bridgeFromEnv();
  const maxRetries = init.maxRetries ?? MAX_RETRIES;
  const handshakeMs = init.handshakeMs ?? HANDSHAKE_MS;
  const wantsIdle: () => boolean = typeof init.notifyWhenIdle === "function"
    ? init.notifyWhenIdle
    : () => init.notifyWhenIdle === true;
  const idleWords = init.idleText ?? idleText;
  const closedWords = init.closedText ?? closedText;
  const exit = init.exit ?? ((code: number) => Deno.exit(code));

  /** Filled in by registration, and by nothing else. */
  let socket = "";
  let player = "";
  let page = "";
  let version = 0;
  let appId = app;
  // The tab label, sticky across registrations (RegisterOptions.title). "" means none: the tab shows the name.
  let title = init.title ?? "";

  let ws: WebSocket | undefined;
  let connecting = false;
  let stopping = false;
  let stopped: Promise<void> | undefined;
  /**
   * A pending `app/idle` — the last browser left, and the agent is told AFTER the socket is back.
   *
   * The order is the point, and a test caught it: pushed at close time, the notification says the channel
   * is still up while `live()` still answers false for the millisecond the redial takes — so an agent that
   * checks before acting is told two different things and stops a working app. Deferred, the push cannot
   * lie; and if the redial never succeeds the ladder sends `app/closed` instead, which is then the truth.
   */
  let announceIdle = false;
  /** Why loomd closed us, carried across the redial so the deferred push keeps loomd's own words. */
  let idleReason = LAST_BROWSER_LEFT;
  /** What loomd last said about who is looking, plus whether anything has spoken since: `watching()`. */
  let watching: boolean | undefined;

  // ONE writer for stdout, serialized. `JSON.stringify` cannot emit a raw newline, which is the other half
  // of the stdio spec: a message MUST NOT contain an embedded one.
  let writeTail: Promise<unknown> = Promise.resolve();
  function send(msg: unknown): void {
    const line = JSON.stringify(msg) + "\n";
    writeTail = writeTail.then(() => out.write(enc.encode(line)))
      .catch((e) => log("stdout write failed:", e));
  }
  function reply(id: unknown, result: unknown): void {
    send({ jsonrpc: "2.0", id, result });
  }
  function toolResult(id: unknown, text: string, isError = false): void {
    // A JSON OBJECT goes as `structuredContent` too, which loom hands the agent as `data` — so
    // `(await workers.<app>.state()).data.count` needs no JSON.parse. MCP requires that field to be an
    // object, which is why an array or a scalar stays text only.
    let data: unknown;
    try {
      const v = JSON.parse(text);
      if (v && typeof v === "object" && !Array.isArray(v)) data = v;
    } catch { /* prose */ }
    reply(id, {
      content: [{ type: "text", text }],
      isError,
      ...(data !== undefined && !isError ? { structuredContent: data } : {}),
    });
  }
  function notify(method: string, params: Rec): void {
    send({ jsonrpc: "2.0", method, params });
    log("notified", method, JSON.stringify(params));
  }
  const tail = async (): Promise<void> => {
    await writeTail;
  };

  function toBrowsers(action: string, data: Rec = {}): boolean {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify({ action, data }));
    return true;
  }

  async function register(opts: RegisterOptions = {}): Promise<Registration> {
    if (opts.title !== undefined) title = opts.title;
    const files = await init.files();
    const res = await fetch(bridge.url + "/app/register", {
      method: "POST",
      headers: { "content-type": "application/json", "X-Loom-Token": bridge.token },
      body: JSON.stringify({
        name: app,
        files,
        reveal: opts.reveal === true,
        ...(title ? { title } : {}),
      }),
    });
    const body = await res.json().catch(() => ({})) as {
      ok?: boolean;
      error?: string;
      id?: string;
      title?: string;
      version?: number;
      url?: string;
      socket?: string;
      player?: string;
    };
    if (!body.ok) throw new Error(body.error ?? "/app/register answered HTTP " + res.status);
    socket = body.socket ?? socket;
    player = body.player ?? player;
    page = body.url ?? page;
    version = body.version ?? version;
    appId = body.id ?? appId;
    log(
      "registered app=" + app + " id=" + appId + " version=" + version +
        " files=" + Object.keys(files).length + (opts.reveal ? " reveal=true" : "") +
        (title ? " title=" + JSON.stringify(title) : "") +
        " page=" + page,
    );
    return {
      id: appId,
      ...(body.title ? { title: body.title } : {}),
      version,
      page,
      socket,
      player,
    };
  }

  /**
   * Open the player socket.
   *
   * The credential is whatever REGISTRATION handed back: minted by loomd per registration, held in memory
   * and written nowhere. The way to revoke it is to stop the server, which takes the app with it.
   */
  function connect(attempt = 0): void {
    // ALREADY OPEN is the third reason to do nothing: a second socket would deliver every browser frame
    // twice and leak the first (`tests/channel_test.ts`, "connect() on an open channel").
    if (stopping || connecting || ws?.readyState === WebSocket.OPEN) return;
    connecting = true;
    (async () => {
      // Read at dial time, not at construction: a re-publish mints a new credential and the next dial
      // must use it.
      const url = socket + (socket.includes("?") ? "&" : "?") + "player=" +
        encodeURIComponent(player);
      const sock = new WebSocket(url);
      const open = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), handshakeMs);
        sock.addEventListener("open", () => {
          clearTimeout(timer);
          resolve(true);
        }, { once: true });
        sock.addEventListener("error", () => {
          clearTimeout(timer);
          resolve(false);
        }, { once: true });
      });
      connecting = false;
      if (!open) {
        try {
          sock.close();
        } catch { /* never opened */ }
        return retry(attempt, "handshake refused or timed out (a wrong ?player is a plain 401)");
      }
      ws = sock;
      log("player socket open:", socket);
      if (announceIdle) {
        // NOW, with the socket open: the last browser left, and the channel is demonstrably still here.
        announceIdle = false;
        const facts: IdleFacts = { app, browsers: 0, live: true, reason: idleReason };
        notify(NOTIFY_IDLE, { ...facts, text: idleWords(facts) });
      }
      sock.addEventListener("message", (ev) => {
        // A FRAME FROM A PAGE is the only positive word there is on whether anyone is looking.
        watching = true;
        void init.onFrame?.(String(ev.data));
      });
      sock.addEventListener("close", (ev) => {
        ws = undefined;
        if (stopping) return;
        log("player socket closed:", ev.code, ev.reason);
        // WE DIAL BACK IN, WHATEVER THE CODE. A clean 1000 is the case that changed, and this is the bug
        // it fixes: A RETURNING BROWSER FOUND A DEAD APP, and nothing could tell anybody.
        //
        // loomd closes the sockets that are left when THE LAST BROWSER LEAVES (`loomd/serve.ts`: "no
        // viewers left"), cleanly, with 1000. A channel that took that as "do not dial back in" sat there
        // notified and dead, so the next browser to open the page got a working-LOOKING app whose clicks
        // reached nobody — and the agent had no socket left to be told that on. Measured by USING it: four
        // stop-and-restart cycles in twenty minutes, one per tab that was closed. An idle socket costs
        // nothing; a dead app that looks alive costs the user everything.
        //
        // THE LADDER STAYS, for the case it was written for: an ABNORMAL close is loomd going away or
        // restarting, where the route may not be there yet. That is now the whole difference between the
        // codes — the old difference, "a clean 1000 means stay down", is gone.
        if (ev.code === 1000) {
          // THE LAST BROWSER LEFT, in loomd's own words for exactly that: `watching()` can now say NO
          // without guessing, and it stays NO until a page speaks again.
          watching = false;
          idleReason = ev.reason || LAST_BROWSER_LEFT;
          // OPT-IN, and this is the line that decides: an app that did not ask is not a turn spent. The
          // reconnect below is NOT conditional — a returning browser must find a live app either way.
          announceIdle = wantsIdle();
          if (!announceIdle) {
            // THE DEPARTURE IS REPORTED EVEN WHEN IT IS NOT NOTIFIED, and this line is the whole of what a
            // departure produces for an app that did not ask. `tests/app_viewer_test.ts` asserts the phrase
            // "not notifying the agent" off the viewer's log, because a silence that is a DECISION and a
            // silence that is a bug look identical from outside.
            log(
              "nobody is looking (" + idleReason + ") — not notifying the agent; redialling.",
              init.idleHint ?? "",
            );
          }
          // Straight back in rather than onto the ladder: nothing failed, and the app must be alive BEFORE
          // the next browser arrives, not after its first click has been dropped. The agent is told when
          // the socket is back, so the push and a `live` reading cannot disagree.
          connect();
        } else {
          // A FRESH LADDER: this socket OPENED, so the dial that made it succeeded and the count starts
          // again. Carrying `attempt` here left a channel that survived one outage on its third dial with
          // no retries at all for the next (`tests/channel_test.ts`, "a second outage").
          retry(0, "socket closed with " + ev.code + " " + (ev.reason || "no reason"));
        }
      });
    })().catch((e) => {
      connecting = false;
      retry(attempt, e instanceof Error ? e.message : String(e));
    });
  }

  /** A few retries, then tell the agent and stop trying. */
  function retry(attempt: number, why: string): void {
    if (stopping) return;
    if (attempt >= maxRetries) {
      log("giving up after", attempt, "attempts:", why);
      const facts: ClosedFacts = { app, by: "channel", browsers: 0, reason: why };
      notify(NOTIFY_CLOSED, { ...facts, text: closedWords(facts) });
      return;
    }
    const ms = backoffMs(attempt);
    log("reconnecting in", ms + "ms:", why);
    setTimeout(() => connect(attempt + 1), ms);
  }

  function unmount(why: string): Promise<void> {
    if (stopped) return stopped;
    stopping = true;
    stopped = (async () => {
      log("shutting down:", why);
      const sock = ws;
      if (sock && sock.readyState === WebSocket.OPEN) {
        toBrowsers("player_left", { app, reason: why });
        const gone = new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1_000);
          sock.addEventListener("close", () => {
            clearTimeout(timer);
            resolve();
          }, { once: true });
        });
        // The close frame is queued AFTER the farewell, so the page gets both in order; the wait is
        // bounded because a half-dead socket must not hold up a stop.
        sock.close(1000, "player unmounted");
        await gone;
      }
      await tail();
    })();
    return stopped;
  }

  let closing: Promise<void> | undefined;
  function close(reason: string, opts: CloseOptions = {}): Promise<void> {
    if (closing) return closing;
    closing = (async () => {
      const by = opts.by ?? "user";
      log("closing itself, by " + by + ":", reason);
      if (opts.notify !== false) {
        const facts: ClosedFacts = { app, by, reason };
        notify(NOTIFY_CLOSED, {
          ...(opts.data ?? {}),
          ...facts,
          text: opts.text ?? closedWords(facts),
        });
        // ON STDOUT BEFORE ANYTHING ELSE HAPPENS: a notice still queued when the process exits is lost.
        await tail();
      }
      await unmount(reason);
      try {
        const res = await fetch(bridge.url + "/app/unregister", {
          method: "POST",
          headers: { "content-type": "application/json", "X-Loom-Token": bridge.token },
          body: JSON.stringify({ name: app }),
        });
        const body = await res.json().catch(() => ({})) as { ok?: boolean; error?: string };
        if (!body.ok) log("unregister refused:", body.error ?? "HTTP " + res.status);
        else log("unregistered app=" + app);
      } catch (e) {
        log("unregister failed:", e instanceof Error ? e.message : String(e));
      }
      await tail();
      if (opts.flush) await opts.flush();
      exit(0);
    })();
    return closing;
  }

  return {
    app,
    register,
    connect: () => connect(),
    live: () => ws?.readyState === WebSocket.OPEN,
    watching: () => watching,
    page: () => page,
    version: () => version,
    socket: () => socket,
    toBrowsers,
    send,
    reply,
    toolResult,
    notify,
    tail,
    unmount,
    unmounting: () => stopping,
    close,
  };
}
