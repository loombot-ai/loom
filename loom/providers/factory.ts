// Provider spec -> Provider. scripted:PATH.json | openai:MODEL@URL | bedrock:MODEL_ID |
// anthropic:MODEL[@URL] | chatgpt:MODEL[@URL].
//
// THERE IS NO `siliconflow:` IN THIS LIST, and there is no PROTOCOL for it either (2026-10-05): a service
// is not a protocol, so a named service is the PROTOCOL it speaks plus the endpoint its entry names. This
// file dispatches on protocols and on nothing else.
//
// **`openai:MODEL@URL` exists so the pair cannot be half-set.** A model name and an endpoint are
// independent facts — one server hosts several models, one model is hosted in several places — so both
// are required, and giving them in one string makes "endpoint forgotten" unrepresentable rather than
// merely diagnosed. There is no env-var fallback: a second place to put half the answer is how the pair
// came apart in the first place, and one string that is either right or refused beats a flag that is
// silently completed by the environment — where a stale variable sends a run somewhere nobody named.
//
// Split on the FIRST `@`: a model name cannot contain one, a URL legitimately can
// (`https://user:pw@host/v1`), so splitting on the last would take the URL's own `@`.
//
// **The two SDK-backed providers are loaded LAZILY, and that is not premature.** Both imports became
// expensive on 2026-09-14, when `bedrock.ts` moved onto `@aws-sdk/client-bedrock-runtime` and
// `openai.ts` onto the `openai` client: measured, resolving this module then cost **~62ms and ~11MB of
// module graph**, against ~0ms for `scripted.ts` alone. A static import made every run pay for both —
// including a hermetic gym trial on `scripted:`, which needs neither and runs thousands of times.
//
// Same argument, and the same shape, as `main.ts` loading `cli/mod.ts` with `await import` so a trial
// never resolves ink. A `scripted:` spec now resolves nothing beyond this file.
import type { Provider } from "./types.ts";
import { ScriptedProvider } from "./scripted.ts";
import { UsageError } from "../usage_error.ts";
import {
  configuredProvider,
  keyNameOf,
  missingKeyEntry,
  noKeySentence,
  piiKeyLookup,
  type ProviderEntry,
  resolveKey,
} from "./config.ts";
import { limitsOf } from "./attachment_limits.ts";
import type { AwsTarget } from "./aws_creds.ts";

/**
 * Provider spec -> Provider.
 *
 * **NATIVE TOOL CALLS NEED NO FENCE.** A fenced block would exist because nested code inside a tool call
 * looks like an escaping hazard; measured across 100 eval trials, it is not one: of **1847 native tool
 * calls — 719 carrying a backtick, 376 carrying `${...}` — ZERO had unparseable arguments.** Providers
 * escape JSON string payloads correctly.
 *
 * TWO LAYERS, AND CONFUSING THEM IS THE EASY MISTAKE: THE MODEL WRITES ITS TEMPLATE'S FORMAT - which is why
 * the blended fence above closes with `</parameter></invoke>` - and THE PROVIDER turns that into the JSON
 * arguments loom receives. So a payload inside a tool argument costs the MODEL no escaping at all, and the
 * JSON is the provider's own doing: that is why the sentence over it is a statement about the SERVER and not
 * about the model. Measured 2026-10-19 by reading this comment and drawing the wrong conclusion from it - the
 * `</parameter></invoke>` was already here.
 *
 * Fences cost something instead: **5 of 100 trials emitted a malformed fence and 4 were SILENT STALLS** —
 * the turn ended having done nothing, exit 0. One was found by a person typing "hey loom, what can you do",
 * where the model blended the two syntaxes and closed a fenced block with `</parameter></invoke>`.
 *
 * What survives the removal: `repl_sh` as a NATIVE tool, because the escaping argument does hold for the
 * alternative of `sh()` inside `repl_run`. Measured on the same escaping-hostile command, 6 trials each:
 *
 *     model                   repl_sh    repl_run + sh()
 *     claude-opus-5             6/6           5/6
 *     qwen3-32b                 6/6           5/6
 *     ministral-3-8b            6/6           0/6
 *
 * The 8B model did not mis-escape — it put a raw shell command in the `code` field, which a JS repl answers
 * with `SyntaxError: Unexpected string`. A weak model does not model the nesting at all, so a tool whose
 * payload IS the command is not a convenience but the difference between working and not.
 */
