// base64url, in one place, because two modules need it in opposite directions and a second copy of this
// is how the two ends of a protocol end up disagreeing about padding.
//
// URL-safe and UNPADDED: the value travels in a cookie, in a URL query and in JSON, and `+`, `/` and `=`
// are a quoting argument with every one of those.

export function b64urlEncode(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function b64urlDecode(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replaceAll("-", "+").replaceAll("_", "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
