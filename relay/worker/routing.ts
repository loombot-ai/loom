// WHERE THE RELAY'S PATH FACTS COME FROM, AND WHY THEY ARE THE ONLY THING IT READS.
//
// "The relay routes by device id and understands nothing else" is not a claim about what the code does with
// a frame. It is a claim about what the code is allowed to SEE, and this file is the whole of that: the
// functions below, no imports, and FOUR facts in them.
//
//   1. THE DEVICE ID, out of the URL. It is the routing key and NOT a secret - `docs/relay.md` 5 says the id
//      must be hard to guess and nothing more, and the inner encryption is what protects content. Treating
//      it as a secret would mean treating the URL as one, and a URL ends up in logs, Referer headers and
//      browser history; the design would be buying nothing and paying everywhere. What lets a caller USE an
//      id is the token it offers, which `index.ts` checks against the id before an object is asked for.
//   2. WHICH PATH IT IS, out of the path, in TWO bits rather than one: is this the device's own dial-out,
//      and is it one of the shapes a CLIENT's own connection has (its tunnel, or a session's socket)?
//
//      THE SECOND PATH BIT ARRIVED BY DECISION AND NOT BY DRIFT (owner, 2026-10-17). It was MEASURED first,
//      and the measurement is why it exists: because the edge read a credential and no path at all below a
//      device, a lease whose sentence means "may open a socket on this device" was admitting EVERY path - a
//      remote lease could put `/stop` on the machine. So a lease covers a NAMED CLASS now, the class is
//      `isClientPath` below, and it is a CLOSED SET of two literal shapes rather than a pattern language: the
//      relay still learns nothing about what is being asked, and every path outside the class is refused with
//      the same bytes a bad credential gets.
//   3. The UPGRADE header: a WebSocket handshake, or an ordinary request this relay has nothing to say about.
//
// Everything else - the query string, the body, every other header, and every byte after the handshake -
// reaches no decision here, and neither the Worker nor the object looks at it. A relay that read more could
// be ASKED to do more, and the object's whole cost argument rests on it staying a pipe.
//
// ONE SHAPE, AND THE DEVICE ID IS IN THE PATH: `wss://relay.loombot.ai/d/<deviceId>/device` for the device and
// `.../d/<deviceId>/<anything>` for a peer.
//
// IT IS THE TUNNEL'S SHAPE AND NOT THE PAGE'S. The client is served at ONE address of that host, `/client/`
// (`remote.ts` `CLIENT_PAGE_PATH`), and names no device at all -- the device is in its CREDENTIAL
// (`relay/peer/credential.ts`), which is what `pinnedDeviceId` pins the machine by. So `/d/<deviceId>/...` is
// the tunnel (the device's own socket, and a phone's), and it is the routing key at every layer.
//
// THE HOST IS ONE, AND SINCE 2026-10-15 IT IS THE RELAY'S OWN, ONE LEVEL BELOW THE ACCOUNT'S (card
// t20261015-152157-drop). A phone's page and a device both reach this Worker on it, and the account keeps
// `loombot.ai` to itself: the two hosts share a registrable domain, so the page's credentialed renewal is
// SAME-SITE and the account's `SameSite=Lax` cookie rides on it without being widened by `Domain=`.
// `relay.loombot.dev` bound nothing before and binds nothing now (it is gone from `wrangler.toml`).
//
// AND THE ID IS NOT SOMETHING A HOST COULD HOLD, whichever host: a Worker route is host + path, so a name per
// device would want a DNS record, a wildcard certificate and a route of its own - while the path costs one
// route for every device there will ever be. So there is one host, every device is reached through it, and the
// same shape is what `wrangler dev` serves from `127.0.0.1` - which is what makes the local rig evidence about
// the deployed thing. The host is never read for routing: it is whatever the request arrived on.
//
// WHAT IS NOT HERE: an id carried by the host. Reading one would make this file answer for a name that no
// DNS record or certificate serves.

/** The one path the relay reads: the device's own dial-out. Anything else is a peer. */
export const DEVICE_PATH = "/device";

/** The first path segment of the one shape: `/d/<deviceId>/...`. */
export const ID_PREFIX = "d";

