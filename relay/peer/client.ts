// THE RELAY CLIENT'S OWN SESSION, OVER THE RELAY'S OWN WIRE. This is the transport the RELAY CLIENT runs on, and it
// is the phone's own machinery with the client's credential and the client's paths - not a second protocol.
//
// WHY IT IS THE SAME WIRE. The relay moves bytes it cannot read (the frames are sealed between the browser
// and the device), so there is exactly one way for a page at the relay's name to reach the machine behind it:
// hold a peer session and open streams on it. The RELAY CLIENT does that directly, and boots from THIS FILE,
// because its page IS the window: there is no inner document to carry, so no service worker has to sit
// between the two.
//
// WHAT IS DIFFERENT, and it is only two things:
//
//   1. THE ADDRESS. The phone dials `/d/<deviceId>/panel`, because a phone is handed a device id and the
//      tunnel's path names it. The RELAY CLIENT dials `/client/ws` at the relay's own name (imported, not copied:
//      `relay/protocol.ts` `CLIENT_SOCKET_PATH` is where that path is defined, and the edge RE-EXPORTS it for
//      the code that still names it that way) - and the
//      DEVICE IS NOT IN IT. The lease names the machine, and the handshake below is what makes that name a
//      fact rather than a claim.
//   2. THE PATHS IT ASKS FOR. A client's calls are LOOMBOT's OWN (`/apis/sessions`, `/apis/provider`), never a `/d/<id>`
//      path: the tunnel's prefix is the RELAY's, and loombot answers rooted at itself. That is the whole
//      reason the session below is a stream rather than a fetch.
//
// WHAT ADMITS IT: the lease, offered on the handshake (`clientLeaseProtocols`) and compared at the relay's
// edge. Nothing here verifies it - a page cannot check an Ed25519 signature - and nothing here needs to: the
// edge does, and the handshake is where a client the account has stopped renewing meets its refusal.
import { clientLeaseProtocols } from "../admission.ts";
import { parseClientLease } from "../lease.ts";
import {
  PeerClient,
  peerSessions,
  type PeerStatus,
  type PeerTransport,
  webSocketTransport,
} from "../peer.ts";
import { PeerHttp, toResponse, type TunnelRequest, type TunnelResponse } from "../peer_http.ts";
import { browserAead, browserDeviceIdOfKey, browserKeyFromTranscript } from "../peer_crypto.ts";
import {
  CLIENT_SOCKET_PATH,
  encodeShownFrame,
  HEARTBEAT_MS,
  PEER_TAG_PREFIX,
} from "../protocol.ts";

/**
 * THE DIAL'S SUBPROTOCOL LIST, with the tab's tag on the end when it has one. The lease stays where
 * `clientLeaseProtocols` put it - the edge reads its own prefixes off the list and ignores the rest - and
 * the tag rides last, one token among the things a handshake may offer.
 */
function withPeerTag(protocols: string[], peerTag?: string): string[] {
  if (peerTag === undefined || peerTag === "") return protocols;
  return [...protocols, PEER_TAG_PREFIX + peerTag];
}

/**
 * Where the client dials, given the origin it was served from: its OWN name, so the handshake is same-origin.
 *
 * SAME-ORIGIN IS NOW A FACT THE EDGE USES AND NOT ONLY A DESCRIPTION (card `t20261029-011050-96df`). A page's
 * WebSocket handshake carries `Origin`, the browser picks it from the document that opened the socket, and the
 * relay refuses a CLIENT dial whose origin is not one of its own pages (`loom-hq/apps/loom-relay/origin.ts`,
 * `CLIENT_ORIGINS`). So this line's promise is what makes the dial admissible: a panel served from somewhere
 * else would dial with THAT origin and be refused - which is why the list names both `relay.loombot.ai` and
 * `loombot.ai` ahead of the move (card `t20261028-234824-2a90`), and why a caller must never pass an origin
 * the page was not served from.
 */
export function clientSocketUrl(origin: string): string {
  return origin.replace(/\/$/, "") + CLIENT_SOCKET_PATH;
}

