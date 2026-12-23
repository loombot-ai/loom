// HAND-RUN RIG FOR `t20261018-222415-fb7e`: A REAL COMPACTION'S ARCHIVE, HANDED OVER BY THE PRODUCT'S OWN
// SINK, TO THE REAL STORE, AND READ BACK FROM R2.
//
// NOT IN THE GATE, and for two reasons that both matter: it talks to the DEPLOYED account service, and it
// needs a credential. `tools/` is where hand-run rigs live (`tools/account_e2e.ts` is the other one) and the
// test task globs `tests/*_test.ts`, so this file is never collected.
//
// THREE MODES, because the evidence is three separate readings with a `wrangler` call BETWEEN two of them:
//
//   pair    a device session out of the DEV DOOR (no human click). Writes a credential file, and NEVER
//           prints the session.
//   upload  the chain `tests/trace_sink_test.ts` ("the chain: a real compaction's archive reaches the store
//           as the range the account named") already builds, POINTED AT THE DEPLOYED SERVICE: a scratch
//           workdir, the session door's own two calls (`runDir` + `writeRunStart`), consent in that workdir,
//           this machine's credential, and a REAL `Rollout` on a scripted provider driven past `maxContext`
//           so a real compaction writes a real archive. Then the product's sink PUTs it, and it is read back
//           THROUGH THE ROUTE. It prints the key, the byte count and the SHA-256 to compare against R2.
//   delete  deletes the object WITH THE PRODUCT'S OWN VERB and takes two of the three readings of that
//           (404 by name from the endpoint, the listing without the key). The third reading is
//           `npx wrangler r2 object get ... --remote`, which is not this program's to take.
//
// WHAT IS ARRANGED HERE, AND WHAT IS THE PRODUCT — the honest split is more than half of what this rig is for:
//   PRODUCT   `loombot/account.ts`'s device client and credential writer; `loom/worker/rollout.ts`'s wiring
//             (`#traceSink`); `loom/worker/agent.ts`'s trigger; `loom/trace_upload.ts`'s decision;
//             `loom/trace_sink.ts`'s four verbs; the deployed account service; the real R2 bucket.
//   ARRANGED  the approval (a person's click — done with a dev-door account session instead); the scratch
//             workdir that plays `$HOME`; the scripted provider; this driver.
//
//     deno run -A tools/trace_e2e.ts pair   --out <cred.json> [--origin https://loombot.ai] [--name <name>]
//     deno run -A tools/trace_e2e.ts upload --cred <cred.json> --state <state.json> [--origin ...]
//     deno run -A tools/trace_e2e.ts delete --state <state.json> [--origin ...]

import { dirname, join, relative } from "@std/path";
import { consentOf, keyOf } from "../loom/trace_upload.ts";
import { consentPathOf, setConsent } from "../loom/providers/config.ts";
import { accountOf, parseSegmentPath, runFolderOf, sha256 } from "../loom/segments.ts";
import { Rollout } from "../loom/worker/rollout.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import { runDir } from "../loom/sessions.ts";
import { writeRunStart } from "../loom/prune_runs.ts";
import { AccountTraceSink, routeKeyOf, traceSinkFor } from "../loom/trace_sink.ts";
import { pollDeviceToken, requestDeviceCode, writeAccount } from "../loombot/account.ts";
import { DEFAULT_PORT } from "../loombot/ports.ts";
import { b64urlEncode } from "../loombot/b64.ts";

/** argv as a map, so a mode reads the options it names and nothing positional. */
function argsOf(
  argv: readonly string[],
): { mode: string; get: (name: string) => string | undefined } {
  const rest = [...argv];
  const mode = rest[0] ?? "";
  const at = (name: string) => {
    const i = rest.indexOf("--" + name);
    return i === -1 ? undefined : rest[i + 1];
  };
  return { mode, get: at };
}

