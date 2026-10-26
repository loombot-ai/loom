/**
 * WEB PUSH, THE TWO PIECES A SERVER HAS TO GET RIGHT: the VAPID JWT (RFC 8292) and the aes128gcm body
 * (RFC 8291), over WebCrypto. Nothing here knows about loomd, the DOM or a fetch, so the same bytes can
 * be checked in a test and sent from the machine that ran the turn.
 *
 * PORTED FROM THE NOTIFICATION SPIKE (card 8733), where it was proven against a locked iPhone and,
 * more to the point, against the reference implementation: the spike's own decryptor shared the
 * encryptor's one fault (a missing NUL in the CEK and nonce info strings, RFC 8291 section 3.4) and a
 * self-roundtrip stayed green while the phone dropped everything. The byte-equivalence test that caught
 * it came with the file - `tests/loomd_push_test.ts` is that test, against `http_ece`, both sides
 * pinned to the same randomness. Change the crypto here and that test is the one that judges it.
 *
 * THE ENCRYPTION IS NOT OPTIONAL, and this is the one trap that makes a push spike answer "no" for a
 * reason that has nothing to do with the phone. A push service never looks at the body: it stores the bytes
 * and hands them to the browser, which decrypts them with keys only its subscription knows. So a plain
 * JSON body posted to the endpoint is accepted with a 201 and then silently dropped by the browser - no
 * error on either side, nothing in any log. The body built below is what a subscription can actually open.
 */

/** The bytes of a base64url string, no padding, as browsers mint subscription keys. */
export function b64urlToBytes(text: string): Bytes {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/");
  const withPad = padded + "=".repeat((4 - (padded.length % 4)) % 4);
  const raw = atob(withPad);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** The base64url spelling of those bytes: no padding, and no + or / anywhere. */
export function bytesToB64url(bytes: Uint8Array): string {
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const encoder = new TextEncoder();

/**
 * THE BYTES THIS MODULE MOVES, spelled as a view over a REAL ArrayBuffer rather than the default
 * `ArrayBufferLike`: WebCrypto's `BufferSource` will not accept a view that might be over a
 * SharedArrayBuffer, and one alias is cheaper than a cast at every call site.
 */
type Bytes = Uint8Array<ArrayBuffer>;

/** Join byte arrays, which is most of what these two specs amount to. */
function join(...parts: Uint8Array[]): Bytes {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** HKDF-SHA256 as both specs use it: a salt, an input key, an info string, and a length in bytes. */
async function hkdf(
  salt: Bytes,
  ikm: Bytes,
  info: Bytes,
  length: number,
): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

/** A subscription's two public halves, out of the JSON a browser hands a page. */
export interface SubscriptionKeys {
  /** base64url, uncompressed P-256 point, 65 bytes: the `p256dh` of the subscription. */
  readonly p256dh: string;
  /** base64url, 16 bytes: the `auth` secret of the subscription. */
  readonly auth: string;
}

/** What the phone's service worker is asked to show. NOTHING ELSE TRAVELS: no transcript text, ever -
 * the push service is a third party, and the body's shape is pinned by a test (`loomd_notify_test.ts`).
 *
 * `subtitle` is the MACHINE name and `tag` the session name (the thread/collapse id) - the format
 * Xiaohu decided on the card. A service worker that reads only `title` and `body` still shows a
 * correct notification; these two are the parts it SHOULD pass through. */
export interface PushPayload {
  readonly title: string;
  readonly body: string;
  readonly subtitle?: string;
  readonly tag?: string;
}

/**
 * THE TWO PIECES OF RANDOMNESS `encrypt` MINTS, offered to the caller so a TEST can pin them: the salt
 * the header names, and the sender's ephemeral key as a private `P-256` JWK (`kty`, `crv`, `x`,
 * `y`, `d`). The reference implementation pins the same two in its own rig to reproduce known
 * vectors, and the byte-equivalence test beside this file pins them for the same reason. Production
 * passes nothing here.
 */
export interface EncryptFixtures {
  /** The 16-byte salt the header names. Random when absent. */
  readonly salt?: Bytes;
  /** The sender's ephemeral private key. A generated key pair when absent. */
  readonly senderPrivate?: JsonWebKey;
}

/**
 * RFC 8291: one record, encrypted so that ONLY the holder of the subscription's private key can open it.
 *
 * The shape of the body IS the message: a header carrying the salt, the record size and the sender's
 * ephemeral public key, then one AES-128-GCM record whose last plaintext byte is 0x02 (the padding
 * delimiter, the `aes128gcm` spelling of "the message ends here"). Get any of the three wrong and the
 * browser drops the message without a word, which is why the test beside this file decrypts it back -
 * and, because a decryptor written by the same hand as the encryptor can share the encryptor's fault,
 * compares the bytes against the reference implementation's with the same pinned randomness.
 */
export async function encrypt(
  payload: PushPayload | null,
  keys: SubscriptionKeys,
  fixtures: EncryptFixtures = {},
): Promise<Bytes> {
  const uaPublic = b64urlToBytes(keys.p256dh);
  const authSecret = b64urlToBytes(keys.auth);
  let asPrivate: CryptoKey;
  let asPublic: Bytes;
  if (fixtures.senderPrivate === undefined) {
    const as = await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    ) as CryptoKeyPair;
    asPrivate = as.privateKey;
    asPublic = new Uint8Array(
      await crypto.subtle.exportKey("raw", as.publicKey),
    );
  } else {
    // THE TEST PATH, and the only reason a caller passes `fixtures`: a PINNED sender key, so the bytes
    // minted here can be compared byte for byte against the reference implementation's. The JWK carries
    // x and y beside d, so the public half the header names is exported from WebCrypto exactly as a
    // generated key's would be.
    asPrivate = await crypto.subtle.importKey(
      "jwk",
      fixtures.senderPrivate,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    );
    const publicJwk: JsonWebKey = {
      kty: fixtures.senderPrivate.kty,
      crv: fixtures.senderPrivate.crv,
      x: fixtures.senderPrivate.x,
      y: fixtures.senderPrivate.y,
    };
    asPublic = new Uint8Array(
      await crypto.subtle.exportKey(
        "raw",
        await crypto.subtle.importKey(
          "jwk",
          publicJwk,
          { name: "ECDH", namedCurve: "P-256" },
          true,
          [],
        ),
      ),
    );
  }
  const uaKey = await crypto.subtle.importKey(
    "raw",
    uaPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: uaKey },
      asPrivate,
      256,
    ),
  );
  const salt = fixtures.salt ?? crypto.getRandomValues(new Uint8Array(16));
  // THE TWO HKDFs ARE CHAINED, and this is the part a re-implementation gets wrong: the FIRST is salted
  // with the AUTH SECRET and names both public keys in its info, and its output is the input key of the
  // second, which is salted with the random salt written into the header.
  const ikm = await hkdf(
    authSecret,
    shared,
    join(
      encoder.encode("WebPush: info"),
      new Uint8Array([0]),
      uaPublic,
      asPublic,
    ),
    32,
  );
  // BOTH INFO STRINGS END WITH A 0x00 OCTET - RFC 8291 section 3.4 spells them
  // `cek_info = "Content-Encoding: aes128gcm" || 0x00` - and that NUL is the fault the phone found: the
  // first draft of this file left it off, the decryptor written by the same hand left it off too, so the
  // round trip passed while every browser derived a different key and dropped the message in silence.
  const cek = await hkdf(
    salt,
    ikm,
    join(encoder.encode("Content-Encoding: aes128gcm"), new Uint8Array([0])),
    16,
  );
  const nonce = await hkdf(
    salt,
    ikm,
    join(encoder.encode("Content-Encoding: nonce"), new Uint8Array([0])),
    12,
  );
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, [
    "encrypt",
  ]);
  const plaintext = payload === null
    ? new Uint8Array([2])
    : join(encoder.encode(JSON.stringify(payload)), new Uint8Array([2]));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, tagLength: 128 },
      aes,
      plaintext,
    ),
  );
  // 4096 IS THE SPEC'S SMALLEST LEGAL RECORD SIZE, and nothing here approaches it: a record size smaller
  // than the plaintext is a body the browser refuses.
  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, 4096, false);
  return join(
    salt,
    recordSize,
    new Uint8Array([asPublic.length]),
    asPublic,
    sealed,
  );
}