/**
 * THE TWO FACTS THE CLIENT READS OUT OF ITS LEASE: which machine it is for, and when it stops being good.
 *
 * READ AND NOT VERIFIED, and the difference matters: `parseClientLease` is the relay's own reader, but the
 * signature it carries is checked by the EDGE before any socket opens (`loom-hq/apps/loom-relay/index.ts`
 * `clientSocket`). What these two facts decide here is which device the handshake expects and what the
 * screen says about the entitlement - never whether the relay will take the client.
 */
export function leaseFacts(lease: string): { deviceId: string; exp: number } | null {
  const parsed = parseClientLease(lease);
  if (parsed === null) return null;
  return { deviceId: parsed.fields.deviceId, exp: parsed.fields.exp };
}

export interface ClientOptions {
  /** The lease the client holds. The only credential it has, and the only one it presents. */
  readonly lease: string;
  /** The origin the page was served from - the relay's own name. */
  readonly origin: string;
  /**
   * THIS TAB'S REDIAL TAG (`protocol.ts` `PEER_TAG_PREFIX`), offered on every dial beside the lease, or
   * nothing. The object behind the device id uses it to retire the socket this same tab opened before it -
   * a redial is positive evidence that twin is gone - and a dial with no tag is admitted or refused exactly
   * as before. The page makes it (`client/platform.relay.js`); the transport only carries it.
   */
  readonly peerTag?: string;
  /**
   * A MESSAGE THE RELAY NUMBERED HAS ARRIVED, with the number it was given (card t20261101-172149-c04c). The page's
   * whole part in the acknowledgement: it decides whether anybody can see it, and it is the only party that can.
   */
  readonly onMessage?: (msg: number) => void;
  /** The socket. A browser's `WebSocket` by default; a test hands its own pipe. */
  readonly transport?: PeerTransport;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly log?: (line: string) => void;
  readonly heartbeatMs?: number;
  readonly idleTimeoutMs?: number;
}

/**
 * ONE SESSION, ONE TUNNEL, AND THE CALLS ARE STREAMS.
 *
 * `PeerHttp` is the client's half of the HTTP-over-a-stream grammar (`relay/http.ts`, shared with the door
 * that answers it): one stream is ONE exchange - a request head, a body, a response head, and this end's
 * close. `call` is therefore an ordinary-looking request with an ordinary-looking answer, and the page above
 * it does not have to know that a WebSocket is under it.
 */
export class LoomClient {
  private readonly peer: PeerClient;
  private readonly tunnel: PeerHttp;
  private readonly onStatus: ((status: PeerStatus) => void) | undefined;
  private readonly write: (line: string) => void;

