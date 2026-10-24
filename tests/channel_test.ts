import { assert, assertEquals } from "@std/assert";
import { happensWithin, sleep, until } from "./poll.ts";
import {
  backoffMs,
  channel,
  MAX_RETRIES,
  NOTIFY_CLOSED,
  openLog,
} from "../loom/library/building-a-loom-app/channel.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * `channel.ts`: THE APP CHANNEL PROTOCOL, asserted ONCE.
 *
 * Every claim in this file used to be asserted per APP — the clean-close reconnect and the departure call
 * in `app_mcp_test.ts`, the same two again through the file viewer — which is the duplication of the two
 * protocol has one test, and an app's own tests are free to be about what the app IS: rules, tools, state.
 *
 * **THIS TEST COULD NOT EXIST BEFORE, and that is the point of the extraction.** `app_mcp.ts` is a PROGRAM
 * — it parses argv, imports a rules module and reads stdin at top level — so the only way to reach its
 * channel was to spawn it with a rules file, an app directory and a state path, and then infer the
 * protocol from what came out of its stdout. Here the channel is a VALUE: the socket is real, loomd is a
 * fake route on loopback, and the MCP stream is a collector rather than a process's stdout.
 *
 * What the three tests pin, in the module's own vocabulary:
 *
 *   a CLEAN close      1000 is loomd saying the last browser left. Dial straight back in, CALL the caller
 *                      at that moment, and write loomd's `reason` into the log VERBATIM. Nothing goes to
 *                      the agent: the notice that used to is deleted, and no shipped app had asked for it.
 *   the OPT-IN          a channel that passes no hook comes back anyway, which is the half that is not
 *                      optional, and is not woken either way.
 *   an ABNORMAL close  anything else is loomd going away: the bounded ladder, and then `app/closed`.
 *
 * The fake route is deliberately not loomd: what it must get right is the SHAPE — a registration that
 * hands back a socket and a credential, a `?player` it checks, and a player socket it can close with a
 * code of its choosing. loomd tells no client how a peer's socket ended, so only a route you control can
 * tell a clean 1000 from a process that vanished, and that distinction is what this module turns on.
 */

const APP = "probe";

interface Fake {
  port: number;
  /** Every socket that authenticated as the player, in order. A redial is a second entry. */
  players: WebSocket[];
  /** Handshakes turned away with a plain 401 — a wrong credential, or a loomd that is not there. */
  refused: number;
  registrations: { name: string; files: string[]; title?: string }[];
  /** False: the route answers 401 to everything, which is what a loomd that went away looks like. */
  up: boolean;
  /** How each player socket ended, as the ROUTE saw it — the unmount's own close code included. */
  closes: { code: number; reason: string }[];
  closePlayers(code: number, reason: string): void;
  /**
   * A frame as a BROWSER sends it — down the player socket, which is the only path a page has. `reply` is
   * loomd's correlation id for a page's `fetch` (`app_channel.ts` `appCall`), and it is echoed back on
   * everything the app says while handling that frame.
   */
  frame(event: string, data?: Record<string, unknown>, reply?: string): void;
  /** Every `POST /app/unregister`, with what the MCP stream held at that moment (set by `rig`). */
  unregistered: { name: string; notesBefore: number }[];
  notesNow: () => number;
  /**
   * Every frame the channel sent down a player socket — what a browser would have received. `rev` is
   * kept because it is on EVERY one of them: the app's state version (card t20261024-061042-9b1e).
   */
  frames: { action: string; data?: Record<string, unknown>; rev?: number; parts?: string[] }[];
  stop(): Promise<void>;
}

