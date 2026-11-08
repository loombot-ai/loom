// loombot registry: ONE AGENT PER WORKSPACE, where a workspace is a DIRECTORY.
//
// `Registry` takes {indexFile, sessionOptions}: a workspace IS a directory, so renaming one means MOVING it
// (a shell job) and deleting one ARCHIVES a conversation rather than destroying it. There are no typed ids.
//
// The properties under test are the ones the redesign turns on: the id comes from the path, the agent WORKDIR
// is the workspace (that is the capability grant), and the conversation is always
// <dir>/.loom/sessions/loombot/conversation.jsonl — the same file `loom --session loombot` in that directory
// opens. Browser-level behaviour is the Playwright script in `~/.loom/library/web-ui-testing`; the HTTP routes
// are `loombot_routes_test.ts`.
//
// TWO SAFETY RULES THIS FILE FOLLOWS, and they are not ceremony. HOME is a temp directory for the whole file,
// and every Registry is handed an explicit indexFile under a temp dir. Production reads
// ~/.loom/loombot/workspaces.json, so a suite that let that default through would register this machine repos
// into a person panel — and a test run against the real HOME has cost a live process tree here before.
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { join } from "@std/path";
import { until } from "./poll.ts";
import { existsSync } from "@std/fs";
import { readIndex, Registry } from "../loombot/registry.ts";
import { Session } from "../loom/session.ts";
import { appendSession, listSessions, sessionPath } from "../loom/sessions.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { FRONT_END_LINE } from "../loom/worker/system_prompt.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The closed set `WorkerStatus` is, plus nothing: a row whose status is one of these got it from a Worker. */

/** Two messages in the shape the `loom` CLI writes, used as a conversation that already exists. */
const HIST = [
  { role: "user" as const, from: "human", content: "REMEMBER-ME-FROM-DISK" },
  { role: "assistant" as const, from: "agent", content: "I-ANSWERED-EARLIER" },
];

interface Fixture {
  reg: Registry;
  /** Temp root for workspaces. NOT under HOME, so a label here is absolute unless a test asks otherwise. */
  root: string;
  home: string;
  indexFile: string;
  /**
   * The workdir the CALLER of `sessionOptions` spells — a real, writable directory that is no workspace.
   *
   * `serve.ts` passes `workdir: ""` and no `sessionFile` deliberately, because the registry overrides both
   * from the workspace. Spelling a live decoy instead of "" makes the override observable as a fact about
   * the filesystem: if it ever failed, a conversation would appear HERE.
   */
  decoy: string;
  /** A directory to open as a workspace, made under `root`. */
  mkws: (rel: string) => Promise<string>;
  /** A second Registry over the same index — the "restart loombot" case. */
  fresh: (indexFile?: string) => Registry;
  cleanup: () => Promise<void>;
}

async function fixture(): Promise<Fixture> {
  const root = await scratchDir("loombot_ws_");
  const home = join(root, "home");
  const decoy = join(root, "loombot-cwd");
  await Deno.mkdir(home, { recursive: true });
  await Deno.mkdir(decoy, { recursive: true });
  const script = join(root, "s.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify(Array.from({ length: 40 }, () => ({ final: "ACK" }))),
  );
  const indexFile = join(home, ".loom", "loombot", "sessions.json");
  const made: Registry[] = [];
  const make = (file: string) => {
    const reg = new Registry({
      home,
      indexFile: file,
      // PRODUCTION SHAPE, on purpose: the provider and the mode, no `sessionFile`, and a `workdir` that is
      // not a workspace. A fixture that spelled the workspace path here would be testing itself.
      sessionOptions: () => ({
        maxContext: DEFAULT_MAX_CONTEXT,
        workdir: decoy,
        provider: "scripted:" + script,
        task: "",
        mode: "interactive",
      }),
    });
    made.push(reg);
    return reg;
  };
  const reg = make(indexFile);
  return {
    reg,
    root,
    home,
    indexFile,
    decoy,
    mkws: async (rel: string) => {
      const p = join(root, rel);
      await Deno.mkdir(p, { recursive: true });
      return p;
    },
    fresh: (file?: string) => make(file ?? indexFile),
    cleanup: async () => {
      for (const r of made) await r.closeAll();
      await Deno.remove(root, { recursive: true }).catch(() => {});
    },
  };
}

/** Wait until `f()` holds, or fail — a turn completes asynchronously, and a hang would report nothing. */
// `until` is shared — tests/poll.ts. The copy here threw "timed out waiting for a condition", which
// named neither the condition nor the caller; the shared one takes the name as its first argument.

/** Every file under `dir`, as paths relative to it. Sorted, so an assertion can name the whole set. */
function filesUnder(dir: string, base = dir): string[] {
  const out: string[] = [];
  let entries: Deno.DirEntry[];
  try {
    entries = [...Deno.readDirSync(dir)];
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory) out.push(...filesUnder(p, base));
    else out.push(p.slice(base.length + 1));
  }
  return out.sort();
}

/**
 * The one spelling of a session's conversation, written out by hand so the test does not ask the code.
 *
 * `<dir>/.loom/sessions/<id>/conversation.jsonl` — the FOLDER IS THE SESSION'S ID, which is what lets two
 * sessions work in one directory. It was `<dir>/.loom/sessions/loombot/`, one name shared by every directory.
 */
function convoPath(dir: string, id: string): string {
  return join(dir, ".loom", "sessions", id, "conversation.jsonl");
}

function size(path: string): number {
  try {
    return Deno.statSync(path).size;
  } catch {
    return -1;
  }
}

/** The registered paths as the index file holds them — the PERSISTED list, not the in-memory one. */
/** The paths the index holds, in order — read by loombot's own reader, since the file also carries ids. */
function indexPaths(file: string): unknown {
  return readIndex(file);
}

