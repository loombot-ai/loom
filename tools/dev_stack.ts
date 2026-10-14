// A LOCAL DEV STACK FOR THE WHOLE PRODUCT SURFACE, ON ONE ORIGIN.
//
//     deno task devstack                 # the portal + the relay, the account against the cloud's DEV D1
//     deno task devstack --local         # the same three processes, no cloud at all
//     deno task devstack --port auto     # let every port be picked free (that is what the test does)
//
// WHY ONE ORIGIN IS THE POINT (and why three ports are not a smaller version of this). Production is host+path
// routing onto ONE origin: `/d/*` to the relay, the account's paths to the account, everything else to the home
// page. Three ports make three origins, and three origins make three different sets of facts -- `fetch` needs
// CORS, a cookie set on one origin is not sent to another, a service worker registered under
// `http://127.0.0.1:8791/d/` has the wrong scope for a page loaded from `http://127.0.0.1:8792/d/<id>/`, and
// `localStorage` under one port is empty under another. Every "this step cannot be tested locally" on
// 2026-10-14 was really "this was tested on a different origin". This file is the few dozen lines of reverse
// proxy that remove the difference: ONE port, the ORIGINAL Host preserved, cookies forwarded.
//
// WHAT IT STARTS
//
//   front router   Deno.serve on 127.0.0.1:<port>   (--port, default 8080; `auto` picks a free one)
//     /d, /d/*                                    -> the relay worker   (`wrangler dev`, LOCAL emulator)
//     /account* /device /devices* /auth/* /signin
//     /client/* /lease                            -> the account worker (`wrangler dev --remote` by default)
//     everything else                             -> the home page: static files out of `landing/dist`
//
// The account's own `GET /` (a redirect to /account) is deliberately NOT reachable here: on this origin `/` is
// the home page, exactly as in production. That route only answers on the account's workers.dev hostname.
//
// WHAT IT DOES NOT DO, said here rather than discovered later:
//
//   - it never runs `wrangler deploy`, and it refuses to name any database that does not end in `-dev` (and any
//     id that is the id in the account's own `wrangler.toml`, which is the DEPLOYED one);
//   - `wrangler dev --remote` is not the edge either: the account's worker runs on Cloudflare's network against
//     a REAL D1, while the relay runs under workerd on this machine with an emulated Durable Object. Nothing
//     here proves TLS, DNS, a route or hibernation (`relay/worker/edge_check.ts` lists that half);
//   - WebSocket upgrades are NOT proxied. `Deno.serve` takes an upgrade for itself, so the relay's device socket
//     (`/d/<id>/device`) does not cross the front router; pages, assets and every JSON route do;
//   - `DEV_LOGIN` is passed per run (`--var DEV_LOGIN:1`) and never written into a configuration file, which is
//     what `worker/contract.ts` in the account repository asserts (this file re-checks it before it starts).
//
// WHERE ITS FILES GO: everything it generates lives OUTSIDE any repository, under `~/.loom/devstack/` -- the
// account's dev configuration (which is why that repository is never touched), the dev signing key, the session
// secret, and one log per process. The account's dev config names absolute paths, so a file that lives in the
// home directory describes a checkout in the workspace without either one being written to.

import { dirname, fromFileUrl, join, resolve } from "@std/path";
import { parse as parseToml } from "@std/toml";

const HERE = dirname(fromFileUrl(import.meta.url));
/** The loom repository this file belongs to. */
const REPO = dirname(HERE);
const HOME = Deno.env.get("HOME") ?? "";
/** The separator, without importing one from a module whose name for it keeps changing. */
const SEP = Deno.build.os === "windows" ? "\\" : "/";

/** Where this stack keeps what is not a process and not a repository: config, key, secret, logs. */
const STATE = Deno.env.get("LOOM_DEVSTACK_HOME") ?? join(HOME, ".loom", "devstack");

/** Which of the three upstreams answers a path. */
export type Segment = "landing" | "relay" | "account";

/**
 * WHERE A PATH GOES, IN ONE PLACE. The account's list is not invented here: it is the set of paths the account
 * worker registers (`src/routes.ts`, `src/page.ts`, `src/flow.ts`, `src/clients.ts`, `src/github.ts`) and the
 * set the routes on `loombot.ai` send to it. `/d` is the relay's, prefix and all.
 */
export function segmentFor(pathname: string): Segment {
  const path = pathname.toLowerCase();
  if (path === "/d" || path.startsWith("/d/")) return "relay";
  if (path.startsWith("/account")) return "account";
  if (path === "/device" || path.startsWith("/device/")) return "account";
  if (path.startsWith("/devices")) return "account";
  if (path.startsWith("/auth/")) return "account";
  if (path === "/signin") return "account";
  if (path.startsWith("/client/")) return "account";
  if (path === "/lease") return "account";
  return "landing";
}

export interface Options {
  /** 0 means "pick a free one". */
  readonly originPort: number;
  /** 0 means "pick a free one". */
  readonly accountPort: number;
  readonly relayPort: number;
  readonly accountDir: string;
  readonly landingDir: string;
  readonly relayDir: string;
  readonly accountMode: "remote" | "local";
  readonly relayEnabled: boolean;
  readonly devLogin: boolean;
  readonly applySchema: boolean;
  readonly fresh: boolean;
  readonly once: boolean;
  readonly readyTimeoutMs: number;
  readonly json: boolean;
  readonly verbose: boolean;
  readonly devD1Name: string;
  readonly devD1Id: string | undefined;
}

