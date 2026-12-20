# briefing-a-subagent: when to delegate, and handing the work over

Part of the `briefing-a-subagent` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## HANDING OVER: THE WORK IS A CARD, AND THE REPORT IS AN AUDIT (2026-11-06)

Measured on 2026-11-06: one sub-agent got **six rounds** of instructions - a brief, then five `stdin`
follow-ups while it worked. It reported green gates, mutations and screenshots, and had **silently
dropped items from rounds three and four**; the owner found them one at a time on the deployed page.
Neither cause is carelessness: **a follow-up is not in the brief the agent is working from**, and **the
agent's success criterion IS its brief**, so a dropped round is invisible from inside.

- **The card is the brief.** Numbered acceptance items, the owner's words verbatim, and the reason for
  each. Every later instruction is an UPDATE to the card, and the message says so: `card <id>, new item
  N: ...`. One list, growing in one place.
- **The report ends with a table**: `item | done? | where (file:line or test) | evidence`, one row per
  numbered item **including the ones added mid-flight**. An agent asked for that table finds its own
  gaps; an agent asked for a summary does not.
- **Number the items.** "Delete the developer block and the phone" is two items, and the second is the
  one that gets lost.
- **Say which items are decisions.** "Check whether the consent flag is really read; if it is, stop and
  tell me" is not "delete the consent control" - only one survives contact with the code.
- **Do not stack a seventh round on an agent that has not audited six.** Ask for the table first.

AND WHEN THE WORK IS SMALL, DO NOT DELEGATE: one or two copy deletions cost more in brief, wait,
audit and fix than the edit itself. Delegation pays for work with its own gates - a check run, a
browser rig, a deploy.

# Briefing a sub-agent

## When delegating costs more than doing it

**Delegate when the work is parallel and independent** (three PRs, three files, three measurements). **Do it
yourself when the answer changes what you do next** - a sub-agent that comes back with a verdict you then have to
verify has cost two round trips for one answer.

## When to delegate WITHOUT being asked

**The owner should not have to say "use a sub-agent".** The default is wrong when it is "do everything in one
thread": three PRs to review, three files to read, three measurements to take are independent work, and one
thread does them one after another for no reason.

**Delegate when all three hold:**

1. **Independent** - the work does not need what another piece of it produces.
2. **Verifiable** - you can check the answer against the code or the numbers, so a wrong verdict costs one
   correction rather than a wrong ship.
3. **Not the next step** - if the answer changes what you do next, doing it yourself is one round trip and
   delegating is two.

Measured, 2026-12-18: the owner had to say "你可以把不同的任务交给不同的 subagents" after a night of serial work on
four pull requests that had nothing to do with each other.

## Reuse the sub-agent you have

**A sub-agent that has read this code remembers what it said about it.** `prreview2` reviewed #16 (a fake `ps`
and the seams routing around it), then #17 (removing the `ps` walk entirely), then #18 (a different module), then
#19 - and the reason it caught "the seams are gone but the real problem is untouched" on #14 and #16 is that it
**remembered its own earlier verdict**.

**So: send the next task to the same worker when it is the same neighbourhood**, and say what changed since:

    #14 changed: the two commits only removed the seams; the bound conflict is untouched.

A fresh sub-agent re-reads the context from zero, and a brief that only says "review #14" gets a first impression
rather than a comparison.
