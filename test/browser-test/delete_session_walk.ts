#!/usr/bin/env -S deno run -A
/**
 * WHAT THE BROWSER IS ON AFTER A SESSION IS DELETED FROM THE PANEL (owner's report, 2026-11-06).
 *
 *   deno run -A test/browser-test/delete_session_walk.ts --label before|after
 *
 * The report: "I deleted a session and the page that followed was the relay's generic document -
 * `loombot RELAY` / `Nothing is served at this path.` / `A machine's address on this relay is the one your
 * account showed you when you paired it`."
 *
 * SO THE WALK IS THE ONE HE MADE, on a LOCAL EDGE that no person is using: `apps/loom-relay/tools/dev_stack.ts`
 * in `--local` mode (real workerd, the relay's own committed code and assets built for that origin), a real
 * `loombot` of its own on a real pty in its own workdir and its own HOME, and Chrome over CDP at 390 - the
 * owner's width. Every step records the URL and the document, and the two pages that matter are shot.
 *
 * WHAT IT DOES NOT USE: production. No account of anybody's, no machine of anybody's, no deploy.
 *
 * *** AND WHERE IT STOPS ON THIS MACHINE TODAY (measured 2026-11-06): THE DEV STACK CANNOT HOLD A DEVICE
 * SOCKET. *** It gets all the way to a real `loombot` bound to a real account and said `relay: connected`, and
 * then the relay's own log says `device closed code=1006` - with the stack's front router
 * ("the relay's socket failed under a live tunnel") and without it (the page and the machine both on the
 * relay's own port, one hop removed). The stack's own suite is red in the same place:
 *
 *     cd apps/loom-relay && DEV_STACK_MODE=local deno task devstack:test
 *     -> 2 passed (4 steps) | 1 failed (3 steps): "criterion 5's tunnel: a real device is ADMITTED and stays
 *        connected" FAILED, and criterion 5's document assertion is stale against the 2026-10-31 change
 *        that made `/client/` the Worker's own 404.
 *
 * So the TUNNEL half of this walk needs a machine where a `wrangler dev` Durable Object keeps a websocket
 * for more than a second, and the browser half of the same report is measured without one:
 * `test/browser-test/lib/delete_session.ts` (the delete press on the relay's session page, at 390) is wired into
 * `rig.ts` as `--delete-session`, and the pages themselves are the ones in that report.
 *
 * TWO THINGS THIS RIG FOUND AND KEEPS, because they are true of the stack rather than of this bug:
 *   - the account cannot reach the relay in `--local` mode (two `wrangler dev` processes, so the presence
 *     question is `reach: "unanswered"` and every `POST /apis/servers/<id>/use` answers 503), which is why the
 *     client lease below is signed with the stack's own dev key;
 *   - the account's development login is email+password since 2026-11-05 (`POST /signin`), so a stack with no
 *     account has nobody to sign in as - the back office makes one, through a `wrangler` that is pointed at
 *     the stack's own generated config.
 */
import {
  evaluate,
  fill,
  launchChrome,
  navigate,
  pressSelector,
  screenshot,
  until,
} from "./lib/cdp.ts";
import { evidence, exists, onPath, precondition } from "./lib/rig.ts";
// THE PANEL'S MOUNT COMES FROM THE SEAM (`SEAM.SERVER_MOUNT`), never from a literal this rig spells.
import { SEAM } from "../../relay/seam.generated.ts";

const REPO = new URL("../..", import.meta.url).pathname;
// **A SIBLING CHECKOUT, SAID AS A RELATIVE PATH** (2026-12-05): the rig runs from this repository, so the
// default is the checkout beside it. `LOOM_HQ` overrides it for a tree somewhere else.
const LOOM_HQ = Deno.env.get("LOOM_HQ") ?? REPO + "../loom-hq";
const RELAY_APP = LOOM_HQ + "/apps/loom-relay";
if (!exists(RELAY_APP)) {
  precondition("no relay app at " + RELAY_APP + " (LOOM_HQ names a checkout of it)");
}
if (!onPath(Deno.env.get("WRANGLER") ?? "wrangler")) {
  precondition("no wrangler on PATH (WRANGLER names one)");
}
// THE DEV D1 IS NAMED RATHER THAN LISTED: `wrangler d1 list` is unauthenticated on this machine, and the
// stack's remembered-id fallback parses its complaint as JSON (library `dev-stack-d1-fallback-throws`).
const DEV_D1_ID = Deno.env.get("DEV_D1_ID") ?? "78bf9776-32bb-48cf-8d15-212b6312372d";

