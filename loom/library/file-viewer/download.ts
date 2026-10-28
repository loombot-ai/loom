/**
 * THE DOWNLOAD ROUTE: a file's BYTES, for a file this viewer cannot put on the page.
 *
 * **A FRAME IS JSON, AND A FILE'S BYTES ARE NOT** (card t20261028-002834-882a). So `show` answers a file it
 * cannot render with a URL instead of a body, and this is what is behind that URL: the same read the old
 * knowability check did (a stat, then the bytes) served as an ATTACHMENT, so the browser SAVES the file
 * rather than trying to draw it.
 *
 * THE PAGE NEVER NAMES A PATH HERE, which is this app's one rule everywhere: a frame carries a TOKEN minted
 * for a path the server had already decided to show, and `GET /d/<token>` resolves only tokens it minted
 * itself. A page cannot ask this app for a file it was not already given, and a token it invents is a 404.
 *
 * ONE DOWNLOAD ON SHOW AT A TIME — `rendered`'s twin in viewer_mcp.ts, and for its reason: what the page may
 * ask for is what is IN FRONT OF THE PERSON. A download already streaming is unaffected (its file is open and
 * its response is being written); a page holding an older frame's URL gets a 404 rather than a file from a
 * view nobody is looking at.
 *
 * IT LISTENS ON LOOPBACK, on an ephemeral port, and the URL is therefore absolute. Two consequences worth
 * knowing before changing it: the token is the whole of the authorisation (loopback is reachable by anything
 * on this machine), and a browser that reaches LOOMD by another name — a phone through the relay, whose
 * 127.0.0.1 is the phone — cannot reach this route at all. Serving a download to a remote page needs loomd
 * to carry the bytes, which is a change in loomd and not here (SKILL.md says the same).
 */

/**
 * THE SENTENCE A DOWNLOAD FRAME CARRIES, in Xiaohu's own words (card t20261028-002834-882a): the page
 * prints it verbatim where the file would have been, and the menu's Download row is the control it names.
 */
export const DOWNLOAD_SENTENCE = "file cannot be displayed. Click download to download.";

/** Everything a `downloadable` show frame says — the ONE place the download's shape is decided. */
export interface DownloadView {
  kind: "download";
  bytes: number;
  /** Why it cannot be rendered (`files.ts` `Undisplayable.reason`), where a no-edit reason goes. */
  noEdit: string;
  downloadable: true;
  note: string;
  download: Download;
}

/** What a frame carries for a file that cannot be rendered. */
export interface Download {
  /** Absolute, and good for exactly as long as it is the one on show. */
  url: string;
  /** The file's own name: what the browser saves it as. */
  name: string;
  /** The file's size on disk, as the frame states it. */
  bytes: number;
}

export interface DownloadRoute {
  /** Offer `abs`'s bytes, and withdraw whatever was offered before. */
  offer(abs: string, name: string, bytes: number): Download;
  /** The frame fields for a file at `abs` this viewer could not render, and the offer that goes with them. */
  view(abs: string, reason: string, bytes: number): DownloadView;
  /** Stop listening. What the app's shutdown does on its way out. */
  shutdown(): Promise<void>;
}

/** `attachment` with the name, safely: an ASCII fallback beside the RFC 5987 form, because a workspace holds
 * names no header may carry raw and a client is entitled to either spelling. */
export function disposition(name: string): string {
  const ascii = name.replace(/[^ -~]/g, "_").replace(/["\\]/g, "_");
  return 'attachment; filename="' + ascii + "\"; filename*=UTF-8''" +
    encodeURIComponent(name).replaceAll("'", "%27");
}

export function downloadRoute(opts: { log?: (line: string) => void } = {}): DownloadRoute {
  const offered = new Map<string, string>();
  const log = opts.log ?? (() => {});
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req) => answer(new URL(req.url).pathname),
  );
  const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port + "/";

  /**
   * THE BYTES, AS A SAVE. `content-disposition: attachment` is the whole point: the same URL for a `.md` a
   * person asked to download must not draw as a page, and a file with no nameable type must not be guessed
   * at. The type is `application/octet-stream` for the same reason — a file this viewer cannot render is
   * exactly a file whose type it does not know — and the length is the file's own, which is what lets a
   * browser show progress for something enormous.
   */
  async function answer(path: string): Promise<Response> {
    const m = path.match(/^\/d\/([A-Za-z0-9]+)$/);
    const abs = m ? offered.get(m[1]) : undefined;
    if (!abs) {
      return new Response("no such download: this viewer served no such file\n", { status: 404 });
    }
    let size: number;
    try {
      size = (await Deno.stat(abs)).size;
    } catch (e) {
      return new Response(
        "that file is gone: " + (e instanceof Error ? e.message : String(e)) + "\n",
        {
          status: 404,
        },
      );
    }
    const file = await Deno.open(abs, { read: true }).catch(() => null);
    if (!file) return new Response("that file could not be opened\n", { status: 404 });
    log("download: " + abs + " (" + size + " bytes)");
    return new Response(file.readable, {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": disposition(abs.slice(abs.lastIndexOf("/") + 1)),
        "content-length": String(size),
        "cache-control": "no-store",
      },
    });
  }

  const offer = (abs: string, name: string, bytes: number): Download => {
    offered.clear();
    const token = crypto.randomUUID().replaceAll("-", "");
    offered.set(token, abs);
    return { url: base + "d/" + token, name, bytes };
  };

  return {
    offer,
    view(abs, reason, bytes) {
      const name = abs.slice(abs.lastIndexOf("/") + 1);
      return {
        kind: "download",
        bytes,
        noEdit: reason,
        downloadable: true,
        note: DOWNLOAD_SENTENCE,
        download: offer(abs, name, bytes),
      };
    },
    shutdown: () => server.shutdown(),
  };
}
