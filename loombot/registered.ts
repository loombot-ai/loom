/**
 * REGISTERED APPS: the ones loombot was HANDED rather than found.
 *
 * **This is the ONLY way an app exists, as of 2026-09-24.** It was the second one for a day: `apps.ts`
 * held an `AppStore` that scanned `.loom/apps`, served a file per request and minted a `.player` into the
 * directory, and that whole path is deleted (`tracking:apps-register-themselves`, Xiaohu: "delete the
 * scan") — two answers to "what apps exist" is one too many, and the scanned one had no process behind it.
 * A loom app is an MCP server, and when it starts it registers itself with loombot through the bridge
 * credential its owning agent already has. A directory may still be where the app's SOURCE lives; loombot
 * simply never looks. Xiaohu,
 * 2026-09-24: "Loom app is a special mcp. When the mcp start, it takes the loombot url as input. the loom
 * app mcp will register itself to loombot. This way, loombot does not need to scan the .loom/apps folder.
 * Since it is a mcp, it can be anywhere."
 *
 * Four properties, and every one of them is a decision recorded in that document:
 *
 *  1. **loombot HOLDS THE BYTES** (ruling 1). The assets travel WITH the registration, so the page and the
 *     server that answers it arrive in one act and cannot drift — the failure a registered PATH would
 *     have kept, where a browser reload gets the new UI talking to the old server. It also means loombot's
 *     file-serving surface stays shut: the key space is the manifest's own keys, so there is no `..`, no
 *     realpath-and-under-scope rule and no dotfile hazard in a directory loombot does not own.
 *  2. **AN APP LIVES EXACTLY AS LONG AS ITS MCP** (ruling 2). In memory, nothing on disk, no
 *     last-registration cache: "loombot should remove the app once the app mcp is stopped." Kept assets
 *     with no server is the live-looking page with nothing behind it that ruling 1 exists to prevent.
 *  3. **TWO AGENTS MAY REGISTER ONE NAME** (ruling 4), so a registration is keyed by the pair (owner,
 *     name) and the URL segment carries the agent when the owner is not the root — see `servedId`.
 *  4. **THE REFINE LOOP IS BOTH HALVES** (ruling 3): "do both restart and push new assets". A restart
 *     re-registers and a running app can `register` again, and either way the swap is ATOMIC. `version`
 *     moves ONLY WHEN THE BYTES DO (2026-10-25, card t20261025-051703-9964): it is what tells an open page
 *     it is looking at old bytes, so a re-registration of the same bytes must leave it alone — see
 *     `register`, where the whole argument is.
 *
 * What is NOT here, deliberately: any notion of where the app's files live, what they are called, or how
 * many of them make an app. "It's the MCP's business" (ruling 5) — loom holds what it was handed.
 */
import { createHash } from "node:crypto";

import { badAppName, badFileName, checkTitle, contentType } from "./apps.ts";
import { sameSecret } from "./auth.ts";
import type { AppCaller, AppLayer, AppRegistered, AppRegistration } from "../loom/worker/types.ts";

/**
 * WHY `given` is or is not this registration's credential - the comparison `samePlayer` and `samePage` make,
 * answered as the WAY it failed instead of only yes or no.
 *
 * Added 2026-10-09 for board card t20261009-213743-5340: a refusal that reports `mismatch` and a refusal
 * that reports `no-registration` are DIFFERENT findings - the first says a token was compared and was not
 * this app's, the second says no token was ever compared against anything - and the app socket's routes
 * record which one happened (`loombot/admissions.ts`). The words live here, once, beside the comparison that
 * produces them, so the server's account of a refusal and a test's report of it cannot drift apart.
 */
export type CredentialVerdict =
  | "match"
  | "no-credential"
  | "no-registration"
  | "unminted"
  | "mismatch";

