// ONE RESOLVER AND ONE KEY CHECK FOR EVERY FRONT END - the CLI (at a terminal: `atTerminal`), `loom acp` and
// loombot - measured through each door rather than on the shared functions, because the copies this replaced
// each agreed with the shared function and disagreed with each other about WHEN.
//
//   - THE ONE-OFF RULE (`providers/config.ts` `chooseProvider`): a `PROTOCOL:MODEL` flag reads no config file,
//     so a broken `~/.loom/config.json` cannot stop a `scripted:` run on any door.
//   - THE KEY (`providers/config.ts` `resolveKey`, `factory.ts` `explainAuth`): NOTHING is refused locally. What
//     resolved is sent - a named key, else the protocol's default, else none - and an endpoint that rejects it
//     (401/403) is said back on every door as what loom sent (the key's NAME, or "no key") and the fix.
//
// Children get their HOME as an argument (`spawned.ts` `childEnv`); nothing here sets this process's HOME.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { dirname, fromFileUrl, join } from "@std/path";
import { childEnv } from "./spawned.ts";
import { until } from "./poll.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { atTerminal, ptySupport } from "./fixtures/tui_pty.ts";
import { addPii, piiPath } from "../loom/pii.ts";
import { clearProviderRegistry, configPath, missingKeyEntry } from "../loom/providers/config.ts";
import { Registry } from "../loombot/registry.ts";
import { parseLoombotArgv, sessionOptionsFor } from "../loombot/serve.ts";

const repo = fromFileUrl(import.meta.resolve("../"));
const KEY = "LOOM_TEST_FRONT_END_NOKEY";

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

/** The pty the CLI door needs, or why there is none: its tests are skipped, said out loud, without one. */
const noPty = await ptySupport();
if (noPty) console.log("front-end CLI pty tests SKIPPED: " + noPty);
const cliTest = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, ignore: noPty !== null, sanitizeResources: false, fn });

/**
 * `loom <args>` at a terminal, its first message "go". `converse`: what to wait for on screen before Ctrl-D (an
 * answer, or the provider error the conversation shows and stays open on); absent, loom exits before any UI.
 * `said` is the screen and stderr together. Wide, so a one-line notice is one row.
 */
