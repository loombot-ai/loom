// THE PHONE SHELL, GENERATED: `relay/worker/assets/index.html` is `phonePage()` and nothing else.
//
// WHY THIS IS NOT PART OF `build.ts`. That file writes the page bundle and the service worker, and this file
// needs `phonePage()` - which lives in `relay/peer_page.ts`, which imports `build.ts`. Importing it from there
// is a cycle, and the shape that matters is not the module graph but the RUN: `build.ts` as main awaits the
// dynamic import, the import waits for `build.ts` to finish evaluating, and Deno kills it with "top-level
// await promise never resolved". Measured, not reasoned about. Here the imports go one way only.
//
//     deno run -A relay/peer/shell.ts
import { phonePage } from "../peer_page.ts";

if (import.meta.main) {
  const shell = phonePage();
  await Deno.writeTextFile(new URL("../worker/assets/index.html", import.meta.url), shell);
  console.log("relay/worker/assets/index.html: " + shell.length + " bytes");
}