/**
 * THE CAP IS A STOPGAP WITH A NUMBER IN IT, not a principle, and the number moved on 2026-10-02.
 *
 * Why there is one at all: the bytes travel INSIDE the registration (ruling 1), so a registered app holds its
 * whole self in loombot's memory for as long as its server lives. 64 files and 2 MiB measured about 190x the
 * largest app that shipped (the two library examples are 7.7 KB and 10.9 KB of browser assets), which made it a
 * guard rail rather than a limit — until a REAL app arrived and was refused: the spelling-bee practice app is
 * 107 files and 5.0 MB (5 pages, 14 ES modules, 107 JSON word files). The numbers below are roughly 3x that app
 * on both axes.
 *
 * WHAT IT COSTS, measured rather than assumed: the registration is ONE JSON POST carrying text or base64, so an
 * app at this cap is about 21 MB on the wire and in the posting process; loombot keeps the decoded bytes per app
 * for the app's life; hashing measures ~1.5 ms per 2 MiB, so ~12 ms per registration here. Past the cap the
 * REGISTER CALL STILL FAILS, naming both limits and the actual total, because half an app is exactly the
 * live-looking page with nothing behind it that ruling 1 exists to prevent.
 *
 * **AND THE DURABLE ANSWER IS NOT THIS NUMBER: IT IS THE CHANNEL AN APP ALREADY HAS.** A registration is for
 * THE PAGE'S CODE, which is small — the two library examples are 7.7 KB and 10.9 KB — and code is what has a
 * contract worth freezing: the bytes a browser loads are the artifact whose server is running, so the page and
 * the server cannot drift. DATA HAS NO SUCH CONTRACT (a word list edited by hand is normal), so data belongs in
 * the app's own directory, where the page asks for it over the player socket and the app reads and answers —
 * which is what `file-viewer` does with a file's bytes today. THAT NEEDS NO PORT, NO CACHE, NO MANIFEST, AND NO
 * CHANGE HERE.
 *
 * (The manifest design this comment used to name — `tracking:app-assets-on-demand`, loombot pulling files through
 * with a bounded cache and a hash manifest — STOPPED BEING THE PLAN once the channel turned out to be enough: it
 * adds a cache, a manifest and a fetch path to buy a property the channel already has. Xiaohu, 2026-10-20: the
 * wish is 简化不是复杂化.)
 */
export const MAX_APP_FILES = 256;
export const MAX_APP_BYTES = 16 * 1024 * 1024;
/** Whether two manifests hold the same files with the same bytes — what makes a re-register a RENAME. */
function sameFiles(a: Map<string, Uint8Array>, b: Map<string, Uint8Array>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, x] of a) {
    const y = b.get(k);
    if (!y || y.byteLength !== x.byteLength) return false;
    for (let i = 0; i < x.byteLength; i++) if (x[i] !== y[i]) return false;
  }
  return true;
}

/**
 * THE APP'S OWN ETAG: the identity of a registration's BYTES, quoted like the per-file tags are.
 *
 * A SECOND identity beside `version` (card t20261025-201529-5968). The version says "the bytes moved" only
 * WITHIN one life of loombot: it counts up from 1 at registration and loombot keeps no memory across a restart
 * (ruling 2), so a restart that arrives with CHANGED bytes resets the count below where an open page's frame
 * is standing — the direction then lies, and a page that reloads on an upward move strands the frame on the
 * old bytes. So the strip carries the bytes' identity and the page compares THAT, whatever the version does:
 * the tag is a pure function of the manifest, so equal bytes give an equal tag across lives (a restart that
 * touched nothing reloads nothing) and changed bytes give a different one (a restart that changed something
 * reloads whatever the count did).
 *
 * WHY A CRYPTOGRAPHIC HASH — the same answer `etagOf` gives below: a collision here is a frame that misses
 * a real change, the stale frame this card is about, and it would be silent. SHA-256 makes it 2^128-work.
 *
 * WHY SYNCHRONOUS, and so computed AT REGISTRATION rather than on first ask like `etagOf`: the strip's
 * answer is built synchronously (`routes.ts` `appEntries` — the nudge compares the serialized bytes, and
 * making it a promise would reach the 250ms push loop), and `register` is synchronous on purpose — every
 * check before the one `set`. A sync digest fits both: no await, nothing interleaves, and the ~12 ms per
 * registration the cap comment already budgets is paid once per registration — a publish or a refine, a
 * human-scale event, not a hot path. `node:crypto` rather than `crypto.subtle` for the same reason
 * `loom/shown.ts` hashes with it: the caller is synchronous and `subtle` is not.
 *
 * THE FRAMING IS UNAMBIGUOUS: name, NUL, bytes, per file, names in sorted order. A name cannot hold a NUL
 * (`badAppName` refuses one), so no boundary in the stream can be forged by moving bytes between files.
 */
function appEtagOf(files: Map<string, Uint8Array>): string {
  const hash = createHash("sha256");
  for (const name of [...files.keys()].sort()) {
    hash.update(name, "utf8").update("\x00");
    hash.update(files.get(name)!);
    hash.update("\x01");
  }
  return '"' + hash.digest("hex") + '"';
}

