// THE DEVICE PANEL, END TO END: what has paired with this machine, what a revocation does, and that it lands
// in the SAME PROCESS with no restart (loom-hq/docs/remote-access.md 7.6 asked for the panel; 7.8 item 6 lists the
// three actions - list, revoke, revoke all - as tests that are not optional).
//
// WHY A FILE OF ITS OWN. The store's own properties are in devices_test.ts (the file, its mode, its
// fail-closed reading) and the door's are in pairing_enroll_test.ts. THIS file is about the half that did not
// exist until 2026-10-06: the three routes and the section that reaches them. Every claim here is about a REAL
// SERVER answering a real request, because the ones that matter cannot be proved from a store:
//
//   1. NO SESSION MEANS REFUSAL - for the list and for both writes. A revocation surface an unauthenticated
//      caller can reach is a way to empty somebody's device table, a denial of service with no upside.
//   2. A REVOKED DEVICE IS REFUSED WITH NO RESTART, IN THE SAME PROCESS. This is the whole point of the
//      feature: the table is the authority and the guard reads it per request (auth.ts check), so the write IS
//      the answer the next request gets. A test that restarted the server between the revoke and the check
//      would pass for the wrong reason.
//   3. THE RECORD SURVIVES THE REVOCATION - the row stays, marked, because "which devices have there ever
//      been" is the question you ask AFTER a phone is lost (devices.ts).
//
// WOULD BREAK: a route mounted ABOVE the cookie guard in routes.ts (nothing here would be refused); a
// revocation that wrote the file and left this process's own copy alone (the same-process assertion); a route
// that deleted the row instead of stamping revokedAt (the record assertion, and the panel's whole list); a
// section reachable without a session, or one whose words about what revoking is NOT left the served bytes.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { DeviceRepo, devicesPath } from "../loombot/devices.ts";
import { join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { NonceTable, SessionTable } from "../loombot/sessions.ts";
import { b64urlEncode } from "../loombot/b64.ts";
import { noteLoginSuccess, VIA_RELAY_HEADER } from "../loombot/auth.ts";
import type { RelayBox } from "../loombot/routes.ts";
import { PairCode } from "../loombot/pair_code.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { PANEL_JS } from "./page_script.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** ONE DEVICE: a P-256 keypair generated the way the page generates it, and the public half as the wire wants it. */
async function device(): Promise<{ priv: CryptoKey; pub: string }> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  return { priv: pair.privateKey, pub: b64urlEncode(spki) };
}

async function req(base: string, path: string, init: RequestInit = {}) {
  const res = await fetch("http://" + base + path, { redirect: "manual", ...init });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

const post = (value: unknown, cookie?: string) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...(cookie === undefined ? {} : { cookie }) },
  body: JSON.stringify(value),
});

/** What a request authenticated as one device looks like. */
const bearer = (cookie: string) => ({ headers: { cookie } });

/** THE MARK A RELAYED REQUEST CARRIES, which the server above holds as its own (`serve.ts` mints one). */
const MARK = "the-door-s-own-value";

/**
 * What a request from the PHONE'S OWN BROWSER looks like: the door's mark and NO cookie at all - a phone
 * holds no keypair, so it can never present a session and is never `who` for these routes.
 */
const relayed = (w: World, path: string, init: { method?: string; body?: string } = {}) =>
  req(w.base, path, {
    ...init,
    headers: { "content-type": "application/json", [VIA_RELAY_HEADER]: MARK },
  });

type World = {
  base: string;
  codes: PairCode;
  devices: DeviceRepo;
  sessions: SessionTable;
};

/**
 * The relay box a LIVE LINK presents to the routes: nothing dials (the link itself is `loombot/relay.ts`'s
 * subject), and the mark is the value that link's own door stamps on every request it carries.
 */
function relayOn(mark: string): RelayBox {
  return { isOn: () => true, start: () => Promise.resolve(), stop: () => {}, tunnelMark: mark };
}

/**
 * A real server on a real port, with its own HOME, device table and sessions - the harness the door's own
 * tests use, so the two files cannot disagree about what a server is.
 *
 * `opts.mark` GIVES THE SERVER A RELAY LINK (2026-10-13): with it, the routes hold a relay box whose
 * `tunnelMark` is that value, which is what a machine that is dialled into a relay has and what the guard
 * compares (`auth.ts` `viaRelay`). ABSENT, the server is the one every other test has always had: no relay,
 * an empty mark, and no way in but a session.
 */
