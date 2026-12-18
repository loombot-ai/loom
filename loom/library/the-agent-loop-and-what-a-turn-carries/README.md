---
name: the-agent-loop-and-what-a-turn-carries
description: "Read BEFORE replying to a person in a loom agent session, or when a turn seems to stop on its own - what actually continues the loop (an ACTION, not prose), that several actions in one step run concurrently, and the measured case where a reply with no tool call ended the turn and the work was never done."
keywords: agent loop, turn, actions, tool call, 循环, 并发
as_of: 2026-12-18
---

# The loop is advanced by an ACTION, not by a sentence

## The rule, in one line

**A reply that carries no action ends the turn.** Prose alone is not a step: the harness has nothing to run, so
the loop stops and the person is left with a promise ("这条我在做") and no work behind it.

**Measured, 2026-12-18:** I wrote "这条我在做，不需要你再确认" as a plain reply. The turn ended there, the
browser measurement it announced never ran, and he had to tell me the rule afterwards:
`你说"这条我在做"的时候不能只是 response only。必须带上 actions，agent loop 才会继续。`

## Several actions in one step run CONCURRENTLY

**One step may carry more than one action, and the harness runs them at the same time** - not one after another.
Two consequences, both of them traps:

1. **Order is not implied.** If the second action depends on what the first returns, they do not belong in the
   same step. Put the dependent one in the NEXT step, after you have read the value.
2. **A step costs one round trip, not one per action.** So the cheap thing to do is put independent work in one
   step: three reads, two greps and a command cost the same as one of them. That is the whole reason a step is
   worth filling rather than spending one action at a time.

## What this looks like in practice

    step 1  read A, read B, grep C            (three actions, concurrent, one wait)
    step 2  edit D, using what step 1 found   (dependent on step 1, so it is its own step)
    step 3  run the test, read the output     (verification is its own step - never folded into the change)

**A step that only talks is a step that ends the turn.** If the next thing you want to happen is work, the step
has to carry the action that starts it.

## The other half: a long action outlives the step

**An action that runs long keeps going after the reply is sent**, and its value arrives later as a message. So
"start it and answer" is legitimate - what is NOT legitimate is "say you will start it" with no action at all.
