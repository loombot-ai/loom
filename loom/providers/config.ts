// THE MACHINE'S PROVIDER CONFIG: `~/.loom/config.json`, the file that makes `--provider` optional and
// turns "which model does this machine run" into something you can read, edit and (from milestone 3) fill
// in from a page.
//
// WHAT IT IS FOR, in the order the friction shows up:
//
//   1. A DEFAULT, so `loom` and (from milestone 2) `loomd` need no flag. `--provider` still wins.
//   2. NAMES, so one machine can hold several providers (`local`, `work`, `gpu-box`) and a spec is
//      `NAME:MODEL` rather than a protocol spelled out again on every command line.
//   3. THE KEY, AS A NAME AND NEVER AS A VALUE (Xiaohu, 2026-10-05): an entry NAMES the variable its key is
//      read from (`keyEnv`, or the protocol's own when it names none) and holds no secret itself. This file is
//      readable text under the home, while an environment variable is the one thing CI, containers and systemd
//      can inject into a session and the one thing `keyvars.ts` keeps out of everything the agent starts.
//
// THE RULES THIS FILE HOLDS, and each one is a decision recorded in `tracking:provider-management`
// DECIDED rather than a preference of this implementation:
//
//   - PLAINTEXT AT 0600, NOT "encrypted". An app that can decrypt unattended is obfuscation; what an
//     unattended process needs must sit where the same uid can read it. `~/.loom` is 0700 and the file is
//     0600, on every write, whatever the umask says.
//   - A KEY NAME THAT COMES FROM DATA MUST NOT REACH THE AGENT. `keyEnv` is written by a page, so no static
//     list in `keyvars.ts` can cover it: `registerProviders` below REGISTERS every configured name into that
//     file's set, and `repl/proc.ts` asks it at spawn time. A configured name is scrubbed exactly like
//     `ANTHROPIC_API_KEY`, and the static floor stays either way.
//   - NEVER IN A LOG LINE. There is no value here to print: `loom providers` reports SET / NOT SET and the
//     VARIABLE NAME, which is the fact a person needs and the only one that is not the secret.
//   - THE FILE IS NOT IN THE WORKDIR. It is under the home the rest of loom already uses (`../home.ts`), so
//     it is outside everything search, edit and read can reach.
//
// A MISSING FILE IS NOT AN ERROR - it is a machine that has configured nothing, and the answer is an empty
// config rather than a refusal. A file that exists and is WRONG is an error, always with the PATH and the
// FIELD in it: this file is written by a page and edited by hand, so "Unexpected token }" with no file name
// is the message that costs the most and says the least.
//
// LIGHT ON PURPOSE. `loom/main.ts` imports this module on every run, including `--help`, and
// `tests/main_test.ts` asserts on the MODULE GRAPH that no provider SDK is loaded statically. So: no
// `openai.ts`, no `bedrock.ts`, and no `aws_creds.ts` at the top of this file - the two AWS questions
// (`loom providers`' chain check and a bedrock entry's profile) load them with `await import` inside the
// function that asks.

import { basename, dirname, join } from "@std/path";
import { type HomeArg, homeOf } from "../home.ts";
import { ADAPTER_KEY_VARS, forgetRegisteredKeyVars, registerKeyVars } from "./keyvars.ts";

/**
 * THE PROTOCOLS AN ENTRY'S `protocol` MAY BE: exactly the prefixes `factory.ts` dispatches on. A PROTOCOL
 * is what speaks the wire - `openai`, `anthropic`, `bedrock`, `scripted` - and a VENDOR is not one: a
 * service is an endpoint and a key variable, which an ENTRY names for itself (Xiaohu, 2026-10-05: "a
 * protocol is not a vendor, and the vendor belongs in the endpoint field").
 *
 * ONE LIST: this is what an entry's field may SAY and what a one-off `--provider PROTOCOL:MODEL` may
 * carry, because a protocol is defined by the adapter that dispatches it and nothing else. The two lists
 * this replaces differed exactly once - over `siliconflow`, a VENDOR spelled as a protocol - and that is
 * why there is one now.
 */
export const PROVIDER_PROTOCOLS = [
  "anthropic",
  "openai",
  "bedrock",
  "scripted",
] as const;
export type ProviderProtocol = typeof PROVIDER_PROTOCOLS[number];

/**
 * THE PROTOCOLS A MENU MAY OFFER, WHICH IS NOT THE SAME LIST AS THE ONE A FILE MAY HOLD (Xiaohu, 2026-10-05).
 *
 * `PROVIDER_PROTOCOLS` above is what an entry's `protocol` field may SAY. It is what `factory.ts` builds
 * and what `loomd`'s save validates, and it is WIDER than this list by exactly one member: a protocol that
 * is legal in a file is not the same thing as one a person should be handed.
 *
 * OFFERED, and each for its own reason:
 *   - `anthropic` - the Messages API at its own address (ANTHROPIC_URL), key in ANTHROPIC_API_KEY.
 *   - `openai` - ANY OpenAI-compatible server a person names. The protocol owns no endpoint on purpose:
 *     this IS "aim at your own server", so its entry must name one, and that field is what names the
 *     service. A service with a name of its own - SiliconFlow, DeepSeek, OpenAI itself - is THIS protocol
 *     plus its endpoint and its key variable, and the form offers those as a list (`PROTOCOL_SERVICES`
 *     below), never as a protocol of its own.
 *   - `bedrock` - the AWS chain: the region and the profile decide, and there is no key to store.
 *
 * EXCLUDED, AND ACCEPTED ANYWAY - it may not be dropped without breaking every test in this repo:
 *   - `scripted` - the deterministic protocol the tests and the gym run on (a JSON script on disk). It is
 *     a real protocol and a real provider, and it is not a model: nobody sits down to configure one.
 *
 * TWO RULES COME WITH THE SPLIT, and both belong to the page that draws the menu
 * (`client/panel.js` `provProtocolNames`): an entry already saved in an EXCLUDED protocol still
 * shows its own while it is being edited (a form that could not show what it is editing could not edit
 * it), and the WIZARD draws its menu from this list rather than from `PROVIDER_PROTOCOLS`, because the
 * two share one vocabulary.
 */
export const PROVIDER_OFFERED_PROTOCOLS = [
  "anthropic",
  "openai",
  "bedrock",
] as const satisfies readonly ProviderProtocol[];

/**
/**
 * ANTHROPIC'S ENDPOINT, spelled once and HERE for the same reason: `PROTOCOL_INFO` below STATES it for the
 * wizard menu, and an endpoint named separately from the adapter that runs the session is one that can
 * drift from it. `anthropic.ts` imports it BACK, and that is the only direction available: this file may
 * not load an adapter (`main.ts` loads it on every run, and `tests/main_test.ts` pins the module graph),
 * so the literal lives on the light side of the edge.
 */
export const ANTHROPIC_URL = "https://api.anthropic.com";

/**
 * THE DE-FACTO STANDARD TRIPLE, for a machine that has written nothing and still wants to run: the key
 * variable every OpenAI-compatible tool already reads, the base-url variable beside it, and the endpoint
 * every OpenAI client falls back to when that variable is unset.
 *
 * `OPENAI_API_KEY` IS THE SAME NAME `openai.ts` READS (`OPENAI_KEY_VAR`), which is the whole point of the
 * convention: the zero-config path and the adapter's own fallback are ONE name, so a machine that exports
 * the standard variable needs no config file and no second spelling. It joins the scrub list like every other key
 * (`keyvars.ts`), for the same reason: a credential the harness read must not reach a process the agent
 * chooses.
 */
export const OPENAI_ENV_KEY_VAR = "OPENAI_API_KEY";
const OPENAI_ENV_BASE_VAR = "OPENAI_BASE_URL";
export const OPENAI_DEFAULT_URL = "https://api.openai.com/v1";
/**
 * THE NAME THE ZERO-CONFIG PROVIDER REGISTERS ITSELF UNDER. A spec has to have a name, and this one says
 * where it came from: `env:gpt-4o-mini@https://api.openai.com/v1`. It is a name no FILE can carry over
 * silently - an entry of the same name is only reached while `default` points at it, and
 * `loom providers` prints every name the file holds.
 */
const ENV_ENTRY_NAME = "env";

/**
 * ONE LINE ABOUT A PROTOCOL, for a menu, PLUS THE TWO DEFAULTS THE PROTOCOL OWNS.
 *
 * THE PROTOCOL IS THE VOCABULARY OF THE FIELD. The two things a service contributes - its endpoint and the
 * variable its key lives in - are what an ENTRY names, and `PROTOCOL_SERVICES` below is the one table of
 * WELL KNOWN services that fills them in for a person (Xiaohu, 2026-10-05: "can baseUrl be an input box
 * with a dropdown, carrying some presets, siliconflow for instance"). It is a list of SUGGESTIONS keyed by
 * protocol, never a protocol of its own: choosing one writes the entry's own `baseUrl` and `keyEnv`.
 *
 * `baseUrl` HERE MEANS "THE ADAPTER ALREADY CALLS THIS", and NOTHING MAY COPY IT INTO AN ENTRY: a URL
 * written into a file is a value nobody chose, so an `anthropic` entry names none and `factory.ts` falls
 * back to this address. It is STATED instead - the wizard says it in one line, and a form shows it as a
 * placeholder - which is what `about` is for. `openai` has none on purpose: that protocol IS "aim at your
 * own server", so its entry MUST name an endpoint, and that endpoint is what names the service. (The
 * OpenAI endpoint is still offered as a SUGGESTION under that protocol - see `PROTOCOL_SERVICES` - because
 * a placeholder is not a value.)
 *
 * `keyEnv` COMES FROM `ADAPTER_KEY_VARS` in `keyvars.ts`, ONE list rather than two: a name read in one
 * place and scrubbed in another is a name that drifts out of the scrub list. Absent means no variable at
 * all - `bedrock` resolves a chain (region and profile), and `scripted` reads nothing.
 */
interface ProtocolInfo {
  /** Absent = the adapter of this protocol has no default endpoint (`openai`: its entry must name one). */
  baseUrl?: string;
  /** Absent = no variable (`bedrock` resolves a chain, `scripted` reads nothing). */
  keyEnv?: string;
  /** ONE line, no history: what it is, its endpoint, its key variable. */
  about: string;
}

