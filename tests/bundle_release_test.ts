// THE RELEASE'S BUNDLES, RUN WITHOUT BEING COMPILED.
//
// `tools/package.ts` bundles each program, stages the bundles beside the files they read at run time
// and compiles the stage. A compile is ~80 MB and a minute, so it is one gated test in package_test.ts;
// the questions that are not about the binary are asked here against the STAGE with plain `deno run`:
// does one root resolve the same files from source and from a bundle (loom/root.ts), does the bundle
// find its library, and does a repl run from the bundled child. A bundle run this way and the compiled
// binary read the same paths, so a file left out of RUNTIME_FILES fails here first.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { BUNDLED, rootPath } from "../loom/root.ts";
import { BUILTIN_DIR } from "../loom/library.ts";
import { ARTIFACT_PATH } from "../tools/page_build.ts";
import { RUNTIME_FILES, stageBundles } from "../tools/package.ts";
import { ASSET_PREFIX, type PageAssets } from "../loombot/page_assets.ts";
import { enrollDeviceAt, signIn } from "./authed.ts";
import { childEnv, killTree } from "./spawned.ts";
import { spawnAcp } from "../loom/acp/client.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const ROOT = fromFileUrl(new URL("../", import.meta.url)).replace(/\/$/, "");
/** A port the OS picks and releases: loombot TAKES a port rather than choosing one. */
function freePort(): number {
  const probe = Deno.listen({ port: 0 });
  const port = (probe.addr as Deno.NetAddr).port;
  probe.close();
  return port;
}

async function deno(
  args: string[],
  cwd: string,
): Promise<{ code: number; out: string; err: string }> {
  const r = await new Deno.Command(Deno.execPath(), { args, cwd, stdout: "piped", stderr: "piped" })
    .output();
  const dec = new TextDecoder();
  return { code: r.code, out: dec.decode(r.stdout).trim(), err: dec.decode(r.stderr).trim() };
}

Deno.test("root: from source it is the checkout, and every runtime file is there", async () => {
  assertEquals(BUNDLED, false);
  assertEquals(rootPath(""), ROOT + "/");
  assertEquals(rootPath("loom/library/"), BUILTIN_DIR);
  for (const path of RUNTIME_FILES) {
    // The child is a build product; its source is what the checkout holds.
    const there = path === "loom/repl/js_repl.js" ? "loom/repl/js_repl.ts" : path;
    await Deno.stat(rootPath(there));
  }
});

