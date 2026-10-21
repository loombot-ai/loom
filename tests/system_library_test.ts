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
//
// THE INSTALL DIRECTORY IS THE SECOND SEAM, and for the same reason: `installRoot` reads
// `Deno.execPath()`, so a test that wanted a real one would have to compile an artifact and install it.
// `install` in `SystemPathOptions` and `execPath` in `installSystemLibrary` name a layout instead - and
// every test below that is NOT about the install arm passes `install: null`, so a run of the suite never
// writes a tree beside the `deno` that is running it.
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { rootPath } from "../loom/root.ts";
import { installRoot, installSystemLibrary, systemPath } from "../loom/system_library.ts";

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
      install: null, // the HOME arm is the subject here - see the header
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
    const opts = { embeddedOnly: true, home, install: null, version: VERSION };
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
    const opts = { embeddedOnly: true, home, install: null, version: VERSION };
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
        install: null, // the HOME arm is the subject here - see the header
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
      install: null, // the HOME arm is the subject here - see the header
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

Deno.test("system tree: the install directory is derived from where the binary IS, never from HOME", async () => {
  await scratch((dir) => {
    // THE FIXTURES ARE MADE ON DISK, and not written as literals like `/usr/local/bin/loom`, because this
    // machine HAS one: `/usr/local/bin/loom` is a Homebrew symlink into `/usr/local/Cellar/loom/0.2.0`, and
    // the rule below resolves a link - correctly - so a literal path would have made this a test about a
    // machine rather than about the rule. `<prefix>/bin` -> `<prefix>/share` is what is being asked here.
    for (const prefix of ["usr/local", "opt/loom", "home/x/.local"]) {
      const bin = join(dir, prefix, "bin");
      Deno.mkdirSync(bin, { recursive: true });
      Deno.writeTextFileSync(join(bin, "loom"), "#!/bin/sh\nexit 0\n");
      assertEquals(
        installRoot({ execPath: join(bin, "loom") }),
        join(dir, prefix, "share", "loom"),
        prefix,
      );
    }
    // NOTHING IS STAT-ED TO DERIVE IT, which is what lets an installer ask before the tree is anywhere: a
    // path that does not exist answers by its shape.
    assertEquals(
      installRoot({ execPath: "/no-such-prefix/bin/loom" }),
      "/no-such-prefix/share/loom",
    );
    // NOT IN A `bin` DIRECTORY: no prefix, and therefore NO GUESS. A binary someone dropped at `~/loom`
    // must not put a share directory beside their home - the HOME copy is the right answer there.
    assertEquals(installRoot({ execPath: join(dir, "loom") }), undefined);
    assertEquals(installRoot({ execPath: "/loom" }), undefined);
  });
});

Deno.test("system tree: a symlinked binary names the share directory of the bytes it really is", async () => {
  await scratch((dir) => {
    const prefix = join(dir, "opt", "loom");
    Deno.mkdirSync(join(prefix, "bin"), { recursive: true });
    Deno.writeTextFileSync(join(prefix, "bin", "loom"), "#!/bin/sh\nexit 0\n");
    const link = join(dir, "bin");
    Deno.mkdirSync(link);
    Deno.symlinkSync(join(prefix, "bin", "loom"), join(link, "loom"));
    assertEquals(
      installRoot({ execPath: join(link, "loom") }),
      join(prefix, "share", "loom"),
      "the link was read where it sits, so the installer and every run would disagree about the directory",
    );
  });
});

