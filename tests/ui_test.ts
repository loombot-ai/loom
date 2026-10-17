/**
 * THE SHARED UI IS A DECLARATION, AND THIS FILE IS THE COMPARISON THAT KEEPS IT ONE.
 *
 * WHY THE COMPARISON IS THE POINT. Two silent drifts in this repository - an app's copy of the mark off by
 * thirty bytes of line wrapping, and a service worker's copy read by nothing - were each found by a byte
 * comparison that happened to exist. A convention has no such comparison; `ui/` IS one, because there is one
 * file for the two sides to disagree about. So what is asserted here is not "the tokens look right" but:
 *
 *   - the page and the shell hold NO COPY of what `ui/` declares (and `ui/` still declares it, which is what
 *     keeps this from passing by everything disappearing);
 *   - the document the relay SERVES carries each token exactly once - a second copy anywhere in it is red;
 *   - nothing in `ui/` imports anything, which is the rule the whole split stands on: "a component takes WHAT
 *     A SESSION IS and never takes WHERE IT CAME FROM". If a render in there reaches for a client, a fetch or
 *     a socket, one of the two surfaces has to be handed the other one's door.
 *
 * AND WHAT IS NOT ASSERTED HERE, said rather than implied: that the page still DRAWS correctly is the page's
 * own rig's business (`tests/relay_client_page_test.ts`, on these same shipped bytes) and, in a browser, the
 * real-browser rig's (`relay/worker/new_page_check.ts`). This file is about where the declarations live.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { drawSessions, modelLine, type Session, sessionRow, type UiElement } from "../ui/mod.ts";
import { MEASURE_PX, TOKENS_CSS, TYPE_STACK } from "../ui/tokens.ts";
import { CLIENT_PAGE_OUT } from "../relay/peer/build.ts";

/** The repo root, so every read below names the path the same way a reader would. */
const ROOT = new URL("../", import.meta.url);
const read = (path: string): Promise<string> => Deno.readTextFile(new URL(path, ROOT));

/** The three renders, as the pieces a page would rebuild if the sharing were undone. */
const RENDER_COPIES = ['createElement("span")', 'className = "status"', "new sessions use "];
/**
 * THE SHELL MAY NOT DECLARE A TOKEN, in ANY spelling: not the value it carried before the move, and not a
 * second copy under a name of its own. The pattern is a custom property being DECLARED, so the `var(--bg)`
 * the shell's own rules read is not one of these - which is the distinction a list of two literal values
 * could not make, and a mutation that pasted a second `:root` block into the style is what found it.
 */
const TOKEN_DECLARED = /--(?:bg|fg|line|dim|you|warn)\s*:/;
/** The palette and the stack, in the spelling they had here. */
const TOKEN_COPIES = ["--bg: #11131a", "--dim: #778;", TYPE_STACK];

Deno.test("ui: the page and the shell held a copy of these; now they hold none, and ui/ still declares them", async () => {
  const [page, shell, tokens, render] = await Promise.all([
    read("relay/peer/client_page.ts"),
    read("relay/peer/client_shell.ts"),
    read("ui/tokens.ts"),
    read("ui/render.ts"),
  ]);
  for (const copy of RENDER_COPIES) {
    assert(
      !page.includes(copy),
      "relay/peer/client_page.ts still builds a render ui/ declares: " + copy,
    );
  }
  assert(
    !TOKEN_DECLARED.test(shell),
    "relay/peer/client_shell.ts declares a token again, so the palette has two sources",
  );
  for (const copy of TOKEN_COPIES) {
    assert(
      !shell.includes(copy),
      "relay/peer/client_shell.ts still spells a token ui/ declares: " + copy,
    );
  }
  assert(
    shell.includes("TOKENS_CSS"),
    "relay/peer/client_shell.ts does not inline the tokens, so its style block is its own again",
  );
  // THE OTHER HALF, and it is not decoration: a test that only counted copies would pass on a tree where
  // everything had been deleted.
  const declared = tokens + render;
  for (const copy of [...RENDER_COPIES, ...TOKEN_COPIES]) {
    assert(declared.includes(copy), "ui/ no longer declares " + copy);
  }
});

