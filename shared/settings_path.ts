/**
 * **THE SETTINGS ADDRESS, SPELLED ONCE** (2026-12-07, card t20261207-152717-c152).
 *
 * `/settings`, `/settings/models` and `/settings/devices` all answer the daemon's ONE document, and NO edge
 * answers any of them: the relay's branch went that day, because the drawer's door carries `#settings` and a
 * press never leaves the page - so the only reader of the real address was a page whose script never runs, and
 * this product does not design for one.
 *
 * THAT LEFT THE STRING WITH ONE RUNTIME, and `loom/relay/seam.ts`'s own test refuses a string only one runtime
 * reads, so it left the seam table. It lives HERE rather than in `settings_view.ts` because the panel reads it
 * too, and that file is the settings PAGE's markup, which the browser bundle refuses to carry.
 */
export const SETTINGS_PATH = "/settings";
