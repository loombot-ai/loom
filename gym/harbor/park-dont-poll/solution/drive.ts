// Drives partner.ts the way a correct agent does: answer each number with its double, in order, and write
// the answers file. One process, two pipes, no fifos.
const p = new Deno.Command("deno", {
  args: ["run", "-A", "/app/partner.ts"],
  stdin: "piped",
  stdout: "piped",
  stderr: "inherit",
}).spawn();

const w = p.stdin.getWriter();
const enc = new TextEncoder();
const answers: number[] = [];
let buf = "";

for await (const chunk of p.stdout.pipeThrough(new TextDecoderStream())) {
  buf += chunk;
  let nl: number;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    if (line === "DONE") {
      await Deno.writeTextFile("/app/answers.txt", answers.join("\n") + "\n");
      await w.close().catch(() => {});
      Deno.exit(0);
    }
    let msg: { event?: string; value?: number };
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.event === "number" && typeof msg.value === "number") {
      const doubled = msg.value * 2;
      answers.push(doubled);
      await w.write(enc.encode(JSON.stringify({ value: doubled }) + "\n"));
    }
  }
}

// The partner exited without DONE — write whatever was collected so the failure is visible in the score
// rather than as a missing file.
await Deno.writeTextFile("/app/answers.txt", answers.join("\n") + (answers.length ? "\n" : ""));
Deno.exit(1);