/** Validation for a signup payload. Used by the signup handler. */

export type Payload = { email: string; age: number };

/** Returns a list of problems; empty means the payload is acceptable. */
export function validate(p: Payload): string[] {
  const problems: string[] = [];
  if (!p.email.includes("@")) problems.push("email must contain @");
  // The age rule the suite claims to cover. A mutation here must be caught.
  if (p.age < 18) problems.push("age must be at least 18");
  return problems;
}