export const PROTOCOL_INFO: Record<ProviderProtocol, ProtocolInfo> = {
  anthropic: {
    baseUrl: ANTHROPIC_URL,
    keyEnv: ADAPTER_KEY_VARS.anthropic,
    about: "Claude, at " + ANTHROPIC_URL + " (" + ADAPTER_KEY_VARS.anthropic + ")",
  },
  openai: {
    keyEnv: ADAPTER_KEY_VARS.openai,
    about: "an OpenAI-compatible server you name - an endpoint is required",
  },
  bedrock: {
    about: "AWS Bedrock - the region and profile decide; no key",
  },
  scripted: {
    about: "a script you write - the model field is its path",
  },
};

/**
 * THE WELL KNOWN SERVICES, ONE LIST PER PROTOCOL (Xiaohu, 2026-10-05).
 *
 * A SERVICE IS NOT A PROTOCOL, and this table cannot pretend otherwise: it is KEYED by protocol, and every
 * row is a label, an endpoint and the NAME of the variable its key lives in - nothing else, and nothing
 * that could be dispatched. A vendor spelled as a protocol is what the day was lost to, and a table of
 * label/endpoint/keyEnv cannot repeat it: no branch anywhere asks whether a name is `siliconflow`.
 *
 * IT IS DATA THE FORM FILLS ITSELF FROM: a `datalist` of suggestions under the baseUrl box, and choosing
 * one writes the entry's `baseUrl` and `keyEnv` - which is what makes the endpoint and the key variable
 * one answer rather than two (Xiaohu: "choosing one fills BOTH"). Typing is still what it was: any endpoint
 * a person names is accepted, because nothing here validates services.
 *
 * WHY THESE, for the openai protocol: the protocol's OWN service first, so the placeholder a form states is
 * the endpoint the adapter is about, then the four OpenAI-compatible hosts a person is most likely to aim
 * at - SiliconFlow and DeepSeek (the two this machine's own entry uses), Groq and OpenRouter. Anthropic has
 * exactly one, itself: the Messages API is not rehosted by any service here. `bedrock` and `scripted`
 * have none, and an empty list is the honest answer for a protocol with no endpoint of its own.
 */
export interface ServicePreset {
  /** The word on the suggestion. A VENDOR - which is what an endpoint names. */
  label: string;
  /** The endpoint that service speaks this protocol at. */
  baseUrl: string;
  /** The variable its key is read from - the SAME name the entry would carry in `keyEnv`. */
  keyEnv: string;
}

export const PROTOCOL_SERVICES: Record<ProviderProtocol, readonly ServicePreset[]> = {
  openai: [
    { label: "OpenAI", baseUrl: OPENAI_DEFAULT_URL, keyEnv: OPENAI_ENV_KEY_VAR },
    {
      label: "SiliconFlow",
      baseUrl: "https://api.siliconflow.com/v1",
      keyEnv: "SILICONFLOW_API_KEY",
    },
    { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", keyEnv: "DEEPSEEK_API_KEY" },
    { label: "Groq", baseUrl: "https://api.groq.com/openai/v1", keyEnv: "GROQ_API_KEY" },
    { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", keyEnv: "OPENROUTER_API_KEY" },
  ],
  anthropic: [
    { label: "Anthropic", baseUrl: ANTHROPIC_URL, keyEnv: ADAPTER_KEY_VARS.anthropic },
  ],
  bedrock: [],
  scripted: [],
};

/**
 * ONE NAMED PROVIDER. `protocol` is required and is the ADAPTER (what speaks the wire protocol);
 * everything else is optional and is what this entry adds to it.
 *
 * `baseUrl` IS THE SERVICE: the endpoint an `openai` or `anthropic` entry calls - the field a VENDOR
 * belongs in (Xiaohu, 2026-10-05: a protocol is not a vendor) - and the ENDPOINT OVERRIDE for `bedrock`,
 * the VPC endpoint or local server `AwsTarget.endpoint` exists for. Both are the same field because both
 * answer "where", and a field that is silently ignored by one protocol is the failure this repo keeps
 * refusing.
 *
 * `keyEnv` IS THE ONLY KEY SOURCE THIS FILE HOLDS, and it is a variable NAME rather than the key itself
 * (Xiaohu, 2026-10-05): the value lives in the environment of the process that runs a session - the name the
 * entry chose, or the protocol's own when it names none - so this file can be read by a page and an agent
 * alike and still hold no secret. `resolveKey` is its one reader.
 */
/**
 * THE TWO NUMBERS an entry may carry - the window compaction works against, and one turn's cap - NAMED
 * ONCE, because TWO DOORS write this field pair: this file's reader, and loomd's provider sheet
 * (`loomd/provider_api.ts`), which validates a POST body before it is written here. A third number added
 * at one door and not the other is a number the other door silently drops.
 */
export const TOKEN_FIELDS = ["maxContext", "maxTokens"] as const;

export interface ProviderEntry {
  protocol: ProviderProtocol;
  /**
   * THE MODEL LAST SAVED WITH THIS ENTRY - a memory, not a decision.
   *
   * WHAT A SESSION RUNS ON IS THE SPEC (`default`), and this changes nothing about that: `factory.ts` is
   * handed a spec and never looks here. It exists because a model was stored ONLY per spec, and a file has
   * one `default` - so of every provider somebody configured, exactly ONE could remember its model and the
   * picker showed the rest as "no model saved". Choosing one of those filled the form with an empty model
   * box and the save refused it, which is Xiaohu's report of 2026-10-04 verbatim: the providers were
   * configured and could not be chosen. This field is what was typed for that entry, not a guess.
   */
  model?: string;
  /**
   * THE MODEL WINDOW, in tokens - the number compaction works against (it summarises at 70% of it).
   *
   * A WINDOW IS A PROPERTY OF THE MODEL, which is why it sits here rather than on the command line:
   * 200k is Claude's and 32k is a local vLLM's, and a machine that runs three models has three
   * answers. `--max-context` OVERRIDES it for one run (Xiaohu, 2026-10-05), and when neither is given
   * the default is `DEFAULT_MAX_CONTEXT`.
   */
  maxContext?: number;
  /**
   * ONE ASSISTANT TURN'S CAP, in tokens - the pair of `maxContext` above, and per-model for the same
   * reason. `--max-tokens` overrides it, and with neither the adapter's own default stands
   * (`BEDROCK_DEFAULT_MAX_TOKENS`). Omitted entirely is not the same as 0: the adapters treat a
   * missing cap as 'send none'.
   */
  maxTokens?: number;
  baseUrl?: string;
  keyEnv?: string;
  /** bedrock: the region to sign for, instead of the process's own. */
  region?: string;
  /** bedrock: the profile in `~/.aws/config` to resolve credentials through. */
  profile?: string;
}

/**
 * WHERE THIS MACHINE'S RELAY IS, when this machine is registered as a device of an account.
 *
 * IT IS A CONFIG VALUE AND NOT A FLAG, and the reason is where the fact comes from: the trigger is that
 * an account knows this machine, which is a standing fact about the machine rather than something the
 * person starting loomd decides. There is no --relay anywhere and there must not be - a second spelling
 * of it would be a second source of truth about who this machine answers to.
 *
 * `deviceKey` is the machine's own key: the value a paired phone pins, and the half that makes the inner
 * session loomd's rather than the account's. Public by construction, so it is not a secret; when proof of
 * possession lands it becomes the public half of a keypair.
 */
export interface RelayConfig {
  /** Where this machine dials OUT: the relay's WebSocket endpoint. */
  readonly url: string;
  /** base64url of this machine's device key; 32 bytes. */
  readonly deviceKey: string;
  /**
   * The machine's entitlement, as whoever issued it wrote it: a signed statement the relay checks without
   * asking anybody. ABSENT IS A NORMAL STATE - a machine with no subscription relays nothing - and the only
   * thing decided here is that a field of the wrong TYPE is a mistake in the file. Whether the string is a
   * lease at all, whether it has expired and whether it names THIS device belongs where it is used
   * (`usableLease`): a stale one then reads as "no lease" with a line in the log, rather than as a config
   * that will not parse.
   */
  readonly lease?: string;
}

export interface LoomConfig {
  /**
   * THE ENTRY THIS MACHINE RUNS, used when `--provider` is absent. Read as a SPEC's NAME part either
   * way: `"work"` (the entry alone, model from the entry) and `"work:MODEL@URL"` (the shape loomd's
   * page writes, and the shape every file written before 2026-10-05 holds) both mean the entry `work`.
   * The model comes from `--model`, else the entry, else the spec's own model half.
   *
   * THE FLAG IS STRICTER THAN THE FILE: `--provider` takes the NAME and nothing else. The file keeps
   * the wider spelling because loomd writes it and reads it back (its page shows the model it names),
   * and one file both doors read is worth more than one spelling.
   */
  default?: string;
  providers: Record<string, ProviderEntry>;
  /**
   * READ BY NOTHING (2026-10-18). The relay this machine dials is the WORKDIR's (`relayPathOf`
   * `<scope>/.loom/relay.json`), and this field survives only because the file it belongs to still parses
   * one: nothing falls back to it, migrates from it or warns about it, which is the hard cut Xiaohu decided
   * (relay has no released users). A `relay` section here is simply not read.
   */
  relay?: RelayConfig;
}

const CONFIG_DIR = ".loom";
const CONFIG_NAME = "config.json";

const TOP_FIELDS = ["default", "providers", "relay"];
/**
 * THE OLD SPELLINGS THIS READER STILL ACCEPTS, and the field each one means (2026-10-05).
 *
 * `url` is here because a REAL file on this machine said it: `factory.ts` reads `entry.baseUrl`, so an
 * entry spelled `url` had NO endpoint at all - and with protocol `openai` (which requires one) that
 * provider
 * had never worked, silently, since the day it was written. A reader is the wrong place to hold a grudge:
 * it takes the old spelling, and `migrateConfigFile` rewrites the file with the house one, once, saying so.
 *
 * `kind` is here for the RENAME (Xiaohu, 2026-10-05): the field is `protocol` now, and a file that spells
 * it `kind` is READ once so `migrateConfigFile` can rewrite it, saying so in one line. THERE IS NO ALIAS:
 * `writeConfig` writes `protocol` and nothing else, no code anywhere else knows the old word, and a file
 * that still says `kind` after a run is a file that could not be written.
 *
 * IT IS AN ALIAS AT READ TIME, NOT A SECOND FIELD: `ENTRY_FIELDS` is still the whole surface `writeConfig`
 * writes, and an entry holding BOTH spellings is refused rather than guessed at.
 */
const LEGACY_ENTRY_FIELDS: Record<string, string> = { url: "baseUrl", kind: "protocol" };
const ENTRY_FIELDS = [
  "protocol",
  "model",
  "maxContext",
  "maxTokens",
  "baseUrl",
  "keyEnv",
  "region",
  "profile",
];

/**
 * Everything this file refuses, refused with the FILE and the FIELD in the message. A `ConfigError` is bad
 * USAGE (exit 2): the command cannot run, and the thing to fix is the configuration rather than the run.
 */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/** A machine that has configured nothing - and the answer to a file that is not there. */
export function emptyConfig(): LoomConfig {
  return { providers: {} };
}

/**
 * WHERE THE FILE IS: `<home>/.loom/config.json`, or `undefined` when there is no home.
 *
 * `undefined` rather than an invented path, for the reason `../home.ts` gives for `homeDir`: a guessed home
 * decides which directory gets written to and read from, and "there is no config" is a thing the caller can
 * say out loud. Resolved with `homeOf`, so a caller (a test, loomd) hands in the home it means rather than
 * moving the process-wide `HOME` - `deno test --parallel` runs every file in ONE process.
 */
export function configPath(home?: HomeArg): string | undefined {
  const dir = homeOf(home);
  return dir === undefined ? undefined : join(dir, CONFIG_DIR, CONFIG_NAME);
}

/** A relay endpoint, and unambiguously a WebSocket one: this machine dials it and does not guess a scheme. */
function isRelayUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed.startsWith("wss://") && !trimmed.startsWith("ws://")) return false;
  return !/[\s]/.test(trimmed.slice(trimmed.indexOf("://") + 3));
}

