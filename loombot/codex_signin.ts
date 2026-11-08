// THE `chatgpt` PROTOCOL'S SIGN-IN, AS A ROUTE: `GET`/`POST /apis/provider/codex`.
//
// WHY THIS IS NOT PART OF THE FORM. The state it answers is a fact about THIS MACHINE - is Codex CLI signed
// in, and when does that sign-in run out - and the press is a PROCESS rather than a request. A page cannot
// read a machine it is not running on (the phone is the case that matters: loombot runs on the Mac, the form is
// on a phone), and a page cannot spawn `codex login` either. So both halves live here, behind the cookie guard
// like every other route about this machine, and the page draws what it is told.
//
// ── THE FIVE STATES, AND THE ORACLE BEHIND FOUR OF THEM ──────────────────────────────────────────────
//
//   absent      "not signed in"                                        the press fixes it
//   signing-in  "signing in - finish in the browser, then come back"    a login this route started
//   ready       "signed in - the <plan> plan; the token expires <when>" nothing to press
//   expired     "Codex's sign-in has expired" + the press
//   refused     what Codex said, in a sentence a person can act on, + the press
//
// **THE ORACLE IS `codex login status`, NOT A FILE SHAPE** (the owner's measurement, 2026-11-06). The CLI
// knows what its own credential file means, so this module ASKS it and translates the answer:
//
//   exit 0, "Logged in using ChatGPT"    a ChatGPT sign-in      -> ready / expired, from the claims
//   exit 0, "API key configured - ***"   an API key, not a plan  -> refused, in Codex's own words
//   exit 1, "Not logged in"              nothing signed in      -> absent
//   exit 1, "Error checking login…"      a file it cannot parse -> refused, in Codex's own words
//
// Measured on this machine: the words go to STDERR, the exit code carries the verdict, `CODEX_HOME` is honoured
// (so a test and a rig can point it at a fixture), and one call costs 47 ms - which is why a read may ask.
//
// THE ONE EXCEPTION IS `signing-in`, which is not a fact about the file at all: it is a `codex login` child
// this module started and has not exited. And it is the ONE state in which nothing is asked and nothing is
// read, because it is also the state in which the file is being written.
//
// ── THE BOUNDARY: STAT WHILE WATCHING, CLAIMS ONLY WHEN SIGNED IN ────────────────────────────────────
//
// The design's rule, obeyed in the order it is written: WHILE A LOGIN IS RUNNING the answer is computed from
// `stat` ALONE - does the file exist, and has its mtime moved - and neither the CLI nor the file is opened.
// The moment the metadata says a sign-in landed, the login is stopped and the claims are read ONCE, through
// `loom/providers/chatgpt.ts` `codexSignInStatus` -> `readCodexAuth`, the ONE reader of that file in the tree
// (`tests/chatgpt_provider_test.ts` walks the tree to keep it single; `tests/codex_login_test.ts` counts the
// opens and asserts the watch makes none).
//
// AND A `CodexSignIn` HAS NO TOKEN FIELD: the claims are a plan name and an `exp`, so there is nothing here to
// send even by accident, whatever the CLI says.
//
// WHAT IS DELIBERATELY NOT HERE, because the design named each one and then measured it:
//
//   - NO REFRESH, AND THE CLI HAS NONE TO CALL: `codex login`'s only subcommands are `status` and `help`. The
//     CLI renews a token by DOING WORK - a real call refreshes it and writes the file back - so a refresh is
//     `codex exec` with a tiny prompt, not a route. That is a follow-up, not this card (see the providers'
//     README), and `codex exec --ephemeral` has to be measured first: a variant that does NOT write back would
//     leave the file holding a spent token, which is the failure this whole section exists to avoid.
//   - NO WRITE of `auth.json`: it is Codex's file and `codex login` writes it.
//   - NO LOCK FILE, NO HEARTBEAT: the only concurrency here is one child this module started, and the bound
//     below is what ends it.
//
// ── SINGLE-FLIGHT, AND THE FIVE MINUTES ──────────────────────────────────────────────────────────────
//
// A second press while one runs does NOT start a second login: two `codex login` processes race for one
// credential file, and the loser leaves a spent token on disk. The press answers with the state that is already
// true, which is `signing-in` - so a person who pressed twice sees what the first press said.
//
// Five minutes is the bound. A sign-in nobody finished is a process nobody is watching, and `codex login` holds
// a local server while it waits; past `SIGNIN_BOUND_MS` the child is killed and the CLI's own answer is the
// state again. Nothing is retried and nothing is remembered: the press starts it over.
import { join } from "@std/path";
import { type HomeArg } from "../loom/home.ts";
import { codexAuthPath, codexSignInStatus } from "../loom/providers/chatgpt.ts";