/** The bridge and the app route on one loopback port: `POST /app/register`, then `GET .../ws?player=`. */
function fakeLoomd(credential: string): Fake {
  const f = {
    port: 0,
    players: [],
    refused: 0,
    registrations: [],
    up: true,
    closes: [],
    unregistered: [],
    frames: [],
    notesNow: () => 0,
  } as unknown as Fake;
  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: (a) => (f.port = a.port) },
    async (req) => {
      const u = new URL(req.url);
      if (u.pathname === "/app/register" && req.method === "POST") {
        if (!req.headers.get("X-Loom-Token")) {
          return Response.json({ ok: false, error: "no token" }, { status: 403 });
        }
        const body = await req.json() as {
          name?: string;
          files?: Record<string, unknown>;
          title?: string;
        };
        f.registrations.push({
          name: String(body.name),
          files: Object.keys(body.files ?? {}).sort(),
          // Only when sent, so a registration without one reads exactly as it did before titles existed.
          ...(body.title !== undefined ? { title: body.title } : {}),
        });
        return Response.json({
          ok: true,
          id: body.name,
          version: f.registrations.length,
          url: "http://127.0.0.1:" + f.port + "/a/w1/app/" + APP + "/",
          socket: "ws://127.0.0.1:" + f.port + "/a/w1/app/" + APP + "/ws",
          player: credential,
        });
      }
      if (u.pathname === "/app/unregister" && req.method === "POST") {
        const body = await req.json() as { name?: string };
        f.unregistered.push({ name: String(body.name), notesBefore: f.notesNow() });
        return Response.json({ ok: true, was: true });
      }
      if (!u.pathname.endsWith("/app/" + APP + "/ws")) {
        return new Response("not found", { status: 404 });
      }
      // A WRONG `?player` IS A PLAIN 401, and so is a route that is not serving this app any more. The
      // module cannot tell them apart and must not try: both are a handshake that never opens.
      if (!f.up || u.searchParams.get("player") !== credential) {
        f.refused++;
        return new Response("unauthorized", { status: 401 });
      }
      const { socket, response } = Deno.upgradeWebSocket(req);
      socket.onopen = () => f.players.push(socket);
      socket.onmessage = (ev) => f.frames.push(JSON.parse(String(ev.data)));
      socket.onclose = (ev) => f.closes.push({ code: ev.code, reason: ev.reason });
      return response;
    },
  );
  f.closePlayers = (code, reason) => {
    for (const p of f.players) if (p.readyState === WebSocket.OPEN) p.close(code, reason);
  };
  f.frame = (event, data = {}, reply = undefined) => {
    const line = JSON.stringify(reply === undefined ? { event, data } : { event, data, reply });
    for (const p of f.players) if (p.readyState === WebSocket.OPEN) p.send(line);
  };
  f.stop = async () => {
    for (const p of f.players) {
      try {
        p.close();
      } catch { /* already gone */ }
    }
    await server.shutdown();
  };
  return f;
}

/** The MCP stream, collected instead of written to a process's stdout. */
function collector() {
  const dec = new TextDecoder();
  let text = "";
  const frames = () =>
    text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as Record<string, unknown>);
  return {
    write(p: Uint8Array): Promise<number> {
      text += dec.decode(p);
      return Promise.resolve(p.length);
    },
    frames,
    /** Everything the owning agent would have woken for. */
    notes: () => frames().filter((fr) => typeof fr.method === "string"),
    raw: () => text,
  };
}

interface Rig {
  fake: Fake;
  out: ReturnType<typeof collector>;
  ch: ReturnType<typeof channel>;
  log: () => Promise<string>;
  stop: () => Promise<void>;
}

/**
 * A registered, connected channel on a fake loomd.
 *
 * @param extra one overridable seam, and no more: a test that ends the app itself passes an `exit`.
 *              THERE IS NO CALLER HOOK TO PASS ANY MORE. The departure used to be handed to the caller —
 *              the parameter `notifyWhenIdle`, a boolean or a thunk — and that parameter is deleted
 *              (2026-10-20) with the refusal it backed up; see the CLEAN-close test below.
 */
