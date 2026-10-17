/**
 * **`/slots` HAS TO KNOW WHAT `/` KNOWS: WHETHER THE REQUEST CAME DOWN THE RELAY LINK.**
 *
 * The home page a browser at this machine gets is built HERE, with the account line substituted in
 * (`page_assets.ts` `servedPage`), and `servedPage` tells `accountBlock` whether the request arrived down this
 * machine's relay link - which is the one thing that keeps the Bind/Unbind form off a PHONE (`account_line.ts`:
 * a phone holds neither credential that could authorise either). A phone never displays that document: the
 * edge serves its own copy of the same sketch with `#account` EMPTY, and the client the phone downloaded does
 * `fetch("/slots")` over its own tunnel and writes the answer into `#account`. So `/slots` is the ROUTE the
 * phone's account line actually comes from, and it was answering the MACHINE's slot for both callers.
 *
 * THIS IS A ROUTE TEST, NOT A UNIT TEST, and it is here because the unit test could not see the defect:
 * `accountBlock(SIGNED_IN, true)` has always been right, and `grep -rn onRelay tests/` was EMPTY. What is
 * pinned below is the whole decision as a request makes it - a real loomd, a real door, the process's own mark
 * - with the control being THE SAME REQUEST OFF THE DOOR, which is every browser this machine has ever served.
 *
 * MEASURED 2026-10-16, on the commit before the fix: the two answers were BYTE-IDENTICAL, both carrying
 * `action="/account/unbind"`, while `GET /` with the mark correctly did not.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { VIA_RELAY_HEADER } from "../loomd/auth.ts";
import { machineId, writeAccount } from "../loomd/account.ts";
import { b64urlEncode } from "../loomd/b64.ts";
import { Registry } from "../loomd/registry.ts";
import { serveRegistry } from "../loomd/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { type Door, loopbackDoor } from "../relay/door.ts";
import { AUTH, sessionCookie } from "./authed.ts";

/** THE MARK `serve.ts` MINTS AT BOOT AND HANDS TO BOTH THE LINK AND THE ROUTES: the one reading of it is
 * `auth.ts` `viaRelay`. */
const MARK = "slots-boot-secret";
/** A device key, so this machine has an id the credential can name (the relay derives it, `machineId`). */
const KEY = b64urlEncode(new Uint8Array(32).fill(11));
/** THE ACCOUNT THIS MACHINE IS BOUND TO, in the shape the account service mints (`u_` and 16 hex). */
const BOUND_TO = "u_2effbade1a2b3c4d";
/**
 * THE STACK THIS RUN IS ON, which decides WHICH CREDENTIAL FILE is read: `loomd/account.ts` names the file
 * for the origin it belongs to, and the server resolves that origin once, at boot — from `ACCOUNT_ORIGIN` in
 * production, and from `accountAt` here (2026-10-17), because the variable is process-wide and this suite
 * shares one environment between every one of its files.
 * NOBODY DIALS IT - reading a credential is a file read - so a name that resolves nowhere is the right one.
 */
const ORIGIN = "https://account.test";

/** What one request to the running loomd came back with. */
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

Deno.test("slots: a request down the tunnel is answered for a PHONE, and the same one at the machine is not", async () => {
  const root = await Deno.makeTempDir({ prefix: "loomd_slots_relay_" });
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const reg = new Registry({
    home,
    indexFile: join(home, ".loom", "loomd", "sessions.json"),
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: home,
      provider: "scripted:[]",
      task: "",
      mode: "interactive",
    }),
  });
  // THE STACK IS HANDED TO THE SERVER, not set on the process (2026-10-17): `serveRegistry` takes `accountAt`
  // for it — the origin it resolves at boot, "resolved ONCE by whoever starts this server" — which is the seam
  // `home` and `scope` already use. It is a parameter rather than a `Deno.env.set` because this suite runs
  // every FILE in ONE process (`deno test --parallel`: an isolate per file, ONE environment), so a sibling's
  // origin was what this server booted on, and the credential written below then read back as null.
  const server = serveRegistry(reg, 0, {
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    home,
    accountAt: ORIGIN,
    // THE MACHINE IS RELAYED, and the mark is this process's own: exactly what `serve.ts` mints and hands
    // to both the link and the routes. `isOn` says the link is up, so the bound page says so too.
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
    // stack this server is on (`loomd/account.ts`). Written AFTER the server is up so boot has nothing to
    // renew and this test dials nothing - the panel reads it per request, which is the point of `accountView`.
    await writeAccount(
      {
        origin: ORIGIN,
        deviceId: await machineId(KEY),
        session: "sealed-session",
        account: BOUND_TO,
      },
      { home, origin: ORIGIN },
    );

    const phone = await ask("/slots", true, "application/json");
    const local = await ask("/slots", false, "application/json");
    assertEquals(phone.status, 200, "the route answers a phone");
    assertEquals(local.status, 200, "and a browser at this machine");
    const slots = JSON.parse(phone.body) as { workdir: string | null; account: string };
    assertEquals(
      slots.workdir,
      home,
      "this IS the slots answer: the directory it names is this machine's",
    );
    // THE FACT STAYS. A phone is told this machine is bound, and to whom - that is how a person sees remote
    // access is on - and what it must not be handed is a control it cannot meaningfully post.
    assertStringIncludes(
      slots.account,
      "bound to loom",
      "a phone is told this machine is bound: " + slots.account,
    );
    assertStringIncludes(
      slots.account,
      BOUND_TO,
      "and which account it is bound to: " + slots.account,
    );
    assert(
      !slots.account.includes('action="/account/unbind"'),
      "A PHONE IS NOT OFFERED UNBIND. It holds neither the account session nor this machine's key, so the " +
        "button is an action offered on a premise this worker cannot check - and it was on the owner's phone: " +
        slots.account,
    );
    assert(
      !slots.account.includes("account/bind"),
      "nor the Bind form, for the same reason: binding is a person standing AT this machine: " +
        slots.account,
    );

    // **THE SAME REQUEST OFF THE DOOR** - every browser this machine has ever served, which is what `onRelay`
    // must be false for. Without this half the fix could be "never emit the form", which is a different bug.
    // THE MARKUP ARRIVES INSIDE JSON, so its own quotes are escaped on the wire: the check reads the
    // field, not the envelope.
    const localSlots = JSON.parse(local.body) as { workdir: string | null; account: string };
    assertStringIncludes(
      localSlots.account,
      'action="/account/unbind"',
      "a browser AT the machine keeps the one control that changes this machine's binding: " +
        localSlots.account,
    );
    assertStringIncludes(
      localSlots.account,
      "bound to loom",
      "and it is the same bound line it always was: " + localSlots.account,
    );

    // AND THE EDGE'S SLOT IS EXACTLY WHAT THIS MACHINE'S OWN PAGE SAYS TO A PHONE - one function, one answer
    // (`page_assets.ts` `pageSlots`), which is the whole reason `/slots` exists. The mark decides both.
    const page = await ask("/", true, "text/html");
    assertEquals(
      page.status,
      200,
      "the relaying request is the panel, as the door's stamp always made it",
    );
    assertStringIncludes(
      page.body,
      slots.account,
      "the phone's own document carries the very markup this route hands the edge",
    );
    assert(
      !page.body.includes('action="/account/unbind"'),
      "and no Unbind form is anywhere in the page a phone is served",
    );
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});
