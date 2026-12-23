# `loom/providers/` — model backends

A **Provider** turns the running transcript + tool schemas into the next assistant turn (text and/or
tool calls). Swap providers without touching the agent loop. A spec string selects one via
`factory.ts`: `scripted:PATH.json` | `openai:MODEL@URL` | `bedrock:MODEL_ID[@URL[#http=1.1][&stream=off]]` | `anthropic:MODEL[@URL]` |
`chatgpt:MODEL[@URL]`. **No spec is
defaulted**, and `openai:` additionally needs an endpoint, after the `@` (`anthropic:` names one service, so its `@URL`
is optional and only for a proxy). A model name and an endpoint are independent facts
(one server, many models; one model, many servers), so both are required and both go in the one string —
which is what makes "endpoint forgotten" unrepresentable rather than merely diagnosed.

**A CUSTOM ENDPOINT IS HTTP/2, AND `#http=1.1` IS THE ONE WAY TO ASK FOR 1.1** (owner's decision,
2026-11-28 — it replaces an older rule that sent HTTP/1.1 to every named endpoint). `bedrock:MODEL@URL`
passes no `requestHandler`, so the SDK's own `NodeHttp2Handler` default stands, which is what a VPC
endpoint, a gateway and the service itself all speak; `bedrock:MODEL@URL#http=1.1` passes
`NodeHttpHandler` for an endpoint that speaks HTTP/1.1 only. A `#` FRAGMENT and not a query parameter,
because the URL's own query must survive: `http://proxy:4000/v1?x=1#http=1.1` keeps `?x=1` and the
fragment is loom's. Any other fragment is left alone — it is part of the URL. There is no environment
variable and no entry field for it, and the failure a 1.1-only endpoint gives without the fragment SAYS
the fragment: `this endpoint did not answer HTTP/2; if it speaks HTTP/1.1 only, write
bedrock:MODEL@URL#http=1.1` (`bedrock.ts` `httpProtocolError`). `bedrock_http1_endpoint_test.ts` pins
all three cases against real `node:http2` and `node:http` stubs.

**`#stream=off` STARTS BEDROCK ON THE NON-STREAMED `Converse`** (`/model/<id>/converse`), for a proxy that
serves that and 404s `/converse-stream`; `#http=1.1&stream=off` sets both (`factory.ts` `takeSpecFragment`).
The runtime fallback (below) fires only on the IAM refusal of the stream action, never on a 404, so this
fragment is the only way to such a proxy. The call is then bounded as a whole (`nonStreamTurnMs`: 480 s, or
`LOOM_FIRST_EVENT_MS` when larger — the whole reply is the first event here), and its `usage.jsonl` line
carries `streamed: false`. Pinned by `tests/bedrock_stream_off_test.ts`.

**WHO BUILDS THAT SPEC** is `config.ts`'s job, and since 2026-10-05 there are exactly two ways in
(`resolveProvider`): `--provider NAME` **SELECTS** an entry in `~/.loom/config.json` — its protocol, model,
endpoint, key name and context window are the entry's — and `--provider PROTOCOL:MODEL[@URL]` is a
**ONE-OFF** that saves nothing and reads the PROTOCOL's own key NAME out of the pii list (`OPENAI_API_KEY`,
`ANTHROPIC_API_KEY`, the AWS chain, none for `scripted`). A colon can therefore never be part of an entry
name, which `parseEntry` refuses outright — so `NAME:MODEL` is refused unless NAME is one of the four
protocols, and the message says what a one-off may carry. A SERVICE with a name of its own (SiliconFlow, a
vLLM box) is an ENTRY — protocol `openai` plus its `baseUrl` — and never a protocol.

**THE PAGE SUGGESTS THE ONES PEOPLE USE**: `config.ts` holds `PROTOCOL_SERVICES`,
KEYED BY PROTOCOL (anthropic -> the Messages API; openai -> OpenAI, SiliconFlow, DeepSeek, Groq,
OpenRouter; bedrock and scripted -> none), and each row is a label, an ENDPOINT and the NAME of the key
variable that goes with it. /settings' baseUrl box is a plain input with those rows as a `datalist`, and
choosing one fills BOTH boxes. It is DATA a form may offer and the adapters never read, which is what
stops a service from becoming a protocol again. `--model ID` is the ONE override on the command line;
`--max-context`/`--max-tokens` override the entry's window. The table below is the spec FORMAT
`factory.ts` parses, whichever door produced it.

