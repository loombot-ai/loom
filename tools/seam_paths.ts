// THE THREE COPIES OF `relay/seam.ts`, RENDERED FROM IT - AND THE CHECK THAT NOBODY EDITED ONE BY HAND.
//
//   deno run -A tools/seam_paths.ts            write the copy that lives in THIS repository
//   deno run -A tools/seam_paths.ts --check    exit 1 if that copy is not what `relay/seam.ts` says
//
// ONE WRITER PER FILE, AND THIS TOOL IS NOT THE WRITER FOR ALL THREE. It renders all three from the one table
// (`SEAM_COPIES` below is the whole list, and `renderCopy` is what both repositories' checks call), but it
// WRITES only the copy in `loom`, because the reach is one-way: `loom` may not depend on `loom-hq`. The two in
// `loom-hq` are written by `apps/loom-relay/seam_sync.ts` there. TWO TOOLS THAT COULD WRITE THE SAME FILE IS
// the arrangement that produces a copy nobody can say the age of. What the checks need - the rendering - is
// here, in one function, so both repositories' suites compare the same bytes and a copy is either what this
// says or red.
//
// THE THREE RUNTS ARE `loom`'S OWN CODE, THE RELAY WORKER AND THE ACCOUNT WORKER, and the first is where this
// differs from `apps/shared/page.css`'s five. There, each page needed its own file because each is served from
// its own directory. Here the browser bundle is built FROM `loom`'s tree and already imports `relay/peer/*`
// modules (`client/platform.relay.js`), so the browser and the relay library read ONE copy - a fourth file just
// for the browser would be a second table in the same bundle, and it was measured: 66,299 bytes of served panel
// script against 51,800 at HEAD, most of it prose that no browser can use.
//
// WHY A COPY AT ALL, when the two Workers could import `loom/relay/seam.ts` and one of them does the same for
// `loom/relay/protocol.ts` today: `relay/seam.ts` cannot be tree-shaken - `crosses` is DATA, not comments, so a
// module that runs at load time carries it - and a Worker bundle is built against a PINNED `loom` tag, so an
// import would ship whatever the tag held rather than what this table says. A copy that is CHECKED is the same
// guarantee with a name a person can open, and it is prose-free so nothing pays for the argument twice.
//
// WHAT THE CARD ASKED FOR IS `apps/shared/page.css`'s MECHANISM, which has worked since it shipped: a first line
// that says the file is generated and from what, a check that fails on drift, and the check in the push gate.
// This is that mechanism with the source in one repository and copies in two, which is why the two gates each
// check the copies in their own tree rather than one gate reaching across.
import { SEAM_PATHS, type SeamEnd } from "../relay/seam.ts";

// THE THREE PLACES A COPY LIVES ARE THE SOURCE'S OWN `SeamEnd`, not a second list here: a runtime this tool
// invented that no entry named would render an empty copy that passes every check.

/** One generated copy: where it lives, which runtime reads it, and who writes it. */
export interface Copy {
  readonly runtime: SeamEnd;
  /** The repository it lives in. A copy never moves between them without its writer moving too. */
  readonly repo: "loom" | "loom-hq";
  /** The path from that repository's root, which is what every message and test names. */
  readonly path: string;
  /** The tool that writes it, as its first line says it - and ONLY that tool. */
  readonly writtenBy: string;
}

/** THE LIST. A copy that is not in here is a file nobody checks, which is how one drifts. */
export const SEAM_COPIES: readonly Copy[] = [
  {
    runtime: "loom",
    repo: "loom",
    path: "relay/seam.generated.ts",
    writtenBy: "`loom/tools/seam_paths.ts`",
  },
  {
    runtime: "relay",
    repo: "loom-hq",
    path: "apps/loom-relay/seam.generated.ts",
    writtenBy: "`apps/loom-relay/seam_sync.ts` (in `loom-hq`)",
  },
  {
    runtime: "account",
    repo: "loom-hq",
    path: "apps/loom-account/src/seam.generated.ts",
    writtenBy: "`apps/loom-relay/seam_sync.ts` (in `loom-hq`)",
  },
];

/** The copy one runtime reads. Throws rather than returning undefined: a runtime without a copy is a bug. */
export function copyOf(runtime: SeamEnd): Copy {
  const found = SEAM_COPIES.find((one) => one.runtime === runtime);
  if (found === undefined) throw new Error("no generated copy for runtime " + runtime);
  return found;
}

