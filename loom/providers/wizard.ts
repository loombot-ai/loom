/**
 * THE FIRST-RUN WIZARD: what `loom` ASKS when nothing is configured and somebody is looking at it.
 *
 * WHY IT EXISTS (Xiaohu, 2026-10-05): a machine with no `~/.loom/config.json` used to answer a bare
 * `loom` with a refusal that taught five spec strings, and the person reading it had to go and write a
 * JSON file by hand. The file is now the whole configuration, so the honest first run is to ask for it.
 *
 * IT IS NOT A FALLBACK FOR A SCRIPT. A wizard that blocks is worse than a usage error, so the CALLER
 * checks the terminal before calling this at all (`main.ts`), and with no TTY the refusal names
 * `loom providers add` - the same questions, as flags, for a machine nobody is sitting at.
 *
 * EVERYTHING IT ASKS IS INJECTED (`ask`/`say`), which is not decoration: a prompt loop that reads
 * `Deno.stdin` directly can only be tested by a pty, and the two things worth pinning - WHICH QUESTIONS
 * ARE ASKED and WHAT IS WRITTEN - would then be untestable. The terminal plumbing is one function in
 * `main.ts`.
 *
 * WHAT IT WRITES IS AN ORDINARY ENTRY, through `writeConfig` (atomic, 0600, the directory 0700), and it
 * makes that entry the default - so the file it leaves behind is one `loom providers` can report on, the
 * page can edit, and a person can read.
 */
import type { HomeArg } from "../home.ts";
import {
  configPath,
  keySourceLabel,
  type LoomConfig,
  parseEntry,
  PROTOCOL_INFO,
  PROVIDER_OFFERED_PROTOCOLS,
  type ProviderEntry,
  type ProviderProtocol,
  readConfig,
  resolveKey,
  writeConfig,
} from "./config.ts";

/**
 * The two things a prompt needs. `ask` answers `undefined` when the input ENDS (Ctrl-D), and the wizard
 * then abandons rather than asking the same question at a closed stream forever - a hang is the one
 * failure mode a wizard must not have.
 */
/**
 * The two things a prompt needs. `ask` answers `undefined` when the input ENDS (Ctrl-D), and the wizard then
 * abandons rather than asking the same question at a closed stream forever - a hang is the one failure mode a
 * wizard must not have.
 *
 * THERE IS NO SECRET DOOR ANY MORE (Xiaohu, 2026-10-05). The wizard used to ask for the key ITSELF at a
 * raw-mode prompt that printed a star a byte, and `askSecret` existed so the plumbing could say whether the
 * terminal kept it off the screen. What this wizard asks for now is a variable NAME, which is not a secret
 * and needs no hiding - so the interface is `ask` and `say`, and `main.ts` lost the raw-mode reader with it.
 */
interface WizardIO {
  ask: (question: string) => Promise<string | undefined>;
  say: (line: string) => void;
  home?: HomeArg;
}

interface WizardResult {
  name: string;
  entry: ProviderEntry;
  path: string;
}

/** A question that must be answered: re-asks on an empty line, abandons on an ended one. */
async function required(io: WizardIO, question: string): Promise<string | undefined> {
  for (let i = 0; i < 20; i++) {
    const answer = await io.ask(question);
    if (answer === undefined) return undefined;
    const trimmed = answer.trim();
    if (trimmed) return trimmed;
    io.say("  (that one cannot be empty)");
  }
  io.say("  (twenty empty answers - giving up)");
  return undefined;
}

/** A question with a default: an empty answer takes it. `undefined` when the input ended. */
async function withDefault(
  io: WizardIO,
  question: string,
  fallback: string,
): Promise<string | undefined> {
  const answer = await io.ask(question);
  if (answer === undefined) return undefined;
  return answer.trim() || fallback;
}

/** The menu, drawn from the PROTOCOLS A MENU MAY OFFER - which is NARROWER than the protocols an entry
 *  may hold (`config.ts` `PROVIDER_OFFERED_PROTOCOLS`): `scripted` belongs to the tests and the gym, so it
 *  is not one a person may be asked to choose. The two share ONE list with the page's form, which is what
 *  keeps the two menus from disagreeing. */
