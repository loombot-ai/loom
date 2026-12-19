/**
 * **A BOARD SOMEBODY IS READING, RELOADED UNDER THEM, IN A REAL BROWSER** — card t20261025-051703-9964.
 *
 * The report was from a phone: the panel reloads an open app frame when the app's version moves, the reload
 * dropped the document, and `task-board/page/app.js` held its read in a variable — so what came back was a
 * blank board and a fetch, reported as "the app is not answering (Load failed) — retrying in 8s" over
 * nothing at all.
 *
 * WHAT IS REAL HERE: Chrome, a real `localStorage`, real documents (each `navigate` is a new one), the app's
 * own `index.html` and `app.js` out of the repo, and a real HTTP origin serving them. WHAT IS FAKE: the app
 * SERVER, which is 40 lines of `Deno.serve` that answers `__event` with the frames `rules.ts` sends. That is
 * the seam this card is about — the page's half — and the server is deliberately able to do the three things
 * a real one does to it: ANSWER, HOLD (a request nobody has answered yet), and be GONE (a 503 with nobody
 * behind it).
 *
 * THE FIVE CLAIMS, in the order the script makes them:
 *
 *   1. a read is KEPT, under one key naming this app and this session;
 *   2. a RELOAD PAINTS IT BEFORE ANY ANSWER — while the app HOLDS the request, so no answer can exist, and
 *      the rows on screen can only have come from storage;
 *   3. A FOLD AND A RE-OPEN COMES BACK TO THE SAME CARD AT THE SAME PLACE. The panel re-points the frame at
 *      the app's entry page whenever the frame has walked away, and a fold and re-open goes through the same
 *      `openApp` — that reload is deliberate (`client/conversation.js` `openApp`: "the tab means show me this
 *      app"), so the page owes the reader the VIEW, not only the rows: which card, and how far down.
 *   4. a FAILED read never empties the screen: the rows stay and the failure is said beside them;
 *   5. the key is per session: the same browser at another session's address paints NOTHING, and the first
 *      session's read is still there afterwards.
 *
 * A URL CARRYING A NEW `?v=` IS THE VERSION BUMP: that is exactly how the panel reloads a frame after a
 * re-registration (`client/conversation.js` `drawTabs`). The page must therefore key its read on the
 * PATH and not on the whole address, which is why the bump is driven this way rather than as a bare
 * `location.reload()` — a key that included the query would lose the read on every bump and every claim
 * below would fail.
 *
 *     deno run -A test/browser-test/board_keeps_its_read.ts [--evidence <dir>]
 *
 * Exits non-zero if any claim is false. It is NOT part of `deno test`: it needs Chrome, and the rest of this
 * directory is measured the same way (`storage_probe.ts`, `frame_visit.ts`).
 */
import { evaluate, launchChrome, navigate, pressSelector, screenshot, until } from "./cdp.ts";

const args = Deno.args;
const evidenceAt = args.indexOf("--evidence");
const evidence = evidenceAt >= 0 ? args[evidenceAt + 1] : "test/browser-test/evidence-board-read";
const PAGE = new URL("../../loom/library/task-board/assets/", import.meta.url).pathname;

/** The rows `rules.ts` `rowOf` sends — six of them, one per state, so the count line has something to say. */
const ROWS = [
  ["aaaa", "The claim test fails one run in eight", "open"],
  ["bbbb", "Second", "open"],
  ["cccc", "Taken", "claimed"],
  ["dddd", "Finished", "done"],
  ["eeee", "Set down", "deferred"],
  ["ffff", "Dropped", "dropped"],
].map(([suffix, title, state]) => ({
  id: "t20261005-0100" + "00-" + suffix,
  title,
  state,
  owner: "",
  worktree: "",
  created: "2026-10-05T01:00:00.000Z",
  updated: "2026-10-05T02:00:00.000Z",
  tags: [],
  source: { who: "the person who asked", words: "put it on the board" },
  path: "/w/board/" + state + "/t20261005-010000-" + suffix + ".md",
}));

/**
 * THE APP, as far as the page can tell — and its whole state is this ONE WORD. `answer` replies with the
 * rows; `hold` takes the request and answers nothing (which is what "the request is still in flight" means
 * to a page); `gone` is a 503 with nobody behind it, loombot's own words for a channel that has no server.
 */
