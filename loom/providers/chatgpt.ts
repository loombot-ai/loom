// THE CHATGPT-SUBSCRIPTION PROVIDER: a session paid for by a ChatGPT plan instead of a metered API key.
//
// IT IS THE ONE PROVIDER HERE THAT IS NOT `baseUrl + apiKey`. Every other adapter authenticates with a
// static secret against a published API; this one authenticates with the OAuth token CODEX CLI wrote when
// somebody signed in with their ChatGPT account, and calls the endpoint that subscription entitles:
//
//     POST https://chatgpt.com/backend-api/codex/responses
//
// THOSE FOUR FACTS — the file, the endpoint, the headers and the request body — were read out of the
// reference client rather than guessed, at `openai/codex` @ da279f6 (`main`, 2026-11-06):
//
//   codex-rs/model-provider-info/src/lib.rs   CHATGPT_CODEX_BASE_URL = "https://chatgpt.com/backend-api/codex"
//   codex-rs/codex-api/src/common.rs          `ResponsesApiRequest` — the body this file sends
//   codex-rs/login/src/token_data.rs          `TokenData` — what `auth.json`'s `tokens` holds
//   codex-rs/login/src/auth/storage.rs        `AuthDotJson` — the whole file
//   codex-rs/model-provider/src/bearer_auth_provider.rs  `Authorization: Bearer` + `chatgpt-account-id`
//
// **WHAT IS UNPROVEN, SAID PLAINLY: the real endpoint's answer.** The owner has no ChatGPT subscription
// yet, so nothing here has ever been on the wire to `chatgpt.com` — what the stub tests prove is that a
// server which speaks the documented shape gets the request this file builds, streams back the way this
// file reads, and that the three failures map to three sentences. The day he subscribes, ONE command
// settles it: `deno task test:live:chatgpt` (see the README's handoff section).
//
// ── THE TOKEN FILE IS AN INPUT, AND THE ONE THING THIS FILE MAY NOT DO WITH IT ────────────────────────
//
// It is READ AT CALL TIME, from `$CODEX_HOME/auth.json` (`~/.codex/auth.json` by default), on every turn.
// It is never copied, never cached in a field, never written back, and never logged — the provider holds
// the PATH and nothing else, so there is no member of this class that could be printed with the secret in
// it. `tests/chatgpt_provider_test.ts` asserts all four, the last two by grepping the bytes of every error
// message and every line this file can print.
//
// **AND SINCE 2026-11-06 THERE IS A SECOND CALLER, WHICH CHANGED NOTHING ABOUT THAT.** The settings page
// has to say whether this machine is signed in, so `loombot/codex_signin.ts` asks this module for the state
// (`codexSignInStatus`, at the bottom of the token-file section) and gets a PLAN NAME AND AN EXPIRY back —
// `CodexSignIn` has no token field, so the route has nothing to leak. The route `stat()`s the path to notice
// a sign-in landing; it never opens it. The one reader is still this one, and the walk test still says so.
//
// **NO REFRESH, AND THAT IS A DECISION RATHER THAN AN OMISSION.** The `access_token` — the one that actually
// goes on the wire — lives TEN DAYS (`exp`, measured 2026-11-06 on a real sign-in: 2026-11-16); it is the
// `id_token`, which is identity and not the API credential, that is an hour. So expiry is a ~10-day event and
// the state block shows that date. When it does arrive, Codex CLI renews by DOING WORK — a real call refreshes
// and writes the file back — but its refresh ROTATES the refresh token, and a client that rotates
// the token without persisting the new one leaves the file holding a spent one. The next thing to present
// that spent token is Codex CLI itself, and it is refused as `refresh_token_reused`. So a provider that
// refreshed "correctly" and did not write the file would break the owner's Codex CLI to serve one loom
// turn; a provider that DID write it would be writing a credential file that this directory's own rule
// (and the card that asked for this one) says it must never write. Both are worse than the third option,
// which is what is here: check `exp` before the request and refuse with a sentence naming the command that
// fixes it. A provider that says "sign in again" every ten days is shippable; one that 401s mid-session is not.
//
// **AND THE FAILURE IS SHAPED TO NOT LOOK LIKE A LOOM BUG**, which is this card's own risk: the endpoint
// is uncommitted and undocumented for third parties, so its 401/429/5xx are mapped to three sentences that
// say whose fault each one is and name the fallback (an `openai:` entry with an API key). A person reading
// "the ChatGPT subscription channel refused this token" knows what to do; a person reading "provider error:
// 401" files a bug against loom.
import { CHATGPT_URL } from "./config.ts";
import { OPENAI_LIMITS } from "./attachment_limits.ts";
import type { AssistantTurn, ChatMessage, GenerateOptions, Provider, ToolCall } from "./types.ts";
import {
  abortableSleep,
  ATTEMPTS,
  backoffMs,
  MidStreamError,
  retryAfterMs,
  StreamTruncatedError,
  withMidStreamRetry,
} from "./retry.ts";
import { UsageError } from "../usage_error.ts";
import { type HomeArg, homeOf } from "../home.ts";
import { join } from "@std/path";

// deno-lint-ignore no-explicit-any -- the Responses wire is a union of a dozen item shapes.
type Wire = Record<string, any>;

/** The path this endpoint is reached at, under the base URL the protocol owns. */
export const RESPONSES_PATH = "/responses";
/** What Codex CLI calls itself in the `originator` header; the endpoint refuses nothing without it, but
 * a client that is not Codex should say so rather than pretend. */
