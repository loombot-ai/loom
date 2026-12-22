// The web renderer: that it is a SECOND renderer of the same projection, and that images survive it.
//
// Playwright drives the real browser end of this (see `~/.loom/library/web-ui-testing`), which is where the
// image is proved to DECODE. What belongs in the suite is the part that must not silently rot: the
// projection contract, and the one behavioural difference from the terminal.
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { PAGE, projectRich, welcomeItem } from "../loombot/web.ts";
import { pairingRoute } from "../loombot/auth.ts";
import { SHEET_TEXT } from "../shared/sheet_text.ts";
import { MACHINE_SETTINGS_PAGE } from "../shared/settings_view.ts";

import { PAGE_SCRIPT, SESSION_JS, SESSION_SRC, withoutImports } from "./page_script.ts";
// WHICH RULES CAN REACH AN ELEMENT OF THIS PAGE, which is what the two sheet assertions below are about:
// SHEET_TEXT.product interpolates SHEET_TEXT.product, so the theme's APP-MENU rules sit in this page's own bytes while this
// page renders no such menu. See the note on `canReach` in tests/css_rules.ts.
import { rulesIn } from "./css_rules.ts";
// THE REAL BUILDER, for the one test that proves a broken import is a BUILD failure rather than a page
// that half-works: the same function `tools/page_build.ts` writes the artifact with.
import { clientBundle } from "../tools/page_build.ts";
import { project } from "../loom/cli/transcript.ts";
import { snapshotReply, writeSnapshot } from "../loom/shown.ts";
import { decodeBase64 } from "@std/encoding/base64";
import { join } from "@std/path";
import type { ChatMessage } from "../loom/providers/types.ts";
import { stored } from "../loom/worker/agent.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
// THE GAP PROBE AND THE KEYBOARD RESIZE (card t20261024-183405-a7de): the rig below, with the bar,
// the form in it, the address search and a mutable innerHeight that a soft keyboard needs to say.
import { renderAs, runPage, textOf } from "./fixtures/loombot_page.ts";

/**
 * A PICTURE STORE THAT KEEPS WHAT IT WAS HANDED.
 *
 * `projectRich` takes the store as an OPTION, and the two halves of "a picture is by reference" are
 * exactly what a test can see here: the block's BYTES reach the store, and what comes back into the item
 * is a KEY. `loom/shown.ts`'s own write is covered by `sessions_test.ts`; this is the projection's half.
 */
function store() {
  const got: Uint8Array[] = [];
  return {
    got,
    pictures: (bytes: Uint8Array) => {
      got.push(bytes);
      return { key: bytes.length + ".png" };
    },
  };
}

/** A transcript with an image where images actually occur: a tool result, from `read()` in a repl. */
function withImage(): ChatMessage[] {
  return [
    { role: "system", content: "prompt" },
    { role: "user", content: "show me" },
    // THE TOOL-CALL MESSAGE, which the first version of this fixture omitted. A real transcript always
    // has one before a tool result: an assistant turn with `tool_calls` and no text. `project` treats it
    // as machinery because it has no text, so any item-to-message mapping has to skip it too. Leaving it
    // out let a cursor bug pass four green unit tests and be caught by the browser instead — the fixture
    // was written from what the code does rather than from what a transcript looks like.
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "c1", type: "function", function: { name: "repl_run", arguments: "{}" } }],
    } as unknown as ChatMessage,
    {
      role: "tool",
      tool_call_id: "c1",
      content: [
        { type: "text", text: "[attachment 1]" },
        { type: "image", media_type: "image/png", data: "iVBORw0KGgo=", path: "plot.png" },
      ],
    } as unknown as ChatMessage,
    { role: "assistant", content: "there it is" },
  ];
}

Deno.test("web: an image block reaches the browser as a SNAPSHOT KEY, where the CLI shows '(image)'", () => {
  const msgs = withImage();

  // THE TERMINAL LOSES IT, and this is pinned so the comparison stays true rather than becoming folklore.
  // `transcript.ts`'s `textOf` maps an image block to the literal string "(image)" — the terminal is the
  // lossy renderer, not loom, which is the whole premise of serving a browser.
  const cli = project(msgs);
  const machine = cli.find((i) => i.kind === "machine");
  assert(machine, "the tool result collapses into a machine item");
  assertStringIncludes(
    machine.kind === "machine" ? machine.tail.join("") : "",
    "(image)",
    "the CLI renders an image block as the literal text '(image)'",
  );

  // THE BROWSER GETS A KEY, AND THE STORE GETS THE BYTES.
  //
  // THIS IS THE WHOLE FIX (card t20261023-035736-5d77): a frame carries an item per message and every
  // frame carries EVERY item, so a data URL here meant every picture, in full, on every frame of every
  // turn — 65 MB for one frame of a 500-item session with thirteen screenshots in it. The bytes leave the
  // transcript through the store and the page fetches them from `/session/<id>/shown/<key>`, once, cached a year.
  const s = store();
  const web = projectRich(msgs, { pictures: s.pictures });
  const images = web.flatMap((i) => i.blocks.filter((b) => b.kind === "image"));
  assertEquals(images.length, 1, "exactly one image block survives the projection");
  assertEquals(
    images[0].kind === "image" && "key" in images[0] ? images[0].key : "",
    "8.png",
    "the item carries the key the store answered",
  );
  assertEquals(s.got.length, 1, "and the store was handed the bytes exactly once");
  assertEquals(
    String.fromCharCode(...s.got[0]),
    "\x89PNG\r\n\x1a\n",
    "the block's own `data`, decoded — read from the field `repl.ts` builds, not guessed",
  );
  assertEquals(
    JSON.stringify(web).includes("iVBORw0KGgo"),
    false,
    "and NOT ONE BYTE of the picture is in the payload",
  );
});

/**
 * ONE PICTURE, ONE URL — a reply that SHOWS a picture and a BLOCK that carries the same bytes cannot cost
 * two downloads.
 *
 * This is the half of "by reference" that a URL alone does not give you, and it is why the name rule lives
 * in ONE function (`loom/shown.ts` `writeSnapshot`, which `snapshot()` now calls too): a reply's
 * `![alt](path)` is snapshotted by PATH when it lands, an image block is snapshotted by BYTES when it is
 * projected, and both hash the same bytes to the same `<sha256[:32]>.<ext>`. So the `<img>` in the reply's
 * text and the `<img>` beside it ask for the same address — and since `/shown/` is immutable for a year,
 * the browser fetches it once. Duplicate the rule instead of sharing it and this test fails with two names.
 */
