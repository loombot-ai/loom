/**
 * **`GET /slots` IS GONE, AND THE ONE FIXED THING IT WAS FIXED FOR IS NOT.**
 *
 * WHAT THE ROUTE WAS. The home page a browser at this machine gets is built HERE, with the account line
 * substituted in (`page_assets.ts` `servedPage`), and `servedPage` tells `accountBlock` whether the request
 * arrived down this machine's relay link - the one thing that keeps the Bind/Unbind form off a PHONE
 * (`account_line.ts`: a phone holds neither credential that could authorise either). The page the EDGE served
 * was the same sketch built at the relay with `#account` EMPTY, and the carried client filled it with
 * `fetch("/slots")` over its own tunnel (`client/remote.js` `fillPageSlots`). THAT PAGE, the artifact it came
 * from and the service worker its request rode are ONE RETIREMENT (2026-10-17, `relay_migration_test.ts`), so
 * the route that existed for its two holes has no consumer left and is not answered any more.
 *
 * WHAT SURVIVES, AND WHAT THIS TEST PINS. The DOCUMENT route: loombot's own page is served to a browser at the
 * machine and - through the tunnel - to a phone, and `onRelay` still decides which branch of the account line
 * that reader gets. That is the measurement the old route test was built around (MEASURED 2026-10-16: /slots
 * answered BYTE-IDENTICAL markup with and without the mark, both carrying `action="/apis/account/unbind"`, while
 * `GET /` correctly did not), and it is the half that was RIGHT all along.
 *
 * THIS IS A ROUTE TEST, NOT A UNIT TEST, for the reason it always was: the unit half - that `servedPage` and
 * `pageSlots` produce the same two strings - is `tests/loombot_version_test.ts`, and what a request makes of
 * them (a real loombot, a real door, the process's own mark) is only visible here.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { VIA_RELAY_HEADER } from "../loombot/auth.ts";
import { machineId, writeAccount } from "../loombot/account.ts";
import { b64urlEncode } from "../loombot/b64.ts";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { type Door, loopbackDoor } from "../relay/door.ts";
import { AUTH, sessionCookie } from "./authed.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** THE MARK `serve.ts` MINTS AT BOOT AND HANDS TO BOTH THE LINK AND THE ROUTES: the one reading of it is
 * `auth.ts` `viaRelay`. */
const MARK = "slots-boot-secret";
/** A device key, so this machine has an id the credential can name (the relay derives it, `machineId`). */
const KEY = b64urlEncode(new Uint8Array(32).fill(11));
/** THE ACCOUNT THIS MACHINE IS BOUND TO, in the shape the account service mints (`u_` and 16 hex). */
const BOUND_TO = "u_2effbade1a2b3c4d";
/**
 * THE STACK THIS RUN IS ON, which decides WHICH CREDENTIAL FILE is read: `loombot/account.ts` names the file
 * for the origin it belongs to, and the server resolves that origin once, at boot — from `ACCOUNT_ORIGIN` in
 * production, and from `accountAt` here (2026-10-17), because the variable is process-wide and this suite
 * shares one environment between every one of its files.
 * NOBODY DIALS IT - reading a credential is a file read - so a name that resolves nowhere is the right one.
 */
const ORIGIN = "https://account.test";

/** What one request to the running loombot came back with. */
interface Answer {
  readonly status: number;
  readonly body: string;
}

/** The door answered with a body, whichever of `DoorResponse.body`'s two shapes it took. */
async function doorBody(body: AsyncIterable<Uint8Array> | Uint8Array): Promise<string> {
  const decoder = new TextDecoder();
  if (body instanceof Uint8Array) return decoder.decode(body);
  let out = "";
  for await (const chunk of body) out += decoder.decode(chunk);
  return out;
}

/** ONE REQUEST TO `/slots`, TWO WAYS: through this process's own door, and off it. */
function asker(port: number, cookie: string, through: Door) {
  return async (path: string, downTunnel: boolean, accept: string): Promise<Answer> => {
    const headers: Record<string, string> = { host: "127.0.0.1:" + port, accept };
    // THE COOKIE A BROWSER PAIRED WITH THIS MACHINE HOLDS, and ONLY for the browser: a phone has none and
    // never will, which is why the mark has to be the thing that decides (and why passing a cookie on the
    // tunneled half would answer a different question than the one this test asks).
    if (!downTunnel) headers.cookie = cookie;
    const answer = await (downTunnel ? through : loopbackDoor(port))({
      head: { method: "GET", target: path, headers },
      body: new Uint8Array(0),
    });
    return { status: answer.head.status, body: await doorBody(answer.body) };
  };
}