Deno.test("root: from a bundle it is the directory the bundle is in", async () => {
  const dir = await scratchDir("loom-root-bundle-");
  try {
    const entry = join(dir, "entry.ts");
    // The entry lives in the temp dir, so it is the checkout's config that resolves @std/path for it.
    await Deno.writeTextFile(
      entry,
      `import { BUNDLED, rootPath } from "${new URL("loom/root.ts", `file://${ROOT}/`).href}";\n` +
        "console.log(JSON.stringify([BUNDLED, rootPath('')]));\n",
    );
    const out = join(dir, "out.js");
    const b = await deno(["bundle", "--config", join(ROOT, "deno.json"), "-o", out, entry], ROOT);
    assertEquals(b.code, 0, b.err);
    const r = await deno(["run", "-A", out], dir);
    assertEquals(r.code, 0, r.err);
    // **BOTH SIDES CANONICALIZED, and the one that is not obvious is the CHILD'S.** `rootPath("")` comes
    // back spelled the way `import.meta.url` spells the bundle's directory — the directory THIS test made,
    // and `Deno.makeTempDir` returns `TMPDIR`'s spelling verbatim. On macOS that spelling is usually
    // `/var/folders/...`, a symlink to `/private/var/folders/...`, so comparing it with `realPath(dir)`
    // failed on every machine whose `TMPDIR` is the symlinked spelling — deterministically, with nothing
    // else in the process (measured 2026-10-13, `TMPDIR=/var/folders/... deno test -A
    // tests/bundle_release_test.ts`: 3 runs, 3 failures). The claim under test is WHICH DIRECTORY, not how
    // it is spelled, so both sides are canonicalized and no spelling of `TMPDIR` can decide the answer.
    // `realPath` drops a trailing separator, so the comparison is of the DIRECTORIES and not of their
    // spelling: the child answers with the bundle's own directory, spelled exactly as the test made it.
    const answered = JSON.parse(r.out) as [boolean, string];
    assertEquals([answered[0], await Deno.realPath(answered[1])], [true, await Deno.realPath(dir)]);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("bundles: the staged loom finds its library and runs a repl; loombot boots its pages", async () => {
  const out = await scratchDir("loom-bundle-stage-");
  try {
    const staged = await stageBundles(out);
    for (const path of RUNTIME_FILES) await Deno.stat(join(staged.dir, path));

    const work = join(out, "work");
    await Deno.mkdir(work);
    const doctor = await deno(["run", "-A", join(staged.dir, "loom.js"), "--doctor"], work);
    assertEquals(doctor.code, 0, doctor.err || doctor.out);
    assert(doctor.out.includes("RUNTIME") && doctor.out.includes("YES"), doctor.out.slice(0, 600));
    const report = JSON.parse(
      await Deno.readTextFile(join(work, ".loom", "doctor", "report.json")),
    ) as { roots: { kind: string; dir: string; entries: number }[] };
    const system = report.roots.find((r) => r.kind === "system");
    assert(system, "no system root in the report");
    assertEquals(
      (await Deno.realPath(system.dir)) + "/",
      (await Deno.realPath(join(staged.dir, "loom/library"))) + "/",
      "the bundle reads a library that is not the one staged beside it",
    );
    assert(system.entries > 0, "the staged library has no entries as the bundle sees it");

    // A whole agent turn through the bundled child: the child file is the one under the root, copied out.
    const script = join(work, "script.json");
    await Deno.writeTextFile(
      script,
      JSON.stringify([
        {
          tool: "repl_run",
          args: { code: "await Deno.writeTextFile('ran.txt', 'yes'); return 42" },
        },
        { final: "done" },
      ]),
    );
    // Over `loom.js acp`, the bundle's way to run a task with nobody at the keyboard.
    const acp = spawnAcp({
      command: [Deno.execPath(), "run", "-A", join(staged.dir, "loom.js")],
      args: ["--provider", "scripted:" + script],
      cwd: work,
      env: {},
    });
    try {
      const sid = await acp.open();
      const done = await acp.prompt(sid, "go");
      assertEquals((done.result as { stopReason?: string })?.stopReason, "end_turn", acp.err());
    } finally {
      const status = await acp.close();
      assertEquals(status.code, 0, acp.err());
    }
    assertEquals(await Deno.readTextFile(join(work, "ran.txt")), "yes");

    // loombot carries its pages as a module (page_assets.json): the version answer proves the graph loaded.
    const d = await deno(["run", "-A", join(staged.dir, "loombot.js"), "--version"], work);
    assertEquals(d.code, 0, d.err);
    // **WHAT A PERSON INSTALLS SERVES A RELEASE PAGE** (card t20261029-013212-1c76). Everything above proves
    // the bundle RUNS; this asks the one question the published 0.3.2 answered wrong. It is the artifact, a
    // real process, a real cookie and the bytes a browser would be handed: no in-process `servedPage` call,
    // because the bug was WHICH ANSWER the running program had, not what the function does with it.
    //
    // THE ENVIRONMENT IS THE PART THAT MATTERS. `childEnv` PINS `LOOM_PROD` to `""` — a decision, and `""` is
    // OFF — while the rule under test is the one for SILENCE. So the key is DELETED: an installed machine has
    // no such variable at all, which is exactly how 0.3.2 came to serve the dev page. Measured on the
    // published 0.3.2 before the fix: 116,480 bytes of dev script carrying TERMINATE LOOMBOT, against the
    // 114,862-byte release half sitting unused in the same artifact.
    {
      const pageScope = join(out, "page-scope");
      const pageHome = join(out, "page-home");
      await Deno.mkdir(pageScope, { recursive: true });
      await Deno.mkdir(pageHome, { recursive: true });
      // A spawned loombot has no terminal to print a pairing code in, so the device goes into ITS table first
      // and a session is signed for afterwards — the flow a browser runs, minus the step that needs a person.
      const deviceId = await enrollDeviceAt(pageScope);
      const env = childEnv({ HOME: pageHome });
      delete env.LOOM_PROD;
      const port = freePort();
      const url = (path: string) => "http://127.0.0.1:" + port + path;
      const child = new Deno.Command(Deno.execPath(), {
        args: ["run", "-A", join(staged.dir, "loombot.js"), "--port", String(port)],
        cwd: pageScope,
        stdout: "piped",
        stderr: "piped",
        env,
      }).spawn();
      let said = "";
      const decoder = new TextDecoder();
      const drains = [child.stdout, child.stderr].map((stream) =>
        (async () => {
          for await (const chunk of stream) said += decoder.decode(chunk);
        })().catch(() => {/* the pipe went with the process */})
      );
      try {
        // BOUNDED: `deno test` has no default timeout, so a daemon that never listens must fail with what it
        // said rather than sit here. A 401 is "up and refusing", so the probe is an AUTHENTICATED request.
        let cookie = "";
        const deadline = Date.now() + 60_000;
        while (Date.now() < deadline) {
          try {
            const attempt = await signIn(url(""), deviceId);
            if (
              (await fetch(url("/apis/sessions"), { headers: { cookie: attempt } })).status === 200
            ) {
              cookie = attempt;
              break;
            }
          } catch { /* not listening yet */ }
          await new Promise((r) => setTimeout(r, 250));
        }
        assert(cookie !== "", "the bundled loombot never answered on " + port + ":\n" + said);

        const doc = await (await fetch(url("/"), { headers: { cookie } })).text();
        const src = [...doc.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)]
          .map((m) => m[1])
          .find((s) => s.includes("session."));
        assert(src !== undefined, "the document names no session script: " + doc.slice(0, 400));
        const served = await (await fetch(url(src), { headers: { cookie } })).text();

        // THE ARTIFACT THIS BUNDLE CARRIES, read from the checkout it was staged from: the served bytes are
        // asserted to be EXACTLY its release half, and that half is asserted to be a DIFFERENT file from the
        // dev one, which is asserted to carry the control — so this cannot pass on a build that lost the
        // feature, nor by comparing one file with itself.
        const artifact = JSON.parse(await Deno.readTextFile(ARTIFACT_PATH)) as PageAssets;
        const release = artifact.scripts.session.release;
        const dev = artifact.scripts.session.dev;
        assert(dev.hash !== release.hash, "the two halves are two files");
        assertStringIncludes(dev.text, "Stop loom", "the dev half carries the control");
        assertEquals(
          src,
          ASSET_PREFIX + "session.js",
          "the installed bundle links the stable release file",
        );
        assertEquals(
          served,
          release.text,
          "the installed bundle served a file that is not the release half",
        );
        assert(
          !served.includes("Stop loom") && !served.includes("/apis/close"),
          "an installed bundle served the DEV page: " + served.length +
            " bytes with the control in them",
        );
        // AND THE ROUTE THE CONTROL WOULD CALL: not registered at all, which is the handler's own 404 and not
        // a 403 or a 401 (`loombot/routes.ts`: in prod the route falls through).
        const closed = await fetch(url("/apis/close"), { method: "POST", headers: { cookie } });
        assertEquals(closed.status, 404, "a release registered the dev-only close route");
      } finally {
        await killTree(child);
        await Promise.all(drains);
      }
    }
  } finally {
    await Deno.remove(out, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
