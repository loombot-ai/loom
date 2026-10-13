// THE WORKER: THE EDGE, AND IT IS FIVE DECISIONS WIDE.
//
// Everything an ordinary request meets happens here, before any object exists: a URL that names no device is
// a 404, a request that is not a WebSocket upgrade is a 426, and a handshake that does not hold the
// device's key is a 403. All three are cheap and all three are SILENT about the request - the refusal body
// is a sentence about the relay, never the URL or the header back (see `say.ts`).
//
// ADMISSION IS DECIDED HERE AND NOT IN THE OBJECT, for one reason: a stranger who is refused must cost
// nothing. `env.RELAY_DEVICE.get(...)` is what wakes an object, so the check sits in front of it and a
// request for a made-up id is one hash and a 403, with no object created, woken or billed.
//
// TWO CREDENTIALS, ONE DOOR EACH, and that is the whole split below. The device's own path
// (`/d/<id>/device`) is UNCHANGED: it proves it holds the device key (`admits`, `relay/admission.ts`) and
// offers a MACHINE lease. EVERY OTHER PATH IS A PHONE'S, and a phone proves itself with a CLIENT lease -
// signed by the same account key under its own prefix, naming the device in the path - so a phone no longer
// needs the device key, and the device key never leaves the machine. `relay/lease.ts` is both formats, and
// this file only decides which one a path asks for.
//
// What is left is a handshake from a holder of the key, and it is routed by ONE lookup:
// `idFromName(deviceId)`. That IS the routing table - there is no index, no registry and no row anywhere
// that says which device is connected, or which ids exist, because the answer to the first question lives in
// one object's socket list and the second has no answer: an id is valid when a key makes it. A device that
// is not dialled in is still a valid name with an object behind it; the object is what says "no device
// here" (503), since the edge cannot know it without asking.
import { admits } from "../admission.ts";
import { isDevicePath, isUpgrade, routeOf } from "./routing.ts";
import { clientLeaseOffered, leaseOffered, verifyClientLease, verifyLease } from "../lease.ts";
import { note, refusal } from "./say.ts";
import type { RelayEnv } from "./workerd.ts";

// The class the `[[durable_objects.bindings]]` migration names. A Worker that does not export it fails to
// deploy rather than failing at the first connection.
export { RelayDevice } from "./object.ts";

export default {
  async fetch(request: Request, env: RelayEnv): Promise<Response> {
    const route = routeOf(new URL(request.url));
    if (route === null) {
      note("refused NOT_A_DEVICE_URL");
      return refusal(404, "this relay routes by device id and this URL names none");
    }
    if (!isUpgrade(request.headers)) {
      note("refused NOT_AN_UPGRADE");
      return refusal(426, "this relay moves WebSockets only");
    }
    // THE DEVICE'S DOOR, and NOTHING BELOW THIS CHANGED with the arrival of client leases: missing,
    // malformed, another device's and two tokens are ONE answer, so a refusal is not a question anyone can
    // probe. The body names the rule and quotes nothing the client sent.
    const protocols = request.headers.get("sec-websocket-protocol");
    if (isDevicePath(route.path)) {
      if (!await admits(route.id, protocols)) {
        note("refused NOT_ADMITTED");
        return refusal(403, "this relay admits only holders of the device's key");
      }
      // ENTITLEMENT, AND IT SITS HERE FOR THE SAME REASON ADMISSION DOES: `env.RELAY_DEVICE.get(...)` is
      // what wakes an object, so a device with no lease must cost nothing - one offline signature check and
      // a 403, with the object never created, woken or billed.
      //
      // THIS REFUSAL IS ALLOWED TO SAY MORE THAN THE ONE ABOVE, and that asymmetry is deliberate: a caller
      // that reached this line has ALREADY PROVED IT HOLDS THE DEVICE KEY, so telling it "no subscription
      // for this device" tells a stranger nothing - it is a sentence for the person holding the phone, who
      // otherwise sees only "cannot connect" and has nothing to act on. The body still quotes nothing.
      if (!await verifyLease(env.LEASE_PUBLIC_KEY, leaseOffered(protocols), route.id, Date.now())) {
        note("refused NOT_ENTITLED");
        return refusal(403, "this device has no relay subscription");
      }
      return env.RELAY_DEVICE.get(env.RELAY_DEVICE.idFromName(route.id)).fetch(request);
    }
    // EVERY OTHER PATH IS A PHONE'S, and ONE check admits it: a client lease, signed for THIS device, that
    // has not run out. There is no admission token to look for and no device key to derive one from - the
    // phone never had to hold it - and the sentence below is the only thing a refused phone is told.
    //
    // A REVOKED PHONE IS REFUSED BY EXPIRY AND NOT BY A LOOKUP: the account stops renewing the `clientId`,
    // so the lease in the phone's hand runs out - minutes later - and this line is what it meets.
    if (
      !await verifyClientLease(
        env.LEASE_PUBLIC_KEY,
        clientLeaseOffered(protocols),
        route.id,
        Date.now(),
      )
    ) {
      note("refused NOT_ENTITLED");
      return refusal(403, "this phone has no client lease for this device");
    }
    return env.RELAY_DEVICE.get(env.RELAY_DEVICE.idFromName(route.id)).fetch(request);
  },
};
