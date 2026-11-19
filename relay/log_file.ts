// THE RELAY LINK'S OWN FILE: `<scope>/.loom/loombot/relay.log`, beside `shutdown.log`.
//
// WHY IT EXISTS (Xiaohu, 2026-11-18: `log会放哪里？`). His machine was unreachable for a night and only a restart
// fixed it, and afterwards there was NO LOG TO READ: every line this end writes - `connected`, `dead: ...`,
// `woke: ...`, `waiting Nms after K failures`, `greeted: ...`, `stale: ...` - went to the daemon's STDERR,
// which is whatever terminal happened to start it, and a terminal that has scrolled is a log that is gone.
// `shutdown.log` beside it holds shutdown records only, so "which link broke" could not be answered after the
// fact. The tell for the case that hurt is precisely that there is NOTHING AT ALL to read: a link sitting on a
// peer that is not there writes ONE line in six measured hours (`relay/AGENT.md`, `relay-liveness-numbers`).
//
// EVENTS ONLY, AND THAT IS A PROPERTY RATHER THAN A STYLE. One line per thing that HAPPENED. There is no
// heartbeat here and no timer in this file at all, and `DialOut` logs nothing on a grid - its `tick()` is silent
// while a link is healthy - so this file stays empty exactly when nothing happened, which is what makes
// "nothing since yesterday" a fact a person can read instead of a hole they have to interpret. The owner has
// refused a heartbeat twice; a file that proves the daemon is up is worth less than one that proves the LINK
// changed.
//
// ONE WRITER. `relaySink` is the only thing that appends, and `loombot/serve.ts` builds exactly ONE of them per
// daemon and hands it to the DialOut as its `log`; the DialOut's own `log` is the one place a link line exists.
// A second caller appending the same text is the duplicate this file must never have.
//
// STDERR IS UNCHANGED: the file is an ADDITION, not a move. The sink prints the line where it has always gone
// and then writes the same text here, so a person watching the terminal sees exactly what they saw before.
//
// ROTATION, AND EXACTLY WHAT HAPPENS WHEN IT DOES. `RELAY_LOG_BYTES` x `RELAY_LOG_FILES` - 1 MB x 2 files, so
// this file never holds more than 2 MB plus one line. When the next line would push `relay.log` past the bound,
// the file is closed, RENAMED to `relay.log.1` (replacing the generation that falls off the end, atomically: a
// rename, never a truncate in place and never a rewrite), and a new `relay.log` is opened with a fresh header
// BEFORE that line goes in. Every record is ONE `writeSync` of one buffer, so a reader never sees half a line,
// and the newest generation always says whose it is.
import { dirname, join } from "@std/path";

/** Where a workdir's relay log lives. Per workdir, because one workdir is one device (`relay/AGENT.md`). */
export function relayLogPath(scope: string): string {
  return join(scope, ".loom", "loombot", "relay.log");
}

/** THE BOUND: how big one generation may get before it is rotated out. */
export const RELAY_LOG_BYTES = 1024 * 1024;

/** THE BOUND: how many generations exist - `relay.log` and `relay.log.1`. */
export const RELAY_LOG_FILES = 2;

/** The bound as one sentence, so the number is stated wherever it is documented. */
export const RELAY_LOG_BOUND =
  `${RELAY_LOG_BYTES} bytes x ${RELAY_LOG_FILES} files (relay.log + relay.log.1), the oldest rotated out by rename`;

/**
 * An ISO instant, millisecond precision - what every record starts with.
 *
 * THE PREFIX IS THE POINT OF THE FILE: stderr already carries the words, and what it cannot carry is WHEN. A
 * line read after the fact is only evidence if it is stamped, and two runs' lines in one file are only
 * separable if each says who wrote it and from when.
 */
export function isoAt(ms: number): string {
  return new Date(ms).toISOString();
}

export interface RelayLogOptions {
  /** The workdir. The file is `<scope>/.loom/loombot/relay.log`, beside `shutdown.log`. */
  scope: string;
  /**
   * THIS DAEMON RUN'S OWN NAME, made fresh at every start. It exists because a pid is reused and a timestamp
   * is not an identity: two runs in one file are told apart by it even when a laptop's clock is wrong or a
   * pid has been recycled. Injectable so a test can pin the header exactly.
   */
  runId?: string;
  /** Whose lines these are. Injectable so a test can pin the header exactly. */
  pid?: number;
  /** The wall clock the stamps come from. Injectable so a test can pin them exactly. */
  now?: () => number;
  /** The rotation bound. `RELAY_LOG_BYTES` in production; smaller only where a test is proving the rotation. */
  maxBytes?: number;
  /**
   * WHERE A FAILURE TO WRITE IS SAID. Once, to stderr, because a file that silently stopped being written
   * would reproduce the exact bug this file exists to fix - and NEVER thrown, because this file is an
   * addition: a full disk must not take the link, or its stderr line, down with it.
   */
  onError?: (line: string) => void;
}

const enc = new TextEncoder();

/**
 * ONE RUN'S APPEND-ONLY RECORD - the header, the event lines, and the rotation, and nothing else.
 *
 * IT NEVER THROWS OUT OF `line()`. The relay link calls this from inside its own state machine, and a log file
 * that can throw is a log file that can end a tunnel. A write that fails marks the file broken, says so ONCE
 * through `onError` (stderr, where the person is looking) and stops trying, so a full disk costs one line and
 * no link.
 */
