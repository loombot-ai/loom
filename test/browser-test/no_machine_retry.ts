#!/usr/bin/env -S deno run -A
// rig: local
/**
 * THE FIRST FAILURE MUST NOT BE VISIBLE, AND THE SECOND MUST BE THE TRUTH - in a REAL CHROME, through an EDGE
 * STAND-IN (card t20261123-212727-7052).
 *
 *   deno run -A test/browser-test/no_machine_retry.ts [--keep]
 *
 * THE FACT IT MEASURES, from 2026-11-24: the daemon's device socket disappears underneath it every 10-30 minutes
 * with no close frame (225 of ~276 of its redials are `after 0 failures`, and a control socket to a host that is
 * not Cloudflare died three times in the same 52 minutes), and the relay link is back in about 300ms. A person
 * must not see that 300ms, so the page asks ONCE more before it says anything.
 *
 * THE STAND-IN IS THE SHAPE THE WELCOME CARD'S CLICK WORK USED - a `Deno.serve` in front of a page, one behaviour
 * per run - pointed at the RELAY CLIENT rather than the local one: the document and its files are THIS TREE's own
 * build (`tools/client_build.ts` `remoteClient()`), and the far end of the WebSocket is the RELAY, which is the
 * only party this card is about ("is there a device socket for this credential" is its answer, not the machine's).
 * No crypto and no loombot: the page's lease is a REAL signed one (`signClientLease`) written into `localStorage`
 * before the page loads, so the page dials exactly as it does in production.
 *
 * TWO RUNS, AND BOTH MUST HOLD:
 *
 *   1 BLIP    the relay answers `NO_DEVICE_CLOSE` (4003) on the FIRST socket only; the retry's socket is admitted
 *             and left open. On the glass: `#status` `connecting…`, `#composermsg` EMPTY, and TWO sockets, for as
 *             long as the run watches (measured: 9.4s, 2 sockets, nothing said).
 *   2 STAYED  every socket gets the same 4003. On the glass: nothing at all until the retry has been answered,
 *             and then ONE sentence, in the page's own words - not the relay's claim about the machine, and with
 *             no `(why=…)` on it: a reason code is plumbing and the owner will not have it on a customer's page.
 *
 * WHAT IT DOES NOT CLAIM: that the machine becomes reachable (there is no machine here, only an edge), and the
 * production relay's own 2.0s before its close (this stands in at 250ms, which is a number of the stand-in's and
 * not the card's). The wire, the admission and the page are real; the far end is the edge's part alone.
 *
 * A NOTE ON ONE SOCKET, measured and left visible rather than tuned away: in run 2 a THIRD socket opens ~250ms
 * after the sentence, from the page's own `redialNow` - one silent repair, not the window's cadence (which is
 * `ABSENT_RETRY_MS`, ten seconds away) and not a renewal (this stand-in refuses `/apis/`, and it still happens).
 * It draws nothing and never repeats, and the page-alone rig (`tests/client_one_retry_test.ts`) counts exactly two
 * sockets. It is printed below rather than asserted away, because a rig that hides a dial cannot be quoted.
 */
import { evaluate, launchChrome, navigate, screenshot } from "./lib/cdp.ts";
import { judged } from "./lib/rig.ts";
import { remoteClient } from "../../tools/client_build.ts";
import { newLeaseKey, signClientLease } from "../../relay/lease_issue.ts";
import { NO_DEVICE_CLOSE } from "../../relay/protocol.ts";

