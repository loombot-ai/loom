// THE ACCOUNT FOR ONE SESSION'S TRACES: which segments there are, where each one sits by byte offset in
// the file it came from, and which ones are not worth storing.
//
//   deno task traces:segments <path>              # a run, a session, or a whole sessions root
//   deno task traces:segments <path> --json       # the account itself, for a program to check
//   deno task traces:segments <path> --out a.json # write the account, to be re-proved later
//   deno task traces:segments --from a.json --verify   # re-read the RAW traces and re-check a saved one
//   deno task traces:segments <path> --at <rel>   # dump the bytes at one segment's offsets
//   deno task traces:segments <path> --no-consent # the product's default posture: nothing is stored
//   deno task traces:segments <path> --gzip       # also report the stored bytes gzipped
//   deno task traces:segments <path> --skipped    # count the trace-named files that are NOT segments
//   deno task traces:segments <path> --overlap    # READING, not a rule: bytes two segments share
//
// This tool decides NOTHING. Every rule it reports — which path is a segment, what a segment contains,
// whether it is stored — comes from `loom/segments.ts`, which is the one place the future uploader will
// call. A rule that lived here instead would be the second place the filter is written, and the first
// one to go stale. `tests/segments_test.ts` asserts this tool's own account equals the module's.
//
// WHAT IT IS FOR. `t20261018-222415-fb7e` requirement 2 is a delete that removes the stored OBJECT,
// verifiable against storage rather than a flag. That is only checkable if the thing being deleted was
// pinned to bytes first: hence `[start, end)` and its SHA-256 in the account, and `--verify`, which
// re-reads the raw trace at exactly those offsets. The account is a file, so it can be checked tomorrow.
import { parseArgs } from "@std/cli/parse-args";
import { join } from "@std/path";
import { readRunFile } from "../loom/run_gzip.ts";
import { consentOf, workdirOf } from "../loom/trace_upload.ts";
import { consentPathOf, readConsentSection } from "../loom/providers/config.ts";
import {
  type Account,
  accountOf,
  type Consent,
  gzipOf,
  type Ledger,
  mayUpload,
  overlaps,
  sha256,
  verifyAccount,
} from "../loom/segments.ts";

/** MB, one decimal, DECIMAL — the unit the card's readings and every vendor's price list are in.
 * (The tree is 600 MiB and 629 MB; quoting the first as "MB" would be 5% off against the card.) */
function mb(bytes: number): string {
  return (bytes / 1e6).toFixed(1) + " MB";
}

function pad(s: string, n: number): string {
  return s.length >= n ? s.slice(0, n) : s + " ".repeat(n - s.length);
}

const HEAD = [
  pad("AGENT", 40),
  pad("FILE", 20),
  pad("KIND", 8),
  pad("C", 3),
  pad("SIZE", 10),
  pad("RANGE", 18),
  pad("LINES", 6),
  pad("MSGS", 5),
  pad("CHARS", 7),
  "VERDICT",
].join(" ");

function row(l: Ledger): string {
  return [
    pad(l.agent, 40),
    pad(l.name, 20),
    pad(l.kind, 8),
    pad(l.kind === "archive" ? String(l.compaction) : "-", 3),
    pad(String(l.size), 10),
    pad(l.start + ".." + l.end, 18),
    pad(String(l.lines), 6),
    pad(String(l.messages), 5),
    pad(String(l.contentChars), 7),
    l.decision.store ? "store" : l.decision.reason,
  ].join(" ");
}

/**
 * THE WORKDIR'S RECORDED CONSENT, in one line — the state a person is entitled to see, because a consent
 * nobody can read is not one (`t20261018-222415-fb7e`). It is the WORKDIR's own record and not the
 * posture the account below was taken under: `--no-consent` and the default 'as if ON' are ways of
 * ACCOUNTING, and this is what would actually be sent.
 */
function consentLine(scope: string | null): string {
  if (!scope) {
    return "OFF  (this path is not under a workdir's .loom/ — nothing records a consent for it)";
  }
  const record = readConsentSection(consentPathOf(scope));
  if (!record) return "OFF  (no record: " + consentPathOf(scope) + ")";
  return (record.upload ? "ON   since " : "OFF  (the consent on record was given ") + record.at +
    (record.upload ? "  " : ")  ") + consentPathOf(scope);
}

