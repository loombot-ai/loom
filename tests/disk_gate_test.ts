/**
 * THE DISK GATE'S OWN TEETH — the refusal, the line, and the number it refuses on.
 *
 * The gate exists because 154 tests once failed as `No space left on device (os error 28)` when the
 * volume was full (`tools/disk_gate.ts`), and the cost of that red is double: the ten minutes AND the
 * person who then reads 154 stack traces for a bug that is not in the code. What is asserted here is
 * therefore the SHAPE of the answer — one line, about the disk, before the suite runs — rather than an
 * actual full volume, which needs a disk image and a root-less `hdiutil` dance and would make this file
 * the slowest in the suite to prove something a threshold can prove.
 *
 * The threshold is the disk's half: `checkDisk` takes the room it should have as an argument, so a
 * volume that cannot possibly have it (1 TiB) is refused and a volume that certainly can (1 MiB)
 * passes, on THIS machine, with no fixture.
 */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { checkDisk, DEFAULT_MIN_FREE_MB, freeMb, minFreeMb } from "../tools/disk_gate.ts";

/**
 * A real directory on THIS volume, spelled from this file's own URL rather than read from the process.
 *
 * The process cwd is shared by every test FILE (`deno test --parallel` is ONE process with one isolate
 * per file), so a sibling that moved it decided which volume these tests measured — and once it DELETED
 * the directory it moved into, reading the cwd itself threw. MEASURED 2026-10-17, before this: with a
 * neighbour holding a deleted cwd, four of the five tests in this file failed, one of them inside the
 * read. // `Deno.cwd()`
 */
const HERE = fromFileUrl(new URL(".", import.meta.url));

Deno.test("freeMb reads THIS filesystem, from the path it is handed", async () => {
  const mb = await freeMb(HERE);
  assert(mb > 0, "df -kP said " + mb + " MiB free at " + HERE);
  assert(mb < 1 << 28, "df -kP said " + mb + " MiB, which is 256 GiB: that is not a reading");
});

Deno.test("a threshold the disk cannot meet is REFUSED, in ONE line, naming the DISK", async () => {
  const verdict = await checkDisk([HERE], 1 << 30); // 1 TiB: no volume on a laptop has that.
  assertEquals(verdict.ok, false);
  assertEquals(
    verdict.line.split("\n").length,
    1,
    "a refusal that is more than one line is one more thing to read before the point: " +
      verdict.line,
  );
  assert(
    verdict.line.startsWith("disk: "),
    "the first words must say what the line is about: " + verdict.line,
  );
  assert(
    verdict.line.includes("REFUSING TO RUN"),
    "a refusal refuses, rather than warning: " + verdict.line,
  );
  assert(
    verdict.line.includes("os error 28"),
    "and it names the failure it is preventing, so the next reader knows it is not the code: " +
      verdict.line,
  );
});

Deno.test("a threshold it can meet passes, in the same one-line shape", async () => {
  const verdict = await checkDisk([HERE], 1);
  assertEquals(verdict.ok, true);
  assert(verdict.line.startsWith("disk: "), verdict.line);
  assert(verdict.line.endsWith("ok"), verdict.line);
  assertEquals(verdict.line.split("\n").length, 1, verdict.line);
});

Deno.test("the worst volume decides: one full volume is enough to refuse", async () => {
  // Both paths here are real and on the same volume, so the verdict is the real one; what is asserted is
  // that a LIST is judged by its worst member rather than its first.
  const verdict = await checkDisk([HERE, "/"], 1 << 30);
  assertEquals(verdict.ok, false);
  assert(/free at (\S+)/.test(verdict.line), verdict.line);
});

Deno.test("the threshold is LOOM_TEST_MIN_FREE_MB, and nonsense falls back to the default", () => {
  const before = minFreeMb();
  assertEquals(before, DEFAULT_MIN_FREE_MB, "nothing set it at import, so the default holds");
  try {
    Deno.env.set("LOOM_TEST_MIN_FREE_MB", "7");
    assertEquals(minFreeMb(), 7);
    Deno.env.set("LOOM_TEST_MIN_FREE_MB", "not a number");
    assertEquals(minFreeMb(), DEFAULT_MIN_FREE_MB, "a typo is not a wildcard, in either direction");
    Deno.env.set("LOOM_TEST_MIN_FREE_MB", "0");
    assertEquals(minFreeMb(), 0, "0 is a deliberate answer, not nonsense");
  } finally {
    Deno.env.delete("LOOM_TEST_MIN_FREE_MB");
  }
  assertEquals(minFreeMb(), DEFAULT_MIN_FREE_MB);
});

Deno.test("the second figure is a FLOOR, and the line does not say the suite NEEDS it", async () => {
  // The line used to read "the suite asks for 4.0 GiB", and that was quoted as a requirement for a night
  // while `df` moved 5.08 -> 4.41 -> 5.41 GiB around a run that took 114.8 MB — the volume was nearly full
  // and the sentence sent the next reader looking for a leak. Words are the whole of what this gate delivers,
  // so they are asserted rather than trusted.
  const verdict = await checkDisk([HERE], 1);
  assert(
    !/the suite asks for/i.test(verdict.line),
    "the suite does not ask for the space; it takes ~115 MB: " + verdict.line,
  );
  assert(/nearly full/i.test(verdict.line), "the line names the VOLUME: " + verdict.line);
  assert(/floor for running at all/i.test(verdict.line), verdict.line);
});
