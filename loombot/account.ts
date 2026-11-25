/**
 * THE MACHINE'S SIDE OF THE ACCOUNT: log in once with a device flow, then renew the relay lease for as long
 * as this machine is entitled.
 *
 * FOUR THINGS THIS FILE IS CAREFUL ABOUT.
 *
 * 1. THE DEVICE ID IS COMPUTED FROM THE DEVICE KEY, HERE, BY THE RELAY'S OWN FUNCTION (`deviceIdOfKey`). The
 *    account service never sees the key - holding the thing that admits a machine is not a power it should
 *    have - so the machine tells it which id it is, and the only way for that to be right is for both ends to
 *    run the same derivation. There is one implementation and this is a call to it.
 * 2. ONE CREDENTIAL PER STACK, AND ONE LEASE PER STACK (2026-10-15). The session is 0600 in
 *    `<scope>/.loom/account.json`, beside the relay section and the lease it renews
 *    - so a sign-in and a renewal on the dev stack write the dev files AND NOTHING ELSE. One slot for both
 *    stacks was the defect: a dev sign-in overwrote the prod credential and a dev renewal overwrote the prod
 *    lease, and a machine that went back to prod went back to a session somebody else's login had replaced.
 * 3. THE ACTIVE STACK IS THE ENVIRONMENT (`ACCOUNT_ORIGIN`, default https://loombot.ai, read once per
 *    server), NEVER A FILE. `origin` is REQUIRED in `AccountDeps`, so no caller can reach a credential
 *    without naming the stack it is on, and a file whose own `origin` field names another stack reads back as
 *    null. Nothing here decides a stack from what it finds on disk.
 * 4. NO SUBSCRIPTION AND NO SESSION ARE BOTH NORMAL STATES, not errors. A machine with no account file renews
 *    nothing and dials exactly as it did before; a machine whose account says it is not entitled keeps the
 *    lease it had until it expires, because the relay is the thing that decides, from a signature.
 * 5. **A RENEWAL MAY REPLACE THE CREDENTIAL, AND THE WRITE IS THE DANGEROUS HALF** (2026-10-19). Sessions
 *    SLIDE, so the account service answers a renewal with a NEW device session and this file keeps it - written
 *    beside the old one and renamed over it, never truncating a file the machine depends on. A write that
 *    fails leaves the OLD credential in place, says so in one line rather than throwing (`renewLeaseOnFile`),
 *    and the service has not recalled it: the next renewal tries again.
 */
import { deviceIdOfKey } from "../relay/admission.ts";
import { relayOriginOf, relayUrlFor, storedDeviceId } from "../relay/device_url.ts";
import { CAPABILITIES, PROTOCOL } from "./version.ts";
import { parseLease, usableLease } from "../relay/lease.ts";
import { b64urlDecode, b64urlEncode } from "./b64.ts";
import {
  ConfigError,
  parseRelay,
  type RelayConfig,
  relayPathOf,
  writeRelaySection,
} from "../loom/providers/config.ts";
import { join } from "@std/path";
import { dirOf } from "./devices.ts";
import { relayConfigOf } from "./relay.ts";
import { DEFAULT_PORT } from "./ports.ts";

/** Where this machine signs in unless the environment names another account service. */
export const DEFAULT_ACCOUNT_ORIGIN = "https://loombot.ai";

/** Where this machine dials unless the environment names another relay. */
export const DEFAULT_RELAY_ORIGIN = "wss://relay.loombot.ai";

/** The key's width in BYTES: `loom/providers/config.ts` `RELAY_KEY` pins the 43 characters that makes. */
const DEVICE_KEY_BYTES = 32;

/**
 * THE ACCOUNT SERVICE'S ORIGIN FOR THIS PROCESS, with no trailing slash so a path can be appended to it, and
 * with `ACCOUNT_ORIGIN` - ONE variable - the only thing that decides it. This was `loombot/routes.ts`'s private
 * reading until 2026-10-15; it lives beside the storage that turns on it, because the CLI, the panel and
 * loombot's own boot all have to agree and a second spelling of the rule is a second answer.
 *
 * THE CALLER READS IT ONCE PER SERVER: `loombot/serve.ts` reads it as its server starts and passes the same
 * value to the routes (`accountAt`), so two readings cannot disagree - the rule `prod` is passed by.
 */
export function accountOrigin(): string {
  return (Deno.env.get("ACCOUNT_ORIGIN") ?? DEFAULT_ACCOUNT_ORIGIN).replace(/\/+$/, "");
}

/**
 * THE RELAY'S ADDRESS FOR THIS PROCESS, with no trailing slash so a path can be appended to it - the same
 * shape as `accountOrigin()` above, and for the same reason: WHICH STACK THIS MACHINE IS ON IS THE
 * ENVIRONMENT. A relay address is a deployment's address, so this deployment's two addresses sit beside
 * each other (`DEFAULT_ACCOUNT_ORIGIN`, `DEFAULT_RELAY_ORIGIN`) and a machine on a staging stack gets both
 * from the environment rather than from a file somebody hand-edits. It is read at the one moment an
 * address has to be decided - when a workdir MINTS its device identity (`relaySectionFor`) - because
 * everything after that reads the address out of the section that was written.
 */
export function relayOrigin(): string {
  return (Deno.env.get("RELAY_ORIGIN") ?? DEFAULT_RELAY_ORIGIN).replace(/\/+$/, "");
}

/** What to do about a relay section that will not parse - ONE sentence, for every caller below. */
const MALFORMED_SECTION_REMEDY =
  "fix that file, or delete it: a workdir with no relay section is given one as it binds.";

/**
 * **THE DEVICE IDENTITY OF A WORKDIR, MINTED WHEN IT HAS NONE** (2026-10-19).
 *
 * THE HOLE THIS CLOSES WAS FOUND BY PRESSING BIND, and the sentence it replaces is the bug: “loombot has no
 * relay section in this workdir (…), so there is no device key to bind with. Add one (url and
 * deviceKey), then press Bind again” - and NOTHING CAN ADD ONE. A device key is the base64url of 32
 * random bytes, the DEVICE ID IS DERIVED FROM IT (`deviceIdOfKey`), and it is a secret a machine
 * generates for itself. There is no path that can add one (2026-10-18, card t20261018-201256-0912:
 * `writeRelaySection`'s callers were all in `tests/`, measured). A sentence whose next action cannot be
 * taken is not a message, it is a hole.
 *
 * ONE FUNCTION, TWO CALLERS: the panel's Bind POST (`routes.ts`) and `loom account login` (below).
 * THERE IS NO MINT ON THE DIAL PATH, deliberately:
 * `relayConfigOf` is untouched, so a workdir that has never bound still dials nothing - a boot that minted
 * would give every directory a device, and a relay holds ONE SLOT PER DEVICE.
 *
 * THE ADDRESS IS DERIVED AND NOT TYPED: `relay/device_url.ts` `relayUrlFor(relayOrigin(), id)` - the seam's
 * `SERVER_MOUNT` and `DEVICE_PATH` around the id the key just minted makes. That is the only form both ends
 * read, and `loombot/relay.ts` refuses to dial an address that names another device or none. IT IS THE SAME
 * FUNCTION THE READ REPAIRS THROUGH (2026-11-11), so a mint and a repair cannot spell the address differently.
 *
 * ABSENT IS MINTED; MALFORMED IS NOT. A file that is not JSON or carries a bad key throws out of
 * `relayConfigOf`, and that throw comes out of here with one remedy appended: the two failures must not
 * read as one, and REPLACING a file somebody wrote would silently discard a key that may already be
 * registered to an account.
 *
 * WHAT IT WRITES IS CHECKED FIRST (`parseRelay`), because `RELAY_ORIGIN` is hand-typed: a base that is not
 * ws:// or wss:// must fail HERE, in the press that caused it, rather than leave a file on disk that
 * throws on the next read - which is a broken panel, because the reader is the same one.
 *
 * **AND A SECTION THAT IS ALREADY HERE IS REPAIRED, NOT HANDED BACK** (2026-11-11): `sectionForThisServer`
 * below derives the whole address again - the id this key makes FOR THIS PORT, onto the mount the seam spells
 * today - so a machine bound before the port was part of the identity, and a machine whose credential was
 * written under `/d/`, are both repaired by the press that exists to unstrand them. It keeps the key.
 */
