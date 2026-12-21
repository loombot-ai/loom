#!/usr/bin/env -S deno run -A
/**
 * THE TRANSCRIPT'S ROLES AND THEIR FACES, IN A REAL BROWSER, OFF A REAL TRANSCRIPT.
 *
 * THE DESIGN THIS PINS (the typography design): the PAGE IS THE PROSE FACE (`body` spends
 * `--type-face-prose`), and the MONOSPACE face is the exception - a literal a machine wrote that the page
 * shows as it is: a code span, a fence and its language tag, the tool lane and the `.meta` line under it, the
 * notice's stamp, the status row above the composer. Everything that reads as words - the reply's paragraph,
 * bold, italic, link, headings, lists, quote, a table's header and cells, the person's own message, the
 * notice's sentence - is prose by INHERITANCE, so no rule names it.
 *
 * WHAT IS REAL HERE, AND IT IS THE WHOLE POINT: a real `loom` in a real pty
 * (`tests/fixtures/tui_pty.ts`) driven with a scripted provider, so the transcript is the CLI's own - one
 * person's message, one tool call with its result AND its metadata, one reply carrying every markdown
 * construct, and a harness notice written through loombot's own writer. Then a real `Registry` +
 * `serveRegistry` serves that workdir and a real Chrome opens `/session/<id>` over CDP. Nothing is a
 * stand-in: not the document, not the bundle, not the transcript, not the browser.
 *
 * WHAT IS MEASURED, PER ROLE: `getComputedStyle(el).fontFamily`, `fontSize`, `fontWeight` and `color`, at
 * 390x844 and 1280x900, in the light and the dark scheme - with a screenshot of each of the four, which is
 * the part a person reads.
 *
 * HOW IT IS RUN: from the tree root,
 *
 *     deno run -A test/browser-test/transcript_face_rig.ts
 *
 * It needs a REAL CHROME (`CHROME=/path` overrides) and `/usr/bin/script` (the pty). It binds its own port and
 * takes no other, and it is NOT in `deno task check` - a gate that needs a browser is red on a machine without
 * one. About 45 seconds. `deno task orphans --kill` clears a headless Chrome an interrupted run left behind.
 */
import {
  type Chrome,
  evaluate,
  launchChrome,
  navigate,
  screenshot,
  setCookie,
  until,
} from "./lib/cdp.ts";
import { evidence, retired, retiredClaims } from "./lib/rig.ts";
import { AUTH, sessionCookie } from "../../tests/authed.ts";
import { Registry } from "../../loombot/registry.ts";
import { parseLoombotArgv, serveRegistry } from "../../loombot/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../../loom/worker/rollout.ts";
import { appendNotices, noticesFile } from "../../loombot/notices.ts";
import { Pty } from "../../tests/fixtures/tui_pty.ts";
import { join } from "@std/path";

const ROOT = new URL("../../", import.meta.url).pathname.replace(/\/$/, "");
const OUT = (await evidence("transcript-face")) + "/";

const claims: { ok: boolean; claim: string; saw?: unknown; want?: unknown }[] = [];
function holds(claim: string, ok: boolean, saw?: unknown, want?: unknown): void {
  claims.push({ ok, claim, saw, want });
  console.log(
    (ok ? "  ok    " : "  FAILED: ") + claim +
      (ok ? "" : " -- saw " + JSON.stringify(saw) + ", want " + JSON.stringify(want)),
  );
}

// ── 1. THE TRANSCRIPT: a real `loom` in a pty, with a scripted provider ───────────────────────────────────────
//
// The REPLY carries every markdown construct the renderer makes, and the TOOL CALL is what puts the tool lane
// (a call, its result, and the `ms · procs_free N · returned` meta line) into the same transcript.
const REPLY = [
  "# Heading one",
  "",
  "A paragraph with **bold words**, *slanted words*, a [link](https://example.com), and an inline `code()` span.",
  "",
  "## Heading two with `inline()`",
  "",
  "- first bullet",
  "- second bullet with `x = 1`",
  "",
  "1. first step",
  "2. second step",
  "",
  "> A quoted line of prose.",
  "",
  "| Name | What it does |",
  "| --- | --- |",
  "| `read` | opens a file |",
  "",
  "```js",
  "const x = 1;",
  "```",
  "",
  "### Heading three",
  "",
  "The last paragraph, so the end of the reply is prose too.",
].join("\n");

