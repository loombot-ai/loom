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
 * protocol from what came out of its stdout. Here the channel is a VALUE: the socket is real, loombot is a
 * fake route on loopback, and the MCP stream is a collector rather than a process's stdout.
 *
 * What the three tests pin, in the module's own vocabulary:
 *
 *   a CLEAN close      1000 is loombot saying the last browser left. Dial straight back in, CALL the caller
 *                      at that moment, and write loombot's `reason` into the log VERBATIM. Nothing goes to
 *                      the agent: the notice that used to is deleted, and no shipped app had asked for it.
 *   the OPT-IN          a channel that passes no hook comes back anyway, which is the half that is not
 *                      optional, and is not woken either way.
 *   an ABNORMAL close  anything else is loombot going away: the bounded ladder, and then `app/closed`.
 *
 * The fake route is deliberately not loombot: what it must get right is the SHAPE — a registration that
 * hands back a socket and a credential, a `?player` it checks, and a player socket it can close with a
 * code of its choosing. loombot tells no client how a peer's socket ended, so only a route you control can
 * tell a clean 1000 from a process that vanished, and that distinction is what this module turns on.
 */

const APP = "probe";

interface Fake {
  port: number;
  /** Every socket that authenticated as the player, in order. A redial is a second entry. */
  players: WebSocket[];
  /** Handshakes turned away with a plain 401 — a wrong credential, or a loombot that is not there. */
  refused: number;
  /**
   * The credential the CURRENT registration handed back — what the player route accepts. A new
   * registration mints a new one, which is how a re-registration proves it dials with what the bridge
   * gave it: the old credential's dial is a plain 401 now.
   */
  player: string;
  registrations: {
    name: string;
    files: string[];
    title?: string;
    reveal: boolean;
    /** Always false: `durable` is carried by the channel and never travels to loombot. */
    durable: boolean;
  }[];
  /**
   * What every `POST /app/register` answered — the attempts, accepted or not. That NOTHING FURTHER
   * arrives is what the death test asserts against this, not against `registrations`, which only the
   * accepted ones reach.
   */
  registerAttempts: number;
  /**
   * The status every `POST /app/register` answers with. 200 is a bridge that is up; anything else is
   * a loombot (or its bridge) that is not answering properly — the retryable half of a restart.
   */
  registerStatus: number;
  /** False: the route answers 401 to everything, which is what a loombot that went away looks like. */
  up: boolean;
  /** How each player socket ended, as the ROUTE saw it — the unmount's own close code included. */
  closes: { code: number; reason: string }[];
  closePlayers(code: number, reason: string): void;
  /**
   * A frame as a BROWSER sends it — down the player socket, which is the only path a page has. `reply` is
   * loombot's correlation id for a page's `fetch` (`app_channel.ts` `appCall`), and it is echoed back on
   * everything the app says while handling that frame.
   */
  frame(event: string, data?: Record<string, unknown>, reply?: string): void;
  /** Every `POST /app/unregister`, with what the MCP stream held at that moment (set by `rig`). */
  unregistered: { name: string; notesBefore: number }[];
  /**
   * How long this route takes to ANSWER an unregister, in ms — 0 unless a test sets it.
   *
   * The record above is written when the answer is written, so a delay is what makes an AWAITED
   * unregister (card t20261026-194612-b639) distinguishable from a fire-and-forget one: a caller that
   * did not wait has already moved on when the record lands.
   */
  unregisterDelayMs: number;
  notesNow: () => number;
  /**
   * Every frame the channel sent down a player socket — what a browser would have received. `rev` is
   * kept because it is on EVERY one of them: the app's state version (card t20261024-061042-9b1e).
   */
  frames: { action: string; data?: Record<string, unknown>; rev?: number; parts?: string[] }[];
  stop(): Promise<void>;
}

