// THE FAKES THE RELAY TESTS SHARE: a recording AEAD, a role-bound seal, a scripted socket and a peer.
//
// THE AEAD IS A KEYSTREAM CIPHER ON PURPOSE, exactly as `tests/relay_protocol_test.ts` uses one: the only
// property of ChaCha20-Poly1305 that anything here depends on is that one nonce used twice under one key is
// a catastrophe, so this records every (key, nonce) it is asked to seal and a test asserts the list has no
// repeats. That makes the property a MEASUREMENT rather than an argument, and it is the seam's job to keep.
import {
  type Aead,
  decodeFrame,
  decodePeerControl,
  encodeFrame,
  type Frame,
  frameAad,
  frameNonce,
  type FrameType,
  Link,
  type Role,
  Session,
  type Stream,
  tagMessage,
  untagMessage,
} from "../../relay/protocol.ts";
import { admissionProtocols, admissionToken, deviceIdOfKey } from "../../relay/admission.ts";
import type { RelayConnection, RelaySocketEvents, RelayTransport } from "../../relay/dial_out.ts";
import type { Seal } from "../../relay/stream.ts";

const TAG = 16;
const EMPTY = new Uint8Array(0);

/**
 * THE PORT A RIG'S SERVER SERVES ON. Arbitrary and fixed: what these fixtures need is that the id, the token
 * and the URL agree, and since 2026-11-10 they agree at a PORT as well as a key (`relay/admission.ts`
 * `deviceIdOfKey`). It is not `DEFAULT_PORT` on purpose - a rig that used the default would pass a test that
 * only works when nothing is special about 7777.
 */
export const RIG_PORT = 7788;

/**
 * WHAT A DEVICE KEY MAKES ON ONE PORT, from the real derivation: the id a URL must name, the token, the
 * protocols both ends offer, and the URL of either role on the relay's one host. A test that wrote an id by
 * hand would be testing the hand.
 */
export interface Admission {
  readonly id: string;
  readonly token: string;
  readonly protocols: string[];
  url(role: "device" | "panel"): string;
}

export async function admissionFor(key: Uint8Array, port: number): Promise<Admission> {
  const id = await deviceIdOfKey(key, port);
  const token = await admissionToken(key, port);
  return {
    id,
    token,
    protocols: admissionProtocols(token),
    url: (role) => "wss://relay.loombot.dev/server/" + id + "/" + role,
  };
}

export function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function stream(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, len: number): Uint8Array {
  let acc = 0x811c9dc5;
  for (const part of [key, nonce, aad]) {
    for (const b of part) acc = Math.imul(acc ^ b, 16777619) >>> 0;
  }
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    acc = (Math.imul(acc, 1103515245) + 12345) >>> 0;
    out[i] = (acc >>> 16) & 0xff;
  }
  return out;
}

/** A keystream AEAD that records the nonces it is asked to seal under. */
export class RecordingAead implements Aead {
  private readonly sealed = new Set<string>();
  readonly repeats: string[] = [];

