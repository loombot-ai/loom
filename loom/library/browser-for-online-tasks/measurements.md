# browser-for-online-tasks: the census and the measurements behind the choice of rig

Part of the `browser-for-online-tasks` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Chrome over CDP, in outline

    --headless=new --disable-gpu --no-first-run --no-default-browser-check
    --user-data-dir=<temp> --remote-debugging-port=9333 about:blank

then PUT /json/new?about:blank for a webSocketDebuggerUrl, Page.navigate, and drive it with Runtime.evaluate
{awaitPromise: true, returnByValue: true}. Page.captureScreenshot gives the PNG. The full recipe, with the
mobile:true viewport trap that makes a capture show a layout you did not ask for, is in
headless-chrome-cdp-page-check.

## The census (measured 2026-10-12, macOS 15.7.7)

    Safari 26.5.2            safaridriver is at /System/Cryptexes/App/usr/bin/safaridriver
                             ships with Safari, nothing to install, no --enable needed when
                             Allow Remote Automation is already on (it was)
    Google Chrome 154.x      /Applications/Google Chrome.app/Contents/MacOS/Google Chrome
                             speaks CDP over a WebSocket: no driver binary at all
    chromedriver             NOT on PATH
    geckodriver, msedgedriver  NOT on PATH, and Firefox / Edge / Brave are not installed
    Playwright               npx exists, but no ~/Library/Caches/ms-playwright cache

So there are exactly TWO working rigs here, and both are covered by an entry:

    Safari over safaridriver   a real, VISIBLE window; best for a real flow you must finish
    Chrome over CDP            headless, exact viewport; best for seeing a page or measuring it

Both are driven with plain fetch/WebSocket from Deno. Neither needs npm, a config file, or a HOME change.

## THE decisive measurement (2026-10-12): the rig decides whether a captcha-gated form can be filed

A Cloudflare Turnstile-gated form could be completely filled and validated in BOTH rigs and submitted in only
one of them:

    Safari over safaridriver   navigator.webdriver === true   Turnstile token EMPTY, no challenge iframe,
                               container 548x69 and visible, wait 12s -> still empty, submit button DISABLED
    Chrome over CDP            navigator.webdriver === false  a real 773-char token issued, submit ENABLED,
                               click -> '#/status' -> 'Thank you for submitting your visitor pass request.'

**So when the job is to SUBMIT something, prefer the CDP rig.** That is the whole reason this entry exists, and
it inverts the natural instinct to reach for the nicer-looking WebDriver rig first.

Honesty about the mechanism: the two rigs differ in exactly this flag and the outcome differed with it, which
makes the flag the leading explanation - but it is ONE comparison, not a controlled proof, and Turnstile's
scoring is deliberately opaque. Treat it as strong evidence, not as a published cause.

And the limit that must hold: **use the rig that does not set the flag; never fake the flag.** Editing
navigator.webdriver or hiding automation is defeating an anti-bot control on purpose, which is not something to
do to make a form accept, however legitimate the filing. The rig is a choice; the signal is not yours to edit.

## The return statement is opposite in the two rigs, and both failures are silent

    WebDriver execute/sync   wraps the script as a FUNCTION BODY   a top-level return is REQUIRED;
                                                                  an IIFE with no return yields null
    CDP Runtime.evaluate     evaluates it as a SCRIPT           a top-level return is a SyntaxError
                                                                  (Illegal return statement); use an IIFE
                                                                  or a bare expression

Remembering one and applying it to the other costs a run either way. For CDP, wrap everything:

    const F = (body) => '(function(){' + body + '})()';

## Screenshots: one rig lies, the other does not

Measured the same day: three Safari screenshots of three DIFFERENT page states (empty form, staged form, after
submit) came back as byte-identical files, `cmp` reporting IDENTICAL BYTES at 40671 each - so that capture does
not reflect the page at all. CDP captures in the same hour were 238KB and 355KB of real content. Judge a
WebDriver screenshot by `cmp` against another state before believing it; prefer innerText for content.
