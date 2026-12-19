// The ChatGPT-subscription provider (`loom/providers/chatgpt.ts`) END TO END against a local endpoint that
// speaks the documented shape, driven by a fake `auth.json`.
//
// THE OWNER HAS NO SUBSCRIPTION YET, so the one half nothing here can prove is the real endpoint's own
// answer — `chatgpt.com/backend-api/codex/responses` is undocumented for third parties and this file has
// never spoken to it. What IS proven, and each with the mutation that falsifies it named beside it:
//
//   - the token file is READ, at call time, and the request carries it in the header and NOWHERE else
//     (mutation: cache the token in a field, or copy it into the body → the "nowhere else" test goes red);
//   - the sentence for a missing sign-in names the file and `codex login` (mutation: a bare `Error` with
//     the path only → red);
//   - an expired token is refused BEFORE the request (mutation: delete the `exp` check → the fake server
//     sees a request and the test goes red);
//   - the request loombot builds — the body, the headers, the flat tool schema, the function_call/
//     function_call_output pairing (mutation: send the chat-completions `{type, function}` tool wrapper, or
//     a `tool` message instead of a `function_call_output` item → red);
//   - the streaming parse: text deltas, a tool call assembled from its argument deltas, usage
//     (mutation: read `response.output_item.done` alone and drop the delta fallback → red);
//   - 401 / 429 / 5xx map to three sentences that say whose fault each is and name the fallback
//     (mutation: `throw new Error("provider error: " + status)` → red);
//   - no file, no provider — at BUILD time, and never in the form's menu (mutation: add `chatgpt` to
//     `PROVIDER_OFFERED_PROTOCOLS` → red).
import {
  assert,
  assertEquals,
  assertMatch,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  assembleResponse,
  AUTH_FILE_NAME,
  ChatgptError,
  type ChatgptOptions,
  ChatgptProvider,
  CODEX_HOME_VAR,
  codexAuthPath,
  DEFAULT_MAX_TOKENS,
  expiryProblem,
  jwtClaims,
  parseCodexAuth,
  parseEvent,
  readCodexAuth,
  toResponsesInput,
} from "../loom/providers/chatgpt.ts";
import {
  CHATGPT_URL,
  PROTOCOL_SERVICES,
  PROVIDER_OFFERED_PROTOCOLS,
  PROVIDER_PROTOCOLS,
} from "../loom/providers/config.ts";
import { makeProvider, splitChatgptSpec } from "../loom/providers/factory.ts";
import type { ChatMessage } from "../loom/providers/types.ts";
import { UsageError } from "../loom/usage_error.ts";
import { withEnvWindow } from "./fixtures/env_window.ts";
import { FAST_RATE, onFakeClock } from "./fixtures/fake_clock.ts";
import { basename, dirname } from "@std/path";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

// deno-lint-ignore no-explicit-any
type Json = Record<string, any>;

const TOKEN = "eyJhbGciOiJSUzI1NiJ9.eyJleHAiOjQ4MDAwMDAwMDB9.c2lnbmF0dXJl";
const ACCOUNT = "5b1f0f4e-0000-4000-8000-000000000000";

/** A JWT-shaped string with `claims` as its payload — the shape Codex CLI's `access_token` has. */
function jwt(claims: Json): string {
  const b64 = btoa(JSON.stringify(claims)).replace(/\+/g, "-").replace(/\//g, "_")
    .replace(/=+$/, "");
  return "eyJhbGciOiJSUzI1NiJ9." + b64 + ".c2lnbmF0dXJl";
}

/** `auth.json` as Codex CLI writes it (`codex-rs/login/src/auth/storage.rs` `AuthDotJson`). */
function authJson(o: { exp?: number; token?: string; apiKeyOnly?: boolean } = {}): string {
  if (o.apiKeyOnly) {
    return JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "sk-test", tokens: null });
  }
  return JSON.stringify({
    auth_mode: "chatgpt",
    OPENAI_API_KEY: null,
    tokens: {
      id_token: jwt({
        email: "owner@example.com",
        "https://api.openai.com/auth": { chatgpt_plan_type: "plus", chatgpt_account_id: ACCOUNT },
      }),
      access_token: o.token ?? jwt({ exp: o.exp ?? Math.floor(Date.now() / 1000) + 3600 }),
      refresh_token: "rt-1",
      account_id: ACCOUNT,
    },
    last_refresh: "2026-11-06T02:00:00Z",
  });
}

/** A directory with one written credential file, and the path to it. */
async function signedIn(o: Parameters<typeof authJson>[0] = {}): Promise<string> {
  const dir = await scratchDir("loom-codex-");
  const path = dir + "/" + AUTH_FILE_NAME;
  await Deno.writeTextFile(path, authJson(o));
  return path;
}

