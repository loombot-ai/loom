// THE EDGE'S OWN HALF OF THE REMOTE CLIENT (`docs/client-split-step2.md`, 2d).
//
// THIS FILE SERVES THE PHONE'S PAGE, AND SINCE 2026-10-15 THE PAGE IS THE ROOT OF A HOST OF ITS OWN.
//
// WHY A HOST AND NOT A REWRITE. The client used to be served at `loombot.ai/d/<deviceId>`, and the ROOT of
// that origin is the ACCOUNT's. loomd's own UI writes ROOT-ABSOLUTE paths deliberately -- a panel row is a
// real `<a href="/a/<id>">` so that cmd-click, middle-click and bookmarking work (`loomd/page_boot.ts`) --
// so clicking one left the relay's `/d/*` zone route, was answered by the account's Worker, and landed on the
// marketing page. That is not fixable by rewriting links: `/settings`, `/sessions` and every app-frame URL
// are loomd's own, written all over the client. The fix is a host whose ROOT is the client's.
//
// SO: `relay.loombot.ai` serves the client at `/`, `/a/<session>` and `/settings` -- the same three places
// loomd serves a page, at the same paths, with no address rewritten anywhere. The account stays on
// `loombot.ai`. The two hosts are SAME-SITE (one registrable domain), which is what lets the page's
// credentialed renewal reach the account at all: the cookie is `SameSite=Lax`.
//
// AND THE DEVICE IS NO LONGER IN THE PAGE'S ADDRESS. It does not have to be: the page takes it from its own
// CREDENTIAL (`relay/peer/credential.ts` reads it out of the account's answer, which is what
// `pinnedDeviceId` pins the machine by), and the service worker that carries its requests learns it from the
// WINDOW THAT HOLDS THE TUNNEL. `/d/<deviceId>/...` is still the routing key and still the tunnel's own shape
// (`routing.ts`); what left the address is the landing page's copy of it.
//
// WHAT THIS FILE DOES: THE FOUR THINGS THAT ARE THE EDGE'S, and nothing else.
//
//   1. THE DOCUMENTS at `/`, `/a/<id>` and `/settings`: the artifact's sketch for the page that path names
//      (home, session, settings), with its hashed files named under `/__loom/` so every URL in it lands on
//      this Worker. NOT ONE URL IN A DOCUMENT CARRIES A DEVICE, which is what lets one document answer for
//      every machine a person looks at.
//   2. THE FILES at `/__loom/<name>.<hash>.<ext>`, byte for byte out of the artifact and with the cache
//      policy the hash in the URL promises (`immutable`).
//   3. THE SERVICE WORKER at `/__loom/sw.js`, out of the Worker's own assets directory. `SW_ASSET` is the
//      FILE it is read from, and it is deliberately not the same string as `SW_PATH`.
//   4. THE CLIENT'S OWN DOCUMENT at `/client/`, out of the SAME asset directory and through the same
//      binding, and it is not the artifact's: it is ONE built file (`relay/peer/build.ts`
//      `CLIENT_PAGE_OUT`) that replaces the three documents above. `CLIENT_PAGE_PATH` is the URL a browser
//      has for it and `CLIENT_PAGE_ASSET` is the FILE the Worker reads it from -- two strings again, and
//      this time they differ by a directory rather than by a namespace.
//
// WHAT IT DELIBERATELY DOES NOT DO: carry a request down a tunnel. Not one line of that lives here. The
// browser's service worker is the only thing that can put itself in front of a page's fetches, and a Worker
// at the edge cannot answer a request the browser never sent it.
//
// THE DERIVATION IS THE POINT. A relay that built a second client would be a second client to keep in
// step; this serves the bytes the artifact carries, and `tests/relay_remote_assets_test.ts` is what pins
// the artifact to the sources it came from.
import REMOTE from "./remote_assets.json" with { type: "json" };