/**
 * **THE SECTION ON FILE IS THIS SERVER'S OR IT IS NOT** (2026-11-11, card t20261110-214539-c416).
 *
 * `relay.url` carries the id this machine dials as (`/server/<id>/device`), and since the id is `H(key, port)` a
 * address minted for another port - or minted before the port was part of the identity at all - names a
 * server this one is not. `loombot/relay.ts` refuses to dial such an address and prints the corrected one,
 * which is the right diagnosis and an action nobody can take: a person does not edit a `wss://` path by
 * hand, and the press that could mint the right one - THIS FILE, reached from the panel's Bind - was the one
 * handing the file back unchanged. Measured 2026-11-11: a machine in that state said "not dialling - relay.url
 * names device X but this key on port N belongs to device Y" on every boot and never came up.
 *
 * SO THE ONE READER REPAIRS THE ADDRESS AND NOTHING ELSE. The KEY is never replaced, because the id in that
 * address may already be registered to a person's account, and a machine that silently minted a new key would
 * leave the old row behind and bind a second one. The file's own ORIGIN is kept, so a machine bound to a
 * staging relay stays on it.
 *
 * **AND THE WHOLE ADDRESS IS DERIVED FROM THE SEAM NOW** (2026-11-11): `urlNaming` put the right id into the
 * path the file already wore, which is the second half of the class this card is about - a credential minted
 * under `/d/` kept its `/d/` while its id was corrected, so the repair that exists to unstrand a machine
 * stranded it on the mount instead. Both halves are ONE derivation now (`relay/device_url.ts` `relayUrlFor`):
 * the id this key makes FOR THIS PORT, onto the mount and device path the seam spells today. So a file
 * naming another device and a file wearing a renamed mount are one repair, and it is the same function
 * `relayConfigOf` reads every dial through.
 */
async function sectionForThisServer(
  onFile: RelayConfig,
  path: string,
  opts: { readonly port: number; readonly log?: (line: string) => void },
): Promise<RelayConfig> {
  const id = await serverId(onFile.deviceKey, opts.port);
  const named = storedDeviceId(onFile.url);
  // AN ADDRESS THAT NAMES NO DEVICE IS NOT THIS FUNCTION'S BUSINESS: it is a file somebody wrote - a rig
  // plants one, and an older relay file may be one - and replacing what a person wrote is the rule this file
  // already refuses elsewhere. `idMismatch` reports it at dial time with the address that would work, which
  // is the honest answer to a URL this machine did not mint.
  if (named === null) return onFile;
  const url = relayUrlFor(relayOriginOf(onFile.url), id);
  if (url === onFile.url) return onFile;
  const repaired = parseRelay({ url, deviceKey: onFile.deviceKey }, path);
  writeRelaySection(path, repaired);
  opts.log?.(
    "the relay section named device " + named + " but this key on port " + opts.port +
      " is device " + id + ", so its address now says so (" + path + ")",
  );
  return repaired;
}

export async function relaySectionFor(
  opts: {
    readonly scope: string;
    /**
     * THE PORT THE SERVER THAT IS BINDING SERVES ON - a required argument, because the id this file mints is
     * derived from `(key, port)` (2026-11-10). `loombot/serve.ts`'s panel Bind hands it the port its door is
     * bound to; `loom account login` hands it `--port`, which defaults to `DEFAULT_PORT` (`loombot/ports.ts`).
     * A section minted for one port and then dialled by a server on another is refused BY NAME at dial time
     * (`loombot/relay.ts` `idMismatch`), with the address the real port makes in the sentence.
     */
    readonly port: number;
    readonly log?: (line: string) => void;
  },
): Promise<RelayConfig> {
  const path = relayPathOf(opts.scope);
  let onFile: RelayConfig | null;
  try {
    onFile = relayConfigOf({ scope: opts.scope });
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    throw new ConfigError(e.message + "\n  " + MALFORMED_SECTION_REMEDY);
  }
  if (onFile !== null) return await sectionForThisServer(onFile, path, opts);
  const deviceKey = b64urlEncode(crypto.getRandomValues(new Uint8Array(DEVICE_KEY_BYTES)));
  const id = await serverId(deviceKey, opts.port);
  const section = parseRelay({
    url: relayUrlFor(relayOrigin(), id),
    deviceKey,
  }, path);
  writeRelaySection(path, section);
  opts.log?.(
    "this workdir had no device key, so one was minted for device " + id + " (" + path + ")",
  );
  return section;
}
export interface AccountFile {
  /** Where this machine logs in: the account service's own origin, no trailing slash. */
  readonly origin: string;
  /** The 32-hex id the relay derives from this machine's device key. Kept so a renewal can be checked. */
  readonly deviceId: string;
  /**
   * The sealed device session. A credential: this file is 0600 and is never printed.
   *
   * **A RENEWAL REPLACES IT** (2026-10-19). A device session slides, so `POST /apis/lease` answers with a new one and
   * `renewLeaseOnFile` writes it here - the same field, a newer seal, and the copy the machine was holding is
   * not recalled by the service (which is why a failed write costs nothing: see `writeAccount`).
   */
  readonly session: string;

  /**
   * **THE ACCOUNT THIS MACHINE IS BOUND TO** (2026-10-15), as the account service itself named it: the
   * `account` field of the device-flow token answer, which is the id the service signs into every lease it
   * issues. It is kept here because THE PANEL HAS TO SAY WHO THIS MACHINE IS BOUND TO and nothing else on the
   * machine knows: this file is the only thing a sign-in writes, and the lease is absent on a machine that is
   * bound and simply not entitled.
   *
   * OPTIONAL, AND DELIBERATELY. A credential written by an older loombot has no such field, and what a file
   * like that means is "nobody is named", never a guess: the panel borrows the name from the lease for that
   * one case (`accountOnLease`) and says "bound to loom" without one when even that is silent.
   */
  readonly account?: string | undefined;

  /**
   * **THE ACCOUNT'S ADDRESS, AS THE SERVICE SPELLS IT** (2026-11-27), the `account_email` field of the device
   * flow's token answer and of a renewal's lease answer (both read the account row's `email`).
   *
   * WHY IT IS STORED AT ALL, and why now: the phone's account row shows the address, and the only caller that
   * knows which account a machine is bound to is this file. Adding the field later would mean every install
   * then in existence needed a re-bind or a backfill; today almost nothing does, so the machine keeps it from
   * the first exchange it makes - and an install bound before the field existed heals on its next renewal
   * (`renewLeaseOnFile`), through an answer that renewal already receives.
   *
   * OPTIONAL, AND TOLERATED ABSENT: every credential written before this field existed has none, and NOTHING
   * HERE MAY FAIL A TURN OVER IT - it is a name to show, not a thing any call is authorised by. A file without
   * one reads back without one, exactly the way `account` above does, and the row says `account` until a
   * renewal brings it.
   */
  readonly accountEmail?: string | undefined;
}

