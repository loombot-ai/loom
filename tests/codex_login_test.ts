// THE SIGN-IN BLOCK OF THE `chatgpt` PROTOCOL, ON THE WIRE: `GET`/`POST /apis/provider/codex`.
//
// This is the half the page cannot do and must not pretend to: the state of Codex CLI's sign-in is a fact about
// THIS MACHINE, and the press is a PROCESS (`codex login`) rather than a request. So the page draws what this
// route answers and presses what this route starts, and the four things below are the whole of what it promises:
//
//   - FIVE STATES, and each one has a sentence a person can act on: `signing-in`, `ready`, `expired`,
//     `refused`, `absent`. **THE ORACLE FOR FOUR OF THEM IS `codex login status`** (the owner's measurement,
//     2026-11-06) - the CLI's own verdict, translated - and the claims travel (`plan`, `expiresAt`); A TOKEN
//     BYTE DOES NOT, and the last test is the assertion that no answer can carry one.
//   - THE PRESS IS SINGLE-FLIGHT: a second press while one is running answers the state and starts nothing.
//     Two `codex login` processes race for one credential file and one of them loses.
//   - THE WATCH IS METADATA: while the process runs, this file's answer is computed from `stat` alone - the
//     mtime and whether the file exists - so neither the CLI nor the credential is touched. Measured here by
//     counting the exclusive reader (`Deno.readTextFileSync`, the one `loom/providers/chatgpt.ts`
//     `readCodexAuth` uses) AND the oracle: ZERO of each while the block says `signing-in`.
//   - THE PRESS IS BOUNDED at five minutes. A sign-in nobody finished is a process nobody is watching, and the
//     block says the CLI's own state again rather than `signing-in` forever.
//
// AND `codex` OFF THE PATH IS ITS OWN ANSWER: one sentence saying so, and no press, because a button that
// cannot start anything is a button that lies.
//
// EVERY TEST IS HANDED ITS OWN HOME AND ITS OWN `CODEX_HOME` (`env`), never moving this process's:
// `deno test --parallel` runs every file in ONE process (`tests/env_isolation_test.ts` scans for a moved HOME).
// THE CLI IS A SEAM (`status`), so no test needs Codex installed; the ONE test that exercises the real
// `codexLoginStatus` is the shell measurement recorded in the providers' README, not a unit test.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { FakeTime } from "@std/testing/time";
import {
  type CodexLoginChild,
  codexSignInApi,
  type CodexSignInRoute,
  type CodexStatus,
  SIGNIN_BOUND_MS,
} from "../loombot/codex_signin.ts";
import { AUTH_FILE_NAME } from "../loom/providers/chatgpt.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

// deno-lint-ignore no-explicit-any
type Json = Record<string, any>;

const ACCOUNT = "5b1f0f4e-0000-4000-8000-000000000000";

/** A JWT-shaped string with `claims` as its payload: the shape Codex CLI's `access_token` has. */
function jwt(claims: Json): string {
  const b64 = btoa(JSON.stringify(claims)).replace(/\+/g, "-").replace(/\//g, "_").replace(
    /=+$/,
    "",
  );
  return "eyJhbGciOiJSUzI1NiJ9." + b64 + ".c2lnbmF0dXJl";
}

/** A token that is recognisable anywhere it appears, so "it never travelled" is assertable. */
const ACCESS_TOKEN = jwt({ exp: Math.floor(Date.now() / 1000) + 3600 });
const REFRESH_TOKEN = "rt-not-a-real-refresh-token";

