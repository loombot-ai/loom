/**
 * THE DEV STACK, PROVED BY THE FOUR THINGS THE CARD ASKS FOR -- on ONE origin, with no browser.
 *
 * `tools/dev_stack.ts` starts the portal the way production is shaped: one port, host+path routing onto the
 * home page, the account and the relay. What this file checks is that the SHAPE is real and not a drawing of
 * one, using the card's own acceptance criteria:
 *
 *   2. `GET /` is the home page out of `landing/dist`;
 *   3. `GET /d/sw.js` is the remote client's service worker, as JavaScript, with `Service-Worker-Allowed: /`
 *      and `no-cache` -- the three headers that only work when the script is served from the origin the page
 *      is on;
 *   4. `POST /device/code` answers 200 with six digits AND a `verification_uri` on THIS origin -- which is the
 *      one-origin claim stated as a fact rather than as a route table: the account built that URL from the
 *      origin it believes it is deployed on, and it named the port a browser typed;
 *   6. (the half no browser is needed for) Sign in with `DEV_LOGIN`, approve the machine on the account's own
 *      form, and the machine is handed a LEASE -- with the cookie set by `/signin` accepted by `/devices`
 *      afterwards, which is the same-origin property three ports would have broken.
 *
 * WHAT IT NEEDS, AND WHY IT IS NOT IN THE DEFAULT SUITE. It starts `wrangler dev` twice (one of them against
 * Cloudflare, against the DEV D1), so it is opt-in exactly the way `tests/live/` is: nothing here runs because
 * a prerequisite happens to exist on somebody's machine -- Xiaohu, 2026-10-13: "normally they do not run".
 *
 *     deno task devstack:test                 # the delivered default: the account on Cloudflare's DEV D1
 *     DEV_STACK_MODE=local deno task devstack:test   # the same four, offline, everything emulated
 *
 * WHEN A PREREQUISITE IS MISSING THE TEST REPORTS `ignored` AND SAYS WHY ON STDERR -- a skip nobody can read
 * is a test that looks green because it never ran.
 *
 * WHAT IT DOES NOT PROVE: a real browser (criterion 5 -- a console with no CORS in it needs Chrome or Safari,
 * and the front router does not proxy WebSocket upgrades), a deploy, TLS, DNS or a route.
 */
import { assert, assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import { accountCandidates } from "../tools/dev_stack.ts";

const REPO = decodeURIComponent(new URL("../", import.meta.url).pathname).replace(/\/$/, "");

async function exists(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(path)).isFile;
  } catch {
    return false;
  }
}

async function haveWrangler(): Promise<boolean> {
  const named = Deno.env.get("WRANGLER");
  if (named !== undefined && named !== "" && await exists(named)) return true;
  for (const dir of (Deno.env.get("PATH") ?? "").split(":")) {
    if (dir !== "" && await exists(dir + "/wrangler")) return true;
  }
  return false;
}

async function skipReason(): Promise<string> {
  if (Deno.env.get("LOOM_DEV_STACK") !== "1") {
    return "set LOOM_DEV_STACK=1 (or run `deno task devstack:test`): this test starts wrangler dev twice and, " +
      "by default, runs the account against the REAL DEV D1 on Cloudflare";
  }
  if (!(await haveWrangler())) return "no wrangler on PATH (or set WRANGLER=<path>)";
  const account = (await Promise.all(
    accountCandidates().map(async (dir) => {
      const ok = await exists(dir + "/wrangler.toml") && await exists(dir + "/src/index.ts");
      return ok ? dir : null;
    }),
  )).find((dir) => dir !== null);
  if (account === undefined) {
    return "no account checkout found in " + accountCandidates().join(" | ") +
      " (pass LOOM_ACCOUNT_DIR, or clone loom-hq beside loom)";
  }
  if (!(await exists(REPO + "/landing/dist/index.html"))) {
    return "no home page at " + REPO +
      "/landing/dist -- build it with `deno run -A landing/build.ts`";
  }
  return "";
}

const why = await skipReason();
if (why !== "") console.error("dev_stack_test: SKIPPED -- " + why);

interface Stack {
  readonly origin: string;
  readonly ready: Record<string, unknown>;
  readonly child: Deno.ChildProcess;
  /** Everything the stack said on stderr, for a failure message that says more than "expected 200, got 502". */
  stderr(): string;
  stop(): Promise<void>;
}

