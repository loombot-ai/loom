/**
 * THE VOCABULARY OF AN APP: what a name may be, what a file key may be, and what a file is served as.
 *
 * **loombot does not discover apps: an app is an MCP server that REGISTERS itself** (`loombot/registered.ts`,
 * `tracking:apps-register-themselves`; Xiaohu, 2026-09-24: "delete the scan"). loombot holds the bytes it was
 * handed and the app goes when the server stops. Nothing here joins `<workspace>/.loom/apps/<name>`, lists
 * a folder for the tab strip or reads a file for an asset — an app is not a directory.
 *
 * Two answers to "what apps exist" is the defect that deletion fixes. A scanned directory outlives the
 * process behind it, so it renders a live-looking page that answers nothing — and the credential had to
 * live on disk, at 0600, because the only thing that could read it was an agent with a shell.
 *
 * **A DIRECTORY IS STILL A FINE PLACE TO KEEP AN APP'S SOURCE.** `.loom/apps/<name>/{index.html,app.js,
 * rules.ts}` is exactly what `app_mcp.ts --dir` reads at startup and hands over; the layout is "the MCP's
 * business" (Xiaohu, ruling 5) and loombot has no opinion about it. What is gone is loombot LOOKING.
 *
 * So what is left here is the three rules the registration route and the asset route share: a name is a
 * URL segment, a manifest key is a URL path, and a key's extension decides the content type. Nothing in
 * this file touches the filesystem.
 *
 * ONE USER, ONE BROWSER is still assumed (Xiaohu's call): no per-VIEWER token, no multi-tab
 * reconciliation. Every socket on an app sees every frame, which is correct for one user with two tabs
 * open and wrong only for two players sharing a URL — a case this does not claim to serve.
 */
/**
 * Refuse a name that is not safe as a path segment AND a URL segment.
 *
 * Screened HERE, and `registry.ts` no longer has a counterpart to share the rules with: a workspace id is
 * DERIVED from its path (`slug`) and one that is not in the index resolves to nothing, while an app name
 * comes from the AGENT.
 *
 * **THE URL IS THE WHOLE REASON NOW.** A name reaches no filesystem at all: it is the segment in
 * `/session/<id>/app/<name>` and the key of a registration. Every rule below is exactly right for that job, and
 * the code does not change when the reason does; a name that needs percent-encoding, or that a route would
 * refuse, must be
 * turned down where the app hands it over rather than becoming a tab that 400s when clicked.
 */
export function badAppName(name: string): string {
  if (!name.trim()) return "an app name cannot be empty";
  if (name.length > 128) return "an app name cannot exceed 128 characters";
  if (name.includes("/") || name.includes(String.fromCharCode(92))) {
    return "an app name cannot contain a path separator";
  }
  if (name === "." || name === ".." || name.startsWith(".")) {
    return "an app name cannot start with a dot";
  }
  if (name.includes(String.fromCharCode(0))) return "an app name cannot contain a null byte";
  return "";
}

/**
 * THE LONGEST TITLE a tab will show. A title is a LABEL (Xiaohu, 2026-09-25: "rename the app"), so the cap
 * is about the strip — one tab reading a paragraph pushes every other app off it — not about memory.
 */
export const MAX_APP_TITLE = 64;

/**
 * An app's optional TITLE, checked: the label the tab shows instead of the name. The NAME stays the id and
 * the URL; this is display only, rendered with textContent and never as markup.
 *
 * Absent, null or blank means NO title (the tab falls back to the name). Whitespace runs collapse to one
 * space and the ends are trimmed, so a title cannot smuggle a line break into a one-line strip. Anything
 * that is not a string, or is longer than MAX_APP_TITLE after that, is REFUSED rather than cut: a register
 * call that fails says why, and a silently truncated label would look like a bug in the strip.
 */
export function checkTitle(name: string, title: unknown): string | undefined {
  if (title === undefined || title === null) return undefined;
  if (typeof title !== "string") {
    throw new Error(
      'cannot register app "' + name + '": title must be a string, got ' + typeof title,
    );
  }
  const t = title.replace(/\s+/g, " ").trim();
  if (t.length > MAX_APP_TITLE) {
    throw new Error(
      'cannot register app "' + name + '": title is ' + t.length + " characters; the limit is " +
        MAX_APP_TITLE + ". It is a tab label -- say it shorter.",
    );
  }
  return t || undefined;
}

/** A file inside an app. Checked separately from the app name: same dangers, different message.
 * Exported since 2026-09-24: a REGISTERED app's manifest keys are screened by the same rule, so a file
 * that could never be fetched is refused where it is handed over rather than 400ing on a click. */