async function askProtocol(io: WizardIO): Promise<ProviderProtocol | undefined> {
  io.say("Which protocol does it speak?");
  PROVIDER_OFFERED_PROTOCOLS.forEach((protocol, i) => {
    io.say("  " + (i + 1) + ") " + protocol.padEnd(12) + PROTOCOL_INFO[protocol].about);
  });
  for (let i = 0; i < 20; i++) {
    const answer = await io.ask(
      "protocol [1-" + PROVIDER_OFFERED_PROTOCOLS.length + ", or its name]: ",
    );
    if (answer === undefined) return undefined;
    const trimmed = answer.trim();
    if (!trimmed) {
      io.say("  (say which one - the number or the name)");
      continue;
    }
    const byNumber = /^[0-9]+$/.test(trimmed)
      ? PROVIDER_OFFERED_PROTOCOLS[Number(trimmed) - 1]
      : undefined;
    const found = byNumber ?? PROVIDER_OFFERED_PROTOCOLS.find((k) => k === trimmed.toLowerCase());
    if (found) return found;
    io.say(
      "  (not one of the " + PROVIDER_OFFERED_PROTOCOLS.length + " - " +
        PROVIDER_OFFERED_PROTOCOLS.join(", ") +
        ")",
    );
  }
  return undefined;
}

/**
 * THE ENDPOINT, and the three shapes it has: a protocol that OWNS one (`anthropic`, whose adapter always
 * calls it), a protocol that cannot run without one (`openai`, which IS "aim at your own server"), and the
 * two with no endpoint at all (`bedrock` reads region and profile, and for `scripted` the model is a file
 * path). Skipping is SAID, not silent: a question that was not asked is a fact the person should have.
 *
 * WHAT IT RETURNS IS WHAT TO WRITE, so "" means "write no baseUrl". Nothing here copies a protocol's own
 * default into the entry: that address belongs to the PROTOCOL, and a URL in the file is a value nobody
 * chose.
 */
async function askEndpoint(io: WizardIO, protocol: ProviderProtocol): Promise<string | undefined> {
  if (protocol === "openai") {
    io.say("This protocol has no default URL: it IS 'aim at your own server'.");
    return await required(io, "endpoint (e.g. http://localhost:8000/v1): ");
  }
  if (protocol === "bedrock") {
    io.say(
      "endpoint: from the region, so there is nothing to type here (a spec may carry its own @URL)",
    );
    return "";
  }
  if (protocol === "scripted") {
    io.say("endpoint: none - a scripted model is a file path, so there is nothing to type here");
    return "";
  }
  // ANTHROPIC IS THE ONLY PROTOCOL LEFT THAT OWNS AN ENDPOINT, and nothing is WRITTEN for it: its adapter
  // calls its own address, and a URL in the file would be a value nobody chose. A service with a name of
  // its own is the `openai` protocol plus the endpoint its entry names, which is the branch above.
  const url = PROTOCOL_INFO[protocol].baseUrl ?? "";
  io.say(
    "endpoint: the adapter's own URL (" + url + ") is used, so there is nothing to type here",
  );
  return "";
}

