// THE SHELL'S ROUTER - src/app_page.js, bundled into /asset/app-<hash>.js.
//
// **ONE DOCUMENT, FOUR VIEWS** (owner, 2026-12-03). The shell `app.html` is a file on Pages and every page of
// www is one; what moves between them is a `pushState` and one fetch, so the header keeps the person's name and
// the browser never re-loads. `popstate` replays through the same `show`, so Back and Forward are the same code
// path as a press.
//
// WHAT A VIEW IS GIVEN: the facts its own API answered, its container, and the route's parameters. A view EMPTIES
// its container first - the shell ships a placeholder, and a view that appended to it would draw the placeholder
// under the content.

import { menuLayer } from "./components.js";
import { drawAccount } from "./.account_page.js.build.js";
import { drawBinding } from "./.binding_page.js.build.js";
import { drawSignin } from "./.signin_page.js.build.js";
import { drawTraces } from "./.traces_page.js.build.js";

/**
 * THE ADDRESSES THIS SHELL ANSWERS, and the API each one reads. `api` is a FUNCTION OF THE URL, not a constant:
 * `/account?edit=1` and `/account` are the same view in two states, and the query string is part of what the
 * answer depends on - dropping it here is what made the profile's `edit` press a link to nowhere (measured
 * 2026-12-03: the press moved the address bar to `?edit=1` and the page drew the read state again).
 */
const ROUTES = [
  {
    match: /^\/account\/traces\/([^/]+)\/([^/]+)$/,
    api: (m, url) => "/apis/account/traces/" + m[1] + "/" + m[2] + url.search,
    draw: drawTraces,
  },
  {
    match: /^\/account\/traces\/([^/]+)$/,
    api: (m, url) => "/apis/account/traces/" + m[1] + url.search,
    draw: drawTraces,
  },
  {
    match: /^\/account\/traces$/,
    api: (_m, url) => "/apis/account/traces" + url.search,
    draw: drawTraces,
  },
  {
    match: /^\/account$/,
    api: (_m, url) => "/apis/account" + url.search,
    draw: drawAccount,
  },
  { match: /^\/signin$/, api: () => null, draw: drawSignin },
  // link printed by an older loom and one printed by a newer loom both work.
  {
    match: /^\/device$/,
    api: (_m, url) => "/apis/binding" + url.search,
    draw: drawBinding,
  },
  {
    match: /^\/binding$/,
    api: (_m, url) => "/apis/binding" + url.search,
    draw: drawBinding,
  },
];

/** The view for an address, or null when this shell does not answer it. */
function routeFor(path) {
  for (const route of ROUTES) {
    const m = route.match.exec(path);
    if (m !== null) return { route, params: m };
  }
  return null;
}

/**
 * WHAT THE PAGE SAYS BEFORE ANYTHING HAS BEEN READ, AND WHAT IT SAYS WHEN THE READ FAILED (owner, 2026-12-03:
 * `在浏览器渲染结束前，应该有一个placeholding的内容loading。渲染的内容会自然替换掉loading，如果渲染出错，错误信息会自然替换掉loading`).
 * The shell ships this placeholder in its `<main>`, so it is on screen from the first paint; a view replaces it,
 * and a failed fetch replaces it with the sentence instead. Nothing here is a spinner: a sentence says what is
 * happening and a spinner says only that something is.
 */
const LOADING = "Reading your account\u2026";
const FAILED = "This page could not be read. Reload to try again.";

function placeholder(into, words) {
  into.replaceChildren();
  const p = document.createElement("p");
  p.className = "statusline";
  p.textContent = words;
  into.appendChild(p);
}