/** One app as loombot holds it. `files` is the whole app; there is no path to fall back to. */
interface Registration {
  /** The URL segment: `<name>` for the root's app, `<name>@<agent>` for a sub-agent's. */
  id: string;
  /** What the app called itself: its id (bar the owner suffix) and its URL segment. */
  name: string;
  /** What a human reads in the strip when it is set (checkTitle); the name when it is not. */
  title?: string;
  /** The owning worker's id, and its name. Ownership, not decoration: only this owner can replace it. */
  owner: string;
  agent: string;
  /** The MCP server that registered it — the thing whose stopping takes it away. */
  server: string;
  /**
   * 1 on the first registration, and +1 ONLY when the bytes change: it is the number of the app's ASSETS,
   * not of its registrations (`register` below says why, card t20261025-051703-9964).
   */
  version: number;
  /**
   * THE BYTES' IDENTITY (`appEtagOf` below), quoted like the per-file tags: what the strip carries so a
   * page can tell "the bytes moved" from "the version moved" (card t20261025-201529-5968). Equal across a
   * restart iff the bytes are equal — the property `version` has only within one life of loombot.
   */
  etag: string;
  /**
   * HOW MANY TIMES THIS APP HAS ASKED TO BE REVEALED — a serial, not a boolean, and loombot never clears it.
   *
   * A boolean would need consuming, and the only honest consumer is a BROWSER: two pages open on one
   * session both have to be told, and "whoever asked first" is not a rule anyone could reason about. So
   * this only ever counts up, and a page acts on the COUNT MOVING since it last looked (`drawTabs` in
   * `web.ts`) — which is also what keeps a stale reveal from opening a panel on a page loaded an hour later.
   */
  reveal: number;
  files: Map<string, Uint8Array>;
  /** The player credential, minted here and never written to disk. */
  player: string;
  /**
   * **THE PAGE TOKEN IS DELETED, AND THIS IS WHERE ITS FIELD WAS** (card t20261024-022904-fb60): it existed
   * to admit a page's SOCKET, and a page has no socket. A page's data is `POST __event` under its own
   * address, carried by the session cookie like every other request a browser makes — on the machine's own
   * origin directly, and at the edge by the service worker. `player` above is the only credential this
   * process mints, and `verdict` compares one thing.
   */
  at: number;
}

/** The bytes of one file, plus what to serve it as. */
interface RegisteredFile {
  bytes: Uint8Array;
  type: string;
  /** The strong ETag of `bytes`, quoted and ready for the header — see `etagOf`. */
  etag: Promise<string>;
}

/**
 * THE ETAG IS A SHA-256 OF THE BYTES, computed LAZILY on the first request and memoised per byte array.
 *
 * Why the bytes and not `version`: the refine loop republishes the WHOLE app to change one file, and a
 * version ETag would invalidate the 13 modules and 107 JSON files that did not change along with the one
 * that did. Keyed on content, an unchanged file keeps its ETag across a republish and answers 304; only
 * what changed is downloaded again.
 *
 * Why lazy: `crypto.subtle.digest` is async and `register()` is synchronous on purpose (all-or-nothing,
 * one `set`). Hashing on first request keeps that, and costs nothing for a file nobody asks for. The memo
 * is a WeakMap on the Uint8Array the registration holds, so it lives exactly as long as the registration
 * does; a replacement brings new arrays and so hashes again, which is correct and cheap (2 MiB cap). The
 * PROMISE is memoised, so two concurrent first requests hash once.
 *
 * Why a cryptographic hash rather than a fast one: a collision here is a STALE 304 — the browser keeps
 * the old app.js against the new channel, the drift ruling 1 forbids — and it would be silent. With
 * SHA-256 that needs a 2^128-work collision; with a 32- or 64-bit non-crypto hash plus length it is a
 * birthday problem over every republish of every file, small but not zero, and nothing would notice. The
 * price is one async digest per file per registration: measured 1.5 ms for 2 MiB, the whole cap.
 */
const ETAGS = new WeakMap<Uint8Array, Promise<string>>();

export function etagOf(bytes: Uint8Array): Promise<string> {
  let tag = ETAGS.get(bytes);
  if (!tag) {
    tag = crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>).then((d) =>
      '"' + [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("") + '"'
    );
    ETAGS.set(bytes, tag);
  }
  return tag;
}

/**
 * The URL segment one registration is served under.
 *
 * The ROOT agent's app keeps its bare name, because that is every app a human will ever click and it is
 * the same URL a scanned directory has. A SUB-AGENT's carries the agent, which is what makes ruling 4
 * implementable rather than a silent cross-wire: two agents may register `tally`, and if both were served
 * at one path one of them would be answering with the other's bytes. A worker name is unique among living
 * workers (`Rollout.spawn` refuses a clash), so this cannot collide, and it does not depend on WHO
 * REGISTERED FIRST — an ordering-dependent id would change under a restart, which is the one thing a
 * bookmark and the panel's remembered tab cannot survive.
 */
