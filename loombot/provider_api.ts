// THE MACHINE'S MODEL, OVER HTTP: five routes, no page, and the rules `tracking:provider-management`
// DECIDED - which are rules about the KEY rather than conveniences of this module.
//
// WHY A MODULE OF ITS OWN. `routes.ts` is loombot's dispatch: one long chain of ifs that knows the panel, the
// sockets and the apps. This is a surface with invariants of its own (nothing here returns or writes a key
// VALUE - a name is all it takes and all it gives - and saving ends in a live call) and a test that wants to
// drive it without a browser,
// a session or a workdir. It is mounted from `routes.ts` AFTER the cookie guard, like every other route that
// is about THIS MACHINE rather than about one session.
//
// THE FIVE ROUTES, and 'page-agnostic, so the surface can move later' is why they are shaped around the
// machine rather than around a form:
//
//   GET  /apis/provider         the state: the protocols, the services, the resolved spec, and the key as
//                          SET / NOT SET with the pii entry's name and where it resolved from
//   POST /apis/provider         write the config: an entry, and the default spec it makes
//   POST /apis/provider/default POINT the default at an entry that is already saved, and answer AT ONCE
//   POST /apis/provider/delete  remove an entry, and the default with it when the default names it
//   POST /apis/provider/verify  the minimal live call, on demand
//
// **THOSE FIVE ARE THE WHOLE SURFACE, AND A ROUTE WITH NO CALLER IS NOT A SEAM** (the owner's ruling,
// 2026-10-17: 'a route that nothing calls is not a seam, it is a surface with nobody looking at it'). A
// sixth one is added when a caller exists, not before.
//
// TWO OF THEM DELIBERATELY END IN NO LIVE CALL: /apis/provider/delete and /apis/provider/default. Removing an entry
// changes nothing to verify, and POINTING the default at an entry is a pointer write - the entry is untouched,
// and it was verified when it was saved. That second one matters to a person: 'make this the model' used to
// travel through POST /provider, so it spent the ADAPTER'S TIMEOUT (~20s against an address nothing answers,
// measured 2026-10-05) before the row moved. A pointer needs no verification to be honest.
//
// NO RESPONSE HERE CONTAINS A KEY, AND SINCE 2026-10-05 THERE IS NO KEY VALUE IN loombot TO SEND (Xiaohu's
// ruling): `~/.loom/config.json` holds a pii entry NAME (`keyEntry`) and the secret lives in
// `~/.loom/pii.json`. What crosses this API is which entry, which protocol, which endpoint, which pii
// entry - and whether that entry RESOLVED: `key: { set, source, entry, where }`, which is what lets the
// page say "key set - pii (SILICONFLOW_API_KEY)" without ever holding the thing itself.
// `publicEntry` below still names every field it sends ONE BY ONE, precisely so a field added to the config
// later cannot start travelling.
//
// THE VERIFY'S FAILURE MESSAGE IS STILL SCRUBBED (`redact`). A key read from the PII LIST can be echoed
// back by a provider exactly as easily as one read from a file - an error body that repeats the
// Authorization header is a real thing - and this particular string goes into a web page.
//
// PLAINTEXT AT 0600 IS THE DESIGN (DECIDED 2) and there is NO encryption here, deliberately: an app that can
// decrypt unattended is obfuscation, and what it needs must sit where the same uid can read it. Nothing in
// this file invents a scheme of its own, and `config.ts` owns the 0600 file and its atomic write.
//
// SAVING ENDS IN A LIVE CALL (DECIDED 4), so the answer is verified rather than saved. BOTH write routes do
// it, through the one function, and **THE SUBJECT IS THE ENTRY THAT WAS JUST WRITTEN** (2026-10-21) - not the
// file's default, which is what this used to check and what made a save of beta answer about alpha. So a key
// that is wrong is learned while the person is still looking at the page, about the entry they are editing.
// It is a MINIMAL call - one short user message, no tool schemas, a small output cap - and its failure
// does NOT undo the write: the config is on disk and the response says so, because a machine with no network
// must still be configurable and 'saved but not verified' is a truthful thing to say.
//
// A MALFORMED FILE IS A WARNING AND NOT A REFUSAL, and this module must not regress that: a `readConfig`
// that throws is reported as `warning` in the state, so loombot keeps serving and the page says which file is
// wrong - while a SAVE is refused with that same message, because a read-modify-write on a file that cannot
// be parsed is how a hand edit gets silently deleted.
import { type HomeArg } from "../loom/home.ts";
import {
  bedrockDiagnostics,
  configPath,
  emptyConfig,
  type KeySource,
  keySourceLabel,
  loadConfig,
  type LoomConfig,
  missingKeyEntry,
  noKeySentence,
  PROTOCOL_INFO,
  PROTOCOL_SERVICES,
  PROVIDER_OFFERED_PROTOCOLS,
  PROVIDER_PROTOCOLS,
  type ProviderEntry,
  type ProviderProtocol,
  readConfig,
  resolveKey,
  resolveSpec,
  type ServicePreset,
  specName,
  specString,
  TOKEN_FIELDS,
  writeConfig,
} from "../loom/providers/config.ts";
import { addPii, editPii, piiPath, piiRead, piiRows } from "../loom/pii.ts";
import { makeProviderFrom, splitAtFirstAt } from "../loom/providers/factory.ts";
// THE ENDPOINT AND THE KEY ENTRY OF EACH PROTOCOL COME THROUGH `config.ts` (`PROTOCOL_INFO`), which
// takes both from the adapter that runs the session: the form states them as PLACEHOLDERS and never writes
// them into an entry, so the ONE thing a second copy here could do is make the page and a terminal answer
// differently about one protocol.

// THE WINDOW'S DEFAULT, from the module that defines it (`flags.ts` reads the same constant when neither the
// flag nor the entry names one), so the number the sheet SHOWS and the number a session USES are one number.
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";

/** How long the verify call may take before the answer is 'not verified'. A person is waiting on it. */
const VERIFY_MS = 15000;
/** The output cap on the verify call: this is a knock on the door, not a question. */
const VERIFY_OUTPUT_TOKENS = 16;
/** How long a bedrock chain check may take before the sheet is told it did not answer. */
const BEDROCK_MS = 5000;

/**
 * WHAT THE PAGE IS ALLOWED TO KNOW ABOUT ONE CONFIGURED PROVIDER. Every field is named, and `key` is NOT ONE
 * OF THEM - not blanked, not stars, simply absent, so a page cannot round-trip a secret it was never given.
 * `model` is the half of the default spec that is not the entry's name.
 */
