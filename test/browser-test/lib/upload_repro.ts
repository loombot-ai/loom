/**
 * WHAT A PASTED IMAGE DOES ACROSS A REFRESH OF THE RELAY CLIENT (card t20261022-030939-c6a3).
 *
 * The report was one console line on a phone:
 *
 *     GET /server/<id>/session/20261002T033536/upload/8e4ab7a9-…-…-….png → 404
 *
 * and a 404 cannot say WHICH of two very different things happened, so this records the readings that
 * separate them, in the order a person produced them: paste, look, REFRESH, look again.
 *
 *   1. WHERE THE CHIP'S PICTURE COMES FROM. `client/conversation.js` `drawChips` asks
 *      `platform.assetUrl(uploadUrl(id))`, and `client/platform.relay.js` `assetUrl` FETCHES the machine's own
 *      path down the tunnel and hands the <img> a `blob:` URL of the bytes. When that fetch fails it FALLS
 *      BACK TO THE PATH IT WAS GIVEN - which on this page is `/server/<id>/session/<id>/upload/<id>`, an address the relay
 *      edge does not have. So the element's own `src` says which happened: `blob:` = the bytes came down the
 *      tunnel, `/session/…/upload/…` = they did not and the edge is being asked for a path it cannot serve.
 *   2. WHAT THE MACHINE WOULD SAY. The same path, asked of the rig's own loombot with its own cookie, is the
 *      one-difference control for the tunnel: 200 there and a failed fetch on the page means the bytes are
 *      there and something about the request is not; 404 there means the id names nothing the session can
 *      reach any more.
 *   3. WHERE THE BYTES ARE, at each moment: before the refresh, right after it, and a minute later. An
 *      upload is STAGED under `<run>/uploads/` (`loombot/uploads.ts`), so a file that vanishes names a swept
 *      directory and a file that stays names the request.
 *
 * It drives the page the way a person does (a synthesised paste - the composer takes no file input - and a
 * real reload) and changes nothing except what it records.
 */
import { type Chrome, evaluate, navigate, screenshot, until } from "./cdp.ts";

/** The page's own answer about its chips, its credential and every request that named `/upload/`. */
interface Reading {
  readonly href: string;
  readonly lease: string;
  readonly chips: Array<{
    readonly cls: string;
    readonly title: string;
    readonly name: string;
    readonly src: string;
    readonly natural: string;
  }>;
  /** The drafts the page keeps in `localStorage` under `loom.chips.<HERE>` - the ids, without the bytes. */
  readonly stored: string;
  readonly uploads: Array<
    { readonly url: string; readonly status: number | null; readonly kind: string }
  >;
}

export interface ReproDeps {
  readonly chrome: Chrome;
  readonly sessionId: string;
  readonly port: number;
  readonly loombotCookie: string;
  readonly evidence: string;
  /** The rig's own directories, where the session's run dirs (and their `uploads/`) are. */
  readonly rig: string;
}

export interface ReproResult {
  readonly ok: boolean;
  readonly evidence: string[];
  readonly readings: Record<string, unknown>;
}

/**
 * A REAL PNG, PASTED. The composer has no file input (`inp.onpaste` is the only way in), and a
 * `ClipboardEvent`'s `clipboardData` has to be DEFINED on the event rather than passed to its constructor.
 */
const PASTE = `(() => {
  const c = document.createElement("canvas"); c.width = 400; c.height = 300;
  const g = c.getContext("2d");
  g.fillStyle = "#2f6f4f"; g.fillRect(0, 0, 400, 300);
  g.fillStyle = "#fff"; g.font = "40px sans-serif"; g.fillText("rig", 24, 90);
  const url = c.toDataURL("image/png");
  const bin = atob(url.slice(url.indexOf(",") + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const f = new File([bytes], "rig-refresh.png", { type: "image/png" });
  const dt = new DataTransfer(); dt.items.add(f);
  const ev = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(ev, "clipboardData", { value: dt });
  const inp = document.getElementById("in");
  if (!inp) return "no #in on this page";
  inp.dispatchEvent(ev);
  return "pasted";
})()`;

/**
 * THE PAGE'S OWN READING, in one expression. `responseStatus` is the browser's reading of the edge's answer
 * for a resource the page asked for; a request that rode the tunnel's socket never appears here at all, which
 * is itself the distinction being measured.
 */