/** One draw: the facts (if the view needs any), then the view, then the header. */
async function show(path, push) {
  const found = routeFor(path);
  const into = document.getElementById("view");
  if (found === null || into === null) {
    location.href = path;
    return;
  }
  const { route, params } = found;
  if (push) history.pushState(null, "", path);
  const url = new URL(location.href);
  const api = route.api(params, url);
  let facts = null;
  if (api !== null) {
    placeholder(into, LOADING);
    const answer = await fetch(api, {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (answer.status === 401) {
      // REPLACED, NOT PUSHED: the person was never on the page they were refused.
      location.replace("/signin?return=" + encodeURIComponent(location.pathname));
      return;
    }
    if (!answer.ok) {
      placeholder(into, FAILED);
      return;
    }
    facts = await answer.json();
  }
  await route.draw(facts, into, params);
  fillHead(facts);
}

/**
 * THE HEADER IS FILLED FROM THE FIRST ANSWER THAT KNOWS WHO IS ASKING, and left alone after that: the traces
 * answers carry no profile, and a view that cleared the header because its own facts had none would sign the
 * person out of the page they are reading. Only /apis/account knows the name, so only it fills the header.
 *
 * **AND IT IS THE SHARED COMPONENT'S MENU, NOT A SECOND ONE** (2026-12-03, measured: the trigger opened onto
 * nothing). This function used to build a bare `<details>` with a `<summary>` and no rows, so every page of the
 * shell had a menu that could not be used - while `headerOf()` in `src/views.ts` drew the same component with
 * the two doors. One component, so the two cannot disagree about what a signed-in person can press.
 */
function fillHead(facts) {
  const head = document.querySelector("header.site-head");
  if (head === null) return;
  const email = facts && facts.profile && facts.profile.name ? facts.profile.name.value : "";
  if (!email) return;
  const was = head.querySelector(".who");
  if (was !== null) was.remove();
  // THE TWO DOORS ARE THE SERVER MENU TWO DOORS - headerOf() in src/views.ts draws the same pair for
  // a document. The shared component is a Deno module and this file is bundled by esbuild from loom
  // root, which cannot see apps/shared - so the menu is built here, in the DOM, from the same two
  // addresses.
  const details = document.createElement("details");
  details.className = "who";
  const summary = document.createElement("summary");
  summary.textContent = email;
  summary.title = email;
  details.appendChild(summary);
  const nav = document.createElement("nav");
  const outForm = document.createElement("form");
  outForm.className = "menu-row";
  outForm.method = "post";
  outForm.action = "/auth/logout";
  const outPress = document.createElement("button");
  outPress.type = "submit";
  outPress.textContent = "sign out";
  outForm.appendChild(outPress);
  nav.appendChild(outForm);
  const allForm = document.createElement("form");
  allForm.method = "post";
  allForm.action = "/auth/logout/everywhere";
  const all = document.createElement("button");
  all.type = "submit";
  all.className = "menu-row";
  all.textContent = "sign out everywhere";
  all.setAttribute("data-ask", "Sign out everywhere?");
  all.setAttribute("data-act", "sign out everywhere");
  // THE SENTENCE, SPELLED HERE BECAUSE THIS FILE IS A BROWSER BUNDLE AND CANNOT IMPORT A .ts. It is the only
  // place it is written since 2026-12-06 (card t20261206-165357-c8e7): the Worker's copy, `src/views.ts`
  // `EVERYWHERE_COST`, had one reader - the confirmation answer nothing fetched - and it went with that route.
  all.setAttribute(
    "data-said",
    "Ends the sessions on every other device, and every server has to pair again.",
  );
  allForm.appendChild(all);
  nav.appendChild(allForm);
  details.appendChild(nav);
  head.appendChild(details);
  // **THE MENU REGISTERS WITH THE PRODUCT ONE REGISTRY** (2026-12-05): `loom/client/menu.js` is what the
  // panel uses, so a press outside this menu shuts it and Escape closes it, the same way they do there.
  // A `<details>` is closed by the browser only when its own summary is pressed, which is the one thing a
  // menu cannot do.
  menuLayer("who", function () {
    return details.hasAttribute("open");
  }, function () {
    details.removeAttribute("open");
  });
}

/** ONE PRESS ON A LINK OF THIS ORIGIN STAYS IN THE SHELL; everything else is the browser business. */
document.addEventListener("click", function (event) {
  if (
    event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey
  ) return;
  const a = event.target && event.target.closest ? event.target.closest("a[href]") : null;
  if (a === null) return;
  if (a.getAttribute("href").startsWith("#")) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin) return;
  if (routeFor(url.pathname) === null) return;
  event.preventDefault();
  // THE QUERY STRING IS PART OF THE ADDRESS A PRESS ASKED FOR: `/account?edit=1` is the profile's edit state,
  // and a press that dropped it would land on the read state of the page it was already on.
  history.pushState(null, "", url.pathname + url.search);
  show(url.pathname, false);
});

addEventListener("popstate", function () {
  show(location.pathname, false);
});

show(location.pathname, false);