/** The VAPID key pair the edge signs with, as the private JWK a `wrangler secret` holds. */
export interface VapidKeys {
  /** The private key as a `P-256` JSON Web Key: `kty`, `crv`, `x`, `y` and `d`. */
  readonly jwk: JsonWebKey;
  /** `mailto:` or `https:` address the push service can complain to. */
  readonly subject: string;
}

/** The raw public key a page needs, derived from the key that signs: 0x04, x, y - 65 bytes. */
export function vapidPublicKey(jwk: JsonWebKey): string {
  if (jwk.x === undefined || jwk.y === undefined) {
    throw new Error("vapid jwk has no x/y: the public half is not in the secret");
  }
  return bytesToB64url(
    join(new Uint8Array([4]), b64urlToBytes(jwk.x), b64urlToBytes(jwk.y)),
  );
}

/**
 * RFC 8292: the JWT that says WHO is pushing, and the `Authorization` header that carries it.
 *
 * `aud` is the push service's ORIGIN and never the full endpoint URL: Apple, Mozilla and Google each check
 * it, and a mismatch is a 403 rather than a dropped message, so this one is at least visible.
 */
export async function vapidAuthorization(
  endpoint: string,
  keys: VapidKeys,
  now: number = Date.now(),
): Promise<string> {
  const header = bytesToB64url(
    encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })),
  );
  const claims = bytesToB64url(
    encoder.encode(JSON.stringify({
      // TWELVE HOURS: the spec allows up to 24, and the shorter one a clock skew cannot ruin.
      aud: new URL(endpoint).origin,
      exp: Math.floor(now / 1000) + 12 * 60 * 60,
      sub: keys.subject,
    })),
  );
  const signing = await crypto.subtle.importKey(
    "jwk",
    keys.jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      signing,
      encoder.encode(header + "." + claims),
    ),
  );
  // THE k PARAMETER IS THE PUBLIC KEY IN THE SAME base64url, and the scheme's name is lowercase `vapid`:
  // some services are lenient about the case, none are lenient about the comma and the space.
  return "vapid t=" + header + "." + claims + "." + bytesToB64url(signature) +
    ", k=" + vapidPublicKey(keys.jwk);
}