interface PublicEntry {
  name: string;
  protocol: ProviderProtocol;
  model: string;
  /**
   * THE MODEL WINDOW AND ONE TURN'S CAP, as the ENTRY carries them - both optional, and both absent when the
   * entry does not name one (Xiaohu, 2026-10-05: they are properties of a MODEL, so the entry that names the
   * model may carry them, and `--max-context` / `--max-tokens` override either for one run).
   *
   * ABSENT IS NOT 0 AND NOT A DEFAULT: absent means 'this entry does not choose', and what then applies is
   * `DEFAULT_MAX_CONTEXT` below for the window and the ADAPTER'S OWN default for the cap. The sheet has to be
   * able to say which of the two it is showing, so nothing here fills a value in.
   */
  maxContext?: number;
  maxTokens?: number;
  baseUrl?: string;
  keyEntry?: string;
  /** bedrock: the region and profile this entry pinned. */
  region?: string;
  profile?: string;
}

/**
 * THE STATE OF THE MACHINE, in one object, computed fresh per call (a file read and a few env reads: this is
 * a page load, not a hot loop). `running` is what a NEW SESSION would get - the file's default, else
 * null - and `entry` is what the FORM edits, which is the FILE's answer, because a save writes the file.
 */
export interface ProviderState {
  ok: boolean;
  /** `~/.loom/config.json`, or undefined when there is no HOME to hang it under. */
  file?: string;
  /**
   * THE PROTOCOLS A MENU MAY OFFER, in the order the form draws them (`config.ts`
   * `PROVIDER_OFFERED_PROTOCOLS`). It is NOT `PROVIDER_PROTOCOLS`: the file ACCEPTS protocols a person must
   * not be handed - `scripted` is the tests' and the gym's deterministic one - so a save is still validated
   * against the WIDER list while the buttons come from this one. A saved entry in an excluded protocol is
   * handled by the page (`provProtocolNames` appends the entry's own), which is what keeps such an entry
   * editable.
   */
  protocols: readonly string[];
  /**
   * EVERY PROVIDER IN THE FILE, for the sheet's picker - and the SAME projection as `entry`, so a key
   * cannot travel in it either (`publicEntry` names every field one by one, and `key` is not one of
   * them). A model is stored per SPEC rather than per entry, so `model` is the half the spec that NAMES
   * this entry carries, and `""` when no spec names one: nothing here guesses a model. Empty when the
   * file has nothing saved.
   */
  saved: PublicEntry[];
  /** Whether a spec resolves AT ALL - the file's default. false is the empty state. */
  configured: boolean;
  /**
   * THE SPEC A NEW SESSION WOULD GET, or null when the file names no model.
   *
   * NO `source`: it existed to tell the page that the COMMAND LINE was beating the file,
   * which loombot can no longer do - so it would have read 'config' forever, and the panel's own wording had a
   * branch for a state nothing can reach.
   */
  running: { spec: string } | null;
  entry: PublicEntry | null;
  /** What the panel's one control says: the model name, or null - and then it reads 'add model'. */
  label: string | null;
  key: { set: boolean; source: KeySource; entry?: string; where: string };
  /**
   * THE PII ENTRIES A PERSON MAY POINT AN ENTRY'S KEY AT: every name, with the SHAPE
   * of its value and never the value - the same projection the sensitive block draws (`piiRows`). The model
   * form's key row is a `<select>` over this.
   */
  pii: { name: string; shapes: readonly string[] }[];
  /**
   * **WHAT EACH PROTOCOL OWNS**, keyed by protocol - and the ONLY vocabulary on the
   * form is the config file's own. A protocol is the entry's `protocol` field, and the two things that make
   * it usable against one service are the PROTOCOL's own: the endpoint its adapter calls when the entry
   * names none, and the pii entry it reads a key from when the entry names none.
   *
   * IT TRAVELS IN THE STATE because the page cannot import an adapter, and it is what the form states as a
   * PLACEHOLDER: a default is SAID, and an entry holds only what a person chose. Every value is taken from
   * the adapter that runs the session (`PROTOCOL_INFO` in `config.ts`), so a protocol that drifts from that
   * code is not expressible here.
   */
  protocolDefaults: Record<string, { baseUrl?: string; keyEntry?: string }>;
  /**
   * **THE WELL KNOWN SERVICES, ONE LIST PER PROTOCOL**: what the form suggests under
   * the baseUrl box, projected from the ONE table that defines them (`PROTOCOL_SERVICES` in `config.ts`,
   * the same table a terminal could draw from). A SERVICE IS NOT A PROTOCOL and nothing here can dispatch:
   * every row is a label, an endpoint and the NAME of the key's pii entry that goes with it, and choosing one
   * writes the entry's `baseUrl` and `keyEntry` - which is what makes the endpoint and the key entry one
   * answer. A protocol with no service of its own travels as an empty list.
   */
  services: Record<string, ServicePreset[]>;
  /**
   * **WHAT APPLIES WHEN AN ENTRY DOES NOT CHOOSE**, so the sheet states the number rather
   * than inventing one: the window is a Loom-level default (`DEFAULT_MAX_CONTEXT`, the same constant
   * `flags.ts` falls back to), and the CAP has no single number - the adapter decides it, and `openai` sends
   * none at all - so the row and the form say 'the provider's own default' in words instead.
   */
  defaults: { maxContext: number };
  /**
   * MACHINE-LEVEL NOTICES, drawn one line each under the form. EMPTY TODAY, and that is a fact about the
   * config rather than a gap: the two notices that used to be pushed here were states of a key VALUE sitting
   * in the file next to a `keyEntry` name - "the file's key wins", "a `keyEntry` the entry names beats it" -
   * and the file holds no value any more, so neither state is expressible. The lane stays because the page
   * draws it and the next fact about the MACHINE (as opposed to about one entry) belongs here.
   */
  notices: string[];
  /** bedrock: the static half of the diagnostics. Whether the chain RESOLVES is the verify call's answer. */
  bedrock: { region: string | null; profile: string | null; endpoint: string | null } | null;
  /** The empty state's own sentence, present only when nothing is configured. */
  empty?: string;
  /** A config file that exists and is WRONG. loombot keeps serving; this is what it says about it. */
  warning?: string;
}

interface VerifyResult {
  ok: boolean;
  reason?: string;
  /** What the model said back, trimmed - the proof that something answered. Never the key. */
  said?: string;
  /** Lines for a bedrock chain check, which is what verify means for a protocol with nothing to type. */
  lines?: string[];
}

