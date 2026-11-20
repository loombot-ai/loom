// THE INTERFACE, AS A TEST RATHER THAN A SENTENCE.
//
// WHAT THIS IS FOR. The rest of the system builds on a named set of files under `relay/`, and the rule that
// keeps it a set is "their imports never leave `relay/`". Measured 2026-10-17 by hand, with a grep: sixteen
// files whose closure stays inside `relay/` (protocol, admission, lease, clock, crypto, stream, http,
// client, device, device_url, door, peer, peer_crypto, peer_http, peer_ws, lease_issue). A grep is not a
// check - it ran once, in one shell, on one tree. This runs in the gate.
//
// WHY IT MATTERS BEYOND TIDINESS. Those files are what the edge in `loom-hq` re-exports through ONE
// generated file (`apps/loom-relay/wire_source.ts`), and what `loombot` implements. An import added to one of
// them that reaches into `loombot/`, `client/` or `tools/` makes the edge's bundle depend on a machine's
// program, and the failure would appear at DEPLOY time in the other repository.
//
// HOW: `deno info --json` per file, and every module in ITS graph must be under `relay/`. Sixteen processes,
// once per gate run; a hand-written graph walker in this file would be a second parser to keep right.

import { assert, assertEquals } from "@std/assert";
import { dirname, fromFileUrl, join, relative } from "@std/path";

const HERE = dirname(fromFileUrl(import.meta.url));
const ROOT = dirname(HERE);

/** THE SIXTEEN, NAMED. Adding a file here is a decision; losing one is a break. */
const INTERFACE = [
  "relay/protocol.ts",
  "relay/admission.ts",
  "relay/lease.ts",
  "relay/clock.ts",
  "relay/crypto.ts",
  "relay/stream.ts",
  "relay/http.ts",
  "relay/dial_out.ts",
  "relay/device.ts",
  "relay/device_url.ts",
  "relay/door.ts",
  "relay/peer.ts",
  "relay/peer_crypto.ts",
  "relay/peer_http.ts",
  "relay/peer_ws.ts",
  "relay/lease_issue.ts",
  // THE RELAY LOG (2026-11-12): what the link writes down, in relay/log_file.ts - the file a person reads after
  // a night that went wrong. Named here because being named is the decision: it imports nothing outside relay/.
  "relay/log_file.ts",
  // THE SEAM'S TWO (2026-11-09, card t20261109-044153-2eba): the table of paths both ends of a request
  // spell, and the copy of it this repository's own code reads. Both import NOTHING, which is what makes
  // them a fact about the wire rather than about this tree - the first is generator input, the second is
  // what `relay/`, `loombot/` and the browser bundle read, and their closure check above is what says so.
  "relay/seam.ts",
  "relay/seam.generated.ts",
];

// THE SIXTEEN FILES ABOVE ARE THE WHOLE SET, and every one of them is a fact about the wire. A name under
// `relay/` whose closure leaves `relay/` on purpose (`../loom/root.ts`) is the case that has to be said
// out loud, because it is no longer a fact about the wire — so a NEW top-level name here is a decision
// somebody has to make.

/** Every module `deno info` found for one entry, as paths relative to the repository. */
async function graphOf(entry: string): Promise<string[]> {
  const out = await new Deno.Command(Deno.execPath(), {
    args: ["info", "--json", join(ROOT, entry)],
    stdout: "piped",
    stderr: "null",
  }).output();
  assert(out.success, "deno info could not read " + entry);
  const info = JSON.parse(new TextDecoder().decode(out.stdout));
  const modules = Object.keys(info.modules ?? {});
  return modules
    .filter((url) => url.startsWith("file://"))
    .map((url) => relative(ROOT, fromFileUrl(url)));
}

Deno.test("the interface: every file it names reaches nothing outside relay/", async () => {
  const outside: string[] = [];
  for (const entry of INTERFACE) {
    for (const module of await graphOf(entry)) {
      if (!module.startsWith("relay/")) outside.push(entry + " -> " + module);
    }
  }
  assertEquals(
    outside,
    [],
    "a file in the interface imported something from outside relay/, so the edge in loom-hq would have to",
  );
});

Deno.test("the interface: every file it names is still there, and nothing was quietly added", async () => {
  const found: string[] = [];
  for await (const entry of Deno.readDir(join(ROOT, "relay"))) {
    if (entry.isFile && entry.name.endsWith(".ts") && !entry.name.includes("_test")) {
      found.push("relay/" + entry.name);
    }
  }
  // THE SET IS THE DECISION, SO A NEW TOP-LEVEL FILE IS A QUESTION RATHER THAN AN ACCIDENT: it is either in
  // the interface (add it here, and its closure is checked) or it is the machine's own program (put it
  // under loombot/ or relay/peer/, which is where this repository's own code lives).
  assertEquals(
    found.sort(),
    [...INTERFACE].sort(),
    "relay/ has a top-level file the interface does not name - decide which it is",
  );
});