/** One turn through a workspace, waited out. The scripted provider answers every request with ACK. */
async function turn(reg: Registry, id: string, text: string): Promise<void> {
  // Counted rather than matched: the second turn in one workspace already has an ACK on the page, so
  // "includes ACK" would return before the model had answered anything.
  const acks = () => JSON.stringify(reg.items(id)).split("ACK").length - 1;
  const before = acks();
  const s = await reg.open(id);
  s.send(text);
  await until(
    "the ack to reach the workspace",
    () => acks() > before,
    () => `acks=${acks()} before=${before}`,
  );
}
Deno.test("registry: create makes a NEW session every time, in the directory it is told", async () => {
  // **THE TEST THAT FLIPPED WITH THE MODEL** (2026-10-01). It pinned the opposite until now — that
  // registering was idempotent on the PATH, so "open workspace" twice was one workspace — and that was right
  // while a workspace WAS a directory: a second row would have meant two agents appending to one
  // conversation file. A session has its OWN conversation file now, so the second one IS a second session,
  // which is what makes "start a new one" the honest replacement for `clear`.
  //
  // STILL TRUE, and still worth breaking on purpose: the id is derived from the DIRECTORY's name and never
  // typed; two sessions in one directory get distinct ids; and each transcript lands in a folder named after
  // its own id, which is the file `loom --session <id>` in that directory opens.
  const f = await fixture();
  try {
    const api = await f.mkws("work/api");
    const first = f.reg.create(api);
    if (!first.ok) throw new Error("a real directory must be creatable in: " + first.reason);
    // **THE ID IS A COMPACT TIMESTAMP, NOT THE DIRECTORY'S NAME** (2026-10-01). It had to change: with ONE
    // loombot workdir every session in a process would have been handed the same slug, and the panel would
    // have read `loom`, `loom-2`, `loom-3`. A stamp is unique by construction, orderable, never reissued,
    // and it is what the run folders already carry — and it is never DISPLAYED, so its readability is not
    // a question anybody has to answer.
    assert(/^\d{8}T\d{6}/.test(first.sess.id), "the id is a stamp: " + first.sess.id);
    assert(!first.sess.id.includes("api"), "and never the directory name: " + first.sess.id);
    assertEquals(first.sess.path, api, "while the path it carries is the directory itself");
    await turn(f.reg, first.sess.id, "the-first-conversation");

    // THE SAME DIRECTORY, A SECOND SESSION — a new row, not the one that is already there.
    const again = f.reg.create(api);
    if (!again.ok) throw new Error("a second session must be creatable: " + again.reason);
    assert(again.sess.id !== first.sess.id, "the second session in this directory gets its own id");
    assertEquals(f.reg.sessions.size, 2, "two rows in the registry");
    assertEquals(f.reg.list().length, 2, "and two in the panel");
    await turn(f.reg, again.sess.id, "the-second-conversation");

    // A trailing slash is what a picker produces, and it is the same directory — so this is the THIRD session
    // in that directory, not the first in a directory called "api/".
    const slashed = f.reg.create(api + "/");
    assert(
      slashed.ok && slashed.sess.id !== first.sess.id && slashed.sess.id !== again.sess.id,
      "a trailing slash is the same directory, so a THIRD session, not a new name for one",
    );
    assertEquals(slashed.ok && slashed.sess.path, api);

    // EACH SESSION KEEPS ITS OWN TRANSCRIPT, which is the whole of why two may share a directory.
    const one = await Deno.readTextFile(convoPath(api, first.sess.id));
    const two = await Deno.readTextFile(convoPath(api, again.sess.id));
    assertStringIncludes(one, "the-first-conversation", "the first session keeps its history");
    assert(!one.includes("the-second-conversation"), "and only its own");
    assertStringIncludes(two, "the-second-conversation");
    assert(!two.includes("the-first-conversation"));

    // TWO directories, one basename — distinct ids, and distinct conversations, which is the point of it.
    const other = await f.mkws("other/api");
    const second = f.reg.create(other);
    if (!second.ok) throw new Error("the second api must be creatable: " + second.reason);
    assert(
      !JSON.stringify([first.sess.id, again.sess.id]).includes(second.sess.id),
      "a directory of the same name still gets an id of its own: " + second.sess.id,
    );
    assertEquals(second.sess.path, other);
    await turn(f.reg, second.sess.id, "a-different-conversation");
    assertEquals(
      indexPaths(f.indexFile),
      [api, api, api, other],
      "every session persisted, in the order it was created",
    );
  } finally {
    await f.cleanup();
  }
});
Deno.test("registry: a conversation in the OLD fixed folder is ADOPTED, once, by the session created there", async () => {
  // **THE MIGRATION** (2026-10-01). Every loombot before this one wrote its transcript to a FIXED folder,
  // `<dir>/.loom/sessions/loombot/`, because a workspace WAS a directory and there was only ever one
  // conversation in it. The folder is the session id now, so a session created in a directory that still has
  // the old one RENAMES it in place (`migrateTranscript`) — the id is what `loom --session <id>` resolves, so
  // a history left at the old spelling would be invisible: the row would be greeted as a brand new
  // conversation with the old one sitting beside it, which is the failure this test exists to catch.
  //
  // WOULD BREAK: dropping the `migrateTranscript(path, id)` call in `adopt` (the history is not found),
  // migrating into an existing folder (a session that already has its own transcript must keep it), and
  // handing the same history to a SECOND session in that directory.
  const f = await fixture();
  try {
    const repo = await f.mkws("legacy");
    const old = join(repo, ".loom", "sessions", "loombot");
    appendSession(join(old, "conversation.jsonl"), HIST);
    assert(
      existsSync(join(old, "conversation.jsonl")),
      "the premise: a transcript at the old spelling",
    );

    const r = f.reg.create(repo);
    if (!r.ok) throw new Error(r.reason);
    assert(!existsSync(join(old, "conversation.jsonl")), "and the old folder is gone, not copied");
    assertStringIncludes(
      await Deno.readTextFile(convoPath(repo, r.sess.id)),
      "REMEMBER-ME-FROM-DISK",
      "the history is at the session's own path",
    );
    // AND THE SESSION READS IT AS ITS OWN: the same bytes, through the same projection, and not as a new
    // conversation. This is what a person upgrading sees.
    const items = JSON.stringify(f.reg.items(r.sess.id));
    assertStringIncludes(items, "REMEMBER-ME-FROM-DISK", "the page shows the old request");
    assertStringIncludes(items, "I-ANSWERED-EARLIER", "and the reply to it");
    assert(!items.includes("Welcome to loom"), "not greeted as a new conversation");

    // A SECOND SESSION in that directory gets NONE of it — there is nothing left at the old spelling, and a
    // new session starts empty. Two rows, two transcripts, which is the whole point of naming the folder
    // after the session.
    const again = f.reg.create(repo);
    if (!again.ok) throw new Error(again.reason);
    assert(again.sess.id !== r.sess.id, "a second session is a second row");
    assert(!existsSync(convoPath(repo, again.sess.id)), "and it starts empty");
    assertEquals(JSON.stringify(f.reg.items(again.sess.id)), "[]");
  } finally {
    await f.cleanup();
  }
});
Deno.test("registry: a missing path and a FILE are refused with the reason, and nothing is written", async () => {
  // WOULD BREAK: registering whatever was typed puts a row in the panel that fails when it is clicked, and
  // writes it to the index so it comes back after a restart. The two reasons are different answers for a
  // person — make the directory, or you picked a file — so the message has to say which.
  const f = await fixture();
  try {
    const missing = join(f.root, "not-here");
    const bad = f.reg.create(missing);
    if (bad.ok) throw new Error("a missing directory must be refused, got id " + bad.sess.id);
    assertStringIncludes(bad.reason, "no such directory");
    assertStringIncludes(bad.reason, missing, "the reason names the path, or it answers nothing");

    const file = join(f.root, "notes.md");
    await Deno.writeTextFile(file, "a file is not a workspace");
    const notDir = f.reg.create(file);
    if (notDir.ok) throw new Error("a file must be refused, got id " + notDir.sess.id);
    assertStringIncludes(notDir.reason, "not a directory");
    assertStringIncludes(notDir.reason, file);

    assertEquals(f.reg.sessions.size, 0, "a refusal is not a row");
    assertEquals(existsSync(f.indexFile), false, "and the index was never written");
    // Not because writing is broken — the same registry writes it for a directory that is real.
    const good = f.reg.create(await f.mkws("real"));
    if (!good.ok) throw new Error(good.reason);
    assertEquals(indexPaths(f.indexFile), [join(f.root, "real")]);
  } finally {
    await f.cleanup();
  }
});