/** The route this module owns. Spelled once: `routes.ts` gates on it and the page calls it by name. */
export const CODEX_SIGNIN_PATH = "/apis/provider/codex";

/** **THE BOUND ON ONE PRESS**, and the reason it exists rather than "let it run": see the header. */
export const SIGNIN_BOUND_MS = 5 * 60_000;

/** How long one `codex login status` may take before the block says it would not answer. Measured: 47 ms. */
const STATUS_MS = 3_000;

/** The executable this module runs, by name: found on PATH, and never a path this module invents. */
const CODEX_EXE = "codex";

/** The sentence the block shows while a login this route started is running. */
const SIGNING_IN_SAID = "signing in — finish in the browser, then come back";

/**
 * **THE HOW, WHERE THE STATE LEAVES A QUESTION** (Xiaohu, 2026-11-06): the block's line says what is TRUE, and
 * these say what a person can DO about it - nothing about how any of it works, so no file, no route, and no
 * name of anything inside this tree. There are two questions, so there are two:
 *
 *   - what pressing the button does. `Sign in with Codex` is a label, not an explanation, and "not signed in"
 *     does not say that a browser opens or that the line above is where the answer lands.
 *   - what to do when the program the button would run is not on this machine. THEN the install command is
 *     the actionable half of "install Codex CLI".
 *
 * THE INSTALL COMMAND IS THE CLI'S OWN, and it is the npm form out of its README (fetched 2026-11-06), where
 * the standalone installer is ONE script PER PLATFORM (`install.sh`, `install.ps1`). The npm form is the same
 * line on all three - and nothing here knows what machine the reader is on, so the one that does not have to
 * guess is the one to print. The alternatives are `brew install --cask codex`, or that platform script.
 */
const SIGNIN_HINT =
  "Signing in opens a browser; when it finishes, this line says you are signed in.";
const INSTALL_HINT = "Install it first, in a terminal: npm install -g @openai/codex";

/**
 * WHICH LINE OF HOW GOES UNDER A STATE, or none at all. Two states have one question each:
 *
 *   - `absent` on a machine that HAS `codex` - the press is drawn, and what it does is the thing nobody can
 *     guess from its label.
 *   - no `codex` at all - the person installs it first, and the command is the whole of the help.
 *
 * EVERY OTHER STATE GETS NOTHING, on purpose: `ready` is an answer and needs no gloss, `expired` and
 * `refused` already name the press that fixes them, and `signing-in` says to finish in the browser. A line
 * under a state that is enough is one more thing to read, which is the rule this block is written by.
 */
function hintFor(state: CodexSignInState, codex: boolean): string | undefined {
  if (state === "ready" || state === "signing-in") return undefined;
  if (!codex) return INSTALL_HINT;
  return state === "absent" ? SIGNIN_HINT : undefined;
}

/**
 * **WHAT `codex login status` SAID** - the verdict the four file-states rest on. `said` is both streams joined
 * (the words are on STDERR, measured), and `code` is the verdict: 0 for "some credential is configured", and
 * the words say WHICH - which is why the text is read and not only the code, since an API key also exits 0.
 */
export interface CodexStatus {
  code: number;
  said: string;
}

/** What a spawned login must be, structurally: `Deno.ChildProcess` is one, and so is a test's fake. */
export interface CodexLoginChild {
  status: Promise<{ code: number }>;
  /**
   * THE PARAMETER IS `Deno.Signal`, which is what `Deno.ChildProcess.kill` takes - and this module never names
   * one: it stops an abandoned login, and `kill()` with no argument already sends SIGTERM. A test fake with
   * `kill()` and no parameter is assignable to that.
   */
  kill(signal?: Deno.Signal): void;
}

export type CodexSignInState = "signing-in" | "ready" | "expired" | "refused" | "absent";