/** The command as a person runs it, with `--json` so this file reads one line instead of a banner. */
async function startStack(): Promise<Stack> {
  const args = ["run", "-A", "tools/dev_stack.ts", "--port", "auto", "--json"];
  if (Deno.env.get("DEV_STACK_MODE") === "local") args.push("--local");
  const child = new Deno.Command(Deno.execPath(), {
    args,
    cwd: REPO,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();

  let said = "";
  const spy = (async () => {
    for await (const chunk of child.stderr) said += new TextDecoder().decode(chunk);
  })();

  const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  const deadline = Date.now() + 240_000;
  let ready: Record<string, unknown> | null = null;
  while (ready === null && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) {
      await spy;
      throw new Error("the dev stack exited before it was ready:\n" + said);
    }
    buffer += value;
    const line = buffer.split("\n").find((candidate) => candidate.includes('"event":"ready"'));
    if (line !== undefined) ready = JSON.parse(line) as Record<string, unknown>;
  }
  if (ready === null) {
    child.kill("SIGTERM");
    await child.status;
    throw new Error("the dev stack was not ready within 240s:\n" + said);
  }
  // KEEP READING, or the tool's next line has nowhere to go and the process stops writing.
  (async () => {
    try {
      for await (const _ of child.stdout) { /* drained on purpose */ }
    } catch {
      // The pipe closes when the process does; that is the ordinary end of this loop.
    }
  })();

  return {
    origin: String(ready.origin),
    ready,
    child,
    stderr: () => said,
    stop: async () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Already gone; the status below is what settles it either way.
      }
      const impatient = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Same again.
        }
      }, 30_000);
      await child.status;
      clearTimeout(impatient);
      await spy;
    },
  };
}

function sixDigits(value: string): boolean {
  return /^\d{6}$/.test(value);
}

