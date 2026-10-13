/* loom-relay-page-bundle build=21096e19f8fefe88 - built by `deno run -A relay/peer/build.ts`; do not edit by hand */
(() => {
  // relay/protocol.ts
  var PROTOCOL_VERSION = 1;
  var TYPE_CODE = {
    open: 1,
    data: 2,
    close: 3,
    reset: 4
  };
  var CODE_TYPE = {
    1: "open",
    2: "data",
    3: "close",
    4: "reset"
  };
  var HEADER_BYTES = 14;
  var MAX_PAYLOAD_BYTES = 1 << 20;
  var HEARTBEAT_MS = 3e4;
  var IDLE_TIMEOUT_MS = 9e4;
  var HANDSHAKE_NONCE_BYTES = 32;
  var HELLO_VERSION = 1;
  var NONCE_WINDOW = 64;
  var EMPTY = new Uint8Array(0);
  var RelayProtocolError = class extends Error {
    code;
    /** The stream this is about, or `null` when the frame did not decode far enough to name one. */
    streamId;
    scope;
    /** The numbers behind the refusal (claimed vs actual, expected vs received), for a log or a test. */
    detail;
    constructor(code, message, opts = {}) {
      super(message);
      this.name = "RelayProtocolError";
      this.code = code;
      this.streamId = opts.streamId ?? null;
      this.scope = opts.scope ?? "link";
      this.detail = opts.detail ?? {};
    }
  };
  function where(streamId) {
    return streamId === null ? "no stream known" : "stream=" + streamId;
  }
  function readU32(bytes, at) {
    return (bytes[at] << 24 | bytes[at + 1] << 16 | bytes[at + 2] << 8 | bytes[at + 3]) >>> 0;
  }
  function writeU32(out, at, value) {
    out[at] = value >>> 24 & 255;
    out[at + 1] = value >>> 16 & 255;
    out[at + 2] = value >>> 8 & 255;
    out[at + 3] = value & 255;
  }
  function checkStreamId(streamId, what) {
    if (!Number.isInteger(streamId) || streamId < 1 || streamId > 4294967295) {
      throw new RelayProtocolError("FRAME_STREAM_ID", what + ": " + String(streamId) + " is not a stream id", {
        detail: {
          streamId: String(streamId)
        }
      });
    }
  }
  function checkCounter(counter, what) {
    if (!Number.isInteger(counter) || counter < 0 || counter > 4294967295) {
      throw new RelayProtocolError("FRAME_COUNTER", what + ": " + String(counter) + " is not a counter", {
        detail: {
          counter: String(counter)
        }
      });
    }
  }
  function encodeFrame(frame) {
    const type = TYPE_CODE[frame.type];
    if (type === void 0) {
      throw new RelayProtocolError("FRAME_TYPE", "not a frame type: " + String(frame.type), {
        streamId: Number.isInteger(frame.streamId) ? frame.streamId : null
      });
    }
    checkStreamId(frame.streamId, "encoding");
    checkCounter(frame.counter, "encoding");
    if (frame.bytes.length > MAX_PAYLOAD_BYTES) {
      throw new RelayProtocolError("FRAME_TOO_LARGE", where(frame.streamId) + ": a payload of " + frame.bytes.length + " bytes is over the " + MAX_PAYLOAD_BYTES + "-byte cap; a payload is a chunk, so chunk it", {
        streamId: frame.streamId,
        detail: {
          length: frame.bytes.length,
          cap: MAX_PAYLOAD_BYTES
        }
      });
    }
    const out = new Uint8Array(HEADER_BYTES + frame.bytes.length);
    out[0] = PROTOCOL_VERSION;
    out[1] = type;
    writeU32(out, 2, frame.streamId);
    writeU32(out, 6, frame.counter);
    writeU32(out, 10, frame.bytes.length);
    out.set(frame.bytes, HEADER_BYTES);
    return out;
  }
  function decodeFrame(message) {
    const named = message.length >= 6 ? readU32(message, 2) : null;
    if (message.length < HEADER_BYTES) {
      throw new RelayProtocolError("FRAME_SHORT", where(named) + ": " + message.length + " bytes is less than a " + HEADER_BYTES + "-byte header", {
        streamId: named,
        detail: {
          arrived: message.length,
          header: HEADER_BYTES
        }
      });
    }
    const streamId = readU32(message, 2);
    if (message[0] !== PROTOCOL_VERSION) {
      throw new RelayProtocolError("FRAME_VERSION", where(streamId) + ": frame version " + message[0] + ", and this end speaks " + PROTOCOL_VERSION, {
        streamId,
        detail: {
          version: message[0],
          speaks: PROTOCOL_VERSION
        }
      });
    }
    const type = CODE_TYPE[message[1]];
    if (type === void 0) {
      throw new RelayProtocolError("FRAME_TYPE", where(streamId) + ": frame type " + message[1] + " is not one of the four", {
        streamId,
        detail: {
          type: message[1]
        }
      });
    }
    if (streamId === 0) {
      throw new RelayProtocolError("FRAME_STREAM_ID", where(streamId) + ": 0 is not a stream id", {
        streamId,
        detail: {
          streamId: 0
        }
      });
    }
    const counter = readU32(message, 6);
    const claimed = readU32(message, 10);
    const arrived2 = message.length - HEADER_BYTES;
    if (claimed > MAX_PAYLOAD_BYTES) {
      throw new RelayProtocolError("FRAME_TOO_LARGE", where(streamId) + ": the header claims " + claimed + " bytes, over the " + MAX_PAYLOAD_BYTES + "-byte cap", {
        streamId,
        detail: {
          claimed,
          cap: MAX_PAYLOAD_BYTES
        }
      });
    }
    if (claimed > arrived2) {
      throw new RelayProtocolError("FRAME_TRUNCATED", where(streamId) + ": the header claims " + claimed + " bytes and " + arrived2 + " arrived", {
        streamId,
        detail: {
          claimed,
          arrived: arrived2
        }
      });
    }
    if (claimed < arrived2) {
      throw new RelayProtocolError("FRAME_TRAILING", where(streamId) + ": the header claims " + claimed + " bytes and " + arrived2 + " arrived after it", {
        streamId,
        detail: {
          claimed,
          arrived: arrived2
        }
      });
    }
    return {
      type,
      streamId,
      counter,
      bytes: message.slice(HEADER_BYTES)
    };
  }
  function hex(bytes) {
    let out = "";
    for (const b of bytes) out += b.toString(16).padStart(2, "0");
    return out;
  }
  var Stream = class {
    id;
    openedBy;
    link;
    sentOpen = false;
    sendState = "open";
    recvState = "open";
    /** Internal: a stream is made by its link, which is also what allocates its frames. */
    constructor(link, id, openedBy) {
      this.link = link;
      this.id = id;
      this.openedBy = openedBy;
    }
    /** What this end may still send. */
    get send() {
      return this.sendState;
    }
    /** What the other end may still send. */
    get recv() {
      return this.recvState;
    }
    get status() {
      if (this.sendState === "reset" || this.recvState === "reset") return "reset";
      if (this.sendState === "closed" && this.recvState === "closed") return "closed";
      if (this.sendState === "closed" || this.recvState === "closed") return "half-closed";
      return "open";
    }
    /** Both halves are done, so nothing more can legally name this id. */
    get over() {
      return this.sendState !== "open" && this.recvState !== "open";
    }
    /**
     * The frame that starts this stream, once. Only the end that allocated the id may send it: an id the
     * other end chose is the other end's to open, and a frame that opened it twice would merge two streams.
     */
    open() {
      if (this.openedBy !== "local") {
        throw new RelayProtocolError("STREAM_NOT_OPEN", where(this.id) + ": this end did not allocate that id, so it is not this end's to open", {
          streamId: this.id,
          scope: "stream"
        });
      }
      if (this.sentOpen) {
        throw new RelayProtocolError("STREAM_EXISTS", where(this.id) + ": this stream has already been opened", {
          streamId: this.id,
          scope: "stream"
        });
      }
      this.sentOpen = true;
      return this.link.nextFrame(this, "open");
    }
    /** One chunk. `bytes` is empty until the caller seals something into it. */
    data() {
      this.requireSending("data");
      return this.link.nextFrame(this, "data");
    }
    /**
     * This end is done sending: no more `data` from here, and the other end may still be mid-response.
     *
     * A SECOND close is refused rather than sent, on both ends of the wire. A close is a claim about the end
     * of a body, so two of them mean the sender has lost track of the stream - and a stream whose end is
     * claimed twice is exactly how a response gets mistaken for a complete one.
     */
    close() {
      this.requireSending("close");
      this.sendState = "closed";
      const frame = this.link.nextFrame(this, "close");
      this.link.forgetIfOver(this);
      return frame;
    }
    /**
     * Abandon the stream, both halves at once - or `null` when there is nothing left to abandon.
     *
     * A close is a claim; a reset is giving up, and giving up twice is the same giving up. So this is the one
     * frame that is legal in EVERY live state: the two ends can cross a close and a reset, and refusing the
     * loser of that crossing would tear down a link over a benign race. The local case returns `null` rather
     * than throwing for the same reason the receive side tolerates the crossing - the cleanup path that
     * abandons a stream it may or may not still hold is a normal caller, not a bug. What is NOT tolerated is a
     * reset naming a stream that is already finished: there is nothing there to abandon.
     */
    reset() {
      if (this.over) return null;
      this.sendState = "reset";
      this.recvState = "reset";
      const frame = this.link.nextFrame(this, "reset");
      this.link.forgetIfOver(this);
      return frame;
    }
    /** Internal: the peer closed its half. */
    closeRemote() {
      this.recvState = "closed";
    }
    /** Internal: the peer abandoned the stream, which ends both halves - there is nothing to answer with. */
    abandon() {
      this.sendState = "reset";
      this.recvState = "reset";
    }
    requireSending(what) {
      if (this.sendState === "reset") {
        throw new RelayProtocolError("STREAM_RESET", where(this.id) + ": this stream was reset, so " + what + " is too late", {
          streamId: this.id,
          scope: "stream"
        });
      }
      if (this.sendState === "closed") {
        throw new RelayProtocolError("STREAM_CLOSED", where(this.id) + ": this end already closed the stream, so " + what + " is too late", {
          streamId: this.id,
          scope: "stream"
        });
      }
    }
  };
  var Link = class {
    role;
    byId = /* @__PURE__ */ new Map();
    nextLocalId;
    localHigh = 0;
    remoteHigh = 0;
    sendCounter = 0;
    expectCounter = 0;
    constructor(role) {
      this.role = role;
      this.nextLocalId = role === "peer" ? 1 : 2;
    }
    /** How many frames this end has sent. The next one is this value. */
    get sent() {
      return this.sendCounter;
    }
    /** The counter this end expects next from the peer. Unmoved by a refusal, which is asserted. */
    get expected() {
      return this.expectCounter;
    }
    /** A new stream this end owns: its id is taken from this role's parity, increasing, never reused. */
    open() {
      const id = this.nextLocalId;
      this.nextLocalId += 2;
      this.localHigh = id;
      const stream = new Stream(this, id, "local");
      this.byId.set(id, stream);
      return stream;
    }
    /** The live stream with that id, or `null` - a stream that is over is not in the table any more. */
    stream(id) {
      return this.byId.get(id) ?? null;
    }
    /** Every live stream, oldest id first. */
    streams() {
      return [
        ...this.byId.values()
      ].sort((a, b) => a.id - b.id);
    }
    /**
     * One frame from the peer, or a named refusal. The stream it returns is the one the frame is about.
     *
     * THE COUNTER IS JUDGED FIRST, before anything about the stream: whether a frame is the one that came
     * next is a fact about the direction, and reporting a stream-level complaint about a frame that was not
     * even next would name the wrong problem.
     */
    accept(frame) {
      if (frame.counter !== this.expectCounter) {
        throw new RelayProtocolError("FRAME_OUT_OF_ORDER", where(frame.streamId) + ": expected counter " + this.expectCounter + " in this direction and " + frame.counter + " arrived", {
          streamId: frame.streamId,
          detail: {
            expected: this.expectCounter,
            received: frame.counter
          }
        });
      }
      const live = this.byId.get(frame.streamId) ?? null;
      if (live === null) return this.acceptOnFreshId(frame);
      if (frame.type === "open") {
        throw new RelayProtocolError("STREAM_EXISTS", where(frame.streamId) + ": that id is already open", {
          streamId: frame.streamId
        });
      }
      if (frame.type === "reset") {
        live.abandon();
      } else {
        if (live.recv === "reset") {
          throw new RelayProtocolError("STREAM_RESET", where(frame.streamId) + ": that stream was reset, so " + frame.type + " belongs to no one", {
            streamId: frame.streamId,
            scope: "stream"
          });
        }
        if (live.recv === "closed") {
          throw new RelayProtocolError("STREAM_CLOSED", where(frame.streamId) + ": the peer already closed that stream, so a second " + frame.type, {
            streamId: frame.streamId,
            scope: "stream"
          });
        }
        if (frame.type === "close") live.closeRemote();
      }
      this.expectCounter += 1;
      this.forgetIfOver(live);
      return live;
    }
    /** A frame for an id the table does not hold: a new stream, or one that is finished, or nonsense. */
    acceptOnFreshId(frame) {
      if (this.allocates(frame.streamId)) {
        if (frame.streamId <= this.localHigh) {
          throw new RelayProtocolError("STREAM_CLOSED", where(frame.streamId) + ": that stream is over (this end allocated it, and it ended)", {
            streamId: frame.streamId,
            scope: "stream"
          });
        }
        throw new RelayProtocolError("STREAM_OWNER", where(frame.streamId) + ": ids of this parity are this end's to allocate, and it never did", {
          streamId: frame.streamId
        });
      }
      if (frame.streamId <= this.remoteHigh) {
        throw new RelayProtocolError("STREAM_CLOSED", where(frame.streamId) + ": that stream is over (the peer allocated it, and it ended)", {
          streamId: frame.streamId,
          scope: "stream"
        });
      }
      if (frame.type !== "open") {
        throw new RelayProtocolError("STREAM_UNKNOWN", where(frame.streamId) + ": no stream was ever opened there, and " + frame.type + " cannot open one", {
          streamId: frame.streamId
        });
      }
      const fresh = new Stream(this, frame.streamId, "remote");
      this.byId.set(frame.streamId, fresh);
      this.remoteHigh = frame.streamId;
      this.expectCounter += 1;
      return fresh;
    }
    /** Internal: the id space this role allocates from. The peer takes odd, the device even. */
    allocates(id) {
      return id % 2 === (this.role === "peer" ? 1 : 0);
    }
    /** Internal: the next frame this end sends, with the counter this end is up to. */
    nextFrame(stream, type) {
      const frame = {
        type,
        streamId: stream.id,
        counter: this.sendCounter,
        bytes: EMPTY
      };
      this.sendCounter += 1;
      return frame;
    }
    /** Internal: a stream with both halves done is dropped; its id is remembered by the high-water mark. */
    forgetIfOver(stream) {
      if (stream.over) this.byId.delete(stream.id);
    }
  };
  var NONCE_BYTES = 12;
  var DIRECTION = {
    peer: 1,
    device: 2
  };
  function other(role) {
    return role === "peer" ? "device" : "peer";
  }
  function frameNonce(sender, counter) {
    const nonce = new Uint8Array(NONCE_BYTES);
    writeU32(nonce, 0, DIRECTION[sender]);
    writeU32(nonce, 4, Math.floor(counter / 4294967296));
    writeU32(nonce, 8, counter >>> 0);
    return nonce;
  }
  function frameAad(frame) {
    const type = TYPE_CODE[frame.type];
    if (type === void 0) {
      throw new RelayProtocolError("FRAME_TYPE", "not a frame type: " + String(frame.type), {
        streamId: Number.isInteger(frame.streamId) ? frame.streamId : null
      });
    }
    const out = new Uint8Array(6);
    out[0] = PROTOCOL_VERSION;
    out[1] = type;
    writeU32(out, 2, frame.streamId);
    return out;
  }
  function encodeHello(hello) {
    if (hello.nonce.length !== HANDSHAKE_NONCE_BYTES) {
      throw new RelayProtocolError("HANDSHAKE_MALFORMED", "the handshake nonce must be " + HANDSHAKE_NONCE_BYTES + " bytes and this one is " + hello.nonce.length, {
        detail: {
          nonce: hello.nonce.length
        }
      });
    }
    if (hello.deviceKey.length < 1 || hello.deviceKey.length > 255 || hello.ephemeral.length < 1 || hello.ephemeral.length > 255) {
      throw new RelayProtocolError("HANDSHAKE_MALFORMED", "a key or ephemeral length outside 1..255 cannot be encoded", {
        detail: {
          key: hello.deviceKey.length,
          ephemeral: hello.ephemeral.length
        }
      });
    }
    const out = new Uint8Array(1 + HANDSHAKE_NONCE_BYTES + 2 + hello.deviceKey.length + hello.ephemeral.length);
    out[0] = HELLO_VERSION;
    out.set(hello.nonce, 1);
    out[1 + HANDSHAKE_NONCE_BYTES] = hello.deviceKey.length;
    out.set(hello.deviceKey, 2 + HANDSHAKE_NONCE_BYTES);
    const at = 2 + HANDSHAKE_NONCE_BYTES + hello.deviceKey.length;
    out[at] = hello.ephemeral.length;
    out.set(hello.ephemeral, at + 1);
    return out;
  }
  function decodeHello(bytes) {
    const fixed = 2 + HANDSHAKE_NONCE_BYTES;
    if (bytes.length < fixed) {
      throw new RelayProtocolError("HANDSHAKE_MALFORMED", "a hello is at least " + fixed + " bytes and " + bytes.length + " arrived", {
        detail: {
          arrived: bytes.length
        }
      });
    }
    if (bytes[0] !== HELLO_VERSION) {
      throw new RelayProtocolError("HANDSHAKE_VERSION", "hello version " + bytes[0] + ", and this end speaks " + HELLO_VERSION, {
        detail: {
          version: bytes[0]
        }
      });
    }
    const keyLen = bytes[1 + HANDSHAKE_NONCE_BYTES];
    const keyAt = fixed;
    const ephLenAt = keyAt + keyLen;
    if (keyLen < 1 || ephLenAt + 1 > bytes.length) {
      throw new RelayProtocolError("HANDSHAKE_MALFORMED", "the hello's key length runs past its own end", {
        detail: {
          keyLen,
          arrived: bytes.length
        }
      });
    }
    const ephLen = bytes[ephLenAt];
    const ephAt = ephLenAt + 1;
    if (ephLen < 1 || ephAt + ephLen !== bytes.length) {
      throw new RelayProtocolError("HANDSHAKE_MALFORMED", "the hello's ephemeral length does not end the record: " + ephLen + " claimed, " + (bytes.length - ephAt) + " there", {
        detail: {
          ephLen,
          arrived: bytes.length - ephAt
        }
      });
    }
    return {
      nonce: bytes.slice(1, 1 + HANDSHAKE_NONCE_BYTES),
      deviceKey: bytes.slice(keyAt, ephLenAt),
      ephemeral: bytes.slice(ephAt)
    };
  }
  var NonceWindow = class {
    capacity;
    live = /* @__PURE__ */ new Set();
    order = [];
    constructor(capacity = NONCE_WINDOW) {
      if (!Number.isInteger(capacity) || capacity < 1) {
        throw new RelayProtocolError("HANDSHAKE_MALFORMED", "a nonce window holds at least one nonce", {
          detail: {
            capacity
          }
        });
      }
      this.capacity = capacity;
    }
    has(nonce) {
      return this.live.has(hex(nonce));
    }
    remember(nonce) {
      const key = hex(nonce);
      if (this.live.has(key)) return;
      this.live.add(key);
      this.order.push(key);
      while (this.order.length > this.capacity) {
        const oldest = this.order.shift();
        if (oldest !== void 0) this.live.delete(oldest);
      }
    }
  };
  var Session = class {
    role;
    aead;
    derive;
    pinned;
    pinnedId;
    deviceIdOf;
    window;
    key = null;
    sealedHigh = -1;
    openedHigh = -1;
    constructor(opts) {
      this.role = opts.role;
      this.aead = opts.aead;
      this.derive = opts.deriveKey;
      this.pinned = opts.pinnedDeviceKey ? opts.pinnedDeviceKey.slice() : null;
      this.pinnedId = opts.pinnedDeviceId ?? null;
      this.deviceIdOf = opts.deviceIdOf ?? null;
      this.window = opts.window ?? new NonceWindow();
      if (this.role === "peer" && this.pinned === null && (this.pinnedId === null || this.deviceIdOf === null)) {
        throw new RelayProtocolError("HANDSHAKE_UNPINNED", "a peer with nothing pinned would accept any device that reached it, which is the whole attack");
      }
    }
    /** True once the handshake has given this end a key. Nothing may be sealed before that. */
    get established() {
      return this.key !== null;
    }
    /**
     * The device side: the hello that goes first, and the nonce in it is the DEVICE's - never the relay's.
     *
     * A nonce this end has already used is refused rather than sent again. That is what catches the failure
     * a random number generator cannot be trusted to stay out of on its own: a constant, a zero, or a seed
     * that did not move, which would otherwise hand every connection the same key and the same counter space.
     */
    hello(parts) {
      if (this.role !== "device") {
        throw new RelayProtocolError("SESSION_ROLE", "only the device side makes the handshake nonce", {
          detail: {
            role: this.role
          }
        });
      }
      if (this.window.has(parts.nonce)) {
        throw new RelayProtocolError("HANDSHAKE_NONCE_REPLAY", "this end has used that handshake nonce before; a fresh one is what makes the counter space fresh");
      }
      const bytes = encodeHello(parts);
      this.window.remember(parts.nonce);
      this.establish(bytes);
      return bytes;
    }
    /**
     * The peer side: take the device's hello, or refuse it - and there are exactly three ways to refuse.
     *
     * The transcript the key is derived from is THE BYTES AS THEY ARRIVED, not a re-encoding of the record:
     * a relay that changed a length byte and nothing else would otherwise change the key on one side only.
     */
    acceptHello(bytes) {
      if (this.role !== "peer") {
        throw new RelayProtocolError("SESSION_ROLE", "only the peer side accepts a device hello", {
          detail: {
            role: this.role
          }
        });
      }
      const hello = decodeHello(bytes);
      if (!this.helloIsThePinnedDevice(hello)) {
        throw new RelayProtocolError("HANDSHAKE_UNPINNED", "that is not the device this end pinned; a relay, an account or anyone else in the middle is exactly who this refuses");
      }
      if (this.window.has(hello.nonce)) {
        throw new RelayProtocolError("HANDSHAKE_NONCE_REPLAY", "that handshake nonce has been accepted before, so it is a replay: the same key and the same counters a second time is nonce reuse");
      }
      this.window.remember(hello.nonce);
      this.establish(bytes.slice());
    }
    /**
     * WHETHER THIS HELLO IS THE PINNED DEVICE'S, by the key or by the id that key makes - and exactly one of the
     * two is set (the constructor refuses a peer with neither).
     *
     * THE ID IS NOT A WEAKER PIN: `deviceIdOf` is the id derivation `admission.ts` uses to name a device at all,
     * so a device can only pass this by presenting a key whose hash is the id - which is the real device's key,
     * because finding another one is a preimage search.
     */
    helloIsThePinnedDevice(hello) {
      if (this.pinned !== null) return hex(this.pinned) === hex(hello.deviceKey);
      if (this.pinnedId === null || this.deviceIdOf === null) return false;
      return this.deviceIdOf(hello.deviceKey) === this.pinnedId;
    }
    /**
     * A sealed frame's bytes. The nonce comes from `frame.counter` and this end's role - and a counter this
     * end has already sealed is refused, because sealing it would use one nonce twice.
     */
    seal(frame, plaintext = EMPTY) {
      const key = this.requireKey();
      if (frame.counter <= this.sealedHigh) {
        throw new RelayProtocolError("SESSION_NONCE_REUSE", where(frame.streamId) + ": counter " + frame.counter + " is not past the last one this end sealed (" + this.sealedHigh + "), and sealing it again would use one nonce twice", {
          streamId: frame.streamId,
          detail: {
            counter: frame.counter,
            sealed: this.sealedHigh
          }
        });
      }
      const sealed = this.aead.seal(key, frameNonce(this.role, frame.counter), frameAad(frame), plaintext);
      this.sealedHigh = frame.counter;
      return sealed;
    }
    /**
     * The plaintext of a sealed frame, or a refusal that says which stream and why.
     *
     * The counter only moves on SUCCESS: a frame that failed its tag (a forgery, a chunk moved between
     * streams, a key that is not the same at both ends) must not be able to advance this end's expectation,
     * or one forged frame would lock out the honest one behind it.
     */
    open(frame, sealed) {
      const key = this.requireKey();
      if (frame.counter <= this.openedHigh) {
        throw new RelayProtocolError("SESSION_NONCE_REUSE", where(frame.streamId) + ": counter " + frame.counter + " is not past the last one opened (" + this.openedHigh + "), so this frame is one this end has already seen", {
          streamId: frame.streamId,
          detail: {
            counter: frame.counter,
            opened: this.openedHigh
          }
        });
      }
      try {
        const plain = this.aead.open(key, frameNonce(other(this.role), frame.counter), frameAad(frame), sealed);
        this.openedHigh = frame.counter;
        return plain;
      } catch (err) {
        throw new RelayProtocolError("SESSION_TAG", where(frame.streamId) + ": the frame did not authenticate" + (err instanceof Error ? " (" + err.message + ")" : ""), {
          streamId: frame.streamId,
          detail: {
            counter: frame.counter
          }
        });
      }
    }
    establish(transcript) {
      this.key = this.derive(transcript);
    }
    requireKey() {
      const key = this.key;
      if (key === null) {
        throw new RelayProtocolError("SESSION_UNAUTHENTICATED", "there is no key yet: the handshake has not completed on this end");
      }
      return key;
    }
  };
  var BACKOFF_BASE_MS = 500;
  var BACKOFF_MAX_MS = 3e4;
  var RELAY_SUBPROTOCOL = "loom-relay.2";
  var DEVICE_GONE_CLOSE = {
    code: 4002,
    reason: "the device went away; dial again"
  };
  var BACKOFF_STABLE_MS = 6e4;
  var Reconnect = class {
    now;
    random;
    baseMs;
    maxMs;
    stableMs;
    heartbeatMs;
    idleTimeoutMs;
    stateName = "idle";
    consecutiveFailures = 0;
    connectedAt = 0;
    lastInbound = 0;
    lastOutbound = 0;
    lastDelay = 0;
    constructor(opts = {}) {
      this.now = opts.now ?? Date.now;
      this.random = opts.random ?? Math.random;
      this.baseMs = opts.baseMs ?? BACKOFF_BASE_MS;
      this.maxMs = opts.maxMs ?? BACKOFF_MAX_MS;
      this.stableMs = opts.stableMs ?? BACKOFF_STABLE_MS;
      this.heartbeatMs = opts.heartbeatMs ?? HEARTBEAT_MS;
      this.idleTimeoutMs = opts.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
    }
    get state() {
      return this.stateName;
    }
    /** How many times in a row this has failed. Zero after a connection that stayed up. */
    get failures() {
      return this.consecutiveFailures;
    }
    /** The delay `disconnected()` decided on. What the caller is waiting out, if it is waiting. */
    get delayMs() {
      return this.lastDelay;
    }
    /** Start a dial. The caller then actually dials; this machine never touches a socket. */
    dial() {
      if (this.stateName !== "idle" && this.stateName !== "waiting") {
        throw this.refuse("dial", [
          "idle",
          "waiting"
        ]);
      }
      this.stateName = "dialing";
      this.lastOutbound = this.now();
    }
    /** The dial worked. */
    connected() {
      if (this.stateName !== "dialing") throw this.refuse("connected", [
        "dialing"
      ]);
      this.stateName = "live";
      this.connectedAt = this.now();
      this.lastInbound = this.connectedAt;
      this.lastOutbound = this.connectedAt;
    }
    /**
     * The connection is gone - a close, an error, or `keepalive()` having said dead. The caller waits for
     * `delayMs` and calls `dial()` again, or calls `stop()` instead.
     */
    disconnected() {
      if (this.stateName !== "live" && this.stateName !== "dialing") {
        throw this.refuse("disconnected", [
          "live",
          "dialing"
        ]);
      }
      const stayed = this.stateName === "live" && this.now() - this.connectedAt >= this.stableMs;
      this.consecutiveFailures = stayed ? 0 : this.consecutiveFailures + 1;
      this.stateName = "waiting";
      this.lastDelay = this.delayFor(this.consecutiveFailures);
      return {
        failures: this.consecutiveFailures,
        delayMs: this.lastDelay
      };
    }
    /**
     * The relay ended this connection on purpose and said to dial again (`DEVICE_GONE_CLOSE`). Not a failure,
     * so nothing is added to the count - a connection that stayed up long enough still forgets what was
     * there, as in `disconnected()` - and the wait is the first rung of the ladder: jittered and never zero, so
     * an end that is told this in a loop cannot spin.
     */
    redialAtOnce() {
      if (this.stateName !== "live" && this.stateName !== "dialing") {
        throw this.refuse("redialAtOnce", [
          "live",
          "dialing"
        ]);
      }
      const stayed = this.stateName === "live" && this.now() - this.connectedAt >= this.stableMs;
      if (stayed) this.consecutiveFailures = 0;
      this.stateName = "waiting";
      this.lastDelay = this.delayFor(1);
      return {
        failures: this.consecutiveFailures,
        delayMs: this.lastDelay
      };
    }
    /** Stop for good: a person turned the relay off, or this end gave up. Nothing dials after this. */
    stop() {
      this.stateName = "stopped";
    }
    /** Something went out. Any frame counts, so an application that is talking does not also ping. */
    sent() {
      this.lastOutbound = this.now();
    }
    /** Something came in - a frame, or a pong. This is what keeps the link from being declared dead. */
    received() {
      this.lastInbound = this.now();
    }
    /**
     * What the caller should do about the link right now: `ping` it, declare it `dead`, or nothing.
     *
     * A QUESTION, not a command: it changes nothing, so a caller that is told to ping and then fails to send
     * one is told again rather than losing its heartbeat. The caller marks `sent()` when it has sent, and the
     * answer to a link that has gone quiet is `dead` - a socket whose peer vanished raises no error, ever.
     */
    keepalive() {
      if (this.stateName !== "live") return null;
      const at = this.now();
      if (at - this.lastInbound >= this.idleTimeoutMs) return "dead";
      if (at - this.lastOutbound >= this.heartbeatMs) return "ping";
      return null;
    }
    /** The next delay: half the ceiling at least, the ceiling at most, and never a spin at zero. */
    delayFor(failures) {
      const ceiling = Math.min(this.maxMs, this.baseMs * Math.pow(2, Math.max(0, failures - 1)));
      const spread = Math.min(1, Math.max(0, this.random()));
      return Math.round(ceiling / 2 + ceiling / 2 * spread);
    }
    refuse(what, from) {
      return new RelayProtocolError("RECONNECT_STATE", "cannot " + what + " from " + this.stateName + "; that is only legal from " + from.join(" or "), {
        detail: {
          state: this.stateName
        }
      });
    }
  };

  // relay/admission.ts
  var ADMISSION_INFO = new TextEncoder().encode("loom relay admission v1");
  var ADMISSION_TOKEN_BYTES = 32;
  var DEVICE_ID_HEX_DIGITS = 32;
  var ADMISSION_PREFIX = "loom-admit.";
  var B64URL = /^[A-Za-z0-9_-]{43}$/;
  function toBase64Url(bytes) {
    let text = "";
    for (const byte of bytes) text += String.fromCharCode(byte);
    return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  }
  function fromBase64Url(text) {
    const padded = text.replaceAll("-", "+").replaceAll("_", "/") + "=";
    return Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
  }
  function hex2(bytes) {
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  async function admissionToken(deviceKey) {
    const material = await crypto.subtle.importKey("raw", new Uint8Array(deviceKey), "HKDF", false, [
      "deriveBits"
    ]);
    const bits = await crypto.subtle.deriveBits({
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: ADMISSION_INFO
    }, material, ADMISSION_TOKEN_BYTES * 8);
    return toBase64Url(new Uint8Array(bits));
  }
  async function deviceIdOfToken(token) {
    if (!B64URL.test(token)) return null;
    const bytes = fromBase64Url(token);
    if (bytes.length !== ADMISSION_TOKEN_BYTES) return null;
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return hex2(new Uint8Array(digest)).slice(0, DEVICE_ID_HEX_DIGITS);
  }
  async function deviceIdOfKey(deviceKey) {
    return await deviceIdOfToken(await admissionToken(deviceKey));
  }
  function admissionProtocols(token, lease) {
    const offered = [
      RELAY_SUBPROTOCOL,
      ADMISSION_PREFIX + token
    ];
    if (lease) offered.push(lease);
    return offered;
  }
  function clientLeaseProtocols(lease) {
    return [
      RELAY_SUBPROTOCOL,
      lease
    ];
  }

  // deno:https://jsr.io/@noble/ciphers/2.4.0/src/utils.ts
  function isBytes(a) {
    return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array" && "BYTES_PER_ELEMENT" in a && a.BYTES_PER_ELEMENT === 1;
  }
  var atitle = (title) => title ? `"${title}" ` : "";
  function abool(value, title = "") {
    if (typeof value !== "boolean") throw new TypeError(atitle(title) + "expected boolean, got type=" + typeof value);
    return value;
  }
  function anumber(n, title = "") {
    if (typeof n !== "number") throw new TypeError(atitle(title) + "expected number, got " + typeof n);
    if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(atitle(title) + "expected integer >= 0, got " + n);
    return n;
  }
  function abytes(value, length, title = "") {
    if (isBytes(value) && (length === void 0 || value.length === length)) return value;
    if (length !== void 0) anumber(length, "length");
    const bytes = isBytes(value);
    const ofLen = length !== void 0 ? ` of length ${length}` : "";
    const got = bytes ? `length=${value.length}` : `type=${typeof value}`;
    const message = atitle(title) + "expected Uint8Array" + ofLen + ", got " + got;
    if (!bytes) throw new TypeError(message);
    throw new RangeError(message);
  }
  var aobject = (value, label) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new TypeError(label === "object" ? "expected valid options object" : `"${label}" expected object, got type=${typeof value}`);
  };
  function aexists(instance, checkFinished = true) {
    if (instance.destroyed) throw new Error("hash was destroyed");
    if (checkFinished && instance.finished) throw new Error("digest() was already called");
  }
  function aoutput(out, instance) {
    abytes(out, void 0, "output");
    const min = instance.outputLen;
    if (!(out.length >= min)) {
      throw new RangeError('"output" expected length >= ' + min);
    }
  }
  function u32(arr) {
    return new Uint32Array(arr.buffer, arr.byteOffset, Math.floor(arr.byteLength / 4));
  }
  function clean(...arrays) {
    for (let i = 0; i < arrays.length; i++) {
      arrays[i].fill(0);
    }
  }
  function createView(arr) {
    return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
  }
  var isLE = /* @__PURE__ */ (() => new Uint8Array(new Uint32Array([
    287454020
  ]).buffer)[0] === 68)();
  function byteSwap(word) {
    return word << 24 & 4278190080 | word << 8 & 16711680 | word >>> 8 & 65280 | word >>> 24 & 255;
  }
  function byteSwap32(arr) {
    for (let i = 0; i < arr.length; i++) {
      arr[i] = byteSwap(arr[i]);
    }
    return arr;
  }
  var swap32IfBE = isLE ? (u) => u : byteSwap32;
  function overlapBytes(a, b) {
    if (!a.byteLength || !b.byteLength) return false;
    return a.buffer === b.buffer && // best we can do, may fail with an obscure Proxy
    a.byteOffset < b.byteOffset + b.byteLength && // a starts before b end
    b.byteOffset < a.byteOffset + a.byteLength;
  }
  function complexOverlapBytes(input, output) {
    if (overlapBytes(input, output) && input.byteOffset < output.byteOffset) throw new Error("complex overlap of input and output is not supported");
  }
  function checkOpts(defaults, opts) {
    aobject(defaults, "defaults");
    aobject(opts, "opts");
    const merged = Object.assign(defaults, opts);
    return merged;
  }
  function equalBytes(a, b) {
    a = abytes(a);
    b = abytes(b);
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    return diff === 0;
  }
  function wrapMacConstructor(keyLen, macCons, fromMsg) {
    const mac = macCons;
    const getArgs = fromMsg || (() => []);
    const macC = (msg, key) => mac(key, ...getArgs(msg)).update(msg).digest();
    const tmp = mac(new Uint8Array(keyLen), ...getArgs(new Uint8Array(0)));
    macC.outputLen = tmp.outputLen;
    macC.blockLen = tmp.blockLen;
    macC.create = (key, ...args) => mac(key, ...args);
    return macC;
  }
  var wrapCipher = /* @__NO_SIDE_EFFECTS__ */ (params, constructor) => {
    function wrappedCipher(key, ...args) {
      abytes(key, void 0, "key");
      if (params.nonceLength !== void 0) {
        const nonce = args[0];
        abytes(nonce, params.varSizeNonce ? void 0 : params.nonceLength, "nonce");
      }
      const tagl = params.tagLength;
      const aadStart = params.nonceLength !== void 0 ? 1 : 0;
      if (!params.withAAD) {
        for (let i = aadStart; i < args.length; i++) if (isBytes(args[i])) throw new Error("AAD not supported");
      }
      if (params.withAAD && args[aadStart] !== void 0) abytes(args[aadStart], void 0, "AAD");
      const cipher = constructor(key, ...args);
      const checkOutput = (fnLength, output) => {
        if (output !== void 0) {
          if (fnLength !== 2) throw new Error("cipher output not supported");
          abytes(output, void 0, "output");
        }
      };
      let called = false;
      const wrCipher = {
        encrypt(data, output) {
          if (called) throw new Error("cannot encrypt() twice with same key + nonce");
          called = true;
          abytes(data, void 0, "data");
          checkOutput(cipher.encrypt.length, output);
          return cipher.encrypt(data, output);
        },
        decrypt(data, output) {
          abytes(data, void 0, "data");
          if (tagl && data.length < tagl) throw new Error('"ciphertext" expected length >= tagLength=' + tagl);
          checkOutput(cipher.decrypt.length, output);
          return cipher.decrypt(data, output);
        }
      };
      return wrCipher;
    }
    Object.assign(wrappedCipher, params);
    return wrappedCipher;
  };
  function getOutput(expectedLength, out, onlyAligned = true) {
    if (out === void 0) return new Uint8Array(expectedLength);
    abytes(out, expectedLength, "output");
    if (onlyAligned && !isAligned32(out)) throw new Error("invalid output, must be aligned");
    return out;
  }
  function u64Lengths(dataLength, aadLength, isLE2) {
    anumber(dataLength);
    anumber(aadLength);
    abool(isLE2);
    const num = new Uint8Array(16);
    const view = createView(num);
    view.setBigUint64(0, BigInt(aadLength), isLE2);
    view.setBigUint64(8, BigInt(dataLength), isLE2);
    return num;
  }
  function isAligned32(bytes) {
    return bytes.byteOffset % 4 === 0;
  }
  function copyBytes(bytes) {
    return Uint8Array.from(abytes(bytes));
  }

  // deno:https://jsr.io/@noble/ciphers/2.4.0/src/_arx.ts
  var encodeStr = (str) => Uint8Array.from(str.split(""), (c) => c.charCodeAt(0));
  var sigma16_32 = /* @__PURE__ */ (() => swap32IfBE(u32(encodeStr("expand 16-byte k"))))();
  var sigma32_32 = /* @__PURE__ */ (() => swap32IfBE(u32(encodeStr("expand 32-byte k"))))();
  function rotl(a, b) {
    return a << b | a >>> 32 - b;
  }
  var BLOCK_LEN = 64;
  var BLOCK_LEN32 = 16;
  var MAX_COUNTER = /* @__PURE__ */ (() => 2 ** 32 - 1)();
  var U32_EMPTY = /* @__PURE__ */ Uint32Array.of();
  function runCipher(core, sigma, key, nonce, data, output, counter, rounds) {
    const len = data.length;
    const block = new Uint8Array(BLOCK_LEN);
    const b32 = u32(block);
    const isAligned = isLE && isAligned32(data) && isAligned32(output);
    const d32 = isAligned ? u32(data) : U32_EMPTY;
    const o32 = isAligned ? u32(output) : U32_EMPTY;
    if (!isLE) {
      for (let pos = 0; pos < len; counter++) {
        core(sigma, key, nonce, b32, counter, rounds);
        swap32IfBE(b32);
        if (counter >= MAX_COUNTER) throw new Error("arx: counter overflow");
        const take = Math.min(BLOCK_LEN, len - pos);
        for (let j = 0, posj; j < take; j++) {
          posj = pos + j;
          output[posj] = data[posj] ^ block[j];
        }
        pos += take;
      }
      return;
    }
    for (let pos = 0; pos < len; counter++) {
      core(sigma, key, nonce, b32, counter, rounds);
      if (counter >= MAX_COUNTER) throw new Error("arx: counter overflow");
      const take = Math.min(BLOCK_LEN, len - pos);
      if (isAligned && take === BLOCK_LEN) {
        const pos32 = pos / 4;
        if (pos % 4 !== 0) throw new Error("arx: invalid block position");
        for (let j = 0, posj; j < BLOCK_LEN32; j++) {
          posj = pos32 + j;
          o32[posj] = d32[posj] ^ b32[j];
        }
        pos += BLOCK_LEN;
        continue;
      }
      for (let j = 0, posj; j < take; j++) {
        posj = pos + j;
        output[posj] = data[posj] ^ block[j];
      }
      pos += take;
    }
  }
  function createCipher(core, opts) {
    const { allowShortKeys, extendNonceFn, counterLength, counterRight, rounds } = checkOpts({
      allowShortKeys: false,
      counterLength: 8,
      counterRight: false,
      rounds: 20
    }, opts);
    if (typeof core !== "function") throw new Error("core must be a function");
    anumber(counterLength);
    anumber(rounds);
    abool(counterRight);
    abool(allowShortKeys);
    return (key, nonce, data, output, counter = 0) => {
      abytes(key, void 0, "key");
      abytes(nonce, void 0, "nonce");
      abytes(data, void 0, "data");
      const len = data.length;
      const hasOutput = output !== void 0;
      output = getOutput(len, output, false);
      if (hasOutput) complexOverlapBytes(data, output);
      anumber(counter);
      if (counter < 0 || counter >= MAX_COUNTER) throw new Error("arx: counter overflow");
      const toClean = [];
      let l = key.length;
      let k;
      let sigma;
      if (l === 32) {
        toClean.push(k = copyBytes(key));
        sigma = sigma32_32;
      } else if (l === 16 && allowShortKeys) {
        k = new Uint8Array(32);
        k.set(key);
        k.set(key, 16);
        sigma = sigma16_32;
        toClean.push(k);
      } else {
        abytes(key, 32, "arx key");
        throw new Error("invalid key size");
      }
      if (!isLE || !isAligned32(nonce)) toClean.push(nonce = copyBytes(nonce));
      let k32 = u32(k);
      if (extendNonceFn) {
        if (nonce.length !== 24) throw new Error("arx: extended nonce must be 24 bytes");
        const n16 = nonce.subarray(0, 16);
        if (isLE) extendNonceFn(sigma, k32, u32(n16), k32);
        else {
          const sigmaRaw = swap32IfBE(Uint32Array.from(sigma));
          extendNonceFn(sigmaRaw, k32, u32(n16), k32);
          clean(sigmaRaw);
          swap32IfBE(k32);
        }
        nonce = nonce.subarray(16);
      } else if (!isLE) swap32IfBE(k32);
      const nonceNcLen = 16 - counterLength;
      if (nonceNcLen !== nonce.length) throw new Error(`arx: nonce must be ${nonceNcLen} or 16 bytes`);
      if (nonceNcLen !== 12) {
        const nc = new Uint8Array(12);
        nc.set(nonce, counterRight ? 0 : 12 - nonce.length);
        nonce = nc;
        toClean.push(nonce);
      }
      const n32 = swap32IfBE(u32(nonce));
      try {
        runCipher(core, sigma, k32, n32, data, output, counter, rounds);
        return output;
      } finally {
        clean(...toClean);
      }
    };
  }

  // deno:https://jsr.io/@noble/ciphers/2.4.0/src/_poly1305.ts
  function u8to16(a, i) {
    return a[i++] & 255 | (a[i++] & 255) << 8;
  }
  var Poly1305 = class {
    blockLen = 16;
    outputLen = 16;
    buffer = new Uint8Array(16);
    r = new Uint16Array(10);
    h = new Uint16Array(10);
    pad = new Uint16Array(8);
    pos = 0;
    finished = false;
    destroyed = false;
    // Can be speed-up using BigUint64Array, at the cost of complexity
    constructor(key) {
      key = copyBytes(abytes(key, 32, "key"));
      const t0 = u8to16(key, 0);
      const t1 = u8to16(key, 2);
      const t2 = u8to16(key, 4);
      const t3 = u8to16(key, 6);
      const t4 = u8to16(key, 8);
      const t5 = u8to16(key, 10);
      const t6 = u8to16(key, 12);
      const t7 = u8to16(key, 14);
      this.r[0] = t0 & 8191;
      this.r[1] = (t0 >>> 13 | t1 << 3) & 8191;
      this.r[2] = (t1 >>> 10 | t2 << 6) & 7939;
      this.r[3] = (t2 >>> 7 | t3 << 9) & 8191;
      this.r[4] = (t3 >>> 4 | t4 << 12) & 255;
      this.r[5] = t4 >>> 1 & 8190;
      this.r[6] = (t4 >>> 14 | t5 << 2) & 8191;
      this.r[7] = (t5 >>> 11 | t6 << 5) & 8065;
      this.r[8] = (t6 >>> 8 | t7 << 8) & 8191;
      this.r[9] = t7 >>> 5 & 127;
      for (let i = 0; i < 8; i++) this.pad[i] = u8to16(key, 16 + 2 * i);
    }
    process(data, offset, isLast = false) {
      const hibit = isLast ? 0 : 1 << 11;
      const { h, r } = this;
      const r0 = r[0];
      const r1 = r[1];
      const r2 = r[2];
      const r3 = r[3];
      const r4 = r[4];
      const r5 = r[5];
      const r6 = r[6];
      const r7 = r[7];
      const r8 = r[8];
      const r9 = r[9];
      const t0 = u8to16(data, offset + 0);
      const t1 = u8to16(data, offset + 2);
      const t2 = u8to16(data, offset + 4);
      const t3 = u8to16(data, offset + 6);
      const t4 = u8to16(data, offset + 8);
      const t5 = u8to16(data, offset + 10);
      const t6 = u8to16(data, offset + 12);
      const t7 = u8to16(data, offset + 14);
      let h0 = h[0] + (t0 & 8191);
      let h1 = h[1] + ((t0 >>> 13 | t1 << 3) & 8191);
      let h2 = h[2] + ((t1 >>> 10 | t2 << 6) & 8191);
      let h3 = h[3] + ((t2 >>> 7 | t3 << 9) & 8191);
      let h4 = h[4] + ((t3 >>> 4 | t4 << 12) & 8191);
      let h5 = h[5] + (t4 >>> 1 & 8191);
      let h6 = h[6] + ((t4 >>> 14 | t5 << 2) & 8191);
      let h7 = h[7] + ((t5 >>> 11 | t6 << 5) & 8191);
      let h8 = h[8] + ((t6 >>> 8 | t7 << 8) & 8191);
      let h9 = h[9] + (t7 >>> 5 | hibit);
      let c = 0;
      let d0 = c + h0 * r0 + h1 * (5 * r9) + h2 * (5 * r8) + h3 * (5 * r7) + h4 * (5 * r6);
      c = d0 >>> 13;
      d0 &= 8191;
      d0 += h5 * (5 * r5) + h6 * (5 * r4) + h7 * (5 * r3) + h8 * (5 * r2) + h9 * (5 * r1);
      c += d0 >>> 13;
      d0 &= 8191;
      let d1 = c + h0 * r1 + h1 * r0 + h2 * (5 * r9) + h3 * (5 * r8) + h4 * (5 * r7);
      c = d1 >>> 13;
      d1 &= 8191;
      d1 += h5 * (5 * r6) + h6 * (5 * r5) + h7 * (5 * r4) + h8 * (5 * r3) + h9 * (5 * r2);
      c += d1 >>> 13;
      d1 &= 8191;
      let d2 = c + h0 * r2 + h1 * r1 + h2 * r0 + h3 * (5 * r9) + h4 * (5 * r8);
      c = d2 >>> 13;
      d2 &= 8191;
      d2 += h5 * (5 * r7) + h6 * (5 * r6) + h7 * (5 * r5) + h8 * (5 * r4) + h9 * (5 * r3);
      c += d2 >>> 13;
      d2 &= 8191;
      let d3 = c + h0 * r3 + h1 * r2 + h2 * r1 + h3 * r0 + h4 * (5 * r9);
      c = d3 >>> 13;
      d3 &= 8191;
      d3 += h5 * (5 * r8) + h6 * (5 * r7) + h7 * (5 * r6) + h8 * (5 * r5) + h9 * (5 * r4);
      c += d3 >>> 13;
      d3 &= 8191;
      let d4 = c + h0 * r4 + h1 * r3 + h2 * r2 + h3 * r1 + h4 * r0;
      c = d4 >>> 13;
      d4 &= 8191;
      d4 += h5 * (5 * r9) + h6 * (5 * r8) + h7 * (5 * r7) + h8 * (5 * r6) + h9 * (5 * r5);
      c += d4 >>> 13;
      d4 &= 8191;
      let d5 = c + h0 * r5 + h1 * r4 + h2 * r3 + h3 * r2 + h4 * r1;
      c = d5 >>> 13;
      d5 &= 8191;
      d5 += h5 * r0 + h6 * (5 * r9) + h7 * (5 * r8) + h8 * (5 * r7) + h9 * (5 * r6);
      c += d5 >>> 13;
      d5 &= 8191;
      let d6 = c + h0 * r6 + h1 * r5 + h2 * r4 + h3 * r3 + h4 * r2;
      c = d6 >>> 13;
      d6 &= 8191;
      d6 += h5 * r1 + h6 * r0 + h7 * (5 * r9) + h8 * (5 * r8) + h9 * (5 * r7);
      c += d6 >>> 13;
      d6 &= 8191;
      let d7 = c + h0 * r7 + h1 * r6 + h2 * r5 + h3 * r4 + h4 * r3;
      c = d7 >>> 13;
      d7 &= 8191;
      d7 += h5 * r2 + h6 * r1 + h7 * r0 + h8 * (5 * r9) + h9 * (5 * r8);
      c += d7 >>> 13;
      d7 &= 8191;
      let d8 = c + h0 * r8 + h1 * r7 + h2 * r6 + h3 * r5 + h4 * r4;
      c = d8 >>> 13;
      d8 &= 8191;
      d8 += h5 * r3 + h6 * r2 + h7 * r1 + h8 * r0 + h9 * (5 * r9);
      c += d8 >>> 13;
      d8 &= 8191;
      let d9 = c + h0 * r9 + h1 * r8 + h2 * r7 + h3 * r6 + h4 * r5;
      c = d9 >>> 13;
      d9 &= 8191;
      d9 += h5 * r4 + h6 * r3 + h7 * r2 + h8 * r1 + h9 * r0;
      c += d9 >>> 13;
      d9 &= 8191;
      c = (c << 2) + c | 0;
      c = c + d0 | 0;
      d0 = c & 8191;
      c = c >>> 13;
      d1 += c;
      h[0] = d0;
      h[1] = d1;
      h[2] = d2;
      h[3] = d3;
      h[4] = d4;
      h[5] = d5;
      h[6] = d6;
      h[7] = d7;
      h[8] = d8;
      h[9] = d9;
    }
    finalize() {
      const { h, pad } = this;
      const g = new Uint16Array(10);
      let c = h[1] >>> 13;
      h[1] &= 8191;
      for (let i = 2; i < 10; i++) {
        h[i] += c;
        c = h[i] >>> 13;
        h[i] &= 8191;
      }
      h[0] += c * 5;
      c = h[0] >>> 13;
      h[0] &= 8191;
      h[1] += c;
      c = h[1] >>> 13;
      h[1] &= 8191;
      h[2] += c;
      g[0] = h[0] + 5;
      c = g[0] >>> 13;
      g[0] &= 8191;
      for (let i = 1; i < 10; i++) {
        g[i] = h[i] + c;
        c = g[i] >>> 13;
        g[i] &= 8191;
      }
      g[9] -= 1 << 13;
      let mask = (c ^ 1) - 1;
      for (let i = 0; i < 10; i++) g[i] &= mask;
      mask = ~mask;
      for (let i = 0; i < 10; i++) h[i] = h[i] & mask | g[i];
      h[0] = (h[0] | h[1] << 13) & 65535;
      h[1] = (h[1] >>> 3 | h[2] << 10) & 65535;
      h[2] = (h[2] >>> 6 | h[3] << 7) & 65535;
      h[3] = (h[3] >>> 9 | h[4] << 4) & 65535;
      h[4] = (h[4] >>> 12 | h[5] << 1 | h[6] << 14) & 65535;
      h[5] = (h[6] >>> 2 | h[7] << 11) & 65535;
      h[6] = (h[7] >>> 5 | h[8] << 8) & 65535;
      h[7] = (h[8] >>> 8 | h[9] << 5) & 65535;
      let f = h[0] + pad[0];
      h[0] = f & 65535;
      for (let i = 1; i < 8; i++) {
        f = (h[i] + pad[i] | 0) + (f >>> 16) | 0;
        h[i] = f & 65535;
      }
      clean(g);
    }
    update(data) {
      aexists(this);
      abytes(data);
      data = copyBytes(data);
      const { buffer, blockLen } = this;
      const len = data.length;
      for (let pos = 0; pos < len; ) {
        const take = Math.min(blockLen - this.pos, len - pos);
        if (take === blockLen) {
          for (; blockLen <= len - pos; pos += blockLen) this.process(data, pos);
          continue;
        }
        buffer.set(data.subarray(pos, pos + take), this.pos);
        this.pos += take;
        pos += take;
        if (this.pos === blockLen) {
          this.process(buffer, 0, false);
          this.pos = 0;
        }
      }
      return this;
    }
    destroy() {
      this.destroyed = true;
      clean(this.h, this.r, this.buffer, this.pad);
    }
    digestInto(out) {
      aexists(this);
      aoutput(out, this);
      this.finished = true;
      const { buffer, h } = this;
      let { pos } = this;
      if (pos) {
        buffer[pos++] = 1;
        for (; pos < 16; pos++) buffer[pos] = 0;
        this.process(buffer, 0, true);
      }
      this.finalize();
      let opos = 0;
      for (let i = 0; i < 8; i++) {
        out[opos++] = h[i] >>> 0;
        out[opos++] = h[i] >>> 8;
      }
    }
    digest() {
      const { buffer, outputLen } = this;
      this.digestInto(buffer);
      const res = buffer.slice(0, outputLen);
      this.destroy();
      return res;
    }
  };
  var poly1305 = /* @__PURE__ */ wrapMacConstructor(32, (key) => new Poly1305(key));

  // deno:https://jsr.io/@noble/ciphers/2.4.0/src/chacha.ts
  function chachaCore(s, k, n, out, cnt, rounds = 20) {
    let y00 = s[0], y01 = s[1], y02 = s[2], y03 = s[3], y04 = k[0], y05 = k[1], y06 = k[2], y07 = k[3], y08 = k[4], y09 = k[5], y10 = k[6], y11 = k[7], y12 = cnt, y13 = n[0], y14 = n[1], y15 = n[2];
    let x00 = y00, x01 = y01, x02 = y02, x03 = y03, x04 = y04, x05 = y05, x06 = y06, x07 = y07, x08 = y08, x09 = y09, x10 = y10, x11 = y11, x12 = y12, x13 = y13, x14 = y14, x15 = y15;
    for (let r = 0; r < rounds; r += 2) {
      x00 = x00 + x04 | 0;
      x12 = rotl(x12 ^ x00, 16);
      x08 = x08 + x12 | 0;
      x04 = rotl(x04 ^ x08, 12);
      x00 = x00 + x04 | 0;
      x12 = rotl(x12 ^ x00, 8);
      x08 = x08 + x12 | 0;
      x04 = rotl(x04 ^ x08, 7);
      x01 = x01 + x05 | 0;
      x13 = rotl(x13 ^ x01, 16);
      x09 = x09 + x13 | 0;
      x05 = rotl(x05 ^ x09, 12);
      x01 = x01 + x05 | 0;
      x13 = rotl(x13 ^ x01, 8);
      x09 = x09 + x13 | 0;
      x05 = rotl(x05 ^ x09, 7);
      x02 = x02 + x06 | 0;
      x14 = rotl(x14 ^ x02, 16);
      x10 = x10 + x14 | 0;
      x06 = rotl(x06 ^ x10, 12);
      x02 = x02 + x06 | 0;
      x14 = rotl(x14 ^ x02, 8);
      x10 = x10 + x14 | 0;
      x06 = rotl(x06 ^ x10, 7);
      x03 = x03 + x07 | 0;
      x15 = rotl(x15 ^ x03, 16);
      x11 = x11 + x15 | 0;
      x07 = rotl(x07 ^ x11, 12);
      x03 = x03 + x07 | 0;
      x15 = rotl(x15 ^ x03, 8);
      x11 = x11 + x15 | 0;
      x07 = rotl(x07 ^ x11, 7);
      x00 = x00 + x05 | 0;
      x15 = rotl(x15 ^ x00, 16);
      x10 = x10 + x15 | 0;
      x05 = rotl(x05 ^ x10, 12);
      x00 = x00 + x05 | 0;
      x15 = rotl(x15 ^ x00, 8);
      x10 = x10 + x15 | 0;
      x05 = rotl(x05 ^ x10, 7);
      x01 = x01 + x06 | 0;
      x12 = rotl(x12 ^ x01, 16);
      x11 = x11 + x12 | 0;
      x06 = rotl(x06 ^ x11, 12);
      x01 = x01 + x06 | 0;
      x12 = rotl(x12 ^ x01, 8);
      x11 = x11 + x12 | 0;
      x06 = rotl(x06 ^ x11, 7);
      x02 = x02 + x07 | 0;
      x13 = rotl(x13 ^ x02, 16);
      x08 = x08 + x13 | 0;
      x07 = rotl(x07 ^ x08, 12);
      x02 = x02 + x07 | 0;
      x13 = rotl(x13 ^ x02, 8);
      x08 = x08 + x13 | 0;
      x07 = rotl(x07 ^ x08, 7);
      x03 = x03 + x04 | 0;
      x14 = rotl(x14 ^ x03, 16);
      x09 = x09 + x14 | 0;
      x04 = rotl(x04 ^ x09, 12);
      x03 = x03 + x04 | 0;
      x14 = rotl(x14 ^ x03, 8);
      x09 = x09 + x14 | 0;
      x04 = rotl(x04 ^ x09, 7);
    }
    let oi = 0;
    out[oi++] = y00 + x00 | 0;
    out[oi++] = y01 + x01 | 0;
    out[oi++] = y02 + x02 | 0;
    out[oi++] = y03 + x03 | 0;
    out[oi++] = y04 + x04 | 0;
    out[oi++] = y05 + x05 | 0;
    out[oi++] = y06 + x06 | 0;
    out[oi++] = y07 + x07 | 0;
    out[oi++] = y08 + x08 | 0;
    out[oi++] = y09 + x09 | 0;
    out[oi++] = y10 + x10 | 0;
    out[oi++] = y11 + x11 | 0;
    out[oi++] = y12 + x12 | 0;
    out[oi++] = y13 + x13 | 0;
    out[oi++] = y14 + x14 | 0;
    out[oi++] = y15 + x15 | 0;
  }
  var chacha20 = /* @__PURE__ */ createCipher(chachaCore, {
    counterRight: false,
    counterLength: 4,
    allowShortKeys: false
  });
  var ZEROS16 = /* @__PURE__ */ new Uint8Array(16);
  var updatePadded = (h, msg) => {
    h.update(msg);
    const leftover = msg.length % 16;
    if (leftover) h.update(ZEROS16.subarray(leftover));
  };
  var ZEROS32 = /* @__PURE__ */ new Uint8Array(32);
  function computeTag(fn, key, nonce, ciphertext, AAD) {
    if (AAD !== void 0) abytes(AAD, void 0, "AAD");
    const authKey = fn(key, nonce, ZEROS32);
    const lengths = u64Lengths(ciphertext.length, AAD ? AAD.length : 0, true);
    const h = poly1305.create(authKey);
    if (AAD) updatePadded(h, AAD);
    updatePadded(h, ciphertext);
    h.update(lengths);
    const res = h.digest();
    clean(authKey, lengths);
    return res;
  }
  var _poly1305_aead = (xorStream) => (key, nonce, AAD) => {
    const tagLength = 16;
    return {
      encrypt(plaintext, output) {
        const plength = plaintext.length;
        output = getOutput(plength + tagLength, output, false);
        output.set(plaintext);
        const oPlain = output.subarray(0, -tagLength);
        xorStream(key, nonce, oPlain, oPlain, 1);
        const tag = computeTag(xorStream, key, nonce, oPlain, AAD);
        output.set(tag, plength);
        clean(tag);
        return output;
      },
      decrypt(ciphertext, output) {
        output = getOutput(ciphertext.length - tagLength, output, false);
        const data = ciphertext.subarray(0, -tagLength);
        const passedTag = ciphertext.subarray(-tagLength);
        const tag = computeTag(xorStream, key, nonce, data, AAD);
        if (!equalBytes(passedTag, tag)) {
          clean(tag);
          throw new Error("invalid tag");
        }
        output.set(ciphertext.subarray(0, -tagLength));
        xorStream(key, nonce, output, output, 1);
        clean(tag);
        return output;
      }
    };
  };
  var chacha20poly1305 = /* @__PURE__ */ wrapCipher({
    blockSize: 64,
    nonceLength: 12,
    tagLength: 16,
    withAAD: true
  }, /* @__PURE__ */ _poly1305_aead(chacha20));

  // deno:https://jsr.io/@noble/hashes/2.4.0/src/utils.ts
  function isBytes2(a) {
    return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array" && "BYTES_PER_ELEMENT" in a && a.BYTES_PER_ELEMENT === 1;
  }
  var atitle2 = (title) => title ? `"${title}" ` : "";
  function anumber2(n, title = "") {
    if (typeof n !== "number") throw new TypeError(atitle2(title) + "expected number, got " + typeof n);
    if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(atitle2(title) + "expected integer >= 0, got " + n);
    return n;
  }
  function abytes2(value, length, title = "") {
    if (isBytes2(value) && (length === void 0 || value.length === length)) return value;
    if (length !== void 0) anumber2(length, "length");
    const bytes = isBytes2(value);
    const ofLen = length !== void 0 ? ` of length ${length}` : "";
    const got = bytes ? `length=${value.length}` : `type=${typeof value}`;
    const message = atitle2(title) + "expected Uint8Array" + ofLen + ", got " + got;
    if (!bytes) throw new TypeError(message);
    throw new RangeError(message);
  }
  function ahash(h) {
    if (typeof h !== "function" || typeof h.create !== "function") throw new TypeError("expected hash wrapped by utils.createHasher");
    anumber2(h.outputLen);
    anumber2(h.blockLen);
    if (h.outputLen < 1 || h.blockLen < 1) throw new Error("hash blockLen / outputLen must be >= 1");
  }
  var aobject2 = (value, label) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new TypeError((label === "object" ? "" : `"${label}" `) + "expected object, got type=" + typeof value);
  };
  var aopts = (value, label) => {
    aobject2(value, label);
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new TypeError(`"${label}" expected plain object`);
    if (Object.hasOwn(value, "__proto__")) throw new TypeError(`"${label}.__proto__" is not allowed`);
  };
  function aexists2(instance, checkFinished = true) {
    if (instance.destroyed) throw new Error("hash was destroyed");
    if (checkFinished && instance.finished) throw new Error("digest() was already called");
  }
  function aoutput2(out, instance) {
    abytes2(out, void 0, "output");
    const min = instance.outputLen;
    if (!(out.length >= min)) {
      throw new RangeError('"output" expected length >= ' + min);
    }
  }
  function clean2(...arrays) {
    for (let i = 0; i < arrays.length; i++) {
      arrays[i].fill(0);
    }
  }
  function createView2(arr) {
    return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
  }
  function rotr(word, shift) {
    return word << 32 - shift | word >>> shift;
  }
  function checkOpts2(defaults, opts, title = "opts") {
    aopts(defaults, "defaults");
    if (opts !== void 0) aopts(opts, title);
    const merged = Object.assign(/* @__PURE__ */ Object.create(null), defaults, opts);
    return merged;
  }
  function createHasher(hashCons, info = {}) {
    if (typeof hashCons !== "function") throw new TypeError('"hashCons" expected function, got type=' + typeof hashCons);
    info = checkOpts2({}, info, "info");
    const hashC = (msg, opts) => hashCons(opts).update(msg).digest();
    const tmp = hashCons(void 0);
    hashC.outputLen = tmp.outputLen;
    hashC.blockLen = tmp.blockLen;
    hashC.canXOF = tmp.canXOF;
    hashC.create = (opts) => hashCons(opts);
    Object.assign(hashC, info);
    return Object.freeze(hashC);
  }
  var oidNist = (suffix) => ({
    // Current NIST hashAlgs suffixes used here fit in one DER subidentifier octet.
    // Larger suffix values would need base-128 OID encoding and a different length byte.
    oid: Uint8Array.from([
      6,
      9,
      96,
      134,
      72,
      1,
      101,
      3,
      4,
      2,
      suffix
    ])
  });

  // deno:https://jsr.io/@noble/hashes/2.4.0/src/hmac.ts
  var _HMAC = class {
    oHash;
    iHash;
    blockLen;
    outputLen;
    canXOF = false;
    finished = false;
    destroyed = false;
    constructor(hash, key) {
      ahash(hash);
      abytes2(key, void 0, "key");
      this.iHash = hash.create();
      if (typeof this.iHash.update !== "function") throw new Error("expected Hash instance");
      this.blockLen = this.iHash.blockLen;
      this.outputLen = this.iHash.outputLen;
      const blockLen = this.blockLen;
      const pad = new Uint8Array(blockLen);
      pad.set(key.length > blockLen ? hash.create().update(key).digest() : key);
      for (let i = 0; i < pad.length; i++) pad[i] ^= 54;
      this.iHash.update(pad);
      this.oHash = hash.create();
      for (let i = 0; i < pad.length; i++) pad[i] ^= 54 ^ 92;
      this.oHash.update(pad);
      clean2(pad);
    }
    update(buf) {
      aexists2(this);
      this.iHash.update(buf);
      return this;
    }
    digestInto(out) {
      aexists2(this);
      aoutput2(out, this);
      this.finished = true;
      const buf = out.subarray(0, this.outputLen);
      this.iHash.digestInto(buf);
      this.oHash.update(buf);
      this.oHash.digestInto(buf);
      this.destroy();
    }
    digest() {
      const out = new Uint8Array(this.oHash.outputLen);
      this.digestInto(out);
      return out;
    }
    _cloneInto(to) {
      to ||= Object.create(Object.getPrototypeOf(this), {});
      const { oHash, iHash, finished, destroyed, blockLen, outputLen, canXOF } = this;
      to = to;
      to.finished = finished;
      to.destroyed = destroyed;
      to.blockLen = blockLen;
      to.outputLen = outputLen;
      to.canXOF = canXOF;
      to.oHash = oHash._cloneInto(to.oHash);
      to.iHash = iHash._cloneInto(to.iHash);
      return to;
    }
    clone() {
      return this._cloneInto();
    }
    destroy() {
      this.destroyed = true;
      this.oHash.destroy();
      this.iHash.destroy();
    }
  };
  var hmac = /* @__PURE__ */ (() => {
    const hmac_ = (hash, key, message) => new _HMAC(hash, key).update(message).digest();
    hmac_.create = (hash, key) => new _HMAC(hash, key);
    return hmac_;
  })();

  // deno:https://jsr.io/@noble/hashes/2.4.0/src/hkdf.ts
  var HKDF_COUNTER = /* @__PURE__ */ Uint8Array.of(0);
  var EMPTY_BUFFER = /* @__PURE__ */ Uint8Array.of();
  function expand(hash, prk, info, length = 32, _recycled) {
    ahash(hash);
    anumber2(length, "length");
    abytes2(prk, void 0, "prk");
    const olen = hash.outputLen;
    if (prk.length < olen) throw new Error('"prk" must be at least HashLen octets');
    if (length > 255 * olen) throw new Error("Length must be <= 255*HashLen");
    const blocks = Math.ceil(length / olen);
    if (info === void 0) info = EMPTY_BUFFER;
    else abytes2(info, void 0, "info");
    if (!blocks) {
      if (_recycled) clean2(prk);
      return new Uint8Array();
    }
    const okm = _recycled && blocks === 1 ? prk : new Uint8Array(blocks * olen);
    const { iHash, oHash } = hmac.create(hash, prk);
    const T = _recycled ? prk : new Uint8Array(olen);
    const worker = blocks > 1 ? _recycled?.iHash || hash.create() : void 0;
    for (let counter = 0; counter < blocks - 1; counter++) {
      HKDF_COUNTER[0] = counter + 1;
      const iWork = iHash._cloneInto(worker);
      if (counter) iWork.update(T);
      iWork.update(info).update(HKDF_COUNTER).digestInto(T);
      oHash._cloneInto(worker).update(T).digestInto(T);
      okm.set(T, olen * counter);
    }
    HKDF_COUNTER[0] = blocks;
    if (blocks > 1) iHash.update(T);
    iHash.update(info).update(HKDF_COUNTER).digestInto(T);
    oHash.update(T).digestInto(T);
    okm.set(T, olen * (blocks - 1));
    iHash.destroy();
    oHash.destroy();
    worker?.destroy();
    if (T !== okm) clean2(T);
    clean2(HKDF_COUNTER);
    if (length === okm.length) return okm;
    const res = okm.slice(0, length);
    clean2(okm);
    return res;
  }
  var hkdf = (hash, ikm, salt, info, length) => {
    ahash(hash);
    if (salt === void 0) salt = new Uint8Array(hash.outputLen);
    const HMAC = hmac.create(hash, salt).update(ikm);
    return expand(hash, HMAC.digest(), info, length, HMAC);
  };

  // deno:https://jsr.io/@noble/hashes/2.4.0/src/_u64.ts
  var fromNumH = (n) => n / 2 ** 32 | 0;
  var fromNumL = (n) => n >>> 0;
  function setU64FromNum(view, byteOffset, n, isLE2) {
    const h = fromNumH(n);
    const l = fromNumL(n);
    view.setUint32(byteOffset, isLE2 ? l : h, isLE2);
    view.setUint32(byteOffset + 4, isLE2 ? h : l, isLE2);
  }

  // deno:https://jsr.io/@noble/hashes/2.4.0/src/_md.ts
  function Chi(a, b, c) {
    return a & b ^ ~a & c;
  }
  function Maj(a, b, c) {
    return a & b ^ a & c ^ b & c;
  }
  var HashMD = class {
    blockLen;
    outputLen;
    canXOF = false;
    padOffset;
    isLE;
    // For partial updates less than block size
    buffer;
    view;
    finished = false;
    length = 0;
    pos = 0;
    destroyed = false;
    constructor(blockLen, outputLen, padOffset, isLE2) {
      this.blockLen = blockLen;
      this.outputLen = outputLen;
      this.padOffset = padOffset;
      this.isLE = isLE2;
      this.buffer = new Uint8Array(blockLen);
      this.view = createView2(this.buffer);
    }
    update(data) {
      aexists2(this);
      abytes2(data);
      const { view, buffer, blockLen } = this;
      const len = data.length;
      let processed = false;
      for (let pos = 0; pos < len; ) {
        const take = Math.min(blockLen - this.pos, len - pos);
        if (take === blockLen) {
          const dataView = createView2(data);
          for (; blockLen <= len - pos; pos += blockLen) this.process(dataView, pos);
          processed = true;
          continue;
        }
        buffer.set(pos === 0 && take === len ? data : data.subarray(pos, pos + take), this.pos);
        this.pos += take;
        pos += take;
        if (this.pos === blockLen) {
          this.process(view, 0);
          this.pos = 0;
          processed = true;
        }
      }
      this.length += data.length;
      if (processed) this.roundClean();
      return this;
    }
    digestInto(out) {
      aexists2(this);
      aoutput2(out, this);
      this.finished = true;
      const { buffer, view, blockLen, isLE: isLE2 } = this;
      let { pos } = this;
      buffer[pos++] = 128;
      buffer.fill(0, pos);
      if (this.padOffset > blockLen - pos) {
        this.process(view, 0);
        buffer.fill(0);
      }
      setU64FromNum(view, blockLen - 8, this.length * 8, isLE2);
      this.process(view, 0);
      this.roundClean();
      const oview = out === buffer ? view : createView2(out);
      const len = this.outputLen;
      const outLen = len / 4;
      const state = this.get();
      if (len % 4 || outLen > state.length) throw new Error("invalid outputLen");
      for (let i = 0; i < outLen; i++) oview.setUint32(4 * i, state[i], isLE2);
    }
    digest() {
      const { buffer, outputLen } = this;
      this.digestInto(buffer);
      const res = buffer.slice(0, outputLen);
      this.destroy();
      return res;
    }
    _cloneIntoMeta(to) {
      const { buffer, length, finished, destroyed, pos } = this;
      to.destroyed = destroyed;
      to.finished = finished;
      to.length = length;
      to.pos = pos;
      if (pos) to.buffer.set(buffer);
      return to;
    }
    clone() {
      return this._cloneInto();
    }
  };
  var SHA256_IV = /* @__PURE__ */ Uint32Array.from([
    1779033703,
    3144134277,
    1013904242,
    2773480762,
    1359893119,
    2600822924,
    528734635,
    1541459225
  ]);

  // deno:https://jsr.io/@noble/hashes/2.4.0/src/sha2.ts
  var SHA256_K = /* @__PURE__ */ Uint32Array.from([
    1116352408,
    1899447441,
    3049323471,
    3921009573,
    961987163,
    1508970993,
    2453635748,
    2870763221,
    3624381080,
    310598401,
    607225278,
    1426881987,
    1925078388,
    2162078206,
    2614888103,
    3248222580,
    3835390401,
    4022224774,
    264347078,
    604807628,
    770255983,
    1249150122,
    1555081692,
    1996064986,
    2554220882,
    2821834349,
    2952996808,
    3210313671,
    3336571891,
    3584528711,
    113926993,
    338241895,
    666307205,
    773529912,
    1294757372,
    1396182291,
    1695183700,
    1986661051,
    2177026350,
    2456956037,
    2730485921,
    2820302411,
    3259730800,
    3345764771,
    3516065817,
    3600352804,
    4094571909,
    275423344,
    430227734,
    506948616,
    659060556,
    883997877,
    958139571,
    1322822218,
    1537002063,
    1747873779,
    1955562222,
    2024104815,
    2227730452,
    2361852424,
    2428436474,
    2756734187,
    3204031479,
    3329325298
  ]);
  var SHA256_W = /* @__PURE__ */ new Uint32Array(64);
  var SHA2_32B = class extends HashMD {
    // We cannot use array here since array allows indexing by variable
    // which means optimizer/compiler cannot use registers.
    // Numeric initializers matter: starting the fields as `undefined` changes
    // V8's field representation and makes sha256 3x slower (measured).
    A = 0;
    B = 0;
    C = 0;
    D = 0;
    E = 0;
    F = 0;
    G = 0;
    H = 0;
    constructor(outputLen, IV) {
      super(64, outputLen, 8, false);
      this.A = IV[0] | 0;
      this.B = IV[1] | 0;
      this.C = IV[2] | 0;
      this.D = IV[3] | 0;
      this.E = IV[4] | 0;
      this.F = IV[5] | 0;
      this.G = IV[6] | 0;
      this.H = IV[7] | 0;
    }
    get() {
      const { A, B, C, D, E, F, G, H } = this;
      return [
        A,
        B,
        C,
        D,
        E,
        F,
        G,
        H
      ];
    }
    // prettier-ignore
    set(A, B, C, D, E, F, G, H) {
      this.A = A | 0;
      this.B = B | 0;
      this.C = C | 0;
      this.D = D | 0;
      this.E = E | 0;
      this.F = F | 0;
      this.G = G | 0;
      this.H = H | 0;
    }
    _cloneInto(to) {
      (to ||= new this.constructor()).set(...this.get());
      return this._cloneIntoMeta(to);
    }
    process(view, offset) {
      for (let i = 0; i < 16; i++, offset += 4) SHA256_W[i] = view.getUint32(offset, false);
      for (let i = 16; i < 64; i++) {
        const W15 = SHA256_W[i - 15];
        const W2 = SHA256_W[i - 2];
        const s0 = rotr(W15, 7) ^ rotr(W15, 18) ^ W15 >>> 3;
        const s1 = rotr(W2, 17) ^ rotr(W2, 19) ^ W2 >>> 10;
        SHA256_W[i] = s1 + SHA256_W[i - 7] + s0 + SHA256_W[i - 16] | 0;
      }
      let { A, B, C, D, E, F, G, H } = this;
      for (let i = 0; i < 64; i++) {
        const sigma1 = rotr(E, 6) ^ rotr(E, 11) ^ rotr(E, 25);
        const T1 = H + sigma1 + Chi(E, F, G) + SHA256_K[i] + SHA256_W[i] | 0;
        const sigma0 = rotr(A, 2) ^ rotr(A, 13) ^ rotr(A, 22);
        const T2 = sigma0 + Maj(A, B, C) | 0;
        H = G;
        G = F;
        F = E;
        E = D + T1 | 0;
        D = C;
        C = B;
        B = A;
        A = T1 + T2 | 0;
      }
      A = A + this.A | 0;
      B = B + this.B | 0;
      C = C + this.C | 0;
      D = D + this.D | 0;
      E = E + this.E | 0;
      F = F + this.F | 0;
      G = G + this.G | 0;
      H = H + this.H | 0;
      this.set(A, B, C, D, E, F, G, H);
    }
    roundClean() {
      clean2(SHA256_W);
    }
    destroy() {
      this.destroyed = true;
      this.set(0, 0, 0, 0, 0, 0, 0, 0);
      clean2(this.buffer);
    }
  };
  var _SHA256 = class extends SHA2_32B {
    constructor() {
      super(32, SHA256_IV);
    }
  };
  var sha256 = /* @__PURE__ */ createHasher(() => new _SHA256(), /* @__PURE__ */ oidNist(1));

  // relay/peer_crypto.ts
  var BROWSER_TAG_BYTES = 16;
  var BROWSER_KEY_BYTES = 32;
  var KEY_INFO = new TextEncoder().encode("loom-relay-frame-key-v1");
  function browserAead() {
    return {
      seal(key, nonce, aad, plaintext) {
        return chacha20poly1305(key, nonce, aad).encrypt(plaintext);
      },
      open(key, nonce, aad, sealed) {
        if (sealed.length < BROWSER_TAG_BYTES) {
          throw new Error("a sealed frame is shorter than its " + BROWSER_TAG_BYTES + "-byte tag");
        }
        return chacha20poly1305(key, nonce, aad).decrypt(sealed);
      }
    };
  }
  function browserKeyFromTranscript(transcript) {
    return hkdf(sha256, transcript, new Uint8Array(0), KEY_INFO, BROWSER_KEY_BYTES);
  }
  function browserDeviceIdOfKey(deviceKey) {
    if (deviceKey.length !== 32) return null;
    const token = hkdf(sha256, deviceKey, new Uint8Array(0), ADMISSION_INFO, ADMISSION_TOKEN_BYTES);
    let out = "";
    for (const byte of sha256(token)) out += byte.toString(16).padStart(2, "0");
    return out.slice(0, DEVICE_ID_HEX_DIGITS);
  }

  // relay/lease.ts
  var LEASE_PREFIX = "loom-lease.";
  var LEASE_VERSION = "v1";
  function unb64url(s) {
    if (s.length === 0 || s.length % 4 === 1) return null;
    if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
    const pad = s.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - s.length % 4) % 4);
    try {
      const raw = atob(pad);
      const out = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
      return out;
    } catch {
      return null;
    }
  }
  function splitWire(wire, prefix) {
    if (typeof wire !== "string" || !wire.startsWith(prefix)) return null;
    const parts = wire.slice(prefix.length).split(".");
    if (parts.length !== 3) return null;
    const [version, payloadB64, sigB64] = parts;
    if (version !== LEASE_VERSION) return null;
    const payload = unb64url(payloadB64);
    const signature = unb64url(sigB64);
    if (!payload || !signature || signature.length !== 64) return null;
    let raw;
    try {
      raw = JSON.parse(new TextDecoder().decode(payload));
    } catch {
      return null;
    }
    if (typeof raw !== "object" || raw === null) return null;
    const o = raw;
    if (o.v !== LEASE_VERSION) return null;
    return {
      payload,
      signature,
      fields: o
    };
  }
  function commonFields(o) {
    if (typeof o.account !== "string" || o.account.length === 0) return null;
    if (typeof o.deviceId !== "string" || !/^[0-9a-f]{32}$/.test(o.deviceId)) return null;
    if (typeof o.exp !== "number" || !Number.isFinite(o.exp) || !Number.isInteger(o.exp)) return null;
    return {
      account: o.account,
      deviceId: o.deviceId,
      exp: o.exp
    };
  }
  function parseLease(wire) {
    const split2 = splitWire(wire, LEASE_PREFIX);
    if (!split2) return null;
    const fields = commonFields(split2.fields);
    if (!fields) return null;
    return {
      payload: split2.payload,
      signature: split2.signature,
      fields
    };
  }
  function usableLease(lease, deviceId, now) {
    const parsed = parseLease(lease);
    if (!parsed) return null;
    if (parsed.fields.deviceId !== deviceId) return null;
    if (!(parsed.fields.exp > now)) return null;
    return lease;
  }

  // relay/peer/credential.ts
  var ACCOUNT_ORIGIN = "https://loombot.ai";
  var CREDENTIAL_KEY = "loom-relay-credential";
  var RENEW_BEFORE_MS = 2 * 60 * 1e3;
  function deviceIdInPath(pathname) {
    const parts = pathname.split("/").filter((part) => part !== "");
    if (parts.length !== 1) return null;
    return /^[a-z0-9-]{1,63}$/.test(parts[0]) ? parts[0] : null;
  }
  function ticketFromSearch(search) {
    const value = new URLSearchParams(search).get("ticket");
    return value === null || value.trim() === "" ? null : value.trim();
  }
  function readCredential(store) {
    let text = null;
    try {
      text = store.getItem(CREDENTIAL_KEY);
    } catch {
      return null;
    }
    if (text === null || text === "") return null;
    let raw;
    try {
      raw = JSON.parse(text);
    } catch {
      return null;
    }
    if (typeof raw !== "object" || raw === null) return null;
    const o = raw;
    if (typeof o.deviceId !== "string" || o.deviceId === "") return null;
    if (typeof o.clientId !== "string" || o.clientId === "") return null;
    if (typeof o.lease !== "string" || !o.lease.startsWith("loom-client.")) return null;
    if (typeof o.exp !== "number" || !Number.isFinite(o.exp)) return null;
    return {
      deviceId: o.deviceId,
      clientId: o.clientId,
      lease: o.lease,
      exp: o.exp
    };
  }
  function writeCredential(store, credential) {
    try {
      store.setItem(CREDENTIAL_KEY, JSON.stringify(credential));
      return true;
    } catch {
      return false;
    }
  }
  function clearCredential(store) {
    try {
      if (typeof store.removeItem === "function") store.removeItem(CREDENTIAL_KEY);
      else store.setItem(CREDENTIAL_KEY, "");
    } catch {
    }
  }
  function isExpired(credential, now) {
    return !(credential.exp > now);
  }
  function needsRenewal(credential, now) {
    return credential.exp - now <= RENEW_BEFORE_MS;
  }
  function failureFrom(status, body) {
    const said = typeof body.message === "string" ? body.message : "";
    if (status === 401) {
      return {
        why: said === "" ? "the account does not know this browser: sign in there once" : said,
        revoked: false
      };
    }
    if (status === 403) {
      return {
        why: said === "" ? "the account refused this phone" : said,
        revoked: true
      };
    }
    return {
      why: said === "" ? "the account answered " + status : said,
      revoked: false
    };
  }
  function credentialFrom(body, deviceIdFallback) {
    if (typeof body.lease !== "string" || !body.lease.startsWith("loom-client.")) return null;
    if (typeof body.exp !== "number" || !Number.isFinite(body.exp)) return null;
    if (typeof body.clientId !== "string" || body.clientId === "") return null;
    const deviceId = typeof body.deviceId === "string" && body.deviceId !== "" ? body.deviceId : deviceIdFallback;
    if (deviceId === "") return null;
    return {
      deviceId,
      clientId: body.clientId,
      lease: body.lease,
      exp: body.exp
    };
  }
  async function claimTicket(opts) {
    const origin = opts.accountOrigin ?? ACCOUNT_ORIGIN;
    let answer;
    try {
      answer = await opts.fetch(origin + "/phone/ticket", {
        method: "POST",
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify({
          ticket: opts.ticket
        })
      });
    } catch (err) {
      return {
        ok: false,
        failure: {
          why: "the account could not be reached: " + describe(err),
          revoked: false
        }
      };
    }
    const body = await readAnswer(answer);
    if (!answer.ok) return {
      ok: false,
      failure: failureFrom(answer.status, body)
    };
    const credential = credentialFrom(body, opts.deviceId ?? "");
    if (credential === null) {
      return {
        ok: false,
        failure: {
          why: "the account answered without a credential",
          revoked: false
        }
      };
    }
    return {
      ok: true,
      credential
    };
  }
  async function renewCredential(opts) {
    const origin = opts.accountOrigin ?? ACCOUNT_ORIGIN;
    let answer;
    try {
      answer = await opts.fetch(origin + "/phone/lease", {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify({
          clientId: opts.credential.clientId
        })
      });
    } catch (err) {
      return {
        ok: false,
        failure: {
          why: "the account could not be reached: " + describe(err),
          revoked: false
        }
      };
    }
    const body = await readAnswer(answer);
    if (!answer.ok) return {
      ok: false,
      failure: failureFrom(answer.status, body)
    };
    const credential = credentialFrom(body, opts.credential.deviceId);
    if (credential === null) {
      return {
        ok: false,
        failure: {
          why: "the account answered without a credential",
          revoked: false
        }
      };
    }
    return {
      ok: true,
      credential
    };
  }
  async function readAnswer(answer) {
    try {
      const parsed = await answer.json();
      return parsed !== null && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  function describe(err) {
    return err instanceof Error ? err.message : String(err);
  }

  // relay/device_url.ts
  function deviceIdInUrl(url) {
    let parts;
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
  function urlNaming(url, id) {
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
  async function idMismatch(url, deviceKey) {
    const named = deviceIdInUrl(url);
    const belongs = await deviceIdOfKey(deviceKey);
    if (named === belongs) return null;
    return {
      named,
      belongs,
      corrected: urlNaming(url, belongs)
    };
  }

  // relay/clock.ts
  var GuardedClock = class {
    now;
    maxStepMs;
    lastAt = null;
    mono = 0;
    /** `maxStepMs` is how much of a forward jump may count: one heartbeat, so a wake is not three misses. */
    constructor(now, maxStepMs) {
      this.now = now;
      this.maxStepMs = maxStepMs;
    }
    /** The guarded monotonic time. Cheap and idempotent-ish: each call folds the real clock's step in. */
    read() {
      const at = this.now();
      const last = this.lastAt;
      this.lastAt = at;
      if (last === null) return this.mono;
      const step = at - last;
      if (step > 0) this.mono += Math.min(step, this.maxStepMs);
      return this.mono;
    }
  };

  // relay/stream.ts
  var EMPTY2 = new Uint8Array(0);
  var RelayStreams = class {
    link;
    seal;
    handler;
    send;
    fail;
    log;
    constructor(opts) {
      this.link = opts.link ?? new Link(opts.role ?? "device");
      this.seal = opts.seal;
      this.handler = opts.handler;
      this.send = opts.send;
      this.fail = opts.fail ?? (() => {
      });
      this.log = opts.log ?? (() => {
      });
    }
    /** How many frames this end has sent. The next one carries this counter. */
    get sent() {
      return this.link.sent;
    }
    /** The counter this end expects next from the peer. Unmoved by a refusal, which is asserted. */
    get expected() {
      return this.link.expected;
    }
    /**
     * A STREAM THIS END ALLOCATES, which is the peer's half of the seam: the phone is the side that ASKS.
     *
     * `claim` is handed the stream BEFORE its open frame is emitted, for a caller that must be ready for the
     * answer before the question is on the wire (see where it is called).
     *
     * The frame that opens it, and every frame that follows, is built by `Link.nextFrame` through `frameFor`,
     * so the counter it seals under was allocated here and can no more have come off the wire than the
     * device's can. That is why the peer is allowed to open streams through THIS class rather than through a
     * second copy of the emit path: there is one place that knows how a frame becomes a message.
     */
    open(claim) {
      const stream = this.link.open();
      const sender = {
        id: stream.id,
        ...this.senderFor(stream)
      };
      claim?.(sender);
      this.emit(stream, "open");
      return sender;
    }
    /**
     * ONE BINARY MESSAGE OFF THE WIRE, in the order the checks belong: the frame, then the stream, then the
     * seal. The stream is judged before the seal because WHICH STREAM a frame is about is a fact about the
     * frame, and an unauthenticated frame that named no stream could not be reported at all.
     */
    frame(message) {
      let frame;
      try {
        frame = decodeFrame(message);
      } catch (err) {
        this.report(err, null);
        return;
      }
      let stream;
      try {
        stream = this.link.accept(frame);
      } catch (err) {
        this.report(err, frame.streamId);
        return;
      }
      let plain;
      try {
        plain = this.seal.open(frame, frame.bytes);
      } catch (err) {
        this.report(err, frame.streamId);
        return;
      }
      switch (frame.type) {
        case "open":
          this.handler.opened(frame.streamId, this.senderFor(stream));
          break;
        case "data":
          this.handler.data(frame.streamId, plain);
          break;
        case "close":
          this.handler.closed(frame.streamId);
          break;
        case "reset":
          this.handler.reset(frame.streamId);
          break;
      }
    }
    /** One frame this end sends, sealed under a counter this end allocated. */
    emit(stream, type) {
      const frame = this.frameFor(stream, type);
      if (frame === null) return;
      const sealed = this.seal.seal(frame, EMPTY2);
      this.send(encodeFrame({
        type: frame.type,
        streamId: frame.streamId,
        counter: frame.counter,
        bytes: sealed
      }));
    }
    /**
     * THE FRAME ONE OF THE FOUR KINDS IS, built by the stream that owns it.
     *
     * All four kinds are built here, `open` included: only the peer sends one, but a stream that was asked for
     * an `open` and answered with something else would be dead on arrival with nothing on the wire saying why.
     */
    frameFor(stream, type) {
      switch (type) {
        case "open":
          return stream.open();
        case "data":
          return stream.data();
        case "close":
          return stream.close();
        case "reset":
          return stream.reset();
      }
    }
    /** A sender bound to one stream, which is the only way a handler can write on it. */
    senderFor(stream) {
      const id = stream.id;
      return {
        write: (bytes) => this.writeChunk(id, bytes),
        end: () => this.endStream(id),
        reset: () => this.resetStream(id)
      };
    }
    writeChunk(id, bytes) {
      const stream = this.link.stream(id);
      if (stream === null || stream.send !== "open") return;
      const frame = stream.data();
      const sealed = this.seal.seal(frame, bytes.length === 0 ? EMPTY2 : bytes.slice());
      this.send(encodeFrame({
        type: frame.type,
        streamId: frame.streamId,
        counter: frame.counter,
        bytes: sealed
      }));
    }
    endStream(id) {
      const stream = this.link.stream(id);
      if (stream === null || stream.send !== "open") return;
      this.emit(stream, "close");
    }
    resetStream(id) {
      const stream = this.link.stream(id);
      if (stream === null) return;
      const frame = stream.reset();
      if (frame === null) return;
      const sealed = this.seal.seal(frame, EMPTY2);
      this.send(encodeFrame({
        type: frame.type,
        streamId: frame.streamId,
        counter: frame.counter,
        bytes: sealed
      }));
    }
    /**
     * A REFUSAL, TURNED INTO WHAT THE CALLER HAS TO DO. Nothing about it is prose: a stream-scoped one tells
     * the handler that stream is gone and leaves the link alone; a link-scoped one is handed to `fail`, which
     * is the caller's instruction to stop using this connection.
     */
    report(err, streamId) {
      if (!(err instanceof RelayProtocolError)) throw err;
      const id = err.streamId ?? streamId;
      this.log(refusalLine(err, id));
      if (err.scope === "stream" && id !== null) this.handler.reset(id);
      else this.fail(err);
    }
  };
  function refusalLine(err, streamId) {
    const where2 = streamId === null ? "no stream" : "stream=" + streamId;
    return "refused " + err.code + " (" + err.scope + ", " + where2 + ")";
  }

  // relay/peer.ts
  function peerSessions(opts) {
    const window = opts.window ?? new NonceWindow();
    return () => new Session({
      role: "peer",
      aead: opts.aead,
      deriveKey: opts.deriveKey,
      pinnedDeviceKey: opts.pinnedDeviceKey,
      pinnedDeviceId: opts.pinnedDeviceId,
      deviceIdOf: opts.deviceIdOf,
      window
    });
  }
  var PeerClient = class {
    url;
    transport;
    protocols;
    makeSession;
    handler;
    onLinkLost;
    log;
    reconnect;
    clock;
    conn = null;
    session = null;
    streams = null;
    waitingSince = 0;
    why = null;
    /** Resolvers waiting for the NEXT handshaken link. Re-armed on every drop, because the next link is new. */
    readyWaiters = [];
    constructor(opts) {
      this.url = opts.url;
      this.transport = opts.transport;
      this.protocols = [
        ...opts.protocols
      ];
      this.makeSession = opts.session;
      this.handler = opts.handler;
      this.onLinkLost = opts.onLinkLost ?? (() => {
      });
      this.log = opts.log ?? (() => {
      });
      const heartbeatMs = opts.heartbeatMs ?? void 0;
      this.clock = new GuardedClock(opts.now ?? Date.now, heartbeatMs ?? HEARTBEAT_MS);
      this.reconnect = new Reconnect({
        now: () => this.clock.read(),
        random: opts.random,
        baseMs: opts.baseMs,
        maxMs: opts.maxMs,
        stableMs: opts.stableMs,
        heartbeatMs,
        idleTimeoutMs: opts.idleTimeoutMs
      });
    }
    /** What `Reconnect` thinks, plus whether the device has actually said hello. */
    get phase() {
      if (this.reconnect.state === "live") return this.session?.established ? "ready" : "handshaking";
      return this.reconnect.state === "idle" ? "offline" : this.reconnect.state;
    }
    get state() {
      return this.reconnect.state;
    }
    /** True once the device's hello is in and the key is made: the only moment a stream may be opened. */
    get ready() {
      return this.session?.established === true && this.reconnect.state === "live";
    }
    get failures() {
      return this.reconnect.failures;
    }
    get delayMs() {
      return this.reconnect.delayMs;
    }
    /** Everything the caller needs to draw an honest line about the link, and nothing derived from its bytes. */
    status() {
      const phase = this.phase;
      return {
        phase,
        failures: this.reconnect.failures,
        retryInMs: phase === "waiting" ? this.reconnect.delayMs : 0,
        why: this.why
      };
    }
    /** Begin, or retry after a failure. Refused while a dial is already out or a link is live. */
    connect() {
      if (this.reconnect.state === "stopped") return;
      try {
        this.reconnect.dial();
      } catch (err) {
        this.note(err);
        return;
      }
      this.why = null;
      try {
        this.transport.dial(this.url, this.protocols, this);
      } catch (err) {
        this.why = "this browser would not open the connection";
        this.log("dial failed: " + describe2(err));
        this.closed();
      }
    }
    /** Stop for good: the person turned the phone's tunnel off. Nothing dials after this. */
    stop() {
      this.reconnect.stop();
      this.dropConnection();
      this.why = "stopped";
    }
    /** THE ONE THING THE CALLER'S TIMER DOES - the same job `RelayClient.tick` does, for the same reason. */
    tick() {
      const at = this.clock.read();
      if (this.reconnect.state === "waiting") {
        if (at - this.waitingSince >= this.reconnect.delayMs) this.connect();
        return;
      }
      this.clock.read();
      const decision = this.reconnect.keepalive();
      if (decision === "ping") {
        this.sendText("ping");
      } else if (decision === "dead") {
        this.why = "the relay went quiet";
        this.log("dead: no traffic for " + this.reconnect.idleTimeoutMs + "ms");
        this.dropConnection();
        this.closed();
      }
    }
    /**
     * A STREAM THIS END OWNS, or null when there is no handshaken link to open one on.
     *
     * NULL IS A REAL ANSWER and not an error: the caller is the tunnel, which waits for the next link rather
     * than failing a request. `whenReady()` is how it waits.
     *
     * `claim` is passed straight through to the seam, and the tunnel uses it to register an exchange BEFORE the
     * question is on the wire (see `RelayStreams.open`).
     */
    openStream(claim) {
      if (!this.ready) return null;
      return this.streams?.open(claim) ?? null;
    }
    /**
     * THE NEXT HANDSHAKEN LINK. Resolves at once when there is one, and otherwise when the next arrives -
     * which is what makes a request queue survive a drop instead of failing into the page.
     */
    whenReady() {
      if (this.ready) return Promise.resolve();
      return new Promise((ok) => this.readyWaiters.push(ok));
    }
    // --- PeerSocketEvents, called by the transport ------------------------------------------------------
    open(conn) {
      if (this.reconnect.state !== "dialing") {
        conn.close();
        return;
      }
      this.conn = conn;
      this.reconnect.connected();
      let session;
      try {
        session = this.makeSession();
      } catch (err) {
        this.note(err);
        this.dropConnection();
        this.closed();
        return;
      }
      this.session = session;
      this.streams = new RelayStreams({
        role: "peer",
        seal: session,
        handler: this.handler,
        send: (message) => this.sendBytes(message),
        fail: (err) => this.linkRefused(err),
        log: this.log
      });
      this.log("dialed: waiting for the device's hello");
    }
    message(data) {
      this.reconnect.received();
      if (typeof data === "string") {
        this.notice(data);
        return;
      }
      const session = this.session;
      if (session === null) return;
      if (!session.established) {
        this.acceptHello(session, data);
        return;
      }
      this.streams?.frame(data);
    }
    closed(code, reason) {
      if (this.reconnect.state !== "live" && this.reconnect.state !== "dialing") return;
      this.conn = null;
      this.session = null;
      this.streams = null;
      if (code === DEVICE_GONE_CLOSE.code && this.why === null) {
        const { delayMs: delayMs2 } = this.reconnect.redialAtOnce();
        this.waitingSince = this.clock.read();
        this.why = "the device went away";
        this.log("device gone: dialing again in " + delayMs2 + "ms");
        this.onLinkLost(this.why);
        return;
      }
      const { failures, delayMs } = this.reconnect.disconnected();
      this.waitingSince = this.clock.read();
      if (this.why === null) {
        this.why = code === void 0 ? "the link dropped" : "socket closed: code=" + code + (reason ? " reason=" + JSON.stringify(reason) : "");
      }
      this.log("waiting " + delayMs + "ms after " + failures + " failures");
      this.onLinkLost(this.why);
    }
    // --- the handshake ---------------------------------------------------------------------------------
    acceptHello(session, bytes) {
      try {
        session.acceptHello(bytes);
      } catch (err) {
        this.why = helloWhy(err);
        this.note(err);
        this.dropConnection();
        this.closed();
        return;
      }
      this.why = null;
      this.log("handshake: the device's key is the pinned one");
      const waiters = this.readyWaiters;
      this.readyWaiters = [];
      for (const ok of waiters) ok();
    }
    // --- the relay's own channel ------------------------------------------------------------------------
    /**
     * A TEXT MESSAGE IS THE RELAY TALKING, not a frame. The only text this end should ever
     * see is the answer to its own liveness probe.
     *
     * A NOTICE THAT CARRIES A NONCE IS REFUSED WHOLE, exactly as `client.ts` refuses it: the handshake nonce
     * is the device's, and a relay that offered one would be choosing a value this end then reuses.
     */
    notice(text) {
      let raw;
      try {
        raw = JSON.parse(text);
      } catch {
        return;
      }
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return;
      if ("nonce" in raw) {
        this.why = "the relay offered a nonce, which is the device's to make";
        this.log("refused RELAY_NOTICE_NONCE (a nonce is the device's, not the relay's)");
      }
    }
    // --- the plumbing -----------------------------------------------------------------------------------
    sendBytes(message) {
      const conn = this.conn;
      if (conn === null) return;
      conn.send(message);
      this.reconnect.sent();
    }
    sendText(text) {
      const conn = this.conn;
      if (conn === null) return;
      conn.send(text);
      this.reconnect.sent();
    }
    /** A refusal whose scope is the link: this connection is done, and the backoff owns what happens next. */
    linkRefused(err) {
      this.why = refusalWhy(err);
      this.log(refusalLine(err, err.streamId));
      this.dropConnection();
      this.closed();
    }
    dropConnection() {
      const conn = this.conn;
      this.conn = null;
      this.session = null;
      this.streams = null;
      if (conn !== null) conn.close();
    }
    note(err) {
      if (err instanceof RelayProtocolError) this.log(refusalLine(err, err.streamId));
      else this.log("refused " + describe2(err));
    }
  };
  function webSocketTransport(Socket2 = WebSocket) {
    return {
      dial(url, protocols, events) {
        let ws;
        try {
          ws = new Socket2(url, [
            ...protocols
          ]);
        } catch {
          events.closed();
          return;
        }
        ws.binaryType = "arraybuffer";
        ws.onopen = () => events.open({
          send: (data) => ws.send(data),
          close: () => ws.close()
        });
        ws.onmessage = (event) => events.message(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
        ws.onclose = (event) => events.closed(event.code, event.reason);
      }
    };
  }
  function helloWhy(err) {
    if (err instanceof RelayProtocolError && err.code === "HANDSHAKE_UNPINNED") {
      return "that is not the device this phone paired with";
    }
    if (err instanceof RelayProtocolError && err.code === "HANDSHAKE_NONCE_REPLAY") {
      return "the relay replayed a hello this phone has already accepted";
    }
    return "the device's hello did not make sense";
  }
  function refusalWhy(err) {
    switch (err.code) {
      case "SESSION_TAG":
        return "the frames did not authenticate: the two ends disagree about the key";
      case "FRAME_OUT_OF_ORDER":
        return "the relay reordered or repeated a frame";
      default:
        return "the link was refused (" + err.code + ")";
    }
  }
  function describe2(err) {
    return err instanceof Error ? err.name : typeof err;
  }

  // relay/http.ts
  var HEAD_VERSION = 1;
  var MAX_TARGET_CHARS = 4096;
  var MAX_HEADER_VALUE_CHARS = 8192;
  var HEADER_NAME = /^[a-z0-9!#$%&'*+.^_\x60|~-]+$/;
  var METHOD = /^[A-Za-z][A-Za-z0-9-]{0,31}$/;
  var HeadError = class extends Error {
    constructor(message) {
      super(message);
      this.name = "HeadError";
    }
  };
  function refuse(what) {
    return new HeadError(what);
  }
  function hasControl(value, withSpace = false) {
    for (const ch of value) {
      const code = ch.codePointAt(0) ?? 0;
      if (code < 32 || code === 127 || withSpace && code === 32) return true;
    }
    return false;
  }
  function checkHeaders(raw) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw refuse("headers must be an object of name -> value");
    }
    const out = {};
    for (const [name, value] of Object.entries(raw)) {
      const lower = name.toLowerCase();
      if (!HEADER_NAME.test(lower)) throw refuse("not a header name: " + JSON.stringify(name));
      if (typeof value !== "string") throw refuse("header " + lower + " is not a string");
      if (value.length > MAX_HEADER_VALUE_CHARS || hasControl(value)) {
        throw refuse("header " + lower + " is not a single line of text");
      }
      out[lower] = value;
    }
    return out;
  }
  function checkTarget(target) {
    if (typeof target !== "string" || target.length === 0 || target.length > MAX_TARGET_CHARS) {
      throw refuse("a target is a path of 1.." + MAX_TARGET_CHARS + " characters");
    }
    if (target[0] !== "/") throw refuse("a target is origin-form and starts with a slash: " + target);
    if (hasControl(target, true)) throw refuse("a target holds a control or space character");
    return target;
  }
  function checkMethod(method) {
    if (typeof method !== "string" || !METHOD.test(method)) {
      throw refuse("not an HTTP method: " + JSON.stringify(method));
    }
    return method.toUpperCase();
  }
  function checkStatus(status) {
    if (!Number.isInteger(status) || status < 100 || status > 599) {
      throw refuse("a status is an integer in 100..599, not " + JSON.stringify(status));
    }
    return status;
  }
  function encode(value) {
    return new TextEncoder().encode(JSON.stringify(value));
  }
  function decode(bytes, want) {
    let raw;
    try {
      raw = JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) {
      throw refuse(want + " head is not JSON: " + (e instanceof Error ? e.message : String(e)));
    }
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw refuse(want + " head is not a JSON object");
    }
    const o = raw;
    if (o.v !== HEAD_VERSION) {
      throw refuse(want + " head version " + JSON.stringify(o.v) + ", and this end speaks " + HEAD_VERSION);
    }
    if (o.kind !== want) {
      throw refuse("expected a " + want + " head and got " + JSON.stringify(o.kind));
    }
    return o;
  }
  function encodeRequestHead(head) {
    const bytes = encode({
      v: HEAD_VERSION,
      kind: "request",
      method: checkMethod(head.method),
      target: checkTarget(head.target),
      headers: checkHeaders(head.headers)
    });
    if (bytes.length > MAX_PAYLOAD_BYTES) throw refuse("a request head must fit one frame");
    return bytes;
  }
  function decodeResponseHead(bytes) {
    const o = decode(bytes, "response");
    return {
      status: checkStatus(o.status),
      headers: checkHeaders(o.headers)
    };
  }

  // relay/peer_http.ts
  var CHUNK_BYTES = 64 << 10;
  var PeerTunnelError = class extends Error {
    retryable;
    constructor(message, retryable) {
      super(message);
      this.name = "PeerTunnelError";
      this.retryable = retryable;
    }
  };
  function linkGone(why) {
    return new PeerTunnelError(why, true);
  }
  function tunnelRefused(why) {
    return new PeerTunnelError(why, false);
  }
  var PeerHttp = class {
    open;
    onLost;
    chunkBytes;
    pending = /* @__PURE__ */ new Map();
    constructor(opts) {
      this.open = opts.open;
      this.onLost = opts.onLost ?? (() => {
      });
      this.chunkBytes = opts.chunkBytes ?? CHUNK_BYTES;
    }
    /** How many exchanges are in flight. What a drop is measured against. */
    get inFlight() {
      return this.pending.size;
    }
    /**
     * ASK THE DEVICE FOR SOMETHING. Resolves as soon as the RESPONSE HEAD arrives - the body may still be
     * arriving - and rejects with a `PeerTunnelError` whose `retryable` says whether asking again is sane.
     *
     * THE EXCHANGE IS REGISTERED BEFORE THE QUESTION IS ON THE WIRE. `open(claim)` calls back with the stream
     * and the entry goes into the table there, because the device is allowed to answer during the very call
     * that opens the stream: a synchronous far end (and any far end whose socket is a direct call rather than
     * a network) really does. Registering after `open()` returned dropped those frames on the floor - the
     * answer arrived for a stream nobody was listening on, and the request never settled.
     */
    async request(req) {
      let entry = null;
      let claimed = false;
      const stream = this.open((claimedStream) => {
        claimed = true;
        let controller = null;
        const body = new ReadableStream({
          start: (c) => {
            controller = c;
          }
        });
        let resolve = () => {
        };
        let reject = () => {
        };
        const answer = new Promise((ok, no) => {
          resolve = ok;
          reject = no;
        });
        entry = {
          stream: claimedStream,
          head: null,
          body,
          controller,
          resolve,
          reject,
          answer,
          settled: false
        };
        this.pending.set(claimedStream.id, entry);
      });
      if (stream === null) throw linkGone("there is no handshaken link to ask on");
      if (!claimed) {
        stream.reset();
        throw tunnelRefused("the opener did not claim the stream before opening it");
      }
      if (entry === null) throw linkGone("there is no handshaken link to ask on");
      const held = entry;
      try {
        stream.write(encodeRequestHead({
          method: req.method,
          target: req.target,
          headers: req.headers ?? {}
        }));
      } catch (err) {
        this.pending.delete(stream.id);
        stream.reset();
        throw tunnelRefused("that request is not one a stream can carry: " + messageOf(err));
      }
      this.pump(stream, req.body ?? null);
      const head = await held.answer;
      return {
        status: head.status,
        headers: head.headers,
        body: held.body
      };
    }
    /**
     * THE LINK WENT AWAY: every exchange on it is over, and each one is told in the way that fits where it got
     * to. Called by the client when the socket closed, before the next dial.
     */
    lost(why) {
      const count = this.pending.size;
      for (const [id, entry] of [
        ...this.pending
      ]) {
        this.pending.delete(id);
        const err = entry.head === null ? linkGone(why) : tunnelRefused(why + " (the answer had already started; asking again would replay a prefix)");
        this.fail(entry, err);
      }
      if (count > 0) this.onLost(why, count);
    }
    // --- StreamHandler, for the frames the DEVICE sends ------------------------------------------------
    opened(streamId, _sender) {
      void streamId;
    }
    data(streamId, bytes) {
      const entry = this.pending.get(streamId);
      if (entry === void 0) return;
      if (entry.head === null) {
        try {
          entry.head = decodeResponseHead(bytes);
        } catch (err) {
          this.pending.delete(streamId);
          this.fail(entry, tunnelRefused("the answer is not one this end can read: " + messageOf(err)));
          entry.stream.reset();
          return;
        }
        entry.settled = true;
        entry.resolve({
          status: entry.head.status,
          headers: entry.head.headers
        });
        return;
      }
      try {
        entry.controller?.enqueue(bytes);
      } catch {
      }
    }
    closed(streamId) {
      const entry = this.pending.get(streamId);
      if (entry === void 0) return;
      this.pending.delete(streamId);
      if (!entry.settled) {
        this.fail(entry, linkGone("the device closed the stream without answering"));
        return;
      }
      try {
        entry.controller?.close();
      } catch {
      }
    }
    reset(streamId) {
      const entry = this.pending.get(streamId);
      if (entry === void 0) return;
      this.pending.delete(streamId);
      this.fail(entry, entry.head === null ? linkGone("the device reset the stream before answering") : tunnelRefused("the device reset the stream mid-answer"));
    }
    // --- the two directions of one exchange -------------------------------------------------------------
    pump(stream, body) {
      const done = () => {
        if (this.pending.has(stream.id)) stream.end();
      };
      if (body === null) {
        done();
        return;
      }
      if (body instanceof Uint8Array) {
        this.write(stream, body);
        done();
        return;
      }
      void (async () => {
        try {
          for await (const chunk of body) {
            if (!this.pending.has(stream.id)) return;
            this.write(stream, chunk);
          }
          done();
        } catch (err) {
          if (!this.pending.has(stream.id)) return;
          const entry = this.pending.get(stream.id);
          this.pending.delete(stream.id);
          stream.reset();
          this.fail(entry, tunnelRefused("the request body failed: " + messageOf(err)));
        }
      })();
    }
    write(stream, bytes) {
      for (let at = 0; at < bytes.length; at += this.chunkBytes) {
        stream.write(bytes.subarray(at, Math.min(at + this.chunkBytes, bytes.length)));
      }
      if (bytes.length === 0) stream.write(new Uint8Array(0));
    }
    fail(entry, err) {
      entry.settled = true;
      if (entry.head === null) {
        entry.reject(err);
        return;
      }
      try {
        entry.controller?.error(err);
      } catch {
      }
    }
  };
  function messageOf(err) {
    if (err instanceof HeadError) return err.message;
    return err instanceof Error ? err.message : String(err);
  }
  function toResponse(answer) {
    const status = answer.status;
    if (status === 204 || status === 205 || status === 304) {
      return new Response(null, {
        status,
        headers: answer.headers
      });
    }
    return new Response(answer.body, {
      status,
      headers: answer.headers
    });
  }

  // relay/peer_ws.ts
  var MAX_MESSAGE_BYTES = 16 << 20;
  var GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
  var CONNECTING = 0;
  var OPEN = 1;
  var CLOSING = 2;
  var CLOSED = 3;
  var OP_CONTINUATION = 0;
  var OP_TEXT = 1;
  var OP_BINARY = 2;
  var OP_CLOSE = 8;
  var OP_PING = 9;
  var OP_PONG = 10;
  var ENC = new TextEncoder();
  function tunnelWebSocket(deps) {
    return class extends Socket {
      constructor(url, protocols) {
        super(deps, url, protocols);
      }
    };
  }
  var WireError = class extends Error {
    code;
    constructor(code, message) {
      super(message);
      this.name = "WireError";
      this.code = code;
    }
  };
  function encodeFrame2(opcode, payload, mask) {
    const n = payload.length;
    const ext = n < 126 ? 0 : n <= 65535 ? 2 : 8;
    const out = new Uint8Array(2 + ext + 4 + n);
    const view = new DataView(out.buffer);
    out[0] = 128 | opcode;
    out[1] = 128 | (ext === 0 ? n : ext === 2 ? 126 : 127);
    if (ext === 2) view.setUint16(2, n);
    if (ext === 8) {
      view.setUint32(2, Math.floor(n / 2 ** 32));
      view.setUint32(6, n >>> 0);
    }
    const at = 2 + ext;
    out.set(mask.subarray(0, 4), at);
    for (let i = 0; i < n; i++) out[at + 4 + i] = payload[i] ^ mask[i & 3];
    return out;
  }
  var FrameReader = class {
    head = new Uint8Array(10);
    headHave = 0;
    headNeed = 2;
    lengthKnown = false;
    fin = false;
    opcode = 0;
    payload = null;
    payloadHave = 0;
    stopped = false;
    /** `onFrame` returns false to stop reading: the socket is over and what follows is not its business. */
    push(chunk, onFrame) {
      let at = 0;
      while (at < chunk.length && !this.stopped) {
        if (this.payload !== null) {
          const take2 = Math.min(this.payload.length - this.payloadHave, chunk.length - at);
          this.payload.set(chunk.subarray(at, at + take2), this.payloadHave);
          this.payloadHave += take2;
          at += take2;
          if (this.payloadHave === this.payload.length) this.emit(onFrame);
          continue;
        }
        const take = Math.min(this.headNeed - this.headHave, chunk.length - at);
        this.head.set(chunk.subarray(at, at + take), this.headHave);
        this.headHave += take;
        at += take;
        if (this.headHave < this.headNeed) continue;
        if (!this.lengthKnown) {
          this.firstTwo();
          if (this.headNeed > this.headHave) continue;
        }
        this.startPayload(onFrame);
      }
    }
    firstTwo() {
      const b0 = this.head[0];
      const b1 = this.head[1];
      if ((b0 & 112) !== 0) throw new WireError(1002, "reserved bits are set");
      const opcode = b0 & 15;
      const known = opcode <= OP_BINARY || opcode >= OP_CLOSE && opcode <= OP_PONG;
      if (!known) throw new WireError(1002, "unknown opcode " + opcode);
      if ((b1 & 128) !== 0) throw new WireError(1002, "a server frame is masked");
      this.fin = (b0 & 128) !== 0;
      this.opcode = opcode;
      const len = b1 & 127;
      if (opcode >= OP_CLOSE && (!this.fin || len > 125)) {
        throw new WireError(1002, "a control frame is fragmented or too long");
      }
      this.lengthKnown = true;
      this.headNeed = 2 + (len === 126 ? 2 : len === 127 ? 8 : 0);
    }
    startPayload(onFrame) {
      const len7 = this.head[1] & 127;
      const view = new DataView(this.head.buffer);
      let length = len7;
      if (len7 === 126) length = view.getUint16(2);
      if (len7 === 127) {
        const high = view.getUint32(2);
        if (high >= 2147483648) throw new WireError(1002, "the top bit of a 64-bit length is set");
        length = high * 2 ** 32 + view.getUint32(6);
      }
      if (length > MAX_MESSAGE_BYTES) throw new WireError(1009, "a frame is too big");
      this.payload = new Uint8Array(length);
      this.payloadHave = 0;
      if (length === 0) this.emit(onFrame);
    }
    emit(onFrame) {
      const frame = {
        fin: this.fin,
        opcode: this.opcode,
        payload: this.payload
      };
      this.payload = null;
      this.headHave = 0;
      this.headNeed = 2;
      this.lengthKnown = false;
      if (!onFrame(frame)) this.stopped = true;
    }
  };
  var Outbox = class {
    queue = [];
    waiting = null;
    ended = false;
    push(chunk) {
      if (this.ended) return;
      if (this.waiting !== null) {
        const wake = this.waiting;
        this.waiting = null;
        wake({
          value: chunk,
          done: false
        });
      } else {
        this.queue.push(chunk);
      }
    }
    end() {
      if (this.ended) return;
      this.ended = true;
      if (this.waiting !== null) {
        const wake = this.waiting;
        this.waiting = null;
        wake({
          value: void 0,
          done: true
        });
      }
    }
    [Symbol.asyncIterator]() {
      return {
        next: () => {
          const chunk = this.queue.shift();
          if (chunk !== void 0) return Promise.resolve({
            value: chunk,
            done: false
          });
          if (this.ended) return Promise.resolve({
            value: void 0,
            done: true
          });
          return new Promise((resolve) => {
            this.waiting = resolve;
          });
        },
        return: () => {
          this.queue.length = 0;
          this.end();
          return Promise.resolve({
            value: void 0,
            done: true
          });
        }
      };
    }
  };
  function domError(message, name) {
    return new DOMException(message, name);
  }
  function wireCloseCode(code) {
    return code >= 1e3 && code <= 1003 || code >= 1007 && code <= 1014 || code >= 3e3 && code <= 4999;
  }
  function base64(bytes) {
    let text = "";
    for (const b of bytes) text += String.fromCharCode(b);
    return btoa(text);
  }
  async function acceptFor(key) {
    const digest = await crypto.subtle.digest("SHA-1", ENC.encode(key + GUID));
    return base64(new Uint8Array(digest));
  }
  function headerOf(headers, name) {
    for (const key of Object.keys(headers)) if (key.toLowerCase() === name) return headers[key];
    return void 0;
  }
  var TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
  var Socket = class {
    static CONNECTING = CONNECTING;
    static OPEN = OPEN;
    static CLOSING = CLOSING;
    static CLOSED = CLOSED;
    CONNECTING = CONNECTING;
    OPEN = OPEN;
    CLOSING = CLOSING;
    CLOSED = CLOSED;
    url;
    extensions = "";
    bufferedAmount = 0;
    binaryType = "blob";
    onopen = null;
    onmessage = null;
    onclose = null;
    onerror = null;
    state = CONNECTING;
    chosen = "";
    deps;
    outbox = new Outbox();
    reader = new FrameReader();
    listeners = {
      open: [],
      message: [],
      close: [],
      error: []
    };
    body = null;
    closeSent = false;
    fragments = [];
    fragmentBytes = 0;
    fragmentOpcode = 0;
    constructor(deps, url, protocols) {
      this.deps = deps;
      let parsed;
      try {
        parsed = new URL(String(url));
      } catch {
        throw domError("not a URL: " + String(url), "SyntaxError");
      }
      if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
        throw domError("a WebSocket URL is ws: or wss:, not " + parsed.protocol, "SyntaxError");
      }
      if (parsed.hash !== "") throw domError("a WebSocket URL has no fragment", "SyntaxError");
      this.url = parsed.href;
      const asked = protocols === void 0 ? [] : typeof protocols === "string" ? [
        protocols
      ] : protocols;
      for (const p of asked) {
        if (!TOKEN.test(p)) throw domError("not a subprotocol token: " + p, "SyntaxError");
      }
      if (new Set(asked).size !== asked.length) {
        throw domError("duplicate subprotocols", "SyntaxError");
      }
      void this.connect(parsed.pathname + parsed.search, asked);
    }
    get readyState() {
      return this.state;
    }
    get protocol() {
      return this.chosen;
    }
    addEventListener(type, listener, opts) {
      const list = this.listeners[type];
      if (list === void 0 || list.some((l) => l.fn === listener)) return;
      list.push({
        fn: listener,
        once: opts?.once === true
      });
    }
    removeEventListener(type, listener) {
      const list = this.listeners[type];
      if (list === void 0) return;
      const at = list.findIndex((l) => l.fn === listener);
      if (at >= 0) list.splice(at, 1);
    }
    send(data) {
      if (this.state === CONNECTING) {
        throw domError("the WebSocket is still connecting", "InvalidStateError");
      }
      if (this.state !== OPEN) return;
      if (typeof data === "string") {
        this.sendFrame(OP_TEXT, ENC.encode(data));
      } else if (data instanceof ArrayBuffer) {
        this.sendFrame(OP_BINARY, new Uint8Array(data));
      } else if (ArrayBuffer.isView(data)) {
        this.sendFrame(OP_BINARY, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      } else {
        throw new TypeError("send takes a string, an ArrayBuffer or an ArrayBufferView");
      }
    }
    close(code, reason) {
      if (code !== void 0 && code !== 1e3 && !(code >= 3e3 && code <= 4999)) {
        throw domError("a close code is 1000 or 3000-4999, not " + code, "InvalidAccessError");
      }
      const text = reason === void 0 ? new Uint8Array(0) : ENC.encode(reason);
      if (text.length > 123) throw domError("a close reason is at most 123 bytes", "SyntaxError");
      if (this.state === CLOSING || this.state === CLOSED) return;
      if (this.state === CONNECTING) {
        this.state = CLOSING;
        queueMicrotask(() => this.abnormal("closed before the connection opened"));
        return;
      }
      this.state = CLOSING;
      this.sendClose(code ?? (reason === void 0 ? void 0 : 1e3), text);
    }
    // --- the handshake -------------------------------------------------------------------------------------
    async connect(target, asked) {
      const key = base64(this.deps.random(16));
      const headers = {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-key": key,
        "sec-websocket-version": "13"
      };
      if (asked.length > 0) headers["sec-websocket-protocol"] = asked.join(", ");
      const cookie = this.deps.cookie();
      if (cookie !== "") headers.cookie = cookie;
      if (this.deps.origin !== "") headers.origin = this.deps.origin;
      let answer;
      try {
        answer = await this.deps.request({
          method: "GET",
          target,
          headers,
          body: this.outbox
        });
      } catch {
        this.outbox.end();
        this.abnormal("the upgrade exchange failed");
        return;
      }
      let refusal = await this.refusal(answer, key, asked);
      if (refusal === null && this.state !== CONNECTING) {
        refusal = "closed before the connection opened";
      }
      if (refusal !== null) {
        answer.body.cancel().catch(() => {
        });
        this.outbox.end();
        this.abnormal(refusal);
        return;
      }
      this.state = OPEN;
      this.body = answer.body.getReader();
      this.dispatch({
        type: "open",
        target: this
      });
      void this.pump(this.body);
    }
    /** Why this answer is not a WebSocket handshake, or null when it is one. */
    async refusal(answer, key, asked) {
      if (answer.status !== 101) return "the server answered " + answer.status + ", not 101";
      if (headerOf(answer.headers, "sec-websocket-accept") !== await acceptFor(key)) {
        return "sec-websocket-accept does not match the key";
      }
      if ((headerOf(answer.headers, "sec-websocket-extensions") ?? "") !== "") {
        return "the server chose an extension that was never offered";
      }
      const protocol = headerOf(answer.headers, "sec-websocket-protocol") ?? "";
      if (protocol !== "" && !asked.includes(protocol)) {
        return "the server chose a subprotocol that was not offered";
      }
      this.chosen = protocol;
      return null;
    }
    // --- the receive side ----------------------------------------------------------------------------------
    async pump(body) {
      try {
        for (; ; ) {
          const { value, done } = await body.read();
          if (done) break;
          this.reader.push(value, (frame) => {
            this.onFrame(frame);
            return this.state !== CLOSED;
          });
          if (this.state === CLOSED) return;
        }
      } catch (err) {
        if (err instanceof WireError) {
          this.violation(err.code);
          return;
        }
      }
      this.abnormal("the stream ended without a close frame");
    }
    onFrame(frame) {
      try {
        this.handle(frame);
      } catch (err) {
        if (!(err instanceof WireError)) throw err;
        this.violation(err.code);
      }
    }
    handle(frame) {
      switch (frame.opcode) {
        case OP_PING:
          if (this.state === OPEN) this.sendFrame(OP_PONG, frame.payload);
          return;
        case OP_PONG:
          return;
        case OP_CLOSE:
          this.peerClose(frame.payload);
          return;
        case OP_CONTINUATION:
          if (this.fragmentOpcode === 0) {
            throw new WireError(1002, "a continuation with nothing to continue");
          }
          break;
        default:
          if (this.fragmentOpcode !== 0) {
            throw new WireError(1002, "a new message inside a fragmented one");
          }
          this.fragmentOpcode = frame.opcode;
      }
      this.fragmentBytes += frame.payload.length;
      if (this.fragmentBytes > MAX_MESSAGE_BYTES) throw new WireError(1009, "a message is too big");
      this.fragments.push(frame.payload);
      if (!frame.fin) return;
      const opcode = this.fragmentOpcode;
      const bytes = this.assemble();
      this.fragments = [];
      this.fragmentBytes = 0;
      this.fragmentOpcode = 0;
      if (this.state !== OPEN) return;
      if (opcode === OP_TEXT) {
        let text;
        try {
          text = new TextDecoder("utf-8", {
            fatal: true
          }).decode(bytes);
        } catch {
          throw new WireError(1007, "a text message is not UTF-8");
        }
        this.dispatch({
          type: "message",
          target: this,
          data: text
        });
        return;
      }
      const data = this.binaryType === "blob" && typeof Blob !== "undefined" ? new Blob([
        bytes
      ]) : bytes.buffer;
      this.dispatch({
        type: "message",
        target: this,
        data
      });
    }
    /** The fragments as one message, in the order they arrived: UTF-8 is decoded AFTER this, never per fragment. */
    assemble() {
      if (this.fragments.length === 1) return this.fragments[0];
      const out = new Uint8Array(this.fragmentBytes);
      let at = 0;
      for (const part of this.fragments) {
        out.set(part, at);
        at += part.length;
      }
      return out;
    }
    peerClose(payload) {
      let code = 1005;
      let reason = "";
      if (payload.length === 1) throw new WireError(1002, "a close frame with a one-byte payload");
      if (payload.length >= 2) {
        code = payload[0] << 8 | payload[1];
        if (!wireCloseCode(code)) throw new WireError(1002, "a close frame with code " + code);
        try {
          reason = new TextDecoder("utf-8", {
            fatal: true
          }).decode(payload.subarray(2));
        } catch {
          throw new WireError(1007, "a close reason is not UTF-8");
        }
      }
      if (!this.closeSent) {
        this.state = CLOSING;
        this.sendClose(payload.length >= 2 ? code : void 0, payload.subarray(2));
      }
      this.finish(code, reason, true);
    }
    // --- the send side and the end -------------------------------------------------------------------------
    sendFrame(opcode, payload) {
      this.outbox.push(encodeFrame2(opcode, payload, this.deps.random(4)));
    }
    sendClose(code, reason) {
      if (this.closeSent) return;
      this.closeSent = true;
      if (code === void 0) {
        this.sendFrame(OP_CLOSE, new Uint8Array(0));
        return;
      }
      const payload = new Uint8Array(2 + reason.length);
      payload[0] = code >> 8;
      payload[1] = code & 255;
      payload.set(reason, 2);
      this.sendFrame(OP_CLOSE, payload);
    }
    /** The server broke the rules: say so on the wire, tell the page, and stop reading. */
    violation(code) {
      if (this.state === CLOSED) return;
      this.sendClose(code, new Uint8Array(0));
      this.dispatch({
        type: "error",
        target: this
      });
      this.finish(code, "", false);
    }
    /** The connection ended without the handshake: 1006, the code a browser gives an abnormal end. */
    abnormal(_why) {
      if (this.state === CLOSED) return;
      this.dispatch({
        type: "error",
        target: this
      });
      this.finish(1006, "", false);
    }
    finish(code, reason, wasClean) {
      if (this.state === CLOSED) return;
      this.state = CLOSED;
      this.outbox.end();
      this.body?.cancel().catch(() => {
      });
      this.dispatch({
        type: "close",
        target: this,
        code,
        reason,
        wasClean
      });
    }
    dispatch(event) {
      const handler = this["on" + event.type];
      const calls = [];
      if (handler !== null) calls.push(handler);
      const list = this.listeners[event.type];
      for (const entry of [
        ...list
      ]) {
        if (entry.once) list.splice(list.indexOf(entry), 1);
        calls.push(entry.fn);
      }
      for (const call of calls) {
        try {
          if (typeof call === "function") call.call(this, event);
          else call.handleEvent(event);
        } catch (err) {
          globalThis.reportError(err);
        }
      }
    }
  };

  // relay/peer/build_id.ts
  var WORKER_BUILD = "21096e19f8fefe88";

  // relay/peer_key.ts
  var KEY_DB = "loomd";
  var KEY_STORE = "device";
  var RELAY_RECORD = "relay";
  var PairingError = class extends Error {
    constructor(message) {
      super(message);
      this.name = "PairingError";
    }
  };
  var RELAY_KEY = /^[A-Za-z0-9_-]{43}$/;
  function isRelayUrl(value) {
    if (!/^wss?:\/\//.test(value)) return false;
    try {
      const url = new URL(value);
      return url.host !== "" && (url.protocol === "ws:" || url.protocol === "wss:");
    } catch {
      return false;
    }
  }
  function parsePairing(text) {
    const trimmed = text.trim();
    if (trimmed === "") {
      throw new PairingError("paste the relay line from your laptop's config first.");
    }
    if (trimmed.includes("://") && !trimmed.startsWith("{")) {
      throw new PairingError("that looks like a URL, and a URL is where a key must never go: paste the whole line, braces and all.");
    }
    let raw;
    try {
      raw = JSON.parse(trimmed);
    } catch {
      throw new PairingError("that is not the line from the config file. It is JSON, in braces.");
    }
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new PairingError("that is not the line from the config file. It is a JSON object.");
    }
    const o = raw;
    if (typeof o.url !== "string" || !isRelayUrl(o.url)) {
      throw new PairingError("the url must start with ws:// or wss:// and name a host.");
    }
    if (typeof o.deviceKey !== "string" || !RELAY_KEY.test(o.deviceKey)) {
      throw new PairingError("the deviceKey must be 43 characters of base64url, which is 32 bytes.");
    }
    const lease = o.lease === void 0 ? void 0 : String(o.lease);
    if (lease !== void 0 && parseLease(lease) === null) {
      throw new PairingError("the lease in that line is not a lease this phone can read.");
    }
    return {
      url: o.url,
      deviceKey: o.deviceKey,
      ...lease === void 0 ? {} : {
        lease
      }
    };
  }
  function decodeKey(value) {
    if (!RELAY_KEY.test(value)) throw new PairingError("that is not a 32-byte base64url key.");
    const padded = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  function openStore(indexedDB2) {
    return new Promise((ok, no) => {
      const opening = indexedDB2.open(KEY_DB, 1);
      opening.onupgradeneeded = () => {
        if (!opening.result.objectStoreNames.contains(KEY_STORE)) {
          opening.result.createObjectStore(KEY_STORE);
        }
      };
      opening.onsuccess = () => ok(opening.result);
      opening.onerror = () => no(opening.error);
    });
  }
  async function readPairing(indexedDB2) {
    if (indexedDB2 === void 0) return null;
    let db;
    try {
      db = await openStore(indexedDB2);
    } catch {
      return null;
    }
    try {
      const held = await new Promise((ok, no) => {
        const got = db.transaction(KEY_STORE, "readonly").objectStore(KEY_STORE).get(RELAY_RECORD);
        got.onsuccess = () => ok(got.result ?? null);
        got.onerror = () => no(got.error);
      });
      if (held === null || typeof held !== "object") return null;
      const o = held;
      if (typeof o.url !== "string" || typeof o.deviceKey !== "string") return null;
      return parsePairing(JSON.stringify({
        url: o.url,
        deviceKey: o.deviceKey
      }));
    } catch {
      return null;
    } finally {
      db.close();
    }
  }
  async function savePairing(indexedDB2, pairing) {
    const db = await openStore(indexedDB2);
    try {
      await new Promise((ok, no) => {
        const put = db.transaction(KEY_STORE, "readwrite").objectStore(KEY_STORE).put({
          url: pairing.url,
          deviceKey: pairing.deviceKey
        }, RELAY_RECORD);
        put.onsuccess = () => ok();
        put.onerror = () => no(put.error);
      });
    } finally {
      db.close();
    }
  }

  // relay/peer/main.ts
  var TICK_MS = 1e3;
  var PAIR_PATH = "/pairing";
  var MAX_REDIRECTS = 5;
  var SESSION_KEY = "loom-relay-cookie";
  var HOME = "/";
  function look() {
    return {
      status: document.getElementById("loom-status"),
      form: document.getElementById("loom-form"),
      keyField: document.getElementById("loom-key"),
      note: document.getElementById("loom-note"),
      limits: document.getElementById("loom-limits")
    };
  }
  function limit(text) {
    const limits = look().limits;
    if (limits !== null) limits.textContent = text;
  }
  function say(text, bad = false) {
    const page = look();
    if (page.status !== null) {
      page.status.textContent = text;
      page.status.className = bad ? "bad" : "";
    }
  }
  function globals() {
    return globalThis;
  }
  function statusLine(status, name) {
    switch (status.phase) {
      case "offline":
        return "Starting\u2026";
      case "dialing":
        return "Reaching " + name + "\u2026";
      case "handshaking":
        return "Connected to " + name + ", waiting for it to say hello\u2026";
      case "ready":
        return "Connected to " + name;
      case "waiting": {
        const secs = Math.max(1, Math.round(status.retryInMs / 1e3));
        return "The link dropped (" + (status.why ?? "no reason given") + "). Trying again in " + secs + "s\u2026";
      }
      case "stopped":
        return "Stopped.";
    }
  }
  function cookieJar() {
    const read = () => {
      try {
        const raw = sessionStorage.getItem(SESSION_KEY);
        if (raw === null) return {};
        const parsed = JSON.parse(raw);
        return parsed !== null && typeof parsed === "object" ? parsed : {};
      } catch {
        return {};
      }
    };
    const held = read();
    const keep = () => {
      try {
        sessionStorage.setItem(SESSION_KEY, JSON.stringify(held));
      } catch {
      }
    };
    return {
      header: () => Object.entries(held).map(([name, value]) => name + "=" + value).join("; "),
      absorb: (headers) => {
        const raw = headers["set-cookie"];
        if (raw === void 0) return;
        for (const one of raw.split(", ")) {
          const pair = one.split(";")[0] ?? "";
          const at = pair.indexOf("=");
          if (at <= 0) continue;
          held[pair.slice(0, at).trim()] = pair.slice(at + 1).trim();
          keep();
        }
      }
    };
  }
  function relayOrigin(url) {
    const parsed = new URL(url);
    const scheme = parsed.protocol === "wss:" ? "https:" : "http:";
    return scheme + "//" + parsed.host;
  }
  function peerUrl(url) {
    const parsed = new URL(url);
    if (!parsed.pathname.endsWith("/" + DEVICE_SEGMENT)) return url;
    parsed.pathname = parsed.pathname.slice(0, -DEVICE_SEGMENT.length) + PEER_SEGMENT;
    return parsed.toString();
  }
  var DEVICE_SEGMENT = "device";
  var PEER_SEGMENT = "panel";
  async function outgoing(input, init, url) {
    const request = new Request(typeof input === "string" || input instanceof URL ? url.href : input, init);
    const headers = {};
    request.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    const body = request.body === null ? null : new Uint8Array(await request.arrayBuffer());
    return {
      method: request.method.toUpperCase(),
      headers,
      body
    };
  }
  async function ask(tunnel, sent, target, origin, cookie, follow = true) {
    let method = sent.method;
    let body = sent.body;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const headers = {
        ...sent.headers,
        origin
      };
      if (cookie !== "") headers.cookie = cookie;
      const answer = await tunnel.request({
        method,
        target,
        headers,
        body
      });
      const where2 = answer.headers["location"];
      if (!follow || ![
        301,
        302,
        303,
        307,
        308
      ].includes(answer.status) || where2 === void 0) {
        return {
          ...answer,
          landed: target
        };
      }
      void answer.body.cancel().catch(() => {
      });
      if (!where2.startsWith("/")) {
        throw new PairingError("the door redirected off this device: " + where2);
      }
      target = where2;
      if (answer.status === 303) {
        method = "GET";
        body = null;
      }
    }
    throw new PairingError("that request redirected more than " + MAX_REDIRECTS + " times.");
  }
  function installFetchShim(held) {
    const real = globals()["fetch"];
    const shimmed = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
      if (url.origin !== location.origin) return await real(input, init);
      held.pageAsks++;
      const target = url.pathname + url.search;
      const answer = await exchange(held, await outgoing(input, init, url), target, true);
      return toResponse(answer);
    };
    globals()["fetch"] = shimmed;
  }
  var RETRIES = 3;
  async function exchange(held, sent, target, follow) {
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      if (held.client !== null && !held.client.ready) await held.client.whenReady();
      try {
        const answer = await ask(held.tunnel, sent, target, held.origin, held.jar.header(), follow);
        held.jar.absorb(answer.headers);
        const headers = {
          ...answer.headers
        };
        delete headers["set-cookie"];
        return {
          status: answer.status,
          headers,
          body: answer.body
        };
      } catch (err) {
        if (err instanceof PeerTunnelError && err.retryable && attempt < RETRIES) continue;
        throw err;
      }
    }
    throw new PeerTunnelError("the tunnel could not carry " + target, true);
  }
  function installSocketShim(held, real) {
    const carried = tunnelWebSocket({
      request: async (req) => {
        if (held.client !== null && !held.client.ready) await held.client.whenReady();
        return await held.tunnel.request(req);
      },
      cookie: () => held.jar.header(),
      origin: held.origin,
      random: (length) => crypto.getRandomValues(new Uint8Array(length))
    });
    const here = new URL(location.href).host;
    const choose = function(url, protocols) {
      const target = new URL(String(url), location.href);
      const ours = /^(wss?|https?):$/.test(target.protocol) && target.host === here;
      return ours ? new carried(target, protocols) : new real(url, protocols);
    };
    for (const [name, value] of [
      [
        "CONNECTING",
        0
      ],
      [
        "OPEN",
        1
      ],
      [
        "CLOSING",
        2
      ],
      [
        "CLOSED",
        3
      ]
    ]) {
      Object.defineProperty(choose, name, {
        value,
        enumerable: true
      });
    }
    globals()["WebSocket"] = choose;
    globals()["loomTunnelWebSocket"] = choose;
  }
  var WORKER_URL = "/__loom/sw.js";
  var CONTROL_MS = 8e3;
  var BUILD_ANSWER_MS = 2e3;
  var NO_WORKER = "This browser cannot run the service worker the phone client needs to load pages through the tunnel, so loomd's own page may show but its apps will not. A private window, Lockdown Mode, an address that is not https or a browser without service workers is the usual reason.";
  var STALE_WORKER = "A newer version of this page was installed and this tab is still running the old one. Reload the page.";
  function workerContainer() {
    return globals()["navigator"]?.serviceWorker;
  }
  function buildOf(worker) {
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      const finish = (id) => {
        clearTimeout(timer);
        channel.port1.close();
        resolve(id);
      };
      const timer = setTimeout(() => finish(null), BUILD_ANSWER_MS);
      channel.port1.onmessage = (event) => {
        const data = event.data;
        finish(data.t === "build" && typeof data.id === "string" ? data.id : null);
      };
      worker.postMessage({
        t: "build?"
      }, [
        channel.port2
      ]);
    });
  }
  async function sameBuild(container) {
    const worker = container.controller;
    return worker !== null && await buildOf(worker) === WORKER_BUILD;
  }
  async function controlledByWorker(held) {
    const container = workerContainer();
    if (container === void 0) throw new Error(NO_WORKER);
    container.addEventListener("message", (event) => {
      const data = event.data;
      const port = event.ports[0];
      if (data?.t !== "hold?" || data.build !== WORKER_BUILD || port === void 0) return;
      port.onmessage = (next) => {
        if (next.data.t === "req") {
          void answerWorker(held, next.data, port);
        }
      };
      port.postMessage({
        t: "yes"
      });
    });
    let registration;
    try {
      registration = await container.register(WORKER_URL, {
        scope: "/"
      });
      await container.ready;
    } catch (err) {
      throw new Error(NO_WORKER + " (" + describe3(err) + ")");
    }
    if (!await sameBuild(container)) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(STALE_WORKER)), CONTROL_MS);
        const check = () => {
          void sameBuild(container).then((same) => {
            if (!same) return;
            clearTimeout(timer);
            container.removeEventListener("controllerchange", check);
            resolve();
          });
        };
        container.addEventListener("controllerchange", check);
        registration.update().catch(() => {
        });
        check();
      });
    }
    held.worker = true;
    container.addEventListener("controllerchange", () => {
      void sameBuild(container).then((same) => {
        if (same) return;
        held.unavailable = STALE_WORKER;
        held.client?.stop();
        draw(held);
      });
    });
  }
  var BUILDING_KINDS = /* @__PURE__ */ new Set([
    "script",
    "style",
    "font",
    "image",
    "iframe",
    "frame",
    "worker",
    "sharedworker"
  ]);
  var PARTIAL_PAGE = "The connection dropped while this page was loading, so part of it may be missing. Reload the page.";
  var INERT_PAGE = "This page's own script has not started, so nothing on it is connected. Writing it again.";
  var INERT_GAVE_UP = "This page's own script has not started, so nothing on it is connected. Reload the page.";
  var QUIET_TICKS = 8;
  var INERT_TRIES = 2;
  async function answerWorker(held, req, port) {
    const framed = req.dest === "iframe" || req.dest === "frame";
    let reader = null;
    let cancelled = false;
    port.onmessage = (event) => {
      if (event.data.t === "cancel") {
        cancelled = true;
        void reader?.cancel().catch(() => {
        });
      }
    };
    try {
      const sent = {
        method: req.method,
        headers: req.headers,
        body: req.body === null ? null : new Uint8Array(req.body)
      };
      const answer = await exchange(held, sent, req.target, false);
      if (req.dest === "script" && answer.status >= 400) held.lostScript = true;
      else if (!framed) held.pageAsks++;
      port.postMessage({
        t: "head",
        status: answer.status,
        headers: answer.headers
      });
      if (framed && held.navigating !== null && answer.status === 401 && req.target !== PAIR_PATH) {
        history.replaceState(null, "", PAIR_PATH);
        showFrame(held, PAIR_PATH);
      }
      reader = answer.body.getReader();
      for (; ; ) {
        const next = await reader.read();
        if (next.done || cancelled) break;
        const copy = next.value.slice().buffer;
        port.postMessage({
          t: "data",
          buf: copy
        }, [
          copy
        ]);
      }
      if (!cancelled) port.postMessage({
        t: "end"
      });
    } catch (err) {
      if (!cancelled) {
        port.postMessage({
          t: "error",
          why: describe3(err)
        });
        if (req.dest === "script") held.lostScript = true;
        else if (!framed) held.pageAsks++;
        if (BUILDING_KINDS.has(req.dest)) {
          held.lostMidLoad = true;
          draw(held);
        }
        if (framed && held.navigating !== null) held.navigating = null;
      }
    } finally {
      port.close();
    }
  }
  function frameFor(held) {
    const found = document.getElementById("loom-frame");
    if (found !== null) return found;
    const box = document.createElement("iframe");
    box.id = "loom-frame";
    box.addEventListener("load", () => arrived(held, box));
    document.body.appendChild(box);
    return box;
  }
  function showFrame(held, target) {
    const box = frameFor(held);
    if (box === null) return;
    held.lostScript = false;
    held.showing = null;
    held.navigating = target;
    box.src = target;
  }
  function arrived(held, box) {
    const at = frameWhere(box) ?? held.navigating;
    held.navigating = null;
    if (at === null) return;
    held.showing = at;
    held.lostMidLoad = false;
    held.quietAt = held.pageAsks;
    held.quietTicks = 0;
    held.writes++;
    if (document.body.dataset !== void 0) {
      document.body.dataset.relayWrites = String(held.writes);
      document.body.dataset.relayRelabels = String(held.relabels);
    }
    history.replaceState(null, "", at);
    draw(held);
  }
  function frameWhere(box) {
    try {
      const href = box.contentWindow?.location?.href ?? "";
      if (href === "" || href === "about:blank") return null;
      const url = new URL(href);
      return url.pathname + url.search;
    } catch {
      return null;
    }
  }
  function loadPanel(held, target) {
    say("Loading " + target + "\u2026");
    showFrame(held, target);
  }
  function draw(held) {
    if (held.client === null) return;
    const banner = document.getElementById("loom-banner");
    if (held.unavailable !== null) {
      if (banner !== null) {
        banner.hidden = false;
        banner.textContent = held.unavailable;
        banner.className = "bad";
      } else {
        say(held.unavailable, true);
        limit(held.unavailable);
      }
      return;
    }
    const status = held.client.status();
    if (banner === null) {
      say(statusLine(status, held.origin), status.phase === "waiting");
      return;
    }
    const ready = status.phase === "ready";
    const inert = held.inertGaveUp ? INERT_GAVE_UP : held.inertTries > 0 ? INERT_PAGE : "";
    const said = ready ? inert !== "" ? inert : held.lostMidLoad ? PARTIAL_PAGE : "" : statusLine(status, held.origin);
    banner.hidden = said === "";
    banner.textContent = said;
    banner.className = said === "" ? "" : "bad";
  }
  async function pairingProblem(pairing) {
    const wrong = await idMismatch(pairing.url, decodeKey(pairing.deviceKey));
    if (wrong === null) return null;
    return "The device id in this line (" + (wrong.named ?? "none") + ") does not belong to its deviceKey. The id for this key is " + wrong.belongs + ": change it in the url, which would then be " + wrong.corrected + ", and paste the line again.";
  }
  async function start(pairing) {
    const problem = await pairingProblem(pairing);
    if (problem !== null) {
      showForm(problem);
      return;
    }
    const offered = usableLease(pairing.lease, deviceIdInUrl(pairing.url) ?? "", Date.now());
    const protocols = admissionProtocols(await admissionToken(decodeKey(pairing.deviceKey)), offered);
    dial({
      url: peerUrl(pairing.url),
      origin: relayOrigin(pairing.url),
      protocols,
      pinnedDeviceId: deviceIdInUrl(pairing.url) ?? "",
      pinnedDeviceKey: decodeKey(pairing.deviceKey)
    });
  }
  function startWithCredential(credential) {
    dial({
      url: relaySocketUrl(location.origin, credential.deviceId),
      origin: location.origin,
      protocols: clientLeaseProtocols(credential.lease),
      pinnedDeviceId: credential.deviceId,
      pinnedDeviceKey: null
    });
  }
  function relaySocketUrl(origin, deviceId) {
    const socket = origin.startsWith("https:") ? "wss:" + origin.slice("https:".length) : "ws:" + origin.slice("http:".length);
    return socket + "/d/" + deviceId + "/panel";
  }
  function dial(door) {
    const protocols = door.protocols;
    const origin = door.origin;
    const jar = cookieJar();
    const held = {
      client: null,
      tunnel: null,
      origin,
      jar,
      showing: null,
      navigating: null,
      writes: 0,
      relabels: 0,
      worker: false,
      unavailable: null,
      lostMidLoad: false,
      lostScript: false,
      pageAsks: 0,
      quietAt: 0,
      quietTicks: 0,
      inertTries: 0,
      inertGaveUp: false
    };
    const tunnel = new PeerHttp({
      open: (claim) => held.client?.openStream(claim) ?? null,
      onLost: (why, count) => {
        say(why + " (" + count + " request" + (count === 1 ? "" : "s") + " lost)", true);
      }
    });
    held.tunnel = tunnel;
    const realSocket = WebSocket;
    const client = new PeerClient({
      url: door.url,
      transport: webSocketTransport(realSocket),
      protocols,
      session: peerSessions({
        aead: browserAead(),
        deriveKey: browserKeyFromTranscript,
        // ONE PIN OR THE OTHER, never both: the key a paired phone holds, or the ID a credential names.
        ...door.pinnedDeviceKey === null ? {
          pinnedDeviceId: door.pinnedDeviceId,
          deviceIdOf: browserDeviceIdOfKey
        } : {
          pinnedDeviceKey: door.pinnedDeviceKey
        }
      }),
      handler: tunnel,
      onLinkLost: (why) => tunnel.lost(why),
      log: () => {
      }
    });
    held.client = client;
    installFetchShim(held);
    installSocketShim(held, realSocket);
    let beat;
    let stopped = false;
    const step = () => {
      client.tick();
      const want = entryPath();
      if (held.worker && client.ready) {
        if (held.showing === null && held.navigating === null) {
          loadPanel(held, want);
        } else if (held.showing !== null && held.showing !== want) {
          held.relabels++;
          if (document.body.dataset !== void 0) {
            document.body.dataset.relayRelabels = String(held.relabels);
          }
          held.showing = want;
        }
      }
      if (held.showing !== null && client.ready) {
        if (held.pageAsks !== held.quietAt) {
          held.quietAt = held.pageAsks;
          held.quietTicks = 0;
          held.inertTries = 0;
          held.inertGaveUp = false;
        } else {
          held.quietTicks++;
          if (held.lostScript && held.quietTicks >= QUIET_TICKS) {
            held.quietTicks = 0;
            if (held.inertTries < INERT_TRIES) {
              held.inertTries++;
              held.showing = null;
            } else {
              held.inertGaveUp = true;
            }
          }
        }
      }
      draw(held);
      if (!stopped) beat = setTimeout(step, TICK_MS);
    };
    beat = setTimeout(step, TICK_MS);
    globals()["loomRelayStop"] = () => {
      stopped = true;
      clearTimeout(beat);
      client.stop();
    };
    client.connect();
    void controlledByWorker(held).catch((err) => {
      held.unavailable = describe3(err);
      client.stop();
      draw(held);
    });
    draw(held);
  }
  function entryPath() {
    const here = location.pathname + location.search;
    return here === "/" || here === "/index.html" || here === "" ? HOME : here;
  }
  function describe3(err) {
    return err instanceof Error ? err.message : String(err);
  }
  function showForm(message, bad = true) {
    const page = look();
    say(message, bad);
    if (page.form !== null) page.form.hidden = false;
    if (page.keyField !== null) page.keyField.focus();
  }
  function wireForm() {
    const page = look();
    if (page.form === null) return;
    page.form.addEventListener("submit", (event) => {
      event.preventDefault();
      const text = page.keyField?.value ?? "";
      const refuse2 = (message) => {
        if (page.note !== null) {
          page.note.textContent = message;
          page.note.className = "bad";
        }
      };
      let pairing;
      try {
        pairing = parsePairing(text);
      } catch (err) {
        refuse2(err instanceof PairingError ? err.message : describe3(err));
        return;
      }
      void (async () => {
        const problem = await pairingProblem(pairing);
        if (problem !== null) {
          refuse2(problem);
          return;
        }
        const store = indexedDB;
        if (store === void 0) {
          refuse2("This browser will not store anything, so the key cannot be kept.");
          return;
        }
        try {
          await savePairing(store, pairing);
        } catch (err) {
          refuse2("This browser would not store it: " + describe3(err));
          return;
        }
        if (page.form !== null) page.form.hidden = true;
        if (page.note !== null) page.note.textContent = "";
        await start(pairing);
      })();
    });
  }
  function phoneStore() {
    const raw = globals()["localStorage"];
    if (raw === void 0 || raw === null) return null;
    if (typeof raw.getItem !== "function" || typeof raw.setItem !== "function") return null;
    return raw;
  }
  function pageFetch() {
    return (...args) => fetch(...args);
  }
  async function heldCredential() {
    const store = phoneStore();
    if (store === null) return null;
    let credential = readCredential(store);
    if (credential === null) return null;
    if (isExpired(credential, Date.now())) {
      clearCredential(store);
      return null;
    }
    if (needsRenewal(credential, Date.now())) {
      const renewed = await renewCredential({
        credential,
        fetch: pageFetch()
      });
      if (renewed.ok) {
        credential = renewed.credential;
        if (!writeCredential(store, credential)) say(WILL_NOT_STORE, true);
      } else if (renewed.failure.revoked) {
        clearCredential(store);
        return null;
      } else {
        say(renewed.failure.why, true);
      }
    }
    return credential;
  }
  var WILL_NOT_STORE = "This browser will not keep the phone's credential: it lasts only while this page stays open.";
  async function boot() {
    wireForm();
    if (workerContainer() === void 0) limit(NO_WORKER);
    const ticket = ticketFromSearch(location.search);
    if (ticket !== null) {
      const claimed = await claimTicket({
        ticket,
        deviceId: deviceIdInPath(location.pathname),
        fetch: pageFetch()
      });
      if (!claimed.ok) {
        showForm(claimed.failure.why);
        return;
      }
      const store = phoneStore();
      if (store === null || !writeCredential(store, claimed.credential)) say(WILL_NOT_STORE, true);
      history.replaceState(null, "", location.pathname);
      startWithCredential(claimed.credential);
      return;
    }
    const credential = await heldCredential();
    if (credential !== null) {
      history.replaceState(null, "", location.pathname);
      startWithCredential(credential);
      return;
    }
    let pairing;
    try {
      pairing = await readPairing(indexedDB);
    } catch {
      pairing = null;
    }
    if (pairing === null) {
      showForm("This browser has no tunnel key for any loomd yet.", false);
      return;
    }
    await start(pairing);
  }
  void boot();
})();
/*! noble-ciphers - MIT License (c) 2023 Paul Miller (paulmillr.com) */
/*! noble-hashes - MIT License (c) 2022 Paul Miller (paulmillr.com) */
