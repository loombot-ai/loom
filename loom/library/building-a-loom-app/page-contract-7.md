# building-a-loom-app: the page contract, rule 7 — a change names the parts it changed

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

**7. A change NAMES THE PARTS it changed, and carries ONE NUMBER for how new it is.**

    // what THIS page is drawing right now, and every part it has ever heard of (the board's, as an example)
    const KNOWN = ["list", "card", "shown"];
    const drawn = () => selectedId ? ["card", "shown"] : ["list", "shown"];

    function mustRead(parts) {
      if (parts === null) return true;                       // NAMES NONE: read everything you draw
      if (parts.length === 0) return false;                  // named, and nothing a page can see moved
      return parts.some((p) => KNOWN.indexOf(p) < 0 || drawn().indexOf(p) >= 0);
    }

    let held = null;                                         // the `rev` this page's last ANSWER carried

    document.addEventListener("loom/app-changed", (e) => {
      const d = (e && e.detail) || {};
      if (typeof d.rev === "number" && held !== null && d.rev <= held) return;   // the echo of its own save
      if (mustRead(Array.isArray(d.parts) ? d.parts : null)) read();
    });

    // …and in the ONE place answers arrive — for the viewer and the board, that is `answered(frame)`:
    if (typeof frame.rev === "number") held = frame.rev;

`parts` is **the NAMES of the pieces of the app's state that changed** — `["list"]` when the agent moves a
task between states, `["shown", "card"]` when it points a page at a task. `rev` is **ONE monotonic number for
the whole app**, which answers only "is this newer than what I handled". Split your state where it has its own
reason to change — the viewer's are `listing`, `file`, `cursor`, `shown` (`tree` became `listing` when the
tree screen did, card t20261026-023551-35ae — a rename is FREE in the safe direction, because a name a page
does not know is a read); the board's are `list`, `card`, `shown`
— and call `channel.named("list")` and `channel.touched()` where the change happens. A page reads only the
names it is DRAWING, and skips a change that is not newer than the number its own answer carried. Both fields
travel on every frame an app writes, answers and `ack`s included — which is what makes a save cost ONE
request instead of two: the answer to the page's own POST carries the number, so the push that follows the
same change is an echo.

**THE POINTER IS ITS OWN PART, and it is the rule that matters most.** Which card or file is on screen is
`shown`, and a status change names `list`, never `shown` — so a change to the data can never move a page off
what its reader is reading. That is not a rule to remember or a guard to write: the thing that would have to
move the page is not in the list of names.

**AND A NAME IS SAFE WHERE AN ACTION IS NOT, WHICH IS THE WHOLE POINT.** A name is a fact ("this part
changed"), and the reader treats a name it does not know as _changed_ — so the page that has never heard of
`q`, and the page older than your app, both read. The page also reads EVERYTHING IT DRAWS when a push names
nothing at all. So a forgotten name, a wrong name and an older loombot each cost a request; none of them can
cost an update nobody sees. An action would have been an instruction, and an instruction can be obeyed
wrongly — that is the difference, and it is why this is a list of names rather than a message.

**AND KNOW WHAT THE NUMBER CANNOT DO, so that nothing is built expecting more of it.** One number for the
whole app cannot certify WHICH PARTS a page already holds: when a part is named and the number is newer, the
page READS it. `rev` collapses duplicates and echoes — the same change announced twice, and the push that
echoes the answer you already have — and it licenses nothing else. That is why both fields exist and why the
names are never skipped on the strength of the number.

Every combination keeps working, and that is what makes both fields an OPTIMIZATION rather than a
requirement: an app that names nothing sends no `parts`, one that keeps no counter sends no `rev`, a page that
ignores both reads on every notice, and a loombot older than this carries neither — all of them behave exactly
as they did. **If you write your own app server**, call `channel.named(...)` and `channel.touched()` where the
change happens — never on a read, which changes nothing and therefore moves nothing. A rules app gets this for
free: `rules.ts` returns `parts` (`{"state": …, "parts": ["list"]}`) and `app_mcp.ts` puts them on the frame
and moves the number.