/** base64url of exactly 32 bytes, the width of the machine key the relay protocol pins. */
const RELAY_KEY = /^[A-Za-z0-9_-]{43}$/;

/**
 * THE RELAY SECTION, CHECKED. A half-written one is refused rather than half-honoured: a machine that names
 * a relay but no key would dial, hand over a hello no phone could pin, and look connected while useless.
 *
 * **EXPORTED BECAUSE THERE IS NOW A WRITER THAT COMPOSES ONE** (2026-10-19). `loomd/account.ts`
 * `relaySectionFor` builds a section out of a key it just minted and a `RELAY_ORIGIN` somebody typed, and
 * it runs that through HERE before writing it. That is the whole reason this is not private: a writer that
 * could write what this reader refuses would leave a file on disk that throws on the next read, and one
 * place where the shape is decided is worth more than a tighter export list.
 */
export function parseRelay(raw: unknown, path: string): RelayConfig {
  const at = "relay";
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw bad(path, at, "must be an object holding url and deviceKey, not " + describe(raw));
  }
  const o = raw as Record<string, unknown>;
  for (const field of Object.keys(o)) {
    if (field !== "url" && field !== "deviceKey" && field !== "lease") {
      throw bad(path, at + "." + field, "unknown field - relay takes url, deviceKey and lease");
    }
  }
  if (typeof o.url !== "string" || !isRelayUrl(o.url)) {
    throw bad(
      path,
      at + ".url",
      "must be the relay's ws:// or wss:// endpoint, not " + describe(o.url),
    );
  }
  if (typeof o.deviceKey !== "string" || !RELAY_KEY.test(o.deviceKey)) {
    throw bad(
      path,
      at + ".deviceKey",
      "must be this machine's 32-byte device key in base64url (43 characters), not " +
        describe(o.deviceKey),
    );
  }
  let lease: string | undefined;
  if (o.lease !== undefined) {
    if (typeof o.lease !== "string") {
      throw bad(
        path,
        at + ".lease",
        "must be the issuer's statement as a string, not " + describe(o.lease),
      );
    }
    lease = o.lease.trim();
  }
  return lease === undefined
    ? { url: o.url.trim(), deviceKey: o.deviceKey }
    : { url: o.url.trim(), deviceKey: o.deviceKey, lease };
}

/**
 * THE RELAY SECTION OF A WORKDIR: `<scope>/.loom/relay.json` (card t20261018-201256-0912).
 *
 * ONE WORKDIR, ONE DEVICE. loomd's session side is already per workdir (`serve.ts` builds the index from the
 * scope); the identity used not to be, and `deviceIdOfKey` derives the device id from the KEY, so two loomds
 * under one HOME were ONE device - and a relay holds one slot per device, so the second dial replaced the
 * first: `socket closed: code=1000 reason='replaced by a newer connection'`, measured 2026-10-18.
 *
 * ABSENT IS A NORMAL STATE AND AN UNCONDITIONAL RULE: a workdir with no section dials nothing. Nothing
 * here reads the machine file - not to fall back, not to migrate, not to warn - so `relayConfigOf` has one
 * source and no exceptions. A `relay` section left in `~/.loom/config.json` is simply not read by anything
 * (Xiaohu, 2026-10-18: relay has no released users, a hard cut is cleaner, and a once-only migration is code
 * nothing ever tests), which is also what makes a rollback a copy.
 *
 * **AND NOTHING HERE CREATES ONE EITHER** (2026-10-19). A workdir that has never bound must be able to GET
 * an identity, and that is `loomd/account.ts` `relaySectionFor` - reached from exactly two places, the
 * panel's Bind POST and `loom account login`, each of them a person pressing something. The DIAL path is
 * unchanged and unconditional: `relayConfigOf` still answers null for a workdir with no file, so an absent
 * section still dials nothing, and a boot still mints nothing. A loomd that minted at boot would give
 * every directory on the machine a device, and a relay holds ONE SLOT PER DEVICE.
 *
 * THE LEASE IS NOT HERE. It carries the device id it was issued to (`usableLease` checks that), so it belongs
 * to the same workdir and lives beside this file as `<scope>/.loom/lease.json` (`loomd/account.ts`). A section
 * written here holds url and deviceKey and nothing else.
 */
export function relayPathOf(scope: string): string {
  return join(scope.replace(/[/]+$/, ""), CONFIG_DIR, "relay.json");
}

/** The section at `path`, or null when there is no file. A MALFORMED file throws, as every config read does. */
export function readRelaySection(path: string): RelayConfig | null {
  let text: string;
  try {
    text = Deno.readTextFileSync(path);
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return null;
    throw new ConfigError(
      path + ": cannot be read: " + (e instanceof Error ? e.message : String(e)),
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ConfigError(path + ": is not JSON: " + (e instanceof Error ? e.message : String(e)));
  }
  return parseRelay(raw, path);
}

/** Write the section, 0600: it carries the device key. The lease is a file of its own (see above). */
export function writeRelaySection(path: string, section: RelayConfig): void {
  const cut = path.lastIndexOf("/");
  if (cut > 0) Deno.mkdirSync(path.slice(0, cut), { recursive: true });
  Deno.writeTextFileSync(
    path,
    JSON.stringify({ url: section.url, deviceKey: section.deviceKey }, null, 2) + "\n",
    { mode: 0o600 },
  );
}

/**
 * THE UPLOAD CONSENT OF A WORKDIR: `<scope>/.loom/consent.json` (card `t20261018-222415-fb7e`).
 *
 * PER WORKDIR AND NOT PER ACCOUNT, on purpose. The card's requirement is that a person can consent WITHOUT
 * an account, and a device id needs none: what is missing at that point is consent, not identity. A workdir
 * is also this machine's unit all the way through - one workdir, one device; one workdir, one credential
 * (`relayPathOf` above) - so consent sits where the thing it governs sits.
 *
 * THE RECORD HOLDS TWO FACTS, NOT ONE. `upload` says whether uploads are ON, and `at` says when the consent
 * that turned them on was given - so a later reader can answer "was this ever on, and since when" and not
 * only "is it on now". REVOKING IS TURNING IT OFF, NOT DELETING THE FILE: `{upload: false, at: <the same
 * time>}` is the fact a person is entitled to read afterwards, and deleting the record would destroy exactly
 * the half that answers the question. Nothing here deletes stored bytes either: that is a separate act with
 * its own verb (`Sink.delete` in `../trace_upload.ts`), and a revoke must not be a silent delete.
 *
 * ABSENT IS OFF, and that is a POSTURE rather than a default (`../segments.ts`, `mayUpload`): a workdir with
 * no record sends nothing, and there is no spelling of "unknown" that lets something through. A record that
 * is present and MALFORMED throws, as every config read here does - and the one caller that reads one
 * catches it and sends nothing, so that failure is closed too.
 */
export interface ConsentConfig {
  /** Uploads are ON. Always present in a record read from disk; `../segments.ts`'s `Consent` is the same
   * fact where it reaches the DECISION, and there absent means off. */
  upload: boolean;
  /** When the consent that set `upload` was recorded, ISO-8601. NEVER re-stamped by a revoke: staying
   * readable after uploads are off is the whole reason the record outlives them. */
  at: string;
}

/** `<scope>/.loom/consent.json` - beside the relay section, one file per workdir. */
export function consentPathOf(scope: string): string {
  return join(scope.replace(/[/]+$/, ""), CONFIG_DIR, "consent.json");
}

/**
 * THE CONSENT SECTION, CHECKED. Two fields, both required, and no others: a record this file cannot read
 * exactly is a record nobody should act on.
 *
 * The `at` check is the card's own requirement rather than tidiness - "consent is recorded WITH A TIME" - so
 * a record without one is refused by name instead of being read as a consent from some unstated moment.
 */
function parseConsent(raw: unknown, path: string): ConsentConfig {
  const at = "consent";
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw bad(path, at, "must be an object holding upload and at, not " + describe(raw));
  }
  const o = raw as Record<string, unknown>;
  for (const field of Object.keys(o)) {
    if (field !== "upload" && field !== "at") {
      throw bad(path, at + "." + field, "unknown field - consent takes upload and at");
    }
  }
  if (typeof o.upload !== "boolean") {
    throw bad(path, at + ".upload", "must be true or false, not " + describe(o.upload));
  }
  if (typeof o.at !== "string" || !o.at.trim()) {
    throw bad(
      path,
      at + ".at",
      "must be the time the consent was recorded, not " + describe(o.at) +
        " - a consent with no time is not one this file will honour",
    );
  }
  return { upload: o.upload, at: o.at.trim() };
}

