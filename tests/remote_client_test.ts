// THE EDGE'S CLIENT HALF, IN PROCESS: what `relay/worker/remote.ts` decides about a path, and what the
// client's own page made of the address the edge serves it at.
//
// THE TWO HALVES ARE HERE TOGETHER BECAUSE THEY ARE ONE FACT: the edge serves the client one device prefix
// down (`/d/<id>/...`), and the client has to know that. Measured 2026-10-14, before the client was fixed:
// `HERE` read `location.pathname` and answered "new" for every session the edge could serve, so the panel
// drew the picker over a conversation that was open. `HERE` and `provOnSettings` are the CLIENT's half
// (`client/panel.js` `pagePath`); the document/kind/file decisions below are the EDGE's.
//
// WHAT IS NOT HERE: the tunnel. A service worker cannot run in Deno, so what carries a request to a real
// loomd is `relay/worker/edge_check.ts` -- a hand-run rig with `wrangler dev`, a real loomd and a real
// tunnel holder, and the reason it is not a gate test is at the top of that file.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { runPage } from "./fixtures/loomd_page.ts";
import {
  CLIENT_PREFIX,
  clientAnswer,
  clientDocument,
  clientFileUrl,
  clientPageOf,
  clientRoute,
  SW_PATH,
} from "../relay/worker/remote.ts";

const ID = "0123456789abcdef0123456789abcdef";

Deno.test("remote: the device is the segment after /d/, and a path that could not name one is not a client", () => {
  // THE RELAY'S OWN RULE, READ ONCE (`routing.ts` `isRoutingKey`), so a path that cannot name a device
  // cannot name a CLIENT either: this is what keeps `/d/sw.js` (the worker's own script) and `/d/` (no id)
  // out of the client's answers -- `/d/` stays a 404, and the script is served by index.ts.
  // `/d/<id>` IS THE ADDRESS (card t20261015-152157-drop): it is what the account's Connect button links to
  // and what `client/remote.js` reads the device out of, and it is the device's ROOT - the same place as
  // `/d/<id>/`, because a trailing slash is what a relative URL or a typed address adds and not a second
  // shape. Both are asserted here so that neither can drift.
  assertEquals(clientRoute("/d/" + ID), { id: ID, rest: "/" });
  assertEquals(clientRoute("/d/" + ID + "/"), { id: ID, rest: "/" });
  assertEquals(clientRoute("/d/" + ID + "/a/s1"), { id: ID, rest: "/a/s1" });
  assertEquals(clientRoute("/d/" + ID + "/assets/x.js"), { id: ID, rest: "/assets/x.js" });
  assertEquals(
    clientRoute("/d/" + ID.toUpperCase() + "/")?.id,
    ID,
    "a device id is read lowercased",
  );
  for (const path of ["/d/", "/d", "/", SW_PATH, "/d/%2e%2e/", "/d/" + ID + "-"]) {
    assertEquals(clientRoute(path), null, path + " must not name a client");
  }
});

Deno.test("remote: the path below the device picks the document, the way loomd's own paths do", () => {
  assertEquals(clientPageOf("/"), "home");
  assertEquals(clientPageOf("/a/s1"), "session");
  assertEquals(clientPageOf("/a/s1/app/viewer/"), "session");
  assertEquals(clientPageOf("/settings"), "settings");
  assertEquals(clientPageOf("/settings/models"), "settings");
});

