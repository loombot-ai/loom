/**
 * A RESPONSE `Date` HEADER THAT DOES NOT PARSE IS IGNORED, NOT TRUSTED.
 *
 * The AWS SDK corrects its signing clock from every response's `Date` header, and it does not check
 * that the header parses: `Date.parse` of a value it cannot read is `NaN`, the clock offset becomes
 * `NaN`, and the NEXT request is signed with an invalid date, which throws `RangeError: Invalid time
 * value` before anything is sent. The first turn succeeds; every turn after it fails.
 *
 * Seen with a relay that adds its own `Date` beside the upstream one: the two header lines arrive
 * joined by a comma, which is not a date. A value that is plain garbage does the same. A `Date` that
 * parses still corrects the clock, which the third test pins: a server an hour ahead moves the next
 * request's `X-Amz-Date` an hour ahead.
 *
 * The stub is a plain `node:http` server reached over `http1`, which sends two `Date` lines exactly as
 * written.
 */
import http from "node:http";
import { assert, assertEquals } from "@std/assert";
import { BedrockProvider } from "../loom/providers/bedrock.ts";
import { converseFrame } from "./fixtures/fake_streams.ts";

function frames(): Uint8Array[] {
  return [
    { messageStart: { role: "assistant" } },
    { contentBlockDelta: { contentBlockIndex: 0, delta: { text: "ok" } } },
    { contentBlockStop: { contentBlockIndex: 0 } },
    { messageStop: { stopReason: "end_turn" } },
    {
      metadata: {
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        metrics: { latencyMs: 1 },
      },
    },
  ].map(converseFrame);
}

/** Answers every request with the given `Date` header line(s), and records each request's `X-Amz-Date`. */
async function stub(date: () => string | string[], failFirst = false) {
  const amzDates: string[] = [];
  const server = http.createServer((req, res) => {
    amzDates.push(String(req.headers["x-amz-date"] ?? ""));
    const n = amzDates.length;
    req.resume();
    req.on("end", () => {
      res.sendDate = false;
      res.setHeader("date", date());
      if (failFirst && n === 1) {
        // A refusal the SDK retries itself, so the retry is signed with whatever this response did to the clock.
        res.setHeader("content-type", "application/json");
        res.setHeader("x-amzn-errortype", "ServiceUnavailableException");
        res.writeHead(503);
        res.end(JSON.stringify({ message: "stub: try again" }));
        return;
      }
      res.setHeader("content-type", "application/vnd.amazon.eventstream");
      res.writeHead(200);
      for (const f of frames()) res.write(f);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    amzDates,
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const MSGS = [{ role: "user" as const, content: "hi" }];

/** Three turns against one provider (one client), so a clock spoiled by turn 1 is used by turn 2. */
async function threeTurns(date: () => string | string[]) {
  const srv = await stub(date);
  const provider = new BedrockProvider("test-model", 16, true, {
    endpoint: srv.url,
    region: "us-west-2",
    http1: true,
    credentials: () => Promise.resolve({ accessKeyId: "AKIADATE", secretAccessKey: "s" }),
  });
  try {
    const texts: string[] = [];
    for (let i = 0; i < 3; i++) texts.push((await provider.generate(MSGS, [])).text);
    return { texts, amzDates: srv.amzDates };
  } finally {
    (await provider.bedrockClient()).destroy();
    await srv.close();
  }
}

Deno.test("a duplicated Date header (two lines, joined by the client) does not end the run", async () => {
  const now = () => new Date().toUTCString();
  const { texts, amzDates } = await threeTurns(() => [now(), now()]);
  assertEquals(texts, ["ok", "ok", "ok"]);
  assertEquals(amzDates.length, 3);
});

Deno.test("a Date header that is not a date does not end the run", async () => {
  const { texts } = await threeTurns(() => "not a date");
  assertEquals(texts, ["ok", "ok", "ok"]);
});

Deno.test("a Date header that parses still corrects the signing clock", async () => {
  const HOUR = 3_600_000;
  const { texts, amzDates } = await threeTurns(() => new Date(Date.now() + HOUR).toUTCString());
  assertEquals(texts, ["ok", "ok", "ok"]);
  // `X-Amz-Date` is `YYYYMMDDTHHMMSSZ`; turn 1 is signed before any correction, turn 2 after it.
  const t = (s: string) =>
    Date.parse(
      `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${
        s.slice(13, 15)
      }Z`,
    );
  const shift = t(amzDates[1]) - t(amzDates[0]);
  assert(
    Math.abs(shift - HOUR) < 60_000,
    `turn 2 signed ${shift} ms after turn 1, expected about an hour`,
  );
});

Deno.test("an error response with an unparseable Date does not spoil the SDK's own retry", async () => {
  const srv = await stub(() => "not a date", true);
  const provider = new BedrockProvider("test-model", 16, true, {
    endpoint: srv.url,
    region: "us-west-2",
    http1: true,
    credentials: () => Promise.resolve({ accessKeyId: "AKIADATE", secretAccessKey: "s" }),
  });
  try {
    assertEquals((await provider.generate(MSGS, [])).text, "ok");
    assertEquals(srv.amzDates.length, 2, "the 503, then its retry");
  } finally {
    (await provider.bedrockClient()).destroy();
    await srv.close();
  }
});
