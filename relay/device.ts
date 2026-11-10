// THE DEVICE'S SESSION, ONE PER CONNECTION, AND THE HELLO THAT OPENS IT.
//
// `Session` needs three things from its caller and this is where they come from: a nonce the DEVICE made,
// this machine's device key, and an ephemeral. The nonce is the load-bearing one - `loom-hq/docs/remote-access.md`
// 7.10 says in as many words that it must be given at the inner layer by loombot and NOT sent by the relay,
// because a relay that chose it could replay it somewhere else. So it is made from the injected `random`
// and there is no parameter, anywhere, by which a value off the wire could become one.
//
// ONE NONCE WINDOW PER MACHINE, SHARED BY EVERY CONNECTION. The window is what makes a replayed hello a
// refusal rather than a second session under one nonce space, so it must outlive the connection it was
// used on: a fresh window per dial would remember nothing and catch exactly nothing.
import {
  type Aead,
  type DeviceHello,
  HANDSHAKE_NONCE_BYTES,
  NonceWindow,
  Session,
} from "./protocol.ts";
import type { Seal } from "./stream.ts";

/** A session for one connection, and the hello that must be its first message. */
export interface DeviceSession extends Seal {
  readonly hello: Uint8Array;
}

export interface DeviceSessionOptions {
  aead: Aead;
  deriveKey: (transcript: Uint8Array) => Uint8Array;
  /** This machine's device key: the value a paired phone pins. Public by construction. */
  deviceKey: Uint8Array;
  /**
   * THE PORT THIS SERVER SERVES ON, carried in every hello (2026-11-10, card t20261110-214539-c416). The id a
   * peer pins is a function of `(key, port)`, so the port is what lets a phone verify the key it is greeted
   * with without knowing this machine's port in advance. It is the same number this server's URL names.
   */
  port: number;
  /** Bytes for the handshake nonce and the ephemeral, injected so a test is not a coin toss. */
  random?: (n: number) => Uint8Array;
  /** Shared by every connection of one machine; a fresh one per dial remembers nothing. */
  window?: NonceWindow;
}

function systemRandom(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

/**
 * A FACTORY, because a session is per connection: the nonce is fresh, the key is fresh, the counters start
 * at zero - and the window is the one thing that is NOT.
 */
export function deviceSessions(opts: DeviceSessionOptions): () => DeviceSession {
  const random = opts.random ?? systemRandom;
  const window = opts.window ?? new NonceWindow();
  return () => {
    const parts: DeviceHello = {
      nonce: random(HANDSHAKE_NONCE_BYTES),
      deviceKey: opts.deviceKey.slice(),
      port: opts.port,
      ephemeral: random(32),
    };
    const session = new Session({
      role: "device",
      aead: opts.aead,
      deriveKey: opts.deriveKey,
      window,
    });
    return {
      hello: session.hello(parts),
      seal: (frame, plaintext) => session.seal(frame, plaintext),
      open: (frame, sealed) => session.open(frame, sealed),
    };
  };
}