const scratch = await Deno.makeTempDir({ prefix: "transcript-face-" });
const ws = join(scratch, "ws");
const home = join(scratch, "home");
await Deno.mkdir(ws, { recursive: true });
await Deno.mkdir(home, { recursive: true });
const script = join(scratch, "script.json");
await Deno.writeTextFile(
  script,
  JSON.stringify([
    { tool: "repl_run", args: { code: "return 'the tool output';" } },
    { final: REPLY },
  ]),
);

const convoDir = join(ws, ".loom", "sessions");
let sessionId = "";
{
  console.log("\n=== the CLI, in a pty");
  const pty = await Pty.open({
    cwd: ws,
    cols: 100,
    rows: 40,
    argv: [
      "deno",
      "run",
      "-A",
      "--config",
      join(ROOT, "deno.json"),
      join(ROOT, "loom", "main.ts"),
      "--provider",
      "scripted:" + script,
    ],
    env: { TERM: "xterm-256color", NO_COLOR: "1", CI: "true", HOME: home },
  });
  try {
    await pty.waitFor(
      () => pty.someRow((r) => r.includes("Welcome to loom")),
      40,
      "the welcome banner",
    );
    await pty.waitRaw();
    await pty.write("show me everything\r");
    await pty.waitFor(
      () => pty.someRow((r) => r.includes("the tool output")),
      60,
      "the tool result",
    );
    await pty.waitFor(
      () => pty.someRow((r) => r.includes("The last paragraph")),
      60,
      "the end of the reply",
    );
    // THE TRANSCRIPT FILE IS THE CLI'S OWN WRITING, and the session folder is what the panel lists.
    for (let i = 0; i < 100 && !sessionId; i++) {
      try {
        for await (const e of Deno.readDir(convoDir)) {
          if (!e.isDirectory) continue;
          try {
            const text = await Deno.readTextFile(join(convoDir, e.name, "conversation.jsonl"));
            if (text.includes("The last paragraph")) sessionId = e.name;
          } catch { /* not written yet */ }
        }
      } catch { /* the sessions folder is not there yet */ }
      if (!sessionId) await new Promise((r) => setTimeout(r, 200));
    }
    if (!sessionId) throw new Error("the CLI wrote no conversation under " + convoDir);
  } finally {
    await pty.write("\u0003");
    await pty.pump(0.5);
    await pty.write("\u0004");
    await pty.pump(1.5);
    await pty.close();
  }
  console.log("  session " + sessionId);
}

// THE HARNESS NOTICE, through loombot's own writer: the notice lane is one of the roles, and its stamp is the
// one part of it that is a time rather than words.
const convo = join(convoDir, sessionId, "conversation.jsonl");
appendNotices(noticesFile(convo), [{
  at: Date.now(),
  text:
    "[loom] provider error: the connection dropped mid-turn - the reply above is everything that arrived",
}]);

// ── 2. THE PAGE: a real Registry + serveRegistry over that workdir ───────────────────────────────────────────
const parsed = parseLoombotArgv([]);
if (parsed.kind !== "ok") throw new Error("argv: " + JSON.stringify(parsed));
// THE SESSION IS OPENED BY THE SOCKET (`registry.open` in routes.ts), so the registry needs a provider even
// though nothing will be sent: a quiet scripted one, so opening a session costs no model and no network. The
// transcript the page shows is the CLI's own writing, already on disk under the workdir.
const quiet = join(scratch, "quiet.json");
await Deno.writeTextFile(quiet, JSON.stringify([{ final: "ok" }]));
const reg = new Registry({
  home,
  workdir: ws,
  sessionOptions: () => ({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir: ws,
    provider: "scripted:" + quiet,
    task: "",
    mode: "interactive" as const,
  }),
});
void parsed;
const server = serveRegistry(reg, 0, { ...AUTH, scope: ws, home });
const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;