/** A credential file that is NOT there: the same directory, no `auth.json`. */
async function signedOut(): Promise<string> {
  return (await scratchDir("loom-codex-")) + "/" + AUTH_FILE_NAME;
}

// ── the fake endpoint ───────────────────────────────────────────────────────────────────────────

interface CodexServer {
  url: string;
  paths: string[];
  headers: Headers[];
  bodies: Json[];
  /** The raw request text of each request, for "the token is in the header and nowhere else". */
  raw: string[];
  close(): Promise<void>;
}

/** One SSE frame, `event:` and `data:` as the endpoint frames them. */
function frame(type: string, payload: Json): string {
  return "event: " + type + "\ndata: " + JSON.stringify({ type, ...payload }) + "\n\n";
}

type Answer = { frames: string[] } | { status: number; body: Json };

/** A local endpoint that answers from `script(n, body)`; `n` is 0-based. */
function fakeCodex(script: (n: number, body: Json) => Answer): CodexServer {
  const paths: string[] = [];
  const headers: Headers[] = [];
  const bodies: Json[] = [];
  const raw: string[] = [];
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const text = await req.text();
    raw.push(text);
    const body = text ? JSON.parse(text) : {};
    paths.push(new URL(req.url).pathname);
    headers.push(req.headers);
    bodies.push(body);
    const answer = script(bodies.length - 1, body);
    if ("status" in answer) return Response.json(answer.body, { status: answer.status });
    return new Response(answer.frames.join(""), {
      headers: { "content-type": "text/event-stream" },
    });
  });
  return {
    url: "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port,
    paths,
    headers,
    bodies,
    raw,
    close: () => server.shutdown(),
  };
}