export async function makeProvider(
  spec: string,
  maxTokens?: number,
): Promise<Provider> {
  // ONE wrap site, at the single exit, so a provider added later cannot forget it.
  const entry = registryEntry(spec);
  if (entry) return await fromEntry(entry, spec, maxTokens);
  return await inner(spec, maxTokens);
}

/**
 * THE SAME PROVIDER `makeProvider` BUILDS FOR A CONFIGURED NAME, FROM AN ENTRY THAT NEED NOT BE IN THE FILE.
 *
 * The lookup above is the whole difference between the two: `registryEntry` reads the PROCESS-WIDE registry
 * (`config.ts` `loadConfig`), which holds what the config file said when this process last loaded it — so a
 * name the file does not hold yet, or an edit somebody has typed and not saved, has no entry to find and the
 * spec falls through to the prefix dispatch, where an entry's name is not a protocol and the answer is a
 * refusal.
 *
 * `loombot`'s verify is the caller that needs the other half: what it checks is the entry the FORM is showing,
 * and that entry is handed over here instead of looked up. Everything after the lookup is the same code and
 * the same refusals, so the key, the endpoint and the AWS target of a form-built entry resolve exactly as a
 * saved one's do.
 */
export async function makeProviderFrom(
  entry: ProviderEntry & { name: string },
  spec: string,
  maxTokens?: number,
): Promise<Provider> {
  return await fromEntry(entry, spec, maxTokens);
}

/**
 * THE REGISTRY PATH, beside the prefix dispatch rather than inside it: a spec whose prefix is a NAME in
 * `~/.loom/config.json` is resolved from that entry, and everything else falls through to `inner` exactly as
 * before.
 *
 * A CONFIGURED NAME WINS OVER A PROTOCOL IT IS SPELLED LIKE, and that is the point rather than an accident:
 * the file's names are the person's own (`"siliconflow": { "protocol": "openai", ... }` is the documented
 * example, and its name is the service it names in its own endpoint), and `NAME:MODEL` has to mean THE ENTRY
 * or a config could never name a provider after the protocol it happens to speak. What keeps the built-in prefixes from being
 * quietly redefined is that nothing here is implicit: an entry exists only because someone wrote it, and a
 * process that loaded no config has an empty registry - which is every test and every caller that never
 * heard of this file. `loom providers` prints every name that is claiming a prefix.
 *
 * The whole prefix, not `spec.split(":")[0]`: a name cannot contain a `:` (`config.ts` refuses one), so the
 * first `:` is the only one that can be the separator.
 */
function registryEntry(spec: string): (ProviderEntry & { name: string }) | undefined {
  const at = spec.indexOf(":");
  if (at <= 0) return undefined;
  const name = spec.slice(0, at);
  const entry = configuredProvider(name);
  return entry ? { ...entry, name } : undefined;
}

/**
 * ONE CONFIGURED ENTRY -> A PROVIDER, with the key and the AWS inputs the ENTRY decided.
 *
 * The constructors are spelled out here rather than delegated to `inner`, because the one thing the prefix
 * path cannot express is a key that comes from an entry rather than the built-in prefix's own name:
 * `openai.ts` says a provider is "given its key, never looks for it", and this is the caller that hands it
 * one (`config.ts` `resolveKey` - the entry's `keyEntry`, a pii entry name in `~/.loom/pii.json`, else the
 * adapter's own default name). The dispatcher is the entry's `protocol`, which is the ADAPTER, not the name.
 *
 * The REFUSALS are the same ones `inner` makes, for the same reason: a service that can only answer 401
 * without a key is refused BEFORE the first turn rather than in the middle of one. What is new is that they
 * name the config file's field, because that is where the missing half now lives.
 */
