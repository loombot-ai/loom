/**
 * THE GUARD OVER ONE RESPONSE, AND THE FORMS IT LOOKS FOR — the whole of "this credential did not leak".
 *
 * ONE CODE, IN EVERY FORM A RESPONSE COULD CARRY AND A READER COULD USE: the six digits as typed; the same
 * bytes as a base64url payload (what a QR would have carried, and what an inline `data:` URL or a JSON field
 * holds); their hex; and the `code=<digits>` shape the old QR flow scanned (`routes.ts:829`). URL-encoding is
 * deliberately NOT a fifth: the digits are unreserved, so `encodeURIComponent(code)` IS `code`. A
 * six-character code also encodes to exactly eight base64 characters, so the url-safe and the padded
 * spellings are one string — and the last form can never fire alone, because a URL that carries the code
 * carries the DIGITS; it is listed so the requirement is readable, not relied on.
 *
 * A MODULE OF ITS OWN (2026-10-09) because THREE test files assert it (`loombot_pair_code_test.ts`,
 * `loombot_pairing_test.ts`, `pairing_enroll_test.ts`): importing one `_test.ts` from another would REGISTER
 * that file's tests in the importing run — the same tests executed twice, from a file that says nothing
 * about them — and a copy per file is the drift this repo spends its comments preventing.
 *
 * IT REJECTS THIS CODE AND NOTHING ELSE. It used to reject three SHAPES instead — any six-digit run, any
 * `<svg`, and `class="pair"` — and the price of that is on the record: the `<svg` proxy failed 2026-10-09
 * over an svg NAMED inside a comment in a stylesheet every page inlines, and that comment had been written
 * around it (`theme.ts`, the icon-button note). WHAT IS GIVEN UP, stated rather than implied: six digits that
 * are NOT this code are not a failure any more. That is safe — only the LIVE code enrolls anybody, and
 * `mint()` replaces it (`pair_code.ts:8`) — and it is the point of the narrowing: a page that may not grow an
 * innocent six-digit run is a page that cannot quote a build number, a colour or a timestamp.
 *
 * THE BYTES, NOT WHAT A BROWSER DRAWS. There is no comment-stripping here, and none is wanted: a credential
 * is read by whatever holds the BYTES — curl, a proxy, a log — not by a renderer, so a code inside a comment
 * is a code in a response. Stripping existed only to excuse the two markup shapes above.
 */
import { b64urlEncode } from "../loombot/b64.ts";

/** THE FOUR FORMS, computed from one code: the one place they are built rather than written out. */
export function codeForms(code: string): string[] {
  const bytes = new TextEncoder().encode(code);
  return [
    code,
    b64urlEncode(bytes),
    [...bytes].map((b) => b.toString(16).padStart(2, "0")).join(""),
    "code=" + code,
  ];
}

/** No form of THIS code is anywhere in these bytes — the assertion, and the whole of it. */
export function noCodeIn(body: string, code: string): boolean {
  return codeForms(code).every((form) => !body.includes(form));
}
