// A PRIVATE PII LIST FOR THE PROCESS-WIDE ENGINE.
//
// `resolveKey` / `makeProvider` look a provider's key up in `~/.loom/pii.json` by name, and with no home
// named they read the home the provider REGISTRY was loaded from (`config.ts` `registryHome`, set by
// `loadConfig`). That is process state, so a test that wants a key in place pins its own home here: the
// machine's real pii list is then never read, and `Deno.env` is never the source either.
import { addPii, piiPath } from "../../loom/pii.ts";
import { clearProviderRegistry, loadConfig } from "../../loom/providers/config.ts";
import { scratchDir } from "./scratch.ts";

/** Run `fn` with `entries` as this isolate's pii list, in a private home; the registry is cleared after. */
export async function withPiiHome<T>(
  entries: Record<string, string>,
  fn: (home: string, path: string) => Promise<T> | T,
): Promise<T> {
  const home = await scratchDir("loom-pii-home-");
  try {
    const path = piiPath(home)!;
    for (const [name, value] of Object.entries(entries)) {
      const r = addPii(name, value, path);
      if (r.code !== 0) throw new Error(r.err ?? "addPii refused " + name);
    }
    loadConfig({ home });
    return await fn(home, path);
  } finally {
    clearProviderRegistry();
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}
