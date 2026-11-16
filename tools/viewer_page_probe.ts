#!/usr/bin/env -S deno run -A
/**
 * DOES A COMPILED ARTIFACT CARRY THE FILE VIEWER PAGE? - the check behind `--include loom/library`.
 *
 * WHY IT EXISTS. loom reads its system library, and the file viewer reads its page, off DISK at runtime,
 * resolved from the URL of the module itself (`BUILTIN_DIR` in loom/library.ts; `PAGE_DIR` in
 * viewer_mcp.ts). Inside a compiled binary that URL resolves into the EMBEDDED filesystem, which contains
 * only what `--include` put there. So the release flags are not a preference: without the include, a
 * released binary runs with an EMPTY library and an app whose page does not exist, and nothing about
 * `--version` exiting 0 would say so. Measured both ways here, on 2026-09-30:
 *
 *   without --include   NotFound: path not found (entry missing): <embedded root>/loom/library/
 *                       file-viewer/assets/  - exit 1, before it can even log why
 *   with --include      registers 5 page files (index.html, app.js, code.js, codemirror.js and the
 *                       CodeMirror LICENSE) whose sha256 match the checkout byte for byte
 *
 * HOW IT CHECKS IT. It compiles the viewer twice, then plays the LOOMBOT SIDE of the app protocol for each
 * binary: `POST /app/register` (channel.ts) collects the page the server hands over, and the page is then
 * FETCHED OVER HTTP from the URL that registration named - so what is verified is the bytes a browser
 * would get, not a length printed by the thing under test. Every page file is hashed against its copy in
 * the checkout, and the artifact WITHOUT the include must fail, or the check proves nothing.
 *
 * RUN IT after any change to the library include, to the page directory, or to deno:
 *
 *     deno run -A tools/viewer_page_probe.ts
 */
import { fromFileUrl, join } from "@std/path";

const ROOT = fromFileUrl(new URL("../", import.meta.url)).replace(/\/$/, "");
const VIEWER = join(ROOT, "loom/library/file-viewer/viewer_mcp.ts");
const PAGE_DIR = join(ROOT, "loom/library/file-viewer/assets");
const INCLUDE = "loom/library/file-viewer/assets";
const PAGE_FILES = ["index.html", "app.js", "code.js", "codemirror.js"];