export interface AccountDeps {
  // THERE IS NO `home` HERE ANY MORE (2026-10-30). It carried one thing: where the MACHINE-LEVEL credential
  // slot lived (`~/.loom/accounts/<stack>.json`), which the workdir's own file replaced and which nothing has
  // read since 2026-10-20. A field that selects nothing is a claim that it selects something, so it is deleted
  // rather than left ignored - a caller that passes one now gets a type error, not a silently wrong credential.
  /**
   * THE WORKDIR THIS LOOMBOT SERVES (card t20261018-201256-0912). The lease is PER WORKDIR because it carries
   * the device id it was issued to (`usableLease` checks it) and two workdirs hold two device keys, so one
   * lease can only match one of them. A caller that names no workdir has no lease at all.
   */
  readonly scope?: string | undefined;
  /**
   * THE ACTIVE STACK: `accountOrigin()` - `ACCOUNT_ORIGIN`, default https://loombot.ai - RESOLVED BY THE
   * CALLER, because it is read once per server and two readings are two answers the day they disagree.
   * REQUIRED on purpose: a caller that does not say which stack it is on cannot reach a credential at all.
   */
  readonly origin: string;
  readonly fetch?: typeof fetch;
  /** Now, in ms. Injectable so a test can decide whether a lease on file is fresh. */
  readonly now?: number;
  readonly log?: (line: string) => void;
}

/**
 * THE SERVER'S ID FROM THIS WORKDIR'S KEY AND THE PORT IT SERVES ON: one line over the relay's own
 * derivation (`relay/admission.ts` `deviceIdOfKey`), and the reason this wrapper exists is only that the key
 * arrives here as the base64url text a config file holds.
 *
 * THE NAME MOVED FROM `machineId` TO `serverId` WITH THE MODEL (2026-11-10, card t20261110-214539-c416):
 * the id names a SERVER, the machine is the key, and a function called `machineId` that answers a server's id
 * is the sort of name a later reader trusts and does not check.
 */
export async function serverId(deviceKey: string, port: number): Promise<string> {
  return await deviceIdOfKey(b64urlDecode(deviceKey), port);
}

/**
 * **THIS WORKDIR'S SERVER ID FOR `port`, ASKED OF THE ONE DERIVATION** (2026-11-11, card
 * t20261110-214539-c416): the key comes from the relay section on file, the id from `deviceIdOfKey`, and
 * `null` when there is no section this machine can read (absent, or a file its own reader refuses) - which is
 * the honest answer for a workdir that has never bound.
 *
 * IT EXISTS SO THAT THREE READERS CANNOT DIVERGE. `GET /apis/server` reports the id a page sees
 * (`loombot/serve.ts` `identity`), the panel's Bind press asks whether the credential it already holds is
 * THIS server's (`loombot/routes.ts`), and the dial announces it (`loombot/relay.ts`) - all three from this
 * call, for the port the socket is really on. The defect this replaces was exactly two spellings of "read the
 * section, derive for this port", and they drifted the day the port became half of the id: the account held
 * one id and the relay was told another.
 */
export async function serverIdHere(scope: string, port: number): Promise<string | null> {
  let section: RelayConfig | null;
  try {
    section = relayConfigOf({ scope });
  } catch {
    // A SECTION THAT WILL NOT PARSE HAS NO ID: the press reports it in the reader's own words further down
    // (`relaySectionFor`), and a page must not be a stack trace because a file is broken.
    return null;
  }
  if (section === null) return null;
  return await serverId(section.deviceKey, port);
}

/**
 * THIS WORKDIR'S CREDENTIAL: `<scope>/.loom/account.json`, 0600, beside the relay section and the lease.
 *
 * THE SESSION BELONGS TO A DEVICE, AND A DEVICE IS NOW A WORKDIR (2026-10-18). What this file holds is not only
 * "which account": it carries `deviceId` and a session the account service minted FOR THAT DEVICE, so two
 * workdirs sharing one file overwrite each other's session and only the one that signed in last can renew its
 * lease. Measured, not reasoned: with two workdirs on one stack, the second sign-in left the first refusing -
 * "has a lease on file but it is expired or names another device". One file per workdir, therefore, and none at
 * all for a caller that names no workdir.
 */
export function accountPathOf(scope: string | undefined): string | null {
  if (scope === undefined) return null;
  return join(scope.replace(/[/]+$/, ""), ".loom", "account.json");
}

/** THIS WORKDIR'S LEASE: `<scope>/.loom/lease.json`, mode 0600, beside the relay section it belongs to. */
export function leasePathOf(scope: string): string {
  return join(scope.replace(/[/]+$/, ""), ".loom", "lease.json");
}

/**
 * THIS WORKDIR'S LEASE, AND NOTHING ELSE (Xiaohu, 2026-10-18). It carries the device id it was issued to, and
 * with one device per workdir it can only belong to one of them. There is no legacy path here and no migration -
 * a once-only move is code nothing ever tests, and there is no release to be compatible with. A caller that
 * names no workdir has no lease, which is the honest answer.
 */
export function leasePath(deps: AccountDeps): string | null {
  return deps.scope === undefined ? null : leasePathOf(deps.scope);
}

/** One file of a credential, or null for absent, unreadable, garbled - and for half-written. */
async function readAccountFile(path: string | null): Promise<AccountFile | null> {
  if (path === null) return null;
  let text: string;
  try {
    text = await Deno.readTextFile(path);
  } catch {
    return null; // no file at all: this machine has no account yet, which is a state and not a failure.
  }
  try {
    const o = JSON.parse(text) as Partial<AccountFile>;
    if (
      typeof o.origin !== "string" || typeof o.deviceId !== "string" ||
      typeof o.session !== "string"
    ) {
      return null;
    }
    // THE ACCOUNT IS CARRIED ONLY WHEN THERE IS ONE TO CARRY: absent or empty leaves the field OFF the
    // object, so "no name" is one state and not two (`account_line.ts` renders that state honestly).
    return {
      origin: o.origin.replace(/\/+$/, ""),
      deviceId: o.deviceId,
      session: o.session,
      ...(typeof o.account === "string" && o.account !== "" ? { account: o.account } : {}),
      // THE SAME ONE-STATE RULE FOR THE ADDRESS: absent or empty leaves the field OFF the object, and a file
      // written by a loombot older than the field reads back with the field it never had. Nothing is repaired
      // here and nothing is refused - a credential is not less of a credential for naming no address.
      ...(typeof o.accountEmail === "string" && o.accountEmail !== ""
        ? { accountEmail: o.accountEmail }
        : {}),
    };
  } catch {
    return null;
  }
}

/**
 * THE CREDENTIAL FOR THE ACTIVE STACK, AND ONLY FOR IT.
 *
 * A file that exists and is not this stack's - or is not a credential at all - reads back as null rather than
 * falling through to something older: a torn or garbled file is PRESENT, and "present but wrong" is a
 * different answer from "absent". THERE IS NO FALLBACK AT ALL, AND NO OTHER SLOT TO FALL BACK TO: the
 * machine-level one (`~/.loom/accounts/<stack>.json`) went with the move to one file per workdir, and since
 * 2026-10-30 nothing here reads, moves or mentions it.
 */