async function rig(
  extra: { exit?: (code: number) => void } = {},
): Promise<Rig> {
  const dir = await scratchDir("loom-channel-");
  const credential = "c0ffee" + Math.random().toString(16).slice(2);
  const fake = fakeLoomd(credential);
  await until("the fake route to listen", () => fake.port > 0, () => "never bound");
  const out = collector();
  const ch = channel({
    app: APP,
    log: openLog(dir + "/channel.log"),
    bridge: { url: "http://127.0.0.1:" + fake.port, token: "fake-bridge-token" },
    files: () => ({ "index.html": "<h1>probe</h1>" }),
    out,
    ...extra,
  });
  fake.notesNow = () => out.notes().length;
  const reg = await ch.register();
  assertEquals(fake.registrations, [{ name: APP, files: ["index.html"] }]);
  // The three things a channel could not have worked out for itself, and it was TOLD all three.
  assertEquals(reg.player, credential, "the credential is loomd's, minted per registration");
  assertEquals(reg.version, 1);
  assert(reg.page.endsWith("/app/" + APP + "/"), reg.page);
  ch.connect();
  // A ROUTE ACCEPTING A SOCKET AND A CHANNEL BEING UP ARE TWO EVENTS, IN THIS ORDER, and only the second
  // is what `live()` answers: it is `ws?.readyState === WebSocket.OPEN`, and `ws` is assigned inside the
  // CLIENT's `open` handler -- a loopback round trip and an event loop turn AFTER the route wrote its 101.
  // So the wait has to be the CHANNEL's own event, not the route's list of sockets. An assertion read off
  // the route's list splices the poll's tick into that window and reads false whenever the tick lands
  // inside it: measured on this machine, file alone, 5 red in 14 runs at the default 10ms cadence -- and
  // the window is single-digit milliseconds, so a SHORTER cadence makes it worse, not better (at
  // `everyMs: 1` the reading was false in 13 of 32 rig calls, against 1 of 64 at the default).
  // THE INVARIANT, and it is not symmetric: the route seeing the socket HAPPENS BEFORE the channel is
  // live. Nothing bounds the other direction, so "is it up?" is a thing to WAIT FOR, never to read.
  await until("the route to accept the player socket", () => fake.players.length === 1, out.raw);
  await until("the channel to complete its own handshake", () => ch.live(), out.raw);
  return {
    fake,
    out,
    ch,
    log: () => Deno.readTextFile(dir + "/channel.log").catch(() => "(no log)"),
    stop: async () => {
      await ch.unmount("the test is over");
      await fake.stop();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    },
  };
}

/**
 * A CLEAN 1000 IS THE LAST BROWSER LEAVING: ONE LINE IN THE LOG, and the channel dials straight back in.
 *
 * Two claims, and they are separate. **The reconnect** is the bug that shipped and had to be fixed twice: a
 * channel that took 1000 as "do not dial back in" sat there dead, so the next page load got a
 * working-LOOKING app whose clicks reached nobody.
 *
 * AND NOTHING ELSE HAPPENS AT THAT MOMENT: no notification goes to the agent (NO shipped app ever asked for
 * one), and nothing is called back into the app — a page's state gates nothing (SKILL.md, the page contract,
 * rule 6). So what is left of a departure is the log line, which carries loomd's `reason` VERBATIM: a
 * deliberate panel switch is the one cause anything can honestly name, and the line says so rather than
 * inventing one.
 */
