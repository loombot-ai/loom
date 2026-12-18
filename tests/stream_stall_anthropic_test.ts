/**
 * A stall is SILENCE, not total time — the Anthropic Messages SSE through loom's own client.
 *
 * The cases and the three protocols are `fixtures/stream_stall_cases.ts`; see its header for what each case must
 * show. One file per provider so `deno test --parallel` runs them side by side.
 */
import { removeScratchAtEnd } from "./fixtures/scratch.ts";
import { anthropic, midStreamCases, streamCases } from "./fixtures/stream_stall_cases.ts";

// Registered HERE, so the suite's per-file timing files these cases under this file (`Register`).
streamCases(anthropic, (t) => Deno.test(t));
midStreamCases(anthropic, (t) => Deno.test(t));

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