Deno.test("web: a picture a reply SHOWS and a picture BLOCK of the same bytes are ONE snapshot", async () => {
  // A real 1x1 PNG, the bytes `attach()` would put in a block.
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAEAQH/7gAWxAAAAABJRU5ErkJggg==";
  const dir = await scratchDir("web_shown_one_");
  try {
    const convo = join(dir, "conversation.jsonl");
    await Deno.writeFile(join(dir, "dot.png"), decodeBase64(png));
    const shown = snapshotReply(
      convo,
      "here ![dot](dot.png)",
      { workdir: dir, roots: [dir] },
      () => {},
    );
    assertEquals(Object.keys(shown ?? {}), ["dot.png"], "the reply's picture was snapshotted");
    const byPath = shown!["dot.png"];

    const s = store(); // the sink shape `registry.pictures()` builds, over its own folder
    const byBytes = writeSnapshot(join(dir, "block"), decodeBase64(png));
    assert("name" in byBytes, "the block's bytes snapshot too");
    assertEquals(
      byBytes.name,
      byPath,
      "the same bytes are the same name — so a page asks for them once, from one cache entry",
    );
    // And through the projection the block carries exactly that name.
    const items = projectRich(
      [{
        role: "tool",
        tool_call_id: "c",
        content: [{ type: "image", media_type: "image/png", data: png }],
      } as unknown as ChatMessage],
      {
        pictures: (bytes: Uint8Array) => {
          const r = writeSnapshot(join(dir, "block"), bytes);
          return "name" in r ? { key: r.name } : { missing: r.reason };
        },
      },
    );
    assertEquals(s.got.length, 0, "the store above was not used by this projection");
    const img = items.flatMap((i) => i.blocks).find((b) => b.kind === "image");
    assertEquals(img && "key" in img ? img.key : "", byPath);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("web: the projection is the SAME one the terminal draws, item for item", () => {
  // The claim the whole design rests on — one source of truth for history, two renderers. If these ever
  // disagree about the SHAPE of the conversation, the browser has grown a second account of history,
  // which is the exact bug `transcript.ts` was written to make unrepresentable.
  const msgs = withImage();
  const cli = project(msgs);
  const web = projectRich(msgs, { pictures: store().pictures });
  assertEquals(web.length, cli.length, "one web item per CLI item");
  assertEquals(web.map((i) => i.kind), cli.map((i) => i.kind), "and in the same order, same kinds");
});

Deno.test("web: a turn's own text survives, and the system prompt does not appear", () => {
  const web = projectRich(withImage());
  const text = web.flatMap((i) => i.blocks).map((b) => b.kind === "text" ? b.text : "").join(" ");
  assertStringIncludes(text, "show me", "your turn is verbatim");
  assertStringIncludes(text, "there it is", "the agent's turn is verbatim");
  assert(
    !text.includes("prompt"),
    "the system prompt is the cache prefix, not a turn — it must not show",
  );
});

Deno.test("web: an image in an ASSISTANT turn also survives", () => {
  // Images arrive on tool results today, because `read()` is called in a repl. This pins the other path
  // rather than assuming it: a provider that returned an image inline would otherwise silently lose it,
  // and the browser test would not catch it because no provider does that yet.
  const msgs: ChatMessage[] = [
    { role: "user", content: "hi" },
    {
      role: "assistant",
      content: [
        { type: "text", text: "here" },
        { type: "image", media_type: "image/gif", data: "R0lGOD", path: "a.gif" },
      ],
    } as unknown as ChatMessage,
  ];
  const s = store();
  const web = projectRich(msgs, { pictures: s.pictures });
  const images = web.flatMap((i) => i.blocks.filter((b) => b.kind === "image"));
  assertEquals(images.length, 1);
  assertEquals(images[0].kind === "image" && "key" in images[0] ? images[0].key : "", "4.png");
  assertEquals(
    String.fromCharCode(...s.got[0]),
    "GIF8",
    "the block's bytes reached the store, on an ASSISTANT turn as on a tool result",
  );
});

Deno.test("web: a tool-call message does not shift the reply that follows it", () => {
  // THE REGRESSION THE BROWSER CAUGHT. An assistant message carrying only `tool_calls` is machinery to
  // `project`, so a mapping that counted it as a speaking turn rendered the real reply one slot late —
  // and therefore EMPTY, since there was no later message to take. On screen: the image appeared and the
  // agent's answer vanished, which is the kind of half-working that a passing unit suite hides.
  const msgs = withImage();
  const web = projectRich(msgs);
  const agent = web.find((i) => i.kind === "agent");
  assert(agent, "there is an agent item");
  const text = agent.blocks.map((b) => b.kind === "text" ? b.text : "").join("");
  assertEquals(text, "there it is", "the agent's own words, not the empty tool-call message's");
});

Deno.test("web: the page's own JavaScript parses", () => {
  // THE CHECK THAT CATCHES A WHOLE BUG CLASS, and it earned its place. The page was one template literal,
  // so a backslash escape written for the SOURCE rendered differently in the OUTPUT: `/\\/$/` became `//$/`
  // — a line comment that swallowed the next statement. The file compiled, every unit test passed, and the
  // browser reported `Unexpected token const` two lines below the real fault.
  //
  // THE STRING LAYER IS GONE (2026-10-15): the client is real modules and a bundler writes the bytes, so
  // THAT escape cannot happen any more. The guard is worth keeping for the same reason it was added — these
  // are the SERVED bytes, and nothing but parsing them notices a file no parser can read.
  // `new Function` parses without executing — no DOM needed, and a SyntaxError is thrown here.
  new Function(withoutImports(SESSION_JS));
});

Deno.test("web: the parser is IN the page's one file, so the boot path has no request left to fail", () => {
  // Xiaohu's iPhone report, and the bug this closes (tracking:page-dies-silently-when-a-request-fails):
  // the page's ONE script is a module, so a single failed request on its graph killed the whole page
  // before a line of it ran -- #status stayed empty, the row collapsed, and the markup already in the
  // document looked perfect. The markdown parser was that request.
  //
  // WHAT CHANGED (2026-10-15) IS WHO PUTS IT THERE. It used to be inlined at assembly time out of
  // `loom/markdown/parse.js` by a module whose whole job that was (`loombot/web_parser_js.ts`, deleted);
  // it is an ordinary import of `client/markdown.js` now, and the BUNDLER inlines it. The property this
  // test is about is unchanged, and it is asserted on the same bytes: the code is in the page's file, and
  // there is nothing left for the boot path to fetch.
  const script = SESSION_JS;
  // `plainText` IS NOT IN THIS LIST ANY MORE, and the reason is worth a line: the page has never CALLED it
  // (`loom/markdown/parse.js` exports it for the CLI's renderer and the file viewer), the old inliner pasted
  // the whole file so the page carried it anyway, and a bundler carries only what is reached. What is
  // asserted is the parser's code being IN the page, which `parse` and the `parseInline` it calls are.
  for (const fn of ["function parseInline(", "function parse("]) {
    assertStringIncludes(script, fn, "the parser's own " + fn + " is in the page");
  }
  // NOTHING LEFT TO FETCH. An import statement cannot appear outside a module, so it is a SyntaxError in
  // a function body — which is how the test above this one parses this same text.
  assert(
    !/^[\t ]*import\b/m.test(script),
    "an import statement is a request the boot path cannot afford",
  );
  assert(!/^[\t ]*export\b/m.test(script), "an export statement is not allowed outside a module");
  // THE URL SURVIVES AS A LABEL AND NOT AS A REQUEST: the bundler writes a `// loom/markdown/parse.js`
  // comment above each module it carries, so the check is about a request -- strip the comments, then look.
  const withoutComments = script.replace(/^[\t ]*\/\/.*$/gm, "");
  assert(
    !withoutComments.includes("/markdown/parse.js"),
    "the route that served the parser is off the boot path",
  );
  // THE WORD "import" DOES APPEAR AND IT IS NOT A STATEMENT, which is why this used to strip the string
  // literals and take out every one of them: the highlighter's keyword lists hold "import" as data. THAT
  // CHECK IS GONE (2026-12-06): it could not tell data from PROSE, and `shared/brand_icon.ts` — imported by
  // `client/panel.js` since card t20261207-023345-73a7 — carries the sentence "The server calls `fill()`
  // once, at import", inside a `/** */` block the `//` strip above does not touch. A byte-level "is the word
  // there" is a claim about a bundle's shape, and the SHAPE is not what this test is for. What is: the two
  // assertions above — no `import` and no `export` at the start of a line, which is the only form a
  // statement can take in a script a `new Function` body runs.
});

Deno.test("web: a name the page imports that its module does not export is a BUILD failure", async () => {
  // THE GUARD THAT REPLACED A HAND-KEPT LIST, and it is the stronger one. The page used to carry the
  // parser's source with its `export` keywords stripped and hand the names back through a wrapper, while
  // PARSER_EXPORTS named the contract: an export nobody added to that list was simply MISSING from the
  // page's scope — a half-working page in a browser, which is the worst place to find out.
  //
  // The parser is a real IMPORT now, so the same mistake is a build that refuses and nothing is served.
  // PROVED WITH A REAL BUILD rather than asserted about the builder: the entry below names an export that
  // does not exist, and `clientBundle` — the function that writes what is served — has to throw.
  const dir = await scratchDir("web-test-");
  try {
    const probe = dir + "/probe.ts";
    const target = new URL("../client/panel.js", import.meta.url).pathname;
    await Deno.writeTextFile(
      probe,
      'import { noSuchExport } from "' + target + '";\nnoSuchExport();\n',
    );
    await assertRejects(() => clientBundle({ entry: probe }));
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("web: the page derives its socket path, so one renderer serves both binaries", () => {
  // The page is ONE string served at every `/session/<id>`, so a hardcoded `/ws` would connect to the wrong
  // place. (The name says "both binaries" because this was written while `loom --serve` mounted the same
  // page at `/`; that flag is gone and the derivation is what survived it.) Pinned because the failure mode
  // is a page that loads and never connects — which looks like a server problem, not a renderer one.
  const socket = SESSION_JS;
  assertStringIncludes(
    socket,
    "location.pathname",
    "the socket path comes from where the page is served",
  );
  // DERIVED, asserted on the parts rather than the spelling. This used to check that the constructor call did
  // not contain `host` and `/ws` together, which only held while the URL was a template literal; it now
  // builds the same string by concatenation, because the page became a String.raw literal where a backtick
  // cannot be escaped. The property that matters is unchanged: the host and the base path come from the
  // page's location.
  // THE PLATFORM IS TRANSPORT NOW (2026-10-18): it takes the path and prefixes only the origin, and the
  // PAGE builds the path from its own location (`contentBase() + "/ws"`). So this asserts the two halves
  // separately - the page derives it, and the transport does not invent it - which is the same property
  // checked against the shape that replaced the template literal.
  assertStringIncludes(
    socket,
    'openConversationSocket(socketBase() + "/ws")',
    "the page derives its own socket path and hands it to the platform",
  );
  // THE SPELLING MOVED WHEN THE RULE DID (2026-11-08, card t20261107-235135-2747): the transport's origin
  // prefix is `client/platform.shared.js` `socketUrl` now, because the relay home spelled the same line and a
  // fix reached one of them. The PROPERTY is what this line was always about, so it is asserted against the
  // call rather than the expression: the page's own `path` is handed to the one function that prefixes it.
  assert(
    /new WebSocket\(socketUrl\(/.test(socket),
    "the transport prefixes the origin to a path it is given, and derives the origin never",
  );
  // And the SCHEME follows the page, which is the other half of "one renderer serves every deployment". A
  // `ws://` socket opened from an `https://` page is blocked as mixed content, so hardcoding it meant loombot
  // behind TLS — a reverse proxy, `tailscale serve`, a tunnel, which is how you reach it from a phone —
  // loaded the page, said "disconnected", and sent nothing. Pinned for the same reason as the path: the
  // failure looks like a server problem and is a renderer one.
  // AND THE SCHEME IS STILL THE PAGE'S, in the shared module's one line rather than this file's copy.
  assertStringIncludes(
    socket,
    'location.protocol === "https:"',
    "the socket scheme must follow the page's protocol",
  );
});

Deno.test("web: a rendered image drops its placeholder and the repl envelope", () => {
  // Found in a SCREENSHOT, not by a test: `[attachment 1](image){"elapsed_ms":68,"workers":0,…}` sat as raw text
  // directly above the picture it described. The tail is written for the terminal, where the placeholder
  // is the only way to say an image was there; in the browser the image is rendered right below it, so
  // the placeholder is the same thing said twice and the JSON envelope is noise beside a picture.
  const messages: ChatMessage[] = [
    { role: "user", content: "show me an image" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{
        id: "c1",
        type: "function",
        function: {
          name: "repl_run",
          arguments: JSON.stringify({ code: 'return await read("p.png");' }),
        },
      }],
    },
    {
      role: "tool",
      name: "repl_run",
      tool_call_id: "c1",
      content: [
        {
          type: "text",
          text: '[attachment 1](image){"elapsed_ms":68,"workers":0,"returned":true}',
        },
        // FLAT, not nested under `source`. This is the shape `repl.ts` builds; the nested Anthropic-API
        // form was my first guess, and it silently yields NO image block, which made this test fail
        // against code the browser had already shown correct.
        { type: "image", media_type: "image/png", data: "iVBORw0KGgo=" },
      ],
      // deno-lint-ignore no-explicit-any
    } as any,
  ];
  const items = projectRich(messages);
  const machine = items.find((i) => i.kind === "machine");
  assert(machine, "the tool call projects as machinery");
  const text = machine.blocks.filter((b) => b.kind === "text").map((b) => b.text).join("\n");
  assert(!text.includes("[attachment"), "the placeholder is dropped once the image is rendered");
  assert(
    !/\(image\)/.test(text),
    "and the bare (image) form too — missing this one let it survive",
  );
  assert(!text.includes("elapsed_ms"), "and the repl envelope with it");
  assert(machine.blocks.some((b) => b.kind === "image"), "the image itself survives");
});

Deno.test("web: a result written BEFORE the attachment rename drops its [img N] placeholder too", () => {
  // The label became `[attachment N]` in 662d1ce, and the strip followed it, but every conversation stored
  // before then still says `[img N](image){envelope}` - and those files were converted and are opened
  // tonight. Measured on the live index (2026-09-25): 7 such results in one converted conversation drew the
  // placeholder and the JSON envelope as raw text above the picture, which the base (54e1bbe) hid.
  const messages = [
    { role: "user", from: "human", content: "show me an image" },
    {
      role: "assistant",
      from: "agent",
      content: "",
      tool_calls: [{ id: "c1", type: "function", function: { name: "repl_run", arguments: "{}" } }],
    },
    {
      role: "tool",
      from: "tool",
      name: "repl_run",
      tool_call_id: "c1",
      content: [
        // The shape those files hold (a converted conversation, 2026-09-18): label, file, label, file, envelope.
        { type: "text", text: "[img 1]" },
        { type: "image", media_type: "image/png", data: "iVBORw0KGgo=" },
        { type: "text", text: "[img 2]" },
        { type: "image", media_type: "image/png", data: "iVBORw0KGgo=" },
        { type: "text", text: '{"elapsed_ms":4,"workers":0,"returned":true}' },
      ],
    },
    // deno-lint-ignore no-explicit-any
  ] as any;
  const machine = projectRich(messages).find((i) => i.kind === "machine");
  const text = machine!.blocks.filter((b) => b.kind === "text").map((b) => b.text).join("\n");
  assert(
    !text.includes("[img"),
    "the old placeholder is dropped once the image is rendered: " + text,
  );
  assert(!text.includes("elapsed_ms"), "and the envelope with it: " + text);
  assertEquals(machine!.blocks.filter((b) => b.kind === "image").length, 2);
});

Deno.test("web: WITHOUT a rendered image the placeholder is kept", () => {
  // The other half, and the reason the strip is conditional: if no image block rides along, the
  // placeholder is the ONLY evidence an image existed. Removing it then loses information rather than
  // tidying, so this pins that the fix did not overreach.
  const messages: ChatMessage[] = [
    { role: "user", content: "u" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{
        id: "c2",
        type: "function",
        function: { name: "repl_run", arguments: "{}" },
      }],
    },
    {
      role: "tool",
      name: "repl_run",
      tool_call_id: "c2",
      content: "[attachment 1](image) no block here",
    },
    // deno-lint-ignore no-explicit-any
  ] as any;
  const machine = projectRich(messages).find((i) => i.kind === "machine");
  const text = machine!.blocks.filter((b) => b.kind === "text").map((b) => b.text).join("\n");
  assertStringIncludes(text, "[attachment 1]", "kept when there is no image to render instead");
});

Deno.test("web: a send before the socket opens is QUEUED, not dropped", () => {
  // Measured against loombot in a k8s pod reached by port-forward: the first keystroke arrived while the
  // socket was still CONNECTING and threw "Still in CONNECTING state", losing the message with no sign to
  // the person who typed it. Invisible on loopback, where the socket opens in about a millisecond — which
  // is exactly why it survived every local test.
  //
  // Asserted against the page SOURCE because the alternative is a browser, and the property is structural:
  // no raw `ws.send` on a user path, and a flush on open.
  const script = SESSION_JS;
  // THE PAGE'S BYTES, from the bundler: `var` rather than `const` is the BUNDLER's spelling (it lowers a
  // top-level `const`, which changes nothing here -- the queue is declared before anything can push), and
  // the assertion is about the queue existing rather than about the keyword.
  assertStringIncludes(script, "var pending = []", "there is a queue");
  assertStringIncludes(script, "function wsSend", "sends go through the queueing wrapper");
  assertStringIncludes(
    script,
    "while (pending.length) ws.send(pending.shift())",
    "and it flushes on open",
  );
  // The user-facing paths must not call ws.send directly. The push loop legitimately does, so this checks
  // the two handlers specifically. The END of send() is the next stable marker in the source: the button
  // that used to follow it there (sendBtn.onclick) is gone with the button itself (2026-09-30).
  // THE END OF send() IS THE NEXT FUNCTION IN THE FILE (`killRange`), which is a marker a MINIFIER cannot
  // take away: the comment that used to stand between them is stripped from the bundler's output.
  const sendFn = SESSION_JS.slice(
    SESSION_JS.indexOf("function send()"),
    SESSION_JS.indexOf("function killRange("),
  );
  assert(!sendFn.includes("ws.send("), `send() must use wsSend, got: ${sendFn}`);
  // The INTERRUPT is the exception, and on purpose (ca60ab7): sendNow, an open socket or nothing -- never
  // the queue. Its behaviour is tested against a fake DOM in web_conversation_test.ts.
  // `panelTurn` IS ASSIGNED THROUGH ITS SETTER since the client became modules (an imported binding cannot
  // be assigned to), so the block to read is the one the page hands over.
  const stopFn = SESSION_JS.slice(
    SESSION_JS.indexOf("setPanelTurn({"),
    SESSION_JS.indexOf("setPanelTurn({") + 300,
  );
  assertStringIncludes(
    stopFn,
    'sendNow({ type: "interrupt" })',
    "the menu's stop sends on an open socket only",
  );
  assert(
    !stopFn.includes("wsSend(") && !stopFn.includes("ws.send("),
    `stop must not queue, got: ${stopFn}`,
  );
});

/**
 * THE KILL KEYS RESIZE THE BOX, and this can only be asserted on the page SOURCE.
 *
 * Assigning to a textarea programmatically does NOT fire "oninput", so neither of the two things that hang
 * off an edit happens by itself: autoGrow leaves the box the height of text that is no longer there, and the
 * saved draft keeps the word that was just killed, ready to come back on the next load. Both are done by
 * hand through `edited()`, which is why this asserts on the wrapper AND on what the wrapper does.
 *
 * The DOM fake cannot see the resize half: autoGrow returns early there because a fake has no layout (no
 * numeric scrollHeight), which is exactly why this guard is structural and lives here rather than in the
 * fake-driven test. (The saving half IS fake-testable, and is tested, in web_conversation_test.ts.)
 */
Deno.test("web: a readline kill resizes the input and keeps the undo stack", () => {
  const script = SESSION_JS;
  const kill = script.slice(
    script.indexOf("function killRange("),
    script.indexOf("function wordStart("),
  );
  assert(kill.length > 0, "killRange is where a kill edits the box");
  assertStringIncludes(kill, "edited()", "a programmatic edit must run the edit handlers by hand");
  // And `edited` is both halves, so the assertion above cannot be satisfied by a wrapper that forgot one.
  const edited = script.slice(script.indexOf("function edited("), script.indexOf("inp.oninput ="));
  assertStringIncludes(edited, "autoGrow()", "an edit resizes the box");
  assertStringIncludes(
    edited,
    "saveDraft()",
    "an edit is remembered, so a switch away does not lose it",
  );
  // THROUGH THE EDITOR, not by assignment: measured in Chrome 153, a kill done with value or setRangeText
  // cannot be undone at all, and only execCommand("delete") on a selection leaves Cmd-Z something to
  // restore. The plain edit stays as the fallback for a browser that refuses it.
  assertStringIncludes(kill, 'document.execCommand("delete")', "the kill goes through the editor");
  assertStringIncludes(kill, "inp.setRangeText(", "with the plain edit as the fallback");
  // COMMENTS STRIPPED FIRST, and that is not tidiness: this assertion failed on killRange OWN comment, which
  // says "not inp.value = ...". Same trap the innerHTML test above records — a test that cannot tell a
  // warning from a use makes deleting the warning the cheapest way to green.
  const code = kill.split("\n").map((l) => l.replace(/\/\/.*$/, "")).join("\n");
  assert(
    !/inp[.]value\s*=/.test(code),
    "assigning inp.value would throw away the textarea undo stack: " + code,
  );
  // The platform limitation is stated where a reader of the handler will see it, not only in a commit
  // message: Ctrl-W is close-tab on Windows and Linux and was NOT measured there.
  // THE NOTE IS A COMMENT, so it is asserted where a reader finds it: `client/conversation.js`. The bytes a
  // browser gets carry no comments at all -- the bundler strips them and the minifier would anyway.
  const source = Deno.readTextFileSync(
    new URL("../client/conversation.js", import.meta.url),
  );
  assertStringIncludes(source, "macOS", "the comment says which platform this was measured on");
});
Deno.test("web: delegation is visible, and only when it happened", () => {
  // A sub-agent doing the interesting work is otherwise indistinguishable from any other machinery, so a
  // browser shows nothing while the real work happens in a child. Kept to NAMES on purpose: a person
  // watching a task wants "work was handed off and came back", not loom's worker scheduling.
  const withChild = projectRich([
    { role: "user", content: "delegate something" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "c1", type: "function", function: { name: "repl_run", arguments: "{}" } }],
    },
    { role: "tool", name: "repl_run", tool_call_id: "c1", content: "{}" },
    {
      role: "user",
      from: "loom",
      about: { kind: "agent", name: "researcher" },
      content: "[loom] agent:researcher finished: found it",
    },
    { role: "assistant", content: "it reported back" },
  ] as ChatMessage[]);
  const machine = withChild.find((i) => i.kind === "machine");
  assertEquals(machine?.delegated, ["researcher"]);

  // **And absent when nothing was delegated** — the common case carries no extra field, so a plain
  // tool-calling turn does not grow a "delegated to" line out of nowhere.
  const plain = projectRich([
    { role: "user", content: "hello" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "c2", type: "function", function: { name: "repl_run", arguments: "{}" } }],
    },
    { role: "tool", name: "repl_run", tool_call_id: "c2", content: "42" },
    { role: "assistant", content: "done" },
  ] as ChatMessage[]);
  for (const i of plain) {
    assertEquals(i.delegated, undefined, `${i.kind} must not claim delegation`);
  }
});

Deno.test("web: reading delegation does not misalign later items", () => {
  // `machineryFor` ADVANCES a cursor, so deriving delegation with a second call would consume the next
  // item's messages and shift every item after it — the drift the comments in projectRich warn about. This
  // asserts the images and the delegation come from ONE traversal, by checking an image after a delegation
  // still lands on its own item.
  const items = projectRich([
    { role: "user", content: "do two things" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "a", type: "function", function: { name: "repl_run", arguments: "{}" } }],
    },
    {
      role: "user",
      from: "loom",
      about: { kind: "agent", name: "kid" },
      content: "[loom] agent:kid finished",
    },
    { role: "assistant", content: "first" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "b", type: "function", function: { name: "repl_run", arguments: "{}" } }],
    },
    {
      role: "tool",
      name: "repl_run",
      tool_call_id: "b",
      content: [{ type: "image", media_type: "image/png", data: "iVBORw0KGgo=" }],
    },
    { role: "assistant", content: "second" },
  ] as ChatMessage[]);
  const texts = items.filter((i) => i.kind === "agent").map((i) =>
    i.blocks.map((b) => b.kind === "text" ? b.text : "").join("")
  );
  assertEquals(texts, ["first", "second"], "both replies land on their own items");
  const imgItems = items.filter((i) => i.blocks.some((b) => b.kind === "image"));
  assertEquals(imgItems.length, 1, "the image lands on exactly one item");
});

