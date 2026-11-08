import { b64urlEncode } from "../loombot/b64.ts";
import { DeviceRepo, devicesPath } from "../loombot/devices.ts";
import { SessionTable } from "../loombot/sessions.ts";
import { cookieName } from "../loombot/auth.ts";
import { signedBytes } from "../loombot/device_auth.ts";
import { scratchDir } from "./fixtures/scratch.ts";

/**
 * THE TABLES A TEST'S SERVER USES - AND WHY A COOKIE CAN NO LONGER BE MADE OUT OF THIN AIR (2026-10-05).
 *
 * Until the master key was deleted, a test could mint a usable cookie with no server at all: the cookie was a
 * signature over the token, so anyone holding the token could compute one. That went with the token. A session
 * is now an OPAQUE ID whose sha256 sits in a table, and an id exists only if something put it there - so an
 * authenticated request in a test has to come from a table the SERVER also holds.
 *
 * Hence this module exports the TABLES rather than a function that fabricates a cookie, and a test hands them
 * to `serveRegistry` (`{ ...AUTH }`). Two consequences worth knowing:
 *
 *   - every `authedFetch` mints a NEW session (that is what a device does - see `challengeRoute`), so a test
 *     that counts sessions sees one per request;
 *   - the device table backs onto a real file in a temp directory, because that is what the production path
 *     does and a test that skipped the file would not exercise `DeviceRepo`'s fail-closed reading.
 */
const ROOT = await scratchDir("loombot_authed_");
const DEVICES = await DeviceRepo.open(devicesPath(ROOT));
export const SESSIONS = new SessionTable();
export const AUTH = { devices: DEVICES, sessions: SESSIONS };

/**
 * The device every test's cookie belongs to. The REPO mints the id and validates the key; nothing here invents
 * either, which is the point: this is the same row a real enrollment would have written.
 */
const pair = await crypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  false,
  ["sign", "verify"],
);
const pub = b64urlEncode(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)));
const added = await DEVICES.add({ pub, label: "test device", at: 0 });
if (!added.ok) throw new Error("tests/authed.ts could not enroll its device: " + added.why);
export const DEVICE_ID = added.device.id;

/**
 * The cookie a paired browser would hold: the instance's name (`cookieName(scope)` - the name is scoped, the
 * session is not) and an opaque session id minted in the table the server reads.
 */
export async function sessionCookie(scope: string): Promise<string> {
  const { id } = await SESSIONS.mint(DEVICE_ID);
  return cookieName(scope) + "=" + id;
}

/** A fetch that carries the session cookie, exactly as a browser's would. */
export async function authedFetch(
  url: string,
  scope: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("cookie", await sessionCookie(scope));
  return fetch(url, { ...init, headers });
}

/** A socket that carries the session cookie, exactly as a browser's would. */
export async function authedSocket(url: string, scope: string): Promise<WebSocket> {
  // deno-lint-ignore no-explicit-any
  const C = WebSocket as any;
  return new C(url, { headers: { cookie: await sessionCookie(scope) } }) as WebSocket;
}
/**
 * Resolve when the socket OPENS, and reject after `ms` instead of hanging forever.
 *
 * Written after a bare `new Promise((r) => ws.addEventListener("open", r))` cost four minutes of a gate run:
 * a helper that forgot the cookie made every handshake a 401, and a 401 upgrade looks exactly like a slow
 * one — the socket simply never opens. Deno's test runner has no default timeout, so the suite sat there
 * printing "has been running for over 4m" instead of naming the problem.
 *
 * Five seconds is far above a loopback handshake (milliseconds) and far below anyone's patience.
 */
export function opened(ws: WebSocket, ms = 5_000): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(
          new Error(
            `socket never opened within ${ms}ms — a REFUSED handshake (401?) looks like this`,
          ),
        ),
      ms,
    );
    // Both listeners clear the timer: a pending one would outlive the test and Deno reports that as a leak,
    // which would turn this safety net into a different kind of failure.
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("socket ERRORED before opening — a refused handshake does this"));
    }, { once: true });
  });
}

/**
 * A DEVICE THAT CAN SIGN IN TO A SERVER THIS PROCESS DID NOT START (2026-10-05).
 *
 * Every `authedFetch` above works because the server was handed the SAME table objects (`{ ...AUTH }`). A
 * spawned loombot (`tests/loombot_close_test.ts`, `tests/loombot_scope_test.ts`) has its own, and there is exactly
 * one way in that needs nobody at the keyboard: THE DEVICE FILE. So a test that needs to be authenticated
 * against a child process writes our public key into that process's table BEFORE it starts (`serve.ts` reads
 * `devicesPath(home)`), and then signs a challenge for a session - the flow `loom-hq/docs/remote-access.md` 7.4d
 * describes, exercised rather than assumed.
 *
 * The pairing CODE cannot do this: it is printed to a terminal, and a spawned loombot has none.
 */
export async function enrollDeviceAt(scope: string): Promise<string> {
  const repo = await DeviceRepo.open(devicesPath(scope));
  const added = await repo.add({ pub, label: "test device", at: 0 });
  if (!added.ok) throw new Error("could not enroll the test device in " + scope + ": " + added.why);
  return added.device.id;
}

/**
 * Sign one challenge for a device that server already knows, and keep the cookie that comes back.
 *
 * Two round trips rather than one, because that is the protocol: a nonce is minted to be spent, and the
 * signature covers `signedBytes(id, nonce)` exactly (`device_auth.ts`).
 */
export async function signIn(base: string, deviceId: string): Promise<string> {
  const root = base.replace(/\/$/, "");
  const call = (path: string, body: unknown) =>
    fetch(root + "/pairing/" + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const challenge = await call("challenge", { id: deviceId });
  if (challenge.status !== 200) {
    throw new Error("challenge refused: " + challenge.status + " " + await challenge.text());
  }
  const { nonce } = await challenge.json() as { nonce: string };
  const sig = b64urlEncode(
    new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        pair.privateKey,
        signedBytes(deviceId, nonce),
      ),
    ),
  );
  const session = await call("session", { id: deviceId, nonce, sig });
  const set = session.headers.getSetCookie();
  if (set.length === 0) {
    throw new Error("no session cookie: " + session.status + " " + await session.text());
  }
  return set[0].split(";")[0];
}
