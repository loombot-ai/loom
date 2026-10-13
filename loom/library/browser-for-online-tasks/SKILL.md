---
name: browser-for-online-tasks
description: How to actually finish a task on a website from a repl - pick between Safari over safaridriver (a real window, for completing flows) and headless Chrome over CDP (exact viewport, for seeing pages), with the working recipe and a ready helper.
as_of: 2026-10-12
---

# Finishing something online, with a browser

## Pick the rig first

    must SUBMIT something (form, booking, captcha)   Safari over safaridriver - it is a real browser
                                                     and captchas are meant to pass in a real one
    must SEE or MEASURE a page (a rect, a width,      headless Chrome over CDP - exact viewport, no
    'does it paint', a screenshot worth looking at)   pairing, no visible window

Safari has one hard limit worth knowing before you start: the pairing is **machine-wide**. If another agent is
already driving Safari, your POST /session answers 500 'already paired with another WebDriver session', and a
second safaridriver on your own port will not help. Tell an ORPHANED driver (kill it) from a LIVE PEER's (do
not) before killing anything, or fall back to Chrome CDP.

## Safari, with the helper that sits beside this file

    const t = await loadTools('safari', '<library>/browser-for-online-tasks/safari.ts');
    await tools.safari.open();                 // starts safaridriver, waits for /status ready
    await tools.safari.newSession();           // fresh unauthenticated profile
    await tools.safari.goto('https://example.com/form', 3000);
    await tools.safari.text();                 // the page as text - the honest read of what loaded
    await tools.safari.js('return document.title');
    await tools.safari.type('#email', 'a@b.c');
    await tools.safari.click('#submit');
    await tools.safari.shot(loom.tmpdir + '/after.png');
    await tools.safari.close();                // ALWAYS: session plus driver process

Replace <library> with the path the entry was read from. The helper exports dispose(), so unloading the tools
namespace closes the browser too.

## The endpoints, if you would rather go direct

No client library, no WebSocket, no handshake - every step is a fetch against http://127.0.0.1:<port>:

    POST   /session                            capabilities; answers with the session id
    POST   /session/<id>/url                   navigate
    POST   /session/<id>/execute/sync          run a script (a function BODY - return explicitly)
    POST   /session/<id>/element               find one element, answers with its element id
    POST   /session/<id>/element/<eid>/click   scroll into view, then click
    POST   /session/<id>/element/<eid>/value   set a field, body { text: '...' }
    POST   /session/<id>/actions               raw pointer input, does NOT scroll
    GET    /session/<id>/screenshot            base64 PNG; save it and look
    DELETE /session/<id>                       end the session

## Wrapping it so a failure is readable

Every call answers with a value envelope and errors arrive INSIDE it rather than as an HTTP status, so a bare
fetch returns error text you then mistake for data. Unwrap once, centrally:

    const v = body && typeof body === 'object' && 'value' in body ? body.value : body;
    if (v && typeof v === 'object' && v.error) throw new Error(v.error + ': ' + (v.message || ''));

## Reading a form before filling it

Enumerate the live DOM rather than guessing selectors - one call tells you every field and its binding:

    return JSON.stringify([].slice.call(document.querySelectorAll('input,select,textarea,button'))
      .map(function (e) { return { tag: e.tagName, type: e.type, name: e.getAttribute('formcontrolname'),
      id: e.id, ph: e.placeholder }; }));

Angular Material and similar kits render a dropdown as a div with role=combobox, not a select, so a search for
'select' finds nothing and the field looks missing. Look for [role=combobox] and mat-select too.

## Chrome over CDP, in outline

    --headless=new --disable-gpu --no-first-run --no-default-browser-check
    --user-data-dir=<temp> --remote-debugging-port=9333 about:blank

then PUT /json/new?about:blank for a webSocketDebuggerUrl, Page.navigate, and drive it with Runtime.evaluate
{awaitPromise: true, returnByValue: true}. Page.captureScreenshot gives the PNG. The full recipe, with the
mobile:true viewport trap that makes a capture show a layout you did not ask for, is in
headless-chrome-cdp-page-check.

## Do not surprise anyone

Chrome here can be headless, but Safari is NOT: the window is real and visible on the machine, and the person
may be sitting in front of it. Say so before opening one, and close it when you are done.

## Chrome over CDP, with the helper (use this when you must SUBMIT)

    const c = await loadTools('chrome', '<library>/browser-for-online-tasks/chrome.ts');
    await c.launch({ headless: false, url: 'about:blank' });   // headed: headless is more likely to be flagged
    await c.attach();                                          // /json/new -> websocket, Page+Runtime enabled
    await c.goto('https://example.com/form', 8000);
    await c.ev('JSON.stringify({webdriver: navigator.webdriver})');   // expect false
    await c.ev(F('var el=document.querySelector("#email"); ...; return true;'));
    await c.wait(1000);                                        // sleeps IN the page, not in Deno
    await c.shot(loom.tmpdir + '/after.png');
    await c.close();                                           // drops the socket and kills Chrome

with F as above. `Runtime.evaluate` uses awaitPromise:true, so an expression returning a promise is awaited
for you - which is what c.wait uses. The full CDP recipe, including the mobile:true viewport trap that makes a
capture show a layout you never asked for, is in the headless-chrome-cdp-page-check entry.

## Filling a form that will not accept a fake keystroke

Setting `.value` directly leaves the framework's model empty, so the form stays invalid and the submit button
stays disabled. Go through the native setter and fire the events the framework listens to:

    var set = function (sel, v) {
      var el = document.querySelector(sel);
      var d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      d.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.blur();
    };

For a kit dropdown (Angular Material renders mat-select, not select) click the control, wait ~1s, then click
the mat-option whose innerText matches. For a datepicker, click the calendar toggle and then the day cell - and
read the cells' aria-disabled, which is how you learn which dates are even offered (a date outside the booking
window is disabled exactly like a full quota, so check which before reporting that a day is unavailable).

**Check the button's `disabled` property and read the fields back before believing a fill worked.** A form that
looks filled and a form the framework considers filled are different things, and the disabled button is what
tells them apart.