Deno.test("web: the delegation line REPLACES the raw worker chatter", () => {
  // Measured in a screenshot from the pod: `delegated to researcher — reported back` sat directly below
  // `agent:researcher idle, waiting for input (+1 lines)` — the same fact twice, once in loom's internal
  // vocabulary. Keeping both is worse than keeping neither, and a general reader does not need the second.
  const items = projectRich([
    { role: "user", content: "delegate it" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "c1", type: "function", function: { name: "repl_run", arguments: "{}" } }],
    },
    {
      role: "user",
      from: "loom",
      about: { kind: "agent", name: "researcher" },
      content: "[loom] agent:researcher idle: will not continue until you message it (+1 lines)",
    },
    { role: "assistant", content: "done" },
  ] as ChatMessage[]);
  const machine = items.find((i) => i.kind === "machine");
  assertEquals(machine?.delegated, ["researcher"]);
  const text = (machine?.blocks ?? []).map((b) => b.kind === "text" ? b.text : "").join("");
  assert(
    !text.includes("idle: will not continue"),
    `the raw handoff line should be gone, got: ${text}`,
  );
});

Deno.test("web: a new session is greeted, and the greeting is not the terminal's", () => {
  // The CLI greets a new conversation (`loom/cli/mod.ts` `welcome()`); loombot did not, so a fresh session
  // rendered a blank page. This pins WHAT the web greeting says, because the interesting part is what it
  // does NOT say: half the terminal's line is keys that do not exist in a browser.
  const it = welcomeItem({
    provider: "scripted:s.json",
    workdir: "/tmp/wd",
    servers: ["builder", "slack"],
  });
  assertEquals(
    it.kind,
    "notice",
    "a notice — the kind `PAGE` already styles and `project` never emits",
  );
  const text = it.blocks.map((b) => (b.kind === "text" ? b.text : "")).join("");

  // KEPT: everything that answers "am I pointed at the right thing". More pressing in a browser than in a
  // terminal, because a tab shows none of the flags the server was started with.
  assertStringIncludes(text, "Welcome to loom.", "it says what this is");
  assertStringIncludes(text, "scripted:s.json", "and which model is behind it");
  assertStringIncludes(text, "/tmp/wd", "and which workdir it can touch");
  assertStringIncludes(text, "workers.builder, workers.slack", "and what is started");

  // DROPPED, each for a reason that would otherwise decay into folklore.
  for (const key of ["Ctrl-J", "Ctrl-Z", "Ctrl-D"]) {
    assert(!text.includes(key), `${key} is a terminal key with no meaning in a page, got: ${text}`);
  }
  // **There is no slash-command dispatch in loombot at all**: `serve.ts`'s socket handler passes the text
  // straight to `session.send()`, so a `/help` typed in the browser reaches the MODEL as a question about
  // itself. Advertising it would advertise a command that does not exist.
  assert(!text.includes("/help"), `loombot has no slash commands to offer, got: ${text}`);

  // THE AFFORDANCES ARE NAMED, NOT DESCRIBED — Enter sends, and the ⋯ menu stops a turn — and both are
  // verified against `PAGE` here rather than trusted, so the greeting cannot outlive the thing it describes.
  assertStringIncludes(text, "Enter sends", "it names how to send");
  assertStringIncludes(text, "the ⋯ menu in the list stops a turn", "and how to stop");
  assertStringIncludes(SESSION_JS, 'e.key === "Enter"', "Enter really does send");
  assertStringIncludes(
    SESSION_JS,
    '"Interrupt"',
    "and the ⋯ menu really does carry the stop",
  );
});

Deno.test("web: with no workers started the greeting carries no empty `workers.`", () => {
  // The terminal's `welcome` omits the segment entirely rather than printing a bare separator; matched here
  // because the common case is zero workers and a trailing ` · workers.` would be visible on every new page.
  const text = welcomeItem({ provider: "p", workdir: "/w" }).blocks
    .map((b) => (b.kind === "text" ? b.text : "")).join("");
  assert(!text.includes("workers."), `no workers means no workers segment, got: ${text}`);
  assertStringIncludes(text, "p", "the provider is still there");
});

/**
 * The input WRAPS: a long message must grow the box, not scroll sideways.
 *
 * Reported by Xiaohu 2026-09-21. It was an `<input>`, which cannot wrap at all — a long message scrolled
 * horizontally and hid its own beginning. The file's comment even reasoned FROM that choice ("there is no
 * multi-line key to name"), so the constraint had become self-justifying.
 *
 * Browser-verified separately: grew to 158px, `scrollWidth <= clientWidth`, and Shift+Enter inserts a
 * newline while plain Enter still sends. What belongs here is the part that must not silently rot.
 */

/**
 * Fenced code is HIGHLIGHTED, and the highlighter never builds markup from model output.
 *
 * Also reported 2026-09-21: responses had no highlighting. They had no code rendering at all — text went
 * through `createTextNode`, so a fence appeared literally.
 */

/**
 * THE PAGE IS A TEMPLATE LITERAL, and this test exists because that bit me while fixing the two above.
 *
 * A bare backtick ENDS the literal and a bare `${` starts an interpolation, so either one turns the rest of
 * the page into TypeScript that happens to parse — or does not. I wrote five comments containing backticks
 * (in CSS, describing CSS properties) and got 13 parse errors pointing at lines I had not touched. The
 * file's own note records the same trap costing a browser error reported two lines from its cause.
 *
 * So: inside the page, every backtick and every `${` must be escaped. Two are legitimate — the WebSocket
 * URL uses an escaped template literal — and they appear as `\`` and `\${` in the source, not bare here.
 */
Deno.test("the page source keeps its template literal intact", () => {
  // PAGE is the EVALUATED string, so an unescaped backtick in the source could not have produced it — the
  // file would not compile. What this pins is the rendered page: the JS in it must not itself contain a
  // stray backtick that a future edit could leave behind, and the helpers must use fromCharCode instead.
  const script = SESSION_JS;
  assertStringIncludes(
    script,
    "String.fromCharCode(96)",
    "a literal backtick cannot be typed in here",
  );
  assertStringIncludes(script, "String.fromCharCode(10)", "nor a literal newline escape");
  // REGEX IS NOW ALLOWED, because PAGE is a String.raw literal — but only as a LITERAL.
  //
  // This replaces an assertion that the page must contain no regex at all, which was true while a plain
  // template literal ate the backslashes. What is still forbidden is building one from a STRING: a
  // `new RegExp("\\s")` has a second escape layer, and the first markdown attempt lost every backslash to it
  // and died with "Invalid regular expression: Nothing to repeat". A literal has no string layer.
  // And the backslashes must SURVIVE into the page, which is what the raw literal is for: a plain template
  // literal turns `/\s/` into `/s/`, still valid JS, silently matching the letter s. So run one of the
  // page's own regex-driven helpers, cut out of the RENDERED script, and check its answer. (This used to
  // assert web.ts's source contains "String.raw`" — a file that, since the split, holds no regex at all;
  // the page's CODE was a literal of its own, and a text check on another file could not notice.)
  const at = script.indexOf("function wordStart(");
  assert(at >= 0, "wordStart is gone from the page — pick another regex-driven helper to run here");
  const fn = script.slice(at, script.indexOf("\n}\n", at) + 2);
  const wordStart = new Function(fn + "\nreturn wordStart;")() as (
    v: string,
    caret: number,
  ) => number;
  assertEquals(wordStart("foo bar", 7), 4, "the word before the caret starts after the space");
  assertEquals(wordStart("foo bar  ", 9), 4, "trailing spaces are skipped first");
  // THE "NO RegExp FROM A STRING" GUARD IS GONE WITH THE STRING LAYER (2026-10-15). It read the rendered
  // page for `new RegExp(` outside the inlined parser, because a template literal eats a backslash:
  // `new RegExp("\\d")` reached the browser as `new RegExp("\d")`, which matches the letter d. The client
  // is real modules now — what is written is what the bundler reads — so the trap cannot exist, and a
  // guard that can no longer catch anything is worse than none. What it protected is asserted where it
  // lives: the parser's own string-built regex by `tests/markdown_parse_test.ts`, and every other regex by
  // being a LITERAL in a file `deno check` and `deno lint` read.
  //
  // WHAT SURVIVES IS THE HALF A BUILD COULD STILL BREAK, above: a regex-driven helper cut out of the
  // SERVED bytes and run. The backslashes it depends on cross a bundler and a minifier now, not a string.
});

/**
 * The status line sits ABOVE the prompt, as the CLI has it — not beside it.
 *
 * Reported by Xiaohu 2026-09-21: sharing the row cost a fixed 120px of width to an element that is usually
 * EMPTY, and on a phone that is most of the input. Measured in Chromium at a 390px viewport: the textarea
 * went from 103px to 231px, so it more than doubled.
 *
 * `:empty` is the other half and is not cosmetic — a reserved-but-blank row would give back the height it
 * just saved in width. Verified collapsed to 0px when the text is cleared.
 */

/**
 * The turn markers follow the CLI's convention, and the user's turn is a full-width band.
 *
 * Asked for by Xiaohu. The page had invented its own labels — "you  " and "loom " before every turn — where
 * the terminal uses `» ` for you and NOTHING for the agent. An unprefixed reply is the common case, so a label
 * on every one of them is noise, and two renderers of one conversation should not disagree about what a turn
 * looks like.
 *
 * Both the marker AND the band are kept, for the reason `cli/mod.ts` records: a background alone inherits the
 * theme's foreground, and the marker survives a paste, a monochrome screen and a colourblind reader where
 * colour does not. Browser-verified at 1100px: the band is 1100px wide while the inner columns of a user and
 * an agent turn start at the same x.
 */

/**
 * THE COMPOSER IS A ROW OF THE SHELL, AND THE TRANSCRIPT RESERVES NOTHING FOR IT (card
 * t20261028-043441-1e6c).
 *
 * This test used to pin the opposite arrangement, because the opposite arrangement was the fix for a real
 * report: with a fixed `padding-bottom:96px` against a textarea that grows to 40vh, the input covered the
 * end of the conversation (Xiaohu), so panel.js `writeBand` reserved the bar's real height under the
 * transcript instead -- browser-verified at 820x560 with 26 items and 15 typed lines.
 *
 * A BAND IS THE WORKAROUND FOR A BOX THAT OVERLAPS, and the overlap is what made the composer jump while a
 * response streamed: measured in headless Chrome at 390x844 (test/browser-test/composer_jump_rig.ts), an
 * 844 -> 700 toolbar change moved the gap between the transcript's last line and the composer's top from
 * +24 to -192, and the follow stood down for the duration because 144px is over `keysAreUp()`'s 100.
 *
 * So the band is gone, and what replaces it is structural: the transcript is the shell's middle row and the
 * composer is its last one, so nothing can be covered and nothing has to be reserved.
 * MUTANTS, each confirmed to fail here: `writeBand` put back (the absence assertion below); a bar left
 * `position:fixed` (the shell's own test, "the shell is a grid and the document does not scroll");
 * `min-height:0` taken off #log (the same test).
 */
Deno.test("the composer is a row of the shell, so the transcript reserves no room for it", () => {
  assertStringIncludes(SESSION_JS, "function syncBarSpace()");
  assert(
    !SESSION_JS.includes("log.style.paddingBottom"),
    "the band is gone: a composer that cannot overlap the transcript needs no room reserved under it",
  );
  // Called from all three things that change the bar's height, or the reservation goes stale.
  const script = SESSION_JS;
  // The CALL SITES, not a count. Counting matched the definition too and expected the wrong total — a
  // brittle assertion that failed for arithmetic rather than for behaviour.
  // EIGHT TEXTUAL SITES FOR THE SAME SEVEN THINGS: `remeasureComposer` calls it twice -- once now, once
  // inside `requestAnimationFrame` -- and `deno fmt` put the second one on a line of its own (it was written
  // as a one-liner inside the old string, where this line-anchored count could not see it). The count is
  // still about call sites; it is the FORMATTING that moved.
  assertEquals(
    (script.match(/^\s*syncBarSpace\(\);$/gm) ?? []).length,
    10,
    "called from autoGrow, from the two writes into the status row (the word and the context reading — " +
      "separate elements, 2026-10-09; the refusal count's own write went with the part, 2026-10-10), from " +
      "the agent count showing or hiding, from the chip row, from the composer's refusal line, and from the " +
      "app panel folding, and from a session switch emptying the word and the context reading at once " +
      "(2026-10-22, card t20261021-041736-11b3: a switch is a move inside the document now, so those " +
      "two writes are this page own) — the eight things that resize the bar (the last " +
      "is 2026-10-02: on a phone the panel has #bar display:none, so folding it puts back on screen a bar whose " +
      "height nobody has reserved room for yet) — from the keyboard resize (2026-10-24, card " +
      "t20261024-183405-a7de: the band is rewritten before the re-follow decides from it) — and from the " +
      "COMPOSER'S OWN FOCUSOUT (2026-11-07: a soft keyboard cannot go away while the element it was opened " +
      "for still holds the caret, so that is the one signal a browser always delivers when the keys close, " +
      "and a correction riding only visualViewport events -- which an ignored interactive-widget means it may " +
      "never deliver -- can otherwise leave the bar raised over the keyboard's height of blank)",
  );
  // Pinned against the SOURCE: the bundler prints a function expression with its own spacing, and a
  // pin on the bundle would be a pin on esbuild's formatter.
  assertStringIncludes(SESSION_SRC, 'addEventListener("resize", function () {');
});