export function servedId(who: AppCaller, name: string): string {
  return who.root ? name : name + "@" + who.agent;
}

/** UTF-8 for a text asset, the decoded bytes for a `{base64}` one. Throws on base64 that is not. */
function toBytes(file: string, value: unknown): Uint8Array {
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (
    value && typeof value === "object" && typeof (value as { base64?: unknown }).base64 === "string"
  ) {
    const b64 = (value as { base64: string }).base64;
    try {
      const raw = atob(b64);
      const out = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
      return out;
    } catch {
      throw new Error(file + ": base64 that is not base64");
    }
  }
  throw new Error(
    file + ": an asset is a string (UTF-8 text) or {base64}, not " + typeof value,
  );
}

/**
 * A fresh player credential: 32 hex characters from `crypto.getRandomValues`.
 *
 * 16 bytes — 128 bits — from the CSPRNG rather than `Math.random`, which is seeded predictably and is the
 * classic way a secret turns out to be guessable. Hex rather than base64url because the value is handed
 * back to an app that puts it in a URL query and logs it: no percent encoding, no `+` or `/` to argue with
 * a parser about, and no case to normalise.
 *
 * **It is never written down.** This lived in `apps.ts` beside a `.player` file at mode 0600 until
 * 2026-09-24, and the file was the compromise the design named out loud: anything that could READ the
 * session's agent could play the app. Minted here, it exists in this process and in the registration
 * response,
 * and it goes when the app does.
 */
function newPlayerToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A fresh PAGE token: the same 16 bytes from the same CSPRNG as a player credential, for a different
 * participant.
 *
 * One generator, two uses, and the two NAMES are the point rather than tidiness — a page token and a player
 * token are minted identically and MEAN different things: one is the app's own server connecting, the other
 * is a browser showing its page. A function called `newToken` would invite the day someone hands one out for
 * the other, and the route reads which one it was given from the PARAMETER, so the two never meet.
 */
// THE PAGE TOKEN'S GENERATOR IS DELETED WITH THE TOKEN (card t20261024-022904-fb60): one credential is
// minted now, the player's, and a page's requests carry the session cookie like any other browser request.

/**
 * Every registered app in this process, by SESSION.
 *
 * ONE instance per loombot, held by the `Registry` — because the two things that need it are the session
 * (which hands its bridge the layer) and the routes (which serve the bytes), and a second instance would
 * mean an app that registered and a tab strip that never heard about it.
 */
/**
 * WHAT THE ROUTES KNOW ABOUT AN APP'S OWN SOCKET, and the reason this file can answer "is that
 * registration a corpse?" without knowing what a WebSocket is.
 *
 * Installed by `serveRegistry` the way `onReplaced` and `listenOn` are, and for the same reason: the peer
 * sets are the ROUTES' bookkeeping (`loombot/app_channel.ts`), and a second copy of "who is connected" here
 * would be a second thing that can disagree with reality. Absent, this file simply never finds a corpse
 * and nothing is reaped — which is the honest answer for a loombot with no socket layer (a test, a script).
 *
 * TWO ANSWERS RATHER THAN ONE, because "no socket right now" is not the same fact as "its server died":
 *
 *   `live`        whether a server is on this app's channel NOW.
 *   `wentAwayAt`  WHEN the last one closed, or undefined while one is connected (and for an app whose
 *                 server has never dialled in). That timestamp is what makes the reap safe: it is
 *                 evidence that a server EXISTED and then went, which is the only shape of app that may
 *                 have its name taken from it.
 */
export interface AppChannels {
  live(sessionId: string, id: string): boolean;
  wentAwayAt(sessionId: string, id: string): number | undefined;
}

export class RegisteredApps {
  /** session id -> served id -> registration. */
  #byWs = new Map<string, Map<string, Registration>>();

  /**
   * THE APP'S OWN SOCKET, as the routes see it — see `AppChannels`. Installed once, at `serveRegistry`.
   */
  channels?: AppChannels;
  /** `host:port`, learned when the server binds: an app is TOLD its URLs, so loombot must know its own. */
  #origin = "";

  /**
   * What an app pushed NEW ASSETS: called on a replacement, never on a first registration.
   *
   * A hook rather than a call into the routes, because this file must not know what a WebSocket is —
   * `serve.ts` owns the peer sets and installs this to tell every open page (ruling 3: an open page is
   * TOLD, not left stale).
   */
  onReplaced?: (sessionId: string, reg: Registration) => void;

