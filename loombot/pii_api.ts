// THE SENSITIVE VALUES, OVER HTTP: what this machine replaces with `[[masked <name>]]` before a transcript leaves
// it, and the two writes that change the list.
//
// WHY A MODULE OF ITS OWN. `routes.ts` is loombot's dispatch - one long chain of ifs that knows the panel, the
// sockets and the apps - while this is a surface with one invariant of its own and a test that drives it over a
// real port without a browser. It is mounted from `routes.ts` AFTER the cookie guard, like every other route that
// is about THIS MACHINE rather than about one session: a value is a credential in every way that matters, and an
// unauthenticated caller who could add one could make this machine write a literal into a file that masks OTHER
// people's text.
//
// THE TWO ROUTES, page-agnostic so the surface can move later:
//
//   GET  /apis/pii   { ok, rows: [{ name, placeholder, shapes }], said? }
//   POST /apis/pii   { what: "add", name, value }        -> { ok, rows, said? }
//                    { what: "edit", name, to, value? }  -> { ok, rows, said? }
//                    { what: "delete", name }            -> { ok, rows, said? }
//
// `edit` IS TWO WRITES ONE PERSON THINKS OF AS ONE (the owner, 2026-11-27): a rename (`to` differs from `name`),
// a replacement (`value` present), or both. AN ABSENT OR EMPTY `value` KEEPS THE VALUE THAT IS THERE - a value
// is never drawn again once saved, so the editor's box is empty and empty has to mean 'leave it'.
//
// NOTHING HERE IS A RULE. `loom/pii.ts` decides everything about what a value IS - whether it is masked at all
// (each spelling under `MIN_FORM_CHARS` dropped, and a value with no spelling left stored and NOT masked, owner 2026-12-20), the name's alphabet, the
// groups, the length table, the duplicate - and computes the shapes; `addPii` and `removePii` write the file at
// 0600. This module decides only what travels, exactly as `devices_api.ts` and `provider_api.ts` decide only
// their own fields. A second copy of those rules is the copy that would drift.
//
// **NO ANSWER HERE CAN CARRY A VALUE.** The rows are `piiRows` (`loom/pii.ts`), a type with no field a literal could
// arrive in, and a refusal is the message `addPii` wrote - which names the NAME and never the value, because that
// message lands in a transcript too. THE FILE IS `~/.loom/pii.json`.
//
// A LIST THAT CANNOT BE READ IS A SENTENCE AND NOT A CRASH: `piiRead` throws on a malformed file naming the entry,
// which is a person's fix, so the answer carries the message and no rows. `said` on a GET is that message; on a POST
// it is `addPii`'s own refusal.
import { addPii, editPii, type PiiAdd, piiRead, piiRows, removePii } from "../loom/pii.ts";
import type { PiiRow } from "../loom/pii.ts";

/** What every answer carries: the list as it is AFTER the write, so a page never guesses what is left. */
export interface PiiAnswer {
  ok: boolean;
  rows: PiiRow[];
  /** One line for the page's own line under the list: a refusal, or what the press did. */
  said?: string;
}

const NO_HOME = "There is no home on this machine, so there is nowhere to keep a value.";

/** The list as this moment has it, or the sentence that says why it cannot be read. */
function rowsNow(at: string | undefined): PiiAnswer {
  if (at === undefined) return { ok: false, rows: [], said: NO_HOME };
  try {
    return { ok: true, rows: piiRows(piiRead(at)) };
  } catch (e) {
    return { ok: false, rows: [], said: e instanceof Error ? e.message : String(e) };
  }
}

/** A write's answer: the refusal's own words when there is one, and the list either way. */
function afterWrite(at: string | undefined, got: PiiAdd): PiiAnswer {
  const now = rowsNow(at);
  return got.code === 0
    ? { ok: true, rows: now.rows, ...(now.said ? { said: now.said } : {}) }
    : { ok: false, rows: now.rows, said: got.err ?? "That did not work." };
}

/**
 * ONE ROUTE, TWO VERBS. `at` is `<home>/.loom/pii.json` resolved by the caller (`piiPath`), or `undefined` on a
 * machine with no home - the case the page states rather than pretending to write.
 */
export async function piiApi(req: Request, at: string | undefined): Promise<Response> {
  if (req.method === "GET") return Response.json(rowsNow(at));
  if (req.method !== "POST") {
    return Response.json({ ok: false, rows: [], said: "That did not work." }, { status: 405 });
  }
  let body: { what?: unknown; name?: unknown; to?: unknown; value?: unknown; agent?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, rows: [], said: "That did not work." }, { status: 400 });
  }
  const what = String(body.what ?? "");
  const name = String(body.name ?? "");
  if (at === undefined) return Response.json(rowsNow(at), { status: 200 });
  if (what === "add") {
    // `agent: true` is the page's checkbox: the person who stored the value says the agent may use it.
    return Response.json(
      afterWrite(at, addPii(name, String(body.value ?? ""), at, [], body.agent === true)),
    );
  }
  if (what === "edit") {
    // `to` absent means the name is not being changed, which is the replacement-only case.
    const to = String(body.to ?? name);
    const value = typeof body.value === "string" ? body.value : undefined;
    const agent = typeof body.agent === "boolean" ? body.agent : undefined;
    return Response.json(afterWrite(at, editPii(name, to, value, at, [], agent)));
  }
  if (what === "delete") {
    return Response.json(afterWrite(at, removePii(name, at)));
  }
  return Response.json({ ok: false, rows: [], said: "That did not work." }, { status: 400 });
}
