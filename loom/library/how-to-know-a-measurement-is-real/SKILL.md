---
name: how-to-know-a-measurement-is-real
description: Read before saying 'it didn't work', 'it's not there', 'the fix had no effect' — or before trusting ANY check you just ran. The four ways a measurement lies to you, each costing a measured night, and the one question that catches all four: what should this number have been, under these conditions?
  as_of: 2026-10-18
---

# A number is not a measurement until you can say what it should have been

Four failures, one shape: a value was read, and its meaning was assumed instead of checked. Together they cost two days.

## 1. An empty search is evidence only if the thing could have been found

`grep startRemote bundle.js` → 0 matches, read as "the bundler removed it". The bundler had MINIFIED it:
the code was there, renamed. The search could never have succeeded, so its zero meant nothing.

Ask first: **could this name exist here at all?** A source identifier in a minified/bundled artifact,
a symbol in a compiled binary, a row in a table you just truncated. If the answer is no, do not search -
or search for something the transform preserves (a string literal, a URL path).

## 2. A record of the past is not a gauge

`The first 789 messages were compacted to keep it inside the context limit` describes an event that
ALREADY HAPPENED. It was read as "I am nearly full now". Two days of wrong decisions followed,
including handing work to someone else for a reason that did not exist.

Ask: **is this line the CURRENT state or a note about a past one?** Past tense, a count of something
already done, a log line, an archive pointer - all records. A gauge is a live reading you can re-take.

## 3. The verification ran against different bytes than the change

The local harness was pointed, by two hard-coded constants, at PRODUCTION. Every local round measured
the deployed code. Each fix "did nothing" - and the conclusion drawn was that the fix was wrong.

Ask: **is the thing under test the thing I just changed?** A harness that reaches production is worse
than no harness: it produces confident negatives.

## 4. A clean-looking run after a dirty one is not the same run

A dozen hot reloads, a few `kill -9`s and a wiped state directory later, the service stopped answering.
That was read as a bug in the code being edited. It was the instance.

Ask: **is the environment in a state where this measurement means anything?** Clean state, one change,
one run. When a service does not print its own "ready" line, it is not up - and nothing it says after
that is data.

## The question that catches all four

Before believing a value: **what should it have been, under these conditions?**

    grep count 0        -> should there be a match, given this transform?
    a line in a log     -> present tense or past?
    a passing test      -> did it load the bytes I edited?
    a failing service   -> did it ever start?

If you cannot answer, the number is not evidence yet - and saying "I don't know yet, let me check"
is always cheaper than a confident wrong guess. It is also the only sentence that keeps someone else
from acting on a fabricated fact.

## And the mirror: a comment describes what someone meant

A comment said `alias` cannot work here and that a plugin elsewhere did it. The code passed `alias:`
anyway - because that parameter WAS the plugin. Another comment named a function that did not exist.
Reading the comment and reading the code gave two different worlds, and the comment was trusted.

When a comment and a line disagree, the line is what runs. And a comment that describes the RIGHT
thing while the code does the WRONG thing costs more than no comment - it launders a bug.
