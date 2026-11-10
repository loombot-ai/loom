/**
 * `deno run -A loombot/account.ts login` — THE WHOLE COMMAND, on a real terminal, against a fake account
 * service. It is the one thing no other file in this suite does, and the reason a documented command stayed
 * broken (card `t20261019-075043-285a`).
 *
 * WHAT WAS BROKEN, AND WHY NOTHING SAW IT. The device flow ran to the end — a code was minted, somebody
 * approved it, the service issued the session — and then the command died with
 *
 *     Error: a credential belongs to a workdir, and this caller named none
 *
 * because `writeAccount` was handed `{ home, origin }` while the `scope` computed one line above was left
 * out, and the very next line handed that same scope to `renewLeaseOnFile`. The panel's Bind path does not
 * use this command; every unit test calls `writeAccount` with a scope of its own choosing; and the one test
 * that DID spawn this CLI (`tests/loombot_account_test.ts`, the refusal case it spawned) runs a verb it knows is
 * refused, so it never reaches the device flow. So `loombot/account.ts:796` was the one place in the system
 * where the scope could go missing and nothing would say so — and a test of the CALL SHAPE could not have
 * caught it either, because the call shape is exactly what was wrong. What is needed is the command, run as
 * a person runs it.
 *
 * WHAT IT ASSERTS, each line the answer to "how would this have gone red":
 *
 *   - the command exits 0 and prints what a person is waiting for, `… is now known as <id>` then `renewed`;
 *   - the ACCOUNT SERVICE was asked the whole conversation: `/apis/device/code`, `/apis/device/token`, `/apis/lease`;
 *   - `readAccount({ scope })` — the reader loombot itself uses — finds the credential, so the file is where
 *     the machine looks for it and not merely somewhere on disk;
 *   - `readLease({ scope })` finds the renewal's lease: the line that already had the scope, and the tell
 *     that the omission was one line up;
 *   - the credential's `deviceId` is the id THIS workdir's own relay key derives to (`machineId`), which is
 *     the invariant a credential landing in the wrong place would break;
 *   - nothing landed in the child's HOME — a credential belongs to a workdir.
 *
 * TWO THINGS THIS COMMAND NEEDS, neither of them this file's invention:
 *
 *   1. A REAL TERMINAL. `login` refuses a piped stdout on purpose — the six digits must not reach a log — so
 *      the child is started under `/usr/bin/script`, the same pty wrapper `tests/loombot_pair_code_test.ts`
 *      uses, and for the same reason: a pipe would assert the refusal, which happens before anything else.
 *   2. NO PLACEHOLDER FIRST WORD ANY MORE. This file used to type `x login` and say why: `loombot/account.ts`
 *      read its verb from `Deno.args[1]` (`const [, sub, ...rest] = Deno.args`) while `Deno.args` does NOT
 *      carry the script name, so `deno run -A loombot/account.ts login` — the spelling that file's own header
 *      documents — printed the usage line and never reached the device flow. **FIXED 2026-10-19, card
 *      `t20261019-080610-3e65`: the verb is argument 0**, and the line below types the documented spelling.
 *      The `"x"` is now a REFUSAL that names the argument it read, asserted three ways in
 *      `tests/loombot_account_test.ts` — "the CLI's verb is argument 0, and every refusal names the argument it
 *      read".
 *
 * MUTANT: delete `scope` from the `writeAccount` deps at `loombot/account.ts:801` and this file goes red — the
 * exit code is 1, the service is never asked for a lease, and no file exists under the workdir.
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { readAccount, readLease, serverId } from "../loombot/account.ts";
import { DEFAULT_PORT } from "../loombot/ports.ts";
import { relayConfigOf } from "../loombot/relay.ts";
import { until } from "./poll.ts";
import { childEnv, withSpawned } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** macOS `script(1)`: it runs its command on a pty, which is the one thing a pipe cannot give this command. */
const PTY_RUNNER = "/usr/bin/script";
/** The entry the suite spawns, from this file's own location — never from `Deno.cwd()`. */
const ACCOUNT_TS = new URL("../loombot/account.ts", import.meta.url).pathname;

/** Whether anything is at this path: the file's own presence, which is the fact, not its contents. */
async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * THE ACCOUNT SERVICE, STANDING IN FOR workerd: three routes, and an approver who says yes immediately.
 *
 * It is a fake and not the rig (`tools/account_e2e.ts`) on purpose — that one starts `wrangler dev` and waits
 * for a port, which is a hand-run tool and not a member of the gate. What THIS test is about is loombot's own
 * client composing its arguments, and every route here is asked exactly as `loombot/account.ts` asks it.
 */
function fakeAccountService() {
  const wire: string[] = [];
  const claimed = { deviceId: "" };
  const at = { origin: "" };
  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: () => {} },
    async (req) => {
      const url = new URL(req.url);
      const body = await req.text();
      wire.push(req.method + " " + url.pathname + " " + body);
      if (url.pathname === "/apis/device/code") {
        claimed.deviceId = (JSON.parse(body) as { deviceId: string }).deviceId;
        return Response.json({
          device_code: "dc-a-test",
          user_code: "482913",
          verification_uri: at.origin + "/device",
          // ONE SECOND: the poll sleeps this interval before it ever asks, and the default five would be
          // five seconds of nothing in a file that runs beside 200 others.
          interval: 1,
        });
      }
      if (url.pathname === "/apis/device/token") {
        // THE PERSON APPROVES IT HERE. A fake approver is a fake that answers yes, and that is the whole of
        // what this end of the flow needs.
        return Response.json({
          device_token: "sess-first",
          device_id: claimed.deviceId,
          account: "u_a_test",
        });
      }
      if (url.pathname === "/apis/lease") {
        // A NEW SESSION BESIDE THE LEASE, which is what the service does now and what makes the command's
        // second write (`writeAccount` from `renewLeaseOnFile`) run as well.
        return Response.json({ lease: "lease-a-test-1", device_token: "sess-second" });
      }
      return new Response("no such route", { status: 404 });
    },
  );
  at.origin = "http://127.0.0.1:" + server.addr.port;
  return { origin: at.origin, wire, claimed, close: () => server.shutdown() };
}

