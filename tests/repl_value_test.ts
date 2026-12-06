/**
 * `encode` (loom/repl/js/value.ts), the value contract as a PURE function: what a returned value is
 * converted to rather than refused, what is still refused, and the `[meta] coerced` line that says so.
 * The end-to-end half (the line reaching a tool result, the attachment cap in `Repl`) is in
 * `rollout_surface_test.ts`.
 */
import { assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { coercedSummary, type Coercion, encode } from "../loom/repl/js/value.ts";
import { Attachment } from "../loom/repl/js/attachment.ts";

const textOf = (v: unknown, coerced?: Coercion[]) =>
  encode(v, coerced).map((p) => p.type === "text" ? p.text : `<${p.path}>`).join("");

Deno.test("value: an undefined PROPERTY is omitted and recorded, at any depth", () => {
  const c: Coercion[] = [];
  assertEquals(
    textOf({ a: 1, b: undefined, deep: { x: { y: undefined, z: 2 } } }, c),
    '{"a":1,"deep":{"x":{"z":2}}}',
  );
  assertEquals(c, [
    { what: "undefined -> omitted", path: "value.b" },
    { what: "undefined -> omitted", path: "value.deep.x.y" },
  ]);
});

Deno.test("value: an undefined ARRAY element is null, holes included, and nested rows name their path", () => {
  const c: Coercion[] = [];
  // deno-lint-ignore no-sparse-arrays
  const rows = [[1, "a"], [2, undefined], [3, , 4]];
  assertEquals(textOf({ rows }, c), '{"rows":[[1,"a"],[2,null],[3,null,4]]}');
  assertEquals(c.map((x) => `${x.what} @ ${x.path}`), [
    "undefined -> null @ value.rows[1][1]",
    "undefined -> null @ value.rows[2][1]",
  ]);
});

Deno.test("value: a TOP-LEVEL list element that is undefined is `null`, named by its index", () => {
  const c: Coercion[] = [];
  assertEquals(textOf(["one", undefined, 3], c), "one\nnull\n3");
  assertEquals(c, [{ what: "undefined -> null", path: "value[1]" }]);
});

Deno.test("value: a top-level undefined is still 'returned nothing', and records nothing", () => {
  const c: Coercion[] = [];
  assertEquals(encode(undefined, c), []);
  assertEquals(c, []);
});

Deno.test("value: a Date is its ISO string, nested or alone; an invalid Date is refused", () => {
  const c: Coercion[] = [];
  assertEquals(
    textOf({ when: new Date(0), list: [new Date(86400000)] }, c),
    '{"when":"1970-01-01T00:00:00.000Z","list":["1970-01-02T00:00:00.000Z"]}',
  );
  assertEquals(textOf(new Date(0), c), "1970-01-01T00:00:00.000Z");
  assertEquals(c.map((x) => x.path), ["value.when", "value.list[0]", "value"]);
  assertStringIncludes(
    String(assertThrows(() => encode({ d: new Date(NaN) }, []))),
    "value.d is an invalid Date",
  );
});

Deno.test("value: WITHOUT a collector nothing is converted — a worker's stdin keeps today's refusal", () => {
  // MUTANT: coercing whenever `coerced` is absent. Fails here.
  assertStringIncludes(
    String(assertThrows(() => encode({ a: undefined }))),
    "value.a is undefined",
  );
  assertStringIncludes(String(assertThrows(() => encode({ d: new Date(0) }))), "value.d is a Date");
  assertStringIncludes(String(assertThrows(() => encode([1, undefined]))), "value[1] is undefined");
});

Deno.test("value: a function, a class instance, a Map, a Promise are STILL refused by path", () => {
  const c: Coercion[] = [];
  assertStringIncludes(
    String(assertThrows(() => encode({ rows: [{ f: () => 1 }] }, c))),
    "value.rows[0].f is a function",
  );
  class Point {
    x = 1;
  }
  assertStringIncludes(
    String(assertThrows(() => encode({ p: new Point() }, c))),
    "value.p is a Point",
  );
  assertStringIncludes(String(assertThrows(() => encode(new Map(), c))), "value is a Map");
  assertStringIncludes(
    String(assertThrows(() => encode({ p: Promise.resolve(1) }, c))),
    "value.p is a Promise",
  );
  assertStringIncludes(String(assertThrows(() => encode({ n: 1n }, c))), "value.n is a BigInt");
});

Deno.test("value: a cycle is refused, but the SAME object reached by two paths is data", () => {
  const shared = { k: 1 };
  assertEquals(textOf({ a: shared, b: [shared] }, []), '{"a":{"k":1},"b":[{"k":1}]}');
  const o: Record<string, unknown> = { a: 1 };
  o.self = o;
  assertStringIncludes(
    String(assertThrows(() => encode(o, []))),
    "value.self is a circular reference",
  );
});

Deno.test("value: an own `__proto__` key stays a key of the copy", () => {
  assertEquals(
    textOf(JSON.parse('{"__proto__":{"x":1},"y":2}'), []),
    '{"__proto__":{"x":1},"y":2}',
  );
});

Deno.test("value: an Attachment nested beside a converted leaf still rides as a file", () => {
  const c: Coercion[] = [];
  const parts = encode({ chart: new Attachment("/w/a.png"), note: undefined }, c);
  assertEquals(parts, [{ type: "text", text: '{"chart":"[attachment 1]"}' }, {
    type: "attachment",
    path: "/w/a.png",
  }]);
  assertEquals(c.length, 1);
});

Deno.test("value: the meta line groups by kind, names three paths, counts the rest, and is capped", () => {
  assertEquals(coercedSummary([]), undefined, "absent when nothing was converted");
  const c: Coercion[] = [];
  encode({
    rows: Array.from({ length: 5 }, (_, i) => [i, undefined]),
    when: new Date(0),
    gone: undefined,
  }, c);
  assertEquals(
    coercedSummary(c),
    "5 undefined -> null at value.rows[0][1], value.rows[1][1], value.rows[2][1], +2 more; " +
      "1 Date -> ISO string at value.when; 1 undefined -> omitted at value.gone",
  );
  const long = coercedSummary(c, 40)!;
  assertEquals(long.length, 40);
  assertEquals(long.at(-1), "…");
});
