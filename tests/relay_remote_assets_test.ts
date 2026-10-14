// ONE PROGRAM, TWO BUILDS — the remote client is not a second client (`docs/client-split-step2.md`, 2b).
//
// THE CLAIM THIS FILE EXISTS TO FALSIFY: that the client the edge serves is built from the same sources as
// the one a loomd serves, and differs from it in exactly one place. If that is true, a bug fixed in
// `client/` is fixed for every phone on its next load — which is the whole reason the client moved out of
// the server's templates and the whole reason there are two artifacts.
//
// WHAT WOULD MAKE A GREEN RUN MEAN NOTHING, written around here:
//   - THE ARTIFACT IS COMMITTED, so it can be edited by hand. The first test rebuilds it from the sources
//     and compares BYTES: a hand-edit, a forgotten build, or a build that stopped being deterministic all
//     fail here. That is the same rule `loomd/page_assets.json` is held to, on purpose.
//   - "IT DIFFERS" IS NOT ENOUGH. Two files can differ because one is stale. So the difference is pinned to
//     the ONE FILE the two builds disagree about (`client/remote.js` vs `client/remote.local.js`, chosen in
//     `tools/page_build.ts` `localRemote`, where the measurement behind that choice is written down): the
//     local build must carry neither the registration NOR the tunnel's transport, and the remote build must
//     carry both.
import { assert, assertEquals } from "@std/assert";
import { REMOTE_ARTIFACT_PATH, renderAssets, renderJson } from "../tools/page_build.ts";
import type { PageAssets } from "../loomd/page_assets.ts";

const committed = JSON.parse(await Deno.readTextFile(REMOTE_ARTIFACT_PATH)) as PageAssets;

Deno.test("the committed remote artifact is the bytes a fresh build produces", async () => {
  const fresh = renderJson(await renderAssets(true));
  const onDisk = await Deno.readTextFile(REMOTE_ARTIFACT_PATH);
  assertEquals(
    onDisk === fresh,
    true,
    "relay/worker/remote_assets.json is stale: run `deno task pages:build`",
  );
});

Deno.test("the remote build is the SAME sources with exactly one difference: it asks for the edge's worker", async () => {
  const local = await renderAssets(false);
  const remote = await renderAssets(true);
  // IT IS NOT THE SAME FILE: the choice reaches the bytes at all. A build that ignored `remote` would make
  // the two identical and every claim below vacuously true.
  assert(
    renderJson(local) !== renderJson(remote),
    "the remote build is byte-identical to the local one: the choice of remote.js never reached the client",
  );
  // AND THE DIFFERENCE IS THE ONE THING: the local client must not ask for a service worker it will never
  // have (a loomd serves its own origin and needs no tunnel), and the remote one must, because its requests
  // go to a host that does not hold the data.
  const kinds = ["home", "session", "settings"] as const;
  for (const kind of kinds) {
    const localJs = local.scripts[kind].release.text;
    const remoteJs = remote.scripts[kind].release.text;
    assert(
      !localJs.includes("serviceWorker"),
      kind + ": the LOCAL build carries the service-worker registration, which a loomd cannot use",
    );
    assert(
      remoteJs.includes("serviceWorker"),
      kind +
        ": the remote build does not ask for the edge's worker, so nothing would carry its requests",
    );
    // AND NOT JUST THE REGISTRATION: the tunnel itself is a static import of `relay/`, and MEASURED
    // 2026-10-14 a define (`LOOM_REMOTE`) could NOT keep it out of the local build -- the local session page
    // went from 81,503 to 143,800 bytes with the branch defined away. `PeerClient` is the name that follows
    // from getting it wrong, so it is the one asserted rather than the byte count, which moves.
    assert(
      !localJs.includes("PeerClient") && !localJs.includes("chacha20poly1305"),
      kind + ": the LOCAL build carries the tunnel's transport, which a loomd cannot use",
    );
    assert(
      remoteJs.includes("PeerClient"),
      kind +
        ": the remote build carries no tunnel, so nothing on this origin could reach the machine",
    );
  }
  // THE SHARED HALF, still shared: the sheet and the library assets are the same bytes in both, because the
  // two clients must look and behave the same and neither should pay to differ.
  assertEquals(remote.css.text, local.css.text, "the two builds must wear the same sheet");
  assertEquals(Object.keys(remote.libs).sort(), Object.keys(local.libs).sort());
  for (const name of Object.keys(remote.libs)) {
    assertEquals(
      remote.libs[name].asset.text,
      local.libs[name].asset.text,
      name + " differs between builds",
    );
  }
});

Deno.test("the committed artifact is a real client: the pages are there and none of them is a module", () => {
  // A SANITY FLOOR under the two tests above. Both of them would pass over an artifact that was empty or
  // that had lost its pages, and a page whose script carried an `export` would be a blank screen in a
  // browser rather than a failing build.
  for (const kind of ["home", "session", "settings"]) {
    const script = committed.scripts[kind as "home" | "session" | "settings"].release.text;
    assert(script.length > 1000, kind + ": the script is too small to be the page");
    assert(
      !/^[\t ]*(?:import|export)\b/m.test(script),
      kind + ": a module where a classic script must be",
    );
    // A Skeleton is the page in pieces (`head` / `between` / `open` / `tail`), not one string: the server
    // splits it around the style and the script because the boot values go in between. A page with none of
    // those pieces would serve an empty document.
    const page = committed.pages[kind as "home" | "session" | "settings"];
    assert(
      page.head.length + page.between.length + page.tail.length > 100,
      kind + ": the page skeleton is empty",
    );
  }
});
