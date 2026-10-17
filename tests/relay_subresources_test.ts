/**
 * THE PARTS OF THE SERVICE-WORKER DESIGN THAT NEED NO BROWSER (docs/relay-subresources.md): which requests the
 * worker answers, what it puts at the top of a frame's document, that the shipped worker, the phone's shell AND
 * the client's own page are the bytes their sources make and carry the family's one build id, that a browser
 * without service workers is told so, and that the device hands a redirect to the phone instead of following it. What only a browser can say - that Safari really sends every one of these
 * requests to the worker - is in the document's measurements and was taken in Safari.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { FRAME_SHIM, goesToTunnel, isRelayPath, withFrameShim } from "../relay/peer/sw.ts";
import { WORKER_BUILD } from "../relay/peer/build_id.ts";
import { type Build, CLIENT_PAGE_OUT, renderBuild, WORKER_OUT } from "../relay/peer/build.ts";
import { clientAnswer, isClientFile, SW_ASSET, SW_PATH } from "../relay/worker/remote.ts";
import { PAGE_BUNDLE } from "../relay/peer_page.ts";
import { phonePage } from "../relay/peer_page.ts";
import { loopbackDoor } from "../relay/door.ts";
Deno.test("worker: the frame shim is INLINE in the SERVED bytes, and the URL it used to name has no answer", async () => {
  // THE TWO HALVES OF THE MEASUREMENT THAT DECIDED THIS (Phase 5, 2026-10-17), and either one alone reads as
  // done. IT USED TO BE `<script src="/__loom/frame.js">`, written by `sw.ts` into every frame's document,
  // and that URL was answered by NOBODY: the edge's file map holds the ARTIFACT's hashed names (`remote.ts`
  // `FILES`), so `isClientFile` said yes while `clientAnswer` returned null; `isRelayPath` keeps `/__loom/`
  // off the tunnel, and `routeOf` finds no device in that path - so the edge answers 404 NOT_A_DEVICE_URL and
  // the frame's document carried a script that never ran.
  //
  // (1) WHAT A BROWSER IS HANDED: every file in the worker's own asset directory (the served worker, and the
  // client's page) carries the INLINE shim and no `src=` URL. Prose may keep the history - `sw.ts` and
  // `relay_edge_document_test.ts` both say what it was - but no served byte may name it.
  const assets = new URL("../relay/worker/assets/", import.meta.url);
  const seen: string[] = [];
  const walk = async (dir: URL, prefix: string): Promise<void> => {
    for await (const entry of Deno.readDir(dir)) {
      const url = new URL(entry.name + (entry.isDirectory ? "/" : ""), dir);
      if (entry.isDirectory) {
        await walk(url, prefix + entry.name + "/");
        continue;
      }
      const text = await Deno.readTextFile(url);
      seen.push(prefix + entry.name);
      assert(
        !text.includes('src="/__loom/frame.js"'),
        prefix + entry.name + " still points at the dead shim URL",
      );
    }
  };
  await walk(assets, "");
  assert(
    seen.includes("d/sw.js"),
    "the served worker is not where this test looks: " + seen.join(", "),
  );
  assert(
    seen.includes("client/index.html"),
    "the client's page is not where this test looks: " + seen.join(", "),
  );
  assertEquals(
    await Deno.readTextFile(WORKER_OUT).then((t) =>
      t.includes("<script>") && !t.includes('src="/__loom/')
    ),
    true,
    "the served worker no longer splices an inline shim",
  );
  // (2) AND THE EDGE COULD NOT HAVE ANSWERED IT ANYWAY - the trap, kept as an assertion so nobody re-derives
  // it from the fact that a file of that name once existed on disk.
  assertEquals(clientAnswer("/__loom/frame.js"), null, "the edge has an answer for the dead URL");
  assertEquals(isClientFile("/__loom/frame.js"), true, "and it IS in the client's namespace");
  // (3) THE FILE THAT WAS THE SECOND COPY OF THESE BYTES IS GONE, and the reason it was a second copy is
  // the whole argument: only `sw.ts` ever named it.
  let gone = false;
  try {
    await Deno.stat(new URL("../relay/worker/assets/__loom/frame.js", import.meta.url));
  } catch {
    gone = true;
  }
  assert(
    gone,
    "relay/worker/assets/__loom/frame.js is back: the shim is INLINE in relay/peer/sw.ts",
  );
});

const own = "https://relay.example";

Deno.test("worker: the relay's own names stay the relay's, and everything else is loomd's", () => {
  // NO `/__loom/frame.js` IN THIS LIST ANY MORE, and its absence is the point: the shim is INLINE now
  // (`sw.ts` `FRAME_SHIM`), so that URL is a name nothing in the tree writes. What the list is here for is
  // the PREFIX - `/__loom/` is the relay's own namespace - so the third entry carries that fact.
  for (const path of ["/", "/index.html", "/__loom/sw.js", "/__loom/anything.js", "/d/abc/panel"]) {
    assertEquals(isRelayPath(path), true, path);
  }
  for (
    const path of ["/theme.css", "/a/s1/app/viewer/app.js", "/pairing", "/favicon.ico", "/sw.js"]
  ) {
    assertEquals(isRelayPath(path), false, path);
  }
});

Deno.test("worker: a top-level navigation is the shell's, a frame's navigation and every subresource go down the tunnel", () => {
  const ask = (path: string, mode: string, destination: string, origin = own) =>
    goesToTunnel({ url: origin + path, mode, destination }, own);
  assertEquals(ask("/a/s1", "navigate", "document"), false, "a refresh must reach the shell");
  assertEquals(ask("/a/s1/app/viewer/", "navigate", "iframe"), true, "the panel's frame");
  assertEquals(ask("/a/s1/app/viewer/app.js", "cors", "script"), true, "a module");
  assertEquals(ask("/theme.css", "no-cors", "style"), true, "a stylesheet");
  assertEquals(ask("/a/s1/ws", "cors", ""), true, "a fetch");
  assertEquals(ask("/__loom/sw.js", "same-origin", "serviceworker"), false, "the worker itself");
  assertEquals(ask("/x.js", "no-cors", "script", "https://other.example"), false, "another origin");
  // "/" is BOTH: the shell is a top-level document at "/" and loomd's home page is addressed "/" inside the
  // frame, so the destination - not the path - is what decides. Without this the frame showed the shell itself.
  assertEquals(ask("/", "navigate", "document"), false, "the shell is the top-level document at /");
  assertEquals(ask("/", "navigate", "iframe"), true, "loomd's own home page, in the shell's frame");
  assertEquals(ask("/index.html", "navigate", "iframe"), true, "and by its other name");
});

Deno.test("worker: the frame shim is INLINE, and goes after <head>, else after the doctype, never before it", () => {
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  const shim = FRAME_SHIM;
  // THE SHIM IS THE SCRIPT, NOT A TAG THAT POINTS AT ONE (2026-10-17, and the measurement is what decided
  // it): the URL it used to name -- `/__loom/frame.js` -- is answered by NOBODY. The edge's file map holds
  // the artifact's HASHED names (`remote.ts` `FILES`), so `clientAnswer` returns null for it while
  // `isClientFile` says yes; `/__loom/` is kept off the tunnel by `isRelayPath`, and `routeOf` finds no
  // device in the path -- so the edge answers 404 `NOT_A_DEVICE_URL` and the frame's document carried a
  // script that never ran. Two assertions hold the fix: the bytes are inline HERE, and no source in this
  // repo names that URL any more (below).
  assert(
    shim.startsWith("<script>") && shim.endsWith("</script>"),
    "the shim is not an inline script",
  );
  assertStringIncludes(
    shim,
    "loomTunnelWebSocket",
    "the shim does not reach for the tunnel's class",
  );
  assert(!shim.includes("src="), "the shim points at a URL again: " + shim.slice(0, 40));
  const enc = new TextEncoder();
  assertEquals(
    text(withFrameShim(enc.encode("<!doctype html><html><head><title>x</title>"))),
    "<!doctype html><html><head>" + shim + "<title>x</title>",
  );
  assertEquals(
    text(withFrameShim(enc.encode("<!DOCTYPE html><body>hi"))),
    "<!DOCTYPE html>" + shim + "<body>hi",
  );
  assertEquals(text(withFrameShim(enc.encode("plain"))), shim + "plain");
  // A character cut in half by the chunk's edge must come through as the same two bytes.
  const cut = new Uint8Array([...enc.encode("<head>"), 0xe4, 0xb8]);
  assertEquals([...withFrameShim(cut).slice(-2)], [0xe4, 0xb8]);
});

Deno.test("worker: the shipped worker, the phone's page and the client's are the bytes their sources make, and carry ONE build id", async () => {
  // THE FAMILY IS THREE ARTIFACTS AND ONE ID, and the client's page is the third (the page swap, 2026-10-17):
  // a bundle and a document made from it, built by the same command as the other two, carrying the same number.
  // EVERY artifact is compared BYTE FOR BYTE, because a committed artifact can go stale and a build id that
  // moved in two places and not the third is the one failure a reader cannot see.
  const scratch = await Deno.makeTempDir({ prefix: "loom-sw-" });
  let built: Build;
  try {
    built = await renderBuild(scratch);
  } finally {
    await Deno.remove(scratch, { recursive: true });
  }
  const shipped = await Deno.readTextFile(WORKER_OUT);
  assertEquals(
    shipped,
    built.worker,
    "relay/worker/assets/d/sw.js is stale: run deno run -A relay/peer/build.ts",
  );
  assertEquals(
    PAGE_BUNDLE,
    built.page,
    "relay/peer/page.js is stale: run deno run -A relay/peer/build.ts",
  );
  const client = await Deno.readTextFile(CLIENT_PAGE_OUT);
  assertEquals(
    client,
    built.client,
    "relay/worker/assets/client/index.html is stale: run deno run -A relay/peer/build.ts",
  );
  for (
    const [name, text] of [
      ["sw.js", shipped],
      ["page.js", PAGE_BUNDLE],
      ["the client's page", client],
    ]
  ) {
    assertStringIncludes(text, built.id, name + " carries the build id");
    assertEquals(
      text.includes("__LOOM_WORKER_BUILD__"),
      false,
      name + " still holds the placeholder",
    );
  }
  const shell = await Deno.readTextFile(
    new URL("../relay/worker/assets/index.html", import.meta.url),
  );
  assertEquals(
    shell,
    phonePage(),
    "relay/worker/assets/index.html is stale: run deno run -A relay/peer/shell.ts",
  );
});

Deno.test("worker: it says which build it is to anyone who asks", async () => {
  // The worker's own listener is on this process's global scope because that is where importing it put it.
  const channel = new MessageChannel();
  const answer = new Promise<unknown>((resolve) => {
    channel.port1.onmessage = (event: MessageEvent) => resolve(event.data);
  });
  globalThis.dispatchEvent(
    Object.assign(new Event("message"), { data: { t: "build?" }, ports: [channel.port2] }),
  );
  assertEquals(await answer, { t: "build", id: WORKER_BUILD });
  channel.port1.close();
});

Deno.test("worker: the scope header is shipped beside the assets", async () => {
  const headers = await Deno.readTextFile(
    new URL("../relay/worker/assets/_headers", import.meta.url),
  );
  assertStringIncludes(headers, "/__loom/*");
  assertStringIncludes(headers, "Service-Worker-Allowed: /");
});

Deno.test("door: a redirect from loomd reaches the phone as a redirect", async () => {
  let seen: RequestInit | undefined;
  const door = loopbackDoor(1, {
    fetch: (_url: unknown, init?: RequestInit) => {
      seen = init;
      return Promise.resolve(new Response(null, { status: 301, headers: { location: "/app/x/" } }));
    },
  } as never);
  const answer = await door({
    head: { method: "GET", target: "/app/x", headers: {} },
    body: new Uint8Array(0),
    signal: new AbortController().signal,
  } as never);
  assertEquals(seen?.redirect, "manual");
  assertEquals(answer.head.status, 301);
  assertEquals(answer.head.headers["location"], "/app/x/");
});

Deno.test("worker: the edge reads ONE built worker, and holds no second copy of it", async () => {
  // PHASE 4'S RULING, WHERE THE FILES ARE. The worker is NOT retired: the page this edge serves TODAY
  // cannot hold its tunnel without it -- `client/remote.js` tells a browser with no `serviceWorker`
  // `no-worker` and holds nothing, and `tests/relay_remote_assets_test.ts` pins the registration into the
  // artifact's bytes -- so what goes is the SECOND COPY. `SW_PATH` is the URL the client registers and
  // `SW_ASSET` is the file the edge reads; since the page swap the edge has answered the one out of the
  // other, which left a byte-identical file at the URL's own path that nothing read. A build output that
  // nothing reads is the one thing a reader cannot tell from a current one.
  // A TRAILING SLASH ON PURPOSE: without it the last segment is a FILE and every URL below resolves beside
  // the directory rather than in it (measured: SW_ASSET resolved to `relay/worker/d/sw.js`).
  const assets = new URL("../relay/worker/assets/", import.meta.url);
  const served = await Deno.readTextFile(new URL("." + SW_ASSET, assets));
  assertEquals(
    served === await Deno.readTextFile(WORKER_OUT),
    true,
    "the edge reads " + SW_ASSET + " and the build writes " + WORKER_OUT + ": they are one file",
  );
  assert(
    !served.includes(WORKER_BUILD),
    "and it is a BUILT worker, not the source: WORKER_BUILD is the placeholder the stamp replaces",
  );
  assertEquals(
    await statOrNull(new URL("." + SW_PATH, assets)),
    null,
    "there is a file at SW_PATH (" + SW_PATH +
      "): the worker is served from SW_ASSET, and the URL is",
  );
});

/** A file's stat, or null when there is no file: what "no copy here" has to be ASKED, not guessed. */
async function statOrNull(path: URL): Promise<Deno.FileInfo | null> {
  try {
    return await Deno.stat(path);
  } catch {
    return null;
  }
}
