/**
 * THE PUSH API OF ONE MACHINE: what the settings row reads, and the one write-only POST that sets
 * the key the machine signs with (card t20261025-042734-8733).
 *
 *   GET  /apis/push          `{on, publicKey}` - whether the machine would push right now, and the
 *                            public half a page subscribes with (derived from the key, never stored
 *                            twice). NO PRIVATE HALF TRAVELS, ever.
 *   POST /apis/push/vapid    the private JWK, pasted once. WRITE-ONLY like the provider key: the
 *                            answer says whether it was taken, and nothing echoes it back.
 *
 * THE SUBSCRIPTION IS NOT HERE ON PURPOSE: the card hands that over the session socket, where the
 * page already holds an authenticated channel and the machine already reads frames (`routes.ts`'s
 * `notify-subscribe`). These two routes exist because the row needs a STATE to mirror and a KEY to
 * set, and both are machine-level facts a fetch carries the way every other settings section's does.
 *
 * BEHIND THE GUARD like the rest of the `/apis` neighbourhood, and for the same reason the devices'
 * routes give: setting the key this machine signs with is not an act to hand a caller with no
 * session on this machine.
 */
import { PushConfigError, type PushStore } from "./push.ts";

/** The two paths this module answers - spelled out in `routes.ts`'s list, where a route is dead until
 * it is named (the failure that list's own comment records). */
export const PUSH_PATH = "/apis/push";
export const PUSH_VAPID_PATH = "/apis/push/vapid";

export async function pushApi(req: Request, store: PushStore): Promise<Response | undefined> {
  const path = new URL(req.url).pathname;
  if (path === PUSH_PATH && req.method === "GET") {
    return Response.json({
      on: store.enabled,
      publicKey: store.publicKeyOf(),
    });
  }
  if (path === PUSH_VAPID_PATH && req.method === "POST") {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: "the request body was not JSON" }, { status: 400 });
    }
    const jwk = (body as Record<string, unknown> | null)?.jwk ?? body;
    try {
      store.setVapid(jwk);
    } catch (e) {
      if (!(e instanceof PushConfigError)) throw e;
      // A SENTENCE, because a person is looking at it in a field: what was wrong and what to paste.
      return Response.json({ error: e.message }, { status: 400 });
    }
    return Response.json({ ok: true });
  }
  return undefined;
}
