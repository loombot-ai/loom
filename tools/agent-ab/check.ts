// Checks on the GRADES before any trial is trusted (run after setup):
// 1. ANSWER tasks: the target's own text passes its grade (the grade asks for what the entry/code says), and
//    CLOSED BOOK — the same model, no tools, no system prompt, no library, answers each task K times; a pass
//    there means the grade is reachable from general knowledge and the task measures little.
// 2. FILE tasks: the untouched fixtures must FAIL the grade (else the task passes by doing nothing).
import { join } from "@std/path";
import { ENTRY_FILES } from "../../loom/entry_files.ts";
import { REPO, run } from "./arms.ts";
import { priceOf } from "./analyze.ts";
import { gradeAnswer, gradeFiles, writeFixtures } from "./grade.ts";
import type { Spec, TaskSpec } from "./spec.ts";
import { awsProfile, awsRegion } from "./trial.ts";

/** A code task's "entry text": its target at the pin, each line prefixed `<file>:<n>:` as an answer cites it. */
async function codeText(spec: Spec, t: TaskSpec) {
  const o = await run(["git", "-C", REPO, "show", (t.pin ?? spec.pin) + ":" + t.target]);
  const lines = o.stdout.split("\n");
  const [a, b] = t.ranges![0];
  return lines.slice(a - 1, b).map((l, i) => t.target + ":" + (a + i) + ": " + l).join("\n");
}

async function entryText(spec: Spec, out: string, t: TaskSpec) {
  const d = t.root === "system"
    ? join(out, "arms", spec.arms[0].name, "library", t.target!)
    : join(out, "snapshot", ".loom", "library", t.target!);
  let s = "";
  for (const f of ENTRY_FILES) {
    s += await Deno.readTextFile(join(d, f)).catch(() => "");
  }
  return s;
}

async function closedBook(modelId: string, task: string, tmp: string) {
  const f = join(tmp, "msg.json");
  await Deno.writeTextFile(f, JSON.stringify([{ role: "user", content: [{ text: task }] }]));
  const p = awsProfile();
  const o = await run([
    "aws",
    "bedrock-runtime",
    "converse",
    "--region",
    awsRegion(),
    ...(p ? ["--profile", p] : []),
    "--model-id",
    modelId,
    "--messages",
    "file://" + f,
    "--inference-config",
    '{"maxTokens":2048}',
    "--output",
    "json",
  ]);
  if (o.code) throw new Error("closed book: " + o.stderr.trim().slice(0, 300));
  const j = JSON.parse(o.stdout);
  return {
    text: j.output.message.content.map((c: { text?: string }) => c.text ?? "").join(""),
    usage: j.usage,
  };
}

/** A file task's fixtures, untouched, graded: they must fail. */
export async function fixturesFail(t: TaskSpec, tmp: string): Promise<boolean> {
  const d = await Deno.makeTempDir({ dir: tmp });
  await writeFixtures(t, d);
  return !(await gradeFiles(t, d)).pass;
}

export async function gradeCheck(spec: Spec, out: string, k = 2, only?: string[]) {
  const alias = spec.checkModel ?? Object.keys(spec.models)[0];
  const modelId = spec.models[alias];
  const price = priceOf(spec, modelId);
  const tmp = await Deno.makeTempDir();
  const rows = [];
  let cost = 0;
  for (const t of spec.tasks.filter((t) => !only || only.includes(t.id))) {
    if (t.kind === "file") {
      rows.push({ task: t.id, kind: "file", fixturesFail: await fixturesFail(t, tmp) });
      continue;
    }
    const grade = (s: string) => {
      const g = gradeAnswer(t, s);
      return t.kind === "code" ? [g.named!, g.content] : [g.passPre];
    };
    const entry = grade(
      t.kind === "code" ? await codeText(spec, t) : await entryText(spec, out, t),
    );
    const closed = [];
    for (let i = 0; i < k; i++) {
      const r = await closedBook(modelId, t.task, tmp);
      cost += (r.usage.inputTokens * price.input + r.usage.outputTokens * price.output) / 1e6;
      closed.push(grade(r.text));
      await Deno.mkdir(join(out, "closed-book"), { recursive: true });
      await Deno.writeTextFile(join(out, "closed-book", t.id + "-" + (i + 1) + ".txt"), r.text);
    }
    rows.push({
      task: t.id,
      kind: t.kind,
      entryPasses: entry.every(Boolean),
      entryParts: entry,
      closedBookPasses: closed.filter((c) => c.every(Boolean)).length + "/" + k,
      closedBookParts: closed,
    });
  }
  return { model: alias, rows, closedBookCostUSD: Number(cost.toFixed(4)) };
}
