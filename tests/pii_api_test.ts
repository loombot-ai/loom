// THE SENSITIVE VALUES, OVER HTTP, AGAINST A REAL SERVER AND A SCRATCH HOME (2026-11-24).
//
// WHAT REPLACED WHAT. This file was `pii_page_test.ts`, and its subject was a PAGE at `/pii` - a document of its
// own, with a close button and a form that posted to itself. The owner put that list inside the settings page
// instead (the second block of the settings page, a view of its own) and DELETED `/pii`, so the subject is a route now:
// `GET /apis/pii` and `POST /apis/pii`, which the page reads and writes like it reads the model.
//
// WHAT IT PINS, and each one is a way this could be wrong while looking right:
//
//   1. `/pii` IS GONE - a 404, not a redirect and not a page kept for a bookmark. An address that answers for a
//      screen no longer in the product is a lie a bookmark can tell for years.
//   2. IT OWNS NO RULE. The skeleton's eight characters, the duplicate name, the groups and the length table are
//      `loom/pii.ts`'s (`addPii`, the same function `loom pii add` calls), so this asks the ROUTE and checks the
//      ANSWER - a refusal is the server's own sentence and nothing was written.
//   3. A VALUE IS NEVER IN AN ANSWER. Not after a save, not in a refusal: what travels is the name, the marker and
//      the SHAPES, and every character but a separator is `#`.
//   4. EVERY ANSWER CARRIES THE LIST, so the page never guesses what is left.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { piiPath } from "../loom/pii.ts";
import { AUTH, sessionCookie } from "./authed.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";

/** The value every test registers, and the reason for its shape: 9 digits, so the LENGTH TABLE groups it
 * 3-3-3 and the answer must carry `###-###-###`, `### ### ###`, `###.###.###` and `#########`. */
const SIN = "123456789";

let HEAD = { cookie: "" };

interface Ctx {
  base: string;
  home: string;
  /** The list's file, so a test can say what is on disk as well as what the route answers. */
  at: string;
}