const argOf = (name: string, fallback: string): string => {
  const i = Deno.args.indexOf("--" + name);
  const v = i >= 0 ? Deno.args[i + 1] : undefined;
  return v === undefined || v.startsWith("--") ? fallback : v;
};
const LABEL = argOf("label", "before");
const EVIDENCE = await evidence("delete-session");
const SESSION_TEXT = "delete walk alpha";
/**
 * THE ACCOUNT THIS WALK SIGNS IN AS, and it is a THROWAWAY on the stack's own local database. The account
 * service's development login stopped being "one password for one fixed test row" on 2026-11-05: it is now an
 * email and a password checked against a credential row, so a stack with no account has nobody to sign in as.
 */
const ACCOUNT_EMAIL = "delete-walk@loom.test";
const ACCOUNT_PASSWORD = "delete-walk-rig-password";
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

const devStack = await import("file://" + RELAY_APP + "/tools/dev_stack.ts") as unknown as {
  parseOptions: (argv: readonly string[]) => unknown;
  startStack: (
    options: unknown,
    say: (line: string) => void,
  ) => Promise<{ origin: string; stop: () => Promise<void> }>;
  DEV_LOGIN_PASSWORD: string;
  devLeaseKeyPath: () => string;
};

await Deno.mkdir(EVIDENCE, { recursive: true });

const say = (line: string) => console.log("[stack] " + line);

/** Every reading, in order, so the URL trail is a file rather than a memory of a console. */
interface Reading {
  readonly label: string;
  readonly step: string;
  readonly url: string;
  readonly title: string;
  readonly text: string;
  readonly [k: string]: unknown;
}
const readings: Reading[] = [];

type View = Awaited<ReturnType<typeof launchChrome>>;
let view: View | undefined;

const readPage = async () =>
  await evaluate<{ url: string; title: string; text: string }>(
    view!,
    `({ url: location.href, title: document.title,
        text: (document.body ? document.body.innerText : "").replace(/\\s+/g, " ").trim() })`,
  );

/** A step: the address, the title, the words on the page - and whatever else the step is about. */
async function step(stepName: string, extra: Record<string, unknown> = {}) {
  const page = await readPage();
  // THE REQUEST-LEVEL FACT BESIDE THE BROWSER'S: what this edge answers at that address, for anybody.
  let http = "";
  try {
    const r = await fetch(page.url, { redirect: "manual" });
    await r.body?.cancel();
    http = `${r.status} ${r.headers.get("content-type") ?? ""}`;
  } catch (e) {
    http = "threw: " + (e instanceof Error ? e.message : String(e));
  }
  const one: Reading = { label: LABEL, step: stepName, ...page, http, ...extra };
  readings.push(one);
  console.log(
    `\n[${LABEL}] ${stepName}\n   url:   ${page.url}\n   http:  ${http}\n   title: ${
      JSON.stringify(page.title)
    }\n   text:  ${JSON.stringify(page.text.slice(0, 260))}` +
      (Object.keys(extra).length ? "\n   more:  " + JSON.stringify(extra) : ""),
  );
  return one;
}

async function shot(name: string, selector?: string): Promise<string> {
  const path = `${EVIDENCE}/${LABEL}-${name}.png`;
  await screenshot(view!, path);
  if (selector) {
    // AN ELEMENT SHOT TOO, because at 390 the panel is a DRAWER and the page shot is what a person sees
    // before he opens it - the two are different claims and both are the report's.
    const box = await evaluate<{ x: number; y: number; w: number; h: number } | null>(
      view!,
      `(() => { const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null; const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`,
    );
    if (box && box.w > 0 && box.h > 0) {
      const r = await view!.cdp.send("Page.captureScreenshot", {
        format: "png",
        clip: { x: box.x, y: box.y, width: box.w, height: box.h, scale: 2 },
      });
      const bytes = Uint8Array.from(atob(String(r.data)), (c) => c.charCodeAt(0));
      await Deno.writeFile(`${EVIDENCE}/${LABEL}-${name}-element.png`, bytes);
    }
  }
  return path;
}