/** `auth.json` as Codex CLI writes it (`codex-rs/login/src/auth/storage.rs` `AuthDotJson`). */
function authJson(o: { exp?: number; plan?: string; apiKeyOnly?: boolean } = {}): string {
  if (o.apiKeyOnly) {
    return JSON.stringify({
      auth_mode: "apikey",
      OPENAI_API_KEY: "sk-not-a-real-key",
      tokens: null,
    });
  }
  const exp = o.exp ?? Math.floor(Date.now() / 1000) + 3600;
  return JSON.stringify({
    auth_mode: "chatgpt",
    OPENAI_API_KEY: null,
    tokens: {
      id_token: jwt({
        email: "owner@example.com",
        "https://api.openai.com/auth": {
          chatgpt_plan_type: o.plan ?? "plus",
          chatgpt_account_id: ACCOUNT,
        },
      }),
      access_token: o.exp === undefined ? ACCESS_TOKEN : jwt({ exp }),
      refresh_token: REFRESH_TOKEN,
      account_id: ACCOUNT,
    },
    last_refresh: "2026-11-06T02:00:00Z",
  });
}

/** `codex login status`, in the CLI's own words: the four verdicts measured on this machine. */
const VERDICT = {
  signedIn: { code: 0, said: "Logged in using ChatGPT" },
  apiKey: {
    code: 0,
    said: "API key configured - ***\nAuthentication is checked when you send a request.",
  },
  absent: { code: 1, said: "Not logged in" },
  unreadable: {
    code: 1,
    said: "Error checking login status: Invalid input length: 1 at line 1 column 73",
  },
} satisfies Record<string, CodexStatus>;

/** A directory that is a `CODEX_HOME`, and the path of the file inside it. */
async function codexHome(): Promise<{ dir: string; path: string }> {
  const dir = await scratchDir("loom-codex-login-");
  return { dir, path: dir + "/" + AUTH_FILE_NAME };
}

/** A child that does not exit until the test says so, and records that it was killed. */
function fakeChild(): { child: CodexLoginChild; killed(): boolean } {
  let killed = false;
  const status = new Promise<{ code: number }>(() => {});
  return {
    child: {
      status,
      kill() {
        killed = true;
      },
    },
    killed: () => killed,
  };
}

/** The route's own answer, and how many times the CLI was asked: the oracle is a PROCESS, so this is a cost. */
function rig(
  dir: string,
  o: {
    verdict?: CodexStatus;
    which?: () => string | null;
    spawn?: (exe: string) => CodexLoginChild;
    onEnd?: () => void;
  } = {},
) {
  const asks: string[] = [];
  const spawns: string[] = [];
  const api = codexSignInApi({
    home: null,
    env: (k) => (k === "CODEX_HOME" ? dir : undefined),
    status: (exe) => {
      asks.push(exe);
      return Promise.resolve(o.verdict ?? VERDICT.absent);
    },
    which: o.which ?? (() => "/usr/local/bin/codex"),
    spawn: (exe) => {
      spawns.push(exe);
      return (o.spawn ?? (() => fakeChild().child))(exe);
    },
    onEnd: o.onEnd,
  });
  return { api, asks, spawns };
}

/** The route, driven the way loombot's dispatch drives it: a Request and a URL, and the JSON it answers. */
async function call(api: CodexSignInRoute, method: "GET" | "POST" = "GET"): Promise<Json> {
  const url = new URL("http://loombot.invalid/apis/provider/codex");
  const res = await api(new Request(url, { method }), url);
  assert(res !== null, "the sign-in route answers its own path");
  return await (res as Response).json() as Json;
}

