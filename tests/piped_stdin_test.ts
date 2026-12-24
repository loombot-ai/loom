/**
 * `loom` WITH A PIPE ON STDIN reads each line as a typed message, and the end of the pipe ends the
 * conversation; `--resume <id>` continues the same conversation. No pty needed.
 */
import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const root = new URL("../", import.meta.url).pathname;
const MAIN = join(root, "loom", "main.ts");

type Line = { role: string; content: unknown; from?: string };

/** Every conversation file under `dir`'s sessions, as messages. */
async function conversations(dir: string): Promise<{ id: string; lines: Line[] }[]> {
  const out = [];
  for await (const e of Deno.readDir(join(dir, ".loom", "sessions"))) {
    const text = await Deno.readTextFile(
      join(dir, ".loom", "sessions", e.name, "conversation.jsonl"),
    );
    out.push({
      id: e.name,
      lines: text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)),
    });
  }
  return out;
}

const textOf = (c: unknown) =>
  typeof c === "string" ? c : (c as { text?: string }[]).map((p) => p.text ?? "").join("");
const usersOf = (lines: Line[]) =>
  lines.filter((m) => m.role === "user").map((m) => textOf(m.content));

/** `loom <args>` with `input` piped on stdin (no terminal): its exit code and stderr. */
async function piped(dir: string, args: string[], input: string) {
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "--config", join(root, "deno.json"), MAIN, ...args],
    cwd: dir,
    env: { NO_COLOR: "1", HOME: dir },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = child.stdin.getWriter();
  await w.write(new TextEncoder().encode(input));
  await w.close();
  const out = await child.output();
  return { code: out.code, err: new TextDecoder().decode(out.stderr) };
}

Deno.test("piped stdin: each line is a typed message, and the end of the pipe ends the conversation", async () => {
  const dir = await scratchDir("loom_pipe_");
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ text: "ANSWER" }, { text: "ANSWER" }]));
  const r = await piped(dir, ["--provider", "scripted:" + script], "hello\nsecond\n");
  assertEquals(r.code, 0, r.err);
  const [conv, ...rest] = await conversations(dir);
  assertEquals(rest.length, 0, "one conversation");
  assertEquals(usersOf(conv.lines), ["hello", "second"], "each piped line is a message, in order");
});

Deno.test("piped stdin: `loom --resume <id>` continues that conversation", async () => {
  const dir = await scratchDir("loom_pipe_resume_");
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ text: "ONE" }, { text: "TWO" }]));
  const first = await piped(dir, ["--provider", "scripted:" + script], "first question\n");
  assertEquals(first.code, 0, first.err);
  const [{ id }] = await conversations(dir);
  const again = await piped(
    dir,
    ["--provider", "scripted:" + script, "--resume", id],
    "second question\n",
  );
  assertEquals(again.code, 0, again.err);
  const all = await conversations(dir);
  assertEquals(all.length, 1, "the same conversation, not a new one");
  assertEquals(usersOf(all[0].lines), ["first question", "second question"]);
});

removeScratchAtEnd();
