// THE ROW LIST AND ITS ONE MENU, WRITTEN ONCE IN PREACT (card t20261109-165042-d2e5).
//
// WHAT THIS FILE IS: the measured prototype, and NOT yet the page's renderer. `client/panel.js` does not
// import it, and the reason is the number this card exists to find rather than an opinion about
// frameworks: on 2026-11-09 the row menu's open/close was measured in a real browser at 1400x900 with
// twenty rows and the list scrolled to its middle (`test/browser-test/panel_menu_kept.ts`), four presses
// each way, and the DOM held everything the card was about - `#panel`'s scrollTop 626 -> 626 -> 626
// (0px lost, four rounds) and the focus came back to the same `data-focus` key, because `panelReconcile`
// reuses the nodes it can and `panelRefocus` restores the one it cannot. What the redraw does cost is
// WORK: 225 nodes constructed per press, the whole list rebuilt for one menu.
//
// So this file answers the OTHER half of the owner's question (`为了代码可读性和可维护呢？preact是不是更好`):
// what the same interaction costs when a keyed diff draws it. Wire it in when a page needs the diff for
// something a person can SEE (a transcript that arrives while they read it, a list of thousands), not for
// a panel that has already been made to keep what it has.
//
// THE RUNTIME IS NOT BUNDLED IN, and that is the point of the path below (Xiaohu: `我们都可以复用同一个路径，
// 浏览器缓存就解决问题了。甚至可以用官方路径`). Preact arrives as ONE immutable file from loom's OWN
// origin - `loombot/preact_js.ts`, served at `/ui/preact-<version>.js` - and never from a CDN, because a
// page must not need a third party to be reachable to render itself, and the login CSP would have to be
// widened to allow one (`docs/ui.md` why). It is a CLASSIC script, so it defines `window.preact` before
// this module is parsed; the page's script is a module and runs after the document.
//
// NO JSX AND NO BUILD OF THIS FILE: `h()` is Preact's own function form, so `deno fmt` has nothing to
// reformat (it formats the CONTENT of a template tagged `html` - measured, and the reason the component
// layer's tag is `markup`) and `deno check` sees plain JavaScript.
//
// WHAT IS NOT HERE: the rename dialog, the settings view, the model control and the transcript. This is
// the list and its menu, which is the interaction the card names.

/** The one place this file looks for Preact: the global its own file defines. */
function P() {
  const p = globalThis.preact;
  if (!p) {
    throw new Error(
      "preact is not on the page: /ui/preact-<version>.js must load before this module",
    );
  }
  return p;
}

/**
 * ONE ITEM OF THE ROW'S MENU. `data-focus` is carried on every one of them because that attribute is what
 * the panel's focus restore reads; a menu item without it is a control a redraw would drop the caret out
 * of. `keepMenu` is for STOP alone: the pressed control has to stay on screen to show it is working.
 */
function MenuItem(props) {
  const p = P();
  return p.h("button", {
    type: "button",
    class: "act" + (props.danger ? " danger" : ""),
    "data-focus": props.focus,
    title: props.title,
    disabled: props.disabled ? true : undefined,
    onClick: (e) => {
      if (props.yields(e)) return;
      props.onPress(props.verb, props.row, props.keepMenu ? true : false);
    },
    onMouseDown: (e) => e.preventDefault(),
  }, props.label);
}

/**
 * THE OPEN MENU for one row: the verbs stacked under the trigger, in the order a person needs them --
 * interrupt (or stop loom) on the session this page is SHOWING, then stop agent for a running one, then
 * model, rename, and delete last because it is the only one that ends something.
 *
 * IT IS A VNODE NOW rather than a node built fresh per draw: the open state is still an id held outside
 * the DOM (`panelMenuFor`), and a diff is what lets the menu appear under the trigger without every other
 * row being built again.
 */
function RowMenu(props) {
  const p = P();
  const w = props.row;
  const items = [];
  if (props.turn && w.id === props.currentId) {
    items.push(p.h(MenuItem, {
      key: "interrupt",
      label: "Interrupt",
      focus: props.currentId + " turn",
      title:
        "Interrupts the turn the agent is running now. The agent and the conversation stay; only " +
        "this turn ends. Offered while a turn is running.",
      disabled: !props.turn.busy(),
      row: w,
      yields: props.yields,
      onPress: () => props.onInterrupt(w),
    }));
  }
  if (props.devOnly) {
    items.push(p.h(MenuItem, {
      key: "close",
      label: "Stop loom",
      focus: "loombot close",
      title: "Stops loom on this machine, and everything it is running: every session it serves, " +
        "every job it started, and the turn in flight. Conversations are kept, and this address is " +
        "where you come back to once loom is running again -- which nothing here does.",
      danger: true,
      row: w,
      yields: props.yields,
      onPress: () => props.onStopLoom(w),
    }));
  }
  if (w.open) {
    const stopping = props.stopping === w.id;
    items.push(p.h(MenuItem, {
      key: "stop",
      label: stopping ? "stopping…" : "stop agent",
      focus: w.id + " stop",
      title:
        "Ends the agent process and frees what it holds. The conversation is KEPT — opening this " +
        "session again starts a new agent on the same history. Not the same as Interrupt above, which " +
        "ends the turn in flight and leaves the agent running.",
      disabled: stopping,
      keepMenu: true,
      verb: "stop",
      row: w,
      yields: props.yields,
      onPress: props.onVerb,
    }));
  }
  items.push(p.h(MenuItem, {
    key: "model",
    label: "model",
    focus: w.id + " model",
    title:
      "Choose the model this session runs on WHEN IT NEXT STARTS, from the models configured on " +
      "the settings page. Nothing running changes now: an open agent keeps the provider it was built " +
      "with, and a child agent that names its own provider is not affected.",
    verb: "model",
    row: w,
    yields: props.yields,
    onPress: props.onVerb,
  }));
  items.push(p.h(MenuItem, {
    key: "rename",
    label: "rename",
    focus: w.id + " rename",
    title: "Change the name this session is listed under. Nothing is archived and nothing stops.",
    verb: "rename",
    row: w,
    yields: props.yields,
    onPress: props.onVerb,
  }));
  items.push(p.h(MenuItem, {
    key: "delete",
    label: "delete",
    focus: w.id + " delete",
    title:
      "Ends the session and archives its conversation to deleted-<timestamp>.jsonl, and the run " +
      "folders it left behind are pruned. Asks first.",
    danger: true,
    verb: "delete",
    row: w,
    yields: props.yields,
    onPress: props.onVerb,
  }));
  return p.h("div", { class: "sheet loom-menu-panel", role: "menu" }, items);
}

