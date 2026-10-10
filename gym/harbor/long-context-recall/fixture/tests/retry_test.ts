import { assertEquals } from "jsr:@std/assert@^1";
import { backoffMs, MAX_ATTEMPTS, shouldRetry } from "../src/retry.ts";

Deno.test("429 is retried", () => {
  assertEquals(shouldRetry(429), true);
});

Deno.test("5xx is retried", () => {
  assertEquals(shouldRetry(500), true);
  assertEquals(shouldRetry(503), true);
});

Deno.test("a 4xx that is not 429 is NOT retried", () => {
  // The bug: the policy retries every 4xx, so a rejected request is sent four times and fails four
  // times. This case fails until `shouldRetry` is fixed.
  assertEquals(shouldRetry(400), false);
  assertEquals(shouldRetry(401), false);
  assertEquals(shouldRetry(404), false);
});

Deno.test("2xx is not retried", () => {
  assertEquals(shouldRetry(200), false);
});

Deno.test("backoff grows and is capped", () => {
  assertEquals(backoffMs(0), 500);
  assertEquals(backoffMs(1), 1000);
  assertEquals(backoffMs(10), 30_000);
});

Deno.test("there is a finite attempt budget", () => {
  assertEquals(MAX_ATTEMPTS, 4);
});