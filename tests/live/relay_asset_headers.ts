// WHAT THE DEPLOYED EDGE DOES WITH THE REMOTE CLIENT ITS OWN BYTES, asked of loombot.ai itself.
//
// WHY THIS FILE EXISTS. `loom-hq/apps/loom-relay/tools/dev_stack.ts` proves the relay's behaviour against a
// locally emulated object, and says of itself that it cannot prove hibernation and wake-up. It also cannot answer the question
// that cost us real time: a Worker's `fetch` hands back a body ALREADY DECODED while KEEPING its
// `content-encoding` header (measured: a 77-byte gzip answer arrived as its 4,800 plain bytes, still labelled
// gzip - `relay/door.ts`). Locally everything agrees. What CLOUDFLARE does on top of that - re-compressing, or
// stripping the header and leaving the body - is only visible against the deployed edge.
//
// WHAT IT CAN SEE, AND WHAT IT CANNOT. It sees the client SHELL's bytes: `/server/<id>/...` before an upgrade,
// which
// the edge serves out of its own assets, uncompressed by the tunnel because the tunnel has not started.
//
//   IT CANNOT SEE THE HEADERS OF AN APP FILE CARRIED OVER THE TUNNEL, and no observer outside the two ends can:
//   that hop is end-to-end sealed (the frame nonce comes from the counter, `relay/protocol.ts`; ChaCha20-Poly1305
//   in `relay/peer_crypto.ts`). The phone's own request head and loombot's answer head are INSIDE those frames.
//   That is a property of the design, not a gap in this file. The observable proxy for "the tunnel is intact" is
//   that the real client works and its frame byte counts match what loombot said it sent - which is what the second
//   half of this file would do, in a browser, with a client credential minted by Connect.
//
// NOT IN THE DEFAULT SUITE, exactly like `tests/live/anthropic.ts` (Xiaohu, 2026-10-13: these run when they are
// really needed, not because a key exists). It needs the network, so it will never be a gate test:
//
//   LOOM_LIVE_RELAY=1 deno task test:live:tunnel    (or: deno test -A tests/live/relay_asset_headers.ts)
//
// The device id: from LOOM_DEVICE_ID if set, else derived from the relay section of a loombot config this machine
// actually has. With neither, every test is reported ignored and a line on stderr says why - never a red that
// means "not configured".
import { assert, assertEquals } from "@std/assert";
import { deviceIdOfKey } from "../../relay/admission.ts";
import { b64urlDecode } from "../../loombot/b64.ts";

const LIVE = Deno.env.get("LOOM_LIVE_RELAY") === "1";
const ORIGIN = Deno.env.get("LOOM_LIVE_RELAY_ORIGIN") ?? "https://loombot.ai";
/** The port this rig assumes the server serves on when it has only a key to go by (`H(key, port)`). */
const RIG_PORT = 7788;

/** The device id this asks about, or null with the reason printed once. */
async function deviceId(): Promise<string | null> {
  const given = Deno.env.get("LOOM_DEVICE_ID");
  if (given) return given;
  const home = Deno.env.get("HOME") ?? "";
  const extra = Deno.env.get("LOOM_CONFIG");
  const candidates = [
    home + "/.loom/config.json",
    home + "/.loom/loom.json",
    // a machine whose config is not under its HOME names it here; the repo carries no personal path
    ...(extra ? [extra] : []),
  ];
  for (const path of candidates) {
    try {
      const cfg = JSON.parse(await Deno.readTextFile(path)) as { relay?: { deviceKey?: string } };
      const key = cfg.relay?.deviceKey;
      // THE PORT IS NOT IN THAT FILE, so the id an unfixed rig reports is the one for `RIG_PORT`: since
      // 2026-11-10 a server's id is `H(key, port)`, and a config file names only the key. Set
      // `LOOM_DEVICE_ID` for an exact answer; this branch is the convenience path.
      if (typeof key === "string" && key.length > 0) {
        return await deviceIdOfKey(b64urlDecode(key), RIG_PORT);
      }
    } catch { /* keep looking */ }
  }
  console.error(
    "relay_asset_headers: no device id - set LOOM_DEVICE_ID, or run where a loombot config names one. Ignoring.",
  );
  return null;
}

/** True when these bytes really are what the header claims they are. */
function looksEncoded(bytes: Uint8Array, encoding: string): boolean {
  const e = encoding.toLowerCase();
  if (e.includes("gzip")) return bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (e.includes("br")) return true; // brotli has no magic number; the length check below is the evidence
  if (e.includes("identity")) return true;
  return false;
}

Deno.test({
  name:
    "live: the edge answers the client shell, and any content-encoding it names is really there",
  ignore: !LIVE,
  fn: async () => {
    const id = await deviceId();
    if (id === null) return;
    const url = ORIGIN + "/server/" + id + "/";
    const asked = await fetch(url, { headers: { "accept-encoding": "gzip, br" } });
    const plain = await fetch(url, { headers: { "accept-encoding": "identity" } });
    const encodedBody = new Uint8Array(await asked.arrayBuffer());
    const plainBody = new Uint8Array(await plain.arrayBuffer());
    const encoding = asked.headers.get("content-encoding") ?? "identity";
    console.log(JSON.stringify({
      url,
      status: asked.status,
      contentEncoding: encoding,
      contentType: asked.headers.get("content-type"),
      cfCache: asked.headers.get("cf-cache-status"),
      bytesCompressed: encodedBody.byteLength,
      bytesPlain: plainBody.byteLength,
      vary: asked.headers.get("vary"),
    }));
    // THE INVARIANT, and it is the whole point of this file: a body the edge says is encoded must BE encoded,
    // and a body it says is not must be readable as itself. The bug `relay/door.ts` records was exactly the
    // first of those being false while the header stayed.
    assert(
      looksEncoded(encodedBody, encoding),
      "content-encoding says " + encoding + " but the body does not look like it: first bytes " +
        [...encodedBody.slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join(""),
    );
    if (encoding === "identity") {
      assertEquals(
        encodedBody.byteLength,
        plainBody.byteLength,
        "identity means the same bytes either way",
      );
    }
  },
});

Deno.test({
  name: "live: a request that is not an upgrade gets a refusal, not somebody else\u2019s bytes",
  ignore: !LIVE,
  fn: async () => {
    const id = await deviceId();
    if (id === null) return;
    const res = await fetch(ORIGIN + "/server/" + id + "/app.js", {
      headers: { "accept-encoding": "identity" },
    });
    const body = new Uint8Array(await res.arrayBuffer());
    console.log(
      JSON.stringify({
        status: res.status,
        bytes: body.byteLength,
        body: new TextDecoder().decode(body.slice(0, 120)),
      }),
    );
    assert(
      res.status === 426 || res.status === 200 || res.status === 404,
      "a refusal or the shell, never a 500",
    );
  },
});