Deno.test("channel: a CLEAN close is the last browser leaving — one line in the log, and it dials back in", async () => {
  const r = await rig();
  try {
    r.fake.closePlayers(1000, "the panel switched to another app");
    await until("the redial", () => r.fake.players.length === 2, r.out.raw);
    await until("the channel to be live on the new socket", () => r.ch.live(), r.out.raw);

    // THE REASON IS NOT LOST WITH THE NOTIFICATION: it is in the log, in loomd's own words.
    const log = await r.log();
    assert(
      log.includes("the last page left (the panel switched to another app)"),
      "loomd's words, verbatim, where a human looks: " + log,
    );
    // AND THE ARRIVAL OF THAT FACT is what `watching` answers, which is all the agent can ask for now.
    assertEquals(r.ch.watching(), false, "nothing has spoken since the last browser left");

    // NO NOTICE, EVER: this is the whole of what a departure produces, and the waiting IS the assertion.
    assertEquals(
      await happensWithin(() => r.out.notes().length > 0, 400),
      false,
      "there is no notice to send on a departure: " + r.out.raw(),
    );
    // **AND NOTHING IS HANDED TO THE APP**. `wantsIdle()` — the parameter named `notifyWhenIdle`, whose
    // answer decided `notifications/app/idle` and, after that push was deleted, dropped the viewer's stale
    // dirty flag — used to be CALLED here, exactly once per departure. It is deleted (2026-10-20) with the
    // `show` refusal it backed up, so what is left of this moment is the log line asserted above and the
    // redial: there is no hook left for a test to count, which is why the count is gone rather than zero.

    // GRACEFUL UNMOUNT, which the route sees as the code it is documented to send.
    await r.ch.unmount("player unmounted by the test");
    await until("the route to see the unmount close", () => r.fake.closes.length === 2, r.out.raw);
    assertEquals(r.fake.closes[1], { code: 1000, reason: "player unmounted" });
    assert(!r.ch.live(), "and nothing dials back in after an unmount");
  } finally {
    await r.stop();
  }
});

/**
 * IS ANYONE LOOKING — the fact an app cannot work out for itself, and the one `live()` cannot answer.
 *
 * `live` is about the socket to loomd, and that stays UP while nobody is on the page: the channel redials
 * within milliseconds of the last browser leaving (the test above). So "nobody is watching" can only be
 * reported as what loomd last SAID, never guessed. Two signals, one direction each — a page's FRAME is the
 * only positive word there is, because loomd announces departures and never arrivals, and a clean 1000
 * close is loomd saying the last browser left — and before either, the answer is `undefined`: UNKNOWN,
 * which is not the same as NO.
 */
Deno.test("channel: `watching` is a page's word, then loomd's — and unknown until one of them speaks", async () => {
  const r = await rig();
  try {
    assertEquals(
      r.ch.watching(),
      undefined,
      "nothing has spoken to this channel and nobody has said a browser left",
    );
    r.fake.frame("hello");
    await until("the page's frame to arrive", () => r.ch.watching() === true, r.out.raw);
    // THE LAST BROWSER LEFT, in loomd's own words for it — and the channel dials straight back in, so
    // `live()` is true again while the answer to "is anyone looking?" is still no.
    r.fake.closePlayers(1000, "no viewers left");
    await until("loomd to say the last browser left", () => r.ch.watching() === false, r.out.raw);
    // LIVE IS PART OF THE CONDITION, not a separate assertion (see `rig`): the route sees a socket a
    // round trip BEFORE the channel can call itself live, so reading `live()` after a route-side wait
    // is a coin flip against the poll's tick. `live` is still NOT the answer to "is anyone looking",
    // which is the `watching()` immediately below.
    await until(
      "the redial to land, and the channel to be live on it",
      () => r.fake.players.length === 2 && r.ch.live(),
      r.out.raw,
    );
    assertEquals(r.ch.watching(), false, "and nothing has spoken since");
    // A RETURNING PAGE SPEAKS FOR ITSELF: the same first frame a page sends when it loads.
    r.fake.frame("hello");
    await until("the page to speak again", () => r.ch.watching() === true, r.out.raw);
  } finally {
    await r.stop();
  }
});

/**
 * THE RECONNECT IS NOT CONDITIONAL ON ANY OF IT, AND THE DEPARTURE IS REPORTED WHERE IT MATTERS.
 *
 * loomd's panel shows ONE app at a time, so every tab switch closes an app's socket: three notifications
 * once reached one agent in one evening because a human was reading files in one app and playing a game in
 * another, each one a turn spent to learn that somebody changed tabs. What a departure produces is ONE LINE
 * IN THE LOG, and the app comes back on its own.
 *
 * The log line with loomd's reason VERBATIM is the whole of what a caller is told, and it is asserted here
 * and in the clean-close test above.
 */
