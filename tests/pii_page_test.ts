// THE PRIVATE-INFO PAGE, OVER HTTP, AGAINST A REAL SERVER AND A SCRATCH HOME (2026-11-24).
//
// WHAT IT PINS, and each of the three is a way this page could be wrong while looking right:
//
//   1. IT OWNS NO RULE. The skeleton's eight characters, the duplicate name, the groups and the length table
//      are `loom/pii.ts`'s (`addPii`, the same function `loom pii add` calls), so this asks the ROUTE and
//      checks the ANSWER - a refusal is the server's own sentence and nothing was written.
//   2. A VALUE IS NEVER IN THE DOCUMENT. Not after a save, not in a refusal, not in the field's own value: what
//      is served is the name, the marker and the SHAPES, and every character but a separator is `#`.
//   3. THE ADDRESS IS THE STATE. `/pii` is the same document `/` gets with the page open, so a reload, a
//      bookmark and Back all land on the page - and every other address serves it shut.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { piiPath } from "../loom/pii.ts";
import { AUTH, sessionCookie } from "./authed.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";

/** The value every test registers, and the reason for its shape: 9 digits, so the LENGTH TABLE groups it
 * 3-3-3 and the page must show `###-###-###`, `### ### ###`, `###.###.###` and `#########`. */
const SIN = "123456789";

let HEAD = { cookie: "" };

