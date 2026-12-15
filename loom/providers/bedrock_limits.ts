/**
 * Bedrock's default output cap — the ONE copy, in a file with no imports.
 *
 * Its own file because two readers need it and one of them must not load the provider: `main.ts` quotes it
 * in `--help`, and importing `bedrock.ts` for one number would drag `@aws-sdk/client-bedrock-runtime` (~11MB,
 * ~62ms) into every run, including a `scripted:` gym trial, which `factory.ts` loads lazily to avoid.
 *
 * Room for the model's REASONING as well as its answer: Opus 5 emits `reasoningContent` blocks by default and
 * they spend output tokens, so a cap sized for an answer alone is consumed before any text appears — the turn
 * arrives with a reasoning block and nothing usable (`stopReason: max_tokens`). 8192 was enough for a toy
 * question and not for a coding turn over a long transcript. A turn that runs past even this cap on reasoning
 * alone is re-sent rather than fatal, a bounded number of times (`retry.ts` `ReasoningOnlyTurn`).
 */
export const BEDROCK_DEFAULT_MAX_TOKENS = 32768;