Deno.test("channel: a departure is reported in the log, hands the app nothing, and the channel comes back", async () => {
  const r = await rig();
  try {
    r.fake.closePlayers(1000, "the panel switched to another app");
    // The redial AND the channel being live on it -- see `rig` for why those are one condition:
    await until(
      "the redial to land, and the channel to be live on it",
      () => r.fake.players.length === 2 && r.ch.live(),
      r.out.raw,
    );
    // NO NOTICE, AND NO CALL: the waiting IS the assertion on the first half.
    assertEquals(
      await happensWithin(() => r.out.notes().length > 0, 400),
      false,
      "a closed tab must not wake an agent: " + r.out.raw(),
    );
    const log = await r.log();
    assert(
      log.includes("the last page left (the panel switched to another app)"),
      "the fact is still REPORTED, with loomd's reason, where a human looks: " + log,
    );
    // A RETURNING PAGE FINDS A LIVE APP: the departure closed nothing and the redial is already done.
    r.fake.frame("hello");
    await until("the page to speak again", () => r.ch.watching() === true, r.out.raw);
  } finally {
    await r.stop();
  }
});

/**
 * ANYTHING BUT 1000 IS loomd GOING AWAY: the bounded ladder, and then `app/closed`.
 *
 * The ladder is THREE attempts at 250/500/1000ms and then it stops trying, because a process reconnecting
 * to a loomd that is gone is precisely the thing that must not outlive interest in the app. The agent is
 * told once, with what the last attempt failed with, and `stopWorker` is the only verb left.
 *
 * The route answers 401 to every dial after the close, which is what a loomd that is not serving this app
 * looks like from here — and is the same thing a wrong `?player` looks like. That is why the module's own
 * words for a failed handshake name it.
 */
Deno.test("channel: an ABNORMAL close climbs the bounded ladder, then announces app/closed", async () => {
  const r = await rig();
  try {
    r.fake.up = false;
    const t0 = Date.now();
    r.fake.closePlayers(1011, "loomd went away");
    await until(
      "the ladder to run out and the agent to be told",
      () => r.out.notes().length === 1,
      () => r.out.raw() + "\nrefused: " + r.fake.refused,
      15_000,
    );
    const elapsed = Date.now() - t0;

    const n = r.out.notes()[0];
    const params = n.params as Record<string, unknown>;
    assertEquals(
      n.method,
      NOTIFY_CLOSED,
      "the channel is really gone, so this is not a departure notice",
    );
    assertEquals(params.app, APP);
    assertEquals(params.by, "channel", "one shape for every app/closed: who ended it");
    assertEquals(
      r.fake.refused,
      MAX_RETRIES,
      "three dials, all refused — and then it stopped, which is what BOUNDED means",
    );
    assert(
      String(params.reason).includes("handshake refused"),
      "it names what the last attempt failed with: " + params.reason,
    );
    const text = String(params.text);
    assert(text.includes('stopWorker("' + APP + '")'), "and the one verb left: " + text);
    assert(!r.ch.live(), "there is no socket, and the agent is not told there is");

    // THE LADDER IS THE LADDER: it waited out 250 + 500 + 1000ms of backoff before giving up, so a loomd
    // that is restarting gets found and nobody is kept waiting longer than that.
    const floor = backoffMs(0) + backoffMs(1) + backoffMs(2);
    assert(
      elapsed >= floor,
      "gave up after only " + elapsed + "ms, under the ladder's " + floor + "ms",
    );
    assert(elapsed < floor + 5_000, "took " + elapsed + "ms, which is not a bounded ladder");

    // AND IT REALLY STOPPED. A fourth dial would be the failure this bound exists to prevent, and it
    // would arrive after this window if the ladder were unbounded.
    const refusedThen = r.fake.refused;
    await sleep(1_200);
    assertEquals(r.fake.refused, refusedThen, "it kept dialling a loomd that is gone");
    assertEquals(r.out.notes().length, 1, "and it said so exactly once: " + r.out.raw());
  } finally {
    await r.stop();
  }
});

