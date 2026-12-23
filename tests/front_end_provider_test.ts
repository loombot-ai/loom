// ONE RESOLVER AND ONE KEY CHECK FOR EVERY FRONT END - the CLI (task mode and interactive), `loom acp` and
// loombot - measured through each door rather than on the shared functions, because the copies this replaced
// each agreed with the shared function and disagreed with each other about WHEN.
//
//   - THE ONE-OFF RULE (`providers/config.ts` `chooseProvider`): a `PROTOCOL:MODEL` flag reads no config file,
//     so a broken `~/.loom/config.json` cannot stop a `scripted:` run on any door.
//   - THE KEY CHECK (`providers/factory.ts` `KeylessProvider`): an entry whose key has no value in the pii list
//     OPENS on every door and refuses its FIRST PROMPT with the sentence naming the key - and a stub endpoint
//     counts ZERO requests, which is the whole claim. Adding the key and saying "continue" sends, with no
//     restart.
//
// Children get their HOME as an argument (`spawned.ts` `childEnv`); nothing here sets this process's HOME.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { dirname, fromFileUrl, join } from "@std/path";
import { childEnv } from "./spawned.ts";
import { until } from "./poll.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { Pty, ptySupport } from "./fixtures/tui_pty.ts";
import { addPii, piiPath } from "../loom/pii.ts";
import { clearProviderRegistry, configPath, missingKeyEntry } from "../loom/providers/config.ts";
import { Registry } from "../loombot/registry.ts";
import { parseLoombotArgv, sessionOptionsFor } from "../loombot/serve.ts";

const repo = fromFileUrl(import.meta.resolve("../"));
const KEY = "LOOM_TEST_FRONT_END_NOKEY";
const SENTENCE = KEY + " has no value in ~/.loom/pii.json, so there is no key to send - " +
  "add it with `loom pii add " + KEY + " <your key>`.";

/** A stub OpenAI endpoint that COUNTS: zero is the claim, and only something that would answer can make it. */
function stub(status = 400) {
  const requests: string[] = [];
  const auth: (string | null)[] = [];
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, (req) => {
    requests.push(new URL(req.url).pathname);
    auth.push(req.headers.get("authorization"));
    return new Response(JSON.stringify({ error: { message: "the stub answers nothing" } }), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
  return {
    requests,
    auth,
    url: "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port + "/v1",
    close: () => server.shutdown(),
  };
}

/** A home whose config names ONE entry, `nokey`, whose key has no value in the (absent) pii list. */
async function keylessHome(url: string): Promise<string> {
  const home = await scratchDir("front-end-home-");
  const path = configPath(home)!;
  await Deno.mkdir(dirname(path), { recursive: true });
  await Deno.writeTextFile(
    path,
    JSON.stringify({
      providers: { nokey: { protocol: "openai", model: "m", baseUrl: url, keyEntry: KEY } },
      default: "nokey",
    }) + "\n",
  );
  return home;
}

/** A home whose config names ONE entry, `proxy`: a URL and NO `keyEntry` - a proxy, which needs no key. */
async function proxyHome(url: string): Promise<string> {
  const home = await scratchDir("front-end-home-");
  const path = configPath(home)!;
  await Deno.mkdir(dirname(path), { recursive: true });
  await Deno.writeTextFile(
    path,
    JSON.stringify({
      providers: { proxy: { protocol: "openai", model: "m", baseUrl: url } },
      default: "proxy",
    }) +
      "\n",
  );
  return home;
}

/** A home whose config file is BROKEN - a reader that touched it would refuse the run. */
async function brokenHome(): Promise<string> {
  const home = await scratchDir("front-end-broken-");
  const path = configPath(home)!;
  await Deno.mkdir(dirname(path), { recursive: true });
  await Deno.writeTextFile(path, "{ this is not json\n");
  return home;
}

async function scriptFile(steps: unknown[]): Promise<string> {
  const p = join(await scratchDir("front-end-script-"), "s.json");
  await Deno.writeTextFile(p, JSON.stringify(steps));
  return p;
}

async function loom(args: string[], home: string) {
  const out = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", join(repo, "loom/main.ts"), ...args],
    cwd: await scratchDir("front-end-wd-"),
    env: childEnv({ HOME: home }),
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const dec = new TextDecoder();
  return { code: out.code, said: dec.decode(out.stdout) + dec.decode(out.stderr) };
}

// deno-lint-ignore no-explicit-any
type Msg = Record<string, any>;

/** `loom acp` on stdio, and a JSON-RPC caller over it. */
async function acp(home: string, env: Record<string, string> = {}) {
  const ws = await scratchDir("front-end-acp-");
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", join(repo, "loom/main.ts"), "acp", "--library", join(ws, "lib")],
    cwd: ws,
    env: childEnv({ HOME: home, LOOM_ACP_TRACE_DIR: join(ws, "logs"), ...env }),
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  let err = "";
  const errPump = child.stderr.pipeThrough(new TextDecoderStream()).pipeTo(
    new WritableStream({ write: (t) => void (err += t) }),
  );
  const w = child.stdin.getWriter();
  const answered = new Map<number, (m: Msg) => void>();
  const reader = (async () => {
    let buf = "";
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const m = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (typeof m.id === "number") answered.get(m.id)?.(m);
      }
    }
  })();
  let id = 0;
  const call = (method: string, params: unknown): Promise<Msg> => {
    const n = ++id;
    const p = new Promise<Msg>((r) => answered.set(n, r));
    void w.write(
      new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      p,
      new Promise<Msg>((_, rej) => {
        timer = setTimeout(() => rej(new Error(`no answer to ${method} in 60s: ${err}`)), 60_000);
      }),
    ]).finally(() => clearTimeout(timer));
  };
  return {
    ws,
    call,
    stderr: () => err,
    close: async () => {
      await w.close().catch(() => {});
      await child.status;
      await reader.catch(() => {});
      await errPump.catch(() => {});
    },
  };
}