const READ = `(() => {
  const el = document.getElementById("chips");
  if (!el) return null;
  const chips = [...el.children].map((c) => {
    const img = c.querySelector("img");
    const nm = c.querySelector(".chipname");
    return {
      cls: c.className,
      title: c.title || "",
      name: nm ? nm.textContent : "",
      src: img ? img.src : "(no img)",
      natural: img ? img.naturalWidth + "x" + img.naturalHeight : "-",
    };
  });
  const keys = Object.keys(localStorage).filter((k) => k.indexOf("loom.chips.") === 0);
  const uploads = performance.getEntriesByType("resource")
    .filter((e) => e.name.indexOf("/upload/") >= 0)
    .map((e) => ({ url: e.name, status: e.responseStatus === undefined ? null : e.responseStatus, kind: e.initiatorType }));
  return {
    href: location.pathname,
    lease: (sessionStorage.getItem("loom.client.lease") || "") === "" ? "absent" : "present",
    chips: chips,
    stored: keys.map((k) => localStorage.getItem(k)).join("|"),
    uploads: uploads,
  };
})()`;

/** A chip exists and its <img> has been given SOME src (a `blob:` or the path it fell back to). */
const READY = `(() => {
  const el = document.getElementById("chips");
  if (!el || el.children.length === 0) return null;
  const img = el.querySelector("img");
  if (!img || !img.src) return null;
  return ${READ};
})()`;

/**
 * THE SAME QUESTION ASKED AGAIN ON THE SAME PAGE: is the picture's failure a matter of WHEN, or of what the page
 * is allowed to do?
 *
 * This is the one-difference comparison the card asks for, and it is why it exists. A second paste makes
 * `drawChips` draw EVERY chip again (`conversation.js`), so the FIRST chip - the one whose picture failed -
 * asks `assetUrl` for ITS OWN id once more. Nothing differs between the two attempts except the state of the
 * page's link: the first was made during the load, this one on a page that has been up for seconds. A `blob:`
 * here and a path there means the request was refused for WHEN it was made; a path here too means it is refused
 * for what it is, and time is not the answer.
 */
const PASTE_SECOND = `(() => {
  const c = document.createElement("canvas"); c.width = 200; c.height = 150;
  const g = c.getContext("2d");
  g.fillStyle = "#7a3050"; g.fillRect(0, 0, 200, 150);
  const url = c.toDataURL("image/png");
  const bin = atob(url.slice(url.indexOf(",") + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const f = new File([bytes], "rig-second.png", { type: "image/png" });
  const dt = new DataTransfer(); dt.items.add(f);
  const ev = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(ev, "clipboardData", { value: dt });
  const inp = document.getElementById("in");
  if (!inp) return "no #in on this page";
  inp.dispatchEvent(ev);
  return "pasted";
})()`;

/** Two chips, and the FIRST one has been given a src: `drawChips` has finished its second round. */
const FIRST_REDRAWN = `(() => {
  const el = document.getElementById("chips");
  if (!el || el.children.length < 2) return null;
  const img = el.querySelector("img");
  if (!img || !img.src) return null;
  return ${READ};
})()`;

/** `blob:` and a `/session/…/upload/…` path mean two different things; this names which one an `src` is. */
function srcKind(src: string): string {
  if (src.startsWith("blob:")) return "blob (the bytes came down the tunnel)";
  if (src.indexOf("/upload/") >= 0) return "the machine's PATH (assetUrl fell back to it)";
  if (src === "(no img)" || src === "") return "none";
  return src.slice(0, 40);
}

/** The ids the page is holding, from the drafts it keeps and nothing else. */
function storedIds(stored: string): string[] {
  const out: string[] = [];
  for (const part of stored.split("|")) {
    try {
      const list = JSON.parse(part) as Array<{ id?: string }>;
      for (const c of list) if (c && typeof c.id === "string") out.push(c.id);
    } catch { /* an empty or unreadable draft holds no id */ }
  }
  return out;
}

/** Every file under `root` with this name, to a bounded depth. The run dir's name is not predictable. */
async function filesNamed(
  root: string,
  name: string,
  // SEVEN levels: <rig>/work/.loom/sessions/<session>/run-<ts>/uploads/<id>. A shallower walk reported "the
  // file is GONE" about a file that was on disk the whole time, which is the reading this card is made of.
  depth = 8,
): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string, left: number): Promise<void> => {
    let entries: Deno.DirEntry[];
    try {
      entries = [];
      for await (const e of Deno.readDir(dir)) entries.push(e);
    } catch {
      return;
    }
    for (const e of entries) {
      const p = dir + "/" + e.name;
      if (e.isFile && e.name === name) found.push(p);
      else if (e.isDirectory && left > 0) await walk(p, left - 1);
    }
  };
  await walk(root, depth);
  return found;
}

