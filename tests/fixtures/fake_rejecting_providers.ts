/**
 * Local stand-ins for Bedrock Converse and OpenAI chat/completions that REFUSE a poisoned request the
 * way the real services do, word for word.
 *
 * The Bedrock strings were measured live on 2026-09-25 against us.anthropic.claude-haiku-4-5 (one
 * `ConverseCommand` per shape, `maxAttempts: 1`): every one arrived as `ValidationException`, HTTP 400,
 * `$fault: "client"`. They are copied here verbatim, placeholders only where the service interpolates.
 * The rule each one enforces is the measured rule, so the fake refuses exactly what the service refused
 * and accepts what it accepted (whitespace beside real text, "\n\n" beside a tool call).
 *
 * The OpenAI strings were NOT measured tonight: there is no OpenAI key on this machine. The tool-pairing
 * message and its `param` are the ones OpenAI documents and returns (`invalid_request_error`); treat them
 * as the best-known shape, not a measurement.
 */

import { converseFrame, sseFrame } from "./fake_streams.ts";

// deno-lint-ignore no-explicit-any -- decoded JSON request bodies.
type Json = any;

export const BEDROCK = {
  blank: (i: number, j: number) =>
    "The text field in the ContentBlock object at messages." + i + ".content." + j +
    " is blank. Add text to the text field, and try again.",
  empty: (i: number) =>
    "The content field in the Message object at messages." + i +
    " is empty. Add a ContentBlock object to the content field and try again.",
  whitespace:
    "The model returned the following errors: messages: text content blocks must contain non-whitespace text",
  toolUseWithoutResult: (next: number, ids: string[]) =>
    "The model returned the following errors: messages." + next +
    ": `tool_use` ids were found without `tool_result` blocks immediately after: " +
    ids.join(", ") +
    ". Each `tool_use` block must have a corresponding `tool_result` block in the next message.",
  tooManyResults: (i: number) =>
    "The number of toolResult blocks at messages." + i +
    ".content exceeds the number of toolUse blocks of previous turn.",
  imageBytes: (i: number, j: number, n: number) =>
    "The model returned the following errors: messages." + i + ".content." + j +
    ".image.source.bytes: image exceeds 5 MB maximum: " + n + " bytes > 5242880 bytes",
  imageDims: (i: number, j: number) =>
    "The model returned the following errors: messages." + i + ".content." + j +
    ".image.source.bytes: At least one of the image dimensions exceed max allowed size: 8000 pixels",
  couldNotProcessImage: "The model returned the following errors: Could not process image",
  /**
   * The COUNT refusals, measured 2026-09-25 (see `providers/attachment_limits.ts` for the full table).
   * Both are per REQUEST — six documents spread over four messages is refused exactly as six in one
   * message is — which is what makes them unrecoverable once the transcript holds them.
   * NOTE THE CURLY APOSTROPHE: the service writes "can’t" (U+2019).
   */
  tooManyDocuments:
    "You can’t include more than 5 documents in a request. Reduce the number of documents and retry your request.",
  tooMuchMedia: (pages: number, images: number) =>
    "The model returned the following errors: Too much media: " + pages + " document pages + " +
    images +
    " images > 100",
  throttled: "Too many requests, please wait before trying again.",
};

/** PNG width/height from the IHDR chunk, or undefined when the bytes are not a PNG. */
function pngDims(b64: string): [number, number] | undefined {
  const head = atob(b64.slice(0, 32));
  if (!head.startsWith("\x89PNG")) return undefined;
  const u = (o: number) =>
    ((head.charCodeAt(o) << 24) | (head.charCodeAt(o + 1) << 16) | (head.charCodeAt(o + 2) << 8) |
      head.charCodeAt(o + 3)) >>> 0;
  return [u(16), u(20)];
}

