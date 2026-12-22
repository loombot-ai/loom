// WHICH SHELL `repl_sh` RUNS UNDER, said in the system prompt. ONE probe per PROCESS, asked by the shared core
// (`Session.open`) for every session that may run commands and was given no shell — so the CLI, `loom acp` and
// loombot cannot describe the same shell two ways, and a loombot opening many sessions runs `sh` once.
let probe: Promise<string | undefined> | undefined;

export function detectShell(): Promise<string | undefined> {
  return probe ??= (async () => {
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
  })();
}
