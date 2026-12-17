#!/usr/bin/env -S deno run -A
/**
 * ENTRY RANKING ON TASK TEXT — how often `search(words)` ranks the entry a task needs FIRST, when the query is
 * the task's whole text (a first user message). The offline measurement behind `LONG_QUERY` in loom/search.ts.
 *
 *   deno run -A tools/entry_rank_eval.ts --lib <library dir> --tasks <tasks.json> --own <group=entry,...>
 *       [--impl <path to a search.ts>]   # default: this checkout's; point it at another checkout for "before"
 *
 * tasks.json: an array of { bench, msg } — `bench` a group name, `msg` the task text. `--own` names, per group,
 * the entry that group's tasks should rank first. Prints top-1 / top-3 per group, and the most common top-1 when
 * it is not the own entry. Uses the real verb (`makeSearch`), array query, `files: "**\/README.md"`.
 */
import { resolve, toFileUrl } from "@std/path";

const a: Record<string, string | undefined> = {};
for (let i = 0; i < Deno.args.length; i += 2) a[Deno.args[i].replace(/^--/, "")] = Deno.args[i + 1];
if (!a.lib || !a.tasks || !a.own) {
  console.error(
    "usage: entry_rank_eval.ts --lib DIR --tasks tasks.json --own group=entry,... [--impl search.ts]",
  );
  Deno.exit(2);
}
const impl = a.impl
  ? toFileUrl(resolve(a.impl)).href
  : new URL("../loom/search.ts", import.meta.url).href;
const { makeSearch } = await import(impl);
const search = makeSearch();
const lib = await Deno.realPath(a.lib);
const own = Object.fromEntries(a.own.split(",").map((kv) => kv.split("=")));
const tasks: { bench: string; msg: string }[] = JSON.parse(await Deno.readTextFile(a.tasks));

const rows: string[] = [
  "| group | n | top-1 | top-3 | most common top-1 |",
  "|---|---|---|---|---|",
];
for (const g of Object.keys(own)) {
  const ts = tasks.filter((t) => t.bench === g);
  let t1 = 0, t3 = 0;
  const firsts: Record<string, number> = {};
  for (const t of ts) {
    const r = await search(t.msg.split(/\s+/).filter(Boolean), {
      in: lib,
      files: "**/README.md",
      limit: 10,
    });
    const names: string[] = r.files
      .filter((f: { lib: unknown; score?: number; path: string }) =>
        f.lib && f.score !== undefined && f.path !== `${lib}/README.md`
      )
      .map((f: { lib: { name: string } }) => f.lib.name);
    const rank = names.indexOf(own[g]) + 1;
    if (rank === 1) t1++;
    if (rank >= 1 && rank <= 3) t3++;
    firsts[names[0] ?? "-"] = (firsts[names[0] ?? "-"] ?? 0) + 1;
  }
  const top = Object.entries(firsts).sort((x, y) => y[1] - x[1])[0];
  rows.push(`| ${g} | ${ts.length} | ${t1} | ${t3} | ${top[0]} (${top[1]}) |`);
}
console.log(rows.join("\n"));
