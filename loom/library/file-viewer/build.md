# file-viewer: the build

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## The build: `src/` is written, `assets/` is made (2026-11-09)

The owner's proposal, and this app is the first to do it: `app下面加上src和assets两个文件夹？一个是源代码一个是
bundle后的运行时的代码？这样app的代码也可以最小化。` — one folder for the source a person writes, one for what
a build produced and the runtime serves.

    cd loom/library/file-viewer && deno task build        # writes assets/, prints the size table

**LOOM DID NOT CHANGE.** An app's `--dir` IS its browser assets — `app_mcp.ts` says so in as many words
("loom has no opinion about the layout") — so the split is the app's own business and the whole mechanism
is `PAGE_DIR` pointing at `./assets/` instead of the page's source in `./src/`. `--page <dir>` still names another directory,
which is how a browser rig serves a page it has just built somewhere else.

**WHAT THE MINIFIER BOUGHT, as the build prints it** — the page, everything registered, 929,967 B before
and 826,590 B after (-11.1%; 331,027 -> 295,175 gzip):

    app.js                  minified   22,063 bytes    8,301 gzip   (was 118,620 / 42,135, -81.4%)
    code.js                 minified    6,543 bytes    2,675 gzip   (was  13,363 /  4,693, -51.0%)
    index.html              copied     32,882 bytes   12,046 gzip
    codemirror.js           copied    752,393 bytes  270,880 gzip
    codemirror.LICENSE.txt  copied     12,709 bytes    1,273 gzip

**AND THE NUMBER THAT MATTERS IS THE OTHER ONE.** The bundle is 81% of the page and was already minified
(`vendor/build.sh` builds it with `--minify`), so the whole-page percentage flatters nothing: what came off
the HAND-WRITTEN code is 131,983 -> 28,606 bytes. That is the page a PDF or an image is registered in —
`PAGE_LITE`, every byte but the bundle — which is **177,574 -> 74,197 bytes**, and the PDF's room
(`BUDGET` = `VIEWER_MAX_APP_BYTES` minus it) grew by 103,377 bytes. A 735 KB bundle in that page is still
the thing `tests/app_viewer_edit_test.ts`'s 176 KiB line guards against.

**WHY IT IS NOT BUNDLED.** `src/app.js` imports `./code.js` DYNAMICALLY and only for a text file, and
`code.js` is what pulls the bundle: that laziness is the whole reason a PDF costs 74 KB rather than 827 KB.
A `bundle: true` pass decides for itself which module is reached first and inlines the rest, so each file
is TRANSFORMED ON ITS OWN (`bundle: false`) with every specifier left as written — and the build asserts
that `./code.js` and `./codemirror.js` survive, because a build that quietly rewrote the graph would still
pass a size check.

**WHY `index.html` IS COPIED AND NOT MINIFIED.** It is 32,882 B, about a third comments and about half CSS,
and esbuild does not read HTML — a minifier for it would be a hand-written HTML parser standing between the
document and the four CSS/size gates that assert this page's rules by selector, to save 8 KB (0.9% of the
page). The comments it would strip are exactly the ones a reader needs, and they are all in `src/`.

**WHAT PROVES IT, rather than the size.** Three things, and the build fails on any of them:
`assets/app.js` must NOT contain `whereOf` or `editTimer` — two LOCALS the source declares, so one of them
surviving means the minifier never ran (a frame FIELD like `display` survives as `d.display` and would have
proved nothing); it must still contain `__event` and `code.js`; it must be over 1,000 bytes per line and
smaller than the same source through the same transformer with `minify: false`. And the directory:
`assets/` holds only files this build produces — anything else is PRUNED and named — and a SECOND build
writes nothing, so `deno task build && git status --porcelain` is empty. That is what says the committed
`assets/` is the build's output and not a stale copy of it.

**THE COMPONENTS IN `apps/shared/ui/` WERE NOT COMPILED FOR THIS PAGE.** They are plain `.ts` functions
returning strings, so an esbuild pass COULD make a browser module of them, and this app does not: it has its
own `src/app.js` + `src/code.js` ESM modules and no template layer at all, so there is nothing of that
library here to compile and nothing gained by introducing one. (The `markup` tag in that tree exists because
`deno fmt` reformats the CONTENT of a template tagged `html` — measured 2026-11-09 — which is a trap this
page never meets, having no tagged templates.)