Deno.test("codex sign-in: the route answers each of the five states, four of them from `codex login status`", async () => {
  const { dir, path } = await codexHome();

  // 1. ABSENT - the machine this was written on: the CLI says `Not logged in`.
  const absent = rig(dir);
  const state = await call(absent.api);
  assertEquals(state.state, "absent");
  assertEquals(state.path, path);
  assertEquals(state.codex, true);
  assertEquals(state.press, true, "not signed in, and there is a press that can fix it");
  assertStringIncludes(state.said, "not signed in");
  assertEquals(absent.asks, ["/usr/local/bin/codex"], "the oracle was asked, by name");
  absent.api.stop();

  // 2. READY - the CLI says ChatGPT, and the FILE's claims say which plan and until when.
  const exp = Math.floor(Date.now() / 1000) + 3600;
  await Deno.writeTextFile(path, authJson({ exp, plan: "plus" }));
  const ready = rig(dir, { verdict: VERDICT.signedIn });
  const signed = await call(ready.api);
  assertEquals(signed.state, "ready");
  assertEquals(signed.plan, "plus");
  assertEquals(signed.expiresAt, new Date(exp * 1000).toISOString());
  assertEquals(signed.press, false, "there is nothing to press when it is signed in");
  assertStringIncludes(signed.said, "signed in");
  assertStringIncludes(signed.said, "plus");
  ready.api.stop();

  // 3. EXPIRED - the CLI is still happy (it does not read `exp`), and the CLAIM says the token is spent.
  const past = Math.floor(Date.now() / 1000) - 600;
  await Deno.writeTextFile(path, authJson({ exp: past }));
  const expired = rig(dir, { verdict: VERDICT.signedIn });
  const spent = await call(expired.api);
  assertEquals(spent.state, "expired");
  assertEquals(spent.press, true);
  assertStringIncludes(spent.said, "Codex's sign-in has expired");
  // THE TIME AS THE BLOCK SAYS IT: the claim in UTC, minute precision, with the `Z` - a page that localised it
  // would print a time nobody can compare against `codex login status` in a terminal on the same machine.
  assertStringIncludes(
    spent.said,
    new Date(past * 1000).toISOString().slice(0, 16).replace("T", " ") + "Z",
  );
  expired.api.stop();

  // 4. REFUSED, AN API KEY: exit 0 and Codex's own words, and the sentence says whose words they are.
  const keyed = rig(dir, { verdict: VERDICT.apiKey });
  const refused = await call(keyed.api);
  assertEquals(refused.state, "refused");
  assertEquals(refused.press, true);
  assertStringIncludes(refused.said, "Codex says");
  assertStringIncludes(refused.said, "API key");
  // **AND NOT ONE CHARACTER OF THE KEY**: the CLI's own line is `API key configured - sk-not-a-***l-key`
  // (measured: it prints the credential's ends, not `***`), so this state is PARAPHRASED and this assertion is
  // the reason - a fragment of somebody's key must not ride along in a sentence whose job is to be displayed.
  assert(!refused.said.includes("sk-not-a-real-key"), "the key reached the block: " + refused.said);
  assert(!refused.said.includes("***"), "the CLI's masked key reached the block: " + refused.said);
  keyed.api.stop();

  // 5. REFUSED, A FILE IT CANNOT PARSE: the CLI's own error, repeated rather than reinterpreted.
  const broken = rig(dir, { verdict: VERDICT.unreadable });
  const errored = await call(broken.api);
  assertEquals(errored.state, "refused");
  assertStringIncludes(errored.said, "Error checking login status");
  broken.api.stop();

  // 6. SIGNING-IN - the one state that is a PROCESS rather than a file, and the only one with no claims.
  await Deno.remove(path);
  const running = rig(dir, { verdict: VERDICT.absent });
  const started = await call(running.api, "POST");
  assertEquals(started.state, "signing-in");
  assertEquals(
    started.press,
    false,
    "the press is what started it; a second one would race the first",
  );
  assertStringIncludes(started.said, "finish in the browser, then come back");
  assertEquals(started.plan, undefined, "there are no claims to read while it is signing in");
  assertEquals(started.expiresAt, undefined);
  running.api.stop();
});

