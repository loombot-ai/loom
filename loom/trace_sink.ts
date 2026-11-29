// THE TRANSPORT HALF OF THE SEGMENT SEAM: the `Sink` that speaks the account service's four trace routes.
//
// WHAT THIS FILE IS. `./trace_upload.ts` is the seam — `captureSegment` decides WHETHER a segment may be
// sent, and calls a `Sink` when the answer is yes. This is a `Sink`: `put`, `list`, `get` and `delete` over
// HTTP, against the four routes `apps/loom-account/src/traces.ts` serves (loom-hq, merged `61091bd`):
//
//     PUT    /traces/:owner/:session/:run/:agent/:segment    200 {key}
//     GET    /traces/:owner/:session/:run/:agent/:segment    200 bytes | 404 no_such_segment
//     DELETE /apis/traces/:owner/:session/:run/:agent/:segment    200 {key,deleted:true}
//     GET    /traces?prefix=<owner>/...                      200 {prefix,keys,truncated,cursor}
//
// CONSENT IS ASKED BEFORE THE CREDENTIAL IS EVEN READ, and a workdir that has not consented gets NO SINK —
// `undefined`, not a sink that refuses. So with consent off the behaviour of every caller is exactly what it
// was before this file existed: an undefined sink, the outcome `no-sink`, and not one of the person's files
// opened. A record nobody can parse is not a consent either, and this NEVER THROWS: a run must not die of a
// config file, and there is nothing to report to somebody who never opted in.
//
// THE CREDENTIAL IS THE MACHINE'S OWN DEVICE SESSION, in the file loombot already keeps it in —
// `<workdir>/.loom/account.json` (`loombot/account.ts` `accountPathOf`, the same file read the same way). There
// is no second credential, no key of our own and no environment variable: a machine that has never been
// paired has no usable credential, and the sink SAYS SO BY NAME (`no-credential`) rather than guessing an
// endpoint or sending anything anonymous. THE ORIGIN TRAVELS IN THE CREDENTIAL, because the file was written
// by a sign-in TO one stack — a machine signed into a dev stack uploads to the dev stack, and nothing here
// has to know which one that is.
//
// THE OWNER IS ONE OF THE MACHINE'S OWN TWO NAMES: the account it is bound to (the credential's `account`,
// the id the account service signs into every lease it issues) or, when an older credential names no account,
// the machine's own device id. The routes check exactly that (`permits` in `traces.ts`), so this sink cannot
// file bytes under somebody else's name even if it tried.
//
// THE KEY, AND THE ONE PLACE THE TWO SPACES DIFFER. The seam's key is WORKDIR-RELATIVE
// (`loom/trace_upload.ts` `keyOf`); a route key is `<owner>/<session>/<run>/<agent>/<segment>` — five whole
// components with the owner first, because listing and deleting are PREFIX operations inside one owner. The
// fold between the two is here, and it is the design rather than a detail:
//
//     sessions/20261018T221415-ab12/run-20261018T222415/root/trace/history-1.jsonl
//  -> <owner>/20261018T221415-ab12/run-20261018T222415/root/history-1.jsonl
//
// TWO OF THE KEY'S LEVELS HAVE NO SLOT. The `sessions` literal carries nothing (a run outside `.loom/` has
// no session at all, and the slot then says `-`), and every segment sits in an agent's `trace/`, so that
// folder carries nothing either. What does carry something is the agent's OWN path, which may be several
// levels (`root`, `root/agents/homepage`, `root/compact/2`): a route component may not contain `/`, so the
// levels are joined with `~` — the one character loom's folder naming cannot produce (`loom/layout.ts`
// `segment()` maps every other character to `_`) — which is what makes the fold REVERSIBLE rather than
// merely convenient, and `list` unfolds it so that it answers in the same space it was handed keys in.
//
// TWO DIFFERENT SEGMENTS MUST NEVER BECOME ONE OBJECT, so a key that is not one of these shapes is REFUSED
// rather than folded into a neighbour: the fold walks the key with the agent grammar
// (`segments.ts` `isAgentDir`) and gives up when it does not find an agent path, and the agent's levels are
// joined with a character no level can contain. The bug this is written against is the one found while
// building the seam: a store keyed on the run-relative path alone silently overwrites one run's archive with
// the next one's.
import { join } from "@std/path";
import { isAgentDir, mayUpload } from "./segments.ts";
import { consentOf, type Sink, SinkRefusal } from "./trace_upload.ts";

