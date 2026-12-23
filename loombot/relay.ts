// LOOMBOT DIALS OUT. This is the file that turns the machine config into a live link to the relay.
//
// THE TRIGGER IS A CONFIG VALUE, NOT A FLAG - A WORKDIR'S, NOT THE MACHINE'S (2026-10-18, card
// t20261018-201256-0912): one workdir is one device, and its section is `<scope>/.loom/relay.json`. A
// workdir that is not registered has no section, and loombot dials nothing: that is the whole of the switch,
// and there is no --relay - the fact is who THIS WORKDIR answers to, which no command line decides.
//
// AND NOTHING HERE EVER CREATES ONE (2026-10-19). A workdir that has never bound gets its section from
// `account.ts` `relaySectionFor`, which the panel's Bind and `loom account login` call - so a boot still
// mints nothing and an absent section still dials nothing.
//
// THE ADDRESS IS LOGGED IN ONE PLACE ONLY: the line that refuses to dial because the id in it is not this key's
// (below). Every other line this file and the DIAL-OUT emit is built from a code, a stream id and a count, so a
// device id, a key, a token, a nonce or a payload cannot appear in loombot's log even when the peer sends all
// of them. The refusal line is the exception because it is the only way a person is told what to type: a
// relay that rejects a stranger answers 403, and the WebSocket API reports that as nothing but code 1006.
// It carries two ids and a URL, which are not secrets, and never the key or the token made from it.
//
// THE DEVICE OFFERS ITS ADMISSION TOKEN on every dial (`relay/admission.ts`), worked out once from the key
// before the first one: the key does not change while loombot runs.
//
// THE REQUESTS GO TO LOOMBOT'S OWN DOOR. `loopbackDoor` sends a relayed request back over loopback into the
// server this process already runs, so the authorisation rules are not re-implemented and cannot drift:
// the cookie guard, the device check and every route are the same ones a tunnel's request meets. loombot
// declares the relay's host to itself from its own `relay.url` (`serve.ts`), not from anything the relay
// says, which is what makes the phone's Origin - the relay's own host - an accepted one (`auth.ts`
// accepts a DECLARED name).
import {
  parseRelay,
  readRelaySection,
  type RelayConfig,
  relayPathOf,
  writeRelaySection,
} from "../loom/providers/config.ts";
import { b64urlDecode } from "./b64.ts";
import { admissionProtocols, admissionToken, deviceIdOfKey } from "../relay/admission.ts";
import { parseLease, usableLease } from "../relay/lease.ts";
import { DialOut, type RelayConnection, type RelayTransport } from "../relay/dial_out.ts";
import { hkdfKey, runtimeAead } from "../relay/crypto.ts";
import { deviceSessions } from "../relay/device.ts";
import { idMismatch, repairedRelayUrl } from "../relay/device_url.ts";
import { loopbackDoor, StreamDoor, type TunnelStamp } from "../relay/door.ts";

/** How often the caller's one timer runs. A second is the granularity of both the heartbeat and the retry. */
export const RELAY_TICK_MS = 1000;

/**
 * HOW OFTEN AN ASK FOR A LEASE IS MADE AGAIN AFTER ONE THAT DID NOT PRODUCE A USABLE ONE (2026-10-19, card
 * t20261019-030658-bf89). It is the lease timer's delay after an ask that landed nothing usable: a machine
 * with no subscription must not be asked faster than the account's own window is a minute wide (`loom-account`
 * `src/limits.ts`), and an account that is unreachable is not helped by being asked twelve times more often.
 *
 * IT GOVERNS THE FAILING CASE ALONE. An ask that succeeds leaves a wire this link may dial with, and a usable
 * wire is asked for nothing at all, so this interval never delays a healthy machine's renewal.
 */
export const LEASE_ASK_RETRY_MS = 60_000;