/** THE CLIENT'S OWN NAMESPACE, and the only paths this file answers: its files, and its worker. */
export const FILE_PREFIX = "/__loom/";

/** THE SERVICE WORKER'S ADDRESS, which the page registers at scope `/` (`_headers` widens it). */
export const SW_PATH = "/__loom/sw.js";

/**
 * THE FILE SERVED AT `SW_PATH`, and the two are NOT the same string on purpose: the URL is the CLIENT's
 * (`/__loom/sw.js`, the path `client/remote.js` registers at scope `/`) and the file is the BUILD's
 * output (`relay/peer/build.ts` `WORKER_OUT`), unchanged since the client shipped at `/d/sw.js` and never
 * served to a browser at that address any more (`run_worker_first` sends every path to the Worker, and
 * `routeOf` has no answer for `sw.js`). A request for one URL cannot be answered out of another file's
 * bytes, so the Worker fetches the script by the path it was built to, here, through `env.ASSETS`.
 *
 * AND THERE IS ONE COPY OF IT. A byte-identical `assets/__loom/sw.js` used to sit at this URL's own path --
 * written by the build and read by nothing, because the edge answers `SW_PATH` out of this file -- and it
 * was retired in Phase 4. THE WORKER ITSELF IS NOT RETIRED: the page this edge serves today cannot hold
 * its tunnel without it (`client/remote.js` refuses to start with no registration, and
 * `tests/relay_remote_assets_test.ts` pins the registration into the artifact's bytes), so the file, the
 * URL, the header and this indirection all stay until that page goes.
 */
export const SW_ASSET = "/d/sw.js";

/**
 * THE CLIENT'S OWN DOCUMENT, WHICH THIS EDGE NOW SERVES AT A ROUTE OF ITS OWN (`index.ts` `clientPage`).
 * THE TWO STRINGS ARE NOT THE SAME STRING, exactly as `SW_PATH`/`SW_ASSET` above are not, and here the
 * difference is the whole reason the route exists.
 *
 * `CLIENT_PAGE_PATH` IS THE URL, AND IT IS A DIRECTORY. An asset layer canonicalises an index file to its
 * directory, so the address a browser has for `assets/client/index.html` is `/client/`, and the file's own
 * path is a 307 to it where an asset layer answers at all (MEASURED: `relay/worker/new_page_check.ts`,
 * which asks both spellings of the committed artifact under `wrangler dev`). A second route for the file
 * name would be a second door to one document, answering an address no person types.
 *
 * `CLIENT_PAGE_ASSET` IS THE FILE, spelled the way the asset layer holds it under `wrangler.toml`'s
 * `[assets] directory`, and it is the file `relay/peer/build.ts` writes on disk (`CLIENT_PAGE_OUT`). The
 * Worker cannot be handed the file itself: `run_worker_first` sends every path here first, so the bytes
 * are read through `env.ASSETS` -- the second of the two assets this edge reads, the first being the
 * worker script above.
 */
export const CLIENT_PAGE_PATH = "/client/";
export const CLIENT_PAGE_ASSET = "/client/index.html";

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

/** One of the client's files, ready to answer with. */
interface ClientFile {
  readonly type: string;
  readonly text: string;
}

/**
 * EVERY FILE THIS ARTIFACT HAS, by ITS OWN PATH, built once: a lookup is a Map hit rather than a scan of
 * 700 KB of JSON on every request. Both script variants are here, exactly as loomd serves them, so a page
 * that asks for a hash this build does not have is a 404 and not "the current file".
 */
const FILES = new Map<string, ClientFile>();

