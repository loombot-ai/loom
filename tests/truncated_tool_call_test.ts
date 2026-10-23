// A TOOL CALL WHOSE ARGUMENTS DID NOT PARSE — the shape an OpenAI-compatible endpoint produces when the
// model's own `arguments` JSON is cut off: the output-token limit, or a stream that dies mid-argument, so
// `finish_reason` is `length` and the string simply stops. Reported 2026-10-11 (card t20261011-025145-e0e0):
// `parseCompletion` handed that string straight to `JSON.parse`, the throw escaped the adapter, and
// `retry.ts`'s own rule — "the harness treats a provider error as fatal by design" — parked the worker on
// `Unterminated string in JSON at position 3147`, which is not a sentence anyone can act on.
//
// The three rules this file pins, one test each:
//   1. a call that does not parse is NEVER RUN — not with `{}`, not with a guess;
//   2. it is ANSWERED, with a tool result naming the tool, the characters received, the parser's own words
//      and `finish_reason`, asking for the call again in smaller pieces — so the session carries on;
//   3. when it CANNOT be answered — no call id, so no `tool_call_id` can pair a result with it — the stop is
//      READABLE: provider, tool, characters, `finish_reason`.
import { assert, assertEquals, assertInstanceOf, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { OpenAIProvider, parseCompletion } from "../loom/providers/openai.ts";
import type { ChatMessage } from "../loom/providers/types.ts";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { completionSseResponse } from "./fixtures/fake_streams.ts";
import { ttlFloor } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * A call cut off MID-STRING, which is the shape the card measured (`Unterminated string in JSON at
 * position 3147`): a long `code` body that ran into the output limit, so its string value never closes.
 * No double quote appears inside it, and that is what makes the parser say "unterminated" rather than
 * name a separator it wanted.
 */
const CUT_CODE = '{"code": "for (const f of files) { total += f.length; } return total';

/**
 * The body `assembleCompletion` hands the parser: one call carrying `raw` as its `arguments`. `id: null`
 * is a call NOTHING can be paired with, which is the case the third test pins.
 */
function completion(raw: string, finish: string | null = "length", id: string | null = "call_1") {
  return {
    choices: [{
      message: {
        role: "assistant",
        content: "",
        tool_calls: [{
          ...(id === null ? {} : { id }),
          type: "function",
          function: { name: "repl_run", arguments: raw },
        }],
      },
      finish_reason: finish,
    }],
    usage: { prompt_tokens: 1, completion_tokens: 4096, total_tokens: 4097 },
  };
}

/** The Error a call throws, so a test can read it without a try/catch of its own. */
function thrown(fn: () => unknown): Error {
  try {
    fn();
  } catch (e) {
    assertInstanceOf(e, Error);
    return e;
  }
  throw new Error("nothing was thrown");
}

/** What `JSON.parse` says about `raw` — the test computes it rather than pinning one sentence, since
 * every cut position is possible. */
function parserSaid(raw: string): string {
  try {
    JSON.parse(raw);
  } catch (e) {
    return (e as Error).message;
  }
  return "parsed";
}

/** Whether anything is at `p` — an lstat, so one check needs no import. */
function exists(p: string): boolean {
  try {
    Deno.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * A chat/completions endpoint for `OpenAIProvider`: `answer(n)` for the n-th request, and every request
 * BODY kept — the wire form of the transcript is where "the model was told" is a fact and not a reading.
 */
function endpoint(answer: (n: number) => Response) {
  const bodies: ChatMessage[] = [];
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    bodies.push(JSON.parse(await req.text()));
    return answer(bodies.length);
  });
  return {
    provider: new OpenAIProvider(
      "m",
      "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port + "/v1",
      "sk-test",
    ),
    bodies,
    stop: () => server.shutdown(),
  };
}

Deno.test("openai: a truncated `arguments` is neither a throw nor `{}` — the call is MARKED unparsed", () => {
  // MUTANT: `arguments: JSON.parse(fn?.arguments || "{}")`, which is what this was — the throw leaves the
  // adapter and parks the whole worker on the parser's own sentence.
  const turn = parseCompletion(completion(CUT_CODE));
  const call = turn.toolCalls[0];
  // Still a CALL: dropping it would leave the model's own tool call unanswered, which every provider refuses.
  assert(call, "the turn still carries the call");
  assertEquals(call.id, "call_1");
  assertEquals(call.name, "repl_run");
  // MUTANT: `catch { arguments = {} }`, the rule the REPLAY folds use (`anthropic.ts` `toAnthropic`,
  // `bedrock.ts` `toConverse`) — `repl_list` and `wait` take no required argument, so `{}` is a VALID call
  // and the tool RUNS on arguments nobody made up on purpose.
  const un = call.unparsed;
  assert(un, "a call that did not parse is marked, so nothing can run it");
  assertEquals(un.raw, CUT_CODE);
  assertStringIncludes(un.error, "Unterminated string in JSON");
  assertEquals(un.finishReason, "length");
});

Deno.test("openai: an empty or well-formed `arguments` is NOT truncation", () => {
  // A call that takes no arguments sends `arguments: ""`, which is legal on every compatible server —
  // marking that would answer a valid call with a truncation notice for ever.
  const empty = parseCompletion(completion("", "stop")).toolCalls[0];
  assertEquals(empty.arguments, {});
  assertEquals(empty.unparsed, undefined);
  const ok = parseCompletion(completion('{"code":"return 1"}', "stop")).toolCalls[0];
  assertEquals(ok.arguments, { code: "return 1" });
  assertEquals(ok.unparsed, undefined);
});

Deno.test("openai: a truncated call that CANNOT be answered stops with a readable reason", () => {
  // No `id`: a tool result is paired by `tool_call_id`, so there is no answer to send — and the transcript
  // would hold a call with no result, which the NEXT request is refused for (`OPENAI.toolCallWithoutResult`).
  // Stop AT the call, saying who, what, how many characters and why.
  const e = thrown(() => parseCompletion(completion(CUT_CODE, "length", null)));
  // MUTANT: let it throw where it always did — a bare `Unterminated string in JSON at position 22`.
  assert(
    !/^\s*(Unterminated|Unexpected|Expected)/.test(e.message),
    "the parser's sentence names nothing",
  );
  for (const said of ["openai", "repl_run", String(CUT_CODE.length), "length", "Unterminated"]) {
    assertStringIncludes(e.message, said);
  }
});

Deno.test("openai: a TRUNCATED tool call is never run, is answered, and the session carries on", async () => {
  const workdir = await scratchDir("loom-truncated-");
  const proof = join(workdir, "PROOF");
  // Cut off mid-string, as the card's completion was (`Unterminated string in JSON at position N`), naming a
  // command that would leave PROOF on disk if anything ever ran it.
  const cut = '{"cmd": "touch ' + proof;
  // `repl_list` takes NO required argument, so the `{}` fallback is a VALID call that really runs. It is the
  // second call of the same turn, and the reason a reply is not enough to show: the tool's OWN output would
  // be in the transcript beside it.
  const cutList = '{"depth": 2';
  const s = endpoint((n) =>
    n === 1
      ? completionSseResponse({
        choices: [{
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              { id: "call_cut", type: "function", function: { name: "repl_sh", arguments: cut } },
              {
                id: "call_cut_list",
                type: "function",
                function: { name: "repl_list", arguments: cutList },
              },
            ],
          },
          finish_reason: "length",
        }],
        usage: { prompt_tokens: 10, completion_tokens: 4096, total_tokens: 4106 },
      })
      : completionSseResponse({
        choices: [{ message: { role: "assistant", content: "carried on" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 20, completion_tokens: 2, total_tokens: 22 },
      })
  );
  const rollout = new Rollout({
    task: "do the thing",
    workdir,
    logDir: join(workdir, "logs"),
    provider: s.provider,
    rolloutTtlSec: ttlFloor(30),
    maxContext: DEFAULT_MAX_CONTEXT,
    mode: "task",
  });
  try {
    const root = rollout.start();
    for (let i = 0; i < 600 && !(root.lastHandoff && root.status !== "running"); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const r = rollout.result();
    // MUTANT: the bare `JSON.parse` — the first call never returns, so there is no second request at all.
    assertEquals(s.bodies.length, 2, "the turn after the truncated one really went out");
    assertEquals(r.outcome, "completed");
    assertEquals(r.exitCode, 0, "an agent outcome, not the harness fault this used to be");
    assert(!exists(proof), "nothing the truncated command named was created");
    const second = s.bodies[1] as { messages: ChatMessage[] };
    const answers = second.messages.filter((m) => m.role === "tool");
    assertEquals(
      answers.length,
      2,
      "EVERY call answered — a call with no result is refused by the provider",
    );
    // In CALL order: `agent.ts` pushes the results in the order they were asked, not the order they
    // finished, because reading them back in the order the model asked is what keeps a transcript legible.
    const asked: [string, string][] = [["repl_sh", cut], ["repl_list", cutList]];
    answers.forEach((m, i) => {
      const said = JSON.stringify(m.content);
      // 1. NOTHING RAN: a truncation notice is all that is there, where a `{}` fallback would have left
      // `repl_list`'s own output beside it (and `wait` would have parked for its full ten minutes).
      assertStringIncludes(said, "TRUNCATED");
      assertStringIncludes(said, "NOT run");
      // 2. THE MODEL CAN ACT ON IT: the tool it is about, the characters that arrived, the parser's own
      // words and the `finish_reason` that explains them.
      assertStringIncludes(said, asked[i][0]);
      assertStringIncludes(said, String(asked[i][1].length));
      assertStringIncludes(said, parserSaid(asked[i][1]));
      assertStringIncludes(said, "length");
    });
    // The assistant message goes back on this wire UNTOUCHED (`toMessages` passes `tool_calls` through), so
    // its `arguments` has to be JSON a provider will accept — the one thing the truncated string cannot be.
    const assistant = second.messages.find((m) => Array.isArray(m.tool_calls));
    assert(assistant, "the truncated turn is replayed");
    for (const tc of assistant.tool_calls) {
      assert(typeof JSON.parse(tc.function.arguments) === "object", "the wire carries JSON again");
    }
  } finally {
    await rollout.close();
    await s.stop();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
