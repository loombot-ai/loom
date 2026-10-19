// LOOMD DIALS OUT. This is the file that turns the machine config into a live link to the relay.
//
// THE TRIGGER IS A CONFIG VALUE, NOT A FLAG - A WORKDIR'S, NOT THE MACHINE'S (2026-10-18, card
// t20261018-201256-0912): one workdir is one device, and its section is `<scope>/.loom/relay.json`. A
// workdir that is not registered has no section, and loomd dials nothing: that is the whole of the switch,
// and there is no --relay - the fact is who THIS WORKDIR answers to, which no command line decides.
//
// AND NOTHING HERE EVER CREATES ONE (2026-10-19). A workdir that has never bound gets its section from
// `account.ts` `relaySectionFor`, which the panel's Bind and `loom account login` call - so a boot still
// mints nothing and an absent section still dials nothing.
//
// THE ADDRESS IS LOGGED IN ONE PLACE ONLY: the line that refuses to dial because the id in it is not this key's
// (below). Every other line this file and the client emit is built from a code, a stream id and a count, so a
// device id, a key, a token, a nonce or a payload cannot appear in loomd's log even when the peer sends all
// of them. The refusal line is the exception because it is the only way a person is told what to type: a
// relay that rejects a stranger answers 403, and the WebSocket API reports that as nothing but code 1006.
// It carries two ids and a URL, which are not secrets, and never the key or the token made from it.
//
// THE DEVICE OFFERS ITS ADMISSION TOKEN on every dial (`relay/admission.ts`), worked out once from the key
// before the first one: the key does not change while loomd runs.
//
// THE REQUESTS GO TO LOOMD'S OWN DOOR. `loopbackDoor` sends a relayed request back over loopback into the
// server this process already runs, so the authorisation rules are not re-implemented and cannot drift:
// the cookie guard, the device check and every route are the same ones a tunnel's request meets. loomd
// declares the relay's host to itself from its own `relay.url` (`serve.ts`), not from anything the relay
// says, which is what makes the phone's Origin - the relay's own host - an accepted one (`auth.ts`
// accepts a DECLARED name).
import { readRelaySection, type RelayConfig, relayPathOf } from "../loom/providers/config.ts";
import { b64urlDecode } from "./b64.ts";
import { admissionProtocols, admissionToken, deviceIdOfKey } from "../relay/admission.ts";
import { usableLease } from "../relay/lease.ts";
import { RelayClient, type RelayConnection, type RelayTransport } from "../relay/client.ts";
import { hkdfKey, runtimeAead } from "../relay/crypto.ts";
import { deviceSessions } from "../relay/device.ts";
import { idMismatch } from "../relay/device_url.ts";
import { loopbackDoor, StreamDoor, type TunnelStamp } from "../relay/door.ts";

/** How often the caller's one timer runs. A second is the granularity of both the heartbeat and the retry. */
export const RELAY_TICK_MS = 1000;

/**
 * THE RELAY THIS MACHINE IS REGISTERED WITH, or null when it is not registered.
 *
 * A malformed file THROWS, like every other read of the machine config; the caller is `main`, which already
 * says a broken file is a warning and not a refusal to boot - a daemon that would not start is a daemon with
 * no page to fix itself from.
 */
export function relayConfigOf(opts: { scope: string }): RelayConfig | null {
  return readRelaySection(relayPathOf(opts.scope));
}

/** The socket underneath: a WebSocket, because the design picked the least effortful transport (relay.md 4). */
function connectionFor(ws: WebSocket): RelayConnection {
  return {
    send: (data) => ws.send(data),
    close: () => ws.close(),
  };
}

/**
 * One dial per attempt, with the socket's events pushed at the client rather than pulled by it.
 *
 * The protocols are offered as given. A relay that does not echo one fails the handshake on this side, and
 * a relay that refuses this device answers 403: both look like a socket that closed without opening, which
 * is all the WebSocket API will say, so the reason is in the relay's response and not here.
 */