/** The record at `path`, or null when there is none. A MALFORMED one throws, as every config read does. */
export function readConsentSection(path: string): ConsentConfig | null {
  let text: string;
  try {
    text = Deno.readTextFileSync(path);
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return null;
    throw new ConfigError(
      path + ": cannot be read: " + (e instanceof Error ? e.message : String(e)),
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ConfigError(path + ": is not JSON: " + (e instanceof Error ? e.message : String(e)));
  }
  return parseConsent(raw, path);
}

/** Write the record, 0600 - the mkdir and the mode are the relay writer's, so a workdir's `.loom/` is made
 * and permissioned the same way whichever of the two writes first. */
export function writeConsentSection(path: string, section: ConsentConfig): void {
  const cut = path.lastIndexOf("/");
  if (cut > 0) Deno.mkdirSync(path.slice(0, cut), { recursive: true });
  Deno.writeTextFileSync(
    path,
    JSON.stringify({ upload: section.upload, at: section.at }, null, 2) + "\n",
    { mode: 0o600 },
  );
}

/**
 * TURN UPLOADS ON OR OFF for a workdir, and return the record that now stands (null: there was nothing to
 * revoke, which is a different answer from a revoke that happened).
 *
 * TURNING IT ON STAMPS `at`, which is what "recorded WITH A TIME" means here. TURNING IT OFF KEEPS IT: the
 * record becomes `{upload: false, at: <the time it was turned on>}`, so "was this ever on, and since when"
 * survives the revoke - the reason a revoke is not a delete. Revoking a workdir that never consented writes
 * nothing and returns null rather than inventing a time it was never on.
 */
export function setConsent(
  path: string,
  on: boolean,
  now: Date = new Date(),
): ConsentConfig | null {
  if (on) {
    const record: ConsentConfig = { upload: true, at: now.toISOString() };
    writeConsentSection(path, record);
    return record;
  }
  const had = readConsentSection(path);
  if (!had) return null;
  const record: ConsentConfig = { upload: false, at: had.at };
  writeConsentSection(path, record);
  return record;
}

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "a list";
  if (typeof value === "string") return JSON.stringify(value);
  return typeof value;
}

function bad(path: string, field: string, why: string): ConfigError {
  return new ConfigError(path + ": " + field + ": " + why);
}

/**
 * TEXT -> A CHECKED CONFIG. Exported so the validation is testable without a file, and used by every door
 * that reads one.
 *
 * The `JSON.parse` failure is WRAPPED rather than passed through: "Expected property name or '}' in JSON at
 * position 12" names a position in a file nobody mentioned, and the person reading it is looking at a page or
 * an editor, not at this text. The path goes in front, and the remedy goes beside it.
 */
export function parseConfig(text: string, path: string): LoomConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ConfigError(
      path + " is not valid JSON: " + (e instanceof Error ? e.message : String(e)) +
        "\n  (fix the file, or delete it: a missing file means no configured providers, not an error)",
    );
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigError(path + ": must hold a JSON object, not " + describe(raw));
  }
  const o = raw as Record<string, unknown>;
  for (const field of Object.keys(o)) {
    if (!TOP_FIELDS.includes(field)) {
      throw bad(path, field, "unknown field - the file takes only " + TOP_FIELDS.join(", "));
    }
  }
  const config = emptyConfig();
  if (o.default !== undefined) {
    if (typeof o.default !== "string" || !o.default.trim()) {
      throw bad(
        path,
        "default",
        'must be a non-empty entry NAME (or NAME:MODEL) like "work" or "work:llama3", not ' +
          describe(o.default),
      );
    }
    config.default = o.default.trim();
  }
  if (o.relay !== undefined) config.relay = parseRelay(o.relay, path);
  if (o.providers !== undefined) {
    if (o.providers === null || typeof o.providers !== "object" || Array.isArray(o.providers)) {
      throw bad(
        path,
        "providers",
        "must be an object of NAME -> entry, not " + describe(o.providers),
      );
    }
    for (const [name, entry] of Object.entries(o.providers as Record<string, unknown>)) {
      config.providers[name] = parseEntry(name, entry, path);
    }
  }
  return config;
}

/** One entry, checked. `raw` is `unknown` because it just came out of JSON. */
export function parseEntry(name: string, raw: unknown, path: string): ProviderEntry {
  const at = "providers." + name;
  if (!name.trim()) throw new ConfigError(path + ": providers: an entry has an empty name");
  if (name.includes(":") || name.includes("@")) {
    throw new ConfigError(
      path + ": providers." + name +
        ": a name cannot contain ':' or '@', and the reason is not merely syntax - a ':' on the command " +
        "line means the ONE-OFF PROTOCOL form (--provider openai:MODEL@URL), so a name holding one " +
        "could " +
        "never be typed as an entry",
    );
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw bad(path, at, "must be an object, not " + describe(raw));
  }
  const source = raw as Record<string, unknown>;
  const o: Record<string, unknown> = { ...source };
  // **A FILE THAT STILL HOLDS A KEY VALUE IS REFUSED, NOT IGNORED** (Xiaohu, 2026-10-05). A key VALUE is not
  // stored in this file any more: an entry NAMES the variable in `keyEnv` instead. Ignoring the field would
  // leave a file that visibly holds a key and a machine that says "no key set" - the silent break this repo
  // refuses everywhere else - so it is refused by name, with the two things to do about it. FIRST, before the
  // unknown-field check below: `key` is not in ENTRY_FIELDS any more, and this message is the one a person
  // needs rather than the general one.
  if (o.key !== undefined) {
    throw bad(
      path,
      at + ".key",
      "a key VALUE is not stored in this file any more: name the variable in keyEnv and put the key in " +
        "loomd's environment (systemd Environment=, launchctl, or the shell that starts loomd), then delete " +
        "this field",
    );
  }
  for (const field of Object.keys(o)) {
    if (!ENTRY_FIELDS.includes(field) && !(field in LEGACY_ENTRY_FIELDS)) {
      throw bad(
        path,
        at + "." + field,
        "unknown field - an entry takes only " + ENTRY_FIELDS.join(", "),
      );
    }
  }
  for (const [old, house] of Object.entries(LEGACY_ENTRY_FIELDS)) {
    if (o[old] === undefined) continue;
    if (o[house] !== undefined) {
      throw bad(
        path,
        at,
        "has both " + JSON.stringify(old) + " (the old spelling) and " + JSON.stringify(house) +
          " - keep one, and " + house + " is the one this file uses",
      );
    }
    o[house] = o[old];
    delete o[old];
  }
  if (o.protocol === undefined) {
    throw bad(
      path,
      at + ".protocol",
      "missing - every entry needs one of " + PROVIDER_PROTOCOLS.join(", "),
    );
  }
  if (
    typeof o.protocol !== "string" ||
    !(PROVIDER_PROTOCOLS as readonly string[]).includes(o.protocol)
  ) {
    throw bad(
      path,
      at + ".protocol",
      describe(o.protocol) + " is not a provider protocol - one of " +
        PROVIDER_PROTOCOLS.join(", "),
    );
  }
  const text = (field: string): string | undefined => {
    const v = o[field];
    if (v === undefined) return undefined;
    if (typeof v !== "string") {
      throw bad(path, at + "." + field, "must be a string, not " + describe(v));
    }
    return v.trim() || undefined;
  };
  const entry: ProviderEntry = { protocol: o.protocol as ProviderProtocol };
  for (const field of ["model", "baseUrl", "keyEnv", "region", "profile"] as const) {
    const v = text(field);
    if (v !== undefined) entry[field] = v;
  }
  // THE TWO NUMBERS, checked as numbers HERE rather than at the consumer: `agent.ts` used to receive a
  // NaN `--max-context` and silently compact never (every threshold comparison against NaN is false),
  // and a per-model `maxContext` entering that path by the same door would fail the same silent way.
  // A negative is refused with it: neither number has a meaning below zero.
  for (const field of TOKEN_FIELDS) {
    const v = o[field];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
      throw bad(
        path,
        at + "." + field,
        "must be a positive number of tokens, not " + describe(v) +
          (field === "maxContext"
            ? " - it is the model's context window"
            : " - it is one turn's cap"),
      );
    }
    entry[field] = v;
  }
  if (entry.keyEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry.keyEnv)) {
    throw bad(
      path,
      at + ".keyEnv",
      JSON.stringify(entry.keyEnv) +
        ' is not a variable NAME - it is the name of one, e.g. "SILICONFLOW_API_KEY"',
    );
  }
  if (entry.baseUrl && !/^https?:\/\//.test(entry.baseUrl)) {
    throw bad(
      path,
      at + ".baseUrl",
      "must start with http:// or https://, got " + JSON.stringify(entry.baseUrl),
    );
  }
  return entry;
}

/**
 * THE FILE -> A CONFIG. A file that is not there is `{ providers: {} }`; a file that cannot be READ (a
 * directory in its place, a permission) is an error, because "not there" and "there and unreadable" are
 * different facts and only one of them is fine.
 *
 * No side effects: `loadConfig` below is the door that REGISTERS what this read.
 */
export function readConfig(opts: { home?: HomeArg } = {}): LoomConfig {
  const path = configPath(opts.home);
  if (path === undefined) return emptyConfig();
  let text: string;
  try {
    text = Deno.readTextFileSync(path);
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return emptyConfig();
    throw new ConfigError(
      path + ": cannot be read: " + (e instanceof Error ? e.message : String(e)),
    );
  }
  return parseConfig(text, path);
}

/**
 * READ, THEN REGISTER - the one call a process makes at start-up (`loom/main.ts`, `loomd/serve.ts`).
 *
 * The registration is the half that cannot be skipped: a `keyEnv` name in this file is a variable the agent
 * must not inherit, and no static list knows it. `readConfig` stays pure and this door has the side effect,
 * so a caller that only wants to look at the file does not silently widen the scrub list of its process.
 */
export function loadConfig(opts: { home?: HomeArg } = {}): LoomConfig {
  const config = readConfig(opts);
  registerProviders(config);
  return config;
}

// THE REGISTRY `factory.ts` CONSULTS: the entries of the config THIS PROCESS loaded, by name.
//
// In memory rather than re-read per provider, for two reasons that are not performance. A spec reaches
// `makeProvider` from places that never saw a config (a sub-agent's own `provider`, a resumed session), so
// the answer has to be process-wide or it is an answer that changes with the caller. And a test that wants
// no configured providers gets none by not registering any, rather than by depending on what happens to be
// in the person's home directory.
const registry = new Map<string, ProviderEntry>();