// ---------------------------------------------------------------------------------------------------
// THE ONE-OFF RULE, ON ALL THREE DOORS
// ---------------------------------------------------------------------------------------------------

Deno.test("one-off rule, CLI: a broken config file does not stop `--provider scripted:`", async () => {
  const home = await brokenHome();
  const s = await scriptFile([{ final: "ONE-OFF-OK" }]);
  const r = await loom(["go", "--provider", "scripted:" + s], home);
  assertEquals(r.code, 0, r.said);
  assert(!r.said.includes("not json"), "the config file was never read: " + r.said);
});

Deno.test("one-off rule, loom acp: a broken config file does not stop a `scripted:` session", async () => {
  const home = await brokenHome();
  const s = await scriptFile([{ final: "ONE-OFF-OK" }]);
  const c = await acp(home, { LOOM_ACP_PROVIDER: "scripted:" + s });
  try {
    await c.call("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const sess = await c.call("session/new", { cwd: c.ws, mcpServers: [] });
    const sessionId = sess.result?.sessionId;
    assert(sessionId, JSON.stringify(sess));
    const done = await c.call("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "go" }],
    });
    assertEquals(done.result?.stopReason, "end_turn", JSON.stringify(done) + c.stderr());
  } finally {
    await c.close();
  }
});

Deno.test("one-off rule, loombot: a broken config file does not refuse a stored `scripted:` choice", async () => {
  const home = await brokenHome();
  const workdir = await scratchDir("front-end-loombot-");
  const s = await scriptFile([{ final: "ONE-OFF-OK" }]);
  const parsed = parseLoombotArgv([], workdir);
  if (parsed.kind !== "ok") throw new Error("this argv must parse");
  const reg = new Registry({
    home,
    workdir,
    sessionOptions: sessionOptionsFor(parsed.args.agent, { home }),
  });
  try {
    const made = reg.create(workdir);
    if (!made.ok) throw new Error(made.reason);
    const id = made.sess.id;
    // `setModel` asks the resolution a START makes - the shared one - so the file is never read.
    assertEquals(await reg.setModel(id, "scripted:" + s), { ok: true });
    const agent = await reg.open(id);
    agent.send("go");
    await until(
      "the scripted answer on the page",
      () => JSON.stringify(reg.items(id)).includes("ONE-OFF-OK"),
      () => JSON.stringify(reg.items(id)),
    );
  } finally {
    await reg.closeAll();
    clearProviderRegistry();
  }
});

// ---------------------------------------------------------------------------------------------------
// THE KEY CHECK, AT THE FIRST PROMPT, ON EVERY DOOR - and nothing sent
// ---------------------------------------------------------------------------------------------------

Deno.test("keyless, CLI task mode: exit 1 on the first prompt, the sentence once, ZERO requests", async () => {
  const llm = stub();
  try {
    const home = await keylessHome(llm.url);
    const r = await loom(["go"], home);
    assertEquals(r.code, 1, r.said);
    assertStringIncludes(r.said, "provider error: " + SENTENCE);
    assertEquals(r.said.split(KEY + " has no value").length - 1, 1, "not retried: " + r.said);
    assertEquals(llm.requests, [], "nothing reached the endpoint");
  } finally {
    await llm.close();
  }
});

