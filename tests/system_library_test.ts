// THE SYSTEM TREE WRITTEN OUT OF AN ARTIFACT THAT CANNOT OFFER IT (`loom/system_library.ts`).
//
// The arm this exercises cannot exist on a developer machine: `Deno.build.standalone` is false for every
// `deno run`, so the embedded-only path is only ever taken by a compiled binary, and a test that could only
// take it there would be a test of the packaging pipeline or of nothing. `embeddedOnly` is that seam, and
// it is the ONLY thing here that a test turns on that production does not.
//
// The tree mirrored is this CHECKOUT's `loom/`, which is the right fixture rather than a convenience: what
// an artifact embeds IS this directory (`--include loom/library`, `RUNTIME_FILES`), so a test that mirrored
// a handful of invented files would not notice the thing that actually broke - that the library's programs
// import ACROSS `loom/`, so a copy of `loom/library` alone leaves them reaching into nothing.
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { rootPath } from "../loom/root.ts";
import { systemPath } from "../loom/system_library.ts";

const VERSION = "9.9.9";

/** Is there anything at `path`? `Deno.statSync` throws for absence, which is the answer asked for here. */
function exists(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Every file under `dir`, relative and sorted: what has to survive the trip, spelled the same way. */
function listing(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string, rel: string) => {
    for (const e of [...Deno.readDirSync(at)].sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(at, e.name);
      const name = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory) walk(path, name);
      else out.push(name);
    }
  };
  walk(dir, "");
  return out;
}

async function scratch<T>(fn: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = await Deno.makeTempDir({ prefix: "loom-system-" });
  try {
    return await fn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

Deno.test("system tree: a checkout or a bundle is left exactly where it is", () => {
  const got = systemPath("loom/library/", { embeddedOnly: false });
  assertEquals(got, rootPath("loom/library/"), "the embedded arm is the only one that copies");
  assertEquals(Deno.readTextFileSync(join(got, "SKILL.md")).length > 0, true);
});

Deno.test("system tree: an embedded tree is mirrored where another process can read it", async () => {
  await scratch((dir) => {
    const home = join(dir, "home");
    const said: string[] = [];
    const got = systemPath("loom/library/", {
      embeddedOnly: true,
      home,
      version: VERSION,
      say: (l) => said.push(l),
    });
    const copy = join(home, ".loom", "state", "system", VERSION);
    assertEquals(got, join(copy, "loom", "library") + "/");
    assert(got !== rootPath("loom/library/"), "the embedded path is not what comes back");
    // THE POINT OF THE WHOLE THING: a second process can open these, by ordinary path.
    assertEquals(
      Deno.readTextFileSync(join(got, "SKILL.md")),
      Deno.readTextFileSync(rootPath("loom/library/SKILL.md")),
    );
    // A faithful mirror of `loom/`, file for file - nothing dropped and nothing added.
    assertEquals(listing(join(copy, "loom")), listing(rootPath("loom/")));
    // AND THE TWO FILES THAT MADE THIS A TREE RATHER THAN A DIRECTORY: the library's programs import
    // across `loom/`, so `loom/library` alone is not a copy they can run from.
    for (const out of ["loom/markdown/parse.js", "loom/proctree.ts"]) {
      assertEquals(
        Deno.readTextFileSync(join(copy, out)),
        Deno.readTextFileSync(rootPath(out)),
        out + " is missing from the mirror, so the library’s servers cannot be launched from it",
      );
    }
    // The marker sits BESIDE the mirror, never inside it: nothing foreign lands in the tree a program runs
    // from.
    assert(exists(join(copy, ".loom-system.json")), "no completeness marker");
    assertEquals(exists(join(got, ".loom-system.json")), false);
    assertEquals(said, [], "the state root needs no announcement");
  });
});

Deno.test("system tree: the same tree twice is mirrored once", async () => {
  await scratch((dir) => {
    const home = join(dir, "home");
    const opts = { embeddedOnly: true, home, version: VERSION };
    const first = systemPath("loom/library/", opts);
    // A file nothing else would write: it is there afterwards only if the mirror was NOT rebuilt.
    Deno.writeTextFileSync(join(first, "PROOF"), "left by the first reader\n");
    const second = systemPath("loom/library/", opts);
    assertEquals(second, first);
    assertEquals(
      Deno.readTextFileSync(join(second, "PROOF")),
      "left by the first reader\n",
      "the mirror was written again, so the digest did not recognise its own tree",
    );
  });
});

Deno.test("system tree: a rebuilt binary with the same version re-mirrors", async () => {
  await scratch((dir) => {
    const home = join(dir, "home");
    const opts = { embeddedOnly: true, home, version: VERSION };
    const first = systemPath("loom/library/", opts);
    Deno.writeTextFileSync(join(first, "PROOF"), "stale\n");
    // THE CASE THE VERSION CANNOT SEE: the same version string, different content. Every build before a
    // release is in it, and reading the old copy would make a FIXED library measure as unfixed, silently.
    const marker = join(home, ".loom", "state", "system", VERSION, ".loom-system.json");
    const recorded = JSON.parse(Deno.readTextFileSync(marker)) as { digest: string };
    Deno.writeTextFileSync(marker, JSON.stringify({ ...recorded, digest: "0".repeat(64) }) + "\n");
    const second = systemPath("loom/library/", opts);
    assertEquals(second, first, "the same version still names one directory");
    assertEquals(exists(join(second, "PROOF")), false, "the stale copy was left in place");
    assertEquals(
      Deno.readTextFileSync(join(second, "SKILL.md")),
      Deno.readTextFileSync(rootPath("loom/library/SKILL.md")),
      "and the tree came back",
    );
  });
});

Deno.test("system tree: an unwritable home falls back to the run's temp dir, and says so", async () => {
  await scratch((dir) => {
    const home = join(dir, "home");
    Deno.mkdirSync(home);
    Deno.chmodSync(home, 0o555); // real only for a non-root user, which is who runs a suite
    const fallback = join(dir, "run-tmp");
    const said: string[] = [];
    try {
      const got = systemPath("loom/library/", {
        embeddedOnly: true,
        home,
        version: VERSION,
        fallbackRoot: () => fallback,
        say: (l) => said.push(l),
      });
      assertEquals(got, join(fallback, "system", VERSION, "loom", "library") + "/");
      assertEquals(Deno.readTextFileSync(join(got, "SKILL.md")).length > 0, true);
      assertEquals(said.length, 1, "one line, once: " + said.join(" | "));
      assert(said[0].includes(got), "the line does not say where it went: " + said[0]);
    } finally {
      Deno.chmodSync(home, 0o755);
    }
  });
});

Deno.test("system tree: nowhere to put it names the embedded path and what will not work", async () => {
  await scratch(() => {
    const said: string[] = [];
    const got = systemPath("loom/library/", {
      embeddedOnly: true,
      home: null, // no HOME at all: `HomeArg`'s null, so no state root to try
      version: VERSION,
      fallbackRoot: () => {
        throw new Error("no temp dir either");
      },
      say: (l) => said.push(l),
    });
    assertEquals(
      got,
      rootPath("loom/library/"),
      "the embedded path is the last honest answer, not a refusal",
    );
    assertEquals(said.length, 1);
    assert(
      said[0].includes(rootPath("loom/library")),
      "the line must name the path the prompt advertises",
    );
    assert(said[0].includes("no temp dir either"), "and why every place failed: " + said[0]);
    assert(said[0].includes("viewer"), "and what stops working: " + said[0]);
  });
});
