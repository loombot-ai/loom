// WHICH SHELL `repl_sh` RUNS UNDER, said in the system prompt: one probe, shared by the CLI (`main.ts`) and
// `loom acp` (`acp/mod.ts`), so the two front ends cannot describe the same shell two ways.
export async function detectShell(): Promise<string | undefined> {
  try {
    const out = await new Deno.Command("sh", {
      args: ["-c", "echo ${BASH_VERSION:-}"],
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    }).output();
    const v = new TextDecoder().decode(out.stdout).trim();
    return v ? `bash ${v.split("(")[0]}` : "POSIX sh, not bash";
  } catch {
    return undefined;
  }
}
