// THE TWO CAPABILITY FLAGS THAT HAD NO READER, AND A GUARD AGAINST THEIR RETURN.
//
// `docs/dev-vs-release-2026-10-29.md` F4 measured the `LOOM_CAPS_*` defines and found that one of the three
// gated code: `LOOM_CAPS_ACCOUNT` was read at exactly one place - the initialiser of `capabilities`, an export
// of BOTH platform files that NO file in `client/` imported - and `LOOM_CAPS_PAIRING` was read nowhere at
// all. Both were deleted on 2026-10-29, with that export.
//
// WHY A GREP AND NOT A BEHAVIOUR TEST. Neither flag ever changed a byte a person could see: esbuild folded
// them into the one object nothing read, and then tree-shook the object out. Measured at the deletion: the
// committed page is BYTE-IDENTICAL before and after (`loombot/page_assets.json`, 574,387 bytes, sha256
// 5c630debff77a0f4..., both halves), and so is the relay client's script (196,880 bytes, 480397aba47af825).
// So there is no behaviour to assert on and a grep is the whole of what can be asked: the names are gone from
// the places they could come BACK through - the two define maps, which are the only way a name reaches a
// bundle, and the bundles themselves, which is where a name would do its damage.
//
// IT ASSERTS THE LIVE FLAG IS STILL THERE, for the reason a guard is worth having twice: a test that only
// says "not present" passes just as well when the define map is renamed, moved or emptied. `LOOM_CAPS_DEVICES`
// is read by `client/panel.js:3678`, which gates the device list, and it must stay.
import { assert, assertEquals } from "@std/assert";
import { remoteClient } from "../tools/client_build.ts";
import { ARTIFACT_PATH } from "../tools/page_build.ts";
import type { PageAssets } from "../loombot/page_assets.ts";

/** The two names, and every one of them must be in none of the three surfaces below. */
const DEAD = ["LOOM_CAPS_PAIRING", "LOOM_CAPS_ACCOUNT"];

/** THE DEFINES: the only way either name could get into a bundle at all. */
const DEFINES = ["tools/page_build.ts", "tools/client_build.ts"];

/** The one name the census found LIVE, and the reader that makes it so (`client/panel.js`, the device list). */
const LIVE = "LOOM_CAPS_DEVICES";

const page = async (rel: string): Promise<string> =>
  await Deno.readTextFile(new URL("../" + rel, import.meta.url));

Deno.test("caps: the two flags with no reader are in no define, and the one with a reader still is", async () => {
  for (const file of DEFINES) {
    const source = await page(file);
    for (const name of DEAD) {
      assert(
        !source.includes(name),
        file + " defines " + name +
          " again - it was measured dead (census 2026-10-29 F4) and deleted",
      );
    }
    assert(
      source.includes(LIVE),
      file + " is expected to define " + LIVE + ", which still gates the device list",
    );
  }
});

Deno.test("caps: neither name is in either half of the committed page", async () => {
  const artifact = await Deno.readTextFile(ARTIFACT_PATH);
  const committed = JSON.parse(artifact) as PageAssets;
  // BOTH HALVES, NAMED: a release is the file this daemon serves, and a name in the dev half is one `assetResponse`
  // still hands out at its hash URL (census F5). Either one is a return.
  assertEquals(Object.keys(committed.scripts.session).sort(), ["dev", "release"]);
  for (const name of DEAD) {
    assert(
      !artifact.includes(name),
      ARTIFACT_PATH + " carries " + name + " - run `deno run -A tools/page_build.ts`",
    );
  }
});

Deno.test("caps: neither name is in the relay client's document, script or library", async () => {
  const built = await remoteClient(undefined, { minify: false });
  const surfaces: Record<string, string> = {
    script: built.files.script.text,
    style: built.files.style.product.text + built.files.style.panel.text,
    ...built.documents,
    ...built.scripts,
    ...Object.fromEntries(Object.entries(built.libs).map(([k, v]) => ["lib:" + k, v.text])),
  };
  for (const [where, text] of Object.entries(surfaces)) {
    for (const name of DEAD) {
      assert(!text.includes(name), "the relay client's " + where + " carries " + name);
    }
  }
});
