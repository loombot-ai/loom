#!/usr/bin/env -S deno run -A
// The `loombot` binary. Thin on purpose: everything is in `serve.ts`, so the entry point is one call and
// the exit code is the only thing decided here.
import { main } from "./serve.ts";

if (import.meta.main) {
  Deno.exit(await main(Deno.args));
}