async function fromEntry(
  entry: ProviderEntry & { name: string },
  spec: string,
  maxTokens?: number,
): Promise<Provider> {
  const rest = spec.slice(spec.indexOf(":") + 1);
  const { model, baseUrl: specUrl, http1, nonStream } = splitModelSpec(
    rest,
    spec,
    `${entry.name}:MODEL`,
  );
  // The entry's own refusal, kept: it names the NAME, which is the half a person got wrong here.
  if (!model.trim()) {
    throw new UsageError(
      `bad provider: ${spec} — no model after '${entry.name}:'. Write ${entry.name}:MODEL`,
    );
  }
  // The spec's own `@URL` beats the entry's `baseUrl`: it is the more specific of the two, typed for this run.
  const baseUrl = specUrl || entry.baseUrl || "";
  if (entry.protocol === "openai" && !baseUrl) {
    throw new UsageError(
      `bad provider: ${spec} — the entry '${entry.name}' has no baseUrl and the spec has no @URL. ` +
        `Set one in the config file, or write ${entry.name}:MODEL@URL`,
    );
  }
  // A KEY THE ENTRY NEEDS AND THE PII LIST DOES NOT HOLD: the provider is built anyway, after the refusals
  // about the entry's own SHAPE above, and refuses its first CALL (`KeylessProvider`). Every front end opens
  // its session the same way and meets the absence at the first prompt, through its own provider-error path
  // - nothing is sent.
  // A PROXY NEEDS NO KEY: `missingKeyEntry` answers nothing for an entry with a URL and no `keyEntry` of its own
  // - here the spec's `@URL` counts too.
  if (missingKeyEntry(entry, baseUrl)) {
    return new KeylessProvider(
      () => missingKeyEntry(entry, baseUrl),
      () => fromEntry(entry, spec, maxTokens),
      entry.protocol,
    );
  }
  const key = resolveKey(entry, entry.protocol);
  switch (entry.protocol) {
    case "openai": {
      const { OpenAIProvider } = await import("./openai.ts");
      return sentWithoutKey(
        new OpenAIProvider(model, baseUrl, key.value),
        key.value,
        baseUrl,
        entry,
      );
    }
    case "anthropic": {
      // A key the entry needs was met above (`KeylessProvider`); a proxy with none sends none.
      const { AnthropicProvider } = await import("./anthropic.ts");
      return sentWithoutKey(
        new AnthropicProvider(model, { baseUrl, apiKey: key.value, maxTokens }),
        key.value,
        baseUrl,
        entry,
      );
    }
    case "bedrock": {
      const { BedrockProvider } = await import("./bedrock.ts");
      // THE SPEC'S `@URL` IS BEDROCK'S ENDPOINT OVERRIDE TOO (2026-10-05): an endpoint that is not the
      // the spec's URL, and an endpoint a flag named must not be silently dropped for one protocol.
      return new BedrockProvider(
        model,
        maxTokens,
        // `#stream=off` on the spec's `@URL` (`takeSpecFragment`): non-streamed Converse from the first call.
        !nonStream,
        await awsTarget(entry, baseUrl, http1),
      );
    }
    case "chatgpt": {
      const { ChatgptProvider } = await import("./chatgpt.ts");
      // `key.value` is deliberately not passed: this provider authenticates with a FILE, and an entry's
      // `keyEntry` naming a pii entry here would be a key nothing reads.
      return new ChatgptProvider(model, { baseUrl });
    }
    case "scripted":
      // The model IS the path here, and the prefix path already reads, checks and reports it.
      return await inner(`scripted:${model}`, maxTokens);
    default:
      throw new UsageError(
        `bad provider: ${spec} — unknown protocol ${JSON.stringify(entry.protocol)}`,
      );
  }
}

/**
 * THE ENTRY'S AWS INPUTS as `AwsTarget`: the region and endpoint it pinned, and the profile it resolves
 * through. An empty target is "the process's own answer", so an entry with none of these behaves exactly like
 * a bare `bedrock:` spec.
 *
 * The profile is resolved HERE rather than by exporting `AWS_PROFILE` for the process, which is what it would
 * take otherwise: one process serves several agents (`Rollout`), and an environment variable is a decision
 * about all of them. The SDK's own chain with a profile is per-provider, which is the same argument
 * `aws_creds.ts` makes for `AwsTarget` existing at all.
 */