Deno.test("codex sign-in: THE CLI IS THE ORACLE — its verdict beats the file, in both directions", () => {
  // **THE POINT OF ASKING THE CLI RATHER THAN DECIDING FROM A FILE SHAPE** (the owner's measurement): another
  // Codex release may write a file this repository has never seen, and the CLI still knows what it means. So
  // two readings are asserted: a file that IS a sign-in is NOT one if the CLI says so, and a CLI that says
  // ChatGPT with no file at all is refused rather than silently called `absent`.
  return (async () => {
    const { dir, path } = await codexHome();
    await Deno.writeTextFile(path, authJson({ exp: Math.floor(Date.now() / 1000) + 3600 }));

    // The file is perfect; the CLI says it is not signed in. The CLI wins - that is what "the oracle" means.
    const overruled = rig(dir, { verdict: VERDICT.absent });
    assertEquals((await call(overruled.api)).state, "absent", "the file was believed over the CLI");
    overruled.api.stop();

    // And the other way: the CLI says ChatGPT, and there is no file it could be talking about.
    await Deno.remove(path);
    const ghost = rig(dir, { verdict: VERDICT.signedIn });
    const said = await call(ghost.api);
    assertEquals(said.state, "refused");
    assertStringIncludes(said.said, "Codex says");
    assertStringIncludes(said.said, "Logged in using ChatGPT");
    ghost.api.stop();
  })();
});

Deno.test("codex sign-in: a second press while one is running starts NOTHING, and answers the state", async () => {
  // TWO `codex login` PROCESSES RACE FOR ONE FILE and one of them loses the write; the loser's browser flow
  // then hands a person a token that is not on disk. So the second press is not an error - it is the same
  // answer, and the count is the assertion.
  const { dir } = await codexHome();
  const run = fakeChild();
  const r = rig(dir, { spawn: () => run.child });
  const first = await call(r.api, "POST");
  const second = await call(r.api, "POST");
  const third = await call(r.api);
  assertEquals(r.spawns.length, 1, "one press, one process");
  assertEquals(r.spawns[0], "/usr/local/bin/codex");
  assertEquals(first.state, "signing-in");
  assertEquals(second.state, "signing-in");
  assertEquals(third.state, "signing-in", "and a plain GET sees the same sign-in");
  r.api.stop();
});

Deno.test("codex sign-in: the login's exit is told once (`onEnd`), which is what loombot pushes the page on", async () => {
  const { dir } = await codexHome();
  let exit: (v: { code: number }) => void = () => {};
  const child: CodexLoginChild = { status: new Promise((r) => exit = r), kill() {} };
  let ended = 0;
  const r = rig(dir, { spawn: () => child, onEnd: () => ended++ });
  assertEquals((await call(r.api, "POST")).state, "signing-in");
  assertEquals(ended, 0, "nothing is told while the login runs");
  exit({ code: 0 });
  await child.status;
  await Promise.resolve();
  assertEquals(ended, 1, "and its exit is told once");
  r.api.stop();
});