/** The folder loom keeps a workdir's own configuration in, as `providers/config.ts` spells it. */
const LOOM_DIR = ".loom";

/**
 * THE MACHINE'S CREDENTIAL, AND THE ONE PATH IT LIVES AT.
 *
 * It is `loombot/account.ts`'s `accountPathOf` — the same file, the same name, the same 0600 bytes — read here
 * for the reason it exists: a machine that can reach the account service has exactly one credential, and a
 * second one read from a second place would be a second answer to "who is this machine". The path is
 * asserted in `tests/trace_sink_test.ts`, so the two files cannot drift apart in silence.
 */
export const CREDENTIAL_FILE = "account.json";

export function credentialPathOf(workdir: string): string {
  return join(workdir.replace(/[/]+$/, ""), LOOM_DIR, CREDENTIAL_FILE);
}

/**
 * WHAT A MACHINE NEEDS TO SEND ANYTHING, WHICH IS THE WHOLE OF ITS CREDENTIAL.
 *
 * `owner` is the NAME the bytes are filed under, and it is one of the machine's own two: the account when
 * the credential names one, the device id when it does not. Both are accepted by the route, which is why
 * the choice can be made here — and neither is a guess, because the fallback is only reached when the file
 * says who this machine is and not which account it answers to.
 */
export interface MachineCredential {
  /** The account service this machine signed into: the base of every URL, no trailing slash. */
  readonly origin: string;
  /** The account, else the device id — the first component of every key this sink writes. */
  readonly owner: string;
  /** The sealed device session, which is the whole of the credential: `Authorization: Bearer <this>`. */
  readonly session: string;
}

/**
 * READ THIS WORKDIR'S CREDENTIAL, or answer null. Null covers every way there is not one: absent, unreadable,
 * half-written, not JSON, missing a field, or naming an origin that is not an http(s) service. All of them
 * mean the same thing to a caller — this machine cannot reach a trace store — so all of them are one answer,
 * and none of them throws.
 *
 * SYNC, AND DELIBERATELY. `consentOf` (`trace_upload.ts`) is sync for the same reason, and it is asked
 * first: a sink is constructed where an agent is constructed, which is not an async place.
 */
export function credentialOf(workdir: string): MachineCredential | null {
  let text: string;
  try {
    text = Deno.readTextFileSync(credentialPathOf(workdir));
  } catch {
    return null; // no file, no permission, or a write caught mid-rename: no credential, every time.
  }
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  const origin = typeof raw.origin === "string" ? raw.origin.replace(/[/]+$/, "") : "";
  if (!/^https?:\/\/[^\s/]+/.test(origin)) return null;
  const deviceId = typeof raw.deviceId === "string" ? raw.deviceId.trim() : "";
  const session = typeof raw.session === "string" ? raw.session.trim() : "";
  if (deviceId === "" || session === "") return null;
  const account = typeof raw.account === "string" ? raw.account.trim() : "";
  return { origin, owner: account === "" ? deviceId : account, session };
}

/** `sessions/` — `.loom`'s own level between the workdir and a session, which the route has no slot for. */
const SESSIONS = "sessions";
/** The folder every segment of an agent sits in (`layout.ts`): implied by being a segment at all. */
const TRACE = "trace";
/** The character an agent's own path is joined with inside one route component. See the banner. */
const AGENT_JOIN = "~";
/** What stands in the session slot for a run that is not under a session folder at all. */
const NO_SESSION = "-";

/**
 * WHERE AN AGENT'S PATH BEGINS in a list of key components, or -1.
 *
 * It is the first index whose remainder is an agent folder by `segments.ts`'s OWN grammar — `root`, then any
 * number of `<agents|compact|worker>/<name>` steps — so this is the same rule that decided the path was a
 * segment in the first place, asked of a shorter list. The index is at least 1: an agent folder is always
 * inside a run folder, because that is what the run folder is for.
 */
