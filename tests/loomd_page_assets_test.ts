// The pages' script and style as served files: built at build time, committed, and linked from the document. `loomd/page_assets.ts` is the runtime half, `tools/page_build.ts` the build.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { ARTIFACT_PATH, renderAssets, renderJson, splitDocument } from "../tools/page_build.ts";
import { ASSET_PREFIX, assetResponse, type PageAssets, servedPage } from "../loomd/page_assets.ts";
import { PAGE } from "../loomd/web_page_html.ts";
import { homePage } from "../loomd/home_page.ts";
import { settingsPage } from "../loomd/settings_page.ts";
import { Registry } from "../loomd/registry.ts";
import { serveRegistry } from "../loomd/serve.ts";
import { AUTH, sessionCookie } from "./authed.ts";
import { servedScript } from "./page_script.ts";

const committed = JSON.parse(await Deno.readTextFile(ARTIFACT_PATH)) as PageAssets;
const PAGES = [["session", PAGE], ["home", homePage("/w")], ["settings", settingsPage()]] as const;

Deno.test("page assets: the committed artifact is the bytes the sources make, or this test fails", async () => {
  const rebuilt = renderJson(await renderAssets());
  assertEquals(
    rebuilt === await Deno.readTextFile(ARTIFACT_PATH),
    true,
    "loomd/page_assets.json is stale: run `deno run -A tools/page_build.ts`",
  );
});

Deno.test("page assets: every file's URL carries the hash of its own bytes", async () => {
  const all = [
    committed.css,
    ...Object.values(committed.scripts).flatMap((v) => [v.dev, v.release]),
  ];
  for (const a of all) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(a.text));
    const hex = Array.from(
      new Uint8Array(digest).slice(0, 8),
      (b) => b.toString(16).padStart(2, "0"),
    )
      .join("");
    assertEquals(a.hash, hex);
    assert(!/<\/script|<\/style|<!--/i.test(a.text), "a file could end or reopen its element");
  }
  const res = assetResponse(
    ASSET_PREFIX + "settings." + committed.scripts.settings.release.hash + ".js",
  );
  assertEquals(res?.status, 200);
  assertEquals(res?.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assertStringIncludes(res?.headers.get("content-type") ?? "", "text/javascript");
  await res?.body?.cancel();
  assertEquals(assetResponse(ASSET_PREFIX + "settings.0000000000000000.js"), null);
  assertEquals(
    assetResponse(ASSET_PREFIX + "shell." + committed.scripts.home.dev.hash + ".css"),
    null,
  );
});

Deno.test("page assets: the build keeps what the page calls by name, drops the boot lines and the prose", () => {
  const session = committed.scripts.session.release.text;
  for (const name of ["function drawPanel", "function refreshPanel", "function panelFirstPaint"]) {
    assertStringIncludes(session, name);
  }
  for (const { dev, release } of Object.values(committed.scripts)) {
    for (const a of [dev, release]) {
      assert(
        !/PANEL_BOOT\s*=|PROVIDER_BOOT\s*=/.test(a.text),
        "a file must not set what the page writes",
      );
      assert(!a.text.includes("loomd-dev-only"), "the region markers are comments, and gone");
      assert(!a.text.includes("THE PANEL'S"), "no prose");
    }
    assertStringIncludes(dev.text, "Terminate loomd", "the dev file carries the close control");
    assert(!release.text.includes("Terminate loomd"), "the release file does not");
  }
  assert(committed.css.text.length < 30_000, "the sheet is minified");
});

Deno.test("page assets: a direct request links the files and the document stays small and uncached-as-immutable", () => {
  for (const [kind] of PAGES) {
    const html = servedPage({
      kind,
      workdir: kind === "home" ? "/w" : undefined,
      rows: [],
      provider: null,
      closeable: false,
    });
    const file = committed.scripts[kind].release;
    assertStringIncludes(html, 'href="' + ASSET_PREFIX + "shell." + committed.css.hash + '.css"');
    assertStringIncludes(html, 'src="' + ASSET_PREFIX + kind + "." + file.hash + '.js"');
    assert(html.length < 20_000, kind + " document is " + html.length + " bytes");
    assert(!html.includes("<style"), "no inline sheet");
    assert(!html.includes("<!--"), "no comments");
    assertStringIncludes(html, "var PANEL_BOOT = []");
    assertStringIncludes(html, "loomScriptFailed", "a script that did not load says so");
    // The script element keeps the type its source had: the session page is a module, the others are not.
    assertEquals(/<script type="module" src=/.test(html), kind === "session");
  }
});