/** The key, as a VARIABLE NAME - the only way this wizard configures one (Xiaohu, 2026-10-05). */
async function askKey(
  io: WizardIO,
  protocol: ProviderProtocol,
): Promise<{ keyEnv?: string } | undefined> {
  if (protocol === "bedrock") {
    io.say("key: none - bedrock's credentials are the AWS chain's (region and profile decide)");
    return {};
  }
  if (protocol === "scripted") {
    io.say("key: none - a scripted model is a file path, so there is nothing to store here");
    return {};
  }
  const variable = PROTOCOL_INFO[protocol].keyEnv ?? "";
  io.say(
    "This asks for the NAME of the variable your key is in, never the key itself: the file names the",
  );
  io.say(
    "variable, and the value stays in the environment of whatever runs a session - the one source a",
  );
  io.say(
    "container or a service manager can inject, and the one loom keeps out of everything the agent",
  );
  io.say(
    "can start (a repl child, an MCP command, every sh). The file keeps nothing worth stealing.",
  );
  const name = await withDefault(
    io,
    "variable name" + (variable ? " [" + variable + "]" : "") + ": ",
    variable,
  );
  if (name === undefined) return undefined;
  // AN EMPTY ANSWER TAKES THE PROTOCOL'S OWN, which is what the question offered in brackets: the entry
  // then names nothing and the adapter's own variable stands (`resolveKey` step 2). A name typed here is
  // written into the entry, and `config.ts` registers it for the scrub the moment the file is read.
  return name ? { keyEnv: name } : {};
}
/** The entry's name: the PROTOCOL's own unless that one is already taken. */
async function askName(
  io: WizardIO,
  protocol: ProviderProtocol,
  taken: Record<string, unknown>,
): Promise<string | undefined> {
  for (let i = 0; i < 20; i++) {
    const name = await withDefault(io, "entry name [" + protocol + "]: ", protocol);
    if (name === undefined) return undefined;
    if (name.includes(":") || name.includes("@")) {
      io.say("  (an entry name cannot contain ':' or '@' - those belong to a spec)");
      continue;
    }
    if (name in taken) {
      io.say("  (there is already an entry called " + JSON.stringify(name) + " - pick another)");
      continue;
    }
    return name;
  }
  return undefined;
}

/**
 * ASK, THEN WRITE. `undefined` means the input ended and NOTHING was written - the file is only touched
 * once every answer is in, which is the property that makes Ctrl-D safe at any question.
 */
export async function runWizard(io: WizardIO): Promise<WizardResult | undefined> {
  const config = readConfig({ home: io.home });
  const path = configPath(io.home);
  if (path === undefined) {
    io.say("loom: HOME is not set, so there is nowhere to write a config file.");
    return undefined;
  }
  // TWO FLOWS, and which one to run is a fact about the FILE rather than a choice: a machine with
  // entries is being asked WHICH ONE TO USE (the thing that was missing), and a machine with none is
  // being asked to configure the first one. Either way the run continues on the answer.
  const names = Object.keys(config.providers);
  if (names.length) return await chooseExisting(io, config, path, names);
  io.say("loom: nothing is configured yet. These answers write " + path + ".");
  return await createEntry(io, config, path);
}

/**
 * THE CREATE FLOW: the five answers, then ONE write. `chosen` is given when the menu was already drawn
 * (the "new" branch above), and asked for otherwise.
 *
 * `undefined` means the input ENDED and NOTHING was written - the file is only touched once every answer
 * is in, which is the property that makes Ctrl-D safe at any question.
 */
async function createEntry(
  io: WizardIO,
  config: LoomConfig,
  path: string,
  chosen?: ProviderProtocol,
): Promise<WizardResult | undefined> {
  const protocol = chosen ?? await askProtocol(io);
  if (!protocol) return undefined;
  // FOR `scripted` THE MODEL IS THE PATH TO THE SCRIPT, so the question says so rather than asking for
  // an id the factory would read as one.
  const model = await required(
    io,
    protocol === "scripted"
      ? "model id (for scripted this IS the path to your script, e.g. /path/replay.json): "
      : "model id (exactly what the provider expects, e.g. " +
        (protocol === "bedrock" ? "us.anthropic.claude-opus-5" : "deepseek-ai/DeepSeek-V3") + "): ",
  );
  if (model === undefined) return undefined;
  const baseUrl = await askEndpoint(io, protocol);
  if (baseUrl === undefined) return undefined;
  const key = await askKey(io, protocol);
  if (!key) return undefined;
  const name = await askName(io, protocol, config.providers);
  if (name === undefined) return undefined;

  const entry: ProviderEntry = { protocol, model };
  if (baseUrl) entry.baseUrl = baseUrl;
  if (key.keyEnv) entry.keyEnv = key.keyEnv;
  // THROUGH THE READER'S OWN DOOR, before anything is written: a value this wizard could not have checked
  // (an endpoint without http://, a variable name with a dash) is refused with the field named.
  parseEntry(name, entry, path);
  config.providers[name] = entry;
  // THE FILE'S `default` IS THE BARE NAME - what `--provider` takes, and what `loombot`'s page writes too
  // now that the model and the endpoint live in the ENTRY. A colon in the FILE means the one-off
  // `NAME:MODEL@URL` an older file carries, which `config.ts` `fromDefault` still reads.
  config.default = name;
  writeConfig(config, { home: io.home });

  io.say("");
  io.say("wrote " + path + " (0600), and '" + name + "' is the default:");
  io.say(
    "  protocol " + entry.protocol + ", model " + model + (baseUrl ? ", endpoint " + baseUrl : ""),
  );
  io.say(
    "  " +
      (entry.protocol === "bedrock"
        ? "key  the AWS credential chain (no key variable)"
        : keyLine(entry)),
  );
  io.say(
    "  'loom providers' reports this machine; --provider NAME selects it and --model ID overrides the model.",
  );
  return { name, entry, path };
}