const noPty = await ptySupport();
if (noPty) console.log("front-end pty test SKIPPED: " + noPty);

Deno.test({
  name:
    "keyless, CLI interactive: it STARTS, the first message gets the sentence, and `continue` sends once the key exists",
  ignore: noPty !== null,
  sanitizeResources: false,
  fn: async () => {
    const llm = stub();
    const home = await keylessHome(llm.url);
    const cwd = await scratchDir("front-end-pty-");
    const pty = await Pty.open({
      cwd,
      cols: 220,
      rows: 40,
      argv: [
        "deno",
        "run",
        "-A",
        "--config",
        join(repo, "deno.json"),
        join(repo, "loom", "main.ts"),
      ],
      env: { TERM: "xterm-256color", NO_COLOR: "1", CI: "true", HOME: home },
    });
    try {
      // STARTED: the refusal used to be HERE, before the session existed.
      await pty.waitFor(
        () => pty.someRow((row) => row.includes("Welcome to loom")),
        60,
        "the welcome banner",
      );
      assert(!(await pty.someRow((r) => r.includes("has no value"))), "nothing refused at startup");
      await pty.waitRaw();
      await pty.write("hello\r");
      await pty.waitFor(
        () => pty.someRow((row) => row.includes(KEY + " has no value in ~/.loom/pii.json")),
        60,
        "the key sentence at the first message",
      );
      assertEquals(llm.requests, [], "nothing reached the endpoint");
      // THE SESSION IS STILL OPEN, and the list is re-read per call: the key added now is sent on `continue`.
      assertEquals(addPii(KEY, "test-key-value", piiPath(home)!).code, 0);
      await pty.write("continue\r");
      await pty.waitFor(() => llm.requests.length > 0, 60, "a request once the key exists");
    } finally {
      await pty.write("\u0003");
      await pty.pump(0.5);
      await pty.write("\u0004");
      await pty.pump(1.0);
      await pty.close();
      await llm.close();
    }
  },
});

Deno.test("keyless, loom acp: setModel ACCEPTS it, the first prompt is the provider error with the sentence, ZERO requests", async () => {
  const llm = stub();
  const home = await keylessHome(llm.url);
  const s = await scriptFile([{ final: "never" }]);
  const c = await acp(home, { LOOM_ACP_PROVIDER: "scripted:" + s });
  try {
    await c.call("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const sess = await c.call("session/new", { cwd: c.ws, mcpServers: [] });
    const sessionId = sess.result?.sessionId;
    assert(sessionId, JSON.stringify(sess));
    const set = await c.call("session/set_config_option", {
      sessionId,
      configId: "model",
      value: "nokey",
    });
    assertEquals(set.error, undefined, "setModel accepts a keyless entry: " + JSON.stringify(set));
    const done = await c.call("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "go" }],
    });
    assertEquals(done.error?.code, -32001, JSON.stringify(done) + c.stderr());
    assertStringIncludes(String(done.error?.message), SENTENCE);
    assertEquals(llm.requests, [], "nothing reached the endpoint");
  } finally {
    await c.close();
    await llm.close();
  }
});

Deno.test("keyless, loombot: the session OPENS, its first message gets the sentence, ZERO requests; `continue` sends once the key exists", async () => {
  const llm = stub();
  const home = await keylessHome(llm.url);
  const workdir = await scratchDir("front-end-loombot-");
  const parsed = parseLoombotArgv([], workdir);
  if (parsed.kind !== "ok") throw new Error("this argv must parse");
  const reg = new Registry({
    home,
    workdir,
    sessionOptions: sessionOptionsFor(parsed.args.agent, { home }),
  });
  try {
    const made = reg.create(workdir);
    if (!made.ok) throw new Error(made.reason);
    const id = made.sess.id;
    const agent = await reg.open(id);
    agent.send("hello");
    await until(
      "the key sentence on the page",
      () => JSON.stringify(reg.items(id)).includes(KEY + " has no value in ~/.loom/pii.json"),
      () => JSON.stringify(reg.items(id)),
    );
    const said = JSON.stringify(reg.items(id));
    assertStringIncludes(said, "provider error: " + SENTENCE);
    assertEquals(llm.requests, [], "nothing reached the endpoint");
    assertEquals(addPii(KEY, "test-key-value", piiPath(home)!).code, 0);
    agent.send("continue");
    await until("a request once the key exists", () => llm.requests.length > 0);
  } finally {
    await reg.closeAll();
    clearProviderRegistry();
    await llm.close();
  }
});

