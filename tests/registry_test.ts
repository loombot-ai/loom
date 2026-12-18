// loombot registry: THE SESSIONS OF ONE WORKDIR, and the one file a workdir keeps that the folders cannot say.
//
// `Registry` takes {workdir, sessionOptions}: a session IS a folder under `<workdir>/.loom/sessions/`, so the
// list a person sees is the DISK, and nothing can empty it by going missing. The one fact written down is the
// RETIRED ids — an id is issued once and never reused, because a browser tab holds one — in
// `<workdir>/.loom/sessions/retired.json`, so a moved or removed workspace takes them with it.
//
// It used to be a machine-wide index under HOME (`~/.loom/loombot/sessions.json`), and the rename of
// the daemon's directory under `~/.loom` to `loombot/` proved what that costs: the file was not at the new path,
// wrote an empty one, and the workspace list vanished.
//
// The properties under test are still the ones the redesign turns on: an id is a stamp and is never reissued,
// the agent WORKDIR is the session's directory (that is the capability grant), and the conversation is always
// `<dir>/.loom/sessions/<id>/conversation.jsonl` — the same file `loom --session <id>` in that directory
// opens. Browser-level behaviour is the Playwright script in `~/.loom/library/web-ui-testing`; the HTTP routes
// are `loombot_routes_test.ts`.
//
// TWO SAFETY RULES THIS FILE FOLLOWS, and they are not ceremony. HOME is a temp directory for the whole file,
// and every workdir is a temp directory too: a suite that let either default through would list or write this
// machine's real sessions — and a test run against the real HOME has cost a live process tree here before.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { until } from "./poll.ts";
import { existsSync } from "@std/fs";
import { readRetiredFile, Registry, retiredPath, sessionFolders } from "../loombot/registry.ts";
import { Session } from "../loom/session.ts";
import { readRunText, storedFormOf } from "../loom/run_gzip.ts";
import { appendSession, listSessions, sessionPath, stamp } from "../loom/sessions.ts";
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
  /** A Registry whose WORKDIR is `root` itself: the one a test that does not care about the directory uses. */
  reg: Registry;
  /** Temp root: where this file's sessions live. NOT under HOME, so a label here is absolute. */
  root: string;
  home: string;
  /**
   * The workdir the CALLER of `sessionOptions` spells — a real, writable directory that is no workdir.
   *
   * `serve.ts` passes no `sessionFile` deliberately, because the registry overrides it from the session.
   * Spelling a live decoy instead of "" makes the override observable as a fact about the filesystem: if it
   * ever failed, a conversation would appear HERE.
   */
  decoy: string;
  /** A directory to make under `root`. It is a WORKDIR: one loombot serves one directory. */
  mkws: (rel: string) => Promise<string>;
  /**
   * THE REGISTRY THAT WORKS IN `dir`, made once per directory — because one loombot is one workdir, and a
   * session created in another directory is refused rather than becoming a row nothing lists.
   */
  in: (dir: string) => Registry;
  /** A SECOND Registry over `dir` (default `root`) — the "restart loombot" case. */
  fresh: (dir?: string) => Registry;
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
  const made: Registry[] = [];
  const byDir = new Map<string, Registry>();
  const make = (workdir?: string) => {
    const reg = new Registry({
      home,
      workdir,
      // PRODUCTION SHAPE, on purpose: the provider and the mode, no `sessionFile`, and a `workdir` that is not
      // the registry's. A fixture that spelled the session's directory here would be testing itself.
      sessionOptions: () => ({
        maxContext: DEFAULT_MAX_CONTEXT,
        workdir: decoy,
        provider: "scripted:" + script,
        task: "",
        mode: "interactive",
      }),
    });
    made.push(reg);
    if (workdir !== undefined) byDir.set(workdir, reg);
    return reg;
  };
  const reg = make(root);
  return {
    reg,
    root,
    home,
    decoy,
    mkws: async (rel: string) => {
      const p = join(root, rel);
      await Deno.mkdir(p, { recursive: true });
      return p;
    },
    in: (dir: string) => {
      const hit = byDir.get(dir);
      return hit ?? make(dir);
    },
    fresh: (dir?: string) => make(dir ?? root),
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
Deno.test("registry: create makes a NEW session every time, with a folder of its own under the workdir", async () => {
  // **THE TEST THAT FLIPPED WITH THE MODEL** (2026-10-01). It pinned the opposite until then — that
  // registering was idempotent on the PATH, so "open workspace" twice was one workspace — and that was right
  // while a workspace WAS a directory: a second row would have meant two agents appending to one conversation
  // file. A session has its OWN conversation file now, so the second one IS a second session, which is what
  // makes "start a new one" the honest replacement for `clear`.
  //
  // AND IT FLIPPED ONCE MORE WITH THE DISK LIST (2026-11-08): one loombot is ONE workdir, so a session is a
  // folder under that workdir's `.loom/sessions/` and there is nowhere else for one to be. `create` makes the
  // folder; the folder IS the row on the next start.
  //
  // MUTANTS: drop the `mkdirSync`/empty-conversation write in `create` and the second assertion fails (the
  // session lives in this process and nowhere a restart could find it); allow a directory that is not the
  // workdir and the last block fails (a row nothing can list).
  const f = await fixture();
  try {
    const api = await f.mkws("work/api");
    const reg = f.in(api);
    const first = reg.create();
    if (!first.ok) throw new Error("a real directory must be creatable in: " + first.reason);
    // **THE ID IS A COMPACT TIMESTAMP, NOT THE DIRECTORY'S NAME** (2026-10-01). A stamp is unique by
    // construction, orderable, never reissued, and it is what the run folders already carry — and it is never
    // DISPLAYED, so its readability is not a question anybody has to answer.
    assert(/^\d{8}T\d{6}/.test(first.sess.id), "the id is a stamp: " + first.sess.id);
    assert(!first.sess.id.includes("api"), "and never the directory name: " + first.sess.id);
    assertEquals(first.sess.path, api, "while the path it carries is the workdir itself");
    // **THE FOLDER IS ON DISK FROM THE MOMENT THE ROW IS** — with an empty conversation in it, which is
    // exactly what the next start's scan asks for.
    assertEquals(
      Deno.readTextFileSync(convoPath(api, first.sess.id)),
      "",
      "the session's folder and an empty conversation exist before anything is said",
    );
    await turn(reg, first.sess.id, "the-first-conversation");

    // THE SAME DIRECTORY, A SECOND SESSION — a new row, not the one that is already there.
    const again = reg.create();
    if (!again.ok) throw new Error("a second session must be creatable: " + again.reason);
    assert(again.sess.id !== first.sess.id, "the second session in this directory gets its own id");
    assertEquals(reg.sessions.size, 2, "two rows in the registry");
    assertEquals(reg.list().length, 2, "and two in the panel");
    await turn(reg, again.sess.id, "the-second-conversation");

    // A trailing slash is what a picker produces, and it is the same directory — so this is the THIRD session
    // in that directory, not the first in a directory called "api/".
    const slashed = reg.create(api + "/");
    assert(
      slashed.ok && slashed.sess.id !== first.sess.id && slashed.sess.id !== again.sess.id,
      "a trailing slash is the same directory, so a THIRD session, not a new name for one",
    );
    assertEquals(slashed.sess.path, api);

    // EACH SESSION KEEPS ITS OWN TRANSCRIPT, which is the whole of why two may share a directory.
    const one = await Deno.readTextFile(convoPath(api, first.sess.id));
    const two = await Deno.readTextFile(convoPath(api, again.sess.id));
    assertStringIncludes(one, "the-first-conversation", "the first session keeps its history");
    assert(!one.includes("the-second-conversation"), "and only its own");
    assertStringIncludes(two, "the-second-conversation");
    assert(!two.includes("the-first-conversation"));

    // **THE LIST IS THOSE FOLDERS** — the claim that replaced the index. A second registry over the same
    // workdir lists the same three sessions under the same ids, and it asks the DISK rather than a file.
    assertEquals(
      sessionFolders(api),
      [first.sess.id, again.sess.id, slashed.sess.id].sort(),
      "every session is a folder under the workdir, and that is the whole list",
    );
    assertEquals(
      f.fresh(api).list().map((r) => r.id).sort(),
      reg.list().map((r) => r.id).sort(),
      "measured through a restart: the ids are the folders' names, so nothing was lost",
    );

    // A DIRECTORY THAT IS NOT THE WORKDIR IS REFUSED BY NAME: nothing could list the session it made.
    const other = await f.mkws("other/api");
    const nowhere = reg.create(other);
    assert(!nowhere.ok, "a session outside the workdir is refused");
    assertStringIncludes(nowhere.reason, other, "and the refusal names the directory it was given");
    assertStringIncludes(nowhere.reason, api, "and the one it works in");
  } finally {
    await f.cleanup();
  }
});
Deno.test("registry: a pre-sessions `loombot/` folder is just a SESSION now — its history is not re-homed", async () => {
  // **THE MIGRATION IS GONE WITH THE INDEX IT RAN FOR** (2026-11-08). Every loombot before 2026-10-01 wrote
  // its transcript to a FIXED folder, `<dir>/.loom/sessions/loombot/`, because a workspace WAS a directory and
  // there was only ever one conversation in it. `adopt` used to RENAME it onto the session the index had just
  // adopted, so a history left at the old spelling would not be invisible beside a row greeted as new.
  //
  // There is no adopted row to move a folder ONTO now, and moving it would be wrong: the disk says a folder
  // holding a conversation IS a session, so it is a session named `loombot` — listed, openable, and reopened
  // by `loom --resume loombot` in that directory.
  //
  // MUTANT: anything that re-homed that folder onto the session created afterwards would hand one
  // conversation to two rows, which is what the last block names.
  const f = await fixture();
  try {
    const repo = await f.mkws("legacy");
    const old = join(repo, ".loom", "sessions", "loombot");
    appendSession(join(old, "conversation.jsonl"), HIST);
    const reg = f.in(repo);
    assertEquals(
      reg.list().map((r) => r.id),
      ["loombot"],
      "the old folder is a session, named after it",
    );
    assertStringIncludes(
      JSON.stringify(reg.items("loombot")),
      "REMEMBER-ME-FROM-DISK",
      "with its history, read from where it already is",
    );

    const again = reg.create();
    if (!again.ok) throw new Error(again.reason);
    assert(again.sess.id !== "loombot", "a new session is a session of its own");
    assert(existsSync(join(old, "conversation.jsonl")), "the old folder is untouched, not moved");
    assertEquals(
      JSON.stringify(reg.items(again.sess.id)),
      "[]",
      "and the new session starts empty",
    );
  } finally {
    await f.cleanup();
  }
});
Deno.test("registry: a missing path and a FILE are refused with the reason, and nothing is written", async () => {
  // WOULD BREAK: a row in the panel that fails when it is clicked, and a folder nothing lists. The two
  // refusals are different answers for a person — make the directory, or you picked a file — so the message
  // has to say which.
  const f = await fixture();
  try {
    const real = await f.mkws("real");
    const reg = f.in(real);
    const missing = join(f.root, "not-here");
    const bad = reg.create(missing);
    assert(!bad.ok, "a missing directory must be refused");
    assertStringIncludes(bad.reason, "no such directory");
    assertStringIncludes(bad.reason, missing, "the reason names the path, or it answers nothing");

    const file = join(f.root, "notes.md");
    await Deno.writeTextFile(file, "a file is not a workdir");
    const notDir = reg.create(file);
    assert(!notDir.ok, "a file must be refused");
    assertStringIncludes(notDir.reason, "not a directory");
    assertStringIncludes(notDir.reason, file);

    assertEquals(reg.sessions.size, 0, "a refusal is not a row");
    assertEquals(
      existsSync(join(real, ".loom")),
      false,
      "and nothing was written: a refused session leaves no folder",
    );
    // Not because writing is broken — the same registry writes a folder for the workdir it works in.
    const good = reg.create();
    if (!good.ok) throw new Error(good.reason);
    assertEquals(sessionFolders(real), [good.sess.id], "and that folder is the session list");
  } finally {
    await f.cleanup();
  }
});

Deno.test("registry: the list is the DISK — create three, delete one, delete the index file, restart, and the two are there", async () => {
  // **THE DEFECT THIS TEST EXISTS FOR** (2026-11-08, card t20261108-160047-11f1). The list used to be one
  // machine-level file under HOME, `~/.loom/loombot/sessions.json`. Tonight's rename of the daemon's
  // directory under `~/.loom` left the file behind, loombot found nothing at the new path, wrote an EMPTY one, and
  // the workspace list vanished — and nothing could have warned anybody, because a machine-level file is
  // invisible to every workdir that could have held a copy.
  //
  // So the list is `<workdir>/.loom/sessions/`: the folders that hold a conversation ARE the sessions. What
  // this asserts is that nothing a FILE can do changes that. The index file the old design wrote is created
  // here and then DELETED, and the panel comes up with the two sessions that are still on the disk.
  //
  // MUTANT, measured red on the assertion below that restarts BEFORE anything is deleted: make the
  // constructor's disk scan depend on the retired file being present (`if (!there(file)) return;`) — "an
  // absent index means no sessions", which is the old defect exactly, and it is one line. It has to be that
  // assertion: the restart after the delete leaves a `retired.json` behind, so the mutant survives there.
  const f = await fixture();
  try {
    const dir = await f.mkws("panel");
    const reg = f.in(dir);
    const made = ["first-request", "second-request", "third-request"].map((text) => {
      const r = reg.create();
      if (!r.ok) throw new Error(r.reason);
      // NAMED, because that is what the page does with the first message and what a row shows: one small
      // file inside the folder, which the next start reads instead of a row in an index.
      assertEquals(reg.nameFrom(r.sess.id, text), text, "the row is named from its own request");
      return r.sess.id;
    });
    const [kept1, doomed, kept2] = made;

    // **AND IT IS THE LIST BEFORE ANYTHING IS DELETED.** At this point the workdir holds the three folders
    // and NO `retired.json` at all — nothing has been deleted — which is the state the guard mutant cannot
    // answer, and the ordinary state of a directory a person has been working in.
    assertEquals(
      f.fresh(dir).list().map((r) => r.id).sort(),
      [...made].sort(),
      "the three are listed off their folders, with no other file in the workdir",
    );

    // THE FILE THAT USED TO BE THE LIST, written here so it can be deleted below. Nothing reads it.
    const oldIndex = join(f.home, ".loom", "loombot", "sessions.json");
    await Deno.mkdir(join(oldIndex, ".."), { recursive: true });
    await Deno.writeTextFile(oldIndex, JSON.stringify({ sessions: [], retired: [] }));

    assertEquals((await reg.delete(doomed)).ok, true, "one of the three is deleted");

    // **NO INDEX FILE AT ALL** — the old one is deleted, and nothing took its place in the workdir.
    await Deno.remove(oldIndex);
    assertEquals(
      existsSync(join(dir, ".loom", "sessions.json")),
      false,
      "and there is no list file to lose: the sessions are folders",
    );
    await reg.closeAll();

    const after = f.fresh(dir);
    assertEquals(
      after.list().map((r) => r.id).sort(),
      [kept1, kept2].sort(),
      "the panel lists the two that are still on disk, off the folders alone",
    );
    // **AND `loom --resume` AGREES WITH IT, WITH NO CHANGE AT ALL**, because both read one rule: the folders
    // under `.loom/sessions/` that hold a conversation. `listSessions` is the CLI's own list (the picker and
    // the bare `--resume`), so an id the panel shows is an id the terminal can open, and a folder the panel
    // skips is one the CLI skips too.
    assertEquals(
      listSessions(dir).map((i) => i.id).sort(),
      sessionFolders(dir).sort(),
      "the CLI's list is the panel's list: the folders that hold a conversation",
    );
    // AND THE DISPLAY COLUMN COMES FROM THE FOLDER TOO: the name is the `session.json` beside the
    // conversation, so no row is blank.
    assertEquals(after.list().find((r) => r.id === kept1)?.title, "first-request");
    assertEquals(after.list().find((r) => r.id === kept2)?.title, "third-request");

    // **THE DELETED ID IS DEAD**, written to the workdir's own retired file: no session is ever issued it
    // again, so a tab still open on it gets a 404 rather than somebody else's agent.
    assertEquals(
      readRetiredFile(retiredPath(dir), dir),
      [doomed],
      "the deleted id is in `<workdir>/.loom/sessions/retired.json`",
    );
    const back = after.create();
    if (!back.ok) throw new Error(back.reason);
    assert(back.sess.id !== doomed, "and a session created afterwards is not given it");

    // A SEEDED COLLISION is the only way an id could come back: the retired file holding the stamp of the
    // second a `create` is about to derive must push that create to a suffixed id. Looped because the stamp
    // is to the second and a slow iteration would otherwise test nothing.
    for (let i = 0; i < 3; i++) {
      const seeded = stamp();
      await Deno.writeTextFile(
        retiredPath(dir),
        JSON.stringify({ retired: [seeded, doomed] }),
      );
      const reread = f.fresh(dir);
      const bump = reread.create();
      if (!bump.ok) throw new Error(bump.reason);
      assert(
        bump.sess.id !== seeded,
        "a retired id is bumped past, never handed out: " + bump.sess.id,
      );
      assert(bump.sess.id !== doomed, "and neither is a deleted one");
    }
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
    const reg = f.in(repo);
    const r = reg.create();
    if (!r.ok) throw new Error(r.reason);
    assertEquals(
      reg.conversationFile(r.sess),
      convoPath(repo, r.sess.id),
      "one spelling, inside the directory the session works in",
    );
    // Not merely equal to a constant: it is what the CLI resolves in that directory, which is the claim
    // that makes loombot and `loom --session loombot` two front ends on ONE conversation.
    assertEquals(
      reg.conversationFile(r.sess),
      sessionPath(r.sess.id, repo),
      "and the CLI resolves --session <id> in that directory to the same file",
    );

    // A conversation already there, written by the CLI writer at that path, before anything is opened.
    appendSession(convoPath(repo, r.sess.id), HIST);
    const row = reg.list().find((x) => x.id === r.sess.id);
    assert(row, "the workspace is listed");
    assertEquals(
      row.turns,
      1,
      "with the one request the file holds — so a blank page would contradict the list",
    );
    assertEquals(row.title, "REMEMBER-ME-FROM-DISK", "titled by the request in THIS session");
    assertStringIncludes(
      JSON.stringify(reg.items(r.sess.id)),
      "REMEMBER-ME-FROM-DISK",
      "and a session nobody has opened projects its file",
    );

    const live = await reg.open(r.sess.id);
    const shown = JSON.stringify(reg.items(r.sess.id));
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
    await turn(reg, r.sess.id, "a-brand-new-turn");
    await reg.close(r.sess.id);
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
    const reg = f.in(repo);
    const r = reg.create();
    if (!r.ok) throw new Error(r.reason);
    const s = await reg.open(r.sess.id);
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
    const reg = f.in(repo);
    const r = reg.create();
    if (!r.ok) throw new Error(r.reason);
    const s = await reg.open(r.sess.id);
    const system = s.start().transcript[0].content as string;
    assertStringIncludes(
      system,
      join(f.home, ".loom", "library", "README.md") + "\u0060 — read in EVERY workdir",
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
    const reg = f.in(repo);
    const r = reg.create();
    if (!r.ok) throw new Error(r.reason);
    const s = await reg.open(r.sess.id);
    assertEquals(
      s.rollout.root?.workdir,
      repo,
      "the root agent workdir is the workspace directory",
    );
    assert(s.rollout.root?.workdir !== f.decoy, "and never the one the caller spelled");

    // The greeting is where the agent is TOLD what it has, so those two cannot disagree on screen either.
    const greeting = JSON.stringify(reg.items(r.sess.id));
    assertStringIncludes(
      greeting,
      "Welcome to loom.",
      "a workspace with nothing said in it is greeted",
    );
    assertStringIncludes(greeting, repo, "and the greeting names the workspace as the workdir");
    assert(!greeting.includes(f.decoy), "not the caller directory");

    await turn(reg, r.sess.id, "write-something");
    await reg.close(r.sess.id);
    assertEquals(filesUnder(f.decoy), [], "nothing was written in the directory the caller named");
    assert(
      size(convoPath(repo, r.sess.id)) > 0,
      "and the conversation is inside the directory, where the grant is",
    );
  } finally {
    await f.cleanup();
  }
});
Deno.test("registry: delete drops the row, retires its id on disk, and ARCHIVES the conversation", async () => {
  // `clear` used to be here, and it went with the model: emptying a conversation in place was the only way to
  // begin something new while ONE agent owned a directory.
  //
  // WOULD BREAK: the id written to the retired file AFTER the conversation is archived (a crash in between
  // leaves a dead id reusable, which is a tab reconnecting to somebody else's agent); the archive written OVER
  // the conversation (a delete that loses the record); the id handed back to a session created afterwards.
  const f = await fixture();
  try {
    const dir = await f.mkws("work");
    const reg = f.in(dir);
    const keeper = reg.create();
    const stayer = reg.create();
    if (!keeper.ok || !stayer.ok) throw new Error("both must be creatable");
    await turn(reg, keeper.sess.id, "do-not-lose-this");
    const file = convoPath(dir, keeper.sess.id);
    const bytes = size(file);
    assert(bytes > 0, "the turn was saved");

    const r = await reg.delete(keeper.sess.id);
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

    assertEquals(reg.sessions.has(keeper.sess.id), false, "the row is gone");
    assertEquals(
      reg.list().map((x) => x.id),
      [stayer.sess.id],
      "and the panel keeps the other one",
    );
    // **THE TWO HALVES OF A DELETE, BOTH ON DISK.** The id is retired in the workdir's own file, and the
    // folder stops being a session because the conversation it held is now an archive — which is the rule the
    // next start reads, so no roll call of rows has to be kept anywhere.
    assertEquals(
      readRetiredFile(retiredPath(dir), dir),
      [keeper.sess.id],
      "the id is retired, on disk",
    );
    assertEquals(sessionFolders(dir), [stayer.sess.id], "and the folder is no longer a session");
    assertEquals(
      f.fresh(dir).list().map((x) => x.id),
      [stayer.sess.id],
      "measured through a restart, which is the only thing the folders are for",
    );
    assertEquals(
      (await reg.delete(keeper.sess.id)).ok,
      false,
      "deleting what is not a row is false, not a throw",
    );

    // **THE ID IS NOT HANDED BACK** — the difference between a retired id and a freed one, and what keeps a
    // tab still open on the deleted session from reconnecting to a session somebody started after it.
    const back = reg.create();
    if (!back.ok) throw new Error(back.reason);
    assert(back.sess.id !== keeper.sess.id, "a new session gets an id of its own");
    // UNNAMED rather than "(nothing said yet)": with LAZY CREATION a session always comes into existence with
    // a request in it, so the only row that can have no name is one whose transcript is empty — this one.
    assertEquals(reg.list().find((x) => x.id === back.sess.id)?.title, "(unnamed)");
    assert(
      !JSON.stringify(reg.items(back.sess.id)).includes("do-not-lose-this"),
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
    const reg = f.in(repo);
    const made = reg.create();
    if (!made.ok) throw new Error(made.reason);
    await turn(reg, made.sess.id, "said-before-the-delete");
    const file = convoPath(repo, made.sess.id);
    assertStringIncludes(await Deno.readTextFile(file), "said-before-the-delete");
    const live = reg.sessions.get(made.sess.id)?.agent;
    assert(live, "the session is LIVE when delete is called");

    const r = await reg.delete(made.sess.id);
    assertEquals(r.ok, true);
    assert(r.archived, "delete says where the history went");
    assertStringIncludes(await Deno.readTextFile(r.archived), "said-before-the-delete");
    assertEquals(existsSync(file), false, "the conversation is archived, not left live");
    assertEquals(reg.sessions.has(made.sess.id), false, "and the row is gone");
    assert(live.rollout.root?.terminal, "the agent that was running is stopped");

    const left = filesUnder(join(repo, ".loom", "sessions", made.sess.id));
    assert(
      left.every((p) => p.startsWith("deleted-") || p.includes("/trace/")),
      "only the archive and the compaction traces survive a delete: " + JSON.stringify(left),
    );

    assertEquals(
      (await reg.delete("never-opened")).ok,
      false,
      "deleting a non-session is refused",
    );
    const blank = reg.create();
    if (!blank.ok) throw new Error(blank.reason);
    const empty = await reg.delete(blank.sess.id);
    assertEquals(empty.ok, true, "deleting a session nobody ever typed into is not an error");
    // **THE FOLDER HOLDS A CONVERSATION FROM THE MOMENT THE SESSION EXISTS** (2026-11-08), because that
    // file is what makes the folder a session on the next start — so the delete archives it, empty, rather
    // than finding nothing to keep. What changed is that "no conversation FILE" is no longer a state a
    // session can be in.
    assert(empty.archived, "the empty conversation is archived like any other");
    assertEquals(size(empty.archived), 0, "and the archive is empty, which is all there was");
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
    const dir = await f.mkws("labelled");
    const reg = f.in(dir);
    const labelled = reg.create();
    const other = reg.create();
    if (!labelled.ok || !other.ok) throw new Error("both must be creatable");
    appendSession(convoPath(dir, labelled.sess.id), HIST);
    // WHO WROTE IT labels the row — the field, never the text. A person's "[loom] …" is a request; loom's
    // own notice after it is not, even though its text carries no prefix at all. Read both ways: from the
    // file (`listSessions`) while closed, and from the LIVE transcript (`lastRequest`) once open below.
    appendSession(convoPath(dir, other.sess.id), [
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
    const rows = () => reg.list();
    const pick = (id: string) => {
      const row = rows().find((x) => x.id === id);
      assert(row, "listed: " + id);
      return row;
    };

    // NO `where` ANY MORE, and the absence is the change: the boundary is the LOOMBOT WORKDIR, so every
    // row of one loombot carries the same directory and a label for it told nobody anything. What is left
    // is `path`, absolute, where the delete confirmation says the archive goes — and the created-at time
    // on the row, which is what tells two similar rows apart now (loombot_panel_test.ts measures that).
    assertEquals(pick(labelled.sess.id).path, dir);
    assertEquals(
      pick(other.sess.id).path,
      dir,
      "and so does the other row: one loombot, one directory, which is why it is not drawn",
    );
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

    await reg.open(labelled.sess.id);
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

    await reg.open(other.sess.id);
    assertEquals(
      pick(other.sess.id).title,
      "[loom] THE-OTHER-REQUEST",
      "the LIVE title reads the field too",
    );
    await reg.close(other.sess.id);

    await reg.close(labelled.sess.id);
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
    // THE WORKDIR IS THE DIRECTORY THIS TEST MADE, so the session it creates is a folder under it and the
    // `processesMentioning(dir)` check below is looking at the right tree.
    workdir: dir,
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
  const r = reg.create();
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
    const reg = f.in(old);
    const made = reg.create();
    if (!made.ok) throw new Error(made.reason);
    await Deno.mkdir(join(convoPath(old, made.sess.id), ".."), { recursive: true });
    await Deno.writeTextFile(
      convoPath(old, made.sess.id),
      JSON.stringify({ role: "user", content: "hi" }) + "\n",
    );
    const items = reg.items(made.sess.id);
    assertEquals(items.map((i) => i.kind), ["notice"]);
    const said = JSON.stringify(items);
    assertStringIncludes(said, "OLD format");
    assert(!said.includes("deno task"), "names no command that is gone");
    assertStringIncludes(said, convoPath(old, made.sess.id));
    let err = "";
    await reg.open(made.sess.id).catch((e) => (err = String(e)));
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
    const dir = await f.mkws("traces");
    const reg = f.in(dir);
    for (const [name, how] of [["stopped", "stop"], ["shutdown", "closeAll"]] as const) {
      const made = reg.create();
      if (!made.ok) throw new Error(made.reason);
      await turn(reg, made.sess.id, "said-in-" + name);
      const s = await reg.open(made.sess.id);
      const run = s.runDir;
      if (how === "stop") await reg.close(made.sess.id);
      else await reg.closeAll();
      const trace = join(run, "root", "trace", "trace.jsonl");
      assert(existsSync(join(run, "meta.json")), how + ": the run meta.json is written");
      assert(
        await storedFormOf(trace),
        how + ": the root trace is written (kept gzipped: run_gzip.ts)",
      );
      assertStringIncludes(
        await readRunText(trace),
        "said-in-" + name,
        how + ": and holds the turn",
      );
    }
  } finally {
    await f.cleanup();
  }
});

Deno.test("registry: a throwaway first line leaves NO name yet, and the first real request names the row", async () => {
  // THE ROW'S HALF OF THE SUBSTANCE RULE (card t20261109-232902-c4fa). Two facts, told apart on the panel:
  //
  //   - a session nobody has said anything in is `(unnamed)` — nothing exists to name;
  //   - a session WITH turns whose requests never said what the work is is `(no name yet)` — not the same
  //     fact, and the word the owner's screenshot needed: a forty-five-turn session read `(unnamed)`, as if
  //     somebody had just pressed "new session".
  //
  // And then the name ARRIVES — with the first request that has substance, not with the first request — so a
  // session begun with "ok" or ".." is named by the first real thing somebody said, and a later request does
  // not move it (it is a name, not a "last request" line).
  //
  // MUTANTS: let `nameFrom` write a throwaway as a derived name, or let a row title fall back to
  // `UNNAMED` whatever its turns, and the first two assertions fail. Drop the search over the live
  // transcript (`sessionName(live)`) and the third one does — the row would keep saying "no name yet" over a
  // conversation that has said what it is about.
  const f = await fixture();
  try {
    const reg = f.reg;
    const made = reg.create();
    if (!made.ok) throw new Error("a real directory must be creatable in: " + made.reason);
    const row = () => reg.list().find((r) => r.id === made.sess.id);
    const folder = join(f.root, ".loom", "sessions", made.sess.id);

    // NOTHING SAID: the state that IS `(unnamed)`.
    assertEquals(row()?.title, "(unnamed)", "a session nobody has typed into is unnamed");

    // A THROWAWAY, and the row says it has no name YET rather than pretending it is new.
    await turn(reg, made.sess.id, "..");
    assertEquals(
      row()?.title,
      "(no name yet)",
      "turns, and nothing in them to name the session with",
    );
    assertEquals(
      row()?.turns,
      1,
      "the turn is still counted, so the row is not saying 'nothing happened'",
    );

    // **AND THE ROUTE'S NAMING WRITES NOTHING** (`registry.nameFrom`, which `POST /apis/sessions` calls):
    // a throwaway cannot become a stored DERIVED name, which is what would survive every later read.
    assertEquals(reg.nameFrom(made.sess.id, "ok"), "", "a throwaway names nothing");
    assertEquals(
      existsSync(join(folder, "session.json")),
      false,
      "so no session.json was written for it",
    );

    // THE FIRST REQUEST WITH SUBSTANCE NAMES IT.
    await turn(reg, made.sess.id, "继续 fix the sidebar");
    assertEquals(
      row()?.title,
      "继续 fix the sidebar",
      "the first request with substance is the name",
    );
    assertEquals(row()?.turns, 2, "two turns, one name");

    // AND A LATER REQUEST DOES NOT MOVE IT — the name is what the session IS, `last` is what it is DOING.
    await turn(reg, made.sess.id, "actually, never mind");
    assertEquals(row()?.title, "继续 fix the sidebar", "a name does not follow the conversation");

    // THE ROW ON DISK SAYS THE SAME, which is the trap this change had to keep true (`row.json`,
    // `tests/session_row_test.ts`): a restart lists it from that file and no conversation is read.
    assertEquals(
      f.fresh().list().find((r) => r.id === made.sess.id)?.title,
      "继续 fix the sidebar",
      "and a restart reads the same name from the row",
    );
  } finally {
    await f.cleanup();
  }
});

/**
 * **THE PANEL IS ORDERED BY LAST USE, NOT BY WHEN IT WAS MADE** (card t20261123-213253-de24).
 *
 * The row the owner reported: a session created fifteen days ago and used an hour ago sat UNDER one created
 * three days ago and never opened. The reason was that the closed group's key was `stoppedAt` — the last
 * CLOSE this process saw — and `adopt` reads that ONCE, at startup. A conversation the CLI resumed
 * afterwards (a write that is not a transition in `close()`) kept a stamp days old, and the row that had
 * just been worked in sank below one nobody had touched.
 *
 * `list()` now sorts on `lastUsed`: a message, an open or a close, whichever is newest. This test makes the
 * three facts disagree on purpose — oldest id, most recent write — which is the only arrangement that tells
 * the two rules apart. MUTANT, confirmed to fail here: the key back to `running ? startedAt : stoppedAt`
 * (the order comes back `[recent, older]`, the bug).
 */
Deno.test("registry: the panel is ordered by LAST USE, not by when each session was made", async () => {
  const f = await fixture();
  try {
    const dir = await f.mkws("order");
    // TWO SESSIONS ON DISK, made fifteen days and three days ago (the id IS the creation stamp).
    const older = "20261108T101500";
    const recent = "20261120T090000";
    const conv = (id: string) => join(dir, ".loom", "sessions", id, "conversation.jsonl");
    for (const id of [older, recent]) {
      await Deno.mkdir(join(dir, ".loom", "sessions", id), { recursive: true });
      appendSession(conv(id), HIST);
    }
    // THE OLDER ONE WAS LAST WRITTEN SIX DAYS AGO and the newer one yesterday, so at STARTUP the newer is
    // the more recent of the two and that is the order the seeds in `adopt` give.
    const days = (n: number) => (Date.now() - n * 86_400_000) / 1000;
    Deno.utimeSync(conv(older), days(6), days(6));
    Deno.utimeSync(conv(recent), days(1), days(1));
    const reg = f.fresh(dir);
    // THEN THE OLDER ONE IS USED — WEAKENED: the write is not a loombot transition, so its `stoppedAt` does
    // not move; the conversation file's own time does (`registry.ts` `summary` is where that lands `at`).
    const now = Date.now() / 1000;
    Deno.utimeSync(conv(older), now, now);
    assertEquals(
      reg.list().map((r) => r.id),
      [older, recent],
      "the session somebody just worked in is first, whatever its id says",
    );
    // A RESTART AGREES, because the seeds are read from those same files: one order, two processes.
    assertEquals(
      f.fresh(dir).list().map((r) => r.id),
      [older, recent],
      "and the order survives a restart of loombot",
    );
  } finally {
    await f.cleanup();
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