  /**
   * Where this loombot answers, from `serveRegistry` once the port is real.
   *
   * A WILDCARD BIND IS NOT AN ADDRESS. `loombot --host 0.0.0.0` is "listen everywhere", and handing an app
   * `ws://0.0.0.0:<port>` would make it dial a host that means nothing to a client. The caller is always
   * local — an app MCP is spawned by the harness in the session loombot itself opened — so loopback is both
   * correct and the narrowest thing that works.
   */
  listenOn(hostname: string, port: number): void {
    const host = !hostname || hostname === "0.0.0.0" || hostname === "::" || hostname === "[::]"
      ? "127.0.0.1"
      : hostname;
    this.#origin = host + ":" + port;
  }

  /** `host:port` — what every URL handed back is built from. Empty until the server has bound. */
  get origin(): string {
    return this.#origin;
  }

  /**
   * The `AppLayer` one Session installs on its bridge.
   *
   * The session is CLOSED OVER rather than being a field in the request (ruling 3 of the design doc:
   * "the workspace whose SESSION that worker belongs to — a fact loombot holds, never a field in the
   * request, so there is nothing for a caller to get wrong or to lie about"). The id is not derivable by
   * an agent anyway: it is a slug of the last path segment with a collision suffix.
   */
  layerFor(sessionId: string): AppLayer {
    return {
      register: (reg, who) => Promise.resolve(this.register(sessionId, reg, who)),
      unregister: (name, who) => Promise.resolve(this.unregister(sessionId, name, who)),
      serverGone: (who) => Promise.resolve(this.serverGone(sessionId, who)),
    };
  }