/** What an openai client sends with no key (`openai.ts` NO_KEY): the SDK refuses an empty one. */
const NO_KEY_HEADER = "Bearer no-key-configured";

// A PROXY NEEDS NO KEY, ON EVERY DOOR: a saved entry with a URL and no `keyEntry` runs keyless, exactly as the
// one-off `PROTOCOL:MODEL@URL` does - the request reaches the endpoint, carrying no key (only the openai
// client's placeholder).
Deno.test("keyless PROXY entry, CLI task mode: the request is SENT, with no key", async () => {
  const llm = stub();
  try {
    const r = await loom(["go"], await proxyHome(llm.url));
    assert(!r.said.includes("has no value in ~/.loom/pii.json"), r.said);
    assert(llm.requests.length > 0, "the request reached the proxy: " + r.said);
    assertEquals(
      llm.auth[0],
      NO_KEY_HEADER,
      "and carried no key - the placeholder a one-off @URL sends",
    );
  } finally {
    await llm.close();
  }
});

Deno.test("keyless PROXY entry, loom acp: the first prompt is SENT, with no key", async () => {
  const llm = stub();
  const home = await proxyHome(llm.url);
  const s = await scriptFile([{ final: "never" }]);
  const c = await acp(home, { LOOM_ACP_PROVIDER: "scripted:" + s });
  try {
    await c.call("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const sess = await c.call("session/new", { cwd: c.ws, mcpServers: [] });
    const sessionId = sess.result?.sessionId;
    const set = await c.call("session/set_config_option", {
      sessionId,
      configId: "model",
      value: "proxy",
    });
    assertEquals(set.error, undefined, JSON.stringify(set));
    const done = await c.call("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "go" }],
    });
    assert(
      !JSON.stringify(done).includes("has no value in ~/.loom/pii.json"),
      JSON.stringify(done),
    );
    assert(llm.requests.length > 0, "the request reached the proxy: " + c.stderr());
    assertEquals(
      llm.auth[0],
      NO_KEY_HEADER,
      "and carried no key - the placeholder a one-off @URL sends",
    );
  } finally {
    await c.close();
    await llm.close();
  }
});

Deno.test("keyless PROXY entry, loombot: the first message is SENT, with no key", async () => {
  const llm = stub();
  const home = await proxyHome(llm.url);
  const workdir = await scratchDir("front-end-loombot-");
  const parsed = parseLoombotArgv([], workdir);
  if (parsed.kind !== "ok") throw new Error("this argv must parse");
  const reg = new Registry({
    home,
    workdir,
    sessionOptions: sessionOptionsFor(parsed.args.agent, { home }),
  });
  try {
    const made = reg.create(workdir);
    if (!made.ok) throw new Error(made.reason);
    const agent = await reg.open(made.sess.id);
    agent.send("hello");
    await until(
      "a request at the proxy",
      () => llm.requests.length > 0,
      () => JSON.stringify(reg.items(made.sess.id)),
    );
    assertEquals(
      llm.auth[0],
      NO_KEY_HEADER,
      "and carried no key - the placeholder a one-off @URL sends",
    );
  } finally {
    await reg.closeAll();
    clearProviderRegistry();
    await llm.close();
  }
});

// THE WARNINGS FOLLOW THE SAME RULE: `missingKeyEntry` is what the first-call check, loombot's boot line and
// settings page and the doctor all ask, so a proxy that will run is warned about by none of them.
Deno.test("one key rule for the warnings too: a proxy entry expects no key, a named keyEntry still does", async () => {
  assertEquals(
    missingKeyEntry({ protocol: "openai", baseUrl: "http://127.0.0.1:9/v1" }),
    undefined,
  );
  assertEquals(
    missingKeyEntry({ protocol: "openai", baseUrl: "http://127.0.0.1:9/v1", keyEntry: KEY }),
    KEY,
  );
  const llm = stub();
  try {
    const proxy = await loom(["--doctor"], await proxyHome(llm.url));
    assert(
      !proxy.said.includes("needs the pii entry"),
      "the doctor warns about no proxy: " + proxy.said,
    );
    const keyless = await loom(["--doctor"], await keylessHome(llm.url));
    assertStringIncludes(keyless.said, "needs the pii entry " + KEY, "but still about a named key");
  } finally {
    await llm.close();
  }
});