async function withServer(fn: (c: Ctx) => Promise<void>): Promise<void> {
  const root = await scratchDir("loombot_pii_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const reg = new Registry({
    home,
    workdir: home,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: join(root, "not-a-workspace"),
      provider: "scripted:" + join(root, "unused.json"),
      task: "",
      mode: "interactive",
    }),
  });
  const server = serveRegistry(reg, 0, { ...AUTH, scope: home, hostname: "127.0.0.1", home });
  const port = (server.addr as Deno.NetAddr).port;
  HEAD = { cookie: await sessionCookie(home) };
  const at = piiPath(home);
  assert(at !== undefined, "the scratch home is a home");
  try {
    await fn({ base: "127.0.0.1:" + port, home, at: at! });
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

interface Answer {
  status: number;
  ok: boolean;
  rows: { name: string; placeholder: string; shapes: string[] }[];
  said?: string;
  /** The raw body, for the one assertion a parsed answer cannot make: that a value is in no byte of it. */
  raw: string;
}

async function read(base: string): Promise<Answer> {
  const res = await fetch("http://" + base + "/apis/pii", { headers: HEAD });
  const raw = await res.text();
  return { status: res.status, ...JSON.parse(raw), raw };
}

async function write(base: string, body: Record<string, string>): Promise<Answer> {
  const res = await fetch("http://" + base + "/apis/pii", {
    method: "POST",
    headers: { ...HEAD, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const raw = await res.text();
  return { status: res.status, ...JSON.parse(raw), raw };
}

Deno.test("sensitive info: `/pii` is gone, and the list is a JSON answer", async () => {
  await withServer(async (c) => {
    // DELETED, NEVER REDIRECTED: a 404 is the whole of what this address owes now.
    const gone = await fetch("http://" + c.base + "/pii", { headers: HEAD, redirect: "manual" });
    assertEquals(gone.status, 404, "`/pii` still answers: the page it served is deleted");
    await gone.body?.cancel();

    const empty = await read(c.base);
    assertEquals(empty.status, 200);
    assertEquals(empty.ok, true);
    assertEquals(empty.rows, [], "a fresh home has no values");
    // AND THE PAGE THAT OWNS THE LIST IS THE DOCUMENT `/` SERVES: the block is one press in, full screen.
    const home = await fetch("http://" + c.base + "/", { headers: HEAD });
    const html = await home.text();
    assertStringIncludes(html, 'id="settingssensitive"');
    assertStringIncludes(html, 'id="piiadd"');
    assert(!html.includes('id="piiview"'), "the deleted page's markup is still in the document");
  });
});

Deno.test("sensitive info: a saved value travels as its name, marker and shapes - and never as itself", async () => {
  await withServer(async (c) => {
    const saved = await write(c.base, { what: "add", name: "sin", value: SIN });
    assertEquals(saved.status, 200);
    assertEquals(saved.ok, true, "the save was refused: " + saved.said);
    assertEquals(saved.rows.length, 1);
    assertEquals(saved.rows[0].name, "sin");
    assertEquals(saved.rows[0].placeholder, "[[masked sin]]");
    // THE FOUR JOINS THE LENGTH TABLE MAKES FOR 9 DIGITS (3-3-3), plus the rule that made them: `formsOf`.
    for (const shape of ["###-###-###", "### ### ###", "###.###.###", "#########"]) {
      assert(saved.rows[0].shapes.includes(shape), "the answer is missing the shape " + shape);
    }
    // NOT ONE DIGIT OF IT, in the answer or in the document that draws the block.
    assert(!saved.raw.includes(SIN), "the answer carried the value");
    assert(!saved.raw.includes("123 456 789"), "nor another spelling of it");
    const html = await (await fetch("http://" + c.base + "/", { headers: HEAD })).text();
    assert(!html.includes(SIN), "the document carried the value");
    // AND EVERY SHAPE IS # AND SEPARATORS, which is the assertion this route exists for.
    for (const shape of saved.rows[0].shapes) {
      assert(/^[#. ()-]+$/.test(shape), "a shape carried something that is not a shape: " + shape);
    }
    // THE FILE IS THE CLI'S OWN (`loom pii add` writes the same one, at 0600).
    const onDisk = JSON.parse(await Deno.readTextFile(c.at));
    assertEquals(onDisk, [{ name: "sin", literal: SIN }]);
    const mode = (await Deno.stat(c.at)).mode ?? 0;
    assertEquals(mode & 0o777, 0o600, "the list is 0600: it holds the values themselves");

    // A READ IS THE SAME LIST, so a page that reloads does not have to remember anything.
    const again = await read(c.base);
    assertEquals(again.rows, saved.rows);
  });
});

Deno.test("sensitive info: a duplicate name is the server's refusal and nothing is written", async () => {
  await withServer(async (c) => {
    await write(c.base, { what: "add", name: "sin", value: SIN });
    const twice = await write(c.base, { what: "add", name: "sin", value: "987654321" });
    assertEquals(twice.ok, false, "a duplicate name was accepted");
    assertStringIncludes(twice.said ?? "", "is already registered");
    // AND THE FIRST VALUE IS UNTOUCHED: one name, one value.
    const onDisk = JSON.parse(await Deno.readTextFile(c.at));
    assertEquals(onDisk, [{ name: "sin", literal: SIN }]);
    // NOT EITHER VALUE IS IN THE ANSWER, which is the half a refusal could get wrong by echoing what was typed.
    assert(!twice.raw.includes("987654321"), "the refusal carried the typed value");
    assert(!twice.raw.includes(SIN), "the refusal carried the saved value");
    // AND THE LIST COMES BACK WITH THE REFUSAL, so the page redraws what is really there.
    assertEquals(twice.rows.length, 1);
  });
});

Deno.test("sensitive info: the eight characters and the name's alphabet are the CLI's rules, not the page's", async () => {
  await withServer(async (c) => {
    // SEVEN CHARACTERS ONCE THE SEPARATORS ARE GONE: `addPii`'s own refusal, quoted with its length and never its
    // characters - which is why the sentence is asserted without the digits.
    const short = await write(c.base, { what: "add", name: "card", value: "1234567" });
    assertEquals(short.ok, false);
    assertStringIncludes(short.said ?? "", "fewer than 8");
    assert(!short.raw.includes("1234567"), "a refusal is allowed to say 7, and never which 7");

    const badName = await write(c.base, { what: "add", name: "not a name", value: SIN });
    assertEquals(badName.ok, false);
    assertStringIncludes(badName.said ?? "", "is not a name");
    // AND NOTHING WAS WRITTEN BY EITHER.
    const gone = await Deno.stat(c.at).catch(() => null);
    assertEquals(gone, null, "no file, because nothing was ever saved");
  });
});

Deno.test("sensitive info: delete takes ONE entry, and a second press is a refusal", async () => {
  await withServer(async (c) => {
    await write(c.base, { what: "add", name: "sin", value: SIN });
    await write(c.base, { what: "add", name: "card", value: "4111111111111111" });
    const gone = await write(c.base, { what: "delete", name: "sin" });
    assertEquals(gone.ok, true, "the delete was refused: " + gone.said);
    const onDisk = JSON.parse(await Deno.readTextFile(c.at));
    assertEquals(onDisk, [{ name: "card", literal: "4111111111111111" }]);
    assertEquals(gone.rows.length, 1);
    assertEquals(gone.rows[0].placeholder, "[[masked card]]");
    // AND A SECOND PRESS ON THE SAME DELETE IS A REFUSAL AND NOT AN EMPTY SUCCESS.
    const twice = await write(c.base, { what: "delete", name: "sin" });
    assertEquals(twice.ok, false);
    assertStringIncludes(twice.said ?? "", "there is no value registered as");
  });
});

Deno.test("sensitive info: an unauthenticated caller gets nothing, and can write nothing", async () => {
  await withServer(async (c) => {
    const bare = await fetch("http://" + c.base + "/apis/pii");
    await bare.body?.cancel();
    assert(bare.status !== 200, "the list is answered without a session: " + bare.status);
    const wrote = await fetch("http://" + c.base + "/apis/pii", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ what: "add", name: "sin", value: SIN }),
    });
    await wrote.body?.cancel();
    assert(wrote.status !== 200, "a value was written without a session: " + wrote.status);
    const nothing = await Deno.stat(c.at).catch(() => null);
    assertEquals(nothing, null, "an unauthenticated caller wrote the list");
  });
});

removeScratchAtEnd();
