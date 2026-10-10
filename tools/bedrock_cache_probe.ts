// Which Bedrock models take a Converse `cachePoint` — MEASURED, on this account, so the gate in
// `loom/providers/cache_points.ts` (`acceptsCachePoints`) is exact in both directions. Re-run it when
// Bedrock adds a model or `tests/bedrock_shape_test.ts` "cache: the gate EQUALS the probe" goes red:
//
//     deno run -A tools/bedrock_cache_probe.ts < /dev/null     writes tools/bedrock_cache_probe.json
//
//     deno run -A tools/bedrock_cache_probe.ts --only 'nova'  re-probes the matching ids, merged in
//
// For every id loom could be given — each TEXT foundation model invokable ON_DEMAND, and every inference
// profile — in us-west-2 and us-east-1, it sends one ~5.5k-token request (above every documented
// checkpoint minimum; the largest is 4,096) four times, each id with its own fresh prefix:
//
//   M1, M2   WITH a cachePoint after the system prompt: accepted? cacheWrite on M1, cacheRead on M2
//            (M2 retried up to READ_TRIES times: a cross-region profile may route it elsewhere)
//   N1, N2   WITHOUT markers, a different fresh prefix: cacheRead on N2 is IMPLICIT caching
//
// N1 failing too means the model cannot take this request at all (not text chat, no Converse, needs
// access, end of life): the id is SKIPPED with that error as its reason. Credentials come from the
// usual chain (`aws_creds.ts`) and are never printed; the lists come from the `aws` CLI because the
// control-plane SDK is not a dependency of loom.
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { awsCredentials } from "../loom/providers/aws_creds.ts";

const REGIONS = ["us-west-2", "us-east-1"];
const READ_TRIES = 4;
export const OUT = new URL("./bedrock_cache_probe.json", import.meta.url);

/** One id's measurement. `cachePoint`: "reads" (accepted, and M2 read the cache), "accepts-no-read"
 * (accepted, nothing read back), "rejected" (the request with a marker was refused). */
interface ProbeResult {
  region: string;
  id: string;
  kind: "model" | "profile";
  skipped?: string;
  cachePoint?: "reads" | "accepts-no-read" | "rejected";
  markerError?: string;
  write1?: number;
  read2?: number;
  /** How many marked requests after M1 it took to read (`READ_TRIES` at most). */
  readTries?: number;
  /** Input tokens N1 billed: the size of the prompt as this model counts it. */
  promptTokens?: number;
  implicitRead2?: number;
}

async function awsJson(args: string[]): Promise<Record<string, unknown>> {
  const out = await new Deno.Command("aws", { args: [...args, "--output", "json"], stdin: "null" })
    .output();
  if (!out.success) {
    throw new Error("aws " + args.join(" ") + ": " + new TextDecoder().decode(out.stderr));
  }
  return JSON.parse(new TextDecoder().decode(out.stdout));
}

/** The ids to probe in `region`, and the ones skipped before any request with why. */
async function candidates(region: string): Promise<ProbeResult[]> {
  const fm = await awsJson([
    "bedrock",
    "list-foundation-models",
    "--region",
    region,
    "--by-output-modality",
    "TEXT",
  ]);
  const ip = await awsJson(["bedrock", "list-inference-profiles", "--region", region]);
  const out: ProbeResult[] = [];
  // deno-lint-ignore no-explicit-any -- the CLI's JSON, read by key.
  for (const m of fm.modelSummaries as any[]) {
    const kind = "model" as const;
    if (!(m.inputModalities ?? []).includes("TEXT")) {
      out.push({ region, id: m.modelId, kind, skipped: "no TEXT input" });
    } else if (!(m.inferenceTypesSupported ?? []).includes("ON_DEMAND")) {
      const types = (m.inferenceTypesSupported ?? []).join(",");
      out.push({
        region,
        id: m.modelId,
        kind,
        skipped: "not ON_DEMAND (" + types + "): reached by profile",
      });
    } else out.push({ region, id: m.modelId, kind });
  }
  // deno-lint-ignore no-explicit-any -- as above.
  for (const p of ip.inferenceProfileSummaries as any[]) {
    out.push({ region, id: p.inferenceProfileId, kind: "profile" });
  }
  return out;
}