/** `~/.loom.dev.vars`, as `KEY=value` lines. The value is a PASSWORD: it is read, never printed. */
async function devVar(name: string): Promise<string | null> {
  const fromEnv = Deno.env.get(name);
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  const path = join(Deno.env.get("HOME") ?? "", ".loom.dev.vars");
  let text: string;
  try {
    text = await Deno.readTextFile(path);
  } catch {
    return null;
  }
  for (const line of text.split("\n")) {
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    if (line.slice(0, eq).trim() !== name) continue;
    return line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
  }
  return null;
}

/** One line per fact, and the SESSION is never one of them. */
function say(line: string): void {
  console.log(line);
}

interface Cred {
  readonly origin: string;
  readonly deviceId: string;
  readonly session: string;
  readonly account?: string;
}

// ── pair ────────────────────────────────────────────────────────────────────────────────────────────────
// THE DEV DOOR, WHICH IS ARRANGED AND NOT EARNED. The product's own two halves are used unchanged
// (`requestDeviceCode` + `pollDeviceToken`, the same pair `loombot/account.ts login` runs), and so is the
// product's credential format (`AccountFile`, written by `writeAccount`). What is NOT the product is the
// APPROVAL: a person types six digits into a page, and here a dev-door account session POSTs them instead.
async function pair(origin: string, out: string, name: string): Promise<void> {
  const password = await devVar("DEV_LOGIN");
  if (password === null) throw new Error("no DEV_LOGIN in the environment or ~/.loom.dev.vars");

  const login = await fetch(origin + "/auth/dev", {
    method: "POST",
    headers: { authorization: "Bearer " + password },
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  const who = await login.json().catch(() => ({})) as {
    user?: string;
    identity?: string;
    error?: string;
  };
  say(
    "1. POST /auth/dev -> " + login.status + " " + (who.error ?? who.identity ?? "") + " " +
      (who.user ?? ""),
  );
  if (cookie === "") {
    throw new Error("the dev door issued no account session, so nothing can be approved");
  }

  const deviceKey = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  // NO LOOMBOT HERE EITHER: this rig binds a device identity to upload traces with, and the port is the one
  // a server would serve on (2026-11-10, `H(key, port)`).
  const code = await requestDeviceCode({ origin, name, deviceKey, port: DEFAULT_PORT });
  say("2. POST /apis/device/code -> device " + code.deviceId + ", six digits on the screen");

  const approve = await fetch(origin + "/apis/device/approve", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ user_code: code.userCode }),
  });
  const approved = await approve.json().catch(() => ({})) as { account?: string; error?: string };
  say(
    "3. POST /apis/device/approve -> " + approve.status + " " +
      (approved.error ?? JSON.stringify(approved)),
  );
  if (!approve.ok) throw new Error("the approval was refused: " + JSON.stringify(approved));

  const session = await pollDeviceToken({
    origin,
    deviceCode: code.deviceCode,
    deviceId: code.deviceId,
    intervalMs: code.intervalMs,
  });
  say(
    "4. POST /apis/device/token -> a sealed device session, " + session.session.length +
      " chars, never printed",
  );
  if (session.deviceId !== code.deviceId) throw new Error("the token answer names another device");

  const credential: Cred = {
    origin,
    deviceId: session.deviceId,
    session: session.session,
    ...(session.account === undefined ? {} : { account: session.account }),
  };
  await Deno.mkdir(dirname(out), { recursive: true });
  await Deno.writeTextFile(out, JSON.stringify(credential, null, 2) + "\n", { mode: 0o600 });
  say("5. credential written to " + out + " (0600)");
  say(
    "   CLEANUP OWED: the `devices` row for " + session.deviceId +
      " (and any device_codes row for it) did not exist before this run.",
  );
  say(JSON.stringify({
    mode: "pair",
    origin,
    deviceId: session.deviceId,
    account: session.account ?? null,
    devLoginStatus: login.status,
    approveStatus: approve.status,
    credentialPath: out,
  }));
}