export function webSocketTransport(): RelayTransport {
  return {
    dial(url, protocols, events) {
      let ws: WebSocket;
      try {
        ws = new WebSocket(url, [...protocols]);
      } catch {
        // A URL the runtime refuses is a failed dial, and the backoff owns what happens next.
        events.closed();
        return;
      }
      ws.binaryType = "arraybuffer";
      ws.onopen = () => events.open(connectionFor(ws));
      ws.onmessage = (event) =>
        events.message(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
      ws.onclose = (event) => events.closed(event.code, event.reason);
      // `onerror` is not an event the client acts on: a failed socket is always followed by a close, and
      // acting on both would count one failure twice and double the backoff.
    },
  };
}

export interface RelayHandle {
  /** Stop the timer and the link. Idempotent. */
  stop(): void;
  /** The link itself, for a caller that wants to know the state. */
  readonly client: RelayClient;
}

export interface StartRelayOptions {
  config: RelayConfig;
  /**
   * THE DEVICE'S LEASE, exactly as the local issuer printed it, or absent - and ABSENT IS THE HONEST STATE
   * of a machine with no subscription. The relay refuses such a device, so the log says so ONCE and with
   * what to do about it, rather than letting a person watch a link that retries in silence.
   *
   * A lease that has run out, or that names another device, is treated as absent. That check is HERE and not
   * at the relay because this side needs no public key to make it: `parseLease` reads the statement.
   */
  lease?: string | null;
  /** The port loomd's own door is bound to; a relayed request is handed back to it over loopback. */
  port: number;
  /**
   * THE MARK EVERY RELAYED REQUEST CARRIES INTO THAT DOOR (`relay/door.ts` `TunnelStamp`), minted once per
   * process by `serve.ts` and handed to the routes' own box as well, so the guard and the door cannot
   * disagree about it. It is the DOOR's to write and nobody else's, which is the whole of why it is a fact
   * rather than a claim: see `auth.ts` `viaRelay`.
   */
  stamp?: TunnelStamp;
  log?: (line: string) => void;
  /** Injected by a test; the real WebSocket otherwise. */
  transport?: RelayTransport;
  /** Injected by a test; a second otherwise. */
  tickMs?: number;
  /** Injected by a test; the real clock otherwise. */
  now?: () => number;
}

/**
 * START THE LINK, or null when it must not start. It owns one timer and one client, and it dials at once
 * rather than waiting for the first tick: a machine that has just started and has a relay is a machine that
 * wants to be reachable now.
 *
 * NULL IS A MACHINE THAT MUST NOT DIAL, for one of TWO reasons, each said once in the log: the url names
 * the wrong device (a relay would refuse the connection and loomd would retry forever while saying nothing a
 * person could act on, so the check is here, before any socket exists), or this machine has NO USABLE LEASE.
 * A failure to dial is not a null: the backoff owns that.
 * the one this machine's key makes; a relay would refuse the connection and loomd would retry it forever
 * while saying nothing a person could act on, so the check is here, before any socket exists. A failure to
 * dial is not a null: the backoff owns that.
 */
export async function startRelay(opts: StartRelayOptions): Promise<RelayHandle | null> {
  const log = opts.log ?? ((line: string) => console.error("[loomd] relay: " + line));
  const deviceKey = b64urlDecode(opts.config.deviceKey);
  const wrong = await idMismatch(opts.config.url, deviceKey);
  if (wrong !== null) {
    log(
      "not dialling - relay.url names device " + (wrong.named ?? "(none)") +
        " but this key belongs to device " + wrong.belongs + "; set relay.url to " +
        wrong.corrected,
    );
    return null;
  }
  const lease = usableLease(
    opts.lease ?? null,
    await deviceIdOfKey(deviceKey),
    opts.now?.() ?? Date.now(),
  );
  if (lease === null) {
    log(
      opts.lease
        ? "this machine has a lease on file but it is expired or names another device - the relay will refuse until a new one is issued"
        : "no relay lease on this machine - the relay will refuse it until one is issued",
    );
    // **AND NO DIAL** (Xiaohu, 2026-10-12: the relay is off until the machine is signed in). A machine with a
    // relay section and no usable lease USED TO dial anyway and be refused - a log line and a mystery. Nothing
    // is lost by not dialling: the relay can do nothing for a machine it will refuse, and the sentence above is
    // the whole diagnosis. A lease arrives from the panel's Sign in, or from `loom account login`.
    return null;
  }
  const protocols = admissionProtocols(await admissionToken(deviceKey), lease);
  // ONE loopback door, and a StreamDoor for each browser: the door is stateless and shared, while a
  // StreamDoor keeps what it is serving by stream id, and every browser's session numbers its streams again.
  const loopback = loopbackDoor(opts.port, { stamp: opts.stamp });
  const client = new RelayClient({
    url: opts.config.url,
    transport: opts.transport ?? webSocketTransport(),
    protocols,
    session: deviceSessions({
      aead: runtimeAead(),
      deriveKey: hkdfKey,
      deviceKey,
    }),
    handler: () => new StreamDoor({ door: loopback, log }),
    log,
    now: opts.now,
  });
  const timer = setInterval(() => client.tick(), opts.tickMs ?? RELAY_TICK_MS);
  client.connect();
  return {
    client,
    stop() {
      clearInterval(timer);
      client.stop();
    },
  };
}
