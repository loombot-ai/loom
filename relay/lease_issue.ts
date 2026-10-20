// THE ISSUER SIDE OF A LEASE: this file HOLDS AND USES THE PRIVATE KEY, so it runs where the issuer runs (a person
// machine, later a small service) and NEVER inside the relay Worker. `loom-hq/apps/loom-relay/*` must not import it, and the
// source contract there (`loom-hq/apps/loom-relay/contract.ts`, `no-private-key-in-the-worker`) asserts that.
//
// The two halves are deliberately separate files: `lease.ts` is the format plus the verification the Worker bundles
// (public key, no secret), and this is the signing half. A design that put both in one file would put the private
// key one import away from the thing that must never be able to mint access.
//
// WHILE THE RELAY IS IN CLOSED BETA THIS IS THE WHOLE "ACCOUNT SYSTEM": a command that signs one lease for one
// device by hand. The account string is the issuer business, not the relay: the relay only ever reads who it was
// issued to, never decides it.
//
//     deno run -A relay/lease_issue.ts --new-key ~/.loom/relay-lease.jwk
//     deno run -A relay/lease_issue.ts --key ~/.loom/relay-lease.jwk --account xiaohu --device <32 hex> --days 30
//
// WHAT IT PRINTS GOES IN THE CONFIG, in the relay section, as a "lease" field beside url and deviceKey:
//
//     ~/.loom/config.json:  "relay": { "url": ..., "deviceKey": ..., "lease": "<the line above>" }
//
// That section is what a phone copies (and what loomd reads), so putting the lease there is the whole of
// "the phone gets its own copy" - no second file, no second mechanism.
//
// A MACHINE THAT HAS SIGNED INTO AN ACCOUNT DOES NOT READ THAT FIELD (2026-10-15): a lease is kept PER
// STACK, in the WORKDIR's own `<scope>/.loom/lease.json` (`loomd/account.ts` `leasePathOf`, which carries the
// stack as a field) - this line named a `~/.loom/accounts/<stack>.lease.json` that has not been read, moved or
// written since 2026-10-18, and a person looking there for a lease finds nothing. The config's `lease` is
// honored only for the stack it can belong to, and this hand-run form is for a machine with no account at all;
// sign-in and renewal are the path for every other machine.

import {
  CLIENT_PREFIX,
  type ClientLease,
  type Lease,
  LEASE_PREFIX,
  LEASE_VERSION,
  leasePayload,
} from "./lease.ts";

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** A fresh signing key. The public half is what a Worker deployment is configured with; the private half is a file. */
export async function newLeaseKey(): Promise<{ jwk: JsonWebKey; publicKeyB64: string }> {
  const pair = await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ]) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const publicKeyB64 = b64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  return { jwk, publicKeyB64 };
}

/** Sign one statement. Deterministic: Ed25519 needs no random nonce, so the same key and lease give one string. */
export async function signLease(privateJwk: JsonWebKey, lease: Lease): Promise<string> {
  const key = await crypto.subtle.importKey("jwk", privateJwk, "Ed25519", false, ["sign"]);
  const payload = leasePayload(lease);
  const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", key, payload));
  return LEASE_PREFIX + LEASE_VERSION + "." + b64url(payload) + "." + b64url(signature);
}

/**
 * SIGN ONE PHONE'S STATEMENT. The same key, the same primitive, the same three-part shape and NOW THE SAME
 * PAYLOAD WRITER as above - only the prefix differs, so a deployment cannot end up with two signing rules
 * that drift apart. The account calls this one for the lease a phone is handed; a revoked phone is simply
 * not renewed.
 */
export async function signClientLease(privateJwk: JsonWebKey, lease: ClientLease): Promise<string> {
  const key = await crypto.subtle.importKey("jwk", privateJwk, "Ed25519", false, ["sign"]);
  const payload = leasePayload(lease);
  const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", key, payload));
  return CLIENT_PREFIX + LEASE_VERSION + "." + b64url(payload) + "." + b64url(signature);
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf("--" + name);
  return i >= 0 ? args[i + 1] : undefined;
}

if (import.meta.main) {
  const args = Deno.args;
  const fresh = flag(args, "new-key");
  if (fresh) {
    const { jwk, publicKeyB64 } = await newLeaseKey();
    await Deno.writeTextFile(fresh, JSON.stringify(jwk) + "\n");
    console.log("wrote " + fresh + " (keep it out of every repository)");
    console.log("the Worker deployment needs this public key:");
    console.log("  LEASE_PUBLIC_KEY = " + publicKeyB64);
    Deno.exit(0);
  }
  const keyFile = flag(args, "key");
  const account = flag(args, "account");
  const device = flag(args, "device");
  const days = Number(flag(args, "days") ?? "30");
  if (!keyFile || !account || !device) {
    console.error("usage: --key <jwk file> --account <name> --device <32 hex> [--days 30]");
    console.error("the lease goes on stdout; a machine reads it from ~/.loom/relay-lease, so:");
    console.error("  deno run -A relay/lease_issue.ts --key ~/.loom/relay-lease.jwk \\");
    console.error("    --account you --device <32 hex> --days 30 > ~/.loom/relay-lease");
    console.error("   or: --new-key <file to write>");
    Deno.exit(2);
  }
  const jwk = JSON.parse(await Deno.readTextFile(keyFile)) as JsonWebKey;
  const wire = await signLease(jwk, {
    account,
    deviceId: device,
    exp: Date.now() + days * 86_400_000,
  });
  console.log(wire);
}