/**
 * WHICH ONE TO USE, for a machine that already has entries. This is the half a bare `loom` was missing:
 * the file could hold three providers and nothing on the command line said which one this run wants, so
 * the only answer was a flag nobody had been told about. Picking WRITES THE DEFAULT and the run continues
 * on the entry - which is also what the panel's save does, for the person who uses the page instead.
 *
 * "new" is offered last and is a real answer, not an escape hatch: a machine with one provider
 * configured is exactly the machine whose second one is being added.
 */
async function chooseExisting(
  io: WizardIO,
  config: LoomConfig,
  path: string,
  names: string[],
): Promise<WizardResult | undefined> {
  io.say("Nothing chose a model, and this machine has " + names.length + " configured:");
  names.forEach((name, i) => {
    const entry = config.providers[name];
    const inUse = config.default !== undefined && specNameOf(config.default) === name;
    const key = entry.protocol === "bedrock" ? "the AWS chain" : keyLine(entry);
    io.say(
      "  " + (i + 1) + ") " + name.padEnd(14) + "protocol " +
        (entry.protocol + "        ").slice(0, 10) +
        (entry.model ? " model " + entry.model : " (no model)") + "\n        " + key +
        (inUse ? "   (this was the default)" : ""),
    );
  });
  io.say("  " + (names.length + 1) + ") new" + " ".repeat(11) + "configure another one");
  for (let i = 0; i < 20; i++) {
    const answer = await io.ask("which? [1-" + (names.length + 1) + ", or a name]: ");
    if (answer === undefined) return undefined;
    const picked = answer.trim().toLowerCase();
    if (!picked) {
      io.say("  (say which one - the number or the name)");
      continue;
    }
    if (picked === String(names.length + 1) || picked === "new") {
      io.say("");
      io.say("A new entry. These answers write " + path + ".");
      const protocol = await askProtocol(io);
      if (!protocol) return undefined;
      return await createEntry(io, config, path, protocol);
    }
    const byNumber = /^[0-9]+$/.test(picked) ? names[Number(picked) - 1] : undefined;
    const name = byNumber ?? names.find((n) => n === answer.trim());
    if (!name) {
      io.say("  (not one of these - " + names.join(", ") + ", or the number for a new one)");
      continue;
    }
    const entry = config.providers[name];
    // THE BARE NAME, for the reason `createEntry` gives: the model and endpoint are the ENTRY's.
    config.default = name;
    writeConfig(config, { home: io.home });
    io.say("");
    io.say("wrote " + path + ": '" + name + "' is the default now, and this run continues on it.");
    return { name, entry, path };
  }
  return undefined;
}

/** The entry's key, as SET/NOT SET and the variable - never the secret. */
function keyLine(entry: ProviderEntry): string {
  const key = resolveKey(entry, entry.protocol);
  return "key  " + (key.varName ?? "(none)") +
    (key.value ? " SET (" + keySourceLabel(key) + ")" : " NOT SET");
}

/** The entry's name half, for marking which one the file's `default` names. */
function specNameOf(spec: string): string {
  const at = spec.indexOf(":");
  return at === -1 ? spec : spec.slice(0, at);
}
