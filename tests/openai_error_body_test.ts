// An OpenAI-compatible error body the client cannot describe — SiliconFlow's, measured.
//
// The client's message is the body's `error.message` and nothing else, so a vendor whose 402 is
// `{"code":30001,"message":"Sorry, your account balance is insufficient","data":null}` produced
// `402 status code (no body)`: no vendor, no reason. `withReadableError` re-wraps it; these tests pin
// both halves of that — the shapes it rewrites, and the shapes it must leave ALONE.
import { OpenAIProvider, withReadableError } from "../loom/providers/openai.ts";

import { assert, assertEquals, assertStringIncludes } from "@std/assert";

/** The body SiliconFlow really sent, quoted. */
const SILICONFLOW_402 = JSON.stringify({
  code: 30001,
  message: "Sorry, your account balance is insufficient",
  data: null,
});

function json(body: string, status: number) {
  return new Response(body, { status, headers: { "content-type": "application/json" } });
}

Deno.test("error body: SiliconFlow's 402 keeps its sentence and its code", async () => {
  const out = await withReadableError(json(SILICONFLOW_402, 402));
  assertEquals(out.status, 402, "the status is the one the server sent");
  const body = await out.json();
  assertEquals(body.error.message, "Sorry, your account balance is insufficient");
  assertEquals(body.error.code, 30001, "the vendor's code survives, for classification");
});

Deno.test("error body: OpenAI's own envelope is left byte-identical", async () => {
  const own = JSON.stringify({
    error: { message: "Incorrect API key provided", type: "invalid_request_error", code: null },
  });
  const out = await withReadableError(json(own, 401));
  assertEquals(await out.text(), own, "a body with an error of its own is untouched");
});

Deno.test("error body: a NON-JSON body is left alone — the client prints that text itself", async () => {
  const out = await withReadableError(new Response("Bad gateway", { status: 502 }));
  assertEquals(await out.text(), "Bad gateway");
});

Deno.test("error body: a JSON body with no sentence at all is left alone", async () => {
  const raw = '{"code":30001,"data":null}';
  const out = await withReadableError(json(raw, 402));
  assertEquals(await out.text(), raw);
});

Deno.test("error body: a 200 is not read at all", async () => {
  const ok = json('{"choices":[]}', 200);
  const out = await withReadableError(ok);
  assertEquals(out, ok, "the same response object, unread");
  assertEquals(await out.text(), '{"choices":[]}', "and still readable");
});

Deno.test("error body: the original response stays readable — a CLONE was read", async () => {
  const res = json(SILICONFLOW_402, 402);
  await withReadableError(res);
  assertStringIncludes(await res.text(), "insufficient", "the client's own read is not consumed");
});

Deno.test("error body: the client's message now carries the vendor's sentence", async () => {
  // Through the REAL client and a REAL socket, because the message is built inside it: the unit above
  // says the body is rewrapped, this says the rewrap is what the client's own message reads.
  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: () => {} },
    () =>
      new Response(SILICONFLOW_402, {
        status: 402,
        headers: { "content-type": "application/json" },
      }),
  );
  try {
    const url = "http://127.0.0.1:" + server.addr.port + "/v1";
    const p = new OpenAIProvider("m", url, "sf");
    let said = "";
    try {
      await p.generate([{ role: "user", content: "hi" }], []);
    } catch (e) {
      said = e instanceof Error ? e.message : String(e);
    }
    assertStringIncludes(said, "402");
    assertStringIncludes(said, "Sorry, your account balance is insufficient");
    assert(!said.includes("no body"), "the message must not be the empty one: " + said);
  } finally {
    await server.shutdown();
  }
});