async function awsTarget(
  entry: ProviderEntry,
  specUrl?: string,
  http1?: boolean,
): Promise<AwsTarget> {
  const aws: AwsTarget = {};
  if (entry.region) aws.region = entry.region;
  // The spec's URL first: it is the more specific of the two - the `@URL` a ONE-OFF spec carries for this
  // run beats the file, and no flag sets it.
  const endpoint = specUrl || entry.baseUrl;
  if (endpoint) aws.endpoint = endpoint;
  // ONLY FROM THE SPEC'S OWN FRAGMENT (`takeSpecFragment`), never from the entry: an entry's `baseUrl` is
  // the endpoint for every spec that names it, and a transport is a fact about the endpoint, not a setting
  // to keep in a file. The spec that asked is the one that gets 1.1.
  if (http1) aws.http1 = true;
  if (entry.profile) {
    const { fromNodeProviderChain } = await import("@aws-sdk/credential-providers");
    aws.credentials = fromNodeProviderChain({ profile: entry.profile });
  }
  return aws;
}

/**
 * ONE-ONCE KEYS FOR THE BUILT-IN PREFIXES. The key is read from the pii LIST by the adapter's own default
 * name, exactly as an entry with no `keyEntry` is (`config.ts` `resolveKey`): a provider key is never read out of
 * the environment.
 */
function adapterKey(name: string): string | undefined {
  return piiKeyLookup()(name);
}

async function inner(spec: string, maxTokens?: number): Promise<Provider> {
  // Static, because it is the only one that is free — and it is the one a gym trial uses.
  if (spec.startsWith("scripted:")) {
    return new ScriptedProvider(readScript(spec.slice("scripted:".length)));
  }
  if (spec.startsWith("openai:")) {
    const { OpenAIProvider, OPENAI_KEY_VAR } = await import("./openai.ts");
    const { model, baseUrl } = splitOpenAiSpec(spec.slice("openai:".length));
    // The one key rule (`missingKeyEntry`): a proxy needs none, OpenAI's own host does.
    if (missingKeyEntry({ protocol: "openai" }, baseUrl)) {
      return new KeylessProvider(
        () => missingKeyEntry({ protocol: "openai" }, baseUrl),
        () => inner(spec, maxTokens),
        "openai",
      );
    }
    // BOTH keys are read here and only here (round-2 D4); the providers take them as arguments.
    const key = adapterKey(OPENAI_KEY_VAR);
    return sentWithoutKey(new OpenAIProvider(model, baseUrl, key), key, baseUrl, {
      protocol: "openai",
    });
  }
  if (spec.startsWith("anthropic:")) {
    const { AnthropicProvider, KEY_VAR } = await import("./anthropic.ts");
    const rest = spec.slice("anthropic:".length);
    const { model, baseUrl } = splitAnthropicSpec(rest);
    const apiKey = adapterKey(KEY_VAR);
    // api.anthropic.com without a key can only answer 401, so it is met at the FIRST CALL, as an entry's is
    // (`KeylessProvider`, the one key rule `missingKeyEntry`). A proxy (`@URL`) may authenticate for us.
    if (missingKeyEntry({ protocol: "anthropic" }, baseUrl)) {
      return new KeylessProvider(
        () => missingKeyEntry({ protocol: "anthropic" }, baseUrl),
        () => inner(spec, maxTokens),
        "anthropic",
      );
    }
    return sentWithoutKey(
      new AnthropicProvider(model, { baseUrl, apiKey, maxTokens }),
      apiKey,
      baseUrl,
      { protocol: "anthropic" },
    );
  }
  if (spec.startsWith("chatgpt:")) {
    const { ChatgptProvider } = await import("./chatgpt.ts");
    const rest = spec.slice("chatgpt:".length);
    const { model, baseUrl } = splitChatgptSpec(rest);
    // REFUSED BEFORE A TURN, in the constructor: it reads `$CODEX_HOME/auth.json` and checks the token's
    // `exp`, so a machine that never ran `codex login` gets a sentence naming that command instead of a
    // session that dies on its first request.
    return new ChatgptProvider(model, { baseUrl });
  }
  if (spec.startsWith("bedrock:")) {
    const { BedrockProvider } = await import("./bedrock.ts");
    // THE SAME PARSE AS `fromEntry`, because it is the same syntax (2026-11-27). This branch used to take
    // everything after the prefix as the model id, so `bedrock:MODEL@URL` sent `MODEL@URL` as a model id
    // AND passed no endpoint - the SDK then resolved the region's real AWS host. A spec that LOOKS like it
    // names an endpoint and silently calls somebody else's is the worst shape a wrong target can take.
    const { model, baseUrl, http1, nonStream } = splitModelSpec(
      spec.slice("bedrock:".length),
      spec,
      "bedrock:MODEL_ID@URL",
    );
    // Refused HERE: an empty id used to reach Bedrock, come back as an empty turn and exit 0.
    if (!model.trim()) {
      throw new UsageError(`bad provider: ${spec} — no model id. Write bedrock:MODEL_ID`);
    }
    // ONLY the spec's own URL is handed over. The ambient `AWS_ENDPOINT_URL_BEDROCK_RUNTIME` is the SDK's
    // to read, and it still is: an empty target is "the process's own answer", exactly as before.
    //
    // `#http=1.1` rides with the URL it was written on (`takeSpecFragment`): a custom endpoint is HTTP/2
    // by default, and this fragment is the one way to ask for the other transport. `#stream=off` rides
    // the same way and starts the provider on the non-streamed Converse.
    return new BedrockProvider(model, maxTokens, !nonStream, {
      ...(baseUrl ? { endpoint: baseUrl } : {}),
      ...(http1 ? { http1: true } : {}),
    });
  }
  throw new UsageError(`bad provider: ${spec}`);
}

