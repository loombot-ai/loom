// The one line that turns a submitted body into something runnable — and the ONE place a payload could
// be spliced into the source, which is why it is a module of its own with a test that pins the opposite.
//
// `literal` arrives as a TOOL ARGUMENT, so it reaches the repl as a JSON string VALUE and is handed to
// the compiled body as a formal PARAMETER. That is the whole feature: **the payload is never interpolated
// into source**. A body that needs a payload reads `literal`; text that must survive as bytes never
// travels through a JavaScript string literal, which is where every measured payload failure happened
// (`loom/library/writing-payloads-in-repl-code`).
//
// THE TRAP THAT COMES WITH THE NAME, and it is documented rather than papered over: a body that DECLARES
// `literal` itself is now a parse error — `const literal = ...` cannot redeclare a parameter — reported
// by `syntaxReport` in the same failed call, before anything runs. Renaming the parameter on collision
// would make the collision silent, and the name is the model's to write, so the failure is the feature:
// it costs one call and teaches itself.
//
// A MODULE, not a line in `js_repl.ts`, for the reason `syntax.ts` is one: that file is a PROGRAM —
// importing it installs the repl's globals, and under `import.meta.main` it runs the request loop — so a
// test that has to assert on WHAT WAS COMPILED cannot reach it from there.

/** The constructor, as a value: `new AsyncFunction(param, body)` returns the function. */
type Constructor = (params: string, body: string) => (literal?: string) => Promise<unknown>;

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as Constructor;

/** The formal parameter the payload is bound to — one name, in the tool schema and in the body. */
export const LITERAL_PARAM = "literal";

export interface Compiled {
  /** The body as a function of the payload; an async function, so `await` works inside it. */
  run: (literal?: string) => Promise<unknown>;
  /** THE INVARIANT, made observable: the exact text handed to the constructor. */
  source: string;
  /** The formal parameters, in order. */
  params: string[];
}

/**
 * Compile one exec's body.
 *
 * `make` is the constructor and is a parameter for ONE test: `tests/repl_literal_test.ts` passes a spy to
 * read back the string this function compiles, and asserts it is `code` **verbatim** and that the payload
 * appears nowhere in it. A refactor that "helpfully" splices the payload in — as a `const literal = "..."`
 * line, say — goes red there and in the run, and that is the point: the splice works right up to the first
 * payload that closes the quote it is written in.
 */
export function compileBody(code: string, make: Constructor = AsyncFunction): Compiled {
  const params = [LITERAL_PARAM];
  // NOTHING IS ADDED TO `code` — not a prologue, not a line per parameter. `source` is what was compiled,
  // and it is the parameter itself (`compile.ts`'s own test) rather than a copy kept in step by hand.
  const source = code;
  return { run: make(params.join(", "), source), source, params };
}
