// A sub-agent may run on another provider/model, chosen ONLY at its spawn (Xiaohu, 2026-09-27):
// startWorker.agent(name, dir, task, { provider, maxContext }). Driven from a REAL repl, with two fake
// providers standing in for two models: every request is recorded against the provider that served it,
// so "which model did this agent (and its compactor) talk to" is an observation, not a reading of fields.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import { makeProvider } from "../loom/providers/factory.ts";
import type { ChatMessage, GenerateOptions, Provider } from "../loom/providers/types.ts";
import type { AttachmentLimits } from "../loom/repl/sendable.ts";
import { js, run, type Step, TEST_LIMITS } from "./rollout_fixtures.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

/** One provider = one "model". Routes by a key in the transcript (first match, in insertion order), so the
 * root, a child and a grandchild each get their own script; records which key asked and whether it was a
 * compaction. Each script is a ScriptedProvider, which answers compaction without consuming a step. */
class Fake {
  readonly calls: { key: string; compaction: boolean }[] = [];
  readonly #routes: [string, ScriptedProvider][];
  constructor(
    readonly tag: string,
    routes: Record<string, Step[]>,
    readonly attachmentLimits: AttachmentLimits = TEST_LIMITS,
  ) {
    this.#routes = Object.entries(routes).map(([k, v]) => [k, new ScriptedProvider(v as never)]);
  }
  generate(messages: ChatMessage[], tools: unknown[], opts: GenerateOptions = {}) {
    const text = JSON.stringify(messages);
    const hit = this.#routes.find(([k]) => text.includes(k));
    this.calls.push({ key: hit?.[0] ?? "", compaction: opts.purpose === "compaction" });
    if (!hit) return Promise.resolve({ text: "[no route on " + this.tag + "]", toolCalls: [] });
    if (opts.purpose === "compaction") return hit[1].generate(messages, tools, opts);
    return Fake.#sighted(hit[1], messages, tools, opts);
  }

  /**
   * A scripted `wait` is SKIPPED for a report the model already has — what a model that reads does.
   *
   * A child's report that lands while the parent is still in the turn that spawned it is drained into the
   * transcript before the parent's next request (agent.ts, the drain after a tool-call turn), so the
   * `wait` that request answers with finds an empty queue and runs to its ceiling: correct for a model
   * (the report is in the context it just read), 20-40 s of nothing for a blind script. Each child used
   * to get an extra `repl_run` step so that the parent reached its `wait` first — a race that only
   * usually went the right way (tracking:wait-after-an-early-report). Counted: each report since my last
   * turn that no `wait` result accounts for lets ONE scripted `wait` go, so a second wait for a child
   * still running is kept.
   */
  static async #sighted(
    p: ScriptedProvider,
    messages: ChatMessage[],
    tools: unknown[],
    opts: GenerateOptions,
  ) {
    let since = messages.length;
    while (since > 0 && messages[since - 1].role !== "assistant") since--;
    const tail = messages.slice(since);
    const reports =
      tail.filter((m) => m.role === "user" && JSON.stringify(m.content).includes("[loom] agent:"))
        .length;
    const woke = tail.filter((m) => m.role === "tool" && m.name === "wait").length;
    for (let unread = reports - woke;; unread--) {
      const turn = await p.generate(messages, tools, opts);
      const onlyWait = turn.toolCalls.length === 1 && turn.toolCalls[0].name === "wait";
      if (!onlyWait || unread <= 0) return turn;
    }
  }
  keys(compaction = false): string[] {
    return [...new Set(this.calls.filter((c) => c.compaction === compaction).map((c) => c.key))];
  }
}

const ROOT = "do the thing";
const ROOT_SPEC = "bedrock:root-model";
const wait = (seconds = 20): Step => ({ tool: "wait", args: { seconds } });

/** A rollout whose root runs on `root` (spec ROOT_SPEC) and whose other specs resolve through `others`;
 * anything else goes to the REAL factory, so a malformed spec gets the factory's own refusal. */
async function go(
  root: Fake,
  others: Record<string, Fake>,
  extra: {
    maxContext?: number;
    files?: Record<string, string>;
    afterStart?: (root: { adoptModelAtNextTurn(s: string, m: number): void }) => void;
  } = {},
) {
  const built: string[] = [];
  const out = await run([], {
    procBudget: 10,
    rolloutTtlSec: 60,
    files: { "sub/README": "a child's directory", ...extra.files },
    afterStart: extra.afterStart as never,
    rollout: {
      provider: root as unknown as Provider,
      providerSpec: ROOT_SPEC,
      maxContext: extra.maxContext ?? 500_000,
      providerFor: (spec) => {
        built.push(spec);
        const f = others[spec];
        return f ? Promise.resolve(f as unknown as Provider) : makeProvider(spec);
      },
    },
  });
  // deno-lint-ignore no-explicit-any
  const worker = (name: string): any => {
    const w = [...out.rollout.workers.values()].find((w) => w.name === name);
    assert(w, "no worker named " + name);
    return w;
  };
  const rootSaw = JSON.stringify(out.result.transcript);
  return { ...out, built, worker, rootSaw };
}

