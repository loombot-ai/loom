/**
 * THE PROBE GATE'S OWN TESTS, and the one that matters is the second: the tombstone this gate was written for,
 * PUT BACK, reds. A gate that is only ever green on the tree has proved nothing about the tree - `01` here is the
 * audit the card asked for (the ten probes, named with the evidence behind each), `02` is the history we can
 * reproduce (the deleted `probeLink` fallback, restored from 33a16e1's parent, red), `03` proves the documented
 * exemption is reachable rather than decorative, `04` proves the exemption needs BOTH halves, `05` proves a probe
 * written in a comment is not a probe (the gate redded on its own explanation the first day), and `06` proves an
 * allowance whose proof has rotted is a tombstone again.
 */
import { assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { codeMask, probesIn, scanTree, tombstones } from "../tools/probe_gate.ts";

/** The repository root, from this file's own place. */
const ROOT = join(import.meta.dirname!, "..");

/**
 * A scratch root of its own per test, so two tests never read each other's fixture - made through
 * `fixtures/scratch.ts`, the only way a test in this tree may make one (`tests/scratch_registration_test.ts`
 * refuses any other; measured 2026-10-22: one suite run left 972 directories behind).
 */
async function scratch(name: string): Promise<string> {
  return await scratchDir("probe-gate-" + name + "-");
}

/** `client/platform.relay.js` as it stands, with the `ask` block replaced by what 33a16e1 deleted. */
const DELETED_FALLBACK = [
  "  // THE QUESTION IS `alive`, NOT `ping` (see the note above): one word, and only one of the two is answered on a",
  "  // socket that is a BROWSER. The fallback is for a client built before `alive` existed - the same question, the",
  "  // old spelling, and the old (dead) answer - so a page and a bundle out of step still behave as they did.",
  "  const ask = client === null",
  "    ? null",
  '    : typeof client.alive === "function"',
  "    ? () => client.alive()",
  '    : typeof client.ping === "function"',
  "    ? () => client.ping()",
  "    : null;",
].join("\n");

const AS_IT_STANDS = [
  "  // THE QUESTION IS `alive`, NOT `ping` (see the note above): one word, and only one of the two is answered on a",
  "  // socket that is a BROWSER. There is no fallback, on purpose - the page and the bundle it rides are deployed",
  "  // together, so a branch for an older client is a branch no request can reach. A fallback here would be a",
  "  // TOMBSTONE, and tools/probe_gate.ts (`deno task probes`) reds on one instead of leaving it for a person to",
  '  // re-read: MEASURED 2026-11-08, a `typeof client.ping === "function"` fallback cost an evening chasing a',
  "  // reconnect loop the fallback itself produced (card t20261108-045557-799a; deleted in 33a16e1).",
  "  const ask = client === null ? null : () => client.alive();",
].join("\n");

/** Write the page with the fallback put back, and return the root that holds it. */
async function withDeletedFallback(dir: string): Promise<void> {
  const page = await Deno.readTextFile(join(ROOT, "client/platform.relay.js"));
  if (!page.includes(AS_IT_STANDS)) {
    throw new Error(
      "the anchor this fixture splices into is gone from client/platform.relay.js - re-read the `ask` block " +
        "in `probeLink` and update AS_IT_STANDS, or this fixture is testing a tree that no longer exists",
    );
  }
  await Deno.mkdir(join(dir, "client"), { recursive: true });
  await Deno.writeTextFile(
    join(dir, "client/platform.relay.js"),
    page.replace(AS_IT_STANDS, DELETED_FALLBACK),
  );
}

Deno.test("probe gate 01: the tree is green, and the ten capability probes are named with their evidence", async () => {
  const probes = await scanTree(ROOT);
  assertEquals(
    tombstones(probes).map((p) => p.file + ":" + p.operand),
    [],
    "no tombstone in client/, relay/, loombot/",
  );

  const kindOf = (operand: string) =>
    probes.filter((p) => p.operand === operand).map((p) => p.kind + " " + p.why);
  // THE BROWSER'S: four `addEventListener` checks and the `visualViewport` they are on. These are the platform
  // differing between engines, which is the check doing its job.
  for (
    const operand of ["document.addEventListener", "log.addEventListener", "inp.addEventListener"]
  ) {
    const kinds = kindOf(operand);
    assertEquals(
      kinds.length > 0,
      true,
      operand + " is still probed in the tree: " + kinds.join(" | "),
    );
    assertEquals(
      kinds.every((k) => k.startsWith("platform")),
      true,
      operand + " is the browser's: " + kinds.join(" | "),
    );
  }
  assertStringIncludes(kindOf("visualViewport.addEventListener").join(" "), "platform");
  // OUR OWN, AND PROVEN ABSENT-ABLE: the door's optional press (a proof this gate re-reads) and the storage's
  // optional `removeItem` (declared `removeItem?` by our own interface).
  assertStringIncludes(kindOf("door.press").join(" "), "allowed");
  assertStringIncludes(kindOf("press.press").join(" "), "allowed");
  assertStringIncludes(kindOf("store.removeItem").join(" "), "optional");
  // `credential.ts:102` AND NOT `:100`: the seam's import moved the declaration down two lines (2026-11-09,
  // card t20261109-044153-2eba), which is what this assertion is for - it names the line the OPTIONAL
  // declaration is on, so a moved or deleted one goes red here rather than being excused.
  assertStringIncludes(kindOf("store.removeItem").join(" "), "credential.ts:102");

  // AND THE FIVE THE AUDIT FOUND DEAD ARE GONE, not excused: three `client.stop`, one `client.status` (the
  // mirrored `!== "function"` spelling the card's scan did not include) and one `socket.carriedOn`.
  for (const operand of ["client.stop", "client.status", "socket.carriedOn"]) {
    assertEquals(kindOf(operand), [], operand + " is deleted, not allowed: `" + operand + "`");
  }
});

Deno.test("probe gate 02: the deleted fallback, put back, is RED - and the sentence names what is missing", async () => {
  const dir = await scratch("red");
  try {
    await withDeletedFallback(dir);
    const probes = await scanTree(dir);
    const dead = tombstones(probes);
    assertEquals(dead.map((p) => p.operand).sort(), ["client.alive", "client.ping"]);
    for (const p of dead) {
      // The comment DOES name the deployment - that half of the card's exemption is satisfied here, which is
      // exactly why this fixture is the one that proves the second half is enforced.
      assertStringIncludes(p.why, "NO test under tests/ mentions");
      assertStringIncludes(p.why, "a version comment is there");
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("probe gate 03: the documented exemption is reachable - comment AND a test, then it is green", async () => {
  const dir = await scratch("versioned");
  try {
    await withDeletedFallback(dir);
    await Deno.mkdir(join(dir, "tests"), { recursive: true });
    await Deno.writeTextFile(
      join(dir, "tests/probe_fallback_test.ts"),
      "// drives the alive arm and the ping arm, so both are exercised\n" +
        'Deno.test("both", () => { client.alive(); client.ping(); });\n',
    );
    const dead = tombstones(await scanTree(dir));
    assertEquals(
      dead.map((p) => p.operand),
      [],
      "with a test that mentions it, the exemption holds",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("probe gate 04: the exemption needs BOTH halves - a comment without a test stays red", async () => {
  const dir = await scratch("comment-only");
  try {
    await Deno.mkdir(join(dir, "client"), { recursive: true });
    await Deno.writeTextFile(
      join(dir, "client/page.js"),
      "// for a client built before `alive` existed\n" +
        'export function ask(c) { return typeof c.alive === "function" ? c.alive() : false; }\n',
    );
    const dead = tombstones(await scanTree(dir));
    assertEquals(dead.map((p) => p.operand), ["c.alive"]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("probe gate 05: a probe written in a comment is a sentence, not a probe", () => {
  assertEquals(
    probesIn("x.js", '  // we used to ask typeof client.ping === "function" here\n'),
    [],
  );
  assertEquals(probesIn("x.js", '  /* typeof client.ping === "function" */\n'), []);
  assertEquals(probesIn("x.js", "  const s = \"typeof client.ping === 'function'\";\n"), []);
  assertEquals(
    probesIn("x.js", '  if (typeof client.ping === "function") return 1;\n').map((p) => p.operand),
    ["client.ping"],
  );
  // and the mask is byte for byte, so a verdict points at the character it is about
  const line = '  if (typeof client.ping === "function") return 1; // typeof a.b === "function"';
  assertEquals(codeMask(line).length, line.length);
  assertEquals(probesIn("x.js", line).length, 1);
});

Deno.test("probe gate 06: an allowance whose proof has rotted is a tombstone again", async () => {
  const dir = await scratch("proof-gone");
  try {
    await Deno.mkdir(join(dir, "client"), { recursive: true });
    // The probe, without the file that holds the door built with no press: the gate refuses to excuse it.
    await Deno.writeTextFile(
      join(dir, "client/panel.js"),
      "export function drawAnchor(slot, door) {\n" +
        '  if (typeof door.press === "function") door.press();\n' +
        "}\n",
    );
    const dead = tombstones(await scanTree(dir));
    assertEquals(dead.map((p) => p.operand), ["door.press"]);
    assertStringIncludes(dead[0].why, "its proof is gone");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// LAST LINE OF THE FILE, on purpose: it registers the tidy test that removes what `scratch()` made above.
removeScratchAtEnd();