Deno.test({
  name:
    "the dev stack: one origin, the home page, the remote client's service worker, six digits, and a lease",
  ignore: why !== "",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async (t) => {
    const stack = await startStack();
    try {
      // ONE ORIGIN, AND IT IS THE ONE THE TOOL PRINTED. Every URL below is built from it and nothing else --
      // there is no second port in this file to fall back to.
      await t.step(
        "criterion 1: one address, one process, and every segment on that address",
        () => {
          assertMatch(stack.origin, /^http:\/\/localhost:\d+$/);
          assertEquals(
            stack.ready["account"],
            Deno.env.get("DEV_STACK_MODE") === "local" ? "local" : "remote",
          );
          assertStringIncludes(String(stack.ready["dev-d1"]), "-dev");
        },
      );

      await t.step("criterion 2: GET / is the home page out of landing/dist", async () => {
        const answer = await fetch(stack.origin + "/");
        assertEquals(answer.status, 200);
        assertStringIncludes(answer.headers.get("content-type") ?? "", "text/html");
        const page = await answer.text();
        // The page's own title, read from the file that was frozen from the app: a 200 with the wrong bytes
        // would be another page answering.
        const onDisk = await Deno.readTextFile(REPO + "/landing/dist/index.html");
        const title = onDisk.match(/<title>([^<]*)<\/title>/)?.[1] ?? "";
        assert(title !== "", "landing/dist/index.html has no title to look for");
        assertStringIncludes(page, title);
        assertStringIncludes(
          page,
          "/account",
          "the home page's nav does not name the account's own path",
        );
      });

      await t.step(
        "criterion 3: GET /d/sw.js is served by the relay, with the three headers",
        async () => {
          const answer = await fetch(stack.origin + "/d/sw.js");
          assertEquals(answer.status, 200);
          assertEquals(answer.headers.get("content-type"), "text/javascript; charset=utf-8");
          assertEquals(answer.headers.get("service-worker-allowed"), "/");
          assertStringIncludes(answer.headers.get("cache-control") ?? "", "no-cache");
          const source = await answer.text();
          assert(
            source.length > 1000,
            "the service worker is suspiciously small: " + source.length + " bytes",
          );
          // AND IT IS THE RELAY'S OWN FILE, not a copy this stack keeps: the same bytes the worker ships.
          const onDisk = await Deno.readTextFile(REPO + "/relay/worker/assets/d/sw.js");
          assertEquals(source, onDisk);
        },
      );

      await t.step(
        "criterion 4: POST /device/code mints six digits, and names THIS origin",
        async () => {
          const deviceId = [...crypto.getRandomValues(new Uint8Array(16))]
            .map((byte) => byte.toString(16).padStart(2, "0")).join("");
          const answer = await fetch(stack.origin + "/device/code", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name: "dev stack test",
              deviceId,
              // THE TWO CLAIMS A MACHINE MAKES (`apps/loom-account/src/capabilities.ts`): an account refuses to
              // bind a machine that cannot run the client the edge serves, so a rig that sent neither would be
              // refused at the approval step -- which is the honest outcome, not a bug in the stack.
              protocol: 1,
              capabilities: ["chat.turn", "settings.provider"],
            }),
          });
          assertEquals(answer.status, 200);
          const body = await answer.json() as Record<string, unknown>;
          assert(
            sixDigits(String(body.user_code)),
            "user_code is not six digits: " + body.user_code,
          );
          assertMatch(String(body.device_code), /^[0-9a-f]{16,}$/);
          // THE ONE-ORIGIN CLAIM, IN THE ACCOUNT'S OWN WORDS: this URL was built by the worker from the origin it
          // is running as, so a port of its own here would mean this is not one origin after all.
          assertEquals(body.verification_uri, stack.origin + "/device");
          assertEquals(body.interval, 5);
        },
      );

      await t.step(
        "criterion 6, without a browser: sign in, approve, and the machine gets a lease",
        async () => {
          const name = "devstacktest";
          // THE PAGE'S OWN DOOR, WITH `redirect: "manual"`. `/signin?as=<name>` answers 303 to /account carrying
          // the cookie (the account's own `settled()`: a 200 becomes `seeOther(ACCOUNT_PATH, setCookies(answer))`),
          // and a fetch that FOLLOWED that redirect would have thrown the Set-Cookie away -- which is the whole
          // difference between a client and a browser.
          const signIn = await fetch(stack.origin + "/signin?as=" + name, { redirect: "manual" });
          assertEquals(signIn.status, 303);
          // A RELATIVE Location, and it is the shape to expect: the browser resolves it against the origin the
          // request went to, which is THIS origin -- so the redirect lands on this port and not on a second one.
          assertEquals(signIn.headers.get("location"), "/account");
          const cookie = signIn.headers.getSetCookie().map((one) => one.split(";")[0]).join("; ");
          assertStringIncludes(cookie, "loom_acct=");

          // AND THE ROUTE BEHIND IT, WHICH SAYS WHICH ORIGIN IT BELIEVES IT IS DEPLOYED ON -- the third place
          // the one-origin claim is visible, and the one a machine is handed.
          const who = await (await fetch(stack.origin + "/auth/dev?as=" + name))
            .json() as Record<string, unknown>;
          assertEquals(who.identity, "dev:" + name);
          assertEquals(who.origin, stack.origin);
          assertEquals(who.entitled, true);

          const deviceId = [...crypto.getRandomValues(new Uint8Array(16))]
            .map((byte) => byte.toString(16).padStart(2, "0")).join("");
          const asked = await fetch(stack.origin + "/device/code", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name: "dev stack test walk",
              deviceId,
              protocol: 1,
              capabilities: ["chat.turn", "settings.provider"],
            }),
          });
          const minted = await asked.json() as Record<string, string>;

          // THE PAGE, WITH THE COOKIE, ON THE SAME ORIGIN: the code the machine printed is prefilled here.
          const page = await fetch(stack.origin + "/device?user_code=" + minted.user_code, {
            headers: { cookie },
          });
          assertEquals(page.status, 200);
          assertStringIncludes(await page.text(), minted.user_code);

          // THE PAGE'S OWN FORM, form-encoded, which is what a browser sends -- and it answers 303 to a URL on
          // THIS origin, which is the second place the one-origin claim is visible.
          const approved = await fetch(stack.origin + "/account/device/approve", {
            method: "POST",
            redirect: "manual",
            headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
            body: "user_code=" + minted.user_code,
          });
          assertEquals(approved.status, 303);
          assertEquals(approved.headers.get("location"), "/account");

          const polled = await fetch(stack.origin + "/device/token", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ device_code: minted.device_code }),
          });
          assertEquals(polled.status, 200);
          const session = await polled.json() as Record<string, string>;
          assertEquals(session.device_id, deviceId);

          const lease = await fetch(stack.origin + "/lease", {
            method: "POST",
            headers: {
              authorization: "Bearer " + session.device_token,
              "content-type": "application/json",
            },
            body: "{}",
          });
          assertEquals(lease.status, 200);
          const signed = await lease.json() as Record<string, unknown>;
          assertStringIncludes(String(signed.lease), "loom-lease.v1.");
          assertEquals(signed.deviceId, deviceId);

          // THE SAME-ORIGIN PROOF, STATED AS THE THING THAT WOULD BREAK: the cookie `/signin` set is accepted by
          // a DIFFERENT route later, because it is the same origin -- three ports would have sent nothing here.
          const list = await fetch(stack.origin + "/devices", { headers: { cookie } });
          assertEquals(list.status, 200);
          const devices = await list.json() as { devices: readonly { id: string }[] };
          assert(
            devices.devices.some((device) => device.id === deviceId),
            "the machine that was just approved is not in the account's own list",
          );

          // AND THE PAGE A PERSON SEES, with the cookie a BROWSER was handed on a redirect: the machine is on it.
          const account = await fetch(stack.origin + "/account", { headers: { cookie } });
          assertEquals(account.status, 200);
          assertStringIncludes(await account.text(), "dev stack test walk");
        },
      );
    } catch (error) {
      // A FAILURE HERE IS USUALLY THE STACK'S OWN SENTENCE, and it is on stderr rather than in the assertion.
      throw new Error(
        (error instanceof Error ? error.message : String(error)) +
          "\n--- what the dev stack said ---\n" + stack.stderr(),
      );
    } finally {
      await stack.stop();
    }
  },
});