function printAccount(a: Account, quiet: boolean): void {
  if (quiet) return; // --quiet is the ACCOUNT summary alone, with no per-run table
  for (const run of a.runs) {
    {
      console.log("\n" + (run.run === "." ? a.root : run.run));
      if (run.prompts.length) {
        console.log(
          "  prompt/  " +
            run.prompts.map((p) => p.name + " (" + p.bytes + "B)").join(", "),
        );
      }
      if (!run.segments.length) {
        console.log("  (no segments)");
        continue;
      }
      console.log("  " + HEAD);
      for (const l of run.segments) console.log("  " + row(l));
    }
  }
}

/** The byte-offset proof for one segment: read the raw trace at the recorded range and show it. */
async function dumpAt(a: Account, rel: string): Promise<boolean> {
  const hits = a.runs.flatMap((r) =>
    r.segments.filter((s) => s.rel === rel).map((s) => ({ run: r.run, s }))
  );
  if (!hits.length) {
    console.error("no segment with rel=" + rel + " in this account");
    return false;
  }
  if (hits.length > 1) {
    console.error("rel=" + rel + " appears in " + hits.length + " runs; quoting " + hits[0].run);
  }
  const { run, s } = hits[0];
  const path = join(a.root, run, s.rel);
  const bytes = await readRunFile(path); // either form: a finished run keeps it gzipped (loom/run_gzip.ts)
  const slice = bytes.subarray(s.start, s.end);
  const recomputed = await sha256(slice);
  console.log(path);
  console.log("  file size on disk   " + bytes.length + " bytes");
  console.log(
    "  the segment's range [" + s.start + ", " + s.end + ")  = " + slice.length + " bytes",
  );
  console.log(
    "  tail outside it     " + (bytes.length - s.end) + " byte(s) (the trailing newline)",
  );
  console.log(
    "  lines " + s.lines + "  messages " + s.messages + "  chars " + s.contentChars +
      "  unparsed " + s.unparsed,
  );
  console.log("  sha256 recorded     " + s.sha256);
  console.log(
    "  sha256 recomputed   " + recomputed + (recomputed === s.sha256 ? "   MATCH" : "   MISMATCH"),
  );
  console.log(
    "  verdict             " + (s.decision.store ? "store" : "drop") + " — " + s.decision.because,
  );
  console.log("  first 300 bytes of the range:");
  console.log("  " + new TextDecoder().decode(slice.subarray(0, 300)).replace(/\n/g, "\n  "));
  return recomputed === s.sha256;
}

/** How many trace-named files under ROOT are NOT segments — the evidence for the tree rule. */
async function countSkipped(
  root: string,
  a: Account,
): Promise<{ named: number; skipped: number; bytes: number }> {
  const mine = new Set(a.runs.flatMap((r) => r.segments.map((s) => join(a.root, r.run, s.rel))));
  let named = 0;
  let skipped = 0;
  let bytes = 0;
  const walk = async (dir: string) => {
    try {
      for await (const e of Deno.readDir(dir)) {
        const p = join(dir, e.name);
        if (e.isDirectory) {
          await walk(p);
        } else if (
          e.isFile &&
          /^(trace\.jsonl|history-\d+\.jsonl)(\.gz)?$/.test(e.name)
        ) {
          named++;
          if (!mine.has(p.replace(/\.gz$/, ""))) {
            skipped++;
            try {
              bytes += (await Deno.stat(p)).size;
            } catch { /* gone between the walk and the stat */ }
          }
        }
      }
    } catch {
      // A folder that cannot be listed — a run's own `loom-startsweep-unlistable-*`, or scratch being
      // reclaimed under us — is not an error. The iteration throws, not the readDir() CALL, which is why
      // the try wraps the loop.
    }
  };
  await walk(root);
  return { named, skipped, bytes };
}

const args = parseArgs(Deno.args, {
  boolean: ["json", "verify", "no-consent", "gzip", "skipped", "overlap", "quiet"],
  string: ["out", "from", "at"],
  alias: { q: "quiet" },
});

