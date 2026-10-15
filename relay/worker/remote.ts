// THE EDGE'S OWN HALF OF THE REMOTE CLIENT (`docs/client-split-step2.md`, 2d).
//
// WHAT THIS FILE IS FOR. The remote client is the SAME client `loomd` serves, built from the same
// sources (`tools/page_build.ts` `renderAssets(true)`) and committed beside this Worker as
// `remote_assets.json`. It is served from `loombot.ai/d/<device>` - the ONE address a phone is linked to, the
// is not the origin the browser is talking to -- so its requests (`/sessions`, `/close`, `/provider`, the
// app URLs, its own hashed files) have to be carried to that machine. `assets/d/sw.js` is what carries
// them, by asking a window that holds the tunnel (`relay/peer/sw.ts` is the precedent and this is the same
// wire; the worker does not own a tunnel of its own).
//
// WHAT THIS FILE DOES: THE THREE THINGS THAT ARE THE EDGE'S, and nothing else.
//
//   1. THE DOCUMENT at `/d/<id>/...` -- the artifact's sketch of the page the path names (home, session,
//      settings), with its hashed files named under the SAME device (`/d/<id>/assets/...`) so every URL in
//      it lands on this Worker. That is not cosmetic: `/assets/...` is outside `/d/`
//      (`wrangler.toml` `run_worker_first`), and on the real deployment `loombot.ai/*` is the ACCOUNT
//      Worker -- a root-absolute asset URL would reach a Worker that has never heard of this client.
//   2. THE FILES at `/d/<id>/assets/<name>.<hash>.<ext>`, byte for byte out of the artifact and with the
//      cache policy the hash in the URL promises (`immutable`).
//   3. THE SERVICE WORKER at `/d/sw.js`, out of the Worker's own assets directory, never rewritten here
//      (`index.ts` serves it, because `run_worker_first` sends `/d/*` to the Worker).
//
// WHAT IT DELIBERATELY DOES NOT DO: carry a request down a tunnel. Not one line of that lives here. The
// browser's service worker is the only thing that can put itself in front of a page's fetches, and a
// Worker at the edge cannot answer a request the browser never sent it.
//
// THE DERIVATION IS THE POINT. A relay that built a second client would be a second client to keep in
// step; this serves the bytes the artifact carries, and `tests/relay_remote_assets_test.ts` is what pins
// the artifact to the sources it came from.
import REMOTE from "./remote_assets.json" with { type: "json" };
import { isRoutingKey } from "./routing.ts";

/** Where the remote client lives: the ONE prefix, and the one bit of a path this file reads. */
export const CLIENT_PREFIX = "/d/";

/** The service worker's own address, registered by the client at scope `/` (`client/remote.js`). */
export const SW_PATH = "/d/sw.js";

/** The client's files, below the device that named them: `/d/<id>/assets/<name>.<hash>.<ext>`. */
export const FILE_PREFIX = "/assets/";

/** The three documents the artifact carries a sketch of. */
export type ClientPage = "home" | "session" | "settings";

/** Every page, for the loops that walk the artifact. */
export const CLIENT_PAGES: readonly ClientPage[] = ["home", "session", "settings"];

/** One file in the artifact: its bytes, and the hash of them that its URL carries. */
interface Asset {
  readonly hash: string;
  readonly text: string;
}

/** A page's markup around its one style and one script (`loomd/page_assets.ts` `Skeleton`). */
interface Skeleton {
  readonly head: string;
  readonly between: string;
  readonly open: string;
  readonly tail: string;
}

/**
 * THE ARTIFACT AS THIS WORKER READS IT: the shape `tools/page_build.ts` writes and `loomd/page_assets.ts`
 * serves, declared here rather than imported from `loomd/` -- a Worker bundles what it imports, and the
 * daemon's page module would come with it. The producer's own type, and the test that pins the bytes, are
 * the contract; this is what the edge asks of it.
 */
export interface ClientArtifact {
  readonly css: Asset;
  readonly scripts: Record<ClientPage, { readonly dev: Asset; readonly release: Asset }>;
  readonly libs: Record<string, { readonly source: string; readonly asset: Asset }>;
  readonly pages: Record<ClientPage, Skeleton>;
}

const ASSETS = REMOTE as unknown as ClientArtifact;