  /**
   * Take an app's bytes and answer with everything it could not have known.
   *
   * SYNCHRONOUS and all-or-nothing: every check runs before anything is stored, so a refusal leaves the
   * previous version of the app serving exactly as it was. That is the whole reason the swap is a single
   * `set` at the end.
   */
  register(sessionId: string, reg: AppRegistration, who: AppCaller): AppRegistered {
    const name = String(reg.name ?? "").trim();
    const bad = badAppName(name);
    if (bad) throw new Error("cannot register this app: " + bad);
    // AN APP IS AN MCP SERVER. A call carrying an agent's own bridge token (repl code, posting this route
    // by hand) has no process whose stopping could take the app away, and ruling 2 is that an app lives
    // exactly as long as its MCP — so there is nothing honest to do with it.
    if (!who.server) {
      throw new Error(
        'cannot register app "' + name +
          '": a loom app IS an MCP server, and this call came from an ' +
          "agent's own repl rather than from a server's bridge credential. Nothing would take the app " +
          "away again, because there would be no process whose stopping means it is gone. Start it with " +
          'startWorker.mcp("' + name + '", ...) and let the server register itself.',
      );
    }
    const files = new Map<string, Uint8Array>();
    let bytes = 0;
    for (const [file, value] of Object.entries(reg.files ?? {})) {
      const badFile = badFileName(file);
      if (badFile) throw new Error('cannot register app "' + name + '": ' + file + ": " + badFile);
      const b = toBytes(file, value);
      bytes += b.byteLength;
      files.set(file, b);
    }
    // THE CAP, refused with both limits and the actual total — see MAX_APP_FILES.
    if (files.size > MAX_APP_FILES || bytes > MAX_APP_BYTES) {
      throw new Error(
        'cannot register app "' + name + '": ' + files.size + " files, " + bytes +
          " bytes. The limit is " + MAX_APP_FILES + " files and " + MAX_APP_BYTES +
          " bytes (" + MAX_APP_BYTES / (1024 * 1024) +
          " MiB) per registration, and NOTHING was registered — half an app is a page with " +
          "nothing behind it. IF THE FILES THAT FILLED THIS ARE DATA, THEY ARE IN THE WRONG PLACE: leave them " +
          "in the app's own directory and let the page ask for them over the channel — that is what `file-viewer` " +
          "does with a file's bytes today, and it needs no port, no cache and no change here. Raising this " +
          "number is not the fix and is not the plan.",
      );
    }
    if (files.size === 0) {
      throw new Error(
        'cannot register app "' + name +
          '": no files. A registration is the WHOLE app — loombot holds the ' +
          "bytes, so an empty manifest is an app with no page.",
      );
    }
    // `index.html` is loombot's ROUTE contract, not a layout convention: it is what `/session/<id>/app/<name>/`
    // serves, so without it the tab opens onto a 404 and the human has nothing to go on. Which OTHER files
    // an app is made of is the MCP's business (ruling 5) and loombot never asks.
    if (!files.has("index.html")) {
      throw new Error(
        'cannot register app "' + name +
          '": no index.html, which is the file the page loads. Got: ' +
          [...files.keys()].join(", "),
      );
    }
    const title = checkTitle(name, reg.title);
    const id = servedId(who, name);
    const mine = this.#byWs.get(sessionId) ?? new Map<string, Registration>();
    const had = mine.get(id);
    // ONE SERVER PER APP ID. A replacement is the same owner AND the same server registering again — the
    // refine loop, either half of it. A DIFFERENT server of the same agent under one name is a mistake
    // worth naming: it would take over a page whose channel is somewhere else, and the socket would then
    // answer with the wrong app's rules.
    //
    // **UNLESS THE HOLDER IS A CORPSE** (card t20261026-194612-b639). A restart is a person waiting for a
    // tab, and the registration a SIGTERM'd server left behind has no channel for anyone to answer on — so
    // the "wrong app's rules" hazard below is not merely small, it is absent: there is no page being
    // answered at all. `corpse` is narrow on purpose (its own doc has the three conditions), and a LIVE
    // server's registration still refuses this, which is what keeps the sentence worth reading.
    //
    // A TAKEOVER IS A REPLACEMENT AND NOTHING ELSE: the version (moved only by the bytes), the etag, the
    // player credential and the reveal count all carry forward below, exactly as they do for the same
    // server re-registering. A takeover that began as a first registration would reset the version to 1,
    // reload every open page for nothing, and hand the app a credential no page has — the row this call
    // would then be serving is a freshly minted one over bytes that never changed.
    if (had && had.owner !== who.worker) {
      throw new Error(
        'cannot register app "' + name + '": it is already registered by agent "' + had.agent +
          '". An app is keyed by its owner and its name, and this name under this owner is not yours ' +
          "to take: register under another name.",
      );
    }
    if (had && had.server !== who.server && !this.corpse(sessionId, id)) {
      throw new Error(
        'cannot register app "' + name + '": it is already registered by MCP server "' +
          had.server +
          '" of agent "' + had.agent + '". Stop that server, or register under another name.',
      );
    }
    // **THE VERSION IS THE BYTES' NUMBER, AND ONLY THE BYTES MOVE IT** (card t20261025-051703-9964). A
    // registration that hands loombot the SAME files keeps the version it had — under a new title (a rename is
    // not new assets) and, since 2026-10-25, under the same title too. What a moving version DOES is reload
    // every open page (`client/conversation.js` `drawTabs`), and a re-registration happens for reasons that
    // are not new bytes: the refine loop's restart half re-registers on every start, and an MCP server is
    // restarted by things that never touched a file. Measured on a phone: a byte-identical re-registration
    // reloaded a task board out from under the person reading it.
    //
    // NOTHING IS LOST BY HOLDING IT STILL. Every file is served `cache-control: no-cache` with a strong ETag
    // (`loombot/apps.ts`), so a reload revalidates and takes only what actually changed — which means a page
    // that is NOT reloaded is not stale either: identical bytes are identical bytes, and an open page
    // re-reads its own DATA on its own schedule (`loom/app-changed`, `ready`), never on a registration.
    // `onReplaced` follows the same rule, because what it announces is exactly "the bytes under this app are
    // new".
    //
    // WHY NOT THE ETAG ITSELF AT THIS SITE, since the serving path already computes it: `etagOf` is a digest,
    // and `register` above is SYNCHRONOUS ON PURPOSE — every check before the one `set`, so a refusal leaves
    // the previous version serving and two registrations cannot interleave at an await. The comparison below
    // is the same fact computed without one: exact byte identity, which is what the ETag hashes, and so the
    // version and the cache can never disagree about what "changed" means.
    const sameBytes = had !== undefined && sameFiles(had.files, files);
    const version = had === undefined ? 1 : sameBytes ? had.version : had.version + 1;
    const next: Registration = {
      id,
      name,
      title,
      owner: who.worker,
      agent: who.agent,
      server: who.server,
      version,
      // THE BYTES' IDENTITY, computed now because the strip answers synchronously (`appEtagOf` says why):
      // the same manifest registered again — a rename, or an MCP restart that touched no file — hashes to
      // the SAME tag, so a page holding a frame can tell "the bytes moved" from "the version did" (card
      // t20261025-201529-5968).
      etag: appEtagOf(files),
      // THE HUMAN ASKED, carried from this one registration and added to the app's own tally. A push with
      // the flag unset leaves the count exactly where it was, so an app that refines itself in a loop
      // (`example-ttt` on every move) never reveals anything.
      reveal: (had?.reveal ?? 0) + (reg.reveal ? 1 : 0),
      files,
      // THE CREDENTIAL SURVIVES A REPLACEMENT: rotating a secret the player is already connected with
      // buys nothing and breaks the reconnect an app does whenever the last browser leaves. (`.player`
      // used to be idempotent on disk for this reason; the token is in memory now and never written.)
      player: had?.player ?? newPlayerToken(),
      // **AND THERE IS NO PAGE TOKEN TO CARRY OVER** (card t20261024-022904-fb60): it was minted so a page
      // could admit itself to its own socket, and a page has no socket to admit itself to. The player
      // credential is the one that survives a replacement, for the reason above.
      at: Date.now(),
    };
    mine.set(id, next);
    this.#byWs.set(sessionId, mine);
    if (had && !sameBytes) this.onReplaced?.(sessionId, next);
    return {
      name,
      id,
      ...(title !== undefined ? { title } : {}),
      version: next.version,
      url: "http://" + this.#origin + "/session/" + encodeURIComponent(sessionId) + "/app/" +
        encodeURIComponent(id) + "/",
      socket: "ws://" + this.#origin + "/session/" + encodeURIComponent(sessionId) + "/app/" +
        encodeURIComponent(id) + "/ws",
      player: next.player,
    };
  }

