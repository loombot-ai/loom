// THE VERSION, READ FROM THE ONE PLACE THAT DECLARES IT.
//
// `deno.json` `"version"` is the source of truth: `deno task package` names the artifact from it,
// and both CLIs print what this module exports, so a binary and the file it was built from cannot
// disagree about what the binary is. deno.json had no version field and the repo has no git tags
// (checked 2026-09-30: `git tag` is empty, no VERSION file, no version constant anywhere in `loom/`),
// so the number below in deno.json is DECLARED, at 0.1.0 rather than 1.0.0: nothing has been
// released, and calling an unreleased build 1.0.0 would be a claim about stability nobody has made.
//
// WHY A JSON IMPORT AND NOT `Deno.readTextFile("deno.json")`: the shipped loom is a bundle with no
// checkout beside it, and `deno bundle` compiles an imported JSON module INTO it (measured 2026-10-22:
// a module importing `d.json` and reading `c.version` bundled to 89 B and printed 1.2.3). A runtime
// read would find nothing to read, and the artifact could not say what it is.
import config from "../deno.json" with { type: "json" };

/** The release version, as `deno.json` declares it. */
export const VERSION: string = config.version;
