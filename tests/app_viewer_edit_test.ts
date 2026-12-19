/**
 * THE FILE VIEWER'S EDIT HALF (`loom/library/file-viewer/`): its file rules as functions, its server as a
 * process — spawned the way loom mounts it, against a fake bridge-and-route on loopback (the shape
 * `tests/app_mcp_test.ts` uses), with a Deno WebSocket as the page — and its PAGE's modes against a fake
 * DOM. (`tests/app_viewer_test.ts` is the other half: the viewer mounted on a real loombot.)
 *
 * The text editor was its own library entry until 2026-09-25, when Xiaohu merged it into the viewer: "user
 * clicks Edit to go to edit mode, clicks Save to go back to viewer mode, and the agent is notified
 * automatically." This file began as the editor's own test file.
 *
 * What is pinned, one claim per test, each with the mutant that turned it red recorded in the commit:
 *
 *   files.ts    a text file reads as text + the hash of the BYTES; a path resolves to its realpath INSIDE
 *               the workspace; binary is refused, oversize and non-UTF-8 are shown NOT editable; a stale
 *               base is a Conflict and writes nothing; the write is temp + rename; the +/- count is a diff
 *   budget      the page, bundle included, fits MAX_APP_BYTES with room; a PDF's registration has no bundle
 *   server      show reveals and titles; a save writes; a conflict is refused until overwrite; a save goes
 *               only to a path shown EDITABLE (readonly refuses); binary/size reach the agent; unsaved work
 *               NEVER refuses the show or a Close (it is NAMED, never obeyed); Save notifies at once, a
 *               Cmd-S burst once; markdown carries html
 *   page        view is the default, Edit/Save/Cancel switch in place, Cmd-S stays, Cancel with changes
 *               asks, a conflict offers, the draft key is per-app, and a PDF never imports the bundle;
 *               text and markdown soft-wrap in the REAL code.js's editor state, code does not
 */
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { AUTH, authedFetch, opened } from "./authed.ts";
// THE EDGE'S OWN PATTERN, imported rather than copied: a relayed page may reach what the relay's worker
// CARRIES and nothing else, and a rig with its own copy of the regex would go on passing after the edge
// changed (card t20261028-010039-c7a2).
import { CARRIED_FRAME } from "../relay/peer/sw_source.ts";
import { fromFileUrl, join } from "@std/path";
import {
  Conflict,
  inlineImages,
  lineDelta,
  LIST_ENTRIES,
  listDir,
  moreNote,
  readForShow,
  refusalText,
  Refused,
  renderedNode,
  resolveInWorkspace,
  saveAtomic,
  sha256,
  toBase64,
  Undisplayable,
} from "../loom/library/file-viewer/files.ts";
import { markdownHtml } from "../loom/library/file-viewer/render.ts";
import { VIEWER_MAX_APP_BYTES as MAX_APP_BYTES } from "../loom/library/file-viewer/viewer_mcp.ts";
import { appPlayer } from "../loombot/app_channel.ts";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { sleep, until } from "./poll.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { ownCss } from "./page_css.ts";

const LIB = fromFileUrl(new URL("../loom/library/file-viewer/", import.meta.url));
const VIEWER_MCP = join(LIB, "viewer_mcp.ts");
const APP = "viewer";
const enc = new TextEncoder();

// deno-lint-ignore no-explicit-any
type Frame = Record<string, any>;

async function tmp(): Promise<string> {
  return await Deno.realPath(await scratchDir("loom-viewer-edit-test-"));
}

// ── files.ts ─────────────────────────────────────────────────────────────────────────────────────────