function agentStart(parts: readonly string[]): number {
  for (let i = 1; i < parts.length; i++) {
    if (isAgentDir(parts.slice(i).join("/"))) return i;
  }
  return -1;
}

/**
 * THE SESSION AND RUN SLOTS FOR A RUN'S OWN PATH UNDER `.loom`, or null when it is not one of the two shapes
 * `keyOf` produces: `sessions/<session>/<run>` and `<run>` on its own (a run kept outside `.loom/`, beside a
 * `--session` file, is named under the key by its own folder name).
 */
function slotsOf(runRel: readonly string[]): { session: string; run: string } | null {
  if (runRel.length === 1) return { session: NO_SESSION, run: runRel[0] };
  if (runRel.length === 3 && runRel[0] === SESSIONS) {
    return { session: runRel[1], run: runRel[2] };
  }
  return null;
}

/**
 * THE FOLD: a workdir-relative key as the route's `<owner>/<session>/<run>/<agent>/<segment>`, or null when
 * the key is not a segment's key.
 *
 * THE STORAGE SUFFIX RIDES ON THE SEGMENT COMPONENT, unchanged (2026-11-29): a segment is stored gzipped and
 * its key's last component ends `.gz` (`trace_gzip.ts`), so the route's fifth component is `history-1.jsonl.gz`.
 * It is not stripped here and not added here — the fold is a rename of the path, and the encoding is part of
 * what is stored, so `put`, `get`, `delete` and `list` all address the one key and `loomKeyOf` unfolds it back
 * to the same string `put` was handed. A listing whose keys did not round-trip would make every `get` of a
 * listed key a 404.
 *
 * Null is a REFUSAL and not a fallback. A key this cannot name is a key whose object would land somewhere
 * else, and the one thing a store keyed on paths may never do is put two segments in one object.
 */
export function routeKeyOf(key: string, owner: string): string | null {
  const parts = key.split("/");
  // A segment key ends `<agent>/trace/<name>`: the file, the folder it is in, and then the agent.
  if (parts.length < 4 || parts[parts.length - 2] !== TRACE) return null;
  const name = parts[parts.length - 1];
  if (name === "") return null;
  const body = parts.slice(0, -2);
  const at = agentStart(body);
  if (at < 0) return null;
  const slots = slotsOf(body.slice(0, at));
  if (slots === null) return null;
  return [owner, slots.session, slots.run, body.slice(at).join(AGENT_JOIN), name].join("/");
}
/** The session-level object's own name: the word the page tests a key's LAST component for (`isNameObject`). */
const NAME_FILE = "session.json";

/**
 * THE SESSION-LEVEL OBJECT'S ROUTE KEY: `<owner>/<session>/session.json`, or null when the key is not one.
 *
 * IT IS THREE COMPONENTS AND NOT FIVE, on purpose: a session's name is not a file of any run, and the store
 * holds it under the session's OWN prefix (`page.ts` `sessionNameIn` reads `<owner>/<session>/session.json`).
 * The seams' two spaces fold the same way for either shape — `<owner>` first, then whole components — so the
 * verb that sends it is the one `put` already had.
 *
 * THE `<machine>` LEVEL IS OMITTED, and that is a decision this function makes rather than a level it forgot:
 * the page's path is `<owner>/[<machine>/]<session>/session.json`, where `machine` exists for keys that NAME
 * the device that uploaded them (`page.ts` `archivedSessions` reads a second component only when it is one of
 * this account's device ids). Loom's keys name no device — the `<owner>` component already IS the machine's
 * name, the account it is bound to or its own device id (`credentialOf`) — so filling a machine level would
 * put the name object under `<owner>/<device>/<session>/` while every segment of that session sits under
 * `<owner>/<session>/<run>/`. The page would then group the name beside the runs instead of above them and
 * the row would read `(unnamed)` again: a level filled where the read side has none is worse than an empty one.
 */