Deno.test("remote: a document names its files under the SAME device, one hash each, and no sketch hole", () => {
  // THE DEVICE IN THE URLS IS THE WHOLE REASON THE EDGE CAN SERVE THIS AT ALL: `/assets/...` is outside
  // `/d/` (`wrangler.toml` `run_worker_first`), and on the real deployment `loombot.ai/*` is the ACCOUNT
  // Worker, so a root-absolute asset URL would reach a Worker that has never heard of this client.
  for (
    const [rest, kind] of [["/", "home"], ["/a/s1", "session"], ["/settings", "settings"]] as const
  ) {
    const html = clientDocument(ID, kind);
    assert(html !== null, kind + " has no document");
    assertStringIncludes(
      html,
      '<link rel="stylesheet" href="' + CLIENT_PREFIX + ID + "/assets/shell.",
    );
    assertStringIncludes(html, ' src="' + CLIENT_PREFIX + ID + "/assets/" + kind + ".");
    assert(
      /\/d\/[0-9a-f]{32}\/assets\/(shell|session|home|settings|katex)\.[0-9a-f]{16}\.(js|css)/.test(
        html,
      ),
    );
    // NO HOLE REACHES A PAGE: an unfilled sketch would put a NUL byte (or the word `account` out of
    // context) in front of a person. The EDGE does not know either fact, and saying nothing is honest;
    // inventing one is not. The decision is written out in `remote.ts` `UNKNOWN`.
    assert(!html.includes("\u0000"), kind + " at " + rest + ": the document carries a sketch hole");
    // AND ITS OWN SCRIPT ELEMENT IS A WHOLE ELEMENT. Every check above greps for a `src`, which a tag that
    // never closes still has: what the browser gets then is an element it FETCHES THE SCRIPT FOR AND NEVER
    // RUNS. Measured on a real Safari at this rig's own page (112,253 bytes, 200, `text/javascript`, in
    // `performance` -- and `typeof startRemote` "undefined"), so the shape is parsed rather than greped.
    const element = new RegExp(
      '<script[^>]* src="[^"]+" onerror="loomScriptFailed\\(this\\)"></script>',
    );
    assert(
      element.test(html),
      kind + " at " + rest + ": the script element is not closed: " +
        (html.match(/<script[^>]*src="[^"]*"[^>]*/) ?? ["(none)"])[0],
    );
  }
});

Deno.test("remote: a file is served by its hash, and an unknown hash is not a file", () => {
  const doc = clientDocument(ID, "home") ?? "";
  const js = / src="([^"]+)"/.exec(doc)?.[1] ?? "";
  assert(js.startsWith(CLIENT_PREFIX + ID + "/assets/"), js);
  const route = clientRoute(js);
  assert(route !== null, "the document names a URL this Worker cannot parse: " + js);
  const answer = clientAnswer(route);
  assert(answer !== null, "the document's own script is not a file the edge has: " + js);
  assertEquals(answer.headers.get("content-type"), "text/javascript; charset=utf-8");
  assertEquals(
    answer.headers.get("cache-control"),
    "public, max-age=31536000, immutable",
    "the hash is in the URL, so the bytes may never change under it",
  );
  const wrong = clientAnswer({ id: ID, rest: "/assets/home.0000000000000000.js" });
  assertEquals(
    wrong,
    null,
    "a hash this build does not have must not be answered as some other file",
  );
  // A DOCUMENT IS THE OTHER HALF OF THE SAME RULE: it names the CURRENT hashes, so it is never immutable.
  const page = clientAnswer({ id: ID, rest: "/" });
  assertEquals(page?.headers.get("cache-control"), "no-cache");
});

Deno.test("remote: the answer for a path that is NOT the edge's is null, and the relay decides", () => {
  // ONE PLACE DECIDES, and this is it: `/a/s1/rename` and `/sessions` are loomd's, and `null` here is what
  // sends them on to the relay's own rules -- where a service worker has already carried them instead.
  assertEquals(clientAnswer({ id: ID, rest: "/sessions" }), null);
  assertEquals(clientAnswer({ id: ID, rest: "/a/s1/rename" }), null);
  assertEquals(
    clientAnswer({ id: ID, rest: "/a/s1/app/viewer/" }),
    null,
    "an app frame is loomd's page, out of the app's own files",
  );
  assertEquals(clientAnswer({ id: ID, rest: "/a/s1/ws" }), null, "a socket path is not a document");
  assertEquals(clientAnswer({ id: ID, rest: "/assets/" }), null, "a prefix alone is not a file");
});

Deno.test("client: the page knows which session it is, and which page, under the edge's device prefix", () => {
  // THE CLIENT'S HALF, RUN AS THE BYTES THE PAGE GETS (`tests/page_script.ts` bundles them; the fixture
  // drives them with a fake DOM). What is asserted is what the page DECIDED about its own address.
  const prefixed = runPage({ path: CLIENT_PREFIX + ID + "/a/s1" });
  assertEquals(prefixed.page.here, "s1", 'the picker is drawn when HERE is "new"');
  assertEquals(prefixed.page.onSettings(), false);
  assertEquals(prefixed.page.base, CLIENT_PREFIX + ID + "/a/s1");
  assertEquals(prefixed.page.appUrl("viewer"), CLIENT_PREFIX + ID + "/a/s1/app/viewer/");
  const settings = runPage({ path: CLIENT_PREFIX + ID + "/settings/models" });
  assertEquals(settings.page.onSettings(), true, "a prefixed settings page must know it is one");
  // AND LOOMD'S OWN ADDRESSES ARE UNCHANGED, byte for byte: the local client is the same program.
  const local = runPage({ path: "/a/s1" });
  assertEquals(local.page.here, "s1");
  assertEquals(local.page.base, "/a/s1");
  assertEquals(local.page.appUrl("viewer"), "/a/s1/app/viewer/");
  assertEquals(runPage({ path: "/" }).page.here, "new", "the picker is the page with no session");
  assertEquals(runPage({ path: "/settings" }).page.onSettings(), true);
  assertEquals(
    clientFileUrl(ID, "shell", { hash: "h", text: "" }, "css"),
    CLIENT_PREFIX + ID + "/assets/shell.h.css",
  );
});