const KEEP = Deno.args.includes("--keep");
const OUT = Deno.env.get("OUT") ?? (await Deno.makeTempDir({ prefix: "no-machine-retry-" }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const client = await remoteClient(await Deno.makeTempDir({ prefix: "no-machine-client-" }));
const doc = client.documents[Object.keys(client.documents)[0]];
const katex = client.libs[Object.keys(client.libs)[0]].text;
const app = client.scripts[Object.keys(client.scripts)[0]];

/** THE MACHINE IN THE ADDRESS, and the device this page's lease names. Any id would do; this one is the id the
 * relay's own measurements were taken against, so a reader of two reports is reading about one machine. */
const DEVICE = "0ee9507ec6d31077132cf25347d859f0";
const { jwk } = await newLeaseKey();
const lease = await signClientLease(jwk, {
  account: "rig",
  deviceId: DEVICE,
  exp: Date.now() + 3_600_000,
});

type Mode = "blip" | "stayed";
let mode: Mode = "blip";
const events: string[] = [];
let sockets = 0;
let startedAt = 0;
const now = () => Date.now() - startedAt;

const server = Deno.serve({ hostname: "127.0.0.1", port: 0 }, (req) => {
  const url = new URL(req.url);
  if ((req.headers.get("upgrade") ?? "").toLowerCase() === "websocket") {
    // THE SUBPROTOCOL IS THE ADMISSION: the page offers the wire and its credential, and the relay accepts by
    // naming one. Accepting WITHOUT it is a handshake Chrome fails with 1006, and the page then reads every close
    // as "a socket that died without a frame" - measured here, and it looks exactly like a page that never hears
    // the relay at all.
    const offered = (req.headers.get("sec-websocket-protocol") ?? "").split(",").map((x) =>
      x.trim()
    ).filter((
      x,
    ) => x !== "");
    const { socket, response } = Deno.upgradeWebSocket(
      req,
      offered.length === 0 ? {} : { protocol: offered[0] },
    );
    sockets += 1;
    const index = sockets;
    const mine = mode;
    socket.onopen = () => {
      events.push(`t=${now()} ws${index} open via ${offered[0] ?? "(none)"}`);
      // THE RELAY'S OWN ANSWER: it admits the socket and closes it from its own timer.
      if (mine === "stayed" || index === 1) {
        setTimeout(() => {
          events.push(`t=${now()} ws${index} close ${NO_DEVICE_CLOSE.code}`);
          try {
            socket.close(NO_DEVICE_CLOSE.code, NO_DEVICE_CLOSE.reason);
          } catch { /* gone */ }
        }, 250);
      }
    };
    socket.onmessage = () => {/* an EDGE, not a machine: nothing crosses */};
    return response;
  }
  // THE ACCOUNT AND THE RELAY'S OWN HTTP ROUTES ARE NOT HERE, AND A 200 WOULD BE A LIE THIS RIG ALREADY TOLD: the
  // page asked for a renewal, was handed the DOCUMENT, read it as a credential, and its own success arm redialled
  // (`askForLease` -> `if (!upNow(client)) redialNow()`) - which fabricated a third dial. A stand-in that cannot
  // answer must refuse.
  if (url.pathname.startsWith("/apis/")) {
    return new Response(JSON.stringify({ message: "this stand-in has no account" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }
  if (url.pathname === "/__seed") {
    return new Response("<!doctype html><title>seed</title>", {
      headers: { "content-type": "text/html" },
    });
  }
  const short = url.pathname.split("/").pop() ?? "";
  if (short.startsWith("katex")) {
    return new Response(katex, { headers: { "content-type": "application/javascript" } });
  }
  if (short.endsWith(".css")) {
    return new Response(client.css, { headers: { "content-type": "text/css" } });
  }
  if (short.endsWith(".js")) {
    return new Response(app, { headers: { "content-type": "application/javascript" } });
  }
  if (short.endsWith(".png") || short.endsWith(".webmanifest")) {
    return new Response("", { status: 404 });
  }
  return new Response(doc, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
});
const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;

type Sample = { t: number; status: string; msg: string; door: string; peer: string; socks: number };
type Run = { samples: Sample[]; dial: string; events: string[] };

async function run(m: Mode, watchMs: number): Promise<Run> {
  mode = m;
  sockets = 0;
  events.length = 0;
  const chrome = await launchChrome({ width: 1100, height: 800 });
  const samples: Sample[] = [];
  let dial = "";
  try {
    await navigate(chrome, base + "/__seed", { timeoutMs: 20_000 });
    await evaluate(
      chrome,
      `localStorage.setItem("loom.client.lease:${DEVICE}", ${JSON.stringify(lease)})`,
    );
    const shot = navigate(chrome, base + "/server/" + DEVICE + "/", { timeoutMs: 20_000 }).catch(
      () => null,
    );
    startedAt = Date.now();
    while (now() < watchMs) {
      await sleep(150);
      const got = await evaluate<{ status: string; msg: string; door: string; peer: string }>(
        chrome,
        `(() => { const e = (id) => document.getElementById(id); const c = e("composermsg");
          return { status: e("status") ? e("status").textContent : null,
                   msg: c ? c.textContent : null,
                   door: c && c.querySelector("a") ? c.querySelector("a").href : "",
                   peer: JSON.stringify(globalThis.__peer ?? null) }; })()`,
      );
      samples.push({ t: now(), ...got, socks: sockets });
    }
    dial = await evaluate<string>(chrome, `JSON.stringify(globalThis.__dial ?? null)`);
    await shot;
    await screenshot(chrome, OUT + "/no-machine-retry-" + m + ".png").catch(() => 0);
  } finally {
    await chrome.stop();
    if (!KEEP) await chrome.removeProfile();
  }
  return { samples, dial, events: [...events] };
}

function report(name: string, r: Run): Sample[] {
  console.log("\n===== " + name);
  console.log("  sockets: " + JSON.stringify(r.events));
  console.log("  the page's own ledger at the end: " + r.dial);
  let last = "";
  for (const s of r.samples) {
    const line = `status=${JSON.stringify(s.status)} msg=${JSON.stringify(s.msg)}`;
    if (line !== last) {
      console.log(`  t=${String(s.t).padStart(5)}ms  ${line}`);
      last = line;
    }
  }
  const words = r.samples.filter((s) => s.msg !== null && s.msg !== "");
  console.log("  first words on the composer line: " + JSON.stringify(words[0] ?? null));
  return words;
}

const UNREACHABLE = "could not reach the machine just now; try again in a moment.";
const failed: string[] = [];

const blip = await run("blip", 9_000);
const blipWords = report(
  "RUN 1 - BLIP (4003 on the first socket only; the retry's socket is admitted)",
  blip,
);
// AND THESE ARE THE ASSERTIONS THAT MAKE IT A GATE RATHER THAN A PRINT-OUT.
if (blipWords.length !== 0) {
  failed.push("the retry's success was not invisible: " + JSON.stringify(blipWords[0]));
}
if (blip.samples[blip.samples.length - 1].socks !== 2) {
  failed.push(
    "the page dialled " + blip.samples[blip.samples.length - 1].socks + " times, not two",
  );
}
if (blip.samples.some((s) => s.status !== "connecting…" && s.status !== "loading…")) {
  failed.push("the status line said something other than `connecting…` while the retry ran");
}

const stayed = await run("stayed", 6_500);
const stayedWords = report("RUN 2 - STAYED (every socket answered 4003)", stayed);
// ONE SENTENCE, ONCE: the samples are a timeline, so "once" is "one value, and it never changed" - and the
// reading is taken from the sample it ARRIVED at, which is the number the card is about.
const distinct = new Set(stayedWords.map((s) => s.msg));
if (distinct.size !== 1) {
  failed.push("the sentence changed on the glass: " + JSON.stringify([...distinct]));
}
if (stayedWords.length > 0 && !String(stayedWords[0].msg).startsWith(UNREACHABLE)) {
  failed.push("the sentence a person reads is not the one this page owns: " + stayedWords[0].msg);
}
// AND NOTHING IN BRACKETS ON IT (owner, 2026-11-24): `(why=no-machine)` was plumbing on a page a person reads.
if (stayedWords.some((s) => String(s.msg).indexOf("(why=") >= 0)) {
  failed.push("an internal reason code reached the glass: " + String(stayedWords[0].msg));
}
if (stayedWords[0] !== undefined && stayedWords[0].t < 500) {
  failed.push(
    "the sentence came before the retry could have been answered (" + stayedWords[0].t + "ms)",
  );
}
// WHAT THE PAGE SAID IN THE GAP IS THE WHOLE CARD: nothing on the composer line, `connecting…` behind it.
const beforeSentence = stayed.samples.filter((s) => s.t < (stayedWords[0]?.t ?? 0));
if (beforeSentence.some((s) => s.msg !== "" && s.msg !== null)) {
  failed.push("the first failure was drawn as words before the retry was answered");
}

// The eight checks above run unconditionally once both runs are in.
judged(8);
server.shutdown();
console.log("\n---------------------------------------------");
if (failed.length === 0) {
  console.log(
    "PASS: the first failure was invisible, the retry was one, and the sentence is the page's own.",
  );
  console.log("evidence: " + OUT);
} else {
  for (const why of failed) console.log("FAIL: " + why);
  Deno.exit(1);
}