let mode: "answer" | "hold" | "gone" = "answer";
/** WHICH CARD THE APP REMEMBERS, as `rules.ts`'s state does: a page reports it, and every frame carries it. */
let showing: string | null = null;
/** Requests taken and not yet answered: released by `release()`, so a run cannot end with one in flight. */
const held: (() => void)[] = [];

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
  const path = new URL(req.url).pathname;
  if (req.method === "POST" && path.endsWith("/__event")) {
    let sent: { event?: string; data?: unknown } = {};
    try {
      sent = JSON.parse(await req.text());
    } catch { /* the page builds the body; a broken one answers like a broken one */ }
    const at = "2026-10-25T05:17:03.000Z";
    if (mode === "hold") {
      return await new Promise<Response>((resolve) => {
        held.push(() =>
          resolve(json(503, { ok: false, reason: "no player is connected to this app" }))
        );
      });
    }
    if (mode === "gone") {
      // LOOMBOT'S OWN WORDS for an event nobody answered: a 503 is a channel that is not answering YET.
      return json(503, { ok: false, reason: "no player is connected to this app" });
    }
    const event = String(sent.event ?? "");
    if (event === "card") {
      const id = String((sent.data as { id?: string } | undefined)?.id ?? "");
      return json(200, {
        action: "card",
        data: { board: "board", at, id, record: ROWS.find((r) => r.id === id) ?? null },
      });
    }
    if (event === "search") {
      return json(200, { action: "search", data: { board: "board", at, q: "", ids: [] } });
    }
    if (event === "close") {
      return json(200, { action: "player_left", data: { reason: "the Close button" } });
    }
    if (event === "showing") {
      showing = typeof (sent.data as { id?: unknown } | undefined)?.id === "string"
        ? (sent.data as { id: string }).id
        : null;
      return json(200, { action: "ack", data: {} });
    }
    return json(200, {
      action: "board",
      data: { board: "board", at, records: ROWS, showing },
    });
  }
  if (path.endsWith("/app.js")) {
    return new Response(await Deno.readTextFile(PAGE + "app.js"), {
      headers: { "content-type": "text/javascript; charset=utf-8" },
    });
  }
  // THE PAGE'S OWN SHEET (board.css, linked by index.html since 938ca78e 2026-11-09): without it the page is
  // unstyled, and claim 3's "how far down" is measured on a layout no reader ever sees.
  if (path.endsWith("/board.css")) {
    return new Response(await Deno.readTextFile(PAGE + "board.css"), {
      headers: { "content-type": "text/css; charset=utf-8" },
    });
  }
  if (path === "/assets/theme.css") {
    // loombot serves its palette here; this rig is about what the page DOES, so an empty sheet will do and the
    // page's own Canvas fallbacks keep it readable.
    return new Response("", { headers: { "content-type": "text/css" } });
  }
  if (/\/session\/[^/]+\/app\/[^/]+\/?$/.test(path)) {
    return new Response(await Deno.readTextFile(PAGE + "index.html"), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  return new Response("no such file in this rig", { status: 404 });
});
const origin = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
const app = (session: string, v: string) => origin + "/session/" + session + "/app/board/?v=" + v;

const claims: { claim: string; ok: boolean; saw: unknown; want: unknown }[] = [];
function check(claim: string, saw: unknown, want: unknown): void {
  claims.push({ claim, ok: JSON.stringify(saw) === JSON.stringify(want), saw, want });
}
let crashed = "";