/**
 * A `scripted:PATH` the user named: a path that cannot be read, or a file that is not a JSON script, is the
 * COMMAND being wrong (exit 2) — said at the source, which is the only place that knows the path was theirs.
 */
function readScript(path: string): ConstructorParameters<typeof ScriptedProvider>[0] {
  let text: string;
  try {
    text = Deno.readTextFileSync(path);
  } catch (e) {
    throw new UsageError(
      `bad provider: scripted:${path} — cannot read it: ${e instanceof Error ? e.message : e}`,
    );
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new UsageError(
      `bad provider: scripted:${path} — not a JSON script: ${e instanceof Error ? e.message : e}`,
    );
  }
}

/**
 * `MODEL` or `MODEL@URL` -> the two halves, for a spec that names a PROVIDER AND AN ENDPOINT in one string.
 *
 * ONE PARSER FOR ONE SYNTAX (2026-11-27). There were two: `fromEntry` split at the first `@` and honoured
 * the URL, while the bare `bedrock:` prefix took the whole remainder as its model id — so
 * `bedrock:MODEL@URL` sent `MODEL@URL` as a model id and, with no endpoint passed, the SDK resolved the
 * region's real AWS host. The spec looked like it named an endpoint and silently did not, which is the
 * worst shape a wrong target can take: nothing fails loudly, the run just bills somebody.
 *
 * Split on the FIRST `@` — see the header: a model name cannot contain one, a URL legitimately can
 * (`https://user:pw@host/v1`), so splitting on the last would take the URL's own `@`.
 *
 * `baseUrl` is `""` when the spec names none: the caller decides whether that is fine (the entry's own
 * `baseUrl`, or the SDK's ambient endpoint) or a refusal (`openai:`, which has no default).
 *
 * `form` is what the refusal tells the person to type, so each caller names its own shape.
 */
