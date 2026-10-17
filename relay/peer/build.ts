// HOW THE PHONE'S SCRIPT GETS FROM TYPESCRIPT TO A BROWSER, and why it is a step and not an import.
//
//     deno run -A relay/peer/build.ts
//
// The client's modules are the SHARED ones - `relay/protocol.ts` owns the frame format, the streams, the
// nonce discipline and the backoff, and the phone must run THAT code rather than a copy of it, because the
// two ends disagreeing is the failure this whole subsystem cannot afford. A browser cannot parse a type
// annotation and cannot resolve a bare specifier, so the graph is FLATTENED here, once, into one file.
//
// DENO'S OWN BUNDLER: `deno bundle` resolves the project's import map (so `@noble/ciphers` comes from the same
// `deno.lock` as everything else) and it is already the toolchain, so there is no second build dependency
// for one artifact.
//
// THE OUTPUT IS COMMITTED, AND THAT IS CHECKED RATHER THAN TRUSTED. `peer/page.js` is read at import time by
// `relay/peer_page.ts`, so the page is one file with nothing to fetch. The cost of a committed artifact is
// that it can go stale, so `tests/relay_peer_page_test.ts` re-runs this bundler and byte-compares the result:
// a module edited without rebuilding is a FAILING TEST, not a page that quietly keeps the old client.
import { dirname, fromFileUrl, join } from "@std/path";
import { clientPage } from "./client_shell.ts";

/** The file the bundle is written to, relative to the repo root - and the name `peer_page.ts` reads it by. */
export const BUNDLE_PATH = "relay/peer/page.js";

/**
 * THE MARKER EVERY BUNDLE CARRIES, and the page refuses a file without it: an empty file, a truncated write
 * and a file a person edited are all "not a bundle this build made", and all three must be loud.
 */
export const BUNDLE_MARKER = "loom-relay-page-bundle";

// THIS FILE LIVES IN peer/, so both of these are beside it.
const HERE = dirname(fromFileUrl(import.meta.url));
const ENTRY = join(HERE, "main.ts");
const OUT = join(HERE, "page.js");

/**
 * THE SERVICE WORKER IS A SECOND BUNDLE, and the file it is written to is where the edge READS it from:
 * the browser fetches it by URL and nothing reads the file at import time (`remote.ts` `SW_ASSET` fetches
 * it through `env.ASSETS`), so the URL is the client's business and the path is the build's.
 *
 * ONE FILE, TWO STRINGS, AND THAT IS THE WHOLE OF IT. The URL (`/__loom/sw.js`, `remote.ts` `SW_PATH`) is
 * the client's own namespace -- every other path on this origin is loomd's and goes down the tunnel -- and
 * its scope is widened to `/` by the `Service-Worker-Allowed` header the edge sets on the response. The
 * FILE is here, beside the other relay assets, and there is exactly ONE of it: the byte-identical
 * `assets/__loom/sw.js` copy this build used to write was retired in Phase 4 -- nothing read it, because
 * the edge has answered `SW_PATH` out of this file since the page swap -- and
 * `tests/relay_subresources_test.ts` is what keeps it from coming back.
 */
export const WORKER_ENTRY = join(HERE, "sw.ts");
export const WORKER_OUT = join(HERE, "..", "worker", "assets", "d", "sw.js");

/**
 * THE TUNNEL'S CRYPTO, FLATTENED FOR THE CLIENT'S OWN BROWSER BUILD.
 *
 * `peer_crypto.ts` imports three BARE specifiers, and the two builds that reach it resolve them in
 * different worlds: `deno bundle` reads the project's import map (so the phone's page gets `@noble` from
 * the same `deno.lock` as everything else), while the CLIENT is bundled by esbuild, which resolves relative
 * paths and nothing else. `noble.ts` names the three specifiers once, this flattens it with no import left,
 * and `tools/page_build.ts` points the three specifiers at the bytes (`NOBLE_ALIAS`) -- so both clients run
 * the SAME implementation from the same lock file rather than two of the same cipher.
 */
export const NOBLE_ENTRY = join(HERE, "noble.ts");
export const NOBLE_OUT = join(HERE, "noble.js");