function flagValue(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf("--" + name);
  return at >= 0 ? argv[at + 1] : undefined;
}

function hasFlag(argv: readonly string[], name: string): boolean {
  return argv.includes("--" + name);
}

/** A port, or the word `auto` (which is a free one), or a dead stop with the flag's own name in the sentence. */
function portFlag(argv: readonly string[], name: string, fallback: number): number {
  const raw = flagValue(argv, name);
  if (raw === undefined) return fallback;
  if (raw === "auto") return 0;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("--" + name + " must be a port number or `auto`, not " + JSON.stringify(raw));
  }
  return port;
}

/**
 * THE ACCOUNT CHECKOUT, FOUND RATHER THAN ASSUMED. The account is a different repository from this one, and the
 * two possible layouts both exist on this machine: beside loom (`../loom-hq/apps/loom-account`) and in the
 * workspace of its own (`~/Workspace/loom-hq/apps/loom-account`). A checkout is only a checkout if it has the
 * two files the dev config is built from, and the sentence for not finding one names every place that was tried.
 */
export function accountCandidates(): readonly string[] {
  const fromEnv = Deno.env.get("LOOM_ACCOUNT_DIR");
  return [
    ...(fromEnv === undefined || fromEnv === "" ? [] : [resolve(fromEnv)]),
    join(REPO, "apps", "loom-account"),
    resolve(REPO, "..", "loom-hq", "apps", "loom-account"),
    resolve(REPO, "..", "loombot-ai", "loom-hq", "apps", "loom-account"),
    resolve(REPO, "..", "account"),
    join(HOME, "Workspace", "loombot-ai", "loom-hq", "apps", "loom-account"),
    join(HOME, "Workspace", "loom-hq", "apps", "loom-account"),
    join(HOME, "Workspace", "account"),
  ];
}

async function findAccountDir(explicit: string | undefined): Promise<string> {
  const candidates = explicit === undefined ? accountCandidates() : [explicit];
  for (const dir of candidates) {
    if (
      await isFileAt(join(dir, "wrangler.toml")) && await isFileAt(join(dir, "src", "index.ts"))
    ) return dir;
  }
  throw new Error(
    "no account checkout found. Looked in:\n  " + candidates.join("\n  ") +
      "\nPass --account <dir>, or set LOOM_ACCOUNT_DIR. (A checkout needs wrangler.toml and src/index.ts.)",
  );
}

export function parseOptions(argv: readonly string[]): Options {
  const port = portFlag(argv, "port", 8080);
  const accountPort = portFlag(argv, "account-port", 0);
  const relayPort = portFlag(argv, "relay-port", 0);
  const local = hasFlag(argv, "local");
  const remote = hasFlag(argv, "remote");
  if (local && remote) throw new Error("--local and --remote are two different stacks; pick one");
  return {
    originPort: port,
    accountPort,
    relayPort,
    accountDir: flagValue(argv, "account") ?? "",
    landingDir: resolve(flagValue(argv, "landing") ?? join(REPO, "landing", "dist")),
    relayDir: resolve(flagValue(argv, "relay-dir") ?? join(REPO, "relay", "worker")),
    accountMode: local ? "local" : "remote",
    relayEnabled: !hasFlag(argv, "no-relay"),
    devLogin: !hasFlag(argv, "no-dev-login"),
    applySchema: hasFlag(argv, "schema"),
    fresh: hasFlag(argv, "fresh"),
    once: hasFlag(argv, "once"),
    readyTimeoutMs: Number(flagValue(argv, "ready-timeout") ?? "120") * 1000,
    json: hasFlag(argv, "json"),
    verbose: hasFlag(argv, "verbose"),
    devD1Name: flagValue(argv, "dev-d1") ?? Deno.env.get("LOOM_DEV_D1") ?? "loom-account-dev",
    devD1Id: flagValue(argv, "dev-d1-id") ?? Deno.env.get("LOOM_DEV_D1_ID"),
  };
}

// -----------------------------------------------------------------------------------------------------
// WRANGLER, AND THE CHILD PROCESSES
// -----------------------------------------------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

async function isFileAt(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(path)).isFile;
  } catch {
    return false;
  }
}

/** wrangler, found the same way the account's own rig finds it: the var, then PATH, then where npm put it. */
async function findWrangler(): Promise<string> {
  const candidates = [
    Deno.env.get("WRANGLER") ?? "",
    "wrangler",
    join(HOME, ".npm-global", "bin", "wrangler"),
  ];
  for (const candidate of candidates) {
    if (candidate === "") continue;
    if (candidate.includes("/")) {
      if (await isFileAt(candidate)) return candidate;
      continue;
    }
    for (const dir of (Deno.env.get("PATH") ?? "").split(":")) {
      if (dir === "") continue;
      if (await isFileAt(dir + "/" + candidate)) return dir + "/" + candidate;
    }
  }
  throw new Error(
    "no wrangler found: put it on PATH, or set WRANGLER=<path to the wrangler binary>",
  );
}