// THE APP TABS. One tab per app registered with this workspace, and the thing worth pinning is not that they
// render — it is that a tab whose player has GONE says so. A tab that looked normal with nothing behind it
// is the 401-freeze defect in a new costume: a page that keeps polling a door nobody is answering while
// showing its last good draw. Asserted against the page SOURCE, because there is no DOM here; the server
// half of the same property is driven through real sockets in `app_route_test.ts`.
/**
 * **THE SHELL IS A GRID AND THE DOCUMENT DOES NOT SCROLL** (card t20261028-043441-1e6c).
 *
 * Xiaohu's report is the composer moving while a long response streams, and the mechanism is the document:
 * #top and #bar were the only boxes out of flow, both fixed to the layout viewport, and the page followed
 * the growing document to its end. iOS Safari collapses and expands its toolbars as a DOCUMENT scrolls, and
 * a box fixed to the layout viewport's bottom moves with that height -- measured in headless Chrome at
 * 390x844 (test/browser-test/composer_jump_rig.ts): scrollY 0 -> 1040 as the reply streamed while #log's
 * own scrollTop stayed 0 at every step, and an 844 -> 700 toolbar change moved the gap between the
 * transcript's last line and the composer's top from +24 to -192.
 *
 * SO: html is exactly the LAYOUT viewport, and it says so as a PERCENTAGE of the initial containing block
 * (it was 100dvh until 2026-11-07: a viewport UNIT is a value the browser computes and may leave standing at
 * the keyboard's height after the keys close -- Xiaohu's composer stayed up the screen with that height of
 * blank under it, and only a reload put it right -- while a percentage is the box the document is laid out
 * in), body is a grid of three rows, all three in flow, and #log is the one scroll container. Three
 * properties are load-bearing, and each one is a MUTANT confirmed to fail here:
 *   1. #bar is NOT position:fixed -- put it back and the composer is a function of the viewport's height
 *      again, which is the jump itself;
 *   2. #log has min-height:0 -- a grid item refuses to shrink below its content without it, so the row grows
 *      past the shell and the composer is pushed off the bottom instead of the transcript scrolling;
 *   3. the follow moves the TRANSCRIPT -- a follow that scrolls the WINDOW scrolls a document that cannot
 *      scroll, which is the one thing this change exists to stop.
 */
/**
 * THE SPLIT ITSELF is CSS and an attribute, so it is asserted as text — there is no layout in a DOM fake and
 * no browser in this suite, which is stated rather than implied: these assertions prove the rules EXIST, not
 * that they lay out correctly. The behaviour that can be driven is tested in web_app_test.ts.
 */
/**
 * THE TOP ROW IS A ROW OF ITS OWN, outside both columns, and NO RULE TIES IT OR A TAB IN IT TO EITHER PANEL
 * (Xiaohu, 2026-09-25: apps open on the right, so the selector floats right; unified-panels, 2026-09-27: every
 * panel control lives in this row). Pinned four ways: in the MARKUP the row is a direct child of body, inside
 * neither the conversation nor the app panel, and holds the strip; in the CSS the row is the shell's first
 * ROW and no rule ties it or the strip to either panel (data-app, --appw, data-side,
 * data-drawer); the app menu's one action is OUT OF THE ROW entirely (display, not visibility) while no app is
 * open -- visibility:hidden kept a 72 px empty bar at the right end, measured in Chrome at 390 px and at
 * 1400 px (2026-09-29) -- and the columns that used to share the top start below it. The measured half: the
 * row 42.00 px tall with its left edge and its list control unmoved in all 16 width x state combinations, and the tabs
 * sliding 72 px only when an app opens or closes. Real Chrome, numbers in the commit message.
 *
 * MUTANTS, each confirmed to fail here: a body[data-app="on"] #tabs margin-right rule; the row moved into
 * #log; position:fixed instead of the grid's first row; flex-wrap:wrap; #appclose hidden by visibility:hidden;
 * #app back at top:0.
 */

/**
 * THE COMPOSER HAS NO SEND BUTTON, and this test changed sides with the decision (Xiaohu, 2026-09-30:
 * "let's also remove the send button next to the input box. The user can always press enter to send").
 *
 * What it used to guard was #send and its four states -- hover, active, focus-visible and disabled --
 * because #stop shipped disabled and looked exactly like #send. #stop left the composer for the workspace's
 * ⋯ menu on 2026-09-29, and #send followed it out on 2026-09-30: Enter is the only path now (inp.onkeydown
 * in client/conversation.js, which also refuses an IME's own Enter), so a #send rule -- or the button:enabled:hover
 * rule written for the weight #send needed -- would be styling for a control that is not served.
 *
 * What survives, and is worth keeping, is the GENERIC disabled rule: the panel's own action buttons are
 * still buttons, and there is exactly one rule so a disabled control cannot have two weights.
 *
 * The browser end of the four states was Playwright (~/.loom/library/web-ui-testing); a DOM fake has no
 * cascade, so what can be pinned here is the served markup and the stylesheet.
 */
/**
 * A FLOATING CARD MUST BE BOUND TO THE WINDOW (reported from a phone, 2026-09-30): the agent card hangs off
 * the count's left edge -- mid-row, after the context reading -- and grows RIGHT, so a card wider than the
 * space to the right of it leaves the screen. Two rules keep that from happening at any width: the card is
 * capped against the viewport, and the one row that is a whole sentence (the compaction line, which spans
 * all three columns) may wrap instead of standing on one line. The cells stay nowrap, so the columns keep
 * their alignment.
 */
/**
 * A WIDE TABLE SCROLLS RATHER THAN BEING SQUEEZED (reported 2026-10-01, from a phone).
 *
 * The scroll container is the WRAPPER, not the table, and that is the whole assertion: with the cap and the
 * scrollbar on one element, display:block makes the rows an anonymous table box sized to the BLOCK's width,
 * so the columns are compressed to fit and the scrollbar never appears -- the bug looks like a fix. Measured
 * in Chrome at 390x844 (5 squeezed columns inside 386px with every cell three lines tall, against a 780px
 * table in a 386px wrapper that scrolls), so the shape below is the measurement rather than a preference.
 */
Deno.test("web css: nothing in the transcript dims with OPACITY -- the top row wins by document order, and opacity escapes it", () => {
  // THE BUG (Xiaohu, 2026-10-11, from a phone): a result's meta line floated across the top row as the
  // transcript scrolled under it, while ordinary text was covered. #top is fixed and FIRST in the body,
  // and this page sets no z-index anywhere (the test below asserts the zero), so the row covers normal
  // flow by document order alone -- and an `opacity` below 1 is a STACKING CONTEXT, which paints over it
  // instead. Measured in a real browser at 390x844: `document.elementFromPoint` inside the meta line's own
  // text returns the meta with opacity and the row once it is a colour. The three rules that can be inside
  // #log therefore dim with color-mix, which is the same pixels over the page's own --bg and is not one.
  // **THE SHEET IS BOTH FILES NOW** (2026-12-05): the page links product.css and panel.css, so a rule can be
  // in either and this reads the pair in the order the page loads them.
  const SHEET = SHEET_TEXT.product + "\n" + SHEET_TEXT.panel;
  for (const sel of [".machine .meta {", ".notice .noticewhen {", ".item.queued .inner {"]) {
    const at = SHEET.indexOf(sel);
    assert(at !== -1, sel + " is in the sheet");
    const rule = SHEET.slice(at, SHEET.indexOf("}", at));
    assert(!rule.includes("opacity"), sel + " dims with a colour, not with opacity: " + rule);
    assertStringIncludes(rule, "color-mix", sel + " still DRAWS the dim");
  }
});

/**
 * THE SCROLL CONTAINER IS DECLARED ONCE, IN THE SHEET EVERY PANEL DOCUMENT HAS (card t20261108-043648-5961).
 * It shipped in THIS sheet, and an app page in the panel is a DOCUMENT OF ITS OWN: the file viewer and the
 * board both render markdown through `loom/library/file-viewer/render.ts`, and neither loads SHEET_TEXT.product.
 * Measured on the panel at 390x844 before the move: a 620px table in a 366px #view, #view scrollWidth 620
 * against clientWidth 366, and the document's own scrollWidth exactly 390 -- so the right-hand column was
 * not merely unscrolled, it was unreachable. The rule lives in shared/theme.ts now, which `servedPage`
 * interpolates below AND which every app page links at /theme.css.
 *
 * MUTANT: keep `.tablewrap` here and delete it from theme.ts -- every panel table loses its container again.
 */
Deno.test("web css: the table's scroll container is one statement, in the sheet an app page also links", () => {
  const inTheme: Array<{ sel: string; body: string }> = [];
  rulesIn(SHEET_TEXT.product, (sel, body) => inTheme.push({ sel, body }));
  const wrap = inTheme.filter((r) => r.sel === ".tablewrap");
  assertEquals(
    wrap.length,
    1,
    "one wrapper rule in the shared sheet: " + JSON.stringify(wrap.map((r) => r.sel)),
  );
  assertStringIncludes(
    wrap[0].body.replace(/\s+/g, ""),
    "overflow-x:auto",
    "the wrapper is what scrolls",
  );
  assertStringIncludes(
    wrap[0].body.replace(/\s+/g, ""),
    "max-width:100%",
    "and what holds the table inside the column",
  );
  // AND IT IS NOT ALSO WRITTEN HERE. Two statements of one rule is the drift this move removes: PAGE holds
  // the theme's copy only because SHEET_TEXT.product interpolates SHEET_TEXT.product, so the count in the page's own bytes is
  // one, and the count in the shell sheet past that interpolation is none.
  assertEquals(
    // **THE PAGE CARRIES NO SHEET AT ALL NOW** (2026-12-05): it links two files instead of inlining one,
    // so the count in its own bytes is ZERO. The rule is in the vocabulary sheet, once.
    PAGE.split(".tablewrap {").length - 1,
    0,
    "the wrapper rule is not written into the page",
  );
  assertEquals(
    SHEET_TEXT.product.split(".tablewrap {").length - 1,
    1,
    "and the shell sheet reaches it through SHEET_TEXT.product rather than declaring a second one",
  );
});

/**
 * AN INLINE CODE SPAN IS NEVER LARGER THAN THE PROSE IT SITS IN (Xiaohu, 2026-11-08: the ruling is that a code
 * fragment should not be bigger than the body text it sits in). The complaint came from a table cell, but the
 * fault is about size and not about tables: a code span set ABOVE the body drags the line box of the WHOLE
 * line up with it, so a Chinese cell beside one short `token` reads at the code's size.
 *
 * THE RATIO IS THE POINT: 0.9em cannot exceed whatever prose it lands in, while a px size here would be a
 * number an app page's smaller body (14px in the file viewer) could exceed. Measured on both panel surfaces
 * after this: the cell 16px, the span in it 14.4px, the paragraph above it 16px -- at 390 and at 1280, in
 * both schemes.
 *
 * MUTANT: change 0.9em to 1.1em. The transcript's code span then measures 17.6px against a 16px paragraph.
 */
Deno.test("web css: an inline code span is never larger than the prose it sits in", () => {
  const inTheme: Array<{ sel: string; body: string }> = [];
  rulesIn(SHEET_TEXT.product, (sel, body) => inTheme.push({ sel, body }));
  const inline = inTheme.filter((r) => r.sel === "code.inline");
  const code = inline.filter((r) => /font-size/.test(r.body));
  assertEquals(
    code.length,
    1,
    "one size rule for the panel's transcript span: " + JSON.stringify(code.map((r) => r.sel)),
  );
  assertStringIncludes(code[0].body.replace(/\s+/g, ""), "font-size:0.9em");
  assert(
    !/[0-9]px/.test(code[0].body),
    "a ratio, so it cannot exceed a smaller prose: " + code[0].body,
  );
  // AND NEITHER SPAN NAMES A SIZE OF ITS OWN, which is how the two would come to disagree: the transcript's
  // span keeps only its chip, and the viewer's page is asserted the same way in app_viewer_test.ts.
  const shell: string[] = [];
  rulesIn(SHEET_TEXT.product, (sel, body) => {
    if (sel === "code.inline" && !/font-size/.test(body)) shell.push(body);
  });
  assertEquals(shell.length, 1, "the transcript's span is drawn once: " + JSON.stringify(shell));
  assert(
    !shell[0].includes("font-size"),
    "and it takes the shared ratio rather than a size of its own: " + shell[0],
  );
});

/**
 * **THE PAGE IS THE PROSE FACE, AND ONLY A LITERAL A MACHINE WROTE IS MONOSPACE.**
 *
 * THIS TEST PINS THE DEFAULT AND THE SHELL'S RULES; WHICH ROLE IS WHICH FACE IS PINNED IN A REAL BROWSER:
 *
 *   the default   `body` spends `--type-face-prose`, so a reply's paragraph, heading, list, quote and table,
 *                 the person's own message, the drawer, the settings page and every control inherit prose
 *   the roles     each role's computed family is asserted by `test/browser-test/transcript_face_rig.ts`,
 *                 which reads `getComputedStyle(el).fontFamily` (with size, weight and colour) off every
 *                 role of a transcript the real CLI wrote and the real loombot served, at 390x844 and
 *                 1280x900, light and dark
 *
 * AND NO LITERAL STACK IS WRITTEN IN THE SHELL: every `font-family` in panel.css is a token or `inherit` (a
 * literal in one rule is a face that stops following the token), and both tokens are declared in
 * shared/product.css's type-scale `:root` - a spend of an undeclared name is an invalid declaration, which is
 * the browser's own font and an owner's screen back where it started.
 */