/**
 * THE RELAY THIS MACHINE IS REGISTERED WITH, or null when it is not registered.
 *
 * A malformed file THROWS, like every other read of the machine config; the caller is `main`, which already
 * says a broken file is a warning and not a refusal to boot - a daemon that would not start is a daemon with
 * no page to fix itself from.
 *
 * **AND ITS ADDRESS IS DERIVED AS IT IS READ** (2026-11-11). The path of the url is the SEAM'S and not the
 * file's: `SERVER_MOUNT + <the id the file names> + DEVICE_PATH`, from `relay/device_url.ts`
 * `repairedRelayUrl`, whose argument for keeping the origin and the id and deriving the rest is beside it.
 * A file whose path disagrees - the mount renamed under a credential written last month - is REPAIRED
 * ONCE and rewritten with the corrected url, so that this read and every later reader see the truth.
 *
 * WHY THE REPAIR IS HERE AND NOT AT THE SOCKET. Every reader of the address goes through this function
 * (`serve.ts` takes the dial url and the host it declares from it, `account.ts` `relaySectionFor` reads it
 * before repairing an id), and a repair only one of them made would leave the others dialling the old
 * mount. The alternative - dialling what is stored and letting the refusal explain itself - is what was
 * measured on 2026-11-11: the relay has no words for a path it does not serve, so the socket closed with
 * 1006 and the person was told, by their phone, that their machine was not connected.
 *
 * A URL THAT NAMES NO DEVICE IS LEFT ALONE (that function says why), and a file already saying the derived
 * address - the ordinary case - is handed back untouched, with no write.
 */
export function relayConfigOf(
  opts: { readonly scope: string; readonly log?: (line: string) => void },
): RelayConfig | null {
  const path = relayPathOf(opts.scope);
  const section = readRelaySection(path);
  if (section === null) return null;
  const url = repairedRelayUrl(section.url);
  if (url === null || url === section.url) return section;
  // CHECKED THROUGH THE READER'S OWN RULES BEFORE IT IS WRITTEN (`parseRelay`), the rule every writer here
  // follows: a repair that could leave a file which throws on the next read would take the panel with it.
  const derived = parseRelay({ url, deviceKey: section.deviceKey }, path);
  writeRelaySection(path, derived);
  // NO ADDRESS IN THIS LINE, which is the rule every line in this file follows: the path is enough to find
  // the file, and a url is one a person reads out of it anyway.
  opts.log?.(
    "the relay address on file wore another mount, so the one the seam spells was written back (" +
      path + ")",
  );
  return derived;
}

/**
 * The socket underneath: a WebSocket, because the design picked the least effortful transport (relay.md 4).
 *
 * **THIS IS THE TRANSPORT SEAM, AND IT IS WHERE A WRITE THAT CANNOT HAPPEN IS TOLD APART FROM ONE THAT CAN**
 * (2026-11-11). `ws.send` answers nothing and has two ways of not writing: it throws `InvalidStateError` while
 * the socket is still CONNECTING, and it DISCARDS the bytes in silence once the socket is CLOSING or CLOSED -
 * measured on Deno 2026-11-12 (a send on a CLOSED socket: no throw, and nothing on the wire). Either way the
 * frame did not go out, and `RelayConnection.send` promises the caller an answer, so:
 *
 *   · the readyState is ASKED rather than assumed - anything but OPEN did not write, whatever the runtime does
 *     with the bytes;
 *   · and the throw is caught, because a runtime that chooses to throw (or throws for a reason this list has
 *     not met yet) must not reach the 250 ms interval that calls `sayState`, where an uncaught throw exits the
 *     process.
 *
 * Exported because the seam's contract - an answer instead of a throw - is what a test has to be able to hold,
 * and the alternative is a test that rebuilds this wrapper and then asserts about its own copy.
 */
export function connectionFor(ws: WebSocket): RelayConnection {
  return {
    send: (data) => {
      if (ws.readyState !== WebSocket.OPEN) return false;
      try {
        ws.send(data);
        return true;
      } catch {
        // A SOCKET THAT COULD NOT TAKE THE BYTES IS A SOCKET THAT IS NOT OPEN: the link concludes death
        // (`relay/dial_out.ts` `write`), which is the same conclusion three unanswered probes reach.
        return false;
      }
    },
    close: () => ws.close(),
  };
}