**`url` AND `kind` ARE OLD SPELLINGS AND ARE REFUSED, BY NAME** (2026-11-04, deleting what 2026-10-05 added).
A real `~/.loom/config.json` once said `"url": "https://api.siliconflow.com/v1"`, and since `factory.ts` reads
`entry.baseUrl` that entry had no endpoint at all — with protocol `openai`, which requires one, that provider
had never worked. `parseEntry` then took the old spelling, `migrateConfigFile` (run by `loom/main.ts` at
start-up) rewrote the file with `baseUrl`, and an entry holding BOTH was refused rather than guessed at. The
same mechanism carried `kind` -> `protocol`. BOTH ARE GONE: `ENTRY_FIELDS` is the whole surface, and a file
still spelling `url` or `kind` FAILS AT THE READ with `providers.<name>.<field>: unknown field - an entry takes
only protocol, model, maxContext, maxTokens, baseUrl, keyEntry, region, profile`. Silently ignoring the field was
the option rejected: it would have left an entry with no endpoint, which is the same never-runs arrived at the
other way. A missing `keyEntry` is NOT invented: the adapter's own variable applies, and the diagnostics name it.

**WHERE THE KEY COMES FROM: the pii list (`~/.loom/pii.json`, 0600), and `keyEntry` NAMES IT.** An
entry's `keyEntry` is a pii ENTRY NAME — absent, the adapter's own default name applies
(`ADAPTER_KEY_VARS`) — and `resolveKey` reads that entry's literal. NO provider key is read out of the
environment any more: a value exported in the shell of whoever started loom is not a key. `~/.loom/pii.json`
is written by `loom pii add NAME KEY` or by the settings page's key row (`addPii` / `editPii`), and a key
saved there reaches the next provider built with no restart. The config holds a NAME and nothing worth
stealing; the value is masked everywhere a transcript goes. `keyvars.ts` scrubs `*_API_KEY` and `LOOM_*`
names from anything the agent starts, as a last line of defence rather than as the mechanism.