export async function uploadAcrossRefresh(d: ReproDeps): Promise<ReproResult> {
  const lines: string[] = [];
  const readings: Record<string, unknown> = {};
  const here = await evaluate<string>(d.chrome, "location.href");

  // ── 1. THE PASTE, and what the chip holds while nobody has reloaded anything.
  const pasted = await evaluate<string>(d.chrome, PASTE);
  if (pasted !== "pasted") throw new Error("the paste never reached the composer: " + pasted);
  let before: Reading | null = null;
  try {
    before = await until<Reading>(d.chrome, READY, {
      what: "a chip whose picture has been given a src",
      timeoutMs: 30_000,
    });
  } catch (e) {
    // A thumbnail whose fetch never answers is a finding, not a crash: record it and read the page as it is.
    lines.push("the chip never got a src at all before the refresh: " + (e as Error).message);
  }
  const shown = before ?? await evaluate<Reading>(d.chrome, READ);
  const ids = storedIds(shown.stored);
  readings.before = shown;
  readings.ids = ids;
  await screenshot(d.chrome, d.evidence + "/upload-before.png").catch(() => 0);
  lines.push(
    `before the refresh: chip "${shown.chips[0]?.name ?? "(none)"}", class "${
      shown.chips[0]?.cls ?? "-"
    }", ` +
      `picture = ${srcKind(shown.chips[0]?.src ?? "")}, drawn ${shown.chips[0]?.natural ?? "-"}`,
  );
  lines.push(
    `the page holds a lease: ${shown.lease}; the draft keeps ${ids.length} id(s): ${
      ids.join(", ") || "(none)"
    }`,
  );

  // ── 2. THE BYTES, at the first moment, and what the MACHINE says when asked directly.
  const atFirst = ids.length === 0
    ? []
    : (await Promise.all(ids.map((id) => filesNamed(d.rig, id)))).flat();
  readings.fileBefore = atFirst;
  const machine: Array<{ id: string; status: number; said: string }> = [];
  for (const id of ids) {
    const url = `http://127.0.0.1:${d.port}/session/${
      encodeURIComponent(d.sessionId)
    }/upload/${id}`;
    try {
      const r = await fetch(url, { headers: { cookie: d.loombotCookie } });
      const bytes = new Uint8Array(await r.arrayBuffer());
      const sniff = new TextDecoder("latin1").decode(bytes.slice(0, 24));
      machine.push({
        id,
        status: r.status,
        said: r.ok ? `PNG ${bytes.length} bytes` : sniff.slice(0, 80),
      });
    } catch (e) {
      machine.push({
        id,
        status: 0,
        said: "the machine could not be reached: " + (e as Error).message,
      });
    }
  }
  readings.machine = machine;
  lines.push(
    "the machine asked directly, with its own cookie: " +
      (machine.map((m) => `${m.id} → ${m.status} (${m.said})`).join("; ") ||
        "(no id to ask about)"),
  );
  lines.push(
    "on disk before the refresh: " +
      (atFirst.join(", ") || "(no file under the rig's directories)"),
  );

  // ── 3. THE REFRESH. A real navigation, the same URL - the one difference the report named.
  const nav = await navigate(d.chrome, here, { timeoutMs: 60_000 });
  let after: Reading | null = null;
  try {
    after = await until<Reading>(d.chrome, READY, {
      what: "the restored chip's picture after the refresh",
      timeoutMs: 30_000,
    });
  } catch { /* recorded below as what the page actually holds */ }
  // AND A MOMENT LATER, so a fetch still in flight when the first reading was taken cannot pass for a failure.
  await new Promise((r) => setTimeout(r, 3000));
  const later = await evaluate<Reading>(d.chrome, READ);
  readings.after = after ?? later;
  readings.afterSettled = later;
  await screenshot(d.chrome, d.evidence + "/upload-after.png").catch(() => 0);
  const a = after ?? later;
  lines.push(
    `after the refresh (load event ${nav.loaded ? "fired" : "NEVER FIRED"}): chip ` +
      `"${a.chips[0]?.name ?? "(none)"}", class "${a.chips[0]?.cls ?? "-"}", ` +
      `picture = ${srcKind(a.chips[0]?.src ?? "")}, drawn ${a.chips[0]?.natural ?? "-"}`,
  );
  lines.push(
    "requests that named /upload/ after the refresh: " +
      (a.uploads.map((u) => `${u.url} → ${u.status ?? "no status"}`).join("; ") ||
        "(none - nothing asked the edge for that path)"),
  );
  lines.push(`the page holds a lease after the refresh: ${a.lease}`);

  // AND THE SAME ID, ASKED AGAIN ON THIS SAME PAGE now that the link is up (`PASTE_SECOND` says why this is
  // the measurement that matters): `drawChips` draws EVERY chip again, so the first one's picture is asked for
  // by its own id a second time - one difference from the first attempt, the state of the page's link.
  const phaseBefore = await evaluate<string>(d.chrome, `(globalThis.__peer || {}).phase || "none"`);
  const pasted2 = await evaluate<string>(d.chrome, PASTE_SECOND);
  let again: Reading | null = null;
  if (pasted2 === "pasted") {
    try {
      again = await until<Reading>(d.chrome, FIRST_REDRAWN, {
        what: "the first chip drawn again after a second paste",
        timeoutMs: 30_000,
      });
    } catch { /* recorded as what the page holds */ }
  }
  const redrawn = again ?? await evaluate<Reading>(d.chrome, READ);
  readings.afterSecondPaste = redrawn;
  readings.phaseBeforeSecondPaste = phaseBefore;
  lines.push(
    `the same id asked again on this same page (its link reads "${phaseBefore}"): picture = ${
      srcKind(redrawn.chips[0]?.src ?? "")
    }, class "${redrawn.chips[0]?.cls ?? "-"}"`,
  );
  // ── 4. THE EDGE ITSELF, asked from here rather than from the page: the address, its status and its words.
  // THE PAGE'S OWN ORIGIN AND THE PAGE'S OWN PATH (`/server/<id>/session/<id>` at the edge), so the address
  // asked here is the same one the page asked - a session has no address of its own outside its server now
  // (2026-11-16: the bare `/s/<id>` is deleted), and a control that built it by hand would be measuring a
  // path the product never asks for.
  const hereUrl = new URL(here);
  const pagePath = hereUrl.pathname.replace(/\/+$/, "");
  let edge: { url: string; status: number; body: string } | null = null;
  const askId = ids[0];
  if (askId) {
    const url = `${hereUrl.origin}${pagePath}/upload/${askId}`;
    try {
      const r = await fetch(url);
      const body = (await r.text()).slice(0, 120);
      edge = { url, status: r.status, body };
    } catch (e) {
      edge = { url, status: 0, body: "could not be asked: " + (e as Error).message };
    }
  }
  readings.edge = edge;
  if (edge) {
    lines.push(`the edge asked from here: ${edge.url} → ${edge.status} "${edge.body}"`);
  }

  // ── 5. THE BYTES A MINUTE LATER: a sweep is a fact about time, and one reading cannot see it.
  lines.push("waiting 60s, then reading the disk again");
  await new Promise((r) => setTimeout(r, 60_000));
  const atMinute = ids.length === 0
    ? []
    : (await Promise.all(ids.map((id) => filesNamed(d.rig, id)))).flat();
  readings.fileAfterMinute = atMinute;
  const settled = await evaluate<Reading>(d.chrome, READ).catch(() => null);
  readings.afterMinute = settled;
  lines.push(
    "on disk a minute later: " + (atMinute.join(", ") || "(the file is GONE)") +
      `; the page now draws: ${srcKind(settled?.chips[0]?.src ?? "")}` +
      (settled ? `, class "${settled.chips[0]?.cls ?? "-"}"` : ""),
  );

  // ── THE VERDICT THIS FILE EXISTS FOR: the picture must come down the tunnel (a `blob:`), and the edge must
  // never be asked for a machine path. Anything else is the bug, whatever the console said.
  const afterSrc = a.chips[0]?.src ?? "";
  const survived = atMinute.length > 0;
  const throughTunnel = afterSrc.startsWith("blob:");
  const edgeAsked = a.uploads.length > 0;
  const ok = survived && throughTunnel && !edgeAsked;
  if (!ok) {
    readings.why = [
      survived ? "the bytes were on disk the whole time" : "the bytes were GONE a minute later",
      throughTunnel
        ? "the picture came down the tunnel"
        : "the picture did NOT come down the tunnel",
      edgeAsked ? "the page asked the edge for a path it cannot serve" : "the edge was not asked",
    ].join("; ");
  }
  return { ok, evidence: lines, readings };
}
