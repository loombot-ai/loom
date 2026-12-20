// AN ENTRY'S TEXT IS ITS README AND THE FILES IT LINKS. Since entries were split under the repl output cap
// (`loom/library/AGENT.md`, "An entry file is read in ONE `read()`"), a claim a test pins may sit in a detail
// file beside the README. So a test that asserts what an entry TEACHES reads the whole entry: the README
// first, then every other markdown file directly beside it, in name order.

/** The README.md of the entry folder `dir`, then every other `*.md` directly in it, joined by a blank line. */
export async function entryText(dir: URL): Promise<string> {
  const names: string[] = [];
  for await (const e of Deno.readDir(dir)) {
    if (e.isFile && e.name.endsWith(".md") && e.name !== "README.md") names.push(e.name);
  }
  names.sort();
  const parts = [await Deno.readTextFile(new URL("README.md", dir))];
  for (const n of names) parts.push(await Deno.readTextFile(new URL(n, dir)));
  return parts.join("\n\n");
}

/** `loom/library/AGENT.md` and the `AGENT-*.md` detail files beside it, in name order. */
export async function agentText(libraryDir: URL): Promise<string> {
  const names: string[] = [];
  for await (const e of Deno.readDir(libraryDir)) {
    if (e.isFile && /^AGENT-.+\.md$/.test(e.name)) names.push(e.name);
  }
  names.sort();
  const parts = [await Deno.readTextFile(new URL("AGENT.md", libraryDir))];
  for (const n of names) parts.push(await Deno.readTextFile(new URL(n, libraryDir)));
  return parts.join("\n\n");
}
