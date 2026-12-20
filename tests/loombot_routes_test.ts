// loombot over HTTP, against a real server on a real port — the routes the redesign added, and the ones it
// changed shape. NEW 2026-09-22 with d11f5de; the path and the derived id went on 2026-10-01, and since
// 2026-11-08 a session is a FOLDER under the daemon's own workdir, which is what lists it.
//
// Through `fetch` rather than by calling the handler: the route regexes, the method checks and the status
// codes are the thing under test, and none of them is exercised by calling `Registry` directly.
//
// HOME is a temp directory here and every WORKDIR is one too: a session is a folder under
// `<workdir>/.loom/sessions/`, so a registry handed the real HOME would write this machine's sessions into a
// person's panel — and would LIST them, which is the half that used to be a file's job.
import { completionSseResponse } from "./fixtures/fake_streams.ts";
import {
  assert,
  assertEquals,
  assertMatch,
  assertNotEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { join } from "@std/path";
import { existsSync } from "@std/fs";
import { Registry, sessionFolders } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { SEND_IDS_REMEMBERED } from "../loombot/routes.ts";
import { appendSession, loadSession } from "../loom/sessions.ts";
import { snapshotReply } from "../loom/shown.ts";
import { AUTH, authedSocket, opened, sessionCookie } from "./authed.ts";
import { until } from "./poll.ts";
import { encodeBase64 } from "@std/encoding/base64";
import { childEnv } from "./spawned.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { Session } from "../loom/session.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * The token this file's servers run with, presented as the cookie a logged-in browser would send.
 *
 * There is no unauthenticated mode — `serveRegistry` throws on an empty token — so every request here
 * carries the cookie that `POST /login` plants. The login flow itself is `tests/loombot_pairing_test.ts`; this
 * file is about the routes behind it.
 */
/**
 * MINTED, not spelled (2026-09-22): the cookie is a signature over a timestamp keyed by the token, so it is
 * built by the same code the server builds it with.
 *
 * **SET PER SERVER, not once for the file** (2026-09-23): the cookie's NAME now carries a hash of the
 * instance's scope (loombot/auth.ts `cookieName`) and `withServer` gives every test a fresh temp scope, so one
 * value for the file would be a cookie addressed to a server that no longer exists — a 401 everywhere. It is
 * safe as file-level state because `withServer` is the only thing here that starts a server and the tests in
 * one file run one at a time: `deno test --parallel` parallelises FILES. This file already depends on that,
 * since `withServer` sets the process-global HOME.
 */
let HEAD = { cookie: "" };

interface Ctx {
  /** host:port of the running server. */
  base: string;
  reg: Registry;
  home: string;
  /** The temp root HOME sits under — OUTSIDE home, which is now only useful for testing the confinement. */
  root: string;
  mkws: (rel: string) => Promise<string>;
}

async function withServer(
  fn: (c: Ctx) => Promise<void>,
  provider?: string,
  extra?: { maxInlineImages?: number },
): Promise<void> {
  const root = await scratchDir("loombot_routes_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(root, "s.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify(Array.from({ length: 20 }, () => ({ final: "ACK" }))),
  );
  const reg = new Registry({
    home,
    // THE LOOMBOT WORKDIR: what every session this registry adopts works in, and the boundary the picker
    // used to be confined to. Handed here rather than by a path on the wire, which is the change.
    workdir: home,
    // As `serve.ts` spells it: no `sessionFile`, and a `workdir` the registry is expected to override.
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: join(root, "not-a-workspace"),
      provider: provider ?? "scripted:" + script,
      task: "",
      mode: "interactive",
      ...extra,
    }),
  });
  // THE SCOPE is the temp home: these tests browse and open workspaces under it, which is what a scope is
  // for. It is passed rather than inferred because `serveRegistry` is not `main` — only the binary reads a
  // working directory (and resolves it), and a test that had to chdir to say this would be a test that could
  // not run beside another.
  const server = serveRegistry(reg, 0, { ...AUTH, scope: home, hostname: "127.0.0.1", home });
  const port = (server.addr as Deno.NetAddr).port;
  HEAD = { cookie: await sessionCookie(home) };
  try {
    await fn({
      base: "127.0.0.1:" + port,
      reg,
      home,
      root,
      // Under HOME, because that is where a session's directory can be: the picker and POST /apis/sessions are confined
      // to home (Xiaohu, 2026-09-22), so a fixture outside it would be testing a path the product refuses.
      mkws: async (rel: string) => {
        const p = join(home, rel);
        await Deno.mkdir(p, { recursive: true });
        return p;
      },
    });
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

/** A JSON request whose body is READ — an unread body is a resource leak the test sanitizer reports. */
async function post(base: string, path: string, body?: unknown): Promise<
  { status: number; json: Record<string, unknown> }
> {
  const res = await fetch("http://" + base + path, {
    method: "POST",
    ...(body === undefined ? { headers: HEAD } : {
      headers: { ...HEAD, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

/**
 * THE ROWS A SERVED DOCUMENT WAS BUILT WITH: `PANEL_BOOT`, the panel's own first paint (`loombot/page_boot.ts`).
 * Read out of the bytes rather than from `registry.list()`, because the question a test about the picker asks is
 * what the BROWSER got, and the boot line is the only place the served rows exist.
 */
function bootRows(html: string): number {
  const at = html.indexOf("var PANEL_BOOT = ");
  assert(at >= 0, "the document carries the panel's first paint");
  const end = html.indexOf(";\n", at);
  assert(end > at, "and the line is terminated");
  return (JSON.parse(html.slice(at + "var PANEL_BOOT = ".length, end)) as unknown[]).length;
}
async function get(base: string, path: string): Promise<{ status: number; json: unknown }> {
  const res = await fetch("http://" + base + path, { headers: HEAD });
  const text = await res.text();
  try {
    return { status: res.status, json: JSON.parse(text) };
  } catch {
    return { status: res.status, json: text };
  }
}

// A CONVERSATION'S PATH: the id IS the folder name, which is what lets two sessions share a directory.
const convo = (dir: string, id: string) => join(dir, ".loom", "sessions", id, "conversation.jsonl");

Deno.test("routes: GET /apis/sessions is the panel and POST creates a NEW row each time, named by its request and delivering nothing", async () => {
  // The two calls the page makes on every load and on start. **POST TAKES NO PATH ANY MORE AND IS NOT
  // IDEMPOTENT** (2026-10-01): a session comes into existence in the loombot WORKDIR, and it has a conversation
  // file of its own — so a second request is a second session, and there is no directory for the body to name.
  //
  // **AND SINCE 2026-10-22 IT DELIVERS NOTHING** (card t20261022-043219-09eb): the row is created and named
  // from this text, and the text reaches the agent through the ORDINARY send, made by the page that can make
  // it. That is what lets a first message carry a picture: an upload needs the session's id, and the words
  // used to be in the conversation before the id came back — measured on the deployed client, they went
  // without their pictures. So what is pinned here is a ROW WITH A NAME AND NO TURN.
  //
  // WOULD BREAK: an id derived from a path (there is no path), a blank request accepted (a session with
  // nothing in it is exactly what lazy creation refuses), a refusal with no reason (the page could only say
  // 400), two requests sharing an id, a name that is not the first request, or a turn sent from HERE (a page
  // cannot add its pictures to a message that has already gone).
  await withServer(async (c) => {
    assertEquals(await get(c.base, "/apis/sessions"), { status: 200, json: [] }, "no sessions yet");

    const first = await post(c.base, "/apis/sessions", {
      text: "fix the parser\n  please",
      hold: true,
    });
    assertEquals(first.status, 200, JSON.stringify(first.json));
    assertEquals(first.json.ok, true);
    const id = String(first.json.id);
    assert(/^\d{8}T\d{6}/.test(id), "the id is a compact timestamp, and never displayed: " + id);
    assertEquals(
      first.json.name,
      "fix the parser please",
      "the first request IS the name, normalized",
    );

    // THE ROW: the name as its text — read from the NAME FILE, because there is no conversation yet — the
    // WORKDIR as its path (the body asked for nothing and nothing was read from it), and CLOSED, because
    // creating a row is not opening a session any more.
    const rows = (await get(c.base, "/apis/sessions")).json as Array<Record<string, unknown>>;
    assertEquals(rows.length, 1);
    assertEquals(rows[0].id, id);
    assertEquals(rows[0].title, "fix the parser please", "named before anything is said in it");
    assertEquals(rows[0].path, c.home, "the loombot workdir");
    assertEquals(rows[0].open, false, "a row, not a running session: the first send opens it");
    // AND NOTHING WAS SAID: no turn, no preview, and no conversation file — the state a first message is
    // created into, which is the whole point of the route having stopped sending.
    assertEquals(rows[0].turns, 0, "the request names the row and does not send it");
    assertEquals(rows[0].last, "", "and there is nothing to preview");

    // A SECOND REQUEST IS A SECOND SESSION, wearing the same name — the invariant, all the way from the
    // route: nothing keys on a name, and nothing refuses a duplicate either.
    const second = await post(c.base, "/apis/sessions", {
      text: "fix the parser\n  please",
      hold: true,
    });
    assertEquals(second.status, 200);
    assert(String(second.json.id) !== id, "two requests, two ids: " + JSON.stringify(second.json));
    assertEquals(second.json.name, "fix the parser please", "and one name between them");
    assertEquals(((await get(c.base, "/apis/sessions")).json as unknown[]).length, 2);

    // Refusals, with the reason, and no row added for any of them.
    const blank = await post(c.base, "/apis/sessions", { text: "   \n\t " });
    assertEquals(blank.status, 400);
    assertEquals(blank.json.ok, false);
    // A REFUSAL WITH A REASON A PERSON CAN READ; the words are copy, the status and ok:false are above.
    assert(String(blank.json.reason ?? "").trim() !== "", "and it says why");
    const wrong = await post(c.base, "/apis/sessions", { text: 42 });
    assertEquals(wrong.status, 400, "a request that is not text is not a request");
    assertEquals(wrong.json.ok, false);
    const garbage = await post(c.base, "/apis/sessions");
    assertEquals(garbage.status, 400);
    assertStringIncludes(
      String(garbage.json.reason),
      "expected JSON",
      "a bad body says what it wanted",
    );
    assertEquals(
      ((await get(c.base, "/apis/sessions")).json as unknown[]).length,
      2,
      "no row for a refusal",
    );

    // **AND THE CONTRACT BEFORE 2026-10-22 STILL STANDS**, because a page that was open across the deploy sends
    // this and means it: with no `hold` in the body the machine opens the session and delivers the text exactly
    // as it always did. Deploying loombot under a live tab must not swallow its first message.
    const legacy = await post(c.base, "/apis/sessions", { text: "the old way of asking" });
    assertEquals(legacy.status, 200, JSON.stringify(legacy.json));
    const legacyRow = ((await get(c.base, "/apis/sessions")).json as Array<Record<string, unknown>>)
      .find((row) => row.id === legacy.json.id)!;
    assertEquals(legacyRow.open, true, "no hold: the machine opened it, as before");
    assert(Number(legacyRow.turns) >= 1, "and the words went to the agent, as before");
  });
});

Deno.test("routes: `/` IS the session document, so the picker can attach a picture too", async () => {
  // THE FAULT THIS REPLACED, measured before it was fixed (card t20261022-043219-09eb): the page at `/` was a
  // document of its own whose composer had NO `#chips` element and no paste handler, so a screenshot pasted
  // on it was dropped on the floor while the SAME client's session page sent text and pictures as one
  // message. Two pickers, one of them unable to attach, is a difference with no case behind it — and `/` is
  // now the session document with no session in it, which is also what the relay client serves at `/client/`.
  await withServer(async (c) => {
    const root = await (await fetch("http://" + c.base + "/", { headers: HEAD })).text();
    const session =
      await (await fetch("http://" + c.base + "/session/20260101T000000", { headers: HEAD }))
        .text();
    // ONE DOCUMENT, ONE SCRIPT: the two addresses load the same bundle, which is what makes the picker able
    // to paste at all (`#chips`, and the upload path that names the session it is going to make).
    const script = (html: string) => (html.match(/src="\/assets\/[^"]+\.js"/) ?? [""])[0];
    assertEquals(script(root), script(session), "the picker and a conversation are one page");
    assertStringIncludes(root, 'id="chips"', "the picker's composer can hold an attachment");
    assertStringIncludes(root, 'id="composermsg"', "and it has one line for a refusal");
    // AND THE OLD PAGE'S OWN ELEMENTS WENT WITH IT: they are `loombot/home_page.ts`'s, and nothing serves it.
    // `class="welcome"` IS THE ONE THAT CAME BACK (2026-10-22, card t20261022-t20261023-012413-c951): the
    // greeting belongs to the picker, and that card measured it missing; `#grant`, `#startmsg` and `#home` are
    // still gone on purpose, so they stay in this list and the greeting is asserted PRESENT, by name.
    for (const gone of ['id="startmsg"', 'id="grant"', 'id="home"']) {
      assertEquals(root.includes(gone), false, "the picker no longer carries " + gone);
    }
    assertStringIncludes(root, 'class="welcome"', "the greeting is back, and it is the picker's");
  });
});

Deno.test("routes: the page names the directory a session works in", async () => {
  // **A SESSION DOES NOT CHOOSE A DIRECTORY.** The boundary is the loombot WORKDIR, fixed when the process
  // starts, so a browser has nothing to ask for and a route that answered would be an answer to a question
  // nobody can put.
  //
  // WHAT IS PINNED HERE IS THE PAGE'S HALF: the page a person starts a session from names the WORKDIR, and
  // asks nothing. The three 404s (`/dirs`, `/dirs?path=`, `POST /dirs/new`) were asserted HERE as well as in
  // `loombot_scope_test.ts`, which drives them against a SPAWNED loombot and does not read the folder-maker's
  // own directory check - that one is the surviving assertion (criterion D: a deleted route asserted in three
  // places is asserted in one).
  const root = await scratchDir("loombot_routes_picker_");
  const home = join(root, "home");
  await Deno.mkdir(join(home, "work", "api"), { recursive: true });
  const reg = new Registry({
    home,
    // THE WORKDIR: what a session works in, and the one thing the page states.
    workdir: home,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: join(root, "not-a-workspace"),
      provider: "scripted:[]",
      task: "",
      mode: "interactive",
    }),
  });
  const server = serveRegistry(reg, 0, { ...AUTH, scope: home, hostname: "127.0.0.1", home });
  const was = HEAD;
  HEAD = { cookie: await sessionCookie(home) };
  try {
    const base = "127.0.0.1:" + (server.addr as Deno.NetAddr).port;

    // THE SENTENCE, on the page a session starts from.
    const pageBody = await page(base, "/");
    assertEquals(pageBody.status, 200);
    assertStringIncludes(
      pageBody.body,
      home,
      "the page names the directory a session may read and write",
    );
  } finally {
    HEAD = was;
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

Deno.test("routes: POST /session/<id>/delete takes the row, ARCHIVES the conversation, and 404s for what is not there", async () => {
  // **WHAT REPLACED `/forget` AND `/clear`** (2026-10-01). Forgetting dropped the row and left the
  // conversation where it was, because a workspace WAS a directory and opening the folder again brought the
  // history back. A session is CREATED rather than opened, so that undo is gone, and this verb archives
  // instead — the page is TOLD where the archive is, or a person pressing delete has no way to know the
  // record was kept.
  //
  // WOULD BREAK: a 200 for an id that is not a session (the page cannot tell a stale row from a real one);
  // a delete that removed the file (the record is gone and there is no undo at all); an index not rewritten
  // (the row is back after a restart).
  await withServer(async (c) => {
    const made = await post(c.base, "/apis/sessions", { text: "deletable" });
    const id = String(made.json.id);
    appendSession(convo(c.home, id), [{ role: "user", from: "human", content: "STILL-ON-DISK" }]);

    const gone = await post(c.base, "/session/" + encodeURIComponent(id) + "/delete");
    assertEquals(gone.status, 200);
    assertEquals(gone.json.ok, true);
    const archived = String(gone.json.archived);
    assertEquals(
      join(archived, ".."),
      join(convo(c.home, id), ".."),
      "archived beside the conversation",
    );
    assert(
      /deleted-\d{8}T\d{6}\.jsonl$/.test(archived),
      "named for when it was deleted: " + archived,
    );
    assertStringIncludes(
      await Deno.readTextFile(archived),
      "STILL-ON-DISK",
      "with the history in it",
    );
    assertEquals(existsSync(convo(c.home, id)), false, "and nothing left at the live path");
    assertEquals(
      ((await get(c.base, "/apis/sessions")).json as unknown[]).length,
      0,
      "off the panel",
    );
    // **AND OUT OF THE LIST, WHICH IS THE FOLDER**: a session is a folder holding a conversation, and the
    // delete archived that conversation — so the next start does not list it, and there is no list file that
    // has to agree with anything.
    assertEquals(
      sessionFolders(c.home),
      [],
      "and out of the list, because the folder no longer holds a conversation",
    );

    const again = await post(c.base, "/session/" + encodeURIComponent(id) + "/delete");
    assertEquals(again.status, 404, "a row that is not there is a 404, so the page can say so");
    assertEquals(again.json.ok, false);

    // AND A DELETED ID IS NEVER REISSUED: the next session is its own stamp, and a session that was
    // deleted cannot come back wearing the id a bookmark still names. (The SAME-SECOND case — the one the
    // retired set exists for — is pinned in `registry_test.ts`, where the clock can be held still.)
    const back = await post(c.base, "/apis/sessions", { text: "another one" });
    assert(String(back.json.id) !== id, "the deleted id is not handed out again");
    const rows = (await get(c.base, "/apis/sessions")).json as Array<Record<string, unknown>>;
    assertEquals(rows.length, 1);
    assertEquals(rows[0].id, back.json.id);
    assertEquals(rows[0].title, "another one", "and the new session is named by its own request");
  });
});
Deno.test("routes: the machine spells a session `/session/<id>` and the OLD `/a/<id>` is a 404 — no alias, no redirect", async () => {
  // THE OWNER'S RULING (2026-11-11, `/a/` -> `session`): `a` was the MACHINE's word (AGENT), the relay side
  // already said `/server/<id>/session/<id>`, and the owner wanted ONE word. So `machinePath`
  // (`client/platform.relay.js`) now drops the mount and swaps nothing.
  //
  // WHY THE 404 AND NOT A REDIRECT: a redirect would keep the wrong word alive in every bookmark and in
  // every address the machine hands out (an app's `url`, a row's `href`), which is the thing the rename is
  // for. Deleting it is a one-line statement of that, and this is the test that holds it.
  //
  // THE CONTROL IS THE `/session/` LOOKUP BELOW, and it is what makes the 404 mean something: without it a
  // 404 here could be a session that was never created. Same id, same server, one spelling that answers.
  //
  // WOULD BREAK: one route regex left on `/a/` (a machine that keeps answering the old word for ONE verb),
  // or a redirect added 'for compatibility' (the old word stays in the wild).
  await withServer(async (c) => {
    const made = await post(c.base, "/apis/sessions", { text: "old address" });
    const id = encodeURIComponent(String(made.json.id));
    // THE OLD WORD, SPELLED HERE ON PURPOSE: this is the only file in the tree that should still name it.
    const OLD = "/" + "a/" + id;
    const NOW = "/session/" + id;
    // ① THE CONTROL: the session is real, and its page answers under the one word.
    const live = await get(c.base, NOW);
    assertEquals(live.status, 200, "the session page answers at /session/<id>");
    // ② EVERY ROUTE THE MACHINE HAS FOR ONE SESSION, under the old word, and every one of them is gone.
    const verbs: [string, string][] = [
      [OLD, "GET"],
      [OLD + "/apps", "GET"],
      [OLD + "/open", "POST"],
      [OLD + "/rename", "POST"],
      [OLD + "/model", "POST"],
      [OLD + "/delete", "POST"],
      [OLD + "/app/viewer/", "GET"],
    ];
    for (const [path, method] of verbs) {
      const r = method === "GET" ? await get(c.base, path) : await post(c.base, path);
      assertEquals(
        r.status,
        404,
        method + " " + path + " must be the machine's own 404: " + JSON.stringify(r.json),
      );
    }
    // ③ AND THE SESSION IS STILL THERE — the 404s above refused a SPELLING, they did not take a row.
    const rows = (await get(c.base, "/apis/sessions")).json as Array<Record<string, unknown>>;
    assertEquals(rows.length, 1, "the old spelling refused, and nothing was deleted");
  });
});

Deno.test("delete: a RUNNING agent is STOPPED, and the session's history is archived", async () => {
  // The route half of `Registry.delete` (`registry_test.ts` pins the registry half). What a person sees:
  // the session leaves the panel, its agent stops, and its conversation is still readable as an archive.
  //
  // WOULD BREAK: a delete that left the agent running (work nothing can reach — `closeAll` iterates the
  // rows, so a row taken out of the map while its agent lives is an agent nothing will ever stop), and a
  // delete that archived nothing (the record is gone).
  await withServer(async (c) => {
    const made = await post(c.base, "/apis/sessions", { text: "REMEMBER-THIS" });
    const id = String(made.json.id);
    const s = await c.reg.open(id);
    s.send("REMEMBER-THIS");
    await until(
      "the first conversation to reach the disk",
      () => loadSession(convo(c.home, id)).some((m) => String(m.content).includes("REMEMBER-THIS")),
      () => JSON.stringify(loadSession(convo(c.home, id))),
    );

    const r = await post(c.base, "/session/" + encodeURIComponent(id) + "/delete");
    assertEquals(r.status, 200);
    assertEquals(r.json.ok, true);
    assertStringIncludes(
      await Deno.readTextFile(String(r.json.archived)),
      "REMEMBER-THIS",
      "the history is kept, beside itself",
    );
    assertEquals(
      existsSync(convo(c.home, id)),
      false,
      "and there is no live conversation any more",
    );
    assertEquals(
      c.reg.list().find((w) => w.id === id),
      undefined,
      "the row is gone from the panel",
    );
    assert(s.rollout.root?.terminal, "and the agent that was running is stopped");
  });
});

Deno.test("open: a CLOSED row is started by one POST, and a RUNNING one is answered where it is", async () => {
  // THE PRESS THAT STARTS A SESSION WITHOUT LOADING ANYTHING (card t20261024-035214-0959).
  //
  // `GET /session/<id>` starts a session and so does its socket, and both of those need a document or a socket to
  // arrive. A page that SWITCHES to another session inside itself has neither — `client/conversation.js`
  // `switchTo`, which on the relay home is the only kind of switch there is — so a closed row pressed there
  // started nothing and sat under the divider still labelled `closed` while its conversation was on screen.
  //
  // AND THE DELICATE HALF IS THE SECOND PRESS. Xiaohu (2026-09-25): pressing a RUNNING agent must not move
  // its row. `registry.open` stamps `startedAt` only in the branch that CREATES a session, so a second
  // press is answered with the row it already is — and the stamp assertion below is what pins that, rather
  // than the row merely looking right.
  //
  // WOULD BREAK: a stamp taken on the already-open branch (the row jumps to the top on a press that should
  // not move it), a 500 for an id this registry does not hold (a stale row reads as loombot failing), a row
  // in the answer that is not the panel's own shape (the page would draw nothing), or a second call that
  // answers differently from the first (the page cannot tell "started" from "already there").
  await withServer(async (c) => {
    // THREE ROWS, CREATED AND NOT STARTED (`hold`: the row and its name, and the first send is the page's).
    // A plain `{text}` would open each session as it created it, which is the one thing this test has to
    // have a row without.
    const ids: string[] = [];
    for (const text of ["first", "second", "third"]) {
      ids.push(String((await post(c.base, "/apis/sessions", { text, hold: true })).json.id));
    }
    const [a, b, shut] = ids;
    await c.reg.open(a);
    await c.reg.open(b);
    // THE PREMISE, in the panel's own order: two running (newest start first, above the divider) and one
    // closed (below it).
    assertEquals(
      c.reg.list().map((r) => r.id),
      [b, a, shut],
      "two running rows, then the closed one",
    );
    assertEquals(c.reg.list().map((r) => r.running), [true, true, false]);
    const stamp = (id: string) => c.reg.sessions.get(id)!.startedAt;
    const wasB = stamp(b);
    const wasA = stamp(a);
    assert(wasB > wasA, "b started after a, which is why it is on top: " + wasB + " vs " + wasA);

    // ① THE PRESS: one POST, and the row comes back started.
    const opened = await post(c.base, "/session/" + encodeURIComponent(shut) + "/open");
    assertEquals(opened.status, 200);
    assertEquals(opened.json.ok, true);
    const row = opened.json.row as Record<string, unknown>;
    assertEquals(row.id, shut);
    assertEquals(row.running, true, "the answer says the row is running");
    assertNotEquals(row.status, "closed", "and no longer says closed: " + JSON.stringify(row));
    // THE SHAPE IS THE PANEL'S OWN ROW — every field `GET /apis/sessions` sends, because the page hands this
    // straight to the renderer. A projection of its own here would be a second answer to "what is a row".
    const listRows = (await get(c.base, "/apis/sessions")).json as Array<Record<string, unknown>>;
    const fromList = listRows.find((r) => r.id === shut)!;
    assertEquals(
      Object.keys(row).sort(),
      Object.keys(fromList).sort(),
      "the same fields as the list",
    );
    assertEquals(
      row.rev,
      fromList.rev,
      "and the same rev, so the page cannot see two accounts of one row",
    );

    // ② THE PROPERTY: NO RUNNING ROW MOVED. The started row is newest and goes to the top of the running
    // group; the rows that were already there keep their places AND their stamps.
    assertEquals(
      c.reg.list().map((r) => r.id),
      [shut, b, a],
      "the started row on top, the rest in place",
    );
    assertEquals(stamp(a), wasA, "a running row keeps its start stamp");
    assertEquals(stamp(b), wasB, "both of them");

    // ③ A SECOND AND THIRD PRESS, now that it is running: the same answer, and NOTHING MOVES.
    //
    // THE STAMP IS READ BEFORE THEM, which is the whole of this assertion: a number read after the press
    // and compared with itself can never fail, and that is exactly the shape of a test that proves
    // nothing. `startedAt` is the row's place in the running group, so an unchanged number IS "its row
    // did not move".
    const started = stamp(shut);
    const again = await post(c.base, "/session/" + encodeURIComponent(shut) + "/open");
    assertEquals(again.json, opened.json, "an already-running session is answered with what it is");
    assertEquals(stamp(shut), started, "and no start is stamped on the already-open branch");
    const third = await post(c.base, "/session/" + encodeURIComponent(shut) + "/open");
    assertEquals(third.json, opened.json, "every time");
    assertEquals(stamp(shut), started, "still nothing stamped, on the third press");
    assertEquals(
      c.reg.list().map((r) => r.id),
      [shut, b, a],
      "so no row moves under a press that changes nothing",
    );

    // ④ AN UNKNOWN ID IS A 404 THAT NAMES IT, never a 500 (the same answer `/session/<id>/ws` gives): a row left
    // in a page that has been open a while is the ordinary way to ask about one.
    const gone = await post(c.base, "/session/no-such-session/open");
    assertEquals(gone.status, 404);
    assertEquals(gone.json.raw, "no such session: no-such-session");
  });
});

Deno.test("routes: /session/<id>/app/<name> serves the app in THAT session", async () => {
  // An app belongs to ONE session — and two sessions may each hold an app called `chess`, which with one
  // loombot workdir is the ordinary case rather than a contrived one. WOULD BREAK: one app store for the whole
  // server, and opening chess in one session serves the other session's board.
  //
  // The fixture is a REGISTRATION, the way an MCP server makes one (`loombot/registered.ts`,
  // `tracking:apps-register-themselves`): an app exists because it registered, not because a directory
  // appeared. The route is the same route either way.
  await withServer(async (c) => {
    const one = String((await post(c.base, "/apis/sessions", { text: "one" })).json.id);
    const two = String((await post(c.base, "/apis/sessions", { text: "two" })).json.id);
    const publish = (id: string, files: Record<string, string>) =>
      c.reg.registered.register(
        id,
        { name: "chess", files },
        { worker: "w-1", agent: "root", root: true, server: "chess" },
      );
    publish(one, { "index.html": "<h1>ONE-BOARD</h1>" });
    publish(two, { "index.html": "<h1>TWO-BOARD</h1>" });

    const first = await fetch("http://" + c.base + "/session/" + one + "/app/chess", {
      headers: HEAD,
    });
    assertEquals(first.status, 200);
    assert((first.headers.get("content-type") ?? "").includes("text/html"));
    // CONTAINS, not equals: loombot splices its own one line into a page it serves (the panel dismiss and
    // `loom/app-changed`, `loombot/routes.ts` `appPageSnippet`), and the app's own bytes are all still there.
    const pageText = await first.text();
    assertStringIncludes(pageText, "<h1>ONE-BOARD</h1>");
    // **AND THE CHANGE EVENT CARRIES THE APP'S NAMES AND ITS NUMBER** (card t20261024-061052-2740):
    // `detail.parts` says WHAT changed and `detail.rev` says WHETHER the page has already handled it. It is
    // dispatched as a `CustomEvent` — still an `Event`, so every page that listens with a plain function is
    // unaffected — and each field is validated on the way in, at `null` when the app said nothing.
    assertStringIncludes(
      pageText,
      "new CustomEvent('loom/app-changed', { detail: { parts: parts, rev: rev } })",
      "the served page does not hand over the names and the number",
    );
    assertStringIncludes(
      pageText,
      "var parts = Array.isArray(d.parts) ? d.parts : null;",
      "the snippet does not validate the names",
    );
    assertStringIncludes(
      pageText,
      "typeof d.rev === 'number'",
      "the snippet does not validate the number",
    );

    const second = await fetch("http://" + c.base + "/session/" + two + "/app/chess", {
      headers: HEAD,
    });
    assertStringIncludes(
      await second.text(),
      "<h1>TWO-BOARD</h1>",
      "the same app name in another session is another app",
    );

    // A file inside the app, and the 404 for one that is not there. Re-registering is the refine loop: the
    // same server, the same name, new bytes.
    publish(one, { "index.html": "<h1>ONE-BOARD</h1>", "app.js": "// one" });
    const js = await fetch("http://" + c.base + "/session/" + one + "/app/chess/app.js", {
      headers: HEAD,
    });
    assertEquals(js.status, 200);
    assertStringIncludes(await js.text(), "// one");
    const missingFile = await fetch("http://" + c.base + "/session/" + two + "/app/chess/app.js", {
      headers: HEAD,
    });
    assertEquals(missingFile.status, 404, "and it is not visible from the other session");
    await missingFile.body?.cancel();

    // An id that is no session cannot be an app path either — there is no session to hold a registration.
    const nowhere = await fetch("http://" + c.base + "/session/20990101T000000/app/chess", {
      headers: HEAD,
    });
    assertEquals(nowhere.status, 404);
    assertStringIncludes(await nowhere.text(), "no such session");
  });
});
/** An HTML page as a browser would ask for it: the body as text, never parsed as JSON. */
async function page(base: string, path: string): Promise<{ status: number; body: string }> {
  const res = await fetch("http://" + base + path, {
    headers: { ...HEAD, accept: "text/html,application/xhtml+xml" },
  });
  return { status: res.status, body: await res.text() };
}

Deno.test("routes: the browser's OWN /favicon.ico request is answered, not refused", async () => {
  // EVERY BROWSER ASKS FOR /favicon.ico on its own, whether or not a page mentions one. Until 2026-10-01 the
  // answer was a 401 before login and the 404 below it after: one meaningless line in every console, on a
  // page that is otherwise working (reported by the real-browser check of the panel). There is no icon to
  // serve and none is wanted -- the tab wears the title -- so the answer is the empty one, and it is the
  // same answer for every caller: no cookie needed, no session, no body, nothing disclosed.
  //
  // WOULD BREAK: the favicon falling through to the guard (the 401 is back), an icon served as if there were
  // one, and a route that answers for a verb the browser does not use.
  await withServer(async (c) => {
    const icon = await fetch("http://" + c.base + "/favicon.ico", { headers: HEAD });
    assertEquals(icon.status, 204, "the icon the browser asks for is answered, not refused");
    assertEquals(await icon.text(), "", "with no body at all");
    assert(
      icon.headers.get("cache-control"),
      "and with a cache header, so it is not asked for on every navigation",
    );

    // ANONYMOUS TOO: the login page is a page, the browser asks for its icon as well, and a request that
    // asks for nothing and says nothing is not the guard's business. This is the console line being removed.
    const anon = await fetch("http://" + c.base + "/favicon.ico");
    assertEquals(anon.status, 204, "and it is not refused for the want of a session");
    assertEquals(await anon.text(), "", "no body for an anonymous caller either");

    // GET is the browser's own request; anything else falls through to the 404 the route's end answers, which
    // is what keeps this route from looking like a place to post to.
    const posted = await post(c.base, "/favicon.ico");
    assertEquals(posted.status, 404, "only the browser's own GET is the icon: " + posted.status);
  });
});

Deno.test("routes: `/` is the page a session STARTS from — one composer, one list, and /open gone", async () => {
  // THE FLOW, not the wording (Xiaohu, 2026-09-23) — and the page is the SESSION document since 2026-10-22
  // (card t20261022-043219-09eb). `/` was a welcome with a directory picker; the picker went on 2026-10-01,
  // and the welcome, the workdir sentence (`#grant`) and the page's own refusal line (`#startmsg`) went with
  // the page, because the document that replaced it is the one a conversation uses and the one the relay
  // client serves at `/client/`.
  //
  // WHAT IS LEFT TO ASSERT IS THE FLOW, which is what this test was ever about: somewhere to type, the list
  // beside it, no second door — and now also the composer's own machinery, because a picker that cannot
  // attach a picture is the bug this replaced.
  await withServer(async (c) => {
    await c.mkws("work/api");

    const home = await page(c.base, "/");
    assertEquals(home.status, 200);
    // THE BOX AND THE BUTTON: starting IS sending, so there is one place to type and one control to press.
    assertStringIncludes(home.body, 'id="in"', "there is somewhere to type the first request");
    // AND NO BUTTON: a session's composer has none, so this box has none either — Enter starts, on the same
    // rule the composer uses (Xiaohu, 2026-10-01). The box is the one control at the bottom of the page.
    assert(!home.body.includes('id="start"'), "and no button beside it, as a composer has none");
    // AND THE BOX SITS WHERE A SESSION'S BOX SITS: the same #bar/#row a composer uses, below the page's
    // content rather than in a row under the heading. The home page's input and a session's composer are
    // the same thing to type into, so they are in the same place on screen (Xiaohu, 2026-10-01, from the
    // two pages photographed side by side). Pinned here because the placement is the whole change.
    const barAt = home.body.indexOf('<div id="bar">');
    const bar = home.body.slice(barAt, home.body.indexOf('<div id="scrim">'));
    assert(barAt > home.body.indexOf("</main>"), "the bar is after the content, as a composer is");
    assertStringIncludes(bar, 'id="row"', "and the input row rides inside it");
    assertStringIncludes(
      bar,
      'id="composermsg"',
      "with the refusal line above the box, as a composer's is",
    );
    // AND THE CHIP STRIP IS THE COMPOSER'S OWN, which is the whole point of serving this document at `/`:
    // a picture pasted here is attached before the first message exists, and the machine is told at the SEND.
    assertStringIncludes(home.body, 'id="chips"', "the picker can attach a picture");
    // AND NOTHING BROWSES ANYTHING: no directory listing, no folder maker, no path box, no route named.
    for (const gone of ['id="dirs"', 'id="mkdir"', 'id="newname"', 'id="here"', '"/dirs"']) {
      assert(!home.body.includes(gone), "the picker is gone, so nothing mentions " + gone);
    }

    // THE DRAWER'S ROWS ARE THE PAGE'S REAL ADDRESSES, AND A FRAGMENT IS NOT ONE (2026-12-07, card
    // t20261207-152717-c152): the settings door interpolated into every page used to be `<a href="/settings">`,
    // and the markup draws the `#settings` FRAGMENT now - the same attribute `client/panel.js` sets at load -
    // so this regex (`[^"#]+`, real addresses only) does not see it. The door that used to be in this list has
    // become a press that stays on the page. What is left is the new-session door, drawn on `/` where it points
    // (Xiaohu, 2026-10-11 reported the vanishing row as confusing, so it stays: not a live door that would
    // throw away a half-typed first message).
    const homeLinks = [
      ...new Set([...home.body.matchAll(/<a\b[^>]*?\shref="([^"#]+)"/g)].map((m) => m[1])),
    ];
    // **THE ACCOUNT ROW'S DOOR IS GONE** (owner's decision, 2026-11-24): the sidebar's first row is ONE press
    // now, and the `loom` link to the account page went with the state words it stood beside. So the addresses
    // on this page are the new-session door and the traces link the settings page carries - and the absence of
    // `https://loombot.ai/account` is the change, not an omission.
    // **AND THE ORDER IS THE SIDEBAR'S ORDER, WHICH IS THE OWNER'S (2026-11-24)**: remote access FIRST, then
    // `Settings`, then the private-info page it opens onto, then the new-session door, and the traces link the
    // sheet's consent section carries. The account row moved above the list - it is the app's only entry point
    // into an account, so it must not be buried between a model chip and the rows - and the door after it is the
    // sheet's.
    assertEquals(
      homeLinks,
      [
        "/",
        // **AND THE SETTINGS PAGE'S OWN, WHICH COME AFTER THE PANEL IN THE DOCUMENT**: the page is a view of the app,
        // so the one door it still carries is the account's traces link. `/pii` is NOT in this list any more, and its
        // absence is the change: the private-info page is DELETED (2026-11-24) and the list is a block on the settings
        // page now, so there is no address for it to be a door to.
        "https://loombot.ai/account/traces",
      ],
      "the new-session door and the account's traces link - which the settings page's traces block carries, " +
        "and the absolute URL is absolute because the door is the ACCOUNT's, not this machine's - and nothing " +
        "else (the settings door is a FRAGMENT, so it is no address at all): " +
        JSON.stringify(homeLinks),
    );
    // AND THE NEW-SESSION DOOR IS THE LIVE ONE HERE, not a greyed copy: `/` is the same document every page
    // is, so a press on it is a refresh of what you are already looking at, and one markup serves both.
    // THE ROW RESERVES NO CELL (the owner, twice): nothing but the new-session link's own words is in it.
    assertStringIncludes(
      home.body,
      '<a id="newsession" class="open" href="/"><span class="rowtext"><svg class="rowicon"',
      "the live door",
    );
    assert(
      !home.body.includes('class="rowglyph"'),
      "a drawer row reserved a leading cell again: the words have to start at the row's own padding",
    );

    // `/open` is DELETED, not redirected. `redirect: "manual"` so a 303 is visible as itself rather than
    // followed to a 200 that would look like success: a redirect is a second address that still works.
    const gone = await fetch("http://" + c.base + "/open", {
      headers: { ...HEAD, accept: "text/html,application/xhtml+xml" },
      redirect: "manual",
    });
    await gone.body?.cancel();
    assertEquals(gone.status, 404, "/open is gone, and not as a redirect either");
    // **AND `/pii` IS GONE THE SAME WAY** (2026-11-24): the private-info page was DELETED, not redirected - its
    // list is a block on the settings page now - so this address falls through to the handler's own "not found".
    // A 404 is the assertion rather than "not 200", because a redirect (a second address that still works) and a
    // page kept for a bookmark both look like success from a browser.
    const piiGone = await page(c.base, "/pii");
    assertEquals(
      piiGone.status,
      404,
      "/pii is NOT a page any more: the list lives in the settings page",
    );
    assertEquals(
      piiGone.body,
      "not found",
      "and it is the handler's fallthrough, not a redirect and not a page of its own",
    );

    // And sending the first request lands you on that session's page, which is what the page script does
    // with the id it is answered with.
    const opened = await post(c.base, "/apis/sessions", { text: "hello" });
    assertEquals(opened.status, 200, JSON.stringify(opened.json));
    const convoPage = await page(c.base, "/session/" + encodeURIComponent(String(opened.json.id)));
    assertEquals(convoPage.status, 200, "starting a session lands on its page");
    // THE COMPLAINT THAT STARTED ALL OF THIS: the session page opens another session through exactly one
    // address, and that address is the new-session page — where it pointed before the split moved it.
    const openers = [...new Set([...convoPage.body.matchAll(/href="([^"#]+)"/g)].map((m) => m[1]))];
    assert(
      openers.includes("/"),
      "the session page links back to the one place a session starts: " + JSON.stringify(openers),
    );
  });
});
Deno.test("routes: the welcome is on the picker ALWAYS — no session at all, and several", async () => {
  // **THE ASSERTION THAT STOPS A TIDY-UP** (card t20261022-t20261023-012413-c951). Xiaohu, 2026-10-22: "The
  // home page and the new-session page should be the same, shouldn't they? Clicking new session should go to
  // the home page, and it should show the welcome message whether or not there are other sessions."
  //
  // SO THE WELCOME IS NOT AN EMPTY STATE, and the way it turns into one is a well-meant edit -- `if (rows.length
  // === 0)` around it, because "with sessions you want the list" reads as reasonable. It is read at BOTH
  // counts, in the bytes a browser is served, so that edit fails HERE rather than on somebody's phone.
  //
  // WHAT IS ASSERTED IS THE GREETING'S THREE PIECES, taken from `loombot/home_page.ts` at 4ddf8db^1: the mark,
  // the h1 and the lede. Not `#grant` and not `#startmsg`; those went on purpose and the test above keeps them
  // gone. The document is ONE document (`/` and `/server/<id>/...` are the same bytes; the bare `/s/<id>` was
  // deleted on 2026-11-16, `relay/seam.ts`), so the greeting
  // is in the markup either way -- WHAT MAKES IT THE PICKER'S IS THE PATH, and `client/conversation.js` is the
  // one line that reads it (`welcome.hidden = HERE !== "new"`), asserted by tests/web_conversation_test.ts.
  const greeting = (html: string, how: string): void => {
    const at = html.indexOf('<div id="welcome"');
    assert(at >= 0, how + ": the document carries the greeting");
    // TO THE END OF #welcome, not to the first </section>: the greeting and the list are TWO cards now, and a
    // slice that stopped at the first one would quietly stop asserting the list.
    const block = html.slice(at, html.indexOf('<div id="log">', at));
    assert(block.length > 0, how + ": and the block is whole");
    // **THE GREETING'S WORDS ARE THE SCRIPT'S NOW** (card t20261207-002211-b709, 2026-12-06): the mark, the
    // h1 and the two sentences used to be written here, and no component knew them. What the DOCUMENT owes is
    // the containers - an h1 with the mark's slot, and the two paragraphs - and what it must NOT carry is a
    // word: a page whose script never ran says nothing rather than "loading…" (`client/platform.relay.js`
    // records the production page that sat at "loading…" with its account line still the built one).
    assertStringIncludes(
      block,
      '<span class="mark"></span>',
      how + ": the heading, with the mark's slot",
    );
    assertStringIncludes(block, "<h1>", how + ": which is a real heading, and not a div");
    assert(
      !block.includes("welcome to loom"),
      how +
        ": and it ships NO words - the page script draws them (client/panel.js drawWelcomeWords)",
    );
    assert(
      !block.includes("<svg"),
      how + ": nor the drawing: navMark() is the script's, so the document carries no painted mark",
    );
    // **THE TWO SLOTS, AND NOT THEIR WORDS** (the owner, 2026-11-24). Copy changes — it changed three times
    // the day this was written — and an assertion holding a sentence VERBATIM then fights the next change
    // instead of protecting anything. What this document owes is the SHAPE: where everything else is, then
    // what to do, in that order, in two paragraphs the page script can find by id. The second one is the only
    // one the script may rewrite, and tests/loombot_panel_test.ts asserts exactly that.
    assertStringIncludes(block, '<p id="welcomewhere">', how + ": where everything else is");
    assertStringIncludes(block, '<p id="welcomewhat">', how + ": and what to do");
    assert(
      block.indexOf('id="welcomewhere"') < block.indexOf('id="welcomewhat"'),
      how + ": where everything else is FIRST, then what to do",
    );
    // THE ONE THING THAT MUST NOT COME BACK, which is why this sentence is pinned and the others are not.
    assert(
      !html.includes("An intuitive, productive coding agent"),
      how + ": the marketing sentence is gone, in every state",
    );
    // AND THE ROOM FOR THE SESSIONS (card t20261123-213253-de24), EMPTY IN THE MARKUP: the rows are the
    // page's to write (`client/panel.js` `drawWelcome`), from the rows this same document already carries
    // (`panelBootLine`). A document that shipped them would be a second projection of the list.
    assertStringIncludes(
      block,
      '<div id="welcomelist"></div>',
      how + ": with the room for the sessions",
    );
    // **TWO CARDS, AND THE SECOND IS NOT THERE UNTIL IT HAS SOMETHING IN IT** (the owner, 2026-11-24): the
    // greeting is one card, the list is another, and a machine nobody has used gets no empty box at all — so
    // the card ships hidden and the page script shows it with the first row.
    assertEquals(
      block.split('class="welcome"').length - 1,
      2,
      how + ": the greeting and the list, as two cards",
    );
    assertStringIncludes(
      block,
      '<section id="welcomerecent" class="welcome" hidden>',
      how + ": the list's card ships hidden",
    );
    assert(
      block.indexOf('class="welcome"') < block.indexOf('id="welcomerecent"'),
      how + ": and it is BELOW the greeting, which is where the copy points",
    );
    // AND NOTHING DECIDES WHETHER IT SHOWS BUT THE PATH: it ships with `hidden`, the page script is the only
    // writer, and no rows are in that expression.
    assertStringIncludes(
      html,
      '<div id="welcome" hidden>',
      how + ": shipped hidden, shown by the path",
    );
  };
  await withServer(async (c) => {
    await c.mkws("work/api");
    // (1) A MACHINE NOBODY HAS USED YET, which is the first screen anyone ever sees.
    const none = await page(c.base, "/");
    assertEquals(none.status, 200, "the picker is served");
    assertEquals(bootRows(none.body), 0, "and this machine has no session in it");
    greeting(none.body, "with no session at all");

    // (2) THE SAME PAGE WITH A LIST IN THE SIDEBAR. The greeting does not care, which is the whole claim.
    for (const text of ["first", "second", "third"]) {
      const made = await post(c.base, "/apis/sessions", { text });
      assertEquals(made.status, 200, "a session starts: " + JSON.stringify(made.json));
    }
    const busy = await page(c.base, "/");
    const rows = bootRows(busy.body);
    assert(rows >= 3, "the sidebar has several sessions in it, not " + rows);
    greeting(busy.body, "with " + rows + " sessions");
  });
});

Deno.test("routes: /settings is the SAME DOCUMENT as / — the sheet, at a real URL", async () => {
  // **THE TWO CLIENTS' SETTINGS VIEWS ARE ONE, AND THE MACHINE'S IS THE SHEET** (card
  // t20261022-t20261023-024629-d583). Xiaohu: unify DOWN, the sheet wins everywhere.
  //
  // WHAT WAS HERE BEFORE, because the assertions below are the same questions with a different answer: this
  // test pinned a DOCUMENT of its own at /settings (`loombot/settings_page.ts`) - its own `<main id="settings">`,
  // its own greyed `#provhere` row, its own bundle with two calls in it and no timer. The page is DELETED; the
  // section ids, the form's controls and the two paragraphs about revoking are all still in the served bytes,
  // inside the sheet, because a person whose script never runs still has to read what pressing revoke does.
  //
  // A LOCATION AND NOT A DIALOG is still the property being kept: /settings can be
  // pasted, reloaded, bookmarked and reached by Back - it is an ADDRESS, and the client opens the sheet on it
  // (`client/panel.js` `settingsWanted`).
  //
  // WOULD BREAK: the three settings addresses ceasing to be the same bytes as `/` (the whole change); the
  // form's ids leaving the served bytes (a sheet that needs script to have a form is one that shows nothing
  // when the script does not run); the greyed `#provhere` row coming back (there is no second document to be
  // standing on); and /settings/phone answering again.
  await withServer(async (c) => {
    // THE SESSION EXISTS BEFORE ANY COMPARISON: every document embeds the registry's rows, so a session
    // created halfway through would make two documents differ for a reason this test is not about.
    const conv = await post(c.base, "/apis/sessions", { text: "hello" });
    assertEquals(conv.status, 200, JSON.stringify(conv.json));
    const one = await page(c.base, "/settings");
    assertEquals(one.status, 200, "the settings address is served");

    // **THE SETTINGS PAGE, IN THE BYTES, AT THE TOP LEVEL OF THE BODY** (2026-11-24; it was a sheet until then, and a
    // page in the drawer for a day): every address carries it whether the page is showing or not, and the model block
    // is inside it.
    assertStringIncludes(one.body, 'id="settingspage"', "the settings page is in the document");
    assertStringIncludes(one.body, 'id="settingsmodel"', "and the model block is inside it");
    // **AND IT SHIPS SHUT, WITH THE EMPTY STATE SAID ON THE DRAWER'S OWN LINE** (requirement 3, restated by the
    // owner on 2026-11-24): a page that opened ITSELF because nothing is configured would be a page nobody asked
    // for. What the machine with no model says in its bytes is the settings page's own model block, whose empty
    // state is a sentence under the block's label - one press in, beside the form that fixes it.
    assertStringIncludes(
      one.body,
      '<div id="settingspage" class="settingspage" hidden>',
      "every address serves the settings page shut",
    );
    // THE EMPTY STATE'S ELEMENT, server-rendered, so a person sees it before any script runs. Which
    // sentence it holds is the settings page's own copy (pinned where that block lives).
    assertStringIncludes(one.body, 'id="provempty"', "the empty state is in the served bytes");
    // **AND THE GREYED ROW IS GONE WITH THE PAGE IT WAS DRAWN FOR**: it existed because `/settings` was a
    // document you could be standing on, and a door to the place you are is drawn greyed rather than left
    // out. There is one document now, the door is a plain anchor, and the script turns it into the fragment.
    assert(
      !one.body.includes('id="provhere"'),
      "the greyed model row is gone with the second document",
    );
    assertStringIncludes(
      one.body,
      'id="provbtn" class="open" href="#settings"',
      "the door is one anchor, on every address",
    );
    // **THE DAEMON'S NOTE AND BUTTON ARE IN A SECTION OF THEIR OWN, WHICH IS A WIDTH FIX AND NOT A TIDY-UP**
    //: loose in a column they were outside the 34rem column (SHEET_TEXT.panel puts it on the
    // sections), and the note - white-space:pre-wrap, so its long line is kept whole - ran to the viewport's
    // edge. Read off the SERVED bytes, because the section is what the column is keyed on.
    const daemon = one.body.slice(
      one.body.indexOf('<section id="settingsdaemon">'),
      one.body.indexOf("</section>", one.body.indexOf('<section id="settingsdaemon">')),
    );
    assertStringIncludes(daemon, 'id="provdaemonnote"', "the daemon note is inside that section");
    assertStringIncludes(
      daemon,
      '<div id="provdaemon"',
      "and so is the box the button is drawn into",
    );
    // **AND THE DEVICE SECTION IS IN IT** (loom-hq/docs/remote-access.md 7.4d names `/settings/devices` as its
    // address): the machine's sheet carries the one place a lost phone is revoked from, and the two
    // paragraphs that say what revoking does and does not do are MARKUP, not script.
    assertStringIncludes(one.body, 'id="settingsdevices"', "the device section is on it");
    assertStringIncludes(one.body, 'id="devlist"', "with the list the answer fills");
    // AND NO SENTENCE EXPLAINING THE LIST UNDERNEATH IT (the owner, 2026-11-26): `#devwhat` was that sentence, and a
    // label explained underneath it is forbidden on this page. What a revocation takes away is said at the press.
    assertEquals(
      one.body.includes('id="devwhat"'),
      false,
      "the sentence under the device list is back in the served bytes",
    );
    // **AND THE PHONE'S HALF IS GONE, NAME AND ALL**: the section had come down to one
    // paragraph the pairing page now says for itself, so the markup AND the /settings/phone address went with
    // it. An ABSENCE is the change here, asserted the way this repo pins a deleted door: a name that is still
    // a path is a door nobody meant to leave open.
    assert(
      !one.body.includes('id="settingsphone"'),
      "the settings sheet still carries the section that was deleted",
    );
    // THE FORM'S OWN FIELDS ARE IN THE BYTES: ids the script binds, present before any script has run.
    for (
      const id of [
        'id="provname"',
        'id="provprotocols"',
        'id="provmodel"',
        'id="provenv"',
        'id="provurl"',
        'id="provverify"',
      ]
    ) {
      assertStringIncludes(one.body, id, "the settings sheet carries " + id);
    }
    // AND NO CONTROL FOR A ROUTE THAT IS GONE: the pairing panel went with POST /pair,
    // and the code is printed by loombot's own terminal - so a 'show a code' button here could only ever 404.
    assert(
      !one.body.includes('id="pairbtn"'),
      "the settings sheet still offers the button whose route was deleted",
    );
    // AND THE MODEL'S LABELS ARE THE CONFIG FILE'S OWN FIELDS, lowercase, one short line each (Xiaohu,
    // 2026-10-05): the only vocabulary a person has to learn is the one the file uses. The key's row says
    // "key" - its field in the file is `keyEntry`, which is now a PII ENTRY NAME and a
    // word nobody outside the file has to know.
    for (
      const key of ["name", "protocol", "model", "baseUrl", "key", "maxContext", "maxTokens"]
    ) {
      assertStringIncludes(
        one.body,
        ">" + key + "</label>",
        "the form asks for " + key + " by the name the file gives it",
      );
    }
    // **AND THE SIDEBAR IS THE SAME ONE, WHICH IS THE POINT OF ONE DOCUMENT**: the settings address carries the
    // panel, with the list's body in it, because the bytes are `/`'s bytes.
    assertStringIncludes(
      one.body,
      'id="wsbody"',
      "the settings address carries the list's own body",
    );

    // **THE FOUR ADDRESSES ARE ONE DOCUMENT, BYTE FOR BYTE** - asserted on the BYTES, because "the same page"
    // is the whole claim, and a second document is exactly what this change deleted.
    const home = await page(c.base, "/");
    assertEquals(home.body, one.body, "/ is the same document as /settings");
    const models = await page(c.base, "/settings/models");
    assertEquals(models.status, 200, "/settings/models is served");
    assertEquals(models.body, one.body, "and it is the same document, byte for byte");
    const devices = await page(c.base, "/settings/devices");
    assertEquals(devices.status, 200, "/settings/devices is served");
    assertEquals(devices.body, one.body, "and it is the same document, byte for byte");
    // AND A SESSION PAGE IS THE SAME DOCUMENT: the row the session adds is in both documents' first paint,
    // which is why this is compared AFTER the session exists rather than before it.
    const at = await page(c.base, "/session/" + encodeURIComponent(String(conv.json.id)));
    assertEquals(
      at.body,
      (await page(c.base, "/")).body,
      "and so is a session page: one asset, whatever was in the registry",
    );

    // NO SECOND DOCUMENT SURVIVES UNDER /settings: /settings/phone named the section that was deleted, so it
    // must 404 - the way /open does, by falling through to the handler's own 'not found', rather than being
    // answered with the page (a name kept alive) or with a redirect (a name kept alive with a hop).
    const gone = await page(c.base, "/settings/phone");
    assertEquals(
      gone.status,
      404,
      "/settings/phone is NOT a page any more: the section it named is deleted",
    );
    assertEquals(
      gone.body,
      "not found",
      "and it is the handler's fallthrough, not a page of its own",
    );
  });
});

Deno.test("routes: `/` and `/session/<id>` are ONE page — the same top row, the same panel, no banner", async () => {
  // THE UNIFICATION (2026-09-30), and this test's subject changed with it. It used to pin the HOME page's
  // BANNER -- a second vocabulary for the same list, a control that uncollapsed the panel in place, and the
  // markup attribute that said whether it was open. All of it is DELETED, not hidden: `/` now ships the
  // conversation page's top row (the list control and, on this page, NOTHING else), and the phone's list is a
  // drawer on body[data-drawer="open"], which the script writes and which no markup states.
  //
  // WOULD BREAK: a banner or the old attribute back on `/` (a second way into the same list); a div with a
  // click handler instead of a button (unreachable by keyboard); aria-expanded missing at rest; a control
  // naming something the page does not have; and the two addresses' panels drifting apart, which the
  // byte-comparison below is what notices -- it is now a comparison of ONE document served twice.
  await withServer(async (c) => {
    const opened = await post(c.base, "/apis/sessions", { text: "hello" });
    assertEquals(opened.status, 200, JSON.stringify(opened.json));
    const home = (await page(c.base, "/")).body;
    assertStringIncludes(
      home,
      '<div id="panel">',
      "/ has the list, from the markup both pages share",
    );
    assertStringIncludes(home, 'id="wsbody"', "with the body that control names");
    assertStringIncludes(
      home,
      '<button id="menu" class="topbtn" type="button" aria-controls="panel" aria-expanded="true"',
      "/ opens it with a real button, announcing its state",
    );
    assert(!home.includes("panelbar"), "the banner is gone from the markup, not hidden");
    assert(!/data-open/.test(home), "and so is the attribute that used to drive it");
    // AND THE REST OF THE ROW IS THERE TOO, which is what changed on 2026-10-22: `/` used to be a page
    // without them (no current session, no app), and it is now the same document as a conversation, so it
    // carries the same controls -- `#where` is where you are, and on the picker that is "new session".
    for (const id of ["where", "tabs", "appmenubtn", "appclose"]) {
      assertStringIncludes(
        home,
        'id="' + id + '"',
        "/ carries #" + id + ", as a conversation does",
      );
    }
    assert(!/<body[^>]*data-drawer/.test(home), "and nothing in the markup opens the drawer");

    const conv =
      (await page(c.base, "/session/" + encodeURIComponent(String(opened.json.id)))).body;
    assertStringIncludes(
      conv,
      '<button id="menu" class="topbtn" type="button" aria-controls="panel" aria-expanded="true"',
      "/session/<id> has the same control for the same list, announcing its state",
    );
    assertStringIncludes(conv, '<div id="panel">', "and the thing they both name");
    assert(
      !/<body[^>]*data-drawer/.test(conv),
      "and nothing in the markup opens the drawer there either",
    );

    // ONE PANEL, TWO PAGES, AND THE DIFFERENCE IS ONE LINE. `panelHtml` (loombot/web.ts) is where the markup is
    // written now; `/` passes no opener link, and the conversation page passes the anchor. Read off the
    // SERVED pages rather than the module, so a page that stopped interpolating the constant fails here.
    const panelOf = (html: string) =>
      html.slice(
        html.indexOf('<div id="panel">'),
        html.indexOf("<script", html.indexOf('<div id="panel">')),
      )
        .replace(/\s+/g, " ").trim();
    // THE OPENER IS PRESENT ON BOTH PAGES AND DIFFERS IN STATE (Xiaohu, 2026-10-11). It used to be REMOVED
    // on `/`, and a door that vanishes is what he reported as confusing: the sidebar is where the eye looks
    // for "where am I". So `/` shows the same door, greyed and not pressable, instead of no row at all.
    // BOTH ENDS ARE ASSERTED, so neither "removed again" nor "live on the page that is already open" can
    // come back by accident.
    // AND NOW THERE IS NO DIFFERENCE AT ALL, NOT EVEN THE DOOR (2026-10-22): `/` used to draw the new-session
    // row DISABLED, because it was the page that row pointed at. It is now the same document, served twice,
    // so the two panels are byte-identical -- and that is a stronger claim than the one it replaces.
    assertEquals(
      panelOf(home),
      panelOf(conv),
      "the same panel, byte for byte, on the picker and on a conversation",
    );
    assert(
      panelOf(home).includes('<span class="rowtext"><svg class="rowicon"') &&
        panelOf(home).includes("new session…</span>"),
      "with the live new-session door on both",
    );
  });
});
Deno.test("routes: GET /session/<id>/shown/<name> serves a reply's snapshot to the cookie and nobody else", async () => {
  // loom/shown.ts: a reply's `![alt](path)` is copied beside the conversation, and the page draws the copy
  // from here. The route takes a snapshot NAME, never a path, and sits below the cookie guard.
  await withServer(async (c) => {
    // THE WORKDIR AND THE SESSION'S OWN FOLDER: with one loombot workdir the session does not choose a
    // directory, so what the snapshot route is keyed by is the ID — which is the conversation's folder name.
    const dir = c.home;
    // A SESSION WITH NO TURN OF ITS OWN, for the same reason: the conversation this test is about is the one
    // written below by hand, and a first request would put the agent's own ACK in the live transcript, which
    // is what `items` reads.
    const made = c.reg.create();
    if (!made.ok) throw new Error(made.reason);
    const id = made.sess.id;
    const convoFile = convo(dir, id);
    const bytes = new Uint8Array([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      0,
      0,
      0,
      13,
      7,
      7,
    ]);
    await Deno.writeFile(join(dir, "shot.png"), bytes);
    // As the root agent stores a reply: the snapshot map is a field ON the message, written as it landed.
    const text = "Look: ![the panel](shot.png)";
    const shown = snapshotReply(convoFile, text, { workdir: dir, roots: [dir] }, () => {});
    assert(shown, "precondition: the snapshot was taken");
    const reply = { role: "assistant", from: "agent", content: text, shown };
    appendSession(convoFile, [{ role: "user", from: "human", content: "show me" }, reply]);
    await Deno.remove(join(dir, "shot.png"));

    // The projection carries the snapshot map on the reply, and leaves its text alone.
    const agent = c.reg.items(id).find((it) => it.kind === "agent");
    assert(agent?.shown, "the reply item names its snapshot: " + JSON.stringify(agent));
    assertEquals(
      agent.blocks,
      [{ kind: "text", text: reply.content }],
      "the reply text is not rewritten",
    );
    const name = agent.shown["shot.png"];

    const ok = await fetch("http://" + c.base + "/session/" + id + "/shown/" + name, {
      headers: HEAD,
    });
    assertEquals(ok.status, 200);
    assertEquals(ok.headers.get("content-type"), "image/png", "the type is sniffed from the bytes");
    assertEquals(ok.headers.get("x-content-type-options"), "nosniff");
    assertEquals(
      new Uint8Array(await ok.arrayBuffer()),
      bytes,
      "the bytes that were shown, original gone",
    );

    const anon = await fetch("http://" + c.base + "/session/" + id + "/shown/" + name);
    await anon.body?.cancel();
    assertEquals(anon.status, 401, "no cookie, no picture");

    for (
      const bad of [
        "0123456789abcdef0123456789abcdef.png",
        "..%2F..%2Fconversation.jsonl",
        "conversation.jsonl",
      ]
    ) {
      const r = await fetch("http://" + c.base + "/session/" + id + "/shown/" + bad, {
        headers: HEAD,
      });
      await r.body?.cancel();
      assertEquals(r.status, 404, bad);
    }
    const other = await fetch("http://" + c.base + "/session/nowhere/shown/" + name, {
      headers: HEAD,
    });
    await other.body?.cancel();
    assertEquals(other.status, 404, "a snapshot belongs to ITS session");

    // DELETE KEEPS THE PICTURES ON DISK (C2, tracking:on-disk-layout): the archived conversation still
    // names this snapshot, so the bytes have to outlive the row — an archive you cannot read is not an
    // archive. What goes away is the ROUTE, because a snapshot is resolved through a session id and a deleted
    // session has none.
    assertEquals((await post(c.base, "/session/" + id + "/delete")).status, 200);
    assertEquals(
      existsSync(join(convoFile, "..", "shown", name)),
      true,
      "shown/ is kept by a delete, beside the archived conversation",
    );
    const after = await fetch("http://" + c.base + "/session/" + id + "/shown/" + name, {
      headers: HEAD,
    });
    await after.body?.cancel();
    assertEquals(after.status, 404, "and nothing serves it, because the session is gone");
  });
});

/**
 * **AN UPLOAD THE MACHINE CANNOT STORE IS A REFUSAL WITH A REASON, NOT A BARE 500** (2026-10-25, card
 * t20261025-064420-a7dd). A run dir that cannot take the staged file threw PAST this route, and the
 * server's default 500 answered in text; the page read no JSON in it and could only say "the machine
 * would not take <file>" — no reason, about a refusal the machine never worded. Measured against a real
 * loombot with a file standing where `<run>/uploads` would be: 500, body `Internal Server Error`, content
 * type none.
 *
 * MUTANT: the try/catch removed from the upload route — this answers 500 with a body no JSON parser takes.
 */
Deno.test("routes: an upload the machine cannot store is the machine's own JSON refusal, with the reason word", async () => {
  await withServer(async (c) => {
    const made = c.reg.create();
    if (!made.ok) throw new Error(made.reason);
    const id = made.sess.id;
    const agent = await c.reg.open(id);
    // THE WRITE FAILING: a regular file stands where <run>/uploads would be, so `saveUpload`'s
    // mkdirSync throws before the write is even attempted.
    await Deno.remove(join(agent.runDir, "uploads"), { recursive: true }).catch(() => {});
    await Deno.writeTextFile(join(agent.runDir, "uploads"), "not a directory");
    try {
      const r = await fetch(`http://${c.base}/session/${id}/upload`, {
        method: "POST",
        headers: { ...HEAD, "x-loom-name": encodeURIComponent("image.png") },
        body: PNG,
      });
      assertEquals(r.status, 500);
      const j = await r.json();
      assertEquals(j.ok, false);
      // The FILE, and the marker the machine appends; the sentence between them is copy.
      assertStringIncludes(j.error, "image.png");
      assertStringIncludes(j.error, "(why=upload-store)");
    } finally {
      await Deno.remove(join(agent.runDir, "uploads"));
    }
    // AND THE ROUTE TAKES THE FILE once the obstruction is gone — the catch swallowed nothing else.
    const good = await fetch(`http://${c.base}/session/${id}/upload`, {
      method: "POST",
      headers: { ...HEAD, "x-loom-name": encodeURIComponent("image.png") },
      body: PNG,
    });
    assertEquals(good.status, 200, await good.text());
  });
});

/** A real 1x1 PNG: the upload route and `imageBlock` both decide by these BYTES, so a fake header would do, but a real one is what a browser pastes. */
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  ),
  (ch) => ch.charCodeAt(0),
);

/**
 * PASTE, end to end through the real routes: the upload, the send frame, and the request the MODEL gets
 * (tracking:images-attach-in-markdown-out, build step 3). The provider is a real OpenAI-compatible client
 * pointed at a local server that records each request body, so the assertion is on what actually left.
 *
 * MUTANTS, each measured failing here: `session.send(input.text)` (the blocks dropped) — no image_url in
 * the request; `pastedInput` passing `cap + 1` — the fifth image is sent; the upload route skipping its
 * sniff (`const img = "image/png"`) — the text file is accepted.
 */
Deno.test("routes: a pasted PNG reaches the model IN the message it was sent with; a text file, a huge file and a 5th image are refused", async () => {
  // deno-lint-ignore no-explicit-any
  const seen: any[] = [];
  const llm = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    seen.push(await req.json());
    return completionSseResponse({ choices: [{ message: { role: "assistant", content: "ACK" } }] });
  });
  try {
    await withServer(async (c) => {
      // THE SESSION, WITHOUT A TURN OF ITS OWN: this test drives the socket and the upload routes
      // itself, and a request would be the first thing the model was asked. `create` plus `open` is
      // what the panel's start does, minus the request the page sends.
      const made = c.reg.create();
      if (!made.ok) throw new Error(made.reason);
      const id = made.sess.id;
      await c.reg.open(id);
      const upload = async (bytes: Uint8Array<ArrayBuffer>, name: string) => {
        const r = await fetch(`http://${c.base}/session/${id}/upload`, {
          method: "POST",
          headers: { ...HEAD, "x-loom-name": encodeURIComponent(name) },
          body: bytes,
        });
        return { status: r.status, json: await r.json() };
      };

      const shot = await upload(PNG, "shot.png");
      assertEquals(shot.status, 200, JSON.stringify(shot.json));
      assertEquals(shot.json.kind, "image");
      assertEquals(shot.json.name, "shot.png");
      // The chip thumbnail: fetched back by id, which is what a draft restored after a reload draws.
      const thumb = await fetch(`http://${c.base}/session/${id}/upload/${shot.json.id}`, {
        headers: HEAD,
      });
      assertEquals(thumb.status, 200);
      assertEquals(thumb.headers.get("content-type"), "image/png");
      assertEquals(new Uint8Array(await thumb.arrayBuffer()), PNG);
      // An id is only ever one this route minted — never a path.
      const escape = await fetch(
        `http://${c.base}/session/${id}/upload/..%2F..%2Fconversation.jsonl`,
        {
          headers: HEAD,
        },
      );
      await escape.body?.cancel();
      assertEquals(escape.status, 404);

      // A TEXT FILE is refused, in words the composer shows. The bytes decide: its name says .txt, but a
      // text file named shot.png is refused the same way.
      for (const name of ["notes.txt", "notes.png"]) {
        const txt = await upload(
          new TextEncoder().encode("just some notes" + String.fromCharCode(10)),
          name,
        );
        assertEquals(txt.status, 415, name);
        assertStringIncludes(txt.json.error, `${name} was not attached`);
        // The ACCEPTED TYPES, by name -- what a person needs to know to try again.
        for (const type of ["PNG", "JPEG", "GIF", "WebP", "PDF"]) {
          assertStringIncludes(txt.json.error, type);
        }
      }
      // The paste limit IS the provider's image limit (`Provider.attachmentLimits`): OpenAI-compatible, 20 MB.
      const huge = new Uint8Array(20_000_001);
      huge.set(PNG);
      const big = await upload(huge, "huge.png");
      assertEquals(big.status, 413);
      // THE FILE AND THE LIMIT, as a number.
      assertStringIncludes(big.json.error, "huge.png");
      assertMatch(big.json.error, /\b20\s?MB\b/, "the provider's own limit is named");
      const pdf = await upload(new TextEncoder().encode("%PDF-1.4 a pdf"), "paper.pdf");
      assertEquals(pdf.json.kind, "pdf", "a PDF is attachable too, and the chip says which");

      const sock = await authedSocket(`ws://${c.base}/session/${id}/ws`, c.home);
      // deno-lint-ignore no-explicit-any
      const frames: any[] = [];
      sock.addEventListener("message", (e) => frames.push(JSON.parse(String(e.data))));
      await opened(sock);
      await until(
        "a state frame naming the image budget",
        () => frames.some((f) => f.maxImages === 4),
      );

      sock.send(
        JSON.stringify({ type: "send", text: "what is in this picture", uploads: [shot.json.id] }),
      );
      await until(
        "the model to be asked",
        () => seen.length >= 1,
        () => JSON.stringify(frames.at(-1)),
      );
      const asked = seen[0].messages.at(-1);
      assertEquals(asked.role, "user");
      assertEquals(asked.content, [
        { type: "text", text: "what is in this picture" },
        { type: "image_url", image_url: { url: "data:image/png;base64," + encodeBase64(PNG) } },
      ], "the text and the image are ONE message");
      // The transcript holds the block now, so the staged file is gone.
      const after = await fetch(`http://${c.base}/session/${id}/upload/${shot.json.id}`, {
        headers: HEAD,
      });
      await after.body?.cancel();
      assertEquals(after.status, 404, "the upload was staging only");
      await until(
        "the reply",
        () => frames.some((f) => JSON.stringify(f.items ?? []).includes("ACK")),
      );

      // AN IMAGE WITH NO WORDS (paste, Enter): the model gets an image-only user message — no empty text
      // part, which a provider would refuse. MUTANT: render() keeping `{type:"text", text:""}`. Fails here.
      const bare = await upload(PNG, "bare.png");
      const before = seen.length;
      sock.send(JSON.stringify({ type: "send", text: "", uploads: [bare.json.id] }));
      await until("the image-only ask", () => seen.length > before);
      assertEquals(seen[before].messages.at(-1).content, [
        { type: "image_url", image_url: { url: "data:image/png;base64," + encodeBase64(PNG) } },
      ], "the image, alone");
      await until(
        "its reply",
        () => JSON.stringify(frames.at(-1)?.items ?? []).split("ACK").length > 2,
      );

      // THE FIFTH IMAGE: refused, naming the cap, and nothing reaches the model.
      const five: string[] = [];
      for (let i = 0; i < 5; i++) five.push((await upload(PNG, `s${i}.png`)).json.id);
      const asks = seen.length;
      sock.send(JSON.stringify({ type: "send", text: "all five", uploads: five }));
      await until("the refusal", () => frames.some((f) => f.type === "refused"));
      const refused = frames.find((f) => f.type === "refused");
      assertStringIncludes(refused.error, "--max-inline-imgs 4");
      assertEquals(refused.text, "all five", "the message comes back for the composer");
      assertEquals(refused.uploads, five);
      // The next message is what the model sees next — so the refused one never went.
      sock.send(JSON.stringify({ type: "send", text: "just words" }));
      await until("the next ask", () => seen.length > asks);
      assertEquals(seen[asks].messages.at(-1).content, "just words");
      assert(
        !JSON.stringify(seen).includes("all five"),
        "the refused message never reached the model",
      );
      sock.close();
    }, `openai:m@http://127.0.0.1:${(llm.addr as Deno.NetAddr).port}/v1`);
  } finally {
    await llm.shutdown();
  }
});

/**
 * THE CONFIGURED CAP HOLDS FROM THE FIRST SEND (round-2 D2). loombot started with `--max-inline-imgs 2`: before
 * any send there is no root, and the cap used to be read off the root with the default (4) as the fallback —
 * so the flag was ignored until the root existed. Now the state frame reports 2 and a FIRST send of three
 * pasted images is refused naming 2.
 *
 * MUTANT, measured failing here: `Session.imageCap` back to `rollout.root?.sendScope().cap ??
 * DEFAULT_MAX_INLINE_IMAGES` — the frame says 4 and the three images are sent.
 */
Deno.test("routes: a first send's pasted images are held to the CONFIGURED --max-inline-imgs, not the default", async () => {
  await withServer(
    async (c) => {
      // THE SESSION, WITHOUT A TURN OF ITS OWN: this test drives the socket and the upload routes
      // itself, and a request would be the first thing the model was asked. `create` plus `open` is
      // what the panel's start does, minus the request the page sends.
      const made = c.reg.create();
      if (!made.ok) throw new Error(made.reason);
      const id = made.sess.id;
      await c.reg.open(id);
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        const r = await fetch(`http://${c.base}/session/${id}/upload`, {
          method: "POST",
          headers: { ...HEAD, "x-loom-name": `c${i}.png` },
          body: PNG,
        });
        ids.push((await r.json()).id);
      }
      const sock = await authedSocket(`ws://${c.base}/session/${id}/ws`, c.home);
      // deno-lint-ignore no-explicit-any
      const frames: any[] = [];
      sock.addEventListener("message", (e) => frames.push(JSON.parse(String(e.data))));
      await opened(sock);
      await until("a state frame", () => frames.some((f) => typeof f.maxImages === "number"));
      assertEquals(
        frames.find((f) => typeof f.maxImages === "number").maxImages,
        2,
        "the configured cap",
      );
      sock.send(JSON.stringify({ type: "send", text: "three", uploads: ids }));
      await until("the refusal", () => frames.some((f) => f.type === "refused"));
      assertStringIncludes(frames.find((f) => f.type === "refused").error, "--max-inline-imgs 2");
      sock.close();
      // loombot starts the root WITH the session (`Registry` start), so above there is a root to read. The
      // mode was a Session with no root yet — which is what `Session.send` starts from: it still knows the cap.
      const bare = await Session.open({
        maxContext: DEFAULT_MAX_CONTEXT,
        workdir: c.home,
        provider: "scripted:" + join(c.root, "s.json"),
        task: "",
        mode: "interactive",
        maxInlineImages: 2,
      });
      try {
        assertEquals(bare.rollout.root, undefined, "no root: nothing has been sent");
        assertEquals(bare.imageCap, 2, "the configured cap, before any root");
      } finally {
        await bare.close();
      }
    },
    undefined,
    { maxInlineImages: 2 },
  );
});

/** A PNG whose IHDR claims `w` x `h`, padded to `size` bytes: the limit check reads only the header and the length. */
function pngClaiming(w: number, h: number, size = 33): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(Math.max(size, 33));
  b.set(PNG.subarray(0, 33));
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  return b;
}

/**
 * PASTE against BEDROCK's limits (the scripted provider declares them): a 4 MB PNG and a 9000 px-wide PNG
 * are refused AT THE PASTE, each naming the limit and the provider — the words the composer shows — and
 * nothing is staged, so nothing can reach the transcript.
 * MUTANTS, each measured failing here: the upload cap a constant 5 MB (not the provider's); saveUpload not
 * checking `pastLimits` (the wide one is staged).
 */
Deno.test("routes: a paste past the provider's image limits is refused at the paste, naming the limit", async () => {
  await withServer(async (c) => {
    // THE SESSION, WITHOUT A TURN OF ITS OWN: this test drives the socket and the upload routes
    // itself, and a request would be the first thing the model was asked. `create` plus `open` is
    // what the panel's start does, minus the request the page sends.
    const made = c.reg.create();
    if (!made.ok) throw new Error(made.reason);
    const id = made.sess.id;
    await c.reg.open(id);
    const upload = async (bytes: Uint8Array<ArrayBuffer>, name: string) => {
      const r = await fetch(`http://${c.base}/session/${id}/upload`, {
        method: "POST",
        headers: { ...HEAD, "x-loom-name": name },
        body: bytes,
      });
      return { status: r.status, json: await r.json() };
    };
    const big = await upload(pngClaiming(100, 100, 4_000_000), "retina.png");
    assertEquals(big.status, 413);
    // The FILE, and the cap as a number.
    assertStringIncludes(big.json.error, "retina.png");
    assertMatch(big.json.error, /\b3\.75\s?MB\b/, "Bedrock's image cap is named");
    const wide = await upload(pngClaiming(9000, 10), "wide.png");
    assertEquals(wide.status, 413);
    assertStringIncludes(wide.json.error, "wide.png");
    assertMatch(wide.json.error, /\b8000\b/, "the per-side pixel cap is named");
    // A PDF is held to the same number (the upload cap IS the provider's limit), though it is not an image.
    const pdfBig = new Uint8Array(5_000_000);
    pdfBig.set(new TextEncoder().encode("%PDF-1.4"));
    const doc = await upload(pdfBig, "paper.pdf");
    assertEquals(doc.status, 413);
    assertStringIncludes(
      doc.json.error,
      "paper.pdf was not attached: it is 5 MB, and Bedrock takes at most 4.5 MB per",
    );
    const session = c.reg.sessions.get(id)?.agent;
    assert(session, "the paste opened the workspace");
    let staged = 0;
    try {
      staged = [...Deno.readDirSync(join(session.runDir, "uploads"))].length;
    } catch { /* no uploads dir at all */ }
    assertEquals(staged, 0, "nothing was staged, so nothing can be sent");
  });
});

/**
 * A PASTE BEFORE THE ROOT EXISTS is held to the SESSION'S PROVIDER's limits. The provider exists from
 * `Session.open`; the root only from `start()`. The route used to read the limits off the root, and with no
 * root it capped the paste at Bedrock's 4.5 MB (`uploadCap`'s fallback) and checked no per-image limit at
 * all (`pastLimits`' null arm) — so an OpenAI-compatible session refused a 5 MB PNG its provider takes.
 * Here the session is opened with an OpenAI-compatible provider and never started, so it has no root.
 * MUTANT, measured failing here: the route reading `session.rollout.root?.sendScope().limits ?? BEDROCK_LIMITS`
 * (the old root-first reading, with the old fallback) — the 5 MB PNG is refused naming Bedrock.
 */
Deno.test("routes: a paste before the session's root exists gets the session's provider's limits", async () => {
  await withServer(async (c) => {
    // THE SESSION, WITHOUT A TURN OF ITS OWN: this test drives the socket and the upload routes
    // itself, and a request would be the first thing the model was asked. `create` plus `open` is
    // what the panel's start does, minus the request the page sends.
    const made = c.reg.create();
    if (!made.ok) throw new Error(made.reason);
    const id = made.sess.id;
    await c.reg.open(id);
    const ws = c.reg.sessions.get(id);
    assert(ws, "the workspace was added");
    // Opened, NOT started: `registry.open` hands back a session whose root is absent as running.
    ws.agent = await Session.open({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: c.home,
      provider: "openai:m@http://127.0.0.1:1/v1",
      task: "",
      mode: "interactive",
    });
    assertEquals(ws.agent.rollout.root, undefined, "the premise: no root yet");
    const upload = async (bytes: Uint8Array<ArrayBuffer>, name: string) => {
      const r = await fetch(`http://${c.base}/session/${id}/upload`, {
        method: "POST",
        headers: { ...HEAD, "x-loom-name": name },
        body: bytes,
      });
      return { status: r.status, json: await r.json() };
    };
    // Past Bedrock's 3.75 MB image and 4.5 MB file caps, within OpenAI's 20 MB: accepted.
    const mid = await upload(pngClaiming(100, 100, 5_000_000), "mid.png");
    assertEquals(mid.status, 200, JSON.stringify(mid.json));
    assertEquals(mid.json.kind, "image");
    // Past OpenAI's: refused, naming that provider and its limit.
    const huge = await upload(pngClaiming(100, 100, 20_000_001), "huge.png");
    assertEquals(huge.status, 413);
    assertStringIncludes(huge.json.error, "huge.png");
    assertMatch(huge.json.error, /\b20\s?MB\b/, "OpenAI's own limit is named");
    assertEquals(ws.agent.rollout.root, undefined, "the paste did not start the root");
  });
});

Deno.test("routes: a paste with NO content-length is refused at the cap, not buffered whole first", async () => {
  // Found in the loombot review (2026-09-25): the size check read `content-length`, which a chunked body does
  // not send, so `declared` was 0 and the body was read whole with `arrayBuffer()` before `saveUpload`
  // refused it. Measured: a 200 MiB chunked POST pulled all 200 MiB to be told it was over 4.5 MB.
  //
  // MUTANT: `const total = (await req.arrayBuffer()).byteLength` in place of the counted read — every
  // chunk is pulled. Fails here.
  await withServer(async (c) => {
    // THE SESSION, WITHOUT A TURN OF ITS OWN: this test drives the socket and the upload routes
    // itself, and a request would be the first thing the model was asked. `create` plus `open` is
    // what the panel's start does, minus the request the page sends.
    const made = c.reg.create();
    if (!made.ok) throw new Error(made.reason);
    const id = made.sess.id;
    await c.reg.open(id);
    const MIB = 1 << 20;
    const TOTAL = 64;
    let pulled = 0;
    const chunk = new Uint8Array(MIB);
    const body = new ReadableStream<Uint8Array>({
      pull(ctl) {
        if (pulled >= TOTAL) return ctl.close();
        pulled++;
        ctl.enqueue(chunk);
      },
    });
    const r = await fetch(`http://${c.base}/session/${id}/upload`, {
      method: "POST",
      headers: { ...HEAD, "x-loom-name": "stream.png" },
      body,
    });
    const json = await r.json();
    assertEquals(r.status, 413);
    assertStringIncludes(json.error, "stream.png");
    assert(pulled < TOTAL / 2, `the server read ${pulled} of ${TOTAL} MiB before refusing`);
  });
});

Deno.test("routes: a path with a malformed percent-escape is a 400, not a URIError 500", async () => {
  // Found in the loombot review (2026-09-25): every route that took an id ran `decodeURIComponent` on it
  // unguarded, so `/session/%E0/stop` and its siblings answered 500 and printed a URIError stack to loombot's log.
  //
  // MUTANT: drop the one decode check at the top of the handler. Fails here (500s).
  await withServer(async (c) => {
    for (
      const [method, path] of [
        ["POST", "/session/%E0/stop"],
        ["POST", "/session/%E0/delete"],
        ["GET", "/session/%E0/apps"],
        ["GET", "/session/%E0/ws"],
        ["POST", "/session/%E0/upload"],
        ["GET", "/session/%E0/app/x/ws?player=nope"],
      ]
    ) {
      const r = await fetch(`http://${c.base}${path}`, { method, headers: HEAD });
      await r.body?.cancel();
      assertEquals(r.status, 400, `${method} ${path}`);
    }
  });
});

Deno.test("serve: a server that has SHUT DOWN takes its push timer with it, so the process can exit", async () => {
  // Found in the loombot review (2026-09-25): `setInterval(push, 250)` was never cleared, so after
  // `server.shutdown()` the timer went on projecting for sockets that could not exist, and held the process
  // open — measured, a script that served and then awaited shutdown never exited. In a child process
  // because "exits on its own" is only observable from outside, and the test runner's sanitizer does not
  // see this timer (it is the node-compat one).
  //
  // MUTANT: drop `server.finished.finally(() => clearInterval(pushTimer))` in routes.ts. Times out here.
  const dir = await scratchDir("loombot_timer_");
  try {
    const script = join(dir, "serve_and_stop.ts");
    const reg = new URL("../loombot/registry.ts", import.meta.url).href;
    const srv = new URL("../loombot/serve.ts", import.meta.url).href;
    await Deno.writeTextFile(
      script,
      [
        "import { Registry } from " + JSON.stringify(reg) + ";",
        "import { serveRegistry } from " + JSON.stringify(srv) + ";",
        'const reg = new Registry({ sessionOptions: () => { throw new Error("never opened"); } });',
        "const server = serveRegistry(reg, 0, { scope: " +
        JSON.stringify(dir) + " });",
        "await server.shutdown();",
        'console.log("SHUT");',
      ].join("\n"),
    );
    const child = new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "-A",
        "--no-check",
        "--config",
        new URL("../deno.json", import.meta.url).pathname,
        script,
      ],
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      env: childEnv({}),
    }).spawn();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const exited = await Promise.race([
      child.output().then((o) => ({ code: o.code, out: new TextDecoder().decode(o.stdout) })),
      new Promise<null>((r) => timer = setTimeout(() => r(null), 10_000)),
    ]);
    clearTimeout(timer);
    if (exited === null) {
      child.kill("SIGKILL");
      await child.status;
    }
    assert(
      exited !== null,
      "the process did not exit within 10s of shutdown(): something outlived the server",
    );
    assertEquals(exited.code, 0);
    assertStringIncludes(exited.out, "SHUT");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// WORKSPACE IDS ARE ASSIGNED ONCE AND NEVER REUSED (loombot review, 2026-09-25).
//
// An id is what a browser tab holds: the page is /session/<id>, its socket /session/<id>/ws, and the drafts and paste
// chips sit in localStorage under it. It used to be DERIVED — basename, then -2, -3 for a clash — every time
// the index was read, and the index held only paths. Measured on the base: register /x/api (api) and /y/api
// (api-2), forget api, register /z/api — z was handed the freed "api"; after a restart the ids re-derived, y
// became "api" and z "api-2", so a tab still open on api-2 (z) reconnected to Y'S agent, and its drafts
// and paste chips moved with it.
//
// So: the index stores each id beside its path, a forgotten id is kept (retired) so it is never handed to
// another directory, and the file has ONE spelling - `{ sessions: [{id, path}], retired: [...] }`. A file in
// any other shape is REFUSED at the read (2026-11-04: the tolerant read that understood a bare array and the
// `workspaces` spelling is gone), which is what the second test below pins. Through the real Registry and
// two real servers over one scope.
// Its own fixture rather than withServer: the measured sequence needs TWO servers over ONE index.
interface Fx {
  root: string;
  home: string;
  /** A NEW Registry over the same index — what a restarted loombot constructs. */
  fresh: () => Registry;
  mkws: (rel: string) => Promise<string>;
  cleanup: () => Promise<void>;
}

async function idFixture(): Promise<Fx> {
  const root = await scratchDir("loombot_stable_ids_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(root, "s.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify(Array.from({ length: 20 }, () => ({ final: "ACK" }))),
  );
  const made: Registry[] = [];
  return {
    root,
    home,
    fresh: () => {
      const reg = new Registry({
        home,
        // THE LOOMBOT WORKDIR: what a session works in, and the boundary the picker used to be confined to.
        workdir: home,
        sessionOptions: () => ({
          maxContext: DEFAULT_MAX_CONTEXT,
          workdir: join(root, "not-a-workspace"),
          provider: "scripted:" + script,
          task: "",
          mode: "interactive",
        }),
      });
      made.push(reg);
      return reg;
    },
    mkws: async (rel: string) => {
      const p = join(home, rel);
      await Deno.mkdir(p, { recursive: true });
      return p;
    },
    cleanup: async () => {
      for (const r of made) await r.closeAll();
      await Deno.remove(root, { recursive: true }).catch(() => {});
    },
  };
}

/** A session in the fixture's one workdir, by its id — the only way a session is made in these tests. */
function registered(reg: Registry): string {
  const r = reg.create();
  if (!r.ok) throw new Error("a session must be creatable: " + r.reason);
  return r.sess.id;
}

/** One server over one registry, stopped with it — a loombot process, minus the process. */
async function serverOver(reg: Registry, scope: string) {
  const s = serveRegistry(reg, 0, { ...AUTH, scope, hostname: "127.0.0.1" });
  const base = "127.0.0.1:" + (s.addr as Deno.NetAddr).port;
  const cookie = await sessionCookie(scope);
  const post = async (path: string, body?: unknown) => {
    const res = await fetch("http://" + base + path, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const get = async (path: string) => {
    const res = await fetch("http://" + base + path, { headers: { cookie } });
    return { status: res.status, text: await res.text() };
  };
  return {
    base,
    post,
    get,
    stop: async () => {
      await s.shutdown();
      await reg.closeAll();
    },
  };
}

Deno.test("stable ids: the id is a STAMP, it survives a restart, and a deleted one is never reissued", async () => {
  // **AN ID NAMES A SESSION, AND IT IS A COMPACT TIMESTAMP.** Nothing derives it from a path, and one loombot
  // works in one directory — so two sessions there are told apart by the stamp rather than by a suffix on a
  // directory's name.
  //
  // **THE ID IS WRITTEN DOWN TWICE, AND BOTH ARE LOAD-BEARING** (2026-11-08): the FOLDER's name is the id a
  // restart reads, and the workdir's `retired.json` is the one thing that says an id is dead. Within one
  // second every minted stamp is the same base, so the second session of that second takes `-2`.
  //
  // WOULD BREAK: an id derived from the path (two sessions in the workdir collide), a retired set that is not
  // read back from the workdir (a restart reissues the id of a deleted session), or a folder list that is not
  // asked at all (a restart lists nothing).
  const f = await idFixture();
  try {
    const reg = f.fresh();
    const a1 = registered(reg);
    const a2 = registered(reg);
    assert(/^\d{8}T\d{6}/.test(a1), "a compact timestamp, never displayed: " + a1);
    assert(a1 !== a2, "two sessions, two ids: " + a1);

    // THE RETIRED ONE IS ON DISK, and it stays retired across a restart.
    assert((await reg.delete(a1)).ok);
    assertEquals(
      f.fresh().list().map((r) => r.id),
      [a2],
      "the surviving session is read back off its folder",
    );
    const back = f.fresh();
    const a3 = registered(back);
    assert(a3 !== a1, "the deleted id is never reissued: " + a3);
    assertEquals(
      back.list().find((r) => r.id === a2)?.id,
      a2,
      "and the row that was there keeps its own id, which is what a tab reconnects with",
    );
  } finally {
    await f.cleanup();
  }
});

Deno.test("stable ids: the folders ARE the rows, and the retired file is read rather than minted", async () => {
  // What a restart reads is two things, both on disk: the FOLDER NAMES under `<workdir>/.loom/sessions/` — which
  // are the ids, so nothing here is derived — and the one FILE, `retired.json`, holding the ids that must never
  // be handed out again. `api` and `api-2` were not made by this process at all: they are what a person (or an
  // older loombot) left there, and the panel reads them as rows because the disk says they are sessions.
  const f = await idFixture();
  try {
    const sessions = join(f.home, ".loom", "sessions");
    for (const id of ["api", "api-2"]) {
      await Deno.mkdir(join(sessions, id), { recursive: true });
      await Deno.writeTextFile(join(sessions, id, "conversation.jsonl"), "");
    }
    await Deno.writeTextFile(
      join(sessions, "retired.json"),
      JSON.stringify({ retired: ["local"] }, null, 2) + "\n",
    );
    assertEquals(
      f.fresh().list().map((r) => r.id).sort(),
      ["api", "api-2"],
      "the rows load as the folders are named",
    );
    assertEquals(
      f.fresh().list().map((r) => r.id).sort(),
      ["api", "api-2"],
      "and a second start reads them rather than minting new ones",
    );
    // AND THE RETIRED SET CAME WITH THEM. `local` was retired when the session that worked in this directory
    // was deleted; a new session must not be given that id back, or a tab left open on `local` would reconnect
    // to a brand new agent.
    const reg = f.fresh();
    const fresh = registered(reg);
    assert(fresh !== "local", "the retired id is not handed back: " + fresh);
  } finally {
    await f.cleanup();
  }
});

Deno.test("stable ids: the retired file's ONE spelling is read, and anything else is REFUSED by name", async () => {
  // IT WAS TOLERATED ONCE (2026-10-05), and that tolerance is DELETED (2026-11-04): a bare array, a file
  // spelling its rows `workspaces`, or one that would not parse came back as NO retired ids — which, for an id
  // a browser tab holds, means an id handed out twice. There is one spelling now,
  // `{"retired":["<id>", ...]}`, and the read THROWS naming the file and the shape it wants, so `Registry`
  // never exists and nothing serves a list it invented.
  //
  // THE LAST CASE IS THE `path` RULE: a retired row naming a directory that is not this workdir is REFUSED by
  // name rather than imported or ignored. Nothing can write one any more — the file is per-workdir and `create`
  // refuses a directory that is not it — and both silent answers are wrong: imported, it retires an id this
  // directory never issued; ignored, an id it did issue could be handed out again.
  const f = await idFixture();
  try {
    const file = join(f.home, ".loom", "sessions", "retired.json");
    const otherDir = join(f.root, "elsewhere");
    const write = async (text: string) => {
      await Deno.mkdir(join(file, ".."), { recursive: true });
      await Deno.writeTextFile(file, text);
    };
    const refusal = (what: string) => {
      const threw = assertThrows(
        () => f.fresh(),
        Error,
        "is not the retired-id file this loombot reads",
        what,
      );
      assertStringIncludes(threw.message, file, "the message names the file: " + threw.message);
      assertStringIncludes(threw.message, '"retired"', "and the shape it wants: " + threw.message);
      return threw;
    };

    // 1. THE BARE ARRAY: ids with no spelling around them.
    await write(JSON.stringify(["api"]));
    assertStringIncludes(refusal("a bare array").message, "a bare array");

    // 2. THE INDEX'S OWN SHAPE — a `sessions` array and no `retired` one — is not this file's spelling.
    await write(JSON.stringify({ sessions: [{ id: "api", path: f.home }] }));
    assertStringIncludes(refusal("the index's shape").message, 'no "retired" array');

    // 3. AND A FILE THAT IS NOT JSON AT ALL: it used to read as an empty panel.
    await write("{ not json");
    assertStringIncludes(refusal("not JSON").message, "not JSON");

    // 4. A RETIRED ROW NAMING ANOTHER DIRECTORY — the file is the right shape and ONE ROW is not this
    // workdir's, so it is the row's own refusal.
    await write(JSON.stringify({ retired: [{ id: "api", path: otherDir }] }));
    const wrong = assertThrows(
      () => f.fresh(),
      Error,
      "is not the directory this loombot works in",
      "another directory's id",
    );
    assertStringIncludes(wrong.message, "api", "the refusal names the id");
    assertStringIncludes(wrong.message, otherDir, "and the path it was given");
    assertStringIncludes(wrong.message, f.home, "and the directory this loombot works in");
  } finally {
    await f.cleanup();
  }
});

Deno.test("stable ids: a plain GET of a live socket path is a 426 and starts NOTHING — the page asks with it", async () => {
  // When its socket closes the page ASKS the server what happened with a plain fetch of its own /ws path: a
  // 404 means the workspace was forgotten, anything else means try again. So that question must be free:
  // WOULD BREAK without the upgrade check — registry.open() ran first, starting the agent of every
  // workspace whose page merely asked, and then Deno.upgradeWebSocket threw on a request that was no upgrade.
  const f = await idFixture();
  try {
    const reg = f.fresh();
    const s = await serverOver(reg, f.home);
    try {
      // **A SESSION NOBODY HAS OPENED** — which no page can make any more, since a page's first request IS
      // an opening — so this asks the registry for one, and the property survives intact: a plain GET of a
      // live socket path must not START anything.
      const made = reg.create();
      if (!made.ok) throw new Error(made.reason);
      const id = made.sess.id;
      const asked = await s.get("/session/" + id + "/ws");
      assertEquals(asked.status, 426, "a live workspace answers: upgrade, then: " + asked.text);
      assertEquals(reg.sessions.get(id)?.agent, undefined, "and asking did not start its agent");
      assertEquals(
        (await s.get("/session/nobody/ws")).status,
        404,
        "a forgotten one is the 404 the page acts on",
      );
    } finally {
      await s.stop();
    }
  } finally {
    await f.cleanup();
  }
});

Deno.test("stable ids: DELETE closes the sockets open on that session with 4404, and only those", async () => {
  // A tab open on a session that another tab deletes used to stay "connected" to it — to a row that was no
  // longer on the panel — until its socket next dropped for some other reason. The close carries 4404 and
  // says the session is gone, which the page reads without having to ask. WOULD BREAK: a delete route that
  // took the row out and left the socket open, and this waits out its timeout on the first assertion.
  const f = await idFixture();
  try {
    const reg = f.fresh();
    const s = await serverOver(reg, f.home);
    const socks: WebSocket[] = [];
    try {
      const gid = (await s.post("/apis/sessions", { text: "gone" })).json.id;
      const kid = (await s.post("/apis/sessions", { text: "kept" })).json.id;
      const closes = new Map<WebSocket, Promise<CloseEvent>>();
      const connect = async (id: string) => {
        const sock = await authedSocket("ws://" + s.base + "/session/" + id + "/ws", f.home);
        closes.set(
          sock,
          new Promise((r) => sock.addEventListener("close", (e) => r(e as CloseEvent))),
        );
        // The FIRST FRAME, not just the handshake: the server pushes one from its onopen, right after it
        // has put the socket in the set a forget closes — so a frame means the forget can see it.
        const framed = new Promise((r) => sock.addEventListener("message", r, { once: true }));
        await opened(sock);
        await framed;
        socks.push(sock);
        return sock;
      };
      const [a1, a2, other] = [await connect(gid), await connect(gid), await connect(kid)];
      assertEquals((await s.post("/session/" + gid + "/delete")).status, 200);
      const timeout = (ms: number) =>
        new Promise<"timeout">((r) => setTimeout(() => r("timeout"), ms));
      for (const sock of [a1, a2]) {
        const e = await Promise.race([closes.get(sock)!, timeout(3000)]);
        assert(e !== "timeout", "a tab on the deleted session is closed by the delete");
        assertEquals(e.code, 4404, "with the code the page reads as deleted");
        assertEquals(e.reason, "session deleted");
      }
      assertEquals(
        await Promise.race([closes.get(other)!, timeout(300)]),
        "timeout",
        "the other stays open",
      );
      assertEquals(other.readyState, WebSocket.OPEN);
    } finally {
      for (const x of socks) x.close();
      await s.stop();
    }
  } finally {
    await f.cleanup();
  }
});

/** A registry whose sessions do not finish closing until `release()` - a close with a turn in flight. */
function gatedRegistry(fx: Fx) {
  let release!: () => void;
  const gate = new Promise<void>((r) => release = r);
  const reg = new Registry({
    workdir: fx.home,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: join(fx.root, "not-a-workspace"),
      provider: "scripted:" + join(fx.root, "s.json"),
      task: "",
      mode: "interactive",
    }),
    openSession: async (o) => {
      const s = await Session.open(o);
      const close = s.close.bind(s);
      s.close = async (...a: Parameters<typeof close>) => {
        await gate;
        return close(...a);
      };
      return s;
    },
  });
  return { reg, release };
}

/** A socket on `id` that has had its first frame, and a promise of its next frame or close. */
async function framedSocket(base: string, id: string, home: string) {
  const sock = await authedSocket("ws://" + base + "/session/" + id + "/ws", home);
  const framed = new Promise((r) => sock.addEventListener("message", r, { once: true }));
  await opened(sock);
  await framed;
  const closed = new Promise<CloseEvent>((r) =>
    sock.addEventListener("close", (e) => r(e as CloseEvent))
  );
  const frames: Record<string, unknown>[] = [];
  sock.addEventListener(
    "message",
    (e) => frames.push(JSON.parse(String((e as MessageEvent).data))),
  );
  return { sock, closed, frames };
}

Deno.test("delete: the tabs on it are closed AT the delete, not after its agent has finished closing", async () => {
  // The route closed the sockets after `await registry.delete()`, which awaits the agent's close - bounded,
  // but seconds with a turn in flight. For all of that the tab read connected to a row already gone from
  // the panel, and anything typed into it went to a session that no longer existed.
  const fx = await idFixture();
  const { reg, release } = gatedRegistry(fx);
  const s = await serverOver(reg, fx.home);
  let sock: WebSocket | undefined;
  try {
    const id = (await s.post("/apis/sessions", { text: "slow" })).json.id;
    const t = await framedSocket(s.base, id, fx.home);
    sock = t.sock;
    const deleted = s.post("/session/" + id + "/delete");
    const e = await Promise.race([
      t.closed,
      new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 2000)),
    ]);
    release();
    assert(e !== "timeout", "the tab is closed while the agent is still closing");
    assertEquals(e.code, 4404);
    assertEquals((await deleted).status, 200);
  } finally {
    release();
    sock?.close();
    await s.stop();
    await fx.cleanup();
  }
});

Deno.test("a send to a session that cannot be opened comes BACK to the tab, never dropped in silence", async () => {
  // The socket's message handler re-opens the session per message, and its catch-all swallowed any throw
  // as "a malformed frame", so the words were simply gone. Reached here by a delete whose close is still
  // running (the id is out of the registry, the socket not yet closed); any failing open is the same path.
  // Since 2026-10-21 this frame is also what the page needs to HAVE the words: it holds its composer until
  // `sent` arrives, and a `refused` is the answer that leaves them there (client/conversation.js).

  const fx = await idFixture();
  const { reg, release } = gatedRegistry(fx);
  const s = await serverOver(reg, fx.home);
  let sock: WebSocket | undefined;
  try {
    const id = (await s.post("/apis/sessions", { text: "gone" })).json.id;
    const t = await framedSocket(s.base, id, fx.home);
    sock = t.sock;
    const gone = reg.delete(id); // the registry alone: nothing closes this socket
    t.sock.send(JSON.stringify({ type: "send", text: "keep these words" }));
    await until(
      "a refused frame for the send",
      () => t.frames.some((f) => f.type === "refused"),
      () => JSON.stringify(t.frames),
      3000,
    );
    const back = t.frames.find((f) => f.type === "refused")!;
    assertEquals(back.text, "keep these words");
    assertStringIncludes(String(back.error), "no such session");
    release();
    await gone;
  } finally {
    release();
    sock?.close();
    await s.stop();
    await fx.cleanup();
  }
});

// **A REPEATED SEND ID IS A REPEAT: ANSWERED AGAIN, DELIVERED ONCE** (2026-10-28, card t20261028-195314-b561;
// finding R1 in `docs/relay-review-2026-10-28.md`).
//
// XIAOHU'S REPORT, 2026-10-28: “no answer from the machine -- your message is still in the box, and Enter
// sends it again, 然后消息会重复”. The page re-sends a message under the SAME id after its 4 s timeout
// (`retryTheSend`, client/conversation.js:2207) and loombot read that id only to echo it back, so the retry was
// a SECOND message: two turns, two transcript entries, two bills. The page's half is correct and stays (card
// t20261028-195314-f5bf revisits it); the machine's half is what this block pins.
//
// WHAT IS ASSERTED, one test each: an id delivered twice is ANSWERED twice and reaches the agent ONCE; a
// different id is a different message; the record ENDS WITH THE SESSION, so an id handled by a stopped agent
// is delivered again by the next one; a frame with NO id is delivered every time, exactly as before; and the
// record is BOUNDED -- past `SEND_IDS_REMEMBERED` distinct ids the oldest is forgotten, not remembered for
// ever, which is the bug a dedupe map introduces if nobody trims it.
//
// HOW “delivered once” IS MEASURED, and there is no sleep in it: a send reaches the agent when its line is
// appended to `conversation.jsonl`, which `Session.send` does SYNCHRONOUSLY -- and the `sent` frame is only
// written after that call returns. So by the time a second answer for an id has been READ by this test, a
// delivery of that id would already be on disk, and the words are simply counted there (`loadSession`). One
// test also sends a later, differently-id'd message, so the pipeline is visibly still moving when a repeat
// is asserted to have delivered nothing.
//
// MUTANTS, each measured failing here (the counts are in the card's own report):
//   - the dedupe branch deleted -> case 1: the second `sent` never arrives, and ONCE-ONLY is asked twice;
//   - the repeat answered with nothing (no `sent`) -> case 1's second answer reds, and a page would wait
//     out its 4 s timeout for an answer already given;
//   - the repeat falling through to delivery -> case 1 and case 4's “still remembered” both red;
//   - the ring's `shift()` removed (an unbounded map) -> case 4: the replayed id is still remembered, so it
//     is deduped and never delivered;
//   - the `rid &&` guard dropped (an empty id treated as an id) -> case 3 reds: every id-less frame carries
//     the same empty string, so the second one would be swallowed;
//   - the record keyed on a process-wide set of ids instead of the session -> case 2 reds: a re-opened
//     session answers already-sent for an id it never saw.

/** The `sent` frames this socket got for ONE request id -- the page's own correlation, read back. */
function sentFor(frames: Record<string, unknown>[], id: string): Record<string, unknown>[] {
  return frames.filter((f) => f.type === "sent" && f.id === id);
}

/** THE AGENT'S OWN RECORD of what was asked: how many user messages in this session say `text`. */
function asked(dir: string, id: string, text: string): number {
  return loadSession(convo(dir, id))
    .filter((m) => m.role === "user" && String(m.content).includes(text)).length;
}

/**
 * One send frame as the page writes it: the id the page made, and the words. `undefined` is the OLDER page
 * that names no request at all -- case 3, and it has to keep working.
 */
function sendFrame(sock: WebSocket, id: string | undefined, text: string): void {
  sock.send(JSON.stringify(id === undefined ? { type: "send", text } : { type: "send", id, text }));
}

Deno.test("send: one id sent twice is ANSWERED TWICE and reaches the agent ONCE", async () => {
  const fx = await idFixture();
  const reg = fx.fresh();
  const s = await serverOver(reg, fx.home);
  let sock: WebSocket | undefined;
  try {
    const id = String((await s.post("/apis/sessions", { text: "twice" })).json.id);
    const t = await framedSocket(s.base, id, fx.home);
    sock = t.sock;

    // THE FIRST ATTEMPT: one Enter, one message.
    sendFrame(t.sock, "retry-1", "ONCE-ONLY");
    await until(
      "the first answer",
      () => sentFor(t.frames, "retry-1").length === 1,
      () => JSON.stringify(t.frames),
    );

    // THE RETRY THE PAGE MAKES: the same words under the SAME id, because the first one timed out on a dead
    // link. This is the frame that used to become a second message.
    sendFrame(t.sock, "retry-1", "ONCE-ONLY");
    await until(
      "a SECOND answer for the same id -- the page is waiting on that id and on nothing else",
      () => sentFor(t.frames, "retry-1").length === 2,
      () => JSON.stringify(t.frames),
    );
    assertEquals(
      sentFor(t.frames, "retry-1")[1],
      { type: "sent", id: "retry-1", text: "ONCE-ONLY", uploads: [] },
      "the repeat is answered as the first was: its id, and the words the page clears",
    );

    // A DIFFERENT ID AFTER THE REPEAT, so the queue is the witness: if the repeat had been delivered it would
    // have been queued BEFORE this one, and would already be on disk by the time this turn is answered.
    sendFrame(t.sock, "retry-2", "A-NEW-ID");
    await until(
      "the later message to be on disk",
      () => asked(fx.home, id, "A-NEW-ID") === 1,
      () => JSON.stringify(loadSession(convo(fx.home, id))),
    );

    assertEquals(
      asked(fx.home, id, "ONCE-ONLY"),
      1,
      "one Enter, one message: the repeat delivered nothing, wrote nothing, and billed nothing",
    );
    assertEquals(
      asked(fx.home, id, "A-NEW-ID"),
      1,
      "and a different id was delivered, as it always was",
    );
    assertEquals(
      t.frames.filter((f) => f.type === "refused"),
      [],
      "nothing on this path was refused",
    );
  } finally {
    sock?.close();
    await s.stop();
    await fx.cleanup();
  }
});

Deno.test("send: an id is FORGOTTEN when its session is stopped and opened again", async () => {
  const fx = await idFixture();
  const reg = fx.fresh();
  const s = await serverOver(reg, fx.home);
  let sock: WebSocket | undefined;
  try {
    const id = String((await s.post("/apis/sessions", { text: "restart" })).json.id);
    const t = await framedSocket(s.base, id, fx.home);
    sock = t.sock;
    sendFrame(t.sock, "across-a-stop", "BEFORE-THE-STOP");
    await until(
      "the first message to be answered",
      () => asked(fx.home, id, "BEFORE-THE-STOP") === 1,
      () => JSON.stringify(loadSession(convo(fx.home, id))),
    );

    // THE SESSION ENDS, and the next send opens a NEW agent over the same conversation. The record is keyed
    // by that agent, so it ends with it: an id handled by an agent that is gone says NOTHING about this one,
    // and answering already-sent here would be a message answered into the void -- a person's words lost.
    await reg.close(id);
    sendFrame(t.sock, "across-a-stop", "BEFORE-THE-STOP");
    await until(
      "the SAME id to be delivered by the agent that replaced it",
      () => asked(fx.home, id, "BEFORE-THE-STOP") === 2,
      () => JSON.stringify(loadSession(convo(fx.home, id))),
    );
  } finally {
    sock?.close();
    await s.stop();
    await fx.cleanup();
  }
});

Deno.test("send: a frame with NO id is delivered every time, exactly as before", async () => {
  const fx = await idFixture();
  const reg = fx.fresh();
  const s = await serverOver(reg, fx.home);
  let sock: WebSocket | undefined;
  try {
    const id = String((await s.post("/apis/sessions", { text: "no id" })).json.id);
    const t = await framedSocket(s.base, id, fx.home);
    sock = t.sock;
    // AN OLDER PAGE: no request id at all. There is nothing to correlate and nothing to repeat, so these are
    // two messages and both must be delivered -- a dedupe that read the empty string as an id would swallow
    // the second one.
    sendFrame(t.sock, undefined, "NO-ID-AT-ALL");
    await until(
      "the id-less message to be answered",
      () => asked(fx.home, id, "NO-ID-AT-ALL") === 1,
      () => JSON.stringify(loadSession(convo(fx.home, id))),
    );
    sendFrame(t.sock, undefined, "NO-ID-AT-ALL");
    await until(
      "the same words again to be ASKED again",
      () => asked(fx.home, id, "NO-ID-AT-ALL") === 2,
      () => JSON.stringify(loadSession(convo(fx.home, id))),
    );
    // THE ANSWER IS A FRAME ON THE SOCKET, and it is awaited as one: the record above is written by the agent
    // and the `sent` frame travels separately, so reading the frames the instant the record said 2 failed
    // "both sends answered: 1" once in three full runs with the second frame still in flight. The cases above
    // wait on `sentFor` for the same reason.
    const sent = () => t.frames.filter((f) => f.type === "sent");
    await until(
      "both sends to be answered on the socket",
      () => sent().length >= 2,
      () => JSON.stringify(t.frames),
    );
    const answers = sent();
    assertEquals(answers.length, 2, "both sends answered");
    assert(
      answers.every((f) => !("id" in f)),
      "and neither answer carries an id: there was none to echo, and the page has none to match",
    );
  } finally {
    sock?.close();
    await s.stop();
    await fx.cleanup();
  }
});

Deno.test("send: the record keeps SEND_IDS_REMEMBERED ids and no more", async () => {
  // ONE MESSAGE IS IN FLIGHT AT A TIME, so a ring of a handful is generous -- and a map that is never
  // trimmed is the bug this card would otherwise introduce. Past the ring, an id is a NEW message again.
  const fx = await idFixture();
  const reg = fx.fresh();
  const s = await serverOver(reg, fx.home);
  let sock: WebSocket | undefined;
  try {
    const id = String((await s.post("/apis/sessions", { text: "ring" })).json.id);
    const t = await framedSocket(s.base, id, fx.home);
    sock = t.sock;
    const ring = Array.from({ length: SEND_IDS_REMEMBERED }, (_, i) => "RING-" + i);
    for (let i = 0; i < SEND_IDS_REMEMBERED; i++) sendFrame(t.sock, "ring-" + i, ring[i]);
    await until(
      "every message of the ring to reach the agent",
      () => ring.every((text) => asked(fx.home, id, text) === 1),
      () => JSON.stringify(loadSession(convo(fx.home, id))),
    );
    // ONE ID MORE THAN THE RING HOLDS, so the oldest falls off the back.
    const newestId = "ring-" + SEND_IDS_REMEMBERED;
    const newestText = "RING-" + SEND_IDS_REMEMBERED;
    sendFrame(t.sock, newestId, newestText);
    await until(
      "the newest to be delivered",
      () => asked(fx.home, id, newestText) === 1,
      () => JSON.stringify(loadSession(convo(fx.home, id))),
    );
    // THE NEWEST IS STILL REMEMBERED: a full ring did not stop the dedupe.
    sendFrame(t.sock, newestId, newestText);
    await until(
      "its repeat to be ANSWERED a second time",
      () => sentFor(t.frames, newestId).length === 2,
      () => JSON.stringify(t.frames),
    );
    assertEquals(
      asked(fx.home, id, newestText),
      1,
      "the id still in the ring delivered nothing",
    );
    // AND THE OLDEST IS NOT: past the ring an id is a NEW message, delivered rather than answered into the
    // void. This is the bound working -- an unbounded map would dedupe this one too, for ever.
    sendFrame(t.sock, "ring-0", ring[0]);
    await until(
      "the oldest id to be delivered AGAIN, because it has been forgotten",
      () => asked(fx.home, id, ring[0]) === 2,
      () => JSON.stringify(loadSession(convo(fx.home, id))),
    );
  } finally {
    sock?.close();
    await s.stop();
    await fx.cleanup();
  }
});

// THE TWO `/dirs/new` TESTS ARE DELETED WITH THE ROUTE (2026-10-01), and this note is what stands in
// for them. They pinned a folder maker: which names it refused (a slash, a dot, an empty name, something
// outside the scope) and that it made the folder and stopped there rather than starting a session in it.
// A session does not choose a directory any more, so there is nothing for a person to make — the route is
// gone, a 404 to a stale bookmark, and `routes: the PICKER is gone` above is the assertion that says so.

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