/**
 * Make `config` this process's registry, and register its key NAMES. Called by `loadConfig`; exported so an
 * embedder (and a test) can install a config it built itself.
 */
export function registerProviders(config: LoomConfig): void {
  registry.clear();
  const names: string[] = [];
  for (const [name, entry] of Object.entries(config.providers)) {
    registry.set(name, entry);
    if (entry.keyEnv) names.push(entry.keyEnv);
  }
  registerKeyVars(names);
}

/** The entry a spec's prefix names, or `undefined` - which is the whole of the registry's interface. */
export function configuredProvider(name: string): ProviderEntry | undefined {
  return registry.get(name);
}

/**
 * Forget the registry AND the key names it registered. For a TEST, and it takes both for the reason
 * `forgetRegisteredKeyVars` exists: a half-reset process is a scratch list that quietly disagrees with the
 * registry it came from.
 */
export function clearProviderRegistry(): void {
  registry.clear();
  forgetRegisteredKeyVars();
}
// ---------------------------------------------------------------------------------------------------
// WHICH KEY, AND WHICH SOURCE WON
// ---------------------------------------------------------------------------------------------------

/** Where a resolved key came from. `adapter` means the adapter's OWN variable, not one the entry named. */
export type KeySource = "env" | "adapter" | "none";

interface ResolvedKey {
  /** The secret, when there is one. NEVER printed - `loom providers` reports `SET` and the NAME. */
  value?: string;
  /** The variable consulted or expected, for a message. `undefined` when the protocol reads none. */
  varName?: string;
  source: KeySource;
}

/**
 * AN ENTRY'S KEY, in the one order that is a rule rather than a fallback - THREE STEPS, and every one of them
 * reads the ENVIRONMENT (Xiaohu, 2026-10-05: this file holds a variable NAME and no value):
 *
 *   1. `keyEnv`'s variable IN THE ENVIRONMENT - the name the entry chose, which is how CI, containers and
 *      systemd inject a key with nothing written down, and how a machine's config is shared without secrets.
 *   2. the ADAPTER'S own variable (`OPENAI_API_KEY` and friends, from `keyvars.ts`).
 *   3. nothing - and then the ADAPTER's existing not-set error is what the person sees, unwrapped: it already
 *      names the variable and says how to export it, and a second message here would only paraphrase it.
 *
 * `env` is a parameter (defaulted to the process's) because a caller has to be able to ask the question about
 * an environment that is not this process's: a test, and the page, which reports which source won without
 * touching this process's variables.
 */
export function resolveKey(
  entry: { keyEnv?: string },
  protocol: ProviderProtocol,
  env: (name: string) => string | undefined = (name) => Deno.env.get(name),
): ResolvedKey {
  const adapter = ADAPTER_KEY_VARS[protocol];
  if (entry.keyEnv) {
    const value = env(entry.keyEnv);
    if (value) return { value, varName: entry.keyEnv, source: "env" };
  }
  if (adapter) {
    const value = env(adapter);
    if (value) return { value, varName: adapter, source: "adapter" };
  }
  return { varName: entry.keyEnv ?? adapter, source: "none" };
}

/** The same answer as a phrase, for a page or a report line: `the environment`, `not set`. */
export function keySourceLabel(r: ResolvedKey): string {
  switch (r.source) {
    case "env":
      return "the environment";
    case "adapter":
      return "the environment (the adapter's own variable)";
    default:
      return "not set";
  }
}

// ---------------------------------------------------------------------------------------------------
// WHICH PROVIDER RUNS: --provider names an ENTRY, --model overrides its model, else the file's
// default, else the de-facto environment triple, else a message that teaches all of it
// ---------------------------------------------------------------------------------------------------

/** The `name` half of a `name:model` spec - the entry name, or a built-in protocol. */
export function specName(spec: string): string {
  const at = spec.indexOf(":");
  return at === -1 ? spec : spec.slice(0, at);
}

/**
 * A SPEC'S MODEL AND ENDPOINT. A bare name has neither, and that is an answer rather than a missing one:
 * it is what a file written against the entry's own `model` looks like.
 */
function specHalves(spec: string): { model: string; baseUrl: string } {
  const rest = spec.includes(":") ? spec.slice(spec.indexOf(":") + 1) : "";
  const at = rest.indexOf("@");
  return {
    model: (at === -1 ? rest : rest.slice(0, at)).trim(),
    baseUrl: at === -1 ? "" : rest.slice(at + 1).trim(),
  };
}

/** WHERE THE ANSWER CAME FROM. `flag` and `config` name an entry; `env` is the zero-config triple. */
type SpecSource = "flag" | "config" | "env";

export interface SpecChoice {
  /** What `factory.ts` receives: `NAME:MODEL[@URL]` - the string loomd's page also writes as `default`. */
  spec: string;
  source: SpecSource;
  /** The entry's name, or a built-in protocol (a file's `default` may name one). */
  name: string;
  /** The entry this resolved through. Carries the key, the window and the turn cap. */
  entry?: ProviderEntry;
  model: string;
  baseUrl?: string;
}

type SpecResult = { ok: true; choice: SpecChoice } | { ok: false; message: string };

interface ResolveOpts {
  /** `--provider`: the NAME of an entry in the config file, and nothing else. */
  flag?: string;
  /** `--model`: the model id, overriding the entry's. */
  model?: string;
  config: LoomConfig;
  path?: string;
  /** The environment the zero-config triple is read from. Defaulted to this process's. */
  env?: (name: string) => string | undefined;
  /**
   * **THE WORDS FOR "NOTHING CHOSE A PROVIDER", WHEN THE CALLER'S DOOR HAS NO FLAG TO TEACH**
   * (Xiaohu, 2026-10-05).
   *
   * `noProviderMessage` and `noModelMessage` below both fix the trouble by naming a flag -
   * `--provider is required`, `pass --model MODEL_ID` - which is TRUE FOR `loom` and FALSE FOR `loomd`:
   * loomd's command line has no such flags any more and refuses them BY NAME (`loomd/serve.ts`). A person
   * who has just started the daemon reads this message first, so it is the worst possible place to send
   * them to a flag that answers "gone". The loomd door passes its own words
   * (`loomd/serve.ts` `noModelAtLoomd`); a caller that passes nothing - `loom`, `loom providers`, the
   * panel's own state - gets the message the CLI owes.
   *
   * `name` is present only for the second case: the entry this machine runs exists and carries no model.
   */
  noModel?: (why: { path?: string; name?: string }) => string;
}

/**
 * THE PRECEDENCE, in one place so both doors cannot disagree about it:
 *
 *   1. `--provider NAME` - an ENTRY in the file. A name that is not there is refused, and so is the old
 *      `NAME:MODEL[@URL]` spelling: it is GONE rather than deprecated, because nothing has been released
 *      and a second spelling is a second thing to keep true.
 *   2. the file's `default` - read by its NAME part, so both `"work"` and `"work:MODEL@URL"` mean the
 *      entry `work`. The wider spelling is read HERE and nowhere else: loomd's page writes it and reads it
 *      back, and one file both doors read is worth more than one spelling.
 *   3. `OPENAI_API_KEY` (+ `OPENAI_BASE_URL`, + `--model`) - the de-facto triple, for a machine with no
 *      file at all, reported as what it is: the key came from the environment and no entry exists yet.
 *   4. nothing - and then the message teaches the flag, `loom providers add`, and the environment.
 *
 * `--model` overrides the model that produced, and that is the whole of what the command line can
 * override: the ENDPOINT belongs to the entry, and a one-off spec carries its own with `@URL`.
 */
export function resolveProvider(opts: ResolveOpts): SpecResult {
  const flag = opts.flag?.trim();
  if (flag) return fromFlag(flag, opts);
  const def = opts.config.default;
  if (def) return fromDefault(def, opts);
  return fromEnvironment(opts);
}

/**
 * AN ENTRY, WITH THIS RUN'S OVERRIDES. The model is `--model`, then the spec's own (`work:llama3`
 * in a FILE's `default` overrides the entry's remembered model), then the entry's. The endpoint is
 * the spec's `@URL`, then the entry's.
 *
 * ONE FUNCTION for the flag and the file, because they must resolve an entry the same way: what differs
 * between the two doors is which spellings reach this, not what happens once they do.
 */
function withEntry(
  name: string,
  entry: ProviderEntry,
  source: SpecSource,
  halves: { model: string; baseUrl: string },
  opts: ResolveOpts,
): SpecResult {
  const model = opts.model?.trim() || halves.model || entry.model || "";
  if (!model) {
    return {
      ok: false,
      message: opts.noModel?.({ path: opts.path, name }) ?? noModelMessage(name, true, opts.path),
    };
  }
  const baseUrl = halves.baseUrl || entry.baseUrl;
  return { ok: true, choice: chosen(name, entry, source, model, baseUrl) };
}

/**
 * THE DOOR `loomd` USES (`serve.ts`, `provider_api.ts`): the `--provider` value, else the file's
 * `default`. A wrapper rather than a second implementation, so the two doors cannot come to disagree
 * about which one wins.
 *
 * NO ENVIRONMENT PATH HERE, deliberately: the de-facto triple is a fact about a RUN someone typed, and a
 * server that quietly adopted a secret out of its own environment would be answering for sessions nobody
 * pointed at it. loomd's other two sources are the file and its page.
 *
 * `noModel` IS THE DOOR'S OWN WORDS for "there is nothing to run on" (`ResolveOpts`): the shared messages
 * teach `--provider` and `--model`, which loomd refuses by name, so the server passes
 * `loomd/serve.ts`'s `noModelAtLoomd` and a caller with no flag to teach passes nothing.
 */
export function resolveSpec(
  opts: { flag?: string; config: LoomConfig; path?: string; noModel?: ResolveOpts["noModel"] },
): SpecResult {
  return resolveProvider({ ...opts, env: () => undefined });
}

/** ONE PROVIDER, RESOLVED - the choice every caller wants, built in one place. */
function chosen(
  name: string,
  entry: ProviderEntry | undefined,
  source: SpecSource,
  model: string,
  baseUrl: string | undefined,
): SpecChoice {
  return {
    spec: specString(name, model, baseUrl),
    source,
    name,
    ...(entry ? { entry } : {}),
    model,
    ...(baseUrl ? { baseUrl } : {}),
  };
}

