# repeated-work: background processes, scheduled wakes, and stopping what you started

Part of the `repeated-work` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## A side effect on a schedule — a background process, no wake at all

If the repeating work does not need to TELL you anything — refreshing a credential, rotating a file, keeping a cache warm — background it and forget it. A process started with `&` outlives the `repl_run` that started it — though not the REPL: it stays in the repl's process group, so `repl_stop` and the end of the run end it:

```js
await sh("nohup sh -c 'while :; do refresh-creds; sleep 3000; done' >/dev/null 2>&1 &");
return "credential refresher started";
```

Measured: it keeps running across later turns and later `repl_run` calls. It costs you **nothing** — no LLM turn per tick, no process budget, no waiting — because nobody has to wake up for it.

**The redirect is not decoration: `&` ALONE DOES NOT BACKGROUND.** `sh` reads the command's stdout to end-of-file, and a backgrounded child inherits that pipe, so the read does not finish until the child does. Measured: `sh('sleep 3 &')` returned after **3022ms** — it waited out the whole sleep — while `sh('sleep 3 >/dev/null 2>&1 &')` returned in **11ms**. Redirect both streams, every time, or you have written a slow synchronous call that looks asynchronous.

**NOT WITH `killAfterSec`. A bounded call owns everything it starts: when the call ends, so does its tree.** `sh(cmd, { killAfterSec })` runs in a process group of its own, and when the shell exits — on time or not — whatever it left running is killed. So `sh("server >log 2>&1 &", { killAfterSec: 30 })` returns with the server already dead. A plain `sh()` may leave things running until the repl stops; for one that has to outlive the RUN, see below.

**Keep the PID if you might want to stop it**, because loom does not list this process: it is absent from `help(workers)`, and the only thing that ends it is the repl ending (`repl_stop`, the run's end).

```js
const r = await sh("sleep 300 >/dev/null 2>&1 & echo $!");
pid = r.stdout.trim(); // a bare assignment, so a later call still has it
```

`echo $!` still reaches you because only the BACKGROUNDED command's streams were redirected, not the shell's. Then `await sh("kill " + pid)` — measured alive before, gone after. Without the PID you are reduced to `pkill -f '<pattern>'`, which will match anything else whose command line looks similar.

**This is the case for `startWorker.shell` over a backgrounded `sh`**: a worker has a NAME, so `stopWorker("hourly")` is a real kill with nothing to remember and nothing to match on.

## Something that must still be running AFTER the run — a server a later check needs

**Nothing that stays in the run's process groups outlives it.** Its end stops every repl's process group, and with it a backgrounded `sh` (`nohup` included) and a `startWorker.shell` worker with everything it started. Measured: a `nohup … &` child and a shell worker's child were both gone 2.5 s after the session closed; a child that had called `setsid()` itself survived, 3 runs of 3.

So when a task is checked after you finish and the check needs a server running, the first choice is that the check starts it — a test fixture, a start script the task names. When it must be you, start it the way services run: the program's own daemon mode first (`git daemon --detach`, `service nginx start`), which leaves the group by itself; else in a session of its own, so the run's end does not reach it:

```js
await sh("setsid nohup ./serve --port 8080 > serve.log 2>&1 < /dev/null & echo $!"); // Linux
```

macOS has no `setsid` command; python does the same, backgrounded the same way:

```js
await sh("nohup python3 -c 'import os,sys; os.setsid(); os.execvp(sys.argv[1], sys.argv[1:])' ./serve --port 8080 > serve.log 2>&1 < /dev/null & echo $!");
```

In a plain `sh()`, not with `killAfterSec`: a bounded call sweeps its group when it ends, which can be before the child has left it. A process started this way belongs to nobody — keep its PID — and keep its command line and its files out of `loom.tmpdir`, which is swept with the run (and a later loom start in this workdir stops an orphan whose command line names a finished run's folder).

## Be woken on a schedule — `startWorker.shell`

A shell worker runs a command and **every line it prints reaches you as a message**, even while you are parked. That is the one thing `sh` cannot do, since `sh` reports once, when the `repl_run` it is inside ends.

```js
await startWorker.shell("hourly", "while :; do sleep 3600; echo 'check the error count'; done");
// ...then get on with other work, or wait(). Each hour, that line wakes you.
```

Two things to know:

- **It keeps the run alive only while it speaks**, exactly like a sub-agent: a run that has answered waits the quiescence grace for it — two minutes — and then ends and stops it. So `stopWorker` one you no longer need — `await stopWorker("hourly")` — or a forgotten process holds the run for its two minutes. Measured on the tree before the grace landed: a `cat` left running turned a one-second test into a thirty-second one.
- **stderr goes only to its log**, so a program that natters on stderr cannot flood your context. `help(workers.<name>)` names its log folder — the harness decided it when the worker started, so it is documentation rather than state — and `workers.<name>.status()` says whether it is still running; read the log with code if you need it. A worker that has finished still holds nothing: `stopWorker(name)` on it just drops the record that was listing it.

You can also drive it — `workers.hourly.stdin(text)` reaches the real pipe — which is what makes an interactive program (a language repl, a debugger, an ssh session) usable at all.

**Do not use a sub-agent as a timer.** It costs an LLM turn per tick, and `wait` caps at 600 seconds, so "check hourly" becomes six turns an hour spent doing nothing.

## Stopping something you started

**A promise cannot be cancelled — JavaScript has no such thing.** What it has is COOPERATIVE cancellation: the loop checks a flag, and something else sets it. That works here with nothing extra, because globals persist across `repl_run` calls and a repl runs several at once:

```js
// one repl_run: the loop
running = true; // a bare assignment, so it survives this call
while (running) {
  await new Promise((r) => setTimeout(r, 1000));
  if (await somethingHappened()) return "here it is";
}
return "asked to stop";
```

```js
// a LATER repl_run, while that one is still going
running = false;
return "told it to stop";
```

Measured: the loop ends within one tick of the flag flipping. It works because the second call really does run while the first is still alive — that is what "a repl accepts another `repl_run`" means.

**Without a flag, your only lever is `repl_stop(name)`**, which kills the whole repl and everything in its namespace. That is why a long loop belongs in its OWN repl (`name`, `create: true`): stopping it then costs you nothing you wanted to keep.

**A `startWorker.shell` worker can be killed for real** — `await stopWorker("hourly")` sends SIGKILL, no cooperation required. That is the other reason to prefer a process for anything long-lived: not just that it can speak more than once, but that it can be STOPPED without asking it nicely.