async function withServer(
  fn: (w: World) => Promise<void>,
  opts: { mark?: string } = {},
): Promise<void> {
  const root = await scratchDir("loombot_devpanel_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const codes = new PairCode();
  const devices = await DeviceRepo.open(devicesPath(home));
  const sessions = new SessionTable();
  const reg = new Registry({
    home,
    sessionOptions: () => ({
      workdir: home,
      provider: "scripted:[]",
      task: "",
      mode: "interactive",
      maxContext: DEFAULT_MAX_CONTEXT,
    }),
  });
  const server = serveRegistry(reg, 0, {
    scope: home,
    hostname: "127.0.0.1",
    pairCodes: codes,
    devices,
    sessions,
    nonces: new NonceTable(),
    ...(opts.mark === undefined ? {} : { relay: relayOn(opts.mark) }),
  });
  const port = (server.addr as Deno.NetAddr).port;
  // THE THROTTLE IS PER PROCESS, and this file provokes refusals: reset it on the way in and on the way out.
  noteLoginSuccess();
  try {
    await fn({ base: "127.0.0.1:" + port, codes, devices, sessions });
  } finally {
    noteLoginSuccess();
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

type Paired = { id: string; cookie: string; label: string };

/** One device through the DOOR (a code from the terminal, a public key, a session) - never by hand. */
async function pair(w: World, label: string): Promise<Paired> {
  const key = await device();
  const live = w.codes.mint();
  const res = await req(w.base, "/pairing/enroll", post({ code: live.code, pub: key.pub, label }));
  assertEquals(res.status, 201, "fixture: enrollment works " + res.body);
  return {
    id: (JSON.parse(res.body) as { device: { id: string } }).device.id,
    cookie: (res.headers.get("set-cookie") ?? "").split(";")[0],
    label,
  };
}

type Row = {
  id: string;
  label: string;
  createdAt: number;
  lastSeenAt: number;
  lastIp?: string;
  revokedAt: number | null;
  live: boolean;
  current: boolean;
};
type ListAnswer = { ok: boolean; devices: Row[]; live: number };
type WriteAnswer = {
  ok: boolean;
  reason?: string;
  revoked?: number;
  sessions?: number;
  you?: boolean;
  state?: ListAnswer;
};

/** GET /apis/devices, with the BODY beside the parsed answer: an assertion about what is NOT in a JSON answer needs
 *  the bytes, because a parse has already forgotten them. */
async function list(
  w: World,
  cookie: string,
): Promise<{ status: number; body: string; json: ListAnswer }> {
  const res = await req(w.base, "/apis/devices", bearer(cookie));
  return { status: res.status, body: res.body, json: JSON.parse(res.body) as ListAnswer };
}
async function write(
  w: World,
  path: string,
  value: unknown,
  cookie: string,
): Promise<{ status: number; json: WriteAnswer }> {
  const res = await req(w.base, path, post(value, cookie));
  return { status: res.status, json: JSON.parse(res.body) as WriteAnswer };
}
/** The row for one device, or a failure that names what was there instead. */
function rowOf(answer: ListAnswer, id: string): Row {
  const found = answer.devices.find((r) => r.id === id);
  if (found === undefined) {
    throw new Error("no row for " + id + " in " + JSON.stringify(answer.devices));
  }
  return found;
}

Deno.test("devices: with NO session the list and both revokes are refused, and a browser is sent to the door", async () => {
  await withServer(async (w) => {
    // THE LIST, from a JSON client: the plain 401 everything unauthenticated gets.
    assertEquals((await req(w.base, "/apis/devices")).status, 401, "the list is not public");
    // AND A BROWSER GETS THE DOOR rather than a 401 it cannot act on (the guard, wantsHtml).
    const browser = await req(w.base, "/apis/devices", { headers: { accept: "text/html" } });
    assertEquals(browser.status, 303, "a browser is redirected");
    assertStringIncludes(browser.headers.get("location") ?? "", "/pairing", "to the one way in");
    // THE TWO WRITES, which are the ones that would matter to an attacker: emptying this machine's device
    // table would need no credential and no rate limit.
    for (const path of ["/apis/devices/revoke", "/apis/devices/revoke-all"]) {
      assertEquals(
        (await req(w.base, path, post({ id: "anything" }))).status,
        401,
        path + " is refused without a session",
      );
    }
    // AND NOTHING WAS WRITTEN BY ANY OF IT.
    assertEquals(w.devices.list().length, 0, "the table is untouched");
  });
});

Deno.test("devices: a paired device is listed with what identifies it, and the row asking is marked", async () => {
  await withServer(async (w) => {
    const phone = await pair(w, "iPhone · Safari");
    const laptop = await pair(w, "Mac · Safari");
    const got = await list(w, laptop.cookie);
    assertEquals(got.status, 200, "a paired device may read the panel");
    assertEquals(got.json.devices.length, 2, "BOTH devices, in one answer");
    assertEquals(got.json.live, 2, "and both are live");
    // THE ROW THAT IS MAKING THIS REQUEST - 7.6's "which one is making the request", and the one fact a
    // boolean guard answer could not carry (auth.ts deviceOf).
    assertEquals(rowOf(got.json, laptop.id).current, true, "the asking device is marked");
    assertEquals(rowOf(got.json, phone.id).current, false, "and the other one is not");
    // WHAT IDENTIFIES IT: the label the door gave it, when it was paired, when it was last heard from, and the
    // address it was seen from (7.6's four fields).
    const theirs = rowOf(got.json, phone.id);
    assertEquals(theirs.label, "iPhone · Safari");
    assertEquals(typeof theirs.createdAt, "number");
    assertEquals(typeof theirs.lastSeenAt, "number");
    assertEquals(
      theirs.lastIp,
      "127.0.0.1",
      "the address is still recorded, and drawn nowhere (see the panel test)",
    );
    assertEquals(theirs.revokedAt, null, "nothing is revoked yet");
    assertEquals(theirs.live, true);
    // AND NO CREDENTIAL TRAVELS, not even the public half: devices.ts states that the FILE holds no secret,
    // and this is the same property one layer out (asserted as BYTES, because a parse forgets).
    assert(!got.body.includes('"pub"'), "the public key is not in the answer either: " + got.body);
    assert(!got.body.includes('"key"'), "and neither is anything called a key");
  });
});

Deno.test("devices: revoking ONE is immediate - the SAME process refuses it, with no restart", async () => {
  await withServer(async (w) => {
    const laptop = await pair(w, "the laptop in your hand");
    const lost = await pair(w, "the phone that was lost");
    // IT WORKS TO BEGIN WITH, which is what makes the refusal afterwards mean something.
    assertEquals(
      (await req(w.base, "/", bearer(lost.cookie))).status,
      200,
      "the phone is let in now",
    );

    const done = await write(w, "/apis/devices/revoke", { id: lost.id }, laptop.cookie);
    assertEquals(done.status, 200, JSON.stringify(done.json));
    assertEquals(done.json.ok, true);
    assertEquals(done.json.revoked, 1);
    assertEquals(done.json.you, false, "somebody else's device was revoked");
    assertEquals(done.json.state?.live, 1, "one device left, and the answer carries the new list");

    // **THE SAME PROCESS, NO RESTART.** This is the server that answered the revocation, and its guard reads
    // the table per request - so the write IS the refusal (auth.ts check -> devices.live).
    assertEquals(
      (await req(w.base, "/", bearer(lost.cookie))).status,
      401,
      "the revoked device's session is refused by the same process",
    );
    assertEquals(
      (await req(w.base, "/apis/devices", bearer(lost.cookie))).status,
      401,
      "and it cannot even read the panel to see what happened",
    );
    // NOR SIGN ITS WAY BACK IN: no live row means no nonce, and a signature is refused before it is ever read.
    assertEquals(
      (await req(w.base, "/pairing/challenge", post({ id: lost.id }))).status,
      401,
      "a revoked device gets no nonce",
    );
    assertEquals(
      (await req(
        w.base,
        "/pairing/session",
        post({
          id: lost.id,
          nonce: "AAAAAAAAAAAAAAAAAAAAAA",
          sig: b64urlEncode(new Uint8Array(64).fill(3)),
        }),
      )).status,
      401,
      "and a signature does not bring it back",
    );
    // THE DEVICE THAT DID THE REVOKING IS UNAFFECTED: the difference between revoking a key and revoking
    // every key.
    assertEquals(
      (await req(w.base, "/", bearer(laptop.cookie))).status,
      200,
      "the other device still works",
    );

    // **THE RECORD SURVIVES** (devices.ts: revoke writes revokedAt, it does not delete the row): a phone that
    // vanished from this list would take the answer to "what was paired with this machine" with it.
    const after = await list(w, laptop.cookie);
    const gone = rowOf(after.json, lost.id);
    assertEquals(gone.revokedAt !== null, true, "the row is still there, stamped");
    assertEquals(gone.live, false, "and the server says it is no longer accepted");
    assertEquals(gone.label, "the phone that was lost", "with what identified it intact");
    assertEquals(after.json.live, 1, "one device is left");
    assertEquals(
      after.json.devices.length,
      2,
      "and the list still holds both: the record is the point",
    );
    // LIVE ROWS FIRST, so the reason you opened this page is at the top and the history is under it.
    assertEquals(after.json.devices[0].id, laptop.id, "the live device is drawn first");

    // AND REVOKING THE SAME ID TWICE IS REFUSED, with the list still right: two tabs pressing revoke is the
    // ordinary way this happens.
    const again = await write(w, "/apis/devices/revoke", { id: lost.id }, laptop.cookie);
    assertEquals(again.status, 404, "no live device with that id");
    assertEquals(again.json.state?.devices.length, 2, "and the answer still carries the list");
    // A BODY WITH NO ID IS A 400 RATHER THAN A GUESS: a revoke that quietly picked a device would be the worst
    // possible failure of this route.
    assertEquals((await write(w, "/apis/devices/revoke", {}, laptop.cookie)).status, 400);
  });
});

Deno.test("devices: revoking the device you are USING is a logout, and the answer says so", async () => {
  await withServer(async (w) => {
    const only = await pair(w, "the phone in your hand");
    const done = await write(w, "/apis/devices/revoke", { id: only.id }, only.cookie);
    assertEquals(done.status, 200, JSON.stringify(done.json));
    assertEquals(done.json.you, true, "told, not inferred: the revoked device was the one asking");
    const row = rowOf(done.json.state as ListAnswer, only.id);
    assertEquals(row.current, true, "the row is still the one that asked");
    assertEquals(row.live, false, "and it is no longer accepted");
    assertEquals(done.json.state?.live, 0, "nothing is left live");
    assertEquals(
      (done.json.sessions ?? 0) >= 1,
      true,
      "its own session went with it, which is what immediate means for the cookie in the hand",
    );
    assertEquals(
      (await req(w.base, "/", bearer(only.cookie))).status,
      401,
      "and this session is over",
    );
  });
});

Deno.test("devices: revoke all empties it in one press, ends every session, and is not a dead end", async () => {
  await withServer(async (w) => {
    const one = await pair(w, "phone");
    const two = await pair(w, "laptop");
    const three = await pair(w, "old tablet");
    for (const p of [one, two, three]) {
      assertEquals(
        (await req(w.base, "/", bearer(p.cookie))).status,
        200,
        "all three work to begin with",
      );
    }

    const all = await write(w, "/apis/devices/revoke-all", null, one.cookie);
    assertEquals(all.status, 200, JSON.stringify(all.json));
    assertEquals(all.json.revoked, 3, "EVERY live device, the asking one included - all means all");
    assertEquals(all.json.state?.live, 0, "nothing is left live");
    assertEquals(
      all.json.state?.devices.length,
      3,
      "and all three rows are still the record of what paired",
    );
    for (const r of all.json.state?.devices ?? []) {
      assertEquals(r.live, false, "no row is left live");
      assertEquals(r.revokedAt !== null, true, "every row is stamped with when it was revoked");
    }
    // EVERY SESSION IS GONE, in the same process, for the same reason one revocation is: the guard checks the
    // device per request. Asserted through /, which is the route a person actually holds.
    for (const p of [one, two, three]) {
      assertEquals(
        (await req(w.base, "/", bearer(p.cookie))).status,
        401,
        "the session of " + p.label + " is over",
      );
    }

    // **NOT A DEAD END** (7.6): running out of devices is not the same as being locked out, because a code is
    // always printed on loombot's own terminal. That is the sentence the page's confirmation carries, and this
    // is the property behind it - asserted, not assumed.
    const fresh = await pair(w, "a new phone");
    assertEquals(
      (await req(w.base, "/", bearer(fresh.cookie))).status,
      200,
      "a fresh code pairs a new device",
    );
    const after = await list(w, fresh.cookie);
    assertEquals(after.json.live, 1, "and the panel says exactly one device is live again");
    assertEquals(after.json.devices.length, 4, "four rows: three revoked ones and this");
    assertEquals(
      after.json.devices[0].id,
      fresh.id,
      "the live one is first, and it is the one asking",
    );
    assertEquals(after.json.devices[0].current, true);
  });
});

Deno.test("devices: a wrong method on our routes is a 405, and a path that is not ours is still the 404", async () => {
  await withServer(async (w) => {
    const p = await pair(w, "phone");
    // A POST to the list and a GET to a write are answered AS REFUSALS OF THE METHOD: a 404 here would claim
    // the route does not exist, which is a different - and wrong - statement about this server.
    assertEquals(
      (await req(w.base, "/apis/devices", post({}, p.cookie))).status,
      405,
      "POST /apis/devices",
    );
    assertEquals(
      (await req(w.base, "/apis/devices/revoke", bearer(p.cookie))).status,
      405,
      "GET /apis/devices/revoke",
    );
    assertEquals(
      (await req(w.base, "/apis/devices/revoke-all", bearer(p.cookie))).status,
      405,
      "GET /apis/devices/revoke-all",
    );
    // AND A PATH THAT IS NOT OURS IS STILL THE ONE 404, from the bottom of routes.ts.
    assertEquals((await req(w.base, "/apis/devices/nonsense", bearer(p.cookie))).status, 404);
  });
});

Deno.test("devices: the panel is a page under /settings, and the words about what revoking is NOT are in its bytes", async () => {
  await withServer(async (w) => {
    const p = await pair(w, "phone");
    // NO SESSION, NO PAGE: 7.4d is explicit that the device panel needs a session and is not part of the door.
    assertEquals(
      (await req(w.base, "/settings/devices", { headers: { accept: "text/html" } })).status,
      303,
      "a browser without a session is sent to the door, not shown the device table",
    );
    assertEquals((await req(w.base, "/settings/devices")).status, 401, "and a client gets the 401");
    const page = await req(w.base, "/settings/devices", bearer(p.cookie));
    assertEquals(page.status, 200, "a paired device opens it");
    // THE SECTION AND ITS CONTROLS ARE IN THE SERVED BYTES, before any script has run - the page's other
    // sections are asserted the same way, and for the same reason: a control that needs script to exist shows
    // nothing when the script does not run.
    for (
      const id of [
        'id="settingsdevices"',
        'id="devlist"',
        'id="devempty"',
        'id="devmsg"',
      ]
    ) {
      assertStringIncludes(page.body, id, "the panel carries " + id);
    }
    // **THE ONE CONTROL THAT MUST NOT LOOK READY BEFORE THE ANSWER IS IN**: revoke all is disabled in the
    // bytes and enabled by the count the server sends. Nobody may press the irreversible one against a list
    // the page has not read yet.
    // AND IT IS A ROW RATHER THAN A BOXED BUTTON (the owner, 2026-11-26): it clears ROWS, so it wears the list's
    // own last row - `.blockact` - and the page's only box is the form's submit. The disabled attribute and the
    // words are unchanged; what moved is the drawing.
    assertStringIncludes(
      page.body,
      'id="devrevokeall" class="blockaction blockact devrevokeall" type="button" disabled',
      "revoke all starts disabled, and wears the list's own last row",
    );
    // **AND WHAT A REVOCATION IS NOT IS NO LONGER A SENTENCE UNDER THE LIST** (the owner, 2026-11-26: a label
    // explained underneath it is forbidden on this page). The paragraph "Revoking signs that browser out. It can
    // pair again with a new code." was one gap under a device row - the shape he struck from every other row - so
    // it is DELETED, not hidden and not reworded. WHERE IT WENT INSTEAD: into the confirmation at the press
    // (`devWarningOne` / `devWarningAll`, asserted further down this file), which is the moment the fact is needed
    // and the only place it cannot go stale. WOULD BREAK: the sentence coming back under the list, in any words.
    assert(
      !page.body.includes("It can pair again with a new code"),
      "the sentence under the device list is back in the served bytes",
    );
    assertEquals(
      page.body.includes('id="devwhat"'),
      false,
      "the row the sentence hung on is back: a label explained underneath is what this change deletes",
    );
    assert(
      !page.body.includes("relay half of remote access"),
      "and the false sentence about the relay half is gone from the served bytes",
    );
    // AND THE THREE THINGS THE OLD FOLD SAID AND THE ONE SENTENCE MAY NOT: that the relay is not built, that a
    // revocation takes a KEY rather than a machine, and that the way back is a terminal's code. Each was either
    // false or mechanism, and a reworded return of any of them is what this half catches.
    //
    // **THE DEVICES SECTION ONLY** (2026-12-19): this used to be a substring search over the WHOLE document,
    // and the model block's key row made that a false alarm - "the key itself", "pick a key from the list" are
    // ordinary words about a provider's API key, in a different block, and a guard that forbids them document-
    // wide is a guard against saying what the page is for. What it is about is the DEVICES block, so that is
    // the slice it reads.
    const devFrom = page.body.indexOf('id="settingsdevices"');
    assert(devFrom > 0, "the devices section is not in the served bytes");
    const devTo = page.body.indexOf('id="settingsconsent"');
    const devices = devTo > devFrom ? page.body.slice(devFrom, devTo) : "";
    assert(devices.length > 0, "the devices section has no end in the served bytes");
    for (const gone of ["relay", "not a machine", "key ", "table", "terminal"]) {
      assert(
        !devices.includes(gone),
        "the fold's vocabulary is back in the devices section: " + JSON.stringify(gone),
      );
    }
    // AND IT IS THE SAME DOCUMENT AS /settings, byte for byte (routes.ts serves one page at three names, as
    // /settings/models already is): a second document would be a second sidebar and a second script.
    const settings = await req(w.base, "/settings", bearer(p.cookie));
    assertEquals(page.body, settings.body, "/settings/devices is /settings, byte for byte");
  });
});

// ==================================================================================================
// THE SECTION'S OWN SCRIPT, driven the way the model section's is (tests/loombot_provider_page_test.ts):
// PANEL_JS is a string in a template literal, so deno check never compiles it and this is the walk that does.
// ==================================================================================================

interface El {
  tag: string;
  className: string;
  textContent: string;
  title: string;
  hidden?: boolean;
  disabled?: boolean;
  children: El[];
  dataset: Record<string, string>;
  appendChild: (c: El) => void;
  /**
   * THE TWO THAT REORDER AND REMOVE, which the panel's patch needs and a browser always had: a redraw that
   * only ever appended could not show a row leaving, and one that only ever emptied and rebuilt is the cost
   * this patch exists to remove (client/panel.js panelReconcile).
   */
  insertBefore: (c: El, ref: El | null) => El;
  removeChild: (c: El) => El;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  /** Every real element has one, and the sheet's fit writes to it (client/panel.js sheetFit): a fake missing a
   *  property the DOM always has is a fake that fails for the wrong reason. */
  style: Record<string, string>;
  onclick?: (e?: unknown) => void;
  onmousedown?: (e: { preventDefault: () => void }) => void;
}

/** Enough DOM for the panel's chrome and this section: elements, their text, and the attributes they set. */
function fakeDom() {
  const make = (tag: string): El => {
    const attrs = new Map<string, string>();
    let own = "";
    const el: El = {
      tag,
      className: "",
      title: "",
      children: [],
      dataset: {},
      get textContent() {
        return own;
      },
      set textContent(t: string) {
        own = t;
        el.children.length = 0;
      },
      appendChild(c: El) {
        el.children.push(c);
      },
      insertBefore(c: El, ref: El | null) {
        const at = ref === null ? -1 : el.children.indexOf(ref);
        el.children.splice(at < 0 ? el.children.length : at, 0, c);
        return c;
      },
      removeChild(c: El) {
        el.children.splice(el.children.indexOf(c), 1);
        return c;
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      getAttribute: (k: string) => attrs.get(k) ?? null,
      style: {},
    };
    return el;
  };
  const byId = new Map<string, El>();
  const document = {
    createElement: make,
    // **A FRAGMENT IS A NODE THAT HOLDS CHILDREN AND IS NOT ONE** (2026-12-03): `Row` takes its action line as
    // whatever the caller hands it, and a caller with several presses hands a fragment - so a fake document that
    // cannot make one is a rig that cannot run the page. It is a plain node here; what matters is that its children
    // are the strip's children, which is what `appendChild` on the row does.
    createDocumentFragment: () => make("#fragment"),
    createTextNode: (t: string) => {
      const n = make("#text");
      n.textContent = t;
      return n;
    },
    getElementById: (id: string) => byId.get(id) ?? null,
    body: make("body"),
    addEventListener: () => {},
  };
  return { document, byId, make };
}

/**
 * THE PAGE'S ONE CARD, found from <body>: its elements are created by the script, so the rig's own id map (which
 * a test fills by hand) does not have them. ONE helper for every dialog, because there is one card
 * (client/panel.js dialogBuild).
 */
function card(d: ReturnType<typeof fakeDom>) {
  const walk = (n: El): El[] => [n, ...n.children.flatMap(walk)];
  const cover = walk(d.document.body as unknown as El).find((n) =>
    n.className.split(" ")[0] === "dialogcover"
  );
  const inside = cover ? walk(cover) : [];
  const byId = (id: string) => inside.find((n) => n.getAttribute("id") === id);
  return {
    cover,
    shown: !!cover && cover.hidden !== true,
    title: byId("dialogtitle"),
    no: byId("dialogcancel"),
    go: byId("dialogaction"),
  };
}

type Panel = {
  drawDevices(state: unknown): void;
  devRevoke(d: unknown): Promise<void>;
  devRevokeAll(): Promise<void>;
};

/**
 * The ids the sheet carries that the panel's script binds or writes to.
 *
 * `settingsview` IS IN THIS LIST SINCE 2026-10-23 (card t20261022-t20261023-024629-d583): the devices are a
 * SECTION OF THE SHEET now, in the one document, so "the panel asked for the list at load" is the same
 * question as "was the sheet open at load". Without the element this rig would be a page that cannot open
 * the sheet, and every assertion about the load would pass for the wrong reason.
 */
const PANEL_IDS = [
  "panel",
  "menu",
  "scrim",
  "wslist",
  "panelmsg",
  "settingsview",
  "devlist",
  "devempty",
  "devmsg",
  "devrevokeall",
  // **THE PAGE'S OWN FIELDS, WHICH THE CARD BORROWS** (2026-11-28): the card itself is built by client/panel.js,
  // so there is nothing here to register -- these two are the page's, and the script reaches them by id.
  "dialogfields",
  "dialogloss",
];

function runPanel(
  d: ReturnType<typeof fakeDom>,
  fetchFake: (url: string, init?: { method?: string; body?: string }) => Promise<unknown>,
  confirmFake: (message?: string) => boolean,
): Panel {
  const make = new Function(
    "document",
    "innerWidth",
    "fetch",
    "location",
    "confirm",
    "setInterval",
    "localStorage",
    "addEventListener",
    PANEL_JS +
      "; return { drawDevices: drawDevices, devRevoke: devRevoke, devRevokeAll: devRevokeAll };",
  );
  return make(
    d.document,
    1280,
    fetchFake,
    { pathname: "/settings/devices", href: "" },
    confirmFake,
    () => 0,
    { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    () => {},
  ) as Panel;
}

Deno.test("devices panel: one row each, no button on a revoked row, and revoke all follows the count", () => {
  const d = fakeDom();
  for (const id of PANEL_IDS) d.byId.set(id, d.make("div"));
  const asked: string[] = [];
  const panel = runPanel(d, (url) => {
    asked.push(url);
    return new Promise(() => {});
  }, () => true);

  // THE LOAD ASKS ONCE, AND FOR THE ONE THING THIS SECTION SHOWS. The counterfactual is asserted right under
  // it: on a page with no #devlist the script asks for nothing at all, which is what lets PANEL_JS load on the
  // home page and on every conversation page (two other tests hold it to exactly that).
  //
  // THE OTHER READ IN `asked` IS THE MODEL'S, and it belongs to the same arrival: a settings ADDRESS opens the
  // sheet, and an open sheet confirms the model against the machine (`settingsOpenNow`) and then reads the
  // devices - one each, neither on a clock. What this test is about is the device read, so it is selected
  // rather than counted.
  const deviceAsks = asked.filter((u) => u.startsWith("/apis/devices"));
  assertEquals(deviceAsks, ["/apis/devices"], "loading /settings/devices asks for the list once");
  assertEquals(
    asked.length,
    4,
    "and the three other reads at load are the model's and the sensitive list's, from the settings page " +
      "opening, and the consent record's, which its traces block asks for: " +
      JSON.stringify(asked),
  );
  {
    const bare = fakeDom();
    for (const id of ["panel", "menu", "scrim", "wslist", "panelmsg"]) {
      bare.byId.set(id, bare.make("div"));
    }
    const askedThere: string[] = [];
    runPanel(bare, (url) => {
      askedThere.push(url);
      return new Promise(() => {});
    }, () => true);
    // THE PAGE'S OWN TWO READS ARE NOT THIS TEST'S SUBJECT (the model and the sensitive list are the settings page's,
    // and this rig stands on it), so what is asserted is the DEVICE one: no section, no read, no button.
    assertEquals(
      askedThere.filter((u) => u.startsWith("/apis/devices")),
      [],
      "a page with no device section fetches nothing: " + JSON.stringify(askedThere),
    );
  }

  const row = (
    id: string,
    label: string,
    live: boolean,
    current: boolean,
    revokedAt: number | null,
  ) => ({
    id,
    label,
    createdAt: 1790000000000,
    lastSeenAt: Date.now(),
    lastIp: "127.0.0.1",
    revokedAt,
    live,
    current,
  });
  const both = [
    // The label the door gave it: the browser's own words about itself, which is exactly what must NOT be
    // drawn back at the person reading the row that is asking (card t20261106-151811-c2ab).
    row("aaaa1111", "Mac · Chrome", true, true, null),
    row(
      "bbbb2222",
      "the phone that was lost",
      false,
      false,
      1785000000000,
    ),
  ];
  panel.drawDevices({ ok: true, live: 1, devices: both });
  // **THE LIST IS A LIST** (2026-12-02): the container IS the <ul class="blocklist">, and the rows are its items.
  const list = d.byId.get("devlist")!;
  assertEquals(list.children.length, 2, "one row per device, revoked ones included");
  const live = list.children[0].children[0];
  const gone = list.children[1].children[0];
  // THE ROW MAKING THE REQUEST IS MARKED TWICE: the class the border hangs on, and its NAME. Colour alone is
  // not something a person can read out (the panel's own rule for the running model row) - and the name is the
  // half that says it out loud (2026-11-06, card t20261106-151811-c2ab).
  assertEquals(live.className, "block current devrow");
  const liveText = JSON.stringify(live.children);
  assertStringIncludes(liveText, "this browser", "the asking row is named for what it is");
  assertStringIncludes(liveText, "paired ", "and says when it was paired");
  // **AND IT GUESSES NOTHING AND PRINTS NO ADDRESS**, which is the other half of the same card. The label the
  // door gave this device is the browser's own description of itself ('Mac · Safari' in this test's payload),
  // and the address is where the last request came from - neither is drawn for the row that is asking.
  assert(!liveText.includes("Mac"), "the reader's device is not guessed at: " + liveText);
  assert(!liveText.includes("127.0.0.1"), "no address is printed: " + liveText);
  assert(
    !liveText.includes("this device"),
    "and the marker is not a second name for it: " + liveText,
  );
  // THE ROW IS THE PRODUCT ROW NOW (2026-12-02), so its action line is the third child of the row - the link is the
  // second - and the verb lives one level in, in the line the row draws.
  const liveActs = live.children.filter((c: { className: string }) => c.className === "blockacts");
  assertEquals(liveActs.length, 1, "the live row carries its one verb");
  assertEquals(liveActs[0].children[0].children[0].textContent, "revoke");
  // A REVOKED ROW IS DRAWN AS THE RECORD IT IS: muted and dashed (the .gone class, which the first phone
  // screenshot caught the script never setting) - and it carries NO BUTTON AT ALL, not a disabled one, because
  // there is nothing left to revoke and the row says so in words above.
  assertEquals(gone.className, "block devrow gone");
  assertEquals(
    gone.children.filter((c: { className: string }) => c.className === "blockacts").length,
    0,
    "no action strip",
  );
  assertStringIncludes(JSON.stringify(gone.children), "no longer accepted");
  // THE OTHER ROWS KEEP THEIR NAMES: the reader's own device is the one this page may not guess at, and a
  // person with two of them still has to be able to tell them apart - so the name a row paired with is drawn
  // on every row but the asking one.
  assertStringIncludes(
    JSON.stringify(gone.children),
    "the phone that was lost",
    "another device keeps its name",
  );
  // AND revoke all FOLLOWS THE SERVER'S COUNT rather than the rows the page happens to hold.
  assertEquals(d.byId.get("devrevokeall")!.disabled, false, "one is live: the control can fire");
  panel.drawDevices({ ok: true, live: 0, devices: both });
  assertEquals(
    d.byId.get("devrevokeall")!.disabled,
    true,
    "none is left: it is disabled, not absent",
  );
  // THE EMPTY STATE IS SAID RATHER THAN LEFT BLANK, and it names where the first device comes from.
  panel.drawDevices({ ok: true, live: 0, devices: [] });
  const empty = d.byId.get("devempty")!;
  assertEquals(empty.hidden, false, "an empty list says so");
  assertStringIncludes(empty.textContent, "six-digit code", "and where a device comes from");
  panel.drawDevices({ ok: true, live: 1, devices: both });
  assertEquals(d.byId.get("devempty")!.hidden, true, "and the sentence goes away again");
});

Deno.test("devices panel: a press asks first, POSTs the id, and draws the list the answer carries", async () => {
  const d = fakeDom();
  for (const id of PANEL_IDS) d.byId.set(id, d.make("div"));
  const calls: Array<{ url: string; method?: string; body?: string }> = [];
  const answer = {
    ok: true,
    revoked: 1,
    sessions: 1,
    you: true,
    state: {
      ok: true,
      live: 0,
      devices: [{
        id: "aaaa1111",
        label: "the phone in your hand",
        createdAt: 1790000000000,
        lastSeenAt: 1790000000000,
        revokedAt: 1790000000001,
        live: false,
        current: true,
      }],
    },
  };
  const held = {
    id: "aaaa1111",
    label: "the phone in your hand",
    createdAt: 1790000000000,
    lastSeenAt: 1790000000000,
    revokedAt: null,
    live: true,
    current: true,
  };
  const panel = runPanel(d, (url, init) => {
    calls.push({ url, method: init?.method, body: init?.body });
    // A REAL SERVER ANSWERS THE GET WITH THE LIST IT HOLDS, and a write with the state the write left - the
    // two are different shapes and the stub must not pretend otherwise.
    const body = url === "/apis/devices" ? { ok: true, live: 1, devices: [held] } : answer;
    return Promise.resolve({ status: 200, json: () => Promise.resolve(body) });
  }, () => true);
  // LET THE LOAD SETTLE FIRST, then clear the ledger: what is under test below is what a PRESS sends.
  //
  // FOUR CALLS AT LOAD AND THEY ARE THE SETTINGS PAGE'S (2026-10-23, and the list became four on 2026-11-24): a
  // settings address opens the page, and an open page confirms the model, reads the sensitive list, reads the
  // device list and reads the consent record - one each. What is asserted here is the DEVICE one, because that is
  // this section's, and the count is pinned so a fifth load-time read has to be argued for. The consent read is the
  // traces block's, which cannot be embedded because it is per WORKDIR and changes without the document changing.
  await new Promise((resolve) => setTimeout(resolve, 0));
  assertEquals(calls.length, 4, "the settings page's four reads at load: " + JSON.stringify(calls));
  assertEquals(
    calls.map((c) => c.url).sort(),
    ["/apis/consent", "/apis/devices", "/apis/pii", "/apis/provider"],
    "the model, the sensitive list, the devices and the consent record, once each - the notifications state is " +
      "gone with `/apis/push` and the row that read it",
  );
  assertEquals(
    d.byId.get("devlist")!.children.length,
    1,
    "and drew what the server holds",
  );
  calls.length = 0;

  // **THE ASKING IS THE CARD** (2026-11-27): confirm() is gone from this page - a browser dialog's two buttons are
  // the browser's words, and on a phone it covers the row it is asking about. The ROW's press opens the card and
  // sends NOTHING; the press in the card is the write.
  const row = d.byId.get("devlist")!.children[0].children[0];
  // THE ROW IS THE PRODUCT ROW NOW (2026-12-02): the link is the second child, the action line the third, and the
  // verb is the line own first child.
  // THE LINE IS THE ROW'S LAST CHILD, and its only child is the verb: `row()` puts the state cell first when there is one
  // (a device has none), then the link, then the action line.
  const line = row.children[row.children.length - 1];
  // **THE VERB IS THE LINE'S OWN CHILD** (2026-12-03): the row's action line used to hold a second `.blockacts` div
  // that held the press, so a strip sat inside a strip and the inner one's gap was the one a person saw. The press
  // is handed to `Row` as a fragment now, so it IS the line's child. The fake document makes a fragment a plain
  // node, so what `appendChild` puts on the line here is the fragment - its children are what a browser would show.
  const revokeButton = line.children[0].children[0] || line.children[0];
  assertEquals(
    line.className,
    "blockacts",
    "the verb is in the row action line: " +
      JSON.stringify(line.children.map((c: { className: string }) => c.className)),
  );
  assertEquals(revokeButton.textContent, "revoke", "the row's own verb is the question's door");
  revokeButton.onclick!();
  assertEquals(calls.length, 0, "asking sends NOTHING");
  // THE QUESTION NAMES THE ROW THE WAY THE ROW NAMES ITSELF (card t20261106-151811-c2ab): this device is the one
  // making the request, so it is 'this browser' here and in the list - not the label the door gave it.
  assertEquals(card(d).title!.textContent, "revoke this browser");
  assertStringIncludes(
    d.byId.get("dialogloss")!.textContent,
    "can no longer open this machine",
    "one sentence, saying what the press takes away",
  );
  assertStringIncludes(
    d.byId.get("dialogloss")!.textContent,
    "logged out",
    "revoking the device you are using is said out loud at the press, not discovered afterwards",
  );
  assertEquals(card(d).go!.textContent, "revoke", "the action is the verb");
  assertEquals(
    card(d).go!.className,
    "commit danger",
    "boxed, and in the danger ink: the press takes something away",
  );
  // AND THE PRESS IN THE CARD IS THE WRITE.
  card(d).go!.onclick!();
  await new Promise((resolve) => setTimeout(resolve, 50));
  // ONE ROUTE, ONE METHOD, THE ID IN THE BODY - never in a URL, which is the rule every write here follows.
  assertEquals(calls.length, 1, "one request");
  assertEquals(calls[0].url, "/apis/devices/revoke");
  assertEquals(calls[0].method, "POST");
  assertEquals(JSON.parse(calls[0].body ?? "{}"), { id: "aaaa1111" });
  // AND THE LIST IS REDRAWN FROM THE ANSWER, so the row that was just revoked is drawn as revoked.
  const list = d.byId.get("devlist")!;
  assertEquals(list.children.length, 1, "the answer's own list");
  // THE ROW IS NOW BOTH, and the two classes are answering two different questions: revoked (gone) and - still
  // - the device this request came from.
  assertEquals(list.children[0].children[0].className, "block current devrow gone");
  assertStringIncludes(JSON.stringify(list.children[0].children), "no longer accepted");
  // THE CARD IS DOWN AGAIN, because the press that closed it is the one that answered it.
  assertEquals(card(d).shown, false, "the card goes with the press");
  // ONE LINE, PLUS THE WAY BACK, AS AN EQUALITY (Xiaohu, 2026-10-06: "the side panel is not the log"). What
  // changed, and - because the device just revoked was the one making this request - that the reader here is
  // signed out and a new code is the way back. WOULD BREAK: 'It is refused from now on' growing back
  // (devWarningOne says it before the press and the ROW goes on saying it afterwards), or the one sentence
  // about the way back being stretched out again.
  assertEquals(
    d.byId.get("devmsg")!.textContent,
    "Revoked this browser — this page is logged out. loom prints a fresh code in the terminal it runs in.",
    "the notice is the change, and the one thing a person needs after it",
  );

  // THE WHOLE-LIST VERB GOES THROUGH THE SAME SHAPE, with no body at all, and its own confirmation names the
  // one way back in.
  calls.length = 0;
  // THE LIST AS THE SERVER NOW HOLDS IT: the verb is only pressable with something live to take back, and its
  // sentence names the number it is about.
  panel.drawDevices({ ok: true, live: 1, devices: [held] });
  // **AND THE WHOLE-LIST VERB ASKS IN THE SAME CARD, AND SAYS HOW MANY** (2026-11-27): the card covers the list,
  // so 'every device' is a number nobody can check while the question is on the screen.
  d.byId.get("devrevokeall")!.onclick!();
  assertEquals(calls.length, 0, "asking sends NOTHING");
  assertEquals(card(d).title!.textContent, "revoke every device");
  assertStringIncludes(
    d.byId.get("dialogloss")!.textContent,
    "1 device can no longer open this machine",
    "the number is in the sentence",
  );
  card(d).go!.onclick!();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assertEquals(calls[0].url, "/apis/devices/revoke-all");
  assertEquals(calls[0].method, "POST");
  assertEquals(calls[0].body, undefined, "no body: there is nothing to say");
  // THE SAME SHAPE FOR THE WHOLE LIST, and here the way back is ALWAYS owed: 'all' includes the device reading
  // this, so a revoke-all always ends this session. The number is the ANSWER's, which is where the panel gets
  // it - and the notice is one line plus that sentence, nothing else.
  assertEquals(
    d.byId.get("devmsg")!.textContent,
    "Revoked every device (1). This session is over — pair again with a fresh code from the terminal.",
    "the whole-list notice, said once",
  );
});

Deno.test("devices panel: a refusal is shown, and the list is redrawn from the server's own answer", async () => {
  const d = fakeDom();
  for (const id of PANEL_IDS) d.byId.set(id, d.make("div"));
  const answer = {
    ok: false,
    reason: "no live device with that id",
    state: { ok: true, live: 0, devices: [] },
  };
  const panel = runPanel(
    d,
    () => Promise.resolve({ status: 200, json: () => Promise.resolve(answer) }),
    () => true,
  );
  panel.drawDevices({
    ok: true,
    live: 1,
    devices: [{
      id: "cccc3333",
      label: "a device another tab just revoked",
      createdAt: 1790000000000,
      lastSeenAt: 1790000000000,
      revokedAt: null,
      live: true,
      current: false,
    }],
  });
  assertEquals(
    d.byId.get("devlist")!.children.length,
    1,
    "one stale row to begin with",
  );
  await panel.devRevoke({
    id: "cccc3333",
    label: "a device another tab just revoked",
    createdAt: 1790000000000,
    lastSeenAt: 1790000000000,
    revokedAt: null,
    live: true,
    current: false,
  });
  // "no live device with that id" means somebody else got there first, and THAT is the moment to stop
  // believing this page's rows: the refusal carries the list, and the list is drawn.
  assertEquals(d.byId.get("devlist")!.children.length, 0, "the stale row is gone");
  assertStringIncludes(d.byId.get("devmsg")!.textContent, "no live device with that id");
  assertEquals(
    d.byId.get("devmsg")!.className,
    "provnote bad",
    "a refusal, in this section's line",
  );
});

// A REVOCATION THE TABLE WOULD NOT TAKE IS NOT A REVOCATION (2026-10-10). Every other test in this file runs
// against a table that can be written, so none of them can tell "the row is stamped" from "the row is
// stamped AND the file says so". On a disk with room those are the same thing; on one without, confusing
// them is the worst answer this surface has - a device the panel draws as revoked, that this process
// refuses, and that the NEXT START hands back, because the file a restart reads never heard about it.
// `add` has had this discipline all along (loombot/devices.ts: "writes the file BEFORE the caller is allowed
// to treat it as enrolled"); this is the same rule in the other direction, at the button a person presses.
Deno.test("devices: a revocation the FILE would not take is a refusal, not a revoked row", async () => {
  await withServer(async (w) => {
    const laptop = await pair(w, "the laptop in your hand");
    const lost = await pair(w, "the phone that was lost");
    // THE WRITE IS BROKEN FROM HERE ON, and without touching permissions: a DIRECTORY where `saveDevices`
    // puts its temp file, so it fails the same way for every user who runs this.
    await Deno.mkdir(w.devices.path + ".tmp", { recursive: true });

    const one = await write(w, "/apis/devices/revoke", { id: lost.id }, laptop.cookie);
    assertEquals(one.status, 500, JSON.stringify(one.json));
    assertEquals(one.json.ok, false, "it is not reported as revoked");
    assertEquals(
      rowOf(one.json.state as ListAnswer, lost.id).live,
      true,
      "and the list in the same answer says the device is still paired",
    );
    // THE DEVICE IS STILL IN, in the process that answered: nothing was taken away, so nothing pretends
    // that it was.
    assertEquals(
      (await req(w.base, "/", bearer(lost.cookie))).status,
      200,
      "the phone that could not be revoked is still let in",
    );

    const all = await write(w, "/apis/devices/revoke-all", null, laptop.cookie);
    assertEquals(all.status, 500, JSON.stringify(all.json));
    assertEquals(all.json.ok, false);
    assertEquals((await list(w, laptop.cookie)).json.live, 2, "both devices are still live");
    // AND EVERYBODY IS STILL SIGNED IN: "revoke all" that ended every session while leaving every row
    // live would be the one answer this surface must never give - logged out, and nothing taken back.
    assertEquals(
      (await req(w.base, "/", bearer(laptop.cookie))).status,
      200,
      "the device that pressed it is still signed in",
    );
  });
});

/**
 * THE PHONE'S OWN WAY IN, WHICH IS NOT A SESSION (2026-10-13).
 *
 * A phone holds NO keypair — a lease's credential is all it carries — so it is never `who`
 * for these routes: `who` answers undefined for every request it makes. Answering 401 to that is not a
 * stricter surface - it is the panel sending ITSELF to the door (`client/panel.js` `authedFetch` ->
 * `leaveForDoor`), ON the page the person is already looking at, which is the failure these two tests exist
 * to keep fixed. The other way in is the mark this machine's own relay door stamps (`relay/door.ts`), and it
 * is the SAME value the guard compares - so a guess is still a stranger, and so is a request with no mark.
 */
Deno.test("devices: a caller with NO session that came down the relay link is let in, and no row is current", async () => {
  await withServer(async (w) => {
    const phone = await pair(w, "iPhone · Safari");
    // WITHOUT THE MARK it is what it has always been, and a guess is no better.
    assertEquals((await req(w.base, "/apis/devices")).status, 401, "no mark, no session, no list");
    assertEquals(
      (await req(w.base, "/apis/devices", { headers: { [VIA_RELAY_HEADER]: "a-guess" } })).status,
      401,
      "a guessed mark is not a way in either",
    );
    // WITH IT, the very same request is answered - and it is the ordinary answer, from the same table.
    const got = await relayed(w, "/apis/devices");
    assertEquals(got.status, 200, got.body);
    const answer = JSON.parse(got.body) as ListAnswer;
    assertEquals(answer.ok, true, "the phone's panel reads this");
    assertEquals(answer.devices.length, 1, "the device that has paired is listed");
    assertEquals(answer.live, 1, "and it is live");
    // NOBODY IS `current`: the caller is a phone, which is not a row in this table. The panel says "which one
    // is asking" and the honest answer for a phone is that none of them is.
    assertEquals(rowOf(answer, phone.id).current, false, "a relayed caller is not a row");
  }, { mark: MARK });
});

Deno.test("devices: a relayed caller may revoke, and the answer never says it revoked itself", async () => {
  await withServer(async (w) => {
    const lost = await pair(w, "the phone that was lost");
    const other = await pair(w, "the laptop in your hand");
    // THE ONE A PERSON NEEDS: a phone in your hand, revoking the one you lost.
    const done = await relayed(w, "/apis/devices/revoke", {
      method: "POST",
      body: JSON.stringify({ id: lost.id }),
    });
    assertEquals(done.status, 200, done.body);
    const answer = JSON.parse(done.body) as WriteAnswer & { state: ListAnswer };
    assertEquals(answer.revoked, 1, "the revocation was recorded");
    // `you` IS FALSE AND NOT ABSENT, which is what a caller with no row of its own needs to hear: it did not
    // revoke itself, and its own link is not the thing that just ended.
    assertEquals(answer.you, false, "the phone is not the device it revoked");
    assertEquals(
      rowOf(answer.state, lost.id).live,
      false,
      "and the row it revoked is drawn as revoked",
    );
    // AND IT TOOK EFFECT AT ONCE: the lost phone is refused by the very next request, the other one is not.
    assertEquals(
      // THE BROWSER'S OWN SHAPE, which is what a phone is: `wantsHtml` is what turns the refusal into the door
      // rather than into a 401 that nothing on a phone could act on.
      (await req(w.base, "/", { headers: { cookie: lost.cookie, accept: "text/html" } })).status,
      303,
      "the lost phone is out",
    );
    assertEquals(
      (await req(w.base, "/", bearer(other.cookie))).status,
      200,
      "and yours is still in",
    );
    // REVOKE ALL TOO: a caller with no row of its own must not turn the control into a refusal.
    const all = await relayed(w, "/apis/devices/revoke-all", { method: "POST" });
    assertEquals(all.status, 200, all.body);
    const every = JSON.parse(all.body) as WriteAnswer;
    assertEquals(every.ok, true, "revoke all from the phone works");
    assertEquals(every.revoked, 1, "and it took the one device that was left");
  }, { mark: MARK });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