Deno.test("system tree: a tree written at install time is what a run reads, and HOME is not touched", async () => {
  await scratch((dir) => {
    const exe = join(dir, "prefix", "bin", "loom");
    const install = join(dir, "prefix", "share", "loom");
    const home = join(dir, "home");
    const said: string[] = [];
    // THE INSTALLER'S STEP: the one call `install.sh` makes, on a prefix nothing has run loom from yet.
    const done = installSystemLibrary({ execPath: exe, version: VERSION });
    assertEquals(done.ok, true, done.why);
    assertEquals(done.wrote, true, "the first install must write the tree");
    assertEquals(done.dir, join(install, VERSION, "loom", "library") + "/");
    // The mirror is `loom/`, not `loom/library`: the library's programs import ACROSS it, and a copy that
    // stops at `library/` hands the file viewer an import that leads nowhere (see the module's header).
    assertEquals(listing(join(install, VERSION, "loom")), listing(rootPath("loom/")));
    // THE RUN, with a writable HOME that must stay empty: the tree beside the binary is already this
    // build's, so there is nothing to copy and nowhere else to look.
    const got = systemPath("loom/library/", {
      embeddedOnly: true,
      install,
      home,
      version: VERSION,
      say: (l) => said.push(l),
    });
    assertEquals(got, done.dir);
    assertEquals(
      exists(join(home, ".loom")),
      false,
      "a writable HOME was written to although the install directory was already current",
    );
    assertEquals(said, [], "a tree that was installed needs no announcement");
    // A SECOND INSTALL OF THE SAME VERSION CHANGES NOTHING - not the tree, not even the marker: the digest
    // in it already names this build's tree, which is the whole idempotence the installer promises.
    const marker = join(install, VERSION, ".loom-system.json");
    const before = Deno.readTextFileSync(marker);
    const again = installSystemLibrary({ execPath: exe, version: VERSION });
    assertEquals(
      again.wrote,
      false,
      "the second install rewrote a tree that was already this build's",
    );
    assertEquals(Deno.readTextFileSync(marker), before, "the second install rewrote the marker");
  });
});

Deno.test("system tree: an install that was interrupted is replaced, never trusted", async () => {
  await scratch((dir) => {
    const exe = join(dir, "prefix", "bin", "loom");
    const install = join(dir, "prefix", "share", "loom");
    const copy = join(install, VERSION);
    const done = installSystemLibrary({ execPath: exe, version: VERSION });
    const read = () =>
      systemPath("loom/library/", {
        embeddedOnly: true,
        install,
        home: join(dir, "home"),
        version: VERSION,
        say: () => {},
      });
    // TWO SHAPES A KILL CAN LEAVE, and neither carries the completeness proof. The marker is written LAST,
    // so a tree without one is a tree nobody may read...
    Deno.removeSync(join(copy, ".loom-system.json"));
    assertEquals(
      exists(join(copy, "loom", "library", "SKILL.md")),
      true,
      "the fixture is a whole tree",
    );
    assertEquals(read(), done.dir);
    assertEquals(
      exists(join(copy, ".loom-system.json")),
      true,
      "a tree with no marker was read as if whole",
    );
    // ...and a marker over a tree with a HOLE in it is caught by the same check, which is why it asks for
    // the one file every caller of the system root needs.
    Deno.removeSync(join(copy, "loom", "library", "SKILL.md"));
    const holed = read();
    assertEquals(
      Deno.readTextFileSync(join(holed, "SKILL.md")).length > 0,
      true,
      "the half-written tree was left where it was",
    );
  });
});

Deno.test("system tree: a prefix this user cannot write falls back to HOME, and that still works", async () => {
  await scratch((dir) => {
    const install = join(dir, "prefix", "share", "loom");
    const home = join(dir, "home");
    Deno.mkdirSync(install, { recursive: true });
    Deno.chmodSync(install, 0o555); // a root-owned /usr/local/share, and this is not root
    try {
      const said: string[] = [];
      const got = systemPath("loom/library/", {
        embeddedOnly: true,
        install,
        home,
        version: VERSION,
        say: (l) => said.push(l),
      });
      assertEquals(got, join(home, ".loom", "state", "system", VERSION, "loom", "library") + "/");
      assertEquals(Deno.readTextFileSync(join(got, "SKILL.md")).length > 0, true);
      assertEquals(said, [], "the HOME copy is a fallback, not an incident");
    } finally {
      Deno.chmodSync(install, 0o755);
    }
  });
});
