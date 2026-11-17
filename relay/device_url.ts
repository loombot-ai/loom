// WHAT A RELAY URL SAYS ABOUT WHICH DEVICE IT IS FOR, and whether the key in hand is that device's.
//
// A device's id is a function of its key (`relay/admission.ts`), and the id is also written in the URL a
// person copies into loombot's config and into the phone. Those two are typed by hand, so they can disagree,
// and a relay that refuses the stranger this makes answers 403 - which the WebSocket API reports only as
// close code 1006. This is the one place that can say what is wrong in words, so both ends ask it BEFORE
// they dial.
//
// TWO READERS OF THE PATH FORM, AND THEY ANSWER DIFFERENT QUESTIONS: `deviceIdInUrl` reads the mount the seam
// spells NOW (routing a request), and `storedDeviceId` reads the id under WHATEVER mount an address wears (a
// credential file, which outlives the seam). See `storedDeviceId` for what the second one was measured against.
//
// ONLY THE PATH FORM, `/server/<id>/...`, because it is the one a person writes, and because the id and the key
// can disagree and only the path carries the id a signature is checked against (the superseded phone shell
// `relay/peer/main.ts` argued this and was deleted 2026-10-19; the rule is this file's own, and
// `relay/admission.ts` is where the id-is-a-function-of-the-key half lives). A URL that names no device in
// its path is reported as naming none; there is no guessing an id out of the host.
import { DEVICE_ID_HEX_DIGITS, deviceIdOfKey } from "./admission.ts";
import { SEAM } from "./seam.generated.ts";

/**
 * AN ID AS A PATH SEGMENT: `DEVICE_ID_HEX_DIGITS` lowercase hex digits, which is the one shape
 * `deviceIdOfKey` makes. Written as a count built from that constant rather than as a second `{32}`, so an id
 * that changes width changes one number and not two.
 */
const ID_IN_PATH = new RegExp("^[0-9a-f]{" + DEVICE_ID_HEX_DIGITS + "}$");

/**
 * THE SERVER A PATH BELOW `/server/` NAMES, or null when the path is not one: `/server/<id>`, `/server/<id>/session/x`.
 * The one routing key the relay, the tunnel and loombot's own markup all agree on, and the reader behind
 * `pathBelowDevice` and `deviceIdInUrl` below. It lives here, beside the other reader of the path form,
 * because BOTH ends of the tunnel need it: the socket's side takes the prefix off an ADDRESS before the
 * request crosses (`relay/peer_ws.ts`, since a socket never passes through a fetch), and the relay reads the
 * id back out of one (`idMismatch`, `loombot/relay.ts`). WHAT IT REPLACED: the old client's page read its own
 * address through a copy of this function, and both the page and the copy went on 2026-10-17.
 */
export function deviceInPath(pathname: string): string | null {
  if (!pathname.startsWith(SEAM.SERVER_MOUNT)) return null;
  // THE LENGTH OF THE MOUNT, NOT 3: it was `/d/` and is `/server/` (2026-11-16), and a slice of a number
  // that was right for one spelling is how a rename like this takes a machine offline for an afternoon.
  const rest = pathname.slice(SEAM.SERVER_MOUNT.length);
  const cut = rest.indexOf("/");
  const id = cut === -1 ? rest : rest.slice(0, cut);
  return id === "" ? null : id;
}

/**
 * WHAT THE MACHINE CALLS THE SAME ADDRESS: loombot has NO handling of `/server/<id>` at all (measured - not one
 * mention of the prefix in `loombot/`), so the prefix read out of the address is taken off before the request
 * crosses the tunnel. `/` is what a path that IS the device becomes, because that address names no page of
 * its own. A path that names no device is returned unchanged, so this is safe to apply to any address.
 */
export function pathBelowDevice(pathname: string): string {
  const device = deviceInPath(pathname);
  if (device === null) return pathname;
  const rest = pathname.slice(SEAM.SERVER_MOUNT.length + device.length);
  return rest === "" ? "/" : rest;
}

/** The id the URL's path names (lowercased, as the relay reads it), or null when it names none. */
export function deviceIdInUrl(url: string): string | null {
  let parts: string[];
  try {
    parts = new URL(url).pathname.split("/");
  } catch {
    return null;
  }
  if (parts.length >= 3 && parts[0] === "" && parts[1] === SEAM.SERVER_SEGMENT && parts[2] !== "") {
    return parts[2].toLowerCase();
  }
  return null;
}

/** `url` with the server named in its path replaced by `id`; a URL that names none gets `/server/<id>/device`. */
export function urlNaming(url: string, id: string): string {
  const parsed = new URL(url);
  const parts = parsed.pathname.split("/");
  if (deviceIdInUrl(url) !== null) {
    parts[2] = id;
    parsed.pathname = parts.join("/");
  } else {
    parsed.pathname = SEAM.SERVER_MOUNT + id + SEAM.DEVICE_PATH;
  }
  return parsed.toString();
}