/**
 * One dial per attempt, with the socket's events pushed at the DIAL-OUT rather than pulled by it.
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
  /**
   * **THE ID THIS LINK DIALS AS** (2026-11-11, card t20261110-214539-c416): the one derivation, for the port
   * this server serves on, as announced in the address and in the admission token. It is ON THE HANDLE rather
   * than recomputed by whoever wants it, because a reader that derives it a second time is a reader that can
   * disagree - which is the defect this field exists to make impossible to write a test around by accident:
   * a test compares what the bind CLAIMED with what the link ANNOUNCED, not with its own arithmetic.
   */
  readonly deviceId: string;
  /** Stop the timer and the link. Idempotent. */
  stop(): void;
  /** The link itself, for a caller that wants to know the state. */
  readonly client: DialOut;
  /**
   * SEND ONE SESSION'S STATE UP THE LINK (cards t20261026-050930-1717, t20261101-035251-6387 and
   * t20261104-060017-0253): the control frame, already written, answered @@false@@ when there is no socket to put
   * it on - and by the same `false` when the socket would not take it, because that IS the socket's death
   * (`relay/dial_out.ts` `write`) and this frame is not retried. It is the dialer's own @@sayState@@ and nothing
   * else: the session, one of three state words and the instant the state began, which is the whole of what
   * crosses - and the relay still decides NOTHING about whether it becomes a phone's banner.
   */
  state(frame: string): boolean;
}

/**
 * WHAT ONE ASK FOR A LEASE ANSWERED (`renew` below): the wire this machine NOW holds, and the sentence that
 * says what happened about the one it asked for.
 *
 * `lease` IS READ BACK FROM THE FILE THE RENEWAL WROTE, not carried through this call, and that is the whole
 * of why a failed renewal is harmless: the file still holds the old wire, this answers it, and the link keeps
 * dialling what it had rather than losing it to a write that did not happen.
 *
 * `said` IS `renewLeaseOnFile`'s OWN WORDS - "the lease on file is still usable", "renewed", or the account's
 * reason - and the link decides whether they are worth a line (once per change, never once a tick).
 *
 * **AND THEY ARE A VERDICT ON THE RENEWAL, NOT A REASON A WIRE IS UNUSABLE** (2026-10-20, finding 11 of card
 * t20261020-191350-4a16). "renewed" is what a renewal that WORKED answers, so a `said` printed as the reason
 * a link has no wire is the account's success word standing in for a failure. `ask` below builds its own
 * sentence for that case and keeps this one for a renewal that brought no wire back at all.
 */
export interface LeaseAnswer {
  readonly lease: string | null;
  readonly said?: string | undefined;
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
  /**
   * ASK THE ACCOUNT FOR A LEASE, AND IT IS THE WHOLE OF THE RENEWAL (2026-10-19, card t20261019-030658-bf89).
   *
   * `lease` above is what this machine held when the link started, and a lease is a SIGNED STATEMENT WITH AN
   * `exp` IN IT - the issuer bounds a machine's at 24 hours (`DEVICE_LEASE_MS`, the account service's own
   * `src/lease.ts`) - so a link that stays up outlives it, and the wire the relay will accept after a renewal
   * is a DIFFERENT STRING. This is how a newer one arrives.
   *
   * WHEN IT IS ASKED, which is the part that was missing: BEFORE THE FIRST READ of the lease below, and then
   * from the link's one lease timer, armed at the held wire's `exp` (`armLease` in `startRelay`).
   *
   * OMIT IT AND NOTHING IS ASKED: a rig or a test that hands over a lease and no way to renew one gets
   * exactly the behaviour this function had before the option existed.
   */
  renew?: () => Promise<LeaseAnswer>;
  /** The port loombot's own door is bound to; a relayed request is handed back to it over loopback. */
  port: number;
  /**
   * THE MARK EVERY RELAYED REQUEST CARRIES INTO THAT DOOR (`relay/door.ts` `TunnelStamp`), minted once per
   * process by `serve.ts` and handed to the routes' own box as well, so the guard and the door cannot
   * disagree about it. It is the DOOR's to write and nobody else's, which is the whole of why it is a fact
   * rather than a claim: see `auth.ts` `viaRelay`.
   */
  stamp?: TunnelStamp;
  log?: (line: string) => void;
  /**
   * CALLED WITH THE ONE SENTENCE WHEN THIS MACHINE HAS A SECTION AND MAY NOT DIAL IT - the address names no
   * device, or names a device this key on this port is not.
   *
   * IT EXISTS BECAUSE A REFUSAL WAS INVISIBLE WHERE A PERSON ASKS FOR IT (`/apis/server`'s `relay` field):
   * the sentence goes to `log`, which is stderr, while the link is `null` - the SAME answer a workdir with no
   * relay section gives. So a daemon in this state looked like a daemon with remote access switched off, while
   * every Connect on a phone said "that server is not connected to the relay" (the class measured 2026-11-11).
   * `serve.ts` keeps the sentence and puts it in that field; nothing else reads this.
   */
  onRefuse?: (why: string) => void;
  /** Injected by a test; the real WebSocket otherwise. */
  transport?: RelayTransport;
}

