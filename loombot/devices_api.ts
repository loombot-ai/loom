// WHAT HAS PAIRED WITH THIS MACHINE, AND HOW TO TAKE ONE BACK: three routes, no page.
//
// WHY A MODULE OF ITS OWN. `routes.ts` is loombot's dispatch - one long chain of ifs that knows the panel, the
// sockets and the apps. This is a surface with invariants of its own (nothing here ever returns the public
// half of a device, and a revocation has to land in THREE places to mean anything) and a test that wants to
// drive it over a real port without a browser. It is mounted from `routes.ts` AFTER the cookie guard, like
// every other route that is about THIS MACHINE rather than about one session.
//
// THE THREE ROUTES, page-agnostic, so the surface can move later:
//
//   GET  /apis/devices             what has paired: every row the table has ever held, which one is asking, and
//                             how many are still live
//   POST /apis/devices/revoke      {id} -> that device is gone, and the sessions it holds with it
//   POST /apis/devices/revoke-all  every live device gone in one press, the asking one included
//
// EVERY ANSWER TO A WRITE CARRIES THE STATE THE WRITE LEFT, AND SO DOES A REFUSAL ABOUT A DEVICE (a revoke of
// something already gone is the ordinary two-tab race, and the tab that asked is holding rows this server no
// longer has). The page therefore never guesses what is left, and never has to ask a second question to find
// out that it was wrong.
//
// THE PAGE IS /settings/devices AND THESE ARE NOT UNDER IT, deliberately: a page is one caller of these, and
// the split is the one `provider_api.ts` already made (/provider beside /settings). It is also what makes
// 'revoke' testable as an HTTP fact rather than as a button.
//
// --- WHAT A REVOCATION IS, AND THE THREE PLACES IT HAS TO LAND -----------------------------------------
//
// loom-hq/docs/remote-access.md 7.6: "any authenticated device may see and revoke, and revoking yourself is logging
// out". This is the code that had never caught up with it. A revocation is one field in one row
// (`devices.ts` writes `revokedAt`, it does not delete the row: "which devices have there ever been" is the
// question asked AFTER a phone is lost), and it takes effect because of where the authority is:
//
//   1. THE TABLE IS THE AUTHORITY, AND THE GUARD READS IT PER REQUEST. `auth.ts` `check` resolves the
//      session, then asks `devices.live(held.deviceId)`, and `DeviceRepo` holds this process's copy of the
//      file - so the write in `revoke` IS the answer the next request gets. No restart, no cache to
//      invalidate, nothing to expire: the same process refuses that device on its next request.
//   2. THE SESSIONS IT IS HOLDING GO IN THE SAME ACT (`SessionTable.revokeDevice`). Strictly this is
//      redundant - the guard would refuse each of them anyway, because it checks the device and not just the
//      id - and it is kept for the reason 'immediate' is the word in the doc: the table should not go on
//      holding sessions nothing can ever use, and 'the session is gone' is then true in the one place that
//      could otherwise report it as live.
//   3. `revoke-all` DROPS EVERY SESSION INCLUDING THE ASKING ONE. Revoking everything means everything,
//      and the page's confirmation says so: this page stops working, and the terminal's own code is how a
//      device comes back (7.6: running out of devices is not a dead end, because a code is always mintable
//      on the terminal loombot is running in).
//
//   4. **AND A REVOCATION THAT WAS NOT WRITTEN IS NOT A REVOCATION.** `devices.ts` writes the file before it
//      lets the copy the guard reads follow it, so a table that will not take the write leaves the device
//      PAIRED - and both writes below answer that as a REFUSAL, with the list, rather than as a success. A
//      device drawn as revoked that the next start hands back is the exact failure revocation exists to
//      prevent (and the button that did it is the one a person presses when a phone is gone).
//
// AND WHAT IT IS NOT, because the page has to say this: IT DOES NOT UNDO REACHABILITY. The relay half does
// not exist yet (tracking:relay), so there is nothing here that could. This revokes a
// KEY - a row in this machine's table - and a person must not read that as having taken back access to a
// MACHINE. The sheet's own words are in `shared/settings_view.ts` (DEVICE_SECTION), beside the control that
// does it.
//
// --- WHAT TRAVELS ---------------------------------------------------------------------------------------
//
// NO KEY, AND NOT EVEN THE PUBLIC ONE. Every field of a row is named one by one below, exactly as
// `provider_api.ts` names its own, so a field added to `Device` later cannot start travelling by accident.
// `pub` is public by construction and it is still not sent: the page has no use for a key it cannot use, and
// a device is identified to a person by its label, its id and its dates - which is what 7.6 asks the panel to
// show. (`loom-hq/docs/remote-access.md` 7.8 item 6 asserts the FILE holds no secret; this is the same property one
// layer out.)
//
// AN UNREADABLE TABLE IS NOT REPRESENTED HERE, and that is not an omission: `check` refuses EVERY device
// credential while the table cannot be read (`devices.ts`), so the session that would have loaded this page
// is itself refused. There is no state to draw — which is the fail-closed direction working, not a gap.
import { type DeviceRepo, isLive } from "./devices.ts";
import type { SessionTable } from "./sessions.ts";
import { unauthorized } from "./auth.ts";

