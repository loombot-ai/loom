---
name: repeated-work
description: "Read when something has to be waited on, polled, or done more than once — which shape to use, and why waiting is usually the WRONG move when other work is pending"
keywords: heartbeat, liveness, 心跳, 存活, 轮询
as_of: "2026-12-22"
---

# Work that repeats, and waiting for work that has not finished

**Pick the shape from the table below — and when something is running and other work is pending, do the other work instead of waiting.** The three shapes that start something which outlives the call — a background process, being woken on a schedule with `startWorker.shell`, and stopping what you started — are in [schedules-and-stopping.md](schedules-and-stopping.md); read it before starting any of them. None of them outlives the run; the same file says what to do when something must.

A `repl_run` sends **one value, when its body ends**. So a callback cannot report for you: by the time a `setTimeout` fires, the body that scheduled it has already returned and there is nothing left to send. Everything below follows from that.

Six shapes, and the FIRST one is the one most often missed. Read the table, then the section.

| You want                                           | Use                                       |
| -------------------------------------------------- | ----------------------------------------- |
| **other work is pending and something is running** | **do the other work — see below**         |
| to come back to something later                    | `wait(seconds)`                           |
| to know when a long thing finishes                 | just run it — it is promoted, and reports |
| to watch something until it changes                | a loop inside ONE `repl_run`              |
| a side effect on a schedule, no wake               | a background process (`sh` + `&`)         |
| to be woken on a schedule                          | `await startWorker.shell(name, cmd)`      |

## FIRST: is waiting your last move?

**Before calling `wait`, ask what else you were asked to do.** A promoted `repl_run` keeps running whether you
wait for it or not, so waiting buys nothing that carrying on does not also buy — and carrying on answers
something in the meantime. `wait` is correct only when you genuinely have no other move.

This is the failure mode, and it is easy to miss because **every individual `wait` looks reasonable**: a long
job is running, you have nothing to add about it, so you wait. Do that ten times and the person who asked you
three questions an hour ago still has no answers, while the job would have finished at exactly the same moment.

**Measured, one session:** 21 `wait` calls, **110 minutes** of wall clock, of which **64 minutes across 7 calls**
ran the full ceiling with nothing arriving. One returned early. The eval being waited on was untouched by any of
it. During that time four separate questions sat unanswered — and the person had to say _"why not answer my last
question in the meanwhile?"_, which is the tell that this had gone wrong rather than a preference about style.

### The check, in order

1. **Is a question outstanding?** Answer it. Research, read code, write the doc — none of that competes with a
   subprocess for anything but your own turns.
2. **Is there independent work on the task?** A fix in another file, a test to write, a commit to prepare.
3. **Can the waiting itself be folded in?** Put one status check at the END of a `repl_run` that does something
   useful, and you learn where the job is _and_ make progress in one turn.
4. **Only now**, if none of those apply, `wait`.

### What it looks like done right

```js
// A 40-minute eval is running. Rather than wait on it, do the real work and take its
// pulse in the same turn — the status line costs one extra `sh` and no extra turn.
const [answer, status] = await Promise.all([
  researchTheQuestionThatWasAsked(),
  sh("kubectl exec pod -- tail -1 run.log"),
]);
return { answer, jobStatus: status.stdout.trim() };
```

**The exception worth naming:** when the next thing you do genuinely depends on the result — you cannot write
the fix until you see which test failed — then waiting IS the work, and `wait` is right. The question is
whether the dependency is real or merely tidy.

## Come back later — `wait(seconds)`

`wait` is a **native tool, not something you call in a `repl_run`** — there is no `wait` in the repl, so `wait(300)` inside a body is a `ReferenceError`. Call it the way you call `repl_run`, with `seconds: 300`.

`seconds` is a **ceiling, not a timer**: it gives up after that long **even with nothing else running**, but returns the moment anything arrives — a message, or a `repl_run` in the same turn answering. So it never costs you news, and it is never a way to sleep for a fixed time. Use it instead of sleeping inside a `repl_run`: a sleep holds the turn open and buys nothing.

`wait()` with no argument is a different request: "wait for work I already started". It returns at once if none is running, because then nothing is coming.

## A long thing — do nothing special

Run it. If it outruns its window the `repl_run` is **promoted**: the tool result says it is still running, you carry on with other work, and the value arrives later as a `[loom] repl:<name>` message. You do not have to poll, and you must not — `wait()` is there for when you have nothing else to do.

## Watch until it changes — one `repl_run`, one return

The loop goes INSIDE the `repl_run`, and it returns **when there is news**:

```js
for (let i = 0; i < 20; i++) {
  await new Promise((r) => setTimeout(r, 30_000));
  const s = await check(); // whatever "check" means here
  if (s.changed) return s; // ← the only thing worth waking for
}
return "no change after 10 minutes";
```

This is better than a timer that reports every tick: you are woken because something **happened**, not because thirty seconds passed. Nineteen quiet ticks cost nothing at all.

Give it its own repl — call `repl_run` with `name: "watch"` and `create: true` alongside the `code` — so your main one stays free while it runs.

**Bound the loop.** An unbounded one holds a process until the run ends. Prefer a generous iteration count to `while (true)`.

## What is NOT available

- **Reporting twice from one `repl_run`.** Gather findings and return them together (`return { found, checked, failed }`), or split into separate calls. A shell worker is the exception, and being the exception is why it exists.
- **A `setTimeout` that outlives its `repl_run`.** It will run, but it cannot tell you anything, and it does not keep you awake.
