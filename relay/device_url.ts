// WHAT A RELAY URL SAYS ABOUT WHICH DEVICE IT IS FOR, and whether the key in hand is that device's.
//
// A device's id is a function of its key (`relay/admission.ts`), and the id is also written in the URL a
// person copies into loomd's config and into the phone. Those two are typed by hand, so they can disagree,
// and a relay that refuses the stranger this makes answers 403 - which the WebSocket API reports only as
// close code 1006. This is the one place that can say what is wrong in words, so both ends ask it BEFORE
// they dial.
//
// ONLY THE PATH FORM, `/d/<id>/...`, because it is the one a person writes (`relay/peer/main.ts` says why
// the name is not the carrier). A URL that names no device in its path is reported as naming none; there is
// no guessing an id out of the host.
import { deviceIdOfKey } from "./admission.ts";

/** The id the URL's path names (lowercased, as the relay reads it), or null when it names none. */
export function deviceIdInUrl(url: string): string | null {
  let parts: string[];
  try {
    parts = new URL(url).pathname.split("/");
  } catch {
    return null;
  }
  if (parts.length >= 3 && parts[0] === "" && parts[1] === "d" && parts[2] !== "") {
    return parts[2].toLowerCase();
  }
  return null;
}

/** `url` with the device named in its path replaced by `id`; a URL that names none gets `/d/<id>/device`. */
export function urlNaming(url: string, id: string): string {
  const parsed = new URL(url);
  const parts = parsed.pathname.split("/");
  if (deviceIdInUrl(url) !== null) {
    parts[2] = id;
    parsed.pathname = parts.join("/");
  } else {
    parsed.pathname = "/d/" + id + "/device";
  }
  return parsed.toString();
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

/** Null when the URL names the device that holds `deviceKey`; otherwise what is wrong and the fix. */
export async function idMismatch(url: string, deviceKey: Uint8Array): Promise<IdMismatch | null> {
  const named = deviceIdInUrl(url);
  const belongs = await deviceIdOfKey(deviceKey);
  if (named === belongs) return null;
  return { named, belongs, corrected: urlNaming(url, belongs) };
}