/**
 * AN ACCOUNT ON THE STACK'S OWN LOCAL D1, made by the account service's own back office.
 *
 * THE BACK OFFICE IS A `deno task` (`apps/loom-account/tools/accounts.ts`) and it runs
 * `wrangler d1 execute <db> --local` from the ACCOUNT's directory - so it reads that repository's
 * `wrangler.toml`, which names the DEPLOYED database, while the stack's local D1 is the one the stack's
 * GENERATED config declares (`~/.loom/devstack/account/wrangler.toml`, `writeAccountConfig`). Both write to
 * the same `.wrangler/state`, so the database file differs only by the id the config names: the back office
 * is pointed at the right one by handing it a `wrangler` that appends `-c <that config>`, rather than by
 * copying its SQL. One file owns what an account row is, and this is not a second one.
 *
 * A FRESH ACCOUNT IS ENTITLED TO NOTHING ("a new account has no subscription, the way a stranger has none"),
 * and a machine nobody subscribes to is a machine the account will not hand a ticket for - so the
 * subscription is written too. Both steps are idempotent by construction: `add` refuses an address it already
 * has, and the password is then ROTATED to the one this rig knows (the local D1 outlives a run).
 */
async function ensureAccount(rig: string, email: string, password: string): Promise<void> {
  // **AND `wrangler` IS WHATEVER IS ON PATH** (2026-12-05): the absolute path was this machine npm prefix,
  // which no reader has. `WRANGLER` still names one when a checkout needs a particular binary.
  const wrangler = Deno.env.get("WRANGLER") ?? "wrangler";
  const config = Deno.env.get("HOME") + "/.loom/devstack/account/wrangler.toml";
  // THE THREE FLAGS THE STACK ITSELF GIVES `wrangler d1 execute` (`dev_stack.ts` `applySchema`), appended to
  // whatever the back office asked for: the generated config, and the state directory the account's own
  // `wrangler dev` persists to. Without `--persist-to` the write lands in the CONFIG's directory and the
  // account's tables are not there (measured: "no such table: credentials").
  const state = LOOM_HQ + "/apps/loom-account/.wrangler/state";
  const shim = rig + "/wrangler-with-config";
  await Deno.writeTextFile(
    shim,
    "#!/bin/sh\nexec '" + wrangler + "' \"$@\" -c '" + config + "' --persist-to '" + state + "'\n",
  );
  await Deno.chmod(shim, 0o755);
  const run = async (task: string, extra: string[]): Promise<{ code: number; out: string }> => {
    const out = await new Deno.Command(Deno.execPath(), {
      args: ["task", task, ...extra, "--local", "--database", "loom-account-dev"],
      cwd: LOOM_HQ + "/apps/loom-account",
      env: { ...Deno.env.toObject(), WRANGLER: shim },
      stdout: "piped",
      stderr: "piped",
    }).output();
    const dec = new TextDecoder();
    return {
      code: out.code,
      out: (dec.decode(out.stdout) + dec.decode(out.stderr)).trim().slice(-1200),
    };
  };
  const added = await run("account:user:add", ["--email", email, "--password", password]);
  if (added.code !== 0) {
    const rotated = await run("account:user:password", ["--email", email, "--password", password]);
    if (rotated.code !== 0) {
      throw new Error(
        "the back office could not make the account:\n" + added.out + "\n" + rotated.out,
      );
    }
    console.log(`[${LABEL}] account ${email} already existed; password rotated to the rig's`);
  } else {
    console.log(`[${LABEL}] account ${email} created on the stack's local D1`);
  }
  const entitled = await run("account:subscription", [
    "--email",
    email,
    "--until",
    "2030-01-01",
  ]);
  console.log(`[${LABEL}] subscription: ${entitled.code === 0 ? "written" : entitled.out}`);
}

/** THE RELAY'S OWN PORT, off its `wrangler dev` line: the stack does not hand it out (`startStack` answers the
 * ONE origin), and the log is where the relay says where it is. */