/**
 * THE SPEC FED TO `factory.ts`. The endpoint rides in the spec for EVERY protocol, bedrock included: the
 * spec
 * is the one channel that reaches `fromEntry` with an endpoint that is NOT the file's - a one-off spec
 * carries its own, and `factory.ts` reads it as bedrock's endpoint override.
 */
export function specString(name: string, model: string, baseUrl: string | undefined): string {
  return name + ":" + model + (baseUrl ? "@" + baseUrl : "");
}

/** A one-off SPEC with a protocol and no model, which is the one thing a protocol cannot carry by itself. */
function oneOffNoModelMessage(name: string, path?: string): string {
  return [
    "loom: --provider " + name + ":" + " names a PROTOCOL, and a protocol has no model of its own.",
    "  Give the model in the spec:  --provider " + name + ":MODEL_ID" +
    (name === "openai" ? "@URL" : ""),
    "  Or as a flag:                --provider " + name + " --model MODEL_ID",
    "  ('loom providers' reports what this machine would run" +
    (path ? " from " + path : "") + ".)",
  ].join("\n");
}

/** Is this name one a ONE-OFF spec may carry? EVERY protocol, because the one list is what a one-off may
 *  name: a protocol is defined by the adapter that dispatches it, and nothing separates the two lists. */
function isProviderProtocol(name: string): boolean {
  return (PROVIDER_PROTOCOLS as readonly string[]).includes(name);
}

/**
 * `--provider`, in the order the rule gives it:
 *
 *   1. THE NAME IS AN ENTRY, and then the entry decides everything - its protocol, its model, its endpoint,
 *      its key, its window. An ENTRY WINS OVER A PROTOCOL IT IS SPELLED LIKE: a file that holds an entry
 *      called `openai` holds it because someone configured it, and the whole point of the entry is that a
 *      name means what the file says. (`loom providers` prints every name claiming a protocol.)
 *   2. OTHERWISE THE FIRST SEGMENT IS A PROTOCOL, with an inline model: `openai:MODEL@URL`,
 *      `scripted:PATH.json`. This is the ONE-OFF SPEC - one run, nothing written, the key from the
 *      adapter's own variable - and `scripted:` is why it has to exist: every hermetic test in this repo
 *      runs on it, and so does the panel's own verify call.
 *   3. NEITHER, and the refusal names BOTH SETS: the entries in the file, and the protocols acceptable here.
 *
 * `--model` overrides the model on either path, and it is how a
 * caller does the same thing when a name collides with a protocol.
 */
function fromFlag(flag: string, opts: ResolveOpts): SpecResult {
  // THE COLON IS THE DISCRIMINATOR, and it needs no precedence rule at all: `parseEntry` already refuses
  // an entry NAME containing ':' or '@', so the two forms cannot collide.
  //
  //   `--provider work`                    an ENTRY: its protocol, model, endpoint, key and window.
  //   `--provider openai:MODEL@API_BASE`   a ONE-OFF: a PROTOCOL and its model, this run, written nowh…
  if (flag.includes(":") || flag.includes("@")) return oneOff(flag, opts);
  const entry = opts.config.providers[flag];
  if (entry) return withEntry(flag, entry, "flag", { model: "", baseUrl: "" }, opts);
  return { ok: false, message: unknownNameMessage(flag, opts.config, opts.path) };
}

/**
 * A ONE-OFF SPEC: a PROTOCOL with an inline model, for this run only. NOTHING IS WRITTEN, and there is NO
 * WAY
 * TO PASS A KEY HERE - that is a rule rather than an omission, and it must not grow one: argv is
 * world-readable (on Linux every process on the machine can read `/proc/<pid>/cmdline`, and every `ps`
 * snapshot prints it), which is exactly why loomd's master key became a FILE. The key comes from the
 * PROTOCOL'S OWN variable - `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, the AWS chain for bedrock, none at
 * all for scripted - which the adapter reads for itself in `factory.ts` `inner()`.
 *
 * THE ENTRY PATH IS NOT CONSULTED, even when a file holds an entry of the same name: a colon means a
 * protocol.
 * That is the rule, and it is what makes `--provider NAME:MODEL` a refusal rather than a surprise - it
 * cannot reach the ENTRY `NAME` names, so it is refused instead of half-working.
 */
function oneOff(flag: string, opts: ResolveOpts): SpecResult {
  const name = specName(flag);
  const halves = specHalves(flag);
  if (!(PROVIDER_PROTOCOLS as readonly string[]).includes(name)) {
    return { ok: false, message: notAProtocolMessage(name, opts.path) };
  }
  const model = opts.model?.trim() || halves.model;
  if (!model) return { ok: false, message: oneOffNoModelMessage(name, opts.path) };
  const baseUrl = halves.baseUrl || undefined;
  return { ok: true, choice: chosen(name, undefined, "flag", model, baseUrl) };
}

function fromDefault(def: string, opts: ResolveOpts): SpecResult {
  const name = specName(def);
  const halves = specHalves(def);
  const entry = opts.config.providers[name];
  if (entry) return withEntry(name, entry, "config", halves, opts);
  if (isProviderProtocol(name)) {
    // THE FILE MAY NAME A PROTOCOL, as it always could: `"default": "bedrock:model-id"` is the escape
    // for a machine that wants one model and no entries at all.
    const model = opts.model?.trim() || halves.model;
    if (!model) return { ok: false, message: noModelMessage(name, false, opts.path) };
    const baseUrl = halves.baseUrl || undefined;
    return { ok: true, choice: chosen(name, undefined, "config", model, baseUrl) };
  }
  // THE FILE IS READ MORE WIDELY THAN THE FLAG, on purpose and in ONE direction: loomd's page writes
  // `"default": "<entry>:<model>@<url>"` (it is how the row it just saved shows its own model), so a
  // default WITH a colon is read as an ENTRY name with the model in the spec - the NAME is looked up as an
  // entry FIRST, because that is what a file means. The FLAG refuses exactly this, so the one-off form
  // stays unambiguous; and loomd is expected to move to the bare name (its `defaultSpec`), at which point
  // this branch is only the reader's tolerance for an older file.
  return {
    ok: false,
    message: (opts.path ?? CONFIG_NAME) + ": default: " + JSON.stringify(def) + " names " +
      JSON.stringify(name) +
      ', which is neither an entry in "providers" nor a provider protocol (' +
      PROVIDER_PROTOCOLS.join(", ") + ").",
  };
}

function fromEnvironment(opts: ResolveOpts): SpecResult {
  const env = opts.env ?? ((name: string) => Deno.env.get(name));
  const key = env(OPENAI_ENV_KEY_VAR);
  if (!key) {
    return {
      ok: false,
      message: opts.noModel?.({ path: opts.path }) ?? noProviderMessage(opts.path),
    };
  }
  const model = opts.model?.trim();
  if (!model) {
    return {
      ok: false,
      message: "loom: " + OPENAI_ENV_KEY_VAR +
        " is set, so this machine can run with no config file - but no model is known, and none can be" +
        "\n  guessed: pass --model MODEL_ID (e.g. --model gpt-4o-mini), or give the whole spec -" +
        "\n  --provider openai:gpt-4o-mini@http://localhost:8000/v1 - or run loom with a terminal and" +
        "\n  let it ask for the entry.",
    };
  }
  // THE ENDPOINT HERE IS THE VARIABLE OR THE OPENAI DEFAULT, and it is the one address this module
  // invents: there is no flag for it any more (2026-10-05), and a machine that wants another service
  // names an entry - which is the point.
  const baseUrl = env(OPENAI_ENV_BASE_VAR) || OPENAI_DEFAULT_URL;
  const entry: ProviderEntry = {
    protocol: "openai",
    model,
    baseUrl,
    keyEnv: OPENAI_ENV_KEY_VAR,
  };
  registerEnvironmentProvider(ENV_ENTRY_NAME, entry);
  return { ok: true, choice: chosen(ENV_ENTRY_NAME, entry, "env", model, baseUrl) };
}

/**
 * PUT THE ENVIRONMENT-DERIVED PROVIDER IN THE REGISTRY, and its variable name on the scrub list.
 *
 * THE ENTRY NAMES THE VARIABLE AND HOLDS NOTHING (Xiaohu, 2026-10-05): it used to carry a copy of the value
 * as well, which was only ever a second place a secret could sit. `keyEnv` is what travels, `resolveKey`
 * reads it at the moment a provider is built, and a variable that is gone by then is simply a key that is not
 * set - which is what that variable being gone MEANS, said rather than papered over.
 */
function registerEnvironmentProvider(name: string, entry: ProviderEntry): void {
  registry.set(name, entry);
  registerKeyVars([entry.keyEnv ?? "", OPENAI_ENV_KEY_VAR]);
}

/**
 * A NAME WITH NO COLON IS AN ENTRY, and this is the message for a name the file does not hold. It lists
 * the entries that ARE there, and the ONE-OFF shapes beside them: the reader may have meant either, and a
 * list of one set is half a remedy.
 */
function unknownNameMessage(name: string, config: LoomConfig, path?: string): string {
  const names = Object.keys(config.providers);
  return [
    "loom: --provider " + name + " is not an entry in " + (path ?? "~/.loom/config.json") + ".",
    "  Entries: " + (names.length ? names.join(", ") : "(none yet)") +
    "   ('loom providers' reports what each would run)",
    "  A name with NO colon is an ENTRY - its protocol, model, endpoint, key and window all come from it.",
    "  A ONE-OFF names a PROTOCOL with its model, one run, written nowhere:",
    "    --provider openai:gpt-5                --provider anthropic:claude-sonnet-4-5",
    "    --provider scripted:/path/replay.json  --provider openai:gpt-5@http://localhost:8000/v1",
    "  Protocols: " + PROVIDER_PROTOCOLS.join(", ") + ".",
  ].join("\n");
}

/**
 * THE PART BEFORE THE COLON IS A PROTOCOL, and this name is not one.
 *
 * ONE SHAPE, EVERY TIME (Xiaohu, 2026-10-05): the value named as not a PROTOCOL, the protocols that ARE
 * one, what makes something an ENTRY, and where to read what this machine holds - and stop. NO NAME HAS A
 * SENTENCE OF ITS OWN: the `siliconflow` one was deleted with the kind it was about, because a paragraph
 * for one service is how a VENDOR came to be spelled as though it were the name of an entry.
 *
 * ONE LINE OF REASONING IS ALL A ONE-OFF CANNOT DO: it reads its key from the PROTOCOL'S own variable and
 * has nowhere to put one, which is why a provider whose key lives in a variable of its own can only be an
 * ENTRY. History is not an answer to "what do I type".
 */
