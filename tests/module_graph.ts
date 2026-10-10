// What deno's LOADER would fetch for an entry module, from `deno info --json` — for tests whose claim is
// about the module graph (what a run loads, which version it resolves) rather than about any file's text.
import { assert } from "@std/assert";

/** What loading `entry` (a path) pulls in: the modules reachable by STATIC imports, and the dynamic edges out of them. */
export async function moduleGraph(entry: string) {
  const out = await new Deno.Command(Deno.execPath(), {
    // --no-lock: a test must not write deno.lock (a mutant pinning another version did).
    args: ["info", "--json", "--no-lock", entry],
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  assert(out.success, new TextDecoder().decode(out.stderr));
  type Dep = { code?: { specifier: string }; isDynamic?: boolean };
  const info = JSON.parse(new TextDecoder().decode(out.stdout)) as {
    roots: string[];
    modules: { specifier: string; dependencies?: Dep[] }[];
    redirects: Record<string, string>;
  };
  const bySpec = new Map(info.modules.map((m) => [m.specifier, m]));
  const resolve = (s: string) => info.redirects[s] ?? s;
  const loaded = new Set<string>();
  const dynamic = new Set<string>();
  const todo = [resolve(info.roots[0])];
  while (todo.length) {
    const at = todo.pop()!;
    if (loaded.has(at)) continue;
    loaded.add(at);
    for (const d of bySpec.get(at)?.dependencies ?? []) {
      if (!d.code) continue; // a type-only edge loads nothing
      const to = resolve(d.code.specifier);
      if (d.isDynamic) dynamic.add(to);
      else todo.push(to);
    }
  }
  return { loaded: [...loaded], dynamic: [...dynamic] };
}