/** The measured Converse rules, in the order the service reported them. Undefined means accepted. */
export function converseRejection(body: Json): string | undefined {
  const msgs: Json[] = body.messages ?? [];
  const real = (c: Json[]) => (c ?? []).filter((b) => !b.cachePoint);
  for (let i = 0; i < msgs.length; i++) {
    if (!real(msgs[i].content).length) return BEDROCK.empty(i);
    const c = msgs[i].content as Json[];
    for (let j = 0; j < c.length; j++) if (c[j].text === "") return BEDROCK.blank(i, j);
  }
  for (let i = 0; i < msgs.length; i++) {
    const results = msgs[i].content.filter((b: Json) => b.toolResult).length;
    const uses = i > 0 ? msgs[i - 1].content.filter((b: Json) => b.toolUse).length : 0;
    if (results > uses) return BEDROCK.tooManyResults(i);
  }
  for (let i = 0; i < msgs.length; i++) {
    const c = msgs[i].content as Json[];
    for (let j = 0; j < c.length; j++) {
      const bytes = c[j].image?.source?.bytes;
      if (typeof bytes !== "string") continue;
      if (bytes.length > 5242880) return BEDROCK.imageBytes(i, j, bytes.length);
      const d = pngDims(bytes);
      if (!d) return BEDROCK.couldNotProcessImage;
      if (d[0] > 8000 || d[1] > 8000) return BEDROCK.imageDims(i, j);
    }
  }
  // The per-REQUEST counts, over the whole request: a document or image inside a toolResult counts too.
  // Precedence against the blank/empty rules above was not measured; the document count IS measured to
  // come before the media count (6 documents + 1 image reported the document message).
  const media = (c: Json[]) =>
    (c ?? []).flatMap((b: Json) => b.toolResult ? (b.toolResult.content ?? []) : [b]);
  let docs = 0;
  let images = 0;
  for (const m of msgs) {
    for (const b of media(m.content)) {
      b.document ? docs++ : b.image ? images++ : 0;
    }
  }
  if (docs > 5) return BEDROCK.tooManyDocuments;
  if (images > 100) return BEDROCK.tooMuchMedia(0, images);
  for (const m of msgs) {
    const c = real(m.content);
    if (c.every((b: Json) => typeof b.text === "string" && !b.text.trim())) {
      return BEDROCK.whitespace;
    }
  }
  for (let i = 0; i < msgs.length; i++) {
    const ids = msgs[i].content.filter((b: Json) => b.toolUse).map((b: Json) =>
      b.toolUse.toolUseId
    );
    if (!ids.length) continue;
    const answered = new Set(
      (msgs[i + 1]?.content ?? []).filter((b: Json) => b.toolResult).map((b: Json) =>
        b.toolResult.toolUseId
      ),
    );
    const open = ids.filter((id: string) => !answered.has(id));
    if (open.length) return BEDROCK.toolUseWithoutResult(i + 1, open);
  }
  return undefined;
}

export interface FakeServer {
  url: string;
  /** Every request body, in arrival order. */
  bodies: Json[];
  /** What each request was answered: "ok", or the rejection message. */
  answers: string[];
  close(): Promise<void>;
}

/**
 * A Converse endpoint. Point `AWS_ENDPOINT_URL_BEDROCK_RUNTIME` at `url` (with test credentials) and a
 * real `BedrockProvider` talks to it through the real SDK. `throttle` answers every request with the
 * service's ThrottlingException instead, which the SDK retries.
 */
export function fakeConverse(
  opts: {
    throttle?: boolean;
    reply?: string;
    /** Consulted BEFORE the measured rules: a refusal to send in the service's words, for a shape the
     * adapter already keeps off the wire (so the rules alone could never produce it). */
    refuse?: (body: Json, n: number) => string | undefined;
  } = {},
): FakeServer {
  const bodies: Json[] = [];
  const answers: string[] = [];
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const body = await req.json();
    bodies.push(body);
    const refuse = (status: number, type: string, message: string) => {
      answers.push(message);
      return new Response(JSON.stringify({ message }), {
        status,
        headers: {
          "content-type": "application/json",
          "x-amzn-errortype": type + ":http://internal.amazon.com/coral/com.amazon.bedrock/",
        },
      });
    };
    if (opts.throttle) return refuse(429, "ThrottlingException", BEDROCK.throttled);
    const why = opts.refuse?.(body, bodies.length - 1) ?? converseRejection(body);
    if (why) return refuse(400, "ValidationException", why);
    answers.push("ok");
    // STREAMED, as the provider asks since 2026-09-25 (`ConverseStream`); a refusal above is sent at
    // stream START, as a plain JSON error, which is how the service sends it (measured: a blank text
    // block via `ConverseStream` is HTTP 400 `ValidationException` with the non-streamed message).
    const frames = [
      { messageStart: { role: "assistant" } },
      { contentBlockDelta: { contentBlockIndex: 0, delta: { text: opts.reply ?? "ok" } } },
      { contentBlockStop: { contentBlockIndex: 0 } },
      { messageStop: { stopReason: "end_turn" } },
      {
        metadata: {
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          metrics: { latencyMs: 1 },
        },
      },
    ].map(converseFrame);
    return new Response(new Blob(frames as BlobPart[]).stream(), {
      headers: { "content-type": "application/vnd.amazon.eventstream" },
    });
  });
  return {
    url: "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port,
    bodies,
    answers,
    close: () => server.shutdown(),
  };
}