/**
 * THE LADDER RESETS WHEN A DIAL SUCCEEDS. It carried the attempt count across a successful open, so a
 * channel that rode out one loomd restart on its third dial had NO retries left for the next one: the
 * second abnormal close announced app/closed at once, without dialling at all.
 */
Deno.test("channel: a second outage gets the whole ladder, not what the first one left over", async () => {
  const r = await rig();
  try {
    await until("the first player socket", () => r.fake.players.length === 1, () => r.out.raw());
    // Outage one: refused twice, then loomd is back for the third dial.
    r.fake.up = false;
    r.fake.closePlayers(1011, "loomd restarting");
    await until(
      "two refused dials",
      () => r.fake.refused === 2,
      () => "refused " + r.fake.refused,
      10_000,
    );
    r.fake.up = true;
    await until(
      "the redial to land",
      () => r.fake.players.length === 2 && r.ch.live(),
      () => r.out.raw(),
      10_000,
    );
    assertEquals(r.out.notes().length, 0, "outage one was survived, so nobody was told anything");
    // Outage two: a fresh ladder is MAX_RETRIES more dials before the agent hears app/closed.
    r.fake.up = false;
    r.fake.closePlayers(1011, "loomd restarting again");
    await until(
      "the second ladder to run out",
      () => r.out.notes().length === 1,
      () => r.out.raw(),
      15_000,
    );
    assertEquals(r.fake.refused - 2, MAX_RETRIES, "dials in the second outage");
  } finally {
    await r.stop();
  }
});

/** `connect()` IS SAFE TO CALL TWICE, as its contract says: a second call on a live channel dials nothing. */
Deno.test("channel: connect() on an open channel does not open a second player socket", async () => {
  const r = await rig();
  try {
    await until(
      "the first player socket",
      () => r.fake.players.length === 1 && r.ch.live(),
      () => r.out.raw(),
    );
    r.ch.connect();
    await sleep(300);
    assertEquals(
      r.fake.players.length,
      1,
      "a second socket: every frame from a browser would arrive twice",
    );
  } finally {
    await r.stop();
  }
});

/**
 * THE TITLE IS STICKY. An app that re-registers on every move (example-ttt) calls register() with no
 * options, and must not lose the label it was given; "" goes back to the name. MUTANT: the channel
 * sending opts.title instead of the remembered one. Fails at the second registration.
 */
Deno.test("channel: a title given once is sent on every later registration, until another replaces it", async () => {
  const r = await rig();
  try {
    await r.ch.register({ title: "Budget" });
    await r.ch.register();
    await r.ch.register({ title: "" });
    await r.ch.register();
    assertEquals(r.fake.registrations.map((g) => g.title), [
      undefined,
      "Budget",
      "Budget",
      undefined,
      undefined,
    ]);
  } finally {
    await r.stop();
  }
});

/**
 * `close()` IS AN APP ENDING ITSELF, and the ORDER is the claim (`tracking:closing-an-app`): the agent is
 * told WHY first, while stdout is still read — loom may report the exit, but only the app knows the reason,
 * and a notice queued when the process exits is lost. Then the page hears `player_left` and the socket
 * closes cleanly; then `/app/unregister`, which is what takes the TAB out of the strip; then the exit.
 * One shape for every app: `notifications/app/closed {app, by, reason, text, ...the app's own fields}`.
 */