/** The answer: the state, ONE sentence a person can act on, and the claims - never a token byte. */
export interface CodexSignInAnswer {
  ok: true;
  state: CodexSignInState;
  /** The block's line, printed VERBATIM by the page: the server owns the wording, as it does everywhere here. */
  said: string;
  /** The file this is about, so a wrong `CODEX_HOME` is visible instead of looking like "not signed in". */
  path: string;
  /** Whether `codex` resolves on PATH here. False means the press is not drawn: there is nothing to start. */
  codex: boolean;
  /** Whether the block draws the press: a sign-in fixes `absent`, `expired` and `refused`, and only those. */
  press: boolean;
  /** ONE line of HOW, under the two states that leave the reader a question, and absent from the rest - which
   *  states those are, and why, is `hintFor`. Printed verbatim, like `said`. */
  hint?: string;
  /** The plan the token's claims name, while there is a sign-in to read. */
  plan?: string;
  /** When the access token's `exp` claim says it dies (ISO). A CLAIM, not the token. */
  expiresAt?: string;
  /** While signing in: when the press started, so five minutes are a visible fact rather than a promise. */
  startedAt?: string;
}

export interface CodexSignInOpts {
  /** The home `~/.codex` hangs off, handed in like every other route's HOME (`loom/home.ts`). */
  home: HomeArg;
  /** The environment, as the provider takes it: `CODEX_HOME` and `PATH` are read from THIS, never the global. */
  env?: (key: string) => string | undefined;
  /**
   * THE PRESS, as a seam. Omitting it is the product: `codex login`, argv and no shell, with all three standard
   * streams on `/dev/null` - nothing a login prints is read, logged or needed, and nothing can block on a pipe
   * nobody drains. A TEST hands in a fake child (`tests/codex_login_test.ts`).
   */
  spawn?: (exe: string) => CodexLoginChild;
  /**
   * ASK THE CLI, as a seam. Omitting it is the product: `codex login status`, argv and no shell, killed at
   * `STATUS_MS`. A TEST hands in the verdict so the four answers can be read without a Codex install.
   */
  status?: (exe: string) => Promise<CodexStatus>;
  /** Is `codex` on PATH? A TEST says no so the "not installed" sentence can be read. */
  which?: (name: string) => string | null;
  /** The clock, as a seam: the five minutes are asserted rather than waited out. */
  now?: () => number;
}

export interface CodexSignInRoute {
  /**
   * `null` for a path this module does not own. ASYNC because the oracle is `codex login status` - a process,
   * and the one thing in this module that is not a `stat`.
   */
  (req: Request, url: URL): Promise<Response | null>;
  /** The same answer `GET` gives, for a caller that is not HTTP (and for the tests). */
  state(): Promise<CodexSignInAnswer>;
  /** Stop a running login, if there is one. Idempotent. */
  stop(): void;
}

/** One `codex login` this route started: the child, when, and the file's mtime AS IT WAS at the press. */
interface Run {
  child: CodexLoginChild;
  at: number;
  /** `null` = there was no credential file when the press happened, which a landing also has to beat. */
  mtime: number | null;
}

