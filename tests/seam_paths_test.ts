// THE THREE-EDIT PATH IS ONE EDIT NOW, AND THIS IS WHAT MAKES THAT TRUE RATHER THAN INTENDED.
//
// MEASURED 2026-11-09 (card t20261109-044153-2eba): `/apis/presence`, `/apis/sockets`, `DELIVER_PATH` and
// `CLIENT_PAGE_PATH` were each written once per runtime - the relay Worker, the account Worker, the browser -
// and each side pinned its own spelling with its own test, so moving one cost three edits and three tests.
// `relay/seam.ts` holds them now and `loom/tools/seam_paths.ts` renders the copies. WHAT THIS TEST DOES IS
// THE MECHANISM `apps/shared/page.css` HAS USED SINCE IT SHIPPED: the copy is byte for byte what the source
// says, so an edit made on one side by mistake is a red run rather than a page that 404s in production.
//
// IT COMPARES BYTES AND NOT VALUES, deliberately. A test that compared values would have to hold the value,
// which is the second copy this whole arrangement exists to delete.
import { assertEquals } from "@std/assert";
import { SEAM_PATHS } from "../relay/seam.ts";
import { copyOf, driftNote, renderCopy } from "../tools/seam_paths.ts";
import { SEAM as COPY } from "../relay/seam.generated.ts";

const copy = copyOf("loom");

Deno.test("the browser's copy of the seam is what relay/seam.ts says, byte for byte", async () => {
  const want = renderCopy(copy);
  const have = await Deno.readTextFile(new URL("../" + copy.path, import.meta.url)).catch(() =>
    null
  );
  if (have === want) return;
  throw new Error(
    copy.path + " has drifted from loom/relay/seam.ts\n  " + driftNote(have, want) +
      "\n  fix: deno run -A tools/seam_paths.ts" +
      "\n  WHY THIS IS A TEST: the copy is one of three, and the other two are checked in loom-hq" +
      " (`apps/loom-relay/tests/seam_paths_test.ts`). A hand edit here is an address the Workers do not" +
      " use, and nothing at runtime would say so - the request simply reaches the other end's refusal.",
  );
});

Deno.test("the copy is the same list, and not only the same bytes", () => {
  // An unparseable render, a key that lost its value, a value that `JSON.stringify` mangled: all of these
  // keep the byte comparison honest and still leave the browser reading something else.
  const mine = SEAM_PATHS.filter((one) => one.ends.includes("loom"));
  assertEquals({ ...COPY }, Object.fromEntries(mine.map((one) => [one.name, one.value])));
});

Deno.test("every seam path crosses at least two runtimes, and a copy carries exactly its own", () => {
  // THE DEFINITION, CHECKED: a string only ONE runtime reads is that runtime's own address, and it belongs
  // beside the code that spells it - not here, where every copy would carry it for nothing.
  const alone = SEAM_PATHS.filter((one) => one.ends.length < 2).map((one) => one.name);
  assertEquals(
    alone,
    [],
    "these are one runtime's own address, not a seam path: " + alone.join(", "),
  );
  // AND A COPY IS A SUBSET BY CONSTRUCTION: the browser's does not carry the relay's push door, which is what
  // a shared table got wrong (measured: `/apis/push/deliver` in a page that never asks for it).
  const carried = SEAM_PATHS.filter((one) => one.ends.includes("loom")).map((one) => one.name);
  assertEquals(Object.keys(COPY).sort(), carried.sort());
  assertEquals(
    carried.length < SEAM_PATHS.length,
    true,
    "a shared table would be every path again",
  );
});

Deno.test("no seam path is written twice in the list", () => {
  // `SEAM` is built with `Object.fromEntries`, which takes the LAST of two equal names in silence - so a
  // repeated name would delete an entry from the lookup while the copy still carried both.
  const names = SEAM_PATHS.map((one) => one.name);
  assertEquals(names.length, new Set(names).size, "two entries share a name: " + names.join(", "));
  for (const one of SEAM_PATHS) {
    assertEquals(
      one.crosses.length > 40,
      true,
      one.name + " has no sentence saying what crosses it",
    );
  }
});
