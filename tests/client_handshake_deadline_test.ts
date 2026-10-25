// THE HANDSHAKE DEADLINE, AS DATA (card t20261025-052106-b591): the clock is a pure decision
// (`handshakeStep`, the same shape as `absentStep`) plus a pure fire decision (`handshakeFireAct`), so
// every mutant the card names is drivable here without a browser - the timers and the live wiring are the
// page's own, and this file judges the DECISIONS they carry.
//
//   arm     a dial is in flight and no clock runs: start one (the status arms, not only startRemote -
//           the peer's own re-dials are owed the same clock)
//   wait    inside the window, or nothing in flight
//   cancel  ready / waiting / stopped / offline: the three ends that are not this failure give the clock back
//   fire    the window ran out on a dial still in flight
//
// `handshakeFireAct` carries the two guards: a dial that MADE IT is never refused (the mutant that breaks
// this file with `ready -> refused` closes a working link and re-dials over a page that is up), and a
// sentence already on the screen never gets a second window behind it.

import { assertEquals } from "@std/assert";

// The page module is loaded the way the build delivers it: the document's names are set BEFORE the
// dynamic import (a static import would hoist above them), exactly as tests/client_redial_test.ts does.
const g = globalThis as unknown as Record<string, unknown>;
g.LOOM_ACCOUNT_ORIGIN = "https://account.test";
g.LOOM_CAPS_ACCOUNT = false;
g.LOOM_CAPS_DEVICES = false;
g.LOOM_CAPS_PAIRING = false;
const PAGE_PROMISE = import("../client/platform.relay.js");

const T0 = 1_800_000_000_000;
const DEADLINE = 10_000;

Deno.test("a dial in flight arms the clock once, and the same clock waits inside the window", async () => {
  const p = await PAGE_PROMISE;
  const dialing = { phase: "dialing" };
  const first = p.handshakeStep(null, dialing, T0);
  assertEquals(first.act, "arm");
  assertEquals(first.since, T0);
  const second = p.handshakeStep(first.since, dialing, T0 + DEADLINE - 1);
  assertEquals(second.act, "wait");
  assertEquals(second.since, T0, "the clock is not restarted by the statuses that follow");
});

Deno.test("a dial still in flight at the window runs it out: fire, and the clock is spent", async () => {
  const p = await PAGE_PROMISE;
  const fired = p.handshakeStep(T0, { phase: "handshaking" }, T0 + DEADLINE);
  assertEquals(fired.act, "fire");
  assertEquals(
    fired.since,
    null,
    "nothing is left pending behind a dial that is no longer current",
  );
});

Deno.test("ready, close, stop and offline CANCEL - the three ends that are not this failure give the clock back", async () => {
  const p = await PAGE_PROMISE;
  for (const phase of ["ready", "waiting", "stopped", "offline"]) {
    const step = p.handshakeStep(T0, { phase }, T0 + DEADLINE + 1);
    assertEquals(step.act, "cancel", phase + " must cancel, not fire");
    assertEquals(step.since, null);
  }
});

Deno.test("an arm replaces no clock, and no clock is armed when nothing is in flight", async () => {
  const p = await PAGE_PROMISE;
  assertEquals(p.handshakeStep(null, { phase: "ready" }, T0).act, "wait");
  const mid = p.handshakeStep(T0, { phase: "handshaking" }, T0 + 1);
  assertEquals(mid.act, "wait");
  assertEquals(
    p.handshakeStep(mid.since, { phase: "unknown-phase" }, T0 + DEADLINE).act,
    "wait",
    "a phase this design does not know changes no clock",
  );
});

Deno.test("the fire decision never refuses a dial that made it, and never re-says a sentence", async () => {
  const p = await PAGE_PROMISE;
  assertEquals(
    p.handshakeFireAct(true, false),
    "none",
    "a ready dial: closing it would re-dial over a page that is up",
  );
  assertEquals(
    p.handshakeFireAct(false, true),
    "none",
    "a sentence is on the screen and its client was stopped when it was drawn",
  );
  assertEquals(
    p.handshakeFireAct(false, false),
    "refused",
    "the one case that hands the dial to the refusal path",
  );
});

Deno.test("the deadline outlasts the redial window, so the two clocks never fight over a dial", async () => {
  const p = await PAGE_PROMISE;
  assertEquals(
    p.HANDSHAKE_DEADLINE_MS > p.REDIAL_PATIENCE_MS,
    true,
    "a dial inside a redial window is concluded by the window, not by this deadline",
  );
});