// THE VENDOR'S OWN HOST IS NOT A PROXY: an entry (or a one-off) aimed at api.openai.com with no key gets the
// missing-key sentence at the first prompt, not the vendor's 401 - nothing is sent.
async function vendorHome(): Promise<string> {
  const home = await scratchDir("front-end-home-");
  const path = configPath(home)!;
  await Deno.mkdir(dirname(path), { recursive: true });
  await Deno.writeTextFile(
    path,
    JSON.stringify({
      providers: {
        vendor: { protocol: "openai", model: "m", baseUrl: "https://api.openai.com/v1" },
      },
      default: "vendor",
    }) + "\n",
  );
  return home;
}

Deno.test("keyless VENDOR host, CLI task mode: an entry and a one-off on api.openai.com get the key sentence", async () => {
  const sentence = "OPENAI_API_KEY has no value in ~/.loom/pii.json, so there is no key to send";
  const entry = await loom(["go"], await vendorHome());
  assertEquals(entry.code, 1, entry.said);
  assertStringIncludes(entry.said, "provider error: " + sentence);
  const oneOff = await loom(
    ["go", "--provider", "openai:m@https://api.openai.com/v1"],
    await scratchDir("front-end-home-"),
  );
  assertEquals(oneOff.code, 1, oneOff.said);
  assertStringIncludes(oneOff.said, "provider error: " + sentence);
});

// THE KEY RULE, CASE BY CASE (`loom/providers/README.md`'s table): which key a request carries, through the
// CLI's real path, at a stub that records the Authorization header.
async function entryHome(
  entry: Record<string, unknown>,
  pii: Record<string, string> = {},
): Promise<string> {
  const home = await scratchDir("front-end-home-");
  const path = configPath(home)!;
  await Deno.mkdir(dirname(path), { recursive: true });
  await Deno.writeTextFile(
    path,
    JSON.stringify({
      providers: { e: { protocol: "openai", model: "m", ...entry } },
      default: "e",
    }) + "\n",
  );
  for (const [k, v] of Object.entries(pii)) assertEquals(addPii(k, v, piiPath(home)!).code, 0);
  return home;
}

Deno.test("KEY RULE 1: an entry that names a keyEntry sends that key", async () => {
  const llm = stub();
  try {
    await loom(
      ["go"],
      await entryHome({ baseUrl: llm.url, keyEntry: KEY }, { [KEY]: "sk-named-0123456789" }),
    );
    assertEquals(llm.auth[0], "Bearer sk-named-0123456789");
  } finally {
    await llm.close();
  }
});

Deno.test("KEY RULE 2: no keyEntry, a URL, and the protocol's default name in pii: that key is sent", async () => {
  const llm = stub();
  try {
    await loom(
      ["go"],
      await entryHome({ baseUrl: llm.url }, { OPENAI_API_KEY: "sk-default-0123456789" }),
    );
    assertEquals(llm.auth[0], "Bearer sk-default-0123456789");
  } finally {
    await llm.close();
  }
});

Deno.test("KEY RULE 5: a keyless request the endpoint refuses with 401 is said as its fix", async () => {
  const llm = stub(401);
  try {
    const r = await loom(["go"], await entryHome({ baseUrl: llm.url }));
    assertEquals(r.code, 1, r.said);
    assertStringIncludes(
      r.said,
      `${llm.url} refused the request without a key: add keyEntry to provider entry e (or put OPENAI_API_KEY in pii)`,
    );
    const oneOff = await loom(
      ["go", "--provider", `openai:m@${llm.url}`],
      await scratchDir("front-end-home-"),
    );
    assertStringIncludes(
      oneOff.said,
      `${llm.url} refused the request without a key: put OPENAI_API_KEY in pii`,
    );
  } finally {
    await llm.close();
  }
});

// THE COPIES ARE GONE: no front end spells the one-off rule (an `emptyConfig()` of its own) or refuses on the
// key itself - each calls the shared resolver, and the key check lives where the first request is made.
Deno.test("every front end resolves through chooseProvider, and none keeps a copy of the rule or the key check", async () => {
  for (const f of ["loom/main.ts", "loom/acp/mod.ts", "loombot/serve.ts", "loombot/registry.ts"]) {
    const src = await Deno.readTextFile(join(repo, f));
    assert(src.includes("chooseProvider("), f + " does not call chooseProvider");
    assert(!src.includes("emptyConfig()"), f + " keeps its own one-off rule");
  }
  for (const f of ["loom/main.ts", "loom/acp/mod.ts"]) {
    const src = await Deno.readTextFile(join(repo, f));
    assert(!src.includes("missingKeyEntry"), f + " keeps its own key check");
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