  constructor(opts: ClientOptions & { onStatus?: (status: PeerStatus) => void }) {
    const facts = leaseFacts(opts.lease);
    if (facts === null) {
      // A LEASE THAT IS NOT ONE IS NOT A WEAKER CREDENTIAL, IT IS THE WRONG ONE, and there is no session to
      // start: `parseClientLease` is the same reader the relay uses, so this is the relay's own answer.
      throw new Error("this browser holds no client lease: expected a `loom-client.` statement");
    }
    this.onStatus = opts.onStatus;
    this.write = opts.log ?? (() => {});
    this.tunnel = new PeerHttp({
      open: (claim) => this.peer.openStream(claim),
      onLost: (why) => {
        this.write("link lost: " + why);
      },
    });
    this.peer = new PeerClient({
      url: clientSocketUrl(opts.origin),
      transport: opts.transport ?? webSocketTransport(),
      protocols: withPeerTag(clientLeaseProtocols(opts.lease), opts.peerTag),
      session: peerSessions({
        aead: browserAead(),
        deriveKey: browserKeyFromTranscript,
        // THE MACHINE THE LEASE NAMES, and the id derived from the key the DEVICE presents in its hello: the
        // two must agree, which is what makes "which machine is this" a fact rather than an assertion.
        pinnedDeviceId: facts.deviceId,
        deviceIdOf: browserDeviceIdOfKey,
      }),
      handler: this.tunnel,
      onMessage: opts.onMessage,
      onLinkLost: (why) => {
        this.tunnel.lost(why);
        // AND THE PAGE IS TOLD AT ONCE, not on its next tick. `onStatus` is otherwise written by `tick()`
        // alone, once a second - which would make the relay's answer wait up to a second for a reader, and
        // "the redirect happens ON the answer" (card t20261022-032215-74eb) is the property being kept. The
        // status is this peer's own state at the moment the link was declared lost, so it is exactly the
        // fact the caller would have read a moment later.
        this.onStatus?.(this.peer.status());
      },
      log: (line) => this.write(line),
      now: opts.now,
      random: opts.random,
      // THE CLIENT'S OWN PATIENCE, AND IT IS SHORTER THAN THE WIRE'S ON PURPOSE (finding 9 of card
      // t20261020-191350-4a16, pinned by `tests/relay_peer_client_test.ts` - the first test under this file in
      // this repository).
      //
      // `relay/protocol.ts` `IDLE_TIMEOUT_MS` is 90_000, three heartbeat intervals of silence, and that is
      // the DAEMON's patience: the end whose link carries every browser attached to the device, so the relay
      // hangs all of those pages up when it goes (`DEVICE_GONE_CLOSE`, `loom-hq/apps/loom-relay/object.ts`).
      // THIS end is ONE page: its false conclusion costs one redial, and its state is DRAWN - `onStatus` is
      // what the page announces from - so the seconds before it gives up are seconds a person spends looking
      // at a page that is silently not working.
      //
      // WHAT THE SHORTER TIMEOUT DOES NOT MEAN: anything about the machine. The edge answers a `ping` with
      // `pong` in its own runtime (`object.ts` property 2), and any message counts as inbound, so this
      // timeout is concluded from THE RELAY's silence - the same fact the machine's dial-out concludes from.
      // The heartbeat stays the wire's `HEARTBEAT_MS`: no end pings faster to make itself look alive.
      //
      // TWO HEARTBEATS, AND NOT 75_000 (2026-10-28, finding R7 of `docs/relay-review-2026-10-28.md`). There is
      // ONE idle timeout for this wire and it is `IDLE_TIMEOUT_MS` - three missed heartbeats, the machine's
      // patience, because a machine's link carries every browser on the device. What this end has instead of a
      // SECOND idle timeout is a POINT ON THE SAME GRID, one beat less patient: `HEARTBEAT_MS * 2`. So the wire
      // has three numbers, each a whole number of its own heartbeat - ping at one (`keepalive` below), a page
      // that stops waiting at two, a machine at three - and none of them is on no grid at all.
      //
      // WHAT CHANGED AND WHY IT IS A CHANGE. The figure was 75_000 and no comment, test or commit message
      // recorded a decision for it: 2.5 intervals, 15 seconds short of the wire's own point, arrived with this
      // file on 2026-10-17. The paragraph above settles WHICH END is impatient (this one), so the move to a grid
      // point could only be DOWN to two beats - and it is a behaviour change with a number: a page now stops
      // waiting after 60_000 ms of the relay's silence rather than 75_000, i.e. 15 seconds sooner.
      // `tests/relay_peer_client_test.ts` pins both numbers and the order between them.
      heartbeatMs: opts.heartbeatMs ?? HEARTBEAT_MS,
      idleTimeoutMs: opts.idleTimeoutMs ?? HEARTBEAT_MS * 2,
    });
  }

  connect(): void {
    this.peer.connect();
  }

  /**
   * THE PRESENCE BEAT, AND THE ONE LIVENESS QUESTION THERE IS, both passed through because this class is the
   * whole surface the page is allowed to hold (cards t20261028-042133-a642, and 2026-11-08).
   *
   * THEY ARE TWO METHODS AND NOT ONE PARAMETER, because the two words are answered by two different things and
   * only one of them on a BROWSER socket: `ping` is answered by the edge's object on the MACHINE's socket and
   * dropped on a page's (`relay/peer.ts` `ping` says why), while `alive` is answered by the edge's RUNTIME on
   * either (`relay/peer.ts` `alive`). A page that asks a question with the first of them concludes its link is
   * dead four seconds later, which is the loop a phone ran for a night.
   */
  ping(): boolean {
    return this.peer.ping();
  }