async function loom(args: string[], home: string, converse?: string) {
  const r = await atTerminal(
    await scratchDir("front-end-wd-"),
    [Deno.execPath(), "run", "-A", join(repo, "loom/main.ts"), ...args],
    { env: { HOME: home }, converse, cols: 400 },
  );
  return { code: r.code, said: r.screen.join("\n") + "\n" + r.err };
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

cliTest(
  "one-off rule, CLI: a broken config file does not stop `--provider scripted:`",
  async () => {
    const home = await brokenHome();
    const s = await scriptFile([{ final: "ONE-OFF-OK" }]);
    const r = await loom(["go", "--provider", "scripted:" + s], home, "ONE-OFF-OK");
    assertEquals(r.code, 0, r.said);
    assert(!r.said.includes("not json"), "the config file was never read: " + r.said);
  },
);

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
// THE KEY: what resolved is SENT - nothing is refused locally - and an auth rejection says what loom sent
// ---------------------------------------------------------------------------------------------------

/** What an openai client sends with no key (`openai.ts` NO_KEY): the SDK refuses an empty one. */
const NO_KEY_HEADER = "Bearer no-key-configured";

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

cliTest("key: an entry's named keyEntry is sent", async () => {
  const llm = stub();
  try {
    await loom(
      ["go"],
      await entryHome({ baseUrl: llm.url, keyEntry: KEY }, { [KEY]: "sk-named-0123456789" }),
      "provider error",
    );
    assertEquals(llm.auth[0], "Bearer sk-named-0123456789");
  } finally {
    await llm.close();
  }
});

cliTest("key: --provider-key NAME picks a one-off's key", async () => {
  const llm = stub();
  try {
    const home = await entryHome({ baseUrl: llm.url }, {
      MY_KEY: "sk-flag-0123456789",
      OPENAI_API_KEY: "sk-default-x",
    });
    await loom(
      ["go", "--provider", `openai:m@${llm.url}`, "--provider-key", "MY_KEY"],
      home,
      "provider error",
    );
    assertEquals(llm.auth[0], "Bearer sk-flag-0123456789", "the named key, not the default");
  } finally {
    await llm.close();
  }
});

cliTest("key: no keyEntry, the protocol's default name in pii: that key is sent", async () => {
  const llm = stub();
  try {
    await loom(
      ["go"],
      await entryHome({ baseUrl: llm.url }, { OPENAI_API_KEY: "sk-default-0123456789" }),
      "provider error",
    );
    assertEquals(llm.auth[0], "Bearer sk-default-0123456789");
  } finally {
    await llm.close();
  }
});

cliTest(
  "key: no key anywhere is SENT with no key — and so is a named keyEntry with no value; nothing is refused",
  async () => {
    for (const entry of [{}, { keyEntry: KEY }]) {
      const llm = stub();
      try {
        const r = await loom(
          ["go"],
          await entryHome({ baseUrl: llm.url, ...entry }),
          "provider error",
        );
        assertEquals(llm.requests.length > 0, true, "the request was sent: " + r.said);
        assertEquals(llm.auth[0], NO_KEY_HEADER, "with no key");
      } finally {
        await llm.close();
      }
    }
  },
);

/** The actionable sentence for entry `e` at `url`, rejected with 401. */
const rejected = (url: string, tail: string) =>
  `${url} rejected the request (401): loom sent ${tail}`;

cliTest(
  "auth rejection, CLI: what loom sent, and the fix — entry, named-but-empty entry, and one-off",
  async () => {
    const llm = stub(401);
    try {
      const plain = await loom(
        ["go"],
        await entryHome({ baseUrl: llm.url }),
        "rejected the request",
      );
      assertStringIncludes(
        plain.said,
        rejected(
          llm.url,
          "no key. Set keyEntry on provider entry e, or put OPENAI_API_KEY in pii.",
        ),
      );
      const named = await loom(
        ["go"],
        await entryHome({ baseUrl: llm.url, keyEntry: KEY }),
        "rejected the request",
      );
      assertStringIncludes(
        named.said,
        rejected(llm.url, `no key — keyEntry ${KEY} has no value in pii. Put ${KEY} in pii.`),
        "a named key never falls back to the default, so the default is not offered",
      );
      const keyed = await loom(
        ["go"],
        await entryHome({ baseUrl: llm.url, keyEntry: KEY }, { [KEY]: "sk-wrong-0123456789" }),
        "rejected the request",
      );
      assertStringIncludes(
        keyed.said,
        rejected(
          llm.url,
          `the key ${KEY}. ${KEY} was refused: replace its value in pii, or set keyEntry on provider entry e to another key.`,
        ),
        "the NAME of what was sent, and that its value is what to change",
      );
      assert(!keyed.said.includes("sk-wrong-0123456789"), "never its value");
      const oneOff = await loom(
        ["go", "--provider", `openai:m@${llm.url}`],
        await scratchDir("front-end-home-"),
        "rejected the request",
      );
      assertStringIncludes(
        oneOff.said,
        rejected(llm.url, "no key. Pass --provider-key NAME, or put OPENAI_API_KEY in pii."),
      );
    } finally {
      await llm.close();
    }
  },
);

Deno.test("auth rejection, loom acp: the first prompt answers what loom sent and the fix", async () => {
  const llm = stub(401);
  const home = await entryHome({ baseUrl: llm.url });
  const s = await scriptFile([{ final: "never" }]);
  const c = await acp(home, { LOOM_ACP_PROVIDER: "scripted:" + s });
  try {
    await c.call("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const sess = await c.call("session/new", { cwd: c.ws, mcpServers: [] });
    const sessionId = sess.result?.sessionId;
    const set = await c.call("session/set_config_option", {
      sessionId,
      configId: "model",
      value: "e",
    });
    assertEquals(set.error, undefined, JSON.stringify(set));
    const done = await c.call("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "go" }],
    });
    assertEquals(done.error?.code, -32001, JSON.stringify(done));
    assertStringIncludes(
      String(done.error?.message),
      rejected(llm.url, "no key. Set keyEntry on provider entry e"),
    );
  } finally {
    await c.close();
    await llm.close();
  }
});

Deno.test("auth rejection, loombot: the first message shows what loom sent and the fix", async () => {
  const llm = stub(401);
  const home = await entryHome({ baseUrl: llm.url });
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
      "the rejection on the page",
      () => JSON.stringify(reg.items(made.sess.id)).includes("rejected the request (401)"),
      () => JSON.stringify(reg.items(made.sess.id)),
    );
    assertStringIncludes(
      JSON.stringify(reg.items(made.sess.id)),
      rejected(llm.url, "no key. Set keyEntry on provider entry e"),
    );
  } finally {
    await reg.closeAll();
    clearProviderRegistry();
    await llm.close();
  }
});

cliTest(
  "key: --provider-key with a config ENTRY is a usage error (the entry names its own key)",
  async () => {
    const llm = stub();
    try {
      const r = await loom(
        ["go", "--provider", "e", "--provider-key", "MY_KEY"],
        await entryHome({ baseUrl: llm.url }),
      );
      assertEquals(r.code, 2, r.said);
      assertStringIncludes(
        r.said,
        "--provider-key is for a one-off --provider spec; 'e' is a config entry",
      );
      assertEquals(llm.requests, [], "nothing sent");
    } finally {
      await llm.close();
    }
  },
);

/** `loom --doctor` with NO terminal: on one it would ask whether to kill what it found. */
async function doctor(home: string) {
  const out = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", join(repo, "loom/main.ts"), "--doctor"],
    cwd: await scratchDir("front-end-wd-"),
    env: childEnv({ HOME: home }),
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const dec = new TextDecoder();
  return { code: out.code, said: dec.decode(out.stdout) + dec.decode(out.stderr) };
}

// THE WARNINGS ARE INFORMATIONAL and list only a NAMED key with no value (`missingKeyEntry`).
Deno.test("warnings: the doctor lists a named key with no value, and nothing for an entry that names none", async () => {
  assertEquals(missingKeyEntry({ keyEntry: KEY }), KEY);
  assertEquals(missingKeyEntry({}), undefined);
  const llm = stub();
  try {
    const none = await doctor(await entryHome({ baseUrl: llm.url }));
    assert(!none.said.includes("needs the pii entry"), none.said);
    const named = await doctor(await entryHome({ baseUrl: llm.url, keyEntry: KEY }));
    assertStringIncludes(named.said, "needs the pii entry " + KEY);
  } finally {
    await llm.close();
  }
});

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