Deno.test("a child with NO provider option inherits its parent's — instance, spec and budget", async () => {
  const a = new Fake("A", {
    [ROOT]: [
      js("return await startWorker.agent('kid', 'sub', 'KID: answer');"),
      wait(),
      { final: "done" },
    ],
    "KID:": [{ final: "kid answer" }],
  });
  const { built, worker, rootSaw, rollout } = await go(a, {});
  assertEquals(built, [], "inheriting builds no provider");
  assertEquals(a.keys(), [ROOT, "KID:"], "the kid's request went to the root's provider");
  assertEquals(worker("kid").providerSpec, ROOT_SPEC);
  assertEquals(worker("kid").maxContext, 500_000);
  assertStringIncludes(
    rootSaw,
    "runs on " + ROOT_SPEC +
      " (inherited from you), context budget 500000 tokens (inherited from you)",
  );
  const kidTrace = rollout.agentTraces().find((t) => t.name === "kid");
  assertEquals([kidTrace?.provider, kidTrace?.maxContext], [ROOT_SPEC, 500_000]);
});

/**
 * A child that would compact at a 50k budget: 14 small turns (past MIN_GROWTH), then one reporting 48k of
 * context — over the HARD mark of 50k, far under the SOFT mark of the parent's 500k — while it keeps
 * working. Every step names `key`, so the route survives the swap, which replaces the head holding the task.
 */
function heavy(key: string): Step[] {
  const small = { input: 10, output: 1 };
  const out: Step[] = [];
  for (let i = 0; i < 14; i++) {
    out.push({ ...js("return '" + key + " step " + i + " ' + 'x'.repeat(2000)"), usage: small });
  }
  out.push({ ...js("return '" + key + " big'"), usage: { input: 48_000, output: 1 } });
  out.push(js("await new Promise((r) => setTimeout(r, 800)); return '" + key + " settled'"));
  out.push({ final: "answer", usage: small });
  return out;
}

Deno.test("an explicit provider serves the child's requests AND its compactor; maxContext sets its threshold", async () => {
  // Two children on B running the SAME 48k-context script: kid with maxContext 50000, kid2 with none, so
  // kid2 inherits the root's 500000. Only kid compacts — the threshold is its OWN budget.
  const a = new Fake("A", {
    [ROOT]: [
      js(
        "const r = await startWorker.agent('kid', 'sub', 'KID: work', { provider: 'bedrock:B', maxContext: 50000 });" +
          " await startWorker.agent('kid2', 'sub', 'KID2: work', { provider: 'bedrock:B' }); return r;",
      ),
      wait(40),
      wait(40),
      { final: "done" },
    ],
  });
  const b = new Fake("B", { "KID:": heavy("KID:"), "KID2:": heavy("KID2:") });
  const { built, worker, rootSaw } = await go(a, { "bedrock:B": b });
  assertEquals(built, ["bedrock:B"], "ONE provider per distinct spec, shared by both children");
  assertEquals(a.keys(), [ROOT], "nothing but the root reached the root's provider");
  assertEquals(a.keys(true), [], "and no compaction did");
  assertEquals(b.keys(), ["KID:", "KID2:"]);
  assertEquals(
    b.keys(true),
    ["KID:"],
    "the kid's COMPACTOR ran on the kid's provider — and kid2, at the inherited 500k, did not compact",
  );
  assertEquals(worker("kid").maxContext, 50_000, "the maxContext override is honoured");
  assertEquals(worker("kid2").maxContext, 500_000, "omitted, it is the parent's");
  assertStringIncludes(
    rootSaw,
    "runs on bedrock:B (as asked), context budget 50000 tokens (as asked)",
  );
  const log = await Deno.readTextFile(join(worker("kid").logDir, "log", "handoff.log"));
  assertStringIncludes(log, "tokens (cache read 0, write 0, uncached 10; out 1) on bedrock:B");
});