Deno.test("registry: the index is PERSISTENCE, and a file it cannot read STOPS the start", async () => {
  // WOULD BREAK, first half: the list of directories you have opened would live only in the process, so a
  // restart of loombot empties the panel and every workspace has to be found and opened again.
  //
  // Second half is A REFUSAL, and it replaced a deliberate tolerance (2026-11-04). The tolerance read a
  // corrupt index as "no sessions", and that came up as a panel that was quietly empty — which is exactly the
  // failure nobody can see, because an empty panel looks like a machine that had never run. The file now has
  // ONE shape and a read that meets another throws, naming the file and the shape it wants.
  const f = await fixture();
  try {
    const a = await f.mkws("alpha");
    const b = await f.mkws("beta");
    f.reg.create(a);
    f.reg.create(b);

    const restart = f.fresh();
    assertEquals(
      restart.list().map((r) => r.path),
      [a, b],
      "a second Registry over the same index lists the same workspaces",
    );
    // AS A SET, because the ORDER differs between the two: a fresh registry seeds its closed-group order
    // from the last write to each conversation (all zero here), so ties come back in index order. The
    // claim being pinned is the ids, which are STORED rather than derived again at every read.
    assertEquals(
      [...restart.list()].map((r) => r.id).sort(),
      [...f.reg.list()].map((r) => r.id).sort(),
      "under the SAME ids: they are STORED, not derived again at every read",
    );
    for (const id of f.reg.list().map((r) => r.id)) {
      assert(/^\d{8}T\d{6}/.test(id), "and an id is a compact timestamp: " + id);
    }

    const corrupt = join(f.home, "corrupt.json");
    await Deno.writeTextFile(corrupt, "{ this is not json");
    const refused = assertThrows(
      () => f.fresh(corrupt),
      Error,
      "is not the session index this loombot reads",
    );
    assertStringIncludes(refused.message, corrupt, "and the message names the file");

    // A BARE ARRAY OF PATHS was the spelling from before ids were stored, and it was READ once (the registry
    // derived an id for every row and wrote the file back). That reader is gone: it is refused by name too.
    const bare = join(f.home, "bare.json");
    await Deno.writeTextFile(bare, JSON.stringify([a, 7, null]));
    assertStringIncludes(
      assertThrows(() => f.fresh(bare), Error, "is not the session index this loombot reads")
        .message,
      "a bare array",
    );

    assertEquals(
      f.fresh(join(f.home, "nope", "missing.json")).list(),
      [],
      "a missing index is an empty list too — this is the first run of loombot",
    );
  } finally {
    await f.cleanup();
  }
});
Deno.test("registry: the conversation is the SESSION's own file, and the agent is OPENED at it", async () => {
  // THE BUG THE REDESIGN WAS FOR, and the one worth breaking on purpose. `list()` folds in `listSessions`,
  // which lists the folder shape; the call site spelled a flat `<id>.jsonl`. So a conversation the CLI had
  // written was listed with its turn count, clicked, opened at a path that did not exist, projected empty and
  // greeted as a new conversation — then written BESIDE itself, leaving one conversation two files.
  //
  // WOULD BREAK: `conversationFile` pointing at the legacy flat path, or `open()` taking `sessionFile` from
  // the caller (which spells none) — measured, the landed code did exactly that and wrote no file at all,
  // so the history a person can see in the list vanishes the moment they click the row.
  const f = await fixture();
  try {
    const repo = await f.mkws("repo");
    const r = f.reg.create(repo);
    if (!r.ok) throw new Error(r.reason);
    assertEquals(
      f.reg.conversationFile(r.sess),
      convoPath(repo, r.sess.id),
      "one spelling, inside the directory the session works in",
    );
    // Not merely equal to a constant: it is what the CLI resolves in that directory, which is the claim
    // that makes loombot and `loom --session loombot` two front ends on ONE conversation.
    assertEquals(
      f.reg.conversationFile(r.sess),
      sessionPath(r.sess.id, repo),
      "and the CLI resolves --session <id> in that directory to the same file",
    );

    // A conversation already there, written by the CLI writer at that path, before anything is opened.
    appendSession(convoPath(repo, r.sess.id), HIST);
    const row = f.reg.list().find((x) => x.id === r.sess.id);
    assert(row, "the workspace is listed");
    assertEquals(
      row.turns,
      1,
      "with the one request the file holds — so a blank page would contradict the list",
    );
    assertEquals(row.title, "REMEMBER-ME-FROM-DISK", "titled by the request in THIS session");
    assertStringIncludes(
      JSON.stringify(f.reg.items(r.sess.id)),
      "REMEMBER-ME-FROM-DISK",
      "and a session nobody has opened projects its file",
    );

    const live = await f.reg.open(r.sess.id);
    const shown = JSON.stringify(f.reg.items(r.sess.id));
    assertStringIncludes(shown, "REMEMBER-ME-FROM-DISK", "the OPENED session holds the history");
    assertStringIncludes(shown, "I-ANSWERED-EARLIER", "both sides of it");
    assert(
      !shown.includes("Welcome to loom."),
      "a resumed conversation is not greeted as new: " + shown,
    );
    // Pinned on the SESSION and not only the projection, which the file alone would already satisfy.
    assertStringIncludes(
      JSON.stringify(live.rollout.root?.transcript ?? []),
      "REMEMBER-ME-FROM-DISK",
      "the session was opened AT that file, not beside it",
    );

    // A turn, and the file grows AT THAT PATH AND NOWHERE ELSE.
    const was = size(convoPath(repo, r.sess.id));
    await turn(f.reg, r.sess.id, "a-brand-new-turn");
    await f.reg.close(r.sess.id);
    assert(
      size(convoPath(repo, r.sess.id)) > was,
      "the turn landed in the file that already held the history",
    );
    const body = await Deno.readTextFile(convoPath(repo, r.sess.id));
    assertStringIncludes(body, "REMEMBER-ME-FROM-DISK", "which still holds it");
    assertStringIncludes(body, "a-brand-new-turn", "and the new turn was appended to it");
    assertEquals(
      filesUnder(repo).filter((p) => p.endsWith("conversation.jsonl")),
      [join(".loom", "sessions", r.sess.id, "conversation.jsonl")],
      "ONE conversation file, in the folder named after the session: " +
        JSON.stringify(filesUnder(repo)),
    );
    assertEquals(
      filesUnder(join(repo, ".loom", "sessions")).filter((p) => !p.includes("/")),
      [],
      "and nothing in the legacy flat shape beside it: " + JSON.stringify(filesUnder(repo)),
    );
    // ONE ROW FOR THE ONE SESSION IN THIS DIRECTORY — `listSessions` is the CLI's own lister, so this is
    // the same fact `loom` sees, keyed by the id that is also the folder's name.
    assertEquals(
      listSessions(repo).filter((i) => i.id === r.sess.id).length,
      1,
      "one session, one conversation on disk",
    );
    assertEquals(filesUnder(f.decoy), [], "and nothing where the CALLER spelled its workdir");
  } finally {
    await f.cleanup();
  }
});

