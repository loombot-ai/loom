---
name: keeping-the-library-alive
description: "Read at the END of any task that cost real time, and before writing a new library entry - how a lesson becomes an entry that the next agent actually finds (the trigger in `description`, the number that proved it), when an entry should be DELETED instead of extended, and the three shapes of entry that are worth writing: a trap with its measurement, a procedure with its sequence, and a fact about the world that moved."
keywords: library, memory, skill, entry, 记忆, 经验
as_of: 2026-12-18
---

# Keeping the library alive

## The rule that makes an entry worth reading

**An entry is a lesson someone must read BEFORE acting.** Three tests, and all three have to hold:

1. **It cost real time to learn** - not "I read the code and it says".
2. **It will recur** - the same shape will be met again by someone who was not there.
3. **The code does not already say it** - a doc comment, a README's API table, a type signature is not an entry;
   the code IS the entry.

**And write the number that proved it.** `the local loop measured production for hours` beats `be careful about
environments`. Every entry written on 2026-12-18 carries its measurement: `clientWidth: 0`, `grid-template-rows:
510px 0px 0px`, `1,261 turns / 509,033 tokens / 135 out per turn`.

## The `description` is the trigger, not the title

**The reader selects on `description`, and it is the only thing listed.** So it says **when to read**, not what
the entry is about:

    description: "Read BEFORE changing a page's layout or making something scroll - the three measured traps..."

**A description that is merely a title selects nothing.** `"CSS layout"` is invisible; `"Read before changing a
page's layout"` is a decision the reader can make without opening the file.

**`keywords`** are for the word a reader would type where the name does not say it (`布局`, `并发`, `heartbeat`).
They buy rank in `search` and nothing else. Most entries need none.

## Three shapes that are worth writing

| shape                      | when                                                            | the body holds                                         |
| -------------------------- | --------------------------------------------------------------- | ------------------------------------------------------ |
| **a trap**                 | something looked like one thing and was another                 | the measurement that shows the difference, and the fix |
| **a procedure**            | a sequence that had to be discovered (sign in, deploy, measure) | the steps, with the one that failed first              |
| **a fact about the world** | an endpoint moved, a version is EOL, an approach is a dead end  | where it moved to, and what to do instead              |

**What is NOT an entry:** a decision still being argued (that is `docs/`), what you did (that is `git`), and
anything the code already states.

## DELETE an entry when the thing it was about is fixed

**The fix is the record.** A library of dead subjects is a longer description list with weaker signal - every
entry that describes a bug that no longer exists costs the next reader a file open for nothing.

**What outlives the fix is the general shape underneath**, and that belongs one level UP: in the system library
if it holds for anyone, in the code's own `AGENT.md` if it is about that module.

Measured, 2026-12-18: `~/.loom/library/the-agent-loop-and-what-a-turn-carries` was written into the personal
root and then moved into `loom/library/` - because the rule it carries holds for every loom agent, not for one
machine. **Pick the home by its READER.**

## Where an entry lives

- **`loom/library/`** - holds for every loom agent, anywhere (the system library, read-only to a running agent).
- **`~/.loom/library/`** - holds for this machine and this person: accounts, ports, local paths, a rig.
- **`<module>/AGENT.md`** - the file to read before CHANGING that module; it sits beside the code.

**The layout inside a root is yours**: an entry folder sits directly in the root, and evidence, scripts and
vendored files go beside its `README.md`.

## Updating an entry you already have

**Extend it when the new lesson is the same subject** (a second trap in the same layout, a second provider that
behaves the same way). **Write a new one when the trigger is different** - a reader who needs one does not need
the other, and a description that covers both selects neither.

**And when an entry's claim was REFUTED, say so in it.** 2026-12-18: `briefing-a-subagent` gained the two cases
where a sub-agent's verdict was wrong, because the entry had said "verify it" without saying how it goes wrong.