export function splitModelSpec(
  rest: string,
  spec: string,
  form: string,
): { model: string; baseUrl: string; http1?: true; nonStream?: true } {
  const at = splitAtFirstAt(rest);
  const { baseUrl, ...flags } = takeSpecFragment(at.baseUrl);
  const model = at.model;
  // TWO `@`s BEFORE THE URL IS REFUSED, never guessed at: the model id is sent, so a wrong one is a
  // request to the wrong model at somebody's expense, and `a@b@c` does not say which half is the endpoint.
  //
  // THE TEST IS ON THE URL HALF, because the split has already taken the first `@` — a check on `model`
  // would be `rest.slice(0, at).includes("@")`, false by construction, which is how the first draft of
  // this refused nothing. A URL that legitimately holds an `@` of its own is written as a URL
  // (`https://user:pw@host/v1`), so "the remainder holds an `@` AND does not start a scheme" is exactly
  // the double-`@` typo, and a credential-bearing URL still passes.
  if (baseUrl && !/^[a-z][a-z0-9+.-]*:\/\//i.test(baseUrl) && baseUrl.includes("@")) {
    throw new UsageError(
      `bad provider: ${spec} — the model id still holds an '@'. Write ${form}, ` +
        `with ONE '@' between the model and the endpoint`,
    );
  }
  if (rest.includes("@") && !baseUrl.trim()) {
    throw new UsageError(
      `bad provider: ${spec} — nothing after the '@'. Write ${form}`,
    );
  }
  return { model, baseUrl, ...flags };
}

/**
 * THE FRAGMENTS LOOM READS OFF A SPEC'S `@URL`, and there are two:
 *
 *     #http=1.1     this endpoint speaks HTTP/1.1 only (a custom endpoint is HTTP/2 by default — owner's
 *                   decision, 2026-11-28, the SDK's own default and what a VPC endpoint, a gateway and the
 *                   service itself speak). No environment variable, no entry field, no second spelling.
 *     #stream=off   this endpoint serves the NON-STREAMED Converse (`/model/<id>/converse`) only, so start
 *                   there instead of on ConverseStream. A proxy that answers `/converse` and 404s
 *                   `/converse-stream` cannot be reached any other way: the runtime fallback in
 *                   `bedrock.ts` fires only on the IAM refusal of the stream action, never on a 404.
 *
 * Both together, in ONE fragment: `#http=1.1&stream=off` (either order). One `#` part is the whole of what loom
 * owns - a second `#` starts the URL's own fragment, and walking back past it is how a URL's fragment gets
 * eaten (2026-12-18).
 *
 * **A FRAGMENT, not a query parameter, because the URL's own query must survive.** `http://proxy:4000/v1?x=1`
 * is a URL somebody meant, so `?http=1.1` would be a parameter the endpoint itself receives — and a proxy
 * that rejects unknown parameters would fail for a reason nobody could see. After the `#` it is
 * unambiguous: `http://proxy:4000/v1?x=1#http=1.1` keeps `?x=1` and the fragment is loom's.
 *
 * **READ FROM THE END, AND ONLY LOOM'S.** Starting at the LAST `#`: if every `&`-separated token after it
 * is one of the two above, they are taken and the `#` and the text after it are removed, and the same
 * check runs on what is left; the first `#` part holding anything else stops it, and everything before
 * that is the URL's own. So `URL#section#http=1.1` keeps `#section` in the URL and still gets HTTP/1.1,
 * while `#section`, `#http=1.1&section` and `#stream=off#section` are left whole. A near-miss
 * (`#http=1.0`, `#HTTP=1.1`, `#stream=false`) is not guessed at: it reaches the endpoint as the URL's own
 * fragment, where the failure is a connection error rather than a silent change of transport.
 */
export function takeSpecFragment(
  url: string,
): { baseUrl: string; http1?: true; nonStream?: true } {
  // THE LAST `#` PART, AND ONLY IT. Every token in it has to be one loom owns, or the whole part belongs to the
  // URL and nothing is taken - not half-consumed.
  const hash = url.lastIndexOf("#");
  if (hash === -1) return { baseUrl: url };
  const tokens = url.slice(hash + 1).split("&");
  if (!tokens.every((t) => t === "http=1.1" || t === "stream=off")) return { baseUrl: url };
  const out: { baseUrl: string; http1?: true; nonStream?: true } = { baseUrl: url.slice(0, hash) };
  if (tokens.includes("http=1.1")) out.http1 = true;
  if (tokens.includes("stream=off")) out.nonStream = true;
  return out;
}

/**
 * THE SPLIT ITSELF, and it never throws: `MODEL` or `MODEL@URL` -> the two halves, `baseUrl` empty when
 * there is no `@`. For a caller that only READS a spec (the panel showing what a machine is pointed at);
 * a caller that is about to BUILD the provider uses `splitModelSpec` above, which refuses the shapes this
 * one reports faithfully.
 */