/**
 * ONE FAKE-AWS WINDOW AT A TIME — ACROSS EVERY ISOLATE OF THE RUN, NOT ONLY THIS ONE (2026-10-09).
 *
 * `deno test --parallel` gives each test FILE its OWN ISOLATE, and every isolate gets its own copy of this
 * module. A promise chain in a module is therefore one lock PER FILE, which excludes nothing between two
 * files — the single thing the lock exists to do. The environment it guards is NOT per-isolate: it is the
 * OS's, shared by every worker of the run.
 *
 * MEASURED 2026-10-09, four probe files importing one shared module (`DENO_JOBS=4`, this machine):
 * "MODULE LOADED" printed FOUR times and each file saw its own array — `seen=[]`, `seen=["c"]` — while all
 * four reported the SAME `Deno.pid`. Module state is per-file; the pid is per-process; they are not the
 * same thing.
 *
 * MEASURED the same day, two probe files that open a window and sleep 500ms inside it (`DENO_JOBS=2`):
 * B read A's endpoint (`first=…:22 after=…:11`) and A read `undefined` — a half-restored env with no
 * endpoint at all, which is the exact failure this lock was written to prevent, happening WITH the lock in
 * place. Both windows were open at once: one process (pid 40668), two isolates. Both probes went red.
 *
 * SO THE LOCK IS THE FILE SYSTEM — the one thing every isolate of this process shares. It is named for
 * `Deno.pid` because exclusion is needed exactly between the isolates of ONE process (they share ONE
 * environment), so a lock left behind cannot outlive the run that made it, and two `deno test` runs by two
 * agents on this machine do NOT queue behind each other.
 *
 * The rest of the original note still holds, with "ONE environment" being the accurate half:
 * the env this function swaps is every sibling's env for as long as `fn` runs — the same hazard
 * `tests/env_isolation_test.ts` documents for `HOME`, in different variables. Five files call this
 * (`document_cap`, `poisoned_history`,
 * `stream_differential`, `stream_stall`, `bedrock_nonstream`), and two of them overlapping pointed the SDK
 * at each other's server, or at a half-restored env with no endpoint at all.
 *
 * Measured on `main`, 2026-09-29, before this lock: the full fast lane was GREEN in 10s, while the
 * 37-file subset the deleted `lanes.ts calibrate` ran was RED in 57s — `stream_differential` and
 * `document_cap` failing, and `bedrock failed — attempt 10/10` retry storms against an endpoint that
 * belonged to another file. Green as a whole and red as a subset, because which files overlap depends on
 * the grouping. Selection is by IMPACT now (`tools/test_changed.ts`), which puts a DIFFERENT set in one
 * process on every run — so the rule below matters more than it did when the grouping was fixed.
 *
 * **A lock and not the `HOME` cure.** The rule for `HOME` is "never swap it in-process; hand the code
 * under test its home", because there is a seam to hand it through. There is none here: `BedrockProvider`
 * takes no endpoint — it resolves region and credentials through the real AWS chain on purpose, which is
 * what makes these tests exercise the real signing path — so pointing it at a local server means the
 * environment. Serialising the windows keeps that fidelity and removes the race; the alternative is an
 * endpoint seam on the provider that exists only for tests.
 *
 * The cost is that these five files' AWS tests no longer overlap each other. They overlapped badly
 * anyway: serialised is FASTER than the retry storms racing produced.
 */
let awsEnvWindow: Promise<unknown> = Promise.resolve();

/**
 * The window lock: ONE DIRECTORY, created atomically, named for the PROCESS.
 *
 * `Deno.mkdirSync` either creates it or throws `AlreadyExists`, with no moment in between, so exactly one
 * isolate wins — and every isolate of the run resolves this same path, because `TMPDIR` belongs to the OS
 * and not to the isolate.
 */
const LOCK_ROOT = (Deno.env.get("TMPDIR") ?? "/tmp").replace(/\/+$/, "");
const LOCK_DIR = LOCK_ROOT + "/loom-aws-window-" + Deno.pid;
const LOCK_OWNER = LOCK_DIR + "/owner";

