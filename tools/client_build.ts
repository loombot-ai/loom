// THE EDGE'S BUILD OF THE CLIENT - the second of the two the design asked for.
//
// `docs/client-split.md` §14: the remote client is the LATEST RELEASE, its document and its assets both served
// from the edge, published as one release. This is what makes that possible without a second client: the SAME
// modules `client/panel.js` is made of, bundled with `./platform.js` pointing at the tunnel platform, and with
// the capabilities the remote home has.
//
// WHY THE ALIAS IS THE WHOLE MECHANISM AND NOT A DETAIL. The local build may not carry the relay's transport:
// measured 2026-10-14, `@noble` and the transport came to 62,297 bytes even with the branch cut by a define
// (`client/remote.local.js`'s comment has the numbers). `alias` decides what `./platform.js` MEANS before a
// byte is emitted, so the file that reaches the relay is simply not in the local build's graph at all.
//
// Run it: `deno run -A tools/client_build.ts` - it reports what it built and, with `--write`, writes the
// artifact the worker serves.
import * as esbuild from "esbuild";
import { clientBundle, splitDocument } from "./page_build.ts";
import { denoBundle } from "../relay/peer/build.ts";
import { dirname, fromFileUrl, join } from "@std/path";
import { PAGE } from "../shared/web_page_html.ts";
import { ACCOUNT_SLOT, accountBlock } from "../shared/account_line.ts";
import { homePage } from "../loomd/home_page.ts";
import { settingsPage } from "../loomd/settings_page.ts";

/** The one entry, and it is the LOCAL one: the build, not the page, decides where it runs. */
const ENTRY = "client/panel.js";

/** What the remote home cannot do, as BUILD-TIME constants so esbuild folds the branches out. */
const REMOTE_CAPS: Record<string, string> = {
  // NOTHING TO BIND AND NOTHING TO REVOKE: those are a machine's acts, and this page is not on that machine.
  LOOM_CAPS_ACCOUNT: "false",
  LOOM_CAPS_DEVICES: "false",
  LOOM_CAPS_PAIRING: "false",
  // THE DEV-ONLY CONTROL BELONGS TO A MACHINE WITH DEV ROUTES, and the edge is not one.
  LOOM_DEV_ONLY: "false",
};

/** `./platform.js` means this, in this build. */
/** `./platform.js` means this, in this build. */
const SUBSTITUTE: Record<string, string> = { "./platform.js": "./platform.tunnel.js" };

/**
 * WHERE THE THREE CRYPTO SPECIFIERS COME FROM.
 *
 * NOT `node_modules`: `deno.json` declares them as JSR, and esbuild is a Node tool that reads no import map
 * - measured, `Could not resolve "@noble/ciphers/chacha.js"`. So Deno bundles `relay/peer/noble_entry.ts`
 * into the scratch directory and esbuild is handed that one file for all three names. The bytes are Deno's
 * own resolution of the same lock file the relay uses; there is no second implementation of the cipher.
 */
const NOBLE_ENTRY = join(
  dirname(fromFileUrl(import.meta.url)),
  "..",
  "relay",
  "peer",
  "noble_entry.ts",
);
const NOBLE_SPECIFIERS = [
  "@noble/ciphers/chacha.js",
  "@noble/hashes/hkdf.js",
  "@noble/hashes/sha2.js",
];

export interface RemoteClient {
  readonly scripts: Record<string, string>;
  readonly css: string;
  readonly documents: Record<string, string>;
}

/**
 * BUILD IT. Each page's document keeps its one style and its one script seam (`splitDocument`), exactly as
 * the local build does - the difference between the two builds is the platform, not the shape.
 */
export async function remoteClient(scratch?: string): Promise<RemoteClient> {
  const where = scratch ?? await Deno.makeTempDir({ prefix: "loom-edge-client-" });
  const noble = join(where, "noble.js");
  await denoBundle(["bundle", "--quiet", "--no-check", NOBLE_ENTRY, "-o", noble], noble);
  const nobleAlias: Record<string, string> = {};
  for (const spec of NOBLE_SPECIFIERS) nobleAlias[spec] = noble;
  const script = await clientBundle({
    entry: ENTRY,
    defines: REMOTE_CAPS,
    alias: SUBSTITUTE,
    packages: nobleAlias,
  });
  if (/^[\t ]*(?:import|export)\b/m.test(script)) {
    throw new Error(ENTRY + ": the remote script carries an import or export statement");
  }
  // THE ACCOUNT LINE IS THE ONE HOLE A DOCUMENT HAS, AND THIS BUILD FILLS IT AS THE EDGE (`ACCOUNT_SLOT`,
  // `shared/account_line.ts`). `onRelay: true` is the existing parameter for exactly this: a client that
  // came down the tunnel is not a machine sitting at loomd, so it is never shown Bind or Unbind - the
  // machine unbinds, a client closes the page (`accountBlock` argues it where the bytes are built).
  //
  // THE DESIGN'S 本地裁掉账户 UI, read precisely: the local build gates the DEVICE LIST out with
  // `LOOM_CAPS_DEVICES` (310 lines that are not in this build's bytes at all), and the account LINE is
  // mark-up rather than script - so the half that belongs to the document is decided here, once, by
  // passing the parameter that already existed.
  //
  // THE VIEW IS A VIEW AND NOT THE SLOT. `accountBlock(view)` returns the slot UNCHANGED when it is handed a
  // string - that is how a document keeps a hole for the server to fill - so replacing with `ACCOUNT_SLOT`
  // is an identity and leaves the hole in the edge's document (measured: it did, the first attempt).
  //
  // `signedIn: false, relayOn: true` IS NOT A STUB, it is what is true here: a byte of this document is
  // only ever served to a client that reached the tunnel, so the link IS up; and the account this line
  // would name is the MACHINE'S, which this page is not. WHAT IS STILL OPEN, and is Xiaohu's to say: the
  // words. `signedIn: false` makes it say "bind to enable remote access", which is a sentence for the
  // machine's owner - a client reading it is not that person, and the design has a blank there.
  const edgeView = { signedIn: false, relayOn: true } as const;
  const filled = PAGE.replace(ACCOUNT_SLOT, () => accountBlock(edgeView, true));
  const documents: Record<string, string> = {
    session: filled,
    home: homePage("/w"),
    settings: settingsPage(),
  };
  let css: string | null = null;
  for (const [kind, doc] of Object.entries(documents)) {
    const parts = splitDocument(doc);
    if (css === null) css = parts.style;
    else if (css !== parts.style) throw new Error(kind + " has a style of its own");
    if (parts.script.trim() !== "") {
      throw new Error(
        kind + ": the document carries a script of its own; a page's code is a module",
      );
    }
  }
  esbuild.stop();
  return { scripts: { app: script }, css: css ?? "", documents };
}

if (import.meta.main) {
  const built = await remoteClient();
  console.log(
    "edge client: script " + built.scripts.app.length + " bytes, css " + built.css.length +
      " bytes, documents " + Object.keys(built.documents).join("/"),
  );
}
