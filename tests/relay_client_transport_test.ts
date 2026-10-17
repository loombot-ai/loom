/**
 * THE CLIENT'S TRANSPORT: ONE PEER SESSION OVER `/client/ws`, AND ONE ACTION CARRIED AS A STREAM.
 *
 * This is the cut where the design's "four entries, two admissions" stops being a mock: the client dials the
 * path the EDGE admits (`relay/worker/routing.ts` `CLIENT_SOCKET_PATH`, at the relay's own name), offers the
 * lease on the handshake, and then asks for the machine's own route - `POST /sessions` - over a stream, with
 * `relay/http.ts`'s grammar and `PeerHttp` on the near end.
 *
 * WHAT IS REAL HERE AND WHAT IS NOT, because a green run has to mean something:
 *
 *   - REAL: the crypto and the frames (a real `PeerClient` against a real `deviceSessions()` session, through
 *     `Pipe`, which is the relay from either end's point of view), the stream grammar, and THE MACHINE'S OWN
 *     DOOR - `loopbackDoor` with the same stamp `loomd/serve.ts` mints, answering the stream exactly as
 *     `loomd/relay.ts` wires it (`new StreamDoor({ door: loopback })`).
 *   - NOT REAL: loomd itself. A local `Deno.serve` stands in for it, and it is deliberately the smallest
 *     possible one: it records what reached it and answers `POST /sessions` with a row. What the assertions
 *     turn on is not that loomd's route works - `tests/loomd_*` is where that is - but that a request the
 *     client made ARRIVES AT A MACHINE'S OWN ROUTE, carrying the door's mark, with no `/d/<id>` anywhere.
 *   - ONE ACTION, deliberately: `POST /sessions` is the one the client's page cannot work without, and the
 *     other three (`GET /sessions`, `GET`+`POST /provider`, the rename) are the same code path.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { loopbackDoor, StreamDoor } from "../relay/door.ts";
import { newLeaseKey, signClientLease } from "../relay/lease_issue.ts";
import { clientSocketUrl, leaseFacts, LoomClient } from "../relay/peer/client.ts";
import { toResponse } from "../relay/peer_http.ts";
import { CLIENT_SOCKET_PATH } from "../relay/worker/routing.ts";
import { VIA_RELAY_HEADER } from "../loomd/auth.ts";
import { countingBytes } from "./fixtures/relay_fakes.ts";
import { ADMISSION, DeviceEnd, Pipe } from "./fixtures/relay_peer_fakes.ts";

/** This process's own value, as `loomd/serve.ts` mints one and hands it to the door. */
const STAMP = "boot-secret";

/** The relay's own name, which is also where the client's page is served from. */
const ORIGIN = "https://relay.test";

/** One request, as the machine saw it. */
interface Seen {
  method: string;
  path: string;
  stamp: string;
  body: string;
}

/** A machine's loomd, as far as a relayed request is concerned: it answers, and it records what reached it. */
function startLoomd(): { port: number; seen: Seen[]; close: () => Promise<void> } {
  const seen: Seen[] = [];
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
    const body = await req.text();
    seen.push({
      method: req.method,
      path: new URL(req.url).pathname,
      stamp: req.headers.get(VIA_RELAY_HEADER) ?? "",
      body,
    });
    if (req.method === "POST" && new URL(req.url).pathname === "/sessions") {
      return Response.json({ ok: true, id: "s-1", name: "the client's first session" });
    }
    return Response.json({ ok: false, reason: "no answer for that here" }, { status: 404 });
  });
  return {
    port: (server.addr as Deno.NetAddr).port,
    seen,
    close: () => server.shutdown(),
  };
}

/** The client's lease, signed for the machine `ADMISSION` is - the id in it is what pins the handshake. */
async function leaseFor(): Promise<string> {
  const key = await newLeaseKey();
  return await signClientLease(key.jwk, {
    account: "rig",
    deviceId: ADMISSION.id,
    exp: Date.now() + 3_600_000,
    clientId: "cl_rig_client",
  });
}

/** Wait for a condition, with the client's own clock ticked the way a caller ticks it. */
async function until(what: () => boolean, ms = 5_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (what()) return true;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  return what();
}

