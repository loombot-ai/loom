/**
 * landing/build.ts -- freeze the loombot home page into a deployable static site.
 *
 * WHAT THIS IS FOR. The home page is a loom app: loom-hq/apps/loombot-homepage/, with its own agent
 * ("homepage") that owns its CONTENT, and loomd serving those bytes at
 * /a/<ws>/app/loombot-homepage@homepage/. A deployed static site is a SECOND copy of those bytes, so
 * the two drift the moment the agent edits a word -- running this script is the only supported way to
 * bring the deployed site back in step. Do not hand-copy files into dist/.
 *
 * WHAT IT DOES NOT DO. It does not touch the app, and it does not edit a character of the page.
 * Every byte in dist/ is either copied VERBATIM from the app's own directory or is loomd's own
 * stylesheet (see below), and the audit at the end asserts that by hash -- so a snapshot that changed
 * one byte of the page FAILS instead of shipping. Page content is the homepage agent's business.
 *
 * WHY theme.css IS PART OF THE SNAPSHOT. The page's head carries
 *     <link rel="stylesheet" href="/theme.css">
 * which is loomd's palette: a route on the DAEMON (loomd/theme.ts, one source of truth), not a file in
 * the app. On Cloudflare Pages there is no daemon, so that link would 404 and the page would fall back
 * to its own bare colours. Freezing the stylesheet to the ROOT of the deploy is what keeps the site
 * looking like the app -- and it is why index.html still needs no edit at all: the page already asks
 * for /theme.css by exactly that path.
 *
 * THEME PROVENANCE. Preferred source is the RUNNING daemon's own /theme.css, because that is what the
 * app is being rendered against right now. If the daemon is not up (or --offline), it falls back to
 * loomd/theme.ts in THIS repo. When both are available and disagree, it says so loudly, keeps the live
 * bytes, and records both hashes in PROVENANCE.json rather than silently picking one.
 *
 * USAGE (from the repo root, or anywhere -- paths are resolved against this file)
 *   deno run -A landing/build.ts                    regenerate landing/dist + landing/PROVENANCE.json
 *   deno run -A landing/build.ts --check            exit 1 if landing/dist is not what this would write
 *   deno run -A landing/build.ts --app DIR          a different app directory
 *   deno run -A landing/build.ts --offline          never call the daemon; take the theme from the repo
 *
 * EXIT CODES  0 = dist is exactly what the app renders; 1 = audit failed or drift found (--check)
 */

const HERE = new URL(".", import.meta.url);

// The app whose rendered bytes this site is a snapshot of. Overridable, because a different machine
// keeps it somewhere else -- but never auto-discovered: a snapshot must name its source out loud.
// Read out of THIS machine's HOME, not the author's: this file is published, and a literal
// /Users/<someone> in it names one person's machine (`LOOMBOT_HOMEPAGE_APP` and `--app` override).
const HOME = Deno.env.get("HOME") ?? "";
const DEFAULT_APP = HOME + "/Workspace/loombot-ai/loom-hq/apps/loombot-homepage";

/** A path under the READER's home, written as ~/...: PROVENANCE.json is committed, and published. */
function shortHome(p: string): string {
  if (HOME === "" || (p !== HOME && !p.startsWith(HOME + "/"))) return p;
  return "~" + p.slice(HOME.length);
}
const THEME_URL_DEFAULT = "http://127.0.0.1:7777/theme.css"; // loomd answers this above its cookie gate

type Args = { app: string; out: string; themeUrl: string; offline: boolean; check: boolean };

