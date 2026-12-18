/**
 * The two STREAMING wire protocols, spoken by local servers, so a real provider talks to them through
 * its real SDK: Bedrock `ConverseStream` (AWS event-stream binary framing) and OpenAI-compatible SSE.
 *
 * The Bedrock frames are encoded with `EventStreamCodec` from `@smithy/core/event-streams` — the codec the
 * SDK itself DECODES with — so a frame this file writes is exactly a frame the SDK accepts, prelude CRC,
 * header encoding and message CRC included. Hand-rolling the framing would test the framing.
 *
 * A script is a list of STEPS, each an event (a Converse stream member such as `{contentBlockDelta: …}`,
 * or an OpenAI chunk) or a pause: `{wait: ms}` sleeps, `{hang: true}` holds the connection open and
 * silent until the server closes. That is the whole vocabulary a stall test needs: steady, silent
 * mid-answer, silent before the first event.
 */
import { EventStreamCodec } from "@smithy/core/event-streams";
import http2 from "node:http2";

// deno-lint-ignore no-explicit-any
export type Json = Record<string, any>;
export type Step =
  | Json
  | { wait: number }
  | { hang: true }
  /** The connection dies mid-answer: an HTTP/2 RST (Bedrock), a failed body read (SSE). */
  | { drop: true }
  /** The stream ends cleanly HERE, before its stop event. */
  | { end: true }
  /** Bytes sent as they are (SSE only), for frames the chunk encoder would not write — `event: error`. */
  | { raw: string };

const codec = new EventStreamCodec(
  (bytes: Uint8Array) => new TextDecoder().decode(bytes),
  (text: string) => new TextEncoder().encode(text),
);

/** One Converse stream member (`{messageStart: {...}}`) as an event-stream frame. */
export function converseFrame(event: Json): Uint8Array {
  const [type, payload] = Object.entries(event)[0];
  const exception = /Exception$/.test(type);
  return codec.encode({
    headers: {
      ":message-type": { type: "string", value: exception ? "exception" : "event" },
      [exception ? ":exception-type" : ":event-type"]: { type: "string", value: type },
      ":content-type": { type: "string", value: "application/json" },
    },
    body: new TextEncoder().encode(JSON.stringify(payload)),
  });
}

/** One OpenAI chunk as an SSE `data:` line; the string `"[DONE]"` is the terminator. */
export function sseFrame(chunk: Json | "[DONE]"): Uint8Array {
  return new TextEncoder().encode(
    "data: " + (chunk === "[DONE]" ? "[DONE]" : JSON.stringify(chunk)) + "\n\n",
  );
}

/** A body that plays `steps` through `frame`, honouring waits and hangs, until `closed` resolves. */
function playing(
  steps: Step[],
  frame: (s: Json) => Uint8Array,
  closed: Promise<void>,
  signal: AbortSignal,
  /** Deliver every frame in pieces of this many bytes, a timer tick apart, so a reader sees a frame
   * (and a multi-byte character) split across reads. Undefined: one write per frame. */
  split?: number,
): ReadableStream<Uint8Array> {
  return new ReadableStream({
    async start(ctl) {
      const stop = new Promise<void>((r) =>
        signal.addEventListener("abort", () => r(), { once: true })
      );
      const sleep = (ms: number) =>
        Promise.race([new Promise((r) => setTimeout(r, ms)), stop, closed]);
      try {
        for (const s of steps) {
          if (signal.aborted) break;
          const o: Json = typeof s === "object" ? s : {};
          if ("wait" in o && typeof o.wait === "number") await sleep(o.wait);
          else if ("hang" in o) {
            await Promise.race([stop, closed]);
            break;
          } else if ("drop" in o) {
            // The connection dies mid-body: the client sees its read fail.
            ctl.error(new Error("connection dropped by the fake"));
            return;
          } else if ("end" in o) break;
          else if ("raw" in o) ctl.enqueue(new TextEncoder().encode(o.raw));
          else if (!split) ctl.enqueue(frame(s));
          else {
            const bytes = frame(s);
            for (let i = 0; i < bytes.length; i += split) {
              ctl.enqueue(bytes.slice(i, i + split));
              await sleep(1);
            }
          }
        }
        ctl.close();
      } catch {
        // The client went away mid-play: nothing to deliver it to.
      }
    },
  });
}

/** The framing headers that tell a re-framed body from a re-sent one — what a `malformed` entry keeps. */
function framingOf(headers: Record<string, unknown> | Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (
    const k of ["content-length", "transfer-encoding", "content-encoding", "x-amz-content-sha256"]
  ) {
    const v = headers instanceof Headers ? headers.get(k) : headers[k];
    if (v !== undefined && v !== null) out[k] = String(v);
  }
  return out;
}