async function relayOwnPort(): Promise<number> {
  const log = Deno.env.get("HOME") + "/.loom/devstack/logs/relay.log";
  for (let i = 0; i < 120; i++) {
    try {
      const text = await Deno.readTextFile(log);
      const found = [...text.matchAll(/Ready on http:\/\/127\.0\.0\.1:(\d+)/g)].pop();
      if (found) return Number(found[1]);
    } catch { /* not written yet */ }
    await sleep(500);
  }
  throw new Error("the relay never said where it is listening (" + log + ")");
}

async function main(): Promise<void> {
  // THE RELAY AND THE FRONT PAGE CAN BE POINTED SOMEWHERE ELSE, which is how a client change under `client/`
  // is measured WITHOUT touching the shared checkout: a copy of `apps/loom-relay` beside a `loom` symlink
  // resolves its own `loom/` mapping at the tree named here (the fake root's `loom` -> a worktree).
  const argv = ["--local", "--port", String(freePort()), "--dev-d1-id", DEV_D1_ID];
  if (Deno.env.get("RIG_RELAY_DIR")) argv.push("--relay-dir", Deno.env.get("RIG_RELAY_DIR")!);
  if (Deno.env.get("RIG_LANDING")) argv.push("--landing", Deno.env.get("RIG_LANDING")!);
  const options = devStack.parseOptions(argv);
  const stack = await devStack.startStack(options, say);
  // THE ACCOUNT'S ORIGIN, and the RELAY'S OWN - which are not the same address to a socket.
  //
  // *** THE STACK'S FRONT ROUTER IS NOT USED FOR THE SOCKET, AND THAT IS A MEASUREMENT RATHER THAN A PREFERENCE.
  // *** Its WebSocket bridge could not hold the device socket on this machine (2026-11-06, wrangler 4.147 +
  // this Deno): the relay answered 101, `relay: connected` was logged, and a moment later the router said
  // "the relay's socket failed under a live tunnel" and the machine was gone. The bridge exists because a
  // browser cannot put a credential in a header; a RIG has no such constraint, so it opens the page on the
  // relay's OWN origin and the socket is the relay's own - one hop removed, and every byte after this line is
  // the relay's own code answering the same wire.
  const origin = stack.origin;
  const relayPort = await relayOwnPort();
  const edge = "http://127.0.0.1:" + relayPort;
  console.log(`[${LABEL}] the account is ${origin}; the relay's own edge is ${edge}`);

  let loombot: Deno.ChildProcess | undefined;
  let loombotIn: WritableStreamDefaultWriter<Uint8Array> | undefined;
  let transcript = "";
  const pump = (s: ReadableStream<Uint8Array>) => {
    (async () => {
      const dec = new TextDecoder();
      for await (const chunk of s) transcript += dec.decode(chunk);
    })().catch(() => {});
  };
  /**
   * WAIT FOR A LINE, and answer true or false rather than throwing - because two steps here are allowed to
   * fail once: the account's local `wrangler dev` drops one `POST /apis/device/token` in a few runs ("Network
   * connection lost", measured twice on 2026-11-06), which leaves the bind half-done and loombot with no
   * credential. A rig that threw on the first miss would report that as a bug in the delete path.
   */
  const waitFor = async (re: RegExp, ms: number): Promise<boolean> => {
    const untilMs = Date.now() + ms;
    for (;;) {
      if (re.test(transcript)) return true;
      if (Date.now() > untilMs) return false;
      await sleep(250);
    }
  };
  /** WHAT LOOMBOT SAID, without the dependency downloads that dominate a cold `deno run`. */
  const said = (): string =>
    transcript.split("\n").filter((line) => !/^(Download|\s*$)/.test(line.trim())).slice(-25).join(
      "\n",
    );

  const rig = await Deno.makeTempDir({ prefix: "delete-walk-" });
  const work = rig + "/work";
  const home = rig + "/home";
  await Deno.mkdir(work + "/.loom", { recursive: true });
  await Deno.mkdir(home + "/.loom", { recursive: true });
  // THE MODEL IS NOT THIS WALK'S SUBJECT AND IS NOT STARTED: a session row is made by loombot's own
  // `POST /apis/sessions`, which creates and names the row and delivers nothing (`routes.ts`), so no agent
  // turn and no provider are needed. Only `{providers, default}` is copied out of the real config - NEVER
  // the `relay` section, which in an old home-level config is somebody's live device key.
  try {
    const real = JSON.parse(await Deno.readTextFile(Deno.env.get("HOME") + "/.loom/config.json"));
    await Deno.writeTextFile(
      home + "/.loom/config.json",
      JSON.stringify({ providers: real.providers ?? {}, default: real.default ?? "" }, null, 2),
    );
  } catch {
    await Deno.writeTextFile(home + "/.loom/config.json", JSON.stringify({ providers: {} }));
  }

  const port = freePort();
  try {
    // ---- 1. THE MACHINE, on a real pty (a pipe mints no pairing code at all) -------------------------
    loombot = new Deno.Command("script", {
      args: [
        "-q",
        "/dev/null",
        Deno.execPath(),
        "run",
        "-A",
        "--config",
        REPO + "deno.json",
        REPO + "loombot/main.ts",
        "--port",
        String(port),
        "--public-host",
        `127.0.0.1:${port}`,
      ],
      cwd: work,
      env: {
        ...Deno.env.toObject(),
        HOME: home,
        NO_COLOR: "1",
        // THE STACK IS ONE ORIGIN, so the account it binds to and the relay it dials are the same address -
        // one over https, the other over the socket scheme, because `relay.url` is a ws/wss endpoint and a
        // section naming http:// is refused by name (measured: "relay.url: must be the relay's ws:// or
        // wss:// endpoint").
        ACCOUNT_ORIGIN: origin,
        RELAY_ORIGIN: edge.replace(/^http/, "blockmain"),
      },
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    loombotIn = loombot.stdin.getWriter();
    pump(loombot.stdout);
    pump(loombot.stderr);
    if (!(await waitFor(/\[loombot\] workdir/, 90_000))) {
      throw new Error("loombot never booted. It said:\n" + said());
    }
    console.log(`[${LABEL}] loombot on 127.0.0.1:${port}, workdir ${work}`);

    // ---- 2. THE ACCOUNT, signed in to the stack's own door ------------------------------------------
    await ensureAccount(rig, ACCOUNT_EMAIL, ACCOUNT_PASSWORD);
    const signIn = await fetch(origin + "/signin", {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "email=" + encodeURIComponent(ACCOUNT_EMAIL) + "&password=" +
        encodeURIComponent(ACCOUNT_PASSWORD),
    });
    if (signIn.status !== 303) {
      throw new Error("the stack's sign-in answered " + signIn.status + " for " + ACCOUNT_EMAIL);
    }
    const accountCookie = signIn.headers.getSetCookie().map((one) => one.split(";")[0]).join("; ");
    console.log(`[${LABEL}] signed in at ${origin}/signin → 303`);

    // THE FOUR PREVIOUS RUNS' SERVERS GO, because the account caps live rows (a fifth pairing is a 403
    // "too many servers", `src/flow.ts` `tooManyDevices`) and every run binds one. This account is the rig's
    // own throwaway on the stack's local D1, so every live row on it is a previous run's.
    const held =
      await (await fetch(origin + "/apis/servers", { headers: { cookie: accountCookie } }))
        .json().catch(() => ({})) as { devices?: Array<Record<string, unknown>> };
    const live = (held.devices ?? []).filter((one) => !one.revoked);
    for (const row of live) {
      const id = String(row.deviceId ?? row.id ?? "");
      if (id === "") continue;
      const gone = await fetch(origin + "/apis/servers/" + encodeURIComponent(id) + "/revoke", {
        method: "POST",
        headers: { cookie: accountCookie },
      });
      await gone.body?.cancel();
    }
    console.log(
      `[${LABEL}] ${live.length} machine(s) from earlier runs revoked before this one bound its own`,
    );

    view = await launchChrome({ width: 390, height: 844 });
    const width = await evaluate<number>(view, "innerWidth");
    console.log(`[${LABEL}] Chrome at innerWidth ${width} (390 asked for)`);

    // ---- 3. PAIRED: the pty prints the code, the page types it --------------------------------------
    await navigate(view, `http://127.0.0.1:${port}/pairing`);
    if (!(await waitFor(/phone login: code \d{6}/, 30_000))) {
      throw new Error("the pty printed no pairing code. It said:\n" + said());
    }
    const code = transcript.match(/phone login: code (\d{6})/)![1];
    await until(
      view,
      `(() => { const g = document.getElementById("go"); if (!g) return false;
        const r = g.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`,
      { what: "the pairing box", timeoutMs: 20_000 },
    );
    await fill(view, "#digits", code);
    await pressSelector(view, "#go");
    await until(view, `location.pathname === "/" && !!document.getElementById("in")`, {
      what: "the panel after pairing",
      timeoutMs: 30_000,
    });
    const loombotCookie = await cookies(`http://127.0.0.1:${port}/`);
    if (loombotCookie === "") throw new Error("no loombot cookie in the browser");

    // ---- 4. BOUND: the machine becomes a relay device of this account -------------------------------
    //
    // IT IS ALLOWED TO TAKE TWO TRIES, and that is a measurement rather than a comfort: the account's local
    // `wrangler dev` drops one `POST /apis/device/token` in about three runs ("Network connection lost" out of
    // wrangler's ProxyWorker, twice on 2026-11-06), and loombot's poll is what that request is. A dropped poll
    // leaves the machine UNBOUND (nothing is written) with the same six digits already spent, so the second
    // attempt mints a new code - which is exactly what a person pressing Bind again would do.
    let device = "";
    let bound = false;
    for (let attempt = 1; attempt <= 3 && !bound; attempt++) {
      const bind = await fetch(`http://127.0.0.1:${port}/apis/account/bind`, {
        method: "POST",
        redirect: "manual",
        headers: { cookie: loombotCookie },
      });
      const bindTo = bind.headers.get("location") ?? "";
      const bindSaid = await bind.text();
      const userCode = new URL(bindTo, origin).searchParams.get("user_code") ?? "";
      if (bind.status !== 303) {
        throw new Error(
          `bind answered ${bind.status} with ${JSON.stringify(bindTo)}: ${bindSaid.slice(0, 600)}`,
        );
      }
      if (userCode === "") {
        console.log(`[${LABEL}] loombot is already signed in; waiting for the relay`);
      } else {
        const approved = await fetch(origin + "/account/device/approve", {
          method: "POST",
          redirect: "manual",
          headers: { cookie: accountCookie, "content-type": "application/x-www-form-urlencoded" },
          body: "user_code=" + userCode,
        });
        if (approved.status !== 303) throw new Error("approve answered " + approved.status);
      }
      bound = await waitFor(/relay: connected/, 45_000);
      if (!bound) console.log(`[${LABEL}] attempt ${attempt}: the machine is not on the relay yet`);
    }
    if (!bound) throw new Error("the machine never reached the relay. loombot said:\n" + said());
    const section = JSON.parse(await Deno.readTextFile(work + "/.loom/relay.json")) as {
      url: string;
      deviceKey: string;
    };
    device = new URL(section.url).pathname.split("/")[2];
    console.log(`[${LABEL}] machine ${device} bound and dialled into ${origin}`);

    // ---- 5. THE BROWSER'S OWN LEASE, AND THE PAGE IT OPENS ---------------------------------------------
    //
    // *** THIS IS THE ONE FAKE, AND IT IS FORCED BY THE STACK RATHER THAN CHOSEN. *** In `--local` mode the
    // account and the relay are TWO `wrangler dev` PROCESSES, so the relay's `env.ACCOUNT` binding is
    // "[not connected]" and - the direction this walk needs - the account cannot ask the relay whether a
    // server is there either. MEASURED on 2026-11-06: `POST /apis/servers/<id>/use` answers 503 for a server that
    // has just said `relay: connected`, and `GET /apis/servers` reports it as
    // `{"online":false,"reach":"unanswered","sockets":null,"sockets_asked":false}` - `reach: "unanswered"` is
    // the account saying it got no answer from the relay, not that the machine is away. On a real deployment
    // both are one Worker and the Connect press works (that is production, and it is what the owner's
    // screenshot came from).
    //
    // SO THE LEASE THE ACCOUNT WOULD HAVE MINTED IS SIGNED HERE, with the SAME private key the stack handed the
    // account (`devLeaseKeyPath`) - the key the stack's relay verifies against - and put in the store the page
    // reads. NOTHING IS RELAXED AT THE EDGE: the relay admits this page by checking the same signature it
    // checks in production, so what the walk measures above that line (the socket, the tunnel, the panel) is
    // the real thing.
    const signing = JSON.parse(await Deno.readTextFile(devStack.devLeaseKeyPath()));
    const { signClientLease } = await import("file://" + REPO + "relay/lease_issue.ts") as {
      signClientLease: (jwk: JsonWebKey, lease: unknown) => Promise<string>;
    };
    const exp = Date.now() + 15 * 60_000;
    const lease = await signClientLease(signing, {
      account: "delete-walk-rig",
      deviceId: device,
      exp,
    });
    const credential = JSON.stringify({
      deviceId: device,
      clientId: "rig-" + device.slice(0, 8),
      lease,
      exp,
    });
    await navigate(view, `${edge}${SEAM.SERVER_MOUNT}${device}/`, { timeoutMs: 60_000 });
    // THE STORE THE PAGE ACTUALLY READS (`relay/peer/credential.ts` `CREDENTIAL_KEY` + ":" + the device), and
    // the reload is what makes the page pick it up: a lease is read at load, by design.
    await evaluate(
      view,
      `localStorage.setItem(${JSON.stringify("loom-relay-credential:" + device)}, ${
        JSON.stringify(credential)
      }); "written"`,
    );
    await navigate(view, `${edge}${SEAM.SERVER_MOUNT}${device}/`, { timeoutMs: 60_000 });
    await until(view, `!!document.getElementById("in")`, {
      what: "the panel on the edge",
      timeoutMs: 60_000,
    });
    if (!(await waitFor(/relay: peer=.* joined/, 90_000))) {
      throw new Error("no peer joined the machine after Connect. loombot said:\n" + said());
    }
    await step("1. the panel the delete starts from");

    // ---- 6. A SESSION, created by the machine's own route (no agent, no model) ----------------------
    const created = await fetch(`http://127.0.0.1:${port}/apis/sessions`, {
      method: "POST",
      headers: { cookie: loombotCookie, "content-type": "application/json" },
      body: JSON.stringify({ text: SESSION_TEXT }),
    });
    const session = await created.json() as { ok?: boolean; id?: string; reason?: string };
    if (!session.ok || !session.id) {
      throw new Error("loombot refused a session: " + (session.reason ?? "?"));
    }
    const sessionId = session.id;
    console.log(`[${LABEL}] session ${sessionId} created on the machine`);

    // THE SESSION IS OPENED THE WAY A ROW IS: its own address on this edge.
    await navigate(view, `${edge}/server/${device}/session/${encodeURIComponent(sessionId)}`, {
      timeoutMs: 60_000,
    });
    await until(
      view,
      `document.getElementById("status") && !/connecting/.test(document.getElementById("status").textContent || "")`,
      { what: "the session's socket", timeoutMs: 60_000 },
    );
    await sleep(3000);
    await step("2. in the session, before any delete", { session: sessionId, device });

    // ---- 7. THE PRESS: the row's dots, then delete, on the session this page is showing ------------
    const pressed = await evaluate<Record<string, unknown>>(
      view,
      `(() => {
        const out = { rows: [], asked: null, pressed: [], error: "" };
        window.__rigAsked = null;
        window.confirm = function (t) { window.__rigAsked = String(t); return true; };
        const menu = document.getElementById("menu");
        if (menu && document.body.dataset.drawer !== "open") menu.click();
        const rows = Array.prototype.slice.call(document.querySelectorAll("#wslist .block"));
        out.rows = rows.map(function (r) { return (r.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 40); });
        const find = function () {
          return Array.prototype.slice.call(document.querySelectorAll("#wslist .block"))
            .find(function (r) { return (r.textContent || "").indexOf(${
        JSON.stringify(SESSION_TEXT)
      }) === 0; });
        };
        let row = find();
        if (!row) { out.error = "no row for ${SESSION_TEXT}"; return out; }
        row.querySelector("button.dots").click();
        // THE MENU REDRAWS THE LIST, so the node above is stale: find the row again.
        row = find();
        const sheet = row && row.querySelector(".sheet");
        if (!sheet) { out.error = "the row's menu did not open"; return out; }
        const buttons = Array.prototype.slice.call(sheet.querySelectorAll("button"));
        out.pressed = buttons.map(function (b) { return (b.textContent || "").trim(); });
        const del = buttons.find(function (b) { return (b.textContent || "").trim() === "delete"; });
        if (!del) { out.error = "no delete in the sheet"; return out; }
        del.click();
        return out;
      })()`,
    );
    console.log(`[${LABEL}] pressed: ${JSON.stringify(pressed)}`);

    // THE WAIT IS FOR THE ADDRESS TO MOVE, because that is the claim: a delete of the session this page is
    // showing is a navigation (`client/panel.js` runPanelVerb).
    const before = await evaluate<string>(view, "location.href");
    let moved = false;
    for (let i = 0; i < 120; i++) {
      const now = await evaluate<string>(view, "location.href");
      if (now !== before) {
        moved = true;
        break;
      }
      await sleep(250);
    }
    await sleep(2500);
    const asked = await evaluate<string | null>(view, "window.__rigAsked");
    console.log(`[${LABEL}] the confirm it was asked: ${JSON.stringify(asked)}`);
    const landed = await step("3. AFTER the delete — where the browser is", {
      moved,
      confirmAsked: asked,
      pressed,
    });
    await shot("after-delete");
    // AND THE DRAWER, because at 390 the panel is shut until the menu button is pressed: whatever the page
    // says about the delete, this is the surface it says it on.
    const drawer = await evaluate<{ opened: boolean; panelmsg: string }>(
      view,
      `(() => {
         const menu = document.getElementById("menu");
         if (menu && document.body.dataset.drawer !== "open") menu.click();
         const msg = document.getElementById("panelmsg");
         return { opened: document.body.dataset.drawer === "open", panelmsg: msg ? msg.textContent : "" };
       })()`,
    );
    readings.push({
      label: LABEL,
      step: "3b. the drawer, opened",
      url: landed.url,
      title: landed.title,
      text: landed.text,
      http: landed.http,
      ...drawer,
    });
    console.log(`[${LABEL}] the drawer: ${JSON.stringify(drawer)}`);
    await shot("after-delete-drawer", "#panel");

    // ---- 8. THE ROOT ITSELF: what this edge answers a person at `/` --------------------------------
    await navigate(view, edge + "/", { timeoutMs: 30_000 });
    await sleep(1000);
    await step("4. the edge's own root, for anybody");
    await shot("root");

    console.log(
      `\n[${LABEL}] ${EVIDENCE}/${LABEL}-*.png, and every reading is in ${EVIDENCE}/${LABEL}.json`,
    );
  } finally {
    try {
      await loombotIn?.write(new TextEncoder().encode("\u0003"));
    } catch { /* already gone */ }
    await Promise.race([
      loombot?.status.catch(() => {}),
      sleep(15_000),
    ]);
    try {
      loombot?.kill("SIGTERM");
    } catch { /* already gone */ }
    await view?.stop();
    await view?.removeProfile();
    await Deno.writeTextFile(
      `${EVIDENCE}/${LABEL}.json`,
      JSON.stringify({ label: LABEL, origin, readings, transcript: redact(transcript) }, null, 2),
    );
    await stack.stop();
    console.log(`[${LABEL}] rig dir kept at ${rig}`);
  }
}

/** THE PAIRING CODE IS A WAY IN, so it never reaches a file that outlives the run. */
function redact(text: string): string {
  return text.replace(/code \d{6}/g, "code ······");
}

async function cookies(url: string): Promise<string> {
  const r = await view!.cdp.send("Network.getCookies", { urls: [url] });
  const jar = (r.result as { cookies?: Array<{ name: string; value: string }> })?.cookies ?? [];
  return jar.map((c) => c.name + "=" + c.value).join("; ");
}

function freePort(): number {
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const p = (l.addr as Deno.NetAddr).port;
  l.close();
  return p;
}

await main();