// ── upload ──────────────────────────────────────────────────────────────────────────────────────────────
async function upload(origin: string, credPath: string, statePath: string): Promise<void> {
  const credential = JSON.parse(await Deno.readTextFile(credPath)) as Cred;

  // A SCRATCH WORKDIR, WHICH IS THE ONE THING THAT MAKES CONSENT SAFE: `consentPathOf(workdir)` is this
  // directory's own `.loom/consent.json`, so `~/.loom/consent.json` — the real person's record — is never
  // read and never written. This is the mechanism `tests/trace_sink_test.ts` uses, and it is the tests' own
  // (`setConsent(consentPathOf(workdir), true, ...)`), not one invented here.
  const workdir = await Deno.makeTempDir({ prefix: "loom-r2-e2e-" });

  // THE SESSION DOOR'S OWN TWO CALLS (`loom/session.ts`): the run folder is `runDir(session, workdir)` and
  // `writeRunStart(run)` writes the `run.json` that `runFolderOf` reads. A hand-made folder would be this
  // rig's idea of the layout rather than the layout.
  const session = join(workdir, ".loom", "sessions", "20261019T040000-ab12", "conversation.jsonl");
  await Deno.mkdir(dirname(session), { recursive: true });
  await Deno.writeTextFile(session, "");
  const run = runDir(session, workdir);
  writeRunStart(run);
  say("1. scratch workdir " + workdir + "\n   run folder   " + run);

  setConsent(consentPathOf(workdir), true, new Date());
  say("2. consent ON in the scratch workdir: " + consentPathOf(workdir));

  // THE CREDENTIAL, IN THE FILE AND THE FORMAT THE PRODUCT READS AND WRITES — `writeAccount` refuses an
  // origin that is not the scope's own, so this is the same gate a sign-in goes through.
  await writeAccount(credential, { scope: workdir, origin });
  say("3. credential written by `writeAccount` for scope " + workdir);

  // A REAL RUN THAT REALLY COMPACTS, driven exactly as the chain test drives it: `usage` past the window on
  // every step, and a head padded enough that the summary is smaller than what it replaces.
  const big = { input: 200_000, output: 10 };
  const script = [];
  for (let i = 0; i < 6; i++) {
    script.push({ tool: "repl_run", args: { code: `return "step ${i}"` }, usage: big });
  }
  script.push({ final: "done", usage: big });
  const rollout = new Rollout({
    workdir,
    // THE ONE OPTION THAT MAKES THIS A CHAIN: the run root. It is what the session door passes and what
    // nothing else does, and the root agent's folder — so the archive's — hangs off it.
    logDir: run,
    provider: new ScriptedProvider(script),
    maxContext: 100_000,
  });
  let archive = "";
  let compactions = 0;
  try {
    // One message and no more input: the root ends at the park after it (what `Session.end()` sets).
    const root = rollout.start();
    root.send(`do six things ${"x".repeat(4000)}`, "user", "user");
    root.endOnIdle = true;
    await root.done;
    compactions = root.compactions;
    const summary = (root.transcript[1] as { content: { text: string }[] }).content
      .map((b) => b.text).join("");
    archive = summary.match(/(\S+history-\d+\.jsonl)/)![1];
  } finally {
    await rollout.close();
  }
  say("4. the run compacted " + compactions + " time(s); the archive is " + archive);
  if (compactions < 1) throw new Error("the run never reached the trigger");

  const folder = await runFolderOf(archive);
  const rel = relative(run, archive);
  const parsed = parseSegmentPath(rel);
  say(
    "5. runFolderOf(archive) === run: " + (folder === run) +
      "; rel " + rel + " is a " + (parsed?.kind ?? "NOTHING") + " of " + (parsed?.agent ?? "-"),
  );

  // THE ACCOUNT, READ FROM THIS RUN'S OWN FOLDER — the same two inputs the trigger used.
  const segments = (await accountOf(run, consentOf(workdir))).runs[0].segments;
  const ledger = segments.find((l) => l.rel === rel);
  if (!ledger) throw new Error(rel + " is not a segment of " + run);
  const key = keyOf(workdir, run, rel);
  const routeKey = routeKeyOf(key, credential.account ?? credential.deviceId);

  // (6) THE TRIGGER SAID SO, in the one line a person reads.
  const handoff = await Deno.readTextFile(join(run, "root", "log", "handoff.log"));
  const storedLine = handoff.split("\n").find((l) => l.includes("trace upload: stored ")) ?? "";
  say("6. handoff.log says: " + JSON.stringify(storedLine));

  // (7) AND THE STORE HOLDS IT, read back THROUGH THE ROUTE with the product's own verb.
  const sink = traceSinkFor(workdir) as AccountTraceSink;
  if (!(sink instanceof AccountTraceSink)) {
    throw new Error("no sink was constructed for this workdir");
  }
  const back = await sink.get(key);
  const listed = await sink.list("");
  const expectedStored = segments
    .filter((l) => l.kind === "archive" && l.decision.store)
    .map((l) => routeKeyOf(keyOf(workdir, run, l.rel), credential.account ?? credential.deviceId)!)
    .sort();
  say("7. read back through the route: " + back.length + " bytes, sha256 " + await sha256(back));
  say("   listing under the owner: " + JSON.stringify(listed));

  const state = {
    mode: "upload",
    origin,
    workdir,
    run,
    archive,
    rel,
    key,
    routeKey,
    owner: credential.account ?? credential.deviceId,
    bytes: ledger.bytes,
    sha256: ledger.sha256,
    fileBytes: (await Deno.stat(archive)).size,
    ledgerStart: ledger.start,
    ledgerEnd: ledger.end,
    readbackBytes: back.length,
    readbackSha256: await sha256(back),
    storedLine,
    compactions,
    listed,
    expectedStored,
    credentialPath: credPath,
  };
  await Deno.writeTextFile(statePath, JSON.stringify(state, null, 2) + "\n");
  say("8. state written to " + statePath);
  say(JSON.stringify(state));
}