Deno.test("channel: close() notifies WHY first, says goodbye to the page, unregisters, then exits", async () => {
  const exits: { code: number; notes: number; unregistered: number }[] = [];
  let r: Rig | undefined = undefined;
  r = await rig({
    exit: (code) =>
      exits.push({ code, notes: r!.out.notes().length, unregistered: r!.fake.unregistered.length }),
  });
  try {
    const first = r.ch.close("the Close button", { data: { file: "notes.md" } });
    const again = r.ch.close("a second click");
    assert(first === again, "a second close is the first one's promise, not a second teardown");
    await first;

    const notes = r.out.notes();
    assertEquals(notes.length, 1, "told exactly once: " + r.out.raw());
    assertEquals(notes[0].method, NOTIFY_CLOSED);
    const params = notes[0].params as Record<string, unknown>;
    const { text, ...facts } = params;
    assertEquals(facts, { app: APP, by: "user", reason: "the Close button", file: "notes.md" });
    assert(String(text).includes("closed by the user (the Close button)"), String(text));
    assert(String(text).includes("nothing to stop"), "the process is going: " + text);

    // The tab leaves the strip, and the notice was ALREADY on stdout when it did.
    assertEquals(r.fake.unregistered, [{ name: APP, notesBefore: 1 }]);
    // The page was told, then the socket closed cleanly.
    assert(
      r.fake.frames.some((f) =>
        f.action === "player_left" && f.data?.reason === "the Close button"
      ),
      "no player_left reached the page: " + JSON.stringify(r.fake.frames),
    );
    await until("the route to see the close", () => r!.fake.closes.length === 1, r.out.raw);
    assertEquals(r.fake.closes[0].code, 1000);
    assert(!r.ch.live());
    // And the exit came LAST, once: after the notice and after the unregister.
    assertEquals(exits, [{ code: 0, notes: 1, unregistered: 1 }]);
  } finally {
    await r.stop();
  }
});

/**
 * ── THE FETCH SEAM, ON THE CHANNEL'S SIDE ──────────────────────────────────────────────────────────────
 *
 * A page is fetch-first (card t20261024-022904-fb60): it POSTs an event to loomd, loomd asks the app over
 * this player socket with a correlation id, and the frame the app sends back IS the HTTP answer. Two rules
 * make that work, and both are here rather than in loomd:
 *
 *   1. everything the app writes while answering carries `reply`, so loomd can match it to the request;
 *      a frame written with nothing waiting (a `send`, a push) carries none.
 *   2. a request is ALWAYS answered — a rule that produces no frame at all (state only, which is what the
 *      board's `showing` is) gets `ack`, or the page would wait ten seconds to be told the app failed.
 */
Deno.test("channel: a request's answer carries its `reply`, and a push carries none", async () => {
  const r = await rig();
  try {
    // THE APP'S SIDE IS THE TEST'S: every frame this handler writes is what loomd would answer with.
    // `onFrame` is absent from this rig, so the handler is installed here instead — the channel's own
    // `toBrowsers` is what is under test, not a rules module.
    r.ch.toBrowsers("push", { n: 1 });
    await until(
      "the push to reach the player socket",
      () => r.fake.frames.some((f) => f.action === "push"),
      () => JSON.stringify(r.fake.frames),
    );
    const push = r.fake.frames.find((f) => f.action === "push") as Record<string, unknown>;
    assertEquals("reply" in push, false, "a push answers nothing, so it carries no id");

    // AND AN ANSWER TO A REQUEST: the id arrives on the frame and comes back on what is written for it.
    r.fake.frame("hello", { n: 2 }, "c7");
    await until(
      "the ack for a request nothing answered",
      () => r.fake.frames.some((f) => f.action === "ack"),
      () => JSON.stringify(r.fake.frames),
    );
    const ack = r.fake.frames.find((f) => f.action === "ack") as Record<string, unknown>;
    assertEquals(ack.reply, "c7", "the ack is written under the request's own id");
    assertEquals(ack.data, {}, "and says nothing of its own");
    // AND NOTHING REACHED THE AGENT: an event a rule took is not a decision, so no notification was written.
    assertEquals(r.out.notes(), [], "a taken event wakes nobody");
  } finally {
    await r.stop();
  }
});