function register(name: string, asset: Asset, ext: "js" | "css"): void {
  if (asset === undefined) return;
  FILES.set(clientFileUrl(name, asset, ext), {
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

/** THE URL OF ONE OF THE CLIENT'S FILES. NO DEVICE: the document that names it has none. */
export function clientFileUrl(name: string, asset: Asset, ext: "js" | "css"): string {
  return FILE_PREFIX + name + "." + asset.hash + "." + ext;
}

/** IS THIS ONE OF THE CLIENT'S OWN FILES? `/__loom/...`, and nothing else. */
export function isClientFile(pathname: string): boolean {
  return pathname.startsWith(FILE_PREFIX) && pathname.length > FILE_PREFIX.length;
}

/**
 * WHICH DOCUMENT A PATH IS, by the shape `loomd/routes.ts` serves: `/a/...` is a conversation,
 * `/settings...` is the model page, anything else is the picker. The edge serves the same three at the same
 * places, so a person's address keeps the shape it has on their own machine -- which is the reason the
 * client's own URLs need no rewriting.
 */
export function clientPageOf(pathname: string): ClientPage {
  if (pathname === "/a" || pathname.startsWith("/a/")) return "session";
  if (pathname === "/settings" || pathname.startsWith("/settings/")) return "settings";
  return "home";
}

/**
 * IS THIS PATH ONE OF THE CLIENT'S OWN DOCUMENTS? `/`, `/a/<id>` and `/settings...` -- the three places
 * `loomd/routes.ts` serves a page -- and NOTHING else.
 *
 * THE NARROWNESS IS THE POINT, and a test is what found it: `/sessions` is an ordinary request the SERVICE
 * WORKER carries to the machine, and a Worker that answered every path with the picker would hand a person's
 * own poll a 200 full of somebody else's markup instead of the tunnel. The same narrowness, spelled the same
 * way, is in the worker (`assets/d/sw.js` `isClientDocument`): a path one of them answers must never be
 * carried by the other.
 */
export function isClientDocument(pathname: string): boolean {
  if (pathname === "/" || pathname === "/index.html") return true;
  if (pathname === "/settings" || pathname.startsWith("/settings/")) return true;
  // A CONVERSATION IS `/a/<id>` AND NOTHING FURTHER: `/a/<id>/rename`, `/a/<id>/model` and `/a/<id>/ws`
  // are the machine's own routes, and `/a/<id>/app/<app>/` is a FRAME's page -- loomd serves that one out
  // of the APP's own files, and this artifact has never held an app's markup. So the edge answers the
  // three documents a person navigates to, and a frame's navigation is carried like any other request.
  if (!pathname.startsWith("/a/")) return false;
  const below = pathname.slice("/a/".length);
  return below !== "" && !below.includes("/");
}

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
 * THE DOCUMENT: the artifact's sketch for this path, its files named under `/__loom/`, its holes filled
 * from `UNKNOWN`. Rendered rather than stored, because a document is not a file: the artifact is the same
 * for every machine, and the page learns which machine it is about from its own credential.
 */
export function clientDocument(kind: ClientPage): string | null {
  const skeleton = ASSETS.pages?.[kind];
  const script = ASSETS.scripts?.[kind]?.release;
  if (skeleton === undefined || script === undefined) return null;
  const link = '<link rel="stylesheet" href="' + clientFileUrl("shell", ASSETS.css, "css") +
    '">';
  const src = ' src="' + clientFileUrl(kind, script, "js") +
    '" onerror="loomScriptFailed(this)"';
  const before = BEFORE[kind].map((name) => {
    const lib = ASSETS.libs?.[name];
    return lib === undefined
      ? ""
      : '<script src="' + clientFileUrl(name, lib.asset, "js") + '"></script>';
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
 * THE ANSWER FOR A PATH THAT IS THE EDGE'S, or null when it is not (and therefore may be the tunnel's, on
 * the way to a machine -- `index.ts` decides that part).
 */
export function clientAnswer(pathname: string): Response | null {
  if (isClientFile(pathname)) {
    const file = FILES.get(pathname);
    if (file === undefined) return null;
    return new Response(file.text, {
      headers: {
        "content-type": file.type,
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      },
    });
  }
  if (!isClientDocument(pathname)) return null;
  const page = clientDocument(clientPageOf(pathname));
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