/**
 * THE CLIENT'S PAGE IS THE FAMILY'S THIRD DOCUMENT, and it is built the way the phone's is: a bundle the
 * browser could not have made for itself, INLINED into one document with nothing to fetch.
 *
 * WHY IT IS A BUNDLE AT ALL, when the phone's reason was TypeScript. The client's page is the DOM half of
 * `relay/peer/client_page.ts` and it imports the real thing: `LoomClient` (the transport - the dial, the
 * lease on the handshake, the pin, the streams), `peer_ws.ts` (the browser's WebSocket over a tunnel
 * stream) and the lease's own two strings. A browser can parse none of that and cannot resolve a bare
 * specifier, and a COPY of any part of it is exactly the drift this swap exists to delete.
 *
 * THE OUTPUT IS THE DOCUMENT AND NOT THE BUNDLE. `relay/worker/assets/client/index.html` is the file the
 * WORKER serves at `/client/`, by reading it out of its own asset directory through `env.ASSETS`
 * (`relay/worker/index.ts` `clientPage`, `remote.ts` `CLIENT_PAGE_ASSET`), so there is no `client.js`
 * beside it and nothing else to keep in step: a bundle file that nothing reads is a second artifact that
 * can go stale while every test stays green.
 *
 * AND THE FILE'S OWN PATH IS NOT ITS URL, which is what the sentence above used to claim with 'the asset
 * layer serves at the relay's root'. `wrangler.toml` sets `run_worker_first = true`, so the Worker answers
 * EVERY path and the asset layer is reached only through `env.ASSETS`: without a route the built document
 * is the relay's own 404 at every address (MEASURED in a real browser, `relay/worker/new_page_check.ts`).
 * The route is `/client/`, the DIRECTORY an asset layer canonicalises an index file to - so
 * `/client/index.html` is a 307 there, and the URL the old comment named was not the one a browser gets
 * either.
 */
export const CLIENT_ENTRY = join(HERE, "client_page.ts");
export const CLIENT_PAGE_OUT = join(HERE, "..", "worker", "assets", "client", "index.html");

/** The bundling itself, as a value so the build script AND its freshness test do exactly the same thing. */
export function bundleArgs(output: string, entry: string): string[] {
  return [
    "bundle",
    "--platform",
    "browser",
    "--format",
    "iife",
    "--no-check",
    "--output",
    output,
    entry,
  ];
}

/** What the sources say before the build id is known: `build_id.ts` holds exactly this string. */
const PLACEHOLDER = "__LOOM_WORKER_BUILD__";

/**
 * ONE `deno bundle`, from the argument list a caller can name rather than from a hard-coded one -- the
 * freshness tests re-run these against the committed files and have to run EXACTLY what the build ran.
 *
 * The child gets the REAL environment: a DENO_DIR or HOME dropped here sends it looking for a cache it
 * cannot find, which is what the first version of this script did. NO_COLOR keeps its progress line plain.
 */
export async function denoBundle(args: string[], output: string): Promise<string> {
  const command = new Deno.Command(Deno.execPath(), {
    args,
    stdout: "piped",
    stderr: "piped",
    env: { ...Deno.env.toObject(), NO_COLOR: "1" },
  });
  const done = await command.output();
  if (!done.success) {
    throw new Error("deno bundle failed: " + new TextDecoder().decode(done.stderr));
  }
  return await Deno.readTextFile(output);
}

async function bundle(output: string, entry: string): Promise<string> {
  return await denoBundle(bundleArgs(output, entry), output);
}

/** The same bundling with `--format esm`: the three names have to SURVIVE for esbuild to import them. */
export async function renderNoble(scratch: string): Promise<string> {
  const out = join(scratch, "noble.js");
  return await denoBundle([
    "bundle",
    "--platform",
    "browser",
    "--format",
    "esm",
    "--no-check",
    "--output",
    out,
    NOBLE_ENTRY,
  ], out);
}

export interface Build {
  /** The shell, ready to be read by `peer_page.ts`. */
  readonly page: string;
  /** The service worker, ready to be served as `/__loom/sw.js`. */
  readonly worker: string;
  /** THE CLIENT'S PAGE, markup, style and bundle as one document, ready to be served at `/client/`. */
  readonly client: string;
  /** What all three carry, and what the shell compares against the worker's answer. */
  readonly id: string;
}

