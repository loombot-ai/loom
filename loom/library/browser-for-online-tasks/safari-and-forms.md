# browser-for-online-tasks: endpoints, forms, stakes, and whose browser it is

Part of the `browser-for-online-tasks` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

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

## Do not surprise anyone

Chrome here can be headless, but Safari is NOT: the window is real and visible on the machine, and the person
may be sitting in front of it. Say so before opening one, and close it when you are done.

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

---

# fetch failing is not the end of the task

A 403, an SPA skeleton, or a captcha means **fetch cannot do this**. It does not mean **nobody can**. Those are
different findings, and confusing them ends with you telling a person to go do by hand something you could have
finished. That is exactly what happened once (2026-10-12): a whole program was researched by fetch, a portal was
found to be an Angular SPA behind Cloudflare Turnstile with no discoverable JSON API, and the conclusion written
down was 'it cannot be submitted from code, go fill it in yourself' - while a working browser sat on the machine.

So when the deliverable is something that must be **completed** on a website - a submitted form, a booking, an
account, a captcha-gated flow - reach for a browser. Researching the backend by fetch stays the right FIRST move;
it is the LAST move it is not.

## Stakes, once you can actually submit

A browser makes submission possible, which raises the stakes rather than lowering them. A government or
financial form needs the person's own details, unguessed, and needs them to know you are about to file it.
Open the form, read the required fields out of the LIVE DOM, then ask for what is missing. Never invent an
identity to make a form accept, and never file on someone's behalf without asking first.

## Telling your browser from theirs before you kill anything

`close()` kills the process it spawned, but Chrome re-execs and leaves helpers behind, so a leftover `ps` line
is not proof the process is yours. **Prove it before killing**, because killing the person's own Chrome loses
their tabs:

    ps -Ao pid,args | grep -i 'Google Chrome' | grep -E 'remote-debugging-port|user-data-dir'
    lsof -p <pid> | grep <your --user-data-dir>
    ps -o pid,lstart -p <pid>

A Chrome with no debugging flags, no reference to your temp profile, and a start time BEFORE your run is
theirs. Leave it. Measured 2026-10-12: a leftover Chrome looked like mine, and `ps -o lstart` showed it had
started two days earlier with no debugging port - the person's own browser, correctly left running.