export function codexSignInApi(o: CodexSignInOpts): CodexSignInRoute {
  const env = o.env ?? ((key: string) => Deno.env.get(key));
  const spawn = o.spawn ?? defaultSpawn;
  const status = o.status ?? ((exe: string) => codexLoginStatus(exe));
  const which = o.which ?? ((name: string) => onPath(name, env));
  const clock = o.now ?? (() => Date.now());
  // THE ONE PIECE OF STATE THIS MODULE HOLDS, and it is a PROCESS rather than a record: nothing is written
  // anywhere to remember a sign-in, because the credential file is the only thing that remembers one.
  let run: Run | null = null;

  function stop(): void {
    if (!run) return;
    const child = run.child;
    run = null;
    try {
      child.kill();
    } catch {
      // A child that has already exited is not a failure: the bound and the landing both race an exit.
    }
  }

  /** The file's mtime in ms, or null when there is no file. A `stat`, and nothing else. */
  function mtimeOf(path: string): number | null {
    try {
      return Deno.statSync(path).mtime?.getTime() ?? 0;
    } catch {
      return null;
    }
  }

  /** The path the sign-in is about, or the reason there is none (a process with no HOME). */
  function authPath(): { path: string } | { why: string } {
    try {
      return { path: codexAuthPath({ home: o.home, env }) };
    } catch (e) {
      return { why: e instanceof Error ? e.message : String(e) };
    }
  }

  function answer(s: {
    state: CodexSignInState;
    said: string;
    path: string;
    codex: boolean;
    plan?: string;
    expiresAt?: string;
    startedAt?: string;
  }): CodexSignInAnswer {
    // THE PRESS IS DRAWN WHERE IT COULD DO SOMETHING: a sign-in fixes `absent`, `expired` and `refused`, and
    // only a machine with `codex` on it can start one. `ready` has nothing to fix and `signing-in` is what a
    // press has just started.
    const fixable = s.state === "absent" || s.state === "expired" || s.state === "refused";
    const press = s.codex && fixable;
    const out: CodexSignInAnswer = {
      ok: true,
      state: s.state,
      said: s.said,
      path: s.path,
      codex: s.codex,
      press,
    };
    // AND THE LINE OF HOW, from the same two facts the page could see but must not decide from: which state,
    // and whether there is a program here to start (`hintFor`).
    const hint = hintFor(s.state, s.codex);
    if (hint !== undefined) out.hint = hint;
    if (s.plan !== undefined) out.plan = s.plan;
    if (s.expiresAt !== undefined) out.expiresAt = s.expiresAt;
    if (s.startedAt !== undefined) out.startedAt = s.startedAt;
    return out;
  }

  async function state(): Promise<CodexSignInAnswer> {
    const now = clock();
    const exe = which(CODEX_EXE);
    const codex = exe !== null;
    const at = authPath();
    const path = "path" in at ? at.path : "";

    if (run) {
      if (now - run.at > SIGNIN_BOUND_MS) {
        // THE BOUND: five minutes of a login nobody finished. Killed, and the CLI's own answer is the state.
        stop();
      } else {
        // **THE WATCH, AND IT IS METADATA ONLY**: has the file appeared, or has its mtime moved? No open, and
        // no CLI either - the whole point of the watch is that it costs nothing while nothing has landed.
        const m = mtimeOf(path);
        const landed = m !== null && m !== run.mtime;
        if (!landed) {
          return answer({
            state: "signing-in",
            said: SIGNING_IN_SAID,
            path,
            codex,
            startedAt: new Date(run.at).toISOString(),
          });
        }
        // It landed: the login has done the one thing it exists for, so it is stopped before anything reads.
        stop();
      }
    }

    if ("why" in at) {
      // NO HOME AND NO CODEX_HOME: there is no file this can even look for, and naming the thing that is
      // missing is the whole of the fix - more useful than "not signed in".
      return answer({ state: "refused", said: at.why, path: "", codex });
    }

    if (exe === null) {
      // **NO `codex` ON PATH: THE FILE IS ALL THAT IS LEFT TO ASK**, and there is no press to offer anyway. The
      // claims are still worth reading - "signed in, expiring at 09:00" is true whether or not the CLI is
      // installed on this machine - and the sentence says the press cannot be started from here.
      const claims = codexSignInStatus({ home: o.home, env, now });
      return answer({
        state: claims.kind,
        said: sentence(claims.kind, claims.why, claims.plan, claims.expiresAt, codex),
        path: claims.path,
        codex,
        plan: claims.plan,
        expiresAt: claims.expiresAt,
      });
    }

    const verdict = await status(exe);
    const words = oneLine(verdict.said);
    if (verdict.code === 0 && /logged in using chatgpt/i.test(words)) {
      // SIGNED IN: the CLI says so, and the claims say which plan and until when. This is the only place the
      // file is read, and it is read for two facts ABOUT the token rather than for the token.
      const claims = codexSignInStatus({ home: o.home, env, now });
      if (claims.kind === "ready" || claims.kind === "expired") {
        return answer({
          state: claims.kind,
          said: sentence(claims.kind, claims.why, claims.plan, claims.expiresAt, codex),
          path: claims.path,
          codex,
          plan: claims.plan,
          expiresAt: claims.expiresAt,
        });
      }
      // The CLI is signed in and the file cannot be read: a race, or a `CODEX_HOME` the two disagree about.
      // Either way the block says whose words it is repeating, and which file they are about.
      return answer({
        state: "refused",
        said: "Codex says " + quote(words) + ", and the credential file it names cannot be read: " +
          claims.why,
        path: claims.path,
        codex,
      });
    }
    if (verdict.code === 0 && /api key/i.test(words)) {
      // AN API KEY IS A CREDENTIAL AND NOT A SUBSCRIPTION: this protocol calls the plan's endpoint, so a key
      // here would quietly spend a metered account while the person believes they are using their plan.
      //
      // **AND ITS WORDS ARE PARAPHRASED, NOT QUOTED** - measured the hard way (2026-11-06, in a real browser):
      // `codex login status` on an `apikey` file does NOT print `***`. It prints the key's own
      // ends — `API key configured - sk-rig-n***l-key` — and this block would have put a fragment of somebody's
      // credential on a phone screen, in a sentence whose whole job is to be shown. So this one state is worded
      // by this module: the fact (an API key, not a sign-in) is Codex's, the sentence is ours, and no part of a
      // key can travel through it.
      return answer({
        state: "refused",
        said:
          "Codex says this machine holds an API key rather than a ChatGPT sign-in — this protocol needs a " +
          "plan's sign-in, so press Sign in with Codex (an API key belongs in an openai: entry)",
        path,
        codex,
      });
    }
    if (verdict.code !== 0 && /not logged in/i.test(words)) {
      return answer({
        state: "absent",
        said: sentence("absent", "not signed in", undefined, undefined, codex),
        path,
        codex,
      });
    }
    // ANYTHING ELSE IS CODEX'S OWN ERROR, repeated rather than reinterpreted: a file it cannot parse, an answer
    // it would not give. "Codex says …" is the difference between a loom bug and a broken sign-in, and the
    // press it comes with is the one thing that fixes either.
    return answer({
      state: "refused",
      said: "Codex says " + quote(words || "(nothing at all)") +
        " — press Sign in with Codex to write a new one",
      path,
      codex,
    });
  }

  /** ONE PRESS. Single-flight, bounded, and never a shell: `codex login` as argv. */
  async function press(): Promise<Response> {
    const now = clock();
    // A run past its bound is not a run any more, and a press under a stale one would be swallowed.
    if (run && now - run.at > SIGNIN_BOUND_MS) stop();
    // **SINGLE-FLIGHT**: the second press is answered, not executed. Two logins race for one file.
    if (run) return Response.json(await state());
    const exe = which(CODEX_EXE);
    if (!exe) return Response.json(await state());
    const at = authPath();
    const mtime = "path" in at ? mtimeOf(at.path) : null;
    let child: CodexLoginChild;
    try {
      child = spawn(exe);
    } catch (e) {
      return Response.json({
        ok: false,
        reason: "`" + CODEX_EXE + " login` could not be started: " +
          (e instanceof Error ? e.message : String(e)),
        state: await state(),
      }, { status: 500 });
    }
    run = { child, at: now, mtime };
    // THE EXIT IS WHAT ENDS IT when nothing lands: a login that failed (or succeeded and wrote the file) is no
    // longer signing in, and the CLI's own answer is then the whole truth.
    child.status.then(
      () => {
        if (run && run.child === child) run = null;
      },
      () => {
        if (run && run.child === child) run = null;
      },
    );
    return Response.json(await state());
  }

  const handler = async (req: Request, url: URL): Promise<Response | null> => {
    if (url.pathname !== CODEX_SIGNIN_PATH) return null;
    if (req.method === "GET") return Response.json(await state());
    if (req.method === "POST") return await press();
    return Response.json(
      { ok: false, reason: req.method + " is not a method of " + url.pathname },
      { status: 405 },
    );
  };
  return Object.assign(handler, { state, stop });
}