/** A healthy answer: one assistant message said `text`, optionally a tool call after it. */
function healthy(text = "hello from the plan", tool = false): Answer {
  const frames = [
    frame("response.created", { response: { id: "resp_1" } }),
    frame("response.output_item.added", {
      output_index: 0,
      item: { type: "message", role: "assistant", content: [] },
    }),
    frame("response.output_text.delta", { output_index: 0, item_id: "msg_1", delta: text }),
    frame("response.output_item.done", {
      output_index: 0,
      item: { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
    }),
  ];
  if (tool) {
    frames.push(
      frame("response.output_item.added", {
        output_index: 1,
        item: {
          type: "function_call",
          id: "fc_1",
          call_id: "call_9",
          name: "repl_run",
          arguments: "",
        },
      }),
      frame("response.function_call_arguments.delta", {
        output_index: 1,
        item_id: "fc_1",
        delta: '{"code":',
      }),
      frame("response.function_call_arguments.delta", {
        output_index: 1,
        item_id: "fc_1",
        delta: '"1+1"}',
      }),
      // The `.done` item of a real answer carries the whole arguments string; this one deliberately does
      // not, so the DELTA fallback is what the test exercises.
      frame("response.output_item.done", {
        output_index: 1,
        item: { type: "function_call", id: "fc_1", call_id: "call_9", name: "repl_run" },
      }),
    );
  }
  frames.push(frame("response.completed", {
    response: {
      id: "resp_1",
      usage: { input_tokens: 12, output_tokens: 7, input_tokens_details: { cached_tokens: 4 } },
    },
  }));
  return { frames };
}

/** A provider built the way a person's is: `$CODEX_HOME` names the directory of `authPath` (an
 * `auth.json`), set only for the construction, which is where the provider resolves the path it keeps. The
 * variable is process-wide, so it is set inside `withEnvWindow`, and the window is what makes this async. */
function built(model: string, authPath: string, o: ChatgptOptions = {}): Promise<ChatgptProvider> {
  assertEquals(basename(authPath), AUTH_FILE_NAME);
  return withEnvWindow([CODEX_HOME_VAR], () => {
    Deno.env.set(CODEX_HOME_VAR, dirname(authPath));
    return new ChatgptProvider(model, o);
  });
}

/** A provider aimed at `srv`, reading the credential file at `authPath`. Its retry budget is the shipped
 * `ATTEMPTS`, so a test that reaches a retry runs on a fake clock (`onFakeClock`) at FAST_RATE: these calls
 * have no bound but the backoff itself, so the shipped ladder (about a minute) replays in about 60 ms. */
function aimed(srv: CodexServer, authPath: string, o: ChatgptOptions = {}) {
  return built("gpt-5.1-codex", authPath, { baseUrl: srv.url, ...o });
}

const user = (content: unknown): ChatMessage => ({ role: "user", content });

// ── the token file ─────────────────────────────────────────────────────────────────────────────

Deno.test("auth.json: Codex CLI's documented shape is read, and the fields this provider needs come out of it", async () => {
  // MUTATION: read the token from the file's top level (or from `OPENAI_API_KEY`) and this is a `UsageError`
  // instead of a token — which is exactly the mistake an API-key-shaped file would hide.
  const path = await signedIn();
  const auth = readCodexAuth({ path });
  assertEquals(auth.accessToken, jwt({ exp: (auth.expMs ?? 0) / 1000 }));
  assertEquals(auth.accountId, ACCOUNT);
  assertEquals(auth.plan, "plus");
  assertEquals(auth.path, path);
  assert(auth.expMs !== undefined && auth.expMs > Date.now(), "the token's `exp` was not read");
  // The file's own words, parsed without touching the disk — the same function `readCodexAuth` uses.
  assertEquals(parseCodexAuth(authJson(), "/nowhere/auth.json").refreshToken, "rt-1");
});

Deno.test("auth.json: no file, no sign-in, and the sentence names the file and `codex login`", async () => {
  // MUTATION: `throw new Error(path + ": not found")` — true, useless, and the person is left guessing at
  // a command they have never heard of. The card asks for a sentence a person can act on.
  const path = await signedOut();
  const missing = assertThrows(() => readCodexAuth({ path }), UsageError);
  assertStringIncludes(missing.message, "codex login");
  assertStringIncludes(missing.message, path);
  assertStringIncludes(missing.message, "ChatGPT plan");

  // AN API-KEY-MODE FILE IS NOT A SIGN-IN, and it says so by name rather than spending the metered key on
  // an endpoint it was never meant for.
  const keyOnly = await scratchDir("loom-codex-");
  const keyPath = keyOnly + "/" + AUTH_FILE_NAME;
  await Deno.writeTextFile(keyPath, authJson({ apiKeyOnly: true }));
  const noTokens = assertThrows(() => readCodexAuth({ path: keyPath }), UsageError);
  assertStringIncludes(noTokens.message, "holds an API key, not a ChatGPT sign-in");

  // A FILE THAT IS NOT JSON names the file and what the parser said, and still says what to run.
  const broken = await scratchDir("loom-codex-");
  const brokenPath = broken + "/" + AUTH_FILE_NAME;
  await Deno.writeTextFile(brokenPath, "{ not json");
  const unreadable = assertThrows(() => readCodexAuth({ path: brokenPath }), UsageError);
  assertStringIncludes(unreadable.message, brokenPath);
  assertStringIncludes(unreadable.message, "codex login");
});

Deno.test("auth.json: $CODEX_HOME wins over ~/.codex, and the default is ~/.codex/auth.json", () => {
  // MUTATION: hard-code `~/.codex` and a machine that moved its credential file is a machine loom cannot
  // sign in on, with a sentence naming a file that is not the one Codex uses.
  assertEquals(
    codexAuthPath({ home: "/home/x", env: (k) => (k === "CODEX_HOME" ? "/opt/codex" : undefined) }),
    "/opt/codex/auth.json",
  );
  assertEquals(
    codexAuthPath({ home: "/home/x", env: () => undefined }),
    "/home/x/.codex/auth.json",
  );
  // NO HOME IS NAMED AS NO HOME, rather than guessed (`home.ts`).
  const none = assertThrows(() => codexAuthPath({ home: null, env: () => undefined }), UsageError);
  assertStringIncludes(none.message, "CODEX_HOME");
});

Deno.test("an EXPIRED token is refused before a request; a fresh one and an opaque one are not", async () => {
  // MUTATION: delete `expiryProblem` (or its call in `generate`) and the fake server below is asked a
  // question whose answer is a 401 — the provider that "401s an hour in", which is what this card refuses.
  const now = Date.now();
  const expired = await signedIn({ exp: Math.floor(now / 1000) - 60 });
  const srv = fakeCodex(() => healthy());
  try {
    const rejected = await assertRejects(
      async () => await (await aimed(srv, expired)).generate([user("hi")], []),
      UsageError,
    );
    assertStringIncludes(rejected.message, "expired at");
    assertStringIncludes(rejected.message, "codex login");
    assertStringIncludes(rejected.message, "does not refresh");
    assertEquals(srv.paths.length, 0, "an expired token must not reach the endpoint at all");

    // ⚠ AND THE CONSTRUCTOR REFUSES IT TOO, before a session exists at all.
    await assertRejects(() => aimed(srv, expired), UsageError);

    // A token with an hour left passes, and so does an OPAQUE one: no local `exp` means the endpoint's own
    // 401 is the first honest word about it, which is why that mapping exists as well as this check.
    const fresh = await signedIn();
    assertEquals(expiryProblem(readCodexAuth({ path: fresh }), now), undefined);
    const opaque = parseCodexAuth(
      JSON.stringify({ tokens: { access_token: "at-opaque", account_id: ACCOUNT } }),
      "/x/auth.json",
    );
    assertEquals(opaque.expMs, undefined);
    assertEquals(expiryProblem(opaque, now), undefined);
    assertEquals(jwtClaims("at-opaque"), undefined, "a non-JWT has no claims to read");
  } finally {
    await srv.close();
  }
});

// ── the request ─────────────────────────────────────────────────────────────────────────────────

Deno.test("the transcript becomes `instructions` + a flat item list, with a tool call and its result paired by call_id", () => {
  // MUTATION: keep the chat-completions shapes (a `tool` role message, `tool_calls` on the assistant, a
  // `{type, function}` tool wrapper) and this endpoint refuses every request with a call that has no answer.
  const transcript: ChatMessage[] = [
    { role: "system", content: "SYSTEM PROMPT" },
    user("hi"),
    {
      role: "assistant",
      content: "",
      tool_calls: [{
        id: "call_1",
        type: "function",
        function: { name: "read", arguments: '{"path":"a"}' },
      }],
    },
    { role: "tool", tool_call_id: "call_1", content: "the file" },
    { role: "assistant", content: "let me look" },
  ];
  const { instructions, input } = toResponsesInput(transcript);
  assertEquals(instructions, "SYSTEM PROMPT");
  assertEquals(input, [
    { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
    { type: "function_call", call_id: "call_1", name: "read", arguments: '{"path":"a"}' },
    { type: "function_call_output", call_id: "call_1", output: "the file" },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "let me look" }] },
  ]);

  // AN IMAGE GOES AS A DATA URL, and a DOCUMENT is a statement rather than a part no one has seen this
  // endpoint accept — a refused part would be re-sent, and refused, on every later turn.
  const parts = toResponsesInput([
    user([{ type: "image", media_type: "image/png", data: "QUJD" }]),
    user([{ type: "document", format: "pdf", data: "QQ==", title: "spec" }]),
  ]).input;
  assertEquals((parts[0].content as Json[])[0], {
    type: "input_image",
    image_url: "data:image/png;base64,QUJD",
  });
  assertStringIncludes(String((parts[1].content as Json[])[0].text), "was not sent");

  // A MESSAGE WITH NOTHING IN IT still says something: an empty part is a 400 on OpenAI's own API.
  assertEquals((toResponsesInput([user("")]).input[0].content as Json[])[0], {
    type: "input_text",
    text: "(empty message)",
  });
});