/** ONE reading of every role in one evaluate, so the page cannot move between the readings. */
const ROLES: [string, string, "prose" | "mono"][] = [
  ["page body", "body", "prose"],
  ["reply paragraph", ".item.agent .para", "prose"],
  ["bold", ".item.agent .para strong", "prose"],
  ["italic", ".item.agent .para em", "prose"],
  ["link", ".item.agent .para a", "prose"],
  ["heading 1", ".item.agent h1.md", "prose"],
  ["heading 2", ".item.agent h2.md", "prose"],
  ["heading 3", ".item.agent h3.md", "prose"],
  ["unordered item", ".item.agent ul.md li", "prose"],
  ["ordered item", ".item.agent ol.md li", "prose"],
  ["quote", ".item.agent blockquote", "prose"],
  ["table header", ".item.agent table.md th", "prose"],
  ["table cell", ".item.agent table.md td", "prose"],
  ["inline code in prose", ".item.agent .para code.inline", "mono"],
  ["inline code in a table cell", ".item.agent table.md td code.inline", "mono"],
  ["inline code in a heading", ".item.agent h2.md code.inline", "mono"],
  ["fence", ".item.agent pre.code", "mono"],
  ["fence code", ".item.agent pre.code code", "mono"],
  ["fence language tag", ".item.agent pre.code .lang", "mono"],
  ["tool lane line", ".item.machine .para", "mono"],
  ["tool meta line", ".item.machine .meta", "mono"],
  ["notice sentence", ".item.notice .para", "prose"],
  ["notice stamp", ".item.notice .noticewhen", "mono"],
  ["the person's message", ".item.you .para", "prose"],
  ["status row", "#statusrow", "mono"],
  ["status row's agent count", "#agents", "mono"],
  ["status card", "#statuscard", "mono"],
  ["agent card", "#agentcard", "mono"],
];

const READ = `JSON.stringify(${JSON.stringify(ROLES)}.map(([role, sel, want]) => {
  const el = document.querySelector(sel);
  if (!el) return { role, sel, want, missing: true };
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return {
    role, sel, want,
    family: cs.fontFamily, size: cs.fontSize, weight: cs.fontWeight, color: cs.color,
    shown: r.width > 0 && r.height > 0,
    text: (el.textContent || "").trim().slice(0, 40),
  };
}))`;

type Row = {
  role: string;
  sel: string;
  want: "prose" | "mono";
  missing?: boolean;
  family?: string;
  size?: string;
  weight?: string;
  color?: string;
  shown?: boolean;
  text?: string;
};

const PROSE = "ui-sans-serif";
const MONO = "ui-monospace";
const shots: Record<string, string> = {};
const extra: Record<string, unknown> = {
  session: sessionId,
  readings: {} as Record<string, unknown>,
};

const COMBO: { name: string; width: number; height: number; scheme: "light" | "dark" }[] = [
  { name: "390x844-light", width: 390, height: 844, scheme: "light" },
  { name: "390x844-dark", width: 390, height: 844, scheme: "dark" },
  { name: "1280x900-light", width: 1280, height: 900, scheme: "light" },
  { name: "1280x900-dark", width: 1280, height: 900, scheme: "dark" },
];

