/**
 * THE PHONE'S TEST RIG, SHARED BY THE TWO FILES THAT NEED IT.
 *
 * `relay_peer_test.ts` drives the LINK (the handshake, the reconnects and the refusals) and
 * `relay_peer_http_test.ts` drives the TUNNEL over it (one stream, one HTTP exchange). Both need the same
 * three things, and a second copy of them is how the two files would drift about which end speaks first:
 *
 *   1. a PIPE, which is what the relay is from either end's point of view - bytes in, bytes out, one message
 *      each way, and a socket that can simply end;
 *   2. a DEVICE, which is a REAL session and a REAL seam (`deviceSessions` + `RelayStreams`) rather than a
 *      fixture's idea of the protocol, so the frames and the counters are the ones loombot really sends;
 *   3. a RIG, which is the {@link PeerClient} under test wired to both, with a clock the test moves by hand.
 *
 * NOTHING HERE SLEEPS OR OPENS A SOCKET, which is what makes "the relay restarted", "the phone slept" and
 * "the hello was replayed" sequences a test can run in microseconds.
 */
import {
  PeerClient,
  type PeerConnection,
  type PeerSocketEvents,
  type PeerTransport,
} from "../../relay/peer.ts";
import { peerSessions } from "../../relay/peer.ts";
import { browserAead, browserKeyFromTranscript } from "../../relay/peer_crypto.ts";
import { hkdfKey, runtimeAead } from "../../relay/crypto.ts";
import { type DeviceSession, deviceSessions } from "../../relay/device.ts";
import { RelayStreams, type StreamHandler } from "../../relay/stream.ts";
import { numberMessage, type RelayProtocolError } from "../../relay/protocol.ts";
import { admissionFor, countingBytes, RIG_PORT } from "./relay_fakes.ts";
// AND THE PORT IT IS DERIVED FOR IS RE-EXPORTED, so a test that has to derive the same id itself
// (`browserDeviceIdOfKey`) cannot pick a different number and measure its own mismatch (2026-11-10).
export { RIG_PORT };

/** The key this phone pinned when it was paired. The whole of identity here. */
export const DEVICE_KEY = new Uint8Array(32).fill(7);

/** What that key makes: the id, the token and the protocols this phone must offer. */
export const ADMISSION = await admissionFor(DEVICE_KEY, RIG_PORT);

/** Where this phone's tunnel points. The device id is in the URL and the key is NOT - by design. */
export const PEER_URL = ADMISSION.url("panel");

/** A handler for the tests that do not care what arrives. */
export const SILENT: StreamHandler = { opened() {}, data() {}, closed() {}, reset() {} };

/**
 * A PIPE BETWEEN THE TWO ENDS, which is what the relay is from either end's point of view: bytes in, bytes
 * out, one message each way, and a socket that can just end. Nothing here interprets a byte.
 */
export class Pipe implements PeerTransport {
  readonly dials: string[] = [];
  /** What each dial offered in Sec-WebSocket-Protocol, parallel to `dials`. */
  readonly protocols: (readonly string[])[] = [];
  closed = false;
  /**
   * THE HALF-OPEN SOCKET: this end's link, with the far end gone and nobody told. A `send` that answers `false`
   * while nothing else happens is the ONE way a browser's frame meets a dead socket, and it is what the
   * contract test drives - a close event would be a different fact, and the one a half-open peer never sends.
   */
  refuseWrites = false;
  /** What the peer sends: straight into the device's own frame reader. */
  toDevice: (message: Uint8Array | string) => void = () => {};
  /** Every message the peer put on the wire, so a test can count frames without a second tap. */
  readonly fromPeer: (Uint8Array | string)[] = [];
  /** The device on the CURRENT link, or null once the peer's socket has gone. */
  private device: DeviceEnd | null = null;
  private events: PeerSocketEvents | null = null;
  /**
   * THE NEXT MESSAGE NUMBER THE PIPE WILL HAND THE PEER, which is the RELAY'S job and not the device's: the
   * relay stamps a number on every binary message it forwards (`relay/protocol.ts` `numberMessage`, card
   * t20261101-172149-c04c), and the page cuts it off to acknowledge THAT message. A rig that handed the peer an
   * unnumbered frame would not be a relay this end can talk to, so the count lives here, per link, from 1.
   */
  private seq = 0;

  dial(url: string, protocols: readonly string[], events: PeerSocketEvents): void {
    this.dials.push(url);
    this.protocols.push(protocols);
    this.events = events;
  }