Deno.test("page assets: the rows are written in escaped", () => {
  const rows = [{ title: "a</script><!--\u2028x" }];
  const html = servedPage({
    kind: "session",
    rows,
    provider: { a: "</script>" },
    closeable: true,
  });
  const line = html.split("\n").find((l) => l.startsWith("var PANEL_BOOT = "))!;
  assert(!line.includes("</script") && !line.includes("<!--") && !line.includes("\u2028"));
  assertEquals(new Function(line + "; return PANEL_BOOT;")()[0].title, "a</script><!--\u2028x");
});

Deno.test("page assets: a document is cut at exactly one style and one script", () => {
  assertEquals(splitDocument("<html><style>a</style><script>b</script></html>").script, "b");
  for (const bad of ["<style>a</style>", "<style>a</style><script>b</script><script>c</script>"]) {
    let threw = false;
    try {
      splitDocument(bad);
    } catch {
      threw = true;
    }
    assert(threw, bad);
  }
});

Deno.test("page assets: served over HTTP - the files are immutable, the document is not, and a request that crossed the relay gets the same document", async () => {
  const root = await Deno.makeTempDir({ prefix: "page_assets_" });
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const reg = new Registry({
    home,
    indexFile: join(home, ".loom", "loomd", "sessions.json"),
    workdir: home,
    sessionOptions: () => ({
      maxContext: 100000,
      workdir: home,
      provider: "scripted:none",
      task: "",
      mode: "interactive",
    }),
  });
  const server = serveRegistry(reg, 0, { ...AUTH, scope: home, hostname: "127.0.0.1", home });
  const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  const cookie = await sessionCookie(home);
  const get = async (path: string, headers: Record<string, string> = {}) =>
    await fetch(base + path, { headers: { cookie, ...headers } });
  try {
    for (const path of ["/", "/settings", "/a/anything"]) {
      const doc = await get(path);
      assertEquals(doc.headers.get("cache-control"), "no-cache");
      const html = await doc.text();
      const files = [...html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
      assertEquals(files.length, 2, path + " names a sheet and a script");
      for (const f of files) {
        const res = await get(f);
        assertEquals(res.status, 200, f);
        assertEquals(res.headers.get("cache-control"), "public, max-age=31536000, immutable");
        await res.body?.cancel();
      }
      const script = await servedScript(html, async (p) => await (await get(p)).text());
      assertStringIncludes(script, "function drawPanel");

      // THE RELAY DOES NOT CHANGE THE DOCUMENT: the phone's service worker carries the files, so the page
      // that crossed the relay names the same two files as the one that did not.
      assertEquals(await (await get(path, { "x-loom-via": "relay" })).text(), html);
    }
    const missing = await get(ASSET_PREFIX + "home.0000000000000000.js");
    assertEquals(missing.status, 404);
    await missing.body?.cancel();
    const anon = await fetch(base + files0(committed));
    assertEquals(anon.status, 401, "the files are behind the same door as the pages");
    await anon.body?.cancel();
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

function files0(a: PageAssets): string {
  return ASSET_PREFIX + "home." + a.scripts.home.release.hash + ".js";
}

Deno.test("page assets: the daemon's markup has every element the authored page has, and the home page's directory", () => {
  const ids = (html: string) => [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]).sort();
  for (const [kind, doc] of PAGES) {
    const served = servedPage({
      kind,
      workdir: kind === "home" ? "/w" : undefined,
      rows: [],
      provider: null,
      closeable: false,
    });
    const authored = splitDocument(doc);
    assertEquals(ids(served), ids(authored.head + authored.between + authored.tail));
    assertEquals(served.includes("/w</code>"), kind === "home");
    assert(!served.includes("\u0000"), "the slot is filled");
  }
});