interface ProviderApiOpts {
  home: HomeArg;
  /**
   * The live call behind 'verified'. A TEST SEAM and nothing else: omitted, it is the real
   * `makeProviderFrom` plus one generate, which is what the product does.
   *
   * IT TAKES THE ENTRY AND NOT ONLY THE SPEC, because the thing being verified may be an entry that is not
   * in the file at all: a form's draft has no name for the registry to look up (`factory.ts`
   * `makeProviderFrom`).
   */
  verify?: (spec: string, entry: ProviderEntry) => Promise<VerifyResult>;
}

/** The route handler, plus the one projection the served page embeds as its first paint. */
interface ProviderApi {
  (req: Request, url: URL): Promise<Response | null>;
  state(): ProviderState;
}

/** The empty state's sentence. The panel shows it in the sheet that opens itself. */
export const NO_MODEL_YET =
  "No model is configured yet — choose a protocol and a model below, then Save. New sessions use it " +
  "straight away: there is no restart.";

function msgOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** A trimmed, non-empty string from a request body, or undefined. The one coercion every field goes through. */
function text(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

/** The JSON body as an object, or null - and never echoed, whatever it contains. */
async function jsonBody(req: Request): Promise<Record<string, unknown> | null> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

/**
 * `NAME:MODEL[@URL]` split into its three parts, ignoring an @ inside the URL the way factory.ts does.
 *
 * THE SPLIT IS `factory.ts`'S OWN (`splitAtFirstAt`), not a fourth copy of it: this module only DISPLAYS
 * what a spec names, so it takes the total half of that parse and asks no questions — a spec too broken to
 * build is still a spec the panel can show, and the refusal belongs where the provider is made.
 */
function splitSpec(spec: string): { name: string; model: string; baseUrl: string } {
  const colon = spec.indexOf(":");
  const name = colon === -1 ? spec : spec.slice(0, colon);
  const { model, baseUrl } = splitAtFirstAt(spec.slice(colon + 1));
  return { name, model, baseUrl };
}

/**
 * ONE ENTRY, FIELD BY FIELD. Not a spread of the config's entry - that is the line that would leak a key the
 * day somebody adds one to the config, and no test can catch a spread of a type that does not exist yet.
 */
function publicEntry(
  name: string,
  protocol: ProviderProtocol,
  model: string,
  entry?: ProviderEntry,
): PublicEntry {
  const out: PublicEntry = { name, protocol, model };
  if (entry?.maxContext) out.maxContext = entry.maxContext;
  if (entry?.maxTokens) out.maxTokens = entry.maxTokens;
  if (entry?.baseUrl) out.baseUrl = entry.baseUrl;
  if (entry?.keyEntry) out.keyEntry = entry.keyEntry;
  if (entry?.region) out.region = entry.region;
  if (entry?.profile) out.profile = entry.profile;
  return out;
}

/**
 * THE PICKER'S LIST: every entry in the file, in NAME order, in the shape the form itself is drawn from.
 *
 * **THE MODEL IS THE ENTRY'S OWN** (`ProviderEntry.model`, written by the save below and read back by the
 * form). It used to come from the half of a SPEC that named the entry - the file's `default`, or the spec
 * loombot was started with - and that is the shape this round removed: the model and the endpoint live in the
 * entry, and the file's `default` is the bare NAME (`defaultSpec` below), so there is no spec half left to
 * read a model out of and nothing to fall back to.
 *
 * STILL NOTHING IS GUESSED: an entry with no model is `""`, and the sheet asks for one rather than
 * inventing it.
 *
 * ONE FIELD AT A TIME, through `publicEntry`: a spread here would be the line that leaks a key the day
 * the config grows one, and this list is served to a page.
 */
function savedList(config: LoomConfig): PublicEntry[] {
  return Object.keys(config.providers).sort().map((name) => {
    const entry = config.providers[name];
    return publicEntry(name, entry.protocol, entry.model ?? "", entry);
  });
}

/** The entry a spec names, or nothing when the spec is a bare built-in protocol. */
/**
 * THE DEFAULT ONE ENTRY MAKES: THE BARE NAME, which is also exactly what `--provider` takes.
 *
 * IT USED TO WRITE `NAME:MODEL@URL`, and that was right while a model lived only in a SPEC. The model and
 * the endpoint are the ENTRY's now - the save writes both there and the picker reads them from there - so
 * the spec's halves would be a SECOND copy of the same facts, and a stale one: an endpoint edited on the
 * entry would lose to the `@URL` still sitting in the file. A colon in the FILE means the one-off spelling
 * an older file carries (`config.ts` `fromDefault` still reads it); nothing here writes one.
 *
 * ONE PLACE, because TWO routes write `config.default` - `save` when
 * it makes an entry the running one, and `setDefault` when a row is picked. Two copies of
 * this would be two answers to 'what does a new session get'.
 */
function defaultSpec(name: string): string {
  return name;
}

/**
 * THE SPELLING `factory.ts` TAKES, for the LIVE CALL only: `registryEntry` reaches an entry through
 * `NAME:MODEL[@URL]`, and a bare name is not one - so the file keeps the name and the call gets this. The
 * two are built from the SAME entry, so they cannot disagree about the model or the endpoint.
 */
function callSpec(name: string, entry: ProviderEntry): string {
  return specString(name, entry.model ?? "", entry.baseUrl);
}

function entryOf(spec: string, config: LoomConfig): ProviderEntry | undefined {
  return config.providers[specName(spec)];
}

/**
 * WHAT A VERIFY PRESS IS ABOUT, READ OFF THE FORM RATHER THAN OFF THE FILE.
 *
 * THREE RULES, and each is a decision rather than a convenience:
 *
 *   1. THE ENTRY THE FORM IS ADDRESSED TO IS THE ONE VERIFIED. `name` is the name box, which is what a save
 *      addresses too — so pressing verify on a row's own 'edit' checks THAT row, and a machine whose default
 *      is some other model is not what answers.
 *   2. WHAT THE FORM SHOWS WINS OVER WHAT IS STORED. The body's fields are laid over the stored entry, so an
 *      edit nobody has saved is verified AS EDITED (verifying the stored copy under a form that says
 *      something else is the same lie in a new place) — while a field the form does not show, bedrock's
 *      `region` and `profile` for instance, which the page only reads back, survives from the entry.
 *   3. AN ENTRY THAT IS NOT SAVED IS STILL VERIFIED, from the form alone: its endpoint and the pii entry
 *      its key lives in exist nowhere else yet. NOTHING IS WRITTEN — the entry is built here, in memory,
 *      and this
 *      is the one function in this module a route may call with no write behind it.
 *
 * THE FIELDS ARE THE SAVE'S, READ THE SAVE'S WAY: a field the body does not mention KEEPS what the entry had,
 * and one it sends EMPTY clears it (`text` answers undefined for ''). The two NUMBERS are deliberately not
 * read: they change nothing about whether a request is answered (the verify call carries its own cap), and a
 * bad number is the SAVE's refusal to make rather than this one's.
 */
function formEntry(
  body: Record<string, unknown>,
  config: LoomConfig,
): { ok: true; spec: string; entry: ProviderEntry } | { ok: false; reason: string } {
  const typed = text(body.name);
  const stored = typed ? config.providers[typed] : undefined;
  const protocol = text(body.protocol) ?? stored?.protocol;
  if (!protocol) {
    return { ok: false, reason: "protocol is required: one of " + PROVIDER_PROTOCOLS.join(", ") };
  }
  if (!(PROVIDER_PROTOCOLS as readonly string[]).includes(protocol)) {
    return {
      ok: false,
      reason: JSON.stringify(protocol) + " is not a provider protocol - one of " +
        PROVIDER_PROTOCOLS.join(", "),
    };
  }
  const entry: ProviderEntry = stored ? { ...stored } : { protocol: protocol as ProviderProtocol };
  entry.protocol = protocol as ProviderProtocol;
  for (const field of ["baseUrl", "keyEntry"] as const) {
    if (!(field in body)) continue;
    const value = text(body[field]);
    if (value === undefined) delete entry[field];
    else entry[field] = value;
  }
  const model = "model" in body ? text(body.model) : entry.model;
  if (!model) {
    return {
      ok: false,
      reason:
        "model is required: the name the provider is called with (for scripted:, the path to its " +
        "script)",
    };
  }
  entry.model = model;
  // THE NAME THE SPEC CARRIES, and an EMPTY name box is not a refusal: 'check these fields before I name it'
  // is a real thing to do, and a spec has to begin with something. The protocol is what a session with no
  // entry spells it as, and it is the only honest name available here.
  return { ok: true, spec: callSpec(typed ?? protocol, entry), entry };
}

/** The adapter a spec resolves to: the entry's `protocol`, or the protocol the name IS. */
function protocolOf(spec: string, config: LoomConfig): ProviderProtocol | undefined {
  const stored = entryOf(spec, config);
  if (stored) return stored.protocol;
  const name = specName(spec);
  return (PROVIDER_PROTOCOLS as readonly string[]).includes(name)
    ? name as ProviderProtocol
    : undefined;
}

/**
 * A KEY THAT MUST NOT APPEAR IN AN ANSWER, TAKEN OUT OF IT. `[redacted]` rather than deleted, so the sentence
 * still reads. ANY non-empty secret is replaced, however short: a rule with a 'long enough' exception is a
 * rule with a hole in it.
 */
function redact(text: string | undefined, secret: string | undefined): string | undefined {
  if (!text || !secret) return text;
  return text.split(secret).join("[redacted]");
}

/** Every field `POST /apis/provider` reads; any other is refused by name. */
const SAVE_FIELDS: ReadonlySet<string> = new Set([
  "name",
  "protocol",
  "model",
  "baseUrl",
  "keyEntry",
  "keyValue",
  "region",
  "profile",
  ...TOKEN_FIELDS,
  "setDefault",
]);

/**
 * THE MINIMAL LIVE CALL. One user message, no tool schemas, a small output cap and a deadline, because a
 * person is watching a button.
 *
 * ANY RESOLVED TURN IS VERIFIED, including one that came back as a tool call the request never offered: what
 * is being checked is that a request was built, sent, authenticated and answered, and the model's words are
 * a bonus to show. Nothing here inspects them for a magic string - a provider is not asked to prove itself,
 * it is asked to answer.
 */
async function liveCall(spec: string, entry: ProviderEntry): Promise<VerifyResult> {
  try {
    // **THE ENTRY AND NOT THE REGISTRY**: `makeProvider` looks the name up in the process-wide config, which
    // is the file as loombot last loaded it — and what a verify press is about may be a form showing something
    // the file does not say, or an entry the file does not hold yet. THE KEY LOOKUP IS THE SERVER'S OWN HOME
    // (the home pinned by the `loadConfig` this route ran), so a live call reads the pii list of the home
    // this server serves.
    const provider = await makeProviderFrom(
      { ...entry, name: specName(spec) },
      spec,
      VERIFY_OUTPUT_TOKENS,
    );
    const turn = await provider.generate([{ role: "user", content: "ping" }], [], {
      signal: AbortSignal.timeout(VERIFY_MS),
    });
    return { ok: true, said: (turn.text ?? "").trim().slice(0, 120) };
  } catch (e) {
    return { ok: false, reason: msgOf(e) };
  }
}

export function providerApi(o: ProviderApiOpts): ProviderApi {
  const state = (): ProviderState => describe(o);
  const verifyOne = o.verify ?? liveCall;

  /** The config as it is, or the ConfigError's own words - which name the file and the field. */
  function read(): { config: LoomConfig } | { error: string } {
    try {
      return { config: readConfig({ home: o.home }) };
    } catch (e) {
      return { error: msgOf(e) };
    }
  }

  /** The spec a NEW session would get right now, or the shared message that says there is none. */
  function running(
    config: LoomConfig,
  ): { ok: true; spec: string } | { ok: false; message: string } {
    // A pii list that cannot be read is the message, not a throw: with no `default` `resolveSpec` reads the
    // list for the de-facto triple (`config.ts` `fromEnvironment`).
    let choice: ReturnType<typeof resolveSpec>;
    try {
      choice = resolveSpec({ config, path: configPath(o.home) });
    } catch (e) {
      return { ok: false, message: msgOf(e) };
    }
    return choice.ok
      ? { ok: true, spec: choice.choice.spec }
      : { ok: false, message: choice.message };
  }

  /**
   * A SPEC, VERIFIED. bedrock is answered by its CHAIN CHECK instead of a model call: it is the protocol
   * with nothing to type (DECIDED 5), the chain is the only thing that can be wrong with it, and checking
   * costs no tokens. Everything else is the minimal live call, and its failure is scrubbed of the key.
   */
  async function verifySpec(spec: string, entry: ProviderEntry): Promise<VerifyResult> {
    // THE KEY IS LOOKED UP IN THE HOME THIS SERVER SERVES, not in the process's own: `o.home` is the
    // home the page writes (`piiPath(o.home)`), and a test's temp home must not read the machine's list.
    // A pii list that cannot be read is the answer's own sentence (`piiRead` throws on a malformed file). No
    // key was read there, so there is nothing to redact: `piiRead`'s message names the entry and the field,
    // never a value.
    let secret: string | undefined;
    try {
      secret = resolveKey(entry, entry.protocol).value;
    } catch (e) {
      return { ok: false, reason: msgOf(e) };
    }
    let r: VerifyResult;
    if (entry.protocol === "bedrock") {
      const line = await bedrockDiagnostics(entry, { deadlineMs: BEDROCK_MS });
      const ok = line.includes("chain resolves");
      r = { ok, lines: [line], reason: ok ? undefined : line };
    } else {
      r = await verifyOne(spec, entry);
    }
    return { ...r, reason: redact(r.reason, secret), said: redact(r.said, secret) };
  }

  /** The last step of every write: the write happened, and now something is asked to answer it. */
  async function answer(spec: string | null, entry: ProviderEntry | null): Promise<VerifyResult> {
    if (!spec || !entry) {
      return {
        ok: false,
        reason: spec
          ? "nothing resolves " + JSON.stringify(spec) +
            " to a provider protocol, so there is nothing to verify"
          : "no model is configured, so there is nothing to verify",
      };
    }
    return await verifySpec(spec, entry);
  }

  /** A write that landed. `status` is `verified` or `unverified`, never merely `saved`. */
  function saved(spec: string | null, file: string, v: VerifyResult): Response {
    return Response.json({
      ok: true,
      saved: true,
      file,
      spec,
      status: v.ok ? "verified" : "unverified",
      reason: v.reason,
      said: v.said,
      lines: v.lines,
      state: state(),
    });
  }

  function bad(reason: string, status = 400): Response {
    return Response.json({ ok: false, reason, state: state() }, { status });
  }

  // -------------------------------------------------------------------------------------------------
  // POST /apis/provider - the config: an entry, and the default spec it makes
  // -------------------------------------------------------------------------------------------------
  async function save(req: Request): Promise<Response> {
    const body = await jsonBody(req);
    if (!body) {
      return bad("expected a JSON object with the fields " + [...SAVE_FIELDS].join(", "));
    }
    // **A FIELD THIS ROUTE DOES NOT TAKE IS REFUSED, NOT IGNORED.** Ignoring one would save an entry that
    // does not say what the request said - with protocol `openai`, an endpoint under any other name is a
    // provider that never runs and never says why. So the request names its field and nothing is written.
    const unknown = Object.keys(body).find((field) => !SAVE_FIELDS.has(field));
    if (unknown !== undefined) {
      return bad(
        JSON.stringify(unknown) + " is not a provider field - the fields are " +
          [...SAVE_FIELDS].join(", "),
      );
    }
    const protocol = text(body.protocol);
    if (!protocol) return bad("protocol is required: one of " + PROVIDER_PROTOCOLS.join(", "));
    if (!(PROVIDER_PROTOCOLS as readonly string[]).includes(protocol)) {
      return bad(
        JSON.stringify(protocol) + " is not a provider protocol - one of " +
          PROVIDER_PROTOCOLS.join(", "),
      );
    }
    const model = text(body.model);
    if (!model) {
      return bad(
        "model is required: the name the provider is called with (for scripted:, the path to its script)",
      );
    }
    const picked = read();
    if ("error" in picked) return bad(picked.error);
    const config = picked.config;
    const name = text(body.name) ?? state().entry?.name ?? protocol;
    const existing = config.providers[name];
    // **START FROM WHAT IS THERE, so a field this request does not MENTION is kept rather than dropped.** The
    // sheet has no input for `region` or `profile` (bedrock has nothing to type), and an edit that silently
    // erased a hand-written region would be the worst kind of loss: one nobody asked for and nothing says
    // happened. Naming a field with an EMPTY value CLEARS it, which is what emptying the endpoint box means.
    const entry: ProviderEntry = existing
      ? { ...existing }
      : { protocol: protocol as ProviderProtocol };
    entry.protocol = protocol as ProviderProtocol;
    const loose = body as Record<string, unknown>;
    for (const field of ["baseUrl", "keyEntry", "region", "profile"] as const) {
      if (!(field in body)) continue;
      const value = text(body[field]);
      if (value === undefined) delete entry[field];
      else entry[field] = value;
    }
    // **THE TWO NUMBERS**: the window compaction works against, and one turn's cap. They
    // are whole POSITIVE counts of tokens; an EMPTY value clears one like every other field, and an ABSENT one
    // leaves whatever the entry had. Anything else is refused HERE rather than written into a file whose reader
    // would then have to guess - a 0 or a fraction silences compaction or sends a nonsense cap, and neither
    // failure says anything useful at the point it happens.
    for (const field of TOKEN_FIELDS) {
      if (!(field in body)) continue;
      const given = loose[field];
      if (given === null || given === "") {
        delete entry[field];
        continue;
      }
      const n = typeof given === "number" ? given : Number(text(given));
      if (!Number.isInteger(n) || n <= 0) {
        return bad(
          field +
            " must be a whole number of tokens greater than 0, or empty to use the default - got " +
            JSON.stringify(given),
        );
      }
      entry[field] = n;
    }
    // **THE KEY'S VALUE, WHEN THE FORM SENT ONE**: a key lives in the pii list, so a
    // value that arrives here is written THERE FIRST - `editPii` for a name that already exists, `addPii`
    // for one that does not - and the config is written only if that succeeded. A REFUSAL IS THE ANSWER:
    // its sentence travels back (`reason`) and NOTHING is written, neither the key nor the config.
    const keyValue = text(body.keyValue);
    if (keyValue !== undefined) {
      const piiName = entry.keyEntry ?? text(body.keyEntry);
      if (!piiName) {
        return bad("keyValue needs keyEntry: the name the key is stored under in ~/.loom/pii.json");
      }
      const piiFile = piiPath(o.home);
      if (!piiFile) return bad("there is no HOME, so there is no ~/.loom/pii.json to hold the key");
      // A NAME ALREADY IN THE LIST IS REPLACED IN PLACE (`editPii`), a new one appended (`addPii`) - the
      // rule the sensitive block's own editor follows, and it makes an 'add new…' typed over an existing
      // name an update rather than a duplicate refusal.
      let wrote: ReturnType<typeof addPii>;
      try {
        const known = piiRead(piiFile).some((e) => e.name === piiName);
        // `agent: false` IS FORCED, whatever the entry had: a model key is never handed to the agent's code,
        // and a value saved through this form is a model key (`config.ts` `keyEntryNames`).
        wrote = known
          ? editPii(piiName, piiName, keyValue, piiFile, false)
          : addPii(piiName, keyValue, piiFile);
      } catch (e) {
        return bad(msgOf(e));
      }
      if (wrote.code !== 0) return bad(wrote.err ?? "the key was refused");
      entry.keyEntry = piiName;
    }
    // THE MODEL GOES ON THE ENTRY TOO, and that is what makes the picker work (Xiaohu, 2026-10-04). A model
    // lived only in the file's ONE `default` spec, so every other configured provider was remembered as
    // having no model - choosing it filled the form with an empty box and the save refused. The entry now
    // remembers what it was last saved with (a memory, not a decision: the SPEC is still what runs).
    entry.model = model;
    // **THE CONFIG HOLDS A PII ENTRY NAME AND NEVER A VALUE.** A value that arrived with this save went to
    // `~/.loom/pii.json` above (0600); nothing written here holds key material. An entry's existing key
    // SURVIVES a save that sent no value (it came in with `existing`).
    config.providers[name] = entry;
    // **THE DEFAULT MOVES ONLY WHEN THIS SAVE IS MAKING AN ENTRY THE RUNNING ONE**:
    // `setDefault: false` is how the page says 'this is an EDIT of an entry that already
    // exists, so leave what runs where it is'. Absent still means true, which is what every other caller means.
    const written = defaultSpec(name);
    if (body.setDefault !== false) config.default = written;
    let file: string;
    try {
      file = writeConfig(config, { home: o.home });
    } catch (e) {
      return bad(msgOf(e));
    }
    // THE REGISTRY IS PROCESS-WIDE (`config.ts`), so what this wrote is not resolvable until it is loaded -
    // and the live call below goes through the very factory a session does.
    loadConfig({ home: o.home });
    // **THE ENTRY THIS SAVE WROTE IS THE ONE VERIFIED** (Xiaohu, 2026-10-21), which is the rule `verifyRoute`
    // was fixed to on 2026-10-16, one route over. Somebody editing beta is asking whether BETA works: the form
    // they just filled in is about that entry, and the write above just made it the file's word on it.
    //
    // IT USED TO TAKE THE RUNNING MODEL AND FALL BACK TO THIS ONE. `running(config)` is the file's DEFAULT, so
    // a save of beta answered about alpha whenever a default existed - and the page drew alpha's health under
    // beta's row, which is why a save could be 'verified' and the next session on beta still fail. The fallback
    // line was the tell: `callSpec(name, entry)` can answer, and it was only demoted because `running` went
    // first. A FALLBACK TO THE DEFAULT IS THE BUG, not the safety net.
    //
    // THE ENTRY AND NOT A LOOKUP: it is the object this request produced and the write stored, so the answer
    // is about what was written - not about whatever the file would say after a reload.
    const check = callSpec(name, entry);
    return saved(check, file, await answer(check, entry));
  }

  // POST /apis/provider/verify - the call both writes end with, on its own
  // -------------------------------------------------------------------------------------------------
  /**
   * **THE BUTTON SITS INSIDE THE FORM, SO THE FORM IS WHAT IT VERIFIES** (Xiaohu, 2026-10-16).
   *
   * It used to take the running model and nothing else: `running(config)` is the file's default, so a form
   * open on entry B answered about entry A — and the page drew the answer without saying whose it was, which
   * made the result look like it was about the entry on screen. The placement was a promise this route could
   * not keep.
   *
   * WHERE THE SUBJECT COMES FROM, when the request carries one: the page sends the fields it is SHOWING, and
   * `formEntry` above says what that means for a saved entry, an unsaved edit, and an entry no save has ever
   * written. THIS ROUTE WRITES NOTHING either way — it is the one route here that answers about a config
   * rather than changing one, so pressing verify cannot save, and a draft is not a write.
   *
   * NO BODY IS THE DOOR THAT WAS ALREADY OPEN — 'what would a new session run on' — kept for the callers that
   * used it. An empty object is not a form and takes the same door.
   */
  async function verifyRoute(req: Request): Promise<Response> {
    const picked = read();
    if ("error" in picked) return bad(picked.error);
    const config = picked.config;
    const raw = await jsonBody(req);
    const form = raw && Object.keys(raw).length ? raw : null;
    /** A REFUSAL: nothing was called, so there is no `spec` to attribute an answer to — only the reason. */
    const refused = (reason: string) =>
      Response.json({ ok: false, status: "unverified", reason, state: state() }, { status: 400 });

    let spec: string;
    let entry: ProviderEntry;
    if (form) {
      const asked = formEntry(form, config);
      if (!asked.ok) return refused(asked.reason);
      spec = asked.spec;
      entry = asked.entry;
    } else {
      const now = running(config);
      if (!now.ok) return refused(now.message);
      spec = now.spec;
      entry = entryOf(spec, config) ??
        { protocol: protocolOf(spec, config) ?? "scripted" } as ProviderEntry;
    }
    const v = await answer(spec, entry);
    return Response.json({
      ok: v.ok,
      status: v.ok ? "verified" : "unverified",
      reason: v.reason,
      said: v.said,
      lines: v.lines,
      // **WHICH MODEL ANSWERED IS PART OF THE ANSWER**: the page draws this beside the word, so a result
      // cannot be read as being about an entry it was not about.
      spec,
      state: state(),
    });
  }

  // -------------------------------------------------------------------------------------------------
  // POST /apis/provider/delete - remove an entry, and the default that names it
  // -------------------------------------------------------------------------------------------------
  /**
   * **DELETE, AND THE DEFAULT WITH IT WHEN THE DEFAULT IS WHAT WENT**.
   *
   * NO LIVE CALL HERE, unlike the two write routes: there is nothing left to ask. Deleting is the one write
   * whose result is a fact about a FILE, and spending a model call to confirm that an entry is gone would be
   * asking the wrong thing. What the answer says instead is `clearedDefault`, and the state carries the rest -
   * so the panel can say what happened and read 'add model' when the machine is back to having no model.
   *
   * WHY THE DEFAULT IS CLEARED: a default naming an entry that is not there is a file `resolveSpec` REFUSES
   * ('names ... which is neither an entry in "providers" nor a provider protocol'), so every session would
   * fail
   * with a message about a name the person had just deleted on purpose. Clearing it puts the machine into the
   * state it is honestly in - 'no model is configured' - rather than into one that only looks configured.
   *
   * AND DELETING SOMETHING THAT IS NOT THE DEFAULT TOUCHES NOTHING ELSE: one key leaves `providers`, and
   * every other entry and the default are written back exactly as they were.
   */
  async function remove(req: Request): Promise<Response> {
    const body = await jsonBody(req);
    if (!body) return bad("expected a JSON object: { name }");
    const name = text(body.name);
    if (!name) return bad("name is required: the entry to delete");
    const picked = read();
    if ("error" in picked) return bad(picked.error);
    const config = picked.config;
    if (!config.providers[name]) {
      return bad(
        "no provider named " + JSON.stringify(name) + " in " +
          (configPath(o.home) ?? "~/.loom/config.json"),
      );
    }
    delete config.providers[name];
    const named = config.default !== undefined ? specName(config.default) : null;
    const clearedDefault = named === name;
    if (clearedDefault) delete config.default;
    let file: string;
    try {
      file = writeConfig(config, { home: o.home });
    } catch (e) {
      return bad(msgOf(e));
    }
    // THE REGISTRY IS PROCESS-WIDE (`config.ts`): what was just removed has to stop resolving HERE too, or the
    // next session would run on a provider whose key is already gone from the file.
    loadConfig({ home: o.home });
    const now = running(config);
    return Response.json({
      ok: true,
      deleted: name,
      clearedDefault,
      file,
      spec: now.ok ? now.spec : null,
      state: state(),
    });
  }

  /**
   * **POST /apis/provider/default - POINT THE DEFAULT AT AN ENTRY THAT IS ALREADY IN THE FILE** (Xiaohu,
   * 2026-10-05). It answers AT ONCE, and that is the whole reason it is a route of its own: POST /apis/provider
   * would do this too, but it ends in a live call, so picking a row whose endpoint is unreachable made the
   * sheet sit on 'making X the model…' for the ADAPTER'S TIMEOUT (~20s, measured) before the row moved.
   *
   * NOTHING HERE IS VERIFIED, and nothing here needs it: the entry is not touched, and it was verified (or
   * refused) when it was saved. This route writes ONE field - the spec a new session will be handed - and
   * answers with the state, so the mark, the control and the list move together in one round trip.
   *
   * IT REFUSES TWO THINGS a save would have to guess about: a name that is not in the file (a pointer to
   * nothing is not a default), and an entry that remembers no model (a spec of 'name:' is not a model, and
   * the session would fail at its first turn instead of here).
   */
  async function setDefault(req: Request): Promise<Response> {
    const body = await jsonBody(req);
    if (!body) return bad("expected a JSON object: { name }");
    const name = text(body.name);
    if (!name) return bad("name is required: the entry new sessions should run on");
    const picked = read();
    if ("error" in picked) return bad(picked.error);
    const config = picked.config;
    const entry = config.providers[name];
    if (!entry) {
      return bad(
        "no provider named " + JSON.stringify(name) + " in " +
          (configPath(o.home) ?? "~/.loom/config.json"),
      );
    }
    if (!entry.model) {
      return bad(
        "no model is saved for " + JSON.stringify(name) +
          ": save it with one first, then point new sessions at it",
      );
    }
    const written = defaultSpec(name);
    config.default = written;
    let file: string;
    try {
      file = writeConfig(config, { home: o.home });
    } catch (e) {
      return bad(msgOf(e));
    }
    // THE REGISTRY IS PROCESS-WIDE (`config.ts`): a default that is not loaded is a default
    // the next session does not get.
    loadConfig({ home: o.home });
    const now = running(config);
    return Response.json({
      ok: true,
      defaulted: name,
      file,
      // WHAT A NEW SESSION WOULD GET, straight from the registry rather than from the string just written -
      // if those two ever disagree, the answer a person reads should be the registry's.
      spec: now.ok ? now.spec : callSpec(name, entry),
      state: state(),
    });
  }

  const handler = async (req: Request, url: URL): Promise<Response | null> => {
    const p = url.pathname;
    // THE HOME THIS REQUEST IS ABOUT IS PINNED BEFORE ANY KEY LOOKUP (`config.ts` `registryHome`): every
    // route here serves `o.home`, so the pii list read must be that home's.
    try {
      loadConfig({ home: o.home });
    } catch {
      /* a broken config: the route this belongs to reports it in its own words */
    }
    if (p === "/apis/provider" && req.method === "GET") return Response.json(state());
    if (p === "/apis/provider" && req.method === "POST") return await save(req);
    if (p === "/apis/provider/default" && req.method === "POST") return await setDefault(req);
    if (p === "/apis/provider/delete" && req.method === "POST") return await remove(req);
    if (p === "/apis/provider/verify" && req.method === "POST") return await verifyRoute(req);
    if (
      p === "/apis/provider" || p === "/apis/provider/delete" ||
      p === "/apis/provider/default" || p === "/apis/provider/verify"
    ) {
      return Response.json({ ok: false, reason: req.method + " is not a method of " + p }, {
        status: 405,
      });
    }
    // NOT OURS: the caller falls through to the 404 at the bottom of `routes.ts`, so a path this module has
    // never heard of is still answered by the one place that answers unknown paths.
    return null;
  };
  return Object.assign(handler, { state });
}

/**
 * **WHAT EACH PROTOCOL OWNS, PROJECTED FROM THE ONE TABLE THAT DEFINES THE PROTOCOLS**: `PROTOCOL_INFO`
 * in `loom/providers/config.ts`, the same table the terminal's menu is drawn from. Projecting it here
 * rather than repeating it is the whole point: two tables is how the form and a terminal question come to
 * disagree about one protocol's endpoint.
 *
 * THE SHAPE IS THE PAGE'S and the prose is not: `about` is a one-line menu label for the terminal, and
 * the form states an endpoint and a key entry, so only those two travel.
 */
function protocolDefaultsOf(): Record<string, { baseUrl?: string; keyEntry?: string }> {
  const out: Record<string, { baseUrl?: string; keyEntry?: string }> = {};
  for (const [protocol, info] of Object.entries(PROTOCOL_INFO)) {
    const one: { baseUrl?: string; keyEntry?: string } = {};
    if (info.baseUrl) one.baseUrl = info.baseUrl;
    if (info.keyEntry) one.keyEntry = info.keyEntry;
    out[protocol] = one;
  }
  return out;
}

/**
 * THE SERVICE SUGGESTIONS, the same projection as the protocol defaults: the WHOLE table, so the page has
 * one thing to read and a protocol with none travels as an empty list. Nothing is filtered here - a name
 * absent from `PROTOCOL_SERVICES` is simply not there, and the page reads that as "no suggestions".
 */
function servicesOf(): Record<string, ServicePreset[]> {
  const out: Record<string, ServicePreset[]> = {};
  for (const [protocol, list] of Object.entries(PROTOCOL_SERVICES)) out[protocol] = [...list];
  return out;
}

/**
 * THE STATE BUILDER, and the ONE projection that both the page's embedded first paint and `GET /apis/provider`
 * use - so the sheet cannot be drawn from two answers that disagree.
 */
function describe(o: ProviderApiOpts): ProviderState {
  const file = configPath(o.home);
  let config: LoomConfig;
  let warning: string | undefined;
  try {
    // `loadConfig` AND NOT `readConfig`: it also PINS THE HOME every key lookup reads (`config.ts`
    // `registryHome`), so the state, the key checks and a session's own provider all read one pii list - the
    // home this server serves.
    config = loadConfig({ home: o.home });
  } catch (e) {
    config = emptyConfig();
    warning = msgOf(e);
  }
  // A PII LIST THAT CANNOT BE READ IS A NOTICE, NOT A THROW: with no `default` (or a config that would not
  // load) `resolveSpec` falls through to the de-facto triple and reads the list. Its sentence is the notice.
  let piiProblem: string | undefined;
  let choice: ReturnType<typeof resolveSpec>;
  try {
    choice = resolveSpec({ config, path: file });
  } catch (e) {
    piiProblem = msgOf(e);
    choice = { ok: false, message: piiProblem };
  }
  // **THE SPEC, AND NOT WHERE IT CAME FROM** (2026-10-05): `source` could once say 'flag', because loombot's
  // command line could force a model. It cannot any more (`--provider` is refused by name), so the field
  // reported one value forever - and a field that cannot vary is a field the page has to remember not to
  // branch on. It is gone, and the panel says 'the config file' plainly.
  const running = choice.ok ? { spec: choice.choice.spec } : null;

  // THE PICKER'S LIST, from the config this function already read: every entry in the file, with the model
  // the ENTRY holds (no spec is consulted - see `savedList`).
  const saved = savedList(config);
  const protocolDefaults = protocolDefaultsOf();

  // THE PII ENTRIES A KEY ROW MAY POINT AT: every name and the SHAPE of its value, never the value - the
  // same projection the sensitive block draws (`piiRows`). A list that cannot be read answers empty here;
  // the block that OWNS the list is where a broken file is loud.
  const piiEntries = (): ProviderState["pii"] => {
    const path = piiPath(o.home);
    if (!path) return [];
    try {
      return piiRows(piiRead(path)).map((r) => ({ name: r.name, shapes: r.shapes }));
    } catch {
      return [];
    }
  };

  // THE FORM EDITS THE FILE. Its entry is the FILE's default when there is one - that is the line a save
  // rewrites - and otherwise whatever the running spec names, so a machine whose default is a built-in
  // protocol
  // still opens a sheet that is filled in rather than blank.
  //
  // THE MODEL IN THAT FORM IS THE ENTRY'S, exactly as it is in the list above: an old file whose `default`
  // still spells `NAME:MODEL@URL` names the entry, and its halves are NOT what the boxes are filled from. The
  // spec path below is reached only for a file that names a bare PROTOCOL with no entry at all, which is
  // reader's tolerance for a file written before entries existed.
  const defaultName = config.default ? specName(config.default) : undefined;
  const formSpec = config.default ?? running?.spec;
  const formName = defaultName ?? (running ? specName(running.spec) : undefined);
  const stored = formName ? config.providers[formName] : undefined;
  const parts = formSpec ? splitSpec(formSpec) : null;
  let entry: PublicEntry | null = null;
  if (formName && parts) {
    if (stored) entry = publicEntry(formName, stored.protocol, stored.model ?? "", stored);
    else if ((PROVIDER_PROTOCOLS as readonly string[]).includes(formName)) {
      entry = publicEntry(formName, formName as ProviderProtocol, parts.model);
      if (parts.baseUrl) entry.baseUrl = parts.baseUrl;
    }
  }

  // THE KEY, AS SET / NOT SET. Resolution happens here and the VALUE never leaves this block: `set` is the
  // only thing about the key that travels. It is read from the pii list (`~/.loom/pii.json`) by the entry's
  // `keyEntry`, which is a pii ENTRY NAME now (`config.ts` `resolveKey`), and the value is not in this file at
  // all - which is why nothing here can leak one. A list that cannot be read (`piiProblem`, caught above and
  // again below) leaves the key `not set` and its sentence is a notice.
  let key: ProviderState["key"] = { set: false, source: "none", where: "not set" };
  if (entry) {
    try {
      const r = resolveKey(stored ?? {}, entry.protocol);
      key = { set: !!r.value, source: r.source, entry: r.entry, where: keySourceLabel(r) };
    } catch (e) {
      piiProblem = msgOf(e);
    }
  }

  // **THE ONE NOTICE THIS FILE PUSHES**: the entry this machine runs names a
  // key that has no value in the pii list (`~/.loom/pii.json`), so a session would be called with whatever
  // `resolveKey` fell through to and answer `401 Token is invalid` - a sentence about a token the person never
  // had. The page draws this lane line by line under the model's row, which is where a person looks when the
  // model is the thing that is wrong.
  //
  // IT NEEDS NO RESTART. The pii list is read per lookup (`config.ts` `piiKeyLookup`), so a key added on this
  // page or with `loom pii add` is what the next session uses.
  //
  // THE KEY IS STILL NOT STORED, and this is not a moment to start: there is no field for a value here
  // (`ProviderState.key` carries SET and a NAME), no route accepts one, and the fix is the key box or the
  // pii list because a key in a config file is a key in every backup and every screenshot.
  const notices: string[] = [];
  let missingKey: string | undefined;
  try {
    missingKey = missingKeyEntry(entry ?? undefined);
  } catch {
    /* the same unreadable list: its sentence is already in piiProblem */
  }
  if (missingKey) {
    notices.push(
      noKeySentence(
        missingKey,
        "put it in the key box on this page, or run `loom pii add " + missingKey + " <your key>`",
      ),
    );
  }
  if (piiProblem !== undefined) notices.push(piiProblem);

  const bedrock = entry?.protocol === "bedrock"
    ? {
      region: stored?.region ?? null,
      profile: stored?.profile ?? null,
      endpoint: stored?.baseUrl ?? null,
    }
    : null;

  return {
    ok: true,
    file,
    protocols: PROVIDER_OFFERED_PROTOCOLS,
    protocolDefaults,
    services: servicesOf(),
    defaults: { maxContext: DEFAULT_MAX_CONTEXT },
    saved,
    configured: running !== null,
    running,
    entry,
    label: entry ? entry.model : null,
    key,
    pii: piiEntries(),
    notices,
    bedrock,
    empty: running ? undefined : NO_MODEL_YET,
    warning,
  };
}