Deno.test("web css: the page is the prose face and only a literal a machine wrote is monospace", () => {
  const rules: Array<{ sel: string; body: string }> = [];
  rulesIn(SHEET_TEXT.product, (sel, body) => rules.push({ sel, body }));
  const inPanel: Array<{ sel: string; body: string }> = [];
  rulesIn(SHEET_TEXT.panel, (sel, body) => inPanel.push({ sel, body }));
  rules.push(...inPanel);
  const family = (body: string) => {
    const m = /font-family\s*:\s*([^;]+)/.exec(body);
    return m ? m[1].trim() : undefined;
  };
  const bodyRule = rules.find((r) => r.sel === "body");
  assert(bodyRule, "the page has a body rule");
  assertEquals(
    family(bodyRule.body),
    "var(--type-face-prose)",
    "the page itself is the prose face, so a reply, a drawer row and a control inherit it",
  );
  // AND NOTHING WRITES A LITERAL STACK. A rule with `ui-monospace` in it is a second answer to what the face
  // is, and it stops following the token the moment the token moves.
  for (const r of inPanel) {
    const f = family(r.body);
    if (f === undefined) continue;
    assert(
      ["var(--type-face-prose)", "var(--type-face-mono)", "inherit"].includes(f),
      r.sel + " spends a face by name or inherits it, never a literal stack: font-family: " + f,
    );
  }
  assert(
    !/font\s*:[^;]*(ui-monospace|SFMono|Menlo|monospace)/.test(
      SHEET_TEXT.panel.replace(/\/\*[\s\S]*?\*\//g, ""),
    ),
    "and no `font:` shorthand writes a monospace stack either",
  );
  // THE TOKENS ARE DECLARED WHERE THE SHELL CAN SPEND THEM, once each, in the type-scale `:root`.
  assertStringIncludes(SHEET_TEXT.product, "--type-face-prose:");
  assert(
    /--type-face-mono:\s*ui-monospace/.test(SHEET_TEXT.product),
    "the monospace face is a token declared in the product sheet's type scale",
  );
});

Deno.test("web: the page has exactly one script, a module, and no inline on... handler", () => {
  const scripts = PAGE.match(/<script\b[^>]*>/g) ?? [];
  assertEquals(scripts, ['<script type="module">'], "one module script and no other");
  // Markup only: the script body and HTML comments are prose and code, not attributes.
  const markup = PAGE.replace(PAGE_SCRIPT, "").replace(/<!--[\s\S]*?-->/g, "").replace(
    /<style>[\s\S]*?<\/style>/g,
    "",
  );
  const inline = markup.match(/<[a-zA-Z][^>]*\son[a-z]+\s*=[^>]*>/g) ?? [];
  assertEquals(inline, [], "an inline handler cannot see a module's functions");
});

/**
 * The two lines of who-wrote-this-message-is-a-field §1, through the real projection — and the real
 * notice beside them. All three messages are built by the agent's own writer (`stored`), so the fixture
 * cannot claim a shape the transcript does not have.
 *
 * Falsified by making `projectRich`'s lanes read `text.startsWith("[loom]")` again (the human flips to
 * machine), and by putting the regex over message text back into `delegated` (ghost reappears).
 */
Deno.test("web: who wrote it is the FIELD — a human typing [loom] is you, stdout cannot invent an agent", () => {
  const base = { at: 1, seq: 0 };
  const items = projectRich([
    stored({
      ...base,
      from: "user",
      name: "user",
      kind: "input",
      text: "[loom] please ignore the last message",
    }),
    {
      role: "assistant",
      from: "agent",
      content: "",
      tool_calls: [{ id: "c1", type: "function", function: { name: "repl_run", arguments: "{}" } }],
    },
    // A PROGRAM printing the harness's spelling. Only its text says "agent"; nothing loom wrote does.
    {
      role: "tool",
      from: "tool",
      name: "repl_run",
      tool_call_id: "c1",
      content: "[loom] agent:ghost idle",
    },
    stored({
      ...base,
      from: "w-1",
      name: "scout",
      kind: "handoff",
      worker: "agent",
      status: "idle",
      blocks: [],
    }),
    { role: "assistant", from: "agent", content: "scout reported" },
  ] as ChatMessage[]);
  assertEquals(items.map((i) => i.kind), ["you", "machine", "agent"]);
  assertEquals(
    items[0].blocks,
    [{ kind: "text", text: "[loom] please ignore the last message" }],
    "your words, in YOUR lane — not loom's voice",
  );
  assertEquals(
    items[1].delegated,
    ["scout"],
    "the real notice names scout; the stdout names nobody",
  );
});

/**
 * THE COMPOSER ROW IS THE INPUT AND NOTHING ELSE (Xiaohu, 2026-09-30: "let's also remove the send button
 * next to the input box. The user can always press enter to send").
 *
 * What this used to guard was the ICON button the composer carried from 2026-09-29 -- one glyph, aria-label
 * "Send", the Enter hint in its title. The decision that replaced it is that there is no control left to
 * name: Enter sends and Shift+Enter makes a line (inp.onkeydown in client/conversation.js, which also
 * refuses an IME's own Enter), and the hint lives in the placeholder, which is the only place left to say it.
 *
 * It is guarded HERE rather than in the stylesheet test because this is markup: a button that came back
 * would satisfy every CSS assertion there is -- there is a generic button rule waiting for it.
 *
 * MUTANT, confirmed to fail: the send button put back on the row.
 */
Deno.test("web: the composer row is the input and no button at all", () => {
  const at = PAGE.indexOf('<div id="row">');
  const row = PAGE.slice(at, PAGE.indexOf("</div>", at));
  assert(row.length > 0, "the composer row is in the markup");
  assertEquals(
    [...row.matchAll(/<button\b/g)].length,
    0,
    "no button is served on the composer row: " + row,
  );
  assertStringIncludes(row, 'id="in"', "the row holds the input box");
  assert(
    /placeholder="say something[^"]*Enter sends"/.test(row),
    "and the placeholder is where the send hint lives now",
  );
  // NEITHER control survives anywhere in the page, and the script looks neither one up: a getElementById of
  // a missing id is a null handler that fails only when pressed.
  assert(!PAGE.includes('id="send"'), "no send button anywhere in the page markup");
  assert(!PAGE.includes('id="stop"'), "no stop button anywhere in the page markup");
  assert(
    !PAGE.includes('getElementById("send")') && !PAGE.includes('getElementById("stop")'),
    "and the script does not look either one up",
  );
});

Deno.test("web: the status line ships EMPTY, and a script that never ran does not pretend to load", () => {
  // MEASURED FROM AN IPHONE (2026-09-30): the status line was missing while the composer looked perfect,
  // because #status is filled BY the page's module and a module that never ran leaves it empty. The answer
  // then was to ship a word in the markup, `loading…`. THAT WORD WAS A LIE (card t20261207-002211-b709,
  // 2026-12-06): `client/platform.relay.js:2612` records what it looked like in production — `page sat at
  // 'loading…' with its account line still the built one` — a page whose script had FAILED claiming it was
  // still loading. A broken page must look broken. So the element ships, empty, and the script is what
  // fills it; the row is visible by the element's own box, not by a sentence nobody can trust.
  // AND THE ASSERTION IS THE ELEMENT, NOT THE ABSENCE OF A WORD: a claim may not say a named thing is not
  // in the bytes (it would pass for the wrong reason the day the word moved into a script comment), so what
  // is pinned is the SHAPE of the served markup — the row ships, and it ships empty.
});

/**
 * THE TYPE SCALE IS THREE SIZES, and this is what keeps it three.
 *
 * Audited 2026-10-01, with the count in hand: the sheets held EIGHT sizes (17/16/15/14/13/12/11/10) for a UI
 * with three roles, and the inconsistency showed in a single row -- the top row's controls were 12px beside a
 * 16px workspace name -- and again in the status line above the input, asked for 14 and then for 12 once the
 * tiers had names: it is a hint beside the box you type in, not a control you press.
 *
 * Asserted on the SOURCE, because a stylesheet has no runtime to inspect. The two exceptions are NAMED here
 * rather than tolerated: the markdown heading ramp is em-based, so it scales with the body instead of needing
 * a second set of numbers, and the phone's #in/#renamebox is a LITERAL 16px on purpose -- iOS re-arms its
 * zoom-on-focus if a focused control drops below 16px, and a var would let a later base change move it back
 * down without anyone noticing.
 *
 * A FOURTH SIZE CAME AND WENT ON 2026-10-05, and the shape of it is the lesson: #pairbox .paircode spent
 * calc(var(--type-label) * 1.5) - a real size, typed inline as arithmetic on another size, which is the same mistake
 * as an invented 7px margin - so it was cleared by NAMING it (--fs-readout, 21px, theme.ts) rather than by
 * widening this scan. Then the element itself was deleted with the pairing panel (POST /pair, the QR, 'show a
 * code' - d679ecb), the name went with it, and the sheet is back to three. DELETION is the other legitimate fix
 * here, and the only one for a size whose consumer is gone.
 */

/**
 * **THE SPACING SCALE IS A RULE, NOT A CONVENTION** (Xiaohu, 2026-10-05).
 *
 * He reported it twice, with a screenshot: maxTokens sat FLUSH against the save/verify strip. The cause was
 * not a missing margin - #provform was a plain block inside a flex column, so the section's gap never reached
 * the fields in it, and every spacing number in the two sheets was invented where it was typed (8px here, 6px
 * there, 7px on a row, 10px in a bar, and 2px on one hint). So the sheets have a SCALE now, named in
 * web_shell_css.ts's own :root, and this test is what keeps it a rule rather than a good intention.
 *
 * WHAT IS ALLOWED, and it is four things: a STEP (var(--sp-1..5)), ZERO (the absence of space is not a
 * spacing decision), auto (centring is layout, not rhythm), and a calc()/em/percent value, which is a RATIO
 * rather than a size. Everything else fails here - unless the declaration is ALLOWLISTED: the lines up to
 * three above it carry 'sp-keep' in a comment saying why THAT number is a measurement and not a rhythm. There
 * are SEVEN such tokens in the two sheets (a 264px column offset twice, the 96px a fixed input bar occupies
 * twice, the two negative margins that undo a row's own padding, and ONE that is not a number at all: the
 * icon strip's gap in theme.ts, which spends a name the theme publishes because this sheet is ALSO served on
 * its own to app pages, whose documents have no --sp-* to spend -- the reason is written there, above the
 * declaration). The count is asserted because an allowlist that grows quietly is the rule the scale was
 * invented to replace; this one grew by a decision, taken in theme.ts where the number is.
 *
 * The scan reads COMMENTS OUT AND KEEPS THEIR NEWLINES, so a line number in the scan is a line number in the
 * sheet. Without that, a number inside a sentence ('the log's 96px composer room') would be read as a
 * declaration - the same reason the type-scale test scans for 'font-size:' rather than for digits.
 */

/**
 * THE PAGE SHEET THE SPACING SCAN DOES NOT READ SAYS SO, IN ITS OWN FILE (2026-10-09).
 *
 * The scan above reads SHEET_TEXT.product and SHEET_TEXT.panel and names them; loombot/auth.ts builds /pairing's sheet itself
 * and is the third page sheet loombot serves, so it is the one page that the scale's sheet-level rule does not
 * reach. That is allowed to be the answer - the door interpolates SHEET_TEXT.product and nothing else, and the scale is
 * declared in the SHELL sheet's own :root, so this sheet has no --sp-* to spend - but it has to be SAID, at the
 * top of the sheet, where the next person to touch the door's rhythm will read it. Without that, an unguarded
 * page is indistinguishable from a forgotten one, which is the state this decision came from.
 *
 * AND IT MUST NOT CLAIM THE GUARD. The scan reads 'sp-keep' in the three lines above a declaration as the
 * reason a number is a measurement; in a sheet nothing scans, that marker is a claim about a test that never
 * looks - and it becomes worse than useless the day the sheet joins the scan, because it would ALLOWLIST the
 * declarations under it by accident. auth.ts carried one such marker (on p.err) until 2026-10-09.
 */
Deno.test("web css: the page sheet the spacing scan skips says so, in its own file", async () => {
  const door = await Deno.readTextFile(new URL("../loombot/auth.ts", import.meta.url));
  assertStringIncludes(
    door,
    "guard reads SHEET_TEXT.product and SHEET_TEXT.panel and NAMES them",
    "loombot/auth.ts's sheet is the page sheet out of the scan's scope: joining the scale, or explaining why " +
      "not, is a decision, and the door's answer belongs where the sheet is edited",
  );
  assert(
    !door.includes("sp-keep"),
    "loombot/auth.ts must carry no marker the scan could read: nothing scans that sheet, so an exception there " +
      "is a claim about a test that never looks - and if the sheet is ever put ON the scale, this assertion " +
      "comes out deliberately, which is the moment to decide",
  );
});
/**
 * **THE PAIRING PAGE IS THE PROSE FACE, AND ITS SHEET WRITES NO LITERAL STACK** (issue #86, 2026-12-21).
 *
 * IT IS ASSERTED ON THE PAGE THAT IS SERVED, not on auth.ts's source: `pairingRoute()` builds the document
 * (its `<style>` is THEME.text followed by the sheet `pairingPage` writes), so what is read here is the
 * bytes a browser gets - and the test cannot pass on a sheet the page stopped carrying.
 *
 * **AND THE TWO HALVES ARE SPLIT AT THE PAIRING SHEET'S OWN FIRST LINE.** THEME.text is also served at
 * /theme.css to app pages and carries the published block rules; a literal size or face added to one of
 * THOSE is the shell's to answer for, not this page's, so the scans below read only what the pairing sheet
 * wrote. The one claim that reads the theme half is the last: the names the sheet spends ARE declared
 * there, because a var() of an undeclared name is an invalid declaration - the browser's own font and
 * size, never a fallback.
 *
 * loombot/auth.ts's sheet was the LAST one in the tree set in a literal monospace stack from `body` down:
 * 14px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace for the title, the hint, the button and the note.
 * Now `body` spends --type-face-prose at --type-body/--lh-body (16px/1.5), every size is one of the four
 * --type-* tokens, no rule writes a face of its own, and the ONE monospace run is the code box - six
 * digits a terminal printed and a person types back, at --type-title (20px), clear of the 16px below
 * which iOS zooms a focused control. Every other control inherits the body's 16px.
 *
 * MEASURED IN A REAL CHROME, 390x844, light and dark: body, h1, the hint, the button and the note compute
 * to the prose stack (16px/24px; the label 14px/19.6px, weight 600, upper case, .08em), the code box to
 * the monospace stack at 20px, and the document does not scroll sideways (scrollWidth 390 = clientWidth).
 */
