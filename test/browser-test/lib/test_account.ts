import { precondition } from "./rig.ts";

/**
 * **THE TEST ACCOUNT IS NOT IN THIS REPOSITORY** (owner, 2026-12-05: 测试账号的任何东西都应该移到个人库).
 *
 * A rig signs in as ONE account, and which one is a fact about a DEPLOYMENT and a MACHINE rather than
 * about this code: the address, the user id, and the store the password lives in are in the private
 * library entry `test-account`. What is here is the shape of the check - the rig signs in, reads back who
 * it is, and REFUSES TO BIND if that is not the account it was told to be. A rig that signed in as the
 * owner would be the exact thing the card forbids.
 *
 * `RIG_TEST_IDENTITY` names the identity the dev door hands back. Its default is the door own row
 * (`apps/loom-account/src/dev.ts`), which is one fixed identity by design.
 */
export const TEST_IDENTITY = Deno.env.get("RIG_TEST_IDENTITY") ?? "dev:agent-test";

/** The test account's sign-in is on this machine (`DEV_LOGIN` in ~/.loom.dev.vars), or the rig exits 3. */
export function needsTestAccount(): void {
  const store = (Deno.env.get("HOME") ?? "") + "/.loom.dev.vars";
  let text = "";
  try {
    text = Deno.readTextFileSync(store);
  } catch { /* no store */ }
  if (!/^DEV_LOGIN=/m.test(text)) {
    precondition(
      "no DEV_LOGIN in " + store + ": the test account's sign-in is not on this machine",
    );
  }
}
