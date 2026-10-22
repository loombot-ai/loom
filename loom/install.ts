// The installation side-effects, as a runnable file: `deno task install` calls this after
// `deno install -g`. A file rather than an inline `-e` snippet in `deno.json`, because the task line is
// already long and a shell one-liner with a TypeScript import inside it is the kind of thing nobody can
// edit later. Nothing imports this at runtime.
//
// **THERE ARE NO LIBRARY SIDE-EFFECTS.** The system tree is READ WHERE IT LIES (`BUILTIN_DIR`,
// overridable with `--library`). Copying it into `~/.loom/library` on every install is what must not
// happen: it carries a staleness trap — edit an entry, forget to reinstall, and the run serves the old
// tree — over a machine-global mutable directory that two concurrent rollouts with different candidate
// trees clobber.
//
// The file stays because `deno.json`'s task still calls it and because the next installation
// side-effect belongs here rather than in a shell one-liner. It prints where the system tree is, which
// is the thing someone running this actually wants to know.
import { BUILTIN_DIR } from "./library.ts";

console.log(`installed: the library is read in place -> ${BUILTIN_DIR}`);
