/// <reference no-default-lib="true" />
/// <reference lib="deno.worker" />
/**
 * A SIBLING ISOLATE that watches the AWS endpoint variable (`tests/env_isolation_test.ts`, "a fake-AWS window
 * never leaves the endpoint UNSET"). Started as a Worker: the environment is the process's, shared with the
 * test's isolate. Until the test raises `stop` (slot 0 of a shared buffer, because this loop never yields to
 * read a message; slot 1 is the loop's own `started`) it reads the variable as fast as it can and counts the
 * reads that found it UNSET - the gap the import-time install in `fake_rejecting_providers.ts` would fill with
 * the wall. The TEST decides when it has opened enough windows: on a clock alone, a sibling file holding the
 * window lock for the whole sample left that test one window.
 */
const K = "AWS_ENDPOINT_URL_BEDROCK_RUNTIME";
self.onmessage = (e: MessageEvent<{ stop: SharedArrayBuffer }>) => {
  let reads = 0, unset = 0;
  const stop = new Int32Array(e.data.stop);
  Atomics.store(stop, 1, 1); // started: the test opens no window before the first read
  while (Atomics.load(stop, 0) === 0) {
    reads++;
    if (Deno.env.get(K) === undefined) unset++;
  }
  self.postMessage({ reads, unset });
};
