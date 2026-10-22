// THE BUNDLER SEAM THE RELAY'S BROWSER BUILDS GO THROUGH: one runner, and no artifact of its own.
//
// WHY A BUNDLE AT ALL, AND WHY IT IS A STEP RATHER THAN AN IMPORT. A browser cannot parse a type annotation
// and cannot resolve a bare specifier, so the graph is FLATTENED once, out of tree, into one file. DENO'S OWN
// BUNDLER, rather than a second dependency for one artifact: `deno bundle` resolves the project's import map
// (so `@noble/ciphers` comes from the same `deno.lock` as everything else) and it is already the toolchain.
//
// WHO RUNS IT. `tools/client_build.ts` imports `denoBundle` from here and is the RELAY CLIENT's builder;
// `loom-hq/apps/loom-relay/build.ts` runs that and writes the ONE document that edge serves
// (`assets/client/index.html`, handed out by the Worker through `env.ASSETS`).
//
// AND IT WRITES NO FILE. This module is a SEAM (`denoBundle`), not a build: it has no `import.meta.main`
// and produces no artifact of its own. A bundle written from here would be a second producer beside the edge's
// build (`loom-hq/apps/loom-relay/build.ts`), and the two could disagree about what the relay client is.

/**
 * ONE `deno bundle`, from an argument list a CALLER names -- so a caller building for another context (a
 * minified page rather than a script, another output path, another config) needs nothing from this file.
 *
 * The child gets the REAL environment: a DENO_DIR or HOME dropped here sends it looking for a cache it
 * cannot find, which is what the first version of this script did. NO_COLOR keeps its progress line plain.
 */
export async function denoBundle(args: string[], output: string): Promise<string> {
  const command = new Deno.Command(Deno.execPath(), {
    args,
    stdout: "piped",
    stderr: "piped",
    env: { ...Deno.env.toObject(), NO_COLOR: "1" },
  });
  const done = await command.output();
  if (!done.success) {
    throw new Error("deno bundle failed: " + new TextDecoder().decode(done.stderr));
  }
  return await Deno.readTextFile(output);
}

// NO `import.meta.main` BUILD HERE, AND SAYING SO IS NOT DECORATION: this file USED to be a build script
// (`deno run -A relay/peer/build.ts` wrote `relay/peer/page.js`). A person who runs that command now would
// get a silent exit 0 and believe they had rebuilt something, so it answers instead of shrugging.
if (import.meta.main) {
  console.error(
    "relay/peer/build.ts builds NOTHING: the phone's page and its bundle went on 2026-10-19. The relay's" +
      "\n  builds are `tools/client_build.ts` (the client) and, for the edge's document," +
      "\n  `loom-hq/apps/loom-relay/build.ts` (`deno task build` there).",
  );
  Deno.exit(1);
}