/**
 * **THE BLOCK'S ONE SENTENCE**, composed here rather than in the page: the page prints it verbatim, as it
 * prints every other sentence this server writes (a notice, a refusal, a key's state). The expiry is the CLAIM
 * as it is - UTC, with the `Z` - because a time localised by a page is a time nobody can compare against
 * `codex login status` in a terminal on the same machine.
 *
 * `refused` never comes through here: a refusal is CODEX'S OWN WORDS (the CLI's verdict, or the reason its file
 * could not be read), and a fixed sentence over them would be this module guessing.
 */
function sentence(
  kind: string,
  why: string,
  plan: string | undefined,
  expiresAt: string | undefined,
  codex: boolean,
): string {
  const when = (iso: string): string => iso.slice(0, 16).replace("T", " ") + "Z";
  let said: string;
  switch (kind) {
    case "ready":
      said = "signed in" + (plan ? " — the " + plan + " plan" : "") +
        (expiresAt ? "; the token expires " + when(expiresAt) : "");
      break;
    case "expired":
      said = "Codex's sign-in has expired" + (expiresAt ? " (" + when(expiresAt) + ")" : "") +
        " — sign in again";
      break;
    case "refused":
      said = why;
      break;
    default:
      said = why;
  }
  // **AND IF NOTHING HERE COULD START A SIGN-IN, THAT IS SAID IN THE SAME BREATH.** A press that is not drawn
  // with no explanation is the page being coy; this clause is the whole of what a person needs to know
  // (install Codex CLI, come back). It is not said for `ready`, where nothing needs starting.
  if (!codex && kind !== "ready") {
    // A FULL STOP FIRST, because `said` is a sentence of its own and the first rig run read "not signed in
    // codex is not on this machine's PATH…" - one sentence wearing another's coat.
    said += ". " + CODEX_EXE +
      " is not on this machine's PATH, so the sign-in cannot be started from here — " +
      "install Codex CLI, then open this form again.";
  }
  return said;
}