Deno.test("the request loombot builds: the endpoint, the headers and the body, as the reference client shapes them", async () => {
  // MUTATION: any of the four things this test asserts — the path, the bearer header, `store: false`, the
  // flat tool schema — is a 400 or a 401 from the real endpoint, which is why they are pinned here.
  const authPath = await signedIn();
  const srv = fakeCodex(() => healthy());
  try {
    const provider = await aimed(srv, authPath);
    const turn = await provider.generate(
      [
        { role: "system", content: "SYSTEM PROMPT" },
        user("hi"),
        {
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "read", arguments: '{"path":"a"}' },
            },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: "the file" },
      ],
      [{ name: "read", description: "read a file", parameters: { type: "object" } }],
    );

    assertEquals(srv.paths, ["/responses"], "the path under the base URL");
    const h = srv.headers[0];
    assertEquals(h.get("authorization"), "Bearer " + readCodexAuth({ path: authPath }).accessToken);
    assertEquals(h.get("chatgpt-account-id"), ACCOUNT);
    assertEquals(h.get("originator"), "codex_cli_rs");
    // One random id per provider (`crypto.randomUUID`); the leak test below pins that it is stable.
    assertMatch(
      h.get("session_id") ?? "",
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    assertEquals(h.get("content-type"), "application/json");
    assertEquals(h.get("accept"), "text/event-stream");

    const body = srv.bodies[0];
    assertEquals(body.model, "gpt-5.1-codex");
    assertEquals(body.stream, true);
    assertEquals(
      body.store,
      false,
      "this endpoint keeps no responses; the history rides in `input`",
    );
    assertEquals(body.include, []);
    assertEquals(body.tool_choice, "auto");
    assertEquals(body.parallel_tool_calls, false);
    assertEquals(body.instructions, "SYSTEM PROMPT");
    assertEquals(body.max_output_tokens, DEFAULT_MAX_TOKENS);
    assertEquals(body.tools, [
      {
        type: "function",
        name: "read",
        description: "read a file",
        parameters: { type: "object" },
      },
    ]);
    assertEquals(body.input[0], {
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: "hi" }],
    });
    assertEquals(body.input[1].type, "function_call");
    assertEquals(body.input[2], {
      type: "function_call_output",
      call_id: "call_1",
      output: "the file",
    });

    // AND THE ANSWER IS ONE TURN: the text, the usage (with the cache read separated) and no tool call.
    assertEquals(turn.text, "hello from the plan");
    assertEquals(turn.toolCalls, []);
    assertEquals(turn.usage, { input: 12, output: 7, cacheRead: 4 });
  } finally {
    await srv.close();
  }
});

