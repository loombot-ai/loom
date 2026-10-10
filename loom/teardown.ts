/**
 * `Promise.allSettled` with a REPORT — the shape every parallel teardown here wants.
 *
 * Teardown is a series of independent siblings: a worker's children, an agent's repls, an owner's MCP
 * connections. Each used to be a `for ... await` loop, so a quit cost their SUM
 * (`tracking:serial-shutdown-teardown`). Running them together is the fix, and `Promise.all` would be the
 * wrong primitive for it: the first rejection abandons the other siblings mid-teardown, which is how a
 * quit leaks the processes it was in the middle of killing. `allSettled` always finishes all of them.
 *
 * And a rejection is not swallowed. `allSettled` makes silence the default — nobody reads its result
 * unless asked — so a `dispose()` that throws would vanish exactly where nobody is watching. It goes to
 * the worker's own log (the file someone reads afterwards) AND to stderr, because a quit that failed
 * halfway is worth a line on the terminal it happened on.
 */
interface TeardownLog {
  writeLine(line: string): void;
}

export async function settleAll(
  what: string,
  tasks: Promise<unknown>[],
  log?: TeardownLog,
): Promise<void> {
  if (tasks.length === 0) return;
  const results = await Promise.allSettled(tasks);
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed.length === 0) return;
  const why = failed.map((f) => {
    const r = f.reason;
    return r instanceof Error ? (r.stack ?? r.message) : String(r);
  }).join("; ");
  const line = "[loom] " + what + ": " + failed.length + " of " + tasks.length +
    " did not settle cleanly — " + why;
  try {
    log?.writeLine(line);
  } catch { /* the log may already be closed; stderr below is the backstop */ }
  console.error(line);
}