Deno.test("codex sign-in: while it runs the answer is METADATA — neither the CLI nor the credential is touched", async () => {
  // **THE BOUNDARY THIS ROUTE EXISTS ON THE RIGHT SIDE OF**, asserted rather than promised. While a login runs,
  // the answer is a `stat`: the CLI is NOT asked (a failed sign-in would otherwise read as a refusal mid-press,
  // and every poll would cost a process) and the credential is NOT opened. The instruments are the two calls
  // that would show it: the oracle, counted, and `Deno.readTextFileSync`, the one reader's own call.
  const { dir, path } = await codexHome();
  // **COUNTED BY PATH AND NOT GLOBALLY**: `deno test --parallel` runs every file in one process, so a bare
  // counter would see another test file's reads. Only an open of THIS file counts, which nothing but the
  // product could make.
  const real = Deno.readTextFileSync;
  let opens = 0;
  const d = Deno as unknown as { readTextFileSync: typeof Deno.readTextFileSync };
  d.readTextFileSync = ((p: string | URL, ...rest: unknown[]) => {
    if (String(p) === path) opens++;
    return (real as unknown as (...a: unknown[]) => string)(p, ...rest);
  }) as typeof Deno.readTextFileSync;
  try {
    // **THE FILE EXISTS AND IS A GOOD SIGN-IN BEFORE THE PRESS**, which is the whole instrument: if the watch
    // answered from the CLI it would say `ready` on the first GET instead of `signing-in`, and both counters
    // below would move. A press against a missing file would prove nothing - an open of nothing is not an open.
    await Deno.writeTextFile(path, authJson({ exp: Math.floor(Date.now() / 1000) + 3600 }));
    const r = rig(dir, { verdict: VERDICT.signedIn });
    assertEquals((await call(r.api)).state, "ready", "the file is readable and the CLI agrees");
    const beforeOpens = opens;
    const beforeAsks = r.asks.length;
    assertEquals((await call(r.api, "POST")).state, "signing-in");
    await call(r.api);
    await call(r.api);
    assertEquals(
      r.asks.length - beforeAsks,
      0,
      "the watch asked the CLI: while a login runs the answer is a stat, not a process",
    );
    assertEquals(
      opens - beforeOpens,
      0,
      "the watch opened the credential file: stat is the only thing it may call while a login runs",
    );

    // ...AND THE FILE LANDS, which is what the mtime is for. The test writes it; the route never does. The
    // pause is the filesystem's: the boundary is an mtime, and two writes inside one millisecond are one mtime.
    await new Promise((r) => setTimeout(r, 20));
    await Deno.writeTextFile(path, authJson({ exp: Math.floor(Date.now() / 1000) + 7200 }));
    const landed = await call(r.api);
    assertEquals(
      landed.state,
      "ready",
      "a changed mtime is how the sign-in is noticed, with no read",
    );
    assertEquals(r.asks.length - beforeAsks, 1, "and then the CLI is asked, once");
    assertEquals(opens - beforeOpens, 1, "and the claims are read ONCE, through the one reader");
    r.api.stop();
  } finally {
    d.readTextFileSync = real;
  }
});

Deno.test("codex sign-in: five minutes is the bound — an abandoned press stops saying `signing-in`", async () => {
  const { dir } = await codexHome();
  // A FAKE CLOCK, frozen and moved by hand: the shipped five minutes are asserted rather than waited out.
  using time = new FakeTime(1_700_000_000_000);
  const run = fakeChild();
  const r = rig(dir, { spawn: () => run.child });
  assertEquals((await call(r.api, "POST")).state, "signing-in");
  time.tick(SIGNIN_BOUND_MS);
  assertEquals(
    (await call(r.api)).state,
    "signing-in",
    "still inside the bound at exactly five minutes",
  );
  time.tick(1);
  const after = await call(r.api);
  assertEquals(after.state, "absent", "past it, the CLI's own answer is the only honest one");
  assertEquals(after.press, true);
  assertEquals(run.killed(), true);
  r.api.stop();
});

Deno.test("codex sign-in: a press past the five-minute bound starts a NEW sign-in, and the stale one is killed", async () => {
  // THE PRESS PATH'S OWN CHECK: without it the stale run answers the press, says `absent` and starts nothing,
  // so a person would have to press twice.
  const { dir } = await codexHome();
  using time = new FakeTime(1_700_000_000_000);
  const runs = [fakeChild(), fakeChild()];
  const r = rig(dir, { spawn: () => runs[r.spawns.length - 1].child });
  assertEquals((await call(r.api, "POST")).state, "signing-in");
  time.tick(SIGNIN_BOUND_MS + 1);
  assertEquals((await call(r.api, "POST")).state, "signing-in", "the second press signs in");
  assertEquals(r.spawns.length, 2, "a second process, for the second press");
  assertEquals(runs[0].killed(), true, "and the abandoned one is gone");
  assertEquals(runs[1].killed(), false);
  r.api.stop();
});

