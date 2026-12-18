// A RUN FILE'S TEXT, SYNCHRONOUSLY, for a test that reads one in a sync helper or a polling loop: `path`,
// else `path.gz` gunzipped - the rule `loom/run_gzip.ts` `readRunFile` applies (async) for every
// production reader. A session's run keeps a finished file gzipped, so a test that reads one by its plain
// name reads it through this. Because this hides a missing `.gz` from every test, a PRODUCTION reader that
// forgot the `.gz` would pass them all - which is what `tests/run_file_readers_test.ts` guards against.
import { gunzipSync } from "node:zlib";

export function runTextSync(path: string): string {
  try {
    return Deno.readTextFileSync(path);
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  return new TextDecoder().decode(gunzipSync(Deno.readFileSync(path + ".gz")));
}