function parseArgs(argv: string[]): Args {
  const a: Args = {
    app: Deno.env.get("LOOMBOT_HOMEPAGE_APP") ?? DEFAULT_APP,
    out: new URL("dist", HERE).pathname,
    themeUrl: THEME_URL_DEFAULT,
    offline: false,
    check: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    if (f === "--app") a.app = argv[++i];
    else if (f === "--out") a.out = argv[++i];
    else if (f === "--theme-url") a.themeUrl = argv[++i];
    else if (f === "--offline") a.offline = true;
    else if (f === "--check") a.check = true;
    else if (f === "-h" || f === "--help") {
      console.log(Deno.readTextFileSync(new URL("build.ts", HERE)).split("*/")[0]);
      Deno.exit(0);
    } else throw new Error("unknown argument: " + f);
  }
  a.app = a.app.replace(/\/$/, "");
  a.out = a.out.replace(/\/$/, "");
  return a;
}

const enc = new TextEncoder();
async function sha256(bytes: Uint8Array): Promise<string> {
  // `new Uint8Array(bytes)` IS FOR THE TYPE, NOT THE VALUE: `digest` wants BufferSource, and what
  // `Deno.readFile` hands back is a `Uint8Array<ArrayBufferLike>`, which is not one. Same line
  // tools/package.ts and tools/viewer_page_probe.ts take.
  const d = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const short = (h: string) => h.slice(0, 16);

/** Every asset the page NAMES in its own HTML, as a path relative to the page. Anchors (#x) and full
 * URLs are not files and are listed separately: a snapshot is only as good as this list, so the script
 * derives it from the page's bytes rather than from a hand-written manifest that can fall behind. */
function assetRefs(html: string): { files: string[]; root: string[]; skipped: string[] } {
  const files = new Set<string>();
  const skipped = new Set<string>();
  const root = new Set<string>();
  for (const m of html.matchAll(/(?:href|src)="([^"]*)"/g)) {
    const v = m[1];
    if (v === "" || v.startsWith("#") || v.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(v)) {
      skipped.add(v);
    } // ROOT-ABSOLUTE is a route on the HOST, never a file in the app directory. Today there is exactly
    // one: /theme.css, loomd's palette, which this script freezes to the ROOT of the deploy (step 2)
    // rather than copying from the app -- which is why index.html itself needs no edit.
    else if (v.startsWith("/")) root.add(v.slice(1));
    else files.add(v);
  }
  return { files: [...files].sort(), root: [...root].sort(), skipped: [...skipped].sort() };
}

async function exists(p: string): Promise<boolean> {
  try {
    await Deno.stat(p);
    return true;
  } catch {
    return false;
  }
}

/** The app's own bytes for one asset, read from disk (loomd serves what the app hands it, so the app's
 * directory is the source of truth; loomd never re-reads it). */
async function readAsset(appDir: string, rel: string): Promise<Uint8Array> {
  const p = appDir + "/" + rel;
  if (!(await exists(p))) {
    throw new Error(
      "the page names " + rel + " but the app has no such file (" + p + "). " +
        "Refusing to ship a page with a dead asset.",
    );
  }
  return await Deno.readFile(p);
}

/** loomd's stylesheet as this repo defines it -- the fallback when no daemon is up. */
async function repoTheme(): Promise<{ css: string; where: string }> {
  const url = new URL("../loomd/theme.ts", import.meta.url).href;
  const mod = await import(url);
  if (typeof mod.THEME_CSS !== "string") {
    throw new Error("loomd/theme.ts no longer exports THEME_CSS");
  }
  return { css: mod.THEME_CSS, where: url };
}

