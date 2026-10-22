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
// `install` in `SystemPathOptions` and `execPath` in `installSystemLibrary` name a layout instead - and a
// test that is NOT about the install arm passes `install: null`, because a run of the suite must not read
// anything beside the `deno` that is running it.
//
// NOTHING IN THIS FILE MIRRORS ON A RUN. Since 2026-10-21 the tree is written ONCE, at install time, by
// `installSystemLibrary` (Xiaohu: "keep only the install-time write"), and a run only LOOKS and says
// nothing - so every test below that expects a copy at an address calls the installer to put it there, and
// the tests about a run assert on `installed`, `dir` and the SILENCE.

import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { rootPath } from "../loom/root.ts";
import {
  installRoot,
  installSystemLibrary,
  systemLibrary,
  systemPath,
} from "../loom/system_library.ts";
// THE ROW'S OWN TWO HALVES: what a look answers (`systemLibrary`) and the line a report prints of it.
import { render, systemRow } from "../loom/doctor.ts";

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
/**
 * Run `fn` with `console.error` captured: the ONE thing a run must never do about a missing tree is talk
 * about it (Xiaohu, 2026-10-21), and a captured stream is how that is asserted rather than assumed.
 */
function quiet<T>(fn: () => T): { value: T; said: string[] } {
  const said: string[] = [];
  const real = console.error;
  console.error = (...args: unknown[]) => void said.push(args.map(String).join(" "));
  try {
    return { value: fn(), said };
  } finally {
    console.error = real;
  }
}
Deno.test("system tree: a checkout or a bundle is left exactly where it is", () => {
  const got = systemPath("loom/library/", { embeddedOnly: false });
  assertEquals(got, rootPath("loom/library/"), "a checkout reads its tree where it lies");
  assertEquals(Deno.readTextFileSync(join(got, "SKILL.md")).length > 0, true);
});

Deno.test("system tree: an install-time tree is what every later process reads", async () => {
  await scratch((dir) => {
    const exe = join(dir, "prefix", "bin", "loom");
    const done = installSystemLibrary({ execPath: exe, version: VERSION });
    assertEquals(done.ok, true, "the install-time write is the only write there is: " + done.why);
    const got = systemPath("loom/library/", {
      embeddedOnly: true,
      install: done.root,
      version: VERSION,
    });
    assertEquals(got, done.dir);
    assert(got !== rootPath("loom/library/"), "the embedded path is not what comes back");
    // THE POINT OF THE WHOLE THING: a second process can open these, by ordinary path.
    assertEquals(
      Deno.readTextFileSync(join(got, "SKILL.md")),
      Deno.readTextFileSync(rootPath("loom/library/SKILL.md")),
    );
    // A faithful mirror of `loom/`, file for file - nothing dropped and nothing added.
    assertEquals(listing(join(done.root!, VERSION, "loom")), listing(rootPath("loom/")));
    // AND THE TWO FILES THAT MADE THIS A TREE RATHER THAN A DIRECTORY: the library's programs import
    // across `loom/`, so `loom/library` alone is not a copy they can run from.
    for (const out of ["loom/markdown/parse.js", "loom/proctree.ts"]) {
      assertEquals(
        Deno.readTextFileSync(join(done.root!, VERSION, out)),
        Deno.readTextFileSync(rootPath(out)),
        out + " is missing from the mirror, so the library's servers cannot be launched from it",
      );
    }
    // The marker sits BESIDE the mirror, never inside it: nothing foreign lands in the tree a program runs
    // from.
    assert(exists(join(done.root!, VERSION, ".loom-system.json")), "no completeness marker");
    assertEquals(exists(join(got, ".loom-system.json")), false);
  });
});

Deno.test("system tree: the same tree installed twice is written once", async () => {
  await scratch((dir) => {
    const exe = join(dir, "prefix", "bin", "loom");
    const opts = { execPath: exe, version: VERSION };
    const first = installSystemLibrary(opts);
    // A file nothing else would write: it is there afterwards only if the mirror was NOT rebuilt.
    Deno.writeTextFileSync(join(first.dir!, "PROOF"), "left by the first reader\n");
    const second = installSystemLibrary(opts);
    assertEquals(second.dir, first.dir);
    assertEquals(second.wrote, false, "the digest did not recognise its own tree");
    assertEquals(
      Deno.readTextFileSync(join(second.dir!, "PROOF")),
      "left by the first reader\n",
      "the mirror was written again, so the digest did not recognise its own tree",
    );
  });
});