Deno.test("the endpoint named by the protocol is Codex CLI's, and `@URL` is what a stub or a proxy uses", async () => {
  // MUTATION: default to `https://api.openai.com/v1` (the obvious guess) and every request is a 404 from a
  // service that does not have this route. The path is the adapter's and is not part of the constant.
  assertEquals(CHATGPT_URL, "https://chatgpt.com/backend-api/codex");
  const authPath = await signedIn();
  assertEquals((await built("m", authPath)).url, CHATGPT_URL + "/responses");
  assertEquals(
    (await built("m", authPath, { baseUrl: "http://127.0.0.1:9/v1/" })).url,
    "http://127.0.0.1:9/v1/responses",
    "a trailing slash on an override does not double it",
  );
});

// ── the stream ─────────────────────────────────────────────────────────────────────────────────

Deno.test("the streaming parse: text deltas, a tool call from its argument deltas, and the terminal event", async () => {
  // MUTATION: trust only `response.output_item.done` and the arguments string of the call below is `""`,
  // so the tool runs on nothing; trust only the deltas and a stream that sends whole items says nothing.
  const srv = fakeCodex(() => healthy("hello", true));
  const authPath = await signedIn();
  try {
    const turn = await (await aimed(srv, authPath)).generate([user("hi")], []);
    assertEquals(turn.text, "hello");
    assertEquals(turn.toolCalls, [
      { id: "call_9", name: "repl_run", arguments: { code: "1+1" } },
    ]);
    assertEquals(turn.usage, { input: 12, output: 7, cacheRead: 4 });
  } finally {
    await srv.close();
  }

  // A STREAM THAT ENDS WITHOUT ITS TERMINAL EVENT is a dropped connection, retried rather than believed.
  const frames = (async function* () {
    yield { event: "response.created", data: JSON.stringify({ type: "response.created" }) };
  })();
  await assertRejects(() => assembleResponse(frames), Error, "dropped connection");

  // AND NO EVENTS AT ALL names the protocol rather than answering an empty turn.
  await assertRejects(
    () => assembleResponse((async function* () {})()),
    Error,
    "no stream events",
  );
});

Deno.test("a mid-stream `response.failed` is classified by its code, exactly like a status before the stream", async () => {
  // MUTATION: read only the HTTP status and an error that arrives INSIDE the stream (the shape the endpoint
  // uses for a rate limit hit mid-answer) becomes an unclassified "error".
  const frames = (async function* () {
    yield { event: "response.created", data: JSON.stringify({ type: "response.created" }) };
    yield {
      event: "response.failed",
      data: JSON.stringify({
        type: "response.failed",
        response: { error: { code: "rate_limit_exceeded", message: "slow down" } },
      }),
    };
  })();
  const e = await assertRejects(() => assembleResponse(frames), ChatgptError);
  assertEquals(e.type, "rate_limit_exceeded");
  assertEquals(e.status, undefined, "no HTTP status: the stream had already started");
});

Deno.test("parseEvent reads the framing, CRLF and all, and ignores what is not data", () => {
  assertEquals(parseEvent('event: x\r\ndata: {"a":1}\r\n'), { event: "x", data: '{"a":1}' });
  assertEquals(parseEvent(": keep-alive"), undefined);
  assertEquals(parseEvent("data: one\ndata: two"), { event: "message", data: "one\ntwo" });
});

// ── the three failures ──────────────────────────────────────────────────────────────────────────

async function refusal(status: number, body: Json) {
  const authPath = await signedIn();
  const srv = fakeCodex(() => ({ status, body }));
  try {
    const p = await aimed(srv, authPath);
    // A 429 and a 5xx are retried, the SHIPPED budget of them, on the fake clock.
    const { value } = await onFakeClock(
      () => assertRejects(async () => await p.generate([user("hi")], []), Error),
      FAST_RATE,
    );
    return value;
  } finally {
    await srv.close();
  }
}

