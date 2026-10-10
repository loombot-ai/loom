/**
 * AN APPEND THAT LEAVES NOTHING BEHIND WHEN IT FAILS — the one rule, for the two files that grow by
 * appending: a conversation (`sessions.ts`) and an agent trace (`traces.ts`).
 *
 * `Deno.writeTextFileSync(path, body, { append: true })` is ONE CALL and not ONE ATOMIC WRITE. A full
 * disk (ENOSPC) can take part of the buffer and then fail, and what it leaves is half a line at the end
 * of a file of JSON lines: the next reader parses it — "Unexpected end of JSON input" out of a file that
 * was fine a moment earlier, or worse, a torn record that reads like a real message. So the size before
 * the write is remembered and the file is truncated back to it: a reader sees the file as it was, and a
 * crash costs at most the turn in flight. `writeSession` gets that promise from a temp file plus a
 * rename; this gets it without a second file.
 *
 * THE ERROR IS STILL THROWN. A write that did not happen must not look like one (`repl/js/fileverbs.ts`
 * states the rule for a verb that refuses), and only the caller knows what its loss means — for a
 * conversation a person has to be told, for a trace a counter is enough. A caller that means to go on
 * catches it.
 */
import { join } from "@std/path";

/** Append `body` to `path`, creating the folder and the file as needed, and roll back a failure. */
export function appendWhole(path: string, body: string): void {
  Deno.mkdirSync(join(path, ".."), { recursive: true });
  const mark = bytesAt(path);
  try {
    Deno.writeTextFileSync(path, body, { append: true });
  } catch (e) {
    rollBack(path, mark, e);
    throw e;
  }
}

/** Bytes at `path`, 0 when there is nothing there — the mark a failed append is rolled back to. */
function bytesAt(path: string): number {
  try {
    return Deno.statSync(path).size;
  } catch {
    return 0; // no file yet: rolling back means leaving it empty, which is how a reader reads it anyway
  }
}

/**
 * Put `path` back to `mark` bytes after a write to it failed — and REPORT a rollback that also failed.
 *
 * A truncate needs no space, so this normally works on the very full disk that stopped the write. When
 * it does not either, the file may end in a partial line that NOTHING can read back, and that is not
 * something to swallow: a conversation saver answers it by replacing the file whole, and an operator
 * needs to know the file is suspect before they do anything else with it.
 */
function rollBack(path: string, mark: number, cause: unknown): void {
  try {
    Deno.truncateSync(path, mark);
  } catch (e) {
    console.error(
      `[loom] could not roll ${path} back to its ${mark} bytes after a failed write (` +
        `${e instanceof Error ? e.message : String(e)}) — the file may end in a partial line; ` +
        `${cause instanceof Error ? cause.message : String(cause)} is what stopped it`,
    );
  }
}
