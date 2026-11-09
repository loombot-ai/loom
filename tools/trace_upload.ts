// THE UPLOAD TRIGGER, RUN BY HAND: the same `captureSegment` a compaction calls, over every segment of a
// path, into a store you can look at afterwards.
//
//   deno task traces:upload <run|session|sessions-root> --fake <dir>
//   deno task traces:upload <run> --account                         # the ACCOUNT's own store, this machine's
//   deno task traces:upload <path> --fake <dir> --consent on|off    # set the workdir's record first
//   deno task traces:upload <path> --fake <dir> --list              # PROBE the store (--prefix to narrow)
//   deno task traces:upload <path> --fake <dir> --delete <key>      # remove an object, then probe again
//
// `--account` IS THE RECOVERY: a run whose agents' segments never reached the account (measured 2026-11-08,
// `t20261109-004755-88af`: a sub-agent's upload asked its own `dir` for consent, and a lane checkout has no
// `.loom` at all) is re-uploaded from its own files by the same seam a run uses, under the same keys, with
// nothing migrated and no record written: one command, and the objects land on the objects they were meant to
// be. It needs what every upload needs — a consent record here and a credential in `.loom/account.json`.
//
// WHY IT EXISTS. Two runs of this command are the evidence that CONSENT, and nothing else, decides whether
// anything is sent: with the workdir's consent OFF it stores nothing and completes under
// `deno run -A --deny-net`, where any socket in the process is a hard failure rather than a warning; with it
// ON, the same command against the same fake fills the store. Nothing here decides anything - the consent
// comes from the workdir's own record, the segments come from `loom/segments.ts` (`segmentRefsOf`), and the
// decision comes from `decideSegment` through `captureSegment`. This tool wires the three together and
// prints what happened, which is the same division of labour `tools/trace_segments.ts` has.
//
// `--consent` IS A STAND-IN FOR A DOOR THAT DOES NOT EXIST YET - the switch in an account UI, where a person
// consents without an account - and it writes the SAME record in the SAME place
// (`<workdir>/.loom/consent.json`) through the same function, so it cannot make a consent the product could
// not read.
import { parseArgs } from "@std/cli/parse-args";
import { join } from "@std/path";
import {
  type CaptureOutcome,
  captureSegment,
  consentOf,
  type Sink,
  workdirOf,
} from "../loom/trace_upload.ts";
import { credentialPathOf, traceSinkFor } from "../loom/trace_sink.ts";
import { consentPathOf, setConsent } from "../loom/providers/config.ts";
import { segmentRefsOf } from "../loom/segments.ts";
import { FakeStore } from "./fake_store.ts";

function mb(bytes: number): string {
  return bytes < 1000 ? bytes + " B" : (bytes / 1000).toFixed(1) + " KB";
}

/** The workdir's own record, in one line — the same sentence `traces:segments` prints for a scope. */
function stateLine(scope: string): string {
  const consent = consentOf(scope);
  if (consent.upload === true) return "ON   since " + consent.at;
  return consent.at
    ? "OFF  (the consent on record was given " + consent.at + ")"
    : "OFF  (no record in " + consentPathOf(scope) + ")";
}

const args = parseArgs(Deno.args, {
  boolean: ["list", "account"],
  string: ["fake", "consent", "delete", "prefix"],
});

const path = args._[0];
// EXACTLY ONE STORE, named: a fake directory or the account's own. "Whichever is configured" is the kind of
// default that sends a person's traces somewhere they did not mean, so a missing one is a usage error.
if (
  typeof path !== "string" || !path || (args.fake === undefined) === (args.account !== true)
) {
  console.error(
    "usage: deno task traces:upload <run-or-session-or-sessions-root> --fake <dir>\n" +
      "       deno task traces:upload <run-or-session-or-sessions-root> --account\n" +
      "         [--consent on|off] [--list [--prefix p]] [--delete <key>]",
  );
  Deno.exit(2);
}