Deno.test("system tree: a rebuilt binary with the same version installs over the old tree", async () => {
  await scratch((dir) => {
    const exe = join(dir, "prefix", "bin", "loom");
    const opts = { execPath: exe, version: VERSION };
    const first = installSystemLibrary(opts);
    assertEquals(first.wrote, true, first.why);
    Deno.writeTextFileSync(join(first.dir!, "PROOF"), "stale\n");
    // THE CASE THE VERSION CANNOT SEE: the same version string, different content. Every build before a
    // release is in it, and reading the old copy would make a FIXED library measure as unfixed, silently -
    // so a second install asks the marker for the DIGEST of the tree it expects, and a marker that does not
    // answer is a tree that gets rewritten.
    const marker = join(first.root!, VERSION, ".loom-system.json");
    const recorded = JSON.parse(Deno.readTextFileSync(marker)) as { digest: string };
    Deno.writeTextFileSync(marker, JSON.stringify({ ...recorded, digest: "0".repeat(64) }) + "\n");
    const second = installSystemLibrary(opts);
    assertEquals(second.wrote, true, "a tree from another build was trusted");
    assertEquals(second.dir, first.dir, "the same version still names one directory");
    assertEquals(exists(join(second.dir!, "PROOF")), false, "the stale copy was left in place");
    assertEquals(
      Deno.readTextFileSync(join(second.dir!, "SKILL.md")),
      Deno.readTextFileSync(rootPath("loom/library/SKILL.md")),
      "and the tree came back",
    );
    // A RUN READS WHAT THE INSTALLER LEFT: it asks the same digest question, and now answers yes.
    const ran = systemLibrary("loom/library/", {
      embeddedOnly: true,
      install: second.root,
      version: VERSION,
    });
    assertEquals(ran.installed, true, ran.why);
    assertEquals(ran.dir, second.dir);
  });
});