/**
 * The body, or the sentence explaining why it is not one — recorded in `malformed` either way. ONE guard
 * for all three servers, so a re-framed request is REPORTED wherever it arrives instead of becoming a 500
 * nobody can read, or (in the http2 handler) an uncaught throw that cancels the whole step.
 */
function bodyOrWhy(
  raw: string,
  path: string,
  framing: Record<string, string>,
  malformed: Json[],
): Json | string {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    malformed.push({ path, framing, head: raw.slice(0, 160) });
    return "fake_streams: the request body was not one JSON document — " + raw.length +
      " bytes, starting " + JSON.stringify(raw.slice(0, 160)) + ", framing " +
      JSON.stringify(framing) +
      ". A retried request is re-framed rather than re-sent; see tests/fixtures/fake_streams.ts.";
  }
}

export interface StreamServer {
  url: string;
  /** Every request body, in arrival order. */
  bodies: Json[];
  /** The request PATHS, in arrival order — which route each request took. */
  paths: string[];
  /**
   * Requests whose body was NOT one JSON document, with the framing that says why. A 400 was answered to
   * each of them, so the ONE test that made the request fails with this in its message — rather than the
   * parse throwing inside an async handler, where Deno reports it against the MODULE and cancels every
   * test in the step (measured 2026-10-02: one retried request, 32 innocent tests, all `cancelled (0ms)`).
   * An AWS-SDK retry re-FRAMES a streamed body rather than re-sending it, which is the known cause.
   */
  malformed: Json[];
  close(): Promise<void>;
}

/**
 * A Bedrock endpoint. `script(n, body)` gives the n-th request's answer: a list of steps for
 * `/converse-stream`, or `{status, type, message}` to refuse it at stream start as the service does
 * (a JSON error body with `x-amzn-errortype`, measured). `/converse` (non-streamed) answers
 * `collapse(steps)` as JSON, which is what the differential test compares against.
 *
 * **A `node:http2` server, NOT `Deno.serve`, and that is load-bearing.** The SDK's H2 handler runs an
 * event stream on an ISOLATED session and calls `session.close()` as soon as the response headers
 * arrive (`@smithy/node-http-handler` 4.12.1, `isEventStream`) — a graceful GOAWAY that a real server
 * honours by finishing the stream in flight. `Deno.serve` does not: measured, it CANCELs the stream
 * (rstCode 8) right after the first buffered frame, so every stream from it ended after one event.
 * httpbin.org and `node:http2`'s own server both finish the stream, and so does Bedrock (the live
 * measurements in `retry.ts` saw 22 s gaps followed by more events).
 */