/** How often a HELD window says it is alive, and how long silence may last before the lock is abandoned. */
const BEAT_MS = 5_000;
const STALE_MS = 60_000;

/** A waiter sleeps this long between tries. A window is one test body (seconds); this is not a spin. */
const POLL_MS = 10;

/** This isolate's claim on the lock it took, so a release can tell its own from a successor's. */
const LOCK_TOKEN = crypto.randomUUID();

function ageOfLock(): number | undefined {
  for (const p of [LOCK_OWNER, LOCK_DIR]) {
    try {
      const mtime = Deno.statSync(p).mtime;
      if (mtime) return Date.now() - mtime.getTime();
    } catch { /* not written yet, or gone */ }
  }
  return undefined;
}

/**
 * Take the window, waiting for whoever holds it. Returns the release.
 *
 * A holder that DIED mid-test (a cancelled module, a killed worker) is the one way this could hang, and the
 * heartbeat is what makes silence mean dead: a live window rewrites the timestamp every `BEAT_MS` however
 * long it runs, so `STALE_MS` of silence is the ABSENCE of a holder and not a slow one. Breaking it is a
 * RENAME — atomic, so exactly one waiter wins, and the name it takes becomes its own; a live-but-starved
 * owner that releases later cannot remove the new holder's lock, because release checks the token.
 */
