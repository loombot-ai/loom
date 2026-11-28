// AWS credentials and region for the Bedrock client.
//
// Both come from the AWS SDK's own resolvers, and this file is what is left after deleting the
// versions that did not: **a subprocess and an ini parser**.
//
// It used to shell out to `aws configure export-credentials` for everything past static keys — SSO,
// `credential_process`, `role_arn` + `source_profile`, ECS, IMDS — on the reasoning that
// reimplementing the chain was not worth it. That reasoning was right and the conclusion was wrong:
// the chain is a LIBRARY, not just a CLI. `fromNodeProviderChain()` is every one of those stages
// in-process (`@aws-sdk/credential-provider-{sso,ini,process,imds,node}`), so the shell-out bought
// nothing and cost the thing that matters most for a gym trial: **loom could not authenticate at all
// in a container without the AWS CLI installed**, and said so by telling you to run a command that
// was not there.
//
// Refresh still happens without restarting loom, by a better mechanism than re-reading per request:
// the provider is memoised WITH its expiry, so it re-resolves when the credentials actually expire.
// An `ada credentials update` or `aws sso login` mid-run issues STS session credentials, which carry
// an expiration, so that is the case this covers.
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import type { BedrockRuntimeClientConfig } from "@aws-sdk/client-bedrock-runtime";
import { loadSharedConfigFiles } from "@smithy/shared-ini-file-loader";

/**
 * WHERE a Bedrock client points, when the caller knows and does not want the process to decide.
 *
 * Every field is optional and every one falls back to the resolution below, so the default path — a bare
 * `loom`, `factory.ts` — is unchanged: region from `AWS_REGION` then the profile, credentials from the
 * standard chain, the endpoint from the SDK.
 *
 * This exists because `BedrockProvider` was the ONE provider in this repo that could not be told where to
 * point. `OpenAIProvider` takes `baseUrl` and `apiKey` as arguments and says why in its own comment —
 * "READ FROM THE ENVIRONMENT IN `factory.ts` ONLY ... a provider is given its key, never looks for it" —
 * and `AnthropicProvider` takes a `url`. Bedrock instead called the resolvers itself, so the only lever
 * over it was the PROCESS, which had two costs that were not test-only:
 *
 * - **One AWS identity per process.** Sub-agents and the compactor share a process with their root, so a
 *   per-agent region or account was not expressible: the provider could be handed a different `modelId`
 *   and nothing else. Falling back to a second region on a throttle had the same problem.
 * - **Tests had to mutate process-global env**, five files of them, which raced under
 *   `deno test --parallel` (see `withFakeAws`) and produced a red 37-file subset, which while the repo kept
 *   a lane table also made that table's calibration unrunnable. The lock there made that safe; this is what
 *   makes it unnecessary.
 */
export interface AwsTarget {
  /** Skip `resolveRegion()` — `AWS_REGION`, then the profile's, then `us-east-1`. */
  region?: string;
  /** Skip the SDK's endpoint for the region. A local server in a test, or a VPC endpoint. */
  endpoint?: string;
  /**
   * SPEAK HTTP/1.1 TO IT. Off by default, which means HTTP/2 — the SDK's own default for
   * bedrock-runtime, and what a VPC endpoint, a gateway and the service itself all speak.
   *
   * Set from ONE place: the `#http=1.1` fragment on a spec's `@URL` (`factory.ts` `splitModelSpec`), for
   * an endpoint that speaks HTTP/1.1 only. There is no environment variable and no entry field for it —
   * a second spelling of one decision is how the two come to disagree.
   */
  http1?: boolean;
  /**
   * Skip the standard chain. The client's own credentials type, so anything the SDK accepts is accepted
   * here: static keys, or a provider FUNCTION the client calls when it needs to sign (which is what
   * `awsCredentials()` returns — a `Promise` of keys is not one, and the type says so).
   */
  credentials?: BedrockRuntimeClientConfig["credentials"];
}

/** The profile a bare `loom` uses. Exported because the region lookup and the tests both need it. */
export function profileName(): string {
  return Deno.env.get("AWS_PROFILE") ?? Deno.env.get("AWS_DEFAULT_PROFILE") ?? "default";
}

/**
 * The standard credential chain, as a provider the client calls when it needs to sign.
 *
 * Built ONCE per provider instance rather than per request: the SDK's own memoisation is
 * expiry-aware, so re-creating it per call would only discard a valid cache.
 */
export function awsCredentials(): ReturnType<typeof fromNodeProviderChain> {
  return fromNodeProviderChain();
}

/**
 * `AWS_REGION` → the profile's region in `~/.aws/config` → `us-east-1`.
 *
 * loom resolves this itself rather than leaving it to the client for one reason: the SDK THROWS
 * `Region is missing` when it cannot find one, and a default region is friendlier than a stack trace
 * for someone who has credentials but has never set a region. The ini reading is the SDK's
 * (`loadSharedConfigFiles` strips the `profile ` prefix and honours `AWS_CONFIG_FILE`), which is
 * where the hand-rolled parser went — it did not know about `sso-session` sections and never would.
 */
export async function resolveRegion(): Promise<string> {
  const env = Deno.env.get("AWS_REGION") ?? Deno.env.get("AWS_DEFAULT_REGION");
  if (env) return env;
  // `ignoreCache`, because the loader memoises by default and loom reads this per provider
  // construction — a test (or a person) changing `AWS_CONFIG_FILE` must not see the previous file.
  const files = await loadSharedConfigFiles({ ignoreCache: true }).catch(() => null);
  const section = files?.configFile?.[profileName()];
  return section?.region ?? "us-east-1";
}
