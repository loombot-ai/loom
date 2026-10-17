// THE PHONE'S SHELL, AS A FUNCTION: `phonePage()` and nothing else. What WRITES it is the edge's build
// (`loom-hq/apps/loom-relay`), because the document that serves it is the edge's asset (2026-10-17: the
// content is this repository's page and the home is that one).
//
// WHY THIS IS NOT PART OF `build.ts`. That file writes the page bundle and the service worker, and this file
// needs `phonePage()` - which lives in `relay/peer_page.ts`, which imports `build.ts`. Importing it from there
// is a cycle, and the shape that matters is not the module graph but the RUN: `build.ts` as main awaits the
// dynamic import, the import waits for `build.ts` to finish evaluating, and Deno kills it with "top-level
// await promise never resolved". Measured, not reasoned about. Here the imports go one way only.
//
//     deno run -A relay/peer/shell.ts    # prints the size, writes nothing
import { phonePage } from "../peer_page.ts";

if (import.meta.main) {
  console.log(
    "the phone's shell: " + phonePage().length + " bytes (written by loom-hq/apps/loom-relay)",
  );
}