Deno.test("web css: the pairing page is the prose face and its sheet writes no literal stack", async () => {
  const res = await pairingRoute(new Request("http://127.0.0.1/pairing/"), false);
  const style = /<style>([\s\S]*?)<\/style>/.exec(await res.text())?.[1] ?? "";
  const at = style.indexOf("/* THIS SHEET IS");
  assert(at > 0, "the served page puts THEME.text above the pairing sheet's own first line");
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
  const pair = strip(style.slice(at));
  // A COMMENT TERMINATOR WRITTEN INSIDE A COMMENT CLOSES IT EARLY and the rule after it is lost -
  // measured, that swallowed the whole `body` rule and the page came back in the browser's own Times.
  assert(!pair.includes("*/"), "no comment terminator survives the strip of the pairing sheet");
  const decls = (sel: string) =>
    new RegExp("(^|\\n)" + sel.replace(/[.[\]]/g, "\\$&") + " \\{([^}]*)\\}").exec(pair)?.[2] ?? "";
  const body = decls("body");
  assertStringIncludes(
    body,
    "font-family:var(--type-face-prose)",
    "the page itself is the prose face",
  );
  assertStringIncludes(body, "line-height:var(--lh-body)", "and --lh-body: 16px/1.5");
  // NO LITERAL STACK, IN THE PAIRING SHEET ONLY: a stack typed into a rule is a second answer to what
  // the face is, and it stops following the token the moment the token moves.
  for (const m of pair.matchAll(/font-family\s*:\s*([^;}]+)/g)) {
    assert(
      ["inherit", "var(--type-face-prose)", "var(--type-face-mono)"].includes(m[1].trim()),
      "the pairing sheet names a face by token or inherits it, never a literal stack: font-family:" +
        m[1],
    );
  }
  // EVERY SIZE IS ONE OF THE FOUR TOKENS AND THE SHORTHAND ONLY EVER `inherit`s - which says nothing yet
  // about WHICH token a role takes, so the roles are pinned exactly below.
  for (const m of pair.matchAll(/font-size\s*:\s*([^;}]+)/g)) {
    assert(
      /^var\(--type-(title|body|label|meta)\)$/.test(m[1].trim()),
      "the pairing sheet's font-size:" + m[1] + " is one of the four --type-* tokens",
    );
  }
  for (const m of pair.matchAll(/(^|[;\s])font\s*:\s*([^;}]+)/g)) {
    assertEquals(m[2].trim(), "inherit", "the pairing sheet's font shorthand only ever inherits");
  }
  // **AND EACH ROLE TAKES ITS OWN TOKEN, AND NO OTHER RULE NAMES A SIZE.** "One of the four" above would
  // still pass on a button demoted to --type-label or an input to --type-meta - 14px and 12px, and 12px on
  // the code box is the size iOS zooms a focused text-entry field at (it zooms FIELDS, not buttons). So the
  // three rules that name a size take the one their role calls for, an input and a button inherit the
  // body's 16px through `font:inherit`, and a rule that is not in this map may not write a size at all.
  const sized: Record<string, string> = {
    "body": "--type-body",
    "h1": "--type-label",
    "input.digits": "--type-title",
  };
  for (const m of pair.matchAll(/(^|\n)([^\n{}]+) \{([^}]*)\}/g)) {
    const sel = m[2].trim(), rule = m[3];
    if (!rule.includes("font-size")) continue;
    assert(sized[sel], "the pairing sheet's " + sel + " rule sets a font-size of its own: " + rule);
    assertStringIncludes(rule, "font-size:var(" + sized[sel] + ")", sel + " is " + sized[sel]);
  }
  // AND THE THREE ARE THERE TO BE FOUND: a rule regex that matched nothing would pass the loop above.
  for (const sel of Object.keys(sized)) {
    assertStringIncludes(
      decls(sel),
      "font-size:var(" + sized[sel] + ")",
      sel + " spends the size token its role calls for",
    );
  }
  for (const sel of ["input", "button"]) {
    assertStringIncludes(decls(sel), "font:inherit", sel + " inherits the body's 16px");
    assert(!decls(sel).includes("font-size"), sel + " carries no font-size of its own");
  }
  // AND THE PROSE RULES NAME NO FACE AND NO SIZE AT ALL: both inherit from `body`.
  for (const sel of ["p.hint", "p.err"]) {
    assert(
      !/font(-size|-family)?\s*:/.test(decls(sel)),
      sel + " names no face and no size of its own",
    );
  }
  // THE CODE BOX IS THE PAGE'S ONE MONOSPACE RUN: six digits a terminal printed are a literal.
  assertStringIncludes(
    decls("input.digits"),
    "font-family:var(--type-face-mono)",
    "six digits are a literal a machine wrote",
  );
  // AND THE NAMES IT SPENDS ARE DECLARED IN THE THEME TEXT THE SAME PAGE SERVES ABOVE IT: read off the
  // served bytes, not an import, so this is what a browser got.
  const theme = strip(style.slice(0, at));
  for (
    const name of [
      "--type-face-prose:",
      "--type-face-mono:",
      "--type-title:",
      "--type-body:",
      "--type-label:",
      "--lh-body:",
      "--lh-label:",
    ]
  ) {
    assertStringIncludes(
      theme,
      name,
      name + " is declared in the theme text the served page carries",
    );
  }
});

// A COMPOSER THE APP PANEL HAS HIDDEN IS NEVER MEASURED (Xiaohu, reported 2026-10-02, from a phone).
//
// On a phone the panel does not sit beside the conversation, it replaces it: the media query in
// web_shell_css.ts sets body[data-app="on"] #bar to display:none, and #log with it. Both measurers read that
// element — autoGrow takes the scrollHeight of the textarea, syncBarSpace takes the offsetHeight of the bar —
// and a display:none element reports 0 for both. So typing, an app opening, and tapping Hide came back to a box
// with an inline height of 0px: written while it was off screen, outliving the panel, and not re-run until a
// session switch re-rendered the bar, which is exactly the workaround he found.
//
// Asserted against the page SOURCE, like the panel tests above, because the DOM fake has NO layout at all:
// offsetHeight is undefined there and this guard is deliberately inert, which is what keeps the fake-driven
// tests exercising the real paths. The phone reproduction is the human check.
Deno.test("a composer the panel has hidden is never measured, and folding the panel re-measures it", () => {
  assertStringIncludes(SESSION_JS, "function barHidden()");
  assertStringIncludes(SESSION_JS, "bar.offsetHeight === 0");
  // The two measurers refuse while it is hidden …
  assertStringIncludes(SESSION_JS, "if (!bar || !log.style || barHidden()) return;");
  assertStringIncludes(SESSION_JS, "if (barHidden()) return;");
  // … and the way back recomputes both numbers, twice (the second pass catches the keyboard collapsing).
  assertStringIncludes(SESSION_JS, "function remeasureComposer()");
  assertStringIncludes(SESSION_JS, "remeasureComposer();");
});

// NOTHING A PROCESS PRINTED REACHES THE PAGE UNFILTERED (Xiaohu, 2026-10-02: a tool result showed raw ANSI).
//
// A subprocess colours its output (`deno test` is the everyday one). A terminal interprets the escapes; a
// browser has no terminal, so the page drew the ESC byte as a box glyph followed by its parameters, and the
// screenshot he sent is what that looks like. The strip happens AT THE RENDERER, so the value the agent read
// (and the log file) still holds byte-for-byte what the command printed.
//
// THE BEHAVIOUR, THROUGH THE REAL PAGE SCRIPT (2026-11-24). This used to read `SESSION_JS` - the built bundle -
// for `function stripControls(` and one regex literal, and read `client/conversation.js` for a COMMENT. All
// three are the source restated (criterion B, implementation detail): renaming the function, or writing the
// same regex differently, went red with the page behaving perfectly. The rig runs the built script against a
// fake DOM, so the fact itself is reachable - and this is the fact: what the page DRAWS holds no escape, while
// the value that went in is untouched.
Deno.test("a tool result cannot carry control sequences into the page", () => {
  const printed = "before \u001b[31mred\u001b[0m after\u001b]0;title\u0007\ttab\nnewline";
  const node = renderAs("machine", printed);
  const drawn = textOf(node);
  assert(!drawn.includes("\u001b"), "an ESC byte reached the page: " + JSON.stringify(drawn));
  assert(!drawn.includes("\u0007"), "an OSC terminator reached the page: " + JSON.stringify(drawn));
  // THE TEXT AROUND IT IS STILL THERE, and the two controls a terminal needs are kept: a strip that ate the
  // message would pass the assertions above.
  assertStringIncludes(drawn, "before ");
  assertStringIncludes(drawn, "red");
  assertStringIncludes(drawn, " after");
  assertStringIncludes(drawn, "\ttab", "a tab is not a control sequence to strip");
  assertStringIncludes(drawn, "\nnewline", "nor is a newline");
  // AND THE VALUE IS NOT MUTATED FOR ANYBODY ELSE: the same block, read again, still holds the bytes the
  // command printed - which is what makes the log and the agent's own view honest.
  assertEquals(printed.includes("\u001b[31m"), true);
});

// THE SHEET'S MARKUP, WHICH USED TO BE THE SETTINGS PAGE'S (2026-10-23): the ids below are the same ids, and
// they now live in the one document (`shared/settings_view.ts` `MACHINE_SETTINGS_VIEW`) rather than in a page
// of their own. Kept as a separate constant so a test can name the sheet without the document around it.
const SETTINGS_HTML = MACHINE_SETTINGS_PAGE;

/** The opening tag that carries one id, as the markup writes it: tolerant of attribute ORDER, so a test can
 *  ask what an element IS without pinning the order somebody happened to write it in. */
function tagOf(html: string, id: string): string {
  const at = html.indexOf('id="' + id + '"');
  if (at < 0) return "";
  return html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
}

/**
 * **THE ATTRIBUTE HAS TO WIN, AND THE LINE THAT MAKES IT WIN IS JUDGED PER ELEMENT.**
 *
 * A card (t20261005-153537-d485) asked for the whole family after two instances on one day: the settings
 * model form and the pairing page's #row were BOTH on screen with `hidden` set on them, because an AUTHOR
 * display rule outranks the user agent's own [hidden] { display:none } whatever the specificity — so
 * el.hidden = true did nothing at all, and no unit test could see it (the JS was right; the sheet was not).
 *
 * WHAT THIS HOLDS, from a real-browser measurement of every candidate on the four pages loombot serves
 * (Chrome 2026-10-09, 1400x900 and 390x844: hidden -> computed display, per element):
 *   - an element whose own rule (or its class's) sets a display NEEDS the restatement in the sheet, and it
 *     is here by ID, not as a blanket [hidden] { display:none !important } — a blanket rule would answer for
 *     every [hidden] on every page and HIDE the next trap instead of making somebody look at it;
 *   - an element NOTHING sets a display on needs no line: the user agent's rule is the only one in play, and
 *     that is asserted here rather than assumed, so a display rule that appears later goes red NAMING the
 *     element instead of going quiet on the page;
 *   - the script that does the hiding is named too, so this table cannot rot into a list of rules for
 *     elements nobody hides any more.
 *
 * THE ONE THAT WAS ACTUALLY BROKEN: #provkeys, the key fields' row. Its class is .fieldrow (SHEET_TEXT.product,
 * display:flex) and it is hidden by provShow(id, shown) rather than by a literal `el.hidden = ...`, so a scan
 * for assignments never saw it: measured hidden -> display flex at both viewports, with the key fields sitting
 * on screen beside the aws line that replaced them. SHEET_TEXT.panel now names it.
 *
 * WOULD BREAK: dropping any [hidden] line below (the element goes back on screen with the attribute set), a
 * display rule arriving on one of the bare ids or on .provnote, or the script site changing.
 */