/**
 * WHAT A ROUTING KEY MAY LOOK LIKE before it reaches `idFromName`: lowercase alphanumerics and inner
 * hyphens, 1 to 63 characters, starting and ending alphanumeric. It is what makes `%2e%2e`, `..`, an empty
 * segment and an overlong one unable to reach the object namespace, so the routing key cannot be asked to
 * mean something other than a name. The exact rule for an id (32 lowercase hex digits) is admission's
 * (`relay/admission.ts`); this is the looser floor under it, and this file imports nothing.
 */
const DEVICE_ID = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * IS THIS A ROUTING KEY AT ALL, the floor under an id: the rule `routeOf` applies to the segment it reads,
 * and the reason a segment that could not name a device is refused rather than guessed at. There WAS a
 * second reader of the same rule -- the remote client's own service worker, which went with the page it
 * served (2026-10-17) -- so a loosening of it cannot mean two different things in the same request.
 */
export function isRoutingKey(name: string): boolean {
  return DEVICE_ID.test(name);
}

/** A routing key, and the request's own path with the relay's prefix taken off. */
export interface Route {
  /** The device this request is for. The routing key, and not a secret. */
  readonly id: string;
  /**
   * The request's path BELOW the relay's own prefix - `/panel`, `/v1/chat`, `/upload/...` - and the relay
   * reads TWO bits of it and nothing else: is this `/device` (`isDevicePath`), and is it one of the shapes a
   * CLIENT's own connection has (`isClientPath`, which is what a client lease buys). The prefix is `/d/<id>`
   * and this is what follows it.
   */
  readonly path: string;
}

/**
 * THE ROUTING KEY AND THE ONE BIT, or null when this URL names no device. The host is not read: the same
 * path routes the same way on the deployed relay and on `127.0.0.1`.
 */
export function routeOf(url: URL): Route | null {
  const parts = url.pathname.split("/");
  if (parts.length >= 4 && parts[0] === "" && parts[1] === ID_PREFIX) {
    const id = parts[2].toLowerCase();
    if (!isRoutingKey(id)) return null;
    return { id: id, path: "/" + parts.slice(3).join("/") };
  }
  return null;
}

/** Is this path the device's own connection? The first of the two path bits the relay takes. */
export function isDevicePath(path: string): boolean {
  return path === DEVICE_PATH || path === DEVICE_PATH + "/";
}

/**
 * THE ONE PATH A CLIENT'S TUNNEL IS AT, and this is EXACT rather than approximate because the URL is BUILT
 * IN ONE PLACE: `relay/peer/main.ts` `relaySocketUrl` ends `"/d/" + deviceId + "/panel"`, with no trailing
 * slash and no search of its own, and every rig that dials it dials that string. A `/panel/` nobody builds is
 * therefore not in the class - it is refused rather than guessed at, which is the whole point of naming a
 * class instead of taking a prefix.
 */
export const PANEL_PATH = "/panel";

/**
 * A SESSION'S OWN SOCKET, and the one shape of it: `/a/<session>/ws`. EXACT in the sense that matters here:
 * ONE segment of session id and the literal `ws` after it, so `/a/<session>/app/<name>/ws` (an APP socket, a
 * different credential's business), `/a/<session>/upload/<id>` and `/a/<session>/ws/x` are all outside it.
 * The shape is loomd's own route (`loomd/routes.ts` `^/a/([^/]+)/ws$`) - WHAT a lease pays for and WHAT
 * loomd answers that socket at are one shape, so the edge cannot admit a path loomd would not answer, and
 * whether the session exists is loomd's question (it answers a name it does not hold with a 404, naming it).
 */
const SESSION_SOCKET = /^\/a\/[^/]+\/ws$/;