/**
 * ONE DEVICE AS THE PAGE SEES IT. The identity, the dates and the verdict - never a credential.
 *
 * `live` IS THE SERVER'S OWN ANSWER and not something the page re-derives from `revokedAt`: whether this
 * machine still accepts a device is the one fact the button under this row is about, and it is answered by
 * the same function the guard answers with (`isLive`). A page that decided it for itself would be a second
 * answer to 'is this device allowed', which is the kind of pair that drifts.
 */
export interface DeviceRow {
  id: string;
  label: string;
  createdAt: number;
  lastSeenAt: number;
  lastIp?: string;
  /** null while this machine still accepts it; the moment it was revoked otherwise. */
  revokedAt: number | null;
  /** FALSE MEANS THE GUARD REFUSES IT NOW - including the device asking for this list. */
  live: boolean;
  /** THE DEVICE MAKING THIS REQUEST. Marked on screen in words as well as in colour (7.6). */
  current: boolean;
}

export interface DevicesState {
  ok: true;
  /** Live first, then revoked; newest pairing first inside each group. The page draws them in this order. */
  devices: DeviceRow[];
  /** How many the guard would still accept: 'revoke all' is a control for a number, and 0 disables it. */
  live: number;
}

/**
 * WHAT THE ROUTE NEEDS. `who` is handed in rather than re-derived here: 'which device is this' is
 * `auth.ts`'s question (`deviceOf`) and it is the same one the guard asked - a module that read the cookie
 * itself would be the second implementation of the authentication rule this repo has exactly one of. It
 * answers an ID because that is all this surface needs of a device: everything it returns comes from the
 * TABLE, so there is no path here on which a credential is held.
 */
export interface DevicesApiOpts {
  devices: DeviceRepo;
  sessions: SessionTable;
  /** The id of the device behind a request, or undefined. `routes.ts` binds this to `auth.ts` `deviceOf`. */
  who: (req: Request) => Promise<string | undefined>;
  /**
   * WHETHER THIS REQUEST CAME DOWN THIS MACHINE'S RELAY LINK (`auth.ts` `viaRelay`), bound by `routes.ts`
   * to the same mark the guard reads. A PHONE THAT CAME THAT WAY HAS NO SESSION AND NO ROW: it holds no
   * keypair, so it can never be `who`, and the account-signed client lease the relay's edge verified (and
   * the guard has already accepted) is the whole of its credential.
   *
   * OMITTED, NOBODY IS RELAY-AUTHORIZED, which is what every direct caller of this module wants - a test
   * drives these routes with `who` alone, and a surface that admitted a caller with no device because a
   * field was left out would be the fail-open direction.
   */
  viaRelay?: (req: Request) => boolean;
  /** The clock, one reading per answer. Injected so a test can revoke at a known time. */
  now?: () => number;
}

export interface DevicesApi {
  (req: Request, url: URL): Promise<Response | null>;
}

/** The paths this module owns. Named here so the handler, the 405 and the doc comment cannot disagree. */
export const DEVICES_PATHS = [
  "/apis/devices",
  "/apis/devices/revoke",
  "/apis/devices/revoke-all",
] as const;

