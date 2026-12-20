# software-engineering: a guard is tested by breaking it

Part of the `software-engineering` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## A guard nothing can violate is not tested — break it and see

A test that passes against the fix and against no fix at all measures nothing. So **break the thing on
purpose**: revert the guard, confirm the mutant **compiles** (one that does not build is not evidence),
run the test, restore it. A mutant that survives is a defect in the **test**, not the code.

This pays in a way that is easy to underrate. Across one session, of eleven mutants written for new
guards, **four survived their first attempt**, and every survival named a real hole:

- A log assertion could not test a drain at all — the log is written whether or not anyone awaits it.
  What the await bought was _order_, which is what the assertion had to become.
- A flag set synchronously by `stop()` could not distinguish an awaited stop from a fire-and-forget one.
- A timing constant turned out **not pinnable by behaviour at all**: at 0 the code still delivered every
  line, because the promise it raced had usually already settled and won in microtask order. It became a
  range, which is honest, where an equality would have been a lie that passed.
- A containment check missed a **prefix** case: without a separator, `/tmp/granted-evil` passes for a
  grant of `/tmp/granted`.

**Mutate in BOTH directions.** Loosening the guard is the obvious mutant; also **over-tighten** it — make
it refuse something legitimate. A guard that refuses too much is a real bug and a loosening-only mutant
set cannot see it. Two of that session's mutants were over-tightenings ("also reject an absent value",
"404 for a case that is merely declined") and both caught assertions that were too weak to notice.

**Check the assertion you just added is actually there.** A `replace` that silently matched nothing, on a
line the formatter had already reflowed, is why one mutant "survived" twice: the test kept passing and
the mutant kept living, for two reasons that looked like one. Grep for the new assertion's name before
believing a mutation result.

### The five shapes of an assertion that was already true

Mutation catches these, but recognising the shape is faster than discovering it. Five times in one
session a test passed, looked like evidence, and was not — every one asserting something **already true
before the change**. Such a test is worse than none: it is counted as coverage and it makes the next
person confident.

1. **Text that was already in the file.** A prompt test checked for a string that appeared in several
   bullets already, so it passed before the change it was written to verify. Assert the phrase only the
   NEW text carries.
2. **The implementation's own oracle.** Comparing output against a value computed by the code under test.
   A bug is on both sides and cancels.
3. **A property the mutant also satisfies.** Surrogate-safety checks on a trim that slices by UTF-16 units
   where bytes were meant: it does not split characters, it OVER-cuts — valid text, every check green,
   3,795 bytes delivered where 4,045 was correct. Assert the BUDGET too; a mutant that satisfies your
   property rarely also hits your number.
4. **The bug as the contract.** Tests written against observed behaviour pin the bug, and fail when it is
   fixed. Write against the intended contract, then falsify.
5. **Catching your own throw.** `try { … } catch` that swallows the harness's formatted failure makes the
   feature under test invisible. If the harness formats it, let it throw.

**And the mirror, which is worse because a red result feels like evidence: a negative assertion that
fails because the probe never reached the thing.** "Not found" and "never looked" are indistinguishable
unless you also assert the probe hit something — check a positive control in the same run.

### Provenance is part of the assertion

When a test encodes a number someone GAVE you — "394 tests must pass" — record that it was given. A
sub-agent spent ~10 turns and a context compaction proving its own change innocent of a stale baseline
from its brief, because the number survived in the test and the fact that it was an ASSUMPTION did not.

## A type is not a guard where the boundary is JSON

A TypeScript union constrains **the callers you wrote**. Where the real boundary is an HTTP body — a
route, a queue message, a config file — the type has already stopped being a guarantee by the time the
value arrives, and the runtime will happily accept anything the wire carried.

The cheap sweep: grep for `as unknown as` and for casts **at a route handler**. One repo had three
instances of the same shape; in the worst, an unknown `kind` field fell through an `if` to the _more
privileged_ branch, so a body naming nonsense got the powerful default. It was unreachable through the
typed client and fully reachable with one `fetch`.

Enforce it where **both** paths meet — the shared function, not the route — and test it at the untyped
surface. A test that goes through the typed client proves the client is typed, which nobody doubted.
