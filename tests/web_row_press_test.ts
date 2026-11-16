// A REFUSED START IS SAID (card t20261024-181820-e632). The pressed path asked the machine
// (POST /session/<id>/open), and everything the machine can answer OTHER than the row used to be swallowed:
// the row reverted to "closed" in silence, which is exactly "pressed and nothing happened". These tests
// pin the three answers that are not a row — the machine's own refusal, an OLDER machine that 404s the
// route, and a wire that fails — and the row's honesty while each is said.
//
// MUTANTS, each killed below:
//   - swallow the refusal (the pre-fix branch): test 1's sentence assertions fail while the row still
//     reads closed — the silence the card is about.
//   - echo every refusal body verbatim: test 2 fails — the version-skew 404 must be NAMED, because
//     "could not start X: not found" does not actuate a restart.
//   - rewrite every refusal as skew: test 2 fails the other way — the route's own 404 (no such session)
//     must stay the machine's words.
//   - leave the word "opening" up / draw the row running on a refusal: the row assertions fail — a row
//     that says started while nothing started is the second lie the card forbids.
//   - drop the open from the press: every page.opens assertion fails — the address must not move without
//     the row being read.
import { assertEquals, assertStringIncludes } from "@std/assert";
import { El, panelRowEl, runPage, settled, textOf } from "./fixtures/loombot_page.ts";

const row = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  last: "",
  path: "/work/" + id,
  created: Date.parse("2026-10-01T09:15:00Z"),
  at: Date.parse("2026-10-01T10:00:00Z"),
  turns: 2,
  open: false,
  status: "closed",
  running: false,
  ...extra,
});

function harness(opts: {
  openRefused?: (id: string) => { status: number; body: string } | undefined;
  openThrows?: (id: string) => string | undefined;
}) {
  const page = runPage({
    here: "api",
    workspaces: [
      row("api", "the parser", { open: true, status: "idle", running: true, rev: 4 }),
      row("notes", "the lexer", { rev: 3 }),
      row("older", "the printer", { rev: 1 }),
    ],
    ...opts,
  });
  const list = page.nodes.wslist;
  const pressed = (id: string) => {
    const anchor = panelRowEl(list, id)!.children[0];
    let prevented = false;
    page.fire("click", {
      button: 0,
      defaultPrevented: false,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: () => {
        prevented = true;
      },
      target: { closest: () => anchor },
    });
    return { prevented };
  };
  return { page, list, pressed };
}

const groups = (list: El) => list.children.map((c) => c.className.split(" ")[0]).join("|");

Deno.test("web: a start the machine REFUSES is said in the machine's own words, and the row never lies", async () => {
  const { page, list, pressed } = harness({
    openRefused: (id) =>
      id === "notes"
        ? { status: 500, body: "cannot open notes: no provider named no-such-provider" }
        : undefined,
  });
  await settled();
  const first = pressed("notes");
  assertEquals(first.prevented, true, "the press is still the page's");
  assertEquals(page.address.map((a) => a.how), ["pushState"], "the address moved with the press");
  await settled();
  assertEquals(page.opens, ["notes"], "the ask went out even though the answer is a refusal");

  // THE SENTENCE, IN BOTH SLOTS — the composer's (a phone has it on screen) and the panel's (the record).
  assertStringIncludes(
    page.nodes.composermsg.textContent,
    "could not start the lexer",
    "the composer's line names the press: " + JSON.stringify(page.nodes.composermsg.textContent),
  );
  assertStringIncludes(
    page.nodes.composermsg.textContent,
    "no provider named no-such-provider",
    "and carries the machine's own words, which actuate",
  );
  assertStringIncludes(
    page.nodes.panelmsg.textContent,
    "no provider named no-such-provider",
    "the panel's line carries the same truth",
  );

  // AND THE ROW NEVER LIES: the machine refused, so the row is exactly what it was — closed, under the
  // divider, neither "opening" nor running. A row that said started here would be the second lie.
  assertEquals(
    groups(list),
    "wsrow|wsgap|wsrow|wsrow",
    "the refused row is still under the divider: " + JSON.stringify(list.children.map(textOf)),
  );
  const refused = textOf(panelRowEl(list, "notes")!);
  assertStringIncludes(refused, "closed", "it says what the machine last said: " + refused);
  assertEquals(
    refused.includes("opening"),
    false,
    "and not the word it wore while it was starting",
  );
});

Deno.test("web: an OLDER machine that 404s the route is named as version skew, and a spelled 404 keeps the machine's words", async () => {
  // TWO 404s, TWO SENTENCES. "not found" is the generic fallthrough a loombot WITHOUT the route answers —
  // the page at the edge is newer than the daemon on the machine, and the two deploy in separate acts, so
  // that world is permanent; its sentence actuates: update loombot on the machine. "no such session: <id>"
  // is the route's own 404, and the machine's words are the whole of it. A page that cannot tell them
  // apart says one wrong thing or the other.
  const { page, pressed } = harness({
    openRefused: (id) =>
      id === "notes"
        ? { status: 404, body: "not found" }
        : { status: 404, body: "no such session: older" },
  });
  await settled();
  pressed("notes");
  await settled();
  const skew = page.nodes.composermsg.textContent;
  assertStringIncludes(
    skew,
    "older loombot",
    "the skew is NAMED, not a bare echo: " + JSON.stringify(skew),
  );
  assertStringIncludes(
    skew,
    "update loombot on the machine",
    "and the sentence actuates: the press to make",
  );
  assertEquals(skew.includes("could not start the lexer"), true, "it still names the press");
  pressed("older");
  await settled();
  const stale = page.nodes.composermsg.textContent;
  assertStringIncludes(
    stale,
    "no such session: older",
    "a 404 the route spelled stays the machine's own words: " + JSON.stringify(stale),
  );
});

Deno.test("web: a start whose WIRE fails is said, not swallowed", async () => {
  const { page, pressed } = harness({
    openThrows: (id) => id === "notes" ? "the tunnel is down" : undefined,
  });
  await settled();
  pressed("notes");
  await settled();
  assertStringIncludes(
    page.nodes.composermsg.textContent,
    "the machine could not be reached",
    "no answer is still a sentence: " + JSON.stringify(page.nodes.composermsg.textContent),
  );
  assertStringIncludes(
    page.nodes.composermsg.textContent,
    "the tunnel is down",
    "with the wire's own words",
  );
});