  seal(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Uint8Array {
    const id = hex(key) + ":" + hex(nonce);
    if (this.sealed.has(id)) this.repeats.push(id);
    this.sealed.add(id);
    const ks = stream(key, nonce, aad, plaintext.length + TAG);
    const out = new Uint8Array(plaintext.length + TAG);
    for (let i = 0; i < plaintext.length; i++) out[i] = plaintext[i] ^ ks[i];
    for (let i = 0; i < TAG; i++) out[plaintext.length + i] = ks[plaintext.length + i];
    return out;
  }

  open(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Uint8Array {
    if (sealed.length < TAG) throw new Error("shorter than its tag");
    const ks = stream(key, nonce, aad, sealed.length);
    const body = sealed.length - TAG;
    for (let i = 0; i < TAG; i++) {
      if (sealed[body + i] !== ks[body + i]) throw new Error("tag");
    }
    const out = new Uint8Array(body);
    for (let i = 0; i < body; i++) out[i] = sealed[i] ^ ks[i];
    return out;
  }
}

/** A `Seal` bound to one role, which is the whole of the nonce arithmetic a real `Session` adds. */
export function roleSeal(aead: Aead, key: Uint8Array, role: Role): Seal {
  const other: Role = role === "device" ? "peer" : "device";
  return {
    seal: (frame, plaintext) =>
      aead.seal(key, frameNonce(role, frame.counter), frameAad(frame), plaintext ?? EMPTY),
    open: (frame, sealed) =>
      aead.open(key, frameNonce(other, frame.counter), frameAad(frame), sealed),
  };
}

/**
 * A key that depends on the handshake transcript, as the real derivation does. A constant key would give
 * every session of a test one key, and the recording AEAD would then report the nonces two browsers
 * legitimately share (counter 0 under two different keys) as reuse.
 */
export function transcriptKey(transcript: Uint8Array): Uint8Array {
  return stream(EMPTY, EMPTY, transcript, 32);
}

/** Bytes that change on every call, so two connections never make the same handshake nonce. */
export function countingBytes(): (n: number) => Uint8Array {
  let n = 0;
  return (len: number) => {
    n += 1;
    const out = new Uint8Array(len);
    out[0] = n & 0xff;
    out[1] = (n >>> 8) & 0xff;
    return out;
  };
}

/**
 * A SOCKET A TEST DRIVES BY HAND. Nothing here sleeps or reads a clock: the test says when the socket
 * opened, what it delivered and when it ended, and the client is asserted on what it did about each.
 */
export class FakeConn implements RelayConnection {
  readonly sent: (Uint8Array | string)[] = [];
  closed = false;
  constructor(private readonly onClose: () => void) {}
  /** A socket that takes everything: the one that does not is built by the test that needs it (`write`'s). */
  send(data: Uint8Array | string): boolean {
    this.sent.push(data);
    return true;
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.onClose();
  }
  /** The messages this end sent, with text and bytes told apart. */
  get bytes(): Uint8Array[] {
    return this.sent.filter((m): m is Uint8Array => typeof m !== "string");
  }
  get texts(): string[] {
    return this.sent.filter((m): m is string => typeof m === "string");
  }
}

export class FakeTransport implements RelayTransport {
  readonly dials: string[] = [];
  /** What each dial offered in Sec-WebSocket-Protocol, parallel to `dials`. */
  readonly protocols: (readonly string[])[] = [];
  readonly conns: FakeConn[] = [];
  private events: RelaySocketEvents | null = null;
  /**
   * THE LISTENERS EACH SOCKET WAS HANDED, keyed by the socket.
   *
   * THIS IS WHAT THE REAL TRANSPORT DOES: `loombot/relay.ts` sets `ws.onclose` per dial, so a close frame is
   * always the closing SOCKET's news and never a slot shared by every socket this end has ever had. A fake
   * that kept one slot could not produce the failure the per-socket map exists for - a socket this end has
   * already given up on reporting its own end a moment later, onto a link that is now somebody else's
   * (2026-11-07, the flap after a laptop woke: `relay/dial_out.ts`).
   */
  private readonly listeners = new Map<FakeConn, RelaySocketEvents>();

  dial(url: string, protocols: readonly string[], events: RelaySocketEvents): void {
    this.dials.push(url);
    this.protocols.push(protocols);
    this.events = events;
  }

  /** The dial succeeded. */
  open(): FakeConn {
    const events = this.events!;
    const conn = new FakeConn(() => events.closed());
    this.conns.push(conn);
    this.listeners.set(conn, events);
    events.open(conn);
    return conn;
  }

  /** One message from the relay. */
  deliver(data: Uint8Array | string): void {
    this.events!.message(data);
  }

  /**
   * The socket ended from the other end. With no arguments there is no explanation - the half-open case -
   * and with a code it is a close frame the relay chose to send.
   */
  drop(code?: number, reason?: string): void {
    const conn = this.last;
    if (conn !== undefined) conn.closed = true;
    this.events!.closed(code, reason);
  }
  /**
   * A CLOSE ON ONE PARTICULAR SOCKET - whether or not that socket is the one this end is on now.
   *
   * `DEVICE_REPLACED_CLOSE` is the code the relay sends the machine's OLD socket the instant a newer one
   * replaces it, and it therefore arrives here AFTER the new socket is live: the ordering that made a waking
   * loombot park itself for good.
   */
  dropConn(conn: FakeConn, code?: number, reason?: string): void {
    conn.closed = true;
    this.listeners.get(conn)?.closed(code, reason);
  }

  get last(): FakeConn | undefined {
    return this.conns[this.conns.length - 1];
  }
}

/** What one frame meant, as the far end read it. */
export interface Heard {
  readonly type: FrameType;
  readonly streamId: number;
  readonly plaintext: Uint8Array;
}

/** A stream this end opened, which is how a peer asks a device for something. */
export interface PeerStream {
  readonly id: number;
  write(bytes: Uint8Array): void;
  end(): void;
  /** Abandon it, both halves at once - what a peer whose socket DIES does. */
  reset(): void;
}

/**
 * THE OTHER END OF THE LINK. It owns a real `Link` and a real seal, so the counters and the nonce arithmetic
 * are the protocol's own and a frame the device sent is accepted only if its counter really was next.
 */
export class Peer {
  readonly link = new Link("peer");
  readonly heard: Heard[] = [];
  /** Every message this end put on the wire, so a test can replay one byte for byte. */
  readonly sent: Uint8Array[] = [];
  private readonly seal: Seal;
  /** Called for every frame this end reads, so a caller can drive a real socket off what arrives. */
  private readonly onFrame: ((heard: Heard) => void) | undefined;
  private send: (message: Uint8Array) => void = () => {};

  constructor(seal: Seal, onFrame?: (heard: Heard) => void) {
    this.seal = seal;
    this.onFrame = onFrame;
  }

  /**
   * BIND THE FAR END. Each end's sink is the other end, so neither exists when the other is built and
   * this is the second half of the wiring - which is also what keeps both of them `const` in a test.
   */
  connect(send: (message: Uint8Array) => void): void {
    this.send = send;
  }

  private emit(
    stream: Stream,
    type: "open" | "data" | "close" | "reset",
    plaintext: Uint8Array = EMPTY,
  ): void {
    const frame: Frame | null = type === "open"
      ? stream.open()
      : type === "data"
      ? stream.data()
      : type === "close"
      ? stream.close()
      : stream.reset();
    if (frame === null) return;
    const message = encodeFrame({ ...frame, bytes: this.seal.seal(frame, plaintext) });
    this.sent.push(message);
    this.send(message);
  }

  /** A stream this end allocates: an odd id, and the frame that opens it. */
  open(): PeerStream {
    const stream = this.link.open();
    this.emit(stream, "open");
    return {
      id: stream.id,
      write: (bytes) => this.emit(stream, "data", bytes),
      end: () => this.emit(stream, "close"),
      reset: () => this.emit(stream, "reset"),
    };
  }

  /** Everything the device sent, read back through the same rules the device read this end's frames by. */
  frame(message: Uint8Array): void {
    const frame = decodeFrame(message);
    const stream = this.link.accept(frame);
    const heard: Heard = {
      type: frame.type,
      streamId: stream.id,
      plaintext: this.seal.open(frame, frame.bytes),
    };
    this.heard.push(heard);
    this.onFrame?.(heard);
  }
}

/**
 * ONE BROWSER, AS THE DEVICE SEES IT FROM THE RELAY'S END: a real peer-role `Session` that takes the hello
 * the device sent it and a `Peer` over it, so counters and nonces are the protocol's own. What it sends goes
 * to the device tagged with its id, which is the only thing the relay does to it.
 */
export class RelayBrowser {
  readonly session: Session;
  /** Every hello this browser was sent. A device that says hello twice to one browser is a bug. */
  readonly hellos: Uint8Array[] = [];
  peer: Peer | null = null;

  constructor(
    readonly id: number,
    private readonly relay: FakeRelay,
    aead: Aead,
    deriveKey: (transcript: Uint8Array) => Uint8Array,
    deviceKey: Uint8Array,
  ) {
    this.session = new Session({
      role: "peer",
      aead,
      deriveKey,
      pinnedDeviceKey: deviceKey,
    });
  }

  /** What the device sent this browser, with the relay's tag already taken off. */
  receive(body: Uint8Array): void {
    if (this.peer === null) {
      this.session.acceptHello(body);
      this.hellos.push(body);
      this.peer = new Peer(this.session);
      this.peer.connect((message) => this.relay.fromBrowser(this.id, message));
      return;
    }
    this.peer.frame(body);
  }

  /** The Peer, which exists once the hello has arrived. */
  get live(): Peer {
    if (this.peer === null) throw new Error("browser " + this.id + " has had no hello");
    return this.peer;
  }
}

/**
 * THE RELAY, SCRIPTED: just enough of its end of a device connection for the device's tests, and nothing of
 * the real one. It tells the device a browser joined or left, tags what a browser sends, strips the tag off
 * what the device sends and hands it to that browser - and records any CONTROL FRAME the device writes, which
 * is a list that must stay empty: since 2026-11-03 a device has no peer word of its own (`drop` is deleted).
 */
export class FakeRelay {
  readonly browsers = new Map<number, RelayBrowser>();
  /** Every control frame the device wrote on the text channel, in order - empty on every good path. */
  readonly controls: string[] = [];
  private seen = 0;
  private seenConn: FakeConn | undefined;

  constructor(
    private readonly transport: FakeTransport,
    private readonly deviceKey: Uint8Array,
    private readonly aead: Aead = new RecordingAead(),
    /** Must be the device's own derivation, or the browser cannot read what the device seals. */
    private readonly deriveKey: (transcript: Uint8Array) => Uint8Array = transcriptKey,
  ) {}

  /** A browser arrives: the device is told, and its hello is read at once. */
  join(id: number): RelayBrowser {
    const browser = new RelayBrowser(id, this, this.aead, this.deriveKey, this.deviceKey);
    this.browsers.set(id, browser);
    this.transport.deliver(JSON.stringify({ peer: "join", id }));
    this.pump();
    return browser;
  }

  leave(id: number): void {
    this.transport.deliver(JSON.stringify({ peer: "leave", id }));
    this.browsers.delete(id);
  }

  /** A browser's message to the device: the tag on, once. */
  fromBrowser(id: number, message: Uint8Array): void {
    this.transport.deliver(tagMessage(id, message));
    this.pump();
  }

  /** Everything the device has put on its current connection since the last call, delivered where it goes. */
  pump(): void {
    const conn = this.transport.last;
    if (conn === undefined) return;
    if (conn !== this.seenConn) {
      this.seenConn = conn;
      this.seen = 0;
    }
    while (this.seen < conn.sent.length) {
      const message = conn.sent[this.seen++];
      if (typeof message === "string") {
        // THE WHOLE TEXT CHANNEL, RECORDED RATHER THAN INTERPRETED: `decodePeerControl` has two words and neither
        // is the device's, so any control frame here is a fault the tests can assert on, and one frame that is not
        // a control (a name, a probe answer) is not one.
        if (decodePeerControl(message) !== null) this.controls.push(message);
        continue;
      }
      const { peerId, body } = untagMessage(message);
      this.browsers.get(peerId)?.receive(body);
    }
  }
}
