// THE PROBE IS NOT A LOAD TEST. `ptySupport` decides whether a pty test file runs at all, so its answer must
// not depend on how busy the machine is: forty probes, eight at a time, all give the SAME answer — `null`
// on a machine with a pty, one reason on a machine without. A mix is a probe that raced.
import { assertEquals } from "@std/assert";
import { ptySupport } from "./fixtures/tui_pty.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

Deno.test("ptySupport: forty probes, eight at a time, all give the same answer", async () => {
  const lanes = Array.from({ length: 8 }, async () => {
    const said: (string | null)[] = [];
    for (let i = 0; i < 5; i++) said.push(await ptySupport());
    return said;
  });
  const answers = (await Promise.all(lanes)).flat();
  assertEquals([...new Set(answers)], [answers[0]], "the probes disagree");
});

removeScratchAtEnd();
