# building-a-loom-app: writing `rules.ts`

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Writing `rules.ts`

    export const initial = { count: 0, limit: 10 }         // used when there is no channel-state.json
    export function event(name, data, state) {             // REQUIRED in a rules module (no module: static)
      // return {state?, actions?}  -> MECHANICAL: handled here, the agent never hears about it
      // return {..., close: why}   -> and then END THE APP (a Quit button): see "Letting the person close it"
      // return null                -> a DECISION: one notification, and you are asked
    }
    export function action(name, data, state) {            // OPTIONAL — for a generic `send`, and only that
      // fold the agent's answer into state. The action NAME reaches no page: a frame with no request
      // waiting on it is a push, a push's name is delivered to nobody (`app_mcp.ts`, above `Handled`),
      // and the fold's state is the whole of what a page learns. Prefer a tool, below: a decision is a
      // request, and a request deserves a reply.
    }
    export const tools = [{                                // OPTIONAL — the app's OWN verbs
      name: "move", description: "...",                    // listed beside send/state/publish, as-is
      inputSchema: { type: "object", properties: {...}, required: [...] },
      run(args, state) {
        // return { ok: false, error }   -> THE TOOL'S ERROR: the agent reads it in the same call it
        //                                  made; nothing is applied, pushed or notified
        // return { ok: true, text, handled } -> applied, persisted and broadcast like any rule's result
      },
    ]
    // The tool is how an app gives the agent a VERB with the rules' own validation behind it: one rules
    // module, two audiences (the page's click and the agent's call through the same checks). An illegal
    // call is the tool's error and nothing else — never a frame the agent must wait for. AND A DECISION
    // IS A VERB WITH A REPLY: declare the answer as a tool (the tally's `verdict`, the board's `move`)
    // rather than teaching an agent to `send` a frame whose name reaches nobody. Generic `send` plus
    // `action` is the shape for an app that declares no tools, and for nothing else.

A plain Deno module with **no import of loom**, so it type-checks on its own and the directory can be
copied anywhere. Five things about it are worth knowing before you write one:

- **A state change and a decision are EXCLUSIVE, and a board is how you find out.** `null` means the agent
  is asked and NOTHING is applied — so one event cannot both commit something and ask about it. A game
  needs exactly that: the human's stone must appear now, and only then is there a position to ask about. So
  the page sends TWO events (`example-ttt/rules.ts`): `play` commits mechanically, `opponent` is the
  question. One extra request on a carriage that is already warm costs microseconds. The alternative — returning `null` on the
  click and applying both moves when the answer comes — makes the human's OWN move wait on a model, which
  is the exact failure this whole design exists to prevent.

- **A decision that CHANGES something needs a fold: its own tool, or `action` under a generic `send`.**
  Without one of the two, the channel and the page disagree: the agent raises the limit to 25, the page
  renders 25, and the next mechanical check still refuses against 10 — a bug that looks like the model
  lying. Both shipped examples fold through a tool they declare (the tally's `verdict`, the board's
  `move`), which gives the decision a reply in the call that made it; an app that declares no tools
  exports `action` and is answered through the generic `send`. ONE fold, whichever shape — never both.
- **An unknown event is not a decision.** Return an `error` action. Waking a model for a typo in your own
  page teaches it to debug your JavaScript one turn boundary at a time.
- **A throwing rule is not a decision either.** The server tells the page and logs it; it does not ask you
  to hand-answer a broken rule for ever.
- **One owner per rule.** `app.js` must not enforce the limit as well. The day the two copies disagree the
  page shows a number the channel refuses.