/**
 * **EVERY FRAME CARRIES THE NUMBER AND THE NAMES, AND NEITHER IS A SIDE EFFECT OF WRITING A FRAME**
 * (card t20261024-061052-2740).
 *
 * A page keeps the `rev` of the last answer it drew (so the echo of its own save costs nothing) and reads
 * the parts it draws among `parts` — so both have to be on the `ack` as well as on a push: the `ack` is
 * the answer to an event that states something without saying anything, which is exactly what a board's
 * `showing` is.
 *
 * AND A FRAME IS NOT A CHANGE. `toBrowsers` and the `ack` carry the number and the names and move
 * neither — which is why `touched()` and `named()` are the caller's calls and not side effects of
 * writing: a counter that grew per frame would be counting the app's REQUESTS, and a page would then
 * find its own read out of date.
 */
Deno.test("channel: every frame carries the revision and the named parts, and neither moves by itself", async () => {
  const r = await rig();
  try {
    const first = r.ch.touched();
    // A FRAME THAT NAMES NOTHING: no `parts`, which a page must read as "read everything you draw".
    r.ch.toBrowsers("push", { n: 1 });
    // ...AND A REQUEST NOTHING ANSWERS: the channel's own `ack`.
    r.fake.frame("hello", { n: 2 }, "c7");
    await until(
      "the push and the ack",
      () => r.fake.frames.some((f) => f.action === "ack") && r.fake.frames.length >= 2,
      () => JSON.stringify(r.fake.frames),
    );
    const push = r.fake.frames.find((f) => f.action === "push")!;
    const ack = r.fake.frames.find((f) => f.action === "ack")!;
    assertEquals(push.rev, first, "a frame carries the number and does not move it");
    assertEquals("parts" in push, false, "a frame that named nothing must carry no `parts`");
    assertEquals(ack.rev, first, "the ack carries the number too");

    // THE ONE THING THAT MOVES THE NUMBER, and every frame after it speaks with the new one.
    const next = r.ch.touched();
    assert(next > first, "a state change must move the revision: " + first + " -> " + next);
    // AND THE NAMES, which are the caller's too: `named` sets them for the frames that follow.
    r.ch.named("list", "shown");
    r.ch.toBrowsers("push", { n: 3 });
    await until(
      "the second push",
      () => r.fake.frames.filter((f) => f.action === "push").length === 2,
      () => JSON.stringify(r.fake.frames),
    );
    assertEquals(r.fake.frames.at(-1)?.rev, next);
    assertEquals(r.fake.frames.at(-1)?.parts, ["list", "shown"]);
    // A PUSH IS ONE FRAME, so the names go with it: the next one names nothing again, rather than
    // inheriting a claim about a change it did not make.
    r.ch.toBrowsers("push", { n: 4 });
    await until(
      "the third push",
      () => r.fake.frames.filter((f) => f.action === "push").length === 3,
      () => JSON.stringify(r.fake.frames),
    );
    assertEquals("parts" in r.fake.frames.at(-1)!, false);
    // AND AN EVENT THAT NAMES ITS PARTS AND WRITES NO FRAME GETS THEM ON THE `ack`, which is how a board's
    // `showing` says "the pointer moved, nothing else" without a payload of its own.
    r.ch.named("shown");
    r.fake.frame("ping", {}, "c8");
    await until(
      "the second ack",
      () => r.fake.frames.filter((f) => f.action === "ack").length === 2,
      () => JSON.stringify(r.fake.frames),
    );
    assertEquals(r.fake.frames.filter((f) => f.action === "ack").at(-1)?.parts, ["shown"]);
  } finally {
    await r.stop();
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
// (It sat ABOVE the fetch-seam tests, which were appended after it and made the registration check fail with
// "channel_test.ts: add removeScratchAtEnd() as its last line" — the one red test in the whole suite.)
removeScratchAtEnd();
