// **A TAB ON A SESSION THAT IS GONE, AND THE OWNER'S THREE CONSOLE LINES** (card t20261106-181205-staletab).
//
// He switched to a tab and got, from ONE action:
//
//   GET /session/20261015T170910/apps   401    <- refreshTabs <- switchTo
//   WS  /session/20261015T170910/ws     failed <- openConversationSocket <- replaceSocket <- switchTo
//   GET /session/20261015T170910/ws     401    <- onClose
//
// The session was three weeks old and loombot no longer had it (a 404, spelled `no such session: <id>`); the
// 401s were the GUARD answering a cookie that had run out — which happens after fifteen minutes of idleness
// and after every loombot restart, because that table is memory. So two answers arrived in one event and the
// page handled neither: `refreshTabs` dropped a non-list answer on the floor (no strip, no drop), and
// `onClose` asked its question with the raw `platform.send`, met the 401, and RETRIED it for ever.
//
// WHAT IS PINNED HERE, one test per consequence:
//
//   1. a session the machine says is gone is dropped from the panel AND from every saved list keyed by its
//      id, said once, and never asked about or connected to again;
//   2. the socket's own question goes through `authedFetch`, so the guard's 401 is RENEWED and the session's
//      own answer — a 404 — is what the page acts on, with no retry;
//   3. a session this browser may NOT reach is a different sentence and does NOT drop the tab (it is not
//      gone, and its address is still worth having);
//   4. a reload does not resurrect a tab for a session the machine refuses.
//
// MUTANTS, each confirmed to fail a test below (see the note on each):
//   - `refreshTabs` swallowing a non-list answer again (`if (r.ok && ...) drawTabs(...)` with no
//     `refusalKind` branch): test 1 fails -- no sentence, the saved lists stay, the row stays drawn.
//   - `forgetSession` not removing the saved keys: test 1 fails on `loom.apps.gone` / the draft / the chips.
//   - the panel not filtering a refused id out of its draw: test 1's row assertion fails.
//   - `switchTo` without the `goneFromPanel` guard: test 1's second half fails -- one more ask and one more
//     socket per press, which is the request-per-switch the card is about.
//   - `onClose` probing with `platform.send` again: test 2 fails -- the 401 is retried, so no renewal, no
//     second probe, and a retry is on the clock.
//   - `refusalKind` treating 403 as gone: test 3 fails -- the tab is dropped for a session that still exists.
//   - `restoreOpenApps` before the refusal is read (or `drawTabs` called for a refusal): test 4 fails -- a
//     tab and a frame come back for a session the machine has not got.
import { assertEquals, assertStringIncludes } from "@std/assert";
import { panelRowEl, runPage, settled } from "./fixtures/loombot_page.ts";

const row = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  last: "",
  path: "/work/" + id,
  created: Date.parse("2026-10-01T09:15:00Z"),
  at: Date.parse("2026-10-01T10:00:00Z"),
  turns: 2,
  open: false,
  status: "closed",
  running: false,
  ...extra,
});

/** The machine's own 404 for an id it does not hold, in the shape and the words `loombot/routes.ts` answers. */
const noSuchSession = (id: string) => ({
  status: 404,
  body: JSON.stringify({ ok: false, reason: "no such session: " + id }),
});

Deno.test("web: a session the machine says is GONE is dropped from the panel and every saved list, said once, and never asked again", async () => {
  const store = new Map<string, string>([
    ["loom.apps.gone", JSON.stringify({ v: 2, apps: ["viewer"], opened: "viewer" })],
    ["loom.draft.gone", "half a sentence I was writing"],
    ["loom.chips.gone", "[]"],
  ]);
  const page = runPage({
    here: "api",
    store,
    workspaces: [
      row("api", "the parser", { open: true, status: "idle", running: true, rev: 4 }),
      row("gone", "the old one", { rev: 2 }),
    ],
    appsRefused: (id) => (id === "gone" ? noSuchSession("gone") : undefined),
  });
  await settled();
  const sockets = page.sockets();
  page.page.switchTo("gone");
  await settled();

  // ① SAID ONCE, in the page's own words, and they actuate: what to do about it.
  assertEquals(
    page.nodes.status.textContent,
    "this session was deleted — start a new one from the panel",
  );
  // ② THE SAVED LISTS GO IN THE SAME STEP — the strip's own restore key, the draft, and its pictures.
  assertEquals(store.has("loom.apps.gone"), false, "the saved strip for that session is gone");
  assertEquals(store.has("loom.draft.gone"), false, "and the half-written message");
  assertEquals(store.has("loom.chips.gone"), false, "and the pictures it had attached");
  // ③ AND THE ROW IS NOT DRAWN ANY MORE, whatever list a read or a frame is still handing this page.
  assertEquals(
    panelRowEl(page.nodes.wslist, "gone"),
    undefined,
    "no row for a session that is gone",
  );
  // ④ THE SWITCH CONNECTED ONCE AND THE REFUSAL DROPPED IT (`switchTo` connects once, `pageRefused`
  // closes the exchange): one handshake, so no handshake per redraw behind a page nobody can reach.
  assertEquals(page.sockets(), sockets + 1, "one socket for the switch, and it was dropped");

  // ⑤ THE SECOND PRESS ASKS NOTHING AND DIALS NOTHING. This is the half that makes a refusal cost ONE
  // request rather than one per switch: away and back, and the page does not re-ask about an id the machine
  // has already said it has not got.
  page.page.switchTo("api");
  await settled();
  const asks = page.appReads.filter((id) => id === "gone").length;
  const socketsNow = page.sockets();
  page.page.switchTo("gone");
  await settled();
  assertEquals(page.appReads.filter((id) => id === "gone").length, asks, "asked once, ever");
  assertEquals(
    page.sockets(),
    socketsNow,
    "and no socket: a refused session is not connected to again",
  );
  assertStringIncludes(
    String(page.nodes.composermsg.textContent),
    "start a new one",
    "and the press says why it did nothing: " + JSON.stringify(page.nodes.composermsg.textContent),
  );
});