function notAProtocolMessage(name: string, path?: string): string {
  return [
    "loom: --provider " + name + ":MODEL is refused - " + JSON.stringify(name) +
    " is not a PROTOCOL.",
    "  A one-off names a PROTOCOL with its model, one run, written nowhere:",
    "    --provider openai:gpt-5                --provider anthropic:claude-sonnet-4-5",
    "    --provider scripted:/path/replay.json  --provider openai:gpt-5@http://localhost:8000/v1",
    "  Protocols: " + PROVIDER_PROTOCOLS.join(", ") + ".",
    "  Anything with an endpoint or a key of its own is an ENTRY: --provider NAME",
    path ? "   (loom providers reports what " + path + " holds.)" : "",
  ].filter(Boolean).join("\n");
}

/** A NAME WITH NO MODEL, which is the one field neither path can run without. */
export function noModelMessage(name: string, inFile: boolean, path?: string): string {
  return [
    "loom: " + JSON.stringify(name) + " has no model, and the model is what goes on the wire.",
    inFile
      ? "  Set it in " + (path ?? "~/.loom/config.json") + ' ("providers.' + name +
        '.model"), or pass --model MODEL_ID for this run.'
      : "  Write it in the spec (" + name + ":MODEL_ID), or pass --model MODEL_ID.",
    "  'loom providers' lists every entry and the model each would run.",
  ].join("\n");
}

/**
 * THE MESSAGE WHEN NOTHING CHOSE A PROVIDER, and its whole job is to teach every way to fix it.
 *
 * `--provider is required` STAYS VERBATIM as the opening phrase: it is the phrase the docs and loomd's
 * own teaching half quote, and it is still true - a flag, a default, or the environment is required.
 *
 * WHAT LEFT IT: the five `PROTOCOL:MODEL[@URL]` forms. They are refused on the flag now, so listing them
 * here
 * would be a first-run message that teaches a syntax the parser rejects.
 */
export function noProviderMessage(path: string | undefined): string {
  const where = path ?? "~/.loom/config.json";
  const why = path
    ? "the flag was not given and " + path + ' has no "default"'
    : "the flag was not given and there is no HOME, so there is no ~/.loom/config.json to hold a default";
  return [
    "loom: --provider is required - " + why + ".",
    "  An ENTRY:      --provider work            (a name in " + where + ")",
    "  A ONE-OFF:     --provider openai:MODEL@URL   (this run only; nothing is written)",
    "  Or the environment, with no file at all: OPENAI_API_KEY=... loom --model gpt-4o-mini 'task'",
    "  WITH A TERMINAL, loom asks instead and writes the file; without one there is no prompt.",
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------------
// WRITING IT: atomic, 0600, and the directory 0700
// ---------------------------------------------------------------------------------------------------

function fileExists(path: string): boolean {
  try {
    return Deno.statSync(path).isFile;
  } catch {
    return false;
  }
}

/**
 * `~/.loom`, created if it is not there, and 0700 either way.
 *
 * CHECKED, NOT MERELY CREATED: `mkdir` does nothing to a directory that exists, so a `~/.loom` a person
 * made with the default umask (0755) would stay world-readable while this file claimed to keep secrets in
 * 0600 files. The mode is compared with 0700 masked - the type bits are not permissions.
 */
function mkdirPrivate(dir: string): void {
  Deno.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (((Deno.statSync(dir).mode ?? 0) & 0o777) !== 0o700) Deno.chmodSync(dir, 0o700);
}

/**
 * TEMP FILE IN THE SAME DIRECTORY, FSYNC, THEN `rename`.
 *
 * The same directory because `rename` is atomic only within a filesystem, and `/tmp` is frequently a
 * different one - a cross-device rename is a copy, which is the thing this exists to avoid. `rename` because
 * an interrupted write must leave the OLD file whole rather than a half-written new one: this file is the
 * machine's whole model configuration, and a truncated one is a machine that cannot start a session. `syncSync` before it because a rename is durable only once the bytes
 * are, and the case being defended is the machine losing power mid-save.
 *
 * `chmodSync` after the write as well as `mode` before it: `mode` at creation is filtered through the umask,
 * so `0600` there means `0600 & ~umask` - which is 0600 in practice and is not a guarantee anyone should
 * rest a secret on.
 */
function atomicWrite(path: string, text: string): void {
  const dir = dirname(path);
  const tmp = join(
    dir,
    "." + basename(path) + ".tmp-" + String(Deno.pid) + "-" +
      Math.random().toString(36).slice(2, 8),
  );
  try {
    const file = Deno.openSync(tmp, { create: true, write: true, truncate: true, mode: 0o600 });
    try {
      file.writeSync(new TextEncoder().encode(text));
      file.syncSync();
    } finally {
      file.close();
    }
    Deno.chmodSync(tmp, 0o600);
    Deno.renameSync(tmp, path);
  } catch (e) {
    try {
      Deno.removeSync(tmp);
    } catch { /* nothing to clean up, or nothing we can do about it */ }
    throw new ConfigError(
      path + ": cannot be written: " + (e instanceof Error ? e.message : String(e)) +
        "\n  (the old file, if there was one, is untouched)",
    );
  }
}

/**
 * THE FILE, ONE MIGRATION STEP: the old spellings renamed to the house ones, IN PLACE, and the text that
 * should now be on disk. PURE, so it can be tested against a real file's bytes and so a caller can decide
 * whether to write (`migrateConfigFile` does, at start-up).
 *
 * WHAT IT TOUCHES: only the keys in `LEGACY_ENTRY_FIELDS`, and only inside `providers.<name>`. Every other
 * key keeps its VALUE and its POSITION - the rename happens where the old key stood rather than at the end
 * of the object - because a migration that reshuffles a person's file is a migration they have to read
 * twice. Anything this build does not know (a field a newer page wrote, a top-level key) is COPIED
 * THROUGH untouched: `parseConfig` is what refuses an unknown field, out loud and by name, and a rewrite is
 * the last place a silent drop should happen.
 *
 * An entry holding BOTH spellings is LEFT ALONE: guessing which one the author meant is not a reader's job,
 * and `parseEntry` refuses it with a message naming both. A file that is not JSON is left alone too -
 * `readConfig` reports that, with the file and the reason.
 */
export function migrateConfigText(text: string): { text: string; renamed: string[] } {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { text, renamed: [] };
  }
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return { text, renamed: [] };
  const providers = (doc as Record<string, unknown>).providers;
  if (providers === null || typeof providers !== "object" || Array.isArray(providers)) {
    return { text, renamed: [] };
  }
  const renamed: string[] = [];
  const top: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(doc as Record<string, unknown>)) {
    if (key !== "providers") {
      top[key] = value;
      continue;
    }
    const entries: Record<string, unknown> = {};
    for (const [name, raw] of Object.entries(providers as Record<string, unknown>)) {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        entries[name] = raw;
        continue;
      }
      const entry: Record<string, unknown> = {};
      for (const [field, v] of Object.entries(raw as Record<string, unknown>)) {
        const house = LEGACY_ENTRY_FIELDS[field];
        if (house !== undefined && (raw as Record<string, unknown>)[house] === undefined) {
          entry[house] = v;
          renamed.push("providers." + name + "." + field + " -> " + house);
          continue;
        }
        entry[field] = v;
      }
      entries[name] = entry;
    }
    top.providers = entries;
  }
  return { text: JSON.stringify(top, null, 2) + "\n", renamed };
}

/**
 * DO IT FOR A PERSON, ONCE, AT START-UP: read the file raw, rename the old spellings, write it back
 * atomically and 0600 (the same engine `writeConfig` uses), and return the ONE LINE that says so.
 *
 * IT IS SAFE TO CALL ON ANY MACHINE: no file, a file with nothing old in it, or a file this build cannot
 * parse all return `undefined` and do nothing. A file it CANNOT WRITE returns a DIFFERENT line - said
 * rather than swallowed, because a machine that keeps an old spelling is a fact the next run will meet
 * again, and the run itself is unaffected either way.
 *
 * NOT CALLED BY `readConfig`/`loadConfig`: a reader that rewrites is a reader you cannot use to look at a
 * file. `loom/main.ts` calls this at the point a run starts resolving a provider.
 */
export function migrateConfigFile(opts: { home?: HomeArg } = {}): string | undefined {
  const path = configPath(opts.home);
  if (path === undefined) return undefined;
  let text: string;
  try {
    text = Deno.readTextFileSync(path);
  } catch {
    return undefined; // no file (or not one we can read: `readConfig` reports that, with the reason)
  }
  const { text: next, renamed } = migrateConfigText(text);
  if (renamed.length === 0) return undefined;
  const what = renamed.join(", ");
  try {
    mkdirPrivate(dirname(path));
    atomicWrite(path, next);
  } catch (e) {
    return "[loom] " + path + " still spells " + what +
      ", which is read, but could not be rewritten: " +
      (e instanceof Error ? e.message : String(e));
  }
  return "[loom] " + path + ": rewrote " + what + ".";
}

/**
 * A WHOLE CONFIG -> THE FILE. The engine under `writeProvider`, exported because the page (milestone 3) and a
 * test both want to write a default as well as an entry, and `read-modify-write` around two calls is how a
 * file loses the other half.
 */
export function writeConfig(config: LoomConfig, opts: { home?: HomeArg } = {}): string {
  const path = configPath(opts.home);
  if (path === undefined) {
    throw new ConfigError("no HOME is set, so there is nowhere to write ~/.loom/config.json");
  }
  // Through the reader's own validation first: a config that would not be readable is not worth writing.
  const checked = parseConfig(JSON.stringify(config), path);
  mkdirPrivate(dirname(path));
  atomicWrite(path, JSON.stringify(checked, null, 2) + "\n");
  return path;
}

/**
 * ONE ENTRY, ADDED OR REPLACED, with everything else in the file left alone - the call the page makes when
 * someone saves an entry, and the call a test makes to set one up.
 *
 * The entry is CHECKED THROUGH THE SAME DOOR the file is read through, BEFORE anything is written, so a bad
 * entry is refused with the same message whether it came from a page or from an editor - and the file on disk
 * is not touched by a request that was going to be refused.
 */
