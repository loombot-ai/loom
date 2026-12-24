# file-viewer: everything opens, the draw dispatch, the download and saving

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

**EVERYTHING OPENS: `show` ALWAYS ANSWERS A FRAME, AND THE ANSWER IS RENDERED OR DOWNLOADABLE.** The app
stops deciding which files are openable. A file it cannot put on the page — binary data, anything past the
2 MiB cap, a PDF or a picture past what a registration can carry — answers `kind: "download"`,
the sentence **"file cannot be displayed. Click download to download."** (`DOWNLOAD_SENTENCE`,
viewer_mcp.ts) and a `download` token the menu's row asks the bytes with. Three branches died for it: the
PDF refusal, the picture-past-the-budget refusal, and the truncation banner with `TextDoc.truncated`
behind it, and the deleted gating is asserted as DELETED (a source scan in `tests/app_viewer_test.ts`, so
putting it back is red rather than merely unnecessary). **`kind` IS THE ONLY DISPATCH** — see the next
paragraph — and `downloadable`/`download` are data on the frame.

**THE PAGE'S DRAW IS A FOUR-WAY DISPATCH, AND ONE WRITER PER ELEMENT** (card t20261028-022447-aa96 —
Xiaohu asked whether this page was too complex; it was, and the complexity was DUPLICATION).
`draw(frame)` writes the frame's chrome — the crumb saying where it is, the header saying what it is, the
menu's state — and then hands the frame to the ONE branch that owns the rest of the screen, by `kind`
alone: `listing` / `code`+`markdown` / `pdf`+`image` / `download` (`src/app.js`, the `BRANCH` table). The
branches own DISJOINT elements, so no element has two writers: `#path` and `#title` are `header`'s, the
body's five classes are `skin`'s, `#view`'s display is `setMode`'s. What that cost is the record: two
writers for `#path` meant a fix at the first one did nothing (2026-10-27), and the CodeMirror EDITOR was
created by the read-only paint in a hidden box, which is the blank editor a phone showed on iOS. So THE
EDITOR IS MADE ONLY WHERE ITS BOX IS VISIBLE — for a markdown file that is `enterEdit` and not a draw,
because a markdown's view mode is the server's rendering. `test/browser-test/folder_check.ts` 7j/7k is the
gate: it reads the page's own probe, so a paint that builds an editor it cannot measure fails there
instead of on a phone.

**THE DOWNLOAD'S BYTES COME OVER THE APP'S OWN CHANNEL, IN CHUNKS** (card t20261028-010039-c7a2). `show`
mints a token for the path it already decided to show and puts it in the frame — `download {token, name,
bytes, chunk}` — and the page asks its own `POST __event` with `{event: "download", data: {token, offset}}`,
over and over, until the answer says `done`. It collects the base64 chunks into ONE Blob, makes a `blob:`
URL and presses an `<a download>`. The page never names a path here, exactly as with an edit and a click.
ONE DOWNLOAD ON SHOW AT A TIME (`offer` replaces the one slot, `rendered`'s twin) — a page holding an older
frame's token is refused with "press Download again" rather than handed a file from a view nobody is
looking at.

**AND IT IS `__event` BECAUSE THAT IS THE ONE ADDRESS A PHONE CAN REACH.** The route used to be a listener
on `127.0.0.1:0` serving `GET /d/<token>`, and that URL is resolved by THE BROWSER'S machine: Xiaohu pressed
Download on his phone through the relay on 2026-10-28 and NOTHING happened, because 127.0.0.1 there is the
phone. The relay's worker carries `/d/<device>/a/<session>/app/<name>/...` (`relay/peer/sw_source.ts`
`CARRIED_FRAME`), so the app's own data path is the carriage that works from anywhere — and the loopback
listener is DELETED rather than kept beside it, because it served only the case the channel also serves.
`CHUNK_BYTES` is 512 KiB for a measured reason: 699,052 base64 bytes is ONE device-tunnel frame
(`MAX_PAYLOAD_BYTES` = 1 MiB) and ~4% of the relay's message cap (`MAX_MESSAGE_BYTES` = 16 MiB), while the
app's own socket carried 32 MiB without complaint — so nothing in the chain is near its limit, and a
several-MB file is a handful of answers instead of one frame nobody can watch fail.
ONE PRESS IS SEVERAL AWAITS, and that is the one thing not measured here: the `<a download>` is pressed in an
async continuation, not inside the gesture. Chrome does not care (measured, nine megabytes, panel sandbox);
NO iOS was available to this repo's rigs, and Safari is the one that could. If Xiaohu's phone refuses it, the
fallback is not another route — it is an anchor whose href is filled when the blob lands ("press again to
save"), which keeps the carriage and changes only the moment of the press.

**AND THE PANEL HAD TO BE ALLOWED TO SAVE ANYTHING — IT IS NOT SANDBOXED AT ALL NOW.** MEASURED 2026-10-28 in
headless Chrome against this rig: under `sandbox="allow-scripts allow-forms allow-same-origin"` a real
`<a download>` press fired NO download event, for a same-origin and for a cross-origin attachment URL alike;
with **`allow-downloads`** added, both fired. THAT IS HISTORY: on 2026-11-06 `client/conversation.js`
`makeFrame` stopped setting the attribute at all (with allow-scripts beside allow-same-origin it was
escapable, and Chrome said so on every app open), so an app frame saves a file without asking and
`allow-downloads` gates nothing — the rig's harness carries no sandbox either, which is the panel's own
shape. The rig's cell saves NINE MEGABYTES through the real chunks and reads the file back off disk
(`folder_check.ts` 7h, 7h2), and that cell is what found the defect below.

**THE SAVE WAS CANCELLED BY THE PAGE'S OWN LINK HANDLER** (card t20261109-172208-f444, 2026-11-09: the ONE
real defect among the seven red claims the rig had carried since 2026-10-28). `handToBrowser` saves a file
by pressing an anchor it made — `href` the blob, `download` the file's own name — and `src/app.js`'s one
document click listener cancels EVERY anchor's default action inside the panel's frame (the markdown-link
rule). So in the panel, the one place a human presses Download, the nine megabytes arrived, the blob was
made, the press was cancelled, and Chrome saved NOTHING, with no sentence either (`say("")` cleared the one
it had just said). Top-level the same press saved to disk, because the listener returns before the frame
branch — which is why no rig that pressed Download outside the panel ever saw it. **FIXED** in the click
listener: an anchor carrying `download` is the browser's act, and the handler returns before cancelling
anything. `tests/app_viewer_edit_test.ts` ("a save anchor is not a link — its press is the browser's") is
red with the guard removed (measured).
