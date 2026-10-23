/**
 * `loom/tmpdir.ts`'s own claims: that a removal handed off OUTLIVES the process that started it, and that
 * the quit's budget is derived from the rate removal actually runs at.
 *
 * The 2026-10-21 leak (t20261021-003316): `TMP_REMOVE_MS` was sized from "~34,000 files/s" — a number
 * measured on medium files — while a run's scratch is thousands of tiny ones, which remove at ~2,200-2,700
 * entries/s. So a 33,509-entry tree needed ~13 s and a 93,778-entry one ~38 s against a 1 s budget, and
 * nothing held the directory: the abandoned removal simply died with the `Deno.exit` behind it. 778 MB of
 * those trees was still on disk when this card was written.
 */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import {
  namedIn,
  REMOVE_ENTRIES_PER_S,
  removeWithinBudget,
  TMP_REMOVE_ENTRIES,
  TMP_REMOVE_MS,
} from "../loom/tmpdir.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const repo = fromFileUrl(import.meta.resolve("../"));

/**
 * True once `path` is gone, or false when the deadline passes with it still there.
 *
 * A DEADLINE rather than a sleep: a background `rm` finishes when it finishes, and this machine has four
 * other agents on it. The point of the wait is to give the child a fair chance, not to measure it.
 */
async function goneBy(path: string, ms = 15_000): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    try {
      await Deno.stat(path);
    } catch {
      return true;
    }
    if (Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** A tree of N entries: the shape a run's scratch actually has (thousands of tiny files). */
function fill(dir: string, files: number): void {
  for (let d = 0; d < 5; d++) {
    Deno.mkdirSync(join(dir, "d" + d), { recursive: true });
    for (let i = 0; i < files; i++) Deno.writeTextFileSync(join(dir, "d" + d, "f" + i), "x");
  }
}

Deno.test("tmpdir: a removal handed off OUTLIVES the process that started it", async () => {
  // THE ONE CLAIM THE WHOLE FIX RESTS ON. An in-process `Deno.remove` is not cancelled at its budget, it is
  // ABANDONED — both doors leave through `Deno.exit`, which runs no more ops — so a tree too big for the
  // budget was never removed by any later pass either.
  //
  // The proof cannot be made in this process: an in-process removal finishes here whatever the handoff
  // does. So it is made the only way it can be — a CHILD is started, it hands the tree off and exits at
  // once, and the tree must disappear afterwards. If the removal died with the child, this test hangs on
  // the deadline.
  const root = await scratchDir("loom-handoff-");
  const tree = join(root, "tree");
  Deno.mkdirSync(tree, { recursive: true });
  fill(tree, 30);
  const script = join(root, "handoff.ts");
  await Deno.writeTextFile(
    script,
    "import { handOffRemoval } from " +
      JSON.stringify(new URL("../loom/tmpdir.ts", import.meta.url).href) + ";\n" +
      "if (!handOffRemoval(" + JSON.stringify(tree) + ")) Deno.exit(3);\n" +
      "Deno.exit(0);\n",
  );
  try {
    const out = await new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", "--config", join(repo, "deno.json"), script],
      cwd: repo,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
    const err = new TextDecoder().decode(out.stderr);
    assertEquals(out.code, 0, "the child handed the tree off and exited at once: " + err);
    assert(
      await goneBy(tree),
      "the child is gone and the tree with it: the handoff did not outlive its process",
    );
  } finally {
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

Deno.test("tmpdir: the budget's boundary HANDS the tree on, and says whether it did", async () => {
  const handed = await scratchDir("loom-budget-handed-");
  const kept = await scratchDir("loom-budget-kept-");
  fill(handed, 100);
  fill(kept, 100);
  // A ZERO BUDGET, so expiry is certain and nothing here measures this machine's speed.
  const a = await removeWithinBudget(handed, 0);
  assertEquals(a.finished, false, "a zero budget cannot have finished the tree");
  assertEquals(a.handedOff, true, "and it was given to `rm` rather than left behind");
  assert(await goneBy(handed), "the handed-off tree is removed");
  // THE HOST THAT CANNOT HAND OFF still gets the old answer, and says which one it is: `handedOff` false
  // is what makes the caller report a path instead of a success.
  const b = await removeWithinBudget(kept, 0, { handOff: false });
  assertEquals(b.handedOff, false);
  await b.removal; // awaited so the op sanitizer judges the module, not this test
  assert(await goneBy(kept), "the removal this process kept is still its own to finish");
});

Deno.test("tmpdir: the quit budget is DERIVED from the measured removal rate", () => {
  // THE COMMENT THAT MADE A 13x ERROR LOOK DELIBERATE said 1 s buys ~34,000 files. Measured twice on
  // 2026-10-21, on one tree of 35,002 entries: 2,164 and 2,678 entries/s. The budget may not outlast the
  // 2 s stall threshold (`STALL_MS`, `shutdown.ts`, which is not exported), so what a quit removes itself
  // is a couple of thousand entries and EVERYTHING PAST THAT IS HANDED OFF — never "sized to fit a tree".
  assertEquals(TMP_REMOVE_MS, Math.round((TMP_REMOVE_ENTRIES / REMOVE_ENTRIES_PER_S) * 1000));
  assertEquals(TMP_REMOVE_MS, 1000);
  assert(TMP_REMOVE_MS < 2000, "under STALL_MS, so tidying can never be what a quit stalls on");
  assert(
    REMOVE_ENTRIES_PER_S <= 3000,
    "sized from the measured 2,164-2,678 entries/s, not the retired 34,000 files/s",
  );
});

// THE PREFIX TRAP, and it had no test until 2026-10-21 - the comment above `namedIn` said "caught by the
// test" while nothing caught it, which is worse than saying nothing at all.
//
// Temp dir names share a prefix, so a live repl holding `/T/loom-run-legacy-in-argv` made
// `/T/loom-run-legacy` look protected and the sweep skipped it for ever. The comparison has to end the
// path or continue it with a separator; `argv.includes(dir)` does neither. FALSIFIED: change `namedIn` to
// `argv.includes(dir)` and the first case below goes red.
Deno.test("tmpdir: a prefix is not a name - a sibling's argv must not protect another run", () => {
  const dir = "/T/loom-run-legacy";
  assertEquals(
    namedIn("/T/loom-run-legacy-in-argv", dir),
    false,
    "a longer sibling name is not a hit",
  );
  assertEquals(
    namedIn("/T/loom-run-legacy-old --flag", dir),
    false,
    "a hyphenated sibling is not a hit",
  );
  assertEquals(namedIn("deno run /T/loom-run-legacy", dir), true, "the exact path is a hit");
  assertEquals(
    namedIn("deno run /T/loom-run-legacy/file.txt", dir),
    true,
    "a file INSIDE it is a hit",
  );
  assertEquals(namedIn("nothing here", dir), false);
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
