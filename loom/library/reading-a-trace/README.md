---
name: reading-a-trace
description: "Read when you need a detail a compaction summary omitted (the summary names the history file that holds it), or when you are reading another agent's trajectory — an ATIF file, a loom trace.jsonl or history-<n>.jsonl(.gz), a run folder, or any JSON of {role, content} messages such as a dataset's sessions — and it is too big for read(): load trace.ts and page it by step instead of reading it whole."
keywords: trajectory, ATIF, history, transcript, 轨迹
as_of: "2026-12-24"
---

# Reading a trace by step

**Load [trace.ts](trace.ts) and walk the trace a step at a time: `steps` for the map, `flags` for what went
wrong, `step` for the one you need.** A trace is a whole conversation, usually far past the repl's 8 KiB
output cap, so `read()` on it shows a head and a tail and nothing of the middle, which is where the detail
you want is.

```js
await loadTools("trace", "<this entry's folder>/trace.ts"); // the folder the library list names
const rows = await tools.trace.steps(path); // one row per step
const bad = await tools.trace.flags(path); // only the results that carry a flag
let p = await tools.trace.step(path, 12); // step 12 whole, first page
while (p.next !== null) p = await tools.trace.step(path, 12, { offset: p.next });
```

`path` is any of these, and the reader tells them apart by the data, not the name:

| what                            | example                                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------- |
| an ATIF trajectory (`steps`)    | Harbor's `trajectory.json`, loom's own `loom-trajectory.json`                      |
| JSON lines of `{role, content}` | loom's `trace.jsonl`, `history-<n>.jsonl` (what compaction n cut)                  |
| one JSON array of messages      | `[{"role": "user", "content": "..."}, ...]`                                        |
| such arrays one level down      | `{"messages": [...]}`; a dataset's sessions, `{"haystack_sessions": [[...], ...]}` |
| any of those files, gzipped     | `history-1.jsonl.gz` — a finished agent's files are kept as gz                     |
| a loom run folder               | the folder holding `root/` — its history files, then its trace                     |

`content` may be a string or a list of content blocks. A file of several conversations (a list of
sessions) gives each one's steps in turn, numbered on, and every row carries its `session` (from 1). A
dataset's other fields — the question, the answer, a parallel list of session dates — are not read; open
the file with `read` or JSON for those.

## The three functions

- **`steps(path)`** → `[{ i, source, tools, resultBytes, head, flags }]`. `i` is the number `step` takes;
  `source` is `system`, `user` or `agent`; `tools` the names the step called; `resultBytes` how big its
  results are; `head` its message (else its first call's arguments, else its first result) on one line;
  `flags` the union of its results' flags. Scan this first: the step you want is the one whose `head` or
  `resultBytes` says so.
- **`flags(path)`** → `[{ i, tool, flags, bytes, line }]`, one row per flagged result, `line` being the
  first line that raised a flag. The flags:
  - `TRUNC` — the output was cut (`output truncated`, `head+tail preview`, `read the rest from` …): what the
    agent saw was not the whole result.
  - `ERROR` — a traceback, `Error:`, an exception, a non-zero exit.
  - `REFUSED` — permission denied, `NotCapable`, forbidden.
  - `TIMEOUT` — timed out, `killed after`, deadline exceeded.
  - `NOTICE` — a `[loom]` line: the harness speaking, not the tool.
    A flag is a regex over the text, so it says where to look, not what happened: an `ERROR` in a file the
    agent printed on purpose is still an `ERROR`.
- **`step(path, i, { offset })`** → `{ text, next, total }`: step `i` rendered whole — message, reasoning,
  each call's arguments, each result — from `offset`. Each page fits the output cap once returned (JSON
  escaping included), `next` is the offset of the following page or `null` at the end, and the pages put
  together are the step exactly, so nothing is lost between them.

## What to know before trusting a row

- **A run folder is its ROOT agent.** A sub-agent's conversation is its own trace:
  `agents/<name>/trace/trace.jsonl` inside the run folder. An ATIF file is read for its top-level `steps`
  only; `subagent_trajectories` are not walked.
- **A run folder's numbering is not a single file's.** It can start with the run's system prompt, and it puts every `history-<n>.jsonl` before the live `trace.jsonl`, so its step 40 is not the
  live trace's step 40. Take `i` from `steps` on the same path you pass to `step`.
- **Each call reads the trace again** — for a run folder, it rebuilds the whole run's trajectory. That keeps
  the reader stateless; for a big run, keep the `steps` rows in a variable rather than calling it again.