Deno.test("slots: the ROUTE is gone, and the document route still tells a phone from the machine", async () => {
  const root = await scratchDir("loombot_slots_relay_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const reg = new Registry({
    home,
    indexFile: join(home, ".loom", "loombot", "sessions.json"),
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: home,
      provider: "scripted:[]",
      task: "",
      mode: "interactive",
    }),
  });
  // THE STACK IS HANDED TO THE SERVER, not set on the process (2026-10-17): `serveRegistry` takes `accountAt`
  // for it -- the origin it resolves at boot, "resolved ONCE by whoever starts this server" -- which is the
  // seam `home` and `scope` already use. It is a parameter rather than a `Deno.env.set` because this suite runs
  // every FILE in ONE process (`deno test --parallel`: an isolate per file, ONE environment), so a sibling's
  // origin was what this server booted on, and the credential written below then read back as null.
  const server = serveRegistry(reg, 0, {
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    home,
    accountAt: ORIGIN,
    // THE MACHINE IS RELAYED, and the mark is this process's own: exactly what `serve.ts` mints and hands to
    // both the link and the routes. `isOn` says the link is up, so the bound page says so too.
    relay: { isOn: () => true, start: () => Promise.resolve(), stop: () => {}, tunnelMark: MARK },
  });
  const port = (server.addr as Deno.NetAddr).port;
  const cookie = await sessionCookie(home);
  const ask = asker(
    port,
    cookie,
    loopbackDoor(port, { stamp: { name: VIA_RELAY_HEADER, value: MARK } }),
  );
  try {
    // **THE MACHINE IS BOUND**, which is the state the owner's phone was looking at: a credential for the
    // stack this server is on (`loombot/account.ts`). Written AFTER the server is up so boot has nothing to
    // renew and this test dials nothing - the panel reads it per request, which is the point of `accountView`.
    await writeAccount(
      {
        origin: ORIGIN,
        deviceId: await machineId(KEY),
        session: "sealed-session",
        account: BOUND_TO,
      },
      { scope: home, origin: ORIGIN },
    );

    // **THE ROUTE, BOTH WAYS, AND IT IS NOT A 200 EITHER WAY.** Before the retirement both answered the two
    // strings a sketch asks for; now the path reaches no branch at all, which is what a path the daemon does
    // not know gets. THE TUNNELED HALF MATTERS AS MUCH AS THE LOCAL ONE: a page that still asked would be
    // answered by whatever the daemon says to an unknown path, and this is the assertion that says so.
    for (
      const [where, downTunnel] of [["down the tunnel", true], ["at the machine", false]] as const
    ) {
      const gone = await ask("/slots", downTunnel, "application/json");
      assertEquals(
        gone.status,
        404,
        "/slots is answered again " + where + ": " + gone.body.slice(0, 120),
      );
    }

    // **THE HALF THAT SURVIVES**: loombot's own document, to a phone and to a browser at the machine. The mark
    // is what makes the reader a phone, and the account line is where that shows.
    const phone = await ask("/", true, "text/html");
    const local = await ask("/", false, "text/html");
    assertEquals(
      phone.status,
      200,
      "the relaying request is the panel, as the door's stamp always made it",
    );
    assertEquals(local.status, 200, "and so is the one at the machine");
    assertStringIncludes(
      phone.body,
      // THE ROW IS THE MACHINE, A DOT AND THE DOOR (2026-10-29, `account_line.ts` `accountLine`): the old
      // sentence survives as the row's `title`, so this half asserts the LINE IS THERE and the next assertion
      // is which account it named.
      'class="acctrow" id="acctline" title="bound to loom: ',
      "a phone is told this machine is bound to an account",
    );
    assertStringIncludes(phone.body, BOUND_TO, "and which account it is bound to");
    assert(
      !phone.body.includes('action="/apis/account/unbind"'),
      "A PHONE IS NOT OFFERED UNBIND, on its own document as it was not on the edge's copy: it holds neither",
    );
    assert(
      !phone.body.includes("account/bind"),
      "nor the Bind form, for the same reason: binding is a person standing AT this machine.",
    );
    // AND THE SAME REQUEST OFF THE DOOR KEEPS IT: without this half the fix could be "never emit the form",
    // which is a different bug and would be invisible to the assertions above.
    assertStringIncludes(
      local.body,
      'action="/apis/account/unbind"',
      "a browser AT the machine keeps the one control that changes this machine's binding",
    );
    assertStringIncludes(
      local.body,
      'class="acctrow" id="acctline" title="bound to loom: ',
      "and it is the same bound row it always was",
    );
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