  /**
   * Drop ONE app of this caller's by name — what an app calls on its way out when it wants to be gone
   * before its process is.
   *
   * `false` for a name this caller does not hold, INCLUDING one another agent holds: unregistering twice
   * is what a retry does, and there is nothing of anyone else's to find here because the id carries the
   * agent.
   */
  unregister(sessionId: string, name: string, who: AppCaller): boolean {
    const mine = this.#byWs.get(sessionId);
    if (!mine) return false;
    const id = servedId(who, String(name ?? "").trim());
    const had = mine.get(id);
    // **THE SERVER AS WELL AS THE OWNER, and the server is the half that was missing** (card
    // t20261026-194612-b639). A stop is now AWAITED before its process exits (`channel.ts` `unmount`),
    // which is what removes the ghost — and it also means this POST can arrive AFTER the same agent has
    // mounted the app's successor. Owner alone would then delete a LIVE registration with the corpse's
    // dying breath: the app would vanish from the strip under a server that is running fine. A
    // registration is one server's own (`register`'s ONE SERVER PER APP ID), so only that server may
    // remove it, and a late call finds nothing of its own and answers false.
    if (!had || had.owner !== who.worker || had.server !== who.server) return false;
    mine.delete(id);
    if (mine.size === 0) this.#byWs.delete(sessionId);
    return true;
  }

  /**
   * **IS THIS REGISTRATION A DEAD SERVER'S?** — the question the reap and a takeover both ask (card
   * t20261026-194612-b639).
   *
   * Three conditions, and every one of them is the difference between a corpse and a live app:
   *
   *   1. there IS a registration under this id;
   *   2. its server's socket HAS BEEN AND GONE — `wentAwayAt` answers undefined while one is connected, so
   *      a live server is never a corpse and its name is never taken from it. "No socket right now" is NOT
   *      enough: a registration is a few milliseconds old when it is made and the channel dials in right
   *      after, so the evidence has to be a socket that EXISTED and closed;
   *   3. nothing has re-registered since it went (`reg.at > away` is a NEW life — a server that registered
   *      after the old socket died and has not dialled back yet), and nothing is connected now
   *      (`live`, re-read rather than inferred, because a redial between the two reads would otherwise be
   *      missed and a live app's registration dropped).
   *
   * WHY THREE RATHER THAN A TIMER ALONE: the timer says "ten seconds passed", and ten seconds is not
   * evidence about anybody's process. This is.
   */
  corpse(sessionId: string, id: string): boolean {
    const reg = this.#byWs.get(sessionId)?.get(id);
    const channels = this.channels;
    if (!reg || !channels) return false;
    const away = channels.wentAwayAt(sessionId, id);
    if (away === undefined) return false;
    if (channels.live(sessionId, id)) return false;
    return reg.at <= away;
  }