export async function fakeBedrockStream(
  script: (n: number, body: Json) => Step[] | { status: number; type: string; message: string },
  collapse?: (steps: Step[]) => Json,
): Promise<StreamServer> {
  const bodies: Json[] = [];
  const malformed: Json[] = [];
  const paths: string[] = [];
  let release!: () => void;
  const closed = new Promise<void>((r) => release = r);
  const server = http2.createServer();
  const open = new Set<http2.ServerHttp2Stream>();
  server.on("stream", (stream, headers) => {
    open.add(stream);
    stream.on("close", () => open.delete(stream));
    stream.on("error", () => {});
    const chunks: Uint8Array[] = [];
    stream.on("data", (c: Uint8Array) => chunks.push(c));
    stream.on("end", async () => {
      const raw = new TextDecoder().decode(await new Blob(chunks as BlobPart[]).bytes());
      const path = String(headers[":path"] ?? "");
      const send = (status: number, extra: Record<string, string>, text: string) => {
        // A CLIENT THAT WENT AWAY IS NOT A TEST FAILURE. `respond`/`end` on a stream the SDK destroyed - the
        // known cause is a RETRY abandoning its first attempt - throws from here, and an uncaught throw in
        // this handler is reported against the MODULE and cancels every test in the step. MEASURED
        // 2026-10-02: one such throw took 29 innocent tests in this very file down, all `cancelled (0ms)`.
        try {
          stream.respond({ ":status": status, "content-type": "application/json", ...extra });
          stream.end(text);
        } catch (e) {
          console.error("[fake_streams] a stream the client had already dropped: " + String(e));
        }
      };
      const parsed = bodyOrWhy(raw, path, framingOf(headers), malformed);
      if (typeof parsed === "string") return send(400, {}, JSON.stringify({ message: parsed }));
      const body = parsed;
      bodies.push(body);
      paths.push(path);
      const answer = script(bodies.length - 1, body);
      if (!Array.isArray(answer)) {
        return send(answer.status, {
          "x-amzn-errortype": answer.type + ":http://internal.amazon.com/coral/com.amazon.bedrock/",
        }, JSON.stringify({ message: answer.message }));
      }
      if (!path.endsWith("/converse-stream")) {
        if (!collapse) return send(404, {}, JSON.stringify({ message: "no non-streamed route" }));
        return send(200, {}, JSON.stringify(collapse(answer)));
      }
      stream.respond({ ":status": 200, "content-type": "application/vnd.amazon.eventstream" });
      const gone = new Promise<void>((r) => stream.once("close", () => r()));
      const sleep = (ms: number) =>
        Promise.race([new Promise((r) => setTimeout(r, ms)), gone, closed]);
      for (const step of answer) {
        if (stream.closed || stream.destroyed) return;
        const o = step as Json;
        if (typeof o.wait === "number") await sleep(o.wait);
        else if (o.hang) {
          await Promise.race([gone, closed]);
          break;
        } else if (o.drop) {
          stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR);
          return;
        } else if (o.end) break;
        else stream.write(converseFrame(o));
      }
      if (!stream.closed && !stream.destroyed) stream.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  return {
    url: "http://127.0.0.1:" + port,
    bodies,
    malformed,
    paths,
    close: async () => {
      release();
      for (const s of open) s.close();
      // **THE CONNECTIONS TOO, NOT ONLY THE STREAMS** (2026-12-16). `server.close()` stops LISTENING and waits
      // for every open connection to end by itself; a client that keeps its HTTP/2 session alive (the AWS SDK
      // reuses one) holds the callback forever, so the await below never returned and the file finished with a
      // live server and live sockets behind it. Measured: this file is where the suite's runner dies - "after
      // ~2,000 of 2,554 tests inside ./tests/stream_differential_test.ts", three runs out of six, same 13
      // native frames - and it passes alone in 636 ms, which is the shape of a leak that only bites under load.
      (server as { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

/**
 * An OpenAI-compatible `/chat/completions`. A streamed request (`stream: true`) is answered with the
 * script as SSE, `[DONE]` appended; a non-streamed one with `collapse(steps)` as JSON. A refusal is
 * `{status, message, param?, code?, headers?}`, sent as OpenAI's error body with those headers.
 */
export function fakeOpenAIStream(
  script: (
    n: number,
    body: Json,
  ) =>
    | Step[]
    | {
      status: number;
      message: string;
      param?: string;
      code?: string;
      headers?: Record<string, string>;
    },
  collapse?: (steps: Step[]) => Json,
): StreamServer {
  const bodies: Json[] = [];
  const malformed: Json[] = [];
  const paths: string[] = [];
  let release!: () => void;
  const closed = new Promise<void>((r) => release = r);
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const raw = await req.text();
    const parsed = bodyOrWhy(raw, new URL(req.url).pathname, framingOf(req.headers), malformed);
    if (typeof parsed === "string") {
      return Response.json({ error: { message: parsed } }, { status: 400 });
    }
    const body = parsed;
    bodies.push(body);
    paths.push(new URL(req.url).pathname);
    const answer = script(bodies.length - 1, body);
    if (!Array.isArray(answer)) {
      return Response.json({
        error: {
          message: answer.message,
          type: "invalid_request_error",
          param: answer.param ?? null,
          code: answer.code ?? null,
        },
      }, { status: answer.status, headers: answer.headers });
    }
    if (!body.stream) {
      if (!collapse) return new Response("no non-streamed route in this fake", { status: 404 });
      return Response.json(collapse(answer));
    }
    // As a real server does: the final usage chunk is sent ONLY when the request asked for it
    // (`stream_options.include_usage`) — without it a stream carries no token counts at all.
    const steps: Step[] = body.stream_options?.include_usage
      ? [...answer]
      : answer.filter((st) => !((st as Json).usage && (st as Json).choices?.length === 0));
    if (!steps.some((s) => "hang" in s)) steps.push("[DONE]" as unknown as Json);
    return new Response(
      playing(steps, (s) => sseFrame(s as Json | "[DONE]"), closed, req.signal),
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  return {
    url: "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port + "/v1",
    bodies,
    malformed,
    paths,
    close: () => {
      release();
      return server.shutdown();
    },
  };
}

/** The simplest healthy `ConverseStream` answer — one text block — as a complete HTTP response. */
export function converseTextResponse(text: string): Response {
  const frames = [
    { messageStart: { role: "assistant" } },
    { contentBlockDelta: { contentBlockIndex: 0, delta: { text } } },
    { contentBlockStop: { contentBlockIndex: 0 } },
    { messageStop: { stopReason: "end_turn" } },
    {
      metadata: {
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        metrics: { latencyMs: 1 },
      },
    },
  ].map(converseFrame);
  return new Response(new Blob(frames as BlobPart[]).stream(), {
    headers: { "content-type": "application/vnd.amazon.eventstream" },
  });
}

/** `s` in pieces of `n` characters — at least one piece, so an empty string still makes a delta. */
function pieces(s: string, n: number): string[] {
  if (!s) return [""];
  const out: string[] = [];
  for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n));
  return out;
}

/**
 * A NON-STREAMED Converse response (the JSON body `/converse` returns) as the `ConverseStream` event
 * sequence the service sends for the same answer, every string cut into `n`-character deltas.
 *
 * Written from the WIRE side — what the service sends, as observed live on 2026-09-25 (a reasoning
 * block's `text` delta may be "", the signature arrives as its own delta, a tool call's `id`/`name`/
 * `type` ride `contentBlockStart` and its input arrives as JSON text) — and independently of the
 * adapter's `assembleConverse`, which is the thing the differential test checks against it.
 */
export function converseEvents(res: Json, n = 3): Json[] {
  const ev: Json[] = [{ messageStart: { role: res.output?.message?.role ?? "assistant" } }];
  const content: Json[] = res.output?.message?.content ?? [];
  content.forEach((b, i) => {
    const delta = (d: Json) => ev.push({ contentBlockDelta: { contentBlockIndex: i, delta: d } });
    if (b.toolUse) {
      const { input, ...start } = b.toolUse;
      ev.push({ contentBlockStart: { contentBlockIndex: i, start: { toolUse: start } } });
      for (const p of pieces(JSON.stringify(input), n)) delta({ toolUse: { input: p } });
    } else if (b.reasoningContent?.redactedContent !== undefined) {
      delta({ reasoningContent: { redactedContent: b.reasoningContent.redactedContent } });
    } else if (b.reasoningContent) {
      const r = b.reasoningContent.reasoningText ?? {};
      for (const p of pieces(r.text ?? "", n)) delta({ reasoningContent: { text: p } });
      if (r.signature) delta({ reasoningContent: { signature: r.signature } });
    } else if (b.text !== undefined) {
      for (const p of pieces(b.text, n)) delta({ text: p });
    }
    ev.push({ contentBlockStop: { contentBlockIndex: i } });
  });
  ev.push({
    messageStop: {
      stopReason: res.stopReason,
      ...(res.additionalModelResponseFields
        ? { additionalModelResponseFields: res.additionalModelResponseFields }
        : {}),
    },
  });
  ev.push({ metadata: { usage: res.usage, ...(res.metrics ? { metrics: res.metrics } : {}) } });
  return ev;
}

/**
 * A NON-STREAMED chat completion as the `stream: true` chunks an OpenAI-compatible server sends for it:
 * a role chunk, reasoning then content in `n`-character deltas (under whichever field name the message
 * used), each tool call as a first fragment carrying `id`/`type`/`name` and then its `arguments` string
 * in pieces, a `finish_reason` chunk, and a final usage chunk with `choices: []` (`include_usage`).
 */
export function completionChunks(res: Json, n = 3): Json[] {
  const base = {
    id: res.id ?? "c1",
    object: "chat.completion.chunk",
    created: 0,
    model: res.model ?? "m",
  };
  const msg = res.choices[0].message;
  const out: Json[] = [];
  const chunk = (delta: Json, finish: string | null = null) =>
    out.push({ ...base, choices: [{ index: 0, delta, finish_reason: finish }] });
  chunk({ role: msg.role ?? "assistant", content: "" });
  for (const k of ["reasoning_content", "reasoning"]) {
    if (typeof msg[k] === "string") { for (const p of pieces(msg[k], n)) chunk({ [k]: p }); }
  }
  if (typeof msg.content === "string" && msg.content) {
    for (const p of pieces(msg.content, n)) chunk({ content: p });
  }
  (msg.tool_calls ?? []).forEach((tc: Json, index: number) => {
    chunk({
      tool_calls: [{
        index,
        id: tc.id,
        type: tc.type ?? "function",
        function: { name: tc.function.name, arguments: "" },
      }],
    });
    for (const p of pieces(tc.function.arguments ?? "", n)) {
      chunk({ tool_calls: [{ index, function: { arguments: p } }] });
    }
  });
  chunk({}, res.choices[0].finish_reason ?? "stop");
  if (res.usage) out.push({ ...base, choices: [], usage: res.usage });
  return out;
}

/** `completionChunks(res)` as a complete SSE HTTP response, `[DONE]` included. */
export function completionSseResponse(res: Json, n = 3): Response {
  const frames = completionChunks(res, n).map(sseFrame);
  frames.push(sseFrame("[DONE]"));
  return new Response(new Blob(frames as BlobPart[]).stream(), {
    headers: { "content-type": "text/event-stream" },
  });
}

/** `converseEvents(res)` as a complete event-stream HTTP response. */
export function converseStreamResponse(res: Json, n = 3): Response {
  const frames = converseEvents(res, n).map(converseFrame);
  return new Response(new Blob(frames as BlobPart[]).stream(), {
    headers: { "content-type": "application/vnd.amazon.eventstream" },
  });
}

/** One Messages stream event as SSE: `event: <its type>` then its JSON, as the Anthropic API frames it. */
function anthropicFrame(event: Json, crlf = false): Uint8Array {
  const text = "event: " + event.type + "\n" + "data: " + JSON.stringify(event) + "\n\n";
  return new TextEncoder().encode(crlf ? text.replace(/\n/g, "\r\n") : text);
}

/** An Anthropic Messages endpoint, and what each request looked like. */
export interface AnthropicServer extends StreamServer {
  /** Every request's headers, in arrival order. */
  headers: Headers[];
}

/**
 * An Anthropic Messages API on `Deno.serve` (HTTP/1.1 — `fetch` is the client, so the HTTP/2 GOAWAY trap
 * above does not apply). `script(n, body)` gives the n-th request's answer: a list of steps (each a stream
 * event such as `{type: "content_block_delta", ...}`, framed `event:`/`data:` as the API frames them, or a
 * pause / drop / raw write), or `{status, type, message, headers?}` to refuse it before the stream as the
 * API does: that status, a `{type: "error", error: {type, message}}` body, and the headers given
 * (`retry-after`, `x-should-retry`). `split` delivers every frame in pieces; `crlf` ends lines with CRLF.
 */
export function fakeAnthropicStream(
  script: (
    n: number,
    body: Json,
  ) => Step[] | { status: number; type: string; message: string; headers?: Record<string, string> },
  opts: { split?: number; crlf?: boolean } = {},
): AnthropicServer {
  const bodies: Json[] = [];
  const malformed: Json[] = [];
  const paths: string[] = [];
  const headers: Headers[] = [];
  let release!: () => void;
  const closed = new Promise<void>((r) => release = r);
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const raw = await req.text();
    const parsed = bodyOrWhy(raw, new URL(req.url).pathname, framingOf(req.headers), malformed);
    if (typeof parsed === "string") {
      return Response.json({ error: { message: parsed } }, { status: 400 });
    }
    const body = parsed;
    bodies.push(body);
    paths.push(new URL(req.url).pathname);
    headers.push(req.headers);
    const answer = script(bodies.length - 1, body);
    if (!Array.isArray(answer)) {
      return Response.json(
        { type: "error", error: { type: answer.type, message: answer.message } },
        { status: answer.status, headers: answer.headers },
      );
    }
    return new Response(
      playing(answer, (s) => anthropicFrame(s, opts.crlf), closed, req.signal, opts.split),
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  return {
    url: "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port,
    bodies,
    malformed,
    paths,
    headers,
    close: () => {
      release();
      return server.shutdown();
    },
  };
}

/**
 * The events of a healthy Messages answer: `message_start` (with input/cache usage), a `ping`, one text
 * block streamed in `words`, `message_delta` (stop reason, output tokens), `message_stop`. `end` as for
 * the stall kinds: `hang` holds the connection silent after the words, `open` stops there.
 */
export function anthropicAnswer(
  words: string[],
  gap = 0,
  end: "done" | "hang" | "open" = "done",
  usage: Json = { input_tokens: 1, output_tokens: 1 },
): Step[] {
  const steps: Step[] = [
    {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "claude-test",
        content: [],
        stop_reason: null,
        usage: { ...usage, output_tokens: 1 },
      },
    },
    { type: "ping" },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  ];
  for (const w of words) {
    steps.push({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: w } });
    if (gap) steps.push({ wait: gap });
  }
  if (end === "hang") return [...steps, { hang: true }];
  if (end === "open") return steps;
  return [
    ...steps,
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: usage.output_tokens ?? 1 },
    },
    { type: "message_stop" },
  ];
}