export function nameRouteKeyOf(key: string, owner: string): string | null {
  const parts = key.split("/");
  if (parts.length !== 3 || parts[0] !== SESSIONS || parts[2] !== NAME_FILE) return null;
  if (parts[1] === "") return null;
  return [owner, parts[1], NAME_FILE].join("/");
}

/**
 * THE UNFOLD, WHICH IS WHAT MAKES `list` HONEST: a route key back into the space the seam's own keys are in,
 * so that a listing answers with the same strings `put` was handed. Null for anything that is not exactly
 * `<owner>/<session>/<run>/<agent>/<segment>` under this machine's owner.
 *
 * A `.gz` SEGMENT COMES BACK WITH ITS SUFFIX, because that is the key it was put under: the suffix is part of
 * the stored object's name and not a transport detail, so a caller that lists a run and then reads every key
 * gets the bytes it stored, and a delete loop deletes what it listed.
 */
export function loomKeyOf(routeKey: string, owner: string): string | null {
  const parts = routeKey.split("/");
  if (parts.length !== 5 || parts[0] !== owner) return null;
  const [session, run, agent, name] = [parts[1], parts[2], parts[3], parts[4]];
  if (session === "" || run === "" || agent === "" || name === "") return null;
  const under = session === NO_SESSION ? run : SESSIONS + "/" + session + "/" + run;
  return under + "/" + agent.split(AGENT_JOIN).join("/") + "/" + TRACE + "/" + name;
}

/**
 * THE FOLD, ASKED OF A PREFIX rather than a whole key: what a caller listing `sessions/<s>/` means.
 *
 * A prefix names whole components and stops anywhere, so this answers as far as the components go. The
 * `trace` level is dropped when the prefix stops at it — `<agent>/trace/` and `<agent>/` name the same
 * objects — and the same levels as the fold carry nothing, so `<owner>/` and `<owner>/<session>/` are what
 * `sessions/` and `sessions/<s>/` mean.
 *
 * WHAT IT CANNOT PLACE IS CARRIED THROUGH VERBATIM, which is safe rather than clever: a prefix that stops
 * where no agent path begins — above a run, or naming a whole key, where the level it stops at is the
 * segment NAME and not an agent at all — becomes a prefix no key of the store's starts with, so the answer
 * is an empty listing rather than somebody else's keys.
 *
 * ONE KEY IS `get`'s BUSINESS AND NOT A NARROW LISTING, and this is the STORE's rule rather than this
 * file's: the prefix a route is asked with always ends at a component boundary (`prefixOf` in
 * `traces.ts` appends the slash), so an object is never "under" a prefix that names it exactly. A caller
 * that wants one segment reads it.
 */
export function routePrefixOf(prefix: string, owner: string): string {
  const parts: string[] = [];
  for (const part of prefix.split("/")) {
    if (part !== "") parts.push(part);
  }
  if (parts.length > 0 && parts[parts.length - 1] === TRACE) parts.pop();
  if (parts.length === 0) return owner + "/";
  const at = agentStart(parts);
  if (at >= 0) {
    const slots = slotsOf(parts.slice(0, at));
    if (slots !== null) {
      const agent = parts.slice(at).join(AGENT_JOIN);
      if (agent !== "") return [owner, slots.session, slots.run, agent].join("/") + "/";
    }
  }
  const above = parts[0] === SESSIONS ? parts.slice(1) : parts;
  return owner + "/" + (above.length > 0 ? above.join("/") + "/" : "");
}

/** Percent-encode each component, so a stray character cannot restructure a path. The route checks names. */
function urlPath(folded: string): string {
  return folded.split("/").map(encodeURIComponent).join("/");
}

export interface TraceSinkDeps {
  /** The fetch to use. Injected by tests; in a run it is the process's own. */
  readonly fetch?: typeof fetch;
}

/**
 * THE SINK FOR A WORKDIR: `undefined` unless uploads are ON here, and a sink that refuses BY NAME when they
 * are on and this machine holds no usable credential.
 *
 * THE ORDER IS THE PROMISE. Consent is read FIRST and nothing else is opened if it says no — not the
 * credential, not a socket — so "with consent off nothing happens" is a property of this function's first
 * three lines rather than a promise in a comment. A consent record that cannot be parsed is OFF (it is
 * caught here, because a sink is constructed on a path where a throw would cost a run).
 */