export async function readAccount(deps: AccountDeps): Promise<AccountFile | null> {
  // ONE FILE, AND IT IS THE WORKDIR'S. The machine-level slot (`~/.loom/accounts/<stack>.json`) is not read,
  // not moved and not mentioned - the cut the relay section and the lease already took, and for the same
  // reason: what it carries (this device's session) belongs to a workdir.
  const own = await readAccountFile(accountPathOf(deps.scope));
  return own !== null && own.origin === deps.origin ? own : null;
}

/**
 * KEEP THIS STACK'S CREDENTIAL, 0600, IN ITS OWN FILE. The active stack and the file's own origin must be the
 * same one: a sign-in started for one account may not land in another's file, and that mismatch is the only
 * way a caller can get this wrong, so it is refused rather than quietly written elsewhere.
 *
 * **AND IT IS NEVER TRUNCATED (2026-10-19).** This write is where a SLIDING session lands: the account service
 * hands a renewal a new credential and this is what replaces the one on disk, so a machine that lost the file
 * halfway through would hold NOTHING - and a machine that has to be walked to and typed six digits into is
 * exactly what the sliding horizon exists to avoid. `writeFileAtomic` writes the bytes beside the file and
 * renames, so a reader sees the old credential or the new one, and a write that FAILS leaves the old one in
 * place for the next renewal to keep using.
 */
export async function writeAccount(file: AccountFile, deps: AccountDeps): Promise<void> {
  const origin = file.origin.replace(/\/+$/, "");
  if (origin !== deps.origin) {
    throw new Error(
      "a credential for " + origin + " is not this stack's (" + deps.origin +
        "): a credential is kept in the file named for the origin it belongs to",
    );
  }
  const path = accountPathOf(deps.scope);
  if (path === null) {
    throw new Error("a credential belongs to a workdir, and this caller named none");
  }
  await writeFileAtomic(path, JSON.stringify({ ...file, origin }, null, 2) + "\n");
}

/**
 * WRITE A FILE THIS MACHINE DEPENDS ON WITHOUT EVER LEAVING IT HALF-WRITTEN. The bytes go to a temp file in the
 * SAME directory (a rename across filesystems is a copy and is not atomic), the mode is set as the file is
 * created rather than after it, and the file is replaced by `rename`, which is atomic within a directory. A
 * failure at any point removes the temp file and THROWS, leaving whatever was there untouched - the caller
 * decides whether that is something to say out loud (`renewLeaseOnFile` does).
 *
 * A CREDENTIAL IS NOT THE ONLY THING HERE THAT NEEDS THIS, and the reason is the same for both: a machine with
 * no lease simply renews again, while a machine with no SESSION has to be paired again by hand.
 */
async function writeFileAtomic(path: string, text: string): Promise<void> {
  await Deno.mkdir(dirOf(path), { recursive: true });
  const temp = path + "." + crypto.randomUUID() + ".tmp";
  try {
    await Deno.writeTextFile(temp, text, { mode: 0o600 });
    await Deno.rename(temp, path);
  } catch (e) {
    await Deno.remove(temp).catch(() => {});
    throw e;
  }
}

/** One file of a lease, or null for absent, unreadable, garbled, or ANOTHER stack's. */
async function readLeaseFile(path: string | null, origin: string): Promise<string | null> {
  if (path === null) return null;
  let text: string;
  try {
    text = await Deno.readTextFile(path);
  } catch {
    return null;
  }
  try {
    const o = JSON.parse(text) as { origin?: unknown; lease?: unknown };
    if (typeof o.origin !== "string" || typeof o.lease !== "string") return null;
    return o.origin.replace(/\/+$/, "") === origin ? o.lease : null;
  } catch {
    return null;
  }
}

/** THIS STACK'S LEASE GOES ON FILE, 0600, BESIDE ITS CREDENTIAL. */
export async function writeLease(lease: string, deps: AccountDeps): Promise<void> {
  const path = leasePath(deps);
  if (path === null) throw new Error("a lease belongs to a workdir, and this caller named none");
  await Deno.mkdir(dirOf(path), { recursive: true });
  await Deno.writeTextFile(
    path,
    JSON.stringify({ origin: deps.origin, lease }, null, 2) + "\n",
    { mode: 0o600 },
  );
}

/**
 * THE LEASE THIS MACHINE DIALS ON: ONE FILE, AND IT IS THE WORKDIR'S - `<scope>/.loom/lease.json`
 * (`leasePathOf`), the path `writeLease` writes and `forgetAccount` deletes. A caller that names no workdir
 * has no lease, which is the honest answer.
 *
 * THE FILE CARRIES ITS STACK (`{ origin, lease }`), and a lease whose `origin` is not the caller's is not
 * read (`readLeaseFile` below) - so a dev loombot on a machine whose prod session sits in the config does not
 * dial on prod's lease.
 *
 * THERE IS NO FALLBACK (card t20261018-201256-0912): this one file is the whole answer, and a caller with no
 * workdir is answered null rather than sent looking in a machine-level slot.
 */
export async function readLease(deps: AccountDeps): Promise<string | null> {
  // ONE FILE, AND IT IS THE WORKDIR'S. Nothing else is read, moved or written here.
  return await readLeaseFile(leasePath(deps), deps.origin);
}

/**
 * UNBIND THIS MACHINE. THIS STACK'S CREDENTIAL GOES, AND THIS STACK'S LEASE WITH IT - and nothing else: a
 * sign-out on the dev stack must leave a prod credential and a prod lease exactly as it found them. ABSENT IS A
 * STATE, so a second sign-out, or a file somebody already deleted, is not a failure.
 *
 * Nothing outside the workdir is touched: a lease left in
 * the config for another stack is that stack's, and not this call's to delete.
 */
export async function forgetAccount(deps: AccountDeps): Promise<void> {
  const path = accountPathOf(deps.scope);
  if (path !== null) {
    // AND ONLY WHEN IT IS THIS STACK'S, for the reason the lease below is checked too: a workdir holds ONE
    // credential file now, so a sign-out that deleted it blind would take the other stack's session with it.
    const held = await readAccountFile(path);
    if (held !== null && held.origin === deps.origin) {
      await Deno.remove(path).catch(() => {
        // No file is the state this call exists to reach.
      });
    }
  }
  const lease = leasePath(deps);
  if (lease !== null) {
    // AND ONLY WHEN IT IS THIS STACK'S (2026-10-18). A workdir has ONE lease slot now, so a sign-out that
    // deleted the file blind would take the OTHER stack's lease with it - the thing per-stack storage
    // existed to prevent. The origin inside the file is the guard, exactly as it is on the read path.
    const held = await readLeaseFile(lease, deps.origin);
    if (held !== null) {
      await Deno.remove(lease).catch(() => {
        // And the same for the lease.
      });
    }
  }
}