Deno.test("client: the session dials the edge's own path, offers the lease, and reaches ready", async () => {
  const machine = startLoomd();
  const pipe = new Pipe();
  const lease = await leaseFor();
  const client = new LoomClient({ lease, origin: ORIGIN, transport: pipe, now: () => 0 });
  try {
    client.connect();
    // THE ADDRESS IS ONE PATH AT ONE NAME, AND NO DEVICE IS IN IT: the lease names the machine, and the id
    // the handshake pins comes out of the lease's own payload.
    assertEquals(pipe.dials, [clientSocketUrl(ORIGIN)]);
    assertEquals(pipe.dials[0], ORIGIN + CLIENT_SOCKET_PATH);
    assertEquals(leaseFacts(lease)?.deviceId, ADMISSION.id);
    // WHAT IT OFFERS IS THE WIRE AND THE LEASE - `clientLeaseProtocols`, the same list the edge reads.
    assert(pipe.protocols[0].includes(lease), "the lease is not on the handshake");
    // THE RELAY ACCEPTS, THE DEVICE SAYS HELLO, and the handshake runs: this is a real session, not a mock of
    // one, and `ready` is the device's hello having been verified against the id the lease pinned.
    pipe.open();
    const device = new DeviceEnd(
      pipe,
      new StreamDoor({
        door: loopbackDoor(machine.port, {
          stamp: { name: VIA_RELAY_HEADER, value: STAMP },
        }),
      }),
      countingBytes(),
    );
    device.attach();
    assert(
      await until(() => client.ready),
      "the handshake never finished: " + JSON.stringify(client.status()),
    );
  } finally {
    client.stop();
    await machine.close();
  }
});

Deno.test("client: ONE ACTION goes as a stream and the machine's own route answers it", async () => {
  const machine = startLoomd();
  const pipe = new Pipe();
  const lease = await leaseFor();
  const client = new LoomClient({ lease, origin: ORIGIN, transport: pipe, now: () => 0 });
  try {
    client.connect();
    pipe.open();
    const device = new DeviceEnd(
      pipe,
      new StreamDoor({
        door: loopbackDoor(machine.port, {
          stamp: { name: VIA_RELAY_HEADER, value: STAMP },
        }),
      }),
      countingBytes(),
    );
    device.attach();
    assert(await until(() => client.ready), "not ready: " + JSON.stringify(client.status()));

    // THE ONE ACTION THE CLIENT CANNOT WORK WITHOUT. It is an ordinary call from the page's point of view,
    // and under it is one stream: a request head, a body, and an answer (`relay/http.ts`).
    const answer = await client.call("POST", "/sessions", { text: "the client's first session" });
    assertEquals(answer.status, 200);
    assertEquals(await toResponse(answer).json(), {
      ok: true,
      id: "s-1",
      name: "the client's first session",
    });

    // AND WHAT THE MACHINE SAW IS THE POINT: ITS OWN ROUTE (`/sessions`, rooted at loomd - the `/d/<id>`
    // prefix is the RELAY's and appears nowhere), carrying THE DOOR'S MARK, which is the one header loomd's
    // guard reads to admit a request that came down the relay link (`loomd/auth.ts` `viaRelay`).
    assertEquals(machine.seen.length, 1);
    assertEquals(machine.seen[0].method, "POST");
    assertEquals(machine.seen[0].path, "/sessions");
    assertEquals(machine.seen[0].stamp, STAMP);
    assertEquals(JSON.parse(machine.seen[0].body), { text: "the client's first session" });
  } finally {
    client.stop();
    await machine.close();
  }
});

Deno.test("client: a credential that is not a client lease starts no session at all", () => {
  // THE SAME READER THE RELAY USES (`relay/lease.ts` `parseClientLease`), so this is the relay's own answer:
  // a phone's credential, a ticket or junk is not a WEAKER lease, it is the wrong credential, and nothing is
  // dialled for it.
  for (const wrong of ["", "loom-lease.not-a-client", "loom-client.v1.not-base64.zz", "junk"]) {
    const pipe = new Pipe();
    assertThrows(() => new LoomClient({ lease: wrong, origin: ORIGIN, transport: pipe }), Error);
    // AND NOTHING WAS DIALED FOR IT: the socket is only ever opened by a session that exists.
    assertEquals(pipe.dials, [], "a session was dialled for " + JSON.stringify(wrong));
  }
});
