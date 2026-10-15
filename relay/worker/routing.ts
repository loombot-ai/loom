// WHERE THE RELAY'S ONE ROUTING FACT COMES FROM, AND WHY IT IS THE ONLY THING IT READS.
//
// "The relay routes by device id and understands nothing else" is not a claim about what the code does with
// a frame. It is a claim about what the code is allowed to SEE, and this file is the whole of that: three
// functions, no imports, and three facts in them.
//
//   1. THE DEVICE ID, out of the URL. It is the routing key and NOT a secret - `docs/relay.md` 5 says the id
//      must be hard to guess and nothing more, and the inner encryption is what protects content. Treating
//      it as a secret would mean treating the URL as one, and a URL ends up in logs, Referer headers and
//      browser history; the design would be buying nothing and paying everywhere. What lets a caller USE an
//      id is the token it offers, which `index.ts` checks against the id before an object is asked for.
//   2. ONE BIT out of the path: is this the device's own dial-out, or a peer (a phone)? That is the only
//      path the relay reads, and it reads it once.
//   3. The UPGRADE header: a WebSocket handshake, or an ordinary request this relay has nothing to say about.
//
// Everything else - the query string, the body, every other header, and every byte after the handshake -
// reaches no decision here, and neither the Worker nor the object looks at it. A relay that read more could
// be ASKED to do more, and the object's whole cost argument rests on it staying a pipe.
//
// ONE SHAPE, AND THE DEVICE ID IS IN THE PATH: `wss://relay.loombot.ai/d/<deviceId>/device` for the device and
// `.../d/<deviceId>/<anything>` for a peer.
//
// IT IS THE TUNNEL'S SHAPE AND NOT THE PAGE'S. The client is served at the ROOT of that host (`/`, `/a/<id>`,
// `/settings`, its files under `/__loom/`) and names no device at all -- the device is in its CREDENTIAL
// (`relay/peer/credential.ts`), which is what `pinnedDeviceId` pins the machine by. So `/d/<deviceId>/...` is
// the tunnel (the device's own socket, and a phone's) and every request a service worker carries: one path
// rule, and it is the routing key at every layer.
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
 * IS THIS A ROUTING KEY AT ALL, the floor under an id. Exported because the ONE OTHER READER of the shape
 * (`assets/d/sw.js`, the client's service worker) reads it by the same rule: `/d/<id>/...` names one
 * device's tunnel, and a segment that could not name a device must not be read as one there either. One
 * rule, two readers, so a loosening of it cannot mean two different things in the same request.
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
   * reads exactly one bit of it (is this `/device`?) and nothing else. The prefix is `/d/<id>` and this is
   * what follows it.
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

/** Is this path the device's own connection? The ONE bit the relay takes from a path. */
export function isDevicePath(path: string): boolean {
  return path === DEVICE_PATH || path === DEVICE_PATH + "/";
}

/** A WebSocket handshake, or a request this relay has no answer for. The third and last fact it reads. */
export function isUpgrade(headers: Headers): boolean {
  return (headers.get("upgrade") ?? "").toLowerCase() === "websocket";
}