/** One line of prose out of two streams: the CLI's words, collapsed, with nothing dropped. */
function oneLine(text: string): string {
  return text.split("\n").map((l) => l.trim()).filter((l) => l !== "").join(" ");
}

/** Codex's words, quoted, so the block never reads as this machine's own claim. */
function quote(words: string): string {
  return '"' + words + '"';
}

/** `codex login`, argv and no shell, with nothing on the standard streams: nothing reads a login's words. */
function defaultSpawn(exe: string): CodexLoginChild {
  return new Deno.Command(exe, {
    args: ["login"],
    stdin: "null",
    stdout: "null",
    stderr: "null",
  }).spawn();
}

/**
 * **`codex login status`, THE ORACLE.** argv and no shell; the two streams collected (the words are on stderr)
 * and the exit code kept as the verdict. Bounded: a CLI that hangs must not hang a page, so it is killed at
 * `STATUS_MS` and the block says it would not answer rather than waiting for it forever.
 *
 * IT INHERITS THIS PROCESS'S ENVIRONMENT, which is the point: `CODEX_HOME` is how the CLI is told which
 * `auth.json` to judge, and this module must ask about the SAME file the provider will read.
 */
async function codexLoginStatus(exe: string): Promise<CodexStatus> {
  let child: Deno.ChildProcess;
  try {
    child = new Deno.Command(exe, {
      args: ["login", "status"],
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
  } catch (e) {
    return { code: -1, said: "could not run: " + (e instanceof Error ? e.message : String(e)) };
  }
  let killed = false;
  const timer = setTimeout(() => {
    killed = true;
    try {
      child.kill();
    } catch {
      // It exited between the timer and the kill.
    }
  }, STATUS_MS);
  try {
    const out = await child.output();
    const dec = new TextDecoder();
    const text = (dec.decode(out.stderr) + "\n" + dec.decode(out.stdout)).trim();
    if (killed) {
      return {
        code: -1,
        said: "`" + CODEX_EXE + " login status` did not answer within " + STATUS_MS / 1000 + "s",
      };
    }
    return { code: out.code, said: text };
  } catch (e) {
    return { code: -1, said: "could not run: " + (e instanceof Error ? e.message : String(e)) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * WHERE AN EXECUTABLE IS, by the PATH this process was given - the lookup a shell would do, and no second
 * vocabulary of our own: an executable file in a PATH directory, plus the extensions Windows needs. Asked on
 * every answer rather than cached, so a person who installs Codex CLI and opens the form again gets a press
 * with no restart of anything.
 */
function onPath(name: string, env: (key: string) => string | undefined): string | null {
  const windows = Deno.build.os === "windows";
  const dirs = (env("PATH") ?? "").split(windows ? ";" : ":");
  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of windows ? ["", ".exe", ".cmd", ".bat"] : [""]) {
      const candidate = join(dir, name + ext);
      let st: Deno.FileInfo;
      try {
        st = Deno.statSync(candidate);
      } catch {
        continue;
      }
      if (!st.isFile) continue;
      // A FILE A PERSON CANNOT EXECUTE IS NOT ON THE PATH, which is the half a `stat`-only lookup gets wrong.
      if (windows || ((st.mode ?? 0) & 0o111) !== 0) return candidate;
    }
  }
  return null;
}
