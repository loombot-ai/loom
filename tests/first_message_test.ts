/**
 * `loom "message"` IS A CONVERSATION WITH A FIRST MESSAGE.
 *
 * The TUI sends it as if it had been typed (`chat` in loom/cli/tui.tsx), the conversation stays open for the
 * next line, and `--resume <id> "message"` continues a conversation with it.
 *
 * The conversations run under the pty fixture (tests/fixtures/tui_pty.ts), skipped, said out loud, where no pty can
 * be had; a pipe on stdin needs none.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { Pty, ptySupport } from "./fixtures/tui_pty.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const root = new URL("../", import.meta.url).pathname;
const MAIN = join(root, "loom", "main.ts");

const missing = await ptySupport();
if (missing) console.log("first-message pty tests SKIPPED: " + missing);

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

/**
 * One `loom` under a pty with `args`: wait for `answer` on screen, then TYPE `then` and wait for the
 * second answer - which only a conversation still open at the keyboard can give - then Ctrl-D out.
 */
async function converse(
  dir: string,
  script: string,
  args: string[],
  answer: string,
  then: [string, string],
) {
  const pty = await Pty.open({
    cwd: dir,
    cols: 100,
    rows: 30,
    argv: [
      "deno",
      "run",
      "-A",
      "--config",
      join(root, "deno.json"),
      MAIN,
      "--provider",
      "scripted:" + script,
      ...args,
    ],
    env: { TERM: "xterm-256color", NO_COLOR: "1", CI: "true" },
  });
  try {
    await pty.waitFor(() => pty.someRow((row) => row.includes(answer)), 30, "the scripted answer");
    await pty.settle();
    await pty.write(then[0] + "\r");
    await pty.waitFor(
      () => pty.someRow((row) => row.includes(then[1])),
      30,
      "the typed message's answer",
    );
    await pty.settle();
    await pty.write("\u0004");
    await pty.pump(1.5);
  } finally {
    await pty.close();
  }
}

Deno.test({
  name:
    'first message: `loom "x"` opens the conversation with x sent as the first message, and the model answers it',
  ignore: missing !== null,
  sanitizeResources: false,
  fn: async () => {
    const dir = await scratchDir("loom_first_message_");
    const script = join(dir, "script.json");
    await Deno.writeTextFile(
      script,
      JSON.stringify([{ text: "ANSWER-ONE" }, { text: "ANSWER-TYPED" }]),
    );
    await converse(dir, script, ["say hello"], "ANSWER-ONE", ["typed next", "ANSWER-TYPED"]);
    const [conv, ...rest] = await conversations(dir);
    assertEquals(rest.length, 0, "one conversation");
    const users = conv.lines.filter((m) => m.role === "user");
    assertEquals(
      users.map((m) => textOf(m.content)),
      ["say hello", "typed next"],
      "the argument, then what was typed",
    );
    assertEquals(conv.lines[0], users[0], "the first message IS the argument");
    assert(
      conv.lines.some((m) => m.role === "assistant" && textOf(m.content).includes("ANSWER-ONE")),
      "the model answered it: " + JSON.stringify(conv.lines),
    );
  },
});

Deno.test({
  name: 'first message: `loom --resume <id> "y"` continues that conversation with y',
  ignore: missing !== null,
  sanitizeResources: false,
  fn: async () => {
    const dir = await scratchDir("loom_first_message_resume_");
    const one = join(dir, "one.json");
    const two = join(dir, "two.json");
    await Deno.writeTextFile(one, JSON.stringify([{ text: "ANSWER-ONE" }, { text: "ONE-MORE" }]));
    await Deno.writeTextFile(two, JSON.stringify([{ text: "ANSWER-TWO" }, { text: "TWO-MORE" }]));
    await converse(dir, one, ["first question"], "ANSWER-ONE", ["more one", "ONE-MORE"]);
    const [{ id }] = await conversations(dir);
    await converse(dir, two, ["--resume", id, "second question"], "ANSWER-TWO", [
      "more two",
      "TWO-MORE",
    ]);
    const all = await conversations(dir);
    assertEquals(all.length, 1, "the same conversation, not a new one");
    const users = all[0].lines.filter((m) => m.role === "user").map((m) => textOf(m.content));
    assertEquals(users, ["first question", "more one", "second question", "more two"]);
  },
});

/** `loom <args>` with `input` piped on stdin (no terminal): its exit code and stdout. */
async function piped(dir: string, args: string[], input: string) {
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "--config", join(root, "deno.json"), MAIN, ...args],
    cwd: dir,
    env: { NO_COLOR: "1" },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = child.stdin.getWriter();
  await w.write(new TextEncoder().encode(input));
  await w.close();
  const out = await child.output();
  const dec = new TextDecoder();
  return { code: out.code, out: dec.decode(out.stdout), err: dec.decode(out.stderr) };
}

Deno.test("first message: a pipe on stdin is read as typed lines, and its end ends the conversation", async () => {
  const dir = await scratchDir("loom_first_message_pipe_");
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ text: "ANSWER" }, { text: "ANSWER" }]));
  const r = await piped(dir, ["--provider", "scripted:" + script], "hello\nsecond\n");
  assertEquals(r.code, 0, r.err);
  const [conv, ...rest] = await conversations(dir);
  assertEquals(rest.length, 0, "one conversation");
  assertEquals(
    conv.lines.filter((m) => m.role === "user").map((m) => textOf(m.content)),
    ["hello", "second"],
    "each piped line is a message, in order",
  );
});

Deno.test('first message: `loom "/help"` runs the command, and sends no message', async () => {
  const dir = await scratchDir("loom_first_message_command_");
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ text: "ANSWER" }]));
  const r = await piped(dir, ["--provider", "scripted:" + script, "/help"], "");
  assertEquals(r.code, 0, r.err);
  assert(
    r.out.includes("/prompt  the agent's whole context"),
    "the /help report is drawn: " + r.out,
  );
  const stored = await conversations(dir).catch((e) => {
    if (e instanceof Deno.errors.NotFound) return [];
    throw e;
  });
  assertEquals(
    stored.flatMap((c) => c.lines).filter((m) => m.role === "user"),
    [],
    "nothing was sent to the model",
  );
});

removeScratchAtEnd();
