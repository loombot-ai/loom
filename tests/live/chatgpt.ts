// THE ONE COMMAND THAT FINISHES THIS PROVIDER, and the only thing the stub suite cannot prove: what the
// real endpoint answers.
//
// `tests/chatgpt_provider_test.ts` drives a fake endpoint that speaks the shape read out of Codex CLI, so
// it can prove the request, the parse and the three error mappings — and it can prove nothing about
// `chatgpt.com`, because that endpoint is not documented for third parties and nobody has held a
// subscription on this machine. This file is what closes that gap in one run:
//
//     codex login                                          # once, with a ChatGPT plan
//     LOOM_LIVE_CHATGPT=gpt-5.1-codex deno task test:live:chatgpt
//
// WHAT IT ANSWERS, in order: which sign-in this machine holds (file, plan, expiry — never the token), a
// plain text turn, a tool call, and — needing no subscription at all — that a bogus token comes back as
// the CHANNEL sentence rather than as a loom fault.
//
// NOT IN THE DEFAULT SUITE: the file is not named `*_test.ts` (`tools/run_tests.ts` runs `deno test -A
// --parallel` and picks up neither this nor the other two live files), and every test is `ignore`d unless
// `LOOM_LIVE_CHATGPT` names a model. A subscription in the keychain is not consent.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  ChatgptProvider,
  CODEX_HOME_VAR,
  codexAuthPath,
  readCodexAuth,
} from "../../loom/providers/chatgpt.ts";
import { withEnvWindow } from "../fixtures/env_window.ts";
import { removeScratchAtEnd, scratchDir } from "../fixtures/scratch.ts";
import type { ChatMessage } from "../../loom/providers/types.ts";

const model = Deno.env.get("LOOM_LIVE_CHATGPT");
const user = (content: string): ChatMessage => ({ role: "user", content });

/** What the owner reads first: which file was read, which plan, how long it lasts — never the token. */
Deno.test({
  name: "chatgpt live: the sign-in this machine holds",
  ignore: !model,
  fn() {
    const path = codexAuthPath();
    const auth = readCodexAuth({ path });
    const left = auth.expMs === undefined
      ? "no `exp` claim (an opaque token)"
      : new Date(auth.expMs).toISOString();
    console.log(
      [
        "  file        " + path,
        "  plan        " + (auth.plan ?? "(the id_token names none)"),
        "  account     " + (auth.accountId ?? "(none)"),
        "  expires     " + left,
        "  refresh     " + (auth.refreshToken ? "present, deliberately unused" : "absent"),
      ].join("\n"),
    );
    assert(auth.accessToken.length > 0);
  },
});

Deno.test({
  name: "chatgpt live: a text turn comes back through the real endpoint",
  ignore: !model,
  async fn() {
    const provider = new ChatgptProvider(model!);
    const turn = await provider.generate([user("Reply with the single word READY.")], []);
    console.log("  text   " + JSON.stringify(turn.text.slice(0, 300)));
    console.log("  usage  " + JSON.stringify(turn.usage));
    assert(turn.text.trim().length > 0, "the endpoint answered with no text");
    assertEquals(turn.toolCalls, [], "no tool was offered, so no call should come back");
  },
});

Deno.test({
  name: "chatgpt live: a tool call comes back, and its arguments parse",
  ignore: !model,
  async fn() {
    const provider = new ChatgptProvider(model!);
    const turn = await provider.generate(
      [user("Use the repl_run tool to evaluate 1+1. Do not answer in prose.")],
      [{
        name: "repl_run",
        description: "Run JavaScript in a persistent repl; the value of `return` is the result.",
        parameters: {
          type: "object",
          properties: { code: { type: "string" } },
          required: ["code"],
        },
      }],
    );
    console.log("  text   " + JSON.stringify(turn.text.slice(0, 200)));
    console.log("  calls  " + JSON.stringify(turn.toolCalls).slice(0, 500));
    assert(turn.toolCalls.length > 0, "the model was asked for a tool call and made none");
    const call = turn.toolCalls[0];
    assertEquals(call.name, "repl_run");
    assert(call.id.length > 0, "a call with no id cannot be answered");
    assert(!call.unparsed, "the call's arguments did not parse: " + JSON.stringify(call.unparsed));
    assertEquals(typeof call.arguments.code, "string");
  },
});

Deno.test({
  name:
    "chatgpt live: a bogus token is the CHANNEL's refusal, not a loom fault (needs no subscription)",
  ignore: !model,
  async fn() {
    // THE MAPPING, AGAINST THE REAL SERVICE — the one test here that would also run before the owner
    // subscribes, because a token the endpoint has never seen exercises the 401/403 path itself.
    const dir = await scratchDir("loom-live-chatgpt-");
    try {
      await Deno.writeTextFile(
        dir + "/auth.json",
        JSON.stringify({
          auth_mode: "chatgpt",
          tokens: { access_token: "bogus-token-for-the-401-path", account_id: "acct-bogus" },
        }),
      );
      // The bogus file is reached the way a person's is: through `CODEX_HOME`.
      const e = await withEnvWindow([CODEX_HOME_VAR], () => {
        Deno.env.set(CODEX_HOME_VAR, dir);
        return new ChatgptProvider(model!).generate([user("hi")], []).then(
          () => undefined,
          (err: Error) => err,
        );
      });
      assert(e, "a bogus token was accepted, which should be impossible");
      console.log("  refused with: " + e.message);
      assertStringIncludes(e.message, "ChatGPT subscription channel refused this token");
      assertStringIncludes(e.message, "codex login");
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

removeScratchAtEnd();