export function splitAtFirstAt(rest: string): { model: string; baseUrl: string } {
  const at = rest.indexOf("@");
  return {
    model: at === -1 ? rest : rest.slice(0, at),
    baseUrl: at === -1 ? "" : rest.slice(at + 1),
  };
}

/**
 * `MODEL@URL` -> the two halves. Exported for the test that pins the parse.
 *
 * BOTH halves are required, so a missing `@` is refused here rather than completed from anywhere else.
 *
 * Splits on the FIRST `@` — see the header: a URL may contain one, a model name may not.
 *
 * A model name is REQUIRED even with an endpoint (`openai:@http://…` is refused): the model is what
 * goes on the wire as `"model"`, and a server matches it against what it was started with. loom could
 * ask `/v1/models` instead, and that was rejected — it costs a round trip before anything can run, it
 * cannot distinguish "wrong URL" from "server down", and it needs a tie-break when a server hosts
 * several. Better to refuse than to guess.
 */
export function splitOpenAiSpec(rest: string): { model: string; baseUrl: string } {
  const at = rest.indexOf("@");
  const model = at === -1 ? rest : rest.slice(0, at);
  const baseUrl = at === -1 ? "" : rest.slice(at + 1);
  if (!model) throw new UsageError(`bad provider: openai:${rest} — no model before the '@'`);
  if (!baseUrl) {
    throw new UsageError(
      `bad provider: openai:${rest} — no endpoint. Write openai:MODEL@URL, ` +
        `e.g. openai:qwen38@http://localhost:8000/v1 for a local vLLM or ` +
        `openai:gpt-4o-mini@https://api.openai.com/v1 for OpenAI itself. ` +
        `A model name does not say where it is served, so there is no default.`,
    );
  }
  return { model, baseUrl };
}

/**
 * `MODEL` or `MODEL@URL` -> the two halves, for `chatgpt:`. The same optional endpoint as `anthropic:`
 * (the protocol names one address, and `@URL` exists for a stub or a proxy) and a THIRD copy of that parse
 * on purpose: the three refuse with three sentences naming three different things a person should type,
 * and a shared helper would have to un-share exactly that.
 */
export function splitChatgptSpec(rest: string): { model: string; baseUrl: string } {
  const at = rest.indexOf("@");
  const model = at === -1 ? rest : rest.slice(0, at);
  const baseUrl = at === -1 ? "" : rest.slice(at + 1);
  if (!model.trim()) {
    throw new UsageError(
      `bad provider: chatgpt:${rest} — no model. Write chatgpt:MODEL, e.g. chatgpt:gpt-5.1-codex`,
    );
  }
  if (at !== -1 && !baseUrl.trim()) {
    throw new UsageError(
      `bad provider: chatgpt:${rest} — nothing after the '@'. Write chatgpt:MODEL@URL`,
    );
  }
  return { model, baseUrl };
}

/**
 * `MODEL` or `MODEL@URL` -> the two halves, for `anthropic:`. Unlike `openai:`, the endpoint is OPTIONAL:
 * `anthropic:` names one service, whose address is known (`ANTHROPIC_URL`), and `@URL` exists only to reach
 * a proxy. Same split as `splitOpenAiSpec` — the FIRST `@`, because a URL may contain one — and the same
 * refusal of half a spec: no model, or an `@` with nothing after it.
 */
export function splitAnthropicSpec(rest: string): { model: string; baseUrl: string } {
  const at = rest.indexOf("@");
  const model = at === -1 ? rest : rest.slice(0, at);
  const baseUrl = at === -1 ? "" : rest.slice(at + 1);
  if (!model.trim()) {
    throw new UsageError(
      `bad provider: anthropic:${rest} — no model. Write anthropic:MODEL, e.g. anthropic:claude-opus-4-1`,
    );
  }
  if (at !== -1 && !baseUrl.trim()) {
    throw new UsageError(
      `bad provider: anthropic:${rest} — nothing after the '@'. Write anthropic:MODEL@URL`,
    );
  }
  return { model, baseUrl };
}

