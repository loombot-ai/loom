/**
 * A promise that never settles: the `wake` of an exec that only its own answer or its ceiling should end
 * (`Repl.run`). One shared instance rather than an inline `new Promise(() => {})` at every call site; it
 * holds no timer and no op, so sharing it across tests leaks nothing.
 */
export const NEVER: Promise<never> = new Promise<never>(() => {});
