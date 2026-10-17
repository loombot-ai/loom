/**
 * THE DEV STACK, PROVED BY THE FOUR THINGS THE CARD ASKS FOR -- on ONE origin, with no browser.
 *
 * `tools/dev_stack.ts` starts the portal the way production is shaped: one port, host+path routing onto the
 * home page, the account and the relay. What this file checks is that the SHAPE is real and not a drawing of
 * one, using the card's own acceptance criteria:
 *
 *   2. `GET /` is the home page out of `landing/dist`;
 *   3. the relay segment answers, and `GET /d/sw.js` -- the retired remote client's service worker -- is the
 *      relay's own 404 in the relay's own words rather than a script (2026-10-17: the page that registered it
 *      and the worker are one retirement);
 *   4. `POST /device/code` answers 200 with six digits AND a `verification_uri` on THIS origin -- which is the
 *      one-origin claim stated as a fact rather than as a route table: the account built that URL from the
 *      origin it believes it is deployed on, and it named the port a browser typed;
 *   6. (the half no browser is needed for) Sign in with `DEV_LOGIN`, approve the machine on the account's own
 *      form, and the machine is handed a LEASE -- with the cookie set by `/signin` accepted by `/devices`
 *      afterwards, which is the same-origin property three ports would have broken;
 *   5. (the half no browser is needed for) THE TUNNEL CROSSES THE ROUTER AND A REAL DEVICE IS ADMITTED. The
 *      front router bridges the WebSocket upgrade (`bridgeSocket` in the tool) to the relay's `wrangler dev`,
 *      the relay checks the lease against the DEV signing key's public half this stack handed it, and the
 *      socket stays open -- while a device that offers no lease at all is refused, which is the negative half
 *      of the same claim. A phone's socket is admitted over the same bridge, and the frame the relay sends
 *      the device when a browser joins arrives, so what is proved is a tunnel and not two handshakes;
 *   5b. and the MECHANISM criterion 5 rests on, asserted without a browser: the client script the relay serves
 *      reads the account's origin from the page it is running on (`accountAt` in the built bundle), which is
 *      what makes a local browser see the account's real answer instead of a CORS refusal.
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
 * WHAT IT DOES NOT PROVE: A REAL BROWSER'S CONSOLE. Criterion 5 names a browser, and that half was measured by
 * hand over CDP against this same stack -- the console, `loomRemote.state` and `why`, and a signed-in page
 * holding the tunnel -- and is written up in `tools/DEV_STACK.md`. What a Deno test can assert about a browser
 * is asserted here instead; the browser's own reading is not, and claiming otherwise would be the exact
 * mistake this card is about. A deploy, TLS, DNS and routes are not proved either.
 */