| File                   | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `types.ts`             | `Provider` interface (`generate(messages, tools) → AssistantTurn`), `ToolCall`, `AssistantTurn` (empty `toolCalls` = the agent has stopped producing), and the `ChatMessage` type (the provider chat format — distinct from a worker `Message`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `factory.ts`           | **`makeProvider(spec)`** — parses the `scripted:` / `openai:` / `bedrock:` / `anthropic:` spec into a Provider.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `scripted.ts`          | **`ScriptedProvider`** — replays a fixed list of turns (`{tool,args}` / `{tools:[…]}` / `{final}`), ignoring model input. Hermetic tests + `harbor solve`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `shared.ts`            | **`oldest`** and **`parseToolInput`** — the two helpers `bedrock.ts` and `anthropic.ts` share (round-2 D5); a tool input is always an OBJECT, as both APIs define it. The wire-shaped helpers stay per provider.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `openai.ts`            | **`OpenAIProvider`** — the official `openai` client against any OpenAI-compatible endpoint (Qwen/GLM/vLLM). Endpoint from `MODEL@URL`, required, no default and no env-var fallback; `OPENAI_API_KEY` optional, read by `factory.ts` (as `ANTHROPIC_API_KEY` is) and passed in (unset sends a placeholder, because the client throws on an empty one). Streams since 2026-09-25, and assembles the fragments; the assembled turn and the plain body are parsed in the SAME place, `parseCompletion`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `bedrock.ts`           | **`BedrockProvider`** — `BedrockRuntimeClient` + `ConverseCommand`. What this file owns is the MAPPING: loom transcript → Converse messages/toolConfig, cache-point placement, and reading a turn back. The transport, signing, retries and JSON are the SDK's.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `anthropic.ts`         | **`AnthropicProvider`** — the Anthropic Messages API direct (`anthropic:MODEL`, key from `ANTHROPIC_API_KEY`; `anthropic:MODEL@URL` for a proxy, key optional there). Raw `fetch` + a hand-rolled SSE reader, NO SDK, so loom's retry and stall logic are the only ones in charge: `#send` retries 408/409/429/5xx/529 and network failures (`ATTEMPTS`, `backoffMs`, `retry-after` obeyed up to `RETRY_AFTER_MAX_MS`, `x-should-retry` honoured), `withMidStreamRetry` takes a transient SSE `error` event, a failed body read or a stream with no `message_stop`, and every event (`ping` included) feeds the stall watchdog. Mirrors `bedrock.ts` feature for feature — same cache points (`cache_control: ephemeral`), same thinking field, same tool-streaming beta, same rejection mapping — plus redacted/multi-block thinking kept verbatim (`AssistantTurn.reasoning.blocks`). Cannot send Office documents (Messages reads PDF and text only): they become a note. `tests/anthropic_test.ts` (a local fake Messages API) and `tests/live/anthropic.ts` (skipped without a key). |
| `chatgpt.ts`           | **`ChatgptProvider`** — a **ChatGPT plan** through the OAuth token **Codex CLI** wrote (`$CODEX_HOME/auth.json`, else `~/.codex/auth.json`), against `https://chatgpt.com/backend-api/codex/responses`. **The token file is an INPUT**: read on every turn, never copied, never written, never logged, and it holds the PATH rather than the bytes. **NO REFRESH, on purpose** — Codex's refresh rotates the token, and a client that rotated it without persisting it would leave the file holding a spent one and break Codex CLI itself, so an expired token is REFUSED with a sentence naming `codex login`. The three failures are three sentences: 401/403 is a sign-in that expired (never a loom fault), 429 the plan's own allowance, 5xx their side — each naming an API key as the fallback. **OPT-IN BY NAME and absent from the form's menu** (`PROVIDER_OFFERED_PROTOCOLS`): the endpoint is undocumented for third parties. Handoff, and the one command for the day a subscription exists: the section at the end of this file.                                           |
| `cache_points.ts`      | **`cachePositions(count)`** — where the three rolling prompt-cache points go, and **`acceptsCachePoints`** — which models take points at all (Claude, Amazon Nova; measured by `tools/bedrock_cache_probe.ts`), and **`cacheTtls`** / **`acceptsTtl`** — their lifetimes and which models take one; shared by `bedrock.ts` and `anthropic.ts` so both cache the same prefix. Import-free, so `anthropic.ts` does not load the AWS SDK.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `aws_creds.ts`         | **`awsCredentials()`** (the SDK's `fromNodeProviderChain` — env, ini, SSO, `credential_process`, assume-role, ECS, IMDS, all in-process) and **`resolveRegion()`** (`AWS_REGION` → the profile's region via the SDK's ini loader → `us-east-1`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `retry.ts`             | The retry POLICY, not the mechanism: `ATTEMPTS`, `MAX_DELAY_MS`, the stall bounds `FIRST_EVENT_MS`/`SILENCE_MS`/`PREWIRE_MS`, and `backoffMs(attempt, label, retryAfter?)` — which is also where a retry is announced on stderr — plus `retryAfterMs(headers)` / `RETRY_AFTER_MAX_MS` for the one provider that retries without an SDK (`anthropic.ts`). Also `ReasoningOnlyTurn` — the empty turn whose reasoning ran into the output cap, which the parsers throw and `worker/agent.ts` re-sends up to `REASONING_RETRIES` times. Both SDKs do their own retrying; these are the numbers loom has measured reasons for.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `config.ts`            | **the provider a MACHINE has configured** — `~/.loom/config.json` (0600, atomic write): a `default` spec that makes `--provider` optional, and named entries (`protocol`, `baseUrl`, `keyEntry`, `region`, `profile`). **A KEY IS A PII ENTRY NAME AND NEVER A VALUE**: `keyEntry` names an entry in `~/.loom/pii.json` (0600) and the secret lives there, so the config can be read by a page and an agent alike and hold nothing worth stealing. A file that still carries a `key` is REFUSED by name, not ignored.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `attachment_limits.ts` | **`BEDROCK_LIMITS` / `ANTHROPIC_LIMITS` / `OPENAI_LIMITS`** — what each provider accepts in one image block, one document block and one REQUEST, quoted from its API reference (`ANTHROPIC_LIMITS`: restored for `anthropic.ts`, its image bytes corrected to 5 MiB of base64). A provider declares its own (`Provider.attachmentLimits`), and `imageBlock` refuses past them before a block can enter a transcript, since a refused block in a transcript is re-sent, and refused, on every later request.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

## Which key a request carries

One rule for an OpenAI- or Anthropic-protocol provider, a config entry and a one-off `PROTOCOL:MODEL@URL` alike
(`config.ts` `missingKeyEntry`, `factory.ts` `fromEntry` / `inner`), asked by every front end, by loombot's
startup line and settings page, and by `loom --doctor`:

| # | the entry                                                                                     | pii                         | what happens                                                                                                   |
| - | --------------------------------------------------------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 1 | names a `keyEntry`                                                                            | that name has a value       | that key is sent                                                                                               |
| 1 | names a `keyEntry`                                                                            | that name has no value      | refused at the first prompt, naming the key; nothing sent                                                      |
| 2 | no `keyEntry`                                                                                 | the protocol's default name | that key is sent (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`)                                                       |
| 3 | no `keyEntry`, a URL that is not the vendor's own                                             | none                        | sent with no key (an OpenAI client sends the placeholder `Bearer no-key-configured`): the proxy decides        |
| 4 | no `keyEntry`, the vendor's own host (or no URL, where the protocol has a default: Anthropic) | none                        | refused at the first prompt, naming the default key; nothing sent                                              |
| 5 | as 3, and the endpoint answers 401 or 403                                                     | none                        | `<url> refused the request without a key: add keyEntry to provider entry <name> (or put <DEFAULT_KEY> in pii)` |

The vendor's own hosts are the protocols' defaults, `OPENAI_DEFAULT_URL` and `ANTHROPIC_URL`.

## Images on the wire

**Three shape bugs the W4 live runs found**, all in `bedrock.ts`, all invisible until a real model
drove the harness:

- **A user message is not always a string.** An `output` message (an exec's own output) and a
  handoff both carry a `ContentBlock[]`; sending `{text: […]}` for one is what a bare `400 {}` from
  Converse looks like. `toBlocks()` now handles both, which is also what makes a returned `read()`
  reach a vision model.
- **All `toolResult`s for one turn must sit in ONE user message.** Parallel tool calls — two
  sessions in a turn, the idiom W4 invites — otherwise earn "Expected toolResult blocks at
  messages.N.content".
- **Image bytes are RAW, not base64.** The SDK base64-encodes `source.bytes` itself, so handing it the
  base64 string double-encodes it and the model answers `ValidationException: Could not process
  image`. Measured both ways against a real PNG on claude-haiku-4-5. This is the one API difference
  the SDK migration introduced, and vision is the feature it would have broken.
- **A MINIMUM image size is Bedrock's, not the API's.** MEASURED live 2026-10-02: a 1x1 PNG was REFUSED
  through Converse and ACCEPTED by the direct Messages API (the live case that pinned the refusal failed
  with no rejection at all and was deleted, as its own comment instructed). So `ANTHROPIC_LIMITS` has no
  floor, and anything of that shape belongs in `BEDROCK_LIMITS`.

A fourth, now **gone with `sigv4.ts`**: the canonical URI had to be double-encoded, because a Bedrock
model id contains a colon and `/model/…-v1%3A0/converse` must be signed as `%253A`. The SDK signs.

Vision (a returned `read(path)` Attachment) produces a neutral image block internally —
`{type:"image", media_type, data:<base64>}` (`imageBlock` in `loom/blocks.ts` reads the file in the harness, sniffs its bytes and base64-encodes it). The
model endpoint **can't read a local path**, so each provider **inlines the base64** into its own
content schema when it sends the transcript:

- **OpenAI-compatible / vLLM** (`openai.ts`) — a content part
  `{type:"image_url", image_url:{url:"data:image/png;base64,<B64>"}}` (vLLM accepts a data URI or an
  http URL for VL models). `toMessages` does that mapping — this was a TODO until the adapter landed.
  An image in a **tool result stays in the tool message**. A branch used to relocate it into a
  following user turn, because `api.openai.com` accepts only text parts in a `tool` role — deleted
  2026-09-14 as unproven weight: measured against a live vLLM serving a 27B VL model, vLLM takes the
  image inside the tool message and the model describes it; Bedrock takes it by construction
  (`ToolResultContentBlock` has an `ImageMember`). The OpenAI restriction was read off a type
  declaration and never exercised, and without the branch that case is a **400 naming the field** —
  loud, unlike dropping the image, which is the failure actually worth preventing.

  **A DOCUMENT is the other half of that, and a `file` part is never sent (fixed 2026-10-05).** It was
  `{type:"file", file:{filename, file_data:"data:…;base64,…"}}`, and SiliconFlow refuses it with
  `{"code":20029,"message":"Only text and image_url are supported."}` — no `param` and no path in the
  message, so nothing pointed at the block: the turn failed, and every later request, the rescue message
  included, was refused the same way. **Two things now keep the shape off the wire.** `imageBlock`
  (`loom/blocks.ts`) sends a PLAIN-TEXT file (md, txt) as a TEXT block — a `document` block is for
  formats that need parsing, like a PDF — and anything still arriving as a document (an older session
  file, or a pdf/docx) is stated as unavailable in the message's text instead of becoming a part this
  endpoint will refuse (`openai.ts` `documentNote`). The part types are the LOSS: `api.openai.com` takes
  a `file` part itself, and no endpoint was measured doing it. The BACKSTOP for a history that already
  holds a bad block is the agent's rewrite of the refused turn as text (`loom/refused_turn.ts`), which
  needs no location.
- **Bedrock Converse** (`bedrock.ts`) — `{image:{format:"png", source:{bytes:<Uint8Array>}}}`; handled
  by `toConverse`, which DECODES the base64 because the SDK re-encodes it.

Caveats: base64 inflates ~33% and a screenshot is thousands of VL tokens; endpoints cap per-image
size and image count. Downscale/cap images, and keep intermediate self-look images private (they
ride your own exec return, not the parent's context — see `loom-design.md` §5). The
target model must be VL to consume images (`loom-design.md` §9).

## Two settings that are not optional

**`maxTokens` is always sent.** Converse defaults Anthropic models to 512, which a code-mode agent
exceeds on any real answer. Worse than truncation: when the budget goes on reasoning the response
comes back with _no_ text block, and an agent that writes nothing to its buffer simply parks — which
reads as a task silently ignored rather than as a limit hit. Default 8192, `--max-tokens` to change
it.

**An empty turn raises.** `parseTurn` refuses a response with neither text nor a tool call, naming
`stopReason` — as `anthropic.ts` `parseMessage` and `openai.ts` `parseCompletion` do (`stop_reason`,
`finish_reason`). It is not a transport failure so nothing else would flag it, and the symptom it
produces is indistinguishable from the agent choosing to do nothing.

**A tool call whose `arguments` did not parse is ANSWERED, never run.** An OpenAI-compatible endpoint
assembles `arguments` from fragments the MODEL wrote, so a long call that reaches the output limit arrives
as JSON that stops mid-token — measured 2026-10-11: `Unterminated string in JSON at position 3147`, whose
throw parked the worker, because this harness treats a provider error as fatal on purpose (`retry.ts`).
`openai.ts` `parseCompletion` MARKS such a call (`types.ts` `ToolCall.unparsed`) instead of guessing `{}`:
`repl_list` and `wait` need no argument, so `{}` is a VALID call that really runs on arguments nobody sent.
`agent.ts` `#dispatch` answers it with a tool result naming the tool, the characters that arrived, the
parser's own words and `finish_reason`, and asks for the call again in smaller pieces — which is what lets
the session carry on. A call with no `id` cannot be answered at all (nothing can pair a result with it),
and that one stops the run naming all four facts rather than V8's sentence.

**Prompt caching is on, and it caches the whole prefix.** Not just the system prompt: loom's
transcript is append-only within a run, so everything before the newest messages is cacheable. A
92-turn session cost **5,036,718** input tokens with `cacheRead: 0` before this existed; measured on
a matched pair afterwards, billed input went from 4864 to 432.

Two limits, both verified against Bedrock rather than recalled: **four cache points maximum** (a
fifth earns `A maximum of 4 blocks with cache_control may be provided`) and a **5-minute default
TTL** (`cacheDetails: [{ttl: "5m"}]`). One point sits after the system prompt; the other three go on
the LAST message, on the message before the newest assistant turn (where the previous request ended,
so its tail is what this request reads), and on a stride-of-8 anchor (`cache_points.ts`). So each
turn reads everything the last one sent and writes only what it added. The tail point used to trail
by up to 7 messages, reasoning that a write costs more than a read — but the alternative to writing a
token is paying full input price for it every turn until the stride catches up. Measured 2026-09-27:
replaying 19,349 real requests, that tail was 52.7M uncached tokens (~12% of the bill); on an 11-turn
Opus 5.5 run the change took uncached input from 12,394 to 24. Always on where the model has it: there
is no switch (the `--no-cache` flag was removed, round-2 D3), and the MODEL decides — `acceptsCachePoints` (Claude and Amazon Nova)
gets points, every other model a request with none, because DeepSeek, Qwen, GLM, Mistral, MiniMax,
gpt-oss, Kimi, Llama, Grok and GPT-5.x all REFUSE one that carries them (measured on every text model
and profile in two regions, `tools/bedrock_cache_probe.json`; a test pins the gate to it). The cache
is an optimisation only; nothing may depend on it for correctness.

**TTLs, on a model that takes them** (`acceptsTtl`: Claude Opus 4.5–5.x, Sonnet 4.5–5, Haiku 4.5,
Fable 5; any other model gets no `ttl` field and today's request byte for byte). `cacheTtls`: the
system prompt's point and the stride point carry `ttl: "1h"`, the tail and the previous tail `5m` —
the tail even when it lands on a stride message. The next request's 1h marker then sits below its cache
hit: by Anthropic's documented rules (a breakpoint writes its own entry; 1h writes are billed for
B − A, B the highest 1h block after the hit A) it writes a 1-hour entry for free, and every later
request re-marks it, so after a pause under an hour only the last ≤8 messages are rewritten. A
previous tail before a 1h stride point is 1h too, for the documented order (1h before 5m). Every agent,
root and sub-agent alike: re-priced over 18k real requests, roots save $74–140 and sub-agents cost
+$5 at most (the system prompt's 1h write), `loom-hq/docs/tracking/findings/prompt-cache.md`.

Each turn's split is on its `handoff.log` line —
`context N tokens (cache read R, write W, uncached I; out O)`, and `write W of which 1h H` when part of
the write was under 1 hour (Bedrock `cacheDetails`, the API's `cache_creation`) — since `meta.json`
keeps totals only.

**A call is abortable.** `generate` takes a `signal`, handed to the SDK as `abortSignal`, because an
interrupt has no other way to stop a turn that is waiting on a model. The AWS client surfaces it as
`AbortError` rather than retrying — verified, because retrying an abort would defeat the interrupt.

**A stall IS bounded here — that changed, and this paragraph used to say the opposite.** A model call
that never answers is caught three ways now:

    PREWIRE_MS     = 10_000    nothing reached the HTTP handler — credentials, region or signing
    FIRST_EVENT_MS = 120_000   the answer STREAMS: no first event (prefill is 42s at 893k tokens)
    SILENCE_MS     = 30_000    no event since the last one — the dead connection mid-answer
    TURN_RETRIES   = 4         each fired bound is retried four times, with the client dropped

The argument that used to be here — "an interactive run has somebody there to press `Esc`, and an
unattended one is bounded by `rolloutTtlSec`" — was answered by measurement: **22 stalls in 3,292
logged turns (0.67%)**, each up to six minutes, and twice costing a sub-agent its entire context
because nobody was watching a child. `Esc` only helps where someone is looking.

The mechanism found behind them is worth knowing when you touch this file:
`@aws-sdk/credential-provider-process` runs `credential_process` as `promisify(exec)` **with no
timeout**, so a helper that never exits hangs credential resolution before a socket is ever opened —
which is why the pre-wire bound exists and why `discardClient()` drops the memoised Bedrock client
when our deadline fires. A retry that reused the client would re-enter the same wedge.
`loom-hq/docs/tracking/bugs/merged/provider-stall-nothing-sent-or-received.md` has the timings.

**Token usage is captured.** Every provider returns `usage` on the turn, and `AgentWorker`
accumulates it per worker into `describe()` — so `meta.json` says what a run cost and which agent
spent it. `lastInput` is the context high-water mark rather than a sum, because a transcript only
grows within a run: the newest turn's input is what every further turn pays again. Cache reads AND cache
writes are tracked separately, since folding them into the total makes a well-cached run look as
expensive as a cold one — and the write is the half that shows you a cache you are paying to fill and
never reading back. Both reach `meta.json`; the status row renders `cache 98% (wrote 12.4k)` and says
nothing at all when there is no cache traffic.

**Retries are patient by design**, because losing a turn costs far more than waiting for a rate limit
to clear. Two layers, both configuration rather than code of their own:

- **One ladder, about a minute** (`ATTEMPTS` 10, exponential from 0.5 s capped at 8 s): Bedrock's SDK
  55-62 s, `anthropic.ts`'s own loop 47.5-55 s, the OpenAI SDK's own schedule (`maxRetries` 10)
  41.6-55.5 s. It sits inside the 120 s first-event bound with room for the slowest prefill measured
  (42.3 s at 893k tokens), so a throttled start is never mistaken for a stall. **A server's
  `retry-after`** (or `retry-after-ms`) **is obeyed up to a minute** (`RETRY_AFTER_MAX_MS`, the official
  clients' number; longer waits the minute in loom's own loops, while the OpenAI SDK sleeps whatever it
  is sent): the server knows when its window reopens. So a ladder is
  about a minute unless the server asks for longer, and then the round ends one of two ways: the OpenAI
  SDK's ladder runs inside one request of ours, so the 120 s first-event bound ends that round;
  `anthropic.ts` and `chatgpt.ts` re-arm the bound for each request, so each obeyed wait (at most a
  minute) fits it and the round ends when their own ladder does (nine waits, at most about nine
  minutes). Either way the outer loop below takes over, so nothing waits without end.
- **Five rounds of it** (`withTurnDeadline`, `TURN_RETRIES` 4): a throttle or overload the ladder gave
  up on (429 / 503 / 529, `ThrottlingException`, `ServiceUnavailableException`; `throttled` in
  `retry.ts`) is sent again at once — a fresh client (Bedrock), a fresh request elsewhere — with no extra
  backoff, the ladder already waited, exactly as a fired deadline is. Total tolerance ≈ 5 × ~60 s, about
  five minutes when the server names no longer wait; then the turn fails with a `ThrottledError` that
  says so. **A 503 /
  `ServiceUnavailableException` gets at most two rounds** (`UNAVAILABLE_RETRIES` 1): a quota clears with
  patience, an outage a whole ladder did not clear is better reported in two minutes than in five. A
  refusal the server said not to retry (`x-should-retry: false`, OpenAI's `insufficient_quota`) gets no
  round at all. A
  stream that goes silent mid-answer is a deadline round too (`StreamSilenceError`), resent from the top
  with the partial answer discarded — a provider returns only a whole turn, so nothing of the partial one
  was ever executed; a `MidStreamError` keeps `withMidStreamRetry`'s own resends, as before. The AWS SDK's
  per-client retry quota cannot end a turn early: each Bedrock round has a new client, so a new bucket (the
  reasoning is under `TURN_RETRIES`).

In a conversation an exhausted budget still does not kill the session — see `worker/agent.ts`, which
parks instead of failing when someone is there to retry.

The retrying is the SDKs'; the numbers are loom's, passed in. For Bedrock that goes through
`ConfiguredRetryStrategy`, which takes a delay FUNCTION — chosen over a bare `maxAttempts` to keep the
`retrying in 2.3s` line on stderr, without which a long rollout riding out a rate limit looks
identical to one that has hung.

**A dead connection is bounded, a slow one is not** — and since 2026-09-25 that is literally true.
Both adapters STREAM (`ConverseStream`, `stream: true`) and assemble the answer into exactly the body a
non-streamed call returns (`assembleConverse`, `assembleCompletion`), so a stall is SILENCE: every event
re-arms the watchdog in `withTurnDeadline`, and nothing bounds the total. The numbers and the live
measurements behind them are in `retry.ts`; the request fields that make Bedrock's stream talk while the
model thinks and writes a tool call are `streamingFields` in `bedrock.ts`. What this replaced — a 90s
`requestTimeout`, a 600s OpenAI `timeout`, and a 180s whole-call deadline derived from them — could only
time the whole call, so it was also how long a dead connection took to notice.

## The ChatGPT subscription (`chatgpt:`) — the handoff

**WHAT IT IS.** A session paid for by a **ChatGPT plan** instead of a metered API key. OpenAI's own **Codex
CLI** signs in with a ChatGPT account (OAuth) and calls `https://chatgpt.com/backend-api/codex/responses`
with the token that sign-in produced; `chatgpt.ts` speaks the same endpoint with the same token, so a
third-party harness can run on that subscription without implementing the OAuth flow at all.

**WHICH PLAN.** The subscription the ChatGPT side grants to Codex: **Plus, Pro or Business** (an
`edu`/`enterprise` seat works where Codex itself is enabled for it). It is the PLAN the endpoint checks,
not a key: nothing here counts tokens and nothing bills per call — the limits are the plan's own, and they
arrive as a 429.

**THE TOKEN FILE.** `$CODEX_HOME/auth.json`, else `~/.codex/auth.json`, written by `codex login` and
refreshed by Codex CLI on its own runs. `chatgpt.ts` reads three fields out of it and nothing else:

```json
{
  "auth_mode": "chatgpt",
  "tokens": {
    "access_token": "<jwt>",
    "refresh_token": "<opaque>",
    "account_id": "<uuid>",
    "id_token": "<jwt, whose claims name the plan>"
  },
  "last_refresh": "2026-11-06T02:00:00Z"
}
```

**IT IS READ AT CALL TIME AND IS NEVER WRITTEN, COPIED OR LOGGED.** The provider holds the PATH; the bytes
live only inside one `generate()` call, and the only place they go is the `Authorization` header.
`tests/chatgpt_provider_test.ts` greps what the endpoint received, every error message and every line this
provider can print for the token — and there is no provider field holding it, so no crash dump can carry
it either.

**WHY THERE IS NO REFRESH — THE ONE PARAGRAPH TO READ BEFORE CHANGING ANY OF THIS.** Codex CLI renews the
token; `chatgpt.ts` does not, and the reason is not laziness.

**AND HOW LONG IT ACTUALLY LASTS — CORRECTED 2026-11-06 FROM A REAL SIGN-IN.** This section used to say
"about an hour", and that was wrong by an order of magnitude. Measured on the owner's own `auth.json`
(`deno run -A tools/codex_auth_shape.ts`): the `id_token` — identity, not the API credential — has an hour,
and **the `access_token`, the one that goes on the wire, has TEN DAYS** (`exp` = 2026-11-16 on a sign-in made
on the 6th). So "sign in again" is a ~10-day event, the block shows that date, and the token in the file a
person signs in for is the one the endpoint checks.

**THE PLAN IT SAYS IS THE FILE'S OWN WORD, AND IT CAN BE `free`.** The owner's reads `chatgpt_plan_type:
"free"`. The block shows it plainly "the free plan" and promises nothing: whether that plan may call the
Codex endpoint is the ENDPOINT's question and it has never been asked from this machine — `deno task
test:live:chatgpt` is the one command that asks it. What the block must never do is imply a subscription the
file does not claim.
Codex's refresh **rotates the refresh token**, so there are exactly two ways to renew and both are worse
than refusing:

- **refresh and do NOT write the file back** → the file keeps a refresh token ChatGPT has already spent,
  and the next thing to present it is Codex CLI itself, refused as `refresh_token_reused`. We would have
  **broken the owner's other tool** to serve one loom turn.
- **refresh and DO write it back** → loom becomes a **SECOND WRITER** of a file Codex is also writing,
  with no lock between them; whoever loses the race is logged out. The damage lands on Codex, at 2am,
  with nothing in loom's log to explain it.

So the provider refuses instead — a sentence naming `codex login` — and picks the new token up on the
next turn, because it reads the file every time. **IF YOU ARE HERE TO DELETE THIS: the file is Codex's,
not ours, and the day we write it we own that race.**

WHEN IT EXPIRES, in order:

1. `exp` of the access token is checked before the request (`EXPIRY_SKEW_MS = 60s`), and an expired one is
   refused — before a single byte goes out — with a sentence naming the expiry time, the file and
   `codex login`;
2. a 401/403 from the endpoint is reported as **the subscription channel's refusal** — "not a loom fault",
   with `codex login` and `OPENAI_API_KEY` as the two ways forward — so an expired token at 2am does not
   read as loom being broken;
3. an opaque token (no `exp` to read) is allowed, and then (2) is the first honest word about it.

To renew: `codex login` again, or simply run Codex CLI once — it refreshes on its own and writes the file.
loom picks the new token up on the next turn, because it reads the file every time.

**AND IT IS ON THE FORM NOW** (2026-11-06, the owner: he opened `add model` on his phone and found three
chips and four key-shaped fields). `chatgpt` is in `PROVIDER_OFFERED_PROTOCOLS`, and choosing it REPLACES
`baseUrl` and `keyEntry` with one block, because a subscription has neither: it is the token Codex CLI wrote.
What made offering it safe is that the block ANSWERS BEFORE ANYBODY SAVES —

- `GET /apis/provider/codex` (`loombot/codex_signin.ts`) answers one of five states: **absent**,
  **signing-in**, **ready** (the plan and when the token expires, both from the file's claims and never a
  token byte), **expired**, **refused** (what is wrong, in a sentence). **THE ORACLE IS `codex login
  status`**, not a reading of the file — measured 2026-11-06 on this machine: it writes to STDERR, exit 0
  means "some credential is configured" with the words saying which (`Logged in using ChatGPT` vs `API key
  configured - ***`), exit 1 means `Not logged in` or a parse error, it honours `CODEX_HOME`, and it costs
  47 ms. So an `apikey` file, a token the CLI cannot parse, and whatever a later release writes all get an
  answer that is right by definition. The file itself is read only for the two CLAIMS, and only when the
  CLI says ChatGPT;
- `POST` to the same path runs **`codex login`** as a process — argv, no shell, single-flight, and bounded
  at five minutes. While it runs, loombot `stat()`s the path and nothing else: it notices the sign-in LANDING
  by the file's mtime, and only then reads the claims, through this module's one reader
  (`codexSignInStatus` → `readCodexAuth`). `tests/chatgpt_provider_test.ts` walks the tree to keep the
  reader single and `tests/codex_login_test.ts` counts the opens;
- if `codex` is not on the PATH the block says so in one sentence and the press is not drawn.

So the undocumented-endpoint risk is unchanged and is now STATED WHERE THE PERSON IS: what the form offers is
the state of their own sign-in, and the first turn is the first turn, exactly as it is in Codex CLI. With no
token file there is still **no provider at all** — `makeProvider` refuses at BUILD time (before a session),
not on the first request.

**THE ONE RENEWAL LEFT ON THE TABLE, AND IT IS A FOLLOW-UP RATHER THAN AN OMISSION** (measured 2026-11-06):
`codex login` has no refresh subcommand — its subcommands are `status` and `help`, and its options are
`--with-api-key` / `--with-access-token`, both of which READ stdin. The CLI renews a token by DOING WORK: a
real call refreshes it and writes the file back itself. So a "background refresh" is `codex exec` with the
smallest possible prompt, run by loombot at the moment `exp` has passed, single-flight — and it must be
MEASURED FIRST whether `codex exec --ephemeral` writes the file back: a variant that does not would leave the
file holding a spent token, which is exactly the failure the "no refresh" section above exists to avoid.
Until that is measured, the block says `expired` and the press is one tap away. **NOT BUILT IN THIS CARD.**

**WHAT IS UNPROVEN, AND THE ONE COMMAND THAT PROVES IT.** `tests/chatgpt_provider_test.ts` drives a local
endpoint that speaks the shape read out of Codex CLI (`openai/codex` @ `da279f6`), so it proves the
request, the streaming parse, the three error mappings and the token discipline. **The real endpoint's
answer has never been seen from this machine — there is no subscription on it yet.** The day there is:

```sh
codex login                                              # once, with the ChatGPT plan
LOOM_LIVE_CHATGPT=gpt-5.1-codex deno task test:live:chatgpt
```

That prints the sign-in it found (file, plan, account, when the token expires — never the token), makes a
real text turn, makes a real tool call, and checks that a bogus token is reported as the channel's refusal
rather than as a loom fault. If it is green, nothing is left to do — the provider already works. If the
text turn fails while the bogus-token one passes, the endpoint exists and its REQUEST shape has moved: the
thing to change is `requestBody`/`toResponsesInput` in `chatgpt.ts`, and the model id may simply need to be
one Codex CLI itself uses.

**THREE FAILURES, THREE SENTENCES** (each names its own fault and the API-key fallback):

| what arrived                                      | what it means                              | what to do                                       |
| ------------------------------------------------- | ------------------------------------------ | ------------------------------------------------ |
| 401 / 403                                         | the sign-in expired or was revoked         | `codex login`, then the next turn works          |
| 429 `rate_limit_exceeded` / `usage_limit_reached` | the plan's allowance, not a bug            | wait, or use an `openai:` entry                  |
| 5xx                                               | their side, and the endpoint may be moving | retried `ATTEMPTS` times; use an `openai:` entry |

**A NOTE ON THE MODEL NAME.** `chatgpt:MODEL` takes whatever id Codex CLI is running (`gpt-5.1-codex` at
the time of writing). There is no list to check against here — the endpoint is the only thing that knows —
so a wrong id arrives as the endpoint's own `invalid_request_error`, which is loud and names the model it
did not recognise.