export function devicesApi(o: DevicesApiOpts): DevicesApi {
  const now = o.now ?? (() => Date.now());

  /**
   * THE LIST, the one projection both GET /apis/devices and every write's answer use - so a revoke and a load
   * cannot disagree about what is left.
   */
  function state(at: number, current: string | undefined): DevicesState {
    const rows: DeviceRow[] = [];
    for (const d of o.devices.list()) {
      rows.push({
        id: d.id,
        label: d.label,
        createdAt: d.createdAt,
        lastSeenAt: d.lastSeenAt,
        ...(d.lastIp === undefined ? {} : { lastIp: d.lastIp }),
        revokedAt: d.revokedAt,
        live: isLive(d, at),
        current: d.id === current,
      });
    }
    // LIVE FIRST, then newest pairing first inside each group. Not a cosmetic order: the reason to open this
    // page is a device you want to revoke, and the revoked rows are the record you read afterwards.
    rows.sort((a, b) => (a.live === b.live ? b.createdAt - a.createdAt : a.live ? -1 : 1));
    return { ok: true, devices: rows, live: rows.filter((r) => r.live).length };
  }

  /**
   * Revoke ONE. The write lands in the table first (that is the authority) and the sessions after it.
   *
   * `you` IS IN THE ANSWER because revoking the device you are asking from is ALLOWED and has a consequence
   * the page must say out loud: this session is over, the page's next request is refused, and a fresh code on
   * the terminal is how it comes back. The state is built from the table AFTER the write, so the row that was
   * revoked is drawn as revoked in the very answer that revoked it.
   */
  async function revokeOne(req: Request, at: number, me: string | undefined): Promise<Response> {
    const id = text((await jsonBody(req))?.id);
    if (!id) return refused(400, "id is required: the device to revoke");
    const revoked = await o.devices.revoke(id, at);
    if (!revoked) return revokedNothing(id, at, me);
    const dropped = o.sessions.revokeDevice(id);
    return Response.json({
      ok: true,
      revoked: 1,
      sessions: dropped,
      you: id === me,
      state: state(at, me),
    });
  }

  /**
   * WHY A REVOCATION TOOK NOTHING AWAY, ASKED OF THE TABLE RATHER THAN GUESSED AT.
   *
   * `devices.revoke` answers whether the revocation was RECORDED, and the two ways it records nothing look
   * identical from there: the id was not live, or the table would not take the write at all. They are not the
   * same thing to the person pressing - the first is a second tab that got there a moment earlier, the second
   * is a device that is STILL PAIRED while the button says revoke - so they are not the same answer.
   *
   * **BOTH CARRY THE LIST**, and not as a courtesy: a refusal is exactly the moment a page should stop
   * believing rows it is drawing, and the only moment it can learn it was wrong.
   */
  // `me` IS UNDEFINED FOR A CALLER THAT CAME DOWN THE RELAY (`viaRelay`): a phone holds no keypair, so no
  // row here is it, and nothing in these answers depends on one being found.
  function revokedNothing(id: string, at: number, me: string | undefined): Response {
    const row = o.devices.list().find((d) => d.id === id);
    if (row === undefined || !isLive(row, at)) {
      return refused(404, "no live device with that id", state(at, me));
    }
    return refused(
      500,
      "the device table could not be written, so this device is still paired",
      state(at, me),
    );
  }

  /**
   * Revoke EVERY LIVE DEVICE, in one press, with no undo - which is why the page asks first and says what it
   * costs. Includes the asking device, on purpose (see the header): 'revoke all' that quietly spared the one
   * in your hand would be the worst of both, because the device you were using your own session on would be
   * the one you could not take back from it.
   */
  async function revokeEvery(at: number, me: string | undefined): Promise<Response> {
    const revoked = await o.devices.revokeAll(at);
    // THE 0 THAT MEANS NOTHING WAS RECORDED IS NOT THE 0 THAT MEANS NOTHING WAS LIVE, and the table says
    // which one this is. It must not fall through to the sessions: "revoke all" that ended every session
    // while leaving every device paired would be logged out with nothing taken back - the one answer this
    // surface must never give, and the exact shape of a failure nobody would notice until a restart.
    if (revoked === 0 && state(at, me).live > 0) {
      return refused(
        500,
        "the device table could not be written, so no device was revoked",
        state(at, me),
      );
    }
    const dropped = o.sessions.revokeAll();
    return Response.json({
      ok: true,
      revoked,
      sessions: dropped,
      state: state(at, me),
    });
  }

  const handler = async (req: Request, url: URL): Promise<Response | null> => {
    const p = url.pathname;
    if (!(DEVICES_PATHS as readonly string[]).includes(p)) return null;
    const at = now();
    // THE GUARD HAS ALREADY ANSWERED THIS for every route below, and it is asked again rather than assumed:
    // these routes are mounted in one place and a second mount, a reorder or a test that calls the handler
    // directly must not become an unauthenticated way to read the machine's device table or empty it.
    const me = await o.who(req);
    // **A CALLER WITH NO DEVICE IS NOT A CALLER WITH NOTHING, WHEN IT CAME THROUGH THE RELAY.** The panel
    // reads this list on a phone too, and that phone is authorized by a mark the guard has already
    // accepted rather than by a cookie: it has no row here (a phone holds no keypair), so `me` is undefined
    // for every request it makes, and answering 401 would be the panel sending ITSELF to the door
    // (`client/panel.js` `authedFetch` -> `leaveForDoor`) - which is the one failure this whole change
    // exists to stop. Nothing about the answer changes: no row is marked `current`, because none of them
    // is this caller.
    if (me === undefined && !(o.viaRelay?.(req) ?? false)) return unauthorized();
    if (p === "/apis/devices" && req.method === "GET") return Response.json(state(at, me));
    if (p === "/apis/devices/revoke" && req.method === "POST") return await revokeOne(req, at, me);
    if (p === "/apis/devices/revoke-all" && req.method === "POST") return await revokeEvery(at, me);
    return Response.json({ ok: false, reason: req.method + " is not a method of " + p }, {
      status: 405,
    });
  };
  return handler;
}

/**
 * One refusal shape for every write: the reason a person can act on, the status a client can branch on, and -
 * when the refusal is about a device rather than about the request - the state, so a page holding stale rows
 * can redraw from the same answer that refused it.
 */
function refused(status: number, reason: string, state?: DevicesState): Response {
  return Response.json(
    state === undefined ? { ok: false, reason } : { ok: false, reason, state },
    { status },
  );
}

/** The JSON body as an object, or null - and never echoed, whatever it contains. */
async function jsonBody(req: Request): Promise<Record<string, unknown> | null> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    // NO BODY AT ALL IS NOT AN ERROR HERE: revoke-all carries nothing, and a malformed body has already
    // failed the one field this module reads (text() below answers undefined for it either way).
    return null;
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

/** A trimmed, non-empty string from a request body, or undefined. The one coercion the id goes through. */
function text(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}