export function writeProvider(
  name: string,
  entry: ProviderEntry,
  opts: { home?: HomeArg } = {},
): string {
  const path = configPath(opts.home);
  const config = readConfig(opts);
  config.providers[name] = parseEntry(name, entry, path ?? CONFIG_NAME);
  return writeConfig(config, opts);
}

// ---------------------------------------------------------------------------------------------------
// `loom providers`
// ---------------------------------------------------------------------------------------------------

function pad(text: string, width: number): string {
  return text.length >= width ? text + " " : text.padEnd(width);
}

/**
 * THE MODEL THIS ENTRY WOULD RUN, in the order resolution uses: the entry's own `model` first - it is the
 * decision now (2026-10-05) - then the model half of the file's `default` when the default names this
 * entry. `MODEL` is what is left when neither says, and it is a PLACEHOLDER rather than a value: the
 * report says which field is missing rather than inventing one.
 */
function modelFor(name: string, entry: ProviderEntry, config: LoomConfig): string {
  if (entry.model) return entry.model;
  const def = config.default;
  if (!def || specName(def) !== name) return "MODEL";
  return specHalves(def).model || "MODEL";
}

/** What `factory.ts` would receive for this entry, built by the same function resolution uses. */
function specFor(name: string, entry: ProviderEntry, model: string): string {
  return specString(name, model, entry.baseUrl);
}

/** A promise, or the reason it did not answer in time - `awsCredentials()` can reach SSO and the network. */
function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((settle, fail) => {
    const timer = setTimeout(
      () => fail(new Error("no answer within " + ms + "ms (an SSO login, or no network)")),
      ms,
    );
    p.then(
      (value) => {
        clearTimeout(timer);
        settle(value);
      },
      (e) => {
        clearTimeout(timer);
        fail(e);
      },
    );
  });
}

/**
 * A BEDROCK ENTRY'S DIAGNOSTICS - region, profile, endpoint, and whether the chain actually resolves.
 *
 * There is nothing to type here (DECIDED 5): the credentials are the AWS chain's, so the useful report is
 * which of the chain's inputs this entry has pinned and whether it comes back with anything. Both AWS
 * modules load HERE, inside the one function that asks, so no `loom --help` pays for the SDK.
 *
 * The credential is resolved, never printed. What comes back is `chain resolves` and nothing else: an access
 * key id is half a credential, and a report is a thing people paste.
 */
export async function bedrockDiagnostics(
  entry: ProviderEntry,
  opts: { deadlineMs?: number } = {},
): Promise<string> {
  const bits: string[] = [];
  if (entry.baseUrl) bits.push("endpoint " + entry.baseUrl);
  if (entry.profile) bits.push("profile " + entry.profile);
  try {
    const { awsCredentials, resolveRegion } = await import("./aws_creds.ts");
    const region = entry.region ?? await resolveRegion();
    bits.push("region " + region + (entry.region ? "" : " (resolved)"));
    const credentials = entry.profile
      ? (await import("@aws-sdk/credential-providers")).fromNodeProviderChain({
        profile: entry.profile,
      })
      : awsCredentials();
    await withDeadline(credentials(), opts.deadlineMs ?? 4000);
    bits.push("chain resolves");
  } catch (e) {
    bits.push("chain does NOT resolve: " + (e instanceof Error ? e.message : String(e)));
  }
  return "aws  " + bits.join("   ");
}

/**
 * The report's line for a bedrock entry: the same diagnostics, on the default deadline.
 *
 * A wrapper rather than a second call site, so that `loom providers` and the panel's bedrock sheet cannot
 * come to describe one entry differently - the string is built once, in `bedrockDiagnostics` above.
 */
async function bedrockLine(entry: ProviderEntry): Promise<string> {
  return await bedrockDiagnostics(entry);
}

async function entryLines(
  name: string,
  entry: ProviderEntry,
  config: LoomConfig,
): Promise<string[]> {
  const inUse = config.default !== undefined && specName(config.default) === name;
  const lines = [
    "  " + pad(name, 14) + "protocol " + pad(entry.protocol, 12) + "spec " +
    specFor(name, entry, modelFor(name, entry, config)) + (inUse ? "   (in use)" : ""),
  ];
  const indent = "  " + " ".repeat(14);
  if (entry.protocol === "bedrock") {
    lines.push(indent + "key  the AWS credential chain (no key variable)");
    lines.push(indent + await bedrockLine(entry));
  } else {
    const key = resolveKey(entry, entry.protocol);
    const varName = key.varName ?? "(none)";
    const state = key.value ? "SET (" + keySourceLabel(key) + ")" : "NOT SET";
    lines.push(indent + "key  " + pad(varName, 24) + state);
  }
  // THE TWO NUMBERS THIS ENTRY CARRIES (2026-10-05): the window compaction works against, and one
  // turn's cap. Unset is said as unset rather than shown as the default, because "which of my three
  // models has a 32k window" is the question this line exists to answer.
  lines.push(
    indent + "ctx  " + pad(
      entry.maxContext !== undefined ? String(entry.maxContext) : "(unset)",
      12,
    ) + "max-tokens " + (entry.maxTokens !== undefined ? String(entry.maxTokens) : "(unset)") +
      (inUse ? "   --max-context/--max-tokens override per run" : ""),
  );
  if (entry.protocol === "openai" && !entry.baseUrl) {
    lines.push(indent + "!!   an openai entry needs a baseUrl - set one in the entry");
  }
  return lines;
}

/**
 * THE REPORT, as lines plus an exit code, so a test can read it without spawning anything.
 *
 * NO KEY MATERIAL, and that is a rule of the report rather than a property of today's code: every line here
 * is built from `entry.keyEnv`, `resolveKey(...).varName` and a SET / NOT SET, and there is no value in the
 * config it reads to interpolate anyway. `tests/provider_config_test.ts` runs this with the variable set to a
 * real secret and asserts the whole output does not contain it.
 *
 * EXIT CODES. 0 when the default resolves - the machine can run - and non-zero otherwise: 1 when there is
 * simply nothing configured (no file, or no `default`), 2 when the file is WRONG (unreadable, not JSON, an
 * unknown protocol, a `default` naming a name that is not there). The split is the one `loom` already
 * uses: 1 is
 * "this is not set up", 2 is "this command is wrong".
 */
export async function providersReport(
  opts: { home?: HomeArg } = {},
): Promise<{ lines: string[]; code: number }> {
  const path = configPath(opts.home);
  if (path === undefined) {
    return {
      lines: [
        "loom providers: HOME is not set, so there is no ~/.loom/config.json to report on.",
      ],
      code: 2,
    };
  }
  let config: LoomConfig;
  try {
    config = loadConfig({ home: opts.home });
  } catch (e) {
    return { lines: [e instanceof Error ? e.message : String(e)], code: 2 };
  }
  if (!fileExists(path)) {
    return {
      lines: [
        "loom providers: no config file at " + path,
        ...noProviderMessage(path).split("\n").slice(1),
      ],
      code: 1,
    };
  }
  const lines = ["loom providers - " + path, ""];
  const names = Object.keys(config.providers);
  if (names.length) {
    for (const name of names) lines.push(...await entryLines(name, config.providers[name], config));
  } else {
    lines.push("  (the file names no providers)");
  }
  lines.push("");
  // THE FILE'S ANSWER FIRST, and only then the environment - because resolution does the same, and a
  // report that disagreed with the run would be worse than no report.
  const choice = resolveSpec({ config, path });
  if (!choice.ok) {
    // NOTHING IN THE FILE, AND THE ENVIRONMENT MAY STILL STAND IN FOR ONE. Reported rather than hidden:
    // `loom` would run, and nothing in the file says where the model came from. The entry is REGISTERED
    // by this call exactly as a run would register it, so the key name joins the scrub list here too.
    const fromEnv = resolveProvider({ config: emptyConfig(), path });
    if (fromEnv.ok && fromEnv.choice.source === "env") {
      lines.push(
        "  the environment  " + fromEnv.choice.spec +
          "   (IN USE - the key came from the environment",
      );
      lines.push(
        "  and no entry exists yet; 'loom providers add' writes the entry this stands in for)",
      );
      return { lines, code: 0 };
    }
    // THE FILE'S OWN MESSAGE: it names what is wrong with the file. The environment's answer was
    // already tried above, and its refusal is the same sentence the flag's would be.
    lines.push(choice.message);
    return { lines, code: config.default ? 2 : 1 };
  }
  const defaultName = choice.choice.name;
  const protocol = config.providers[defaultName]?.protocol;
  lines.push(
    "  default  " + choice.choice.spec +
      (protocol ? "   (" + defaultName + ", protocol " + protocol + ")" : ""),
  );
  // NOT "loomd does not read this file yet" ANY MORE (2026-10-02, milestone 2): loomd resolves a session's
  // provider from here when `--provider` is absent, and its page (milestone 3) is a second writer of it.
  lines.push(
    "  loom and loomd both take this when --provider is absent; the page at / writes it from the sheet the",
  );
  lines.push("  panel opens when nothing is configured.");
  return { lines, code: 0 };
}

// ---------------------------------------------------------------------------------------------------
// THE VERBS: list (the report above), use, add, remove
/**
 * `loom providers`, the command. No argument is `list` - the report IS this command's help - and
 * `--help` says the verbs. Anything else is refused NAMING THE VERBS, because a diagnostic that silently
 * ignores an argument is one somebody will believe after passing it one that mattered.
 */
export async function providersCommand(argv: string[]): Promise<number> {
  // THE REPORT IS THIS COMMAND'S HELP, and `--help` is accepted for that reason. Anything else is
  // refused NAMING what the command does, because a diagnostic that silently ignores an argument is one
  // somebody will believe after passing it one that mattered.
  //
  // NO SUBCOMMANDS, and that is a decision rather than an omission (Xiaohu, 2026-10-05): "loom的一次性引导
  // 是在命令行启动的时候如果没有provider的时候做，做出interactive，不需要引入loom providers." The wizard a
  // bare `loom` runs IS how an entry gets created; this stays the thing that TELLS you what a machine
  // would run. (The consequence, stated where a reader will find it: on a headless machine an entry is
  // edited by hand or through the panel.)
  const extra = argv.filter((a) => a !== "--help");
  if (extra.length) {
    console.error(
      "loom providers takes no arguments, got " + JSON.stringify(extra[0]) +
        ". It reports what this machine would run; to ADD one, run 'loom' with a terminal, which asks.",
    );
    return 2;
  }
  const { lines, code } = await providersReport();
  for (const line of lines) console.log(line);
  return code;
}