/**
 * THE ID A STORED ADDRESS NAMES, UNDER WHATEVER MOUNT IT WEARS (2026-11-11).
 *
 * `deviceIdInUrl` above reads the CURRENT mount, which is what ROUTING needs and exactly what a credential
 * must not be read with: a credential file is written once and read for years, and the mount has been
 * renamed under it already (`/d/` -> `/server/`, 2026-11-16). MEASURED 2026-11-11: a machine's
 * `<scope>/.loom/relay.json` held `wss://relay.loombot.ai/d/<id>/device`, the dial went to a path the
 * deployment now 404s, every Connect on the owner's phone answered "that server is not connected to the relay",
 * and the repair was a person editing the file by hand. A reader that can only recognise its own spelling of
 * the mount is a reader that strands a machine on the day the seam moves.
 *
 * THE RULE IS THE ID'S SHAPE AND NOT A COUNT OF SEGMENTS: an id is `DEVICE_ID_HEX_DIGITS` lowercase hex
 * digits (`relay/admission.ts`), and the first path segment that is one is the device this address is about.
 * A mount of one segment, of two, or of a word nobody has chosen yet is read the same way - which is the
 * property a rename needs, and the reason this cannot be `deviceIdInUrl` with a second prefix.
 */
export function storedDeviceId(url: string): string | null {
  let parts: string[];
  try {
    parts = new URL(url).pathname.split("/");
  } catch {
    return null;
  }
  for (const part of parts) {
    const lowered = part.toLowerCase();
    if (ID_IN_PATH.test(lowered)) return lowered;
  }
  return null;
}

/**
 * THE ORIGIN OF A RELAY ADDRESS - `wss://relay.loombot.ai`, with no path - which is the half that says
 * WHICH DEPLOYMENT this machine is on. It cannot be derived from anything else, so it is the half a repair
 * keeps: a machine bound to a staging relay stays on it.
 */
export function relayOriginOf(url: string): string {
  return new URL(url).origin;
}

/**
 * THE ADDRESS A DEVICE DIALS, DERIVED RATHER THAN COPIED: `<origin><SERVER_MOUNT><id><DEVICE_PATH>`.
 *
 * THIS IS THE ONE PLACE THE FORM IS BUILT out of the seam's own words, and every writer and reader of a
 * relay address goes through it: the mint (`loombot/account.ts` `relaySectionFor`), the repair a Bind press
 * makes (`sectionForThisServer`), and the repair a READ makes (`loombot/relay.ts` `relayConfigOf`). A second
 * spelling of `<SERVER_MOUNT><id><DEVICE_PATH>` is how two of them come to disagree on the day the seam
 * moves - and that disagreement, not the string, is what took a machine offline.
 *
 * THE ORIGIN IS AN ARGUMENT AND NOT `relayOrigin()`: the deployment half comes from the file (at read and
 * repair time) or from the environment (at mint time), while everything after the host is derived.
 */
export function relayUrlFor(origin: string, id: string): string {
  return origin.replace(/\/+$/, "") + SEAM.SERVER_MOUNT + id + SEAM.DEVICE_PATH;
}

/**
 * `url` REPAIRED ONTO THE SEAM IT IS READ BY, or null when it names no device at all.
 *
 * WHAT IS KEPT AND WHAT IS DERIVED, because that is the whole of the fix: the ORIGIN is kept (which
 * deployment - nothing else on the machine knows it), the ID is kept (it is `H(key, port)`, and a reader
 * that invented one here would move a machine into a slot its account does not know), and the PATH is
 * DERIVED. So a mount that has been renamed, or a trailing segment that is not `DEVICE_PATH`, is repaired
 * rather than obeyed.
 *
 * NULL FOR A URL THAT NAMES NO DEVICE, which is an address this machine did not mint - a rig plants one and
 * a person may hand-write one. Repairing THAT would replace what somebody wrote with a device, which is the
 * rule this codebase refuses everywhere else; the dial's own check (`idMismatch`) reports it by name instead.
 */
export function repairedRelayUrl(url: string): string | null {
  const id = storedDeviceId(url);
  if (id === null) return null;
  return relayUrlFor(relayOriginOf(url), id);
}

/** What a URL and a key disagree about. */
export interface IdMismatch {
  /** The id the URL names, or null when it names none. */
  readonly named: string | null;
  /** The id the key belongs to: what the URL must name. */
  readonly belongs: string;
  /** The URL with the right id in it. */
  readonly corrected: string;
}

/**
 * Null when the URL names the server this key dials as ON `port`; otherwise what is wrong and the fix.
 *
 * THE PORT IS AN ARGUMENT BECAUSE THE ID IS A FUNCTION OF IT (2026-11-10): the same key on 7777 and on 7788
 * is two servers and two ids, so a URL that names one of them is a refusal for the other. The sentence a
 * person reads then carries the address the port really makes (`corrected`), which is why this file was
 * the right place for the check and not the dial-out.
 */
export async function idMismatch(
  url: string,
  deviceKey: Uint8Array,
  port: number,
): Promise<IdMismatch | null> {
  const named = deviceIdInUrl(url);
  const belongs = await deviceIdOfKey(deviceKey, port);
  if (named === belongs) return null;
  return { named, belongs, corrected: urlNaming(url, belongs) };
}
