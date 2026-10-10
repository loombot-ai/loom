/**
 * A WINDOW PROBE, and deliberately NOT named `_test.ts`: the suite must not collect it. It is run by the
 * guard in `tests/env_isolation_test.ts`, and run as ONE OF A PAIR, because the case that matters is two
 * test FILES of one run — two ISOLATES, one process, one OS environment. A probe on its own cannot see the
 * bug at all: the module-level promise chain serialises perfectly inside a single isolate.
 *
 * `tests/fixtures/aws_window_probe_b.ts` is the other half. Both assert the endpoint their own window set
 * is still the one in the environment 500ms later, which is long enough for any overlapping window to have
 * written over it.
 */
import { assertEquals } from "@std/assert";
import { withFakeAws } from "./fake_rejecting_providers.ts";

const MINE = "http://127.0.0.1:11";

Deno.test("a: the window holds its own endpoint, alone in this process", async () => {
  await withFakeAws(MINE, async () => {
    await new Promise((r) => setTimeout(r, 500));
    const after = Deno.env.get("AWS_ENDPOINT_URL_BEDROCK_RUNTIME");
    assertEquals(after, MINE, "a sibling file's window wrote over this one: " + after);
  });
});
