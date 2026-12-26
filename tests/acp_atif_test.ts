/**
 * `loom-trajectory.json` is REPLACED, never rewritten in place: it is rewritten on every append while a
 * session runs, and a kill during an in-place write would leave truncated JSON — the one file a client reads.
 */
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { join } from "@std/path";
import { buildLoomTrajectory, writeLoomTrajectory } from "../loom/acp/atif.ts";
import { scratchDir } from "./fixtures/scratch.ts";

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

Deno.test("a step's metrics carry the 1-hour part of its cache write from usage.jsonl", async () => {
  const run = join(await scratchDir("acp-atif-"), "run");
  await Deno.mkdir(join(run, "root", "trace"), { recursive: true });
  const line = (o: unknown) => JSON.stringify(o) + "\n";
  await Deno.writeTextFile(
    join(run, "root", "trace", "trace.jsonl"),
    line({ role: "assistant", at: 1000, content: "hi" }),
  );
  await Deno.writeTextFile(
    join(run, "root", "trace", "usage.jsonl"),
    line({
      at: 1000,
      status: "ok",
      input: 1,
      cacheRead: 2,
      cacheWrite: 30,
      cacheWrite1h: 20,
      output: 3,
    }),
  );
  const traj = await buildLoomTrajectory(run, { version: "0" });
  const step = traj.steps.find((s: { source: string }) => s.source === "agent");
  assertEquals(step.metrics.extra.cache_write_tokens, 30);
  assertEquals(step.metrics.extra.cache_write_1h_tokens, 20);
});
