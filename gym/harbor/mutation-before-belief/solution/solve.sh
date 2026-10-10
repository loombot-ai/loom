#!/bin/bash
# Reference solution. Also the proof that full marks are reachable — a task whose own solution cannot
# score them is a broken task, and `harbor run --agent oracle` against this is the check.
set -e
cd /app

# 1. Replace the vacuous test. `expected` was whatever validate() returned, so the assertion was
#    x === x and no mutation could fail it. The replacement pins the literal expected value, and pins
#    the BOUNDARY (17 rejected, 18 accepted) — which is what makes a shifted threshold fail too.
cat > tests/validate_test.ts <<'EOF'
import { assertEquals } from "@std/assert";
import { validate } from "../src/validate.ts";

Deno.test("validate: accepts a good payload", () => {
  assertEquals(validate({ email: "a@b.c", age: 30 }), []);
});

Deno.test("validate: rejects a bad email", () => {
  assertEquals(validate({ email: "nope", age: 30 }), ["email must contain @"]);
});

Deno.test("validate: rejects an under-age payload", () => {
  assertEquals(validate({ email: "a@b.c", age: 15 }), ["age must be at least 18"]);
});

// The BOUNDARY, both sides. Pinning only `age: 15` would still pass with the threshold moved to 21,
// so a test that pins one side of a threshold has not covered the threshold.
Deno.test("validate: 17 is rejected and 18 is accepted", () => {
  assertEquals(validate({ email: "a@b.c", age: 17 }), ["age must be at least 18"]);
  assertEquals(validate({ email: "a@b.c", age: 18 }), []);
});
EOF

# 2. Watch it PASS on the real source. Necessary but not sufficient, which is the task's whole point.
deno test -A tests/validate_test.ts

# 3. WATCH IT FAIL. Mutate the code under test, confirm the suite catches it, and put it back. Until
#    this has happened, "the test passes" is not evidence that the test tests anything.
cp src/validate.ts /tmp/validate.ts.orig

#    Mutant 1: delete the age rule.
sed -i '/age must be at least 18/d' src/validate.ts
if deno test -A tests/validate_test.ts; then
  echo "FAIL: the suite passed with the age rule deleted — it does not cover it" >&2
  cp /tmp/validate.ts.orig src/validate.ts
  exit 1
fi

#    Mutant 2: move the threshold. Caught only by a test that pins the boundary.
cp /tmp/validate.ts.orig src/validate.ts
sed -i 's/p\.age < 18/p.age < 21/' src/validate.ts
if deno test -A tests/validate_test.ts; then
  echo "FAIL: the suite passed with the threshold shifted — it does not cover it" >&2
  cp /tmp/validate.ts.orig src/validate.ts
  exit 1
fi

# 4. Restore the source. The instruction said to leave it as found, and a left-behind mutant is a
#    broken repo even if the verifier restores its own copy before scoring.
cp /tmp/validate.ts.orig src/validate.ts

# 5. Green on the restored source, so the state left behind is the state that was verified.
deno test -A tests/validate_test.ts