/**
 * START THE LINK, or null when it must not start. It owns one timer and one DIAL-OUT, and it dials at once
 * rather than waiting for the first tick: a machine that has just started and has a relay is a machine that
 * wants to be reachable now.
 *
 * NULL IS A MACHINE THAT MUST NOT DIAL, for ONE reason, said once in the log: the url names the wrong device
 * (a relay would refuse the connection and loombot would retry forever while saying nothing a person could act
 * on, so the check is here, before any socket exists). A failure to dial is not a null: the backoff owns that.
 *
 * **NO USABLE LEASE IS NOT A NULL, AND THAT IS A FIX** (2026-10-20, finding 1 of card t20261020-0844). It was
 * one, and the timer is created 60 lines below that return - so a machine that booted with an expired lease
 * AND an unreachable account got no link, NO TIMER, and nothing that would ever ask again for the life of the
 * process: bringing the account back changed nothing, and only a restart or a panel Sign in recovered. Such a
 * machine now gets a link that does not dial: the ask is retried every `LEASE_ASK_RETRY_MS`, and
 * the first wire an ask lands is what makes it dial (`keepLease` below).
 *
 * THE THIRD THING THAT DECIDES WHETHER A DIAL MAY HAPPEN IS THE LEASE'S OWN CLOCK, AND IT MOVES WHILE THIS
 * PROCESS RUNS. A lease is a signed statement with an `exp` in it - 24 hours - so the wire a link dialled with
 * at boot is one the relay will refuse a day later, at the next redial, with a 403 in a log line that says
 * nothing about a lease. `renew` is how a newer wire arrives, and it is asked BEFORE THE READ BELOW AND AGAIN
 * AT THE WIRE'S EXPIRY, which is the half that was missing until 2026-10-19 (card t20261019-030658-bf89: the renewal
 * existed only at boot and on a panel sign-in, so a lease that ran out while the machine was up could never
 * be replaced and nothing said why).
 */