export class RelayLog {
  readonly path: string;
  /** The one generation that is rotated out - `relay.log.1`. */
  readonly rotatedPath: string;
  readonly runId: string;
  readonly pid: number;
  readonly maxBytes: number;
  #now: () => number;
  #onError: (line: string) => void;
  #file: Deno.FsFile | undefined;
  /** Bytes in the CURRENT generation, so a rotation check costs no `stat` per line. */
  #size = 0;
  #opened = false;
  #broken = false;
  #failures = 0;
  #written = 0;

  constructor(opts: RelayLogOptions) {
    this.path = relayLogPath(opts.scope);
    this.rotatedPath = this.path + ".1";
    this.runId = opts.runId ?? crypto.randomUUID().slice(0, 8);
    this.pid = opts.pid ?? Deno.pid;
    this.maxBytes = opts.maxBytes ?? RELAY_LOG_BYTES;
    this.#now = opts.now ?? (() => Date.now());
    this.#onError = opts.onError ?? ((line) => console.error("[loombot] relay: " + line));
  }

  /** Whether this run's header has been written. */
  get opened(): boolean {
    return this.#opened;
  }

  /** Whether the file stopped being writable. The link keeps running either way. */
  get broken(): boolean {
    return this.#broken;
  }

  /** How many records this run has put in the file. */
  get written(): number {
    return this.#written;
  }

  /**
   * THIS RUN'S HEADER, ONCE PER DAEMON START: `=== <ISO time> run <run id> pid <pid> ===`.
   *
   * It is what turns the file from an anonymous heap of lines into a record of RUNS: a header with nothing
   * under it is a daemon that started and whose link never changed state, and a second header in the file is
   * another process's lines - two facts no amount of event lines can state. It is written at the start, not
   * lazily, because "nothing since yesterday" is only readable if yesterday's start left its mark.
   *
   * IDEMPOTENT: the daemon calls this once per `startRelayLink` (boot, and again when a panel sign-in lands a
   * session), and a second call is not a second start.
   */
  open(): void {
    if (this.#opened) return;
    this.#opened = true;
    this.#append(this.header());
  }

  /** One event. `text` is the DialOut's own line, verbatim, and gets a timestamp in front of it. */
  line(text: string): void {
    if (!this.#opened) this.open();
    const stamp = isoAt(this.#now());
    // A CALLER THAT PASSES TWO LINES GETS TWO RECORDS. Nothing in the link does, but a record that swallowed a
    // newline would make the file a prose file, and the whole point of it is one line per thing that happened.
    for (const one of text.split("\n")) this.#append(stamp + " " + one);
  }

  /** The header for this run, stamped now. */
  header(): string {
    return `=== ${isoAt(this.#now())} run ${this.runId} pid ${this.pid} ===`;
  }

  /** Release the handle. The file stays; the next run appends to it. */
  close(): void {
    try {
      this.#file?.close();
    } catch {
      // A handle someone else closed is the same as no handle: nothing after this writes to it.
    }
    this.#file = undefined;
    this.#size = 0;
  }

  #append(text: string): void {
    if (this.#broken) return;
    const bytes = enc.encode(text + "\n");
    try {
      if (!this.#file) this.#openFile();
      // ROTATE BEFORE THE WRITE, never after: the line goes whole into a file that has room for it, so no
      // generation ever ends with half a record.
      if (this.#size > 0 && this.#size + bytes.length > this.maxBytes) this.#rotate();
      this.#write(bytes);
    } catch (e) {
      this.#break(e);
    }
  }

  #write(bytes: Uint8Array): void {
    const file = this.#file;
    if (!file) throw new Error("the file is not open");
    let at = 0;
    while (at < bytes.length) {
      const wrote = file.writeSync(bytes.subarray(at));
      if (wrote <= 0) throw new Error("the write made no progress");
      at += wrote;
    }
    this.#size += bytes.length;
    this.#written++;
  }

  #openFile(): void {
    Deno.mkdirSync(dirname(this.path), { recursive: true });
    this.#file = Deno.openSync(this.path, { create: true, append: true, write: true });
    // An existing file is APPENDED TO, so its size is where this run starts counting from.
    try {
      this.#size = Deno.statSync(this.path).size;
    } catch {
      this.#size = 0;
    }
  }

  /**
   * RENAME, THEN A FRESH FILE AND ITS HEADER. `rename` replaces `relay.log.1` in one step (it is the same
   * filesystem, and the target is a file), so the generation that falls off the end disappears whole - there is
   * no window in which a reader can find a truncated file, and no line is ever cut.
   */
  #rotate(): void {
    this.close();
    Deno.renameSync(this.path, this.rotatedPath);
    this.#openFile();
    // THE HEADER IS REPEATED IN THE NEW GENERATION: a file that has been rotated past still says whose it is,
    // which is the same fact the start header exists to give.
    this.#write(enc.encode(this.header() + "\n"));
  }

  #break(e: unknown): void {
    this.#broken = true;
    this.#failures++;
    this.close();
    try {
      this.#onError(
        "this machine's relay log at " + this.path + " cannot be written (" +
          (e instanceof Error ? e.message : String(e)) +
          "), so the link's lines are going to stderr only",
      );
    } catch {
      // A reporter that throws cannot be allowed to break the link either.
    }
  }
}

/**
 * THE ONE SINK: the line goes to the terminal where it has always gone, and the same text goes to the file.
 *
 * THE ORDER IS THE POINT. `print` runs first, so a file that has stopped being writable can never cost a
 * person the stderr line they have always had - the file is an addition to the log, not a replacement for it,
 * and this is the line of code that keeps that true.
 */
export function relaySink(file: RelayLog, print: (line: string) => void): (line: string) => void {
  return (line) => {
    print(line);
    file.line(line);
  };
}