// SHORT ON PURPOSE: the scroll offset is only a fact if the document can scroll, and a 6-row board in a
// tall window cannot. A phone is short, which is the case the card was reported from.
const chrome = await launchChrome({ width: 700, height: 480 });
const KEY = "app:w1:board:read";
try {
  /** WHAT IS ON THE PAGE, asked of the page itself: the rows it drew, its two lines, and its storage. */
  const look = () =>
    evaluate<{
      rows: number;
      count: string;
      note: string;
      channel: string;
      list: string;
      keys: string[];
      kept: number | null;
    }>(
      chrome,
      `(() => {
      const kept = JSON.parse(localStorage.getItem(${JSON.stringify(KEY)}) || "null");
      return {
        rows: document.querySelectorAll("#list .row").length,
        count: document.getElementById("count").textContent,
        note: document.getElementById("note").textContent,
        channel: document.getElementById("channel").hidden
          ? ""
          : document.getElementById("channel").textContent,
        list: document.getElementById("list").textContent,
        keys: Object.keys(localStorage).filter((k) => k.indexOf("app:") === 0).sort(),
        kept: kept && Array.isArray(kept.records) ? kept.records.length : null,
      };
    })()`,
    );

  // ── 1. THE BOARD, READ ────────────────────────────────────────────────────────────────────────────
  await navigate(chrome, app("w1", "1"));
  await until(chrome, `document.querySelectorAll("#list .row").length === ${ROWS.length}`, {
    what: "the board read from the app",
  });
  const read = await look();
  check("1. the app answered and the board is drawn", read.rows, ROWS.length);
  check("1. and the read is KEPT, under one key for this app and session", read.keys, [KEY]);
  check("1. the kept read is the whole board", read.kept, ROWS.length);

  // ── 1b. THE READER'S OWN ACTS, which the panel survives: a card opened, and a scroll ────────────────
  await pressSelector(chrome, "#list .row");
  await until(chrome, `!document.getElementById("detail").hidden`, { what: "a card opened" });
  const card = await evaluate<string>(chrome, `document.querySelector("#detail h2").textContent`);
  // THE BODY BEFORE THE SCROLL: until the card's own answer arrives the detail is the row's facts, which
  // is shorter than the card, and a scroll a short document cannot take is no scroll at all.
  await until(chrome, `document.getElementById("detail").textContent.includes("Why")`, {
    what: "the card's body, on the page",
  });
  await evaluate(chrome, `scrollTo(0, 120)`);
  // THE SCROLL WRITE IS THROTTLED to 300 ms, so the wait is what makes the kept record the truth.
  await new Promise((r) => setTimeout(r, 700));
  const viewed = await evaluate<{ showing: string | null; scroll: number }>(
    chrome,
    `JSON.parse(localStorage.getItem(${JSON.stringify(KEY)}) || "null")`,
  );
  check("1b. the open card is in the record", typeof viewed.showing === "string", true);
  check("1b. and so is where the page was scrolled to", viewed.scroll, 120);

  // ── 2. THE VERSION BUMP, WITH THE APP HOLDING THE REQUEST ─────────────────────────────────────────
  // A NEW DOCUMENT AT A NEW `?v=`, which is what `drawTabs` does after a re-registration, and the app does
  // not answer at all: anything on the screen below can only have come out of `localStorage`.
  mode = "hold";
  await navigate(chrome, app("w1", "2"));
  await until(chrome, `document.querySelectorAll("#list .row").length === ${ROWS.length}`, {
    what: "the last read painted with no answer possible",
  });
  const bumped = await look();
  check(
    "2. a reload with NO answer still has the rows (mutant: a page that paints empty first)",
    bumped.rows,
    ROWS.length,
  );
  check(
    "2. the count line is drawn from it too",
    bumped.count.startsWith(ROWS.length + " tasks"),
    true,
  );
  check("2. and the page says WHICH read it is", bumped.note.includes("the last read"), true);
  check(
    "2. the request is still in flight: the app has answered nothing",
    bumped.channel.includes("connecting to the app"),
    true,
  );
  check("2. the URL's ?v= is not part of the key", bumped.keys, [KEY]);
  // THE VIEW, not only the rows: the same card, open, at the same place — in a document that has answered
  // nothing, so it can only have come from the record.
  const view = await evaluate<{ detail: boolean; title: string; y: number }>(
    chrome,
    `(() => ({
    detail: !document.getElementById("detail").hidden,
    title: document.querySelector("#detail h2") ? document.querySelector("#detail h2").textContent : "",
    y: scrollY,
  }))()`,
  );
  check("2. the card is open again", view.detail, true);
  check("2. the SAME card", view.title, card);
  // THE PLACE may not exist yet: what the paint draws is the ROW's facts, and a row is shorter than the
  // card the read brings back. So the offset is aimed at now, and what is left of it is applied when the
  // first read answers — which is the next claim.
  const probe = await evaluate<{ keptScroll: number; docH: number; winH: number }>(
    chrome,
    `(() => ({
    keptScroll: JSON.parse(localStorage.getItem(${JSON.stringify(KEY)}) || "null").scroll,
    docH: document.documentElement.scrollHeight,
    winH: innerHeight,
  }))()`,
  );
  check(
    "2. the offset is in the record, and the document is not tall enough yet",
    [probe.keptScroll, probe.docH <= probe.winH],
    [120, true],
  );

  // ── 2b. THE ANSWER ARRIVES: the page is as tall as it was, and the rest of the offset is applied ────
  mode = "answer";
  for (const go of held.splice(0)) go();
  await until(chrome, `document.documentElement.scrollHeight > innerHeight`, {
    what: "the card body arrived and the page grew",
  });
  const settled = await evaluate<{ y: number; title: string; detail: boolean }>(
    chrome,
    `(() => ({
    y: scrollY,
    title: document.querySelector("#detail h2").textContent,
    detail: !document.getElementById("detail").hidden,
  }))()`,
  );
  check(
    "2b. the SAME card, at the SAME place, once the read made the page tall enough",
    [settled.detail, settled.title, settled.y],
    [true, card, 120],
  );

  // ── 3. THE READ THAT FAILS, AND THE SCREEN IT DOES NOT EMPTY ──────────────────────────────────────
  // A page learns of a failure when it ASKS, so the app is gone and the panel's own "something changed" —
  // the one document event the injected line turns a push into — is what fires the read.
  mode = "gone";
  await evaluate(
    chrome,
    `document.dispatchEvent(new CustomEvent("loom/app-changed", { detail: {} }))`,
  );
  await until(chrome, `!document.getElementById("channel").hidden`, {
    what: "the channel says the app is not answering",
  });
  const failed = await look();
  check(
    "3. the failure is in words, with loombot's reason",
    failed.channel.includes("no player is connected to this app"),
    true,
  );
  check(
    "3. and it says the rows are the last read",
    failed.channel.includes("The board below is the last read and stays readable"),
    true,
  );
  check(
    "3. the rows are STILL THERE (mutant: a failure that clears the screen)",
    failed.rows,
    ROWS.length,
  );
  check("3. a failed read did not overwrite the kept one", failed.kept, ROWS.length);

  // ── 4. RELOADED AGAIN, STILL FAILING: THE OLD READ FIRST, THE FAILURE BESIDE IT ───────────────────
  await navigate(chrome, app("w1", "3"));
  // NOT "the channel line is showing": a fresh document shows it from its first paint, saying "connecting to
  // the app…" (src/app.js channelText) — so that wait returned before any read had failed and measured the
  // connecting line. The failure is its own words.
  await until(chrome, `document.getElementById("channel").textContent.includes("not answering")`, {
    what: "the fresh document's read failed and said so",
  });
  const again = await look();
  check("4. a reload paints the old read first", again.rows, ROWS.length);
  check(
    "4. and the failure line is beside the rows, not instead of them",
    again.channel.includes("not answering"),
    true,
  );
  check(
    "4. the note still names the read it painted",
    again.note.includes("2026-10-25"),
    true,
  );
  await Deno.mkdir(evidence, { recursive: true });
  await screenshot(chrome, evidence + "/board-after-a-bump-with-the-app-gone.png");

  // ── 5. ANOTHER SESSION IN THE SAME BROWSER PAINTS NOTHING ────────────────────────────────────────
  await navigate(chrome, app("w2", "1"));
  await until(
    chrome,
    // The read has RESOLVED when the list stops saying it is connecting; the channel line alone is not that
    // signal (it is on screen from the first paint, "connecting to the app…").
    `!document.getElementById("list").textContent.includes("connecting")`,
    { what: "the second session's read resolved, one way or the other" },
  );
  const other = await look();
  check("5. another session's page paints none of the first session's rows", other.rows, 0);
  check(
    "5. and says what happened, never 'this board is empty'",
    other.list.includes("this board is empty"),
    false,
  );
  check(
    "5. it says the board could not be read, rather than drawing one",
    other.list.includes("the board could not be read"),
    true,
  );
  // AND THE FIRST SESSION'S READ IS UNTOUCHED: this browser still holds it, whole, and the session that
  // could not read wrote nothing of its own over it.
  check("5. the first session's kept read is still there and whole", other.kept, ROWS.length);
  check("5. and a session that could not read kept nothing", other.keys, [KEY]);
} catch (e) {
  // ONE LINE, NOT A STACK: the claims judged so far are reported below, and the rig fails.
  crashed = e instanceof Error ? e.message : String(e);
} finally {
  for (const go of held.splice(0)) go();
  await chrome.stop();
  await chrome.removeProfile();
  await server.shutdown();
}

const bad = claims.filter((c) => !c.ok);
await Deno.mkdir(evidence, { recursive: true });
await Deno.writeTextFile(
  evidence + "/report.json",
  JSON.stringify({ at: new Date().toISOString(), origin, claims }, null, 2) + "\n",
);
for (const c of claims) {
  console.log(
    (c.ok ? "ok   " : "FAIL ") + c.claim +
      (c.ok
        ? ""
        : "\n       saw " + JSON.stringify(c.saw) + "\n       want " + JSON.stringify(c.want)),
  );
}
if (crashed) console.log("FAILED: the rig did not reach all its claims: " + crashed);
console.log(
  bad.length === 0 && !crashed
    ? "ALL CLAIMS HOLD (" + claims.length + ")"
    : bad.length + " CLAIM(S) FALSE of " + claims.length +
      (crashed ? ", and the run stopped short" : ""),
);
// AN EXPLICIT EXIT EITHER WAY: with every claim judged and the browser stopped, something under cdp.ts keeps
// the event loop alive for ~60 s (measured 2026-12-17: verdict at 3.3 s, process gone at 63 s).
Deno.exit(bad.length > 0 || crashed ? 1 : 0);