import { assert, assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import {
  admissionProtocols,
  admissionToken,
  clientLeaseProtocols,
  deviceIdOfKey,
} from "../relay/admission.ts";
import { signClientLease, signLease } from "../relay/lease_issue.ts";
import { decodePeerControl, RELAY_SUBPROTOCOL } from "../relay/protocol.ts";
import { accountCandidates, devLeaseKeyPath } from "../tools/dev_stack.ts";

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

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

interface Dialed {
  readonly opened: boolean;
  readonly protocol: string;
  readonly why: string;
  state(): number;
  /** The next message the far end sent, or null when none came within `ms`. */
  next(ms: number): Promise<string | null>;
  stop(): void;
}

/**
 * ONE SOCKET THROUGH THE STACK'S OWN ORIGIN, dialled the way loomd or a phone dials it: the credential
 * travels in the subprotocol list (`Sec-WebSocket-Protocol` is a header a browser cannot set, which is why
 * the token travels there at all), and the 101 is read back.
 *
 * A REFUSED HANDSHAKE ARRIVES AS A SOCKET THAT NEVER OPENS. That is worth saying because it is the shape of
 * the assertion below: the router answers a relay's refusal with an HTTP 502 and never upgrades, so `opened`
 * is false and no close code is involved -- Deno's WebSocket client does not hand back the status of an
 * answer that was not a 101.
 */
function dial(origin: string, path: string, protocols: readonly string[]): Promise<Dialed> {
  const socket = new WebSocket(origin.replace(/^http/, "ws") + "/d/" + path, [...protocols]);
  const messages: string[] = [];
  let closed = -1;
  let woke: (() => void) | null = null;
  const settled = Promise.withResolvers<boolean>();
  const wake = (): void => {
    const waiting = woke;
    woke = null;
    waiting?.();
  };
  socket.onopen = () => settled.resolve(true);
  socket.onerror = () => settled.resolve(false);
  socket.onmessage = (event: MessageEvent) => {
    messages.push(typeof event.data === "string" ? event.data : "[a binary frame]");
    wake();
  };
  socket.onclose = (event: CloseEvent) => {
    closed = event.code;
    wake();
    settled.resolve(false);
  };
  return settled.promise.then((opened) => ({
    opened,
    protocol: socket.protocol,
    why: opened
      ? ""
      : "the handshake was refused, or the socket closed at once (code " + closed + ")",
    state: () => socket.readyState,
    next: async (ms: number) => {
      const deadline = Date.now() + ms;
      while (messages.length === 0 && Date.now() < deadline) {
        const left = Math.max(1, deadline - Date.now());
        await new Promise<void>((done) => {
          woke = done;
          setTimeout(done, left);
        });
      }
      return messages.shift() ?? null;
    },
    stop: () => {
      try {
        socket.close(1000);
      } catch {
        // Already gone: that is what was wanted.
      }
    },
  }));
}

Deno.test({
  name:
    "the dev stack: one origin, the home page, the service worker, six digits, a lease, and a live tunnel",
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
        "criterion 3: the relay segment is up, and the retired client path is its OWN 404",
        async () => {
          // WHAT THIS WAS: `GET /d/sw.js` was the remote client's service worker, as JavaScript, with
          // `Service-Worker-Allowed: /` and `no-cache` -- the three headers a scope-`/` registration needs.
          // The page that registered it, and the worker, are one retirement (2026-10-17), so what this
          // criterion can prove now is the other half of the same fact: the RELAY answers that path, in the
          // relay's own words, and serves no script there. It is still a fact about the relay segment of
          // this stack and not about the front router, which is the segment it exists to exercise.
          const answer = await fetch(stack.origin + "/d/sw.js");
          assertEquals(answer.status, 404);
          assertStringIncludes(await answer.text(), "this relay routes by device id");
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
      await t.step(
        "criterion 5's tunnel, without a browser: a real device is ADMITTED and stays connected",
        async () => {
          // THE KEY THE ACCOUNT SIGNS WITH, read from the one place this stack keeps it: the relay in this run
          // was handed its PUBLIC half as a var, so a lease signed here is one the relay accepts. That is the
          // whole of "a device is really admitted" -- not a flag on the stack, but the signature production
          // checks (`relay/lease.ts` `verifyLease`).
          const signing = JSON.parse(await Deno.readTextFile(devLeaseKeyPath())) as JsonWebKey;
          const deviceKey = crypto.getRandomValues(new Uint8Array(32));
          const deviceId = await deviceIdOfKey(deviceKey);
          const token = await admissionToken(deviceKey);
          const lease = await signLease(signing, {
            account: "devstacktest",
            deviceId,
            exp: Date.now() + 3_600_000,
          });

          // A STRANGER FIRST, and this is the check that says the lease is really being VERIFIED: a device
          // with a real token for its own id and NO lease is refused. Without the public half in the relay
          // EVERY device would be refused; with no verification at all EVERY device would be admitted -- and
          // only the pair of checks in this step tells those two failures apart from success.
          const strangerKey = crypto.getRandomValues(new Uint8Array(32));
          const stranger = await dial(
            stack.origin,
            (await deviceIdOfKey(strangerKey)) + "/device",
            admissionProtocols(await admissionToken(strangerKey)),
          );
          assert(!stranger.opened, "a device that offered no lease at all was admitted");

          // THE DEVICE, on the relay's own door, with its token AND its lease in the subprotocol list.
          const device = await dial(
            stack.origin,
            deviceId + "/device",
            admissionProtocols(token, lease),
          );
          assert(
            device.opened,
            "the relay refused the device's socket: " + device.why + "\n" + stack.stderr(),
          );
          // AND THE 101 NAMES THE WIRE: the subprotocol the bridge had to echo, because a client that offered
          // subprotocols fails the handshake when the answer names none (`relay/worker/object.ts`).
          assertEquals(device.protocol, RELAY_SUBPROTOCOL);

          // A PHONE'S DOOR IS THE SAME SOCKET, on the relay's other role, admitted by a client lease the same
          // key signed. The device hears about it -- which is the frame this step waits for below.
          const phone = await dial(
            stack.origin,
            deviceId + "/panel",
            clientLeaseProtocols(
              await signClientLease(signing, {
                account: "devstacktest",
                deviceId,
                exp: Date.now() + 600_000,
              }),
            ),
          );
          assert(
            phone.opened,
            "the relay refused the phone's socket: " + phone.why + "\n" + stack.stderr(),
          );
          assertEquals(phone.protocol, RELAY_SUBPROTOCOL);

          // A MESSAGE CROSSED THE BRIDGE, so what is proved is a tunnel rather than two handshakes: a browser
          // joining is announced to the device (`object.ts` `tell(device, "join", peerId)`), and that
          // announcement is a frame the bridge had to carry device-ward, decoded here by the protocol's own
          // reader.
          const told = await device.next(5_000);
          assertEquals(
            decodePeerControl(told ?? "")?.peer,
            "join",
            "the device was never told the phone joined; what it got was " + JSON.stringify(told),
          );

          // AND IT STAYS CONNECTED. The relay replaces a device that redials and hangs up on one whose socket
          // dies, so "still open a couple of seconds later" is the fact the criterion asks for -- and also the
          // point at which a bridge that dropped an idle socket would show up.
          await sleep(2_500);
          assertEquals(device.state(), WebSocket.OPEN, "the device's socket did not stay open");
          assertEquals(phone.state(), WebSocket.OPEN, "the phone's socket did not stay open");

          stranger.stop();
          device.stop();
          phone.stop();
        },
      );

      await t.step(
        "criterion 5's mechanism: the client a browser is served asks the account on ITS OWN origin",
        async () => {
          // THE PAGE, THROUGH THIS ORIGIN, and the script the page names. The client's account calls read the
          // origin from the page (`accountAt` in the built bundle) instead of a constant pinned to
          // `https://loombot.ai`, and that one difference is the whole of what this card is about: on a second
          // origin the call is cross-origin, the answer is a CORS refusal, and `loomRemote.why` says `Failed to
          // fetch` instead of what the account actually answered.
          const deviceId = "0".repeat(32);
          const at = stack.origin + "/d/" + deviceId + "/";
          const document = await fetch(at);
          assertEquals(document.status, 200);
          const named = [...(await document.text()).matchAll(/<script[^>]*src="([^"]+)"/g)]
            .map((found) => found[1]);
          assert(named.length > 0, "the client's document names no script at all");
          // A BROWSER RESOLVES THE SCRIPT AGAINST THE DOCUMENT, and the edge serves the client's files one
          // device prefix down, so both shapes are tried rather than assumed.
          const sources = named.flatMap((src) =>
            src.startsWith("/")
              ? [stack.origin + "/d/" + deviceId + src, stack.origin + src]
              : [new URL(src, at).href]
          );
          let reads = "";
          for (const source of sources) {
            const answer = await fetch(source);
            if (!answer.ok) continue;
            const script = await answer.text();
            if (script.includes("accountAt()") && script.includes("location.origin")) {
              reads = source;
              break;
            }
          }
          assert(
            reads !== "",
            "none of " + sources.join(" | ") + " reads the account's origin from the page itself",
          );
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