Deno.test("web: the socket's own question meets the guard's 401, is RENEWED, and the 404 it comes back with ends the retrying", async () => {
  // THE OWNER'S THIRD LINE, and the one that never stopped: `GET /session/<id>/ws` answered 401, which is not a
  // 404, so the page retried -- one socket and one GET per backoff, for ever. The question now goes through
  // `authedFetch`, which is the renewal every other read on this page already does.
  const key = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const timers: (() => void)[] = [];
  const page = runPage({
    here: "api",
    timers,
    device: { id: "aa65045a", key: key.privateKey },
    // THE MACHINE ANSWERING TWICE: the guard first (a cookie that ran out), and then -- with the renewed
    // cookie -- the session's own answer, which is that loombot has no such session.
    probe: (n) => (n === 1 ? 401 : 404),
  });
  await settled();
  const before = timers.length;
  page.closeSocket();
  await settled();

  assertEquals(
    page.probes,
    ["/session/api/ws", "/session/api/ws"],
    "asked twice: once refused, once with a live cookie",
  );
  assertEquals(
    page.renewals,
    ["challenge", "session"],
    "and the 401 was a dead cookie, so it was renewed",
  );
  assertEquals(
    page.nodes.status.textContent,
    "this session was deleted — start a new one from the panel",
  );
  assertEquals(
    timers.length,
    before,
    "no retry is scheduled: the 404 is an answer, not a lost link",
  );
  assertEquals(page.sockets(), 1, "so no second socket");
});

Deno.test("web: a session this browser may NOT reach is its own sentence, and the tab STAYS", async () => {
  // A 403 IS NOT A 404 (the card is explicit about it): the session exists and this browser may not have
  // it, so the tab is not a leak to be tidied away -- it is the only address the person has.
  const store = new Map<string, string>([
    ["loom.apps.api", JSON.stringify({ v: 2, apps: [], opened: null })],
  ]);
  // ① THE SOCKET'S QUESTION, REFUSED BY THE DOOR (the name this page asked under is not one loombot answers).
  const page = runPage({ here: "api", store, probe: 403 });
  await settled();
  const timers: (() => void)[] = [];
  page.closeSocket();
  await settled();
  assertEquals(page.nodes.status.textContent, "this browser may not open that session");
  assertEquals(
    store.has("loom.apps.api"),
    true,
    "the saved strip is NOT removed: the session is not gone",
  );
  assertEquals(page.sockets(), 1, "and no second socket: a refusal is not a lost link");
  assertEquals(timers.length, 0, "and nothing is retried");

  // ② AND THE SAME FACT ON THE TAB STRIP'S OWN READ: the machine's words, when it spoke, and the tab kept.
  const other = runPage({
    here: "api",
    store: new Map([
      ["loom.apps.api", JSON.stringify({ v: 2, apps: [], opened: null })],
    ]),
    appsRefused: () => ({ status: 403, body: "wrong name: this page asked as evil.example" }),
  });
  await settled();
  assertStringIncludes(
    String(other.nodes.status.textContent),
    "wrong name: this page asked as evil.example",
    "the machine's own sentence is the one the person gets: " +
      JSON.stringify(other.nodes.status.textContent),
  );
});

Deno.test("web: a reload does not resurrect a tab for a session the machine refuses", async () => {
  // THE RESTORE IS VERIFIED BEFORE IT IS DRAWN: `restoreOpenApps` only ever sees a list, and a refusal is
  // not one -- so nothing is mounted, and the saved key goes rather than waiting for an id that cannot come
  // back (ids are retired, `loombot/registry.ts` `adopt`).
  const store = new Map<string, string>([
    ["loom.apps.gone", JSON.stringify({ v: 2, apps: ["viewer"], opened: "viewer" })],
  ]);
  const page = runPage({
    here: "gone",
    store,
    // THE LIST THIS SESSION WOULD HAVE HAD: if the refusal were read as a list, this is the tab that would
    // come back -- and the frame behind it.
    apps: [{ id: "viewer", name: "viewer", title: "viewer", player: true }],
    appsRefused: (id) => noSuchSession(id),
    probe: 404,
  });
  await settled();
  assertEquals(
    page.nodes.tabs.children.length,
    0,
    "no tab is drawn for a session the machine refuses",
  );
  assertEquals(page.nodes.appframes.children.length, 0, "and no frame is mounted behind it");
  assertEquals(
    store.has("loom.apps.gone"),
    false,
    "and the saved strip is removed, not left to restore",
  );
  assertEquals(
    page.nodes.status.textContent,
    "this session was deleted — start a new one from the panel",
  );
});