Deno.test("a 401 is a sign-in that expired, said so: the channel, `codex login`, and the API-key fallback", async () => {
  // MUTATION: `provider error: 401` — the person reads it as loom being broken, which is this card's own
  // named risk.
  const e = await refusal(401, { error: { code: "token_expired", message: "token expired" } });
  assertStringIncludes(e.message, "ChatGPT subscription channel refused this token");
  assertStringIncludes(e.message, "not a loom fault");
  assertStringIncludes(e.message, "codex login");
  assertStringIncludes(e.message, "OPENAI_API_KEY");
});

Deno.test("a 429 is the plan's own allowance, said so, and not retried into a wall", async () => {
  // MUTATION: fold 429 into the generic HTTP branch and a person waits for ten backoffs to learn the plan
  // has an allowance rather than loom having a bug.
  const e = await refusal(429, {
    error: { code: "rate_limit_exceeded", message: "Too many requests" },
  });
  assertStringIncludes(e.message, "rate-limited right now");
  assertStringIncludes(e.message, "subscription's own allowance");
  assertStringIncludes(e.message, "API key");
});

Deno.test("a 5xx is their side, said so, and names the undocumented endpoint as the thing that changed", async () => {
  const e = await refusal(503, { error: { message: "upstream unavailable" } });
  assertStringIncludes(e.message, "ChatGPT backend failed");
  assertStringIncludes(e.message, "not loom's");
  assertStringIncludes(e.message, "API key");
});

// ── the secret ─────────────────────────────────────────────────────────────────────────────────

Deno.test("the token is in the Authorization header and NOWHERE else: not the body, not a log line, not an error", async () => {
  // THE CARD'S OWN ASSERTION, and it is a grep over the BYTES rather than a promise: what the endpoint
  // received, what the provider printed, and what a person would read on the error page.
  // A FIXED token, so the greps below look for one known string rather than for whatever a JWT builder
  // happened to make.
  const authPath = await signedIn({ token: TOKEN });
  const token = TOKEN;
  assertEquals(readCodexAuth({ path: authPath }).accessToken, token);
  const said: string[] = [];
  const realLog = console.log;
  const realError = console.error;
  const realWarn = console.warn;
  const capture = (...args: unknown[]) => void said.push(args.map(String).join(" "));
  const srv = fakeCodex((n) =>
    n === 0
      ? healthy()
      : n === 1
      ? { status: 401, body: { error: { message: "token expired" } } }
      : { status: 429, body: { error: { message: "slow" } } }
  );
  try {
    console.log = console.error = console.warn = capture;
    // ONE provider, a good turn and every failure path that can compose a sentence.
    const one = await aimed(srv, authPath);
    await one.generate([user("hi")], []);
    await assertRejects(
      async () => await one.generate([user("hi")], []),
      Error,
      "refused this token",
    );
    // A 429 WITH A RETRY, so `retry.ts`'s announcement — the one line this provider can ever print — is
    // in the capture rather than the greps below running over an empty list.
    // The shipped budget, on a fake clock at FAST_RATE (no watchdog here); what it said on stderr joins `said`.
    // Both providers are built (their env window taken) before the clock starts.
    const two = await aimed(srv, authPath);
    const unreachable = await aimed(srv, authPath, { baseUrl: "http://127.0.0.1:1" });
    const { lines } = await onFakeClock(async () => {
      await assertRejects(
        async () => await two.generate([user("hi")], []),
        Error,
        "rate-limited",
      );
      await assertRejects(
        async () => await unreachable.generate([user("hi")], []),
        Error,
        "could not reach",
      );
    }, FAST_RATE);
    said.push(...lines);
  } finally {
    console.log = realLog;
    console.error = realError;
    console.warn = realWarn;
    await srv.close();
  }
  // THE REQUEST: the header has it, and the bytes of the body do not.
  assertEquals(srv.headers[0].get("authorization"), "Bearer " + token);
  for (const body of srv.raw) {
    assert(!body.includes(token), "the token reached the request BODY: " + body.slice(0, 200));
  }
  // NOTHING PRINTED carries it either — and nothing printed is empty, so this test would notice a provider
  // that had stopped saying anything at all.
  for (const line of said) assert(!line.includes(token), "a log line carried the token: " + line);
  // AND THE PROVIDER HOLDS THE PATH, NEVER THE BYTES: the one thing it exposes about its credential is
  // where it read it, so no crash dump and no `console.log` of a provider can print the secret.
  // ONE session id per provider: `one`'s two requests carry the same, and `two`'s is another.
  const ids = srv.headers.map((h) => h.get("session_id"));
  assertEquals(ids[0], ids[1], "one provider, one session id");
  assert(ids[0] !== ids[2], "a second provider is a second session");
  const provider = await aimed(srv, authPath);
  assertEquals(provider.authPath, authPath);
  assert(
    !JSON.stringify(provider).includes(token),
    "a serialisation of the provider carried the token",
  );
  assert(said.length >= 1, "a retry announced itself, so the greps below have a line to judge");
});