// ── delete ──────────────────────────────────────────────────────────────────────────────────────────────
async function remove(statePath: string): Promise<void> {
  const state = JSON.parse(await Deno.readTextFile(statePath)) as {
    workdir: string;
    key: string;
    owner: string;
  };
  const sink = traceSinkFor(state.workdir) as AccountTraceSink;
  if (!(sink instanceof AccountTraceSink)) throw new Error("no sink for " + state.workdir);

  // THE PRODUCT'S OWN VERB, and it is `src/traces.ts` that verifies from storage: R2's delete resolves
  // whether or not the key was there, so the route deletes and then heads the key again, answering 200 only
  // if the store says it is gone.
  await sink.delete(state.key);
  say("1. the product's sink.delete(" + state.key + ") -> the route answered 200 {deleted:true}");

  // READING ONE: by name, from the endpoint. An absent object is a `NotFound`, and must not be readable as
  // one that exists and holds nothing.
  let byName = "";
  try {
    await sink.get(state.key);
    byName = "STILL THERE - a get answered with bytes";
  } catch (e) {
    byName = (e instanceof Deno.errors.NotFound ? "NotFound: " : "other error: ") +
      (e instanceof Error ? e.message : String(e));
  }
  say("2. GET by name through the endpoint -> " + byName);

  // READING TWO: the listing, in the space `put` was handed.
  const listed = await sink.list("");
  say("3. GET /apis/traces?prefix=" + state.owner + "/ -> " + JSON.stringify(listed));

  say(JSON.stringify({
    mode: "delete",
    key: state.key,
    byName,
    listed,
    gone: listed.length === 0 && byName.startsWith("NotFound"),
  }));
}

const { mode, get } = argsOf(Deno.args);
const origin = (get("origin") ?? "https://loombot.ai").replace(/\/+$/, "");
if (mode === "pair") {
  await pair(origin, get("out") ?? "", get("name") ?? ("trace-e2e " + new Date().toISOString()));
} else if (mode === "upload") {
  await upload(origin, get("cred") ?? "", get("state") ?? "");
} else if (mode === "delete") {
  await remove(get("state") ?? "");
} else {
  say("usage: trace_e2e.ts pair|upload|delete --out/--cred/--state <path> [--origin <url>]");
  Deno.exit(2);
}
Deno.exit(0);
