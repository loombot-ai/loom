/**
 * AN APP MAY WEAR LOOM'S CLASS NAMES, AND MAY NOT CARRY LOOM'S RULES (card t20261210-012759-a6c1).
 *
 * THE DRIFT THIS GATE EXISTS FOR, measured 2026-12-09: `file-viewer` and `task-board` both wrote
 * `class="loom-menu"`, `loom-icon`, `loom-icons`, `loom-menu-panel`, and their own sheets declared ZERO rules for
 * them - so both pages drew a menu with the browser's disclosure triangle and an unpositioned panel, on pages where
 * every request answered 200. `58c1c52` put the chrome into the published sheet; nothing made the NEXT app do the
 * right thing, and nothing would have caught the two that had already drifted.
 *
 * WHAT IT ASSERTS, and what it deliberately does NOT:
 *   - an app's own sheet declares no `.loom-*` SELECTOR - a second answer to a question loom's sheet answers;
 *   - every app page links `/assets/theme.css`, the one sheet those class names come from.
 * It does NOT forbid an app from wearing the class names: that is what inheriting a look MEANS, and a gate that
 * forbade it would forbid the arrangement the design chose.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";

const LIBRARY = new URL("../loom/library/", import.meta.url).pathname;

/** Every app the library ships: a folder with a `src/index.html`. */
async function apps(): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of Deno.readDir(LIBRARY)) {
    if (!entry.isDirectory) continue;
    try {
      await Deno.stat(join(LIBRARY, entry.name, "src/index.html"));
      out.push(entry.name);
    } catch { /* not an app */ }
  }
  return out.sort();
}

Deno.test("app gate: every app page links the published sheet, and no app sheet declares a .loom-* selector", async () => {
  const names = await apps();
  assert(names.length >= 2, "the library ships no apps: this gate would pass vacuously");

  for (const app of names) {
    const dir = join(LIBRARY, app, "src");
    const page = await Deno.readTextFile(join(dir, "index.html"));
    assertStringIncludes(
      page,
      'href="/assets/theme.css"',
      app +
        ": the page does not link the published sheet - the class names it writes have no rules then",
    );

    // THE APP'S OWN SHEETS: every `.css` beside the page. A `.loom-` mention in a COMMENT is not a rule, so the
    // declaration is what is looked for - the name followed by what a selector is followed by.
    for await (const entry of Deno.readDir(dir)) {
      if (!entry.isFile || !entry.name.endsWith(".css")) continue;
      // COMMENTS ARE NOT RULES: `viewer.css` explains `.loom-menu-panel` in prose twice, and a gate that read
      // prose as a declaration would fail on the app that documents the arrangement correctly.
      const sheet = (await Deno.readTextFile(join(dir, entry.name))).replace(
        /\/\*[\s\S]*?\*\//g,
        " ",
      );
      const declared = [...sheet.matchAll(/\.loom-[a-z0-9-]+(?=[\s,{:>~+])/gi)].map((m) => m[0]);
      assertEquals(
        declared,
        [],
        app + "/" + entry.name + " declares loom's own selectors: " + declared.join(", ") +
          " - those rules live in the published sheet, and a second copy is the drift this gate was written for",
      );
    }
  }
});
