/**
 * `loom-trajectory.json` is REPLACED, never rewritten in place: it is rewritten every couple of seconds while a
 * session runs, and a kill during an in-place write would leave truncated JSON — the one file a client reads.
 */
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { join } from "@std/path";
import { writeLoomTrajectory } from "../loom/acp/atif.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

Deno.test("writeLoomTrajectory replaces the file atomically (temp file + rename) and leaves no temp behind", async () => {
  const dir = await scratchDir("acp-atif-");
  const run = join(dir, "run");
  await Deno.mkdir(join(run, "root", "trace"), { recursive: true });
  await Deno.writeTextFile(join(run, "root", "trace", "trace.jsonl"), "");
  const out = join(dir, "out", "loom-trajectory.json");
  await Deno.mkdir(join(dir, "out"));
  await writeLoomTrajectory(run, { sessionId: "s", version: "0", out });
  const first = await Deno.stat(out);
  await writeLoomTrajectory(run, { sessionId: "s", version: "0", out });
  const second = await Deno.stat(out);
  // A rename puts a NEW file at the path; a write in place keeps the old inode and truncates it first.
  assertNotEquals(second.ino, first.ino);
  assertEquals(JSON.parse(await Deno.readTextFile(out)).session_id, "s");
  const left = [...Deno.readDirSync(join(dir, "out"))].map((e) => e.name);
  assertEquals(left, ["loom-trajectory.json"]);
  assert(first.ino !== null);
});

removeScratchAtEnd();