  /** ONE LIVENESS QUESTION, WITH THE WORD THE EDGE'S RUNTIME ANSWERS (see `ping` above). */
  alive(): boolean {
    return this.peer.alive();
  }

  /**
   * ACKNOWLEDGE ONE MESSAGE THE RELAY HANDED THIS PAGE (card t20261101-172149-c04c), naming the number it carried
   * and the session the page was showing when it arrived.
   *
   * WHY THE SESSION IS HERE AT ALL: the relay compares it with the session the machine's own intent names, so that
   * a person watching conversation A is still told that conversation B wants them. The page is the only party that
   * knows which conversation is on its screen.
   *
   * IT IS AN ANSWER ABOUT ONE MESSAGE AND NOT A STATE, which is the whole reason it replaced `visible(on)`: a
   * message number is a different question every turn, so nothing said here can be left standing for the next one.
   * Called only while `document.visibilityState === "visible"` (`client/platform.relay.js` `acknowledgeShown`), and
   * a page that never calls it has acknowledged nothing - which the relay reads as DELIVER.
   */
  shown(session: string, msg: number): boolean {
    return this.peer.control(encodeShownFrame(session, msg));
  }

  /** How many text messages the relay has sent this end: a `pong` is one, and nothing else is text. */
  get relaySaid(): number {
    return this.peer.relaySaid;
  }

  /** The caller owns the clock, exactly as the phone's page owns it: one tick per second is the contract. */
  tick(): void {
    this.peer.tick();
    this.onStatus?.(this.peer.status());
  }

  get ready(): boolean {
    return this.peer.ready;
  }

  status(): PeerStatus {
    return this.peer.status();
  }

  stop(): void {
    this.peer.stop();
  }

  /**
   * ONE EXCHANGE AS THE CALLER SPELLS IT, for the one caller that owns its own request: the client's page
   * opens LOOMBOT's event socket THROUGH this session. A browser WebSocket cannot be pointed at a relay stream,
   * so `peer_ws.ts` turns one into ONE UPGRADE EXCHANGE on this tunnel - the handshake, the masking and the
   * framing are the phone's own code - and what it needs back is exactly this: the tunnel, as it is.
   *
   * THE LEASE IS NOT PRESENTED AGAIN. It was presented on the session's handshake and the session is what
   * carries this; a stream is admitted by the socket it is already open on.
   */
  request(req: TunnelRequest): Promise<TunnelResponse> {
    return this.tunnel.request(req);
  }

  /**
   * ONE CALL, ONE ANSWER, and the path is LOOMBOT's (`/apis/sessions`, `/apis/provider`, `/a/<id>/rename`, `/apis/close`) -
   * never a path below `/d/<id>`, which is the tunnel's shape and not a route the machine has.
   */
  async call(
    method: string,
    target: string,
    body?: Uint8Array | null,
    headers?: Record<string, string> | null,
  ): Promise<TunnelResponse> {
    // THE BODY IS BYTES AND THE CALLER'S HEADERS RIDE ALONG (2026-10-18). This used to
    // `JSON.stringify(body)` whatever it was handed, which turned a pasted File into `{}` - two bytes,
    // which the machine refused for looking like nothing - and it took no headers at all, so a paste's
    // file name never arrived (loombot's label fell back to "the pasted file"). A caller that
    // MEANS json serialises at its own call site (`json` below): bytes are bytes, and only the caller
    // knows what its body is.
    return await this.tunnel.request({
      method,
      target,
      headers: { accept: "application/json", ...(headers ?? {}) },
      body: body ?? null,
    });
  }

  /** The same call, read as JSON - what the page's snapshot and its one action both want. */
  async json(method: string, target: string, body?: unknown): Promise<unknown> {
    const sent = jsonBody(body);
    const answer = await this.call(
      method,
      target,
      sent,
      sent === null ? null : { "content-type": "application/json" },
    );
    return await toResponse(answer).json();
  }
}

/** THE ONE PLACE A JSON BODY IS MADE, for the callers that mean JSON - `call` itself carries bytes. */
function jsonBody(body: unknown): Uint8Array | null {
  if (body === undefined || body === null) return null;
  if (body instanceof Uint8Array) return body;
  return new TextEncoder().encode(JSON.stringify(body));
}