// ── offered, and what makes offering it safe ──────────────────────────────────────────────────

Deno.test("chatgpt is a protocol a FILE may hold AND a FORM offers, with no service presets", () => {
  // **THIS TEST SAID THE OPPOSITE FOR ONE DAY, AND THE REASON IT CHANGED IS THE CARD'S OWN ARGUMENT.**
  // `chatgpt` was excluded because putting the row on the form would offer a model whose first call could
  // fail against an endpoint nobody promises. What made that acceptable is not a change of mind about the
  // endpoint: it is that the form now ANSWERS ABOUT THE SIGN-IN FIRST (`loombot/codex_signin.ts`, and the
  // block `client/panel.js` swaps in for chatgpt's two credential fields). So the row cannot be offered into
  // a call that was never going to work - a person sees "not signed in" and a press BEFORE they save, which
  // is the state Codex CLI itself would be in. MUTATION: take the sign-in block out of the form and this row
  // goes back to being a lie, which `tests/loombot_provider_page_test.ts` holds from the other side.
  assert(
    (PROVIDER_PROTOCOLS as readonly string[]).includes("chatgpt"),
    "an entry's `protocol` may say chatgpt",
  );
  assert(
    (PROVIDER_OFFERED_PROTOCOLS as readonly string[]).includes("chatgpt"),
    "and the form offers it: the sign-in block is what made that safe",
  );
  assertEquals(PROTOCOL_SERVICES.chatgpt, [], "a subscription is not a service");
});

Deno.test("no token file, no provider: the factory refuses at BUILD time, naming `codex login`", () =>
  // MUTATION: build the provider anyway and the session starts, asks, and dies on its first request — the
  // worst of both, because the person is already typing.
  withEnvWindow(["CODEX_HOME"], async () => {
    const dir = await scratchDir("loom-codex-home-");
    Deno.env.set("CODEX_HOME", dir);
    const refused = await assertRejects(
      async () => await makeProvider("chatgpt:gpt-5.1-codex"),
      UsageError,
    );
    assertStringIncludes(refused.message, "codex login");
    assertStringIncludes(refused.message, dir + "/" + AUTH_FILE_NAME);

    // AND WITH A FILE IT BUILDS, pointed at the protocol's own endpoint — the whole point of the prefix.
    await Deno.writeTextFile(dir + "/" + AUTH_FILE_NAME, authJson());
    const built = await makeProvider("chatgpt:gpt-5.1-codex");
    assert(built instanceof ChatgptProvider);
    assertEquals(built.url, CHATGPT_URL + "/responses");
    // OpenAI's own limits, quoted from `attachment_limits.ts`: this IS their endpoint.
    assertEquals(built.attachmentLimits.provider, "OpenAI-compatible endpoint");
    assertEquals(built.attachmentLimits.image.bytes, 20_000_000);
  }));

Deno.test("the spec: MODEL is required, @URL is optional and is the base URL, and half a spec is refused", async () => {
  // MUTATION: share `splitAnthropicSpec` verbatim and the refusal on an empty model names `anthropic:` —
  // a person typing `chatgpt:` is told to write `anthropic:MODEL`, which sends them somewhere else.
  assertEquals(splitChatgptSpec("gpt-5.1-codex"), { model: "gpt-5.1-codex", baseUrl: "" });
  assertEquals(splitChatgptSpec("m@http://x/v1"), { model: "m", baseUrl: "http://x/v1" });
  const noModel = assertThrows(() => splitChatgptSpec(""), UsageError);
  assertStringIncludes(noModel.message, "chatgpt:MODEL");
  const noUrl = assertThrows(() => splitChatgptSpec("m@"), UsageError);
  assertStringIncludes(noUrl.message, "nothing after the '@'");
  await assertRejects(async () => await makeProvider("chatgpt:"), UsageError);
});

// ── the boundary, as a walk rather than a promise ────────────────────────────────────────────────