/**
 * **WHICH ACCOUNT THIS MACHINE DIALS AS**, for the one caller that has to put a name to a binding: the panel
 * (`loombot/routes.ts` `accountView`). Every lease carries the account it was issued to (`relay/lease.ts`,
 * signed by the service over `device.user_id`), so a machine that has renewed at least once can say who it
 * belongs to WITHOUT asking anybody - which is what makes this readable while the relay is off, unrouted, or
 * the machine is not entitled.
 *
 * IT IS READ WITHOUT A SIGNATURE CHECK, the same bargain `usableLease` makes a few functions below: the
 * signature is the RELAY's business, and what a client decides offline is that the statement is about this
 * device. loombot holds no lease public key (the relay does), so a forged lease could put a wrong NAME on the
 * panel and nothing else - which is why what comes back is filtered to an account's alphabet before it is
 * rendered (`account_line.ts` `asAccount`).
 *
 * AN EXPIRED LEASE STILL NAMES AN ACCOUNT, so this deliberately does NOT ask whether the lease is any good:
 * the binding outlives the entitlement, and the line itself says which of the two is off ("remote access is
 * on|off"). Null is one answer for every way of having no name: no lease, junk, a payload without an account.
 */
export async function accountOnLease(deps: AccountDeps): Promise<string | null> {
  return parseLease(await readLease(deps))?.fields.account ?? null;
}

interface CodeResponse {
  readonly device_code?: string;
  readonly user_code?: string;
  readonly interval?: number;
  readonly verification_uri?: string;
  readonly error?: string;
  readonly message?: string;
}

/**
 * Log this machine in: ask for a code, show the six digits to the person the way loombot shows its pairing code
 * (only on a terminal, never into a log), then poll until somebody approves or the code dies. The session is
 * returned, not stored - the caller decides when it is worth keeping.
 */
export async function deviceFlow(opts: {
  readonly origin: string;
  readonly name: string;
  readonly deviceKey: string;
  /** The port this server serves on: the id it claims is derived from the key AND this. */
  readonly port: number;
  readonly show: (line: string) => void;
  readonly fetch?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly attempts?: number;
}): Promise<DeviceLogin> {
  const code = await requestDeviceCode({
    origin: opts.origin,
    name: opts.name,
    deviceKey: opts.deviceKey,
    port: opts.port,
    fetch: opts.fetch,
  });
  opts.show("  this server is " + code.deviceId + " (port " + opts.port + ")");
  opts.show("  to let it relay, open " + code.verificationUri + " and type: " + code.userCode);
  return await pollDeviceToken({
    origin: opts.origin,
    deviceCode: code.deviceCode,
    deviceId: code.deviceId,
    intervalMs: code.intervalMs,
    fetch: opts.fetch,
    sleep: opts.sleep,
    attempts: opts.attempts,
  });
}

/**
 * WHAT A FINISHED DEVICE FLOW HANDS BACK: the sealed session, the id the machine claimed, and **THE ACCOUNT
 * THE SERVICE SAYS THE SESSION IS FOR**. The account is in the answer already (`POST /apis/device/token` carries
 * it beside the token), and it is carried out of these two functions rather than dropped because the moment a
 * machine learns who it belongs to is the moment it is bound - and there is nowhere else it can learn it from
 * without asking again: the credential is offline, and the account's `GET /apis/servers` wants a browser's
 * session, which a machine does not have. `account` is absent only if a service does not say.
 */
export interface DeviceLogin {
  readonly session: string;
  readonly deviceId: string;
  readonly account?: string | undefined;
  /**
   * AND THE ACCOUNT'S ADDRESS, out of the same answer (2026-11-27): `POST /apis/device/token` carries it beside
   * the account id, so a credential written from now on holds it from its FIRST write and no install ever has
   * to be backfilled. Absent when the service sends none - an older account service, or an account no provider
   * named - and absent is nothing to fail over.
   */
  readonly accountEmail?: string | undefined;
}

export interface DeviceCode {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly intervalMs: number;
  readonly deviceId: string;
}

/**
 * ASK FOR A CODE, AND RETURN BEFORE ANYBODY APPROVES IT. `deviceFlow` polls to the end, which is right for a
 * terminal - one call, one person reading it - and WRONG for the panel, where the browser leaves for the
 * approval page the moment it holds the code, and a request that waited would be a request that hung for up to
 * ten minutes. The two halves are the same conversation with the account, split at the only place a caller needs.
 */
export async function requestDeviceCode(opts: {
  readonly origin: string;
  readonly name: string;
  readonly deviceKey: string;
  /** The port this server serves on: half of the id it claims (`relay/admission.ts` `deviceIdOfKey`). */
  readonly port: number;
  readonly fetch?: typeof fetch;
}): Promise<DeviceCode> {
  const doFetch = opts.fetch ?? fetch;
  const deviceId = await serverId(opts.deviceKey, opts.port);
  const ask = await doFetch(opts.origin + "/apis/device/code", {
    method: "POST",
    headers: { "content-type": "application/json" },
    // **THE MACHINE'S CLAIM, SENT WITH THE CODE** (`docs/client-split-step2.md` 2c): the account service
    // never talks to a loombot, so the page that decides whether to bind this machine has nothing else to go
    // on. Read from `loombot/version.ts`, the ONE place the names are defined — a second list here would be a
    // second truth, and the two would drift the first time either was edited.
    body: JSON.stringify({
      name: opts.name,
      deviceId,
      protocol: PROTOCOL,
      capabilities: [...CAPABILITIES],
    }),
  });
  // **A PROXY'S ERROR PAGE IS NOT JSON, AND WITHOUT THIS IT REACHES A PERSON AS A SyntaxError** (2026-10-20,
  // finding 12 of card t20261020-0844): `renewLease` and `revokeSelf` in this file both guard this read, and
  // the two device-flow reads did not - so a 502 from anything standing in front of the account came out as
  // `Unexpected token '<'`, and the sentence below, which names the service and the status, was never reached.
  const minted = (await ask.json().catch(() => ({}))) as CodeResponse;
  if (!ask.ok || typeof minted.device_code !== "string" || typeof minted.user_code !== "string") {
    throw new Error("the account service would not mint a code: " + (minted.message ?? ask.status));
  }
  return {
    deviceCode: minted.device_code,
    userCode: minted.user_code,
    verificationUri: minted.verification_uri ?? opts.origin + "/device",
    intervalMs: Math.max(1, minted.interval ?? 5) * 1000,
    deviceId,
  };
}

/** The other half: wait until somebody approves the code, or say why nobody did. */
export async function pollDeviceToken(opts: {
  readonly origin: string;
  readonly deviceCode: string;
  readonly deviceId: string;
  readonly intervalMs: number;
  readonly fetch?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly attempts?: number;
}): Promise<DeviceLogin> {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const tries = opts.attempts ?? 120;
  for (let i = 0; i < tries; i++) {
    await sleep(opts.intervalMs);
    const poll = await doFetch(opts.origin + "/apis/device/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ device_code: opts.deviceCode }),
    });
    // AND THE SAME GUARD ON THE POLL, for the same reason: the sentence below is what a person can act on
    // ("the account service refused this login"), and the status it names only survives if the body parsed.
    const body = (await poll.json().catch(() => ({}))) as {
      device_token?: string;
      device_id?: string;
      account?: string;
      account_email?: string | null;
      error?: string;
      message?: string;
    };
    if (poll.ok && typeof body.device_token === "string") {
      return {
        session: body.device_token,
        deviceId: body.device_id ?? opts.deviceId,
        ...(typeof body.account === "string" && body.account !== ""
          ? { account: body.account }
          : {}),
        // THE ADDRESS TRAVELS THE SAME WAY AND ON THE SAME ANSWER: `null` is the service saying this account
        // has none, which is not a state to keep and not one to fail over.
        ...(typeof body.account_email === "string" && body.account_email !== ""
          ? { accountEmail: body.account_email }
          : {}),
      };
    }
    if (body.error === "authorization_pending") continue;
    throw new Error("the account service refused this login: " + (body.error ?? poll.status));
  }
  throw new Error("nobody approved those six digits in time");
}

