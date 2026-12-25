// A FAKE STORE, AND WHY IT IS FILES ON DISK.
//
// Acceptance criterion 3 is a PROBE: "a probe of the store shows the objects gone". A fake that answers
// questions about ITSELF cannot be probed — `store.get(key)` returning null is a fact about the fake's
// memory, not about storage — so this one IS a directory: a key is a path under the root, `put` writes a
// file, `delete` removes it. After a delete a test can assert the same ABSENCE twice over: through the sink
// (`get` rejects, `list` comes back without the key) and through the filesystem, which is what a person
// looking at a bucket sees. A test asserting `store.deleted[key] === true` would pass against a delete that
// removes nothing, which is the polite lie the card exists to prevent.
//
// IT IS THE ONLY IMPLEMENTATION OF `Sink` IN THIS REPO, deliberately. The real one belongs to the transport
// card, which is a decision being made above this one, and writing a second implementation here — with a
// region, a signature, a retry — would be answering the question that card exists to ask.
import { dirname, join, relative } from "@std/path";
import type { Sink } from "../../loom/trace_upload.ts";

/** A store whose objects are FILES under `root`, so that "gone" can be checked by looking. */
export class FakeStore implements Sink {
  /** Nothing is created until the first `put`: a store nobody has written to does not exist yet, which is
   * exactly what a bucket nobody has written to is. */
  constructor(readonly root: string) {}

  /** Where a key lives. A `/` in a key is a DIRECTORY here, so a listing of the store reads like the trace
   * tree the objects came from — which is the point of the shape: a person probes this with `ls`. */
  pathOf(key: string): string {
    return join(this.root, ...key.split("/").filter((s) => s !== "" && s !== "." && s !== ".."));
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    const path = this.pathOf(key);
    await Deno.mkdir(dirname(path), { recursive: true });
    await Deno.writeFile(path, bytes);
  }

  async list(prefix: string): Promise<string[]> {
    const found: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for await (const e of Deno.readDir(dir)) {
        const path = join(dir, e.name);
        if (e.isDirectory) await walk(path);
        else found.push(relative(this.root, path));
      }
    };
    try {
      await walk(this.root);
    } catch (e) {
      // An empty store is a store whose root does not exist yet — not an error, and not a reason to make
      // one: `list` on a bucket nobody has written to answers "nothing", and creates nothing.
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }
    return found.filter((key) => key.startsWith(prefix)).sort();
  }

  /** REJECTS with `NotFound` when there is nothing there. An absent object must not be readable as an empty
   * one: that difference is what makes a delete observable at all. */
  get(key: string): Promise<Uint8Array> {
    return Deno.readFile(this.pathOf(key));
  }

  async delete(key: string): Promise<void> {
    try {
      await Deno.remove(this.pathOf(key));
    } catch (e) {
      // Already absent is not a failure: a delete a caller repeats must not turn into an error, and it is
      // the STATE of the store that a probe reads, not the number of attempts it took.
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }
  }
}
