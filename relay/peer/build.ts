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
 * THE SERVICE WORKER IS A SECOND BUNDLE, and it is written where the relay's assets are served from: the
 * browser fetches it by URL and nothing reads it at import time. `/__loom/` is the relay's own namespace
 * (every other path on this origin is loomd's and goes down the tunnel), so the worker lives there and its
 * scope is widened to `/` by the `Service-Worker-Allowed` header in `relay/worker/assets/_headers`.
 */
export const WORKER_ENTRY = join(HERE, "sw.ts");
export const WORKER_OUT = join(HERE, "..", "worker", "assets", "d", "sw.js");

/**
 * THE SUPERSEDED SHELL'S COPY OF THE SAME BUNDLE, refreshed so the tree has no stale artifact in it.
 *
 * NOTHING REACHES IT (`run_worker_first = true` in `wrangler.toml` sends every path to the Worker first,
 * `remote.ts` `SW_ASSET` reads this bundle out of `assets/d/sw.js`), and `wrangler.toml` says why it is
 * still here: removing the old shell's files is a separate step. It is written because a build output that
 * only SOMETIMES gets rebuilt is the one thing a reader cannot tell from a current one.
 */
export const LEGACY_WORKER_OUT = join(HERE, "..", "worker", "assets", "__loom", "sw.js");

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
  /** What both carry, and what the shell compares against the worker's answer. */
  readonly id: string;
}

/**
 * BUILD THE SHELL AND THE WORKER TOGETHER and return the bytes they would ship - marker line and all.
 *
 * `scratch` is where the bundler writes, so the freshness test can build into a temporary directory and
 * COMPARE rather than build into the tree: a test that rewrites the file it is checking cannot fail, and would
 * leave the working copy dirty on every run.
 *
 * THE ID IS A HASH OF BOTH BUNDLES AS THEY ARE BEFORE IT EXISTS, so editing either file - a wire change in the
 * shell with the worker untouched is the case that matters - gives a new id, which makes the browser fetch a
 * new worker, which the shell then insists on. Hashing only the worker would let a shell change that the worker
 * must agree with ship under an id that says nothing happened.
 */
export async function renderBuild(scratch: string): Promise<Build> {
  const worker = await bundle(join(scratch, "sw.js"), WORKER_ENTRY);
  const page = await bundle(join(scratch, "page.js"), ENTRY);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(worker + "\n" + page),
  );
  const id = [...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const stamp = (code: string): string => banner(id) + code.replaceAll(PLACEHOLDER, id);
  return { page: stamp(page), worker: stamp(worker), id };
}

/** The first line of the file: the marker the page checks, the build id, and the command that made it. */
export function banner(id: string): string {
  return "/* " + BUNDLE_MARKER + " build=" + id +
    " - built by `deno run -A relay/peer/build.ts`; do not edit by hand */\n";
}

if (import.meta.main) {
  const scratch = await Deno.makeTempDir({ prefix: "loom-relay-build-" });
  try {
    const built = await renderBuild(scratch);
    const noble = await renderNoble(scratch);
    await Deno.writeTextFile(OUT, built.page);
    await Deno.writeTextFile(WORKER_OUT, built.worker);
    await Deno.writeTextFile(LEGACY_WORKER_OUT, built.worker);
    await Deno.writeTextFile(NOBLE_OUT, noble);
    console.log("relay/peer/page.js: " + built.page.length + " bytes, build " + built.id);
    console.log(
      "relay/worker/assets/d/sw.js: " + built.worker.length + " bytes, build " + built.id +
        " (the script served at /__loom/sw.js; the same bytes in assets/__loom/sw.js)",
    );
    console.log("relay/peer/noble.js: " + noble.length + " bytes (the client build's crypto)");
  } finally {
    await Deno.remove(scratch, { recursive: true });
  }
}