/**
 * THE ONE CALL loombot MAKES ON A MACHINE THAT IS ALREADY LOGGED IN. It answers with the lease to use AND, when
 * the service sends one, A NEW DEVICE SESSION - or with the reason there is none, and "not entitled" is a
 * reason rather than an exception: an account that has stopped paying must leave a machine that dials, is
 * refused by the relay, and says so in one line.
 *
 * WHY A RENEWAL ANSWERS WITH A CREDENTIAL (2026-10-19). Sessions SLIDE, and the device session is the half
 * that has to travel: the machine's credential is replaced by the call it already makes every 24 hours, and
 * `renewLeaseOnFile` is what writes it back. An answer with no `device_token` is an older account service,
 * which is why the field is optional here rather than required - this machine then keeps what it has.
 */
export async function renewLease(opts: {
  readonly account: AccountFile;
  readonly fetch?: typeof fetch;
}): Promise<
  { lease: string; session?: string; accountEmail?: string } | { reason: string }
> {
  const doFetch = opts.fetch ?? fetch;
  let answer: Response;
  try {
    answer = await doFetch(opts.account.origin + "/apis/lease", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + opts.account.session,
      },
    });
  } catch (e) {
    return {
      reason: "the account service is unreachable (" +
        (e instanceof Error ? e.message : String(e)) + ")",
    };
  }
  const body = (await answer.json().catch(() => ({}))) as {
    lease?: string;
    device_token?: string;
    account_email?: string | null;
    error?: string;
    message?: string;
  };
  if (answer.ok && typeof body.lease === "string") {
    // THE NEW SESSION COMES OUT OF THE SAME ANSWER AS THE LEASE, and it is a CREDENTIAL: the caller writes it
    // back, and it is never logged (`deps.log` is handed verdicts in `renewLeaseOnFile`, not this).
    //
    // **AND SO DOES THE ADDRESS** (2026-11-27), which is the whole reason the field is worth keeping: this
    // renewal is the ONLY call a bound machine makes that the account service answers, so it is the only place
    // an install bound before the field existed can learn its own address - `GET /apis/servers` wants a
    // browser's session, which a server does not have. Absent (an older service, or an account with no address)
    // leaves the credential exactly as it was, and nothing about the lease depends on it.
    return {
      lease: body.lease,
      ...(typeof body.device_token === "string" && body.device_token !== ""
        ? { session: body.device_token }
        : {}),
      ...(typeof body.account_email === "string" && body.account_email !== ""
        ? { accountEmail: body.account_email }
        : {}),
    };
  }
  if (body.error === "not_entitled") return { reason: "this account has no subscription" };
  // THE SERVICE NAMES ITS OWN REASON - a 401 is not always a stale session, and inventing words here costs
  // a live run. It cost one: this file sent the session as a cookie, and then nested its own headers object
  // inside itself so that no authorization header went out at all - and the unit test that should have
  // caught it was never read, because the rig was failing and the test output was scrolled past.
  return {
    reason: "the account refused the renewal: " + (body.error ?? answer.status) +
      (body.message === undefined ? "" : " - " + body.message),
  };
}

/**
 * THE ACCOUNT'S REVOKE PATTERN, as the account spells it (`src/flow.ts` `SERVER_REVOKE_PATH`), and see the
 * paragraph below for why it is a constant here instead of a `SEAM` entry.
 */
const ACCOUNT_REVOKE_PATH = "/apis/servers/:id/revoke";
/**
 * **TELL THE ACCOUNT THIS MACHINE IS LEAVING** - `POST /apis/servers/<id>/revoke`, the one revocation switch
 * the service has (`account` `flow.ts` `revokeMachine`). It is BEST EFFORT, and the answer is a REASON rather
 * than an exception: a machine that has decided to forget its session must not stay signed in because the
 * account service was unreachable, and the caller prints this line instead of propagating it.
 *
 * **ITS SPELLING IS `ACCOUNT_REVOKE_PATH` BELOW, AND IT IS NOT IN `relay/seam.ts`** (2026-11-11, the owner: the
 * product's noun is SERVER, and the account's rows are servers, so `/apis/devices/<id>/revoke` became
 * `/apis/servers/<id>/revoke`). The seam table looks like the right home for it - the account registers the
 * pattern in `flow.ts` and preflights it in `clients.ts`, this function posts to it - and it is not, for a
 * MEASURED reason: `relay/seam.generated.ts` is the BROWSER bundle's copy (`client/` imports `relay/peer/*`), so
 * an entry there ships to every served page, and `tests/client_build_test.ts` refuses a `/revoke` in that
 * bundle - it went red the moment the entry existed. So the pattern is written once per runtime that ASKS it:
 * the account's `src/flow.ts` `SERVER_REVOKE_PATH`, and this file's constant, each pinned by its own side.
 *
 * **THE BUG THIS PARAGRAPH WAS REWRITTEN FOR** (2026-10-21, card t20261021-185514-a6a4, after it had left
 * seven machine rows on the test account). Commit 99f7d23 moved every one of LOOMBOT'S OWN actions under
 * `/apis` and swept this URL up with them, so this function had been posting to
 * `https://loombot.ai/apis/devices/<id>/revoke` while the account answered that verb at
 * `/devices/<id>/revoke`. No zone route carried `/apis/*` to that service THEN (its `wrangler.toml` named
 * eleven patterns: `account*`, `auth/*`, `client/*`, `device*`, `devices*`, `lease*`, `operator*`, `signin*`,
 * and three for `traces`), so the request landed on the web site, which answers a POST to a page path with
 * **405 and an EMPTY body**. Two probes, one host, one bogus id, the same POST twice:
 * `/apis/devices/<id>/revoke` → `405`, no content-type, no body; `/devices/<id>/revoke` → `401
 * {"error":"no_session","message":"revoking a machine needs the account's own session, or that machine's own
 * device session"}`. So every Unbind revoked nothing at the account and the row stayed, and the 405 - read
 * below as "that machine is gone" - told a person the opposite of what was true.
 *
 * **THE ZONE HAS MOVED ON SINCE, SO THE PATH IS NOT THE WAGER IT WAS** (2026-11-08, card
 * t20261108-195036-075d): every machine-facing verb is under `/apis/` and ONE pattern, `loombot.ai/apis/*`,
 * carries all of them (`apps/loom-account/worker/origin.ts` `DOCUMENTED_PATTERNS`, and its offline `coverage`
 * rule) - which is why the 2026-11-11 rename above needs no zone change, and why a verb added under that
 * prefix is reachable the day it is written.
 *
 * AND THE DEVICE SESSION IS EXACTLY WHAT THAT ROUTE WANTS, which is what makes this call the right one.
 * `revokeMachine` reads a browser's account cookie first and, with none, the machine's OWN device session
 * (`readDeviceSession`: the sealed `dev` token, carrying the device id and the user), and a device session
 * may revoke the one machine it is for and no other - precisely "unbind this machine". That branch has been
 * in that service's source since 2026-10-12 and the deployed service answers it today; an earlier version of
 * this comment said the route read `accountOf` only and 401'd a device, which was read off the source without
 * ever asking the service.
 */