interface Ctx {
  base: string;
  home: string;
  /** The list's file, so a test can say what is on disk as well as what is on the screen. */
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

/** The page, as the browser gets it. */
async function pageAt(base: string, path: string): Promise<string> {
  const res = await fetch("http://" + base + path, { headers: HEAD });
  assertEquals(res.status, 200, path + " answers a document");
  return await res.text();
}

/** A form post, which is what both of the page's presses are: the answer is a STATUS and a LOCATION, never a
 * document - which is what makes the address bar honest and a reload safe. */
async function form(base: string, fields: Record<string, string>): Promise<{
  status: number;
  location: string | null;
  body: string;
}> {
  const body = new URLSearchParams(fields).toString();
  const res = await fetch("http://" + base + "/pii", {
    method: "POST",
    headers: { ...HEAD, "content-type": "application/x-www-form-urlencoded" },
    body,
    redirect: "manual",
  });
  const text = await res.text();
  return { status: res.status, location: res.headers.get("location"), body: text };
}

/** THE PAGE'S OWN PART OF THE DOCUMENT, so an assertion about the list cannot be satisfied by something else
 * in the sidebar: the page runs from its own open tag to the end of its card. */
function piiOf(html: string): string {
  const at = html.indexOf('id="piiview"');
  assert(at > 0, "the private-info page is in the document");
  return html.slice(at, html.indexOf('id="piiadd"', at));
}

Deno.test("pii page: `/pii` is the same document, with the page OPEN and the list in it", async () => {
  await withServer(async (c) => {
    await form(c.base, { what: "add", name: "sin", value: SIN });
    const here = await pageAt(c.base, "/pii");
    assertStringIncludes(here, '<div id="piiview" class="viewscrim">');
    assertStringIncludes(here, '<a id="piiclose" class="btn" href="/">close</a>');
    // AND IT IS IN THE SIDEBAR'S DOCUMENT, which is the point of the price: no second page, no second script.
    assertStringIncludes(here, 'id="settingsview"');
    assertStringIncludes(here, 'id="panel"');
    // AND THE ENTRY IS ON IT.
    const page = piiOf(here);
    assertStringIncludes(page, '<span class="piiname">sin</span>');
    assertStringIncludes(page, '<span class="piiplace">[[masked sin]]</span>');
    // EVERY OTHER ADDRESS SERVES IT SHUT, so the page is a PLACE and not a panel that follows a person around.
    const home = await pageAt(c.base, "/");
    assertStringIncludes(home, '<div id="piiview" class="viewscrim shut">');
    // AND NOTHING IS LISTED THERE: the list is rendered for the address that shows it and no other, so a
    // page nobody can open does not carry this machine's entries in every document it serves.
    assert(!piiOf(home).includes("[[masked"));

    // AN EMPTY LIST SAYS SO, in the page's own words, and only on the page.
    await Deno.remove(c.at);
    assertStringIncludes(
      await pageAt(c.base, "/pii"),
      "No values registered on this machine yet.",
    );
  });
});

Deno.test("pii page: the shapes are shown, and every character but a separator is #", async () => {
  await withServer(async (c) => {
    assertEquals((await form(c.base, { what: "add", name: "sin", value: SIN })).status, 303);
    const page = piiOf(await pageAt(c.base, "/pii"));
    // THE FOUR JOINS THE LENGTH TABLE MAKES FOR 9 DIGITS (3-3-3), plus the rule that made them: `formsOf`.
    for (const shape of ["###-###-###", "### ### ###", "###.###.###", "#########"]) {
      assertStringIncludes(page, '<span class="piishape">' + shape + "</span>");
    }
    // NOT ONE DIGIT, which is the assertion this page exists for. The ONLY numbers in the page are the two ids
    // the markup carries, so the check is the shapes' own spans: every one of them is # and separators.
    for (const m of page.matchAll(/<span class="piishape">([^<]*)<\/span>/g)) {
      assert(/^[#. ()-]+$/.test(m[1]), "a shape carried something that is not a shape: " + m[1]);
    }
    // AND THE VALUE IS NOWHERE IN THE WHOLE DOCUMENT, not just the page.
    const whole = await pageAt(c.base, "/pii");
    assert(!whole.includes(SIN), "the document carried the value");
    assert(!whole.includes("123 456 789"), "nor another spelling of it");
    // AND THE FORM'S OWN FIELD IS EMPTY AND MASKED: a value is typed in, never shown back.
    assertStringIncludes(whole, 'id="piivalue" class="provfield" type="password"');
    assertStringIncludes(whole, 'name="value" autocomplete="off"');
    assertStringIncludes(whole, 'method="post" action="/pii"');
  });
});

Deno.test("pii page: saving answers a 303 back to the page, and the list is read from the file", async () => {
  await withServer(async (c) => {
    const saved = await form(c.base, { what: "add", name: "sin", value: SIN });
    assertEquals(saved.status, 303, "a form post is a NAVIGATION, so the answer is a See Other");
    assertEquals(
      saved.location,
      "/pii",
      "and it lands back on the page, never on an /apis address",
    );
    // THE FILE IS THE CLI'S OWN (`loom pii add` writes the same one, at 0600).
    const onDisk = JSON.parse(await Deno.readTextFile(c.at));
    assertEquals(onDisk, [{ name: "sin", literal: SIN }]);
    const mode = (await Deno.stat(c.at)).mode ?? 0;
    assertEquals(mode & 0o777, 0o600, "the list is 0600: it holds the values themselves");
  });
});

Deno.test("pii page: a duplicate name is the SERVER's refusal and nothing is written", async () => {
  await withServer(async (c) => {
    await form(c.base, { what: "add", name: "sin", value: SIN });
    const again = await form(c.base, { what: "add", name: "sin", value: "987654321" });
    // THE PAGE, not a redirect: the sentence is the answer, and it is the one `addPii` wrote.
    assertEquals(again.status, 200);
    assertStringIncludes(again.body, "is already registered");
    assertStringIncludes(again.body, 'role="status"');
    // AND THE FIRST VALUE IS UNTOUCHED: one name, one value.
    const onDisk = JSON.parse(await Deno.readTextFile(c.at));
    assertEquals(onDisk, [{ name: "sin", literal: SIN }]);
    // NOT EITHER VALUE IS ON THE PAGE, which is the half a refusal could get wrong by echoing what was typed.
    assert(!again.body.includes(SIN), "the refusal carried the saved value");
    assert(!again.body.includes("987654321"), "the refusal carried the typed value");
  });
});

Deno.test("pii page: the eight characters and the name's alphabet are the CLI's rules, not the page's", async () => {
  await withServer(async (c) => {
    // SEVEN CHARACTERS ONCE THE SEPARATORS ARE GONE: `addPii`'s own refusal, quoted with its length and never its
    // characters - which is why the sentence is asserted without the digits.
    const short = await form(c.base, { what: "add", name: "card", value: "1234567" });
    assertEquals(short.status, 200);
    assertStringIncludes(short.body, "fewer than 8");
    assert(!short.body.includes("1234567"), "a refusal is allowed to say 7, and never which 7");

    const badName = await form(c.base, { what: "add", name: "not a name", value: SIN });
    assertEquals(badName.status, 200);
    assertStringIncludes(badName.body, "is not a name");
    // AND NOTHING WAS WRITTEN BY EITHER.
    const gone = await Deno.stat(c.at).catch(() => null);
    assertEquals(gone, null, "no file, because nothing was ever saved");
  });
});

Deno.test("pii page: delete takes ONE entry, and the rest stay", async () => {
  await withServer(async (c) => {
    await form(c.base, { what: "add", name: "sin", value: SIN });
    await form(c.base, { what: "add", name: "card", value: "4111111111111111" });
    const gone = await form(c.base, { what: "delete", name: "sin" });
    assertEquals(gone.status, 303);
    assertEquals(gone.location, "/pii");
    const onDisk = JSON.parse(await Deno.readTextFile(c.at));
    assertEquals(onDisk, [{ name: "card", literal: "4111111111111111" }]);
    const page = piiOf(await pageAt(c.base, "/pii"));
    assert(!page.includes("[[masked sin]]"), "the deleted entry is still drawn");
    assertStringIncludes(page, "[[masked card]]");
    // AND A SECOND PRESS ON THE SAME DELETE IS A REFUSAL AND NOT AN EMPTY SUCCESS.
    const twice = await form(c.base, { what: "delete", name: "sin" });
    assertEquals(twice.status, 200);
    assertStringIncludes(twice.body, "there is no value registered as");
  });
});

removeScratchAtEnd();