Deno.test("system tree: a compiled loom with no tree reads its embedded files and says nothing", async () => {
  await scratch((dir) => {
    // THE CASE THAT HAS NO FALLBACK LEFT (Xiaohu, 2026-10-21). A binary with no tree beside it - never
    // installed, or not in a `bin` directory at all - copies NOTHING, prints NOTHING and keeps running: the
    // cost is a launch that dies `Module not found`, and a loom that refused to start over its own library
    // would be worse. The fact survives for `loom --doctor` and for nothing else.
    const { value: ran, said } = quiet(() =>
      systemLibrary("loom/library/", { embeddedOnly: true, install: null, version: VERSION })
    );
    const { value: got, said: saidPath } = quiet(() =>
      systemPath("loom/library/", { embeddedOnly: true, install: null, version: VERSION })
    );
    assertEquals(
      got,
      rootPath("loom/library/"),
      "the embedded path is the last honest answer, not a refusal",
    );
    assertEquals(ran.installed, false);
    assert(
      ran.why !== undefined && ran.why.includes("bin"),
      "a binary that names no prefix has to say so, or --doctor has no address to print: " +
        ran.why,
    );
    assertEquals(said.concat(saidPath), [], "a run must not print anything about a tree it lacks");
    // AND NOTHING IS MADE FOR IT ANYWHERE: the silence is the whole contract.
    assertEquals(listing(dir), []);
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
    // must not put a share directory beside their home - no prefix is better than a guessed one.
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

Deno.test("system tree: a tree written at install time is what a run reads, and a run writes nothing", async () => {
  await scratch((dir) => {
    const exe = join(dir, "prefix", "bin", "loom");
    const install = join(dir, "prefix", "share", "loom");
    // THE INSTALLER'S STEP: the one call `install.sh` and the brew formula make, on a prefix nothing has run
    // loom from yet.
    const done = installSystemLibrary({ execPath: exe, version: VERSION });
    assertEquals(done.ok, true, done.why);
    assertEquals(done.wrote, true, "the first install must write the tree");
    assertEquals(done.dir, join(install, VERSION, "loom", "library") + "/");
    // The mirror is `loom/`, not `loom/library`: the library's programs import ACROSS it, and a copy that
    // stops at `library/` hands the file viewer an import that leads nowhere (see the module's header).
    assertEquals(listing(join(install, VERSION, "loom")), listing(rootPath("loom/")));
    // THE RUN, and the whole of the decision: it looks, it finds this build's tree beside the binary, it
    // says NOTHING, and it writes NOTHING - not a byte anywhere under the prefix.
    const before = listing(dir);
    const { value: got, said } = quiet(() =>
      systemPath("loom/library/", { embeddedOnly: true, install, version: VERSION })
    );
    assertEquals(got, done.dir);
    assertEquals(said, [], "a tree that was installed needs no announcement");
    assertEquals(listing(dir), before, "the run wrote something under the prefix");
    // A SECOND INSTALL OF THE SAME VERSION CHANGES NOTHING - not the tree, not even the marker: the digest
    // in it already names this build's tree, which is the whole idempotence the installer promises.
    const marker = join(install, VERSION, ".loom-system.json");
    const firstMarker = Deno.readTextFileSync(marker);
    const again = installSystemLibrary({ execPath: exe, version: VERSION });
    assertEquals(
      again.wrote,
      false,
      "the second install rewrote a tree that was already this build's",
    );
    assertEquals(
      Deno.readTextFileSync(marker),
      firstMarker,
      "the second install rewrote the marker",
    );
  });
});

Deno.test("system tree: an interrupted install is replaced by the installer, never trusted by a run", async () => {
  await scratch((dir) => {
    const exe = join(dir, "prefix", "bin", "loom");
    const install = join(dir, "prefix", "share", "loom");
    const copy = join(install, VERSION);
    const marker = join(copy, ".loom-system.json");
    const done = installSystemLibrary({ execPath: exe, version: VERSION });
    assertEquals(done.wrote, true, done.why);
    const look = () =>
      systemLibrary("loom/library/", { embeddedOnly: true, install, version: VERSION });
    // TWO SHAPES A KILL CAN LEAVE, and neither carries the completeness proof. The marker is written LAST,
    // so a tree without one is a tree nobody may read...
    Deno.removeSync(marker);
    assertEquals(
      Deno.readTextFileSync(join(copy, "loom", "library", "SKILL.md")).length > 0,
      true,
      "the fixture is a whole tree",
    );
    // A RUN DOES NOT REPAIR IT (Xiaohu, 2026-10-21: a run only looks). The embedded path comes back, the
    // marker is STILL ABSENT - a run wrote nothing - and the reason names the address it looked at, which is
    // what `loom --doctor` prints.
    const missing = look();
    assertEquals(missing.installed, false, "a tree with no marker was read as whole");
    assertEquals(missing.dir, rootPath("loom/library/"));
    assertEquals(missing.address, copy, "the row has to be able to name the address it looked at");
    assertEquals(exists(marker), false, "the run wrote a marker, which only the installer may");
    // ...and it is the INSTALLER that replaces it, which is what makes a killed install safe.
    const again = installSystemLibrary({ execPath: exe, version: VERSION });
    assertEquals(again.wrote, true, "the installer trusted a tree it had not proved whole");
    assertEquals(exists(marker), true);
    assertEquals(look().installed, true, "the replaced tree is still not readable");
    // A MARKER OVER A TREE WITH A HOLE IN IT is caught by the same check, which is why it asks for the one
    // file every caller of the system root needs.
    Deno.removeSync(join(copy, "loom", "library", "SKILL.md"));
    const holed = look();
    assertEquals(holed.installed, false, "a half-written tree was read as whole");
    assertEquals(
      Deno.readTextFileSync(join(holed.dir, "SKILL.md")).length > 0,
      true,
      "and the embedded tree is what a run falls back to",
    );
  });
});

Deno.test("doctor: one row says the system library is not installed, and nothing when it is", async () => {
  await scratch((dir) => {
    // XIAOHU'S CEILING ON THIS (2026-10-21): "At MOST, `loom --doctor` prints one line saying the system
    // library is empty. That is enough." So: one row, when there is nothing, naming the address the
    // installer would have written and the one command that fixes it.
    const install = join(dir, "prefix", "share", "loom");
    const address = join(install, VERSION);
    const row = systemRow(
      systemLibrary("loom/library/", { embeddedOnly: true, install, version: VERSION }),
    );
    assert(row !== undefined, "no row for a binary with nothing installed");
    assert(row.includes("SYSTEM    NOT INSTALLED"), row);
    assert(row.includes(address), "the row does not name the address it looked at: " + row);
    assert(
      row.includes("loom --install-system-library"),
      "the row does not say how to fix it: " + row,
    );
    // ...and a report carrying it prints it ONCE, as its own line.
    const report = render([], { scanned: 0, roots: [dir], system: row });
    assertEquals(report.split(row).length - 1, 1, "the row is not printed exactly once");
    assert(report.split("\n").includes(row), "the row is not a line of its own: " + report);
    // WITH ONE: the installer writes it, and the very same question answers NOTHING - a good machine's
    // report says nothing at all about the system library.
    const exe = join(dir, "prefix", "bin", "loom");
    const done = installSystemLibrary({ execPath: exe, version: VERSION });
    assertEquals(done.ok, true, done.why);
    const there = systemRow(
      systemLibrary("loom/library/", { embeddedOnly: true, install: done.root, version: VERSION }),
    );
    assertEquals(there, undefined, "a row for a tree that IS installed: " + there);
    assertEquals(
      render([], { scanned: 0, roots: [dir] }).includes("NOT INSTALLED"),
      false,
      "a report with no row still mentions one",
    );
  });
});