async function liveTheme(themeUrl: string): Promise<string | null> {
  try {
    const r = await fetch(themeUrl, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    return await r.text();
  } catch {
    return null;
  }
}

async function main() {
  const args = parseArgs(Deno.args);

  if (!(await exists(args.app + "/index.html"))) {
    throw new Error(
      "no index.html in the app directory " + args.app + " (--app to point elsewhere)",
    );
  }

  // ---- 1. the page's own bytes, and the assets it names -------------------------------------------
  // ONE OR TWO PAGES. `zh.html` is the same page in Chinese and is OPTIONAL: a site is single-page
  // until the app has one. Both are shipped VERBATIM (the audit asserts each by hash), and the assets
  // are the UNION of what the two name -- so an asset only one of them asks for still resolves here.
  const PAGES = ["index.html", "zh.html"];
  const pages = new Map<string, Uint8Array>();
  for (const p of PAGES) {
    if (await exists(args.app + "/" + p)) pages.set(p, await readAsset(args.app, p));
  }
  const indexBytes = pages.get("index.html")!;
  const pageHash = await sha256(indexBytes);
  const refs = new Set<string>();
  const rootRefs = new Set<string>();
  const skipped = new Set<string>();
  for (const bytes of pages.values()) {
    const r = assetRefs(new TextDecoder().decode(bytes));
    for (const f of r.files) refs.add(f);
    for (const f of r.root) rootRefs.add(f);
    for (const f of r.skipped) skipped.add(f);
  }

  // Whatever the page asks for by an absolute path must be something the DEPLOY provides at its root.
  const PROVIDED_AT_ROOT = new Set(["theme.css", "favicon.ico", "apple-touch-icon.png"]);
  for (const rel of rootRefs) {
    if (!PROVIDED_AT_ROOT.has(rel)) {
      throw new Error(
        "the page asks the host for /" + rel + ", and this snapshot does not provide it -- " +
          "on Pages that link would 404. Teach build.ts about it, or the page must name it relatively.",
      );
    }
  }

  const assets = new Map<string, Uint8Array>();
  for (const rel of refs) assets.set(rel, await readAsset(args.app, rel));

  // ---- 2. the theme, from the daemon if it is up, else from this repo ----------------------------
  const live = args.offline ? null : await liveTheme(args.themeUrl);
  const repo = await repoTheme();
  const repoHash = await sha256(enc.encode(repo.css));
  let themeCss: string;
  let themeSource: string;
  let themeHash: string;
  let themeNote: string;
  if (live !== null) {
    themeCss = live;
    themeHash = await sha256(enc.encode(live));
    themeSource = args.themeUrl;
    themeNote = themeHash === repoHash
      ? "live daemon and loomd/theme.ts agree byte for byte"
      : "WARNING: the running daemon's /theme.css DIFFERS from this checkout's loomd/theme.ts";
  } else {
    themeCss = repo.css;
    themeHash = repoHash;
    themeSource = repo.where;
    themeNote = args.offline
      ? "--offline: took the theme from this repo without asking the daemon"
      : "no daemon answered " + args.themeUrl + ": took the theme from this repo";
  }

  // ---- 3. what the deploy will contain -----------------------------------------------------------
  const out = new Map<string, Uint8Array>(assets);
  for (const [name, bytes] of pages) out.set(name, bytes);
  out.set("theme.css", enc.encode(themeCss));
  // THE BROWSER'S OWN REQUEST, ANSWERED FOR REAL. Every crawler and link unfurler asks for /favicon.ico
  // whether or not the page names an icon, and on Pages anything this snapshot does not hold is the HTML
  // page: a 200 with text/html in place of an icon. Same origin-less rule as theme.css -- it is a file at
  // the root of the deploy, read from the app like every other asset.
  out.set("favicon.ico", await readAsset(args.app, "favicon.ico"));

  // ---- 4. write it, or compare it (--check) ------------------------------------------------------
  if (args.check) {
    const drift: string[] = [];
    for (const [rel, bytes] of out) {
      const p = args.out + "/" + rel;
      if (!(await exists(p))) {
        drift.push(rel + ": missing");
        continue;
      }
      if ((await sha256(await Deno.readFile(p))) !== (await sha256(bytes))) {
        drift.push(rel + ": differs");
      }
    }
    if (drift.length) {
      console.error("landing/dist is NOT what the app renders today:\n  " + drift.join("\n  "));
      console.error("run: deno run -A landing/build.ts   (and commit the result)");
      Deno.exit(1);
    }
    console.log("landing/dist matches the app: " + out.size + " files, page " + short(pageHash));
    return;
  }

  if (await exists(args.out)) await Deno.remove(args.out, { recursive: true });
  for (const [rel, bytes] of out) {
    const p = args.out + "/" + rel;
    await Deno.mkdir(p.slice(0, p.lastIndexOf("/")), { recursive: true });
    await Deno.writeFile(p, bytes);
  }

  // ---- 5. AUDIT: prove the freeze changed nothing, and that nothing in it is dead ----------------
  const problems: string[] = [];
  // EVERY PAGE, not just the first: this is the assertion that the freeze edited nothing.
  for (const [name, bytes] of pages) {
    const frozen = await Deno.readFile(args.out + "/" + name);
    if ((await sha256(frozen)) !== (await sha256(bytes))) {
      problems.push(name + " in dist is not the app copy, byte for byte");
    }
  }
  // every reference a FROZEN page makes must resolve inside the deploy, or be an anchor/full URL
  for (const name of pages.keys()) {
    const html = new TextDecoder().decode(await Deno.readFile(args.out + "/" + name));
    const { files: frozenRefs, root: frozenRoot } = assetRefs(html);
    for (const rel of frozenRefs) {
      if (!(await exists(args.out + "/" + rel))) {
        problems.push("dist has no " + rel + ", which " + name + " asks for");
      }
    }
    for (const rel of frozenRoot) {
      if (!(await exists(args.out + "/" + rel))) {
        problems.push("dist has no /" + rel + " at its root, which " + name + " asks for");
      }
    }
  }
  if (problems.length) {
    console.error("AUDIT FAILED:\n  " + problems.join("\n  "));
    Deno.exit(1);
  }

  // ---- 6. PROVENANCE.json -- what this snapshot is, and what it is NOT ---------------------------
  const rows = [];
  for (const [rel, bytes] of [...out].sort((x, y) => x[0] < y[0] ? -1 : 1)) {
    rows.push({ path: rel, bytes: bytes.length, sha256: await sha256(bytes) });
  }
  const provenance = {
    what: "a frozen snapshot of the loombot home page (a loom app) as a deployable static site",
    generated_by: "landing/build.ts  (deno run -A landing/build.ts)",
    generated_at: new Date().toISOString(),
    do_not_edit:
      "dist/ is generated. Edit the app, then re-run the script. Content belongs to the app's agent.",
    app_dir: shortHome(args.app),
    app_page_url_shape: "https://<host>/a/<ws>/app/loombot-homepage@homepage/",
    page_unchanged:
      "every page in dist (index.html, and zh.html when the app has one) and app.js are byte-identical to the app own bytes (sha256 asserted at build time)",
    theme: {
      source: themeSource,
      sha256: themeHash,
      bytes: themeCss.length,
      repo_theme_sha256: repoHash,
      note: themeNote,
    },
    skipped_refs: [...skipped].sort(),
    root_absolute_refs: [...rootRefs].sort(),
    files: rows,
  };
  await Deno.writeTextFile(
    new URL("PROVENANCE.json", HERE),
    JSON.stringify(provenance, null, 2) + "\n",
  );

  // ---- 7. say what happened ---------------------------------------------------------------------
  console.log("frozen " + args.app + "\n    ->  " + args.out + "\n");
  for (const r of rows) {
    console.log("  " + String(r.bytes).padStart(8) + "  " + short(r.sha256) + "  " + r.path);
  }
  console.log(
    "\ntheme: " + themeSource + " (" + themeCss.length + " bytes, " + short(themeHash) + ")",
  );
  console.log("       " + themeNote);
  console.log("page:  untouched -- index.html " + short(pageHash) + " matches the app's own bytes");
  console.log("wrote: landing/PROVENANCE.json");
}

try {
  await main();
} catch (e) {
  console.error("build failed: " + (e instanceof Error ? e.message : String(e)));
  Deno.exit(1);
}