/**
 * BUILD THE WHOLE FAMILY TOGETHER and return the bytes each artifact would ship - marker lines and all.
 *
 * THREE BUNDLES AND THE DOCUMENT ONE OF THEM LIVES IN, and the client's page is the third bundle:
 *
 *   `relay/peer/page.js`            the phone's client (`main.ts`)  -> read by `peer_page.ts`
 *   `relay/worker/assets/d/sw.js`   the service worker (`sw.ts`)    -> fetched as `/__loom/sw.js`
 *   `relay/peer/client_page.ts`     the client's page               -> INLINED into the document below
 *   `relay/worker/assets/client/index.html`  the client's document  -> served at /client/ by the Worker
 *
 * `scratch` is where the bundler writes, so the freshness test can build into a temporary directory and
 * COMPARE rather than build into the tree: a test that rewrites the file it is checking cannot fail, and would
 * leave the working copy dirty on every run.
 *
 * THE ID IS A HASH OF ALL THREE BUNDLES AS THEY ARE BEFORE IT EXISTS, and the two readers of it are named in
 * the same breath: the browser sees it in the phone's shell and in the worker, which compare each other
 * (a worker of another build answers every request 503), and `tests/relay_subresources_test.ts` requires
 * EVERY artifact - the client's page included - to carry the one id. Editing any source therefore moves the
 * id, and an artifact left behind carries the old one, which is a red test rather than a stale page.
 */
export async function renderBuild(scratch: string): Promise<Build> {
  const worker = await bundle(join(scratch, "sw.js"), WORKER_ENTRY);
  const page = await bundle(join(scratch, "page.js"), ENTRY);
  const client = await bundle(join(scratch, "client.js"), CLIENT_ENTRY);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(worker + "\n" + page + "\n" + client),
  );
  const id = [...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const stamp = (code: string): string => banner(id) + code.replaceAll(PLACEHOLDER, id);
  return {
    page: stamp(page),
    worker: stamp(worker),
    // THE DOCUMENT IS MADE FROM THE STAMPED BUNDLE, so the id is in the bytes it inlines: a page whose
    // script and whose document disagreed about the build would be a page nobody could date.
    client: clientPage(stamp(client), shellBanner(id)),
    id,
  };
}

/** The first line of the file: the marker the page checks, the build id, and the command that made it. */
export function banner(id: string): string {
  return "/* " + BUNDLE_MARKER + " build=" + id +
    " - built by `deno run -A relay/peer/build.ts`; do not edit by hand */\n";
}

/**
 * The same three facts for a document, which has no place for a JS comment: AFTER the doctype, because a
 * comment before it is a document a browser may parse in quirks mode (`withFrameShim` places the worker's
 * shim by the same rule and `tests/relay_subresources_test.ts` pins it).
 */
export function shellBanner(id: string): string {
  return "<!-- " + BUNDLE_MARKER + " build=" + id +
    " - built by `deno run -A relay/peer/build.ts`; do not edit by hand -->";
}

if (import.meta.main) {
  const scratch = await Deno.makeTempDir({ prefix: "loom-relay-build-" });
  try {
    const built = await renderBuild(scratch);
    const noble = await renderNoble(scratch);
    await Deno.writeTextFile(OUT, built.page);
    await Deno.writeTextFile(WORKER_OUT, built.worker);
    await Deno.writeTextFile(NOBLE_OUT, noble);
    await Deno.writeTextFile(CLIENT_PAGE_OUT, built.client);
    console.log("relay/peer/page.js: " + built.page.length + " bytes, build " + built.id);
    console.log(
      "relay/worker/assets/d/sw.js: " + built.worker.length + " bytes, build " + built.id +
        " (the ONE worker file: served at /__loom/sw.js)",
    );
    console.log(
      "relay/worker/assets/client/index.html: " + built.client.length + " bytes, build " +
        built.id +
        " (the client's page: markup, style and its bundle as one document)",
    );
    console.log("relay/peer/noble.js: " + noble.length + " bytes (the client build's crypto)");
  } finally {
    await Deno.remove(scratch, { recursive: true });
  }
}