/**
 * THE ONE KEY CHECK, FOR EVERY FRONT END: an entry whose key (its `keyEntry`, else the protocol's own name)
 * has no value in `~/.loom/pii.json` is a provider that REFUSES EACH CALL with `noKeySentence`, before any
 * request is built - so nothing reaches the endpoint (`tests/provider_cli_test.ts` counts ZERO requests).
 *
 * WHY AT THE CALL AND NOT AT STARTUP: the CLI, `loom acp` and loombot each refused at a different moment
 * (exit before `Session.open`, `setModel`, nothing at all), and a door that forgot the check sent the request
 * with whatever key resolution fell through to - MEASURED 2026-11-08, `401 Token is invalid`. Here the check
 * is where the request would be made, so no door can skip it, and each door reports it the way it reports
 * any provider error: task mode exits 1, a conversation parks with the sentence and stays open.
 *
 * THE LIST IS RE-READ ON EVERY CALL, so `loom pii add NAME KEY` and "continue" works with no restart: the
 * first call that finds the key builds the real provider and hands every later call to it.
 *
 * NOT RETRYABLE: a plain `Error` with no status and no throttle name, so `retry.ts` `withTurnDeadline`
 * propagates it on the first attempt and `worker/agent.ts` reports it once.
 */
export class MissingKeyError extends Error {
  constructor(readonly keyEntry: string) {
    super(noKeySentence(keyEntry, "add it with `loom pii add " + keyEntry + " <your key>`"));
    this.name = "MissingKeyError";
  }
}

/**
 * A KEYLESS REQUEST THE ENDPOINT REFUSED, said as its fix. A proxy entry (a URL, no key anywhere) is sent with no
 * key (`missingKeyEntry`'s case 3); when the endpoint answers 401 or 403 after all, the person is told what to
 * add - the entry's `keyEntry`, or the protocol's own pii name - instead of the endpoint's bare words.
 */
function sentWithoutKey(
  real: Provider,
  key: string | undefined,
  url: string,
  entry: { name?: string; protocol: string },
): Provider {
  if (key) return real;
  const pii = keyNameOf({ protocol: entry.protocol as ProviderEntry["protocol"] });
  const fix = (entry.name ? `add keyEntry to provider entry ${entry.name}` : "") +
    (pii ? (entry.name ? ` (or put ${pii} in pii)` : `put ${pii} in pii`) : "");
  return {
    get streams() {
      return real.streams;
    },
    discardClient: () => real.discardClient?.(),
    attachmentLimits: real.attachmentLimits,
    generate: async (...a) => {
      try {
        return await real.generate(...a);
      } catch (e) {
        const status = statusIn(e);
        if (status !== 401 && status !== 403) throw e;
        throw new Error(`${url || entry.protocol} refused the request without a key: ${fix}`, {
          cause: e,
        });
      }
    },
  };
}

/** The HTTP status an error carries, on itself or down its `cause` chain (each adapter wraps differently). */
function statusIn(e: unknown): number | undefined {
  for (
    let x = e, i = 0;
    x && typeof x === "object" && i < 5;
    x = (x as { cause?: unknown }).cause, i++
  ) {
    const s = (x as { status?: unknown }).status;
    if (typeof s === "number") return s;
  }
  return undefined;
}

class KeylessProvider implements Provider {
  #real?: Provider;
  readonly attachmentLimits;
  constructor(
    /** The pii name still missing, or undefined once it has a value. */
    private readonly missing: () => string | undefined,
    /** The real provider, built on the first call that finds the key. */
    private readonly build: () => Promise<Provider>,
    protocol: string,
  ) {
    this.attachmentLimits = limitsOf(protocol);
  }
  get streams(): boolean | undefined {
    return this.#real?.streams;
  }
  discardClient(): void {
    this.#real?.discardClient?.();
  }
  async generate(...a: Parameters<Provider["generate"]>): ReturnType<Provider["generate"]> {
    if (!this.#real) {
      const missing = this.missing();
      if (missing) throw new MissingKeyError(missing);
      this.#real = await this.build();
    }
    return await this.#real.generate(...a);
  }
}