  /** The relay accepted the peer's handshake. */
  open(): PeerConnection {
    const conn: PeerConnection = {
      // EVERY ARM HERE RETURNS A BOOLEAN, and that is the whole reason this line is written out. Under the
      // shared contract `undefined` means "refused", so a rig whose fake answered nothing kills its own link on
      // frame #1 - measured in `loom-hq` `05a5dde`, seven tests red, from a fake whose body simply fell off the
      // end. A fake is not allowed to be vague about the one thing the seam is asked.
      send: (message) => {
        if (this.refuseWrites) return false;
        this.fromPeer.push(message);
        this.toDevice(message);
        return true;
      },
      close: () => {
        if (this.closed) return;
        this.closed = true;
        this.events?.closed();
      },
    };
    this.events!.open(conn);
    return conn;
  }

  /** One message from the relay, to the peer. */
  deliver(message: Uint8Array | string): void {
    this.events!.message(message);
  }

  /** The device dialled in behind the peer: from here its bytes are this link's. */
  link(device: DeviceEnd): void {
    this.device = device;
    this.seq = 0;
  }

  /**
   * ONE MESSAGE FROM THE DEVICE, or nowhere. A link holds one device and one peer, and when either end's
   * socket goes the relay takes the OTHER end down with it - so a device writing into a link whose peer has
   * gone is a device the relay has already hung up. Without this the old far end kept talking into the new
   * link and the peer refused the frames as out of order, which is exactly the trap `relay-worker-decisions`
   * records under "a fake socket must close the far half".
   */
  fromDevice(device: DeviceEnd, message: Uint8Array): void {
    if (this.device !== device) return;
    this.seq += 1;
    this.events?.message(numberMessage(this.seq, message));
  }

  /**
   * The socket ended. With no arguments there is no error and no explanation - the half-open case, and the
   * sleeping phone; with a code it is a close the relay chose to send.
   */
  drop(code?: number, reason?: string): void {
    this.device = null;
    this.closed = true;
    this.events!.closed(code, reason);
  }
}

/** THE DEVICE: a real session, a real seam, and a hello that goes out when it is told to. */
export class DeviceEnd {
  readonly session: DeviceSession;
  readonly streams: RelayStreams;
  readonly sent: Uint8Array[] = [];
  readonly failures: RelayProtocolError[] = [];
  private readonly pipe: Pipe;

  constructor(pipe: Pipe, handler: StreamHandler, random: (n: number) => Uint8Array) {
    this.pipe = pipe;
    this.session = deviceSessions({
      aead: runtimeAead(),
      deriveKey: hkdfKey,
      deviceKey: DEVICE_KEY,
      port: RIG_PORT,
      random,
    })();
    this.streams = new RelayStreams({
      role: "device",
      seal: this.session,
      handler,
      send: (message) => {
        this.sent.push(message);
        this.pipe.fromDevice(this, message);
      },
      fail: (err) => this.failures.push(err),
    });
  }

  /** The link exists: the peer's frames land here, and the DEVICE SAYS HELLO FIRST. */
  attach(): void {
    this.pipe.link(this);
    this.pipe.toDevice = (message) => {
      if (typeof message === "string") return;
      this.streams.frame(message);
    };
    this.pipe.fromDevice(this, this.session.hello);
  }
}

export interface PeerRig {
  readonly client: PeerClient;
  readonly pipe: Pipe;
  readonly logs: string[];
  readonly now: { at: number };
  /** The far end, as it comes back for a new connection. */
  device(handler?: StreamHandler): DeviceEnd;
  tick(ms: number): void;
}

export function peerRig(
  opts: { handler?: StreamHandler; onLinkLost?: (why: string) => void; onJoined?: () => void } = {},
): PeerRig {
  const pipe = new Pipe();
  const logs: string[] = [];
  const now = { at: 0 };
  // ONE RNG STREAM FOR THE MACHINE, shared by every connection it makes: a device that reused a
  // handshake nonce on its second dial would be a device this end rightly refuses, and a fixture that did
  // it by accident made the first version of these tests fail for the wrong reason.
  const deviceRandom = countingBytes();
  const client = new PeerClient({
    url: PEER_URL,
    transport: pipe,
    protocols: ADMISSION.protocols,
    session: peerSessions({
      aead: browserAead(),
      deriveKey: browserKeyFromTranscript,
      pinnedDeviceKey: DEVICE_KEY,
    }),
    handler: opts.handler ?? SILENT,
    onLinkLost: opts.onLinkLost,
    onJoined: opts.onJoined,
    log: (line) => logs.push(line),
    now: () => now.at,
    random: () => 0.5,
    baseMs: 500,
    maxMs: 4000,
    stableMs: 2000,
    heartbeatMs: 1000,
    idleTimeoutMs: 3000,
  });
  return {
    client,
    pipe,
    logs,
    now,
    device: (handler = SILENT) => new DeviceEnd(pipe, handler, deviceRandom),
    tick(ms) {
      for (let done = 0; done < ms; done += 1000) {
        now.at += 1000;
        client.tick();
      }
    },
  };
}
