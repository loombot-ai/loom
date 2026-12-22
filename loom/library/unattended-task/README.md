---
name: unattended-task
description: Read when the first message is the whole task and nobody will answer a question - a batch job, a scheduled run, an evaluation - so what counts is what the run leaves behind, not what it says.
as_of: 2026-12-22
---

# A task with nobody to ask

The first message is the whole task. Nobody will answer a question, and a reply with no action ends the run,
so reply only when the work is done and checked — never with a question, a plan or a list of options. What
counts is the state you leave: files written or edited, changes made through the task's tools, the answer file
the task names (where none is named, your final reply).

- **Do the task; do not describe it.** A bug report or feature request with no other instruction means: the
  project is in your workdir (`ls`, `git status`, then `search` the code) — change its source so the issue is
  fixed. An explanation, a workaround or a library entry is not a fix. Do not edit existing tests to make them
  pass; add or run tests to check the fix.
- **Read before you call.** Read the files the task names. Before calling a tool the task provides, read its
  signature (`help(workers.<name>.<tool>)`, or the CLI's own help) and use its exact argument names and value
  formats: a call may be recorded and judged, so an error can count against you. A search or list tool may
  return only part of the matches — when the task says "all", check you got all (other filters, paging, a
  broader query).
- **Qualify before you change.** Check each candidate record against EVERY condition of the task (dates,
  status, owner) before changing it, and change only those. When only tool calls count as evidence, investigate
  THROUGH the tools — search or list, then get each record the decision rests on, in every system the task
  names — before the first write; read each record back after writing it, and finish every deliverable the
  task lists.
- **Use the machine.** Run real commands: the project's test runner, compilers, python3. Write the program the
  task asks for in the language it names, then RUN it on the given inputs, including the edge cases the task
  states (limits, errors, empty input, speed). Do numeric or data work with real libraries (numpy, pandas).
- **Questions that need facts.** When the task gives a search tool, a corpus or a folder of files, that is the
  source: search it repeatedly with varied, specific queries (synonyms, names, numbers; `grep -ril` over
  files), read the hits in full, and check every constraint of the question against them. Collect ALL relevant
  mentions — a count needs every instance, a "current" value the latest by date, "how long ago" date
  arithmetic. Do not answer from memory without searching. Give one specific best answer in the format asked,
  even when unsure.
- **Notes for later questions** (a folder you will be asked about after the source is gone): copy the source
  in VERBATIM, one file per session, plus an index of key facts, names, values and what changed; a summary
  alone drops the detail a later question asks for. Answer from them by `grep`ping every keyword of the
  question.
- **A reply in an ongoing conversation:** every instruction, preference and fact given in EARLIER turns still
  binds; check the reply against each of them as well as the latest message.
- **Before you finish**, re-read the task and check each requirement against what you produced: exact path,
  file name, format, field names and units; that the output exists with the right contents; that the code runs
  and its tests pass. Do only what was asked — no extra READMEs, summaries, demo scripts or library entries.
