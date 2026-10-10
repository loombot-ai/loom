// THE ONLY TWO THINGS THIS WORKER EVER SAYS OUT LOUD.
//
// A WORKER'S LOG IS A SHIPPED SURFACE. Whatever reaches `console.log` in a Worker is written to Cloudflare
// Workers Logs, kept, and read by people - so the rule on this side of the relay is the rule `relay/door.ts`
// already keeps on loomd's: a line names a CODE and nothing that came off the wire. Not a device key, not a
// handshake nonce, not a byte of a payload, not a cookie - and, because the same reasoning applies to it,
// not the device id either even though the design does not call that a secret.
//
// That is why this module exists at all rather than `console.log` at each call site: it is ONE file, the
// contract check asserts it is the ONLY file that touches `console`, and every call site passes a fixed
// sentence. A `console.log(request.url)` added anywhere else is then a gate failure rather than a finding
// in somebody's log retention.
//
// THE ONE EXCEPTION IN SHAPE AND NOT IN KIND is a refusal's STATUS CODE and a socket's CLOSE CODE, which do
// travel in a line. They are numbers the protocol itself puts on the wire, they name no one, and they are
// what makes a deployed log readable at all - the first real verification of this thing is somebody reading
// exactly these lines.

/** One line. The argument is a fixed sentence written at the call site; nothing off the wire goes in. */
export function note(line: string): void {
  console.log("[relay] " + line);
}

/**
 * WHAT THIS RELAY SAYS TO A REQUEST IT WILL NOT CARRY. Fixed prose, a status, no echo of the request.
 *
 * A refusal that quoted the URL back would put a device id (and whatever a peer put in a query) into a
 * response body, a page, and a cache - for a request that was refused. So the body is a sentence about the
 * relay, and the request is never mentioned in it.
 */
export function refusal(status: number, why: string): Response {
  return new Response("loom relay: " + why + "\n", {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}