export function badFileName(file: string): string {
  if (!file) return "a file name cannot be empty";
  if (file.includes("..")) return "a file name cannot contain ..";
  if (file.startsWith("/") || file.includes(String.fromCharCode(92))) {
    return "a file name cannot be an absolute or windows path";
  }
  // **NO DOTFILES, and the reason is the URL rather than a secret.** loombot reads no directory at all — the
  // player token is minted in memory (`registered.ts`) — so a dotted key cannot be a credential one GET
  // reaches. What stands is that a key is a URL PATH: `.git`-shaped and `.env`-shaped keys are never part of
  // a page, and
  // refusing them keeps the route's answers boring — an app that hands one over is told so at registration
  // instead of finding out on a click. Checked per SEGMENT so `sub/.hidden` is refused too, and stated as
  // its own rule rather than folded into the `..` one above: they are different mistakes and the message
  // should say which.
  if (file.split("/").some((seg) => seg.startsWith("."))) {
    return "a file name cannot start with a dot";
  }
  // **`__event` IS THE APP'S OWN DATA PATH AND NEVER A FILE** (card t20261024-022904-fb60): loombot serves an
  // app's events at `/session/<id>/app/<name>/__event` (`routes.ts`), so an app that shipped a file of that name
  // would have it shadowed by its own channel - the page would fetch its data and get a stylesheet. Refused
  // where the file is handed over, like every other name a URL could never reach.
  if (file === "__event") {
    return "__event is the app's own data path (loombot serves its events there), so it cannot be a file";
  }
  return "";
}

const TYPES = new Map<string, string>([
  ["html", "text/html; charset=utf-8"],
  ["js", "text/javascript; charset=utf-8"],
  ["mjs", "text/javascript; charset=utf-8"],
  ["css", "text/css; charset=utf-8"],
  ["json", "application/json; charset=utf-8"],
  // A source map is JSON, and devtools fetches it by the name the `sourceMappingURL` comment gives.
  ["map", "application/json; charset=utf-8"],
  ["webmanifest", "application/manifest+json"],
  ["txt", "text/plain; charset=utf-8"],
  ["md", "text/markdown; charset=utf-8"],
  ["csv", "text/csv; charset=utf-8"],
  ["xml", "application/xml"],
  ["wasm", "application/wasm"],
  ["svg", "image/svg+xml"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["avif", "image/avif"],
  ["ico", "image/x-icon"],
  ["woff", "font/woff"],
  ["woff2", "font/woff2"],
  ["ttf", "font/ttf"],
  ["otf", "font/otf"],
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["ogg", "audio/ogg"],
  ["m4a", "audio/mp4"],
  ["mp4", "video/mp4"],
  ["webm", "video/webm"],
  // A REGISTERED app may hand over any bytes it likes, and the first one that did was a PDF — the file
  // viewer (`loom/library/file-viewer`). Without this line the route answered `application/octet-stream`
  // and Chrome DOWNLOADED the file instead of rendering it, so the app re-stated the type it already knew
  // and handed its <embed> a `blob:` URL. One line here deleted that workaround.
  ["pdf", "application/pdf"],
]);

/**
 * The type an asset is served with, from its extension. OCTET-STREAM IS THE FALLBACK, and it is not a
 * neutral one: Chrome downloads what it cannot name, so a type missing here is a page that saves a file
 * instead of playing a sound. The spelling-bee port (5 pages, 14 modules, 107 JSON files, audio next) is
 * what grew this list past the seven one app needed.
 *
 * CASE-INSENSITIVE, because `LOGO.PNG` is the same image on every file system a person copies from. A
 * name with NO dot has no extension — a file called `json` is not JSON (the old `split(".").pop()`
 * said it was). A dotted directory cannot lend its suffix to a file without one: the tail after the last
 * dot then contains a `/` and matches nothing. A `Map` rather than an object literal: `x.constructor`
 * must be octet-stream, not `Object.prototype.constructor` stringified into a header.
 */
export function contentType(file: string): string {
  const dot = file.lastIndexOf(".");
  if (dot < 0) return "application/octet-stream";
  return TYPES.get(file.slice(dot + 1).toLowerCase()) ?? "application/octet-stream";
}

/**
 * Whether an `If-None-Match` header names `etag`, so the answer is a 304 (RFC 9110 13.1.2).
 *
 * The header is a COMMA LIST, or `*` for any current representation. The comparison is the WEAK one the
 * RFC prescribes for If-None-Match: a `W/` prefix on either side is ignored, so a proxy that weakened our
 * tag still gets its 304. Our tags are strong SHA-256 hex and hold no comma, so a split on commas is exact.
 */
export function noneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  const bare = (t: string) => t.trim().replace(/^W\//, "");
  const want = bare(etag);
  return header.split(",").some((t) => t.trim() === "*" || bare(t) === want);
}