export function traceSinkFor(workdir: string, deps: TraceSinkDeps = {}): Sink | undefined {
  let on: boolean;
  try {
    on = mayUpload(consentOf(workdir));
  } catch {
    on = false; // a record nobody can read is not a consent, and a run must not die of one.
  }
  if (!on) return undefined;
  return new AccountTraceSink({
    workdir,
    credential: credentialOf(workdir),
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
  });
}

/**
 * THE FOUR VERBS, OVER HTTP, ON THIS MACHINE'S DEVICE SESSION.
 *
 * A SINK WITH NO CREDENTIAL IS STILL A SINK: every verb refuses with `SinkRefusal("no-credential")`, which
 * `captureSegment` reports as the outcome `no-credential`, and NOTHING IS LOOKED UP OR CONNECTED TO — the
 * refusal is decided from the file that was not there when this sink was built. A machine that has not been
 * paired therefore sends nothing and says why, which is the state the card asks to be named rather than
 * guessed at.
 *
 * `calls` COUNTS EVERY VERB THAT REACHED THE NETWORK, and it is what makes a test able to tell "refused"
 * from "never asked": a refused verb and a verb nothing called both leave it at 0.
 */
export class AccountTraceSink implements Sink {
  /** Verbs that reached the network. See the class. */
  calls = 0;
  readonly #workdir: string;
  readonly #credential: MachineCredential | null;
  readonly #fetch: typeof fetch;

  constructor(o: { workdir: string; credential: MachineCredential | null; fetch?: typeof fetch }) {
    this.#workdir = o.workdir;
    this.#credential = o.credential;
    this.#fetch = o.fetch ?? fetch;
  }

  /** This sink's workdir, for a caller assembling a message about it. */
  get workdir(): string {
    return this.#workdir;
  }

  /** The credential, or the refusal that stands in its place. Asked FIRST by every verb. */
  #usable(): MachineCredential {
    if (this.#credential === null) {
      throw new SinkRefusal(
        "no-credential",
        credentialPathOf(this.#workdir) +
          " holds no usable device session, so this machine cannot reach the account service and " +
          "nothing was sent",
      );
    }
    return this.#credential;
  }

