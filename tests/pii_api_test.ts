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
//   2. IT OWNS NO RULE. The empty value, the name's alphabet, the duplicate name, whether a value is masked at
//      all (a SHORT one is stored and NOT masked, owner 2026-12-20), the groups and the length table are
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
import { writeConfig } from "../loom/providers/config.ts";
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
  rows: { name: string; placeholder: string; shapes: string[]; agent: boolean }[];
  said?: string;
  /** The raw body, for the one assertion a parsed answer cannot make: that a value is in no byte of it. */
  raw: string;
}

async function read(base: string): Promise<Answer> {
  const res = await fetch("http://" + base + "/apis/pii", { headers: HEAD });
  const raw = await res.text();
  return { status: res.status, ...JSON.parse(raw), raw };
}

async function write(base: string, body: Record<string, string | boolean>): Promise<Answer> {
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
    // THE FIVE SPELLINGS 9 DIGITS HAVE (`variantsOf`, owner 2026-12-20): as typed, the flat form, and BOTH
    // groupings in `GROUPING` (3-3-3 and 3-2-4), each joined with a dash and with a space. No dotted one.
    for (const shape of ["#########", "###-###-###", "### ### ###", "###-##-####", "### ## ####"]) {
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

Deno.test("sensitive info: a SHORT value is accepted, stored, and comes back with no shapes", async () => {
  // OWNER, 2026-12-20: a value shorter than 8 characters once its separators are gone is no longer a refusal -
  // it is stored so code can be handed it, and it is NOT MASKED. The server owns no opinion about the length:
  // `loom/pii.ts` `formsOf` is what decides a value has no shapes, and the page draws "not masked — too short"
  // for a row the server answered with `shapes: []`.
  await withServer(async (c) => {
    const short = await write(c.base, { what: "add", name: "pw", value: "1234" });
    assertEquals(short.ok, true, "a short value was refused: " + short.said);
    const row = short.rows.find((r) => r.name === "pw");
    assertEquals(row?.shapes, [], "a short value came back with shapes it is never replaced as");
    assertEquals(row?.placeholder, "[[masked pw]]");
    assert(!short.raw.includes("1234"), "the answer never carries the value");
    // IT IS ON DISK, WHICH IS THE WHOLE POINT: the file is the CLI's own, and it holds what was typed.
    assertEquals(JSON.parse(await Deno.readTextFile(c.at)), [{ name: "pw", literal: "1234" }]);
    // AND A READ AGREES: the shapes stay empty on the next answer too.
    const again = await read(c.base);
    assertEquals(again.rows.find((r) => r.name === "pw")?.shapes, []);
  });
});

Deno.test("sensitive info: the empty value and the name's alphabet are the CLI's rules, and write nothing", async () => {
  await withServer(async (c) => {
    // NOTHING IS LEFT ONCE THE SEPARATORS ARE GONE: that IS a refusal, and it echoes no value either.
    const empty = await write(c.base, { what: "add", name: "blank", value: "---" });
    assertEquals(empty.ok, false);
    assertStringIncludes(empty.said ?? "", "there is no value there");
    const badName = await write(c.base, { what: "add", name: "not a name", value: SIN });
    assertEquals(badName.ok, false);
    assertStringIncludes(badName.said ?? "", "is not a name");
    // AND NOTHING WAS WRITTEN BY EITHER.
    const gone = await Deno.stat(c.at).catch(() => null);
    assertEquals(gone, null, "no file, because nothing was ever saved");
  });
});

Deno.test("sensitive info: `edit` renames, replaces, or both - and refuses a name another value has", async () => {
  await withServer(async (c) => {
    await write(c.base, { what: "add", name: "sin", value: SIN });
    await write(c.base, { what: "add", name: "card", value: "4111111111111111" });

    // (A) A RENAME: `to` differs and NO value is sent, which is what an editor with an empty value box sends.
    const renamed = await write(c.base, { what: "edit", name: "sin", to: "sin_bc" });
    assertEquals(renamed.ok, true, "the rename was refused: " + renamed.said);
    assertEquals(renamed.rows.map((r) => r.name), ["sin_bc", "card"]);
    assertEquals(renamed.rows[0].placeholder, "[[masked sin_bc]]");
    // THE VALUE TRAVELLED: a rename is not a replacement, and the shapes are the ones the old value made.
    assertStringIncludes(renamed.rows[0].shapes.join(" "), "###-###-### ##");
    assert(
      renamed.rows[0].shapes.every((f) => /^[#. ()-]+$/.test(f)),
      "every shape is # and separators, as the add's are",
    );
    assert(!renamed.raw.includes(SIN), "the answer carried the value");
    assertEquals(
      JSON.parse(await Deno.readTextFile(c.at)),
      [{ name: "sin_bc", literal: SIN }, { name: "card", literal: "4111111111111111" }],
    );

    // (B) A REPLACEMENT: the name stays and the value changes - and the OLD value stops being masked.
    const replaced = await write(c.base, {
      what: "edit",
      name: "sin_bc",
      to: "sin_bc",
      value: "987654321",
    });
    assertEquals(replaced.ok, true, "the replacement was refused: " + replaced.said);
    assertEquals(replaced.rows.length, 2, "one name, one value: a replacement adds no entry");
    assert(!replaced.raw.includes("987654321"), "the answer carried the new value");
    assert(!replaced.raw.includes(SIN), "nor the old one");
    // AN EMPTY VALUE IS A RENAME AND NOT 'REPLACE IT WITH NOTHING': the value box of an editor can only be empty.
    const empty = await write(c.base, { what: "edit", name: "sin_bc", to: "sin_bc", value: "" });
    assertEquals(empty.ok, true, "an empty value box was refused: " + empty.said);
    assertEquals(
      JSON.parse(await Deno.readTextFile(c.at))[0],
      { name: "sin_bc", literal: "987654321" },
      "an empty box left the value alone",
    );

    // (C) AND IT OWNS NO RULE EITHER: the duplicate, the unknown name and whether a value is masked at all
    // are `loom/pii.ts`'s, answered here as sentences and never as digits.
    const dup = await write(c.base, { what: "edit", name: "sin_bc", to: "card" });
    assertEquals(dup.ok, false, "a rename onto a taken name was accepted");
    assertStringIncludes(dup.said ?? "", "is already registered");
    assert(!dup.raw.includes("4111"), "the refusal carried a value");
    const ghost = await write(c.base, { what: "edit", name: "nothing", to: "anything" });
    assertEquals(ghost.ok, false);
    assertStringIncludes(ghost.said ?? "", "there is no value registered as");
    // A SHORT VALUE ON EDIT IS STORED AND NOT MASKED: the row comes back with no shapes.
    const short = await write(c.base, { what: "edit", name: "card", to: "card", value: "1234" });
    assertEquals(short.ok, true);
    assertEquals(short.rows.find((r) => r.name === "card")?.shapes, []);
    assert(!short.raw.includes("1234"), "the answer never carries the value");
    // AND EVERY ANSWER CARRIES THE LIST, refusals included.
    assertEquals(short.rows.length, 2);
  });
});

Deno.test("sensitive info: the agent flag rides add and edit, and an edit without it leaves it alone", async () => {
  await withServer(async (c) => {
    const added = await write(c.base, {
      what: "add",
      name: "cf",
      value: "abcdefgh12345678",
      agent: true,
    });
    assertEquals(added.ok, true, "the add was refused: " + added.said);
    assertEquals(added.rows[0].agent, true, "the row the page draws must say the agent may use it");
    // AN EDIT WITH NO `agent` KEEPS IT (the page sends the checkbox's state, but a caller that omits it is
    // not clearing it).
    const renamed = await write(c.base, { what: "edit", name: "cf", to: "cf2", value: "" });
    assertEquals(renamed.ok, true, "the edit was refused: " + renamed.said);
    assertEquals(renamed.rows[0].name, "cf2");
    assertEquals(renamed.rows[0].agent, true);
    // AND `agent: false` CLEARS IT.
    const off = await write(c.base, {
      what: "edit",
      name: "cf2",
      to: "cf2",
      value: "",
      agent: false,
    });
    assertEquals(off.ok, true, "the edit was refused: " + off.said);
    assertEquals(off.rows[0].agent, false);
  });
});

Deno.test("sensitive info: a name that is a configured model's key cannot be marked agent: true", async () => {
  // **REFUSED FROM THE DATA**: a name an entry's `keyEntry` uses (or the protocol's own default name) is a
  // MODEL KEY, and a key is never handed to the agent's code - so the checkbox cannot turn it on, by add or
  // by edit (an edit onto such a name included).
  await withServer(async (c) => {
    writeConfig(
      {
        providers: {
          svc: { protocol: "openai", baseUrl: "http://x/v1", keyEntry: "OPENAI_API_KEY" },
        },
      },
      { home: c.home },
    );
    const refusedAdd = await write(c.base, {
      what: "add",
      name: "OPENAI_API_KEY",
      value: "sk-abcdefgh12345678",
      agent: true,
    });
    assertEquals(refusedAdd.ok, false, "a model key was marked agent: true");
    assertStringIncludes(refusedAdd.said ?? "", "model");
    assertEquals(refusedAdd.rows, [], "the refused add wrote the entry");
    // THE SAME VALUE WITHOUT THE FLAG IS FINE - and the flag is off.
    const plain = await write(c.base, {
      what: "add",
      name: "OPENAI_API_KEY",
      value: "sk-abcdefgh12345678",
    });
    assertEquals(plain.ok, true, plain.said);
    assertEquals(plain.rows[0].agent, false);
    // THE CHECKBOX CANNOT FLIP IT ON EITHER, on an edit that names the same name...
    const refusedEdit = await write(c.base, {
      what: "edit",
      name: "OPENAI_API_KEY",
      to: "OPENAI_API_KEY",
      agent: true,
    });
    assertEquals(refusedEdit.ok, false, "an edit marked a model key agent: true");
    assertStringIncludes(refusedEdit.said ?? "", "model");
    assertEquals(refusedEdit.rows[0].agent, false);
    // ...AND ON A RENAME ONTO IT: the new name is the one that would carry the flag.
    const other = await write(c.base, {
      what: "add",
      name: "cf",
      value: "abcdefgh12345678",
      agent: true,
    });
    assertEquals(other.ok, true, other.said);
    assert(other.rows.find((r) => r.name === "cf")?.agent === true);
    const ontoIt = await write(c.base, {
      what: "edit",
      name: "cf",
      to: "OPENAI_API_KEY",
      agent: true,
    });
    assertEquals(ontoIt.ok, false, "a rename onto a model key's name carried the flag");
    assertStringIncludes(ontoIt.said ?? "", "model");
    assertEquals(ontoIt.rows.find((r) => r.name === "cf")?.agent, true, "the refused edit wrote");
  });
});

Deno.test("sensitive info: the guard is the protocol table + the entries - a protocol's key is refused whatever the file says", async () => {
  // **A FIXED LIST, NOT AN INFERENCE**: `--provider openai:MODEL` is a one-off that reads
  // `ADAPTER_KEY_VARS.openai` whatever the config holds, so OPENAI_API_KEY / ANTHROPIC_API_KEY are refused
  // `agent: true` on a machine with no file, with a bare-protocol default, and with entries beside it.
  await withServer(async (c) => {
    // NO FILE AT ALL.
    const triple = await write(c.base, {
      what: "add",
      name: "OPENAI_API_KEY",
      value: "sk-abcdefgh12345678",
      agent: true,
    });
    assertEquals(triple.ok, false, "a protocol's key was marked agent: true");
    assertStringIncludes(triple.said ?? "", "model");
    assertEquals(triple.rows, [], "the refused add wrote the entry");
    // ...and stored WITHOUT the flag it is fine.
    const plain = await write(c.base, {
      what: "add",
      name: "OPENAI_API_KEY",
      value: "sk-abcdefgh12345678",
    });
    assertEquals(plain.ok, true, plain.said);
    assertEquals(plain.rows[0].agent, false);
    // A FILE WITH AN ENTRY AND A BARE-PROTOCOL DEFAULT: the entry's own key AND the protocol's are refused.
    writeConfig(
      {
        default: "openai:gpt-4o-mini",
        providers: { work: { protocol: "anthropic", keyEntry: "WORK_KEY" } },
      },
      { home: c.home },
    );
    for (const name of ["ANTHROPIC_API_KEY", "WORK_KEY"]) {
      const refused = await write(c.base, {
        what: "add",
        name,
        value: "sk-abcdefgh12345678",
        agent: true,
      });
      assertEquals(refused.ok, false, name + " was marked agent: true");
      assertStringIncludes(refused.said ?? "", "model");
    }
    // A NAME THAT IS NOT A MODEL'S KEY KEEPS THE FLAG.
    const other = await write(c.base, {
      what: "add",
      name: "cf",
      value: "abcdefgh12345678",
      agent: true,
    });
    assertEquals(other.ok, true, other.said);
    assert(other.rows.find((r) => r.name === "cf")?.agent === true);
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
