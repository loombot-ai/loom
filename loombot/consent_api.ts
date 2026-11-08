// THE TRACES CONSENT OF ONE WORKDIR: READ IT, AND TURN IT ON OR OFF (card t20261022-t20261023-042640-be0c).
//
// TWO ROUTES UNDER ONE PATH, `/apis/consent`, and the PATH rather than the verb is the choice worth arguing:
// the record this writes is ONE THING with ONE FIELD, so "on" and "off" are the same act with a different
// value and a `{upload: true|false}` body says so - unlike `/apis/devices`, where listing, revoking one and
// revoking all are three acts on a set and got three paths.
//
// IT LIVES IN THE `/apis` NEIGHBOURHOOD BECAUSE IT IS THE SAME KIND OF FACT as `/apis/provider`,
// `/apis/devices` and `/apis/instance`: a property of THIS MACHINE rather than of one session, read and
// written by whoever has a session on it. `routes.ts` mounts it behind the cookie guard with those three,
// which is the boundary that matters - flipping this switch is not something a caller without a session on
// this machine gets to do.
//
// THE WRITER IS NOT HERE, AND THAT IS THE POINT. `loom/providers/config.ts` `setConsent` already IS the
// writer: it stamps `at` when uploads are turned ON, KEEPS the old `at` through a revoke, writes the file
// 0600 with the mkdir the relay section's writer uses, and answers null when there was nothing to revoke.
// A second writer here would be a second answer to "what does a revoke do to the time", which is the one
// subtle fact this record carries.
//
// WHAT EACH STATE OF THE FILE MEANS, because the page may not blur them:
//   absent      OFF, and the page says OFF - `readConsentSection` answers null and `state` is "off" with no
//               time. ABSENT IS A POSTURE RATHER THAN A DEFAULT: `../loom/segments.ts` `mayUpload` reads it
//               as "send nothing", so the page must not render uncertainty where the truth is "nothing is
//               sent".
//   {upload:true, at}   ON, with the time the consent was given.
//   {upload:false, at}  OFF, with the time it WAS on - kept, not deleted, and still shown.
//   MALFORMED   "unreadable": the record is on disk and will not parse. Uploads are then OFF as well (the
//               one caller catches the reader's throw and sends nothing), so the answer says so and carries
//               the reader's own sentence - a person who hand-edited the file deserves to be told which
//               field, not shown an empty switch.
import {
  ConfigError,
  consentPathOf,
  readConsentSection,
  setConsent,
} from "../loom/providers/config.ts";
import type { ConsentView } from "../shared/settings_view.ts";

/**
 * THIS WORKDIR'S RECORD AS A DOCUMENT (and a page) CAN STATE IT.
 *
 * ONE projection, TWO callers: this route answers it, and so does `loombot/routes.ts` `page()` at render time
 * for the sheet's first picture (`shared/settings_view.ts` `CONSENT_STATE_SLOT`). Two projections would be
 * the way a document came to disagree with the page it draws, which is the bug the model's own slot exists
 * to avoid.
 *
 * A MALFORMED RECORD IS NOT A 500 AND NOT AN EMPTY ON/OFF: the reader's throw is caught here, turned into
 * the `unreadable` state, and the error travels as the sentence the reader wrote. Anything else thrown is
 * NOT ours to swallow, and is re-thrown.
 */
export function consentView(scope: string): ConsentView {
  const path = consentPathOf(scope);
  try {
    const record = readConsentSection(path);
    if (record === null) return { state: "off", at: null, workdir: scope };
    return { state: record.upload ? "on" : "off", at: record.at, workdir: scope };
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    return { state: "unreadable", at: null, workdir: scope, error: e.message };
  }
}

/**
 * THE ROUTE. `null` means "not mine", so a method this module does not handle falls through to the 404 in
 * `routes.ts` rather than being answered with something that looks like a refusal.
 *
 * THE BODY IS `{upload: true|false}` and NOTHING ELSE IS READ: the record takes two fields and one of them
 * (`at`) is the server's to write. A body that is not that object is a 400 with the shape in the reason,
 * because a client sending `{on: true}` deserves to be told which word it got wrong.
 */
export async function consentApi(req: Request, scope: string): Promise<Response | null> {
  if (req.method === "GET") return Response.json(consentView(scope));
  if (req.method !== "POST") return null;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return refused(400, "expected JSON {upload: true|false}");
  }
  const upload = (body as { upload?: unknown } | null)?.upload;
  if (typeof upload !== "boolean") {
    return refused(
      400,
      "upload must be true or false - this record holds one switch, and `at` is written by the machine",
    );
  }
  try {
    // THE ONE WRITER, CALLED AND NOT REIMPLEMENTED: it stamps `at` when turning ON, keeps it when turning
    // OFF, and writes nothing at all for a revoke of a workdir that never consented (which answers null).
    setConsent(consentPathOf(scope), upload);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    // **A REVOKE READS THE RECORD IT IS KEEPING THE TIME OF**, so a record it cannot read REFUSES the revoke
    // rather than overwriting the one fact worth keeping with a time this request invented. Turning it ON
    // never reads, which is why an unreadable record can still be repaired by switching uploads on.
    return Response.json(
      { ok: false, reason: e.message, ...consentView(scope) },
      { status: 409 },
    );
  }
  return Response.json({ ok: true, ...consentView(scope) });
}

/** One refusal shape for a write: the reason a person can act on, and the status a client can branch on. */
function refused(status: number, reason: string): Response {
  return Response.json({ ok: false, reason }, { status });
}