Deno.test("a GRANDCHILD inherits its PARENT's provider, not the root's", async () => {
  const a = new Fake("A", {
    [ROOT]: [
      js(
        "return await startWorker.agent('kid', 'sub', 'KID: delegate', { provider: 'bedrock:B', procBudget: 4, maxContext: 60000 });",
      ),
      wait(40),
      { final: "done" },
    ],
  });
  const b = new Fake("B", {
    "KID:": [
      js("return await startWorker.agent('gkid', '.', 'GRAND: answer');"),
      wait(30),
      { final: "kid done" },
    ],
    "GRAND:": [{ final: "gkid answer" }],
  });
  const { built, worker } = await go(a, { "bedrock:B": b });
  assertEquals(built, ["bedrock:B"]);
  assertEquals(a.keys(), [ROOT]);
  assertEquals(
    b.keys(),
    ["KID:", "GRAND:"],
    "the grandchild's request went to its parent's provider",
  );
  assertEquals(worker("gkid").providerSpec, "bedrock:B");
  assertEquals(worker("gkid").maxContext, 60_000, "and its parent's maxContext, not the root's");
  const kidSaw = JSON.stringify(worker("kid").transcript);
  assertStringIncludes(kidSaw, "runs on bedrock:B (inherited from you)");
});

Deno.test("a child's ATTACHMENT limits are its own provider's, not the root's", async () => {
  // B takes documents of at most 10 bytes; the root's (Bedrock's, 4.5 MB) would take this one.
  //
  // **THE PROBE IS A PDF AND A .txt, and the pair is the point** (restated 2026-10-18, when the type
  // question moved into `classify`). `pastLimits` asks `classify` what the file IS: the .pdf is a
  // document, so TightB's 10-byte limit refuses it and the child never gets it; the .txt DECODES, so it
  // comes back as LINES and no block is ever built from it — nothing the provider said can bound it, so
  // the child reads all 200 bytes without complaint. A size check that still fired on the .txt would be
  // answering the size question with a rule from the type question, which is the shape `classify`
  // exists to remove. Both halves are asserted below.
  const tight: AttachmentLimits = {
    ...TEST_LIMITS,
    provider: "TightB",
    document: { bytes: 10, perRequest: 5 },
  };
  // Two files, and the PAIR is the point: one is a block and one is not.
  const probe = [
    "const out = [];",
    "try { out.push('TXT ' + (await read('note.txt', { numbers: false })).length); } catch (e) { out.push('TXT ' + e.message); }",
    "try { await read('note.pdf'); out.push('PDF ATTACHED'); } catch (e) { out.push('PDF ' + e.message); }",
    "return out.join(' | ');",
  ].join("\n");
  // The root writes into sub/, the kid reads where it stands — the same two files either way.
  const at = (p: string) => probe.split("note.").join(p + "note.");
  const a = new Fake("A", {
    [ROOT]: [
      js(at("sub/")),
      js("return await startWorker.agent('kid', 'sub', 'KID: attach', { provider: 'bedrock:B' });"),
      wait(),
      { final: "done" },
    ],
  });
  const b = new Fake("B", { "KID:": [js(probe), { final: "kid done" }] }, tight);
  const { worker, rootSaw } = await go(a, { "bedrock:B": b }, {
    files: { "sub/note.txt": "x".repeat(200), "sub/note.pdf": "%PDF-1.4\n" + "x".repeat(200) },
  });
  // Matched on the RESULT's shape, not a word: the echoed probe code contains both words too.
  assertStringIncludes(
    rootSaw,
    '"text":"TXT 200 | PDF ATTACHED',
    "the root, on Bedrock's limits, gets both",
  );
  const kidSaw = JSON.stringify(worker("kid").transcript);
  assertStringIncludes(
    kidSaw,
    "TXT 200",
    "the kid reads the .txt whole: text is not bounded by a document limit",
  );
  assertStringIncludes(
    kidSaw,
    "per document",
    "and the .pdf IS bounded — by its OWN provider's limit, not the root's",
  );
  // Nothing here asserts on the WORDS of the probe: the transcript echoes it, so its own "PDF ATTACHED"
  // is in there whatever happened. The refusal above is the evidence, and `rootSaw` is the control.
  assertStringIncludes(kidSaw, "TightB takes at most");
});

Deno.test("a MALFORMED spec is refused at the spawn with the factory's message, and nothing starts", async () => {
  const a = new Fake("A", {
    [ROOT]: [
      js(
        "try { await startWorker.agent('kid', 'sub', 'KID: x', { provider: 'openai:qwen' }); return 'SPAWNED'; } catch (e) { return 'REFUSED ' + e.message; }",
      ),
      { final: "done" },
    ],
  });
  const { rollout, rootSaw } = await go(a, {});
  assertStringIncludes(rootSaw, "REFUSED");
  assertStringIncludes(rootSaw, "bad provider: openai:qwen — no endpoint");
  assert(![...rollout.workers.values()].some((w) => w.name === "kid"), "no worker was created");
});

