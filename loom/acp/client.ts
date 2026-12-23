/**
 * AN ACP CLIENT FOR `loom acp`, FOR THE REPO'S OWN HARNESSES — the tests under `tests/` and the tools under
 * `tools/` (`smoke.ts`, `agent-ab/`) that drive a whole loom run. Nothing in loom imports it: a client is what
 * an editor or Harbor is, and this is the smallest one that can stand in for them. It lives beside the server
 * (`protocol.ts`) so a change to the wire and a change to its one in-repo client are the same diff, and so
 * `tests/` and `tools/` can both import it without either importing the other.
 *
 * One process per client: `spawn` starts `loom acp` (by default `deno run -A loom/main.ts acp` from THIS tree)
 * with the env given — a caller passes its own (`tests/spawned.ts` `childEnv` in a test). stdout is
 * newline-delimited JSON-RPC and NOTHING else, so a line that does not parse is kept in `stray` rather than
 * thrown on the reader, and the caller asserts it empty. Every wait is bounded (`waitMs`, default 60 s): a
 * bound is a HANG DETECTOR, its number a guess. `close()` ends input, waits for the exit, drains both pipes
 * and returns the status; a session ends at end of input or a signal, never on its own answer.
 */
import { fromFileUrl, join } from "@std/path";
import { loadTaskConversation, newId, sessionPath, writeSession } from "../sessions.ts";
// What the client SPAWNS, imported so `tools/test_changed.ts`'s graph joins every user of this client to the
// code it drives (a subprocess is not an import edge).
import "./mod.ts";

export type Msg = Record<string, unknown>;

export interface AcpSpawn {
  /** The `loom acp` process's cwd (a session's own cwd is `session/new`'s). */
  cwd: string;
  /** Set on top of the inherited environment — or, with `clearEnv`, the child's whole environment. */
  env: Record<string, string>;
  clearEnv?: boolean;
  /** Flags after `acp` (`--library`, `--max-processes`, ...). */
  args?: string[];
  /** The argv before `acp`; default `deno run -A <this tree>/loom/main.ts`. */
  command?: string[];
  /** The bound on every call and wait, ms. */
  waitMs?: number;
}

const MAIN = fromFileUrl(import.meta.resolve("../main.ts"));

/** Reject with `what` unless `p` settles within `ms`; the timer is cleared either way. */
export function bounded<T>(p: Promise<T>, what: string, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<T>((_, rej) => {
      t = setTimeout(() => rej(new Error(`${what}: none in ${ms}ms`)), ms);
    }),
  ]).finally(() => clearTimeout(t));
}

export type AcpClient = Awaited<ReturnType<typeof spawnAcp>>;