async function takeWindow(): Promise<() => void> {
  try {
    Deno.mkdirSync(LOCK_ROOT, { recursive: true });
  } catch { /* the parent exists in every case that matters: the mkdir below is the lock */ }
  for (;;) {
    try {
      Deno.mkdirSync(LOCK_DIR);
      break;
    } catch (e) {
      if (!(e instanceof Deno.errors.AlreadyExists)) throw e;
      const age = ageOfLock();
      if (age !== undefined && age > STALE_MS) {
        const aside = LOCK_DIR + ".abandoned-" + Date.now();
        try {
          Deno.renameSync(LOCK_DIR, aside);
        } catch { /* another waiter broke it first, which is the same outcome */ }
        console.warn(
          "withFakeAws: a window lock was " + Math.round(age / 1000) + "s silent (" + aside +
            ") — its holder died without releasing it; taking it",
        );
        continue;
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }
  try {
    Deno.writeTextFileSync(LOCK_OWNER, LOCK_TOKEN);
  } catch { /* exclusion is the DIRECTORY; the token is only how a release knows its own */ }
  const beat = setInterval(() => {
    try {
      Deno.writeTextFileSync(LOCK_OWNER, LOCK_TOKEN);
    } catch { /* broken under us; release() will find out */ }
  }, BEAT_MS);
  return () => {
    clearInterval(beat);
    try {
      if (Deno.readTextFileSync(LOCK_OWNER) === LOCK_TOKEN) {
        Deno.removeSync(LOCK_DIR, { recursive: true });
      }
    } catch { /* already broken, or not ours: nothing to release */ }
  };
}

/**
 * Every AWS variable a test in this repo has ever needed to control, so the window CLEARS all of them.
 *
 * The clearing is the half that matters most: whatever the caller then sets, none of the real machine's
 * profile, region, config path or IMDS reachability is visible inside `fn`. A test that passes only
 * because the developer happens to have `AWS_PROFILE=bedrock1` is worse than one that fails.
 */
const AWS_KEYS = [
  "AWS_ENDPOINT_URL_BEDROCK_RUNTIME",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_PROFILE",
  "AWS_DEFAULT_PROFILE",
  "AWS_REGION",
  "AWS_DEFAULT_REGION",
  "AWS_EC2_METADATA_DISABLED",
  "AWS_CONFIG_FILE",
  "AWS_SHARED_CREDENTIALS_FILE",
];

/**
 * A DEAD LOOPBACK: the wall every bedrock client that is NOT inside a window is aimed at.
 *
 * The endpoint and the identity are read from the PROCESS ENVIRONMENT when a `BedrockRuntimeClient` is
 * CONSTRUCTED (measured 2026-10-09, `--jobs 8` over the ten Bedrock-touching files: three runs produced
 * `UnrecognizedClientException` — an AWS response BODY, out of a string that is in neither this repo nor
 * the SDK — plus five to seven `ECONNREFUSED 127.0.0.1:<port>` failures). `discardClient()` throws the
 * client away on a fired deadline so the next attempt builds a new one, so a rebuild between two windows
 * signs with the machine's own `~/.aws` identity and points at `bedrock-runtime.<region>.amazonaws.com`.
 * Measured live: the `default` profile's key, us-east-1, `/model/<id>/converse`, and an HTTP 400
 * `ValidationException` with an AWS request id — a real request, billed if the model had existed.
 *
 * So the suite's own default endpoint is a port nothing listens on. `withFakeAws(url)` puts a real fake
 * there for its window; `withFakeAws(null)` leaves this standing; and a client built between windows
 * fails to CONNECT instead of reaching a service. This is the one place in the suite that may write
 * `AWS_*` (`env_isolation_test.ts`), which is why the wall lives here too.
 */
export const AWS_WALL = "http://127.0.0.1:1";

/** Installed ONCE, at import. It never overwrites an endpoint the runner set deliberately. */
if (Deno.env.get("AWS_ENDPOINT_URL_BEDROCK_RUNTIME") === undefined) {
  Deno.env.set("AWS_ENDPOINT_URL_BEDROCK_RUNTIME", AWS_WALL);
}

/**
 * A local server AS A TARGET, for a caller that can be TOLD where to point (`AwsTarget`).
 *
 * What `withFakeAws` used to be for, and what a Bedrock test should never have needed: nine
 * process-global variables swapped to aim ONE call at its own server. An argument cannot race a sibling
 * file, cannot be restored early, and survives `discardClient()` — the rebuild takes the provider's
 * target, not the environment. `tests/bedrock_target_test.ts` is the seam's own test;
 * `tests/tool_meta_wire_test.ts` has used this shape since the seam landed.
 */
export function awsTarget(url: string, region = "us-west-2") {
  return {
    endpoint: url,
    region,
    credentials: () => Promise.resolve({ accessKeyId: "AKIATEST", secretAccessKey: "secret" }),
  };
}

/**
 * Run `fn` with the AWS environment pointed at `url` and nothing of the real machine's leaking in.
 *
 * `url` may be `null` for a window with no endpoint worth the name: the process is pointed at AWS_WALL,
 * a dead loopback. A test of the credential chain wants exactly that — nothing reachable is the point,
 * and a real endpoint would only mask the failure it is provoking (and, before the wall, BE the failure).
 *
 * `extra` overrides or removes individual variables on top of the defaults (`undefined` deletes). It is
 * what lets a test whose SUBJECT is the environment — `prewire_stall` wedging the chain through
 * `AWS_CONFIG_FILE` + `AWS_PROFILE`, `aws_creds_test` exercising `resolveRegion` — keep its own semantics
 * and still be serialised, instead of hand-rolling the same save/restore and racing every sibling.
 */
export function withFakeAws<T>(
  url: string | null,
  fn: (set: (key: string, value?: string) => void) => Promise<T>,
  extra: Record<string, string | undefined> = {},
): Promise<T> {
  // Queue behind whatever window is open, then become the thing the next caller queues behind. The tail
  // swallows rejections (`catch`) so ONE failing test does not wedge every later caller on a rejected
  // promise, while `run` itself is returned unswallowed so that test still fails.
  const run = awsEnvWindow.then(() => withFakeAwsNow(url, fn, extra));
  awsEnvWindow = run.catch(() => {});
  return run;
}

async function withFakeAwsNow<T>(
  url: string | null,
  fn: (set: (key: string, value?: string) => void) => Promise<T>,
  extra: Record<string, string | undefined>,
): Promise<T> {
  // The lock FIRST: from here until `release()` no other isolate of this process swaps the AWS env.
  const release = await takeWindow();
  // The union of the defaults and whatever `extra` names, so a variable the caller introduces is restored
  // too — an override that leaked out of its own window would be the bug this helper exists to prevent.
  const keys = [...new Set([...AWS_KEYS, ...Object.keys(extra)])];
  const saved = new Map(keys.map((k) => [k, Deno.env.get(k)]));
  /**
   * Change a variable DURING the window, for a test whose subject is the change itself — `prewire_stall`
   * moves `AWS_REGION` mid-window to prove a cached client keeps signing for its own region.
   *
   * Safe only because the window is serialised: no sibling file is reading AWS env while this runs. It
   * records the pre-window value the first time it sees a key, so `finally` restores keys the defaults
   * never covered. Going through here rather than `Deno.env.set` directly is what keeps the
   * one-place rule in `tests/env_isolation_test.ts` true.
   */
  const set = (key: string, value?: string) => {
    if (!saved.has(key)) saved.set(key, Deno.env.get(key));
    value === undefined ? Deno.env.delete(key) : Deno.env.set(key, value);
  };
  try {
    for (const k of keys) Deno.env.delete(k);
    // `null` is NOT "no endpoint": it is the WALL, so that a client built in this window cannot reach a
    // service either. The chain still fails first if the caller removed the credentials, which is what the
    // two `null` windows want; what has gone is the accident where the one thing left to reach was AWS.
    Deno.env.set("AWS_ENDPOINT_URL_BEDROCK_RUNTIME", url ?? AWS_WALL);
    Deno.env.set("AWS_ACCESS_KEY_ID", "AKIATEST");
    Deno.env.set("AWS_SECRET_ACCESS_KEY", "secret");
    Deno.env.set("AWS_EC2_METADATA_DISABLED", "true");
    Deno.env.set("AWS_REGION", "us-west-2");
    // Applied LAST, so `extra` beats every default above it, including deleting one.
    for (const [k, v] of Object.entries(extra)) {
      v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
    }
    return await fn(set);
  } finally {
    try {
      // `saved`, not `keys`: `set` may have added entries, and those must be restored too.
      for (const [k, v] of saved) {
        v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
      }
    } finally {
      // LAST, in its own `finally`: the window is not over until the env is back, and the lock must be
      // released even by a restore that throws — one bad key would otherwise wedge the rest of the run.
      release();
    }
  }
}

export const OPENAI = {
  toolCallWithoutResult: (ids: string[]) =>
    "An assistant message with 'tool_calls' must be followed by tool messages responding to each 'tool_call_id'. " +
    "The following tool_call_ids did not have response messages: " + ids.join(", "),
  rateLimited: "Rate limit reached for requests",
  /**
   * MEASURED live 2026-10-03 (SiliconFlow, reached as an `openai` entry pointing at its own endpoint): a
   * `file` part — what a document block becomes on this wire — is refused with NO `param` and no path in
   * the message, so the part types it names are the only thing in the refusal saying what is wrong.
   */
  partTypes: "Only text and image_url are supported.",
  /**
   * CONSTRUCTED, not measured — and said so, because this file's contract is that its strings are the
   * service's. It is the measured sentence above with one accepted type taken away, which is what a
   * TEXT-ONLY endpoint answers an `image_url` part with. Its SHAPE is what `openAIRejection`
   * `unlistedPart` is written against (it reads the accepted types out of the refusal's own words); no
   * such endpoint was measured on this machine, so this string exists to exercise the LOCATOR, and
   * `partTypes` above stays the measured one.
   */
  textOnly: "Only text is supported.",
};

/**
 * A chat/completions endpoint for `OpenAIProvider`. `refuse(body)` returns a rejection to send
 * (`status`, `message`, `param`) or undefined to answer "ok". A 429 carries `retry-after-ms: 0` so the
 * SDK's own ten retries cost milliseconds rather than a minute.
 */
export function fakeOpenAI(
  refuse: (
    body: Json,
  ) => { status: number; message: string; param?: string | null; type?: string } | undefined,
): FakeServer {
  const bodies: Json[] = [];
  const answers: string[] = [];
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const body = await req.json();
    bodies.push(body);
    const r = refuse(body);
    if (r) {
      answers.push(r.message);
      return new Response(
        JSON.stringify({
          error: {
            message: r.message,
            type: r.type ?? "invalid_request_error",
            param: r.param ?? null,
            code: null,
          },
        }),
        {
          status: r.status,
          headers: {
            "content-type": "application/json",
            ...(r.status === 429 ? { "retry-after-ms": "0" } : {}),
          },
        },
      );
    }
    answers.push("ok");
    // STREAMED (`stream: true`), as the provider asks since 2026-09-25.
    const base = { id: "c1", object: "chat.completion.chunk", created: 0, model: body.model };
    const frames = [
      {
        ...base,
        choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }],
      },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { ...base, choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
    ].map(sseFrame);
    frames.push(sseFrame("[DONE]"));
    return new Response(new Blob(frames as BlobPart[]).stream(), {
      headers: { "content-type": "text/event-stream" },
    });
  });
  return {
    url: "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port + "/v1",
    bodies,
    answers,
    close: () => server.shutdown(),
  };
}