export async function revokeSelf(opts: {
  readonly account: AccountFile;
  readonly fetch?: typeof fetch;
  /**
   * WHERE THIS WORKDIR'S OWN DEVICE CREDENTIAL LIVES (`relayPathOf`), for the answer a machine the account no
   * longer has gets - see below. Handed in rather than derived: this module knows an account, and a workdir
   * belongs to the caller.
   */
  readonly relayPath?: string;
}): Promise<{ revoked: true } | { reason: string; gone?: boolean }> {
  const doFetch = opts.fetch ?? fetch;
  try {
    const answer = await doFetch(
      opts.account.origin +
        ACCOUNT_REVOKE_PATH.replace(":id", encodeURIComponent(opts.account.deviceId)),
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + opts.account.session,
        },
      },
    );
    if (answer.ok) return { revoked: true };
    // A BODY THAT WILL NOT PARSE IS A FACT, NOT A FAILURE TO SWALLOW: every answer this service gives on its
    // own routes is JSON (`account` `src/http.ts` `failure`), so `null` here means something else is answering
    // that path - a proxy, or the site at a path the service does not own, which is exactly the shape of the
    // bug above. A bare status must never be printed as though the account had said it.
    const body = (await answer.json().catch(() => null)) as
      | { error?: string; message?: string }
      | null;
    const said = (body?.error ?? answer.status) +
      (body?.message === undefined ? "" : " - " + body.message);
    const notJson = body === null
      ? " -- and that answer was not JSON (content-type " +
        (answer.headers.get("content-type") ?? "absent") +
        "), so it is not this service's own words: something else answers that path"
      : "";
    // **ONE ANSWER IS ABOUT THE ACCOUNT, EVERY OTHER ONE IS A REFUSAL, AND THE STATUS ALONE DECIDES NEITHER**
    // (2026-10-21). `404 no_such_device` is the account saying it holds no LIVE machine of that id for that
    // user (`revokeDevice` matches `revoked_at IS NULL`), and that is what a machine somebody removed from the
    // account page gets on its own Unbind. It is the dead end the sentence below exists for: "remove this
    // machine from the machine list" would send the person back to the act that took it off, and "press
    // Unbind again" cannot answer differently. What IS left is this workdir's own credential, and deleting it
    // is how the machine starts over.
    if (answer.status === 404 && body?.error === "no_such_device") {
      return {
        gone: true,
        reason: "the account has no live machine of this id any more: " + said +
          " -- this machine is not on that account's machine list, so there is nothing there to unbind for " +
          "it, and pressing Unbind again will get this same answer. What is left of the binding here is " +
          "this workdir's own device key, at " + (opts.relayPath ?? ".loom/relay.json") +
          ", and deleting that file is how this machine starts over.",
      };
    }
    // EVERYTHING ELSE IS THE ACCOUNT REFUSING *THIS DEVICE*, AND THAT IS NOT THE SAME FACT. A 401, a 403 or a
    // 405 means the account would not take this revocation and may still be listing this machine; reporting
    // it as "no machine of this id any more" claims a row is gone that is not there - which is how a revoke
    // that never happened went unnoticed for seven runs. A 4xx without an `error` of its own, and a 5xx, get
    // the same treatment: the number, and whatever else was in the answer.
    return { reason: "the account would not revoke this machine: " + said + notJson };
  } catch (e) {
    return {
      reason: "the account service is unreachable (" +
        (e instanceof Error ? e.message : String(e)) + ")",
    };
  }
}

/**
 * RENEW AND PUT IT WHERE THIS STACK READS IT. The lease is this machine's FOR ONE STACK, and it goes to THE
 * WORKDIR's own file - `<scope>/.loom/lease.json` (`leasePathOf` above), which carries `deps.origin`, the
 * environment's answer - so a renewal aimed at the dev account writes a lease the prod stack will not read,
 * and there is exactly one answer to "where does a lease live": `writeLease` writes it and `readLease`
 * (below) reads it.
 *
 * NOTHING HERE WRITES `~/.loom/config.json`. A renewal is not a config edit, and on a stack that did not ask
 * for it a renewal that edited the config would be the sharing this storage exists to prevent: the relay
 * section is read for its url and deviceKey and left exactly as it is.
 */
export async function renewLeaseOnFile(deps: AccountDeps): Promise<string> {
  const account = await readAccount(deps);
  if (account === null) return "no account on this machine";
  if (relayConfigOf({ scope: deps.scope ?? Deno.cwd() }) === null) {
    return "no relay section on this workdir";
  }
  const fresh = usableLease(await readLease(deps), account.deviceId, deps.now ?? Date.now());
  if (fresh !== null) return "the lease on file is still usable";
  const got = await renewLease({ account, fetch: deps.fetch });
  if ("reason" in got) return got.reason;
  // **THE NEW SESSION GOES ON FILE FIRST, AND A WRITE THAT FAILED IS SAID RATHER THAN HIDDEN** (2026-10-19).
  // The renewal answered with a credential this machine has to keep, and writing it is the dangerous half: a
  // machine that lost its credential to a half-written file is a machine somebody has to walk to and type six
  // digits into. So the old file is untouched until the new one is whole (`writeAccount` writes a temp file and
  // renames), a failure names what is STILL THERE, and the service has not recalled the token the machine
  // holds - so the next renewal tries again and nothing about this machine's access changed today.
  const trouble: string[] = [];
  // **THE ADDRESS HEALS ON THIS WRITE, WITH NO RE-BIND AND NO EXTRA CALL** (2026-11-27). A credential written
  // before the field existed has none, and this renewal is the only answer a bound machine ever receives that
  // could carry one - so it is written back HERE, on the same atomic write as the slid session rather than in a
  // second one. "Re-bind to see your address" is exactly the migration the field was added early to avoid.
  //
  // ONE WRITE, AND ONLY WHEN SOMETHING MOVED: a renewal that answered neither a new session nor an address
  // leaves the file untouched, so an ordinary day costs no disk write at all.
  const slid = typeof got.session === "string" && got.session !== ""
    ? got.session
    : account.session;
  const named = typeof got.accountEmail === "string" && got.accountEmail !== ""
    ? got.accountEmail
    : account.accountEmail;
  if (slid !== account.session || named !== account.accountEmail) {
    try {
      await writeAccount({
        ...account,
        session: slid,
        ...(named === undefined ? {} : { accountEmail: named }),
      }, deps);
    } catch (e) {
      trouble.push(
        "the new session could not be written, so this machine is still holding the one it had (" +
          (e instanceof Error ? e.message : String(e)) + ")",
      );
    }
  }
  // AND THE LEASE LANDS EITHER WAY, WITH ITS OWN FAILURE SAID RATHER THAN THROWN. It used to throw here, and
  // the reason for the change is where this runs: a renewal happens in the BACKGROUND - a serve loop and a
  // cron both call this - and a tick that throws is a line nobody reads. The lease already on file is still
  // there (that write is atomic too) and the next renewal tries again.
  try {
    await writeLease(got.lease, deps);
  } catch (e) {
    trouble.push(
      "the lease could not be written, so this machine is still holding the one it had (" +
        (e instanceof Error ? e.message : String(e)) + ")",
    );
  }
  return trouble.length === 0 ? "renewed" : "renewed, but " + trouble.join("; ");
}

