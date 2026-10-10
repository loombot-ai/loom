// The installation side-effects, as a runnable file: `deno task install` calls this after
// `deno install -g`. A file rather than an inline `-e` snippet in `deno.json`, because the task line is
// already long and a shell one-liner with a TypeScript import inside it is the kind of thing nobody can
// edit later. Nothing imports this at runtime.
//
// **There are no library side-effects any more.** This used to run `installGlobal()`, copying
// `loom/skills/` over `~/.loom/library` on every install. The shipped tree is now READ WHERE IT LIES
// (`BUILTIN_DIR`, overridable with `--library`), which deleted the copy, its staleness trap — edit a
// entry, forget to reinstall, and the run served the old tree — and the machine-global mutable
// directory that made two concurrent rollouts with different candidate trees clobber each other.
//
// The file stays because `deno.json`'s task still calls it and because the next installation
// side-effect belongs here rather than in a shell one-liner. It prints where the shipped tree is, which
// is the thing someone running this actually wants to know.
import { BUILTIN_DIR } from "./library.ts";

console.log(`installed: the library is read in place -> ${BUILTIN_DIR}`);