Deno.test("account login: the command, on a terminal, pairs THIS workdir — the credential and the lease land in its own .loom", async () => {
  if (Deno.build.os !== "darwin" || !(await exists(PTY_RUNNER))) {
    // SAID OUT LOUD rather than silently passed: what this file is about is a real terminal, and this
    // machine has no way to give the child one. (macOS ships `/usr/bin/script`; on Linux the same binary
    // takes a `-c`.)
    console.warn(
      "no " + PTY_RUNNER +
        ": skipping the end-to-end `x login` test — the command refuses a piped stdout " +
        "on purpose, so it cannot be run without a pty",
    );
    return;
  }
  const service = fakeAccountService();
  const root = await scratchDir("loombot_account_login_");
  const home = join(root, "home");
  const workdir = join(root, "workdir");
  await Deno.mkdir(home, { recursive: true });
  await Deno.mkdir(workdir, { recursive: true });
  try {
    await withSpawned(PTY_RUNNER, {
      args: [
        "-q",
        "/dev/null",
        Deno.execPath(),
        "run",
        "-A",
        ACCOUNT_TS,
        "login",
        "--name",
        "scratch-box",
      ],
      cwd: workdir,
      // THE PTY'S OWN STDIN IS /dev/null: `script` feeds its stdin to the pty, and inheriting the runner's
      // would hand this child the terminal whoever is running the suite.
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      // THE CHILD'S OWN HOME AND NOBODY ELSE'S (`childEnv` pins the rest), so this run can never reach the
      // machine's credential — and the assertion at the end is that it did not want one.
      env: childEnv({
        HOME: home,
        ACCOUNT_ORIGIN: service.origin,
        // A DEAD LOOPBACK: `relaySectionFor` MINTS the workdir's relay section and never dials, and this
        // keeps every address in this rig off a real host.
        RELAY_ORIGIN: "ws://127.0.0.1:9/ws",
      }),
    }, async (child) => {
      // ONE PUMP, into a buffer the messages read synchronously: an assertion message with an `await` in it
      // is evaluated eagerly and settles at EOF, which parks a test forever (tests/AGENT.md).
      let printed = "";
      const decoder = new TextDecoder();
      const reading = (async () => {
        for await (const chunk of child.stdout) printed += decoder.decode(chunk);
      })().catch(() => {});
      function show(): string {
        return "the command said:\n  " + printed.trim().replaceAll("\r", "\n  ") +
          "\nwhat the account service was asked:\n" +
          service.wire.map((l) => "  " + l).join("\n");
      }
      let code: number | null = null;
      const ended = child.status.then((s) => (code = s.code));
      // NO SLEEP, AND NOT A DELAY: the wait is for the command to be over, and 60s is the suite's `until`
      // default — a hang detector, not a criterion.
      await until("`x login` to finish", () => code !== null, () => show(), { timeoutMs: 60_000 });
      await ended;
      await reading;

      assertEquals(code, 0, "the command finished: " + show());
      // THE PRODUCT WORD IS SERVER AND THE PORT IS NAMED (2026-11-10): the id this line reports is the one
      // the server on that port dials as, and a person running two loombots has to be able to see which.
      assertStringIncludes(
        printed,
        "this server (port " + DEFAULT_PORT + ") is now known as",
        show(),
      );
      assertStringIncludes(printed, "renewed", "the lease step ran too: " + show());
      assertEquals(
        service.wire.map((l) => l.split(" ")[1]),
        ["/apis/device/code", "/apis/device/token", "/apis/lease"],
        "the whole conversation happened, in order: " + show(),
      );

      // THE READER loombot ITSELF USES, and the workdir the command was run in: this is the assertion the
      // missing `scope` cannot survive.
      const deps = { scope: workdir, home, origin: service.origin };
      const credential = await readAccount(deps);
      assert(
        credential !== null,
        "the workdir the command ran in holds this stack's credential: " + show(),
      );
      assertEquals(credential.origin, service.origin, "the credential is this stack's");
      assert(credential.session !== "", "and it carries the session the service sealed");
      assert(
        (await readLease(deps)) !== null,
        "the lease the same command renewed is beside it: " + show(),
      );
      // THE INVARIANT THE SCOPE IS FOR: the credential names the device THIS workdir's relay key derives to,
      // so a credential that landed anywhere else cannot pass both of these.
      const section = relayConfigOf({ scope: workdir });
      assert(section !== null, "the command minted this workdir a device key (relay.json)");
      assertEquals(credential.deviceId, await serverId(section.deviceKey, DEFAULT_PORT));
      assertEquals(
        credential.deviceId,
        service.claimed.deviceId,
        "and it is the id the account service was told",
      );
      assertFalse(
        await exists(join(home, ".loom", "account.json")),
        "nothing was written into the HOME: a credential belongs to a workdir, and this " +
          "credential is the workdir's own: " + show(),
      );
    });
  } finally {
    await service.close();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