/** The bridge and the app route on one loopback port: `POST /app/register`, then `GET .../ws?player=`. */
function fakeLoombot(credential: string): Fake {
  const f = {
    port: 0,
    players: [],
    refused: 0,
    registrations: [],
    /** The credential the CURRENT registration minted — what the player route accepts. */
    player: "",
    up: true,
    closes: [],
    unregistered: [],
    unregisterDelayMs: 0,
    registerAttempts: 0,
    registerStatus: 200,
    frames: [],
    notesNow: () => 0,
  } as unknown as Fake;
  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: (a) => (f.port = a.port) },
    async (req) => {
      const u = new URL(req.url);
      if (u.pathname === "/app/register" && req.method === "POST") {
        f.registerAttempts++;
        if (f.registerStatus !== 200) {
          // A LOOMBOT THAT DOES NOT ANSWER PROPERLY: every dial is refused, and the ladder that follows
          // ends the app.
          return new Response("unavailable", { status: f.registerStatus });
        }
        if (!req.headers.get("X-Loom-Token")) {
          return Response.json({ ok: false, error: "no token" }, { status: 403 });
        }
        const body = await req.json() as {
          name?: string;
          files?: Record<string, unknown>;
          title?: string;
          reveal?: boolean;
          durable?: boolean;
        };
        f.registrations.push({
          name: String(body.name),
          files: Object.keys(body.files ?? {}).sort(),
          // Only when sent, so a registration without one reads exactly as it did before titles existed.
          ...(body.title !== undefined ? { title: body.title } : {}),
          reveal: body.reveal === true,
          durable: body.durable === true,
        });
        // A REGISTRATION IS BACK, SO THE ROUTE IS SERVING AGAIN — the shape of a loombot that came back
        // mid-recovery: the bridge answers, and the player route accepts the new credential it minted.
        f.up = true;
        f.player = f.player === ""
          ? credential
          : "c" + f.registerAttempts + Math.random().toString(16).slice(2, 6);
        return Response.json({
          ok: true,
          id: body.name,
          version: f.registrations.length,
          url: "http://127.0.0.1:" + f.port + "/session/w1/app/" + APP + "/",
          socket: "ws://127.0.0.1:" + f.port + "/session/w1/app/" + APP + "/ws",
          player: f.player,
        });
      }
      if (u.pathname === "/app/unregister" && req.method === "POST") {
        const body = await req.json() as { name?: string };
        // RECORDED WHEN THE ANSWER IS, not when the request arrives — see `unregisterDelayMs`.
        if (f.unregisterDelayMs) await new Promise((r) => setTimeout(r, f.unregisterDelayMs));
        f.unregistered.push({ name: String(body.name), notesBefore: f.notesNow() });
        return Response.json({ ok: true, was: true });
      }
      if (!u.pathname.endsWith("/app/" + APP + "/ws")) {
        return new Response("not found", { status: 404 });
      }
      // A WRONG `?player` IS A PLAIN 401, and so is a route that is not serving this app any more. The
      // module cannot tell them apart and must not try: both are a handshake that never opens.
      if (!f.up || u.searchParams.get("player") !== f.player) {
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
 * A registered, connected channel on a fake loombot.
 *
 * @param extra any channel-init override a test needs — an `exit` recorder, most of all.
 *              THERE IS NO CALLER HOOK TO PASS ANY MORE. The departure used to be handed to the caller —
 *              the parameter `notifyWhenIdle`, a boolean or a thunk — and that parameter is deleted
 *              (2026-10-20) with the refusal it backed up; see the CLEAN-close test below.
 */
async function rig(
  extra: Partial<Parameters<typeof channel>[0]> = {},
): Promise<Rig> {
  const dir = await scratchDir("loom-channel-");
  const credential = "c0ffee" + Math.random().toString(16).slice(2);
  const fake = fakeLoombot(credential);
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
  assertEquals(fake.registrations, [{
    name: APP,
    files: ["index.html"],
    reveal: false,
    durable: false,
  }]);
  // The three things a channel could not have worked out for itself, and it was TOLD all three.
  assertEquals(reg.player, credential, "the credential is loombot's, minted per registration");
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
 * A CLEAN 1000 IS A CLOSE NOTHING HERE ASKED FOR: ONE LINE IN THE LOG, and the channel dials straight back in.
 *
 * Two claims, and they are separate. **The reconnect** is the bug that shipped and had to be fixed twice: a
 * channel that took 1000 as "do not dial back in" sat there dead, so the next page load got a
 * working-LOOKING app whose clicks reached nobody.
 *
 * **IT IS NOT A DEPARTURE ANY MORE** (card t20261024-022904-fb60). loombot closed the player with this code
 * when the last browser's socket went; pages are requests now, loombot keeps no count of them and closes no
 * app socket at all — so this is the code for a close the channel did not cause, and `watching` is left
 * exactly as it was, because a close is no evidence about who is on a page.
 *
 * AND NOTHING ELSE HAPPENS AT THAT MOMENT: no notification goes to the agent (NO shipped app ever asked for
 * one), and nothing is called back into the app — a page's state gates nothing (README.md, the page contract,
 * rule 6). So what is left of a close is the log line, which carries loombot's `reason` VERBATIM: it is the
 * record of an event nothing else reports.
 */
Deno.test("channel: a CLEAN close is one line in the log, and it dials back in", async () => {
  const r = await rig();
  try {
    r.fake.closePlayers(1000, "the panel switched to another app");
    await until("the redial", () => r.fake.players.length === 2, r.out.raw);
    await until("the channel to be live on the new socket", () => r.ch.live(), r.out.raw);

    // THE REASON IS IN THE LOG, in loombot's own words.
    const log = await r.log();
    assert(
      log.includes("the player socket closed cleanly (the panel switched to another app)"),
      "loombot's words, verbatim, where a human looks: " + log,
    );
    // AND THE CLOSE SAYS NOTHING ABOUT A PAGE: `watching` is still the UNKNOWN it was — no page has spoken,
    // and nothing can speak for one that has gone.
    assertEquals(r.ch.watching(), undefined, "a close is not evidence about who is on the page");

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
 * HAS A PAGE EVER SPOKEN — the fact an app cannot work out for itself, and the one `live()` cannot answer.
 *
 * `live` is about the socket to loombot, and that stays UP while nobody is on the page: the channel redials
 * within milliseconds of any close it did not cause (the test above). `watching` has TWO answers and no
 * third (card t20261024-022904-fb60) — a page's REQUEST is the only word there is, and it is positive only.
 * loombot used to announce departures by closing the player with a 1000; with pages as requests it has no
 * departure to announce, so nothing can say FALSE, and before the first request the answer is `undefined`:
 * UNKNOWN, which is not the same as NO.
 */
Deno.test("channel: `watching` is a page's word, unknown until one speaks — and nothing makes it false", async () => {
  const r = await rig();
  try {
    assertEquals(r.ch.watching(), undefined, "nothing has spoken to this channel");
    r.fake.frame("hello");
    await until("the page's frame to arrive", () => r.ch.watching() === true, r.out.raw);
    // AND A CLOSE DOES NOT TAKE IT BACK: this is the code loombot used to send on the last browser leaving,
    // and it says nothing now. The channel dials straight back in, so `live()` is true again as well.
    r.fake.closePlayers(1000, "no viewers left");
    await until(
      "the redial to land, and the channel to be live on it",
      () => r.fake.players.length === 2 && r.ch.live(),
      r.out.raw,
    );
    assertEquals(r.ch.watching(), true, "a close is not evidence about who is on the page");
    // LIVE IS STILL NOT THE ANSWER TO "is anyone looking": the socket is up, and what `watching` reports
    // is a page, not a socket. A page that comes back speaks for itself.
    r.fake.frame("hello");
    await until("the page to speak again", () => r.ch.watching() === true, r.out.raw);
  } finally {
    await r.stop();
  }
});

/**
 * THE RECONNECT IS NOT CONDITIONAL ON ANY OF IT, AND A CLEAN CLOSE IS REPORTED WHERE IT MATTERS.
 *
 * Three notifications once reached one agent in one evening because a human was reading files in one app
 * and playing a game in another, each one a turn spent to learn that somebody changed tabs. What the close
 * that used to carry that news produces now is ONE LINE IN THE LOG, and the app comes back on its own.
 *
 * The log line with loombot's reason VERBATIM is the whole of what a caller is told, and it is asserted here
 * and in the clean-close test above.
 */
Deno.test("channel: a clean close is reported in the log, hands the app nothing, and the channel comes back", async () => {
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
      log.includes("the player socket closed cleanly (the panel switched to another app)"),
      "the fact is still REPORTED, with loombot's reason, where a human looks: " + log,
    );
    // A RETURNING PAGE FINDS A LIVE APP: the departure closed nothing and the redial is already done.
    r.fake.frame("hello");
    await until("the page to speak again", () => r.ch.watching() === true, r.out.raw);
  } finally {
    await r.stop();
  }
});

/**
 * ANYTHING BUT 1000 IS loombot GOING AWAY, and the ladder that follows is the DIAL half only: three
 * attempts at 250/500/1000ms — riding out a loombot that is restarting — and then THE APP CLOSES WITH
 * LOOMBOT (Xiaohu's ruling, card t20261027-030142-88f8, reversing f6b7's re-registration ladder): a
 * registration lives in loombot's memory and nowhere else, so a loombot that came back could not serve the
 * old one, and a process that re-registered anyway would be a page on a strip nobody can see.
 *
 * The fake models the death faithfully: `up = false` refuses every dial (the plain 401 a wrong
 * `?player` is), and nothing brings the route back in this test.
 */
Deno.test(
  "channel: a loombot that stays gone ends the app — the process exits cleanly, with the reason named",
  async () => {
    const exits: number[] = [];
    const r = await rig({ exit: (code) => exits.push(code) });
    try {
      await until("the first player socket", () => r.fake.players.length === 1, r.out.raw);
      r.fake.up = false;
      const t0 = Date.now();
      r.fake.closePlayers(1011, "loombot went away");
      await until(
        "the process to end",
        () => exits.length === 1,
        () => r.out.raw() + "\nrefused: " + r.fake.refused,
        15_000,
      );
      assertEquals(exits, [0], "a clean exit — the app did what the ruling says, it did not crash");
      // THE DIAL LADDER RAN FIRST, at its own pace: the floor is the dial backoff, before the ending.
      const floor = backoffMs(0) + backoffMs(1) + backoffMs(2);
      assert(
        Date.now() - t0 >= floor,
        "ended after only " + (Date.now() - t0) + "ms, under the dial ladder's " + floor + "ms",
      );
      assertEquals(r.fake.refused, MAX_RETRIES, "the dial ladder ran out before the ending");
      assertEquals(r.fake.registerAttempts, 1, "and NOTHING re-registered: the ladder is gone");
      assertEquals(r.fake.registrations.length, 1, "the boot registration is the only one");
      // THE AGENT IS TOLD, ONCE, with the shape every app/closed carries and the verb that is left.
      assertEquals(r.out.notes().length, 1, "told exactly once: " + r.out.raw());
      const n = r.out.notes()[0];
      const params = n.params as Record<string, unknown>;
      assertEquals(
        n.method,
        NOTIFY_CLOSED,
        "the channel is really gone, so this is not a departure",
      );
      assertEquals(params.app, APP);
      assertEquals(params.by, "channel", "one shape for every app/closed: who ended it");
      const text = String(params.text);
      assert(text.includes("loombot is gone"), "it says what happened: " + text);
      assert(text.includes("Starting it again"), "and the verb: " + text);
      assert(!r.ch.live(), "there is no socket, and the agent is not told there is");
      // THE REASON IS IN THE LOG, in the ruling's own words, with loombot's own words beside them.
      const log = await r.log();
      assert(
        log.includes("loombot is gone; this app closes with it"),
        "the named reason, where a human looks: " + log,
      );
      assert(log.includes("loombot went away"), "with loombot's own words verbatim: " + log);
    } finally {
      await r.stop();
    }
  },
);

/**
 * THE DISTINCTION THE RULING DRAWS (card t20261027-030142-88f8): a loombot that goes away ends the app,
 * but the app's OWN unmount must never read as one. The unmount round-trip is the graceful path —
 * farewell, close 1000, the tail — and the process ends because the CALLER ends it, not because a
 * socket close looked like a death. MUTANT: the death exit firing on the unmount's own close.
 */
Deno.test("channel: an intentional unmount does not end the app as a death", async () => {
  const exits: number[] = [];
  const r = await rig({ exit: (code) => exits.push(code) });
  try {
    await until(
      "the first player socket",
      () => r.fake.players.length === 1 && r.ch.live(),
      r.out.raw,
    );
    await r.ch.unmount("the agent unmounted this app");
    await until("the route to see the unmount close", () => r.fake.closes.length === 1, r.out.raw);
    assertEquals(r.fake.closes[0], { code: 1000, reason: "player unmounted" });
    assertEquals(
      exits,
      [],
      "the unmount is the caller's ending; the channel ends nothing: " + r.out.raw(),
    );
    assertEquals(r.out.notes().length, 0, "and no app/closed by channel: " + r.out.raw());
    assertEquals(r.ch.unmounting(), true, "the round-trip is the graceful path, and it says so");
  } finally {
    await r.stop();
  }
});

/**
 * THE LADDER RESETS WHEN A DIAL SUCCEEDS. It carried the attempt count across a successful open, so a
 * channel that rode out one loombot restart on its third dial had NO retries left for the next one: the
 * second abnormal close would have ended the app at once, without dialling at all.
 */
Deno.test("channel: a second outage gets the whole ladder, and one that outlasts it ends the app", async () => {
  const exits: number[] = [];
  const r = await rig({ exit: (code) => exits.push(code) });
  try {
    await until("the first player socket", () => r.fake.players.length === 1, () => r.out.raw());
    // Outage one: refused twice, then loombot is back for the third dial.
    r.fake.up = false;
    r.fake.closePlayers(1011, "loombot restarting");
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
    // Outage two: a fresh ladder AND the ending — an episode that ends in a socket resets the ladder,
    // so the second outage dialled its own full ladder before the process ended.
    r.fake.up = false;
    r.fake.closePlayers(1011, "loombot restarting again");
    await until(
      "the process to end",
      () => exits.length === 1,
      () => r.out.raw() + "\nrefused: " + r.fake.refused,
      15_000,
    );
    assertEquals(exits, [0], "the ending is the clean one, not a crash");
    assertEquals(r.out.notes().length, 1, "and the ending told the agent, once: " + r.out.raw());
    assertEquals(
      r.fake.refused - 2,
      MAX_RETRIES,
      "the second outage dialled its own full ladder first",
    );
    assertEquals(r.fake.registerAttempts, 1, "no re-registration, in either outage");
  } finally {
    await r.stop();
  }
});

/**
 * THE BOUND, and what the ending says: MAX_RETRIES dials at the backoff's pace, then ONE `app/closed
 * {by: "channel"}` whose text says what happened and names the verb — and then the process ENDS. A
 * loombot that will not take the socket back must not be dialled for ever, and the agent that reads the
 * notice must be able to act on it without the log.
 */
Deno.test("channel: the dial ladder is bounded, and the ending is said exactly once", async () => {
  const exits: number[] = [];
  const r = await rig({ exit: (code) => exits.push(code) });
  try {
    await until("the first player socket", () => r.fake.players.length === 1, r.out.raw);
    // A LOOMBOT THAT NEVER COMES BACK: the route refuses every dial and the bridge answers nothing usable.
    r.fake.up = false;
    r.fake.registerStatus = 503;
    const t0 = Date.now();
    r.fake.closePlayers(1011, "loombot went away for good");
    await until(
      "the process to end",
      () => exits.length === 1,
      () => r.out.raw() + "\nattempts: " + r.fake.registerAttempts,
      15_000,
    );
    assertEquals(exits, [0], "a clean exit, not a crash");
    // THE DIAL LADDER RAN FIRST, at its own pace: the floor is the dial backoff, before the ending.
    const floor = backoffMs(0) + backoffMs(1) + backoffMs(2);
    assert(
      Date.now() - t0 >= floor,
      "ended after only " + (Date.now() - t0) + "ms, under the dial ladder's " + floor + "ms",
    );
    const n = r.out.notes()[0];
    const params = n.params as Record<string, unknown>;
    assertEquals(
      n.method,
      NOTIFY_CLOSED,
      "the channel is really gone, so this is not a departure notice",
    );
    assertEquals(params.app, APP);
    assertEquals(params.by, "channel", "one shape for every app/closed: who ended it");
    assertEquals(r.fake.registrations.length, 1, "none of them were accepted");
    const text = String(params.text);
    assert(text.includes("loombot is gone"), "it says what happened: " + text);
    assert(text.includes("Starting it again"), "and the verb: " + text);
    assert(!r.ch.live(), "there is no socket, and the agent is not told there is");
    // AND IT REALLY STOPPED. A further dial would arrive after this window if the ladder kept going,
    // and a second notice would mean the ending was said twice.
    const refusedThen = r.fake.refused;
    const notesThen = r.out.notes().length;
    await sleep(400);
    assertEquals(r.fake.refused, refusedThen, "it kept dialling a loombot that is gone");
    assertEquals(r.out.notes().length, notesThen, "and it said so exactly once: " + r.out.raw());
  } finally {
    await r.stop();
  }
});

/**
 * THE DURABLE FLAG IS THE CALLER'S, CARRIED STICKY, AND NEVER SENT: once a registration says it, the
 * channel answers `durable()` true for the app's life — the close semantics must not change under a
 * page that is already open — and no `POST /app/register` ever carries it, because loombot has nothing
 * to do with it (the tab leaves the strip only when the app unregisters or its server dies).
 */
Deno.test("channel: durable is sticky once said, and it is not sent to loombot", async () => {
  const r = await rig();
  try {
    await r.ch.register({ durable: true });
    await r.ch.register();
    await r.ch.register({ durable: false });
    assertEquals(r.ch.durable(), true, "once true, a later registration cannot unset it");
    assertEquals(
      r.fake.registrations.map((g) => g.durable),
      [false, false, false, false],
      "the POST body carries no durable field, whatever the channel holds",
    );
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
 * A page is fetch-first (card t20261024-022904-fb60): it POSTs an event to loombot, loombot asks the app over
 * this player socket with a correlation id, and the frame the app sends back IS the HTTP answer. Two rules
 * make that work, and both are here rather than in loombot:
 *
 *   1. everything the app writes while answering carries `reply`, so loombot can match it to the request;
 *      a frame written with nothing waiting (a `send`, a push) carries none.
 *   2. a request is ALWAYS answered — a rule that produces no frame at all (state only, which is what the
 *      board's `showing` is) gets `ack`, or the page would wait ten seconds to be told the app failed.
 */
Deno.test("channel: a request's answer carries its `reply`, and a push carries none", async () => {
  const r = await rig();
  try {
    // THE APP'S SIDE IS THE TEST'S: every frame this handler writes is what loombot would answer with.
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

/**
 * **THE SHUTDOWN ORDER** (card t20261026-194612-b639): an intentional ending TELLS LOOMBOT, and does not
 * resolve until loombot has answered.
 *
 * This is the half that needs no reaper: a graceful stop that finishes its own paperwork cannot leave a
 * registration behind. It used to be `close`'s alone — `close` posted and nobody awaited it, and every
 * OTHER ending (`app_mcp`'s SIGTERM, its stdin closing, `viewer_mcp`'s both) called `unmount` and exited
 * without posting at all, which is the ghost the card was written from: loombot kept the app, and the app's
 * name was refused to every later server until loombot restarted.
 *
 * MUTANT: `void fetch(...)` in `unmount` (the shape `close` had) and this fails twice over — the record
 * is not written when the delay expires, and the elapsed time says the caller did not wait.
 */
Deno.test("channel: an intentional ending unregisters, and waits for loombot's answer", async () => {
  const r = await rig();
  try {
    await until("the first player socket", () => r.fake.players.length === 1, () => r.out.raw());
    // THE ROUTE HOLDS ITS ANSWER, which is the only way to see the ORDER rather than the outcome.
    r.fake.unregisterDelayMs = 120;
    const at = Date.now();
    await r.ch.unmount("the agent unmounted this app");
    assertEquals(
      r.fake.unregistered.map((u) => u.name),
      [APP],
      "the unmount resolved without telling loombot the app is gone: " + r.out.raw(),
    );
    assert(
      Date.now() - at >= 120,
      "the unmount returned before its unregister was answered, so an exit here would race the POST",
    );
  } finally {
    await r.stop();
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
// (It sat ABOVE the fetch-seam tests, which were appended after it and made the registration check fail with
// "channel_test.ts: add removeScratchAtEnd() as its last line" — the one red test in the whole suite.)
removeScratchAtEnd();