/**
 * THE CLIENT'S OWN SOCKET, and it is the ONE SOCKET the design has: "one socket plus a snapshot" (loom-hq
 * `pairing-account-binding-and-the-client-channel.md`, Phase 2). The client's own page dials it - the page the
 * relay serves at its own name (`relay/worker/assets/client/`) - so the handshake is same-origin with the
 * document that opens it, which is the fact 1.6 rests on and Phase 3 measured opening.
 *
 * WHY THIS SHAPE, because both halves of it are decisions rather than spellings:
 *
 *   - ROOT-ABSOLUTE, UNDER THE CLIENT'S OWN NAME. This is neither a device's path nor loomd's: `/d/<id>/...`
 *     is the tunnel's, and `/a/<id>/...` is one session's or one app's; the client's own document and its
 *     `/sessions`, `/provider` and `/close` are loomd's own routes. This is the client's channel at the
 *     relay's name, and nothing else is under it.
 *   - NO DEVICE IN IT, which is the half that surprises. The page's own address carries no device either
 *     (`relay/worker/remote.ts`: the page takes it from its CREDENTIAL, never from its URL), so a path shaped
 *     `/d/<id>/...` could only be assembled from the lease anyway. THE LEASE NAMES THE DEVICE, and the
 *     signature is what makes that name a fact - so this path names nothing and the credential names
 *     everything. `relay/worker/index.ts` `clientSocket` is the one branch that DERIVES a device instead of
 *     reading one out of the path.
 *   - EXACT, like the two above: `/client/ws/`, `/client/ws/x` and `/client` are all outside it.
 *
 * IT IS NOT THE APP CHANNEL'S SOCKET, which is the distinction this design is most likely to lose: an app's
 * socket (`/a/<session>/app/<name>/ws`) lives and dies with ONE DISPLAY OF ONE APP, so a client that is not
 * looking at that app has no socket to receive anything on - and the requirement is that the client should
 * know whether or not it is looking at that app. Nor is it a session's own socket (`SESSION_SOCKET` below),
 * which is one page's view of one session.
 */
// MOVED TO `relay/protocol.ts` (2026-10-17): a CLIENT's transport needs this address, and a client may not
// import the edge Worker's routing. Re-exported here so every name that already says `routing.ts` keeps working.
// MOVED TO `relay/protocol.ts` (2026-10-17): a CLIENT's transport needs this address, and a client may not
// import the edge Worker's routing. IMPORTED and re-exported - the function below uses it as a local name,
// and an `export {} from` alone is a re-export that binds nothing here (which is how this broke the
// Worker's type check the first time).
import { CLIENT_SOCKET_PATH } from "../protocol.ts";
export { CLIENT_SOCKET_PATH };

/**
 * IS THIS A PATH A CLIENT LEASE PAYS FOR? The class the owner narrowed the second reading to, and the ONE
 * place it is written down: a client's tunnel, a session's socket, and the client's own socket. It is read at the edge BEFORE the
 * credential (`relay/worker/index.ts`), and a path outside it is refused there with the SAME bytes an
 * unentitled caller gets - so this is an entitlement boundary and not a second router, and nothing below a
 * device that a person's machine answers (`/stop`, `/v1/chat`, `/upload/...`) is reachable on a lease.
 *
 * WHY NOT A PREFIX, AND WHY NOT EVERYTHING: a prefix would have to be `/` or `/a/` - the first is the whole
 * tunnel again (the reading the owner rejected), the second admits an app socket, a staged upload and any
 * future `/a/<x>/<y>` loomd grows. Two literal shapes cannot quietly grow a member, and a path that should
 * be in the class is a decision somebody has to make here.
 */
/**
 * WHICH MEMBER GOES WITH WHICH PATH, written where the class is rather than in a report, because the
 * design's sentence about this class is about the FUTURE: 'the lease's path class then has ONE shape'. The
 * page that dialled two of these was RETIRED on 2026-10-17 and the class was NOT narrowed with it: it is an
 * entitlement boundary, and narrowing it is its own change with its own measurement. What the members are,
 * two of them with no dialer left:
 *
 *   `/panel`     the tunnel the OLD page dialled (`client/remote.js` `tunnelUrl`, `/d/<id>/panel`) - NO DIALER
 *                LEFT, and its 403 is refused in the same bytes as the survivor's.
 *   `/a/<id>/ws` one session's own socket, opened by that page's panel (`client/conversation.js`) - the page is
 *                gone, but the code that dials it at loomd's own door SURVIVES there.
 *   `/client/ws` the NEW page's ONE socket (`relay/peer/client_page.ts`) - the survivor, and the only member
 *                a client lease is still meant to buy now that the old path is gone.
 *
 * `tests/relay_migration_test.ts` holds all three, so a retirement that leaves this class half-emptied is a
 * failing test rather than a quiet one.
 */
export function isClientPath(path: string): boolean {
  return path === PANEL_PATH || path === CLIENT_SOCKET_PATH || SESSION_SOCKET.test(path);
}

/** A WebSocket handshake, or a request this relay has no answer for. The last fact it reads. */
export function isUpgrade(headers: Headers): boolean {
  return (headers.get("upgrade") ?? "").toLowerCase() === "websocket";
}