/**
 * WHAT A CHILD GETS THAT IS NOT THE AMBIENT ENVIRONMENT. `NO_COLOR` because wrangler's decorated output is read
 * by a person AND by this file; metrics off because a dev stack should not phone a report home; `CI` because it
 * is what makes wrangler refuse an interactive session outright rather than printing escape codes into a log.
 */
function childEnv(): Record<string, string> {
  return {
    ...Deno.env.toObject(),
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    CI: "1",
    WRANGLER_SEND_METRICS: "false",
  };
}

interface Ran {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

/** One wrangler command, waited for, with its output in hand: used for the setup steps, never for a server. */
async function run(cmd: string, args: readonly string[], cwd: string): Promise<Ran> {
  const answer = await new Deno.Command(cmd, {
    args: [...args],
    cwd,
    env: childEnv(),
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decoder = new TextDecoder();
  return {
    code: answer.code,
    out: decoder.decode(answer.stdout),
    err: decoder.decode(answer.stderr),
  };
}

interface Child {
  readonly what: string;
  readonly pid: number;
  readonly port: number;
  readonly log: string;
  /** `null` while it is up, the status once it is not: the readiness loop reads it to fail fast. */
  exited: Deno.CommandStatus | null;
}

/**
 * START A SERVER AND PUT EVERY WORD IT SAYS IN A FILE. Its stdout is PIPED and pumped by hand rather than handed
 * to the OS as a file, because a child whose pipe nobody reads stops writing when the buffer fills, and a stopped
 * wrangler looks exactly like a slow one. What it prints is the evidence that it started (`Ready on ...`, the
 * binding table), so the banner below prints the tail of each log rather than asserting that it is up.
 */
async function spawnLogged(
  what: string,
  cmd: string,
  args: readonly string[],
  cwd: string,
  port: number,
  verbose: boolean,
): Promise<Child> {
  await Deno.mkdir(join(STATE, "logs"), { recursive: true });
  const log = join(STATE, "logs", what + ".log");
  await Deno.writeTextFile(log, "");
  const child = new Deno.Command(cmd, {
    args: [...args],
    cwd,
    env: childEnv(),
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const started: Child = { what, pid: child.pid, port, log, exited: null };
  pump(child.stdout, log, verbose);
  pump(child.stderr, log, verbose);
  child.status.then((status) => {
    started.exited = status;
  });
  return started;
}

/** Copy a child's stream to its log, and to this terminal with `--verbose`. */
function pump(stream: ReadableStream<Uint8Array>, log: string, verbose: boolean): void {
  (async () => {
    const file = await Deno.open(log, { append: true, create: true });
    try {
      for await (const chunk of stream) {
        await file.write(chunk);
        if (verbose) await Deno.stderr.write(chunk);
      }
    } finally {
      file.close();
    }
  })().catch(() => {
    // A child that died mid-line is the readiness loop's business, not this one's.
  });
}

async function tailLog(path: string, lines: number): Promise<string> {
  const text = await Deno.readTextFile(path).catch(() => "");
  const all = text.split("\n").filter((line) => line.trim() !== "");
  return all.slice(Math.max(0, all.length - lines)).map((line) => "    | " + line).join("\n");
}

/**
 * READINESS IS AN ANSWER, NOT A DELAY. Every request is made until ANY HTTP status comes back -- a 404 is an
 * answer, and a worker that refuses a path it does not know is already listening. A child that has EXITED ends
 * the wait immediately with its own log, because a stack that waits 120 seconds for a process that died in one
 * is the most expensive way to learn nothing.
 */
async function waitForAnswer(child: Child, path: string, deadlineMs: number): Promise<string> {
  const url = "http://127.0.0.1:" + child.port + path;
  const until = Date.now() + deadlineMs;
  let last = "no attempt yet";
  while (Date.now() < until) {
    if (child.exited !== null) {
      throw new Error(
        child.what + " exited (code " + child.exited.code + ") before it answered " + url + "\n" +
          await tailLog(child.log, 15),
      );
    }
    try {
      const answer = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: "manual" });
      await answer.body?.cancel();
      return url + " answered " + answer.status;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await sleep(250);
  }
  throw new Error(
    child.what + " did not answer " + url + " within " + Math.round(deadlineMs / 1000) +
      "s (last error: " + last + ")\n" + await tailLog(child.log, 15),
  );
}

/** The live process table as pid -> parent pid, read from `ps` because that is what exists. */
async function processTable(): Promise<Map<number, number>> {
  const answer = await new Deno.Command("ps", {
    args: ["-ax", "-o", "pid=,ppid="],
    stdin: "null",
    stdout: "piped",
    stderr: "null",
  }).output();
  const table = new Map<number, number>();
  for (const line of new TextDecoder().decode(answer.stdout).split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    if (Number.isInteger(pid) && Number.isInteger(ppid)) table.set(pid, ppid);
  }
  return table;
}

/** Everything below a pid, breadth first. The roots themselves are not in the answer. */
function descendantsOf(root: number, table: ReadonlyMap<number, number>): readonly number[] {
  const children = new Map<number, number[]>();
  for (const [pid, ppid] of table) {
    const siblings = children.get(ppid);
    if (siblings === undefined) children.set(ppid, [pid]);
    else siblings.push(pid);
  }
  const found: number[] = [];
  const queue = [root];
  while (queue.length > 0) {
    const pid = queue.shift() as number;
    for (const kid of children.get(pid) ?? []) {
      found.push(kid);
      queue.push(kid);
    }
  }
  return found;
}

/**
 * KILL WHAT THIS STACK STARTED, BY PID, PARENT FIRST -- never by a `pkill -f` pattern, which is how somebody
 * else's rig dies on a machine that has more than one on it. `wrangler dev` starts a `workerd`, and workerd is
 * the one that ignores SIGTERM, so the parent is SIGTERMed FIRST (which is what makes wrangler take its own
 * child down) and whatever is still in the family two seconds later is SIGKILLed. Returns the pids that had to
 * be SIGKILLed and any that outlived even that, so the caller can say so instead of hoping.
 */
async function killTree(
  roots: readonly number[],
  say: (line: string) => void,
): Promise<{ readonly killed: readonly number[]; readonly survivors: readonly number[] }> {
  const before = await processTable();
  const family = new Set<number>();
  for (const root of roots) {
    if (!before.has(root)) continue;
    family.add(root);
    for (const kid of descendantsOf(root, before)) family.add(kid);
  }
  if (family.size === 0) return { killed: [], survivors: [] };
  for (const pid of family) {
    try {
      Deno.kill(pid, "SIGTERM");
    } catch {
      // Already gone between the table being read and this line.
    }
  }
  await sleep(2000);
  const after = await processTable();
  const stubborn = [...family].filter((pid) => after.has(pid));
  for (const pid of stubborn) {
    try {
      Deno.kill(pid, "SIGKILL");
    } catch {
      // Same again: gone is the outcome either way.
    }
  }
  if (stubborn.length > 0) await sleep(500);
  const last = await processTable();
  const survivors = [...family].filter((pid) => last.has(pid));
  if (survivors.length > 0) {
    say(
      "these pids outlived SIGKILL (they are not ours to stop any other way): " +
        survivors.join(" "),
    );
  }
  return { killed: stubborn, survivors };
}

/** A free port, by binding one and letting it go. Not a guess and not a range. */
function freePort(): number {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (listener.addr as Deno.NetAddr).port;
  listener.close();
  return port;
}

// -----------------------------------------------------------------------------------------------------
// THE ACCOUNT'S DEV CONFIGURATION, ITS KEY, ITS SECRET, AND ITS DATABASE
// -----------------------------------------------------------------------------------------------------

interface ProdConfig {
  readonly main: string;
  readonly compatibilityDate: string;
  readonly rules: readonly Readonly<Record<string, unknown>>[];
  /** The ids the DEPLOYED config names. A dev run refuses to be any of them. */
  readonly databaseIds: readonly string[];
}

async function readProdConfig(accountDir: string): Promise<ProdConfig> {
  const toml = parseToml(await Deno.readTextFile(join(accountDir, "wrangler.toml"))) as Record<
    string,
    unknown
  >;
  const rules = (toml.rules ?? []) as readonly Readonly<Record<string, unknown>>[];
  const bindings = (toml.d1_databases ?? []) as readonly Readonly<Record<string, unknown>>[];
  return {
    main: String(toml.main ?? "src/index.ts"),
    compatibilityDate: String(toml.compatibility_date ?? ""),
    rules,
    databaseIds: bindings.map((binding) => String(binding.database_id ?? "")).filter((id) =>
      id !== ""
    ),
  };
}

/**
 * THE DEV DATABASE, FOUND BY NAME AND CHECKED BEFORE IT IS USED. Two rules, and both of them exist so that a
 * typo cannot become a production incident:
 *
 *   - the name must end in `-dev`. `wrangler dev --remote` runs the worker on Cloudflare's network with the
 *     bindings in the config, so the config's database IS the database that answers -- there is no emulator in
 *     between to catch a mistake;
 *   - the id must not be one the account's own `wrangler.toml` names, because that one is the DEPLOYED one.
 *
 * When the name is not in the account's D1 list, this stops and prints the two commands that make it, rather
 * than creating a cloud resource on its own: `wrangler d1 create` is the one step here that changes the world
 * outside this machine, and it is a person's to run.
 */
async function resolveDevD1(
  wrangler: string,
  opts: Options,
  accountDir: string,
  prod: ProdConfig,
  say: (line: string) => void,
): Promise<{ readonly name: string; readonly id: string }> {
  if (!opts.devD1Name.endsWith("-dev")) {
    throw new Error(
      "refusing --dev-d1 " + JSON.stringify(opts.devD1Name) +
        ": a dev stack only ever names a database whose name ends in `-dev`",
    );
  }
  let id = opts.devD1Id;
  if (id === undefined) {
    const listed = await run(wrangler, ["d1", "list", "--json"], accountDir);
    if (listed.code !== 0) {
      throw new Error("could not list the account's D1 databases:\n" + listed.err.trim());
    }
    const rows = JSON.parse(listed.out) as readonly {
      readonly name?: string;
      readonly uuid?: string;
    }[];
    const found = rows.find((row) => row.name === opts.devD1Name);
    if (found === undefined || typeof found.uuid !== "string") {
      throw new Error(
        "no D1 database named " + opts.devD1Name +
          " in this Cloudflare account. Make one, then apply the\n" +
          "account's schema to it -- these two commands are the whole step, and neither touches the deployed\n" +
          "database:\n\n" +
          "    wrangler d1 create " + opts.devD1Name + "\n" +
          "    wrangler d1 execute " + opts.devD1Name + " --remote --file=" +
          join(accountDir, "schema.sql") +
          "\n\n" + "then run this again (or pass --dev-d1-id <uuid>).",
      );
    }
    id = found.uuid;
    say("the DEV database is " + opts.devD1Name + " (" + id + ")");
  }
  if (prod.databaseIds.includes(id)) {
    throw new Error(
      "refusing database id " + id + ": it is the id in " + join(accountDir, "wrangler.toml") +
        ", which is the DEPLOYED database",
    );
  }
  return { name: opts.devD1Name, id };
}

/**
 * THE ACCOUNT'S DEV CONFIG, WRITTEN OUTSIDE THE ACCOUNT'S REPOSITORY. `main` and the rule globs are the only
 * two things that would have to be relative to it, and both are ABSOLUTE here, which is what lets a file in
 * `~/.loom/devstack` describe a checkout in the workspace without either one being written to.
 *
 * The rules are the account's OWN, copied unchanged -- the account's own stylesheet glob is not a path
 * relative to this directory, it is a SHAPE the module's path is matched against, which is why the sheet the
 * account shares with the home page (`../shared/page.css`, outside the account's own directory) needs no
 * second rule here. (Measured, not assumed: this file's first run inlined the shared sheet.)
 *
 * WHAT IS NOT IN IT, deliberately: `DEV_LOGIN` (passed per run -- see `assertDevLoginStaysPerRun`), and any
 * secret (the key and the session secret are `--var`s). No `routes`, no `workers_dev`: this config is never
 * deployed, and it names no hostname.
 */
async function writeAccountConfig(
  accountDir: string,
  prod: ProdConfig,
  devD1: { readonly name: string; readonly id: string },
  origin: string,
): Promise<string> {
  const dir = join(STATE, "account");
  await Deno.mkdir(dir, { recursive: true });
  const path = join(dir, "wrangler.toml");
  const quoted = (value: string): string => JSON.stringify(value);
  const rules = prod.rules.map((rule) => {
    const globs = (rule.globs as readonly string[] | undefined) ?? [];
    const fallthrough = rule.fallthrough === true ? "\nfallthrough = true" : "";
    return "\n[[rules]]\ntype = " + quoted(String(rule.type ?? "")) + "\nglobs = [" +
      globs.map(quoted).join(", ") + "]" + fallthrough + "\n";
  }).join("");
  const text =
    "# GENERATED by tools/dev_stack.ts -- rewritten on every run, so edit the stack, not this.\n" +
    "#\n" +
    "# IT LIVES OUTSIDE THE ACCOUNT'S REPOSITORY on purpose: the account is a different repository, and a dev\n" +
    "# stack that had to write into it would be a dev stack that dirtied somebody else's working tree.\n" +
    "\n" +
    "name = " + quoted("loom-account-dev") + "\n" +
    "main = " + quoted(join(accountDir, prod.main)) + "\n" +
    "compatibility_date = " + quoted(prod.compatibilityDate) + "\n" +
    "preview_urls = false\n" +
    rules +
    "\n[vars]\n" +
    "ACCOUNT_ORIGIN = " + quoted(origin) + "\n" +
    "RELAY_ORIGIN = " + quoted(origin) + "\n" +
    "\n[[d1_databases]]\n" +
    'binding = "DB"\n' +
    "database_name = " + quoted(devD1.name) + "\n" +
    "database_id = " + quoted(devD1.id) + "\n";
  await Deno.writeTextFile(path, text);
  return path;
}

/**
 * THE ONE THING `worker/contract.ts` IN THE ACCOUNT REPOSITORY IS ABOUT, re-checked from here: `DEV_LOGIN`
 * MINTS ACCOUNTS, so it is passed per run and must never be in a configuration file that a deploy would read.
 * This reads the account's own `wrangler.toml` and this stack's generated config and refuses to start if either
 * one names it -- a rule checked at the moment it would be broken rather than only in the other repository's
 * test run.
 */
export function devLoginInConfigFiles(
  texts: readonly { readonly what: string; readonly text: string }[],
): readonly string[] {
  return texts.filter((file) => /^\s*DEV_LOGIN\s*=/m.test(file.text)).map((file) => file.what);
}

async function assertDevLoginStaysPerRun(accountDir: string, configPath: string): Promise<void> {
  const named = devLoginInConfigFiles([
    {
      what: join(accountDir, "wrangler.toml"),
      text: await Deno.readTextFile(join(accountDir, "wrangler.toml")),
    },
    { what: configPath, text: await Deno.readTextFile(configPath) },
  ]);
  if (named.length > 0) {
    throw new Error(
      "DEV_LOGIN is set in " + named.join(" and ") +
        " -- it must be passed per run (`--var DEV_LOGIN:1`), because a var in a config file is a var in a deployment",
    );
  }
}

/** The dev signing key: a file of its own, made by the ACCOUNT's own tool so the shape cannot drift. */
async function ensureLeaseKey(accountDir: string, say: (line: string) => void): Promise<string> {
  const path = join(STATE, "account", "lease.jwk");
  if (await isFileAt(path)) return path;
  say(
    "making a dev signing key at " + path + " (never the deployed one, which is a Worker secret)",
  );
  const made = await run(
    Deno.execPath(),
    ["run", "-A", "tools/dev_key.ts", "--out", path],
    accountDir,
  );
  if (made.code !== 0 || !(await isFileAt(path))) {
    throw new Error(
      "could not make a dev signing key with the account's tools/dev_key.ts:\n" + made.err.trim(),
    );
  }
  return path;
}

/** The session secret, PERSISTED: a browser that signed in should still be signed in after a restart. */
async function ensureSessionSecret(): Promise<string> {
  const path = join(STATE, "account", "session-secret");
  if (await isFileAt(path)) return (await Deno.readTextFile(path)).trim();
  await Deno.mkdir(join(STATE, "account"), { recursive: true });
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const secret = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  await Deno.writeTextFile(path, secret + "\n", { mode: 0o600 });
  return secret;
}

/** The schema, from the account's own `schema.sql` (the same file `deno task schema` applies). */
async function applySchema(
  wrangler: string,
  opts: Options,
  accountDir: string,
  configPath: string,
  devD1: { readonly name: string; readonly id: string },
  say: (line: string) => void,
): Promise<void> {
  if (!devD1.name.endsWith("-dev")) throw new Error("refusing to apply a schema to " + devD1.name);
  const file = join(accountDir, "schema.sql");
  const args = ["d1", "execute", devD1.name, "--file", file, "-c", configPath, "--json"];
  if (opts.accountMode === "local") {
    args.push("--local", "--persist-to", join(accountDir, ".wrangler", "state"));
  } else {
    args.push("--remote");
  }
  say("applying " + file + " to " + devD1.name + " (" + opts.accountMode + ")");
  const answer = await run(wrangler, args, accountDir);
  if (answer.code !== 0) {
    throw new Error(
      "could not apply the schema to " + devD1.name + ":\n" + (answer.err || answer.out).trim(),
    );
  }
}

// -----------------------------------------------------------------------------------------------------
// THE FRONT ROUTER: ONE ORIGIN, THE ORIGINAL HOST, THE COOKIES
// -----------------------------------------------------------------------------------------------------

const HOP_BY_HOP = [
  "connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
];

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".xml": "application/xml",
};

async function statOrNull(path: string): Promise<Deno.FileInfo | null> {
  try {
    return await Deno.stat(path);
  } catch {
    return null;
  }
}

function typeOf(path: string): string {
  const at = path.lastIndexOf(".");
  return (at < 0 ? "" : TYPES[path.slice(at).toLowerCase()] ?? "") || "application/octet-stream";
}

/**
 * THE HOME PAGE, SERVED FROM `landing/dist` -- the frozen snapshot, which is what production serves, rather
 * than the app directory it was frozen from (`landing/README.md`: editing the app does not update `dist`, and
 * `deno run -A landing/build.ts` is what does). `no-cache` on every file because the point of a dev stack is
 * that the next request reads what is on disk now.
 */
async function serveStatic(landingDir: string, url: URL): Promise<Response> {
  const decoded = decodeURIComponent(url.pathname);
  const wanted = resolve(join(landingDir, decoded));
  if (wanted !== landingDir && !wanted.startsWith(landingDir + SEP)) {
    return new Response("403: that path is not under the home page's directory\n", {
      status: 403,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  let path = wanted;
  let info = await statOrNull(path);
  if (info?.isDirectory === true) {
    path = join(path, "index.html");
    info = await statOrNull(path);
  }
  if (info === null || !info.isFile) {
    return new Response(
      "404: nothing at " + decoded + " under " + landingDir + "\n" +
        "(run `deno run -A landing/build.ts` if the home page has never been built here)\n",
      { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } },
    );
  }
  return new Response(await Deno.readFile(path), {
    headers: { "content-type": typeOf(path), "cache-control": "no-cache" },
  });
}

/**
 * ONE REQUEST TO ONE UPSTREAM, WITH THE ORIGINAL HOST. This is the whole reverse proxy, and each line in it is
 * one of the four facts three ports would have broken:
 *
 *   - `host` is set to the host the BROWSER used (localhost:<port>), not to 127.0.0.1:<upstream port>. A worker
 *     builds absolute URLs out of the request it is handed (the account's own `originOf`, a redirect's
 *     Location), and it must be handed the name a browser typed;
 *   - every header crosses, so the `cookie` header arrives and a `set-cookie` comes back -- the same origin is
 *     what makes the browser store it at all;
 *   - `redirect: "manual"`: the account's approval page answers 303 and the browser is the one that follows it,
 *     so the proxy must not;
 *   - `x-forwarded-*` is NOT added. Nothing in this product authorises on a forwarded header (`docs/remote-access.md`
 *     3.2: "the security decision uses the socket peer and the credential, never Host or X-Forwarded-*"), and a
 *     dev stack that invented one would be testing a header production does not send.
 */
async function forward(request: Request, upstream: URL): Promise<Response> {
  const incoming = new URL(request.url);
  const target = new URL(incoming.pathname + incoming.search, upstream);
  const headers = new Headers(request.headers);
  headers.set("host", incoming.host);
  // NO COMPRESSION ACROSS THIS HOP. It is loopback, so it buys nothing, and it costs something exact: Deno's
  // `fetch` DECODES a gzipped answer for us and KEEPS the `content-encoding` header, so forwarding that header
  // hands the next reader a body that is no longer gzipped and says it is -- every browser (and every Deno
  // `fetch`) then fails with `Invalid gzip header`. Measured here, by the criterion-3 test: the bytes were the
  // service worker's own 14063, the header said gzip.
  headers.set("accept-encoding", "identity");
  const init: RequestInit = { method: request.method, headers, redirect: "manual" };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body;
  }
  const answer = await fetch(target, init);
  const out = new Headers(answer.headers);
  for (const header of HOP_BY_HOP) out.delete(header);
  // THE BODY WE HOLD IS THE DECODED ONE, so the two headers that describe the OTHER framing go with it. The
  // length is dropped as well: the decoded body's length is the truth, and Deno sets it again on the way out.
  out.delete("content-encoding");
  out.delete("content-length");
  return new Response(answer.body, {
    status: answer.status,
    statusText: answer.statusText,
    headers: out,
  });
}

// -----------------------------------------------------------------------------------------------------
// THE STACK
// -----------------------------------------------------------------------------------------------------

export interface RunningStack {
  /** The one origin, e.g. `http://localhost:8080`. Every URL below is on it. */
  readonly origin: string;
  readonly landingDir: string;
  readonly accountDir: string;
  readonly accountMode: "remote" | "local";
  readonly devD1: { readonly name: string; readonly id: string };
  readonly pids: readonly number[];
  readonly logs: readonly string[];
  stop(): Promise<void>;
}

export async function startStack(
  options: Options,
  say: (line: string) => void,
): Promise<RunningStack> {
  const wrangler = await findWrangler();
  const accountDir = await findAccountDir(
    options.accountDir === "" ? undefined : options.accountDir,
  );
  const prod = await readProdConfig(accountDir);
  const devD1 = await resolveDevD1(wrangler, options, accountDir, prod, say);

  if (!(await statOrNull(options.landingDir))?.isDirectory) {
    throw new Error(
      "no home page at " + options.landingDir + "\n" +
        "build it with `deno run -A landing/build.ts`, or point --landing at a directory that has one",
    );
  }

  const originPort = options.originPort === 0 ? freePort() : options.originPort;
  const origin = "http://localhost:" + originPort;

  const configPath = await writeAccountConfig(accountDir, prod, devD1, origin);
  if (options.devLogin) await assertDevLoginStaysPerRun(accountDir, configPath);
  const leaseKey = await ensureLeaseKey(accountDir, say);
  const sessionSecret = await ensureSessionSecret();

  if (options.fresh) {
    if (options.accountMode !== "local") {
      say(
        "--fresh is a LOCAL-mode flag: there is no state on this machine to throw away in --remote mode",
      );
    } else {
      await Deno.remove(join(accountDir, ".wrangler", "state"), { recursive: true }).catch(
        () => {},
      );
    }
  }

  if (options.applySchema || options.accountMode === "local") {
    await applySchema(wrangler, options, accountDir, configPath, devD1, say);
  }

  const children: Child[] = [];
  let server: Deno.HttpServer | null = null;
  try {
    const accountPort = options.accountPort === 0 ? freePort() : options.accountPort;
    const accountArgs = [
      "dev",
      "-c",
      configPath,
      "--ip",
      "127.0.0.1",
      "--port",
      String(accountPort),
      "--log-level",
      "log",
      "--show-interactive-dev-session=false",
      options.accountMode === "remote" ? "--remote" : "--local",
    ];
    if (options.accountMode === "local") {
      accountArgs.push("--persist-to", join(accountDir, ".wrangler", "state"));
    }
    accountArgs.push("--var", "LEASE_PRIVATE_JWK:" + (await Deno.readTextFile(leaseKey)).trim());
    accountArgs.push("--var", "SESSION_SECRET:" + sessionSecret);
    if (options.devLogin) accountArgs.push("--var", "DEV_LOGIN:1");
    const account = await spawnLogged(
      "account",
      wrangler,
      accountArgs,
      accountDir,
      accountPort,
      options.verbose,
    );
    children.push(account);
    say("account: " + await waitForAnswer(account, "/account", options.readyTimeoutMs));

    let relay: Child | null = null;
    if (options.relayEnabled) {
      const relayPort = options.relayPort === 0 ? freePort() : options.relayPort;
      relay = await spawnLogged(
        "relay",
        wrangler,
        [
          "dev",
          "--local",
          "--ip",
          "127.0.0.1",
          "--port",
          String(relayPort),
          "--log-level",
          "log",
          "--show-interactive-dev-session=false",
        ],
        options.relayDir,
        relayPort,
        options.verbose,
      );
      children.push(relay);
      say("relay: " + await waitForAnswer(relay, "/d/sw.js", options.readyTimeoutMs));
    }

    const accountUpstream = new URL("http://127.0.0.1:" + accountPort);
    const relayUpstream = relay === null ? null : new URL("http://127.0.0.1:" + relay.port);

    let listening: () => void = () => {};
    const bound = new Promise<void>((done) => {
      listening = done;
    });
    // THE WAIT IS FOR THE FACT THAT THE PORT IS BOUND, not for a duration: `Deno.serve` binds asynchronously,
    // and a stack that slept instead would be reading a port that is not there yet.
    server = Deno.serve(
      { hostname: "127.0.0.1", port: originPort, onListen: () => listening() },
      async (request) => {
        const url = new URL(request.url);
        const segment = segmentFor(url.pathname);
        if (options.verbose) say("  " + request.method + " " + url.pathname + " -> " + segment);
        try {
          if (segment === "landing") return await serveStatic(options.landingDir, url);
          if (segment === "account") return await forward(request, accountUpstream);
          if (relayUpstream === null) {
            return new Response("503: the relay is off in this run (--no-relay)\n", {
              status: 503,
            });
          }
          return await forward(request, relayUpstream);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return new Response(
            "502: the dev stack could not reach " + segment + ": " + message + "\n",
            { status: 502, headers: { "content-type": "text/plain; charset=utf-8" } },
          );
        }
      },
    );
    await bound;
  } catch (error) {
    // A HALF-STARTED STACK IS NOT LEFT RUNNING: whatever came up before the failure goes down with the failure.
    server?.shutdown();
    await killTree(children.map((child) => child.pid), say);
    throw error;
  }

  const theServer = server as Deno.HttpServer;
  const logs = children.map((child) => child.log);
  return {
    origin,
    landingDir: options.landingDir,
    accountDir,
    accountMode: options.accountMode,
    devD1,
    pids: children.map((child) => child.pid),
    logs,
    stop: async () => {
      await theServer.shutdown();
      await killTree(children.map((child) => child.pid), say);
    },
  };
}

// -----------------------------------------------------------------------------------------------------
// THE COMMAND
// -----------------------------------------------------------------------------------------------------

/** The banner: where each path goes, what is running, and what each process said when it came up. */
async function describe(
  stack: RunningStack,
  options: Options,
  say: (line: string) => void,
): Promise<void> {
  say("");
  say("dev stack up -- ONE origin: " + stack.origin);
  say("");
  say("  /                      -> " + stack.landingDir + "  (static: the frozen home page)");
  say(
    "  /d, /d/*               -> relay   wrangler dev --local (workerd on this machine, emulated object)",
  );
  say("  /account* /device /devices* /auth/* /signin /client/* /lease");
  say(
    "                         -> account wrangler dev --" + stack.accountMode +
      (stack.accountMode === "remote"
        ? " (the worker on Cloudflare's network, the DEV D1 " + stack.devD1.name + ")"
        : " (local: an emulated D1 under the account's .wrangler/state)"),
  );
  say("");
  for (const log of stack.logs) {
    const what = log.slice(log.lastIndexOf("/") + 1).replace(/\.log$/, "");
    say("  what " + what + " said when it came up:");
    say(await tailLog(log, 6));
  }
  say("");
  if (options.devLogin) {
    say("  DEV_LOGIN=1: " + stack.origin + "/signin signs in as a name you type, and");
    say(
      "  GET " + stack.origin + "/auth/dev?as=<name> mints one outright. It is passed per run --",
    );
    say("  `--var DEV_LOGIN:1` -- and this stack refuses to start if any config file names it.");
  }
  if (stack.accountMode === "remote" && !options.applySchema) {
    say("");
    say(
      "  the DEV D1 is " + stack.devD1.name + " (" + stack.devD1.id +
        "). Its schema is applied with:",
    );
    say(
      "    wrangler d1 execute " + stack.devD1.name + " --remote --file=" +
        join(stack.accountDir, "schema.sql"),
    );
  }
  say("");
  say("  logs: " + STATE + "/logs/   (account.log, relay.log)");
}

async function main(): Promise<void> {
  const options = parseOptions(Deno.args);
  const say = (line: string): void => {
    if (options.json) console.error(line);
    else console.log(line);
  };
  const stack = await startStack(options, say);
  await describe(stack, options, say);
  if (options.json) {
    console.log(JSON.stringify({
      event: "ready",
      origin: stack.origin,
      landing: stack.landingDir,
      account: stack.accountMode,
      "dev-d1": stack.devD1.name,
      "dev-d1-id": stack.devD1.id,
      account_dir: stack.accountDir,
      pids: stack.pids,
      logs: stack.logs,
    }));
  }
  if (options.once) {
    await stack.stop();
    return;
  }
  const interrupted = new Promise<void>((done) => {
    Deno.addSignalListener("SIGINT", () => done());
    Deno.addSignalListener("SIGTERM", () => done());
  });
  await interrupted;
  say("");
  say(
    "stopping (by pid, parent first: `wrangler dev` starts a workerd, and workerd ignores SIGTERM)",
  );
  await stack.stop();
  say("stopped");
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    Deno.exit(1);
  }
}