Deno.test("codex sign-in: no `codex` on the PATH says so in one sentence, and the press is not drawn", async () => {
  const { dir } = await codexHome();
  const r = rig(dir, { which: () => null });
  const state = await call(r.api);
  assertEquals(state.codex, false);
  assertEquals(state.press, false, "a press that cannot start a process is a control that lies");
  assertStringIncludes(state.said, "not on this machine's PATH");
  assertEquals(r.asks, [], "there is no CLI to ask, so none was asked");
  // AND A PRESS THAT ARRIVES ANYWAY STARTS NOTHING: the page will not draw it, and this route does not need
  // the page to be right - a POST with no `codex` is answered, not executed.
  const pressed = await call(r.api, "POST");
  assertEquals(pressed.codex, false);
  assertEquals(r.spawns, []);
  r.api.stop();
});

Deno.test("codex sign-in: the HOW is under `absent` and under a missing codex, and nowhere else", async () => {
  // **WHAT A PERSON CAN DO, UNDER THE STATE THAT LEAVES THEM A QUESTION** (Xiaohu, 2026-11-06): "not signed
  // in" is true and unhelpful - a label is not an explanation - so two states carry one line of how, and the
  // other three carry none, because each of those is already an answer. THAT IS THE WHOLE ASSERTION HERE, in
  // both directions: the two that must have one, the three that must not, and the words saying nothing about
  // this tree's insides (a file, a route, a daemon).
  const { dir, path } = await codexHome();
  const hintOf = (answer: Json): unknown => answer.hint;

  // 1. ABSENT, WITH codex HERE: the press is drawn, so the line says what pressing it does.
  const absent = rig(dir);
  const state = await call(absent.api);
  assertEquals(state.state, "absent");
  assert(state.codex, "the default rig has a codex on the PATH");
  assert(typeof state.hint === "string", "absent leaves a question, so it gets a line of how");
  assertStringIncludes(state.hint, "opens a browser");
  assertStringIncludes(state.hint, "this line");
  absent.api.stop();

  // 2. NO codex AT ALL: the command that installs it, because that is the thing to do first - and it REPLACES
  // the browser line rather than joining it, since nothing here can open one.
  const bare = rig(dir, { which: () => null });
  const missing = await call(bare.api);
  assertEquals(
    missing.state,
    "absent",
    "with no CLI the file is all that is left to ask, and there is none",
  );
  assertStringIncludes(missing.hint, "npm install -g @openai/codex");
  assert(
    !missing.hint.includes("opens a browser"),
    "nothing opens a browser on a machine with no codex",
  );
  // AND A FILE THAT IS A SIGN-IN STILL NEEDS NOTHING SAID UNDER IT, even with no CLI: `ready` is an answer, and
  // the person is going to need the CLI for the session but not for this line.
  await Deno.writeTextFile(path, authJson({}));
  const bareReady = rig(dir, { which: () => null });
  assertEquals((await call(bareReady.api)).state, "ready");
  assertEquals(
    hintOf(await call(bareReady.api)),
    undefined,
    "`ready` gets no line of how, codex or not",
  );
  await Deno.remove(path);
  bare.api.stop();
  bareReady.api.stop();

  // 3. THE THREE THAT ARE THEIR OWN ANSWER: no hint, and the key is ABSENT rather than empty - a page that ever
  // reads `hint` where there should not be one has to find nothing at all, not a blank line it might draw.
  const exp = Math.floor(Date.now() / 1000) + 3600;
  await Deno.writeTextFile(path, authJson({ exp, plan: "plus" }));
  const ready = await call(rig(dir, { verdict: VERDICT.signedIn }).api);
  assertEquals(ready.state, "ready");
  assertEquals(hintOf(ready), undefined, "signed in is an answer: the block has nothing to add");

  await Deno.writeTextFile(path, authJson({ exp: Math.floor(Date.now() / 1000) - 600 }));
  const expiredRig = rig(dir, { verdict: VERDICT.signedIn });
  const spent = await call(expiredRig.api);
  assertEquals(spent.state, "expired");
  assertEquals(hintOf(spent), undefined, "`sign in again` already names the press that fixes it");
  expiredRig.api.stop();

  const keyed = rig(dir, { verdict: VERDICT.apiKey });
  assertEquals((await call(keyed.api)).state, "refused");
  assertEquals(hintOf(await call(keyed.api)), undefined, "a refusal names its own press");
  keyed.api.stop();

  await Deno.remove(path);
  const running = rig(dir, { verdict: VERDICT.absent });
  const started = await call(running.api, "POST");
  assertEquals(started.state, "signing-in");
  assertEquals(
    hintOf(started),
    undefined,
    "it already says to finish in the browser: a second line would be the same sentence twice",
  );
  running.api.stop();
});

