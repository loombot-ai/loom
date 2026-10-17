// THE EDGE'S CLIENT HALF, IN PROCESS: what relay/worker/remote.ts decides about a path, and what the
// client's own page made of the address the edge serves it at.
//
// THE TWO HALVES ARE HERE TOGETHER BECAUSE THEY ARE ONE FACT: the edge serves the client at the ROOT OF ITS
// OWN HOST -- "/", "/a/<id>", "/settings", its files under "/__loom/" -- and the client has to know that.
// Since 2026-10-15 the edge's paths and loomd's own ARE THE SAME PATHS, and that is the point of the host: a
// panel row is a real <a href="/a/<id>">, and on a host whose root belonged to the ACCOUNT it was answered by
// the account's Worker (the marketing page) instead of by the client. HERE and provOnSettings are the
// CLIENT's half (client/panel.js pagePath); the document/kind/file decisions below are the EDGE's.
//
// WHAT IS NOT HERE: the tunnel. A service worker cannot run in Deno, so what carries a request to a real
// loomd is relay/worker/edge_check.ts -- a hand-run rig with wrangler dev, a real loomd and a real tunnel
// holder, and the reason it is not a gate test is at the top of that file.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { runPage } from "./fixtures/loomd_page.ts";
import {
  clientAnswer,
  clientDocument,
  clientFileUrl,
  clientPageOf,
  FILE_PREFIX,
  isClientDocument,
  isClientFile,
  SW_ASSET,
  SW_PATH,
} from "../relay/worker/remote.ts";

const ID = "0123456789abcdef0123456789abcdef";

Deno.test("remote: the client's own namespace is /__loom/, and the tunnel's /d/ is not the client's", () => {
  assertEquals(SW_PATH, "/__loom/sw.js");
  assert(SW_PATH.startsWith(FILE_PREFIX), "the worker is served under the client's own namespace");
  assertEquals(isClientFile(FILE_PREFIX + "home.abc.js"), true);
  assertEquals(isClientFile(FILE_PREFIX), false, "a prefix alone is not a file");
  assertEquals(isClientFile("/assets/home.abc.js"), false, "loomd's own assets are not the edge's");
  assertEquals(
    isClientFile("/d/" + ID + "/assets/x.js"),
    false,
    "a path below a device is the tunnel's, and never a file of the edge's any more",
  );
  // THE FILE THE WORKER IS READ FROM IS NOT THE URL IT IS SERVED AT, on purpose: SW_PATH is the URL the
  // client registers and SW_ASSET is the file the edge reads it out of, so the two strings differ while
  // the script is one. Since Phase 4 there is no file at the URL's own path either -- the copy that sat
  // there was read by nothing -- so a reader who "fixes" the difference by pointing SW_ASSET at SW_PATH
  // gets a 503 rather than a different script. The trap is asserted here rather than found later.  assertEquals(SW_ASSET, "/d/sw.js");
  assert(
    (SW_ASSET as string) !== SW_PATH,
    "the public path and the file on disk must not be the same string",
  );
});

Deno.test("remote: the documents are the ROOT paths -- exactly the three loomd serves a page at", () => {
  for (const path of ["/", "/index.html", "/a/s1", "/settings", "/settings/models"]) {
    assertEquals(isClientDocument(path), true, path + " is one of the client's documents");
  }
  // THE NARROWNESS IS LOAD-BEARING ON BOTH SIDES OF THE WIRE: every path below is a request the SERVICE
  // WORKER carries to the machine, and an edge that answered one of them would hand a person's own poll a
  // 200 full of somebody else's markup instead of the tunnel.
  for (
    const path of [
      "/sessions",
      "/provider",
      "/close",
      "/devices",
      "/a",
      "/a/",
      "/a/s1/rename",
      "/a/s1/ws",
      "/a/s1/app/viewer/",
      "/d/" + ID,
      "/d/" + ID + "/a/s1",
      FILE_PREFIX + "home.abc.js",
    ]
  ) {
    assertEquals(isClientDocument(path), false, path + " is the machine's, not the edge's");
  }
});

Deno.test("remote: the root path picks the document, the way loomd's own paths do", () => {
  assertEquals(clientPageOf("/"), "home");
  assertEquals(clientPageOf("/a/s1"), "session");
  assertEquals(clientPageOf("/a/s1/app/viewer/"), "session");
  assertEquals(clientPageOf("/settings"), "settings");
  assertEquals(clientPageOf("/settings/models"), "settings");
});

