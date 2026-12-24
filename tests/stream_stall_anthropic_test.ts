/**
 * A stall is SILENCE, not total time — the Anthropic Messages SSE through loom's own client.
 *
 * The cases and the three protocols are `fixtures/stream_stall_cases.ts`; see its header for what each case must
 * show. One file per provider so `deno test --parallel` runs them side by side.
 */
import { anthropic, midStreamCases, streamCases } from "./fixtures/stream_stall_cases.ts";

// Registered HERE, so the suite's per-file timing files these cases under this file (`Register`).
streamCases(anthropic, (t) => Deno.test(t));
midStreamCases(anthropic, (t) => Deno.test(t));
