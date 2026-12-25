// The credential chain, hermetic.
//
// The chain is the AWS SDK's, so what is worth testing is not that we implement the stages, but that
// the two we depend on still resolve THROUGH the SDK, and that a profile with nothing usable still
// fails loudly rather than returning junk. Losing either would look exactly like a working loom until
// the first Bedrock call.
import { assert, assertEquals, assertRejects } from "@std/assert";
import { awsCredentials, profileName, resolveRegion } from "../loom/providers/aws_creds.ts";
import { withFakeAws } from "./fixtures/fake_rejecting_providers.ts";
import { scratchDirSync } from "./fixtures/scratch.ts";

/**
 * Run with a scrubbed AWS_* environment plus whatever the case needs.
 *
 * Delegates to `withFakeAws`, which owns the save/clear/restore AND SERIALISES it: `deno test --parallel`
 * puts every test file in one process with one environment, so the inline version of this helper raced
 * every sibling that also swapped AWS variables. `null` for the endpoint because nothing here makes a
 * Bedrock call — these tests are about the chain and the region lookup, not about reaching a service.
 *
 * The defaults `withFakeAws` sets are then overridden away: this file's whole subject is what the chain
 * does with a given environment, so a default `AWS_ACCESS_KEY_ID` would answer the question for it. IMDS
 * stays disabled, and that is a default rather than an override here — on a developer machine it is a
 * link-local address that never answers, which turns "no credentials" into a multi-second connect timeout
 * instead of a fast failure.
 */
async function withEnv<T>(
  vars: Record<string, string | undefined>,
  fn: () => T | Promise<T>,
): Promise<T> {
  return await withFakeAws(null, async () => await fn(), {
    AWS_ACCESS_KEY_ID: undefined,
    AWS_SECRET_ACCESS_KEY: undefined,
    AWS_REGION: undefined,
    ...vars,
  });
}

Deno.test("creds: env vars resolve through the SDK chain", async () => {
  const c = await withEnv({
    AWS_ACCESS_KEY_ID: "AKIAENV",
    AWS_SECRET_ACCESS_KEY: "envsecret",
    AWS_SESSION_TOKEN: "envtoken",
  }, () => awsCredentials()());
  assertEquals(c.accessKeyId, "AKIAENV");
  assertEquals(c.sessionToken, "envtoken");
});

Deno.test("creds: static keys from the AWS_PROFILE section", async () => {
  const dir = scratchDirSync("loom-aws-");
  Deno.writeTextFileSync(
    `${dir}/credentials`,
    `[default]\naws_access_key_id = AKIADEFAULT\naws_secret_access_key = d\n\n` +
      `# a comment\n[work]\naws_access_key_id = AKIAWORK\naws_secret_access_key = w\naws_session_token = t\n`,
  );
  const c = await withEnv(
    { AWS_PROFILE: "work", AWS_SHARED_CREDENTIALS_FILE: `${dir}/credentials` },
    () => awsCredentials()(),
  );
  assertEquals(c.accessKeyId, "AKIAWORK");
  assertEquals(c.sessionToken, "t");

  // No AWS_PROFILE -> `default`.
  const d = await withEnv(
    { AWS_SHARED_CREDENTIALS_FILE: `${dir}/credentials` },
    () => awsCredentials()(),
  );
  assertEquals(d.accessKeyId, "AKIADEFAULT");
  Deno.removeSync(dir, { recursive: true });
});

Deno.test("creds: a NAMED profile with no usable keys REJECTS, even where the host has credentials", async () => {
  const dir = scratchDirSync("loom-aws-");
  // Non-standard key names (as some internal tooling writes) are NOT credentials.
  Deno.writeTextFileSync(`${dir}/credentials`, `[odd]\naws_access_key = x\naws_secret = y\n`);
  // THE HOST'S OWN IDENTITY, the way a cloud container offers it: a credentials endpoint in the
  // environment. The SDK's full chain reaches it after the profile, so without the rule this answers
  // AKIAHOST — a misconfigured profile signing as somebody else.
  const host = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    () =>
      Response.json({
        AccessKeyId: "AKIAHOST",
        SecretAccessKey: "h",
        Token: "t",
        Expiration: new Date(Date.now() + 3_600_000).toISOString(),
      }),
  );
  try {
    const env = {
      AWS_SHARED_CREDENTIALS_FILE: `${dir}/credentials`,
      AWS_CONFIG_FILE: `${dir}/config`,
      AWS_CONTAINER_CREDENTIALS_FULL_URI: `http://127.0.0.1:${host.addr.port}/creds`,
    };
    // Named by the environment, and named by the caller (a provider entry's `profile`).
    for (const [how, named] of [["AWS_PROFILE", undefined], ["an entry's profile", "odd"]]) {
      const e = await assertRejects(
        () =>
          withEnv(
            { ...env, AWS_PROFILE: named ? undefined : "odd" },
            () => awsCredentials(named)(),
          ),
        Error,
        undefined,
        how + " must not fall through to the host's credentials",
      );
      assert(/odd|credential|profile/i.test(e.message), `should say what failed: ${e.message}`);
    }
    // NO profile named: the full chain, host endpoint included — the rule is about a NAME, not a ban.
    const c = await withEnv(env, () => awsCredentials()());
    assertEquals(c.accessKeyId, "AKIAHOST");
  } finally {
    await host.shutdown();
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("region: env, then the profile's config section, then us-east-1", async () => {
  const dir = scratchDirSync("loom-aws-");
  Deno.writeTextFileSync(
    `${dir}/config`,
    `[default]\nregion = eu-west-1\n\n[profile work]\nregion = ap-south-1\n`,
  );
  assertEquals(await withEnv({ AWS_REGION: "us-west-2" }, resolveRegion), "us-west-2");
  assertEquals(
    await withEnv({ AWS_PROFILE: "work", AWS_CONFIG_FILE: `${dir}/config` }, resolveRegion),
    "ap-south-1",
  );
  assertEquals(await withEnv({ AWS_CONFIG_FILE: `${dir}/config` }, resolveRegion), "eu-west-1");
  assertEquals(await withEnv({ AWS_CONFIG_FILE: `${dir}/none` }, resolveRegion), "us-east-1");
  Deno.removeSync(dir, { recursive: true });
});

Deno.test("profileName: AWS_PROFILE, else default", async () => {
  assertEquals(await withEnv({ AWS_PROFILE: "p" }, profileName), "p");
  assertEquals(await withEnv({}, profileName), "default");
});