export const ORIGINATOR = "codex_cli_rs";
/** `$CODEX_HOME`, respected so a machine that moved its credential file still works. */
export const CODEX_HOME_VAR = "CODEX_HOME";
export const AUTH_FILE_NAME = "auth.json";
/** How much of the token's remaining life is too little to start a turn with. A request in flight when
 * the token expires fails at the endpoint with a 401 that the mapping below reports as "expired"; 60s is
 * the smallest window that keeps a turn that takes a minute from being that request. */
export const EXPIRY_SKEW_MS = 60_000;
export const DEFAULT_MAX_TOKENS = 32_000;

// ── the token file ───────────────────────────────────────────────────────────────────────────────

/** What one sign-in means to this provider: the token to send, and the facts needed to refuse EARLY
 * rather than 401 mid-turn. Note what is absent — there is no field holding the raw file and none holding
 * a second copy of the token. */
export interface CodexAuth {
  accessToken: string;
  /** Present in every `chatgpt`-mode file; NOT used (see the header — refreshing without persisting it
   * would burn the owner's Codex CLI login). Kept so a future reader can see it was there and declined. */
  refreshToken?: string;
  accountId?: string;
  /** `exp` of the access token, when it is a JWT that carries one. */
  expMs?: number;
  /** The plan the `id_token` claims (`plus`, `pro`, `business`, …), for a report to name. */
  plan?: string;
  /** Where it came from, so an error can name the file without the bytes. */
  path: string;
}

/** Where Codex CLI keeps its credential file: `$CODEX_HOME/auth.json`, else `~/.codex/auth.json`. */
export function codexAuthPath(
  opts: { home?: HomeArg; env?: (key: string) => string | undefined } = {},
): string {
  const env = opts.env ?? ((key: string) => Deno.env.get(key));
  const codexHome = env(CODEX_HOME_VAR)?.trim();
  if (codexHome) return join(codexHome, AUTH_FILE_NAME);
  const home = homeOf(opts.home);
  if (!home) {
    throw new UsageError(
      "the ChatGPT-subscription provider needs Codex CLI's credential file, and this process has no " +
        "HOME to look for it in: set CODEX_HOME to the directory holding auth.json",
    );
  }
  return join(home, ".codex", AUTH_FILE_NAME);
}

/**
 * A CREDENTIAL FILE THAT IS THERE AND CANNOT BE USED, with BOTH sentences a reader needs: `message` is the
 * long one below (file, command, plan, and that nothing was sent), and `why` is the SHORT one — what is
 * actually wrong with the file. The sign-in block on the settings page shows `why` (`codexSignInStatus`),
 * because a phone shows five lines where a terminal shows a page, and "holds an API key, not a ChatGPT
 * sign-in" is the half a person acts on. It is a `UsageError`, so every caller that refused these before
 * still does.
 */
export class CodexRefusal extends UsageError {
  constructor(readonly path: string, readonly why: string) {
    super(signInMessage(path, why));
  }
}

/**
 * THE SENTENCE A PERSON READS WHEN THERE IS NO SIGN-IN — the card's first requirement, and the reason it
 * is a function rather than three strings: it has to name the FILE (so a wrong CODEX_HOME is visible), the
 * COMMAND (`codex login`), and the PLAN the endpoint wants, in that order.
 */
export function signInMessage(authPath: string, why: string): string {
  return (
    `the ChatGPT-subscription provider is not signed in (${why}). ` +
    `It reads the token Codex CLI writes at ${authPath} and never one of its own, so: run \`codex login\` ` +
    `once on this machine with a ChatGPT plan (Plus, Pro or Business) that may use Codex, then start the ` +
    `session again. Nothing was changed and nothing was sent.`
  );
}

/** The claims of a JWT, or undefined for anything that is not one. No signature check: the token is
 * checked by the endpoint that issued it, and this is only ever asked for `exp`. */
