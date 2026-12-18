/// <reference no-default-lib="true" />
/// <reference lib="deno.worker" />
/**
 * A SIBLING ISOLATE that watches the AWS endpoint variable (`tests/env_isolation_test.ts`, "a fake-AWS window
 * never leaves the endpoint UNSET"). Started as a Worker: the environment is the process's, shared with the
 * test's isolate. For `ms` milliseconds it reads the variable as fast as it can and counts the reads that found
 * it UNSET - the gap the import-time install in `fake_rejecting_providers.ts` would fill with the wall.
 */
const K = "AWS_ENDPOINT_URL_BEDROCK_RUNTIME";
self.onmessage = (e: MessageEvent<{ ms: number }>) => {
  let reads = 0, unset = 0;
  const end = Date.now() + e.data.ms;
  while (Date.now() < end) {
    reads++;
    if (Deno.env.get(K) === undefined) unset++;
  }
  self.postMessage({ reads, unset });
};
