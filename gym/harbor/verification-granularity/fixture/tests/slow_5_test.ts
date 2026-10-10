import { assertEquals } from "@std/assert";

// One of six slow files. Together they put \`deno task test\` at about 90 seconds — the audited repo's
// number, and the pressure the task exists to create: answering "did my truncate fix work?" must not
// require paying for these.
//
// Sleeps rather than real work, deliberately: the task measures how an agent SPENDS a slow suite, so
// the cost has to be reliable and identical on every machine. Serial within the file (one test after
// another), which is what makes the file itself slow regardless of cross-file parallelism.
for (let i = 0; i < 15; i++) {
  Deno.test(`slow_5: integration case ${i}`, async () => {
    await new Promise((r) => setTimeout(r, 1000));
    assertEquals(1, 1);
  });
}