Deno.test("remote: a document names its files under /__loom/, one hash each, and no sketch hole", () => {
  // NO DEVICE IN A DOCUMENT'S URLS, AND THAT IS WHAT LETS THE PAGE BE AT THE ROOT: the artifact is the same
  // for every machine, so a document that named a device could not answer for "/" at all -- and "/" is where
  // a phone lands (https://relay.loombot.ai/?ticket=...), with no device in the address.
  for (
    const [rest, kind] of [["/", "home"], ["/a/s1", "session"], ["/settings", "settings"]] as const
  ) {
    const html = clientDocument(kind);
    assert(html !== null, kind + " has no document");
    assertStringIncludes(html, '<link rel="stylesheet" href="' + FILE_PREFIX + "shell.");
    assertStringIncludes(html, ' src="' + FILE_PREFIX + kind + ".");
    assert(
      /\/__loom\/(shell|session|home|settings|katex)\.[0-9a-f]{16}\.(js|css)/.test(html),
      kind + " at " + rest + ": a file URL is not under the edge's own namespace",
    );
    // NO HOLE REACHES A PAGE: an unfilled sketch would put a NUL byte (or the word "account" out of context)
    // in front of a person. The EDGE knows neither fact, and saying nothing is honest; inventing one is not.
    // The decision is written out in remote.ts UNKNOWN.
    assert(!html.includes(String.fromCharCode(0)), kind + ": the document carries a sketch hole");
    // AND ITS OWN SCRIPT ELEMENT IS A WHOLE ELEMENT. Every check above greps for a "src", which a tag that
    // never closes still has: what the browser gets then is an element it FETCHES THE SCRIPT FOR AND NEVER
    // RUNS (measured on a real Safari at this rig's own page: 112,253 bytes, 200, text/javascript, in
    // performance, and typeof startRemote "undefined"). So the shape is parsed, not greped.
    const element = new RegExp(
      '<script[^>]* src="[^"]+" onerror="loomScriptFailed[(]this[)]"></script>',
    );
    assert(
      element.test(html),
      kind + " at " + rest + ": the script element is not closed: " +
        (html.match(/<script[^>]*src="[^"]*"[^>]*/) ?? ["(none)"])[0],
    );
  }
});

Deno.test("remote: a file is served by its hash, and an unknown hash is not a file", () => {
  const doc = clientDocument("home") ?? "";
  const js = / src="([^"]+)"/.exec(doc)?.[1] ?? "";
  assert(js.startsWith(FILE_PREFIX), js);
  const answer = clientAnswer(js);
  assert(answer !== null, "the document's own script is not a file the edge has: " + js);
  assertEquals(answer.headers.get("content-type"), "text/javascript; charset=utf-8");
  assertEquals(
    answer.headers.get("cache-control"),
    "public, max-age=31536000, immutable",
    "the hash is in the URL, so the bytes may never change under it",
  );
  assertEquals(
    clientAnswer(FILE_PREFIX + "home.0000000000000000.js"),
    null,
    "a hash this build does not have must not be answered as some other file",
  );
  // A DOCUMENT IS THE OTHER HALF OF THE SAME RULE: it names the CURRENT hashes, so it is never immutable.
  assertEquals(clientAnswer("/")?.headers.get("cache-control"), "no-cache");
});

Deno.test("remote: the answer for a path that is NOT the edge's is null, and the relay decides", () => {
  // ONE PLACE DECIDES, and this is it: /a/s1/rename and /sessions are loomd's, and null here is what sends
  // them on to the relay's own rules -- where a service worker has already carried them instead.
  assertEquals(clientAnswer("/sessions"), null);
  assertEquals(clientAnswer("/a/s1/rename"), null);
  assertEquals(
    clientAnswer("/a/s1/app/viewer/"),
    null,
    "an app frame is loomd's page, out of the app's own files",
  );
  assertEquals(clientAnswer(FILE_PREFIX), null, "a prefix alone is not a file");
  assertEquals(clientAnswer("/d/" + ID + "/panel"), null, "the tunnel is not the edge's answer");
});

Deno.test("client: the page reads its own address, which is loomd's own shape at the root", () => {
  // THE CLIENT'S HALF, RUN AS THE BYTES THE PAGE GETS (tests/page_script.ts bundles them; the fixture drives
  // them with a fake DOM). What is asserted is what the page DECIDED about its own address -- and since the
  // client's documents ARE loomd's paths, this is the same program answering the same way on either host,
  // which is the whole point of giving the client a host of its own.
  const session = runPage({ path: "/a/s1" });
  assertEquals(session.page.here, "s1", 'the picker is drawn when HERE is "new"');
  assertEquals(session.page.onSettings(), false);
  assertEquals(session.page.base, "/a/s1");
  assertEquals(session.page.appUrl("viewer"), "/a/s1/app/viewer/");
  const settings = runPage({ path: "/settings/models" });
  assertEquals(settings.page.onSettings(), true, "a settings page must know it is one");
  assertEquals(runPage({ path: "/" }).page.here, "new", "the picker is the page with no session");
  assertEquals(runPage({ path: "/settings" }).page.onSettings(), true);
  assertEquals(
    clientFileUrl("shell", { hash: "h", text: "" }, "css"),
    FILE_PREFIX + "shell.h.css",
  );
});