// THE SCOPE THE CONSENT LIVES IN is derived from the path and never guessed: `<workdir>/.loom/` is what
// identifies a workdir here, and a path that is not under one has no record - which is OFF, not a default.
const scope = workdirOf(path);
if (!scope) {
  console.error(
    path + " is not under a workdir's .loom/ folder, so no consent record governs it.\n" +
      "Point this at a run, a session, or a sessions root inside a workdir.",
  );
  Deno.exit(2);
}

if (args.consent !== undefined) {
  if (args.consent !== "on" && args.consent !== "off") {
    console.error("--consent takes on or off, not " + JSON.stringify(String(args.consent)));
    Deno.exit(2);
  }
  const record = setConsent(consentPathOf(scope), args.consent === "on");
  console.log(
    record
      ? "consent " + args.consent + ": wrote " + consentPathOf(scope) + " (" +
        (record.upload ? "ON since " : "OFF, given ") + record.at + ")"
      : "consent off: " + consentPathOf(scope) +
        " does not exist — uploads were never on here, so there is nothing to revoke",
  );
}

// ONE SINK, TWO STORES, and the same four verbs either way (`../loom/trace_upload.ts` `Sink`): the fake writes
// files in a directory, the account sink speaks this machine's own credential to the service it was paired with.
// `where` is only what a reader needs to know which of them answered a listing.
const sink: Sink = args.fake !== undefined ? new FakeStore(args.fake) : accountSink(scope);
const where = args.fake !== undefined ? args.fake : "the account store";

/** The account's sink for this scope — or the sentence saying which of the two things is missing. */
function accountSink(at: string): Sink {
  const made = traceSinkFor(at);
  if (made !== undefined) return made;
  console.error(
    "nothing was sent: " + at + " has no consent record (uploads are " + stateLine(at) +
      ") or holds no usable device session in " + credentialPathOf(at) +
      ". Sign this machine in, and turn uploads on, before re-uploading.",
  );
  Deno.exit(2);
}

if (args.list) {
  const keys = await sink.list(args.prefix ?? "");
  console.log("STORE  " + where + "  " + keys.length + " object(s)");
  for (const key of keys) console.log("  " + key);
  Deno.exit(0);
}

if (args.delete !== undefined) {
  await sink.delete(args.delete);
  const keys = await sink.list("");
  // THE PROBE IS THE POINT: the object is listed as ABSENT from the store, not reported as deleted by the
  // thing that deleted it.
  console.log("STORE  " + where + "  " + keys.length + " object(s)");
  for (const key of keys) console.log("  " + key);
  Deno.exit(keys.includes(args.delete) ? 1 : 0);
}

const refs = await segmentRefsOf(path);
const tally = new Map<CaptureOutcome, number>();
let stored = 0;
let bytes = 0;
for (const ref of refs) {
  const r = await captureSegment({
    workdir: scope,
    file: join(ref.run, ref.rel),
    run: ref.run,
    sink,
  });
  tally.set(r.outcome, (tally.get(r.outcome) ?? 0) + 1);
  if (r.stored) {
    stored++;
    bytes += r.bytes ?? 0;
  }
}

console.log("CONSENT   " + stateLine(scope) + "   " + consentPathOf(scope));
console.log("TRACES    " + path);
console.log("SEGMENTS  " + refs.length);
for (const [outcome, n] of [...tally].sort()) {
  console.log(
    "  " + outcome.padEnd(14) + n + (outcome === "stored" ? "   (" + mb(bytes) + ")" : ""),
  );
}
const keys = await sink.list("");
console.log("STORE     " + where + "  " + keys.length + " object(s)");

// A caller that asked for the store and got nothing needs a non-zero exit to notice: consent OFF is a
// legitimate answer and exits 0, but a run that stored NOTHING while uploads were ON is a failure.
const consent = consentOf(scope);
if (consent.upload === true && stored === 0) Deno.exit(1);