Deno.test("registry: a session is opened with the WEB front end — told to the root, recorded in run.json", async () => {
  // MUTANT: delete the frontEnd line in Registry.open. The root is told nothing and run.json records none.
  const f = await fixture();
  try {
    const repo = await f.mkws("fe");
    const r = f.reg.create(repo);
    if (!r.ok) throw new Error(r.reason);
    const s = await f.reg.open(r.sess.id);
    const rec = JSON.parse(Deno.readTextFileSync(join(s.runDir, "run.json")));
    assertEquals(rec.frontEnd, "web");
    assertStringIncludes(s.start().transcript[0].content as string, FRONT_END_LINE.web);
  } finally {
    await f.cleanup();
  }
});

Deno.test("registry: a session names the REGISTRY's home library — never the process's HOME", async () => {
  // tracking:a-test-leaks-its-temporary-home. Every loombot test used to point the PROCESS's HOME at its temp
  // dir, and `deno test --parallel` shares one process: loombot_notices_test was measured red 1 in 10 fast-lane
  // runs on main with app_register's temp home in its system prompt. Now the registry is handed its home and
  // every session it opens names `<home>/.loom/library` (and grants it) from that, while HOME stays put.
  // MUTANT: `home: given.home` in Registry.start (the session falls back to the process's HOME) — red here.
  const f = await fixture();
  try {
    assert(
      f.home !== Deno.env.get("HOME"),
      "the fixture's home must differ from the process's to prove anything",
    );
    const repo = await f.mkws("homed");
    const r = f.reg.create(repo);
    if (!r.ok) throw new Error(r.reason);
    const s = await f.reg.open(r.sess.id);
    const system = s.start().transcript[0].content as string;
    assertStringIncludes(
      system,
      join(f.home, ".loom", "library", "SKILL.md") + "\u0060 — read in EVERY workdir",
    );
    const real = Deno.env.get("HOME");
    if (real) {
      assert(!system.includes(join(real, ".loom", "library")), "and not the process's HOME");
    }
  } finally {
    await f.cleanup();
  }
});