/** ~5.5k tokens of text nobody else has sent: `nonce` makes the prefix fresh, so M1 can only write. */
export function prompt(nonce: string): string {
  const lines = ["Reference table " + nonce + ". Answer the user in one word."];
  // The nonce leads, so the whole prefix is fresh; the rows are ~14 tokens each.
  for (let i = 0; i < 400; i++) {
    lines.push("Row " + i + ": code " + ((i * 7919) % 10007) + " maps to shelf " + (i % 97) + ".");
  }
  return lines.join("\n");
}

const brief = (e: unknown) => {
  const err = e as { name?: string; message?: string };
  return ((err.name ?? "Error") + ": " + (err.message ?? String(e))).slice(0, 200);
};

async function probeOne(client: BedrockRuntimeClient, r: ProbeResult): Promise<ProbeResult> {
  if (r.skipped) return r;
  const nonce = crypto.randomUUID();
  // deno-lint-ignore no-explicit-any -- the Converse usage record, read by key.
  const call = async (text: string, marker: boolean): Promise<any> => {
    for (let attempt = 0;; attempt++) {
      try {
        const res = await client.send(
          new ConverseCommand({
            modelId: r.id,
            system: [{ text }, ...(marker ? [{ cachePoint: { type: "default" as const } }] : [])],
            messages: [{ role: "user", content: [{ text: "Which shelf holds code 7919?" }] }],
            inferenceConfig: { maxTokens: 64 },
          }),
        );
        return res.usage ?? {};
      } catch (e) {
        const name = (e as { name?: string }).name ?? "";
        if (attempt < 4 && /Throttl|ServiceUnavailable|ModelNotReady|InternalServer/.test(name)) {
          await new Promise((ok) => setTimeout(ok, 2000 * (attempt + 1)));
          continue;
        }
        throw e;
      }
    }
  };
  try {
    const n1 = await call(prompt("n-" + nonce), false);
    const n2 = await call(prompt("n-" + nonce), false);
    r.promptTokens = (n1.inputTokens ?? 0) + (n1.cacheReadInputTokens ?? 0) +
      (n1.cacheWriteInputTokens ?? 0);
    r.implicitRead2 = n2.cacheReadInputTokens ?? 0;
  } catch (e) {
    r.skipped = "fails WITHOUT markers too: " + brief(e);
    return r;
  }
  try {
    const m1 = await call(prompt("m-" + nonce), true);
    r.write1 = m1.cacheWriteInputTokens ?? 0;
    // Up to READ_TRIES reads: a cross-region profile can route the next request to a region the write
    // did not reach (measured on Nova's `us.`/`global.` profiles: M2 read 0, the same model read in full
    // in the other region). One read that lands is what proves the marker works.
    r.read2 = 0;
    for (r.readTries = 1; r.readTries <= READ_TRIES; r.readTries++) {
      const m = await call(prompt("m-" + nonce), true);
      const read: number = m.cacheReadInputTokens ?? 0;
      r.read2 = read;
      if (read > 0) break;
    }
    r.readTries = Math.min(r.readTries, READ_TRIES);
    r.cachePoint = (r.read2 ?? 0) > 0 ? "reads" : "accepts-no-read";
  } catch (e) {
    r.cachePoint = "rejected";
    r.markerError = brief(e);
  }
  return r;
}

if (import.meta.main) {
  // `--only <regex>`: re-probe the matching ids and MERGE them into the recorded file (the rest kept).
  const at = Deno.args.indexOf("--only");
  const only = at >= 0 ? new RegExp(Deno.args[at + 1]) : undefined;
  const all: ProbeResult[] = [];
  if (only) {
    const was = JSON.parse(await Deno.readTextFile(OUT)).results as ProbeResult[];
    all.push(...was.filter((r) => !only.test(r.id)));
  }
  for (const region of REGIONS) {
    const client = new BedrockRuntimeClient({ region, credentials: awsCredentials() });
    const todo = (await candidates(region)).filter((r) => !only || only.test(r.id));
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const r = await probeOne(client, todo[next++]);
        console.error(region, r.id, r.skipped ? "skipped: " + r.skipped : r.cachePoint);
        all.push(r);
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
  }
  all.sort((a, b) => (a.region + a.id).localeCompare(b.region + b.id));
  const asOf = new Date().toISOString().slice(0, 10);
  await Deno.writeTextFile(
    OUT,
    JSON.stringify({ as_of: asOf, regions: REGIONS, results: all }, null, 2) + "\n",
  );
  console.error("wrote", OUT.pathname, all.length, "ids");
}