  /**
   * **RULING 2'S OTHER DOOR: DROP ONE REGISTRATION WHOSE SERVER IS GONE**, by the pair the routes hold
   * rather than by a credential — a dead server has nothing left to speak with, and `serverGone` needs the
   * harness to still have a record of it (card t20261026-194612-b639).
   *
   * Answers whether it went. Called by the reap, AFTER `corpse` has answered yes, and it re-checks nothing:
   * "what makes a corpse" is stated once, above, and a second opinion here is a second thing to keep in
   * step with it.
   */
  drop(sessionId: string, id: string): boolean {
    const mine = this.#byWs.get(sessionId);
    if (!mine?.delete(id)) return false;
    if (mine.size === 0) this.#byWs.delete(sessionId);
    return true;
  }

  /**
   * RULING 2, the only implementation of it: every app one MCP server registered, dropped because that
   * server has stopped. Returns how many went, which is what makes it assertable.
   */
  serverGone(sessionId: string, who: AppCaller): number {
    const mine = this.#byWs.get(sessionId);
    if (!mine || !who.server) return 0;
    let gone = 0;
    for (const [id, reg] of [...mine]) {
      if (reg.owner === who.worker && reg.server === who.server) {
        mine.delete(id);
        gone++;
      }
    }
    if (mine.size === 0) this.#byWs.delete(sessionId);
    return gone;
  }

  /** Drop a whole session's registrations. A BACKSTOP for a session closed without a teardown; the
   * ordinary path is `serverGone`, once per server, from the Session that held them. */
  dropSession(sessionId: string): number {
    const n = this.#byWs.get(sessionId)?.size ?? 0;
    this.#byWs.delete(sessionId);
    return n;
  }

  /**
   * The registrations of one session IN REGISTRATION ORDER — the order the tab strip shows, left to
   * right (Xiaohu, 2026-09-25: "keep the order stable (registration order)"). A Map iterates in insertion
   * order and `register` replaces with `set` on the existing key, so a re-registration or a rename keeps its
   * place; only an app that went away and came back (its server restarted) moves to the end. It was sorted
   * by id until then, which put an app registered later anywhere in the strip.
   */
  list(sessionId: string): Registration[] {
    return [...(this.#byWs.get(sessionId)?.values() ?? [])];
  }

  get(sessionId: string, id: string): Registration | undefined {
    return this.#byWs.get(sessionId)?.get(id);
  }

  /** One file, or null for a registration or a name this app does not have — a 404 either way. */
  file(sessionId: string, id: string, file: string): RegisteredFile | null {
    const bytes = this.#byWs.get(sessionId)?.get(id)?.files.get(file);
    return bytes ? { bytes, type: contentType(file), etag: etagOf(bytes) } : null;
  }

  /**
   * Whether `given` is this registration's player credential. CONSTANT-TIME, and every way of not having
   * one is a NO — no such session, no such app, no token given: an app with no credential must not be
   * playable by the first caller to guess one. (The rule outlived its first home: `AppStore.samePlayer`
   * said the same about an absent or empty `.player` file, and refused to mint one on a request path.)
   */
  samePlayer(sessionId: string, id: string, given: string): boolean {
    return this.verdict(sessionId, id, given) === "match";
  }

  /**
   * **`samePage` IS DELETED WITH THE PAGE TOKEN** (card t20261024-022904-fb60), and so is the token itself:
   * it was minted per registration so that a page could admit itself to its own SOCKET, and a page has no
   * socket. Its requests are same-origin, they carry the session cookie like every other request a browser
   * makes, and at the edge the service worker carries them. Nothing in this process mints a credential a
   * page could present, which is the end of `?cred=` and of the second half of this comparison.
   */

  /**
   * THE COMPARISON ITSELF, ANSWERED AS WHICH WAY IT FAILED. The two booleans above are this with
   * `=== match` on it; they are kept because their callers only want the answer, and every word of their
   * reasoning still holds. This form exists because a REFUSAL has to be reported WITH A REASON - the app
   * socket's routes keep one per decision and a test asserts on it - so `a credential that did not match`
   * stops being the same finding as `a credential that was never presented`.
   */
  verdict(sessionId: string, id: string, given: string): CredentialVerdict {
    const held = this.#byWs.get(sessionId)?.get(id);
    const want = held?.player ?? "";
    // NO CREDENTIAL FIRST, exactly as `!given || !want` had it: a caller who presented nothing learns
    // nothing about whether a registration answers to that name. This answer never crosses the wire - the
    // refusal does, and every refusal is the same 401 - but the order costs nothing and says what it means.
    if (!given) return "no-credential";
    if (!held) return "no-registration";
    if (!want) return "unminted";
    return sameSecret(given, want) ? "match" : "mismatch";
  }
}