Deno.test("registry: the agent workdir IS the session's directory, never the one loombot started in", async () => {
  // THE CAPABILITY GRANT. `workdir` is read and write scope and it is what the prompt tells the agent it
  // has, so handing over loombot own cwd — `~` in production — would give an agent opened for ~/work/api the
  // whole of home to write in. The fixture spells a decoy directory for exactly the reason `serve.ts`
  // spells "": the workspace must win over whatever the caller said.
  //
  // WOULD BREAK: `Session.open(this.opts.sessionOptions(...))` with no override. Measured against the
  // landed code, that is what it did — the agent ran with the caller workdir and wrote nothing in the
  // workspace at all.
  const f = await fixture();
  try {
    const repo = await f.mkws("granted");
    const r = f.reg.create(repo);
    if (!r.ok) throw new Error(r.reason);
    const s = await f.reg.open(r.sess.id);
    assertEquals(
      s.rollout.root?.workdir,
      repo,
      "the root agent workdir is the workspace directory",
    );
    assert(s.rollout.root?.workdir !== f.decoy, "and never the one the caller spelled");

    // The greeting is where the agent is TOLD what it has, so those two cannot disagree on screen either.
    const greeting = JSON.stringify(f.reg.items(r.sess.id));
    assertStringIncludes(
      greeting,
      "Welcome to loom.",
      "a workspace with nothing said in it is greeted",
    );
    assertStringIncludes(greeting, repo, "and the greeting names the workspace as the workdir");
    assert(!greeting.includes(f.decoy), "not the caller directory");

    await turn(f.reg, r.sess.id, "write-something");
    await f.reg.close(r.sess.id);
    assertEquals(filesUnder(f.decoy), [], "nothing was written in the directory the caller named");
    assert(
      size(convoPath(repo, r.sess.id)) > 0,
      "and the conversation is inside the directory, where the grant is",
    );
  } finally {
    await f.cleanup();
  }
});
Deno.test("registry: delete drops the row, rewrites the index, and ARCHIVES the conversation", async () => {
  // **WHAT REPLACED `forget` AND `clear`** (2026-10-01). Forget left the row off the panel and the conversation where
  // it was, because a workspace WAS a directory: opening the folder again brought the history back. A
  // session is CREATED rather than opened, so a dropped row would never come back — and the transcripts are
  // cheap, so the honest verb archives: `<dir>/.loom/sessions/<id>/conversation.jsonl` becomes
  // `deleted-<stamp>.jsonl` beside itself, nothing is left at the live path, and the run folders nothing is
  // holding open are pruned.
  //
  // WOULD BREAK: an index not rewritten (the row is back after a restart, so the delete only hid it for one
  // process); the archive written OVER the conversation (a delete that loses the record); the id handed back
  // to a session created afterwards (a tab left open on the deleted id would reconnect to somebody else's
  // agent, which is the whole reason ids are retired).
  const f = await fixture();
  try {
    const gone = await f.mkws("keeper");
    const stay = await f.mkws("stayer");
    const keeper = f.reg.create(gone);
    const stayer = f.reg.create(stay);
    if (!keeper.ok || !stayer.ok) throw new Error("both must be creatable");
    await turn(f.reg, keeper.sess.id, "do-not-lose-this");
    const file = convoPath(gone, keeper.sess.id);
    const bytes = size(file);
    assert(bytes > 0, "the turn was saved");

    const r = await f.reg.delete(keeper.sess.id);
    assertEquals(r.ok, true, "delete reports that it removed a row");
    assert(r.archived, "and says where the archive went");
    assertEquals(
      join(r.archived, ".."),
      join(file, ".."),
      "the archive sits beside the conversation",
    );
    assert(
      /^deleted-\d{8}T\d{6}\.jsonl$/.test(r.archived.split("/").pop() ?? ""),
      "named deleted-<stamp>.jsonl, the way compaction archives the head it replaces, got " +
        r.archived,
    );
    assertStringIncludes(
      await Deno.readTextFile(r.archived),
      "do-not-lose-this",
      "with every word of it in the archive",
    );
    assertEquals(existsSync(file), false, "and no conversation left at the live path");

    assertEquals(f.reg.sessions.has(keeper.sess.id), false, "the row is gone");
    assertEquals(
      f.reg.list().map((x) => x.id),
      [stayer.sess.id],
      "and the panel keeps the other one",
    );
    assertEquals(
      indexPaths(f.indexFile),
      [stay],
      "the index was rewritten, not merely edited in memory",
    );
    assertEquals(
      f.fresh().list().map((x) => x.path),
      [stay],
      "measured through a restart, which is the only thing the index is for",
    );
    assertEquals(
      (await f.reg.delete(keeper.sess.id)).ok,
      false,
      "deleting what is not a row is false, not a throw",
    );

    // **THE ID IS NOT HANDED BACK** — the difference between a retired id and a freed one, and what keeps a
    // tab still open on the deleted session from reconnecting to a session somebody started after it.
    const back = f.reg.create(gone);
    if (!back.ok) throw new Error(back.reason);
    assert(
      back.sess.id !== keeper.sess.id,
      "a new session in that directory gets an id of its own",
    );
    // UNNAMED rather than "(nothing said yet)": with LAZY CREATION a session always comes into existence
    // with a request in it, so the only row that can have no name is one whose transcript is empty — which
    // is this one, made by hand and never typed into. The old string described a session that could exist
    // before anybody had said anything, and that state is gone.
    assertEquals(f.reg.list().find((x) => x.id === back.sess.id)?.title, "(unnamed)");
    assert(
      !JSON.stringify(f.reg.items(back.sess.id)).includes("do-not-lose-this"),
      "and the deleted conversation does not come back with it",
    );
  } finally {
    await f.cleanup();
  }
});