let account: Account;
if (args.from) {
  account = JSON.parse(await Deno.readTextFile(String(args.from))) as Account;
  console.log("account from " + args.from + " (" + account.root + ")");
} else {
  const path = args._[0];
  if (typeof path !== "string" || !path) {
    console.error(
      "usage: deno task traces:segments <run-or-session-or-sessions-root> [--json] [--out a.json]\n" +
        "       deno task traces:segments --from a.json --verify",
    );
    Deno.exit(2);
  }
  const consent: Consent = args["no-consent"]
    ? { upload: false }
    : { upload: true, at: "taken by this run" };
  account = await accountOf(path, consent);
  if (!args.json && !args.at) {
    console.log(
      mayUpload(consent)
        ? "TRACE SEGMENTS — taken as if uploads were ON, so the CONTENT rule is what decides\n" +
          "(--no-consent takes it under the product's default posture, where nothing is stored)"
        : "TRACE SEGMENTS — taken under the product's default posture: uploads are OFF, nothing is stored",
    );
    // AN ACCOUNT TAKEN AS IF UPLOADS WERE ON IS NOT CONSENT, and the two must not be readable as the same
    // thing: when this workdir's own record says OFF, the account below is a WHAT-IF and this line says so.
    // The full state - and its time - is printed with the summary, where every other fact about the
    // account is.
    const scope = workdirOf(path);
    const recorded: Consent = scope === null ? { upload: false } : consentOf(scope);
    if (mayUpload(consent) && recorded.upload !== true) {
      console.log(
        "  NOTE: this workdir's RECORDED consent is OFF — nothing here would actually be sent.",
      );
    }
  }
}

if (args.out) {
  await Deno.writeTextFile(String(args.out), JSON.stringify(account, null, 2));
  console.log("wrote the account to " + args.out);
}

if (args.json) {
  console.log(JSON.stringify(account, null, 2));
  Deno.exit(0);
}

if (args.at) {
  Deno.exit((await dumpAt(account, String(args.at))) ? 0 : 1);
}

printAccount(account, args.quiet);

const s = account.summary;
const promptBytes = account.runs.reduce(
  (n, r) => n + r.prompts.reduce((m, p) => m + p.bytes, 0),
  0,
);
console.log("\nACCOUNT  " + account.root);
console.log("  consent      " + consentLine(workdirOf(account.root)));
console.log("  runs         " + account.runs.length);
console.log("  segments     " + s.segments);
console.log("  store        " + s.stored + "   (" + mb(s.bytes) + ")");
console.log(
  "  drop         " + s.dropped + "   (" + mb(s.droppedBytes) + ")   " +
    Object.entries(s.reasons).filter(([k, v]) => k !== "ok" && v > 0).map(([k, v]) => k + " " + v)
      .join(", "),
);
console.log(
  "  prompts      " + account.runs.reduce((n, r) => n + r.prompts.length, 0) + " file(s), " +
    mb(promptBytes),
);
console.log(
  "  unparsed     " + account.runs.flatMap((r) => r.segments).reduce((n, l) => n + l.unparsed, 0) +
    " line(s) that are not messages",
);

if (args.gzip) {
  const z = await gzipOf(account);
  console.log(
    "  gzipped      " + mb(z) + "   (the stored bytes, compressed — what a bucket would bill)",
  );
}

if (args.skipped) {
  const k = await countSkipped(account.root, account);
  console.log(
    "  skipped      " + k.skipped + " of " + k.named + " trace-named files are NOT segments (" +
      mb(k.bytes) + "): they sit outside the agent grammar, under a run's tmp/ folder",
  );
}

if (args.overlap) {
  const o = await overlaps(account);
  const dup = o.reduce((n, x) => n + x.bytes, 0);
  for (const x of o.sort((a, b) => b.bytes - a.bytes)) {
    console.log("  " + mb(x.bytes) + "  " + x.run + "/" + x.rel + " repeats " + x.of);
  }
  console.log(
    "\nOVERLAP  " + mb(dup) + " of the " + mb(s.bytes) + " stored is a byte-for-byte repeat (" +
      (s.bytes ? Math.round(100 * dup / s.bytes) : 0) +
      "%) — a compaction fork's transcript begins from",
  );
  console.log(
    "         the history its parent's archive already holds. A READING, not a filter rule: this",
  );
  console.log(
    "         slice stores both, because the card's rule is about messages and not about repeats.",
  );
}

if (args.verify) {
  const v = await verifyAccount(account);
  for (const b of v.bad) console.log("  BAD " + b.run + "/" + b.rel + " — " + b.why);
  console.log(
    "\nVERIFY  " + (v.checked - v.bad.length) + "/" + v.checked +
      " segments re-read from the raw traces at the byte offsets this account recorded",
  );
  if (v.bad.length) Deno.exit(1);
}