/** What a file is served as, by extension. */
const TYPE = { js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8" } as const;

/** ONE REQUEST FOR THE EDGE'S CLIENT: which device, and the path below `/d/<id>`. */
export interface ClientRoute {
  readonly id: string;
  /** "/" for the document itself, "/assets/x.js" for a file, "/a/s1" for a page. Never empty. */
  readonly rest: string;
}

/**
 * THE DEVICE AND THE PATH BELOW IT, or null when this path is not the remote client's.
 *
 * THE SEGMENT AFTER `/d/` IS READ WITH `routing.ts`'s OWN RULE (`isRoutingKey`), so a path that could not
 * name a device -- `/d/sw.js`, `/d/`, `/d/%2e%2e/` -- is not treated as one here either: this file's own
 * worker and a URL with no id in it fall through to the relay's rules below, which is what keeps `/d/` a
 * 404 and keeps this file truthful about which device it is answering for.
 *
 * **ONE RULE, AND `/d/<id>` IS THE WHOLE OF IT** (2026-10-15, card t20261015-152157-drop). What follows the
 * id is that device's - a document, a file, a conversation - and NOTHING following it is that device's own
 * root, which is why the bare form is read as `/` here rather than refused. It used to be refused: the
 * client had one address and it carried a trailing slash, and a phone was linked to the RELAY's host at the
 * root path instead, which is the shape this change deletes. The account's Connect button now links to
 * exactly `/d/<id>`, `client/remote.js` reads the id out of exactly that (its `deviceInPath`), and a person
 * who types the address with a slash gets the same document.
 */
export function clientRoute(pathname: string): ClientRoute | null {
  if (!pathname.startsWith(CLIENT_PREFIX)) return null;
  const below = pathname.slice(CLIENT_PREFIX.length);
  const cut = below.indexOf("/");
  const id = (cut === -1 ? below : below.slice(0, cut)).toLowerCase();
  if (!isRoutingKey(id)) return null;
  return { id, rest: cut === -1 ? "/" : below.slice(cut) };
}

/**
 * WHICH DOCUMENT A PATH BELOW A DEVICE IS, by the shape `loomd/routes.ts` serves: `/a/...` is a
 * conversation, `/settings...` is the model page, anything else is the picker. The edge serves the same
 * three at the same places, one device prefix down, so a person's address keeps the shape it has on their
 * own machine -- which is the reason the client's own URLs need no rewriting.
 */
export function clientPageOf(rest: string): ClientPage {
  if (rest === "/a" || rest.startsWith("/a/")) return "session";
  if (rest === "/settings" || rest.startsWith("/settings/")) return "settings";
  return "home";
}

/**
 * IS THIS PATH ONE OF THE CLIENT'S OWN DOCUMENTS? `/`, `/a/...` and `/settings...` -- the three places
 * `loomd/routes.ts` serves a page -- and NOTHING else below a device.
 *
 * THE NARROWNESS IS THE POINT, and a test is what found it: `/d/<id>/sessions` is an ordinary request the
 * SERVICE WORKER carries to the machine, and a Worker that answered every path below a device with the
 * picker would hand a person's own poll a 200 full of somebody else's markup instead of the 426 that says
 * this relay moves WebSockets (and instead of the tunnel, when the worker is there to carry it).
 */
export function isClientDocument(rest: string): boolean {
  if (rest === "/" || rest === "/index.html") return true;
  if (rest === "/settings" || rest.startsWith("/settings/")) return true;
  // A CONVERSATION IS `/a/<id>` AND NOTHING FURTHER: `/a/<id>/rename`, `/a/<id>/model` and `/a/<id>/ws`
  // are the machine's own routes, and `/a/<id>/app/<app>/` is a FRAME's page -- loomd serves that one out
  // of the APP's own files, and this artifact has never held an app's markup. So the edge answers the
  // three documents a person navigates to, and a frame's navigation is carried like any other request.
  if (!rest.startsWith("/a/")) return false;
  const below = rest.slice("/a/".length);
  return below !== "" && !below.includes("/");
}

/**
 * IS THIS ONE OF THE CLIENT'S OWN FILES? `/d/<id>/assets/...`, and nothing else below a device.
 *
 * The service worker asks the same question before it carries anything (`assets/d/sw.js`, from the same
 * two prefixes): a file this Worker can answer must never go down a tunnel, and a path this Worker cannot
 * answer must never be answered here.
 */
export function isClientFile(rest: string): boolean {
  return rest.startsWith(FILE_PREFIX) && rest.length > FILE_PREFIX.length;
}

/** The URL of one of the client's files, under the device whose client is being served. */
export function clientFileUrl(id: string, name: string, asset: Asset, ext: "js" | "css"): string {
  return CLIENT_PREFIX + id + FILE_PREFIX + name + "." + asset.hash + "." + ext;
}

/**
 * EVERY FILE THIS ARTIFACT HAS, by its path below `/d/<id>`, built once: a lookup is a Map hit rather
 * than a scan of 700 KB of JSON on every request. Both script variants are here, exactly as loomd serves
 * them -- the hash is in the URL, so the URL is what decides which one is asked for, and a URL naming no
 * hash this build has is a 404 and not "the current file".
 */
const FILES = new Map<string, { readonly type: string; readonly text: string }>();
function register(name: string, asset: Asset, ext: "js" | "css"): void {
  if (asset === undefined) return;
  FILES.set(FILE_PREFIX + name + "." + asset.hash + "." + ext, {
    type: TYPE[ext],
    text: asset.text,
  });
}
register("shell", ASSETS.css, "css");
for (const kind of CLIENT_PAGES) {
  register(kind, ASSETS.scripts?.[kind]?.dev, "js");
  register(kind, ASSETS.scripts?.[kind]?.release, "js");
}
for (const [name, lib] of Object.entries(ASSETS.libs ?? {})) register(name, lib.asset, "js");

/**
 * THE FILES A PAGE LOADS BEFORE ITS OWN SCRIPT, by page. `loomd/page_assets.ts` `BEFORE`, stated here
 * for the same reason that file states it: a page's script must not carry someone else's bytes, so the
 * maths library is a file the document names.
 */
const BEFORE: Record<ClientPage, readonly string[]> = {
  session: ["katex"],
  home: [],
  settings: [],
};

/**
 * THE SENTENCE A PAGE SHOWS WHEN ITS OWN SCRIPT DID NOT ARRIVE, inline and classic so that it runs when
 * the file it is about does not (`loomd/page_assets.ts` `SCRIPT_FAILED`, word for word).
 */
const SCRIPT_FAILED = "function loomScriptFailed(el) {\n" +
  "  var note = document.createElement('p');\n" +
  "  note.setAttribute('role', 'alert');\n" +
  "  note.style.cssText = 'position:fixed;top:0;left:0;right:0;margin:0;padding:12px;background:#b00;color:#fff';\n" +
  "  note.textContent = 'loom could not load its script (' + el.getAttribute('src') + '). Reload to try again.';\n" +
  "  document.body.appendChild(note);\n" +
  "}\n";

/** The two holes the artifact's home sketch carries: `loomd/page_assets.ts`'s own markers, byte for byte. */
export const SLOT_MARKERS: readonly string[] = ["\u0000workdir\u0000", "\u0000account\u0000"];

/**
 * THE TWO HOLES, AND WHAT THE EDGE PUTS IN THEM TODAY: NOTHING.
 *
 * `pages.home.between` is not a document -- it is the sketch `loomd` fills on every request, and two of
 * its values are facts about the MACHINE. `loomd/page_assets.ts` `servedPage` writes them: the DIRECTORY a
 * session is granted (the `\u0000workdir\u0000` marker, inside `<code class="inline">` in the grant line,
 * filled from the registry's workdir) and the ACCOUNT LINE (the `\u0000account\u0000` marker, alone inside
 * `<div id="account">`, filled by `accountBlock(view)` -- "bind to enable remote access" plus its POST
 * form when signed out, "bound to loom: <account> - remote access is on|off" plus the unbind form when
 * signed in). The session and settings sketches carry neither hole.
 *
 * THE EDGE KNOWS NEITHER FACT, and these empty strings are the honest placeholder rather than an answer:
 * a page must not carry an unfilled sketch's own marker, and it must not carry an INVENTED account either
 * -- whether someone's machine is signed in is not something an edge Worker can know, and a wrong sentence
 * there is a lie about their machine. So the two regions render empty until the decision is made; loomd
 * HOLDS both strings when it answers and could say either over the tunnel, but neither is on a route the
 * edge can read today (`edge_check.ts` writes both facts out, with the routes that carry them).
 *
 * WHAT WAS DECIDED, 2026-10-15 (Xiaohu): NOTHING GOES IN THESE TWO HOLES, and the client page offers no
 * account line and no unbind. Three reasons, and they are why the alternative is worse rather than merely
 * unbuilt: (1) a phone has neither credential that would authorise an unbind - the account session or THAT
 * MACHINE'S OWN device session (`apps/loom-account/src/flow.ts` `revokeMachine`); its own credential is a CLIENT
 * one, and the page says so - "THE DEVICE KEY IS NOT IN IT"; (2) giving a client the power to revoke its
 * MACHINE would let one phone cut off every other phone of that machine, to gain something it already has (the
 * account page can kick a client, and closing the page is the phone leaving); (3) the edge does not know the
 * fact, so a button would be an action offered on a premise this Worker cannot check. The machine unbinds
 * itself, from its own panel, which is where that authority belongs.
 *
 * IF THAT IS EVER REVERSED, the reversible half is ONE LINE and it is still one line: a READ-ONLY line saying
 * `bound to loom: <account>` needs a route the edge can read, which does not exist today (loomd holds both
 * facts; neither is on a route the edge can fetch). Adding an ACTION would need a new authority, not a line.
 */
const UNKNOWN = { workdir: "", account: "" };

/**
 * THE DOCUMENT: the artifact's sketch for this path, its files named under this device, its holes filled
 * from `UNKNOWN`. Rendered rather than stored, because a document is not a file: one sketch answers for
 * every device, and the device is in its URLs.
 */
export function clientDocument(id: string, kind: ClientPage): string | null {
  const skeleton = ASSETS.pages?.[kind];
  const script = ASSETS.scripts?.[kind]?.release;
  if (skeleton === undefined || script === undefined) return null;
  const link = '<link rel="stylesheet" href="' + clientFileUrl(id, "shell", ASSETS.css, "css") +
    '">';
  const src = ' src="' + clientFileUrl(id, kind, script, "js") +
    '" onerror="loomScriptFailed(this)"';
  const before = BEFORE[kind].map((name) => {
    const lib = ASSETS.libs?.[name];
    return lib === undefined
      ? ""
      : '<script src="' + clientFileUrl(id, name, lib.asset, "js") + '"></script>';
  }).join("");
  const between = skeleton.between
    .replace(SLOT_MARKERS[0], () => UNKNOWN.workdir)
    .replace(SLOT_MARKERS[1], () => UNKNOWN.account);
  // THE SCRIPT ELEMENT HAS TO BE CLOSED, AND IT WAS NOT. `skeleton.open` is the tag WITHOUT its script
  // (`<script>` or `<script type="module">` -- `loomd/page_assets.ts` `Skeleton`), so the `>` has to be put
  // back on. Without it the tag swallows `</script>` as part of the last attribute and the browser FETCHES
  // the script and NEVER RUNS IT: measured on this rig's own page with a real Safari -- the asset answered
  // 200 text/javascript 112,253 bytes and is in `performance.getEntriesByType("resource")`, `typeof
  // startRemote` is "undefined" and `loomRemote` is null, while appending the SAME `src` as a fresh
  // element makes `startRemote` "function" and the tunnel hold. Every check this rig had passed, because
  // each of them greps for a `src` rather than an element: `tests/remote_client_test.ts` now parses the
  // element, and `relay/worker/edge_check.ts` checks the document the browser actually gets.
  return skeleton.head + link + between + "<script>\n" + SCRIPT_FAILED + "</script>" + before +
    skeleton.open.slice(0, -1) + src + ">" + "</script>" + skeleton.tail;
}

/**
 * THE ANSWER FOR A PATH THAT IS THE EDGE'S, or null when it is not (and therefore may be a phone's, on
 * its way down a tunnel -- `index.ts` decides that part).
 */
export function clientAnswer(route: ClientRoute): Response | null {
  if (isClientFile(route.rest)) {
    const file = FILES.get(route.rest);
    if (file === undefined) return null;
    return new Response(file.text, {
      headers: {
        "content-type": file.type,
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      },
    });
  }
  if (!isClientDocument(route.rest)) return null;
  const page = clientDocument(route.id, clientPageOf(route.rest));
  if (page === null) return null;
  return new Response(page, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // A DOCUMENT IS NOT IMMUTABLE: it names the current build's hashes, so the edge must revalidate it
      // rather than let a browser keep yesterday's sketch, whose files may be gone.
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
    },
  });
}