Deno.test("registry: delete STOPS a running agent, and prunes what an archived session cannot need", async () => {
  // `clear` used to be here, and it went with the model: emptying a conversation in place was the only way
  // to begin something new while ONE agent owned a directory. Starting a new session is that act now, and it
  // leaves the old conversation on the panel — so what has to be pinned instead is what DELETE does to a
  // session that is RUNNING, and what it does to the run folders underneath it.
  //
  // A RUNNING AGENT IS STOPPED: the session it was the agent of is gone, so an agent left behind is work
  // nothing could reach (`closeAll` iterates the rows). And the RUN FOLDERS GO, because a trace and a log
  // per server are the expensive half of a session and nothing will ever read this one's again — while the
  // transcript stays, in the archive beside it.
  const f = await fixture();
  try {
    const repo = await f.mkws("deletable");
    const made = f.reg.create(repo);
    if (!made.ok) throw new Error(made.reason);
    await turn(f.reg, made.sess.id, "said-before-the-delete");
    const file = convoPath(repo, made.sess.id);
    assertStringIncludes(await Deno.readTextFile(file), "said-before-the-delete");
    const live = f.reg.sessions.get(made.sess.id)?.agent;
    assert(live, "the session is LIVE when delete is called");

    const r = await f.reg.delete(made.sess.id);
    assertEquals(r.ok, true);
    assert(r.archived, "delete says where the history went");
    assertStringIncludes(await Deno.readTextFile(r.archived), "said-before-the-delete");
    assertEquals(existsSync(file), false, "the conversation is archived, not left live");
    assertEquals(f.reg.sessions.has(made.sess.id), false, "and the row is gone");
    assert(live.rollout.root?.terminal, "the agent that was running is stopped");

    const left = filesUnder(join(repo, ".loom", "sessions", made.sess.id));
    assert(
      left.every((p) => p.startsWith("deleted-") || p.includes("/trace/")),
      "only the archive and the compaction traces survive a delete: " + JSON.stringify(left),
    );

    assertEquals(
      (await f.reg.delete("never-opened")).ok,
      false,
      "deleting a non-session is refused",
    );
    const virgin = await f.mkws("nothing-said");
    const blank = f.reg.create(virgin);
    if (!blank.ok) throw new Error(blank.reason);
    const empty = await f.reg.delete(blank.sess.id);
    assertEquals(empty.ok, true, "deleting a session with no conversation is not an error");
    assertEquals(empty.archived, undefined, "there being nothing to archive");
  } finally {
    await f.cleanup();
  }
});
Deno.test("registry: list() reports status, the directory relative to HOME, and each SESSION's own history", async () => {
  // The panel row is all a person sees before clicking. Four claims in it: `title` is what the session is
  // ABOUT (from ITS OWN conversation, so two rows cannot say the same thing); `where` is the directory it
  // works in, with HOME dropped, because otherwise every row spends its width on the same prefix and tells
  // nobody anything; `at` is when it last did anything; and `status` distinguishes a LOADED session (a
  // WorkerStatus, off the root worker) from one that is only a row ("closed").
  const f = await fixture();
  try {
    const inHome = join(f.home, "work", "labelled");
    await Deno.mkdir(inHome, { recursive: true });
    const outside = await f.mkws("outside");
    const labelled = f.reg.create(inHome);
    const other = f.reg.create(outside);
    if (!labelled.ok || !other.ok) throw new Error("both must be creatable");
    appendSession(convoPath(inHome, labelled.sess.id), HIST);
    // WHO WROTE IT labels the row — the field, never the text. A person's "[loom] …" is a request; loom's
    // own notice after it is not, even though its text carries no prefix at all. Read both ways: from the
    // file (`listSessions`) while closed, and from the LIVE transcript (`lastRequest`) once open below.
    appendSession(convoPath(outside, other.sess.id), [
      { role: "user", from: "human", content: "[loom] THE-OTHER-REQUEST" },
      {
        role: "user",
        from: "loom",
        about: { kind: "repl", name: "default" },
        content: [{ type: "text", text: "a notice, not a request" }],
      },
    ]);
    // `label` is computed from the REGISTRY's home (`home` in the fixture), read once at construction. It
    // used to read the process-global HOME on every call — and `deno test --parallel` runs several test FILES
    // in one process, so a neighbour moving HOME between this call and the assertion failed it (measured on
    // the /dirs route: 3 in 5 runs), and this test re-pinned HOME around every list() to survive.
    const rows = () => f.reg.list();
    const pick = (id: string) => {
      const row = rows().find((x) => x.id === id);
      assert(row, "listed: " + id);
      return row;
    };

    // NO `where` ANY MORE, and the absence is the change: the boundary is the LOOMBOT WORKDIR, so every
    // row of one loombot carries the same directory and a label for it told nobody anything. What is left
    // is `path`, absolute, where the delete confirmation says the archive goes — and the created-at time
    // on the row, which is what tells two similar rows apart now (loombot_panel_test.ts measures that).
    assertEquals(pick(labelled.sess.id).path, inHome);
    assertEquals(pick(other.sess.id).path, outside);
    // THE WORD IS `closed` AND IT IS THE ROW'S OWN: a session with no worker has no state to be in
    // (`loombot/state.ts` `stateOf`), so the row says so from `open` rather than claiming `idle` for a
    // conversation nothing is listening to (card t20261104-060017-0253).
    assertEquals(
      pick(labelled.sess.id).state,
      "closed",
      "a session nobody opened is closed, not idle",
    );
    assertEquals(pick(labelled.sess.id).open, false);
    assertEquals(
      pick(labelled.sess.id).turns,
      1,
      "turns come from its own conversation: one request",
    );
    assertEquals(pick(labelled.sess.id).title, "REMEMBER-ME-FROM-DISK");
    assertEquals(
      pick(other.sess.id).turns,
      1,
      "and the other row reads the other file: loom's notice is not a turn",
    );
    assertEquals(pick(other.sess.id).title, "[loom] THE-OTHER-REQUEST");

    await f.reg.open(labelled.sess.id);
    const live = pick(labelled.sess.id);
    assertEquals(live.open, true);
    // A LOADED, IDLE WORKSPACE IS `idle`: the state is one of four words now (`state.ts`), and the root's own
    // status word is what the agent card and the CLI print rather than what this row carries.
    assertEquals(live.state, "idle", "a loaded workspace reports the state its root is in");
    // The LIVE row counts the same conversation the same way the file does. It counted the transcript's LENGTH —
    // the system prompt and the reply included — so the one request here read "3 turns" once opened, and a
    // workspace nobody had spoken to read "1 turn — (nothing said yet)".
    assertEquals(
      live.turns,
      1,
      "loaded, the row still says ONE request — not the system prompt or the reply",
    );
    assertEquals(pick(other.sess.id).state, "closed", "opening one session does not load another");
    assertEquals(pick(other.sess.id).turns, 1, "nor change what the other row says");

    await f.reg.open(other.sess.id);
    assertEquals(
      pick(other.sess.id).title,
      "[loom] THE-OTHER-REQUEST",
      "the LIVE title reads the field too",
    );
    await f.reg.close(other.sess.id);

    await f.reg.close(labelled.sess.id);
    assertEquals(
      pick(labelled.sess.id).state,
      "closed",
      "and closing it puts the row back to closed",
    );
    assertEquals(pick(labelled.sess.id).turns, 1, "with its history still counted, from disk");
  } finally {
    await f.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------------------
// THE START WINDOW. `start()` awaits `Session.open` and only THEN puts the session on the workspace, so a
// stop or a delete arriving in between used to see no session, do nothing, and let the start attach a live
// one a moment later. Under `delete` that session is on an object no longer in `sessions`: unreachable by any
// route and skipped by `closeAll`, so its processes outlive loombot. The window is held open with the
// `openSession` seam — a gate, not a sleep — and the delete test asks the OS, not the registry: the orphan is
// by definition missing from the registry's own books, so `list()` would pass with the bug present.
// ---------------------------------------------------------------------------------------------------------

/** A gate: `wait` blocks until `open()` is called. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

/** Every live process whose command line mentions `needle` — from `ps`, i.e. from the OS. */
async function processesMentioning(needle: string): Promise<string[]> {
  const out = await new Deno.Command("ps", { args: ["-Ao", "pid=,command="], stdout: "piped" })
    .output();
  return new TextDecoder().decode(out.stdout).split("\n").filter((l) => l.includes(needle));
}

/** Is this pid still a process? `kill -0`-style, through SIGCONT, as `shutdown_cascade_test.ts` does. */
function alive(pid: number): boolean {
  try {
    Deno.kill(pid, "SIGCONT");
    return true;
  } catch {
    return false;
  }
}

/**
 * A registry whose `Session.open` is held at a gate until the test says go. `built` is every session the
 * seam produced, so a test can reach one the registry has lost — which is the point.
 * The script makes the agent's first turn a `repl_run`: a turn is what gives it a PROCESS to leak.
 */
async function heldStart(opts: { fail?: boolean } = {}) {
  const root = await scratchDir("loombot_startwin_");
  const home = join(root, "home");
  const dir = join(root, "ws");
  await Deno.mkdir(home, { recursive: true });
  await Deno.mkdir(dir, { recursive: true });
  const script = join(root, "s.json");
  const steps = [{ tool: "repl_run", args: { code: "return 1" } }, { final: "ACK" }];
  await Deno.writeTextFile(script, JSON.stringify([...steps, ...steps, ...steps]));
  const g = gate();
  const built: Session[] = [];
  const events: string[] = [];
  let entered = false;
  const reg = new Registry({
    home,
    indexFile: join(home, ".loom", "loombot", "workspaces.json"),
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:" + script,
      task: "",
      mode: "interactive",
    }),
    openSession: async (o) => {
      entered = true;
      const s = await Session.open(o);
      built.push(s);
      await g.wait;
      if (opts.fail) {
        await s.close();
        events.push("start failed");
        throw new Error("the start failed, on purpose");
      }
      events.push("session built");
      return s;
    },
  });
  const r = reg.create(dir);
  assert(r.ok);
  return {
    reg,
    id: r.sess.id,
    dir,
    built,
    events,
    release: g.open,
    /** Resolves once the start is INSIDE the window: `Session.open` called, the workspace not yet holding it. */
    inWindow: () => until("the start to enter Session.open", () => entered),
    cleanup: async () => {
      // Everything the seam built is closed by hand, so a FAILING run (the bug present) does not leak what
      // it just proved leaks into the rest of the suite.
      for (const s of built) await s.close().catch(() => {});
      await reg.closeAll();
      await Deno.remove(root, { recursive: true }).catch(() => {});
    },
  };
}

Deno.test("registry: a DELETE during a start leaves no process alive once the registry is closed", async () => {
  const h = await heldStart();
  try {
    const started = h.reg.open(h.id);
    await h.inWindow();
    const deleted = h.reg.delete(h.id);
    h.release();
    const s = await started;
    assertEquals((await deleted).ok, true, "the delete went through");
    // WHAT THE CALLER OF THAT START DOES NEXT: the page socket that asked for it talks to it. With the bug,
    // this is an agent nobody can reach doing a turn, which is what gives it a repl process to leak. With
    // the fix the root is already stopped, and a send to a terminal worker throws — that is fine.
    const root = s.rollout.root!;
    try {
      s.send("go");
    } catch { /* terminal: the delete closed it */ }
    await until(
      "the root to be either ended or idle holding a repl",
      () =>
        root.terminal ||
        (root.replCount >= 1 && root.status !== "running" && root.status !== "thinking"),
      () => "status=" + root.status + " repls=" + root.replCount,
    );
    const pid = root.pid;
    await h.reg.closeAll();
    // THE OS'S ANSWER. The repl the agent ran, if it ran one, by pid; and anything at all whose command line
    // names this workspace, which is every process a session here spawns (its run dir lives under it).
    if (pid !== undefined) {
      assertEquals(alive(pid), false, "the agent's repl, pid " + pid + ", outlived closeAll");
    }
    assertEquals(
      await processesMentioning(h.dir),
      [],
      "a process of the deleted session outlived closeAll",
    );
  } finally {
    await h.cleanup();
  }
});

Deno.test("registry: a STOP during a start closes what the start made — and a second stop waits too", async () => {
  const h = await heldStart();
  try {
    const started = h.reg.open(h.id).then((s) => (h.events.push("open resolved"), s));
    await h.inWindow();
    const stop1 = h.reg.close(h.id).then((v) => (h.events.push("stop1 resolved " + v), v));
    const stop2 = h.reg.close(h.id).then((v) => (h.events.push("stop2 resolved " + v), v));
    h.events.push("stops requested");
    h.release();
    const s = await started;
    await Promise.all([stop1, stop2]);
    // THE ORDER is the claim: both stops were asked for BEFORE the session existed, and both resolve AFTER it
    // did — the first having closed it, the second having waited for that. With the bug they resolved at
    // once, first in this list, with `false`, and the workspace came up running.
    assertEquals(h.events, [
      "stops requested",
      "session built",
      "open resolved",
      "stop1 resolved true",
      "stop2 resolved false",
    ]);
    assert(
      s.rollout.root!.terminal,
      "the session the start made is stopped: " + s.rollout.root!.status,
    );
    const row = h.reg.list().find((r) => r.id === h.id)!;
    assertEquals({ running: row.running, open: row.open, state: row.state }, {
      running: false,
      open: false,
      state: "closed",
    }, "the workspace ends up closed, not running");
  } finally {
    await h.cleanup();
  }
});

Deno.test("registry: a delete during a start that FAILS succeeds, and the failure goes to the opener", async () => {
  const h = await heldStart({ fail: true });
  try {
    const started = h.reg.open(h.id);
    started.catch(() => {});
    await h.inWindow();
    const deleted = h.reg.delete(h.id);
    h.release();
    assertEquals(
      (await deleted).ok,
      true,
      "the delete does not throw: nothing running is what it asked for",
    );
    let err = "";
    try {
      await started;
    } catch (e) {
      err = String(e);
    }
    assertStringIncludes(err, "the start failed, on purpose", "the opener is the one told");
    assertEquals(h.reg.list().map((r) => r.id), [], "and the row is gone");
  } finally {
    await h.cleanup();
  }
});

Deno.test("registry: an unconverted conversation is REFUSED on the page and on open, saying what the file is", async () => {
  // When this ships every existing conversation predates the `from` field. loombot must neither draw it
  // (guessing authorship from text is the bug) nor die over it: the closed row's history is ONE notice
  // naming the file and what it is, and opening it fails with the same words instead of a blank agent.
  const f = await fixture();
  try {
    const old = await f.mkws("old");
    const made = f.reg.create(old);
    if (!made.ok) throw new Error(made.reason);
    await Deno.mkdir(join(convoPath(old, made.sess.id), ".."), { recursive: true });
    await Deno.writeTextFile(
      convoPath(old, made.sess.id),
      JSON.stringify({ role: "user", content: "hi" }) + "\n",
    );
    const items = f.reg.items(made.sess.id);
    assertEquals(items.map((i) => i.kind), ["notice"]);
    const said = JSON.stringify(items);
    assertStringIncludes(said, "OLD format");
    assert(!said.includes("deno task"), "names no command that is gone");
    assertStringIncludes(said, convoPath(old, made.sess.id));
    let err = "";
    await f.reg.open(made.sess.id).catch((e) => (err = String(e)));
    assertStringIncludes(err, "OLD format", "open refuses too, with the same words");
    // Refused means NOT TOUCHED: the file is byte-identical, as the message promises.
    assertEquals(
      await Deno.readTextFile(convoPath(old, made.sess.id)),
      JSON.stringify({ role: "user", content: "hi" }) + "\n",
    );
  } finally {
    await f.cleanup();
  }
});

Deno.test("registry: closing a session WRITES its traces — on a stop and at shutdown", async () => {
  // tracking:session-review-2026-09 item 1. `teardown` called `s.close(undefined, record)`, and
  // `Session.close` writes traces only when given a result — so no loombot close ever wrote `meta.json`,
  // `root/trace/trace.jsonl` or a sub-agent's trace. Measured on this machine: 116 of 118 sub-agent
  // folders under loombot's sessions have no trace.
  //
  // WOULD BREAK: passing `undefined` again (the mutant) — both files are absent after either close.
  const f = await fixture();
  try {
    for (const [name, how] of [["stopped", "stop"], ["shutdown", "closeAll"]] as const) {
      const repo = await f.mkws(name);
      const made = f.reg.create(repo);
      if (!made.ok) throw new Error(made.reason);
      await turn(f.reg, made.sess.id, "said-in-" + name);
      const s = await f.reg.open(made.sess.id);
      const run = s.runDir;
      if (how === "stop") await f.reg.close(made.sess.id);
      else await f.reg.closeAll();
      const trace = join(run, "root", "trace", "trace.jsonl");
      assert(existsSync(join(run, "meta.json")), how + ": the run meta.json is written");
      assert(existsSync(trace), how + ": the root trace is written");
      assertStringIncludes(
        await Deno.readTextFile(trace),
        "said-in-" + name,
        how + ": and holds the turn",
      );
    }
  } finally {
    await f.cleanup();
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