/** The block's sentences, and the one line of how: NOTHING about this tree's insides may ride along. */
const FORBIDDEN_IN_HINT = [
  "auth.json",
  "~",
  ".codex",
  "codex login",
  "loombot",
  "http",
  "CODEX_HOME",
];

Deno.test("codex sign-in: the line of how names no file, no route and no daemon", async () => {
  // THE OWNER'S RULE FOR THIS LINE, asserted rather than trusted: what a person can DO, never how the system
  // works - and `codex login` is not in it, because loombot runs that and the person never types it.
  const { dir } = await codexHome();
  const hints: string[] = [];
  for (const r of [rig(dir), rig(dir, { which: () => null })]) {
    const said = (await call(r.api)).hint;
    assert(typeof said === "string" && said.length > 0, "both of the two states said something");
    hints.push(said);
    r.api.stop();
  }
  for (const hint of hints) {
    for (const bad of FORBIDDEN_IN_HINT) {
      assert(!hint.includes(bad), "the line of how carries `" + bad + "`: " + hint);
    }
    assert(!/\n/.test(hint), "one line, not a paragraph: " + hint);
  }
});

Deno.test("codex sign-in: no answer can carry a token byte", async () => {
  // THE ONE INVARIANT THIS ROUTE IS MOST LIKELY TO BREAK BY ACCIDENT: the block shows the plan and the expiry,
  // and the file it read them from also holds three tokens. This walks every state's answer through one string
  // and asks whether any byte of the credential is in it.
  const { dir, path } = await codexHome();
  const answers: string[] = [];
  const signedIn = rig(dir, { verdict: VERDICT.signedIn });
  answers.push(JSON.stringify(await call(signedIn.api)));
  await Deno.writeTextFile(path, authJson({ exp: Math.floor(Date.now() / 1000) + 3600 }));
  answers.push(JSON.stringify(await call(signedIn.api)));
  await Deno.writeTextFile(path, authJson({ exp: Math.floor(Date.now() / 1000) - 600 }));
  answers.push(JSON.stringify(await call(signedIn.api)));
  await Deno.writeTextFile(path, authJson({ apiKeyOnly: true }));
  answers.push(JSON.stringify(await call(signedIn.api)));
  answers.push(JSON.stringify(await call(rig(dir, { verdict: VERDICT.absent }).api)));
  answers.push(JSON.stringify(await call(rig(dir, { verdict: VERDICT.apiKey }).api)));
  answers.push(
    JSON.stringify(await call(rig(dir, { spawn: () => fakeChild().child }).api, "POST")),
  );
  signedIn.api.stop();
  const joined = answers.join("\n");
  assert(!joined.includes(ACCESS_TOKEN), "the access token reached an answer");
  assert(!joined.includes(REFRESH_TOKEN), "the refresh token reached an answer");
  assert(!joined.includes("sk-not-a-real-key"), "the API key reached an answer");
  // THE CLI'S OWN MASK IS A FRAGMENT OF THE KEY, so it is asserted separately: measured in a rig, the CLI
  // answers `API key configured - sk-rig-n***l-key` for a real key, and no part of that may be repeated.
  assert(!joined.includes("***"), "the CLI's masked key reached an answer");
  assert(!joined.includes("eyJ"), "a JWT-shaped string reached an answer: " + joined);
});

removeScratchAtEnd();