/**
 * THE COMMAND A PERSON RUNS, because a machine has to log in ONCE before any of the above does anything:
 *
 *     ACCOUNT_ORIGIN=https://loombot.ai deno run -A loombot/account.ts login
 *     deno run -A loombot/account.ts renew      # one renewal, for a cron or for seeing why not
 *
 * THERE IS NO --origin FLAG ANY MORE (2026-10-15). WHICH STACK THIS MACHINE IS ON IS THE ENVIRONMENT:
 * `ACCOUNT_ORIGIN`, the same variable loombot reads, default https://loombot.ai. A flag here was a SECOND answer
 * to a question that must have exactly one - a machine signed into dev by flag and then started as prod would
 * hold a dev credential on a prod server, which is what reading the origin from one place prevents.
 *
 * The six digits are printed only on a terminal (`pairBanner`'s rule, for the same reason: a code that reaches
 * a log is a code somebody else can use). The device key comes from THIS WORKDIR's relay section, and a
 * workdir that has never bound is GIVEN one as this command runs (`relaySectionFor`, 2026-10-19) - so
 * “log in” is a command a machine with no identity yet can actually run.
 */
if (import.meta.main) {
  // **THE VERB IS ARGUMENT 0, WHICH IS WHERE IT IS** (2026-10-19). `Deno.args` is the ARGUMENTS and nothing
  // else - it does not carry the script name - so the line below used to read `const [, sub, ...rest]`, which
  // took the verb out of argument 1 and DROPPED ARGUMENT 0 IN SILENCE. `deno run -A loombot/account.ts login`,
  // the spelling the header above documents, printed the usage line and never reached the device flow, while
  // `x login` - a placeholder nobody would type on purpose - was the spelling that worked. There is ONE
  // spelling now and it is the documented one; the placeholder is refused BY NAME below, because the silent
  // agreement between "no verb" and "the verb, one argument over" is what kept this shape invisible.
  const [sub, ...rest] = Deno.args;
  const flag = (name: string): string | undefined => {
    const i = rest.indexOf("--" + name);
    return i < 0 ? undefined : rest[i + 1];
  };
  /**
   * THE PORT THIS SERVER WILL SERVE ON, from `--port` or from `DEFAULT_PORT` - and a bad one is REFUSED BY
   * NAME (2026-11-10). Half a server's identity is a port, so `--port 0` or `--port 78oo` must not quietly
   * become some other number: `Number("78oo")` is NaN and `NaN` would derive an id nobody could ever dial.
   */
  const portFlag = (text: string | undefined): number => {
    if (text === undefined) return DEFAULT_PORT;
    const port = Number(text);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(
        "--port wants a port number (1..65535) and this run had " + JSON.stringify(text) +
          "\n" + usage,
      );
    }
    return port;
  };
  // THE ONE READING, for every verb below: `login` writes this stack's credential and `renew` renews this
  // stack's lease, and neither takes an origin from anywhere else.
  const origin = accountOrigin();
  const usage = "usage: login [--name <how you will know this machine>] [--port N] | renew" +
    "\n  which account this machine talks to is ACCOUNT_ORIGIN (default " + DEFAULT_ACCOUNT_ORIGIN +
    "), and the relay a workdir's identity is minted against is RELAY_ORIGIN (default " +
    DEFAULT_RELAY_ORIGIN + ")" +
    "\n  --port N is the port the loombot this workdir will serve from listens on (default " +
    DEFAULT_PORT +
    "): a server's identity is its key PLUS its port, so a server started with --port N" +
    "\n  logs in with --port N, and a login for one port does not admit a server on another.";
  /**
   * EVERY REFUSAL NAMES THE ARGUMENT IT READ (2026-10-19), which is why this is a function and not one
   * `throw new Error(usage)` in the last branch. ONE STRING COVERED THREE DIFFERENT FAULTS - no verb at all,
   * a word that is not a verb, and the verb you meant sitting one argument over - so a test that spawned any
   * of the three and asserted that string was green whichever one it had actually caused, and a person
   * reading it could not tell which mistake they had made. (Personal library,
   * `a-refusal-test-cannot-name-its-branch`.)
   */
  const refuse = (because: string): never => {
    throw new Error(because + "\n" + usage);
  };
  if (sub === "login") {
    if (!Deno.stdout.isTerminal()) {
      throw new Error(
        "the six digits are shown on a terminal and nowhere else: run this where you can read it",
      );
    }
    // WHICH WORKDIR IS THIS: where the command was run, which is what `loombot/main.ts` makes the scope too.
    const scope = Deno.cwd();
    // **AND IT IS GIVEN A DEVICE KEY IF IT HAS NONE, which is why the refusal that used to stand here is
    // gone.** “no relay section in …, so there is no device key to log in with” asked a person to type
    // a secret only the machine can make (2026-10-19): the same mint the panel's Bind presses is
    // `relaySectionFor`, so a workdir that has never bound can be logged in with one command. A file that
    // will not parse still refuses, in the reader's own words, and is never replaced.
    // **THE PORT IS REQUIRED BY THE IDENTITY AND OPTIONAL TO A PERSON** (2026-11-10): this command runs in a
    // workdir, not inside the server, so it has no running server's port to read - the person's own `--port`
    // is the fact, and `DEFAULT_PORT` is what they get when they type none, which is exactly what a loombot
    // started with no `--port` uses. A login at the wrong port is REFUSED BY NAME at dial time rather than
    // silently dialling as a stranger (`loombot/relay.ts` `idMismatch` prints the corrected address).
    const port = portFlag(flag("port"));
    const section = await relaySectionFor({
      scope,
      port,
      log: (line) => console.log("  " + line),
    });
    const name = flag("name") ?? Deno.hostname();
    const got = await deviceFlow({
      origin,
      name,
      deviceKey: section.deviceKey,
      port,
      show: (line) => console.log(line),
    });
    await writeAccount({
      origin,
      deviceId: got.deviceId,
      account: got.account,
      // THE ADDRESS FROM THE SAME EXCHANGE (2026-11-27), so the credential this command writes is already whole
      // and nothing has to be healed later.
      accountEmail: got.accountEmail,
      session: got.session,
    }, { scope, origin });
    console.log(
      "  this server (port " + port + ") is now known as " + got.deviceId + " to " + origin,
    );
    // THE WORKDIR'S LEASE, because the lease carries the device id it was issued to and this command ran in
    // one workdir: without the scope here the renewal has nowhere to write it (found by running it, 2026-10-18).
    console.log("  " + (await renewLeaseOnFile({ scope, origin })));
  } else if (sub === "renew") {
    console.log(await renewLeaseOnFile({ scope: Deno.cwd(), origin }));
  } else if (sub === undefined) {
    // NOTHING TO READ: the one word this command needs was not given.
    refuse("no verb: argument 0 IS the verb (`login` or `renew`), and this run had no arguments");
  } else if (rest[0] === "login" || rest[0] === "renew") {
    // THE PLACEHOLDER SPELLING, REFUSED BY NAME. `x login` is what a reader who learned this command while
    // argument 0 was being dropped was taught, and that reader has to be told WHICH ARGUMENT the verb was
    // read from - a usage line says nothing about where the verb goes, which is why this was invisible.
    refuse(
      "argument 0 is `" + sub + "`, which is not a verb, and argument 1 is `" + rest[0] +
        "`, which is one: the verb is the FIRST argument, so drop the leading `" + sub + "`",
    );
  } else {
    refuse("`" + sub + "`, read from argument 0, is not a verb: the verbs are `login` and `renew`");
  }
}
