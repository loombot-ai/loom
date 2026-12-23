import { assertEquals, assertRejects } from "@std/assert";
import { join } from "@std/path";
import { spawnAcp } from "../loom/acp/client.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

// A stand-in for `loom acp` (`command`): it prints ONE message once the test creates the marker, then holds stdin.
Deno.test("client until(): a wait that timed out is gone - a later message never reaches its predicate", async () => {
  const dir = await scratchDir("acp-client-");
  const marker = join(dir, "go");
  const script =
    'while [ ! -f "$M" ]; do sleep 0.02; done; echo \'{"jsonrpc":"2.0","method":"late"}\'; cat >/dev/null';
  const acp = spawnAcp({
    cwd: dir,
    env: { M: marker },
    command: ["sh", "-c", script, "fake"],
    waitMs: 300,
  });
  let asked = 0;
  try {
    await assertRejects(
      () => acp.until(() => (asked++, true), "the timed-out wait"),
      Error,
      "none in 300ms",
    );
    Deno.writeTextFileSync(marker, "");
    await acp.until((m) => m.method === "late", "the late message");
    assertEquals(asked, 0, "the timed-out waiter's predicate saw the late message");
  } finally {
    await acp.close();
  }
});

removeScratchAtEnd();