export function spawnAcp(o: AcpSpawn) {
  const ms = o.waitMs ?? 60_000;
  const [cmd, ...pre] = o.command ?? [Deno.execPath(), "run", "-A", MAIN];
  const child = new Deno.Command(cmd, {
    args: [...pre, "acp", ...(o.args ?? [])],
    cwd: o.cwd,
    env: o.env,
    clearEnv: o.clearEnv ?? false,
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = child.stdin.getWriter();
  const enc = new TextEncoder();
  /** Every message read off stdout, in order; `stray` holds a line that was not JSON. */
  const got: Msg[] = [];
  const stray: string[] = [];
  const errText: string[] = [];
  const answered = new Map<number, (m: Msg) => void>();
  const waiters: { pred: (m: Msg) => boolean; res: (m: Msg) => void }[] = [];
  /** Set when stdout ends: every call or wait still open fails at once, naming it, instead of at its bound. */
  let ended: Error | undefined;
  const failOnEnd: ((e: Error) => void)[] = [];
  let nextId = 1;
  const errPump = (async () => {
    for await (const c of child.stderr.pipeThrough(new TextDecoderStream())) errText.push(c);
  })().catch(() => {});
  const reader = (async () => {
    let buf = "";
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let m: Msg;
        try {
          m = JSON.parse(line);
        } catch {
          stray.push(line);
          continue;
        }
        got.push(m);
        if (typeof m.id === "number" && !("method" in m)) answered.get(m.id)?.(m);
        for (const x of [...waiters]) {
          if (x.pred(m)) {
            waiters.splice(waiters.indexOf(x), 1);
            x.res(m);
          }
        }
      }
    }
    if (buf) stray.push(buf);
  })().catch(() => {}).finally(() => {
    ended = new Error("loom acp closed its stdout: " + err().slice(-1000));
    for (const f of failOnEnd.splice(0)) f(ended);
  });
  /** `p`, failing as soon as stdout ends, and bounded. */
  const live = <T>(p: Promise<T>, what: string, wait: number) =>
    bounded(
      Promise.race([
        p,
        new Promise<T>((_, rej) => ended ? rej(ended) : failOnEnd.push(rej)),
      ]),
      what,
      wait,
    );
  const send = (m: Msg) =>
    w.write(enc.encode(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n")).catch(() => {});

  /** A request; resolves with the whole response (`result` or `error`), bounded. */
  const call = (method: string, params: unknown, wait = ms): Promise<Msg> => {
    const id = nextId++;
    const p = new Promise<Msg>((r) => answered.set(id, r));
    void send({ id, method, params });
    return live(p, method, wait);
  };
  const result = async (method: string, params: unknown): Promise<Msg> => {
    const r = await call(method, params);
    if (r.error) throw new Error(`${method}: ${JSON.stringify(r.error)}\n${err().slice(-2000)}`);
    return r.result as Msg;
  };
  const notify = (method: string, params: unknown) => void send({ method, params });
  /** The first message from now on that `pred` accepts — or one already read, when `past` is true. */
  const until = (pred: (m: Msg) => boolean, what: string, past = false, wait = ms) => {
    const seen = past ? got.find(pred) : undefined;
    if (seen) return Promise.resolve(seen);
    return live(new Promise<Msg>((res) => waiters.push({ pred, res })), what, wait);
  };
  const err = () => errText.join("");
  /** `session/update` payloads, optionally one session's, from message index `from`. */
  const updates = (sessionId?: string, from = 0): Msg[] =>
    got.slice(from).filter((m) =>
      m.method === "session/update" &&
      (sessionId === undefined || (m.params as Msg).sessionId === sessionId)
    ).map((m) => (m.params as Msg).update as Msg);
  /** The reply's prose: every `agent_message_chunk`'s text, joined. */
  const answer = (sessionId?: string, from = 0) =>
    updates(sessionId, from).filter((u) => u.sessionUpdate === "agent_message_chunk")
      .map((u) => String((u.content as Msg | undefined)?.text ?? "")).join("");

  const initialize = () => result("initialize", { protocolVersion: 1, clientCapabilities: {} });
  const newSession = async (cwd = o.cwd, mcpServers: unknown[] = []) =>
    (await result("session/new", { cwd, mcpServers })).sessionId as string;
  /** `initialize` then `session/new`: the session id. */
  const open = async (cwd = o.cwd, mcpServers: unknown[] = []) => {
    await initialize();
    return await newSession(cwd, mcpServers);
  };
  const setModel = (sessionId: string, value: string) =>
    result("session/set_config_option", { sessionId, configId: "model", value });
  const prompt = (sessionId: string, text: string, wait = ms) =>
    call("session/prompt", { sessionId, prompt: [{ type: "text", text }] }, wait);
  /** Where the server keeps a session: LOOM_ACP_TRACE_DIR/<id>/ when it has one, else `<cwd>/.loom/sessions/<id>/`.
   * KEEP IN STEP with the server's own rule, `backend.ts` `storedFile` - seeding writes where a load looks. */
  const traceDir = o.env.LOOM_ACP_TRACE_DIR ??
    (o.clearEnv ? undefined : Deno.env.get("LOOM_ACP_TRACE_DIR"));
  const storedFile = (id: string, cwd: string) =>
    traceDir ? join(traceDir, id, "conversation.jsonl") : sessionPath(id, cwd);
  /**
   * SEEDING: run a conversation that already happened, then its last line. `conversation` is a `.jsonl` in loom's
   * own format (what `--task-file` takes, refused by the same rules, `loadTaskConversation`): everything but its
   * last message is written as a NEW session where the server looks (`storedFile`), `session/load`ed — the
   * server replays it and goes on in it — and the last message is sent as the prompt. So the model reads the seed
   * once and the request once. After `initialize`.
   */
  const promptSeeded = async (
    conversation: string,
    opts: { cwd?: string; mcpServers?: unknown[]; wait?: number } = {},
  ): Promise<{ sessionId: string; done: Msg }> => {
    const cwd = opts.cwd ?? o.cwd;
    const { seed, request } = loadTaskConversation(conversation);
    const sessionId = newId();
    writeSession(storedFile(sessionId, cwd), seed);
    await result("session/load", { sessionId, cwd, mcpServers: opts.mcpServers ?? [] });
    return { sessionId, done: await prompt(sessionId, request, opts.wait) };
  };

  /** End input, wait for the exit (bounded; SIGKILL past it), drain both pipes: the exit status. */
  const close = async (wait = ms): Promise<Deno.CommandStatus> => {
    await w.close().catch(() => {});
    const status = await bounded(child.status, "loom acp's exit after end of input", wait)
      .catch(async (e) => {
        try {
          child.kill("SIGKILL");
        } catch { /* already gone */ }
        await child.status;
        throw e;
      });
    await reader;
    await errPump;
    return status;
  };
  const signal = (sig: Deno.Signal) => {
    try {
      child.kill(sig);
    } catch { /* already exited */ }
  };

  return {
    child,
    got,
    stray,
    err,
    call,
    result,
    notify,
    until,
    updates,
    answer,
    initialize,
    newSession,
    open,
    setModel,
    prompt,
    promptSeeded,
    signal,
    close,
  };
}