export function jwtClaims(token: string): Wire | undefined {
  const parts = token.split(".");
  if (parts.length < 2) return undefined;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    const v = JSON.parse(new TextDecoder().decode(bytes));
    return v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The documented `auth.json` -> the four facts this provider needs, or a `UsageError` a person can act on.
 *
 * THE SHAPE IS CODEX CLI's `AuthDotJson` (`codex-rs/login/src/auth/storage.rs`), which is what is on the
 * wire at `~/.codex/auth.json`:
 *
 *     { "auth_mode": "chatgpt", "OPENAI_API_KEY": null,
 *       "tokens": { "id_token": "<jwt>", "access_token": "<jwt>", "refresh_token": "<opaque>",
 *                   "oauth_provenance": …, "login_owner_id": …, "account_id": "<uuid>" },
 *       "last_refresh": "2026-11-06T02:00:00Z" }
 *
 * **THE LAST TWO KEYS IN `tokens` ARE NOT READ, AND THAT IS A DECISION** (measured on a real file,
 * 2026-11-06, `deno run -A tools/codex_auth_shape.ts`): this provider reads `access_token`, `refresh_token`,
 * `account_id` and the `id_token`'s claims — the four the wire needs — and nothing reads `oauth_provenance`
 * or `login_owner_id`, whose meaning is Codex CLI's business. They are left alone rather than guessed at;
 * a provider that read them would be asserting something about a proto it has never seen the schema of.
 *
 * A FILE IN `apikey` MODE IS NOT A SIGN-IN and says so by name: it carries `OPENAI_API_KEY` and no
 * `tokens`, and quietly calling the subscription endpoint with a file that holds an API key would spend
 * the metered key while the person believes they are using their plan.
 */
export function parseCodexAuth(text: string, path: string): CodexAuth {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    const said = e instanceof Error ? e.message : String(e);
    throw new CodexRefusal(path, `${path} is not readable JSON: ${said}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new CodexRefusal(path, `${path} is not a JSON object`);
  }
  const file = raw as Wire;
  const tokens = (file.tokens ?? {}) as Wire;
  const accessToken = typeof tokens.access_token === "string" ? tokens.access_token.trim() : "";
  if (!accessToken) {
    const why = typeof file.OPENAI_API_KEY === "string" && file.OPENAI_API_KEY
      ? `${path} holds an API key, not a ChatGPT sign-in`
      : `${path} has no tokens.access_token`;
    throw new CodexRefusal(path, why);
  }
  const idClaims = typeof tokens.id_token === "string" ? jwtClaims(tokens.id_token) : undefined;
  const profile = idClaims?.["https://api.openai.com/auth"] as Wire | undefined;
  const exp = jwtClaims(accessToken)?.exp;
  return {
    accessToken,
    refreshToken: typeof tokens.refresh_token === "string" ? tokens.refresh_token : undefined,
    accountId: typeof tokens.account_id === "string" && tokens.account_id
      ? tokens.account_id
      : (typeof profile?.chatgpt_account_id === "string" ? profile.chatgpt_account_id : undefined),
    expMs: typeof exp === "number" && Number.isFinite(exp) ? exp * 1000 : undefined,
    plan: typeof profile?.chatgpt_plan_type === "string" ? profile.chatgpt_plan_type : undefined,
    path,
  };
}

/**
 * **THE ONLY READER OF THE CODEX CREDENTIAL FILE.** It is read NOW rather than memoised, which is the
 * whole point of the file being an input instead of a secret we copy — and it is the only function in
 * the tree that opens it: `loombot` may `stat()` the path (`codexAuthPath`) to notice a sign-in landing,
 * and may not read it. The sign-in block asks `codexSignInStatus` below, which calls THIS function and
 * projects it down to a plan and an expiry — so the page's state is a reader's answer, not a reader.
 *
 * THAT CLAIM IS A TEST, not a comment: `tests/chatgpt_provider_test.ts` walks `loom/`, `loombot/` and
 * `shared/` and asserts that EXACTLY ONE file both names the credential (`codexAuthPath` /
 * `readCodexAuth` / `AUTH_FILE_NAME`) and calls a file-reading API. A second reader — the shape this
 * boundary would fail in — turns the suite red instead of shipping.
 */
export function readCodexAuth(
  opts: { path?: string; home?: HomeArg; env?: (key: string) => string | undefined } = {},
): CodexAuth {
  const path = opts.path ?? codexAuthPath({ home: opts.home, env: opts.env });
  let text: string;
  try {
    text = Deno.readTextFileSync(path);
  } catch (e) {
    const notFound = e instanceof Deno.errors.NotFound;
    throw new UsageError(
      signInMessage(path, notFound ? `there is no ${path}` : `cannot read ${path}: ${said(e)}`),
    );
  }
  return parseCodexAuth(text, path);
}

/**
 * Why this sign-in cannot start a turn, or undefined when it can.
 *
 * Only `exp` is judged, and only when the token carries one: an opaque token has no local expiry, and the
 * endpoint's 401 is then the first honest word about it — which is why the 401 mapping exists even though
 * this check does.
 */
export function expiryProblem(auth: CodexAuth, now: number): string | undefined {
  if (auth.expMs === undefined) return undefined;
  if (auth.expMs - EXPIRY_SKEW_MS > now) return undefined;
  const at = new Date(auth.expMs).toISOString();
  return auth.expMs <= now
    ? `its access token expired at ${at}`
    : `its access token expires at ${at}, inside the ${EXPIRY_SKEW_MS / 1000}s a turn needs`;
}

function said(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * **THE FIVE STATES A SIGN-IN CAN BE IN, AS THE SETTINGS PAGE SAYS THEM** (2026-11-06), and each one is a
 * fact about the FILE rather than about a session: `absent` (no file), `ready` (a sign-in whose token is
 * good), `expired` (a sign-in whose token is past `exp`), `refused` (a file that is there and cannot be used
 * — an API key, unreadable JSON), and `signing-in`, which is NOT here: that one is a PROCESS, and it belongs
 * to whoever spawned `codex login`. This module answers the four it owns.
 */
export type CodexSignInKind = "ready" | "expired" | "refused" | "absent";

/**
 * WHAT THE SIGN-IN BLOCK MAY KNOW ABOUT THE CREDENTIAL FILE: a state, its SHORT reason, and the two claims a
 * person reads (the plan and when the access token dies).
 *
 * **THERE IS NO TOKEN FIELD, AND THAT IS THE TYPE DOING THE BOUNDARY'S WORK.** The one reader above returns
 * the whole `CodexAuth` — access token and refresh token included, because the provider needs them to make a
 * request — and this projection drops all of it. A page, a route and a log therefore have nothing to leak:
 * what travels is a plan name and an ISO date, both of them claims the token PAYLOAD states in public.
 */
export interface CodexSignIn {
  kind: CodexSignInKind;
  /** The file this is about, so a wrong `CODEX_HOME` is visible on the page instead of silently absent. */
  path: string;
  /** `chatgpt_plan_type` from the id token's claims: "plus", "pro", "business", … */
  plan?: string;
  /** `exp` of the access token, as an instant. A NUMBER FROM A CLAIM, never a token byte. */
  expiresAt?: string;
  /** For `refused`, what is wrong with the file; for the other three, a word for the state. */
  why: string;
}

/**
 * **THE FILE'S HALF OF THE SIGN-IN STATE — AND THE ONLY THING loombot MAY ASK ABOUT THE FILE.**
 *
 * It stats first and reads second, and the order is the boundary the card drew: a file that is not there is
 * answered as `absent` WITHOUT AN OPEN (there is nothing to open), and a file that is there is read through
 * `readCodexAuth` — the one reader — and then projected to `CodexSignIn`. So there is still exactly one place
 * in the tree that opens this file, and it is still this one; `tests/chatgpt_provider_test.ts` walks the tree
 * to keep it that way, and `tests/codex_login_test.ts` counts the opens.
 *
 * **IT IS NO LONGER THE WHOLE ANSWER, AND THAT IS THE OWNER'S MEASUREMENT (2026-11-06).** Whether this machine
 * is signed in is `codex login status`'s verdict, not a reading of the file: the CLI knows what its own file
 * means — an `apikey` mode, a token it cannot parse, whatever a later release writes — and a state decided from
 * a shape would be wrong the day the shape changed. So `loombot/codex_signin.ts` asks the CLI FIRST, and calls
 * this function only for the two CLAIMS a person reads (the plan, and when the token dies). Called on its own,
 * as a fallback on a machine with no CLI installed, it answers the file honestly and says which file.
 */
export function codexSignInStatus(
  opts: { home?: HomeArg; env?: (key: string) => string | undefined; now?: number } = {},
): CodexSignIn {
  const path = codexAuthPath({ home: opts.home, env: opts.env });
  const now = opts.now ?? Date.now();
  // THE METADATA FIRST: whether there is a file at all is a `stat`, and an absent one is answered as absent
  // with no open anywhere near it.
  try {
    Deno.statSync(path);
  } catch {
    return { kind: "absent", path, why: "not signed in" };
  }
  let auth: CodexAuth;
  try {
    auth = readCodexAuth({ path });
  } catch (e) {
    return {
      kind: "refused",
      path,
      why: e instanceof CodexRefusal ? e.why : said(e),
    };
  }
  const expiresAt = auth.expMs === undefined ? undefined : new Date(auth.expMs).toISOString();
  const problem = expiryProblem(auth, now);
  if (problem) return { kind: "expired", path, plan: auth.plan, expiresAt, why: problem };
  return { kind: "ready", path, plan: auth.plan, expiresAt, why: "signed in" };
}

// ── the request ─────────────────────────────────────────────────────────────────────────────────

function asArray(v: unknown): Wire[] {
  return Array.isArray(v) ? (v as Wire[]) : [];
}

/** The words of a message's content, whatever shape it arrived in. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  return asArray(content).map((b) => (typeof b?.text === "string" ? b.text : "")).join("");
}

/**
 * loom's transcript -> the Responses API's `{instructions, input}`.
 *
 * THREE DIFFERENCES FROM THE CHAT-COMPLETIONS WIRE, and each one is a 400 if it is missed:
 *
 *  - there are no `role: "system"` messages; the system prompt is a top-level `instructions` string. Every
 *    leading system/developer message is folded into it, joined with a blank line, and the rest become
 *    input items.
 *  - a tool call and its result are two ITEMS in one flat list (`function_call`, `function_call_output`),
 *    not a `tool_calls` array on an assistant message and a `tool` message after it. `call_id` is the pair.
 *    loom's `ToolCall.id` is sent AS that call_id, so the history this provider builds is internally
 *    consistent whatever the id looks like — which is the only thing the endpoint can check it against
 *    with `store: false`.
 *  - a tool's schema is FLAT (`{type: "function", name, description, parameters}`), with no `function`
 *    wrapper — that wrapper is the chat-completions shape, and this is not that endpoint.
 *
 * `reasoning` is deliberately NOT round-tripped: a thinking item from another provider has no
 * `encrypted_content` this endpoint would accept, and one refused item in a history is refused on every
 * later turn. An assistant message's TEXT goes back as `output_text`, which is the part the model said.
 */
export function toResponsesInput(
  messages: ChatMessage[],
): { instructions: string; input: Wire[] } {
  const said: string[] = [];
  const input: Wire[] = [];
  for (const m of messages) {
    const role = String(m?.role ?? "");
    if (role === "system" || role === "developer") {
      const text = textOf(m.content);
      if (text.trim()) said.push(text);
      continue;
    }
    if (role === "user") {
      input.push({ type: "message", role: "user", content: inputParts(m.content) });
      continue;
    }
    if (role === "assistant") {
      const text = textOf(m.content);
      if (text.trim()) {
        input.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text }],
        });
      }
      for (const c of asArray(m.tool_calls)) {
        input.push({
          type: "function_call",
          call_id: String(c?.id ?? ""),
          name: String(c?.function?.name ?? ""),
          arguments: String(c?.function?.arguments ?? "{}"),
        });
      }
      continue;
    }
    if (role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: String(m.tool_call_id ?? ""),
        output: textOf(m.content),
      });
      continue;
    }
    // An unknown role is not dropped: dropping a message silently changes what the model is told happened.
    input.push({ type: "message", role: "user", content: inputParts(m.content) });
  }
  return { instructions: said.join("\n\n"), input };
}

/** One message's content as `input_*` parts. An image goes as a data URL (the shape `input_image` takes);
 * a document is a STATEMENT in text, because no document part has been observed on this endpoint and a
 * block the endpoint refuses is refused on every later request. */
function inputParts(content: unknown): Wire[] {
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : asArray(content);
  const parts: Wire[] = [];
  for (const b of blocks) {
    if (b?.type === "image") {
      const media = typeof b.media_type === "string" ? b.media_type : "image/png";
      parts.push({
        type: "input_image",
        image_url: `data:${media};base64,${String(b.data ?? "")}`,
      });
      continue;
    }
    if (b?.type === "document") {
      parts.push({
        type: "input_text",
        text:
          `[loom] ${String(b.title ?? "a document")} is a ${
            String(b.format ?? "file")
          } document, which ` +
          `this endpoint was not observed to take as an attachment, so it was not sent. Convert it to ` +
          `text or an image and attach that.`,
      });
      continue;
    }
    const text = typeof b?.text === "string" ? b.text : "";
    if (text) parts.push({ type: "input_text", text });
  }
  // An EMPTY part is refused by OpenAI's own API, and a message that says nothing must still say something:
  // the same rule `anthropic.ts`'s `nonBlank` applies, for the same measured reason.
  return parts.length ? parts : [{ type: "input_text", text: "(empty message)" }];
}

/**
 * THE BODY, field for field what `ResponsesApiRequest` sends (`codex-rs/codex-api/src/common.rs`), minus the
 * fields that are Codex's own routing (`service_tier`, `prompt_cache_key`, `client_metadata`).
 *
 * `store: false` IS NOT OPTIONAL: this endpoint does not keep responses, and every later turn carries the
 * whole history itself. `include: []` and `parallel_tool_calls: false` are the reference client's values —
 * `false` costs a model that would have called two tools at once a second turn, and buys the one request
 * shape that is known to be accepted.
 */
export function requestBody(o: {
  model: string;
  instructions?: string;
  input: Wire[];
  tools?: unknown[];
  maxTokens?: number;
}): Wire {
  const body: Wire = {
    model: o.model,
    stream: true,
    input: o.input,
    tool_choice: "auto",
    parallel_tool_calls: false,
    store: false,
    include: [],
  };
  if (o.instructions) body.instructions = o.instructions;
  if (o.tools?.length) {
    body.tools = o.tools.map((t) => ({ type: "function", ...(t as Wire) }));
  }
  if (o.maxTokens) body.max_output_tokens = o.maxTokens;
  return body;
}

// ── the answer ─────────────────────────────────────────────────────────────────────────────────

/** One `event:`/`data:` frame. Framing only — the payload is the caller's to parse, exactly as in
 * `anthropic.ts`, because the two streams share the FRAMING and nothing else. */
export function parseEvent(raw: string): { event: string; data: string } | undefined {
  let event = "message";
  const data: string[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (!trimmed || trimmed.startsWith(":")) continue;
    const colon = trimmed.indexOf(":");
    const field = colon === -1 ? trimmed : trimmed.slice(0, colon);
    let value = colon === -1 ? "" : trimmed.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  return data.length ? { event, data: data.join("\n") } : undefined;
}

/** The frames of a `text/event-stream` body. `cancel()` in the `finally` is what stops the download when
 * the assembler below throws on a `response.failed` — the body is still arriving at that point. */
export async function* sseEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let at: number;
      while ((at = buf.indexOf("\n\n")) !== -1) {
        const frame = parseEvent(buf.slice(0, at));
        buf = buf.slice(at + 2);
        if (frame) yield frame;
      }
    }
    const last = buf.trim() ? parseEvent(buf) : undefined;
    if (last) yield last;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** An error the endpoint REPORTED — an HTTP status before the stream, or an `error`/`response.failed`
 * event inside it (then `status` is undefined, and the code is classified by the table below). `message`
 * is the endpoint's own words, unchanged. */
export class ChatgptError extends Error {
  override name = "ChatgptError";
  constructor(
    readonly type: string,
    message: string,
    readonly status?: number,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

/** The codes this endpoint is known to use, as the HTTP status each stands for when an error arrives
 * MID-STREAM and has no status of its own (`response.failed` carries `error.code`). */
const CODE_STATUS: Record<string, number> = {
  invalid_request_error: 400,
  token_expired: 401,
  unauthorized: 401,
  authentication_error: 401,
  account_deactivated: 403,
  forbidden: 403,
  rate_limit_exceeded: 429,
  usage_limit_reached: 429,
  server_error: 500,
  internal_error: 500,
  overloaded: 503,
};

export function statusOf(e: ChatgptError): number | undefined {
  return e.status ?? CODE_STATUS[e.type];
}

/** The statuses a new request can fix: 408, 409, 429 and every 5xx — the same rule `anthropic.ts` uses,
 * and NOT 401: a token that was refused is refused again. */
export function transientStatus(s: number | undefined): boolean {
  return s === 408 || s === 409 || s === 429 || (s !== undefined && s >= 500);
}

function failureOf(e: Wire, fallback?: unknown): ChatgptError {
  const type = String(e?.code ?? fallback ?? e?.type ?? "error");
  const message = typeof e?.message === "string" && e.message ? e.message : "no message";
  return new ChatgptError(type, message);
}

/** One streamed answer, as the flat list of items the endpoint finished saying. */
export interface ChatgptTurn {
  id?: string;
  /** `output_text` deltas, in order. */
  text: string;
  /** Reasoning-summary deltas: NO part of `text`, and never shown — kept because it is the turn's own
   * thinking and dropping it would be a lie about what arrived. */
  reasoning?: string;
  items: Wire[];
  usage?: Wire;
  /** Set by `response.incomplete`: the model stopped early (`max_output_tokens`), which is a truncated
   * answer rather than an error — the caller sees the words that did arrive. */
  incomplete?: string;
}

/**
 * THE STREAMED ANSWER, assembled. Every event re-arms the stall watchdog (`onEvent`), which is why it is
 * called before anything is parsed: `ping`s and deltas alike are "not silence".
 *
 * `response.completed` IS THE ONLY END. A stream that merely stops is a dropped connection and is retried
 * (`StreamTruncatedError`); a stream with no events at all is a server that does not speak this protocol.
 */
export async function assembleResponse(
  events: AsyncIterable<{ event: string; data: string }>,
  onEvent?: () => void,
): Promise<ChatgptTurn> {
  const out: ChatgptTurn = { text: "", items: [] };
  const byIndex = new Map<number, Wire>();
  const argsById = new Map<string, string>();
  const argsByIndex = new Map<number, string>();
  let n = 0;
  let done = false;
  for await (const ev of events) {
    n++;
    onEvent?.();
    let d: Wire;
    try {
      d = JSON.parse(ev.data);
    } catch {
      throw new ChatgptError(
        "unreadable_event",
        `an unreadable '${ev.event}' event: ${ev.data.slice(0, 200)}`,
      );
    }
    switch (d.type ?? ev.event) {
      case "response.created":
        out.id = String(d.response?.id ?? out.id ?? "");
        break;
      case "response.output_text.delta":
        out.text += String(d.delta ?? "");
        break;
      case "response.reasoning_summary_text.delta":
        out.reasoning = (out.reasoning ?? "") + String(d.delta ?? "");
        break;
      case "response.output_item.added":
      case "response.output_item.done":
        // `.done` is authoritative and overwrites `.added`: the added item of a function call has no
        // `arguments` yet.
        byIndex.set(Number(d.output_index ?? 0), { ...(d.item ?? {}) });
        break;
      case "response.function_call_arguments.delta": {
        const delta = String(d.delta ?? "");
        if (d.item_id !== undefined) {
          argsById.set(String(d.item_id), (argsById.get(String(d.item_id)) ?? "") + delta);
        }
        const i = Number(d.output_index ?? -1);
        if (i >= 0) argsByIndex.set(i, (argsByIndex.get(i) ?? "") + delta);
        break;
      }
      case "response.completed": {
        const r = (d.response ?? {}) as Wire;
        out.id = String(r.id ?? out.id ?? "");
        out.usage = r.usage;
        done = true;
        break;
      }
      case "response.incomplete": {
        const r = (d.response ?? {}) as Wire;
        out.id = String(r.id ?? out.id ?? "");
        out.usage = r.usage;
        out.incomplete = String(r.incomplete_details?.reason ?? "incomplete");
        done = true;
        break;
      }
      case "response.failed": {
        const r = (d.response ?? {}) as Wire;
        throw failureOf(r.error ?? d, r.error?.code);
      }
      case "error":
        throw failureOf(d, d.code);
      default:
        // New event types are documented as possible; an unknown one is not an error.
        break;
    }
  }
  if (n === 0) {
    throw new Error(
      "chatgpt: the endpoint answered a streaming request with no stream events — it may not speak the " +
        "Responses streaming protocol, or the connection closed before the first event",
    );
  }
  if (!done) throw new StreamTruncatedError("chatgpt");
  out.items = [...byIndex.entries()]
    .sort(([a], [b]) => a - b)
    .map(([index, item]) => {
      if (item.type !== "function_call" || item.arguments) return item;
      const filled = item.id !== undefined ? argsById.get(String(item.id)) : undefined;
      const args = filled ?? argsByIndex.get(index);
      return args === undefined ? item : { ...item, arguments: args };
    });
  return out;
}

function toolCallOf(item: Wire): ToolCall {
  const id = String(item.call_id ?? item.id ?? "");
  if (!id) {
    throw new Error(
      "chatgpt: the endpoint sent a function call with no call_id, so no result can be paired with it " +
        "and the next request would be refused for a call with no answer",
    );
  }
  const name = String(item.name ?? "");
  const raw = typeof item.arguments === "string"
    ? item.arguments
    : JSON.stringify(item.arguments ?? {});
  try {
    const v = JSON.parse(raw || "{}");
    const args = v && typeof v === "object" && !Array.isArray(v) ? v : {};
    return { id, name, arguments: args };
  } catch (e) {
    // The arguments arrived CUT OFF — `UnparsedArguments` is how the agent is told, and it answers the call
    // rather than running it on arguments the model never sent (`types.ts`, `agent.ts` `#dispatch`).
    return {
      id,
      name,
      arguments: {},
      unparsed: { raw, error: said(e), finishReason: item.status ?? undefined },
    };
  }
}

function usageOf(u: Wire | undefined): AssistantTurn["usage"] {
  if (!u) return undefined;
  const input = Number(u.input_tokens ?? 0);
  const output = Number(u.output_tokens ?? 0);
  if (!input && !output) return undefined;
  const cached = Number(u.input_tokens_details?.cached_tokens ?? 0);
  const usage: NonNullable<AssistantTurn["usage"]> = { input, output };
  if (cached) usage.cacheRead = cached;
  return usage;
}

/** The items as the one `AssistantTurn` the agent loop receives. */
export function toTurn(t: ChatgptTurn): AssistantTurn {
  const fromItems = t.items
    .filter((i) => i.type === "message")
    .map((i) => asArray(i.content))
    .flat()
    .filter((p) => p?.type === "output_text")
    .map((p) => String(p.text ?? ""))
    .join("");
  const text = t.text || fromItems;
  const toolCalls = t.items.filter((i) => i.type === "function_call").map(toolCallOf);
  if (!text.trim() && !toolCalls.length) {
    throw new Error(
      "chatgpt: the endpoint answered with no text and no tool call" +
        (t.incomplete ? ` (it stopped early: ${t.incomplete})` : ""),
    );
  }
  const reasoning = t.reasoning?.trim() ? { text: t.reasoning } : undefined;
  const turn: AssistantTurn = { text, toolCalls };
  const usage = usageOf(t.usage);
  if (usage) turn.usage = usage;
  if (reasoning) turn.reasoning = reasoning;
  return turn;
}

/**
 * THE THREE FAILURES, AS THREE SENTENCES — this card's risk, made answerable.
 *
 * Each names WHOSE fault it is and WHAT to do, because the worst outcome here is a person who reads a
 * refusal from an undocumented endpoint as "loom is broken". None of them can carry the token: nothing in
 * this file ever puts it anywhere but the `Authorization` header.
 */
export function channelError(e: ChatgptError, authPath: string): Error {
  const s = statusOf(e);
  if (s === 401 || s === 403) {
    return new Error(
      `the ChatGPT subscription channel refused this token (HTTP ${s} ${e.type}: ${e.message}). ` +
        `That is a sign-in that has expired or been revoked — not a loom fault, and not a code change: ` +
        `run \`codex login\` and loom reads the new token from ${authPath}. The fallback that does not ` +
        `depend on this subscription is an API key, as an \`openai:\` entry with OPENAI_API_KEY.`,
      { cause: e },
    );
  }
  if (s === 429) {
    return new Error(
      `the ChatGPT plan is rate-limited right now (HTTP 429 ${e.type}: ${e.message}). That is the ` +
        `subscription's own allowance rather than anything loom did, and the request was retried ` +
        `${ATTEMPTS} times. Wait a few minutes, or run this session on an API key instead.`,
      { cause: e },
    );
  }
  if (s !== undefined && s >= 500) {
    return new Error(
      `the ChatGPT backend failed (HTTP ${s} ${e.type}: ${e.message}). That is their side, not loom's, ` +
        `and the request was retried ${ATTEMPTS} times; the address this endpoint lives at is not ` +
        `documented for third parties and can change. An \`openai:\` entry with an API key is the fallback.`,
      { cause: e },
    );
  }
  return new Error(`chatgpt: ${s ?? "error"} ${e.type}: ${e.message}`, { cause: e });
}

async function httpError(res: Response): Promise<ChatgptError> {
  const text = (await res.text().catch(() => "")).slice(0, 500);
  let type = "http_" + res.status;
  let message = text || res.statusText || "HTTP " + res.status;
  try {
    const j = JSON.parse(text);
    if (j?.error?.code) type = String(j.error.code);
    else if (j?.error?.type) type = String(j.error.type);
    else if (j?.code) type = String(j.code);
    if (typeof j?.error?.message === "string") message = j.error.message;
    else if (typeof j?.message === "string") message = j.message;
    else if (typeof j?.detail === "string") message = j.detail;
  } catch {
    // Not JSON (a proxy's HTML page): the text is the best there is.
  }
  return new ChatgptError(type, message, res.status, retryAfterMs(res.headers));
}

/** Is this mid-stream failure one a NEW request can fix? An error standing for 408/429/5xx, a stream that
 * ended before `response.completed`, or a dropped socket. */
export function midStreamTransient(e: unknown): boolean {
  if (e instanceof StreamTruncatedError) return true;
  if (e instanceof ChatgptError) {
    if (e.status !== undefined) return false;
    const s = statusOf(e);
    return s === 408 || s === 429 || (s !== undefined && s >= 500);
  }
  return e instanceof TypeError &&
    /body|connection|network|terminated|socket|reset/i.test(e.message);
}

// ── the provider ───────────────────────────────────────────────────────────────────────────────

export interface ChatgptOptions {
  /** The base URL, WITHOUT the path: `chatgpt:MODEL@URL` and an entry's `baseUrl` reach this, and the one
   * use is a stub endpoint in a test. Default `CHATGPT_URL`. */
  baseUrl?: string;
  /** The credential file. A TEST SEAM and a CODEX_HOME-shaped override; default `codexAuthPath()`. */
  authPath?: string;
  /** A home to resolve the default auth path against. A TEST SEAM (`HomeArg`). */
  home?: HomeArg;
  /** `max_output_tokens`. Default `DEFAULT_MAX_TOKENS`. */
  maxTokens?: number;
  /** Requests before the stream starts, in all (429/5xx/network). Default `ATTEMPTS`. A TEST SEAM. */
  attempts?: number;
  /** Requests a stream failing mid-answer gets, in all. Default `ATTEMPTS`. A TEST SEAM. */
  midStreamTries?: number;
  /** The pre-stream backoff's sleep. A TEST SEAM, so a retry can be observed without waiting it. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** The clock the expiry check reads. A TEST SEAM. */
  now?: () => number;
  /** The id sent as `session_id`; random per provider otherwise. A TEST SEAM. */
  sessionId?: string;
}

export class ChatgptProvider implements Provider {
  /** OpenAI's own limits: this is their endpoint, and an image refused by it is refused on every later
   * request (see `attachment_limits.ts`). */
  readonly attachmentLimits = OPENAI_LIMITS;
  readonly url: string;
  /** The PATH and never the bytes: there is no member of this class holding the token, so no `console.log`
   * of a provider, no error page and no crash dump can print it. */
  readonly authPath: string;
  #maxTokens: number;
  #attempts: number;
  #midStreamTries: number;
  #sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  #now: () => number;
  #sessionId: string;

  constructor(readonly model: string, o: ChatgptOptions = {}) {
    if (!model?.trim()) {
      throw new UsageError(
        "bad provider: chatgpt: — no model. Write chatgpt:MODEL, e.g. chatgpt:gpt-5.1-codex",
      );
    }
    const base = (o.baseUrl?.trim() || CHATGPT_URL).replace(/\/+$/, "");
    this.url = base + RESPONSES_PATH;
    this.authPath = o.authPath ?? codexAuthPath({ home: o.home });
    this.#maxTokens = o.maxTokens ?? DEFAULT_MAX_TOKENS;
    this.#attempts = Math.max(1, o.attempts ?? ATTEMPTS);
    this.#midStreamTries = Math.max(1, o.midStreamTries ?? ATTEMPTS);
    this.#sleep = o.sleep ?? abortableSleep;
    this.#now = o.now ?? (() => Date.now());
    this.#sessionId = o.sessionId ?? crypto.randomUUID();
    // NO TOKEN FILE, NO PROVIDER: refused HERE, before a turn, exactly as `anthropic:` refuses a missing
    // key. A provider that only discovers it at the first request produces a failed session instead of a
    // sentence, and the session is the thing the person was looking at.
    const problem = this.#signInProblem(readCodexAuth({ path: this.authPath }));
    if (problem) throw new UsageError(signInMessage(this.authPath, problem));
  }

  #signInProblem(auth: CodexAuth): string | undefined {
    const expired = expiryProblem(auth, this.#now());
    if (!expired) return undefined;
    return auth.refreshToken
      ? `${expired}; Codex CLI holds a refresh token and will renew it, but this provider does not ` +
        `refresh (it never writes that file), so run \`codex login\` or open Codex CLI once`
      : `${expired}, and the file carries no refresh token to renew it with`;
  }

  async generate(
    messages: ChatMessage[],
    tools: unknown[],
    opts: GenerateOptions = {},
  ): Promise<AssistantTurn> {
    // READ AGAIN, EVERY TURN: a sign-in that happened after this process started is picked up on the next
    // turn, and an expired one is refused before anything is sent rather than days into a session.
    const auth = readCodexAuth({ path: this.authPath });
    const problem = this.#signInProblem(auth);
    if (problem) throw new UsageError(signInMessage(this.authPath, problem));
    const { instructions, input } = toResponsesInput(messages);
    const body = JSON.stringify(
      requestBody({ model: this.model, instructions, input, tools, maxTokens: this.#maxTokens }),
    );
    const once = async () => {
      let streaming = false;
      try {
        const res = await this.#send(body, auth, opts);
        streaming = true;
        const turn = await assembleResponse(sseEvents(res.body!), opts.onEvent);
        // An aborted body can end QUIETLY; a half-answer must not become the turn.
        opts.signal?.throwIfAborted();
        return turn;
      } catch (e) {
        if (opts.signal?.aborted) throw opts.signal.reason ?? e;
        if (e instanceof ChatgptError) {
          const s = statusOf(e);
          if (s === 401 || s === 403) throw channelError(e, this.authPath);
          if (streaming && midStreamTransient(e)) throw new MidStreamError("chatgpt", e);
          throw channelError(e, this.authPath);
        }
        if (streaming && midStreamTransient(e)) throw new MidStreamError("chatgpt", e);
        throw e;
      }
    };
    const out = await withMidStreamRetry(once, {
      label: "chatgpt",
      signal: opts.signal,
      tries: this.#midStreamTries,
      onRestart: opts.onRestart,
    });
    return toTurn(out);
  }

  /**
   * One POST, retried until a 200 arrives — `anthropic.ts`'s `#send`, with no SDK and no client.
   * 408/409/429/5xx and a network failure are retried, `ATTEMPTS` requests in all, `backoffMs` between them
   * (`retry.ts` announces each on stderr), or the response's `retry-after` when it names one (capped at 60 s, `RETRY_AFTER_MAX_MS`). A 200
   * hands its body back unread: from there a failure is MID-STREAM and `withMidStreamRetry`'s.
   */
  async #send(body: string, auth: CodexAuth, opts: GenerateOptions): Promise<Response> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "text/event-stream",
      authorization: `Bearer ${auth.accessToken}`,
      originator: ORIGINATOR,
      session_id: this.#sessionId,
      // The header the reference client sends on this endpoint. `chatgpt-account-id` is what selects WHICH
      // ChatGPT workspace a subscription with several of them pays from; without it the request is the
      // account's default.
      "openai-beta": "responses=experimental",
      ...(auth.accountId ? { "chatgpt-account-id": auth.accountId } : {}),
    };
    for (let attempt = 0;; attempt++) {
      opts.signal?.throwIfAborted();
      let res: Response;
      try {
        opts.onWire?.();
        res = await fetch(this.url, { method: "POST", headers, body, signal: opts.signal });
      } catch (e) {
        if (opts.signal?.aborted) throw opts.signal.reason ?? e;
        const why = said(e);
        if (attempt + 1 >= this.#attempts) {
          throw new Error(`chatgpt: could not reach ${this.url}: ${why}`, { cause: e });
        }
        await this.#sleep(
          backoffMs(attempt, `chatgpt (network: ${why.slice(0, 80)})`),
          opts.signal,
        );
        opts.onRestart?.();
        continue;
      }
      if (res.ok && res.body) return res;
      const err = res.ok
        ? new ChatgptError("http_error", "a 200 response with no body", res.status)
        : await httpError(res);
      if (!transientStatus(res.status) || attempt + 1 >= this.#attempts) {
        throw opts.signal?.aborted ? (opts.signal.reason ?? err) : err;
      }
      await this.#sleep(
        backoffMs(attempt, `chatgpt (HTTP ${res.status} ${err.type})`, err.retryAfter),
        opts.signal,
      );
      opts.onRestart?.();
    }
  }
}