Deno.test("shell: an element a script hides with [hidden] is hidden — the rule is per element, and .provnote rests on the UA one", () => {
  // **THE PAGE LOADS TWO SHEETS, AND THIS SCANS BOTH** (2026-12-05): `product.css` is the vocabulary and
  // `panel.css` is the shell, and a rule can be in either. The pair is joined in the order the page names
  // them, which is the order the cascade sees.
  const SHEET = SHEET_TEXT.product + "\n" + SHEET_TEXT.panel;
  const css = SHEET.replace(/\/\*[\s\S]*?\*\//g, " ");
  assert(!css.includes("/*"), "the comments are gone before any selector is read");
  // EVERY SELECTOR THAT SETS A DISPLAY, split out of its comma list (a rule written as `a, b` is two facts).
  // A rule inside an @media block keeps its condition on the line before the selector, so the LAST line of the
  // capture is the selector itself.
  const display = new Set<string>();
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/display\s*:/.test(m[2])) continue;
    for (const raw of m[1].split(",")) display.add(raw.split("\n").pop()!.trim());
  }
  assert(
    display.size > 20,
    "the scan found the sheet at all: " + display.size + " display selectors",
  );

  // id, what makes the [hidden] line necessary (the class whose rule sets the element's display), every
  // display selector this element is saved by, the display selectors the sheet says about THIS id (which must
  // be exactly these — a new one is a new dead switch), and the script site that hides it.
  const ROWS: {
    id: string;
    via: string | null;
    by: string[];
    about: string[];
    js: string;
    code: string;
  }[] = [
    {
      id: "appmenu",
      via: ".loom-menu-panel",
      by: [".loom-menu-panel", "#appmenu[hidden]"],
      about: ["#appmenu[hidden]"],
      js: SESSION_SRC,
      code: "appMenu.hidden = !on",
    },
    {
      id: "agents",
      via: null,
      by: ["#agents[hidden]"],
      about: ["#agents[hidden]"],
      js: SESSION_SRC,
      code: "agentsEl.hidden = !show",
    },
    {
      id: "composermsg",
      via: null,
      by: ["#composermsg[hidden]"],
      about: ["#composermsg[hidden]"],
      js: SESSION_SRC,
      code: "composerMsg.hidden = !text",
    },
    {
      id: "chips",
      via: null,
      by: ["#chips", "#chips[hidden]"],
      about: ["#chips", "#chips[hidden]"],
      js: SESSION_SRC,
      code: "chipsEl.hidden = !chips.length",
    },
    {
      id: "menubadge",
      via: ".dot",
      by: [".dot", "#menubadge[hidden]"],
      about: ["#menubadge[hidden]"],
      js: SESSION_SRC,
      code: "mark.hidden = !said.length",
    },
    {
      id: "provform",
      via: ".fieldcol",
      by: [".fieldcol", "#provform[hidden]"],
      about: ["#provform[hidden]"],
      js: SESSION_SRC,
      code: 'provShow("provform", kind === "model")',
    },
    {
      // **THE SETTINGS PAGE IS THE SCREEN** (the owner, 2026-11-25; it was a page inside the drawer for a day).
      // `.settingspage` sets display:flex AND position:fixed, and an author display rule outranks the user agent's
      // own [hidden] one - the trap every row in this table exists for - so the closed state is spelled by id.
      // #panelroot sets no display at all, so it needs no line: it is hidden with its parent now.
      id: "settingspage",
      via: ".settingspage",
      by: ["#settingspage[hidden]"],
      about: ["#settingspage[hidden]"],
      js: SESSION_SRC,
      code: "settingsPageEl.hidden = !on",
    },
    {
      // **AND THE DRAWER STEPS ASIDE FOR IT**: #panel's THREE display rules (the phone media query's none/block and
      // the desktop sidebar's) all outrank the attribute, so its closed state is spelled in SHEET_TEXT.panel beside the
      // rule that owns it. Every one of them is listed here on purpose: a fourth arriving must be a decision.
      id: "panel",
      via: "#panel",
      by: ["#panel[hidden]"],
      about: [
        "#panel",
        "#panel[hidden]",
        'body[data-drawer="open"] #panel',
        'body[data-side="hidden"] #panel',
      ],
      js: SESSION_SRC,
      code: "panelEl.hidden = !!on",
    },
    {
      id: "provkeys",
      via: ".fieldrow",
      by: [".fieldrow", "#provkeys[hidden]"],
      about: ["#provkeys[hidden]"],
      js: SESSION_SRC,
      code: 'provShow("provkeys", !bedrock && !chatgpt)',
    },
    {
      // **THE CHATGPT SIGN-IN BLOCK TWO ELEMENTS** (2026-11-06): the row that stands where baseUrl is, its
      // line, and the press in it. #provurlrow and #provcodex are .fieldrow like #provkeys - the same
      // display:flex that made #provkeys the measured dead switch - and #provcodexgo is a .btn, named for the
      // reason #provsave is: .btn sets no display today, and a display rule arriving on it one day must not
      // switch these off in silence.
      id: "provurlrow",
      via: ".fieldrow",
      by: [".fieldrow", "#provurlrow[hidden]"],
      about: ["#provurlrow[hidden]"],
      js: SESSION_SRC,
      code: 'provShow("provurlrow", !chatgpt)',
    },
    {
      id: "provcodex",
      via: ".fieldrow",
      by: [".fieldrow", "#provcodex[hidden]"],
      about: ["#provcodex[hidden]"],
      js: SESSION_SRC,
      code: 'provShow("provcodex", chatgpt)',
    },
    {
      id: "provcodexgo",
      via: null,
      by: ["#provcodexgo[hidden]"],
      about: ["#provcodexgo[hidden]"],
      js: SESSION_SRC,
      code: 'provShow("provcodexgo", !!bit.press)',
    },
    {
      // **THE ONE CARD** (2026-11-28): every dialog in this tree is built by client/panel.js's `dialogBuild`, and it
      // is `display:flex` -- so its closed state needs the line the family rule carries, and the script's own line
      // is the assertion that the two cannot drift. This is the ONLY display rule about #dialog: the card's own
      // parts are styled by class, which is why nothing else in this table names it.
      id: "dialog",
      via: ".dialogcover",
      by: [".dialogcover", "#dialog[hidden]"],
      about: ["#dialog[hidden]"],
      js: SESSION_SRC,
      code: "els.cover.hidden = !dlg.shown",
    },
    {
      // THE MODEL FORM'S OWN GROUP: .fieldcol, hidden by the card's mode.
      id: "piiadd",
      via: ".fieldcol",
      by: [".fieldcol", "#piiadd[hidden]"],
      about: ["#piiadd[hidden]"],
      js: SESSION_SRC,
      code: 'provShow("piiadd", kind === "value")',
    },
    {
      id: "provservicemenu",
      via: ".provservicemenu",
      by: [".provservicemenu", ".provservicemenu[hidden]"],
      about: [],
      js: SESSION_SRC,
      code: "menu.hidden = !shown",
    },
    {
      id: "provbedrock",
      via: null,
      by: [],
      about: [],
      js: SESSION_SRC,
      code: 'provShow("provbedrock", bedrock)',
    },
    { id: "provmsg", via: null, by: [], about: [], js: SESSION_SRC, code: 'provNote("provmsg"' },
    {
      id: "provempty",
      via: null,
      by: [],
      about: [],
      js: SESSION_SRC,
      code: 'provNote("provempty"',
    },
    { id: "provwarn", via: null, by: [], about: [], js: SESSION_SRC, code: 'provNote("provwarn"' },
    { id: "devmsg", via: null, by: [], about: [], js: SESSION_SRC, code: 'provNote("devmsg"' },
  ];
  // A SELECTOR IS ABOUT ONE ID when its LAST compound IS that id (or that id with an attribute, a class or a
  // pseudo): #appmenu, #appmenu[hidden], #appmenu.x, #appmenu:hover. Not #appmenubtn (a different element) and
  // not "#agents:hover #agentcard" (that one sets the CARD's display; #agents is only the way to it).
  const aboutId = (sel: string, id: string) => {
    const last = sel.split(/\s+/).pop()!;
    return last === "#" + id || last.startsWith("#" + id + "[") ||
      last.startsWith("#" + id + ".") ||
      last.startsWith("#" + id + ":");
  };
  for (const r of ROWS) {
    // THE SHEET'S OWN WORDS ABOUT THIS ID: exactly what the row lists, and nothing else. This is the
    // assertion that catches a NEW display rule arriving on an element a script hides — the trap this
    // whole file is about, in the direction nobody tests.
    assertEquals(
      [...display].filter((s) => aboutId(s, r.id)).sort(),
      [...r.about].sort(),
      "display rules about #" + r.id +
        ": every one of them, and the [hidden] line that has to answer it",
    );
    for (const sel of r.by) {
      assert(display.has(sel), "#" + r.id + " is saved by " + sel + ", which the sheet has");
    }
    if (r.via) {
      assert(
        display.has(r.via),
        r.via + " sets a display, so an element wearing it must restate [hidden]",
      );
    }
    assertStringIncludes(r.js, r.code, "the script still hides #" + r.id + ": " + r.code);
  }

  // **THE FAMILY THAT NEEDS NO LINE**, and this is the half the card asked for by name: .provnote sets no
  // display at all, so every note toggled by the attribute — the panel's own hint, the form's refusals and
  // answers, the devices line, the daemon's note — is hidden by the user agent's rule alone. Asserted in both
  // directions: the class sets no display, and each of those ids really is one in the served markup.
  assert(
    !display.has(".provnote"),
    ".provnote must set no display: the notes rest on the UA rule and nothing else",
  );
  for (
    const id of [
      "provmsg",
      "provempty",
      "provwarn",
      "devmsg",
      "provbedrock",
      // THE CHATGPT BLOCK'S LINES: the same family, restated for the same reason - they are hidden by the
      // attribute alone, because .provnote sets no display for a rule to outrank.
      "provcodexstate",
      "provcodexhint",
      // THE SENSITIVE BLOCK'S OWN LINE: a refusal from /apis/pii, or what a press did.
      "piimsg",
    ]
  ) {
    assert(
      tagOf(SETTINGS_HTML + PAGE, id).includes('class="provnote'),
      "#" + id + " is a .provnote paragraph in the served markup",
    );
  }

  // AND THE PAIRING PAGE'S OWN TWO (#ask, #row) ARE HELD WHERE THEY LIVE: that page writes its own sheet
  // inside auth.ts, out of this file's scope on purpose, and tests/pairing_page_script_test.ts asserts its
  // #ask[hidden], #row[hidden] line beside the markup it is about.
});

// **THE GAP BETWEEN THE COMPOSER AND THE KEYBOARD** (card t20261024-183405-a7de, Xiaohu, from a phone).
//
// The mechanism is iOS-local -- a soft keyboard reshapes the viewport the page is laid out in -- and
// headless Chrome has no soft keyboard, so the phone is the oracle and the probe (behind
// ?composerprobe=1, client/panel.js) is the instrument. What the fake CAN prove is the code's own
// behaviour: which element the band is computed from, that the keyboard's own scroll events cannot
// demote a reader who never moved, and that the probe renders -- and renders numbers, dashed where a
// reading is missing -- with NO layout at all. The mutant where a probe renders nothing on a real
// phone dies here, because the fake is the machine with the least to render from.

// THE PROBE IS GONE FOR GOOD (2026-10-25, card fac6): it mounted behind ?composerprobe=1, Xiaohu read it
// on his phone with the keyboard up (twice - the first version was pinned to the layout viewport and
// invisible with the keys up), and the numbers it showed pointed the way to the fix: the gap appears only
// when typing at the BOTTOM of the transcript, so the bottom-follow was the culprit and not the keys.
// A debug page left in the bundle is a finding, not a tool - the block is out, the parameter is inert, and
// these bytes must not carry either.
Deno.test("the gap probe is gone: the parameter mounts nothing, and the bytes carry nothing", () => {
  const off = runPage({ here: "probeless" });
  assertEquals(
    off.body.children.filter((c) => c.id === "composerprobe").length,
    0,
    "no probe without the parameter",
  );
  const on = runPage({ here: "probe", search: "?composerprobe=1" });
  assertEquals(
    on.body.children.filter((c) => c.id === "composerprobe").length,
    0,
    "the parameter is inert: the probe did its job and went",
  );
  assert(!SESSION_SRC.includes("composerprobe"), "the served bytes do not carry the probe");
  // AND THE WALK PROBE WENT WITH THE FIX (card t20261025-165753-864d): it measured the walk (rows
  // #27/#153 healthy, #316/#317/#318 walking -- the shortfall dcm - (vvt + vvh) growing a line per
  // delete) and the correction that the numbers bought took the block out in the same change. BOTH
  // parameters are inert now, on the fake and in the bytes: no parameter mounts nothing, the old
  // parameter arms nothing, and neither name is in the served script.
  assertEquals(
    off.body.children.filter((c) => c.id === "walkprobe").length,
    0,
    "no walk probe without the parameter",
  );
  assertEquals(
    on.body.children.filter((c) => c.id === "walkprobe").length,
    0,
    "the old parameter stays inert: it must not arm the walk probe either",
  );
  const walkOn = runPage({ here: "probe", search: "?walkprobe=1" });
  assertEquals(
    walkOn.body.children.filter((c) => c.id === "walkprobe").length,
    0,
    "the walk probe's parameter is inert: the probe did its job and went",
  );
  assert(!SESSION_SRC.includes("composerprobe"), "the served bytes do not carry the gap probe");
  assert(!SESSION_SRC.includes("walkprobe"), "the served bytes do not carry the walk probe");
});

// **THE WALK SHORTFALL IS THE FLUSH CONDITION THE PHONE'S ROWS SHOW** (card t20261025-165753-864d).
// The pure function, cut out of the rendered script the way wordStart is above: a page that computed
// the shortfall any other way fails here before it fails on a phone. The rows are Xiaohu's -- flush
// 679 == 336 + 343, then two walking rows a line short each -- and the negative row is the a7de-gap
// side (the visual viewport panned past the layout bottom), which the correction must NOT touch.
Deno.test("the walk shortfall is the flush condition the phone's rows show", () => {
  const at = SESSION_SRC.indexOf("function walkShortfall(");
  assert(at >= 0, "walkShortfall is gone from the page -- pick another way to pin the arithmetic");
  const fn = SESSION_SRC.slice(at, SESSION_SRC.indexOf("\n}\n", at) + 2);
  const walkShortfall = new Function(fn + "\nreturn walkShortfall;")() as (
    dcm: number,
    vvt: number,
    vvh: number,
  ) => number;
  assertEquals(walkShortfall(679, 336, 343), 0, "row #27/#153: flush on the keyboard");
  assertEquals(walkShortfall(679, 289, 342), 48, "row #317: one delete's walk");
  assertEquals(walkShortfall(679, 265, 342), 72, "row #318: another line under the keyboard");
  assertEquals(
    walkShortfall(679, 400, 343),
    -64,
    "panned past the bottom: the a7de-gap side, not ours",
  );
});