Deno.test("ui: the tokens ship ONCE, in the document the relay serves", async () => {
  // THE SHIPPED BYTES, not a source: this is the file `/client/` answers with, and it is the one place a
  // second copy would reach a browser. A declaration counted twice here is a palette with two sources.
  const html = await Deno.readTextFile(CLIENT_PAGE_OUT);
  for (const line of TOKENS_CSS.split("\n")) {
    const declaration = line.trim();
    if (!declaration.startsWith("--") && !declaration.startsWith("color-scheme")) continue;
    assertEquals(
      html.split(declaration).length - 1,
      1,
      declaration + " is declared more than once in the served document",
    );
  }
  // THE OTHER TWO TOKENS, in the rules the shell writes: the same values, from the same module.
  assertStringIncludes(html, "font: 16px/1.5 " + TYPE_STACK + ";");
  assertStringIncludes(html, "max-width: " + MEASURE_PX + "px;");
  // AND THE PAGE'S PROGRAM COMES FROM ui/ AS WELL: this sentence is `ui/render.ts`'s, and a bundle keeps a
  // string literal, so the served bytes are the module COMPILED IN rather than a second program that agrees.
  assertStringIncludes(html, "no model is configured on this machine yet.");
});

Deno.test("ui: nothing in here imports anything - the rule the split stands on", async () => {
  for (const file of ["ui/tokens.ts", "ui/render.ts"]) {
    const text = await read(file);
    assert(
      !/^\s*import\b/m.test(text),
      file + " imports something: a component here may not reach for a transport",
    );
  }
  // The directory's one entry point re-exports its two files and names nothing else - so "what both surfaces
  // compile in" is exactly these two, and a third file added here is a decision somebody has to make.
  const mod = await read("ui/mod.ts");
  const specifiers = [...mod.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]).sort();
  assertEquals(specifiers, ["./render.ts", "./tokens.ts"]);
});

/**
 * ONE NODE, with the DOM's own `textContent` and not a field's: setting it REPLACES the children, reading
 * it is their concatenation. That is not decoration - the list relies on the replacement to drop the
 * previous snapshot's rows, and a row reads as its name AND its status. The tag is kept, which the page's
 * own fake does not need and a shape assertion does.
 */
class Node implements UiElement {
  readonly children: Node[] = [];
  className = "";
  private own = "";
  constructor(readonly tag: string) {}
  get textContent(): string {
    if (this.children.length === 0) return this.own;
    return this.children.map((child) => child.textContent).join("");
  }
  set textContent(text: string) {
    this.children.length = 0;
    this.own = "";
    if (text === "") return;
    const leaf = new Node("");
    leaf.own = text;
    this.children.push(leaf);
  }
  appendChild(child: UiElement): void {
    this.children.push(child as Node);
  }
}

const doc = { createElement: (tag: string) => new Node(tag) };

Deno.test("ui: a row is the session's name and its status; the list is the rows, in order", () => {
  const row = sessionRow(doc, { id: "s-1", title: "fix the flaky test", status: "thinking" });
  assertEquals(row.tag, "li");
  // ONE ELEMENT CHILD AND IT IS THE STATUS, which is what a browser rig reads to tell a row drawn from the
  // snapshot from one drawn out of an event's own answer; the row itself reads as its name and that status.
  assertEquals(
    row.children.filter((child) => child.tag !== "").map((child) => [
      child.tag,
      child.className,
      child.textContent,
    ]),
    [["span", "status", "thinking"]],
  );
  assertStringIncludes(row.textContent, "fix the flaky test");
  // A session with no name falls back to its id, and one with no status carries no second cell at all.
  const unnamed = sessionRow(doc, { id: "s-2" });
  assertEquals(unnamed.textContent, "s-2");
  assertEquals(unnamed.children.filter((child) => child.tag !== "").length, 0);
  // THE LIST REPLACES WHAT WAS THERE and answers with how many rows it drew, which is the whole of what the
  // caller needs to decide about its own "no sessions yet" line.
  const list = new Node("ul");
  list.appendChild(new Node("li"));
  assertEquals(drawSessions(doc, list, [{ id: "a" }, { id: "b", status: "idle" }]), 2);
  assertEquals(list.children.map((child) => child.tag), ["li", "li"]);
  assertEquals(list.children.map((child) => child.children[0].textContent), ["a", "b"]);
  assertEquals(
    list.children[1].children.filter((child) => child.tag !== "").map((child) => child.className),
    ["status"],
  );
  // AND ANYTHING THAT IS NOT A LIST OF ROWS DRAWS NOTHING rather than leaving the last snapshot's rows up.
  assertEquals(drawSessions(doc, list, undefined as unknown as readonly Session[]), 0);
  assertEquals(list.children.length, 0);
});

Deno.test("ui: the model line is one sentence about the NEXT session, or nothing to say", () => {
  assertEquals(modelLine(null), null);
  assertEquals(modelLine(undefined), null);
  assertEquals(modelLine({ configured: false }), "no model is configured on this machine yet.");
  assertEquals(
    modelLine({ configured: true, running: { spec: "anthropic:opus" }, label: "a label" }),
    "new sessions use anthropic:opus",
  );
  assertEquals(
    modelLine({ configured: true, running: null, label: "a label" }),
    "new sessions use a label",
  );
  assertEquals(modelLine({ configured: true }), "new sessions use an unnamed model");
});
