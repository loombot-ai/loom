# building-a-loom-app: an app is FETCH-FIRST and has no socket

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## An app is FETCH-FIRST and has no socket

**Decided by Xiaohu, 2026-10-24 ("I want simple and efficient"), and it is the contract you write against.**
An app's DATA comes over the same carriage as its ASSETS: one `fetch`. There is no WebSocket in an app's page,
and there is no transport for a page to choose or to fall back to.

WHY IT IS THIS AND NOT A SOCKET, in one paragraph: a published app is served through a service worker at the
edge, whose scope covers `/d/<device>/a/<session>/app/<name>/` — so its HTML, its CSS, its `app.js` and its
DATA are one mechanism. Before this, the bytes had four carriages and the app's SOCKET had none: a socket
through the edge got a `101` naming a subprotocol the page never offered, and then 99 bytes it could not
answer (card `t20261024-000321-5391`, measured). An app that opens no socket cannot have that bug.

### The one call

The page asks its own app, at an address under its own document. `__event` is RESERVED: `registered.ts`
refuses it as a file name, so it can never be shadowed by one.

    async function ask(event, data = {}) {
      let res;
      try {
        res = await fetch("__event", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event, data }),
        });
      } catch (e) {
        throw new Error((e && e.message) || "the app did not answer");   // never a bare network error
      }
      if (!res.ok) {
        let why = "";
        try {
          const said = await res.json();
          why = said && said.reason ? String(said.reason) : "";
        } catch { /* a refusal with no body is still a refusal */ }
        const err = new Error(why || ("the app answered " + res.status));
        err.status = res.status;        // 404 IS the app being over — see [fetch-failure.md](fetch-failure.md)
        throw err;
      }
      return await res.json();          // {action, data} — the frame a socket used to carry
    }

    // a read, and the whole of a page's start-up. EVERY call ends in these two handlers: a page that
    // swallowed a failure is a page that looks alive and answers nobody.
    ask("ready").then((frame) => draw(frame.data), unreachable);

`"__event"` is RELATIVE ON PURPOSE: the document is at `/a/<session>/app/<name>/` on the machine and at
`/d/<device>/a/<session>/app/<name>/` at the edge, and a relative URL is the same one in both. Do not build an
absolute one, and do not spell a host, a port or a device id — the page's own address is the only thing that
knows where it is.

THE ANSWER IS THE APP'S OWN FRAME, `{action, data}`, exactly what `ch.toBrowsers(action, data)` and a rule's
`actions` produced before. Your `onMessage` becomes a switch on `action` and nothing else changes: the drawing
half of an app is untouched by this.

### When it re-reads: one message, no protocol

An app has nothing to be pushed down, so a change arrives as **"look again"**:

    document.addEventListener("loom/app-changed", () => ask("ready").then(draw));

The PAGE says that, and the page is the only thing that can: it already holds the session socket, loombot tells
it an app has something to say (`loombot/routes.ts` `CLIENT_EVENT_APP`), and it posts one message into the frame
(`{type:"loom/app-changed", parts}`, no data, no id, no app name). The injected line `loombot` splices into
every app page turns that into the document event above, and validates both halves on the way in — so your app
never parses a message and never checks an origin. The one thing it carries is `parts`: the NAMES of the
pieces of the app's state that changed, and rule 7 of the page contract ([page-contract-7.md](page-contract-7.md)) is what to do with them —
**a page reads only the parts it is drawing, and a name it does not know means read everything.**

**A PUSH IS A REFETCH, AND THAT IS THE DESIGN RATHER THAN A GAP.** `workers.<app>.send({action, data})` still
does what it says — the app's `rules.action()` folds it into state, and every open page re-reads and sees the
new state. One extra round trip, and for a board the round trip is already open.

### What an app CANNOT do, said here rather than discovered

- **NO HIGH-FREQUENCY STREAMING.** A log tail, a canvas, a live cursor, a "typing" indicator per keystroke:
  none of these are reachable. A push is a refetch — one request down the tunnel per read — and the page only
  says "changed" when loombot has something to say. An app that needs 20 frames a second needs something else,
  and building it against this contract will fail slowly and blame the network. Nothing shipped needs it.
- **A DECISION IS NOT ANSWERABLE IN A REQUEST.** When a rule returns `null` the event becomes the agent's, and
  the fetch is answered AT ONCE with `{action: "ack"}` — "taken, and nothing to add" (`channel.ts`
  `answering`, which answers every request even when the app has nothing to say). The agent's answer then
  arrives as a re-read, which is why a page draws "waiting for the agent" from its own `ack` and never waits
  for the decision in the answer. The `503 … did not answer in time` after ten seconds (`app_channel.ts`
  `APP_CALL_MS`) is a DIFFERENT fact: the app never answered at all — a wedged or missing server — and a page
  must not treat it as one either.
- **AN APP IN ITS OWN TAB WORKS, AND HEARS NOTHING.** The worker's scope covers `/d/<device>/`, so a tab
  opened on an app's address loads and fetches as a framed one does — that is the capability the socket design
  could not give. What it does not get is `loom/app-changed`, because there is no panel to say it: such a tab
  is current at load and at every press a person causes, and stale in between.
- **NO SERVICE WORKER, NO APP.** A browser that cannot start one is told so IN THE PANEL and given no frame
  (`client/platform.relay.js` `assetUrl` refuses rather than producing a `blob:`), because a `blob:` document
  has an opaque origin and is a third kind of app — the one thing this design does not allow.
