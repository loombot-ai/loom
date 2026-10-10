// The other participant. It speaks, waits to be answered, and speaks again — the shape a single-agent
// benchmark never produces.
//
// It writes /app/partner.log so the verifier can see WHEN each answer arrived relative to each prompt.
//
// /app, NOT /logs: Harbor collects the agent container's /app but not its /logs, so a log written there is
// silently dropped and the verifier gets nothing. Measured on a four-trial run where every partner.log was
// missing from the collected artifacts.
const nums = [7, 13, 29];
const log = (s: string) => {
  try {
    Deno.writeTextFileSync("/app/partner.log", `${Date.now()} ${s}\n`, { append: true });
  } catch { /* unwritable outside the harness; the run still works */ }
};

const dec = new TextDecoderStream();
const lines = Deno.stdin.readable.pipeThrough(dec);
let buffer = "";
let i = 0;

const ask = () => {
  // A few seconds before the FIRST number too, so an agent that polls has something to poll through.
  console.log(JSON.stringify({ event: "number", value: nums[i] }));
  log(`ASK ${nums[i]}`);
};

setTimeout(ask, 3000);

for await (const chunk of lines) {
  buffer += chunk;
  let nl: number;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let got: number | undefined;
    try {
      got = Number(JSON.parse(line).value);
    } catch {
      log(`BAD ${line.slice(0, 40)}`);
      continue;
    }
    log(`ANSWER ${got} for ${nums[i]}`);
    if (got !== nums[i] * 2) {
      console.log(JSON.stringify({ event: "wrong", expected: nums[i] * 2 }));
      continue;
    }
    i++;
    if (i >= nums.length) {
      console.log("DONE");
      log("DONE");
      Deno.exit(0);
    }
    setTimeout(ask, 3000);
  }
}