Deno.test("an invalid maxContext is refused at the spawn, and nothing starts", async () => {
  const bad = ["0", "-5", "1.5", "'100000'", "null"];
  const a = new Fake("A", {
    [ROOT]: [
      js(
        "const out = []; for (const m of [" + bad.join(", ") + "]) { try {" +
          " await startWorker.agent('kid', 'sub', 'KID: x', { maxContext: m }); out.push('SPAWNED'); }" +
          " catch (e) { out.push(e.message.includes('maxContext must be a positive integer') ? 'NO' : e.message); } }" +
          " return 'RESULT ' + out.join(',');",
      ),
      { final: "done" },
    ],
  });
  const { rollout, rootSaw } = await go(a, {});
  assertStringIncludes(rootSaw, "RESULT NO,NO,NO,NO,NO");
  assert(![...rollout.workers.values()].some((w) => w.name === "kid"), "no worker was created");
});

/**
 * A MODEL HANDED TO A WORKER IS ADOPTED AT ITS OWN TURN BOUNDARY, AND NOT BEFORE.
 *
 * Xiaohu, 2026-10-11: a worker in flight waits for its own boundary and is never interrupted. The rule is
 * not a busy check that could race - `#adoptPending` runs as the FIRST statement of a turn, which is the one
 * place in the loop where no provider call is open. So this asserts the other half of it: a worker that is
 * not running keeps the model it was built with, and its window does not move either, because they are one
 * decision and not two.
 *
 * WHAT THIS DOES NOT YET PIN: that the NEXT turn really adopts it. That needs a turn after the handover, and
 * one `rollout.run()` is exactly one turn - the seam it needs is a start-then-run gap in the rollout fixture.
 * Until that exists, the adoption itself is verified by hand and by the loombot-level check on card a844.
 */
Deno.test("a handover waits for the worker own turn: a parked worker keeps its model and its window", async () => {
  const a = new Fake("A", { [ROOT]: [js("return 'one'")] });
  const { worker } = await go(a, {}, {});
  const root = worker("root");
  assertEquals(root.providerSpec, ROOT_SPEC, "built with the root spec");
  assertEquals(root.maxContext, 500_000, "and the window that came with it");
  root.adoptModelAtNextTurn("openai:new-model", 1_000_000);
  assertEquals(
    root.providerSpec,
    ROOT_SPEC,
    "nothing is adopted off-turn: it waits for its own boundary",
  );
  assertEquals(root.maxContext, 500_000, "and the window moves WITH the model, not ahead of it");
});

/**
 * THE OTHER HALF: the handover is TAKEN at the next turn, and everything downstream of that decision moves
 * with it. OBSERVED THROUGH A CHILD, because that is the one thing in the same run that reads the root
 * fields AFTER the adoption: `#childModel` takes the parent providerSpec and maxContext as they stand, so a
 * child spawned inside the adopting turn proves the model really moved - and it inherits it by itself.
 *
 * MUTANT (must be run by hand before believing this): delete the `await this.#adoptPending();` from the top
 * of the turn loop. Then the root still answers on ROOT_SPEC, the child inherits THAT, and lines 2 and 4
 * below fail while every other test in this file still passes.
 */
Deno.test("the next turn runs on the model it was handed, and a child spawned in that turn inherits it", async () => {
  const old = new Fake("A", { [ROOT]: [{ final: "the old model was asked" }] });
  const fresh = new Fake("N", {
    [ROOT]: [
      js("return await startWorker.agent('kid', 'sub', 'KID: answer');"),
      wait(),
      { final: "done" },
    ],
    "KID:": [{ final: "kid answer" }],
  });
  const { worker, built } = await go(old, { "openai:new-model": fresh }, {
    afterStart: (root) => root.adoptModelAtNextTurn("openai:new-model", 1_000_000),
  });
  assertEquals(
    worker("root").providerSpec,
    "openai:new-model",
    "the turn runs on the model it was handed",
  );
  assertEquals(worker("root").maxContext, 1_000_000, "with the window that came with it");
  assertEquals(
    worker("kid").providerSpec,
    "openai:new-model",
    "a child spawned inside that turn inherits it",
  );
  assertEquals(
    worker("kid").maxContext,
    1_000_000,
    "with the same window, because it is one decision",
  );
  assertEquals(
    built.includes("openai:new-model"),
    true,
    "built through the rollout one-per-spec builder",
  );
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