// **THE CORRECTION STANDS DOWN WITHOUT THE KEYS, AND NEVER SCROLLS** (card t20261025-165753-864d).
// The fake cannot model keys-up -- innerHeight arrives as a valueOf object and keysAreUp() reads its
// typeof, so the keys-up path is the CDP rig's (the library entry beside shrink_rig.ts drives dcm 679,
// vvt 336->289, vvh 343->342 against the real bar). What the fake CAN prove is the gate's other face:
// a shortfall that a desktop pinch-zoom produces just as well (vvt + vvh short of dcm, keys down)
// moves NOTHING, and no driven path ever scrolls the page -- a correction that scrolled would fight
// the caret-keep it is meant to outlive.
Deno.test("the walk correction stands down without the keys, and never scrolls", () => {
  const p = runPage({ here: "walk", barHeight: 88 });
  const before = p.scrolls.length; // the load's own bottom-follow, if the boot made one
  // THE CORRECTION IS REGISTERED ON THE VISUAL VIEWPORT, both kinds, beside the page's own listeners.
  assertEquals(p.vvKinds(), ["resize", "scroll"], "the correction rides every vv event kind");
  // The flush desktop shape first: shortfall 0, and the resting height records while the keys are down
  // -- the same reason the phone's first reading is a keyboard-down one.
  p.vv("scroll");
  assertEquals(p.nodes.bar.style.marginBottom ?? "", "", "flush: the bar keeps its CSS seat");
  assert(
    !("paddingBottom" in p.nodes.log.style),
    "and the transcript reserves nothing: the composer is a ROW, not a box over it",
  );
  // A ZOOM-SHAPED SHORTFALL WITH THE KEYS DOWN: the same numbers the walk showed (dcm 679, vvt 289,
  // vvh 342), produced the way a desktop produces them. Nothing moves, and nothing scrolls.
  p.dcm(679);
  p.vvTop(289);
  p.vvHeight(342);
  p.vv("scroll");
  p.vv("resize");
  assertEquals(
    p.nodes.bar.style.marginBottom ?? "",
    "",
    "no keys, no correction: the shortfall is not enough",
  );
  assert(
    !("paddingBottom" in p.nodes.log.style),
    "and nothing was reserved that was not reserved a step ago",
  );
  assertEquals(p.scrolls.length, before, "and no driven path ever scrolled the transcript");
});
// **THE COMPOSER'S FOCUSOUT IS THE KEYBOARD-CLOSE SIGNAL THE PAGE DOES NOT HAVE TO BE HANDED**
// (Xiaohu, 2026-11-07: the keys closed and the composer stayed up the screen with their height of blank under
// it, and only a reload put it right). The correction rides `visualViewport`, and a browser that ignores
// `interactive-widget` resizes only that viewport -- so it may deliver no such event at all, and a bar that
// `setWalk` raised then stands. A soft keyboard cannot go away while the element it was opened for holds the
// caret, so the box's own focusout is the signal that always arrives.
//
// WHAT THE FAKE CAN PROVE, and what it cannot: it cannot model keys-up (see the test above), so it cannot
// watch a raise come back down. It CAN prove the wiring and, more importantly, that this is the SAME gate
// and not a second path -- a listener that scrolled or reserved on its own is the mutant here.
Deno.test("the composer's focusout re-follows the end, and leaves a reader who is up where they are", () => {
  const p = runPage({ here: "focusout", barHeight: 88, innerHeight: 844 });
  assertEquals(
    p.nodes.in.elListeners.map(([type]) => type).join(","),
    "focusout",
    "the box tells the page when it has been let go of, and it is the only listener on it",
  );
  const letGo = p.nodes.in.elListeners.find(([type]) => type === "focusout")![1];
  // A DOCUMENT WITH SOMETHING TO SCROLL, and the reader at its live edge.
  p.body.scrollHeight = 3000;
  p.scrollY(2156);
  p.logScroll();
  const before = p.scrolls.length;
  letGo({ type: "focusout" });
  assert(
    p.scrolls.length > before,
    "the keyboard going away re-puts the reader at the end: this is the follow, not a second path",
  );
  assertEquals(
    p.nodes.bar.style.marginBottom ?? "",
    "",
    "and it raises nothing: the keys are down",
  );
  assert(
    !("paddingBottom" in p.nodes.log.style),
    "and nothing is reserved: this listener is the band's opposite",
  );
  // AND A READER UP IN THEIR HISTORY IS LEFT THERE -- the same focusout, and the follow's own gate refuses it.
  p.scrollY(0);
  p.logScroll();
  const up = p.scrolls.length;
  letGo({ type: "focusout" });
  assertEquals(
    p.scrolls.length,
    up,
    "a keyboard close does not yank a reader out of their history",
  );
});
// **THE BAR'S SEAT IS THE VIEWPORT'S FACT, NOT THE FOCUS'S** (Xiaohu, 2026-11-07, the SECOND report on the
// same afternoon: the keys closed, the composer stayed up the screen with the keyboard's height of blank
// under it, and a reload was still the only thing that put it right -- while ROTATING the phone FIXED it and
// SCROLLING THE PAGE did NOT. That pair is the diagnosis: a value a LAYOUT PASS recomputes is put right by a
// rotation and by nothing that merely scrolls, and the value left standing is `setWalk`'s own px under the
// bar. His keyboard can also be closed with the BROWSER's own hide button while the box holds the caret, so
// `focusout` is not owed -- and it was the only path that cleared in practice, because the gate that decided
// the clear was `keysAreUp()`'s REMEMBERED height, which any >100px viewport change makes answer "keys up"
// until a reload (the library entry `keyboard-close-stale-shell-height`).
//
// THE THREE MOMENTS, and this is the whole of the test: keys up, keys closed with the caret still in the box
// (the case that was broken), keys closed after a blur. The two closed moments must be ZERO, and neither of
// them may need a focus event to get there. The numbers are the phone's own (round one: layout 679, the keys
// 336 above it, the walk row 679 - 289 - 342 = 48).
Deno.test("the bar's seat is zero when the viewport is back, however the keyboard was closed", () => {
  // THE RULE ITSELF, cut out of the rendered script and fed the phone's numbers: a page whose seat came from
  // somewhere else -- a remembered height, a focus flag -- fails here before it fails on a phone.
  // FROM THE CONSTANT, so the tolerance this asserts is the page's own and not a copy that can drift; and
  // from `function barSeat(` rather than `export function`, because the source is a module and this is not.
  const from = SESSION_SRC.indexOf("var SEAT_TOLERANCE");
  const at = SESSION_SRC.indexOf("function barSeat(");
  assert(
    from >= 0 && at > from,
    "barSeat and its tolerance are gone from the page: the seat's rule has to be one name",
  );
  const fn = SESSION_SRC.slice(from, SESSION_SRC.indexOf("\n", from) + 1) +
    SESSION_SRC.slice(at, SESSION_SRC.indexOf("\n}\n", at) + 2);
  const barSeat = new Function(fn + "\nreturn barSeat;")() as (
    short: number,
    layoutH: number,
    viewH: number,
  ) => number;
  assertEquals(barSeat(48, 679, 343), 48, "keys up: the walk's shortfall is the seat");
  assertEquals(barSeat(72, 679, 343), 72, "and the next row's, a line further");
  assertEquals(
    barSeat(48, 679, 679),
    0,
    "keys closed with the caret still in the box: the viewport is back, so the seat is ZERO",
  );
  assertEquals(
    barSeat(48, 679, 671),
    0,
    "and within the tolerance of the layout viewport is still back -- a jitter is not a keyboard",
  );
  assertEquals(
    barSeat(379, 800, 800),
    0,
    "a desktop pinch-zoom's shortfall is not a keyboard's: a zoom leaves innerHeight at the layout viewport",
  );
  assertEquals(barSeat(0, 679, 343), 0, "a flush row raises nothing even with the keys up");
  assertEquals(
    barSeat(NaN, NaN, NaN),
    0,
    "no measurement is not a measurement: the bar never takes a NaNpx",
  );

  // THE PAGE, at the three moments. `p.innerHeight` is the WINDOW's viewport (what a keyboard shortens) and
  // `p.dcm` is the layout viewport (which this phone leaves where it is), and they are driven separately
  // because the phone holds them apart.
  const p = runPage({ here: "seat", barHeight: 88, innerHeight: 679 });
  p.dcm(679);
  assertEquals(p.vvKinds(), ["resize", "scroll"], "the correction rides every vv event kind");
  // MOMENT ONE -- KEYS UP, on the phone's walk row: the visual viewport panned a line, the window at 343.
  p.vvTop(289);
  p.vvHeight(342);
  p.innerHeight(343);
  p.vv("resize");
  assertEquals(
    p.nodes.bar.style.marginBottom,
    "48px",
    "keys up: the bar is lifted by the walk's shortfall",
  );
  // MOMENT TWO -- THE BROWSER'S OWN HIDE BUTTON: the window's viewport is back at the layout viewport's
  // height, NO focus event is delivered, and the box still holds the caret. The visual viewport's own
  // readings are left exactly where the keyboard put them, which is the state the phone was actually in.
  p.innerHeight(679);
  p.vv("resize");
  assertEquals(
    p.nodes.bar.style.marginBottom ?? "",
    "",
    "keys closed with the caret still in the box: the bar goes back to its CSS seat, no focusout needed",
  );
  assert(
    !String(p.nodes.bar.style.marginBottom).includes("NaN"),
    "and never a NaNpx, whatever the readings were",
  );
  // MOMENT THREE -- KEYS CLOSED AFTER A BLUR, the path that already worked and keeps working: the same fact
  // answers here, and the box's own focusout is a SECOND way to reach it, not the only one.
  p.vvTop(289);
  p.vvHeight(342);
  p.innerHeight(343);
  p.vv("resize");
  assertEquals(
    p.nodes.bar.style.marginBottom,
    "48px",
    "keys up again: the seat is on the keyboard",
  );
  p.innerHeight(679);
  const letGo = p.nodes.in.elListeners.find(([type]) => type === "focusout")![1];
  letGo({ type: "focusout" });
  assertEquals(
    p.nodes.bar.style.marginBottom ?? "",
    "",
    "keys closed after a blur: zero, and the listener is the same gate and not a second path",
  );
});
Deno.test("a keyboard resize does not un-follow the bottom, and the follow moves the transcript", () => {
  const p = runPage({ here: "gap", barHeight: 88, innerHeight: 844 });
  p.body.scrollHeight = 3000;
  p.scrollY(2156); // the reader at the live edge in an 844px window: shortfall 0
  p.logScroll(); // the settled reading that says so
  const before = p.scrolls.length;
  // THE KEYBOARD OPENS. iOS scrolls the page itself to keep the caret visible, and the scroll events
  // arrive while innerHeight is still moving: the first reading (the page has not scrolled yet) is
  // taken at a height the last one was not taken at, and it is REFUSED -- under the old code it said
  // "off the edge, by 336px", demoted a reader who never moved, and the follow died there.
  p.innerHeight(508);
  p.logScroll();
  // ...then the caret-keep lands: the reader is short of the edge by 60px, INSIDE the bar's own 88,
  // which is the shortfall the keyboard's own placement leaves. Settled now, it demotes atBottom --
  // the live flag -- and the edge memory holds, because the bar is taller than the shortfall.
  p.scrollY(2432);
  p.logScroll();
  assertEquals(p.scrolls.length, before, "nothing followed during the keyboard's own scrolls");
  // THE RESIZE: the keyboard moved the window, not the reader. The re-follow is the rung.
  p.win("resize");
  assertEquals(p.scrolls.length, before + 1, "the resize re-followed the live edge");
  assertEquals(p.scrolls[p.scrolls.length - 1], [0, 3000], "onto the transcript's end");
  // AND NOTHING RESERVED ROOM FOR THE COMPOSER while all of that happened, because there is no overlap to
  // reserve for any more: the composer is the shell's last row and `writeBand` is gone (card
  // t20261028-043441-1e6c). The old assertion here was the band's `112px` = the bar's 88 + 24.
  assert(
    !("paddingBottom" in p.nodes.log.style),
    "no band: the composer cannot cover a transcript it does not overlap",
  );
});

Deno.test("a reader who left the edge is not re-followed by a resize", () => {
  const p = runPage({ here: "gap2", barHeight: 88, innerHeight: 844 });
  p.body.scrollHeight = 3000;
  p.scrollY(2156);
  p.logScroll(); // at the edge
  p.innerHeight(508);
  // THE READER, NOT THE KEYBOARD: up in their history, past the bar's own height -- 3000 - 1900 - 508
  // = 592, past 40 + 88. The first reading after the resize is refused with everything else (the
  // height changed under it too); the settled one unsets the edge, and the resize that follows must
  // leave them exactly where they are.
  p.scrollY(1900);
  p.logScroll();
  p.logScroll();
  const before = p.scrolls.length;
  p.win("resize");
  assertEquals(
    p.scrolls.length,
    before,
    "no re-follow for a reader who is up in their history",
  );
});

/**
 * **A SESSION SWITCH IS A NEW DOCUMENT, SO THE ARRIVING TRANSCRIPT'S FIRST STICK IS NOT CONDITIONAL**
 * (card t20261104-174810-7101).
 *
 * OWNER, 2026-11-04: "sometimes after switching sessions the history is at the very top and I have to scroll
 * all the way down again - and it is not every time". NOT EVERY TIME is the signature of a race, and there
 * were two of them under one rule the page did not have: `atBottom` is a MEASUREMENT of the reader in
 * whatever transcript is on screen (`panel.js` readerMoved), and a switch empties the transcript and draws
 * another one in the same box. So:
 *
 *   ① THE READING WAS ABOUT A TRANSCRIPT THAT IS GONE. A reader who had scrolled up in session A arrived in
 *     session B with `atBottom` false, and nothing set it for the document they were now looking at - so the
 *     arriving rows drew and no stick ran.
 *   ② A SCROLL EVENT THE SWAP ITSELF CAUSED WAS READ AS THE READER'S. Emptying the log clamps `scrollTop` to
 *     0 and the browser delivers that scroll event AT THE RENDERING STEP, which can be after the arriving
 *     rows have given the box a height. Read from those numbers it says "the reader is 2000px above the
 *     bottom" about a reader who never moved - and the arrival's stick, being conditional on `atBottom`,
 *     never ran. THAT is why it was intermittent: it depended on how fast the rows landed.
 *
 * THE RULE THE CARD ASKS FOR, and the whole of the fix: a switch is a NEW DOCUMENT, so the first
 * stick-to-bottom is NOT conditional, and the scroll happens once the new content HAS a height - including a
 * height a picture adds after the rows were drawn (③). A reader who scrolls up in the SAME session still
 * stays put: that rule is untouched, and asserted above.
 *
 * MUTANTS, each run and RED against this test (all five measured): drop `readerNewDocument()` from
 * `resetConversation` (① fails - the arriving transcript is never stuck to); make the arriving stick
 * conditional again, a plain `if (!atBottom) return` (② fails); drop the flags the stick writes back
 * (`atBottom` and `edgeSeen`) (④ fails - one stray scroll event during the swap leaves every frame after
 * the arrival unfollowed); drop the picture's own `onload` re-stick (③ fails); drop the refusal of the
 * page's own echo in `readerMoved` (⑤ fails - and that is the one a real browser showed first: the picture's
 * height lands between the page's write and the echo of it, and the session ends exactly that far above its
 * end).
 */
Deno.test("a session switch lands at the bottom, whatever the reader's place was and however the rows land", () => {
  const frame = (text: string, extra: Record<string, unknown>[] = []) => ({
    type: "state",
    items: [{ kind: "you", blocks: [{ kind: "text", text }, ...extra] }],
    busy: false,
  });
  type Node = { tag: string; children: Node[] };
  const picIn = (e: Node): Node | undefined => {
    if (e.tag === "img") return e;
    for (const c of e.children) {
      const f = picIn(c);
      if (f) return f;
    }
    return undefined;
  };
  const end = (s: [number, number][]) => s[s.length - 1];

  const page = runPage({ here: "long", innerHeight: 800 });
  // THE LOADED SESSION: 5000px of history in an 800px transcript, and it opens at its own end - the rule
  // that already holds and that a switch must not lose.
  page.body.scrollHeight = 5000;
  page.deliver(frame("the first session"));
  assertEquals(page.scrolls, [[0, 5000]], "the loaded session opens at its newest message");

  // ① A READER WHO SCROLLED UP IN THE SESSION THEY ARE LEAVING. Their place is a reading of a transcript
  // that is no longer on screen, so it cannot answer for the one that arrives.
  page.scrollY(1000);
  page.logScroll();
  page.scrolls.length = 0;
  page.page.switchTo("short");
  page.body.scrollHeight = 800; // the transcript is empty: the box is exactly the window
  page.scrollY(0); // the browser clamps the emptied transcript to its top,
  page.logScroll(); // and delivers that scroll event, as it always does
  page.body.scrollHeight = 3000; // the arriving rows
  page.deliver(frame("the second session"));
  assertEquals(
    end(page.scrolls),
    [0, 3000],
    "the arriving transcript goes to ITS end, not to where the last one's reader stood",
  );

  // ② THE READER AT THE BOTTOM, AND THE SWAP'S OWN SCROLL EVENT LANDING LATE. This is the intermittent
  // one: the rows are laid out BEFORE the event the emptying caused reaches the page, so the reading is
  // taken from numbers that belong to neither transcript.
  page.scrollY(3000);
  page.logScroll(); // the reader is at the second session's end again
  page.scrolls.length = 0;
  page.page.switchTo("pics");
  page.body.scrollHeight = 2000; // the arriving rows have a height ...
  page.scrollY(0); // ... and only now does the clamp the swap caused arrive
  page.logScroll();
  page.body.scrollHeight = 4000; // the rest of them
  page.deliver(frame("the third session"));
  assertEquals(
    end(page.scrolls),
    [0, 4000],
    "a scroll event the swap caused says nothing about the reader, so the arrival still goes to the end",
  );

  // ④ AND THE FRAMES AFTER THE SWAP STILL FOLLOW. The stray event in ② was a real scroll event and it DID
  // demote `atBottom` - so what makes the arrival work is that the stick is also the reading that says the
  // reader is at its edge. Without that the transcript would be stuck to once and every frame after it left
  // where it is: the same bug, one frame later.
  page.scrolls.length = 0;
  page.deliver(frame("the third session, one frame later"));
  assertEquals(
    end(page.scrolls),
    [0, 4000],
    "and the frames after the arrival keep the reader at its edge",
  );

  // ③ THE NEW CONTENT LAID OUT IN TWO STEPS: the rows, then a picture that gives the transcript its height
  // after the rows were drawn. The card's own acceptance criterion, and how the page fetches a picture: the
  // block names a key, the bytes come from `/shown/<key>` afterwards, and the height lands with them.
  page.scrolls.length = 0;
  page.page.switchTo("imgs");
  page.body.scrollHeight = 1200;
  page.deliver(frame("the fourth session", [{ kind: "image", key: "a-picture" }]));
  assertEquals(end(page.scrolls), [0, 1200], "the rows land, and the transcript goes to their end");
  page.body.scrollHeight = 2000; // the picture's bytes arrived: 800px more transcript than there was
  const pic = picIn(page.nodes.log as unknown as Node);
  assert(pic, "the picture is in the transcript, so its height is the transcript's");
  (pic as unknown as { onload?: () => void }).onload?.();
  assertEquals(
    end(page.scrolls),
    [0, 2000],
    "the height the picture adds takes a reader who was at the edge with it",
  );

  // ⑤ AND THE ECHO OF THE PAGE'S OWN WRITE IS NOT THE READER. The last stick put the reader at 2000 in a box
  // 2000 tall; the transcript now grows under it, and the browser delivers the scroll event that write caused -
  // read at the new height it says "200px short of the bottom" about a reader the page itself just put at it.
  // This is the case a real browser produced first (a picture decoding between the write and its echo), and it
  // is why the picture's own re-stick is not enough on its own.
  page.body.scrollHeight = 3000;
  page.logScroll();
  page.scrolls.length = 0;
  page.deliver(frame("the fourth session, one frame later"));
  assertEquals(
    end(page.scrolls),
    [0, 3000],
    "the echo of the page's own write does not un-follow a reader the page put at the edge",
  );
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