/** A sentence of prose, wrapped - so a copy's header reads like prose rather than one long line. */
function wrapped(sentence: string): string {
  const lines: string[] = [];
  let line = "";
  for (const word of sentence.split(" ")) {
    if (line !== "" && 3 + line.length + 1 + word.length > 96) {
      lines.push(line);
      line = word;
    } else {
      line = line === "" ? word : line + " " + word;
    }
  }
  if (line !== "") lines.push(line);
  return lines.map((one) => "// " + one).join("\n");
}

/**
 * THE BYTES OF ONE COPY, and the only place they are made. NO VALUES ARE WRITTEN HERE - they are
 * `SEAM_PATHS`' own `value` fields, in list order - and NO PROSE IS EITHER: `crosses` is the source's, and it
 * stays there, because a copy is read by a bundle and the argument for a path is read by a person.
 */
export function renderCopy(copy: Copy): string {
  const what: Record<SeamEnd, string> = {
    loom:
      "THE PATHS THAT CROSS THE SEAM, AS LOOM'S OWN CODE SPELLS THEM - the relay library, loombot's routes, and the browser bundle, which is built from the same tree.",
    relay: "THE PATHS THAT CROSS THE SEAM, AS THE RELAY WORKER SPELLS THEM.",
    account: "THE PATHS THAT CROSS THE SEAM, AS THE ACCOUNT WORKER SPELLS THEM.",
  };
  const head = [
    "// GENERATED BY " + copy.writtenBy + " FROM `loom/relay/seam.ts`. Do not edit; run the tool.",
    "//",
    wrapped(
      what[copy.runtime] +
        " Every string below is one BOTH ends of a request write for themselves, so a wrong one is not a 404" +
        " anybody reads - it is a request that reaches the other end's refusal, or no request at all.",
    ),
    "//",
    wrapped(
      "THE ARGUMENT FOR EACH ONE IS AT THE SOURCE, beside the entry it explains, and the value is written" +
        " there once: this file is rendered from `SEAM_PATHS`. The check that it still says what the source" +
        " says is `loom/tests/seam_paths_test.ts` here and `apps/loom-relay/tests/seam_paths_test.ts` there," +
        " and both repositories' push gates - so an edit here is a red run, not a surprise in production.",
    ),
    "",
  ].join("\n");
  const entries = SEAM_PATHS.filter((one) => one.ends.includes(copy.runtime)).map((one) =>
    "  " + one.name + ": " + JSON.stringify(one.value) + ",\n"
  );
  return head + "export const SEAM = {\n" + entries.join("") + "} as const;\n";
}

/**
 * WHY A COPY AND ITS SOURCE ARE NOT THE SAME BYTES, in the one sentence a red gate prints. The first line that
 * differs is what a person needs: a value that moved, or a header that named the wrong tool, is visible there
 * and nowhere in a byte count.
 */
export function driftNote(have: string | null, want: string): string {
  if (have === null) return "the copy is MISSING";
  const a = have.split("\n");
  const b = want.split("\n");
  for (let at = 0; at < Math.max(a.length, b.length); at++) {
    if (a[at] !== b[at]) {
      return "line " + (at + 1) + " differs\n  copy says: " + JSON.stringify(a[at] ?? "") +
        "\n  source says: " + JSON.stringify(b[at] ?? "");
    }
  }
  return "the bytes differ and every line agrees, so a line ending or a trailing byte did it";
}

if (import.meta.main) {
  const copy = copyOf("loom");
  const dest = new URL("../" + copy.path, import.meta.url);
  const want = renderCopy(copy);
  const have = await Deno.readTextFile(dest).catch(() => null);
  if (have === want) {
    console.log("GREEN: " + copy.path + " is what relay/seam.ts says (" + want.length + " bytes)");
    Deno.exit(0);
  }
  if (Deno.args.includes("--check")) {
    console.error("RED: " + copy.path + " has drifted from loom/relay/seam.ts");
    console.error("  " + driftNote(have, want));
    console.error("  fix: deno run -A tools/seam_paths.ts");
    console.error(
      "  note: the two copies in loom-hq are checked by `deno run -A apps/loom-relay/seam_sync.ts --check`",
    );
    Deno.exit(1);
  }
  await Deno.writeTextFile(dest, want);
  console.log(
    "wrote " + copy.path + " (" + want.length + " bytes, " + SEAM_PATHS.length + " paths)",
  );
}