console.log("\n=== the page");
const chrome: Chrome = await launchChrome({ width: 1280, height: 900 });
// THE COOKIE IS THE SCOPE'S: `cookieName` carries a hash of it, and this server's scope is the workdir.
const [cookieName, cookieValue] = (await sessionCookie(ws)).split("=");
await setCookie(chrome, {
  name: cookieName,
  value: cookieValue,
  domain: "127.0.0.1",
  path: "/",
  secure: false,
});
try {
  for (const c of COMBO) {
    await chrome.cdp.send("Page.enable", {});
    await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
      width: c.width,
      height: c.height,
      deviceScaleFactor: c.width < 800 ? 2 : 1,
      mobile: c.width < 800,
    });
    await chrome.cdp.send("Emulation.setEmulatedMedia", {
      media: "",
      features: [{ name: "prefers-color-scheme", value: c.scheme }],
    });
    if (!shots["first"]) {
      await navigate(chrome, base + "/session/" + sessionId, { timeoutMs: 30_000 });
      await until(chrome, `!!document.querySelector(".item.agent table.md")`, {
        what: "the reply's table on the page",
        timeoutMs: 25_000,
      });
      await until(chrome, `!!document.querySelector(".item.notice .noticewhen")`, {
        what: "the harness notice's stamp",
        timeoutMs: 15_000,
      });
      await until(chrome, `!!document.querySelector(".item.machine .meta")`, {
        what: "the tool result's meta line",
        timeoutMs: 15_000,
      });
    }
    await evaluate(
      chrome,
      `(() => { const l = document.getElementById("log"); if (l) l.scrollTop = 0; return 1; })()`,
    );
    await new Promise((r) => setTimeout(r, 350));
    const rows = JSON.parse(await evaluate<string>(chrome, READ)) as Row[];
    (extra.readings as Record<string, unknown>)[c.name] = rows;
    // THE TWO CARDS ARE TOOLTIPS - display:none until opened - so `shown` is skipped for them; their
    // computed family is still the sheet's.
    const hiddenByDesign = new Set(["status card", "agent card"]);
    const missing = rows.filter((r) => r.missing || (!r.shown && !hiddenByDesign.has(r.role)))
      .map((r) => r.role + " (" + r.sel + ")");
    holds(
      c.name + ": every role of the transcript is on the page (" + rows.length + " of them)",
      missing.length === 0,
      missing,
      [],
    );
    const wrong = rows.filter((r) =>
      r.missing || !String(r.family ?? "").startsWith(r.want === "prose" ? PROSE : MONO)
    ).map((r) => r.role + " -> " + r.family);
    holds(
      c.name +
        ": every role wears the face its role says - prose by inheritance, monospace for a literal",
      wrong.length === 0,
      wrong,
      "ui-sans-serif for every word, ui-monospace for code, the tool lane, the meta line, the stamp and the status row",
    );
    const p = OUT + "transcript-" + c.name + ".png";
    const bytes = await screenshot(chrome, p);
    shots[c.name] = p + " (" + bytes + " bytes)";
    console.log("  shot  " + c.name + "  " + bytes + " bytes");
  }

  // ── 3. THE CLAIMS A LOOK AT THE PAGE ADDS, judged on the last reading (identical across the four) ────────
  const rows = JSON.parse(await evaluate<string>(chrome, READ)) as Row[];
  const of = (role: string) => rows.find((r) => r.role === role)!;
  const ink = (role: string) => String(of(role).color ?? "");

  // THE FACE IS THE INHERITED DEFAULT, NOT A RULE PER ELEMENT: the page body is prose and so is everything on
  // it that reads as words.
  holds(
    "the page body is the prose face, so a reply, the person's message and the drawer inherit it",
    String(of("page body").family).startsWith(PROSE),
    of("page body").family,
    "ui-sans-serif, ...",
  );
  holds(
    "a heading, a table's header and its cells are prose - a column name is words, not an identifier",
    [of("heading 1"), of("heading 2"), of("heading 3"), of("table header"), of("table cell")]
      .every((r) => String(r.family).startsWith(PROSE)),
    ["heading 1", "heading 2", "heading 3", "table header", "table cell"].map((n) =>
      n + " " + of(n).family
    ),
    "prose",
  );
  holds(
    "code is still code: a span inside a sentence or a heading, a fence, and the language tag the fence prints",
    [
      of("inline code in prose"),
      of("inline code in a table cell"),
      of("inline code in a heading"),
      of("fence"),
      of("fence code"),
      of("fence language tag"),
    ]
      .every((r) => String(r.family).startsWith(MONO)),
    [
      "inline code in prose",
      "inline code in a table cell",
      "inline code in a heading",
      "fence",
      "fence code",
      "fence language tag",
    ]
      .map((n) => n + " " + of(n).family),
    "ui-monospace, ...",
  );
  holds(
    "the tool lane and its meta line are monospace - they are what a machine wrote, shown as it is",
    [of("tool lane line"), of("tool meta line")].every((r) => String(r.family).startsWith(MONO)),
    [of("tool lane line"), of("tool meta line")].map((r) => r.role + " " + r.family),
    "ui-monospace, ...",
  );
  holds(
    "the status row above the composer, the count in it and the two cards it opens are monospace",
    [of("status row"), of("status row's agent count"), of("status card"), of("agent card")].every(
      (r) => String(r.family).startsWith(MONO),
    ),
    [
      of("status row"),
      of("status row's agent count"),
      of("status card"),
      of("agent card"),
    ].map((r) => r.role + " " + r.family),
    "ui-monospace, ...",
  );
  holds(
    "the notice is a sentence in prose, and its STAMP is a time in monospace",
    String(of("notice sentence").family).startsWith(PROSE) &&
      String(of("notice stamp").family).startsWith(MONO),
    { sentence: of("notice sentence").family, stamp: of("notice stamp").family },
    "prose sentence, monospace stamp",
  );
  holds(
    "the tool result's meta line reads as loom writes it: `ms · procs_free N · returned`",
    /\d+ms · procs_free \d+ · returned/.test(String(of("tool meta line").text ?? "")),
    of("tool meta line").text,
    "an exec's metadata summary",
  );

  // THE PERSON'S OWN MESSAGE: prose now, and it KEEPS its lane - the marker is CSS, so the colour is the test.
  holds(
    "the person's message is prose and keeps its own ink (not the page's, and the same colour as a link)",
    String(of("the person's message").family).startsWith(PROSE) &&
      ink("the person's message") !== ink("page body") &&
      ink("the person's message") === ink("link"),
    {
      family: of("the person's message").family,
      ink: ink("the person's message"),
      body: ink("page body"),
      link: ink("link"),
    },
    "prose, in the you-lane's own colour",
  );

  // SIZES AND WEIGHTS: the face moved and nothing else did. A prose paragraph is still the body's 16px, an
  // inline code span is still 0.9em of it, the tool lane still 12, the fence still the body's size.
  const sizeOf = (role: string) => parseFloat(String(of(role).size ?? "0"));
  holds(
    "the sizes did not move with the face: reply 16px, a table's header 16px, the tool lane 12px",
    sizeOf("reply paragraph") === 16 && sizeOf("table header") === 16 &&
      sizeOf("table cell") === 16 &&
      sizeOf("tool lane line") === 12 && sizeOf("tool meta line") === 12 &&
      sizeOf("notice stamp") === 12 &&
      sizeOf("status row") === 12,
    {
      reply: of("reply paragraph").size,
      header: of("table header").size,
      tool: of("tool lane line").size,
      meta: of("tool meta line").size,
      stamp: of("notice stamp").size,
      status: of("status row").size,
    },
    "16 / 16 / 12 / 12 / 12 / 12",
  );
  holds(
    "and an inline code span is still 0.9em of the prose it sits in (14.4px beside 16px), and a fence is the body's 16",
    sizeOf("inline code in prose") === 14.4 && sizeOf("fence") === 16 &&
      sizeOf("inline code in prose") < sizeOf("reply paragraph"),
    {
      span: of("inline code in prose").size,
      fence: of("fence").size,
      paragraph: of("reply paragraph").size,
    },
    "14.4px span in 16px prose",
  );
  holds(
    "bold and a table's header still weigh 600, and the prose around them 400",
    of("bold").weight === "600" && of("table header").weight === "600" &&
      of("reply paragraph").weight === "400" && of("heading 2").weight === "600",
    {
      bold: of("bold").weight,
      th: of("table header").weight,
      para: of("reply paragraph").weight,
      h2: of("heading 2").weight,
    },
    "600 / 600 / 400 / 600",
  );

  // THE NOTE THE RIG RETIRES: the claim this rig's sibling (role_gate) carried until the design turned the page
  // around - that the settings page's prose and its block labels wore TWO faces. Recorded here once, with what
  // the page measures now, because the transcript is where the change was made and the settings page follows it.
  retired(
    "the transcript's prose was the only prose on a monospace page",
    "typography-design",
    "the page itself is the prose face now (body spends --type-face-prose); the monospace face is the exception, spent on a literal a machine wrote",
    "every prose role above resolves to ui-sans-serif",
  );
} finally {
  await Deno.writeTextFile(
    OUT + "report.json",
    JSON.stringify(
      {
        when: new Date().toISOString(),
        viewports: COMBO.map((c) => c.name),
        session: sessionId,
        claims,
        shots,
        ...extra,
        failed: claims.filter((c) => !c.ok).length,
        retired: retiredClaims,
      },
      null,
      2,
    ),
  );
  await chrome.stop();
  await chrome.removeProfile();
  await server.shutdown();
  await reg.closeAll();
  await Deno.remove(scratch, { recursive: true }).catch(() => {});
  console.log("\n=== report written to " + OUT + "report.json");
}

const failed = claims.filter((c) => !c.ok);
console.log("=== " + (claims.length - failed.length) + " of " + claims.length + " claims held");
if (failed.length) {
  for (const f of failed) console.log("  FAILED: " + f.claim);
  console.error(failed.length + " claim(s) did not hold - the pictures are in " + OUT);
  Deno.exit(1);
}