Deno.test("viewer files: a text file reads as text, and the hash is SHA-256 of the bytes on disk", async () => {
  const d = await tmp();
  try {
    await Deno.writeTextFile(d + "/a.ts", "const a = 1;\nconst b = 2;\n");
    const doc = await readForShow(d + "/a.ts");
    assertEquals(doc.text, "const a = 1;\nconst b = 2;\n");
    assertEquals([doc.lines, doc.noEdit], [2, ""]);
    assertEquals(doc.hash, await sha256(await Deno.readFile(d + "/a.ts")));
    assertEquals(doc.hash.length, 64);
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

Deno.test("viewer files: a path resolves to the REAL file, and only inside the workspace", async () => {
  const a = await tmp(), out = await tmp();
  try {
    await Deno.mkdir(a + "/sub");
    await Deno.writeTextFile(a + "/sub/in.txt", "x");
    await Deno.writeTextFile(out + "/there.txt", "x");
    await Deno.symlink(a + "/sub/in.txt", a + "/link.txt");
    await Deno.symlink(out + "/there.txt", a + "/escape.txt");
    assertEquals(await resolveInWorkspace("sub/in.txt", a), {
      abs: a + "/sub/in.txt",
      rel: "sub/in.txt",
    });
    assertEquals((await resolveInWorkspace("./sub/in.txt", a)).abs, a + "/sub/in.txt");
    // A symlink is served as its target: that realpath is the one path a save may then name.
    assertEquals((await resolveInWorkspace("link.txt", a)).abs, a + "/sub/in.txt");
    await assertRejects(
      () => resolveInWorkspace("escape.txt", a),
      Refused,
      "outside this viewer's workspace",
    );
    await assertRejects(() => resolveInWorkspace(out + "/there.txt", a), Refused, "outside");
    await assertRejects(() => resolveInWorkspace("nope.txt", a), Refused, "no such file");
    // A DIRECTORY RESOLVES NOW (card t20261026-023551-35ae): resolveInWorkspace answers WHERE, and the
    // caller decides file or folder by kind.
    assertEquals((await resolveInWorkspace("sub", a)).abs, a + "/sub");
    await assertRejects(() => resolveInWorkspace("", a), Refused, "show needs a path");
  } finally {
    for (const d of [a, out]) await Deno.remove(d, { recursive: true });
  }
});

/**
 * A REFUSAL IS WRITTEN TWICE, because it has two readers (t20261009-201706-c56d). The agent reads the
 * tool result and can run `ls`; the human reads the page's status line — a click on a broken markdown
 * LINK lands there — and "Check the path with `ls`" is not a sentence they can act on. The voice is picked
 * at the boundary that hands the sentence over (`refusalText`), never by matching on the text.
 */
Deno.test("viewer files: a refusal carries both voices, and the human's tells them nothing they cannot do", async () => {
  const a = await tmp(), out = await tmp();
  try {
    await Deno.writeTextFile(out + "/there.txt", "x");
    const e = await refusal(() => resolveInWorkspace("nope.txt", a));
    assertStringIncludes(e.message, "Check the path with `ls`");
    assertStringIncludes(e.human, "no such file");
    assert(!e.human.includes("ls"), e.human);
    assert(!e.human.includes("call show"), e.human);
    // The outside-the-workspace one names the agent's own way out of it: restart the app with --root.
    const away = await refusal(() => resolveInWorkspace(out + "/there.txt", a));
    assertStringIncludes(away.message, "--root");
    assert(!away.human.includes("--root"), away.human);
    assertStringIncludes(away.human, "only show files from the workspace");
    // ONE CHOICE, TWO READERS, and an error that is not a Refused has one voice.
    assertEquals(refusalText(e, "agent"), e.message);
    assertEquals(refusalText(e, "human"), e.human);
    assertEquals(refusalText(new Error("boom"), "human"), "boom");
  } finally {
    for (const d of [a, out]) await Deno.remove(d, { recursive: true });
  }
});

/**
 * A PICTURE IN A DOCUMENT IS READ THROUGH THE SAME GATE A LINK IS (t20261009-201706-c56d). A relative
 * `src` sent to the browser is a request to LOOMBOT for a file in the workspace, which loombot has never heard
 * of — its answer was a 404 in the middle of the page — and the page has no route to ask through. So the
 * html the page is handed is where the bytes go, as a data: URL, and what cannot be read as a picture is
 * SAID in the tag rather than left as another broken image.
 */
Deno.test("viewer files: a document's pictures are inlined through the workspace gate, and what cannot be is said", async () => {
  const a = await tmp(), out = await tmp();
  try {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    await Deno.writeFile(a + "/pic.png", png);
    await Deno.mkdir(a + "/sub");
    await Deno.writeFile(a + "/big.png", new Uint8Array(1024));
    await Deno.writeFile(out + "/away.png", png);
    // A SYMLINK OUT OF THE WORKSPACE is the same answer as `..`, which is the whole point of the gate.
    await Deno.symlink(out + "/away.png", a + "/escape.png");
    await Deno.writeTextFile(a + "/note.txt", "x");
    const html = [
      '<img alt="here" data-src="pic.png" />',
      '<img alt="up" data-src="sub/../pic.png" />',
      '<img alt="out" data-src="escape.png" />',
      '<img alt="text" data-src="note.txt" />',
      '<img alt="gone" data-src="missing.png" />',
      '<img alt="big" data-src="big.png" />',
      '<img alt="abs" src="https://e.com/p.png" />',
    ].join("\n");
    // A BUDGET SMALLER THAN ONE PICTURE, so the cap is a claim this test can make: 7 bytes in, 1024 refused.
    const got = await inlineImages(html, a, a, 100);
    const [here, up, away, text, gone, big, abs] = got.split("\n");
    const data = "data:image/png;base64," + toBase64(png);
    assertStringIncludes(here, 'src="' + data + '"');
    assertStringIncludes(up, 'src="' + data + '"', "a path through `..` is the same file");
    assertStringIncludes(away, "outside this viewer's workspace");
    assertStringIncludes(text, "carries png, jpg, gif, webp and svg");
    assertStringIncludes(gone, "no such file");
    assertStringIncludes(big, "is all that is left");
    assertEquals(
      abs,
      '<img alt="abs" src="https://e.com/p.png" />',
      "an absolute url is not a read",
    );
    for (
      const [what, line] of [["out", away], ["text", text], ["gone", gone], ["big", big]] as const
    ) {
      assert(!/\ssrc="/.test(" " + line), what + " was given a src it cannot back: " + line);
      assertStringIncludes(line, 'title="not shown: ', what);
    }
  } finally {
    for (const d of [a, out]) await Deno.remove(d, { recursive: true });
  }
});

/** The refusal a call makes — its two voices — with a thrown failure of this test's own otherwise. */
async function refusal(fn: () => Promise<unknown>): Promise<Refused> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof Refused) return e;
    throw e;
  }
  throw new Error("no refusal was made");
}

Deno.test("viewer files: binary and oversize are not renderable; non-UTF-8 is not editable", async () => {
  const d = await tmp();
  try {
    // **`Undisplayable` IS NOT A `Refused`** (card t20261028-002834-882a): both of these are answered with
    // the download frame by `show`, so what a refusal used to carry — a sentence for the agent and one for
    // the person — is now one reason clause and a size, which is what that frame states.
    await Deno.writeFile(d + "/bin", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    const bin = await assertRejects(() => readForShow(d + "/bin"), Undisplayable);
    assertStringIncludes(bin.reason, "not text: a NUL byte in the first 8.0 KiB");
    assertEquals(bin.bytes, 7);
    // PAST THE CAP IT IS NOT READ AT ALL, let alone truncated: the size, and the sentence the frame shows.
    await Deno.writeTextFile(d + "/big.txt", "123456789\n".repeat(11));
    const big = await assertRejects(() => readForShow(d + "/big.txt", 100), Undisplayable);
    assertStringIncludes(big.reason, "too big to render: 110 B");
    assertEquals(big.bytes, 110);
    await Deno.writeTextFile(d + "/exact.txt", "y".repeat(100));
    assertEquals((await readForShow(d + "/exact.txt", 100)).noEdit, ""); // the cap is inclusive
    // NOT UTF-8 IS STILL SHOWN — there IS text to read — and it is the one kind that stays uneditable
    // without being a download: saving it back would rewrite every byte that did not decode.
    await Deno.writeFile(d + "/latin1.txt", new Uint8Array([0x63, 0x61, 0x66, 0xe9]));
    const latin = await readForShow(d + "/latin1.txt");
    assertStringIncludes(latin.noEdit, "not valid UTF-8");
    assertEquals(latin.hash, "");
    await Deno.writeTextFile(d + "/f.txt", "ok\n");
    const base = (await readForShow(d + "/f.txt")).hash;
    await assertRejects(
      () => saveAtomic(d + "/f.txt", "z".repeat(50), base, { max: 10 }),
      Refused,
      "cap",
    );
    assertEquals(await Deno.readTextFile(d + "/f.txt"), "ok\n");
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

Deno.test("viewer files: a stale base is a CONFLICT and writes nothing; force overwrites", async () => {
  const d = await tmp();
  try {
    const f = d + "/c.md";
    await Deno.writeTextFile(f, "one\n");
    const served = (await readForShow(f)).hash;
    await Deno.writeTextFile(f, "changed underneath\n");
    const e = await assertRejects(() => saveAtomic(f, "mine\n", served), Conflict);
    assertStringIncludes(e.message, "changed on disk since you opened it");
    assertEquals(e.diskHash, await sha256(enc.encode("changed underneath\n")));
    assertEquals(await Deno.readTextFile(f), "changed underneath\n");
    const s = await saveAtomic(f, "mine\n", served, { force: true });
    assertEquals(await Deno.readTextFile(f), "mine\n");
    assertEquals(s.before, "changed underneath\n");
    assertEquals(s.hash, await sha256(enc.encode("mine\n")));
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

Deno.test("viewer files: the write is ATOMIC — temp + rename: a new inode, no temp left, mode kept", async () => {
  const d = await tmp();
  try {
    const f = d + "/run.sh";
    await Deno.writeTextFile(f, "echo a\n");
    await Deno.chmod(f, 0o755);
    const before = await Deno.stat(f);
    const base = (await readForShow(f)).hash;
    await saveAtomic(f, "echo b\n", base);
    const after = await Deno.stat(f);
    assertEquals(await Deno.readTextFile(f), "echo b\n");
    // An in-place write keeps the inode; a rename of a new file cannot.
    assert(after.ino !== before.ino, "same inode: the file was written in place, not renamed over");
    assertEquals((after.mode ?? 0) & 0o777, 0o755);
    const left = [];
    for await (const e of Deno.readDir(d)) left.push(e.name);
    assertEquals(left, ["run.sh"]);
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

Deno.test("viewer files: +/- lines is the shortest edit, as git counts it", () => {
  assertEquals(lineDelta("a\nb\nc\n", "a\nB\nc\nd\n"), { added: 2, removed: 1 });
  assertEquals(lineDelta("a\nb\n", "a\nb\n"), { added: 0, removed: 0 });
  assertEquals(lineDelta("", "x\ny\n"), { added: 2, removed: 0 });
  assertEquals(lineDelta("a\nb\nc\nd\n", "a\nd\n"), { added: 0, removed: 2 });
  // Moving one line is one out and one in, not a rewrite of everything between.
  assertEquals(lineDelta("1\n2\n3\n4\n5\n", "2\n3\n4\n5\n1\n"), { added: 1, removed: 1 });
});

// ── the budget ───────────────────────────────────────────────────────────────────────────────────────

// ── the tree ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * THE TREE'S REFUSALS ARE FUNCTION CALLS, which is the reason it is a function in `files.ts` at all (that
 * file's header): a path outside `ROOT`, a file where a folder was asked for, a folder past either bound,
 * and — the one that matters — a path THE APP NEVER RENDERED.
 */
Deno.test("viewer files: a listing reads ONE folder, skips dotfiles and node_modules, stays in ROOT, and sorts folders first", async () => {
  const root = await tmp(), beyond = await tmp();
  try {
    await Deno.mkdir(root + "/src/deep", { recursive: true });
    await Deno.mkdir(root + "/node_modules/pkg", { recursive: true });
    await Deno.mkdir(root + "/.git");
    await Deno.writeTextFile(root + "/src/a.ts", "a");
    await Deno.writeTextFile(root + "/src/deep/b.ts", "b");
    await Deno.writeTextFile(root + "/z.txt", "z");
    await Deno.writeTextFile(root + "/.env", "e");
    await Deno.writeTextFile(root + "/node_modules/pkg/i.js", "i");
    const { entries } = await listDir(root, root);
    assertEquals(
      entries.map((n) => n.name),
      ["src", "z.txt"],
      "folders first, then names — and a dotfile or node_modules is not an entry at all",
    );
    assertEquals(entries.map((n) => n.dir), [true, false]);
    assertEquals(
      entries[0].path,
      root + "/src",
      "an entry carries the REALPATH the page sends back",
    );
    // ONE FOLDER, ONE READ: `deep` is not in the answer to the root. It is what the NEXT click reads.
    const kids = await listDir(entries[0].path, root);
    assertEquals(kids.entries.map((n) => n.name), ["deep", "a.ts"], "one folder, per listing");
    // AN ENTRY CARRIES ITS FACTS: a file's size and mtime; a folder's size is not a thing.
    const file = kids.entries.find((n) => n.name === "a.ts")!;
    assertEquals(file.bytes, 1, "the file's own size");
    assert(file.mtime > 0, "and its mtime, in epoch ms");
    assertEquals(kids.entries.find((n) => n.name === "deep")!.bytes, 0, "a folder carries no size");
    // A FILE where a folder was asked for, and a path outside ROOT: sentences, in both voices.
    const notDir = await assertRejects(() => listDir(root + "/z.txt", root), Refused);
    assertStringIncludes(notDir.message, root + "/z.txt is a file");
    assertStringIncludes(notDir.human, "that is a file, not a folder");
    const away = await assertRejects(() => listDir("/etc", root), Refused);
    assertStringIncludes(away.message, "outside this viewer's workspace");
    assertStringIncludes(away.human, "outside this viewer's workspace");
    // A SYMLINK OUT OF THE WORKSPACE IS NOT A DOOR: it resolves outside, so it is not an entry at all.
    await Deno.writeTextFile(beyond + "/secret.txt", "s");
    await Deno.symlink(beyond, root + "/link");
    await Deno.symlink(root + "/src", root + "/inside");
    const linked = await listDir(root, root);
    assert(
      !linked.entries.some((n) => n.name === "link"),
      "a link out of the workspace is not an entry",
    );
    const ins = linked.entries.find((n) => n.name === "inside")!;
    assertEquals(
      [ins.dir, ins.path],
      [true, root + "/src"],
      "a link inside it is a folder, by REALPATH",
    );
  } finally {
    for (const d of [root, beyond]) await Deno.remove(d, { recursive: true }).catch(() => {});
  }
});

Deno.test("viewer files: a huge folder DEGRADES — the first entries plus the count, the cap stated, never a refusal", async () => {
  const root = await tmp();
  try {
    await Deno.mkdir(root + "/big", { recursive: true });
    for (let i = 0; i <= LIST_ENTRIES; i++) {
      await Deno.writeTextFile(root + "/big/f" + String(i).padStart(4, "0") + ".txt", "");
    }
    // THE CAP CUTS THE SORTED LIST and says what it left out, in a sentence the page draws verbatim: the
    // first page of a huge directory is a page, not an error.
    const big = await listDir(root + "/big", root);
    assertEquals(big.entries.length, LIST_ENTRIES, "the first page");
    assertEquals(big.more, 1, "and the count of what was left out");
    assertStringIncludes(
      moreNote(big.more),
      String(LIST_ENTRIES),
      "the cap is stated, not implied",
    );
    // A SMALL FOLDER IS WHOLE: nothing is said about a cap it did not touch.
    const small = await listDir(root, root);
    assertEquals([small.entries.length, small.more], [1, 0]);
  } finally {
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

/**
 * THE SECURITY ONE. A page may name only a path the app ITSELF rendered, and "it exists" is not the
 * question: the answer is a LOOKUP in the app's own map, so nothing that comes off the socket is ever
 * resolved into a path — not `..`, not a symlink's target, not a real folder the app never drew. The
 * lookup's ANSWER is the kind (a listing or a file), which is the caller's routing and not a second rule.
 */
Deno.test("viewer files: a path the app never rendered is refused, and no page string becomes a path", async () => {
  const root = await tmp(), beyond = await tmp();
  try {
    await Deno.mkdir(root + "/src");
    await Deno.mkdir(root + "/other");
    await Deno.writeTextFile(beyond + "/secret.txt", "s");
    const rendered = new Map([[root + "/src", { dir: true }]]);
    assertEquals(
      renderedNode(root + "/src", rendered),
      true,
      "what the app rendered opens, and the lookup answers the KIND",
    );

    // EVERY ESCAPE IS A MISS: not rendered, so refused. The root bound holds TWICE — nothing outside the
    // workspace is ever rendered into the map, and nothing not in the map is ever opened.
    const paths = [
      root + "/other",
      root + "/src/../other",
      "../../etc",
      "/etc",
      beyond,
      root + "/src/b.ts",
      root,
      "",
    ];
    for (const path of paths) {
      const e = assertThrows(() => renderedNode(path, rendered), Refused);
      assertStringIncludes(e.message, "is not a path this viewer is showing you");
      assertStringIncludes(e.human, "not one the viewer showed you");
    }
    // AND THE SAME STRING OPENS once the app itself has rendered it: the string is the app's own word for
    // what it drew, and that is the whole of what makes it usable.
    assertEquals(
      renderedNode(root + "/other", new Map([[root + "/other", { dir: true }]])),
      true,
    );
    // **A FILE IS THE SAME LOOKUP, OF THE OTHER KIND**: a file the app drew may be SHOWN, a path it never
    // drew may not.
    const drawn = new Map([[root + "/src/a.ts", { dir: false }]]);
    assertEquals(renderedNode(root + "/src/a.ts", drawn), false);
    const neverDrawn = assertThrows(() => renderedNode(root + "/other", drawn), Refused);
    assertStringIncludes(neverDrawn.human, "not one the viewer showed you");
  } finally {
    for (const d of [root, beyond]) await Deno.remove(d, { recursive: true }).catch(() => {});
  }
});
Deno.test("viewer budget: the page, vendored bundle included, fits MAX_APP_BYTES with half to spare", async () => {
  let total = 0, bundle = 0;
  for await (const e of Deno.readDir(LIB + "assets")) {
    if (e.isFile && !e.name.startsWith(".") && !e.name.endsWith(".ts")) {
      const n = (await Deno.stat(LIB + "assets/" + e.name)).size;
      total += n;
      if (e.name === "codemirror.js") bundle = n;
    }
  }
  assert(
    total < MAX_APP_BYTES / 2,
    "the page is " + total + " bytes against a cap of " + MAX_APP_BYTES,
  );
  // Without the bundle — the page a PDF or an image is registered in — it is small, which is the PDF's room.
  // THE TRIPWIRE IS ABOUT THE BUNDLE, NOT ABOUT PROSE: what must never happen is the bundle or a vendored
  // blob ending up in the page a PDF is registered in. The PDF's room is not this number — it is computed
  // from the page's real size at runtime (`LITE_BYTES`, viewer_mcp.ts) — and 64 KiB left no room for a
  // comment at all: measured 2026-10-09, when app.js gained the markdown-link handler, the margin was 100
  // bytes.
  // 128 KiB, raised from 100 on 2026-10-24 by the pass that took the socket out (card
  // t20261024-022904-fb60). MEASURED, before and after, without the bundle: 98,000 bytes (95.7 KiB: app.js
  // 44,035 + index.html 27,903 + code.js 13,353 + the licence 12,709) against 109,901 (107.3 KiB, app.js
  // 55,936) — the 11,901 bytes are the app's whole transport, which is `ask`/`send`, the channel state and
  // its ladder, and the comments that say why a change is a re-read and why the page does not read while
  // somebody is typing. It is prose-heavy on purpose: this file is what an agent copies.
  //
  // 144 KiB, raised from 128 on 2026-10-25 by the kept read (card t20261025-061113-3784). MEASURED,
  // without the bundle: 135,994 bytes (132.8 KiB: app.js 82,004 + index.html 27,928 + code.js 13,353 +
  // the licence 12,709) against 109,901 at the old line — the 17.3 KiB are the last read's own section:
  // the rule, the one-key-per-session key, the measured size policy and its stale degradation, and the
  // comments that say why a failed read never empties the screen. The same prose-heavy-on-purpose file.
  //
  // 160 KiB, raised from 144 on 2026-10-28 by the Back/Download card (t20261028-002834-882a). MEASURED,
  // without the bundle, against the tree it was branched from: 146,181 bytes (142.8 KiB: app.js 91,358 +
  // index.html 28,761 + code.js 13,353 + the licence 12,709) against 153,019 (149.4 KiB: app.js 96,978 +
  // index.html 29,979 + the rest) — the 6,838 bytes are the path stack and the prose that says why Back is
  // one, the two menu rows, the download view, and the crumb's one rule. Note the HEAD it was measured
  // against was 0.2 KiB UNDER the 144 line, so this cap was already spent.
  //
  // WHAT IT GUARDS IS UNCHANGED and is nowhere near: the bundle is 752,393 bytes, some 590 KiB above this
  // line, and a VENDORED BLOB inside the page a PDF is registered in is what it would catch. The raises are
  // recorded because the number has now moved five times (64 KiB from 2026-10-09, 88 -> 100 on 2026-10-21,
  // 100 -> 128 here, 128 -> 144 on 2026-10-25, 144 -> 160 on 2026-10-28) and a cap nobody can move would
  // only teach the next pass to delete its own comments.
  // 168 KiB, raised from 160 on 2026-11-02 by the markdown-link kinds (a url opens in a tab now, and the
  // page asks its parent for one). MEASURED, without the bundle: 165,569 bytes (161.7 KiB: app.js 108,764 +
  // index.html 30,743 + code.js 13,353 + the licence 12,709) against 163,704 at the old line — the 1,865
  // bytes are the two branches of the click handler and the prose that says why a URL is the panel's act.
  // The line was 136 bytes under 160 KiB before this card, which is the sixth raise in the list above.
  //
  // 176 KiB, raised from 168 on 2026-11-05 by the menu-and-Back card (t20261105-225359-8b14). MEASURED,
  // without the bundle: 172,233 bytes (168.2 KiB: app.js 115,428 + index.html 30,743 + code.js 13,353 + the
  // licence 12,709) against 165,569 at the old line — the 6,664 bytes are the browser's history as this
  // page's record (pushState per view, one popstate handler, the fallback for a realm that refuses a push),
  // the menu's room cap, the tap-row guard that is now about the ROW rather than a clock, and the prose that
  // says why each of those is the answer. 201 bytes over 168 KiB, which is the seventh raise in the list.
  //
  // 2026-11-09, THE PAGE IS BUILT: `src/` is the source and `assets/` is `deno task build` (esbuild,
  // minified), and the split is the OWNER's ("app下面加上src和assets两个文件夹"). MEASURED, without the
  // bundle: 74,197 bytes (72.5 KiB: app.js 22,063 + code.js 6,543 + index.html 32,882 + the licence 12,709)
  // against 177,574 (173.4 KiB) - so 103,377 bytes came off and they are PDF. The 176 KiB line STAYS where it
  // is and is a tripwire rather than a budget: a vendored blob in this page is still what it catches, and it
  // is now 102 KiB above the page instead of 6 KiB. `total` is the whole 826,590-byte page (was 929,967).
  assert(bundle > 500_000 && total - bundle < 176 * 1024, "page " + total + ", bundle " + bundle);

  // WHAT IS SERVED IS `assets/`; WHAT A PERSON WROTE IS `src/`, AND THESE ARE THE SECOND KIND (2026-11-09).
  // The colours, the one dynamic import, the bundle's specifier and the absence of a static import are all
  // assertions about SOURCE TEXT - and the build renames what it touches (`draftKey` -> `t`,
  // `} from "./codemirror.js";` -> `}from"./codemirror.js";`), so reading the built file here would have made
  // every one of them a test of esbuild's output format instead of a test of this page. The two files the
  // BUILD does not produce are read from `assets/` as served, licence and header and all.
  const bundleText = await Deno.readTextFile(LIB + "assets/codemirror.js");
  assertStringIncludes(bundleText.slice(0, 300), "sh loom/library/file-viewer/vendor/build.sh");
  const lic = await Deno.readTextFile(LIB + "assets/codemirror.LICENSE.txt");
  assertStringIncludes(lic, "MIT License");
  const page = await Deno.readTextFile(LIB + "src/index.html");
  const app = await Deno.readTextFile(LIB + "src/app.js");
  const code = await Deno.readTextFile(LIB + "src/code.js");
  assertStringIncludes(page, '<link rel="stylesheet" href="/assets/theme.css" />');
  for (const [name, s] of [["index.html", page], ["app.js", app], ["code.js", code]]) {
    assertEquals(
      s.match(/#[0-9a-fA-F]{3,8}\b(?![-\w])/g)?.filter((h) => !/^#(editor|edit)/.test(h)) ?? [],
      [],
      name + " has a colour of its own",
    );
  }
  // THE BUNDLE IS ONLY EVER IMPORTED BY code.js, and code.js only by app.js's loadCode: a static import of
  // either in app.js or index.html would load 735 KB for a PDF.
  assert(!/<script[^>]+(codemirror|code)\.js/.test(page), "index.html loads CodeMirror itself");
  assert(!/^import\b/m.test(app), "app.js has a static import");
  assertEquals(
    app.match(/import\(/g)?.length,
    1,
    "app.js must import code.js in exactly one place",
  );
  assertStringIncludes(app, 'return import("./code.js");');
  assertStringIncludes(code, '} from "./codemirror.js";');
});

// ── the server ───────────────────────────────────────────────────────────────────────────────────────

interface Reg {
  files: string[];
  reveal: boolean;
  title: string | null;
}
interface Page {
  got: Frame[];
  send(event: string, data?: Frame): void;
  /** The first frame from index `from` on that matches. */
  next(action: string, pred?: (d: Frame) => boolean, from?: number): Promise<Frame>;
  close(): Promise<void>;
}
interface Rig {
  ws: string;
  outside: string;
  regs: Reg[];
  frames(): Frame[];
  notes(): Frame[];
  call(args: Frame): Promise<{ text: string; isError: boolean }>;
  page(): Promise<Page>;
  /** Every `POST /app/unregister`, by name. */
  unregistered: string[];
  /** The exit code — for the viewer closing ITSELF, with nobody ending its stdin. */
  exited: Promise<number>;
  /** Every `notifications/app/closed` the agent would have woken for. */
  closed(): Frame[];
}

function fakeRoute(token: string, regDelayMs = 0) {
  const browsers = new Set<WebSocket>(), players = new Set<WebSocket>();
  const r = {
    port: 0,
    regs: [] as Reg[],
    unregistered: [] as string[],
    players,
    stop: async () => {},
  };
  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: (a) => (r.port = a.port) },
    async (req) => {
      const u = new URL(req.url);
      if (u.pathname === "/app/register" && req.method === "POST") {
        const body = await req.json();
        r.regs.push({
          files: Object.keys(body.files ?? {}).sort(),
          reveal: body.reveal === true,
          title: body.title ?? null,
        });
        // THE ROUND-TRIP, HELD OPEN (t20261019-000143-f36c): the registration is RECORDED above and its
        // ANSWER is held back for `regDelayMs` — that is the window the card names, the bridge holding the
        // label while the app still believes it has not been told — and the test below FORCES it rather
        // than waiting for a loaded machine to lose the race.
        if (regDelayMs) await sleep(regDelayMs);
        return Response.json({
          ok: true,
          id: body.name,
          version: r.regs.length,
          url: "http://127.0.0.1:" + r.port + "/session/w1/app/" + APP + "/",
          socket: "ws://127.0.0.1:" + r.port + "/session/w1/app/" + APP + "/ws",
          player: token,
        });
      }
      if (u.pathname === "/app/unregister") {
        r.unregistered.push(String((await req.json().catch(() => ({}))).name));
        return Response.json({ ok: true });
      }
      const player = u.searchParams.get("player");
      if (player !== null && player !== token) return new Response("no", { status: 401 });
      const { socket, response } = Deno.upgradeWebSocket(req);
      const isPlayer = player !== null;
      socket.onopen = () => (isPlayer ? players : browsers).add(socket);
      socket.onmessage = (ev) => {
        for (const p of isPlayer ? browsers : players) {
          if (p.readyState === WebSocket.OPEN) p.send(String(ev.data));
        }
      };
      socket.onclose = () => {
        const wasBrowser = browsers.delete(socket);
        players.delete(socket);
        // THE LAST BROWSER LEFT: loombot closes the player cleanly, and the channel dials straight back in.
        if (wasBrowser && browsers.size === 0) {
          for (const p of players) {
            if (p.readyState === WebSocket.OPEN) p.close(1000, "no viewers left");
          }
        }
      };
      return response;
    },
  );
  r.stop = async () => {
    for (const s of [...browsers, ...players]) s.close();
    await server.shutdown();
  };
  return r;
}

async function withViewer(
  fn: (r: Rig) => Promise<void>,
  noticeMs = 300,
  /** Hold every `/app/register` ANSWER back this long, after the route has RECORDED it. 0 is off. */
  regDelayMs = 0,
): Promise<void> {
  const ws = await tmp(), outside = await tmp();
  const route = fakeRoute("player-token", regDelayMs);
  await until("the fake route to listen", () => route.port > 0);
  const proc = new Deno.Command("deno", {
    args: ["run", "-A", VIEWER_MCP, "--save-notice-ms", String(noticeMs)],
    cwd: ws,
    stdin: "piped",
    stdout: "piped",
    stderr: "null",
    env: {
      LOOM_BRIDGE_URL: "http://127.0.0.1:" + route.port,
      LOOM_BRIDGE_TOKEN: "bridge",
      // ITS OWN TMPDIR, AS THE RESTART TEST BELOW GIVES IT: the viewer logs to `$TMPDIR` (`logFile`) and writes
      // its last-shown pointer beside the log, so with no TMPDIR (the Linux runner) both landed in the workspace
      // this test lists. `env` is merged over the parent, so macOS was only ever passing by inheritance.
      TMPDIR: await tmp(),
    },
  }).spawn();
  const out: string[] = [];
  const reader = (async () => {
    const dec = new TextDecoder();
    let buf = "";
    for await (const c of proc.stdout) {
      buf += dec.decode(c, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) out.push(buf.slice(0, nl)), (buf = buf.slice(nl + 1));
    }
  })();
  const w = proc.stdin.getWriter();
  const frames = () => out.filter((l) => l.trim()).map((l) => JSON.parse(l) as Frame);
  let id = 1;
  const rpc = async (method: string, params?: Frame): Promise<Frame> => {
    const n = id++;
    await w.write(enc.encode(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"));
    await until(
      method + " to answer",
      () => frames().some((f) => f.id === n),
      () => out.join("\n"),
    );
    return frames().find((f) => f.id === n)!;
  };
  const sockets: WebSocket[] = [];
  const rig: Rig = {
    ws,
    outside,
    regs: route.regs,
    unregistered: route.unregistered,
    exited: proc.status.then((s) => s.code),
    closed: () => frames().filter((f) => f.method === "notifications/app/closed"),
    frames,
    notes: () => frames().filter((f) => f.method === "notifications/app/saved"),
    call: async (args) => {
      const f = await rpc("tools/call", { name: "show", arguments: args });
      return { text: f.result.content[0].text, isError: f.result.isError === true };
    },
    page: async () => {
      const s: WebSocket = new WebSocket(
        "ws://127.0.0.1:" + route.port + "/session/w1/app/" + APP + "/ws",
      );
      sockets.push(s);
      const p: Page = {
        close: () => Promise.resolve(),
        got: [],
        send: (event, data = {}) => s.send(JSON.stringify({ event, data })),
        next: async (action, pred = () => true, from = 0) => {
          const find = () =>
            p.got.findIndex((g, i) => i >= from && g.action === action && pred(g.data));
          await until(
            'the page to get "' + action + '"',
            () => find() >= 0,
            () => JSON.stringify(p.got),
          );
          return p.got[find()].data;
        },
      };
      s.onmessage = (ev) => p.got.push(JSON.parse(String(ev.data)));
      p.close = () =>
        new Promise<void>((res) => {
          s.addEventListener("close", () => res(), { once: true });
          s.close();
        });
      await opened(s);
      return p;
    },
  };
  try {
    await rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    });
    await until("the player socket", () => route.players.size === 1, () => out.join("\n"));
    await fn(rig);
  } finally {
    for (const s of sockets) s.close();
    await w.close().catch(() => {});
    const t = setTimeout(() => proc.kill("SIGKILL"), 8000);
    await proc.status;
    clearTimeout(t);
    await reader;
    await route.stop();
    for (const d of [ws, outside]) await Deno.remove(d, { recursive: true }).catch(() => {});
  }
}

// ── the server's tests ───────────────────────────────────────────────────────────────────────────────

Deno.test("viewer server: show REVEALS and titles the tab, and the page gets the text, its hash, and Edit", async () => {
  await withViewer(async (r) => {
    await Deno.writeTextFile(r.ws + "/main.tex", "\\section{Intro}\nHello.\n");
    const page = await r.page();
    const res = await r.call({ path: "main.tex", line: 2 });
    assert(!res.isError, res.text);
    // THE FILE, and nothing about the words around it: the kind, the size, the line and that the human
    // may edit it are the frame's own fields, asserted below. The result's sentences are the tool's voice
    // to the agent, and a copy edit to them must not red this.
    assertStringIncludes(res.text, "main.tex", "the result names what it put on screen");
    const d = await page.next("show");
    assertEquals(d.text, "\\section{Intro}\nHello.\n");
    assertEquals(d.hash, await sha256(await Deno.readFile(r.ws + "/main.tex")));
    assertEquals(
      [d.kind, d.path, d.display, d.line, d.by, d.editable, d.noEdit],
      ["code", r.ws + "/main.tex", "main.tex", 2, "agent", true, ""],
    );
    const last = r.regs.at(-1)!;
    assertEquals([last.reveal, last.title], [true, "main.tex"]);
    assert(r.regs[0].reveal === false, "the boot registration must not reveal");
    assert(
      last.files.includes("codemirror.js") && last.files.includes("code.js") &&
        last.files.includes("index.html"),
      last.files.join(),
    );
    assert(!last.files.some((f) => f.endsWith(".ts")), "a .ts file was registered");
  });
});

Deno.test("viewer server: a PDF is an asset in a registration WITHOUT the bundle, with no Edit and no save", async () => {
  await withViewer(async (r) => {
    await Deno.writeFile(r.ws + "/one.pdf", enc.encode("%PDF-1.4\n%%EOF\n"));
    await Deno.writeFile(r.ws + "/pic.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]));
    await Deno.writeTextFile(r.ws + "/a.ts", "let a;\n");
    const page = await r.page();
    const res = await r.call({ path: "one.pdf" });
    assert(!res.isError, res.text);
    // A PROPERTY, not the word: the result may not claim this file is editable in any spelling. That it
    // is not is the frame's own -- asserted below.
    assert(!/edit/i.test(res.text), res.text);
    const d = await page.next("show");
    assertEquals([d.kind, d.asset, d.editable, d.text], ["pdf", "doc.pdf", false, ""]);
    const pdfReg = r.regs.at(-1)!;
    assert(pdfReg.files.includes("doc.pdf"), pdfReg.files.join());
    assert(!pdfReg.files.includes("codemirror.js"), "a PDF registration carries the bundle");
    page.send("save", { id: "p1", path: d.path, text: "x", base: "" });
    const no = await page.next("save_refused", (g) => g.id === "p1");
    assertStringIncludes(no.reason, "never shown editable");
    // An image is the same shape; then a text file puts the bundle back and drops the asset.
    assert(!(await r.call({ path: "pic.png" })).isError);
    const im = await page.next("show", (g) => g.kind === "image");
    assertEquals([im.asset, im.mime, im.editable], ["img.png", "image/png", false]);
    assert(!r.regs.at(-1)!.files.includes("codemirror.js"));
    assert(!(await r.call({ path: "a.ts" })).isError);
    const back = r.regs.at(-1)!.files;
    assert(
      back.includes("codemirror.js") && !back.includes("img.png") && !back.includes("doc.pdf"),
      back.join(),
    );
    assertEquals(await Deno.readTextFile(r.ws + "/one.pdf"), "%PDF-1.4\n%%EOF\n");
  });
});

Deno.test("viewer server: a save WRITES the disk; a change underneath is REFUSED until overwrite", async () => {
  await withViewer(async (r) => {
    const f = r.ws + "/a.ts";
    await Deno.writeTextFile(f, "let x = 1;\n");
    const page = await r.page();
    await r.call({ path: "a.ts" });
    const d = await page.next("show");
    page.send("save", { id: "s1", path: d.path, text: "let x = 2;\n", base: d.hash });
    const ok = await page.next("saved", (g) => g.id === "s1");
    assertEquals(await Deno.readTextFile(f), "let x = 2;\n");
    assertEquals(ok.hash, await sha256(enc.encode("let x = 2;\n")));
    // Someone else writes the file. The page's next save still carries the hash it was given.
    await Deno.writeTextFile(f, "let x = 99; // the agent\n");
    page.send("save", { id: "s2", path: d.path, text: "let x = 3;\n", base: ok.hash });
    const no = await page.next("save_refused", (g) => g.id === "s2");
    assertEquals(no.conflict, true);
    assertStringIncludes(no.reason, "changed on disk since you opened it");
    assertEquals(await Deno.readTextFile(f), "let x = 99; // the agent\n");
    page.send("save", { id: "s3", path: d.path, text: "let x = 3;\n", base: ok.hash, force: true });
    await page.next("saved", (g) => g.id === "s3");
    assertEquals(await Deno.readTextFile(f), "let x = 3;\n");
    // A base this server never handed out is not a base at all.
    page.send("save", { id: "s4", path: d.path, text: "evil\n", base: "0".repeat(64) });
    const never = await page.next("save_refused", (g) => g.id === "s4");
    assertEquals(never.conflict, false);
    assertStringIncludes(never.reason, "never served");
    assertEquals(await Deno.readTextFile(f), "let x = 3;\n");
    // RELOAD after a conflict: the page gets the file as it is on disk NOW, with its new hash.
    await Deno.writeTextFile(f, "let x = 4;\n");
    page.send("reload", { id: "r1" });
    const fresh = await page.next("show", (g) => g.id === "r1");
    assertEquals([fresh.text, fresh.hash], [
      "let x = 4;\n",
      await sha256(enc.encode("let x = 4;\n")),
    ]);
  });
});

Deno.test("viewer server: a save goes ONLY to a path show() served editable — readonly and others refused", async () => {
  await withViewer(async (r) => {
    await Deno.writeTextFile(r.ws + "/a.txt", "a\n");
    // THE SAME BYTES as a.txt, so a.txt's hash is a true base for it too: only the path rule stops the write.
    await Deno.writeTextFile(r.ws + "/other.txt", "a\n");
    await Deno.writeTextFile(r.outside + "/x.txt", "a\n");
    const page = await r.page();
    assert(!(await r.call({ path: "a.txt" })).isError);
    const d = await page.next("show");
    // Another file, the same file spelled differently, and a file outside the workspace: none was served,
    // so none is a place to save — even carrying the hash a.txt was served at.
    const tries = [r.ws + "/other.txt", "a.txt", r.outside + "/x.txt"];
    for (const [i, path] of tries.entries()) {
      page.send("save", { id: "n" + i, path, text: "pwned\n", base: d.hash });
      const no = await page.next("save_refused", (g) => g.id === "n" + i);
      assertEquals(no.conflict, false);
      assertStringIncludes(no.reason, "never shown editable in this viewer");
    }
    for (const f of [r.ws + "/other.txt", r.outside + "/x.txt", r.ws + "/a.txt"]) {
      assertEquals(await Deno.readTextFile(f), "a\n", f);
    }
    // Outside the workspace cannot even be SHOWN.
    const out = await r.call({ path: r.outside + "/x.txt" });
    assert(out.isError && out.text.includes("outside this viewer's workspace"), out.text);
    // READONLY: shown, no Edit, and a save to it — even with the hash it was just served — is refused.
    const ro = await r.call({ path: "a.txt", readonly: true });
    assert(!ro.isError, ro.text);
    // READ-ONLY IS THE FRAME'S OWN, not the sentence: the next line selects the frame BY that flag and
    // the one after asserts it is not editable.
    const rd = await page.next("show", (g) => g.readonly === true);
    assertEquals([rd.editable, rd.hash], [false, d.hash]);
    page.send("save", { id: "ro", path: rd.path, text: "pwned\n", base: rd.hash });
    const refused = await page.next("save_refused", (g) => g.id === "ro");
    assertEquals(refused.id, "ro", "the save was refused rather than written");
    assertEquals(
      await Deno.readTextFile(r.ws + "/a.txt"),
      "a\n",
      "and the file on disk is untouched",
    );
    // A reload of a read-only page stays read-only.
    page.send("ready", { id: "again" });
    assertEquals((await page.next("show", (g) => g.id === "again")).editable, false);
  });
});

/**
 * **NOTHING IS REFUSED FOR WHAT IT CANNOT DISPLAY** (card t20261028-002834-882a). This test used to pin a
 * binary file REFUSED and a file over the cap shown truncated; both are one answer now — the DOWNLOAD frame,
 * whose `download` is the token the page asks the bytes with. The one refusal left on this path is a
 * SAVE to a path the app did not serve for editing, which is about a write and not about rendering.
 */
Deno.test("viewer server: what it cannot display answers the DOWNLOAD frame, and is never refused", async () => {
  await withViewer(async (r) => {
    const page = await r.page();
    await Deno.writeFile(r.ws + "/lib.so", new Uint8Array([0x7f, 0x45, 0, 0]));
    const bin = await r.call({ path: "lib.so" });
    assert(!bin.isError, "a binary file is not a refusal any more: " + bin.text);
    // WHAT THE RESULT SAID in a sentence is the frame's own fields, asserted next: the kind, that it is
    // downloadable, that it carries no text, and that it has a token rather than a path. The sentence is
    // the tool's voice to the agent, and a copy edit to it must not red this.
    const b = await page.next("show");
    assertEquals([b.kind, b.downloadable, b.editable], ["download", true, false]);
    assertEquals(
      [b.text, b.hash],
      ["", ""],
      "and no text at all: the bytes are the answer, not the page",
    );
    assertStringIncludes(String(b.noEdit), "not text");
    assert(
      /^[0-9a-f]{32}$/.test(String(b.download.token ?? "")),
      "the frame carries a TOKEN and never a path: " + JSON.stringify(b.download),
    );
    assert(!("url" in b.download), "and NO URL: on a phone that address is the phone");
    // AND A FILE OVER THE CAP IS THE SAME FRAME, with its size in the reason instead of a truncation banner.
    await Deno.writeTextFile(r.ws + "/big.log", "0123456789abcdef\n".repeat(140_000)); // 2.27 MiB
    // FROM HERE, or `next` finds the binary file's frame again: it is the frame the PAGE already has.
    const at = page.got.length;
    const big = await r.call({ path: "big.log" });
    assert(!big.isError, big.text);
    // No size quoted here: the frame's own byte count is asserted two lines down, which is the fact.
    const d = await page.next("show", (g) => g.bytes === 17 * 140_000, at);
    assertEquals([d.kind, d.downloadable, d.bytes], ["download", true, 17 * 140_000]);
    assertStringIncludes(String(d.noEdit), "too big to render");
    // A DOWNLOAD FRAME IS NOT EDITABLE, so a save to it is the one refusal here — about a WRITE.
    page.send("save", { id: "b", path: d.path, text: "x", base: "" });
    // A DOWNLOAD FRAME IS NOT EDITABLE, so the save is REFUSED -- the event is the fact.
    await page.next("save_refused", (g) => g.id === "b");
    assertEquals((await Deno.stat(r.ws + "/big.log")).size, 17 * 140_000);
  });
});

/**
 * **THE BYTES, ASKED FOR — one chunk at a time, over the app's own channel** (card t20261028-010039-c7a2).
 *
 * This is the shape a RELAYED page can use and the loopback route could not: `__event` is CARRIED from a
 * phone to this machine (`relay/peer/sw_source.ts` `CARRIED_FRAME`), while `http://127.0.0.1:<port>/d/<token>`
 * names the READER's computer — which on a phone is the phone, and is why pressing Download there did
 * nothing at all. So what a page gets is a token and a chunk size, and this drives that loop against the
 * REAL server: ask at 0, ask again where the last answer said it ended, stop on `done`, and compare.
 *
 * THE CHUNK BOUNDARIES ARE THE POINT, so the sizes are chosen to break a careless one: a file of
 * 2*CHUNK+7 bytes (three answers, the last one short), bytes that are NOT valid UTF-8 (0x80, 0xFF — a
 * decoder would inflate them), a length that is not a multiple of 3 (base64 padding), and an EMPTY file
 * (`done` on the first answer, with nothing in it). The offsets are asserted as a LIST, because a boundary
 * that drops or duplicates a byte is exactly what a total length alone cannot see.
 *
 * MUTANTS RUN AT ./ AND RED, each reverted after: (1) the chunk encoded as UTF-8 text instead of base64 —
 * "the base64 decodes to exactly the length the answer states", on the first answer; (2) the read seeking
 * one byte past the offset it reports — "byte for byte the file on disk: 1048582 vs 1048583"; (3) the
 * frame's token replaced by a loopback URL for the page to navigate to — the RELAYED chain test's "a relayed
 * page saved the file" fails with nothing saved, which is exactly what a phone did.
 */
Deno.test("viewer server: a download's bytes come in chunks over the channel, and equal the file on disk", async () => {
  await withViewer(async (r) => {
    const page = await r.page();
    /** Ask from 0 until the server says `done`: the bytes, and the offset of every answer, in order. */
    const pull = async (token: string) => {
      const parts: Uint8Array[] = [];
      const offsets: number[] = [];
      let offset = 0;
      for (let guard = 0; guard < 200; guard++) {
        const from = page.got.length;
        page.send("download", { token, offset });
        const answer = await page.next("bytes", (d) => d.offset === offset, from);
        assertEquals(answer.token, token, "every answer names the download it belongs to");
        const bytes = Uint8Array.from(atob(String(answer.b64)), (c) => c.charCodeAt(0));
        assertEquals(
          bytes.byteLength,
          answer.length,
          "the base64 decodes to exactly the length the answer states, at offset " + offset,
        );
        offsets.push(offset);
        parts.push(bytes);
        offset += bytes.byteLength;
        if (answer.done === true) return { bytes: join(parts, offset), offsets };
        assert(bytes.byteLength > 0, "only the LAST answer may be empty: offset " + offset);
      }
      throw new Error("the download never said done: " + JSON.stringify(offsets));
    };
    const join = (parts: Uint8Array[], size: number) => {
      const all = new Uint8Array(size);
      let at = 0;
      for (const p of parts) {
        all.set(p, at);
        at += p.byteLength;
      }
      return all;
    };
    const same = (a: Uint8Array, b: Uint8Array) =>
      a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);

    // ── 1. A FILE OF 2 CHUNKS + 7 BYTES, INCLUDING BYTES NO DECODER SURVIVES ──
    const CHUNK = 512 * 1024;
    const size = 2 * CHUNK + 7;
    const disk = new Uint8Array(size);
    for (let i = 0; i < size; i++) disk[i] = (i * 37 + 11) % 256;
    assert(disk.some((v) => v >= 0x80), "the file really holds non-ASCII bytes");
    await Deno.writeFile(r.ws + "/big.bin", disk);
    // FROM HERE, captured BEFORE the show: the frame next() wants is the one that call produces.
    const at = page.got.length;
    const big = await r.call({ path: "big.bin" });
    assert(!big.isError, big.text);
    const shown = await page.next("show", (g) => g.bytes === size, at);
    const dl = shown.download as Frame;
    assertEquals(dl.bytes, size, "the frame states the file's real size");
    assertEquals(dl.name, "big.bin");
    assert(!("url" in dl), "a token and a chunk size, and NO URL: " + JSON.stringify(dl));
    const got = await pull(String(dl.token));
    assertEquals(got.offsets, [0, CHUNK, 2 * CHUNK], "the boundaries, in order, contiguous");
    assertEquals(
      same(got.bytes, disk),
      true,
      "byte for byte the file on disk: " + got.bytes.byteLength + " vs " + size,
    );
    // AN OFFSET PAST THE END is refused in the file's own numbers rather than read off the disk.
    const past = page.got.length;
    page.send("download", { token: String(dl.token), offset: size + 1 });
    assertStringIncludes(
      (await page.next("error", (g) => g.from === "download", past)).reason,
      "is " + size + " bytes, so there is nothing at offset " + (size + 1),
    );

    // ── 2. AN EMPTY FILE: one answer, nothing in it, and `done` on it ──
    await Deno.writeFile(r.ws + "/nothing.bin", new Uint8Array(0));
    const zat = page.got.length;
    const zero = await r.call({ path: "nothing.bin" });
    assert(!zero.isError, zero.text);
    const zshown = await page.next("show", (g) => g.bytes === 0, zat);
    const zd = zshown.download as Frame;
    assertEquals(zd.bytes, 0);
    const zgot = await pull(String(zd.token));
    assertEquals(zgot.offsets, [0], "one answer and it is the last");
    assertEquals(zgot.bytes.byteLength, 0);

    // ── 3. THE TOKEN IS THE WHOLE OF THE AUTHORISATION, AND IT IS NOT A PATH ──
    const stray = page.got.length;
    page.send("download", { token: "0123456789abcdef0123456789abcdef", offset: 0 });
    assertStringIncludes(
      (await page.next("error", (g) => g.from === "download", stray)).reason,
      "is not offering that download any more",
    );
    // AND A LATER SHOW WITHDRAWS THE OLD ONE: what a page may ask for is what is in front of the person.
    await r.call({ path: "nothing.bin" });
    const gone = page.got.length;
    page.send("download", { token: String(dl.token), offset: 0 });
    assertStringIncludes(
      (await page.next("error", (g) => g.from === "download", gone)).reason,
      "press Download again",
    );
  });
});

/**
 * **UNSAVED WORK NEVER REFUSES THE AGENT'S SHOW** (t20261020-205456-a1d9; the last of the ceremony on
 * 2026-10-27, card 1325). What stood here was a `Refused` — "the human has UNSAVED changes to X, ask them
 * to Save or Cancel first" — and it was the disease whole: one tab's buffer refused the agent for every
 * tab, and a crashed page refused it for ever. The server holds NO dirty state now, so there is nothing to
 * ask about: every show lands, every page is told, and the page holding a buffer keeps its text and draws
 * the file when the human is done (the `viewer page:` tests below pin that half).
 */
Deno.test("viewer server: unsaved work NEVER refuses the agent's show — every show lands", async () => {
  await withViewer(async (r) => {
    await Deno.writeTextFile(r.ws + "/a.md", "# a\n");
    await Deno.writeTextFile(r.ws + "/b.md", "# b\n");
    const page = await r.page();
    await r.call({ path: "a.md" });
    await page.next("show");
    const at = page.got.length;
    // ANOTHER FILE: the show lands and the page is told by the frame — nothing asks whether a page is busy.
    const other = await r.call({ path: "b.md" });
    assert(!other.isError, "a show is never refused for a page's buffer: " + other.text);
    assertStringIncludes(other.text, "showing b.md");
    const shown = await page.next("show", (g) => String(g.display).includes("b.md"), at);
    assert(String(shown.path).endsWith("b.md"));
    // READ-ONLY OF ANOTHER FILE IS NOT REFUSED EITHER — and its frame lands too.
    const ro = await r.call({ path: "a.md", readonly: true });
    assert(!ro.isError, ro.text);
    const roShow = await page.next("show", (g) => g.readonly === true, at);
    assert(String(roShow.path).endsWith("a.md"));
    // AND AT A LINE: the same show with the cursor — one path, no special case for "the file on screen".
    const at2 = page.got.length;
    const same = await r.call({ path: "a.md", line: 1 });
    assert(!same.isError, same.text);
    assertStringIncludes(same.text, "at line 1");
    await page.next("show", (g) => String(g.display).includes("a.md"), at2);
  });
});

/**
 * "HAS A PAGE EVER SPOKEN" IS ONE JUDGEMENT IN ONE PLACE, and a `show` result's last sentence is where it
 * shows (t20261009-193432-d5f1). It used to be `toBrowsers`'s return value, which says whether there was
 * a SOCKET to push on: with the channel up and no page in front of it — the one case the sentence exists
 * for — the old code said nothing at all, and a channel that was redialing said "no page is open".
 * `channel.watching()` has two answers, and so the sentence has two: a page has spoken, or nothing has
 * spoken yet.
 */
Deno.test("viewer server: 'nobody is looking' comes from watching(), not from whether the socket is up", async () => {
  await withViewer(async (r) => {
    await Deno.writeTextFile(r.ws + "/a.md", "# a\n");
    // THE PLAYER SOCKET IS UP (`withViewer` waits for it) AND NO PAGE HAS EVER SPOKEN: unknown, and said
    // as itself. This is the assertion that pins `watching()`: the old answer was silence.
    const first = await r.call({ path: "a.md" });
    assert(!first.isError, first.text);
    assertStringIncludes(first.text, "No page has spoken to this app yet");
    // A PAGE SPEAKS: a browser is there, and there is nothing to add.
    const page = await r.page();
    page.send("ready");
    await page.next("show");
    const second = await r.call({ path: "a.md" });
    assert(!second.text.includes("No page"), second.text);
    // AND A PAGE GOING AWAY CHANGES NOTHING (card t20261024-022904-fb60). It used to become ". No page is
    // open: it will show this file as soon as one is." — loombot closed the player with a 1000 because the
    // last browser's socket had closed. Pages are requests now and loombot counts none, so there is no
    // departure to see and no state that could print that sentence. THE WAITING IS THE ASSERTION: two
    // reads over 600ms, and neither may take the sentence back.
    await page.close();
    for (let i = 0; i < 2; i++) {
      await new Promise((res) => setTimeout(res, 300));
      const after = await r.call({ path: "a.md" });
      assert(
        !after.text.includes("No page"),
        "a page leaving cannot unsay that one was here: " + after.text,
      );
    }
  });
});

// ── a BACK may name what a CLICK may not ─────────────────────────────────────────────────────────────

/**
 * A FILE IS A PLACE TO COME BACK TO (card t20261105-225359-8b14): `open_path` with `back: true` is checked
 * against every path this app has PUT ON THE PAGE, where a click is checked against the view in front of the
 * person. The two differ exactly by a view, which is what made the owner's Back do nothing twice — and the
 * second half of this test is the security that must NOT move: the same path without the flag is still a
 * stale click, refused.
 */
Deno.test("viewer server: a BACK opens a file shown before it; a CLICK naming that file is still refused", async () => {
  await withViewer(async (r) => {
    await Deno.writeTextFile(r.ws + "/a.md", "# a\n");
    await Deno.writeTextFile(r.ws + "/b.md", "# b\n");
    const page = await r.page();
    await r.call({ path: "a.md" });
    const a = await page.next("show", (g) => g.path === r.ws + "/a.md");
    await r.call({ path: "b.md" });
    const b = await page.next("show", (g) => g.path === r.ws + "/b.md");
    assertEquals(b.path, r.ws + "/b.md", "two files, one after the other");
    // A CLICK NAMING THE FILE THE PAGE WAS AT BEFORE: refused, exactly as any stale click is.
    page.send("open_path", { id: "c1", path: a.path });
    const no = await page.next("error", (g) => g.id === "c1");
    assertStringIncludes(no.reason, "not one the viewer showed you");
    // AND A BACK NAMING IT: opened, because a file is a place to come back to. (An `open_path`'s frame
    // carries no id — the id is the ERROR's key, not the show's — so the count is what says "this is new".)
    const before = page.got.length;
    page.send("open_path", { id: "c2", path: a.path, back: true });
    const again = await page.next("show", (g) => g.path === a.path, before);
    assertEquals(again.path, a.path, "the file the walk came from is on the page again");
    assertEquals(again.display, "a.md", "with its own name, drawn the way a show draws it");
    // A BACK NAMING A PATH THIS APP NEVER DREW IS STILL NOTHING: the flag widens WHICH of the app's own
    // answers is consulted, never what a page may name.
    page.send("open_path", { id: "c3", path: r.ws + "/never-shown.md", back: true });
    const never = await page.next("error", (g) => g.id === "c3");
    assertStringIncludes(never.reason, "not one the viewer showed you");
  });
});

Deno.test("viewer server: a burst of Cmd-S saves is ONE notice to the agent, with the burst's +/- lines", async () => {
  await withViewer(async (r) => {
    const f = r.ws + "/n.py";
    await Deno.writeTextFile(f, "a = 1\nb = 2\nc = 3\n");
    const page = await r.page();
    await r.call({ path: "n.py" });
    const d = await page.next("show");
    let base = d.hash;
    const texts = [
      "a = 1\nb = 20\nc = 3\n",
      "a = 1\nb = 20\nc = 3\nd = 4\n",
      "a = 1\nb = 20\nc = 3\nd = 4\ne = 5\n",
    ];
    for (const [i, text] of texts.entries()) {
      page.send("save", { id: "b" + i, path: d.path, text, base });
      base = (await page.next("saved", (g) => g.id === "b" + i)).hash;
    }
    assertEquals(r.notes().length, 0, "a notice arrived before the burst was over");
    await until(
      "the save notice",
      () => r.notes().length === 1,
      () => JSON.stringify(r.frames().slice(-3)),
    );
    await sleep(600);
    assertEquals(r.notes().length, 1, "more than one notice for one burst");
    const n = r.notes()[0].params;
    assertEquals([n.path, n.added, n.removed, n.saves, n.lines], ["n.py", 3, 1, 3, 5]);
    assertStringIncludes(n.text, "the human SAVED n.py in the viewer (+3 −1 lines");
    assertStringIncludes(n.text, "re-read it before you edit it");
    // A later save is a new burst, and a new notice.
    page.send("save", { id: "late", path: d.path, text: "z\n", base });
    await page.next("saved", (g) => g.id === "late");
    await until("the second notice", () => r.notes().length === 2);
    assertEquals([r.notes()[1].params.added, r.notes()[1].params.removed], [1, 5]);
  });
});

Deno.test("viewer server: the Save BUTTON notifies the agent AT ONCE, and markdown comes back re-rendered", async () => {
  // A burst window of a minute: a notice inside this test can only be the immediate one.
  await withViewer(async (r) => {
    const f = r.ws + "/doc.md";
    await Deno.writeTextFile(f, "# Old\n");
    const page = await r.page();
    await r.call({ path: "doc.md" });
    const d = await page.next("show");
    // The ids are the renderer's: a heading is an anchor, so the html carries one (t20261009-201706-c56d).
    assertEquals([d.kind, d.html], ["markdown", '<h1 id="old">Old</h1>']);
    // A Cmd-S first (stays in edit, debounced), then Save (done): ONE notice, now, covering both.
    page.send("save", { id: "k", path: d.path, text: "# Mid\n", base: d.hash });
    const mid = await page.next("saved", (g) => g.id === "k");
    assertEquals(mid.html, '<h1 id="mid">Mid</h1>');
    await sleep(300);
    assertEquals(r.notes().length, 0, "a Cmd-S notified before its burst ended");
    page.send("save", {
      id: "s",
      path: d.path,
      text: "# New\n\ntext\n",
      base: mid.hash,
      done: true,
    });
    const ok = await page.next("saved", (g) => g.id === "s");
    assertEquals(ok.html, '<h1 id="new">New</h1>\n<p>text</p>');
    await until(
      "the immediate notice",
      () => r.notes().length === 1,
      () => JSON.stringify(r.frames().slice(-3)),
    );
    const n = r.notes()[0].params;
    assertEquals([n.path, n.saves, n.added, n.removed, n.lines], ["doc.md", 2, 3, 1, 3]);
    assertEquals(await Deno.readTextFile(f), "# New\n\ntext\n");
  }, 60_000);
});

/**
 * A CLICK ON A `#fragment` IS A JUMP IN THE FILE ON SHOW (t20261009-201706-c56d), and not the refusal it
 * used to be. The headings carry the ids `render.ts` minted, the SERVER checks the fragment against them
 * (it is where they were minted, exactly as it is where a link's path is resolved) and the PAGE scrolls —
 * the ids are in its DOM and nowhere else. Nothing opens, nothing navigates, and the answer goes to the
 * page that asked: which file is on show is the app's one thing, but where in it a reader is looking is
 * that page's own.
 */
Deno.test("viewer server: a click on a #fragment scrolls the page, and a fragment that names nothing is refused", async () => {
  await withViewer(async (r) => {
    await Deno.writeTextFile(r.ws + "/doc.md", "# Why\n\ntext\n\n## Why\n");
    await Deno.writeTextFile(r.ws + "/code.ts", "const a = 1;\n");
    const page = await r.page();
    await r.call({ path: "doc.md" });
    const d = await page.next("show");
    assertStringIncludes(
      d.html,
      '<h1 id="why">',
      "a heading with no id is not an anchor: " + d.html,
    );
    const at = page.got.length;
    page.send("open", { id: "L1", href: "#why-1" });
    const jump = await page.next("goto_anchor", () => true, at);
    assertEquals([jump.id, jump.anchor, jump.path], ["L1", "why-1", d.path]);
    assert(!page.got.slice(at).some((g) => g.action === "show"), "a fragment opened a file");
    // A FRAGMENT THAT NAMES NOTHING IS REFUSED, in a sentence a person can read (no `ls`, no "show again").
    page.send("open", { id: "L2", href: "#nope" });
    const err = await page.next("error", (g) => g.id === "L2", at);
    assertStringIncludes(err.reason, "names no heading in doc.md");
    assert(!err.reason.includes("ls"), err.reason);
    // A FILE WITH NO HEADINGS AT ALL ANSWERS THE SAME WAY, and the ids of a markdown file are the only
    // anchors there are: a code file has none, whatever it says about itself.
    await r.call({ path: "code.ts" });
    await page.next("show", (g) => g.display === "code.ts", at);
    page.send("open", { id: "L3", href: "#why" });
    const err2 = await page.next("error", (g) => g.id === "L3", at);
    assertStringIncludes(err2.reason, "names no heading in code.ts");
    assertEquals(r.notes(), [], "a click is a read: the agent is not woken");
    assertEquals(
      r.frames().filter((f) => String(f.method ?? "").startsWith("notifications/")),
      [],
      "and nothing at all reaches the agent",
    );
  });
});

/**
 * THE SENTENCE A CLICK GETS IS THE HUMAN'S (t20261009-201706-c56d). "Check the path with `ls` and call
 * show again" is addressed to the agent, and the status line it lands on is read by the person who
 * clicked — who cannot run `ls`. The agent's own sentence is unchanged, and this pins BOTH.
 */
Deno.test("viewer server: the crumb arrives with show — the folder the file sits in — and a click opens only what the view drew", async () => {
  await withViewer(async (r) => {
    await Deno.mkdir(r.ws + "/src/deep", { recursive: true });
    await Deno.mkdir(r.ws + "/other", { recursive: true });
    await Deno.writeTextFile(r.ws + "/src/a.ts", "let a = 1;\n");
    await Deno.writeTextFile(r.ws + "/src/deep/b.ts", "let b = 2;\n");
    await Deno.writeTextFile(r.ws + "/top.md", "# t\n");
    await Deno.writeTextFile(r.ws + "/other/x.md", "# x\n");
    const page = await r.page();
    await r.call({ path: "src/a.ts" });
    const d = await page.next("show");
    // **THE CRUMB IS THE CHAIN FROM THE ROOT TO THE FOLDER THE FILE SITS IN** (card t20261027-025619-fb7e):
    // the server's own names, root first, the realpaths the page sends back — and never the file's own
    // name (the header's title is the file; a crumb repeating it was the doubled title).
    assertEquals(
      d.crumbs,
      [{ name: r.ws.split("/").pop(), path: r.ws }, { name: "src", path: r.ws + "/src" }],
      "the crumb chain: " + JSON.stringify(d.crumbs),
    );
    // A PATH THE APP NEVER RENDERED IS REFUSED — and this one EXISTS, is a directory, and is in the
    // workspace: the check is the lookup, so nothing off the socket becomes a path.
    page.send("open_path", { id: "e0", path: r.ws + "/other" });
    const never = await page.next("error", (g) => g.id === "e0");
    assertStringIncludes(never.reason, "not one the viewer showed you");
    assertEquals(
      never.from,
      "open_path",
      "and it names the door it came through: the page's key to the one refusal that is staleness",
    );
    // **A CLICK ON A CRUMB SEGMENT IS `showListing` DRIVEN BY THE PAGE**: the folder the file sits in, by
    // the path the frame carried (the chain's LAST segment), and the answer is the listing frame.
    page.send("open_path", { id: "e1", path: d.crumbs[d.crumbs.length - 1].path });
    // THE LISTING RIDES THE `show` ACTION, like every frame — its KIND is what says folder.
    const listed = await page.next("show", (g) => g.kind === "listing" && g.by === "page");
    assertEquals([listed.kind, listed.path, listed.display], ["listing", r.ws + "/src", "src"]);
    assertEquals(
      listed.entries.map((n: Frame) => [n.name, n.dir]),
      [["deep", true], ["a.ts", false]],
      "the folder's own entries only, folders first — NO `..` row (card t20261108-084109)",
    );
    // **THE WAY UP IS THE CRUMB**, and the map behind a click knows it: the chain ends at the folder being
    // listed and every segment above it is a folder the next click may name. That is the move the ".." row
    // used to carry, in the control the person already has.
    assertEquals(
      listed.crumbs.map((c: Frame) => c.path),
      [r.ws, r.ws + "/src"],
      "the listing's chain: the workspace, then the folder it lists",
    );
    page.send("open_path", { id: "e2", path: listed.crumbs[0].path });
    const rootListed = await page.next(
      "show",
      (g: Frame) => g.kind === "listing" && g.path === r.ws,
    );
    assertEquals(
      rootListed.entries.map((n: Frame) => n.name),
      ["other", "src", "top.md"],
      "folders first, and no `..` row at ANY level — the crumb is the way up",
    );
    assert(
      rootListed.entries.every((n: Frame) => n.name !== ".." && n.up === undefined),
      "a listing draws itself, and nothing that restates the crumb",
    );
    // **A CLICK ON A FILE IS `show` DRIVEN BY THE PAGE** (`open_path`): the same frame an agent's show
    // makes, carrying `by: "page"` — and the crumb comes with it, for the folder the new file sits in.
    page.send("open_path", { id: "p1", path: r.ws + "/top.md" });
    const shown = await page.next("show", (g) => g.by === "page" && g.kind !== "listing");
    assertEquals([shown.path, shown.display], [r.ws + "/top.md", "top.md"]);
    assertEquals(
      shown.crumbs,
      [{ name: r.ws.split("/").pop(), path: r.ws }],
      "at the workspace root the crumb is ONE segment: the workspace's own name",
    );
    // AND A FILE THE VIEW NEVER DREW IS REFUSED, in the human's voice: a click may name only what the app
    // put in front of the person, and `other/x.md` has never been drawn.
    page.send("open_path", { id: "p2", path: r.ws + "/other/x.md" });
    const refused = await page.next("error", (g) => g.id === "p2");
    assertStringIncludes(refused.reason, "not one the viewer showed you");
    // **AND A SAVE TO A PAGE-OPENED FILE LANDS**, which is the half of "a click replaces the file the agent
    // showed" that matters: the click went through `showAbs`, so the file is in `served` with the hash this
    // frame carried, and the save rule needs no second spelling for it (card t20261020-181818-5573).
    page.send("save", {
      id: "s9",
      path: r.ws + "/top.md",
      text: "# t\n\nhello\n",
      base: shown.hash,
    });
    const saved = await page.next("saved", (g) => g.id === "s9");
    assertEquals(saved.path, r.ws + "/top.md");
    assertEquals(await Deno.readTextFile(r.ws + "/top.md"), "# t\n\nhello\n");
  });
});

Deno.test("viewer server: show of a FOLDER publishes the listing — kinds, sizes, the cap — and reload re-lists", async () => {
  await withViewer(async (r) => {
    await Deno.mkdir(r.ws + "/docs/sub", { recursive: true });
    await Deno.writeTextFile(r.ws + "/docs/b.md", "# b\n");
    await Deno.writeTextFile(r.ws + "/docs/zz.txt", "z");
    await Deno.mkdir(r.ws + "/docs/.hidden", { recursive: true });
    await Deno.mkdir(r.ws + "/docs/node_modules", { recursive: true });
    const page = await r.page();
    const res = await r.call({ path: "docs" });
    assert(!res.isError, res.text);
    assertStringIncludes(res.text, "showing the folder docs (3 entries)");
    const d = await page.next("show", (g) => g.kind === "listing");
    assertEquals([d.kind, d.path, d.display], ["listing", r.ws + "/docs", "docs"]);
    // FOLDERS FIRST, SORTED; dotfiles and node_modules are not entries at all — the walk's own policy.
    assertEquals(
      d.entries.map((n: Frame) => [n.name, n.dir]),
      [["sub", true], ["b.md", false], ["zz.txt", false]],
      JSON.stringify(d.entries),
    );
    // AN ENTRY CARRIES ITS FACTS…
    const file = d.entries.find((n: Frame) => n.name === "b.md")!;
    assertEquals(file.bytes, 4, "the file's own size");
    assert(typeof file.mtime === "number" && file.mtime > 0, "and its mtime");
    // …AND NO ".." ROW AT ANY DEPTH (card t20261108-084109): the way up is the crumb's chain, which this
    // frame carries and the page draws; a listing that also carried a row for it was the second control.
    assertEquals(
      d.entries.filter((n: Frame) => n.name === ".." || n.up !== undefined).length,
      0,
      "no row restates the crumb",
    );
    assertEquals(
      d.crumbs.map((c: Frame) => c.path),
      [r.ws, r.ws + "/docs"],
      "and the chain that IS the way up: the workspace, then this folder",
    );
    assertEquals(d.editable, false, "a folder is not editable");
    assertEquals(
      d.noEdit,
      "",
      "a listing explains nothing: the folder sentence is gone (Xiaohu, 2026-10-27)",
    );
    // THE ROOT IS THE WALL, at draw time too: `show` of a path that escapes is the same refusal it always
    // was, and a listing can never carry an entry outside it (listDir drops what realpaths out).
    const out = await tmp();
    try {
      await Deno.writeTextFile(out + "/s.txt", "s");
      await Deno.symlink(out, r.ws + "/docs/away");
      const res2 = await r.call({ path: "docs" });
      assert(!res2.isError, res2.text);
      const d2 = await page.next("show", (g) => g.kind === "listing");
      assert(
        !d2.entries.some((n: Frame) => n.name === "away"),
        "a link out of the workspace is not an entry",
      );
      // A REFUSAL COMES BACK AS THE TOOL RESULT (isError), not as a thrown call.
      const escaped = await r.call({ path: "../" + out.split("/").pop() });
      assert(escaped.isError, "a path that escapes the root is refused: " + escaped.text);
      assertStringIncludes(escaped.text, "outside this viewer's workspace");
    } finally {
      await Deno.remove(out, { recursive: true }).catch(() => {});
    }
    // A RELOAD OF THE PAGE RE-LISTS: what is on disk NOW is what the page gets (rule 8 — the listing is a
    // read), so a file created since is in the answer.
    await Deno.writeTextFile(r.ws + "/docs/new.md", "# n\n");
    page.send("reload", { id: "r1" });
    const relisted = await page.next("show", (g) => g.kind === "listing" && g.id === "r1");
    assert(
      relisted.entries.some((n: Frame) => n.name === "new.md"),
      "the listing was read again from disk: " +
        JSON.stringify(relisted.entries.map((n: Frame) => n.name)),
    );
    // AND THE AGENT'S SHOW OF A FILE AFTER A FOLDER PUTS THE FILE BACK, with its own crumb.
    const res3 = await r.call({ path: "docs/b.md" });
    assert(!res3.isError, res3.text);
    const back = await page.next("show", (g) => g.by === "agent" && g.kind !== "listing");
    assertEquals([back.kind, back.path], ["markdown", r.ws + "/docs/b.md"]);
    assertEquals(
      back.crumbs,
      [{ name: r.ws.split("/").pop(), path: r.ws }, { name: "docs", path: r.ws + "/docs" }],
      "and its crumb chain comes with it: root first, the file's folder last",
    );
  });
});

Deno.test("viewer server: a broken link is refused in the human's voice, and the tool still gets the agent's", async () => {
  await withViewer(async (r) => {
    await Deno.writeTextFile(r.ws + "/doc.md", "# T\n\n[gone](nope.md)\n");
    const page = await r.page();
    await r.call({ path: "doc.md" });
    await page.next("show");
    const at = page.got.length;
    page.send("open", { id: "L1", href: "nope.md" });
    const err = await page.next("error", (g) => g.id === "L1", at);
    assertStringIncludes(err.reason, "does not exist under " + r.ws);
    assert(!err.reason.includes("ls"), "the page was shown the agent's sentence: " + err.reason);
    assert(!err.reason.includes("call show"), err.reason);
    const res = await r.call({ path: "nope.md" });
    assert(res.isError, res.text);
    assertStringIncludes(res.text, "Check the path with `ls`");
    assertEquals(r.notes(), [], "a broken link is not a decision");
  });
});

// ── the page, against a fake DOM ─────────────────────────────────────────────────────────────────────

/** What `page/app.js` touches of an element, and nothing more. */
/**
 * **A PAGE'S CLOSE ENDS THE VIEWER** (card t20261027-025619-fb7e): Xiaohu reversed the f6b7 premise on
 * 2026-10-27 — apps die with loombot, and the agent starts what it needs next — after pressing a Close that
 * did nothing. The ask is a REAL request now: the viewer takes the graceful path (`ch.close`: the agent
 * is told WHY with `notifications/app/closed {by:"user"}`, the page gets its farewell, the tab
 * unregisters, exit 0) — the same path `stopWorker` takes. The next `show` starts it again. The page's
 * own half — fold and deregister, with no server to ask — is the page contract's `loomApp.close`.
 */
Deno.test(
  "viewer server: a page's Close ENDS the viewer — the agent told, the tab gone, exit 0",
  async () => {
    await withViewer(async (r) => {
      await Deno.writeTextFile(r.ws + "/a.md", "# a\n");
      const page = await r.page();
      await r.call({ path: "a.md" });
      await page.next("show");
      const at = page.got.length;
      page.send("close", { id: 1, discard: false });
      // THE ANSWER IS THE FAREWELL the app ends itself with, so the page that pressed hears it.
      const d = await page.next("player_left", undefined, at);
      assertStringIncludes(String(d.reason), "Close");
      assertEquals(await r.exited, 0, "the viewer exits after a page's Close");
      assertEquals(r.unregistered.length, 1, "the tab leaves the strip");
      const closed = r.closed();
      assertEquals(closed.length, 1, "the agent is told once: " + JSON.stringify(r.closed()));
      assertEquals(closed[0].params.by, "user");
    });
  },
);

/**
 * A CLOSE IS NEVER REFUSED (2026-10-20), AND IT ENDS THE APP (2026-10-27, card t20261027-025619-fb7e).
 * It used to be: a close was answered `close_refused`, naming the dirty file, and only `discard: true`
 * got through; then the refusal went. There is no question to ask and no flag to consult — the page's
 * buffer is the page's own business, and the ask is a real close.
 */
Deno.test("viewer server: a Close is never refused, and it ENDS the viewer", async () => {
  await withViewer(async (r) => {
    await Deno.writeTextFile(r.ws + "/a.md", "# a\n");
    const page = await r.page();
    await r.call({ path: "a.md" });
    await page.next("show");
    const at = page.got.length;
    page.send("close", { id: 7, discard: false });
    assert(
      !page.got.slice(at).some((g) => g.action === "close_refused"),
      "no question comes back first: " + JSON.stringify(page.got.slice(at)),
    );
    await page.next("player_left", undefined, at);
    assertEquals(await r.exited, 0, "the close ends the viewer");
    const closed = r.closed();
    assertEquals(closed.length, 1, "the agent is told once: " + JSON.stringify(r.closed()));
    assertEquals(closed[0].params.by, "user");
  });
});

interface El {
  id: string;
  classes: Set<string>;
  attrs: Record<string, string>;
  textContent: string;
  innerHTML: string;
  className: string;
  title: string;
  style: Record<string, string>;
  children: El[];
  onclick: null | (() => void);
  /** A menu item that cannot act is DISABLED rather than absent (`paint` in app.js, theme.ts `.loom-menu`). */
  disabled: boolean;
  /** HOW FAR DOWN THE READER IS (`theScroll` in app.js): a real element has one; the rig records it. */
  scrollTop: number;

  classList: {
    add(c: string): void;
    remove(c: string): void;
    toggle(c: string, on?: boolean): void;
    contains(c: string): boolean;
  };
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  appendChild(c: El): void;
  /** The listeners the page registered ON this element (the crumb's delegated click), by event name. */
  listeners: Record<string, (e?: Frame) => void>;
  addEventListener(name: string, fn: (e?: Frame) => void): void;
  /** What `appendChild` sets: a click is resolved by walking UP, so a node has to know its parent. */
  parent: El | null;
  /** This node or the nearest ancestor `sel` names — how a click inside a link finds the link. */
  closest(sel: string): El | null;
  /**
   * WHAT A HEADING FOUND IN THE RENDERING ANSWERS TO (`#view.querySelector`, app.js `jumpTo`): recorded,
   * not a real scroll. Absent on the page's own chrome, which is one reason the lookup is scoped to #view.
   */
  scrollIntoView?: () => void;
  /** Ids are looked up INSIDE this element's own html: see `anchors` in `runPage`. */
  querySelector?: (sel: string) => El | null;
}
/**
 * THE SELECTOR SHAPES THE PAGE ASKS FOR, and no more: app.js resolves a click with
 * `closest("a[data-href]")`. A rig that answered yes to any selector would pass a page that asked for the
 * wrong thing, so the tag, the class and the attribute are each read out of the selector and checked.
 */
function wants(n: El, sel: string): boolean {
  const tag = /^([a-z]+)/.exec(sel)?.[1];
  const cls = /\.([a-z-]+)/.exec(sel)?.[1];
  const attr = /\[([a-z-]+)\]/.exec(sel)?.[1];
  if (tag && n.id !== "<" + tag + ">") return false;
  if (cls && !n.classes.has(cls)) return false;
  if (attr && !(attr in n.attrs)) return false;
  return true;
}

function fakeEl(id: string): El {
  const classes = new Set<string>();
  let text = "";
  const el: El = {
    id,
    classes,
    attrs: {},
    get textContent() {
      return text;
    },
    set textContent(v: string) {
      text = v;
      el.children = [];
    },
    innerHTML: "",
    className: "",
    title: "",
    type: "",
    style: {},
    children: [],
    onclick: null,
    disabled: false,
    scrollTop: 0,

    classList: {
      add: (c) => void classes.add(c),
      remove: (c) => void classes.delete(c),
      toggle: (c, on) => void ((on ?? !classes.has(c)) ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => void (el.attrs[k] = v),
    getAttribute: (k: string) => el.attrs[k] ?? null,
    parent: null,
    closest: (sel: string): El | null => {
      for (let n: El | null = el; n; n = n.parent) if (wants(n, sel)) return n;
      return null;
    },
    appendChild: (c) => {
      c.parent = el;
      el.children.push(c);
    },
    listeners: {},
    addEventListener: (name: string, fn: (e?: Frame) => void) => void (el.listeners[name] = fn),
    // A DOWNLOAD'S ANCHOR IS PRESSED AND THEN DROPPED (`page/app.js` `handToBrowser`): a fake element that
    // threw here would make a correct page look broken. WHAT the press saved is the Blob, not the click.
    click: () => {},
    remove: () => {
      const was = el.parent;
      if (was) was.children = was.children.filter((c) => c !== el);
      el.parent = null;
    },
  } as El;
  return el;
}

interface FakeEditor {
  path: string;
  text: string;
  editable: boolean;
  loads: number;
}

/**
 * THE APP, AS THE PAGE MEETS IT: one request in, one frame out.
 *
 * **THE PAGE HAS NO SOCKET ANY MORE** (card t20261024-022904-fb60), so what used to be a `FakeSocket` the
 * test pushed frames down is a FAKE APP THAT ANSWERS THE REQUEST. Everything the old fixture held is still
 * held here, behind the other transport: the frames are the ones `viewer_mcp.ts` sends (`show`, `saved`,
 * `save_refused`, `children`, `goto_anchor`, `player_left`), and `up` has three values because all three
 * happen to a page — `"pending"` is a request nobody has answered yet (the "connecting" line), `true` is an
 * app that answers, `false` is an app that does not, which is the only way a failure can reach a page with
 * no socket to close.
 *
 * TWO THINGS ARE *HELD* ON PURPOSE, and both are the timing a person actually lives through: THE LOAD (a
 * page has asked `ready` before `runPage` returns, which is the "connecting" state) and EVERY `save` (a
 * write is a round trip to the disk, and the page must not go back to view mode until it lands). A test
 * answers them with `p.up(...)` and `p.reply(...)`.
 */
type Up = "pending" | true | false;
const app = {
  up: "pending" as Up,
  why: "the viewer's server is not answering",
  /** A STATUS FAILURE instead of an answer: `503` for an app nobody answered, `404` for one that is GONE.
   * A 404 arrives from loombot as PLAIN TEXT (`no such app: <name>`) and a 503 as JSON, which is why the rig
   * sends it the same way. */
  status: 0,
  /** What the app has ON SHOW: the frame a read answers with. */
  show: null as Record<string, unknown> | null,
  /** An answer placed for the NEXT request that is none of the defaults — a refusal, a scroll, one level. */
  next: null as Record<string, unknown> | null,
  /**
   * THE APP'S STATE VERSION, or null for "this app keeps none" — which is the default so that every test
   * written before the revision existed reads exactly the frames it was written against, and the ones
   * below SET it (card t20261024-061042-9b1e).
   */
  rev: null as number | null,
};
/** EVERY request the page has made, in the order it made them. */
let sent: { url: string; event: string; data: Record<string, unknown> }[] = [];
/** Requests the app has not answered: the load, and every save. */
let held: { event: string; settle: (frame: Record<string, unknown>) => void }[] = [];

/**
 * THE FRAME THIS APP ANSWERS `event` WITH — the SAME frames `viewer_mcp.ts` writes, with `rev` on every
 * one of them when the app keeps a revision at all. `channel.ts` stamps it on every frame in the real
 * thing, so a test that sets `app.rev` is a test of a viewer whose app counts, and one that leaves it
 * null is the compatibility case (an app, or a loombot, from before the field existed).
 */
function answerFor(event: string, data: Record<string, unknown>): Record<string, unknown> {
  if (app.next !== null) {
    const next = app.next;
    app.next = null;
    return next;
  }
  const frame = answerBody(event, data);
  return app.rev === null ? frame : { ...frame, rev: app.rev };
}

function answerBody(event: string, data: Record<string, unknown>): Record<string, unknown> {
  if (event === "ready" || event === "reload" || event === "open_path" || event === "open") {
    return { action: "show", data: app.show ?? {} };
  }
  if (event === "save") {
    return {
      action: "saved",
      data: { path: String(data.path ?? ""), hash: "h2", bytes: 11, lines: 1 },
    };
  }
  // (the `expand`/`children` pair is gone with the tree screen — card t20261026-023551-35ae: a click on
  // a folder is `open_path` like every other row, and the tests place the listing frame with `app.next`)
  // THE CLOSE BUTTON, as the real pair answers it: the app ends itself and says so before it goes.
  if (event === "close") return { action: "player_left", data: { reason: "the Close button" } };
  // `dirty` and `gone` change the app's own bookkeeping and produce no frame at all; `channel.ts` answers
  // that silence itself with `ack`, which is why no click leaves a request hanging.
  return { action: "ack", data: {} };
}

/** The `fetch` the page is handed: it records the request and answers it the way the app would. */
function fakeFetch(url: string, init?: { body?: string }): Promise<Response> {
  let got: { event?: unknown; data?: unknown } = {};
  try {
    got = JSON.parse(String(init && init.body));
  } catch {
    /* the page builds the body; a malformed one is the page's bug and shows up as a rejected call */
  }
  const event = String(got.event);
  const data = (got.data ?? {}) as Record<string, unknown>;
  sent.push({ url: String(url), event, data });
  return new Promise((resolve, reject) => {
    // A FRAME CROSSES A BOUNDARY, so it is copied here as well: a real answer is bytes, and a page handed
    // the fixture ITSELF would mutate it (app.js's `saved` writes the hash it was given straight into the
    // frame it drew), which is how one test's save changed the file the next test opened.
    const settleWith = (frame: Record<string, unknown>) =>
      resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(JSON.parse(JSON.stringify(frame)) as Record<string, unknown>),
      } as unknown as Response);
    const go = () => {
      if (app.status !== 0) {
        const gone = app.status === 404;
        resolve({
          ok: false,
          status: app.status,
          json: () =>
            gone
              ? Promise.reject(new SyntaxError("Unexpected token 'n'"))
              : Promise.resolve({ ok: false, reason: app.why }),
          text: () => Promise.resolve(gone ? "no such app: viewer" : app.why),
        } as unknown as Response);
        return;
      }
      if (app.up === false) {
        reject(new Error(app.why));
        return;
      }
      // THE LOAD AND EVERY SAVE WAIT FOR THE TEST: they are the two round trips whose timing a person feels.
      if (app.up === "pending" || event === "save") {
        held.push({ event, settle: settleWith });
        return;
      }
      settleWith(answerFor(event, data));
    };
    go();
  });
}

/**
 * THE CLOCK the page's two timers run on: the channel's retry ladder and the draft's 300ms debounce.
 * `setTimeout`/`clearTimeout` are PARAMETERS of the page's `new Function`, so nothing real is ever left
 * pending behind a test — and a ladder that doubles is asserted by moving the clock, not by waiting.
 */
function fakeClock() {
  let at = 0;
  let id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimeout: (fn: () => void, ms = 0) => {
      timers.set(++id, { at: at + ms, fn });
      return id;
    },
    clearTimeout: (t: number) => void timers.delete(t),
    /** The delays still waiting, in the order they will fire: 0 is "not scheduled", which is the ladder's reset. */
    pending: () => [...timers.values()].map((t) => t.at - at).sort((a, b) => a - b),
    /** Time passes: everything due fires, oldest first, and the clock lands where it was asked to. */
    advance(ms: number) {
      const until = at + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        at = due[1].at;
        due[1].fn();
      }
      at = until;
    },
  };
}

/** LET THE PAGE FINISH: one request/answer is a few microtasks, and a test may not assert before they run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 24; i++) await Promise.resolve();
}

/**
 * RUN `page/app.js` against a fake DOM and a fake APP. The one dynamic import is rewritten to a fake
 * `code.js` — and the rewrite is ASSERTED to have happened, so a page that imports some other way fails
 * here instead of silently importing the real bundle into Deno. `imports` counts the calls: the PDF claim
 * is that it is 0.
 *
 * `clock` is how many attempts the page has made and when it makes the next one, which is what makes the
 * retry testable: a page that gave up asks once, and one that is alive asks again.
 */
async function runPage(
  href = "http://127.0.0.1:1/session/w1/app/viewer/",
  /** THE STORE A RELOAD KEEPS: the same map, a new document — which is what the panel's reload of an
      open frame is, and the whole of what the kept read has to survive. */
  keepStore: Map<string, string> | null = null,
  /** THE WIRE THE PAGE ASKS ON: the fake app by default. The chain tests below hand the page a REAL
      fetch instead — an authed POST to loombot's own __event route, answered by the real viewer
      subprocess — which is what makes the chain between the two halves testable at all. */
  wire: (url: string, init?: { body?: string }) => Promise<Response> = fakeFetch,
  /** THE ENTRIES THE BROWSER ALREADY HAS, for a RELOAD: `history.state` survives one and the document does not. */
  trail: Array<Record<string, unknown> | null> | null = null,
  /** WHERE THE RELOAD LANDS IN THEM: the entry the document was on, not the newest one it pushed. */
  at: number | null = null,
) {
  const els = new Map<string, El>();
  const el = (id: string): El => {
    if (!els.has(id)) els.set(id, fakeEl(id));
    return els.get(id)!;
  };
  const body = fakeEl("body");
  const document = {
    getElementById: el,
    body,
    title: "",
    createElement: (tag: string) => fakeEl("<" + tag + ">"),
    // THE FILE SCREEN'S SCROLLER (`scroller` in app.js): `main` has no id, so the page finds it here,
    // and the tree's section and #view are found by id as everywhere else in this rig.
    querySelector: (sel: string) => (sel === "main" ? el("main") : null),
    // THE PAGE LISTENS FOR `visibilitychange` to retry the moment the person comes back to the tab, and for
    // `loom/app-changed`, which is the ONE message the panel posts into this frame. The rig fires one by
    // calling `p.listeners.visibilitychange()` / `p.changed()`.
    hidden: false,
    addEventListener: (name: string, fn: (e: Frame) => void) => void (listeners[name] = fn),
  };
  /**
   * A HEADING, FOUND THE WAY A BROWSER FINDS ONE: `#view.querySelector('[id="…"]')`. A browser answers
   * that out of the tree it parsed out of `innerHTML`; this rig has no parser, so the ids are READ OUT of
   * the html — the same move `anchorFrom` makes on a link's attributes below, and it is what makes an id
   * the html does NOT carry come back null, instead of being invented by an auto-creating getElementById.
   * `scrollIntoView` is recorded rather than moving pixels: scrolling is the whole of what the page does.
   */
  const scrolled: string[] = [];
  const view = el("view");
  view.querySelector = (sel: string): El | null => {
    const m = /^\[id="(.*)"\]$/.exec(sel);
    if (!m) return null;
    const ids: string[] = view.innerHTML.match(/\bid="([^"]*)"/g) ?? [];
    if (!ids.includes('id="' + m[1] + '"')) return null;
    const c = fakeEl("id:" + m[1]);
    c.scrollIntoView = () => void scrolled.push(m[1]);
    return c;
  };

  const store = keepStore ?? new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  // ONE PAGE PER TEST, as a browser gives one: the app is a fresh fixture too, so nothing a previous test
  // answered is still in flight.
  app.up = "pending";
  app.show = null;
  app.next = null;
  app.why = "the viewer's server is not answering";
  app.status = 0;
  sent = [];
  held = [];
  const clock = fakeClock();
  const ed: FakeEditor = { path: "", text: "", editable: false, loads: 0 };
  let hooks: { changed(): void; save(): void } | null = null;
  const fenced: string[] = [];
  const counts = { imports: 0 };
  const fakeCode = {
    createEditor: (_parent: El, h: typeof hooks) => {
      hooks = h;
      return {
        load: (path: string, text: string) =>
          Object.assign(ed, { path, text, editable: false, loads: ed.loads + 1 }),
        setEditable: (on: boolean) => void (ed.editable = on),
        text: () => ed.text,
        replace: (t: string) => {
          ed.text = t;
          hooks!.changed();
        },
        goto: () => {},
        hasFocus: () => true,
      };
    },
    langName: () => "TypeScript",
    highlightFences: (root: El) => void fenced.push(root.innerHTML),
  };
  /**
   * THE PAGE LOCATION, as a browser gives one, and it is handed to app.js BY REFERENCE: a page that
   * assigned `location.href` — the way a followed link would move it — would move this object too, which is
   * what lets the markdown-link test assert that a click moved nothing.
   */
  const loc = { origin: new URL(href).origin, pathname: new URL(href).pathname, href };
  const listeners: Record<string, (e: Frame) => void> = {};
  /**
   * THE BROWSER'S HISTORY, as a browser gives one — a DOUBLE, because the page's Back IS the browser's
   * (card t20261105-225359-8b14): `pushState` adds an entry, `replaceState` rewrites the current one,
   * `back()` moves to the entry before it and fires `popstate` with THAT entry's state, which is what
   * Chrome does and what makes "the browser's Back and the app's Back are one move" a thing a test can see.
   * Without it the page runs its no-history fallback and this claim would be untestable.
   */
  const historyTrail: Array<Record<string, unknown> | null> = trail ?? [null];
  let historyAt = at ?? (trail && trail.length > 0 ? trail.length - 1 : 0);
  const history = {
    pushState: (state: Record<string, unknown>) => {
      historyTrail.length = historyAt + 1;
      historyTrail.push(state);
      historyAt = historyTrail.length - 1;
    },
    replaceState: (state: Record<string, unknown>) => void (historyTrail[historyAt] = state),
    back: () => {
      if (historyAt === 0) return;
      historyAt--;
      listeners["popstate"]?.({ state: historyTrail[historyAt] } as unknown as Frame);
    },
    /** The entries this page made, in order, by the view each names (null is the entry it arrived on). */
    entries: () =>
      historyTrail.map((s) => (s && typeof s.loomView === "string" ? s.loomView : null)),
    /** THE TRAIL ITSELF, so a reload can CONTINUE it: the browser keeps its entries across one. */
    trail: historyTrail,
    /** THE ENTRY THE DOCUMENT IS ON, as a browser answers it — and a reload arrives with the state the
        document it replaced left there, which is the fact the reload's adoption turns on. */
    get state() {
      return historyTrail[historyAt] ?? null;
    },
    at: () => historyAt,
  };
  // THE SOURCE, AND IT HAS TO BE (2026-11-09): this rig REWRITES the page's one dynamic import to a fake,
  // so it needs the statement as a person wrote it - the build's artifact says `return import("./code.js")`
  // and a string this test cannot find would have been a rig proving nothing about a page it never ran.
  let src = await Deno.readTextFile(LIB + "src/app.js");
  const imp = 'return import("./code.js");';
  assert(src.includes(imp), "app.js no longer imports code.js the way this rig rewrites");
  src = src.replace(imp, "counts.imports++; return Promise.resolve(fakeCode);");
  // THE PAGE'S OWN GLOBAL OBJECT, kept: the page hangs its probe surface on it (`globalThis.loomViewer`),
  // and that is how a test reads what a press HANDED THE BROWSER — a save leaves nothing on the page.
  //
  // `self.parent` IS THE PANEL, and it is what a URL is opened through (2026-11-02): the frame's sandbox
  // withholds popups, so the page posts `loom/open-url` to this object and the PANEL opens the tab. A rig
  // that gave the page no parent would exercise the top-level branch instead and prove nothing about the
  // case the page is actually in.
  const posted: Frame[] = [];
  const globals: Frame = {
    self: { parent: { postMessage: (m: Frame) => void posted.push(m) } },
    top: {},
    addEventListener: (name: string, fn: (e: Frame) => void) => void (listeners[name] = fn),
  };
  /**
   * `URL.createObjectURL` AND NOTHING ELSE, because that is all this page asks of it and a real one would
   * leave the bytes unreachable: a Download press ends with a Blob in the browser's hands and nothing on
   * the page to look at, so the rig keeps the Blob it was handed (`p.saved()`).
   */
  let lastBlob: Blob | null = null;
  const urlShim = {
    createObjectURL: (b: Blob) => {
      lastBlob = b;
      return "blob:rig/" + Date.now().toString(36);
    },
    revokeObjectURL: () => {},
  };
  new Function(
    "document",
    "location",
    "fetch",
    "globalThis",
    "localStorage",
    "addEventListener",
    "setTimeout",
    "clearTimeout",
    "counts",
    "fakeCode",
    "URL",
    "Blob",
    "history",
    src,
  )(
    document,
    loc,
    wire,
    globals,
    localStorage,
    (name: string, fn: (e: Frame) => void) => void (listeners[name] = fn),
    clock.setTimeout,
    clock.clearTimeout,
    counts,
    fakeCode,
    urlShim,
    Blob,
    history,
  );
  // THE LOAD IS ALREADY IN FLIGHT, unanswered — which is the "connecting" state, and it is what the page is
  // in when it opens against an app that has not answered yet.
  await settle();
  const answerHeld = (frame?: Record<string, unknown>) => {
    const h = held.shift();
    assert(h, "the page is not waiting on anything: " + JSON.stringify(sent.map((s) => s.event)));
    h.settle(frame ?? answerFor(h.event, {}));
  };
  const p = {
    el,
    body,
    document,
    store,
    sent,
    ed,
    fenced,
    counts,
    listeners,
    clock,
    /** Let the page finish what it started. */
    settle,
    /** TIME PASSES on the rig's clock. `pending()` is what the ladder has scheduled and how far away it is. */
    advance: (ms: number) => clock.advance(ms),
    pending: () => clock.pending(),
    /** WHAT THE PAGE HAS ASKED, in order: an event and its data, and nothing about how it travelled. */
    asked: () => sent.map((s) => ({ event: s.event, data: s.data })),
    /** The ADDRESS every request went to: `__event`, relative to this document. */
    urls: () => sent.map((s) => s.url),
    lastSent: (event: string) => [...sent].reverse().find((s) => s.event === event)?.data,
    /** The name this page put on its first request (`ready`), and on every one after it. */
    pageId: () => sent[0]?.data?.page,
    /**
     * WHAT A DOWNLOAD PRESS HANDED THE BROWSER: the Blob's bytes, and the name the page put on the save.
     * A press is the one action whose result is not ON the page — the anchor is removed in the same turn —
     * so this is the only way to ask a page what it saved.
     */
    async saved(): Promise<{ name: string; bytes: Uint8Array } | null> {
      if (lastBlob === null) return null;
      const probe = (globals.loomViewer as {
        lastSave?: () => { name: string } | null;
      })?.lastSave?.();
      return { name: probe?.name ?? "", bytes: new Uint8Array(await lastBlob.arrayBuffer()) };
    },
    /**
     * THE APP ANSWERS, and `show` is what it has ON SHOW — the frame the page draws.
     *
     * A read already in flight is the one answered (that is the load); a page that has finished reading is
     * TOLD something changed instead, which is the only way an app moves a page now (`p.changed`).
     */
    async up(show?: unknown) {
      app.up = true;
      if (show !== undefined) app.show = show as Record<string, unknown>;
      const waiting = held;
      held = [];
      if (waiting.length > 0) { for (const h of waiting) h.settle(answerFor(h.event, {})); }
      else listeners["loom/app-changed"]?.({ detail: { rev: app.rev } });
      await settle();
    },
    /**
     * SOMETHING CHANGED IN THE APP, and the page is told the way the panel tells it: ONE document event,
     * no data, no id, and the app's revision as its `detail`. That is what the agent's `show`, a rename and
     * another page's reload all reach this page as — the app's state moved, and the frame re-reads.
     *
     * `rev` is the number the change carries: pass none and the event carries the app's own, which is what
     * the panel does for a real change; pass `null` deliberately to be a loombot that keeps no revision.
     */
    async changed(show?: unknown, parts?: string[], rev?: number | null) {
      // AN APP THAT IS DOWN STAYS DOWN: the change is still announced, and the read it causes is the one
      // that fails — which is how a page with no socket learns its app went away. AND ONE THE TEST IS
      // HOLDING STAYS HELD (`hold`): that is how changes are put inside one read's flight, and a `changed`
      // that answered them as they arrived would measure a sequence instead of a burst.
      if (app.up !== false && app.up !== "pending") app.up = true;
      if (show !== undefined) app.show = show as Record<string, unknown>;
      const detail: { parts?: string[]; rev?: number | null } = {};
      if (parts !== undefined) detail.parts = parts;
      if (rev !== undefined) detail.rev = rev === null ? null : (rev ?? app.rev);
      listeners["loom/app-changed"]?.({ detail });
      await settle();
    },
    /** AN ANSWER PLACED for the NEXT request that is none of the defaults — a refusal, a scroll, one level. */
    async answers(frame: Record<string, unknown>) {
      app.next = frame;
      await settle();
    },
    /** THE ANSWER TO WHAT THE APP IS HOLDING — the save, or a read kept in flight. */
    async reply(frame: Record<string, unknown>) {
      answerHeld(frame);
      await settle();
    },
    /** THE APP HAS NOT ANSWERED YET: a request stays in flight, which is the page's "reading" state. */
    hold() {
      app.up = "pending";
    },
    /** THE APP IS GONE: every request from here on fails, in these words. */
    drop(why = "the viewer's server is not answering") {
      app.up = false;
      app.why = why;
    },
    /** Every heading the page scrolled to, in order — `#view.querySelector` answered, not invented. */
    scrolled,
    /** The human typing into the editor. The draft is kept 300ms after the last keystroke, so time moves. */
    type: (text: string) => {
      ed.text = text;
      hooks!.changed();
      clock.advance(300);
    },
    cmdS: () => hooks!.save(),
    click: async (id: string) => {
      const node = el(id);
      if (node.onclick) {
        node.onclick();
      } else {
        // A DELEGATED LISTENER — the crumb's segments. The press lands on the DEEPEST segment the node
        // drew: the folder the file sits in is the one a person's press reaches last.
        const fn = node.listeners && node.listeners.click;
        assert(fn, "no click handler on #" + id);
        const segs = node.children.filter((c) => c.getAttribute("data-path") !== null);
        fn({ target: segs.length ? segs[segs.length - 1] : node });
      }
      await settle();
    },
    /** The inline question's buttons, by label. */
    bar: () => el("bar").children.slice(1).map((b) => b.textContent),
    answer: async (label: string) => {
      const b = el("bar").children.find((c) => c.textContent === label);
      assert(b, "no " + label + " in the bar: " + JSON.stringify(p.bar()));
      b.onclick!();
      await settle();
    },
    location: loc,
    /** Every message this page posted to its PARENT — the panel — in order. */
    posted,
    /**
     * A CLICK AT A NODE, the way the page hears one: its own listener on the window, a target the browser
     * would give it, and a `preventDefault` that RECORDS. A page that registered no click listener at all
     * — every anchor was the browser's, before the markdown-link fix — fails here rather than at the next
     * assertion, which is the honest place for it.
     */
    clickOn: async (target: El): Promise<boolean> => {
      const fn = listeners.click;
      assert(fn, "the page registered no click listener");
      let prevented = false;
      fn({ target, preventDefault: () => void (prevented = true) });
      await settle();
      return prevented;
    },
    mode: () => (body.classes.has("editing") ? "edit" : "view"),
    /** The browser's own history, as this page used it: the entries, where it is, and a real Back. */
    history,
    /** THE PAGE'S OWN ANSWER about its walk (`globalThis.loomViewer.history()`), not a rig's guess. */
    probe: (): Record<string, unknown> | null =>
      (globals as { loomViewer?: { history?: () => Record<string, unknown> } }).loomViewer
        ?.history?.() ?? null,
  };
  return p;
}

const TS = {
  kind: "code",
  path: "/w/src/a.ts",
  display: "src/a.ts",
  text: "let a = 1;\n",
  hash: "h1",
  bytes: 11,
  lines: 1,
  editable: true,
  noEdit: "",
  line: null,
  by: "agent",
};

Deno.test("viewer page: text and markdown SOFT-wrap in the editor; code does not; the text is untouched", async () => {
  // The REAL code.js and bundle, not the rig's fake: what matters is the state CodeMirror is given. Its
  // lineWrapping is a content attribute (class cm-lineWrapping = white-space: pre-wrap), read back here
  // from the facet itself, so neither dropping the extension nor misjudging a file survives.
  // THE BUILT PAIR, deliberately: these two files are what a browser loads, and importing them is how this
  // test also proves the artifact is a module graph that resolves (the build asserts the specifiers, this
  // runs them).
  const code = await import(LIB + "assets/code.js");
  const cm = await import(LIB + "assets/codemirror.js");
  const hooks = { changed: () => {}, save: () => {} };
  const line = "word ".repeat(80).trim(); // 399 characters, no newline
  const wrapped = (path: string, on: boolean) => {
    const state = cm.EditorState.create({
      doc: line,
      extensions: code.editorExtensions(path, on, hooks, new cm.Compartment()),
    });
    assertEquals(state.doc.toString(), line, "the document is not the text for " + path);
    return state.facet(cm.EditorView.contentAttributes)
      .some((a: Record<string, unknown>) =>
        String(a.class ?? "").split(" ").includes("cm-lineWrapping")
      );
  };
  for (
    const path of ["/w/notes.md", "/w/README.markdown", "/w/a.txt", "/w/server.log", "/w/LICENSE"]
  ) {
    assert(wrapped(path, true), path + " does not wrap in EDIT mode");
    assert(
      wrapped(path, false),
      path + " does not wrap in view (a .txt must look the same in both)",
    );
  }
  for (
    const path of ["/w/src/demo.ts", "/w/data.json", "/w/tool.py", "/w/run.sh", "/w/page.html"]
  ) {
    assert(!wrapped(path, true), path + " is code and wraps in edit mode");
    assert(!wrapped(path, false), path + " is code and wraps in view mode");
  }
});

Deno.test("viewer page: a PDF and an image never import CodeMirror, and offer no Edit", async () => {
  const p = await runPage();
  await p.up({
    ...TS,
    kind: "pdf",
    asset: "doc.pdf",
    mime: "application/pdf",
    text: "",
    editable: false,
  });
  assertEquals(p.counts.imports, 0, "a PDF imported code.js — the 735 KB bundle");
  assert(
    p.el("pdf").classes.has("on") && p.el("pdf").attrs.src.startsWith("doc.pdf?v="),
    JSON.stringify(p.el("pdf")),
  );
  assert(!p.body.classes.has("can-edit"), "a PDF offers Edit");
  await p.changed({
    ...TS,
    kind: "image",
    asset: "img.png",
    mime: "image/png",
    text: "",
    editable: false,
  });
  assertEquals(p.counts.imports, 0, "an image imported code.js");
  assert(p.el("img").classes.has("on") && !p.el("pdf").classes.has("on"));
  // POSITIVE CONTROL: the same rig, a text file, and the import happens — once, however many files.
  await p.changed(TS);
  await p.changed({ ...TS, hash: "h2" });
  assertEquals([p.counts.imports, p.ed.loads], [1, 2]);
});

Deno.test("viewer page: Refresh reads the file again at once, and is offered only where Edit is", async () => {
  const p = await runPage();
  await p.up(TS);
  assertEquals(p.mode(), "view");
  assert(p.body.classes.has("can-edit"), "a text file must offer both controls");
  await p.click("refresh");
  assertEquals(
    p.lastSent("reload") !== undefined,
    true,
    "a clean page must ask for the file again at once: it holds nothing unsaved",
  );
  // THE OTHER HALF OF THE SAME RULE, and the reason the dirty branch in `refreshFromDisk` is a GUARD and
  // not a path: the button is drawn only where the page is clean (`can-edit:not(.editing)`), and every way
  // back to view is clean, so a dirty page never has this button to press. A file nobody can edit (a PDF,
  // an image) has neither control — the browser's own reload is the answer there.
  await p.changed({ ...TS, kind: "pdf", mime: "application/pdf", text: "", editable: false });
  assert(!p.body.classes.has("can-edit"), "a PDF offered the refresh control");
});

Deno.test("viewer page: view is the default; Edit makes the SAME editor editable; Save writes and returns", async () => {
  const p = await runPage();
  await p.up(TS);
  assertEquals([p.mode(), p.ed.editable, p.ed.text], ["view", false, "let a = 1;\n"]);
  assert(p.body.classes.has("can-edit") && p.body.classes.has("cm"));
  // Typing into a read-only view is not an edit (CodeMirror refuses it; the page must not count it either).
  await p.click("edit");
  assertEquals([p.mode(), p.ed.editable], ["edit", true]);
  p.type("let a = 2;\n");
  assertEquals([p.el("mark").textContent, p.document.title], ["●", "viewer • a.ts*"]);
  assert(p.body.classes.has("dirty"));
  assertEquals(p.lastSent("dirty"), undefined, "nothing is reported to the server per keystroke");
  // THE DRAFT, under the per-app prefix — never loombot's own `loom.` — beside the kept read, which
  // is the page's other resident (card t20261025-061113-3784).
  assertEquals([...p.store.keys()].sort(), [
    "app:w1:viewer:draft:/w/src/a.ts",
    "app:w1:viewer:read",
  ]);
  await p.click("save");
  const s = p.lastSent("save")!;
  assertEquals([s.path, s.text, s.base, s.force, s.done], [
    "/w/src/a.ts",
    "let a = 2;\n",
    "h1",
    false,
    true,
  ]);
  assertEquals(p.mode(), "edit", "left edit mode before the app said the write landed");
  await p.reply({ action: "saved", data: { path: s.path, hash: "h2", bytes: 11, lines: 1 } });
  assertEquals([p.mode(), p.ed.editable, p.el("mark").textContent, p.document.title], [
    "view",
    false,
    "",
    "viewer • a.ts",
  ]);
  assertEquals(
    [...p.store.keys()].filter((k) => k.includes(":draft:")),
    [],
    "the draft outlived the save",
  );
  // The next edit is based on what was just written.
  await p.click("edit");
  p.type("let a = 3;\n");
  p.cmdS();
  assertEquals(p.lastSent("save")!.base, "h2");
});

Deno.test("viewer page: Cmd/Ctrl-S saves and STAYS in edit mode", async () => {
  const p = await runPage();
  await p.up(TS);
  p.cmdS();
  assertEquals(p.lastSent("save"), undefined, "Cmd-S in VIEW mode saved something");
  await p.click("edit");
  p.type("let a = 5;\n");
  p.cmdS();
  const s = p.lastSent("save")!;
  assertEquals([s.text, s.done], ["let a = 5;\n", false]);
  await p.reply({ action: "saved", data: { path: s.path, hash: "h5", bytes: 11, lines: 1 } });
  assertEquals([p.mode(), p.ed.editable, p.body.classes.has("dirty")], ["edit", true, false]);
  // The header's Cmd-S (editor not focused) is the same save — and the browser's "save page" is prevented.
  let prevented = false;
  p.type("let a = 6;\n");
  p.listeners.keydown({ metaKey: true, key: "s", preventDefault: () => (prevented = true) });
  assert(prevented);
});

Deno.test("viewer page: Cancel leaves at once when clean, and ASKS inline when there are changes", async () => {
  const p = await runPage();
  await p.up(TS);
  await p.click("edit");
  await p.click("cancel");
  assertEquals(p.mode(), "view");
  await p.click("edit");
  p.type("unsaved\n");
  await p.click("cancel");
  // NEVER A SILENT DISCARD: still editing, text intact, and a question with both answers.
  assertEquals([p.mode(), p.ed.text], ["edit", "unsaved\n"]);
  assert(p.el("bar").classes.has("on"));
  assertEquals(p.bar(), ["Discard changes", "Keep editing"]);
  await p.answer("Keep editing");
  assertEquals([p.mode(), p.ed.text, p.el("bar").classes.has("on")], ["edit", "unsaved\n", false]);
  await p.click("cancel");
  await p.answer("Discard changes");
  assertEquals([p.mode(), p.ed.text, p.body.classes.has("dirty")], ["view", "let a = 1;\n", false]);
  assertEquals(p.lastSent("dirty"), undefined, "and nothing is reported to the server either way");
  assertEquals(p.lastSent("save"), undefined, "Cancel saved");
});

Deno.test("viewer page: markdown views RENDERED, edits the SOURCE, and Save shows the new rendering", async () => {
  const p = await runPage();
  await p.up({
    ...TS,
    kind: "markdown",
    path: "/w/r.md",
    display: "r.md",
    text: "# A\n",
    html: "<h1>A</h1>",
  });
  assertEquals([p.mode(), p.el("view").innerHTML, p.el("view").style.display], [
    "view",
    "<h1>A</h1>",
    "",
  ]);
  assert(!p.body.classes.has("cm"), "markdown's view mode shows the editor");
  assertEquals(p.fenced, ["<h1>A</h1>"], "fences were not handed to CodeMirror's highlighter");
  await p.click("edit");
  assert(p.body.classes.has("cm") && p.el("view").style.display === "none");
  assertEquals(p.ed.text, "# A\n");
  p.type("# B\n");
  await p.click("save");
  const s = p.lastSent("save")!;
  await p.reply({
    action: "saved",
    data: { path: s.path, hash: "h9", bytes: 4, lines: 1, html: "<h1>B</h1>" },
  });
  assertEquals([p.mode(), p.el("view").innerHTML, p.el("view").style.display], [
    "view",
    "<h1>B</h1>",
    "",
  ]);
  assert(!p.body.classes.has("cm"));
});

/**
 * **A RE-READ OF THE FILE ALREADY BEING EDITED DOES NOT CLOSE THE EDITOR** (Xiaohu, on loom 0.3.4: 我打开file
 * viewer。点击edit，切换其他程序。重新回到浏览器，发现edit状态没了，退回到了read状态). The page re-reads once when it is
 * looked at again (its own `visibilitychange`), the answer is the SAME file it already had on show, and a
 * draw returns to view - so an editor nobody had closed was replaced by the rendering. Measured in a real
 * Chrome at 1280x800 and 390x844 in `test/browser-test/viewer_edit_survives_a_switch.ts`, where the frame's
 * DOCUMENT is the same one before and after (so nothing had reloaded) and this is the line that reset it.
 *
 * THE CONTROL IS THE SECOND HALF AND IT IS NOT DECORATION: a draw of a DIFFERENT file still comes back to
 * view, because an editor must not be left open over a file the person did not open it on.
 * Mutant: app.js back to an unconditional `setMode("view")` fails the first assertEquals.
 */
Deno.test("viewer page: a re-read of the file being edited keeps the editor; a different file does not", async () => {
  const p = await runPage();
  const MD = {
    ...TS,
    kind: "markdown",
    path: "/w/r.md",
    display: "r.md",
    text: "# A\n",
    html: "<h1>A</h1>",
  };
  await p.up(MD);
  await p.click("edit");
  assertEquals([p.mode(), p.ed.text], ["edit", "# A\n"]);
  // THE FRAME THE APP HAS ON SHOW, ARRIVING AGAIN — which is what the page's own re-read is answered with.
  await p.changed({ ...MD });
  assertEquals(
    [p.mode(), p.ed.text, p.el("view").style.display, p.body.classes.has("dirty")],
    ["edit", "# A\n", "none", false],
    "a re-read of the same file closed the editor",
  );
  // AND THE SAME BYTES THAT MOVED UNDER IT: still editing, and now DIRTY, so Cancel asks instead of
  // discarding the person's text in silence.
  await p.changed({ ...MD, text: "# A2\n", html: "<h1>A2</h1>", hash: "h2" });
  assertEquals(
    [p.mode(), p.ed.text, p.body.classes.has("dirty"), p.el("mark").textContent],
    ["edit", "# A\n", true, "●"],
    "a file that changed under an open editor must leave the buffer alone and say it is unsaved",
  );
  // THE CONTROL, AND IT NEEDS A CLEAN BUFFER TO BE A READING AT ALL: `dirty` is what gates every re-read
  // (rule 6), so a change pushed at a page holding unsaved text is DEFERRED - `p.changed` above would not
  // have drawn the other file either, and a control written against it would have agreed with any story.
  // Cancel asks (the ● above), discarding restores what the app last served, and the page is clean again.
  await p.click("cancel");
  assertEquals(p.bar(), ["Discard changes", "Keep editing"]);
  await p.answer("Discard changes");
  assertEquals([p.mode(), p.ed.text], ["view", "# A2\n"]);
  await p.click("edit");
  await p.changed({
    ...MD,
    path: "/w/s.md",
    display: "s.md",
    text: "# S\n",
    html: "<h1>S</h1>",
    hash: "h3",
  });
  assertEquals(
    [p.mode(), p.el("view").style.display, p.el("view").innerHTML],
    ["view", "", "<h1>S</h1>"],
    "a different file must come back to the view, not keep an editor open over it",
  );
});

/**
 * **WHY AN EDIT CANNOT HAPPEN IS ON THE PAGE, IN EVERY CASE THAT HAS A REASON** — including read-only, which
 * used to say NOTHING ("no Edit button is enough", Xiaohu 2026-10-01). THAT RULE DIED WITH THE BUTTON: the
 * Edit item is inside a CLOSED menu now, so its absence cannot be read off the header and the meta group's
 * `noedit` line is what carries the meaning (card t20261020-181818-5573: "check it is there in every
 * read-only case, not just the two today's button covered"). The item itself is drawn DISABLED instead of
 * being taken away: `paint` sets `disabled` on all four rows of the menu.
 * Mutant: app.js back to `d.readonly ? "" : d.noEdit || ""` fails the first assertEquals.
 */
Deno.test("viewer page: read-only and not-editable both say WHY, the Edit item is disabled, and neither edits", async () => {
  const p = await runPage();
  const ro = "read-only: the agent showed this file with readonly, so it is not for editing here.";
  await p.up({ ...TS, editable: false, noEdit: ro, readonly: true });
  assert(!p.body.classes.has("can-edit"), "read-only offers no Edit");
  assertEquals(
    p.el("noedit").textContent,
    ro,
    "read-only says why: inside a closed menu the disabled item cannot",
  );
  assertEquals(p.el("edit").disabled, true, "and the Edit item says it too, by being disabled");
  assertEquals(
    p.el("refresh").disabled,
    true,
    "as does Refresh: it re-reads a file it may not edit",
  );
  await p.click("edit");
  assertEquals([p.mode(), p.ed.editable], ["view", false]);

  const big = "not editable: the file is 3.0 MiB and the cap is 2.0 MiB";
  await p.changed({ ...TS, editable: false, noEdit: big, readonly: false });
  assert(!p.body.classes.has("can-edit"));
  assertEquals(p.el("noedit").textContent, big, "a file that cannot be edited still says why");
  await p.click("edit");
  assertEquals([p.mode(), p.ed.editable], ["view", false]);
});

Deno.test("viewer page: a conflict OFFERS reload or overwrite; another tab's reload never replaces edits", async () => {
  const p = await runPage();
  await p.up(TS);
  await p.click("edit");
  p.type("mine\n");
  await p.click("save");
  await p.reply({
    action: "save_refused",
    data: { conflict: true, reason: "src/a.ts changed on disk since you opened it" },
  });
  assertEquals([p.mode(), p.ed.text], ["edit", "mine\n"]);
  assertEquals(p.bar(), ["Reload from disk", "Overwrite", "Keep editing"]);
  // OFFERED, NOT DECIDED: nothing is sent until the human answers.
  assertEquals(
    p.sent.filter((f) => f.event === "save").length,
    1,
    "the page saved again on its own",
  );
  await p.answer("Overwrite");
  const o = p.lastSent("save")!;
  assertEquals([o.force, o.done, o.text], [true, true, "mine\n"]);
  // A CHANGE WHILE THE BUFFER IS UNSAVED IS NOT APPLIED TO IT — another page's save, another page's reload
  // and the agent's `show` all arrive as the same one message now, so the buffer stays whatever moved.
  await p.changed({ ...TS, text: "theirs\n" });
  assertEquals([p.mode(), p.ed.text], ["edit", "mine\n"]);
});

/**
 * A CHANGE THAT LANDS WHILE THIS PAGE IS MID-EDIT: KEPT, ANNOUNCED, AND APPLIED AT THE HUMAN'S PACE
 * (2026-10-20).
 *
 * The server no longer refuses the agent's `show` because this page holds unsaved work — it cannot, that is
 * a page's own state and it gates nothing (README.md, the page contract, rule 6) — so the PAGE is where the
 * buffer is defended. THREE THINGS ARE PINNED, and they are the whole of the page half: the BUFFER STAYS
 * (the app's copy of the file is on disk, so drawing it would drop what the person typed); the PAGE SAYS a
 * change is waiting; and the change OPENS when the buffer is resolved — the Save button, or Cancel — never
 * while the person is still editing, and never in silence.
 *
 * **WHAT THIS CAN NO LONGER SAY, AND WHY** (card t20261024-022904-fb60): the sentence used to NAME the file
 * ("the agent showed src/b.ts"), because the frame that landed carried it. A change is a RE-READ now and
 * the page does not read while it is editing, so there is no name to give; what is on the page is the fact
 * that something is waiting, and the file arrives when the buffer is resolved — the assertion below is that
 * sentence, and the one after it is the file. This is a LOSS and it is named rather than papered over: the
 * two states a person must be able to tell apart are still told apart (waiting, and drawn).
 */
Deno.test("viewer page: a change that lands mid-edit is KEPT and announced, and opens when the buffer is resolved", async () => {
  const p = await runPage();
  await p.up(TS);
  await p.click("edit");
  p.type("mine\n");
  const other = {
    ...TS,
    path: "/w/src/b.ts",
    display: "src/b.ts",
    text: "let b = 2;\n",
    hash: "h2",
  };
  await p.changed(other);
  // THE BUFFER IS STILL HERE, in edit mode, and the page is still on the file that was open.
  assertEquals(
    [p.mode(), p.ed.text, p.el("path").textContent],
    ["edit", "mine\n", "src"],
    "a change was drawn over unsaved work",
  );
  // THE PAGE SAYS SO, in the one line it says things in: a change is waiting, and what happened to the
  // unsaved edits. Which words carry that is copy.
  assert(p.el("status").textContent.trim() !== "", "the page says a change is waiting");
  // AND IT DID NOT READ WHILE THE PERSON WAS TYPING: the page is the one that holds the buffer, so the
  // request it does not make is the whole of how the edit survives.
  assertEquals(
    p.sent.filter((f) => f.event === "ready").length,
    1,
    "a read was made while the buffer was unsaved",
  );
  // THE HUMAN'S PACE IS THE SAVE BUTTON: it lands, the page is back in view mode, and the waiting file opens.
  await p.click("save");
  const s = p.lastSent("save")!;
  await p.reply({ action: "saved", data: { path: s.path, hash: "h3", bytes: 11, lines: 1 } });
  assertEquals(
    [p.mode(), p.el("path").textContent, p.ed.text],
    ["view", "src", "let b = 2;\n"],
    "the waiting file did not open when the buffer was resolved",
  );
});

Deno.test("viewer page: Ctrl-S does not open the waiting file — the page says it is still waiting", async () => {
  const p = await runPage();
  await p.up(TS);
  await p.click("edit");
  p.type("mine\n");
  await p.changed({
    ...TS,
    path: "/w/src/b.ts",
    display: "src/b.ts",
    text: "let b = 2;\n",
    hash: "h2",
  });
  // CMD/CTRL-S SAVES AND STAYS (the mid-edit habit), so it is NOT the human being done: the file the agent
  // showed must not be pulled out from under an editor that is still open.
  p.cmdS();
  const s = p.lastSent("save")!;
  await p.reply({ action: "saved", data: { path: s.path, hash: "h3", bytes: 11, lines: 1 } });
  assertEquals(
    [p.mode(), p.el("path").textContent, p.ed.text],
    ["edit", "src", "mine\n"],
    "a save that stays in edit mode opened the agent's file",
  );
  // AND THE SAVE'S OWN SENTENCE REPEATS WHAT IS WAITING, because it replaced the notice that said it.
  assertStringIncludes(
    p.el("status").textContent,
    "the change that is waiting from the viewer still is",
  );
  // CANCEL IS THE OTHER WAY OUT — with nothing to lose here, it leaves at once and opens it.
  await p.click("cancel");
  assertEquals(
    [p.mode(), p.el("path").textContent, p.ed.text],
    ["view", "src", "let b = 2;\n"],
    "leaving edit mode did not open the waiting file",
  );
});

/**
 * A CHANGE THAT NAMES THE SAME FILE IS STILL A CHANGE, AND THE PAGE CANNOT TELL WITHOUT READING.
 *
 * This test used to be "a show of the SAME file is not a change to apply — the buffer stays, nothing
 * waits", and that distinction was computed FROM THE PUSHED FRAME: `d.path === cur.path` said so. A change
 * is a re-read now and the page does not read while it is editing, so there is no path to compare and
 * NOTHING WAITS is no longer knowable at that moment. What replaced it: the buffer is kept either way, the
 * page says ONE sentence either way, and the read that settles it happens when the buffer is resolved —
 * which is the honest shape, because a page that guessed "same file, nothing to do" would be wrong the one
 * time another tab had saved different text.
 */
Deno.test("viewer page: a change that names the SAME file still waits for the buffer", async () => {
  const p = await runPage();
  await p.up(TS);
  await p.click("edit");
  p.type("mine\n");
  await p.changed({ ...TS, text: "theirs\n" });
  assertEquals([p.mode(), p.ed.text], ["edit", "mine\n"]);
  assert(p.el("status").textContent.trim() !== "", "the page says a change is waiting");
  await p.click("save");
  const s = p.lastSent("save")!;
  await p.reply({ action: "saved", data: { path: s.path, hash: "h3", bytes: 11, lines: 1 } });
  // NOTHING WAS WAITING TO BE *APPLIED* — the app still has this file — and the page, now clean, shows what
  // the app has: the same file, with the text another page wrote.
  assertEquals([p.mode(), p.el("path").textContent, p.ed.text], ["view", "src", "theirs\n"]);
});

Deno.test("viewer page: a draft left by a closed panel is OFFERED back, on the base it was made on", async () => {
  const p = await runPage();
  p.store.set(
    "app:w1:viewer:draft:/w/src/a.ts",
    JSON.stringify({ base: "h0", text: "draft\n", at: 1 }),
  );
  await p.up(TS);
  assertEquals(p.bar(), ["Restore", "Discard"]);
  await p.answer("Restore");
  assertEquals([p.mode(), p.ed.text, p.body.classes.has("dirty")], ["edit", "draft\n", true]);
  await p.click("save");
  assertEquals(
    p.lastSent("save")!.base,
    "h0",
    "a restored draft saves on the hash it was made against",
  );
});

/**
 * THE EDIT HEADER IS SAVE AND CANCEL, NOTHING ELSE (Xiaohu, 2026-09-29: it was too busy). No hint line —
 * Cmd/Ctrl-S lives in Save's title — and no Close: Close is a view-mode button. The fake DOM has no CSS, so
 * the hiding is asserted as the rule in index.html; real Chrome measured it (the probe in the report).
 */
Deno.test("viewer page: edit mode shows only Save and Cancel — no hint line, Close hidden, Cmd/Ctrl-S in Save's title", async () => {
  const own = await ownCss(LIB + "src/index.html");
  const page = own.html;
  const save = /<button[^>]*id="save"[^>]*>/.exec(page);
  assert(save, "no Save button in index.html");
  assertStringIncludes(save[0], "Cmd/Ctrl-S saves and keeps editing");
  // STRONGER THAN HIDING CLOSE: WHILE EDITING THE MENU IS NOT ON SCREEN AT ALL (card
  // t20261020-181818-5573). Close, Back, Refresh and Edit are its four rows, so one rule takes the lot —
  // and no row of it can look available while somebody is typing. Save and Cancel are what takes its place.
  assert(
    /body\.editing #menu\s*\{\s*display:\s*none;?\s*\}/.test(own.sheet),
    "index.html must take the menu off screen while editing",
  );
  assert(
    /body\.editing #save,[\s\S]{0,40}body\.editing #cancel\s*\{\s*display:\s*inline-block;?\s*\}/
      .test(own.sheet),
    "and Save and Cancel are what the strip holds in edit mode",
  );

  // ONE GROUP, so they wrap together: measured at 390x844 without it, Cancel fell to a row of its own.
  const actions = /<span id="actions"[^>]*>([\s\S]*?)<\/span>/.exec(page);
  assert(actions, "the header buttons must sit in one #actions group");
  for (const id of ["edit", "save", "cancel", "close"]) {
    assertStringIncludes(actions[1], 'id="' + id + '"');
  }
  const p = await runPage();
  await p.up(TS);
  // AN AGENT SHOW SAYS NOTHING IN THE HEADER (Xiaohu, 2026-10-15: "为什么有个 shown by the agent？删掉").
  // The status span belongs to the link click, the refusals and the save notice; a file arriving is the
  // whole message. `#meta > span:empty { display: none }` is what keeps the empty span off the row.
  assertEquals(
    p.el("status").textContent,
    "",
    "a file arriving writes no status line",
  );
  await p.click("edit");
  assertEquals(
    [p.mode(), p.el("status").textContent],
    ["edit", ""],
    "no editing hint in the header",
  );
});

/**
 * THE HEADER IS TWO ROWS ON A PHONE (asked for 2026-10-01, with a screenshot of the four it took: the file
 * name wrapped to two lines, the meta line had a row of its own, and the buttons fell to a third).
 *
 * The fake DOM has no CSS, so the THREE changes are asserted on the source, and a sibling measurement in
 * real Chrome (the same day, 390x844, status line on screen) says what they bought: 123px of header against
 * 90, the path on one line cut at the LEFT (its first character 102px to the left of the box, its last one
 * inside it) against 43px of wrapped path, and the meta beside the buttons instead of above them.
 */
Deno.test("viewer page: the path is one line cut at the left, and the CRUMB's row drops below it, never a thin column", async () => {
  const page = await Deno.readTextFile(LIB + "src/index.html");

  // ONE LINE, CUT AT THE START. direction:rtl is the whole trick -- the line is laid out from the right, so
  // what overflows is the LEFT, and text-overflow draws there; text-align:left keeps a short path at the
  // left edge, where it has always been.
  /** The body of one CSS rule in the page's own <style>, as written. NO REGEX: this test's first version
   * carried its backslashes through a payload and arrived with them eaten (the assertion failed for a reason
   * that had nothing to do with the page), and an assertion nobody can type twice is not worth the economy. */
  // THE RULES ARE THE SHEET THE PAGE LINKS (src/viewer.css), read as written: the page's own CSS is a source
  // FILE now, and the selector text here is the HAND-WRITTEN spelling, not the minified one.
  const sheet = (await ownCss(LIB + "src/index.html")).sheet;
  const ruleBody = (sel: string): string => {
    const at = sheet.indexOf(sel + " {");
    assert(at > 0, "no " + sel + " rule in " + "src/viewer.css");
    return sheet.slice(at, sheet.indexOf("}", at));
  };
  /** THE FIRST ROW IS ONE GROUP — title, path, the one menu button — and it takes the whole line, so the
   * CRUMB's row is the one UNDER it. `flex: 1 0 100%` and `max-width: 100%` are what that row is made of,
   * and they moved here from `#path` when the title joined it (card t20261020-181818-5573). */
  const headCss = ruleBody("#head1");
  for (const decl of ["display: flex;", "flex: 1 0 100%;", "max-width: 100%;", "min-width: 0;"]) {
    assertStringIncludes(headCss, decl, "#head1 needs " + decl);
  }
  const pathCss = ruleBody("#path");
  for (
    const decl of [
      "white-space: nowrap;",
      "overflow: hidden;",
      "text-overflow: ellipsis;",
      "direction: rtl;",
      "text-align: left;",
      // THE SPAN THAT GIVES WAY: the title keeps its width, the path shrinks and ellipses, and the one menu
      // button is never pushed off the row by a long path.
      "flex: 1 1 0;",
    ]
  ) {
    assertStringIncludes(pathCss, decl, "#path needs " + decl);
  }
  assertStringIncludes(ruleBody("#title"), "font-weight: 600;", "the TITLE is what is emphasised");
  assertStringIncludes(ruleBody("#title"), "text-overflow: ellipsis;");

  // **THE FIRST ROW, AS MARKUP ORDER**: mark, title, path, and the menu group — then the META GROUP under
  // it, holding THE CRUMB, the status and the no-edit reason. "Left of" is markup order in a flex row, so
  // this is how the header's two rows are asserted without a browser.
  const order = [
    "head1",
    "mark",
    "title",
    "path",
    "actions",
    "menu",
    "meta",
    "crumb",
    "status",
    "noedit",
  ]
    .map((id) => page.indexOf('id="' + id + '"'));
  assert(
    order.every((v) => v > 0),
    "every header element has to be there: " + JSON.stringify(order),
  );
  assert(
    order.every((v, i) => i === 0 || v > order[i - 1]),
    "title row first, then the meta group: " + JSON.stringify(order),
  );
  assert(
    page.indexOf('id="meta"') < page.indexOf("</header>"),
    "the crumb's row is the last thing in the header",
  );
  assert(
    page.indexOf('id="menu"') < page.indexOf('id="meta"'),
    "the one menu button is on the title row, not beside the crumb",
  );

  // NEVER A THIN COLUMN (Xiaohu, 2026-10-01: a long path in a wide panel squeezed the meta line to two words
  // a line). The group's floor is its MIN-CONTENT width — min-width left at auto, no "min-width: 0" — so a
  // row that cannot hold it pushes the group under the path. flex-basis 0 keeps the status (which wraps
  // inside the group) out of that decision, and the crumb's own min-width: 0 is what keeps that floor from
  // being the whole chain.
  // Measured in real Chrome (viewerhdr2_probe.js): 1-line meta in every wide state, header 45-97px where the
  // old rule reached 411px for a long read-only path in the 420px panel.
  const metaCss = ruleBody("#meta");
  for (const decl of ["display: flex;", "flex-wrap: wrap;", "flex: 1 1 0;"]) {
    assertStringIncludes(metaCss, decl, "#meta needs " + decl);
  }
  assert(!metaCss.includes("min-width: 0"), "#meta must not drop its floor: " + metaCss);
  // THE CRUMB'S RULE, the same shape the facts line's rule had (2026-10-29): ONE LINE, and it gives way to
  // the row rather than wrapping into a thin column — nowrap, scrolled sideways, and `min-width: 0` with a
  // non-visible overflow so its automatic minimum is zero and it can never push the status out.
  const crumbCss = ruleBody("#crumb");
  for (
    const decl of ["white-space: nowrap;", "overflow-x: auto;", "flex: 1 1 auto;", "min-width: 0;"]
  ) {
    assertStringIncludes(crumbCss, decl, "#crumb needs " + decl);
  }
  assert(!crumbCss.includes("white-space: normal"), "#crumb must never wrap: " + crumbCss);
  assertStringIncludes(ruleBody("#meta > span:empty"), "display: none;");

  // A NARROW HEADER GIVES THE ROW NO FLOOR, so the crumb and the buttons keep the row under the path
  // (measured 2026-10-15, real Chrome, 390x844, content box 366px). The 26ch floor it used to carry is
  // 219.146px, and the flex line-breaker charges the whole row for floor + buttons + the 12px gap:
  // 219.146 + 144 + 12 = 375.15 in view, 219.146 + 190.67 + 12 = 421.82 in edit, both over the 366px row, so
  // #actions was pushed onto a row of its OWN (113.16px of header against 85.08px). A container query,
  // because the panel is a slice of the window: the header is the container.
  const narrowAt = sheet.indexOf("@container (max-width: 32rem) {");
  assertStringIncludes(ruleBody("header"), "container-type: inline-size;");
  assert(narrowAt > 0, "no narrow-header container rule");
  const narrow = sheet.slice(narrowAt, sheet.indexOf("\n}", narrowAt));
  assert(
    !narrow.includes("#crumb"),
    "nothing at a narrow width rewrites the crumb's one line: " + narrow,
  );
  assertStringIncludes(narrow, "min-width: 0;");
  assert(
    !narrow.includes("min(100%, 26ch)"),
    "a floor here costs the row its buttons: " + narrow,
  );

  // THE UNSAVED MARKER rides on the TITLE now (the path line is the dim one under it, and a "(unsaved)"
  // inside an ellipsised dim path was the least readable place in the header). The DOT is what the marker
  // span is for, and it keeps its own 1ch so a long title cannot push it away.
  assertStringIncludes(ruleBody("body.dirty #title::after"), "color: var(--notice);");

  assertStringIncludes(ruleBody("#mark"), "flex: 0 0 1ch;");

  // ONE LINE, AND SEPARATED ONLY BY ITS OWN SEPARATORS (2026-10-29: this replaces the facts line's
  // non-breaking-separator rule, which went with the row). The chain is the folder names in the SERVER's
  // order with a single "/" between them, so the only place a narrow row may break is between segments --
  // and the rule above is what stops even that, by scrolling the one line instead.
  const p = await runPage();
  await p.up({ ...TS, crumbs: [{ name: "loom", path: "/w" }, { name: "src", path: "/w/src" }] });
  assertEquals(p.el("crumb").classes.has("on"), true, "the chain is the row under the path");
  assertEquals(
    p.el("crumb").children.map((c) => c.textContent),
    ["loom", "/", "src"],
    "the folder names, root first, with the one separator between them",
  );
});

/**
 * THIS PAGE IS NEVER DIRTY IN VIEW MODE, which is why its Close asks nothing. Dirty is set only while
 * editing, and each way back to view — Cancel's discard, a Save that landed — is clean. So Close (a view
 * button) sends a plain close at once.
 *
 * AND NOTHING ELSE ASKS EITHER (2026-10-20): the server used to answer a plain close with `close_refused`
 * when ANOTHER page was dirty, this page asked "Close anyway?", and `discard: true` was sent with the
 * answer. Both halves are deleted — a page's state never gates another page's action (README.md, the page
 * contract, rule 6).
 *
 * **THE `close_refused` HALF OF THIS TEST CEASED TO EXIST** (card t20261024-022904-fb60), and this is what
 * replaced it: a close is one request, and its ANSWER is the app ending itself (`player_left`), which is
 * the frame the page has always drawn as "the app is over". There is no frame that can arrive later and
 * ask a question, because a frame is only ever the answer to something this page asked. What the old test
 * held — that the page asks nothing — is asserted on the bar, and it is now asserted about the answer too.
 */
Deno.test("viewer page: dirty never survives into view mode, so Close goes at once — and the answer is the app ending", async () => {
  const p = await runPage();
  await p.up(TS);
  const closes = () => p.sent.filter((s) => s.event === "close");
  p.type("typed in view\n");
  assertEquals(
    [p.mode(), p.body.classes.has("dirty")],
    ["view", false],
    "a change in VIEW is not an edit",
  );

  await p.click("edit");
  p.type("unsaved\n");
  assert(p.body.classes.has("dirty"), "control: typing in edit mode IS dirty");
  await p.click("cancel");
  await p.answer("Discard changes");
  assertEquals(
    [p.mode(), p.body.classes.has("dirty")],
    ["view", false],
    "Cancel's way back is clean",
  );

  await p.click("edit");
  p.type("kept\n");
  await p.click("save");
  const s = p.lastSent("save")!;
  await p.reply({ action: "saved", data: { path: s.path, hash: "h2", bytes: 5, lines: 1 } });
  assertEquals(
    [p.mode(), p.body.classes.has("dirty")],
    ["view", false],
    "Save's way back is clean",
  );

  await p.click("close");
  assertEquals(closes().length, 1, "closed at once");
  assertEquals(closes()[0].data.discard, undefined, "the request is the close, and nothing else");
  assert(!p.el("bar").classes.has("on"), "and nothing was asked by the page");
  // THE ANSWER IS THE APP ENDING: dead, said on the page, and no question anywhere. The STATE is the
  // class; the sentence in the status line is the page's own copy.
  assertEquals(p.body.classes.has("dead"), true);
  assert(p.el("status").textContent.trim() !== "", "and the page says the server stopped");
  assertEquals(p.bar(), [], "the end of the app opens no question");
  assertEquals(closes().length, 1, "and the page sends nothing more");
});

Deno.test("viewer page: every request names this page, and leaving (pagehide) says NOTHING to the server", async () => {
  const p = await runPage();
  await p.up(TS);
  await p.click("edit");
  p.type("x\n");
  const id = p.pageId();
  assert(
    typeof id === "string" && id.length > 3,
    "ready carries a page id: " + JSON.stringify(p.sent[0]),
  );
  assertEquals([...new Set(p.sent.map((f) => f.data.page))], [id], "one id on every request");
  // LEAVING IS SILENT (card 1325): no per-page flag exists to clear, so pagehide sends nothing — the
  // draft in this browser's storage is the whole of what the page keeps for the next show.
  const before = p.sent.length;
  assertEquals(
    p.listeners.pagehide,
    undefined,
    "no pagehide listener at all: a page that leaves reports nothing (card 1325)",
  );
  assertEquals(p.sent.length, before, "and the page sends nothing on its own");
  assert(
    [...p.store.keys()].some((k) => k.endsWith(":draft:/w/src/a.ts")),
    "the unsaved text is still the page's draft: " + JSON.stringify([...p.store.keys()]),
  );
  const q = await runPage();
  assert(q.pageId() !== id, "a second page is a different page");
});

/**
 * A MARKDOWN LINK IS NOT A WAY OUT OF THE APP (t20261009-184950-2ba3). The markup is the server's
 * (`markdownHtml`, the same call `show` makes), the anchor is built out of that markup the way a browser
 * builds one, and the click goes to the page's own listener — so what is asserted is the whole chain.
 *
 * WHAT THE HUMAN PAYS FOR, one line each: a relative link opens the file HERE (the page asks, the server
 * answers with that file, the location does not move), a URL is opened in a TAB by the PANEL — the page asks
 * its parent (`loom/open-url`) and sends the app nothing, because a url is not the app's to open
 * (2026-11-02) — and a url the renderer refused is not sent anywhere at all.
 *
 * MUTANT: an `href` put back on a WORKSPACE PATH — or the page following one instead of asking — navigates
 * this frame inside the panel and takes the app with it. `anchorFrom` refuses that markup, and
 * `p.location.href` is the backstop under it. The url's own href is not that bug: it is `target="_blank"`,
 * and the press is handed to the panel, which opens a tab and leaves this document where it is.
 */
Deno.test("viewer page: a markdown link opens the file HERE, and nothing navigates", async () => {
  const p = await runPage();
  // ONE FILE WITH ALL THREE SHAPES OF LINK, rendered by the server exactly as `show` renders it.
  const md = markdownHtml("[b](b.md) [the spec](https://example.com/x) [x](javascript:alert)");
  await p.up({
    ...TS,
    kind: "markdown",
    path: "/w/docs/a.md",
    display: "docs/a.md",
    text: "# A\n",
    html: md,
  });
  assertEquals(p.el("view").innerHTML, md, "the page draws what the server rendered");

  const where = p.location.href;
  // A RELATIVE LINK: the page sends the href it was DRAWN with — never a path it worked out — and the
  // answer is that file, exactly as if the agent had shown it.
  await p.answers({
    action: "show",
    data: {
      ...TS,
      kind: "markdown",
      path: "/w/docs/b.md",
      display: "docs/b.md",
      text: "# B\n",
      html: markdownHtml("# B\n"),
      by: "link",
    },
  });
  assertEquals(await p.clickOn(anchorFrom(md, "b")), true, "the browser action is cancelled");
  const asked = p.lastSent("open")!;
  assertEquals(asked.href, "b.md", "the href travels as it was drawn");
  assertEquals(p.sent.filter((f) => f.event === "open").length, 1);
  assertEquals(p.location.href, where, "a click on a link is not a navigation");
  assertEquals(p.el("path").textContent, "docs", "and the linked file is on the page");
  // Said in the information line rather than as a fault: the class is the state, and it is not an error.
  assertEquals(p.el("status").className, "", "a link that opened is not a fault");
  assert(p.el("status").textContent.trim() !== "");

  // A URL IS NOT A FILE AND IS NOT THE APP'S TO OPEN: the press is cancelled here, the app is asked NOTHING,
  // and the PARENT is asked for a tab — the one document that may open a window. The panel keeps its frame,
  // which is the whole point: a url that opened in this frame would take the app with it.
  assertEquals(
    await p.clickOn(anchorFrom(md, "the spec", "url")),
    true,
    "the framed page must not follow the href",
  );
  assertEquals(p.posted, [{ type: "loom/open-url", url: "https://example.com/x" }]);
  assertEquals(
    p.sent.filter((f) => f.event === "open").length,
    1,
    "a url is never asked about: " + JSON.stringify(p.sent.map((f) => f.event)),
  );
  assertEquals(p.el("status").className, "", "a url handed to the parent is not a fault");
  assertEquals(p.location.href, where);

  // A URL THE RENDERER REFUSED IS NOT SENT AT ALL: it carries no url (data-href is empty), so the click
  // says so here rather than asking the server about an empty string.
  assertEquals(await p.clickOn(anchorFrom(md, "x")), true);
  assertEquals(p.sent.filter((f) => f.event === "open").length, 1, "nothing was sent for it");
  assertEquals(p.el("status").className, "bad", "a refused url is drawn as the fault it is");
  assertEquals(p.location.href, where, "and still nothing navigated");
});

/**
 * **A SAVE ANCHOR IS THE BROWSER'S ACT, NOT A LINK** (card t20261109-172208-f444).
 *
 * `handToBrowser` saves a file by pressing an anchor it made: `href` the blob, `download` the file's own
 * name. The listener above cancels EVERY anchor's default action in the panel's frame — the markdown-link
 * rule — and that cancellation was the save: nine megabytes arrived over `__event`, the blob was made, the
 * press was cancelled, and Chrome saved NOTHING, with no sentence either (`say("")` cleared it).
 *
 * MEASURED IN A REAL PANEL, not guessed: `test/browser-test/folder_check.ts` 7h read
 * `loomViewer.lastSave()` = 9000000 bytes while Chrome's own `Browser.downloadWillBegin` said nothing and
 * the download folder stayed empty; the same press TOP-LEVEL saved 9000000 bytes to disk, because the frame
 * branch returns before it. A probe of the real page with a three-byte blob and no viewer code in the way
 * reproduced it in an iframe and not at top level, which is what named the listener.
 *
 * MUTANT: the `download` guard taken out — this goes red, and the panel keeps the bytes in memory while the
 * human's press does nothing.
 */
Deno.test("viewer page: a save anchor is not a link — its press is the browser's", async () => {
  const p = await runPage();
  await p.up({ ...TS, kind: "code" });
  const save = fakeEl("<a>");
  save.setAttribute("href", "blob:http://127.0.0.1:1/9e0c4f");
  save.setAttribute("download", "a.ts");
  save.setAttribute("rel", "noopener");
  assertEquals(
    await p.clickOn(save),
    false,
    "the save is the browser's default action: the page must not cancel it",
  );
  assertEquals(p.posted, [], "a save asks the panel for nothing");
  assertEquals(
    p.sent.filter((f) => f.event === "open").length,
    0,
    "and the app for nothing: the bytes are already here",
  );
  // AND A URL IS STILL THE PANEL'S ACT: the guard is the save's own attribute, not a page that stopped
  // handling links — the markdown-link rule has to survive it.
  const link = fakeEl("<a>");
  link.setAttribute("href", "https://example.com/y");
  assertEquals(
    await p.clickOn(link),
    true,
    "a url is still cancelled here and handed to the panel",
  );
  assertEquals(p.posted.length, 1);
});

/**
 * THE ANCHOR A BROWSER WOULD BUILD out of the markup the server just sent: every attribute is READ OUT of
 * it, so a link that stopped carrying `data-href` — or grew an `href` on a PATH, which this sandbox WOULD
 * follow — fails here instead of being quietly supplied by the test. (`anchorFrom` is what checks the two
 * kinds; see it above.)
 */
Deno.test("viewer page: a #fragment click asks the server, and the answer scrolls THIS page to the id", async () => {
  const p = await runPage();
  // The rendering the server sends: a `#fragment` link and the two headings it could name, ids and all.
  const md = markdownHtml("[Why?](#why)\n\n# Why\n\n## Why\n");
  await p.up({
    ...TS,
    kind: "markdown",
    path: "/w/docs/a.md",
    display: "docs/a.md",
    text: "# Why\n",
    html: md,
  });
  assertEquals(p.scrolled, [], "something scrolled with no answer to scroll it");
  // A #FRAGMENT IS STILL A MESSAGE, not a page-local guess: the page sends the href it was DRAWN with,
  // exactly as for a link that names a file, and the SERVER answers with the id to scroll to.
  await p.answers({ action: "goto_anchor", data: { path: "/w/docs/a.md", anchor: "why" } });
  assertEquals(await p.clickOn(anchorFrom(md, "Why?")), true, "the browser action is cancelled");
  const asked = p.lastSent("open")!;
  assertEquals(asked.href, "#why", "the fragment travels as it was drawn");
  assertEquals(p.scrolled, ["why"], "the heading the server named is scrolled to");
  // **ANOTHER PAGE'S ANSWER CANNOT ARRIVE HERE ANY MORE** (card t20261024-022904-fb60), and that is the one
  // thing this test loses. It used to push a `goto_anchor` carrying a request id it had not sent, and assert
  // that nothing moved — a page sifting frames off a shared socket. There is no shared socket: an answer is
  // delivered to the request that asked (loombot tags it with `reply` and strips it again), which
  // `tests/app_fetch_route_test.ts` asserts at the seam. Nothing replaced it HERE because there is nothing
  // here to replace — the filtering is no longer this page's job, which is the point.
  //
  // AN ID THE RENDERING DOES NOT CARRY IS SAID, not invented — the rig answers null for it, as a browser
  // would, and #view is the only place looked in (this page's own chrome has ids of its own).
  await p.answers({
    action: "goto_anchor",
    data: { path: "/w/docs/a.md", anchor: "not-a-heading" },
  });
  await p.clickOn(anchorFrom(md, "Why?"));
  assertEquals(p.scrolled, ["why"]);
  // The fault state, and the ANCHOR it could not find -- the one value a person would have to correct.
  assertEquals(p.el("status").className, "bad");
  assertStringIncludes(p.el("status").textContent, "not-a-heading");
  // …and an answer about a file this page is not showing is ignored, like every other move it is not part of.
  await p.answers({ action: "goto_anchor", data: { path: "/w/other.md", anchor: "why-1" } });
  await p.clickOn(anchorFrom(md, "Why?"));
  assertEquals(p.scrolled, ["why"]);
});

/**
 * THE SCROLLPORT IS `main`, AND THE IDS ARE IN `#view` — the two facts a `#fragment` click rests on, held
 * here because NOTHING in this suite can see a scroll: the fake DOM below records the CALL, and a real
 * browser belongs to the rig.
 *
 * MEASURED, in real headless Chrome, 2026-10-09 (card t20261009-201706-c56d), on this page and its own
 * app.js: a rendered [to the far heading](#far) clicked, and the server answering with the `goto_anchor`
 * for the id the page minted. `main.scrollTop` went 0 -> 0 on the click ALONE and then 0 -> 3155 at the
 * 420x900 panel viewport (1727 at 1400x900, 3371 at 390x844), putting the heading 0.45px below the top of
 * main — while window.scrollY, document.scrollingElement, documentElement, body, `#view` and `#editor`
 * stayed at 0. The probe is ~/.loom/library/measuring-an-app-pages-layout-in-chrome/scrollprobe.js (a
 * variant of probe.ts beside it) and it exits 4 if any container but `main` moves.
 *
 * What THIS test can hold is the shape those numbers rest on: main is the page scroll container, `#view`
 * is not one, and the lookup is scoped to it.
 */
Deno.test("viewer page: a fragment scrolls `main` — the only scroll container in markdown view", async () => {
  // THE SHEET the page links, and THE SOURCE for the two lookups at the end: they read a statement as written, and the build's artifact
  // has neither the quotes' spacing nor the semicolon (2026-11-09).
  const appSrc = await Deno.readTextFile(LIB + "src/app.js");
  // THE SHEET THE PAGE LINKS (src/viewer.css), not a block inside the page: see tests/page_css.ts.
  const css = (await ownCss(LIB + "src/index.html")).sheet;
  // ONE LEVEL OF @media is all this sheet has, and nothing under test lives inside it — AND THE COMMENTS GO
  // FIRST: the rule parser below reads a selector as everything since the last `}`, which glues the comment
  // ABOVE a rule onto its selector (that is how a display toggle arrived looking like a scroll container).
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*\{[^}]*\}/g, "");

  const rules = [...flat.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({
    sel: m[1].trim(),
    body: m[2],
  }));
  const mainRules = rules.filter((r) => /(^|\s)main$/.test(r.sel));
  const bare = mainRules.filter((r) => r.sel === "main");
  assertEquals(bare.length, 1, "main rules: " + mainRules.map((r) => r.sel).join(" | "));
  assertStringIncludes(bare[0].body, "overflow: auto");
  assertStringIncludes(bare[0].body, "flex: 1");
  assertStringIncludes(bare[0].body, "min-height: 0");
  // EVERY main RULE THAT MAKES THE BOX IS A SCROLL CONTAINER: auto in the ordinary case, hidden in the two
  // modes whose content scrolls itself (the CodeMirror editor, the PDF). Never `visible` — which is what
  // makes main the box a heading can be scrolled to at all. There is no SCREEN TOGGLE any more (card
  // t20261026-023551-35ae): which of the two views is up is the FRAME's own kind, and main is always in
  // the layout — a `display` rule on it would be a second way to draw nothing.
  const boxRules = mainRules;
  assert(
    boxRules.length >= 1,
    "the bare main rule has to be here: " + mainRules.map((r) => r.sel).join(" | "),
  );
  for (const r of boxRules) {
    assert(
      /overflow: (auto|hidden);/.test(r.body),
      r.sel + " is not a scroll container: " + r.body.trim(),
    );
  }

  // AND NO RULE ON AN ANCESTOR OF A HEADING IS A SCROLL CONTAINER OF ITS OWN: the nearest scrollable
  // ancestor of a heading inside `#view` has to be main, or the scroll lands somewhere nobody is looking.
  const near = rules.filter((r) => /#view\b/.test(r.sel));
  assert(near.length > 0, "no #view rule at all, so this test checks nothing");
  for (const r of near) {
    assert(!/\boverflow/.test(r.body), r.sel + " sets an overflow: " + r.body.trim());
  }
  // AND WHAT THE PAGE DOES WITH THE ID THE SERVER CHECKED: looked up in the rendering, scrolled to the top
  // of the box the reader is looking at.
  assert(/\bview\.querySelector\(/.test(appSrc), "the lookup is not scoped to #view");
  assertStringIncludes(appSrc, 't.scrollIntoView({ block: "start" });');
});

/**
 * THE ANCHOR A BROWSER BUILDS out of the markup the server sent, and the markup is CHECKED BY KIND first:
 *
 *   "path"  no `href` at all — an href here is a one-way trip out of the panel (t20261009-184950-2ba3).
 *   "url"   an `href`, `target="_blank"` and `rel="noopener noreferrer"` — the tab a person expects, and
 *           `noopener` so the opened page cannot reach back into this one (2026-11-02).
 */
function anchorFrom(html: string, text: string, kind: "path" | "url" = "path"): El {
  const part = html.split("<a ").slice(1).find((t) => {
    const gt = t.indexOf(">");
    return gt >= 0 && t.slice(gt + 1).startsWith(text + "</a>");
  });
  assert(part, "no link reading " + JSON.stringify(text) + " in: " + html);
  const attrs = part.slice(0, part.indexOf(">"));
  if (kind === "path") {
    assert(
      !/\shref=/.test(" " + attrs),
      "an href on a workspace path is a one-way trip out of the panel: <a " + attrs + ">",
    );
  } else {
    assert(
      /\shref="/.test(" " + attrs) && /\starget="_blank"/.test(" " + attrs) &&
        /\srel="noopener noreferrer"/.test(" " + attrs),
      "a url must open in its own tab or not at all: <a " + attrs + ">",
    );
  }
  const a = fakeEl("<a>");
  for (const [, k, v] of attrs.matchAll(/([a-z-]+)="([^"]*)"/g)) a.setAttribute(k, v);
  return a;
}

/**
 * THE BUG (reported 2026-09-30). The page grayed itself when its socket closed and NOTHING brought it back:
 * the app says farewell as it goes and dials straight back in when it is re-registered, so the panel sat
 * gray in front of a LIVE app until somebody reloaded the tab.
 *
 * **THE PAGE HAS NO SOCKET NOW, SO WHAT IS ASSERTED IS THE LADDER** (card t20261024-022904-fb60): a request
 * that cannot be answered is SAID where a person is looking, the page grays, and — the whole of the old
 * bug — it ASKS AGAIN on its own rather than staying dead. The clock is the rig's, so the retry is a number
 * of milliseconds rather than a wait, and the app coming back needs nothing from the human.
 */
Deno.test("viewer page: an app that stops answering is RETRIED, so a re-registered app never leaves a gray panel", async () => {
  const p = await runPage();
  await p.up(TS);
  assertEquals([p.body.classes.has("dead"), p.el("path").textContent], [false, "src"]);
  p.drop("no player is connected to this app");
  await p.changed();
  assertEquals(
    p.body.classes.has("dead"),
    true,
    "an app that stopped answering is said out loud, and the page grays",
  );
  assertEquals(p.el("status").className, "bad", "a channel that is not answering is a fault");
  assertStringIncludes(p.el("status").textContent, "no player is connected to this app");
  // (That saving is impossible until it is back is the dead class plus the retry the ladder owns.)
  // AND IT ASKS AGAIN BY ITSELF: the ladder's first delay is a second, and it doubles after that.
  assertEquals(p.pending(), [1000], "nothing was scheduled to try again");
  const attempts = p.sent.filter((f) => f.event === "ready").length;
  p.advance(1000);
  await p.settle();
  assertEquals(
    p.sent.filter((f) => f.event === "ready").length,
    attempts + 1,
    "it did not ask again",
  );
  assertEquals(p.pending(), [2000], "the ladder did not back off");
  // THE APP COMES BACK, and the page is itself again with nothing to reload.
  await p.up();
  p.advance(2000);
  await p.settle();
  assertEquals(
    p.body.classes.has("dead"),
    false,
    "coming back clears the gray, with nothing to reload",
  );
  assertEquals(
    p.el("path").textContent,
    "src",
    "and the file it never threw away is on screen",
  );
  assertEquals(p.pending(), [], "and nothing is waiting to try again");
});

// ── THE FOUR STATES, TOLD APART BY WHAT A PERSON READS ───────────────────────────────────────────────
//
// **A 404 AND A 503 ARE NOT THE SAME FACT, AND THE PAGE MUST NOT DRAW THEM ALIKE.** `loombot/routes.ts`
// answers `404 no such app: <name>` when the app is not registered — which is what `stopWorker`, a crash and
// the session ending all leave — and `503` when there is a registration but nobody answered the event. The
// first is the app being OVER (nothing will ANSWER until it is started again); the second is a channel
// that is not answering (it retries, and says when). One sentence per state, and the LADDER is what proves
// which one the page thinks it is in: a pending retry cannot be drawn by a page that believes the app is gone.
// `over` IS PER CONNECTION, NOT PER FOR EVER (card t20261026-024522-fd4a): the state is what the page says
// until evidence of life arrives — an answer, the panel's announcement, a refused request's say-so — and
// each of those doors is pinned in the tests that follow this one.
Deno.test("viewer page: a 503 is NOT ANSWERING — said, retried, and the file it never threw away stays", async () => {
  const p = await runPage();
  await p.up(TS);
  app.status = 503;
  app.why = "no player is connected to this app";
  await p.changed();
  assertEquals(p.el("status").className, "bad", "a channel that is not answering is a fault");
  assertStringIncludes(p.el("status").textContent, "no player is connected to this app");
  assertEquals(p.body.classes.has("dead"), true, "a channel that is not answering grays the page");
  assertEquals(p.pending(), [1000], "a 503 is a channel to retry, so a retry is waiting");
  assertEquals(p.el("path").textContent, "src", "and the file is not lost with the channel");
});

Deno.test("viewer page: a 404 is the app being OVER — said, not retried, and no longer for ever", async () => {
  const p = await runPage();
  await p.up(TS);
  app.status = 404;
  await p.changed();
  // AN APP THAT IS OVER IS A FAULT, and the state is the class; the reload instruction is copy.
  assertEquals(p.el("status").className, "bad");
  assert(p.el("status").textContent.trim() !== "", "and the page says the server stopped");
  assertEquals(p.body.classes.has("dead"), true, "and it is drawn as a fault like any other");
  assertEquals(p.pending(), [], "an app that is over is not a channel to retry");
  // THE RESTART WINDOW CLOSES FROM THE OTHER SIDE: the app came back — the channel re-registered it — and
  // the panel's next announcement is the door. ONE read (card t20261026-024522-fd4a), and the page is
  // looking again instead of staying change-blind to an app that returned.
  app.status = 0;
  app.up = true;
  const before = p.sent.length;
  await p.changed();
  assertEquals(
    p.sent.slice(before).map((s) => s.event),
    ["ready"],
    "ONE re-read is the whole of the revival",
  );
  assertEquals(p.body.classes.has("dead"), false, "the answer un-overs the page");
  assertEquals(p.el("path").textContent, "src", "and what the app has is drawn");
  assertEquals(p.pending(), [], "and no retry is left behind");
});

Deno.test("viewer page: a 404 arriving MID-EDIT keeps the unsaved buffer, and warns it was not saved", async () => {
  const p = await runPage();
  await p.up(TS);
  await p.click("edit");
  p.type("half written\n");
  await p.settle();
  assert(p.body.classes.has("dirty"), "control: typing in edit mode is dirty");
  // THE SAVE IS THE REQUEST THAT MEETS THE 404, and it is the one a person really makes: a page holding a
  // buffer refuses to READ (rule 6), so nothing else would have asked.
  app.status = 404;
  await p.click("save");
  assertEquals(p.mode(), "edit", "the page stays in the editor it was in");
  assertEquals(p.ed.text, "half written\n", "AND THE BUFFER IS STILL THE PERSON'S");
  assertEquals(
    [p.body.classes.has("dirty"), p.el("mark").textContent],
    [true, "●"],
    "still unsaved, and still said so",
  );
  assertStringIncludes(
    p.el("status").textContent,
    "your unsaved edits are still on screen and were NOT saved",
  );
  assertEquals(p.pending(), [], "and no retry is scheduled for an app that is over");
});

/** THE LISTING'S ROW, as drawListing drew it: #list holds the heading <p>, the <ul>, and any note. */
function rowOf(p: Awaited<ReturnType<typeof runPage>>, path: string): El {
  const box = p.el("list");
  const ul = box.children.find((n) => n.getAttribute("id") === "listrows");
  assert(ul, "no listing drew at all");
  const walk = (el: El): El | null => {
    for (const n of el.children) {
      if (n.getAttribute("data-path") === path) return n;
      const deeper = walk(n);
      if (deeper) return deeper;
    }
    return null;
  };
  const row = walk(ul);
  assert(row, "no listing row drew for " + path);
  return row;
}

/** A LISTING FRAME the fake app can be told to have on show — the shape viewer_mcp.ts's listingFrame makes. */
function listingOf(
  abs: string,
  rel: string,
  entries: Record<string, unknown>[],
  extra: Record<string, unknown> = {},
) {
  return {
    kind: "listing",
    path: abs,
    display: rel,
    editable: false,
    noEdit: "",
    entries,
    more: 0,
    note: "",
    by: "agent",
    ...extra,
  };
}

Deno.test("viewer page: the revival of an app the page is over on WAITS for the buffer, like every change", async () => {
  const p = await runPage();
  await p.up(TS);
  await p.click("edit");
  p.type("half written\n");
  // THE SAVE IS THE REQUEST THAT MEETS THE 404 (the shape tonight actually made): the page goes over WITH
  // the buffer still its own — a Refresh would have dropped the draft, and that is the one thing it is for.
  app.status = 404;
  await p.click("save");
  assert(p.body.classes.has("dead"), "control: the 404 put the page over");
  assertEquals(p.ed.text, "half written\n", "and the buffer survived it, as ended() says");
  // THE APP CAME BACK, and the announcement reaches a page that is editing (rule 6): the read waits, and
  // the waiting is SAID — the revival does not get a special door past the buffer.
  app.status = 0;
  app.up = true;
  const before = p.sent.length;
  await p.changed({
    ...TS,
    path: "/w/src/b.ts",
    display: "src/b.ts",
    text: "let b = 2;\n",
    hash: "h2",
  });
  assertEquals(
    p.sent.length,
    before,
    "no read was made while the buffer was unsaved",
  );
  assertStringIncludes(p.el("status").textContent, "a change is waiting from the viewer");
  // AND IT OPENS WHEN THE BUFFER IS RESOLVED — the save lands, and the read that opens the waiting change
  // is also the one that un-overs the page.
  await p.click("save");
  const s = p.lastSent("save")!;
  await p.reply({ action: "saved", data: { path: s.path, hash: "h3", bytes: 11, lines: 1 } });
  assertEquals(
    [p.mode(), p.el("path").textContent],
    ["view", "src"],
    "the waiting change opened",
  );
  assertEquals(p.body.classes.has("dead"), false, "and the page is not over any more");
});

Deno.test("viewer page: a refused open_path says so and reads ONCE — a refusal is a refresh trigger, not silence", async () => {
  const p = await runPage();
  // A RESTART happened under this page: the life that drew this listing is gone, and the listing it drew
  // is what the page still holds. The click rides into a life that never rendered it.
  await p.up(
    listingOf("/w/src", "src", [{
      name: "b.ts",
      path: "/w/src/b.ts",
      dir: false,
      bytes: 11,
      mtime: 0,
    }]),
  );
  // THE LIFE THAT ANSWERS THE CLICK HAS NOTHING ON SHOW (a restart's state), so the refresh the refusal
  // buys draws the EMPTY frame — which is also why the sentence below survives to be asserted: the empty
  // draw, like every draw of nothing, says nothing over it.
  app.show = { kind: "empty" };
  await p.answers({
    action: "error",
    data: {
      reason:
        "refused: this path is not one the viewer showed you, so it cannot be opened here. Nothing was opened.",
      from: "open_path",
    },
  });
  const before = p.sent.length;
  await p.clickOn(rowOf(p, "/w/src/b.ts"));
  assertStringIncludes(
    p.el("status").textContent,
    "not one the viewer showed you",
    "the refusal is said where the person is looking",
  );
  assertEquals(
    p.sent.slice(before).map((s) => s.event),
    ["open_path", "ready"],
    "the refusal bought ONE re-read",
  );
  assertEquals(p.body.classes.has("dead"), false, "and the answer un-overs a page that was over");
});

// **A MARKDOWN LINK INSIDE A RENDERED LIST ITEM OPENS** — the one dead link this page had. The old click
// handler resolved a press with closest("li"), which matched a markdown list item, found no data-path, and
// returned before the link branch could run. The listing's rows are li.row, so the two can never be
// confused; this test is the press the old handler swallowed.
Deno.test("viewer page: a markdown link inside a list item opens — the rows are li.row, not any li", async () => {
  const p = await runPage();
  // THE HTML, hand-built: the point is the CLICK's resolution, not the rendering — an anchor inside a
  // list item, exactly the shape render.ts draws for a list item that carries a link.
  const md = '<ul><li>an item with <a data-href="b.md">a link</a> in it</li></ul>';
  await p.up({
    ...TS,
    kind: "markdown",
    path: "/w/a.md",
    display: "a.md",
    text: "# A\n",
    html: md,
  });
  const link = anchorFrom(md, "a link");
  const li = fakeEl("<li>");
  li.appendChild(link);
  p.el("view").appendChild(li);
  await p.clickOn(link);
  assertEquals(
    p.lastSent("open")!.href,
    "b.md",
    "the link's click reached the server, past the list item it sits in",
  );
});

// ── BACK IS THE BROWSER'S HISTORY, AND A FILE IS A PLACE TO COME BACK TO ───────────────────────────

/**
 * THE OWNER'S WALK (card t20261105-225359-8b14), in the page's own harness: three files, reached the way a
 * person reaches them (a link click's frame, and then another), and Back twice.
 *
 * WHAT WAS BROKEN, measured in real Chrome on 2026-11-05 against the old page: the two presses left the page
 * on the THIRD file both times, with Back still enabled — a private stack that could not go back to a FILE,
 * because the app checked the previous path against what the CURRENT view had rendered and refused it as a
 * stale click. And the browser's own Back was a second opinion: it left the page while the menu walked it.
 *
 * SO BOTH ARE PRESSED HERE, over the same walk: the menu's row (which is `history.back()`) and the browser's
 * own Back (a real `popstate` from the double in `runPage`). Each lands on the file it came from, the crumb
 * and the content follow, and the last press disables the row — the landing never pushed its own return.
 */
Deno.test("viewer page: three files, Back twice — the browser's Back and the menu's are ONE move", async () => {
  const file = (name: string) => ({
    ...TS,
    kind: "markdown",
    path: "/w/" + name,
    display: name,
    text: "# " + name + "\n",
    hash: "h-" + name,
    html: "<h1>" + name + "</h1><p>the body of " + name + "</p>",
    crumbs: [{ name: "w", path: "/w" }],
  });
  const p = await runPage();
  await p.up(file("a.md"));
  assertEquals(p.el("title").textContent, "a.md");
  await p.changed(file("b.md"));
  await p.changed(file("c.md"));
  assertEquals(p.el("title").textContent, "c.md");
  // THE RECORD IS THE BROWSER'S: the entry the document arrived on was REPLACED by the first view (a landing
  // never pushes its own return), and each move pushed one.
  assertEquals(p.history.entries(), ["/w/a.md", "/w/b.md", "/w/c.md"], "one entry per view");
  assertEquals(p.history.at(), 2, "and it is on the last one");

  // THE MENU'S OWN BACK — the move, the crumb and the content. The answer is placed first, because it is
  // the answer to the request the press is about to send.
  await p.answers({ action: "show", data: file("b.md") });
  await p.click("back");
  const back1 = p.lastSent("open_path")!;
  assertEquals([back1.path, back1.back], ["/w/b.md", true], "the file it came from, as a BACK");
  assertEquals(p.history.at(), 1, "one entry back, not a second opinion");
  assertEquals(p.el("title").textContent, "b.md", "the file is back on the screen");
  assertEquals(
    p.el("crumb").children.map((c) => c.textContent),
    ["w"],
    "and so is its crumb",
  );
  assertStringIncludes(p.el("view").innerHTML, "the body of b.md");
  assertEquals(p.el("back").disabled, false, "with one more file behind it");

  // AND AGAIN — this is the press that did nothing before.
  await p.answers({ action: "show", data: file("a.md") });
  await p.click("back");
  const back2 = p.lastSent("open_path")!;
  assertEquals([back2.path, back2.back], ["/w/a.md", true]);
  assertEquals(p.el("title").textContent, "a.md");
  assertStringIncludes(p.el("view").innerHTML, "the body of a.md");
  assertEquals(p.el("back").disabled, true, "the landing is the end of the walk");

  // THE BROWSER'S OWN BACK, over a second walk: the same three files, then a real popstate twice.
  await p.changed(file("b.md"));
  await p.changed(file("c.md"));
  assertEquals(p.el("back").disabled, false);
  const sent = p.sent.length;
  await p.answers({ action: "show", data: file("b.md") });
  p.history.back();
  await p.settle();
  assertEquals(
    p.sent.slice(sent).filter((s) => s.event === "open_path").map((
      s,
    ) => [s.data.path, s.data.back]),
    [["/w/b.md", true]],
    "the browser's Back is ONE open_path — not a move and a re-read",
  );
  assertEquals(p.el("title").textContent, "b.md", "the browser's Back lands where the menu's does");
  assertEquals(
    p.el("back").disabled,
    false,
    "and the row's state agrees with where the browser is",
  );
  await p.answers({ action: "show", data: file("a.md") });
  p.history.back();
  await p.settle();
  const back3 = p.lastSent("open_path")!;
  assertEquals([back3.path, back3.back], ["/w/a.md", true]);
  assertEquals(p.el("title").textContent, "a.md");
  assertEquals(p.el("back").disabled, true);
});

/**
 * THE OWNER'S PRESS (card t20261108-081151-a766), FROM THE STATE HE REACHED — a document that boots with a
 * KEPT READ (the panel closed and opened the app again, over a file), the crumb to the folder that file sits
 * in, and then the menu's Back, whose previous view IS A FILE. That is the case he reported: Back 在上一页是
 * 文件时无效.
 *
 * WHAT WAS BROKEN, and what these assertions are the shape of: memory paints the file before any fetch, so
 * `cur` is already the file when the app's own frame lands with the same path — `was === here` recorded
 * nothing, the entry the document ARRIVED on stayed unnamed, and the crumb press was then counted as the
 * document's FIRST view, a REPLACE. `past` held the file and the browser did not, so `history.back()`
 * answered with SILENCE: no popstate, no draw, and "going back…" standing on the screen for ever (the owner
 * read that sentence for a minute as "it is working").
 *
 * MUTANTS RUN AT ./ AND RED (each reverted after):
 *  1. the landing's stamp removed — `if (!landingMarked)` deleted from the `kept || was === here` branch of
 *     `draw`: the arrival entry stays unnamed, the crumb press replaces it, `history.entries()` is
 *     ["/w/src"] and the Back lands nowhere;
 *  2. `recordView`'s push turned into a replace: one entry, and the same red.
 */
Deno.test("viewer page: a fresh document over a FILE, the crumb, then Back — the owner's press lands on the file", async () => {
  const fileAt = (name: string) => ({
    ...TS,
    kind: "markdown",
    path: "/w/src/" + name,
    display: name,
    text: "# " + name + "\n",
    hash: "h-" + name,
    html: "<h1>" + name + "</h1>",
    crumbs: [{ name: "src", path: "/w/src" }],
  });
  // THE FIRST DOCUMENT reads the file, and keeps it: this is what a panel opened over a file leaves behind.
  const first = await runPage();
  await first.up(fileAt("a.md"));
  assertEquals(first.el("title").textContent, "a.md");
  // THE SECOND DOCUMENT, over the SAME store, is the panel reopened: memory's file is on the screen before
  // any answer — and the app's own frame then arrives with the path memory already shows.
  const p = await runPage("http://127.0.0.1:1/session/w1/app/viewer/", first.store);
  assertEquals(p.el("title").textContent, "a.md", "a kept read painted the file before any fetch");
  await p.up(fileAt("a.md"));
  assertEquals(
    p.history.entries(),
    ["/w/src/a.md"],
    "the entry this document ARRIVED on names the file on show — the landing is STAMPED, not skipped",
  );
  // THE CRUMB to the folder the file sits in: a MOVE, so it PUSHES. (The bug: it replaced the landing.)
  await p.answers({
    action: "show",
    data: listingOf("/w/src", "src", [], {
      crumbs: [{ name: "w", path: "/w" }, { name: "src", path: "/w/src" }],
    }),
  });
  await p.click("crumb");
  assertEquals(p.lastSent("open_path")!.path, "/w/src");
  assertEquals(
    p.history.entries(),
    ["/w/src/a.md", "/w/src"],
    "the crumb pushes — the file is still an entry behind this one",
  );
  assertEquals(p.el("title").textContent, "src");
  // AND THE BACK — the owner's press, previous view a FILE.
  await p.answers({ action: "show", data: fileAt("a.md") });
  await p.click("back");
  assertEquals(p.el("title").textContent, "a.md", "the file is back on the screen");
  assertEquals(p.lastSent("open_path")!.back, true, "as a BACK, one move, not a re-read");
  assertEquals(p.history.at(), 0, "one entry back, not a second opinion");
  assertEquals(p.el("status").textContent, "", "and the page is not still claiming it is going");
});

/**
 * A BACK THAT MOVES NOTHING MUST NOT CLAIM IT IS GOING (card t20261108-081151-a766). The row says
 * "going back…" and then presses the browser's Back; when the entry that lands names no view, or names the
 * view already on the screen, NOTHING MOVES — and the sentence must go with it rather than stand under a page
 * that is doing nothing. The popstate is fired here the way the browser fires it, because that is the event
 * the page has to answer.
 *
 * MUTANT RUN AT ./ AND RED: `say("")` dropped from either early return in `walked` leaves the sentence
 * standing, and the assertion after each one fails.
 */
Deno.test("viewer page: a popstate that lands nowhere clears the 'going back…' it cannot honour", async () => {
  const fileAt = (name: string) => ({
    ...TS,
    kind: "markdown",
    path: "/w/src/" + name,
    display: name,
    text: "# " + name + "\n",
    hash: "h-" + name,
    html: "<h1>" + name + "</h1>",
    crumbs: [{ name: "src", path: "/w/src" }],
  });
  const p = await runPage();
  await p.up(fileAt("a.md"));
  await p.changed(fileAt("b.md"));
  assertEquals(p.el("back").disabled, false, "there is a view behind this one");
  // **A BROWSER THAT REFUSES THE PUSH** — the sandbox `recordView` already has a branch for. The page keeps
  // its walk in `past` and asks the SERVER when the browser cannot take it, which is the state a press can
  // be in when the answer does not come back: the sentence is on the screen and nothing has landed.
  p.history.pushState = () => {
    throw new Error("the sandbox refused the push");
  };
  await p.changed(fileAt("a.md")); // a move: past gains b.md, and the browser takes nothing
  p.hold();
  await p.answers({ action: "show", data: fileAt("b.md") });
  await p.click("back");
  assertEquals(p.el("status").textContent, "going back…", "the press says it is going");
  assertEquals(p.el("title").textContent, "a.md", "and nothing has moved yet");
  // THE BROWSER WALKED SOMEWHERE THIS PAGE HAS NO VIEW FOR: nothing moves, so the sentence goes.
  p.listeners.popstate({ state: null } as unknown as Frame);
  await p.settle();
  assertEquals(p.el("title").textContent, "a.md", "the screen did not change");
  assertEquals(p.el("status").textContent, "", "a move that is not happening is not announced");
  // AND THE OTHER SHAPE OF THE SAME THING: an entry naming the view already on the screen. The sentence is
  // said again first — over a fresh move behind it, since the last press emptied the stack — so what is
  // asserted is that THIS popstate clears it.
  await p.changed(fileAt("b.md"));
  await p.click("back");
  assertEquals(p.el("status").textContent, "going back…");
  p.listeners.popstate({ state: { loomView: "/w/src/a.md" } } as unknown as Frame);
  await p.settle();
  assertEquals(p.el("title").textContent, "a.md", "still the same view");
  assertEquals(p.el("status").textContent, "", "and still no claim that it is going");
});

// ── the two view kinds, on the page ──────────────────────────────────────────────────────────────────

const LISTING_ENTRIES = [
  { name: "sub", path: "/w/src/sub", dir: true, bytes: 0, mtime: 1730000000000 },
  { name: "a.ts", path: "/w/src/a.ts", dir: false, bytes: 11, mtime: 1730000000000 },
];

Deno.test("viewer page: a folder draws as a LISTING — the path it lists, kinds, sizes, dates, and the way out", async () => {
  const p = await runPage();
  await p.up(
    listingOf("/w/src", "src", LISTING_ENTRIES, {
      crumbs: [{ name: "loom", path: "/w" }, { name: "src", path: "/w/src" }],
    }),
  );
  // THE FOLDER IS THE VIEW: #list is what is up, the file view is out of the way, and the title is the
  // folder the frame names — the page works out no path of its own.
  assertEquals(p.el("list").classes.has("on"), true, "the listing view is up");
  assertEquals(p.el("view").style.display, "none", "the file view is not beside it");
  // **THE PATH IS SAID ONCE, AND IT IS THE CRUMB** (card t20261108-084109): the title says which folder this
  // is and the crumb says where it sits, so the listing under the divider is the ROWS and nothing else — the
  // head line that printed `d.display` ("loom/cli" under a crumb reading "loom / loom / cli") is gone.
  assertEquals(
    p.el("list").children.length,
    1,
    "the listing is its rows — no second copy of the path",
  );
  assertEquals(
    p.el("list").children[0].getAttribute("id"),
    "listrows",
    "and the one child is the row list, not a head line",
  );
  const ul = p.el("list").children[0];
  assertEquals(
    ul.children.map((li) => [li.children[0].textContent, li.getAttribute("data-path")]),
    [
      ["sub/", "/w/src/sub"],
      ["a.ts", "/w/src/a.ts"],
    ],
    "the names, in frame order: the server sorted them, folders first",
  );
  // THE DIM HALF OF THE FILE'S ROW: its size, as kib says it. A folder's row has no size to show.
  const at = ul.children[1].children[1];
  assertEquals(at.className, "at");
  assertStringIncludes(at.textContent, "11 B");
  assertEquals(
    ul.children[0].children[1].textContent.includes("B"),
    false,
    "a folder carries no size — its date only",
  );
  // THE KIND IS ON THE ROW: a folder carries data-dir and its trailing slash; a file carries its size and
  // date, and no slash. AND NO ROW IS A "..": the crumb is the way up (card t20261108-084109).
  assertEquals(ul.children[0].getAttribute("data-dir"), "1");
  assertEquals(ul.children[1].getAttribute("data-dir"), null);
  assertEquals(
    ul.children.filter((li) => li.getAttribute("data-up") !== null).length,
    0,
    "no '..' row: a second control for the crumb's move is the duplication Xiaohu photographed",
  );
  assertEquals(
    ul.children.filter((li) => (li.getAttribute("data-name") || "") === "..").length,
    0,
    "and no row is NAMED '..' either",
  );
  // A FOLDER IS NOT A FILE: Edit is refused where the reason is visible, and Refresh re-lists.
  assertEquals(p.el("edit").disabled, true, "a folder has nothing to edit");
  assertEquals(p.el("noedit").textContent, "", "a listing explains nothing (Xiaohu, 2026-10-27)");
  assertEquals(
    p.el("refresh").disabled,
    false,
    "a listing is a read, and a read can be read again",
  );
  // **THE WAY UP IS THE CRUMB** (card t20261108-084109): a listing draws the chain too, the segment that
  // names the folder being listed is INERT, and the one above it is the click the ".." row used to be — one
  // control for one move, which is what Xiaohu asked for.
  const segs = p.el("crumb").children.filter((c) => c.getAttribute("data-path") !== null);
  assertEquals(
    segs.map((s) => [s.textContent, s.getAttribute("data-path")]),
    [["loom", "/w"]],
    "the folder above, as a click",
  );
  assertEquals(
    p.el("crumb").children.filter((c) => c.getAttribute("aria-current") === "page").map((c) =>
      c.textContent
    ),
    ["src"],
    "and where you already are is not a control",
  );
  await p.answers({ action: "show", data: listingOf("/w", "w", []) });
  await p.click("crumb");
  assertEquals(p.lastSent("open_path")!.path, "/w", "and pressing it asks for that folder");
});

Deno.test("viewer page: click-through — a file row SHOWS, the crumb goes up, a folder row opens its listing", async () => {
  const p = await runPage();
  await p.up(listingOf("/w/src", "src", LISTING_ENTRIES));
  // A FILE: the click sends the path the row was DRAWN with, and the answer is the frame a show makes.
  await p.answers({
    action: "show",
    data: { ...TS, crumbs: [{ name: "loom", path: "/w" }, { name: "src", path: "/w/src" }] },
  });
  await p.clickOn(rowOf(p, "/w/src/a.ts"));
  assertEquals(p.lastSent("open_path")!.path, "/w/src/a.ts");
  assertEquals([p.el("path").textContent, p.mode()], ["", "view"], "and the file is drawn");
  // BACK UP BY THE CRUMB, one click: the answer is the listing the folder is.
  await p.answers({ action: "show", data: listingOf("/w/src", "src", LISTING_ENTRIES) });
  await p.click("crumb");
  assertEquals(p.lastSent("open_path")!.path, "/w/src", "the crumb asks for the file's own folder");
  assertEquals(p.el("list").classes.has("on"), true, "and the listing is what is up");
  // DOWN AGAIN, by a folder row: the same ONE event, and the answer is the nested listing.
  await p.answers({
    action: "show",
    data: listingOf("/w/src/sub", "src/sub", [
      { name: "deep.md", path: "/w/src/sub/deep.md", dir: false, bytes: 2, mtime: 0 },
    ]),
  });
  await p.clickOn(rowOf(p, "/w/src/sub"));
  assertEquals(p.lastSent("open_path")!.path, "/w/src/sub", "the folder row asks for the folder");
  assertEquals(p.el("list").classes.has("on"), true, "and the nested listing is what is up");
  // AND THE TITLES FOLLOW THE VIEW: the folder's name is the tab's, the file's was before it.
  assertEquals(p.el("title").textContent, "sub");
});

/**
 * THE CRUMB (card t20261027-025619-fb7e): a file view carries the CHAIN from the app's root to the folder
 * it sits in — folder names, root first, one clickable segment each — and NEVER the file's own name (the
 * title above it is the file; a crumb repeating it was the doubled title). A listing has none: its head
 * says where it is.
 */
Deno.test("viewer page: the file view carries its folder chain as a crumb, one click to the listing", async () => {
  const p = await runPage();
  await p.up({ ...TS, crumbs: [{ name: "loom", path: "/w" }, { name: "src", path: "/w/src" }] });
  // THE CHAIN, in the frame's own order and names: root first, the file's folder last.
  assertEquals(p.el("crumb").classes.has("on"), true, "a file with a chain has a crumb");
  const segs = p.el("crumb").children.filter((c) => c.getAttribute("data-path") !== null);
  assertEquals(segs.map((s) => s.textContent), ["loom", "src"], "the folder names, root first");
  assertEquals(
    segs.map((s) => s.getAttribute("data-path")),
    ["/w", "/w/src"],
    "each segment carries the realpath a click sends back",
  );
  assertEquals(segs.length, 2, "and the file's own name is never a segment");
  // ONE CLICK ON THE DEEPEST SEGMENT: the listing frame arrives, and the crumb goes OFF.
  await p.answers({ action: "show", data: listingOf("/w/src", "src", []) });
  await p.click("crumb");
  assertEquals(p.lastSent("open_path")!.path, "/w/src");
  assertEquals(
    p.el("crumb").classes.has("on"),
    false,
    "the listing is the folder; it has no crumb",
  );
  // A FRAME WITH NO CHAIN draws no crumb — and nothing else breaks.
  await p.changed(TS);
  assertEquals(p.el("crumb").classes.has("on"), false, "no crumbs in the frame, no crumb");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
/**
 * **A SAVE WHOSE OWN CHANGE IS PUSHED COSTS ONE REQUEST INSTEAD OF TWO** (card t20261024-061042-9b1e,
 * acceptance 1) — the measurement the whole field exists for.
 *
 * The save is one POST. Its answer carries the app's revision, the page remembers it, and the notification
 * that follows the SAME change is therefore not news: the page does nothing. Before the number, that
 * notification was a second request against the same app.
 *
 * AND THE OTHER HALF IS IN THE SAME TEST, because a dedupe that only ever skips is a page that goes stale:
 * a change the page has NOT drawn is read, always. A newer number, or no number at all, is news.
 */
Deno.test("viewer page: a save whose own change is pushed costs ONE request, not two", async () => {
  const p = await runPage();
  const reads = () => p.asked().filter((a) => a.event === "ready").length;
  try {
    app.rev = 3;
    await p.up(TS);
    assertEquals(reads(), 1, "the load is one read: " + JSON.stringify(p.asked()));
    await p.click("edit");
    p.type("let a = 2;\n");
    await p.click("save");
    assertEquals(p.asked().filter((a) => a.event === "save").length, 1, "the save is one request");
    // THE WRITE LANDED, so the app's state moved and the answer carries the new number (`viewer_mcp.ts`
    // calls `ch.touched()` on a save and `channel.ts` stamps every frame with it).
    app.rev = 4;
    await p.reply({
      action: "saved",
      data: { path: "/w/src/a.ts", hash: "h2", bytes: 11, lines: 1 },
      rev: 4,
    });
    assertEquals([p.mode(), reads()], ["view", 1], "the save's own answer must not cost a read");
    // THE PUSH THAT FOLLOWS THE SAME CHANGE: `parts` says the file changed and `rev` says it is the state
    // the answer already carried, so the page does NOTHING. This is the second request the card is about,
    // and it is the ONLY saving a single number can make — see `mustRead` for what `parts` adds.
    await p.changed({ ...TS, hash: "h2" }, ["file"], 4);
    assertEquals(
      reads(),
      1,
      "the page read again for a change whose number it already held: " + JSON.stringify(p.asked()),
    );
    // AND A CHANGE THAT IS NEWER IS READ, whatever else is true: the number may only ever save a read.
    app.rev = 5;
    await p.changed({ ...TS, hash: "h3" }, ["file"], 5);
    assertEquals(reads(), 2, "a newer change must be read: " + JSON.stringify(p.asked()));
  } finally {
    app.rev = null;
  }
});

/**
 * **A BURST IS ONE READ, NOT THREE** (acceptance 2), and the mechanism is not a timer: the first change
 * starts a read, the other two arrive while it is in flight, and the page reads ONCE MORE when it lands —
 * because a single number cannot say whether that answer already included them. Two reads for three
 * changes, and never a stale file.
 */

Deno.test("viewer page: three unasked changes about one state cost ONE read", async () => {
  const p = await runPage();
  const reads = () => p.asked().filter((a) => a.event === "ready").length;
  try {
    app.rev = 10;
    await p.up(TS);
    assertEquals(reads(), 1, "the load is one read");
    // THE READ IS STILL IN FLIGHT WHILE ALL THREE LAND, which is a burst the way a person causes one:
    // a save, a move and a delete inside the round trip the first of them started.
    p.hold();
    app.rev = 11;
    await p.changed({ ...TS, hash: "h2" }, ["file"], 11);
    app.rev = 12;
    await p.changed({ ...TS, hash: "h3" }, ["file"], 12);
    app.rev = 13;
    await p.changed({ ...TS, hash: "h4" }, ["file"], 13);
    assertEquals(
      reads(),
      2,
      "three changes must be ONE read on top of the load: " + JSON.stringify(p.asked()),
    );
    // THE CHANGES LANDED WHILE THE READ WAS IN FLIGHT, so one more read is owed — and it is exactly ONE,
    // however many arrived: the flag is a boolean and the answer clears it.
    await p.reply({ action: "show", data: { ...TS, hash: "h4" }, rev: 13 });
    assertEquals(
      reads(),
      3,
      "a change that landed during the read must cost ONE more read, not one per change: " +
        JSON.stringify(p.asked()),
    );
    p.up({ ...TS, hash: "h4" });
    assertEquals(reads(), 3, "and the read it started is the last one");
  } finally {
    app.rev = null;
  }
});

/**
 * **AND A CHANGE THAT ARRIVES WHILE A READ IS IN FLIGHT IS NOT SWALLOWED BY IT** (acceptance 3, the half
 * that must never break): the read was answered with 21, a change carrying 22 landed meanwhile, so one
 * more read is owed. A page that skipped this would be stale and would look perfectly healthy — which is
 * the failure the number must never become a way of having.
 */
Deno.test("viewer page: a change NEWER than the read in flight is read once more", async () => {
  const p = await runPage();
  const reads = () => p.asked().filter((a) => a.event === "ready").length;
  try {
    app.rev = 20;
    await p.up(TS);
    p.hold();
    app.rev = 21;
    await p.changed({ ...TS, hash: "h2" }, ["file"], 21);
    app.rev = 22;
    await p.changed({ ...TS, hash: "h3" }, ["file"], 22);
    assertEquals(reads(), 2, "one read is in flight and the second change waits on it");
    await p.reply({ action: "show", data: { ...TS, hash: "h2" }, rev: 21 });
    assertEquals(
      reads(),
      3,
      "the answer was older than a change that had already arrived, so exactly one more read: " +
        JSON.stringify(p.asked()),
    );
  } finally {
    app.rev = null;
  }
});

/**
 * **AN APP THAT KEEPS NO REVISION BEHAVES EXACTLY AS IT DID** (acceptance 4) — the field is an
 * optimization and must never be a requirement. `app.rev = null` is a viewer whose server counts nothing,
 * and a `changed()` with no number is a loombot older than this: every change is a read, which is the
 * behaviour this whole change replaced.
 */
Deno.test("viewer page: with no revision at all, every change is a read, as before", async () => {
  const p = await runPage();
  const reads = () => p.asked().filter((a) => a.event === "ready").length;
  await p.up(TS);
  assertEquals(reads(), 1);
  await p.changed({ ...TS, hash: "h2" });
  await p.changed({ ...TS, hash: "h3" });
  assertEquals(
    reads(),
    3,
    "an app (or a loombot) with no number must cost a read per change: " +
      JSON.stringify(p.asked()),
  );
});

// ── THE LAST READ IS KEPT (card t20261025-061113-3784) ───────────────────────────────────────────────
//
// THE DEFECT, from a phone screenshot (Xiaohu, 2026-10-25): the panel reloads an open frame when the
// app's version moves — and a restart of the app's MCP re-registers, so it moves — and every byte this
// page held was in `cur`. What came back was "Nothing shown yet" plus a fetch of the WHOLE frame, and
// when that fetch failed the channel's sentence was reported over nothing, which is what a viewer with
// nothing on show looks like. The board's page had the same hole first (card t20261025-051703-9964);
// the shape is its rule 8, and what differs here is the SIZE: the read is BYTES, so a record past the
// ceiling degrades to the path, the crumb and a `stale` note, and the page says so.
//
// THE THREE MUTANTS, each named where it is killed: a page that paints EMPTY first, a failure that
// CLEARS the screen, and a storage key SHARED between two sessions.

/** A markdown file as the server renders it: the frame keeps the SOURCE and the RENDERING both, and
    the record keeps both — which is what makes the ceiling a decision rather than a guess. */
const MD = {
  ...TS,
  kind: "markdown",
  path: "/w/notes.md",
  display: "notes.md",
  text: "# Hello\n\nWorld.\n",
  html: '<h1 id="hello">Hello</h1>\n<p>World.</p>\n',
  bytes: 20,
  lines: 4,
};

Deno.test("viewer page: a reload paints the last read BEFORE any answer, and says which read it is", async () => {
  const first = await runPage();
  await first.up(TS);
  assertEquals(first.ed.loads, 1, "the file, read once");
  assertEquals(
    [...first.store.keys()],
    ["app:w1:viewer:read"],
    "kept under this app AND this session",
  );
  // THE SAME BROWSER, A NEW DOCUMENT: the storage is the whole of what a reload keeps.
  const again = await runPage("http://127.0.0.1:1/session/w1/app/viewer/", first.store);
  // NOTHING HAS ANSWERED — `runPage` leaves the first request in flight — and the file is already drawn.
  assertEquals(again.asked().length, 1, "the page still asks, and no answer has arrived");
  assertEquals(again.ed.text, TS.text, "mutant: a page that paints EMPTY first");
  assertEquals(again.el("title").textContent, "a.ts");
  assertEquals(again.el("path").textContent, "src", "the FOLDER part only - the title is the name");
  const status = again.el("status").textContent;
  assertStringIncludes(status, "the last read", "a page drawing an old file in silence would be");
  assertStringIncludes(status, "reading the file again", "claiming a freshness it has not got");
  // THE ANSWER TAKES ITS PLACE, and the page stops describing memory as what is on screen.
  await again.up({ ...TS, hash: "h2" });
  assertEquals(again.ed.text, TS.text);
  assertEquals(again.el("status").textContent, "", "a fresh read is not described as an old one");
  // AND THE KEPT RECORD FOLLOWED THE ANSWER: the same one key, now holding what the app said last.
  const kept = JSON.parse(first.store.get("app:w1:viewer:read") || "null") as {
    frame: { hash: string };
  };
  assertEquals(kept.frame.hash, "h2");
});

Deno.test("viewer page: a FAILED read never empties the screen — the file stays, the failure beside it", async () => {
  const p = await runPage();
  await p.up(TS);
  const text = p.ed.text;
  // THE CHANNEL: the app stops answering. The next read fails, and what was read stays on screen.
  p.drop("Load failed");
  await p.changed();
  const said = p.el("status").textContent;
  // THE NETWORK'S OWN WORDS are passed through rather than replaced by a guess; that the file on screen
  // is the last one read is the text assertion below, not a sentence about it.
  assertStringIncludes(said, "Load failed");
  assertEquals(p.el("status").className, "bad");
  assertEquals(p.ed.text, text, "mutant: a failure that CLEARS the screen");
  assertEquals(p.el("title").textContent, "a.ts");
  // AND THE LADDER'S OWN RETRIES CANNOT EMPTY IT EITHER: each one fails, and the file stays. The
  // settle is what lets the retry's own read fail and be said: `advance` fires the timer, and the
  // rejection it causes is a microtask behind it.
  p.advance(16_000); // past LAST_RETRY_MS (15s): every ladder step fails, and the file stays
  await p.settle();
  assertEquals(p.ed.text, text);
  assertEquals(p.el("status").className, "bad", "still the same fault, and still the same file");
  // AND NOTHING ABOUT THE FAILED READ IS KEPT: the next document paints the last one that WORKED.
  const again = await runPage("http://127.0.0.1:1/session/w1/app/viewer/", p.store);
  assertEquals(again.ed.text, text, "a failed read is not what a reload brings back");
});

Deno.test("viewer page: the kept read is ONE KEY PER APP AND SESSION — another session paints nothing", async () => {
  const mine = await runPage();
  await mine.up(TS);
  // A DIFFERENT SESSION, THE SAME BROWSER: one origin, one `localStorage`, a different ADDRESS — which
  // is the only thing that makes them different, and therefore the only thing the key may be made of.
  const theirs = await runPage("http://127.0.0.1:1/session/w2/app/viewer/", mine.store);
  assertEquals(theirs.ed.loads, 0, "mutant: a storage key shared between two sessions");
  assertStringIncludes(theirs.el("status").textContent, "connecting to the viewer's server");
  await theirs.up({ ...TS, path: "/w/b.ts", display: "b.ts", text: "let b = 2;\n" });
  assertEquals(theirs.ed.text, "let b = 2;\n");
  assertEquals([...mine.store.keys()].sort(), ["app:w1:viewer:read", "app:w2:viewer:read"]);
  // AND NEITHER PAINTS THE OTHER'S: each session's page comes back with its own read, whole.
  assertEquals(
    (await runPage("http://127.0.0.1:1/session/w1/app/viewer/", mine.store)).ed.text,
    TS.text,
  );
  assertEquals(
    (await runPage("http://127.0.0.1:1/session/w2/app/viewer/", mine.store)).ed.text,
    "let b = 2;\n",
  );
  // AND TWO AGENTS' APPS OF ONE NAME ARE TWO READS: loombot serves the second as `viewer@bee`, and one
  // agent's viewer painted into another agent's page would be the same fault with an uglier face — a
  // kept read has no hash to check itself against, which is why the key keeps the suffix the draft
  // key strips.
  const bees = await runPage("http://127.0.0.1:1/session/w1/app/viewer@bee/", mine.store);
  assertEquals(bees.ed.loads, 0, "another agent's app of one name is not this app's read");
  await bees.up({ ...TS, display: "bee.md" });
  assertEquals([...mine.store.keys()].sort(), [
    "app:w1:viewer:read",
    "app:w1:viewer@bee:read",
    "app:w2:viewer:read",
  ]);
});

Deno.test("viewer page: a corrupt kept read is no read, and an OLDER read never replaces a newer one", async () => {
  // A VALUE THAT IS NOT ONE OF THIS PAGE'S READS IS DROPPED WITHOUT A WORD — the page a browser that
  // has never loaded this app gets, rather than a throw on the first line of a page somebody waits for.
  const junk = new Map([["app:w1:viewer:read", "{not json"]]);
  const p = await runPage("http://127.0.0.1:1/session/w1/app/viewer/", junk);
  assertEquals(p.ed.loads, 0);
  assertStringIncludes(p.el("status").textContent, "connecting to the viewer's server");
  // AND A FRAME THAT IS NOT A SHOW: a kept frame with no text would draw an editor over `undefined`.
  const half = new Map([[
    "app:w1:viewer:read",
    JSON.stringify({
      v: 1,
      rev: 1,
      frame: { kind: "code", path: "/w/a.ts", display: "a.ts" },
      screen: "file",
      scroll: 0,
    }),
  ]]);
  assertEquals((await runPage("http://127.0.0.1:1/session/w1/app/viewer/", half)).ed.loads, 0);
  // THE NEWER READ WINS. Two tabs of one app land their reads out of order, and the older one must not
  // overwrite the newer one already kept — while the page itself still draws the answer it was handed.
  app.rev = 5;
  const two = await runPage();
  await two.up(TS);
  const keptAt5 = two.store.get("app:w1:viewer:read");
  await two.answers({
    action: "show",
    data: { ...TS, path: "/w/old.ts", display: "old.ts", text: "let old = 1;\n" },
    rev: 3,
  });
  await two.changed(undefined, undefined, null);
  assertEquals(
    two.ed.text,
    "let old = 1;\n",
    "the page draws the answer it was handed, however old it says it is",
  );
  assertEquals(
    two.store.get("app:w1:viewer:read"),
    keptAt5,
    "an older read never replaces a newer one already kept",
  );
  // AND THE NEXT DOCUMENT PAINTS THE NEWER ONE.
  assertEquals(
    (await runPage("http://127.0.0.1:1/session/w1/app/viewer/", two.store)).ed.text,
    TS.text,
  );
  app.rev = null;
});

Deno.test("viewer page: a read past the ceiling keeps the PATH and the CRUMB, and says the bytes were dropped", async () => {
  const CHAIN = [{ name: "loom", path: "/w" }, { name: "src", path: "/w/src" }];
  const big = {
    ...TS,
    crumbs: CHAIN,
    text: "x".repeat(2 * 1024 * 1024 + 4096),
    bytes: 2 * 1024 * 1024 + 4096,
    lines: 1,
  };
  const p = await runPage();
  await p.up(big);
  const kept = JSON.parse(p.store.get("app:w1:viewer:read") || "null") as Record<string, unknown>;
  assertEquals(kept.stale, true, "a record past KEPT_MAX is not kept whole");
  assertEquals(kept.display, big.display);
  assertEquals(kept.path, big.path);
  // THE CHAIN IS THE NAVIGATION, AND A FAILED READ MUST NOT EMPTY IT (2026-10-29): the record keeps it where
  // it used to keep the facts line, so the reload has somewhere to send the reader back to even though not
  // one byte of the file was kept.
  assertEquals(kept.crumbs, CHAIN, "the chain, kept beside the path");
  assertEquals(kept.text, undefined, "nothing of the bytes is kept");
  // THE RELOAD: the header is the file's, the bytes are not there, and the page says why.
  const again = await runPage("http://127.0.0.1:1/session/w1/app/viewer/", p.store);
  assertEquals(again.ed.loads, 0, "no bytes, no editor");
  assertEquals(again.el("title").textContent, "a.ts");
  assertEquals(
    again.el("crumb").classes.has("on"),
    true,
    "the crumb is drawn from the record alone",
  );
  assertEquals(
    again.el("crumb").children.filter((c) => c.getAttribute("data-path") !== null).map((c) =>
      c.getAttribute("data-path")
    ),
    ["/w", "/w/src"],
    "every folder is one click back, on a screen that kept no bytes",
  );
  // THE PATH SPAN IS EMPTY ON PURPOSE: the crumb says where this is, and `header` writes the folder label
  // only when there is no chain — the rule a frame's own header has followed since 2026-10-27.
  assertEquals(again.el("path").textContent, "");
  assertStringIncludes(again.el("view").textContent, "too big to keep");
  assertStringIncludes(again.el("status").textContent, "the last read");
  assert(again.el("edit").disabled && again.el("refresh").disabled, "what cannot act is disabled");
  // AND THE READ IT ASKS FOR ANYWAY IS WHAT FILLS THE SCREEN — the file, whole, and the record with it.
  await again.up(TS);
  assertEquals(again.ed.text, TS.text);
  const fresh = JSON.parse(p.store.get("app:w1:viewer:read") || "null") as Record<string, unknown>;
  assertEquals(fresh.stale, undefined, "a read that fits replaces the stale note with the bytes");
});
const CHAIN_SCOPE = "/app-viewer-chain-test";

/** THE CHAIN PAGE'S LISTING ROW: #list holds the heading <p>, the <ul>, and any note the frame carried. */
function chainRow(p: Awaited<ReturnType<typeof runPage>>, path: string): El | null {
  const box = p.el("list");
  const ul = box.children.find((n) => n.getAttribute("id") === "listrows");
  if (!ul) return null;
  const walk = (el: El): El | null => {
    for (const n of el.children) {
      if (n.getAttribute("data-path") === path) return n;
      const deeper = walk(n);
      if (deeper) return deeper;
    }
    return null;
  };
  return walk(ul);
}

/**
 * One viewer life, one page, one real route. BOTH lives get the SAME `TMPDIR` — that is what a restart
 * is (the agent's run continues; only the MCP server is new), and it is why per-run state, if the
 * server ever keeps any, survives a restart and not a session.
 */
async function withChain(
  fn: (c: {
    ws: string;
    p: Awaited<ReturnType<typeof runPage>>;
    /** Every request the page made, in order, as the route received it. */
    sent: { event: string; data: Frame }[];
    show: (path: string) => Promise<void>;
    startViewer: () => Promise<void>;
    stopViewer: () => Promise<number>;
    announce: () => void;
    untilTitle: (t: string) => Promise<void>;
    untilRow: (path: string) => Promise<void>;
    untilStatus: (part: string) => Promise<void>;
    beat: () => Promise<void>;
  }) => Promise<void>,
  /**
   * WHICH CARRIAGE THE PAGE COMES THROUGH. `false` is the laptop: the page is served by loombot and asks
   * loombot. `true` is Xiaohu's phone: the page's address is a RELAYED one
   * (`/server/<device>/session/<sess>/app/<name>/`)
   * and the ONLY thing it can reach is what the relay's worker carries — `CARRIED_FRAME`, the real pattern
   * out of `relay/peer/sw_source.ts`. Everything it resolves itself REFUSES, exactly as 127.0.0.1 does on
   * a phone; that refusal is the whole point of the mode (card t20261028-010039-c7a2).
   */
  relay = false,
): Promise<void> {
  const root = await Deno.realPath(await scratchDir("app-viewer-chain-"));
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(root, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "idle" }]));
  const registry = new Registry({
    home,
    workdir: join(root, "ws"),
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:" + script,
      task: "",
    }),
  });
  const ws = join(root, "ws");
  await Deno.mkdir(ws + "/docs/deep/sub", { recursive: true });
  await Deno.writeTextFile(
    ws + "/docs/deep/sub/inner.md",
    "# inner\n\nthe file the agent showed.\n",
  );
  await Deno.writeTextFile(ws + "/docs/deep/sub/deepest.md", "# deepest\n\none further down.\n");
  const made = registry.create(ws);
  if (!made.ok) throw new Error(made.reason);
  const sess = made.sess.id;
  const server = serveRegistry(registry, 0, { ...AUTH, scope: CHAIN_SCOPE });
  const port = (server.addr as Deno.NetAddr).port;
  const CHAIN_WHO = { worker: "w-1", agent: "root", root: true, server: APP };

  // THE MINI-BRIDGE: the two routes an app calls, translated to the real registry exactly as
  // loom/worker/bridge.ts translates them. No loom session and no MCP stream — the registration is the
  // only thing the app needs from its bridge.
  let registrations = 0;
  const bridge = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
    if (req.headers.get("x-loom-token") !== "bridge") {
      return Response.json({ ok: false, error: "no token" }, { status: 401 });
    }
    const body = await req.json().catch(() => ({}) as Frame);
    const path = new URL(req.url).pathname;
    const who = { ...CHAIN_WHO, server: String(body.name ?? "") };
    if (path === "/app/register") {
      registrations++;
      try {
        const out = registry.registered.register(
          sess,
          {
            name: String(body.name ?? ""),
            files: (body.files ?? {}) as Record<string, string | { base64: string }>,
          },
          who,
        );
        return Response.json({ ok: true, ...out });
      } catch (e) {
        return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
    if (path === "/app/unregister") {
      const was = registry.registered.unregister(sess, String(body.name ?? ""), who);
      return Response.json({ ok: true, was });
    }
    return Response.json(
      { ok: false, error: "the bridge serves /app/*, not " + path },
      { status: 404 },
    );
  });
  const bridgePort = (bridge.addr as Deno.NetAddr).port;

  const runTmp = join(root, "tmp");
  await Deno.mkdir(runTmp, { recursive: true });
  let proc: Deno.ChildProcess | null = null;
  let writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  const out: string[] = [];
  let reader: Promise<void> = Promise.resolve();
  const spawnViewer = () => {
    proc = new Deno.Command("deno", {
      args: ["run", "-A", VIEWER_MCP, "--save-notice-ms", "300"],
      cwd: ws,
      stdin: "piped",
      stdout: "piped",
      stderr: "null",
      env: {
        LOOM_BRIDGE_URL: "http://127.0.0.1:" + bridgePort,
        LOOM_BRIDGE_TOKEN: "bridge",
        TMPDIR: runTmp,
      },
    }).spawn();
    writer = proc.stdin.getWriter();
    const dec = new TextDecoder();
    let buf = "";
    reader = (async () => {
      for await (const chunk of proc!.stdout) {
        buf += dec.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          out.push(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      }
    })();
  };
  let rpcId = 0;
  const rpc = async (method: string, params?: Frame): Promise<Frame> => {
    const n = ++rpcId;
    await writer!.write(
      enc.encode(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"),
    );
    await until(
      method + " to answer",
      () => out.some((l) => l.includes('"id":' + n)),
      () => out.join("\n"),
    );
    return JSON.parse(out.find((l) => l.includes('"id":' + n))!);
  };

  const registered = () => registry.registered.get(sess, APP) !== undefined;
  const playerUp = () => appPlayer(sess + "/" + APP) !== null;
  const startViewer = async () => {
    spawnViewer();
    await rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    });
    await until(
      "the viewer to register and dial",
      () => registered() && playerUp(),
      () => out.join("\n"),
    );
  };
  const stopViewer = async (): Promise<number> => {
    proc!.kill("SIGTERM");
    const st = await proc!.status;
    // **THE APP WENT WITH THE SERVER, AND WHICH DOOR TOOK IT IS NOT THIS TEST'S BUSINESS** (card
    // t20261026-194612-b639). It used to be one door: the bridge saw the connection die and the Session
    // dropped the registration (`serverGone`, ruling 2), because the channel's unmount did NOT
    // unregister. The SIGTERM path does now — `unmount` awaits `POST /app/unregister` before the
    // process exits, which is the shutdown ORDER that card is about — so by the time the process has
    // gone the registration usually has too, and the harness's door finds nothing left to drop.
    //
    // BOTH are asserted as "the app is gone", because both are the SAME promise to a page: a kill that
    // says nothing and a stop that says so itself must leave nothing behind. (Which one fired is pinned
    // where the order is: `tests/channel_test.ts` "waits for loombot's answer", and the reap in
    // `tests/app_ghost_test.ts`.)
    const byTheApp = !registered();
    const dropped = registry.registered.serverGone(sess, CHAIN_WHO);
    assert(
      byTheApp || dropped >= 1,
      "the app went with the server, by one door or the other: byTheApp=" + byTheApp +
        " dropped=" + dropped,
    );
    await until("the player socket to go", () => !playerUp());
    return st.code;
  };

  // THE PAGE, on the real wire: every request it makes is recorded here and POSTed to the real route
  // with the cookie a browser would carry.
  const sent: { event: string; data: Frame }[] = [];
  const answers: { event: string; status: number; body: unknown }[] = [];
  const PAGE = "http://127.0.0.1:" + port + "/session/" + sess + "/app/" + APP + "/";
  /**
   * THE PHONE'S ADDRESS: a relayed page is served at the EDGE, not by loombot (`/server/<device>/session/<session>/…`,
   * the shape the relay's worker carries). Nothing else about this rig changes with it — which is the
   * point: an app page's address is relative precisely so that both places are the same page.
   */
  const RELAYED = "http://relay.test/server/dev9" + new URL(PAGE).pathname;
  const href = relay ? RELAYED : PAGE;
  /**
   * WHERE ONE REQUEST REALLY GOES. On the laptop it is loombot itself, at whatever address the page used.
   *
   * ON THE PHONE IT IS ONE ADDRESS AND NO OTHER: the page can reach what the relay's worker CARRIES
   * (`CARRIED_FRAME`, imported from `relay/peer/sw_source.ts` so this rig cannot drift from the edge), and
   * a request for anything else is a NETWORK REFUSAL — which is exactly what `http://127.0.0.1:<port>/…` is
   * on a phone, since the phone runs no loombot. That refusal is what makes this rig evidence: a page that
   * went back to naming a loopback URL would fail here and pass on the laptop (card t20261028-010039-c7a2).
   */
  const carried = (url: string): string => {
    const target = new URL(url, href);
    if (!relay) return target.href;
    if (target.origin !== new URL(RELAYED).origin) throw new TypeError("Failed to fetch");
    const m = CARRIED_FRAME.exec(target.pathname);
    if (m === null) throw new TypeError("Failed to fetch");
    return "http://127.0.0.1:" + port + m[2];
  };
  const wire = async (url: string, init?: { body?: string }): Promise<Response> => {
    let asked: Frame = {};
    try {
      asked = JSON.parse(String(init && init.body));
    } catch {
      /* the page builds the body; a malformed one fails at the route, which is the honest place */
    }
    sent.push({ event: String(asked.event ?? ""), data: (asked.data ?? {}) as Frame });
    const res = await authedFetch(carried(url), CHAIN_SCOPE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: init?.body ?? "",
    });
    // THE ANSWER, AS THE ROUTE GAVE IT — what the rig is for: a click that sends and draws nothing is
    // decided by THIS body, not by a guess at one.
    answers.push({
      event: String(asked.event ?? ""),
      status: res.status,
      body: await res.clone().json().catch(() => null),
    });
    return res;
  };
  await startViewer();
  const p = await runPage(href, null, wire);
  const dump = () =>
    JSON.stringify({
      sent: sent.map((s) => s.event + " " + JSON.stringify(s.data.path ?? s.data.href ?? "")),
      answers: answers.map((a) => a.event + " -> " + a.status + " " + JSON.stringify(a.body)),
      log: out.slice(-4),
      status: p.el("status").textContent,
      title: p.el("title").textContent,
      registrations,
    });

  const untilTitle = (t: string) =>
    until("the page to draw " + t, () => p.el("title").textContent === t, dump);
  const untilRow = (path: string) =>
    until("the listing to draw " + path, () => chainRow(p, path) !== null, dump);
  const untilStatus = (part: string) =>
    until(
      part === "" ? "the status to clear" : "the status to say " + JSON.stringify(part),
      () =>
        part === "" ? p.el("status").textContent === "" : p.el("status").textContent.includes(part),
      dump,
    );
  const beat = () => sleep(120);

  try {
    // THE BOOT READ lands before the test starts: the viewer has nothing on show, and the page draws
    // exactly that (an empty frame is a real answer — the kept read drops, by design).
    await until("the boot read to be answered", () => sent.some((s) => s.event === "ready"), dump);
    await beat();
    await fn({
      ws,
      p,
      sent,
      show: async (path) => {
        await rpc("tools/call", { name: "show", arguments: { path } });
        // THE PANEL'S HALF: a push reaches a page as ONE document event, and the page re-reads. There
        // is no panel here, so the test is the panel — the same post the frame's parent makes.
        p.listeners["loom/app-changed"]?.({ detail: {} });
      },
      startViewer,
      stopViewer,
      announce: () => p.listeners["loom/app-changed"]?.({ detail: {} }),
      untilTitle,
      untilRow,
      untilStatus,
      beat,
    });
  } finally {
    // THE FINALLY READS THEM AS WHAT THEY ARE: the closures above assigned them, and this function's
    // flow analysis cannot see that.
    const dying = proc as Deno.ChildProcess | null;
    const w = writer as WritableStreamDefaultWriter<Uint8Array> | null;
    try {
      dying?.kill("SIGKILL");
    } catch {
      // A RESTART already reaped it - which is exactly what a stop is, and no reason to mask the
      // test's own error with this one.
    }
    await dying?.status.catch(() => {});
    await w?.close().catch(() => {});
    await reader.catch(() => {});
    await bridge.shutdown();
    await server.shutdown();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

// ── the chain tests: the page's fetch, loombot's route, the viewer's server, end to end ────────────────
//
// THE CHANNEL A CLICK RIDES, END TO END (card t20261026-024522-fd4a; the redesign it now rides is card
// t20261026-023551-35ae). Every test above fakes ONE end: the page tests hand app.js a fake app, the
// server tests hand the server a fake page — and a break in the MIDDLE (the POST route, the player
// socket, the credential a restart mints) is invisible to both. This rig fakes only loom's own session
// plumbing:
//
//     the REAL page — app.js in the fake DOM above, but its `fetch` is REAL: an authed POST to
//       /session/<sess>/app/viewer/__event, the route loombot really serves (serveRegistry + appCall: the real
//       correlation id, the real 404 and 503 shapes),
//       down the player socket to
//     the REAL viewer_mcp.ts — a subprocess registered through a MINI-BRIDGE that translates
//       /app/register and /app/unregister to the real registry, exactly as loom/worker/bridge.ts does.
//
// What it pins: a click on a listing row is RECEIVED by the server and answered with a redraw — and that
// survives the sequence tonight broke, the viewer's MCP restarting under an open page.

Deno.test("viewer chain: a click rides the real wire — crumb → list, a file row → shown, a detach swallows nothing", async () => {
  await withChain(async (c) => {
    await c.show("docs/deep/sub/inner.md");
    await c.untilTitle("inner.md");
    // THE CRUMB THE FILE CAME WITH: one click to the folder's listing, on the REAL route.
    await c.p.click("crumb");
    await c.untilRow(c.ws + "/docs/deep/sub/deepest.md");
    assert(
      c.sent.some((s) => s.event === "open_path" && s.data.path === c.ws + "/docs/deep/sub"),
      "the server received the crumb's open_path: " + JSON.stringify(c.sent.map((s) => s.event)),
    );
    // A FILE ROW: the click SHOWS it, with no turn spent.
    const file = chainRow(c.p, c.ws + "/docs/deep/sub/deepest.md");
    assert(file, "the row the listing drew");
    await c.p.clickOn(file);
    await c.untilTitle("deepest.md");
    // **A CLOSE ENDS THE APP** (2026-10-27, card t20261027-025619-fb7e): the ask rides the real wire, the
    // viewer takes the graceful path, and the page draws the TERMINAL sentence from the farewell it rode
    // on — the mutant "an ending that answers the page so quietly it looks like nothing happened".
    await c.p.click("close");
    await c.untilStatus("the viewer's server stopped");
    // AND NOTHING IS LEFT HANGING: the click went out on the real wire, and the app behind it is gone.
    assert(
      c.sent.some((s) => s.event === "close"),
      "the close reached the route: " + JSON.stringify(c.sent.map((s) => s.event)),
    );
  });
});

Deno.test("viewer chain: an MCP restart under an open page — the page un-overs on the announcement, ONE re-read, and a click then works", async () => {
  await withChain(async (c) => {
    await c.show("docs/deep/sub/inner.md");
    await c.untilTitle("inner.md");
    await c.p.click("crumb");
    await c.untilRow(c.ws + "/docs/deep/sub/deepest.md");
    // TONIGHT'S SEQUENCE. The agent stops the viewer; the bridge takes the registration away when the
    // connection dies, and the page's next request is answered 404 — the `over` the old design made
    // permanent, and the state the phone's dead clicks were frozen in. A LISTING ROW is the click that
    // meets it (a listing has no crumb; its rows are the navigation).
    assertEquals(await c.stopViewer(), 0, "the graceful stop exits 0");
    await c.p.clickOn(chainRow(c.p, c.ws + "/docs/deep/sub/deepest.md")!);
    await c.untilStatus("the viewer's server stopped");
    assert(c.p.body.classes.has("dead"), "over, as said");
    // THE NEW LIFE registers at boot — a start is a registration, and the revival is the start, not a
    // ladder — and the panel announces it into the frame the way it announces every change.
    await c.startViewer();
    const before = c.sent.length;
    c.announce();
    await until(
      "the revival read to go out",
      () => c.sent.length > before,
      () => JSON.stringify(c.sent.map((s) => s.event)),
    );
    // THE ANSWER LANDS AS THE EMPTY DRAW — the one visible fact a revived page shows: the recovered
    // server has nothing on show (per-run state dies with the process), so the honest answer to the
    // revival read is the empty frame, and the kept read drops with it.
    await until(
      "the empty answer to land",
      () => c.p.el("list").classes.has("on") === false,
      () => JSON.stringify({ sent: c.sent.map((s) => s.event) }),
    );
    assertEquals(
      c.sent.length,
      before + 1,
      "ONE re-read: " + JSON.stringify(c.sent.map((s) => s.event)),
    );
    assertEquals(c.p.body.classes.has("dead"), false, "the page un-overs");
    assertEquals(c.p.pending(), [], "and no retry is left behind");
    // AND THE CLICK THEN WORKS — the acceptance the card was written for: the agent shows a file again,
    // the announcement draws it, and the page's click is RECEIVED by the new life and answered.
    await c.show("docs/deep/sub/inner.md");
    await c.untilTitle("inner.md");
    await c.p.click("crumb");
    await c.untilRow(c.ws + "/docs/deep/sub/deepest.md");
    assert(
      c.sent.filter((s) => s.event === "open_path").length >= 2,
      "the click reached the restarted server: " + JSON.stringify(c.sent.map((s) => s.event)),
    );
  });
});

// **A KEPT READ CARRIES THE DIR/FILE DISTINCTION THROUGH A RELOAD** (card t20261026-023551-35ae, rule 8):
// a listing IS a read, so it is kept like one — and what a reload repaints is the KIND the frame had. The
// record holds no screen field any more: the frame's own `kind` is the view, and the two tests below are
// the two halves of that fact — a listing repaints as a listing, a file as a file.
Deno.test("viewer page: a kept LISTING repaints as a listing on reload — the folder you were in", async () => {
  const p = await runPage();
  await p.up(listingOf("/w/src", "src", LISTING_ENTRIES));
  p.el("main").scrollTop = 120;
  (p.listeners.scroll as () => void)();
  p.advance(300);
  const kept = JSON.parse(p.store.get("app:w1:viewer:read") || "null") as {
    frame: { kind: string };
    scroll: number;
  };
  assertEquals(kept.frame.kind, "listing", "what is kept is the listing frame, kind and all");
  assertEquals(kept.scroll, 120, "and the place the reader scrolled it to");
  // THE RELOAD: the listing is PAINTED BEFORE ANY ANSWER — rows, heading, the view kind it had.
  const again = await runPage("http://127.0.0.1:1/session/w1/app/viewer/", p.store);
  assertEquals(again.el("list").classes.has("on"), true, "the folder view is what is up");
  assertEquals(again.el("main").scrollTop, 120, "at the place the reader was");
  const ul = again.el("list").children[0];
  assertEquals(
    ul.children.map((li) => li.getAttribute("data-path")),
    ["/w/src/sub", "/w/src/a.ts"],
    "the rows the app drew, not a re-read and not a file view — and no '..' among them",
  );
  assertEquals(again.el("edit").disabled, true, "and a folder is still not a file");
});

Deno.test("viewer page: a kept FILE repaints as a file on reload — the distinction is the frame's kind", async () => {
  const p = await runPage();
  await p.up({ ...TS, crumbs: [{ name: "loom", path: "/w" }, { name: "src", path: "/w/src" }] });
  p.advance(300);
  const kept = JSON.parse(p.store.get("app:w1:viewer:read") || "null") as {
    frame: { kind: string };
  };
  assertEquals(kept.frame.kind, "code", "what is kept is the file frame");
  const again = await runPage("http://127.0.0.1:1/session/w1/app/viewer/", p.store);
  assertEquals(again.el("list").classes.has("on"), false, "no listing drew");
  // A CODE FILE IN VIEW MODE IS THE EDITOR (body.cm): the file view is what is up, not a listing.
  assertEquals(again.body.classes.has("cm"), true, "the file view is up");
  assertEquals(again.el("crumb").classes.has("on"), true, "and its folder is still one click away");
  assertEquals(
    again.el("crumb").children
      .filter((c) => c.getAttribute("data-path") !== null)
      .map((c) => [c.textContent, c.getAttribute("data-path")]),
    [["loom", "/w"], ["src", "/w/src"]],
    "the chain repaints from the kept frame",
  );
});

Deno.test("viewer page: the SCROLL comes back — the view is kept with the read", async () => {
  // THE RENDERING'S SCROLLER IS `main`, and the aim applies once the draw has the text — which is the
  // whole reason the aim is an aim and not a one-shot.
  const md = await runPage();
  await md.up(MD);
  md.el("main").scrollTop = 250;
  (md.listeners.scroll as () => void)();
  md.advance(300);
  const mdKept = JSON.parse(md.store.get("app:w1:viewer:read") || "null") as { scroll: number };
  assertEquals(mdKept.scroll, 250);
  const mdAgain = await runPage("http://127.0.0.1:1/session/w1/app/viewer/", md.store);
  assertEquals(mdAgain.el("main").scrollTop, 250, "the place the reader was in the file");
});

// ── the page's half of a download: the bytes come in CHUNKS and become ONE save ──────────────────────

/**
 * **THE PAGE ASKS, AND IT IS THE ONLY THING A RELAYED PAGE CAN DO** (card t20261028-010039-c7a2). A frame
 * cannot carry a file, and a loopback URL names the READER's machine — so the frame carries a token and the
 * page fetches the bytes over `__event`, one chunk at a time, into one Blob.
 *
 * WHAT THIS PINS, in the order it can go wrong: the press ASKS at offset 0 with the frame's token; every
 * next request starts where the ANSWER said it ended (not `at + chunk`, which drops or duplicates at the
 * last, short answer); the base64's decoded length is checked against the length the answer states, so bytes
 * that inflate are refused instead of saved; and the Blob handed to the browser is the file itself.
 *
 * MUTANTS RUN AT ./ AND RED: (a) the page taking the next offset as `at + d.chunk` — the last request then
 * asks at 9 for a 7-byte file and gets nothing, so the save never happens; (b) an answer whose `length` is
 * not what its base64 decodes to — the page says so and saves nothing (the second half, deliberately broken).
 */
Deno.test("viewer page: Download asks for the bytes in chunks and hands the browser ONE blob", async () => {
  const file = new Uint8Array([0x00, 0xff, 0x80, 0x7f, 0x01, 0x02, 0x03]);
  const CHUNK = 3;
  const frame: Frame = {
    kind: "download",
    path: "/w/mystery.bin",
    display: "mystery.bin",
    version: 1,
    text: "",
    hash: "",
    bytes: file.byteLength,
    lines: 0,
    editable: false,
    noEdit: "not text",
    downloadable: true,
    note: "file cannot be displayed. Click download to download.",
    download: { token: "tok-1", name: "mystery.bin", bytes: file.byteLength, chunk: CHUNK },
    line: null,
    crumbs: [],
  };
  const reply = (body: Frame) =>
    Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(body),
    } as unknown as Response);
  const asked: { event: string; data: Frame }[] = [];
  const wire = async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { event: string; data: Frame };
    asked.push(body);
    if (body.event !== "download") return await reply({ action: "show", data: frame });
    const at = Number(body.data.offset ?? 0);
    const piece = file.slice(at, at + CHUNK);
    return await reply({
      action: "bytes",
      data: {
        token: body.data.token,
        offset: at,
        length: piece.byteLength,
        b64: btoa(String.fromCharCode(...piece)),
        done: at + piece.byteLength >= file.byteLength,
      },
    });
  };
  const p = await runPage("http://127.0.0.1:1/session/w1/app/viewer/", null, wire);
  // THE PRESS IS ASYNCHRONOUS NOW (it is several requests), so the page is given its ticks and the save is
  // what the test waits for — a bounded loop, because a page that never saves must fail here and not hang.
  p.el("download").disabled = false;
  p.el("download").onclick!();
  let saved = null;
  for (let i = 0; i < 40 && saved === null; i++) {
    await p.settle();
    saved = await p.saved();
  }
  assertEquals(
    asked.filter((a) => a.event === "download").map((a) => Number(a.data.offset)),
    [0, 3, 6],
    "one request per chunk, each starting where the LAST ANSWER ended",
  );
  assertEquals(asked[1].data.token, "tok-1", "and every one of them names the frame's own token");
  assert(saved, "the press saved something: " + p.el("status").textContent);
  assertEquals(saved.name, "mystery.bin", "saved under the file's own name");
  assertEquals(
    [...saved.bytes],
    [...file],
    "ONE blob holding the file's bytes, including the ones no decoder survives",
  );

  // ── AND A CHUNK THAT LIES ABOUT ITS LENGTH IS REFUSED, NOT SAVED ──
  const liar = async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { event: string; data: Frame };
    if (body.event !== "download") return await reply({ action: "show", data: frame });
    // THREE BYTES OF BASE64, AND A `length` OF TWO: 4/3 inflation and a mis-sliced buffer look like this.
    return await reply({
      action: "bytes",
      data: {
        token: "tok-1",
        offset: 0,
        length: 2,
        b64: btoa(String.fromCharCode(...file)),
        done: true,
      },
    });
  };
  const q = await runPage("http://127.0.0.1:1/session/w1/app/viewer/", null, liar);
  q.el("download").disabled = false;
  q.el("download").onclick!();
  for (let i = 0; i < 20; i++) await q.settle();
  assertStringIncludes(
    q.el("status").textContent,
    "decoded to 7 bytes, not the 2 it stated",
    "the page says what is wrong instead of saving a file that is not the one on disk",
  );
  assertEquals(await q.saved(), null, "and nothing was handed to the browser");
});

/**
 * **THE CARD'S OWN ACCEPTANCE, END TO END, ON A PHONE'S CARRIAGE** (card t20261028-010039-c7a2): a viewer
 * page reached through the RELAY presses Download and the file is saved.
 *
 * THE PAGE HERE IS THE REAL ONE and the server is the REAL one; what is faithful rather than real is the
 * edge — and it is faithful in the one thing that matters. The page's address is relayed
 * (`/server/<device>/session/<sess>/app/<name>/`), the ONLY request that leaves it is one the relay's worker
 * CARRIES
 * (`CARRIED_FRAME`, imported from `relay/peer/sw_source.ts`), and anything else is a NETWORK REFUSAL —
 * exactly what `http://127.0.0.1:<port>/d/<token>` is on a phone, which runs no loombot. So a page that went
 * back to naming a loopback URL cannot pass this test, and the bytes are compared to the file on disk.
 *
 * SEVERAL MB AND A SHORT LAST CHUNK, on purpose: 5 MiB + 123 bytes is eleven answers, ten full and one of
 * 123, and a boundary that dropped or duplicated a byte would show up in the comparison rather than in a
 * plausible-looking length.
 */
Deno.test("viewer chain: a RELAYED page's Download saves the file's own bytes, on a carriage with no loopback", async () => {
  await withChain(async (c) => {
    const size = 5 * 1024 * 1024 + 123;
    const disk = new Uint8Array(size);
    for (let i = 0; i < size; i++) disk[i] = (i * 91 + 7) % 256;
    assert(disk.some((v) => v >= 0x80), "the file really holds bytes no UTF-8 decoder survives");
    await Deno.writeFile(c.ws + "/blob.bin", disk);
    await c.show("blob.bin");
    await c.untilTitle("blob.bin");

    // THE PRESS, as a person makes it. It is asynchronous now (several requests), so the test waits for the
    // SAVE — bounded, and the failure names what the page said instead of hanging.
    c.p.el("download").onclick!();
    let saved: { name: string; bytes: Uint8Array } | null = null;
    for (let i = 0; i < 400 && saved === null; i++) {
      saved = await c.p.saved();
      if (saved === null) await sleep(20);
    }
    assert(
      saved !== null,
      "a relayed page saved the file; it said: " + JSON.stringify(c.p.el("status").textContent),
    );
    assertEquals(saved.name, "blob.bin", "saved under the file's own name");
    assertEquals(saved.bytes.byteLength, size, "the whole file, not a prefix of it");
    assertEquals(
      saved.bytes.every((v, i) => v === disk[i]),
      true,
      "byte for byte the file on disk",
    );
    // AND EVERY BYTE CAME THROUGH THE APP'S OWN CHANNEL: one request per chunk, all of them `__event`.
    const chunks = c.sent.filter((s) => s.event === "download");
    const CHUNK = 512 * 1024;
    assertEquals(
      chunks.map((s) => Number(s.data.offset)),
      Array.from({ length: Math.ceil(size / CHUNK) }, (_, i) => i * CHUNK),
      "contiguous offsets, each one where the last answer ended",
    );
  }, true);
});

// ── one writer per fact (card t20261028-022447-aa96, and the bug it came from) ─────────────────────────
/**
 * **THE HEADER HAS ONE WRITER, AND THIS IS THE BUG THAT PUT IT THERE** (Xiaohu, 2026-10-27): `#title` and
 * `#path` were written by `draw` AND by the stale paint, and the LATER one won - so a fix at the first
 * site looked like it did nothing, and the header showed the folder after the file's name twice. The rule
 * is a test and not a comment because a second writer is invisible in a diff: one line inside another
 * function.
 *
 * WHAT THIS PINS is the header, deliberately and nothing else: the rest of the chrome is each kind's own
 * (`#list`, `#notice`, `#pdf`), while the header — the title, the path and now the crumb its row leads —
 * is the one element every frame writes the same thing to.
 */
Deno.test("viewer page: the header has exactly one writer, and it is header()", async () => {
  // THE SOURCE, not the page loombot serves: this reads `function header(` by name and counts the lines
  // that write the header, and the build renames every one of those bindings (2026-11-09).
  const app = await Deno.readTextFile("loom/library/file-viewer/src/app.js");
  const lines = app.split("\n");
  const at = lines.findIndex((l) => l.startsWith("function header("));
  assert(at >= 0, "the one writer function is header()");
  let end = at + 1;
  while (end < lines.length && lines[end] !== "}") end++;
  const writes: number[] = [];
  lines.forEach((l, i) => {
    if (/el\("(title|path)"\)\.[a-zA-Z]+\s*=/.test(l)) writes.push(i);
  });
  assert(writes.length > 0, "the header is written somewhere");
  for (const i of writes) {
    assertEquals(
      i > at && i < end,
      true,
      "line " + (i + 1) + " writes the header outside header(): " + lines[i].trim(),
    );
  }
});

// ── DIAG (temporary): the walk over the owner's ordinary sequences ────────────────────────────────────
// ── A RELOAD KEEPS THE WALK THE BROWSER KEPT (card t20261118: the owner's "back 经常是灰色的") ──────────

/**
 * **THE OWNER'S REPORT, AND THE ONE CASE IT IS TRUE IN** (2026-11-12: "file viewer的back 按钮有问题，经常是
 * 灰色的。是不是浏览历史管理有问题").
 *
 * MEASURED FIRST, with the page's own probe: every move the page records fills `past`, and the row is
 * `past.length === 0` — so a document that has moved once has a Back, and the landing is grey. The case that
 * is NOT right is a document REPLACING ANOTHER at the same address (a frame reload, a re-registration, an
 * eviction and re-open — the panel does all three): `history.state` survives the reload and the entries
 * behind do too, but `past`/`named` lived in the document, so the press was GREY over a real walk — and the
 * browser's own Back then landed on an entry this document could not name, said nothing, and RENAMED it to
 * the view on screen (measured: entries ["/w/a.md","/w/b.md"] became ["/w/b.md","/w/b.md"], the picture did
 * not move, twice).
 *
 * SO THE NAMES ARE KEPT WHERE THE READ IS KEPT, and adopted by a document that ARRIVES ON AN ENTRY A VIEWER
 * DOCUMENT NAMED (`history.state.loomView` already naming the view on screen, read before the landing
 * renames it). A FRESH OPEN is a frame navigation with no state at all, so it stays grey — the state the
 * owner asked for on 2026-11-11 — and that is the negative control at the end.
 */
Deno.test("viewer page: a reload keeps the walk, and a fresh open is still grey", async () => {
  const file = (n: string): Record<string, unknown> => ({
    ...TS,
    kind: "markdown",
    path: "/w/" + n,
    display: n,
    text: "# " + n + "\n",
    hash: "h-" + n,
    html: "<h1>" + n + "</h1><p>body of " + n + "</p>",
    crumbs: [{ name: "w", path: "/w" }],
  });
  const store = new Map<string, string>();
  // THE WALK: the landing (a.md), then a move (b.md) — one entry behind, and it is a.md.
  const one = await runPage(undefined, store);
  await one.up(file("a.md"));
  assert(one.el("back").disabled, "the landing has nothing behind it");
  await one.up(file("b.md"));
  assertEquals(
    one.el("back").disabled,
    false,
    "positive control: one move, somewhere to go back to",
  );
  assertEquals(one.history.entries(), ["/w/a.md", "/w/b.md"], "and the browser has both entries");

  // ── THE RELOAD: one tab's entries, one store, a NEW document ──
  const two = await runPage(
    undefined,
    store,
    undefined,
    [...one.history.trail],
    one.history.at(),
  );
  // THE APP RECONNECTS AND SAYS WHAT IT IS SHOWING — the same view memory painted, which is the landing.
  await two.up(file("b.md"));
  assertEquals(
    two.history.entries(),
    ["/w/a.md", "/w/b.md"],
    "the browser kept both entries across the reload — which is the whole of what `timeOrigin` losing them",
  );
  assertEquals(
    two.probe()?.past,
    ["/w/a.md"],
    "and the new document stands where the old one stood",
  );
  assertEquals(
    two.probe()?.named,
    ["/w/a.md", "/w/b.md"],
    "it can NAME the entry behind it, which is what the press needs and what it could not do before",
  );
  assertEquals(two.el("back").disabled, false, "SO THE ROW IS NOT GREY OVER A REAL WALK");
  // AND THE WALK IS IN THE STORE beside the read, which is where the next document reads it.
  assert(
    [...store.keys()].some((k) => k.endsWith(":walk")),
    "the walk went to the store with the read: " + [...store.keys()].join(","),
  );

  // AND THE PRESSURE IS THE BROWSER'S OWN BACK: one `open_path`, the entry it landed on still named, and the
  // picture moves. Before the fix this press asked nothing and RENAMED /w/a.md to /w/b.md.
  await two.answers({ action: "show", data: file("a.md") });
  two.history.back();
  await two.settle();
  const sent = two.lastSent("open_path")!;
  assertEquals(
    [sent.path, sent.back],
    ["/w/a.md", true],
    "one request, for the view behind, as a BACK",
  );
  assertEquals(
    two.el("title").textContent,
    "a.md",
    "and the file that was behind is on the screen",
  );
  assertEquals(
    two.history.entries(),
    ["/w/a.md", "/w/b.md"],
    "the entry it walked onto is UNCHANGED — a walk is not a reason to rename where the browser went",
  );
  assertEquals(
    two.el("back").disabled,
    true,
    "the landing is the end of this walk, as it always was",
  );

  // ── THE NEGATIVE CONTROL, and it is the owner's own 2026-11-11 ask: a FRESH OPEN over a store that holds a
  // walk is a new entry with no state, so it is GREY. Nothing is inherited by a document that did not replace
  // one at this address.
  const three = await runPage(undefined, store);
  await three.up(file("b.md"));
  assertEquals(three.probe()?.past, [], "a fresh open stands on a walk of nothing");
  assertEquals(
    three.el("back").disabled,
    true,
    "so its Back is grey, with nothing behind it to go to",
  );
});
/**
 * **THE HISTORY TABLE** (card t20261118, the owner's follow-up: "back 灰色那个问题我是担心 history 有没有被正确
 * 更新。你审过 history 的更新逻辑吗？" — is `history` itself written correctly: the right call, at the right
 * moment, with the right state?).
 *
 * ONE ROW PER EVENT, and each row is the browser's OWN entry list — not the page's model of it:
 *
 *   1. the KEPT paint of a new document (memory, before any answer)   -> nothing, or a write?
 *   2. the LANDING (the app's first frame)                            -> replaceState or pushState?
 *   3. the same view drawn again                                      -> a second entry a Back cannot tell apart?
 *   4. a MOVE                                                         -> pushState, once
 *   5. a RELOAD over the same entries and states                      -> adopted, and the state before/after
 *   6. the browser's BACK                                             -> back() + popstate, and no write
 *   7. a popstate onto an entry THIS document cannot name              -> what is written to THAT entry
 *   8. a FRAME NAVIGATION (eviction, re-open: a new joint entry)       -> what the old document's entries become
 *
 * THE COLUMN THAT DECIDES IS `entries`: `replaceState` rewrites the entry it is standing on and `pushState`
 * appends one, so a landing that pushed would show `[null, "/w/a.md"]` where a landing that replaced shows
 * `["/w/a.md"]`. Rows 7 and 8 are the ones the previous audit never printed: what happens to an entry the
 * document that is standing on it cannot name.
 *
 * WHAT IT COSTS: nothing outside this file — the fake browser in `runPage` already is a history (`pushState`
 * appends, `replaceState` rewrites, `back()` fires the real popstate for the entry it moved to), so the whole
 * table runs in-process and every entry's name can be read, which a real browser allows only by walking it.
 * The REAL `history.length` numbers are in `test/browser-test/viewer_back_reload.ts`.
 */
Deno.test("viewer page: THE HISTORY TABLE — every write, the state it leaves, and what a Back can name", async () => {
  type Page = Awaited<ReturnType<typeof runPage>>;
  const file = (n: string): Record<string, unknown> => ({
    ...TS,
    kind: "markdown",
    path: "/w/" + n,
    display: n,
    text: "# " + n + "\n",
    hash: "h-" + n,
    html: "<h1>" + n + "</h1><p>body of " + n + "</p>",
    crumbs: [{ name: "w", path: "/w" }],
  });
  const folder = (): Record<string, unknown> =>
    listingOf("/w", "w", [], { crumbs: [{ name: "w", path: "/w" }] });
  /** THE TABLE'S ROWS: the browser's entries, the entry the page stands on, and the page's own model. */
  const rows: Record<string, unknown>[] = [];
  const row = (event: string, p: Page, more: Record<string, unknown> = {}) => {
    const s = (p.probe() ?? {}) as Record<string, unknown>;
    const r: Record<string, unknown> = {
      event,
      length: p.history.trail.length,
      entries: p.history.entries(),
      at: p.history.at(),
      here: s.here,
      state: s.state,
      past: s.past,
      named: s.named,
      walkable: s.walkable,
      landing: s.landingMarked,
      back: p.el("back").disabled ? "GREY" : "on",
      title: p.el("title").textContent,
      ...more,
    };
    rows.push(r);
    // PRINTED AS TAKEN, so a red assertion later still leaves the whole table measured.
    console.log(JSON.stringify(r));
    return r;
  };

  const store = new Map<string, string>();
  // ── 0/1. A FRESH DOCUMENT, AND ITS LANDING ────────────────────────────────────────────────────────
  const one = await runPage(undefined, store);
  row("0 a fresh document arrives (the incoming frame, drawn from nothing)", one);
  await one.up(file("a.md"));
  const landed = row("1 LANDING over a.md", one);
  assertEquals(
    [landed.length, landed.entries],
    [1, ["/w/a.md"]],
    "a landing REPLACES the entry the document arrived on — a push would be [null, '/w/a.md']",
  );
  assertEquals(
    landed.state,
    { loomView: "/w/a.md" },
    "and the entry it replaced now names the view",
  );
  assertEquals(
    landed.back,
    "GREY",
    "a landing never pushes its own return, so there is nothing behind it",
  );

  // ── 2. THE SAME VIEW DRAWN AGAIN ──────────────────────────────────────────────────────────────────
  await one.changed(file("a.md"));
  const again = row("2 the SAME view drawn again", one);
  assertEquals(
    [again.length, again.entries],
    [1, ["/w/a.md"]],
    "a view already on an entry is not pushed onto a second one",
  );

  // ── 3. A MOVE ─────────────────────────────────────────────────────────────────────────────────────
  await one.changed(file("b.md"));
  const moved = row("3 MOVE to b.md", one);
  assertEquals(
    [moved.length, moved.entries, moved.at],
    [2, ["/w/a.md", "/w/b.md"], 1],
    "a move is ONE new entry, on the view it moved to",
  );
  await one.changed(file("b.md"));
  const remade = row("4 the move's own view drawn again", one);
  assertEquals(
    [remade.length, remade.entries],
    [2, ["/w/a.md", "/w/b.md"]],
    "a save or a refresh of the SAME view adds no entry: Back must stay one press from the file behind",
  );

  // ── 5. A RELOAD: the same entries, the same state, a NEW document ─────────────────────────────────
  const two = await runPage(undefined, store, undefined, [...one.history.trail], one.history.at());
  const before = row("5 a RELOAD arrives on the same entry (a kept read on the screen)", two);
  assertEquals(
    [before.length, before.entries, before.state],
    [2, ["/w/a.md", "/w/b.md"], { loomView: "/w/b.md" }],
    "the browser kept both entries AND the state of the one the document arrived on",
  );
  assertEquals(
    before.past,
    [],
    "nothing behind it YET: a new document stands on a walk of nothing",
  );
  await two.up(file("b.md"));
  const adopted = row("5b its landing: the walk is ADOPTED from the store", two);
  assertEquals(adopted.past, ["/w/a.md"], "what was behind is behind again");
  assertEquals(
    [adopted.length, adopted.entries],
    [2, ["/w/a.md", "/w/b.md"]],
    "and the landing wrote the state the entry ALREADY had — no new entry, no rename",
  );
  assertEquals(adopted.back, "on", "so the row is not grey over a real walk");

  // ── 6. THE BROWSER'S BACK ─────────────────────────────────────────────────────────────────────────
  await two.answers({ action: "show", data: file("a.md") });
  two.history.back();
  await two.settle();
  const walked = row("6 the browser's BACK", two, { asked: two.lastSent("open_path") });
  const walkedAsk = walked.asked as { path: string; back: boolean };
  assertEquals(
    [walkedAsk.path, walkedAsk.back],
    ["/w/a.md", true],
    "one request, for the view behind",
  );
  assertEquals(
    [walked.length, walked.entries, walked.at],
    [2, ["/w/a.md", "/w/b.md"], 0],
    "the press MOVED in history and wrote NOTHING: a walk is not a reason to rename where it landed",
  );
  assertEquals(
    [walked.title, walked.back],
    ["a.md", "GREY"],
    "and the landing is the end of that walk",
  );

  // ── 7. A popstate ONTO AN ENTRY THIS DOCUMENT CANNOT NAME ─────────────────────────────────────────
  // THE REAL CAUSE, not a rig trick: the app moved while the frame was away (an external edit, an agent's
  // show), so the walk record in the store names a view the app no longer shows. The gate that adopts a walk
  // (`record.here === here`) refuses it — correctly, because a walk recorded behind another place is not a
  // walk behind this one. The document therefore lands with nothing behind it, and the entries it arrived
  // among still name views IT never named.
  const three = await runPage(undefined, store, undefined, [...two.history.trail], 1);
  await three.up(file("c.md"));
  const dropped = row("7 a reload whose app now shows ANOTHER view: the walk is DROPPED", three);
  assertEquals(
    [dropped.past, dropped.back],
    [[], "GREY"],
    "the walk is not adopted when the record names another view: the gate is right",
  );
  assertEquals(
    dropped.entries,
    ["/w/a.md", "/w/c.md"],
    "the landing named the entry it arrived on — that IS the call — and left the entry behind it alone",
  );
  three.history.back();
  await three.settle();
  const unnamed = row("7b the browser's BACK onto an entry this document cannot name", three, {
    asked: three.lastSent("open_path"),
  });
  assertEquals(
    unnamed.asked,
    undefined,
    "the page does not ask for a view it never named — the guard stands",
  );
  assertEquals(
    unnamed.entries,
    ["/w/a.md", "/w/c.md"],
    "AND IT WRITES NOTHING TO THAT ENTRY: the popstate moved the browser, not the view, so the entry stands " +
      "for the view it always stood for (before this fix it was RENAMED: ['/w/c.md', '/w/c.md'])",
  );
  assertEquals(
    [unnamed.at, unnamed.here, unnamed.title],
    [0, "/w/c.md", "c.md"],
    "the screen did not move, which is why a write there would be a name for a view that entry is not",
  );

  // ── 8. A FRAME NAVIGATION: an eviction and re-open, a session switch (a NEW JOINT ENTRY) ──────────
  // **WHAT A FRAME NAVIGATION DOES TO THE JOINT HISTORY, MEASURED IN CHROME THE SAME DAY** (`test/browser-test/
  // viewer_back_reload.ts`, step 5): it takes the NEXT entry, discarding whatever was ahead — the browser's own
  // count was 3 at index 1 before a re-point and 3 at index 2 after it, because the entry the old document had
  // pushed and then backed away from was thrown away. From a terminal position that is exactly an append, and
  // here the old document stood at index 0 of 2 (it had backed onto /w/a.md), so the shape is a truncation:
  // the entries BEHIND it are untouched, the one AHEAD of it is gone, and the new document inherits nothing.
  const four = await runPage(
    undefined,
    store,
    undefined,
    [...three.history.trail.slice(0, -1), null],
    three.history.trail.length - 1,
  );
  const evicted = row("8 FRAME NAVIGATION: a new document on the entry the old one stood on", four);
  assertEquals(evicted.length, 2, "a frame navigation appends nothing: it takes that entry over");
  assertEquals(
    evicted.entries,
    ["/w/a.md", null],
    "the entries behind the old document's survive, and the one it stood on is UNNAMED for its successor",
  );
  assertEquals(
    [evicted.past, evicted.back],
    [[], "GREY"],
    "and the new document stands on a walk of nothing: an eviction is indistinguishable from a fresh open",
  );
  await four.up(file("b.md"));
  const relanded = row("8b its landing", four);
  assertEquals(
    [relanded.length, relanded.entries],
    [2, ["/w/a.md", "/w/b.md"]],
    "the landing REPLACED the entry it arrived on, and touched no other — /w/c.md's entry is gone with the " +
      "document that was standing on it",
  );

  // ── 9. A KEPT READ PAINTS AND WRITES NOTHING ──────────────────────────────────────────────────────
  // The store holds a kept read of b.md; the app now shows a FOLDER. Memory paints the file before any
  // answer, and the app's frame is a MOVE away from it — the one shape where a write would be visible.
  const five = await runPage(
    undefined,
    store,
    undefined,
    [...four.history.trail, null],
    four.history.trail.length,
  );
  const kept = row("9 a new document's KEPT READ on the screen, no answer yet", five);
  assertEquals(
    [kept.entries, kept.here],
    [["/w/a.md", "/w/b.md", null], "/w/b.md"],
    "MEMORY IS ON THE SCREEN AND IN NO ENTRY: the kept paint writes nothing at all",
  );
  assertEquals(kept.past, [], "and it is not a view this document went to");
  await five.up(folder());
  const fromMemory = row("9b the app's own frame (a FOLDER, a view away from memory's)", five);
  assertEquals(
    [fromMemory.entries, fromMemory.past, fromMemory.back],
    [["/w/a.md", "/w/b.md", "/w"], [], "GREY"],
    "the landing replaced its own entry, and memory's file was NOT pushed onto the walk behind a Back",
  );

  console.log("THE HISTORY TABLE: " + rows.length + " rows, printed above as they were taken");
});

removeScratchAtEnd();