  /**
   * THE KEY AS A ROUTE, or a refusal BY NAME (`SinkRefusal`). One place, because `put`, `get` and `delete`
   * all address the same key and a fold that differed between them would put bytes somewhere the probe
   * could not read them back from.
   *
   * `unnameable-key` AND NOT A PLAIN THROW, which is what this was: `captureSegment` reports a plain throw
   * as `failed`, so a run whose folder shape no route can name logged the same word as a store that was
   * down — a bug in loom, rather than the shape of the run.
   */
  #fold(key: string, owner: string): string {
    // TWO SHAPES ARE NAMEABLE, and the second is the session's OWN object rather than a file of a run: a
    // segment (`routeKeyOf`) or the name file under the session level (`nameRouteKeyOf`). Both fold to
    // `<owner>/...`, so `put`, `get` and `delete` address either by the one path they already build.
    const folded = routeKeyOf(key, owner) ?? nameRouteKeyOf(key, owner);
    if (folded !== null) return folded;
    throw new SinkRefusal(
      "unnameable-key",
      key +
        " is not a segment key this transport can name, nor a session's name object, so this run's " +
        "folder shape has no route to the store and nothing was sent",
    );
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    const credential = this.#usable();
    await this.#ask(
      credential,
      "PUT",
      "/apis/traces/" + urlPath(this.#fold(key, credential.owner)),
      bytes,
    );
  }

  async list(prefix: string): Promise<string[]> {
    const credential = this.#usable();
    const under = routePrefixOf(prefix, credential.owner);
    const keys: string[] = [];
    let cursor: string | null = null;
    for (;;) {
      const query = "?prefix=" + encodeURIComponent(under) +
        (cursor === null ? "" : "&cursor=" + encodeURIComponent(cursor));
      const answer = await this.#ask(credential, "GET", "/apis/traces" + query);
      const page = await answer.json() as {
        readonly keys?: readonly string[];
        readonly truncated?: boolean;
        readonly cursor?: string | null;
      };
      for (const key of page.keys ?? []) {
        const loom = loomKeyOf(key, credential.owner);
        // A key that does not unfold is not one this sink wrote — a person's own bucket, another tool's
        // object — and answering with it would be claiming a key this machine cannot read back.
        if (loom !== null) keys.push(loom);
      }
      // `truncated` comes with the page, because a listing that dropped it would report the first thousand
      // keys as the whole answer — which for a delete loop is the difference between "gone" and "the first
      // thousand are".
      if (page.truncated !== true || typeof page.cursor !== "string" || page.cursor === "") break;
      cursor = page.cursor;
    }
    return keys.sort();
  }

  async get(key: string): Promise<Uint8Array> {
    const credential = this.#usable();
    const folded = this.#fold(key, credential.owner);
    const answer = await this.#ask(
      credential,
      "GET",
      "/apis/traces/" + urlPath(folded),
      undefined,
      [
        404,
      ],
    );
    if (answer.status === 404) {
      // THE CONTRACT'S OWN ERROR, and not an empty object: an absent segment is the answer a probe is
      // looking for, and it must not be readable as one that exists and holds nothing.
      throw new Deno.errors.NotFound("no such segment in the store: " + key);
    }
    return new Uint8Array(await answer.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const credential = this.#usable();
    const folded = this.#fold(key, credential.owner);
    await this.#ask(credential, "DELETE", "/apis/traces/" + urlPath(folded));
  }

  /**
   * One request, with the credential in the header the routes read (`bearer` in `src/http.ts`).
   *
   * `accept` IS THE ONE THING A VERB MAY ADD: a 404 is a failure for a PUT and the ANSWER for a `get` — it
   * is what an absent object looks like — so the verb that asked says which statuses are answers. Without it
   * every non-2xx throws, which is the right default: a store that answered 403 must not be read as a store
   * that answered.
   */
  async #ask(
    credential: MachineCredential,
    method: string,
    path: string,
    body?: Uint8Array,
    accept?: readonly number[],
  ): Promise<Response> {
    this.calls++;
    const answer = await this.#fetch(credential.origin + path, {
      method,
      headers: {
        authorization: "Bearer " + credential.session,
        ...(body === undefined ? {} : { "content-type": "application/octet-stream" }),
      },
      // THE CAST IS THE TYPE'S AND NOT THE BYTES': `Uint8Array` is generic over its backing buffer in
      // Deno's libs, and `BodyInit` wants the ArrayBuffer-backed spelling, so a view the seam handed over
      // (`Deno.readFile`'s, which is what `captureSegment` slices) does not line up without saying so.
      // Copying into a fresh view would type-check too and would double the memory of every segment.
      ...(body === undefined ? {} : { body: body as unknown as BodyInit }),
    });
    // A REFUSAL IS A FAILURE AND NOT AN OUTCOME OF ITS OWN: the seam's `failed` is where a store that
    // answered 403, 503 or 500 lands, and the message quotes what the service itself said so the log line
    // names the route's own reason (`not_your_traces`, `no_object_store`, …).
    if (!answer.ok && !(accept ?? []).includes(answer.status)) throw await refusalOf(answer);
    return answer;
  }
}

/** What the service said, as one message: its status, its error code, and its own sentence. */
async function refusalOf(answer: Response): Promise<Error> {
  let code = "";
  let message = "";
  try {
    const body = await answer.json() as { readonly error?: string; readonly message?: string };
    code = body.error ?? "";
    message = body.message ?? "";
  } catch {
    // Not JSON is still an answer, and the status carries it: a proxy's page is not a reason to lose the
    // number that says what happened.
  }
  const said = (code === "" ? "" : code + ": ") + (message === "" ? "" : message);
  return new Error(
    "the trace store answered " + answer.status + (said === "" ? "" : " — " + said),
  );
}