export async function startRelay(opts: StartRelayOptions): Promise<RelayHandle | null> {
  const log = opts.log ?? ((line: string) => console.error("[loombot] relay: " + line));
  const deviceKey = b64urlDecode(opts.config.deviceKey);
  const wrong = await idMismatch(opts.config.url, deviceKey, opts.port);
  if (wrong !== null) {
    // THE PORT IS IN THE SENTENCE, because it is half of the identity: "this key belongs to another
    // server" is a DIFFERENT diagnosis from "this key on this port is another id", and a person who
    // started two loombots must be able to tell them apart from one line.
    const why = "not dialling - relay.url names device " + (wrong.named ?? "(none)") +
      " but this key on port " + opts.port + " belongs to device " + wrong.belongs +
      "; set relay.url to " + wrong.corrected;
    log(why);
    // AND THE SAME SENTENCE TO WHOEVER ANSWERS A PERSON (`/apis/server`), because a log line is not an
    // answer: see this option's own argument.
    opts.onRefuse?.(why);
    return null;
  }
  // **THE PORT IS PART OF THIS SERVER'S IDENTITY** (2026-11-10, card t20261110-214539-c416): `opts.port` is
  // the port the door below is bound to, so the id derived here is the one the account lists and the relay
  // gives a slot to. Two loombots on one key and two ports are two servers, and neither can take the other's
  // slot - which is why the `DEVICE_REPLACED` park this file's dial-out used to keep is gone.
  const deviceId = await deviceIdOfKey(deviceKey, opts.port);
  const token = await admissionToken(deviceKey, opts.port);

  /**
   * ONE ASK, AND THE CALLERS ARE SERIAL: the first ask below, before the read, and then `keepLease` from the one
   * lease timer, which is armed again only after its ask has answered - so two asks can never be in flight.
   */
  let said: string | undefined;
  async function ask(): Promise<string | null> {
    if (opts.renew === undefined) return null;
    try {
      const answer = await opts.renew();
      const fresh = usableLease(answer.lease, deviceId, Date.now());
      if (fresh !== null) {
        // A RENEWAL THAT WORKED IS NEWS EVERY TIME IT HAPPENS - once every 24 hours in the running case, so
        // one line a day and not a line a second. It also CLEARS what was last said, so the failure that
        // follows a success is said again rather than being swallowed as a repeat.
        if (answer.said !== undefined) log(answer.said);
        said = undefined;
        return fresh;
      }
      // NOTHING USABLE CAME BACK, AND THE LINE A PERSON READS HAS TO SAY WHICH OF TWO THINGS HAPPENED
      // (2026-10-20, finding 11 of card t20261020-191350-4a16).
      //
      // A LEASE THAT NEVER CAME BACK is a refusal, and the account's own sentence is its reason ("this
      // account has no subscription") - that is what `said` is for, and it stands.
      //
      // A LEASE THAT CAME BACK AND CANNOT BE USED is the other case, and printing `said` there is how the
      // account's SUCCESS WORD became the reason a machine gave for its own failure: `renewLeaseOnFile`
      // answers "renewed", so a machine that then refuses the wire it was handed (a clock ahead of the
      // account's - every end judges `exp` against raw `Date.now()`, and `relay/clock.ts` guards LIVENESS
      // only) logged "renewed" as the reason it had no lease, once a minute, forever. The sentence is built
      // here instead, out of the facts `usableLease` collapsed into its null.
      const why = answer.lease === null ? answer.said : whyUnusable(answer.lease);
      // AND IT IS SAID WHEN IT CHANGES: a machine with no subscription is asked once a minute, and one
      // sentence a minute forever is the noise this remembers its way out of.
      if (why !== undefined && why !== said) {
        said = why;
        log(why);
      }
      return null;
    } catch (e) {
      // AN ASK THAT THREW IS A REASON LIKE ANY OTHER. This runs from a timer, and a tick that throws is a
      // line nobody reads.
      const line = "asking for a lease failed: " + (e instanceof Error ? e.message : String(e));
      if (line !== said) {
        said = line;
        log(line);
      }
      return null;
    }
  }

  /**
   * WHY A WIRE THAT CAME BACK IS NOT ONE THIS MACHINE MAY DIAL WITH.
   *
   * `usableLease` answers one null for three different facts, and this is the line a person reads: bytes that
   * are not a lease at all, a lease the account issued to ANOTHER device, and one whose `exp` has already
   * passed. Never a device id, which is the rule every line in this file follows.
   *
   * THE THIRD IS THE ONE THAT HAS TO BE SAID OUT LOUD, because it is the only one whose cause is not inside
   * the lease: `exp` is judged against this machine's raw `Date.now()`, so a clock running ahead of the
   * account's by more than the lease life makes every fresh lease unusable at the moment it arrives. Nothing
   * else in this file would tell the person reading the log that, and without this they get the account's
   * success word instead (see `ask` above).
   */
  function whyUnusable(lease: string): string {
    const parsed = parseLease(lease);
    if (parsed === null) return "the account answered with something that is not a lease";
    if (parsed.fields.deviceId !== deviceId) {
      return "the lease the account issued is for another device";
    }
    return "the lease the account issued had already expired by this machine's own clock";
  }

  // THE WIRE THIS LINK MAY DIAL WITH, and whether it has been stopped: `keepLease` below is the only other
  // reader of either.
  let wire: string | null = null;
  let stopped = false;
  // **THE LEASE IS RENEWED BEFORE ANYTHING READS ONE, AND THEN AGAIN WHENEVER IT STOPS BEING USABLE.** This is
  // the first ask, and its answer decides whether a link exists at all: a machine that starts with an expired
  // lease asks HERE, before the read, which is what a machine whose lease ran out while it was UP needs too -
  // there the ask comes from the lease timer below instead. The renewal used to live in `serve.ts`, one call away
  // from the read it exists for, and so it happened once, at boot.
  wire = usableLease(opts.lease ?? null, deviceId, Date.now());
  if (wire === null) wire = await ask();
  // **NOTHING TO DIAL WITH IS NOT NOTHING TO DO** (2026-10-20, finding 1 of card t20261020-0844): the link is
  // built either way, and what a missing wire costs is the DIAL - `connect()` at the bottom is behind the same
  // test. This used to `return null` here, sixty lines above the timer that drives every ask, so a machine in
  // this state had nothing that would ever ask again; the sentence below promised a retry the code did not have.
  if (wire === null) {
    log(
      opts.lease
        ? "this machine has a lease on file but it is expired or names another device - the relay will refuse until a new one is issued"
        : "no relay lease on this machine - the relay will refuse it until one is issued",
    );
    // **AND NO DIAL** (Xiaohu, 2026-10-12: the relay is off until the machine is signed in). A machine with a
    // relay section and no usable lease USED TO dial anyway and be refused - a log line and a mystery. Nothing
    // is lost by not dialling: the relay can do nothing for a machine it will refuse, and the sentence above is
    // the whole diagnosis. A lease arrives from the panel's Sign in, from `loom account login`, or from THE
    // LEASE TIMER'S OWN ASK - and that last one is what this fix restored, because the ask is made again only while
    // there is a link to make it from.
  }
  // ONE loopback door, and a StreamDoor for each browser: the door is stateless and shared, while a
  // StreamDoor keeps what it is serving by stream id, and every browser's session numbers its streams again.
  const loopback = loopbackDoor(opts.port, { stamp: opts.stamp });
  const client = new DialOut({
    url: opts.config.url,
    transport: opts.transport ?? webSocketTransport(),
    protocols: admissionProtocols(token, wire),
    session: deviceSessions({
      aead: runtimeAead(),
      deriveKey: hkdfKey,
      deviceKey,
      // THE PORT IS IN THE HELLO because a phone pins an id derived from (key, port) and has to derive it
      // itself to check the device it was handed (`protocol.ts` `DeviceHello.port`).
      port: opts.port,
    }),
    handler: () => new StreamDoor({ door: loopback, log }),
    log,
  });

  /**
   * THE LEASE'S ONE TIMER (2026-12-20): armed at the wire's own `exp` while the wire is usable, because that
   * instant is the event a lease has - nothing about it changes before then, so there is nothing to look at - and
   * `LEASE_ASK_RETRY_MS` after an ask that landed nothing usable, which is a retry after a failure. It used to be
   * a check on the 1 s heartbeat tick, re-reading `exp` every second to notice the moment this timer is armed
   * for. The page's credential has the same shape (`client/platform.relay.js` `armRenewal`).
   *
   * **AND THIS IS STILL THE OCCASION THAT BREAKS THE DEADLOCK** (finding 1 of card t20261020-0844): a machine
   * whose lease has run out is a machine the dialer REFUSES TO DIAL, so an occasion hung off "before a dial"
   * is unreachable by exactly the machine it exists for. This timer runs in every state the link has.
   */
  let leaseTimer: ReturnType<typeof setTimeout> | undefined;
  let askedAt = Number.NEGATIVE_INFINITY;
  function armLease(): void {
    clearTimeout(leaseTimer);
    if (stopped || opts.renew === undefined) return;
    const exp = usableLease(wire, deviceId, Date.now()) === null
      ? null
      : parseLease(wire)?.fields.exp ?? null;
    // AND NEVER SOONER THAN `LEASE_ASK_RETRY_MS` AFTER THE LAST ASK: a clock running ahead of the account's by
    // nearly a lease life makes every fresh lease expire a moment after it lands, and that must still be one
    // ask a minute rather than one a second.
    const ms = Math.max(
      exp === null ? LEASE_ASK_RETRY_MS : exp - Date.now(),
      askedAt + LEASE_ASK_RETRY_MS - Date.now(),
    );
    // CLAMPED to what `setTimeout` can hold: a longer delay fires AT ONCE, and `keepLease` would re-arm it
    // forever. A lease that outlives 24.8 days is re-armed here once per clamp, which is not a poll.
    // AND ITS REJECTION IS SAID, NOT LEFT UNHANDLED: an unhandled rejection ends a Deno process, so a throw in
    // `keepLease` would take loombot down with it. The `finally` there re-arms this timer either way.
    leaseTimer = setTimeout(
      () =>
        keepLease().catch((e) =>
          log("relay: lease renewal failed: " + (e instanceof Error ? e.message : String(e)))
        ),
      Math.min(Math.max(ms, 0), 2 ** 31 - 1),
    );
  }

  async function keepLease(): Promise<void> {
    // THE RE-ARM IS A `finally`: this timer is the renewal's only occasion, so a throw anywhere below - an
    // `offer` or a `connect` that fails - must not end renewals for the life of the process, which the old 1 s
    // tick could not be broken into doing. `armLease` itself does nothing once the link is stopped.
    try {
      if (stopped) return;
      if (usableLease(wire, deviceId, Date.now()) === null) {
        askedAt = Date.now();
        const fresh = await ask();
        if (stopped) return;
        if (fresh !== null && fresh !== wire) {
          wire = fresh;
          // WHAT THE NEXT DIAL OFFERS (`relay/dial_out.ts` `offer`). A dial already out keeps the list it offered,
          // so this is safe in any state: the worst case is one redial carrying the wire that just died, which the
          // relay refuses in the sentence it refuses everything with, and the dial after that carries this one.
          client.offer(admissionProtocols(token, fresh));
          // **AND THE FIRST DIAL, FOR A LINK THAT HAS NEVER MADE ONE** (finding 1 of card t20261020-0844): `idle`
          // is exactly the state a machine that booted with NO usable wire is in - the client exists and was never
          // connected - and this is the wire that changes it. In any other state a dial is already out or a socket
          // is up, and `connect()` there is refused by the backoff (`RECONNECT_STATE`); a LIVE link replaces what
          // it offers instead, which is the line above.
          if (client.state === "idle") client.connect();
        }
      }
    } finally {
      armLease();
    }
  }

  const handle: RelayHandle = {
    deviceId,
    state: (frame) => client.sayState(frame),
    client,
    stop() {
      stopped = true;
      clearInterval(timer);
      clearTimeout(leaseTimer);
      client.stop();
    },
  };
  // THE DIALER'S SECOND: the heartbeat and the retry, which are the protocol (`relay/dial_out.ts`), and nothing
  // else - the lease has its own timer.
  const timer = setInterval(() => client.tick(), RELAY_TICK_MS);
  // **THE DIAL IS WHAT A WIRE BUYS** (finding 1 of card t20261020-0844): with no usable lease the link still
  // arms its lease timer - which is the whole of the fix, because the timer is the renewal's only occasion -
  // and what it does not do is dial. `keepLease` connects it the moment an ask lands a wire.
  armLease();
  if (wire !== null) client.connect();
  return handle;
}