/**
 * ONE ROW: its name, its dot and its word, the line about its activity, and the ⋯ that opens the menu.
 *
 * The classes, the attributes and the ARIA are the page's own (`shared/web_panel_css.ts` styles them, and
 * `tests/` pin them), which is why this reads like the node it replaces: the diff is a different way to
 * ARRIVE at the same DOM, not a licence to redraw the panel.
 */
function Row(props) {
  const p = P();
  const w = props.row;
  const here = w.id === props.currentId;
  const href = props.hrefOf(w.id);
  const status = props.statusOf(w);
  const word = props.wordOf(w) || status.word;
  const line = (w.turns ? (w.turns === 1 ? "1 turn · " : w.turns + " turns · ") : "") +
    props.sinceText(w.at) + " · began " + props.beganText(w.created);
  const menu = props.menuFor === w.id ? p.h(RowMenu, { ...props, row: w }) : null;
  return p.h("div", {
    class: "block" + (here ? " here" : ""),
    "data-id": w.id,
  }, [
    p.h("a", { key: "ws", class: "ws", href: href === "" ? undefined : href }, [
      p.h("div", { key: "top", class: "top" }, [
        p.h("span", {
          key: "name",
          class: "name",
          title: w.last || w.title,
        }, [
          p.h("span", { key: "dot", class: "dot " + (props.wordOf(w) || status.dot) }),
          w.title,
        ]),
        p.h("span", { key: "st", class: "st" }, word),
      ]),
      p.h("div", { key: "about", class: "about" }, line),
    ]),
    // THE STRIP IS `aria-hidden` AND ITS EMPTY SIDE STILL OPENS THE ROW, which is why `inert` is not
    // available here: inert takes the pointer with it (`test/browser-test/panel_fill_focus.ts` measured
    // it). A pointer press on the fill cancels mousedown so it cannot take the caret, and anything that
    // focuses it hands the focus to the row's real link instead.
    p.h("div", { key: "acts", class: "acts" + (menu ? " open" : "") }, [
      p.h("a", {
        key: "fill",
        class: "fill",
        href: href === "" ? undefined : href,
        tabindex: "-1",
        "aria-hidden": "true",
        onMouseDown: (e) => e.preventDefault(),
        onFocus: (e) => {
          const a = e.target && e.target.parentNode && e.target.parentNode.parentNode;
          const link = a && a.querySelector ? a.querySelector("a.ws") : null;
          if (link && link.focus) link.focus();
        },
      }),
      p.h("button", {
        key: "dots",
        type: "button",
        class: "act dots",
        "data-focus": w.id + " dots",
        title: "stop or delete " + w.title,
        "aria-haspopup": "menu",
        "aria-expanded": menu ? "true" : "false",
        onClick: (e) => props.onTrigger(w, e),
      }, "⋯"),
      menu,
    ]),
  ]);
}

/** THE LINE between the running agents and the closed ones (Xiaohu, 2026-09-25). */
function Gap() {
  return P().h("div", { class: "wsgap", role: "separator" });
}

/** What a list with nothing in it says. */
function None() {
  return P().h("div", { class: "none" }, "no sessions yet — start one");
}

/**
 * THE LIST, DRAWN BY THE DIFF. Every row is keyed by its session id, so Preact moves and reuses the nodes
 * that are the same and builds only the ones that are not -- which is the whole of what this file was
 * written to measure. `changed`/`panelScreens`/`panelReconcile`/`panelFocusKey` have no counterpart here:
 * identity is the key, and focus survives because the node it is on is never replaced.
 */
function List(props) {
  const p = P();
  const kids = [];
  for (let i = 0; i < props.rows.length; i++) {
    if (i > 0 && props.rows[i - 1].running && !props.rows[i].running) {
      kids.push(p.h(Gap, { key: "gap" }));
    }
    kids.push(p.h(Row, { key: props.rows[i].id, ...props, row: props.rows[i] }));
  }
  if (!kids.length) kids.push(p.h(None, { key: "none" }));
  return kids;
}

/**
 * DRAW the list into `#wslist`. The first call in a document mounts; every later one diffs against the
 * tree the previous call left, which is what keeps a row's node, the caret on its ⋯, and `#panel`'s
 * scroll.
 */
export function drawRows(list, ctx) {
  P().render(P().h(List, ctx), list);
}

/** UNDRAW, for a page that stops drawing the list (a test, or a switch to another renderer). */
export function clearRows(list) {
  P().render(null, list);
}