Deno.test("exactly ONE file in the product tree reads the codex credential file", async () => {
  // THE INVARIANT §2 OF THE DESIGN RESTS ON, and the reason it is a WALK rather than a comment: the path
  // is assembled from `$CODEX_HOME` (or `~` + ".codex") and a literal, so a grep for
  // `readTextFile.*auth.json` finds nothing at all — the reader is a function, and a second one added
  // later would look exactly like the first.
  //
  // So the rule is stated the way a reader would break it: A FILE THAT BOTH NAMES THE CREDENTIAL and READS
  // FROM THE FILESYSTEM. `loombot` earned the first half on 2026-11-06 (`codex_signin.ts` `stat()`s the path
  // to notice the file landing, and asks `codexSignInStatus` for the claims) and must never earn the second.
  // MUTATION: add `Deno.readTextFileSync(codexAuthPath())` to any second module — `loombot/codex_signin.ts` is
  // the tempting one, to answer the plan without a round trip into the adapter, and `config.ts` is the other,
  // to report the plan in `loom providers` — and this test names it.
  //
  // SCOPED TO THE PRODUCT. `tests/` is excluded on purpose: a test legitimately reads every file it likes,
  // and the counterpart of this rule for tests is `codex_login_test.ts`'s "the page only ever sees a path's
  // metadata", which asserts the behaviour rather than the shape.
  const root = new URL("../", import.meta.url);
  const NAMES = /codexAuthPath|readCodexAuth|AUTH_FILE_NAME/;
  // THE READ APIs, and the list grew on 2026-11-06 with the second kind of reader this says is a failure:
  // `Deno.open`/`Deno.readFile` reach the same bytes, and a rule that only knew `readTextFile` would let the
  // next reader through while still reading green.
  const READS = /Deno\.(readTextFile|readTextFileSync|readFile|readFileSync|open|openSync)\s*\(/;
  const readers: string[] = [];
  for (const dir of ["loom", "loombot", "shared"]) {
    // A root this checkout does not have is not a failure of the rule.
    const walk = async (rel: string): Promise<void> => {
      const found: Deno.DirEntry[] = [];
      try {
        for await (const e of Deno.readDir(new URL(rel, root))) found.push(e);
      } catch {
        return;
      }
      for (const e of found) {
        const path = rel + "/" + e.name;
        if (e.isDirectory) {
          if (e.name === "node_modules" || e.name === "vendor" || e.name === "library") continue;
          await walk(path);
        } else if (e.name.endsWith(".ts")) {
          const src = await Deno.readTextFile(new URL(path, root));
          if (NAMES.test(src) && READS.test(src)) readers.push(path);
        }
      }
    };
    await walk(dir);
  }
  assertEquals(
    readers,
    ["loom/providers/chatgpt.ts"],
    "the codex credential file must have exactly one reader — see loom/providers/chatgpt.ts `readCodexAuth`",
  );
});

Deno.test("the sign-in block NAMES the credential and OPENS nothing: its claims come from the one reader", async () => {
  // **THE COMPANION RULE TO THE WALK ABOVE, FOR THE MODULE THAT WAS ADDED AGAINST IT** (2026-11-06).
  // `loombot/codex_signin.ts` is the sign-in block's route: it `stat()`s the path to notice a sign-in landing,
  // and it asks `codexSignInStatus` - which lives beside the ONE reader, in this file's own module - for the
  // plan and the expiry. So it must name no token field and call no file-reading API of its own, and that is
  // asserted on its SOURCE rather than promised in a comment. MUTATION: give it `auth.accessToken` to report
  // a token's length, or `Deno.readFileSync(path)` to "just check it is valid JSON", and this goes red by name.
  const src = await Deno.readTextFile(new URL("../loombot/codex_signin.ts", import.meta.url));
  for (
    const forbidden of ["accessToken", "access_token", "refreshToken", "refresh_token", "id_token"]
  ) {
    assert(
      !src.includes(forbidden),
      "loombot/codex_signin.ts names " + forbidden +
        ": the block shows a plan and an expiry, never a token",
    );
  }
  assert(
    !/Deno\.(readTextFile|readTextFileSync|readFile|readFileSync|open|openSync)\s*\(/.test(src),
    "loombot/codex_signin.ts opens a file: the watch is metadata, and the claims belong to readCodexAuth",
  );
  // AND IT IS THE MODULE THIS FILE IS ABOUT: a scan of a path that does not exist would pass for the same
  // reason a rule over nothing always does.
  assert(
    src.includes("codexAuthPath") && src.includes("codexSignInStatus"),
    "and it is the sign-in route: it stats the path the provider owns and asks it for the state",
  );
});

removeScratchAtEnd();
