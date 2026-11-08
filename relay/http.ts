// WHAT THE BYTES INSIDE A STREAM MEAN, on loombot's side of the relay: one stream is one HTTP exchange.
//
// A frame is opaque to the relay, and `protocol.ts` deliberately says nothing about the bytes a stream
// carries - that is this file. The peer (a page on the phone) opens a stream and the FIRST data frame on it
// is the HEAD of a request; the body follows as ordinary data frames until the peer closes its half. The
// device answers in the same shape: a response head, then the body, then its own close.
//
// WHY THE HEAD IS JSON AND THE FRAME HEADER IS NOT. The binary mandate in `protocol.ts` is about a header a
// refusal has to read out of bytes it cannot parse, and about a frame that names its stream after being cut
// in half. This is neither: both ends run this file, the head is a payload the relay cannot read either way,
// and its length is a whole frame's. So it can be text, and text is what a debug line can show.
//
// WHY THE BODY IS NOT IN THE HEAD FRAME. A screenshot and a streamed answer are both bodies, and neither
// end should have to hold one whole to know how long it is: the frames are the chunks, and the half-close
// is where a body ends. That is the shape `protocol.ts` already gives a stream, used rather than duplicated.
import { MAX_PAYLOAD_BYTES } from "./protocol.ts";

/** The head's own version byte, separate from the frame's: they version different agreements. */
export const HEAD_VERSION = 1;

/** A target is an origin-form path: it starts with a slash and is never an absolute URL. */
export const MAX_TARGET_CHARS = 4096;

/** One header line's value, which is text and must be incapable of forging a line. */
export const MAX_HEADER_VALUE_CHARS = 8192;

/** A token per RFC 9110, lowercased on the way out. The backtick is written as an escape so this file's
/** own source cannot be broken by the character it is describing. */
const HEADER_NAME = /^[a-z0-9!#$%&'*+.^_\x60|~-]+$/;
const METHOD = /^[A-Za-z][A-Za-z0-9-]{0,31}$/;

/** Every refusal this codec makes. A caller branches on the message only in a log; the shape is not trusted. */
export class HeadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HeadError";
  }
}

/** The request half of one exchange: what a phone asked this loombot for. */
export interface RequestHead {
  readonly method: string;
  readonly target: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** The answer half: what loombot's own door returned. */
export interface ResponseHead {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
}

function refuse(what: string): HeadError {
  return new HeadError(what);
}

/**
 * WHETHER A STRING HOLDS A CHARACTER THAT WOULD FORGE A LINE OR BREAK A HEADER.
 *
 * A codepoint walk and not a regex: a \u0000-\u001f class trips `no-control-regex`, and silencing a lint
 * rule in order to say "no control characters" reads worse than the loop (the same note `auth.ts` makes).
 * `withSpace` is for a target, where a space is as structural as a newline.
 */
function hasControl(value: string, withSpace = false): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || (withSpace && code === 0x20)) return true;
  }
  return false;
}

function checkHeaders(raw: unknown): Record<string, string> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw refuse("headers must be an object of name -> value");
  }
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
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

function checkTarget(target: unknown): string {
  if (typeof target !== "string" || target.length === 0 || target.length > MAX_TARGET_CHARS) {
    throw refuse("a target is a path of 1.." + MAX_TARGET_CHARS + " characters");
  }
  if (target[0] !== "/") throw refuse("a target is origin-form and starts with a slash: " + target);
  if (hasControl(target, true)) throw refuse("a target holds a control or space character");
  return target;
}

function checkMethod(method: unknown): string {
  if (typeof method !== "string" || !METHOD.test(method)) {
    throw refuse("not an HTTP method: " + JSON.stringify(method));
  }
  return method.toUpperCase();
}

function checkStatus(status: unknown): number {
  if (!Number.isInteger(status) || (status as number) < 100 || (status as number) > 599) {
    throw refuse("a status is an integer in 100..599, not " + JSON.stringify(status));
  }
  return status as number;
}

function encode(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

function decode(bytes: Uint8Array, want: "request" | "response"): Record<string, unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch (e) {
    throw refuse(want + " head is not JSON: " + (e instanceof Error ? e.message : String(e)));
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw refuse(want + " head is not a JSON object");
  }
  const o = raw as Record<string, unknown>;
  if (o.v !== HEAD_VERSION) {
    throw refuse(
      want + " head version " + JSON.stringify(o.v) + ", and this end speaks " + HEAD_VERSION,
    );
  }
  if (o.kind !== want) {
    throw refuse("expected a " + want + " head and got " + JSON.stringify(o.kind));
  }
  return o;
}

/** A request head as the first data frame of a peer-opened stream. */
export function encodeRequestHead(head: RequestHead): Uint8Array {
  const bytes = encode({
    v: HEAD_VERSION,
    kind: "request",
    method: checkMethod(head.method),
    target: checkTarget(head.target),
    headers: checkHeaders(head.headers),
  });
  if (bytes.length > MAX_PAYLOAD_BYTES) throw refuse("a request head must fit one frame");
  return bytes;
}

export function decodeRequestHead(bytes: Uint8Array): RequestHead {
  const o = decode(bytes, "request");
  return {
    method: checkMethod(o.method),
    target: checkTarget(o.target),
    headers: checkHeaders(o.headers),
  };
}

/** A response head as the first data frame of the device's half of a stream. */
export function encodeResponseHead(head: ResponseHead): Uint8Array {
  const bytes = encode({
    v: HEAD_VERSION,
    kind: "response",
    status: checkStatus(head.status),
    headers: checkHeaders(head.headers),
  });
  if (bytes.length > MAX_PAYLOAD_BYTES) throw refuse("a response head must fit one frame");
  return bytes;
}

export function decodeResponseHead(bytes: Uint8Array): ResponseHead {
  const o = decode(bytes, "response");
  return { status: checkStatus(o.status), headers: checkHeaders(o.headers) };
}

/**
 * WHETHER A HEAD ASKS FOR AN UPGRADE - the one predicate the door branches on, and the reason the door
 * has a raw path at all: an upgrade cannot ride `fetch`. `Connection` is a LIST by RFC 9110, so it is
 * split and trimmed; `Upgrade` names the protocol the peer wants to switch to, and this end does not have
 * to recognise the token - the stream below it is opaque bytes either way.
 */
export function isUpgrade(headers: Readonly<Record<string, string>>): boolean {
  const upgrade = (headers["upgrade"] ?? "").trim();
  if (upgrade === "") return false;
  const connection = (headers["connection"] ?? "").toLowerCase();
  return connection.split(",").some((token) => token.trim() === "upgrade");
}