type Asset = string | { base64: string };
type Attempt = {
  registered: string[];
  fetched: { name: string; status: number; bytes: number; same: boolean }[];
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function bytesOf(asset: Asset): Uint8Array<ArrayBuffer> {
  return typeof asset === "string"
    ? new TextEncoder().encode(asset)
    : Uint8Array.from(atob(asset.base64), (c) => c.charCodeAt(0));
}

/** One compile. Loud on failure: deno is the one that knows why. */
async function compileViewer(out: string, include: boolean): Promise<string> {
  const path = join(out, include ? "viewer-page-included" : "viewer-page-missing");
  const args = ["compile", "-A"];
  if (include) args.push("--include", INCLUDE);
  args.push("-c", "deno.json", "-o", path, VIEWER);
  const r = await new Deno.Command(Deno.execPath(), {
    args,
    cwd: ROOT,
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (!r.success) {
    console.error("compile failed:\n" + new TextDecoder().decode(r.stderr).slice(-3000));
    Deno.exit(1);
  }
  console.log(
    "  compiled " + path + "  (" + ((await Deno.stat(path)).size / 1048576).toFixed(1) + " MiB)",
  );
  return path;
}

/**
 * Run one binary against a sink that plays loombot: it takes the registration, then SERVES what was
 * registered so the page can be fetched the way a browser fetches it.
 */
async function attempt(bin: string, out: string): Promise<Attempt> {
  const probe = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (probe.addr as Deno.NetAddr).port;
  probe.close();
  const base = "http://127.0.0.1:" + port;
  let manifest: Record<string, Asset> | null = null;
  const log = join(out, "probe-" + port + ".log");

  const server = Deno.serve({ hostname: "127.0.0.1", port, onListen: () => {} }, async (req) => {
    const url = new URL(req.url);
    if (url.pathname === "/app/register") {
      const body = await req.json() as { files: Record<string, Asset> };
      manifest = body.files;
      return Response.json({
        ok: true,
        id: "viewer",
        version: 1,
        url: base + "/session/viewer/",
        socket: "ws://127.0.0.1:" + port + "/session/viewer/socket",
        player: "probe-player",
      });
    }
    if (url.pathname === "/session/viewer/socket") {
      // The player socket, accepted and ignored: the point is that the server stays up while the page is
      // fetched, not that any frame is relayed.
      const up = Deno.upgradeWebSocket(req);
      up.socket.onmessage = () => {};
      return up.response;
    }
    if (url.pathname.startsWith("/session/viewer/")) {
      const name = url.pathname.slice("/session/viewer/".length) || "index.html";
      if (!manifest || !(name in manifest)) {
        return new Response("no such page file", { status: 404 });
      }
      const type = name.endsWith(".html")
        ? "text/html"
        : name.endsWith(".js")
        ? "text/javascript"
        : "application/octet-stream";
      return new Response(bytesOf(manifest[name]), { headers: { "content-type": type } });
    }
    return new Response("not found", { status: 404 });
  });

  const child = new Deno.Command(bin, {
    args: ["--root", ROOT, "--log", log, "--no-save-notice"],
    cwd: ROOT,
    env: { LOOM_BRIDGE_URL: base, LOOM_BRIDGE_TOKEN: "probe-token" },
    stdout: "piped",
    stderr: "piped",
  }).spawn();

  // Registered, or the 25s is up. A binary that cannot read its page dies at import, before it can log.
  const deadline = Date.now() + 25_000;
  while (manifest === null && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
  }

  const names = manifest === null ? [] : Object.keys(manifest as Record<string, Asset>).sort();
  const fetched: Attempt["fetched"] = [];
  for (const name of names.length ? PAGE_FILES : []) {
    const res = await fetch(base + "/session/viewer/" + name);
    const got = new Uint8Array(await res.arrayBuffer());
    const disk = await Deno.readFile(join(PAGE_DIR, name)).catch(() => new Uint8Array());
    fetched.push({
      name,
      status: res.status,
      bytes: got.length,
      same: got.length > 0 && await sha256Hex(got) === await sha256Hex(disk),
    });
  }

  try {
    child.kill("SIGTERM");
  } catch { /* already gone, which is what the missing include does */ }
  await child.status.catch(() => {});
  await server.shutdown();
  return { registered: names, fetched };
}

if (import.meta.main) {
  const out = await Deno.makeTempDir({ prefix: "viewer-page-probe-" });
  try {
    console.log("compiling the viewer twice (with and without " + INCLUDE + ") into " + out);
    const missing = await compileViewer(out, false);
    const included = await compileViewer(out, true);

    console.log("\nwithout the include:");
    const a = await attempt(missing, out);
    console.log("  registered " + a.registered.length + " page file(s) - expected 0");

    console.log("\nwith the include:");
    const b = await attempt(included, out);
    for (const f of b.fetched) {
      console.log(
        "  GET /session/viewer/" + f.name.padEnd(24) + f.status + "  " +
          String(f.bytes).padStart(8) +
          " bytes  " + (f.same ? "identical to the checkout" : "DIFFERENT FROM THE CHECKOUT"),
      );
    }

    const ok = a.registered.length === 0 && b.fetched.length === PAGE_FILES.length &&
      b.fetched.every((f) => f.status === 200 && f.same);
    console.log(
      "\n" +
        (ok
          ? "OK: the include is what carries the page, and the page that comes back is the page on disk."
          : "FAILED: the include no longer decides whether the page travels - see the output above."),
    );
    Deno.exit(ok ? 0 : 1);
  } finally {
    await Deno.remove(out, { recursive: true }).catch(() => {});
  }
}
