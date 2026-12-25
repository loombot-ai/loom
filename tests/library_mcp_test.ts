// THE `library` MCP SERVER (loom/library/mcp/) against a STUB ACCOUNT: a local HTTP server that records every
// request and answers the shapes `docs/library.md` §6 defines (the sync door) and §3/§4's two read addresses.
//
// WHY A STUB AND NOT loombot.ai. Three of the claims this lane makes are about what is NOT sent or NOT
// written - "a plan publishes nothing", "a folder with no README stops the sync before any request", "a
// machine with no credential refuses without a request" - and a test against a live account can only see the
// effects it thought to look for. The stub records the requests themselves, so those claims are asserted as
// ABSENCES: zero records, a `sync: false` on the one that exists, a store still empty afterwards.
//
// The suite also pins the wire's two shapes, because they are the interface this client has to keep working
// against a deployment it does not own: §6's payload for a two-entry tree, and the entry page's markup
// (`src/library.ts` `entryRow`/`entryPage`) for the day the read side answers HTML as it does today.
import {
  assert,
  assertEquals,
  assertMatch,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { join } from "@std/path";
import {
  credentialOf,
  fetchEntry,
  listLibrary,
  Refused,
  slugOfOrigin,
} from "../loom/library/mcp/wire.ts";
import {
  check,
  handleIn,
  MAX_FILE_BYTES,
  payloadOf,
  walkShare,
} from "../loom/library/mcp/share.ts";
import { getTool, listTool, type Setting, syncTool } from "../loom/library/mcp/library_mcp.ts";

// ── the stub account ─────────────────────────────────────────────────────────────────────────────────

/** A handle the stub answers under: the name a stranger would type at /library/<handle>. */
const HANDLE = "alice";

/** One request the stub received, kept whole so a test can assert what was and was not sent. */
interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
  readonly body: unknown;
}

/** One entry the stub's account holds, which is what a sync adds, updates and deletes. */
interface StubEntry {
  readonly entry_id: string;
  readonly name: string;
  readonly description: string;
  readonly published_at: string;
  readonly files: Map<string, { readonly type: string; readonly bytes: Uint8Array }>;
}

interface Stub {
  readonly origin: string;
  readonly records: Recorded[];
  readonly store: Map<string, StubEntry>;
  /** "json" is the machine-facing read shape; "html" is what the deployed site answers today. */
  readonly listing: "json" | "html";
  close(): Promise<void>;
}

/**
 * THE ACCOUNT, AS A LOCAL SERVER. It answers:
 *
 *   POST /apis/library/sync        §6's door: the plan on `sync: false` (200), the apply on `sync: true`
 *                                  (201), and the store changes only on an apply
 *   GET  /library/<handle>         §4's listing, as JSON or as the site's markup
 *   GET  /library/e/<entry_id>     302 to the entry's current address (§3's resolver)
 *   GET  /library/<h>/<slug>       the entry page or its manifest
 *   GET  /library/<h>/<slug>/<f>   one file's bytes
 */
function stubAccount(listing: "json" | "html" = "json", opts: { syncStatus?: number } = {}): Stub {
  const records: Recorded[] = [];
  const store = new Map<string, StubEntry>();
  let origin = "";
  const served = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    const url = new URL(req.url);
    const path = url.pathname;
    const raw = await req.text();
    records.push({
      method: req.method,
      path,
      authorization: req.headers.get("authorization"),
      body: raw === "" ? null : JSON.parse(raw),
    });
    if (req.method === "POST" && path === "/apis/library/sync") {
      if (opts.syncStatus !== undefined) {
        const refused = opts.syncStatus === 401
          ? { error: "not_a_machine", message: "send the device credential this machine holds" }
          : { error: "machine_revoked", message: "the device was revoked on /account" };
        return Response.json(refused, { status: opts.syncStatus });
      }
      return syncAnswer(raw, store, origin);
    }
    if (req.method !== "GET") return new Response("no", { status: 405 });
    const segments = path.split("/").filter((s) => s !== "");
    if (segments[0] !== "library") return new Response("no", { status: 404 });
    if (segments[1] === "e" && segments.length === 3) {
      const id = segments[2];
      for (const [at, entry] of store) {
        if (entry.entry_id === id) {
          return new Response(null, {
            status: 302,
            headers: { location: "/library/" + HANDLE + "/" + at },
          });
        }
      }
      return new Response('<p class="lede">No entry has that id.</p>', { status: 404 });
    }
    if (segments[1] !== HANDLE) {
      return new Response('<p class="lede">Nothing is published at that name.</p>', {
        status: 404,
      });
    }
    if (segments.length === 2) return listingAnswer(segments[1], store, listing, origin, url);
    // A SLUG IS A PATH, so the prefix that IS an entry decides where the entry ends and a file begins -
    // the same rule placeOf applies (src/library.ts): the LONGEST prefix the account holds.
    const rest = segments.slice(2);
    for (let n = rest.length; n >= 1; n--) {
      const slug = rest.slice(0, n).join("/");
      const entry = store.get(slug);
      if (entry === undefined) continue;
      if (n === rest.length) return entryAnswer(segments[1], slug, entry, listing);
      const file = entry.files.get(rest.slice(n).join("/"));
      if (file === undefined) return new Response("no", { status: 404 });
      return new Response(file.bytes.slice().buffer, { headers: { "content-type": file.type } });
    }
    return new Response('<p class="lede">No entry is published at this address.</p>', {
      status: 404,
    });
  });
  origin = "http://127.0.0.1:" + served.addr.port;
  return { origin, records, store, listing, close: () => served.shutdown() };
}

/** §6's answer: the three counts and one row per entry, deletions included. Writes only when `sync`. */
function syncAnswer(raw: string, store: Map<string, StubEntry>, origin: string): Response {
  const body = JSON.parse(raw) as {
    sync?: boolean;
    entries?: {
      path: string;
      entry_id?: string | null;
      files: { path: string; type: string; content: string }[];
    }[];
  };
  const sync = body.sync === true;
  const entries = body.entries ?? [];
  const named = new Set(entries.map((entry) => entry.path));
  const rows: { path: string; entry_id: string | null; url: string; change: string }[] = [];
  let add = 0;
  let update = 0;
  for (const entry of entries) {
    const held = store.get(entry.path);
    if (held === undefined) add++;
    else update++;
    rows.push({
      path: entry.path,
      entry_id: held?.entry_id ?? (sync ? crypto.randomUUID() : null),
      url: origin + "/library/" + HANDLE + "/" + entry.path,
      change: held === undefined ? "add" : "update",
    });
  }
  for (const [path, held] of [...store]) {
    if (named.has(path)) continue;
    rows.push({
      path,
      entry_id: held.entry_id,
      url: origin + "/library/" + HANDLE + "/" + path,
      change: "delete",
    });
  }
  const removed = rows.filter((row) => row.change === "delete").length;
  if (sync) {
    for (const row of rows) {
      if (row.change === "delete") {
        store.delete(row.path);
        continue;
      }
      const entry = entries.find((one) => one.path === row.path);
      if (entry === undefined) continue;
      const files = new Map<string, { type: string; bytes: Uint8Array }>();
      for (const file of entry.files) {
        files.set(file.path, { type: file.type, bytes: Uint8Array.fromBase64(file.content) });
      }
      const readme = new TextDecoder().decode(files.get("README.md")?.bytes ?? new Uint8Array());
      store.set(row.path, {
        entry_id: row.entry_id ?? crypto.randomUUID(),
        ...frontsOf(readme),
        published_at: "2026-11-08",
        files,
      });
    }
  }
  return Response.json(
    { add, update, delete: removed, entries: rows },
    { status: sync ? 201 : 200 },
  );
}

/** The two fields a row shows, read the way the account reads them: out of the README's own front matter. */
function frontsOf(readme: string): { name: string; description: string } {
  const name = /^name:[ \t]*(.*)$/m.exec(readme);
  const description = /^description:[ \t]*(.*)$/m.exec(readme);
  return { name: (name?.[1] ?? "").trim(), description: (description?.[1] ?? "").trim() };
}

/** §4's listing: the machine shape, or `entryRow`'s own markup (`src/library.ts`). */
function listingAnswer(
  handle: string,
  store: Map<string, StubEntry>,
  listing: "json" | "html",
  origin: string,
  url: URL,
): Response {
  // §4's keyset walk: a cursor names the last row of the previous page, and this stub holds one page.
  const page = url.searchParams.get("before") === null ? [...store] : [];
  const rows = page.map(([path, entry]) => ({
    slug: path,
    name: entry.name,
    description: entry.description,
    published_at: entry.published_at,
    url: origin + "/library/" + handle + "/" + path,
    entry_id: entry.entry_id,
    id: "c0ffee",
  }));
  if (listing === "json") {
    return Response.json({ handle, entries: rows }, {
      headers: { "content-type": "application/json" },
    });
  }
  const items = rows.map((row) =>
    "<li>" + '<p><a href="/library/' + handle + "/" + row.slug + '">' + row.name + "</a></p>" +
    '<p class="lede">' + row.description + "</p>" + '<p class="lede">' + row.published_at +
    "</p></li>"
  ).join("");
  const more = rows.length > 0 && url.searchParams.get("before") === null
    ? '<p class="lede"><a href="/library/' + handle + "?before=2026-11-08:" +
      rows[rows.length - 1].slug +
      '">Older entries</a></p>'
    : '<p class="lede">No entries are published here yet.</p>';
  return new Response('<ul class="posts">' + items + "</ul>" + more, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

/** One entry: the manifest, or `entryPage`'s markup. The README travels as a URL and one image inline. */
function entryAnswer(
  handle: string,
  slug: string,
  entry: StubEntry,
  listing: "json" | "html",
): Response {
  const files = [...entry.files.keys()];
  if (listing === "json") {
    return Response.json({
      entry_id: entry.entry_id,
      id: "c0ffee",
      name: entry.name,
      description: entry.description,
      published_at: entry.published_at,
      files: files.map((path) =>
        path === "README.md"
          ? {
            path,
            type: "text/markdown",
            url: "/library/" + handle + "/" + slug + "/README.md?v=c0ffee",
          }
          : {
            path,
            type: entry.files.get(path)?.type,
            content: (entry.files.get(path)?.bytes ?? new Uint8Array()).toBase64(),
          }
      ),
    }, { headers: { "content-type": "application/json" } });
  }
  const prefix = "/library/" + handle + "/" + slug + "/";
  const pictures = files.filter((path) => path !== "README.md").map((path) =>
    '<p><img src="' + prefix + path + '?v=c0ffee" alt=""></p>'
  ).join("");
  const page = "<html><head>" +
    '<meta name="description" content="' + entry.description + '">' +
    '<meta property="og:title" content="' + entry.name + '">' +
    "</head><body><h1>" + entry.name + "</h1>" +
    '<p class="lede">' + entry.description + "</p>" +
    '<article class="post"><p>the entry</p>' + pictures +
    '<p><a href="/library/' + handle + '/another-entry?v=c0ffee">somebody else</a></p>' +
    '<p><a href="' + prefix + 'diagram.png?v=c0ffee">a relative image</a></p>' +
    "</article></body></html>";
  return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
}

// ── fixtures: one machine, one share/, one temp directory ────────────────────────────────────────────

const ROOT = decodeURIComponent(new URL("..", import.meta.url).pathname).replace(/\/+$/, "");

/** A scratch directory of this test run's own, swept by whoever asked for it. */
async function scratch(name: string): Promise<string> {
  const at = join(Deno.env.get("TMPDIR") ?? "/tmp", "libmcp-" + name + "-" + crypto.randomUUID());
  await Deno.mkdir(at, { recursive: true });
  return at;
}

/** One entry in a share tree, as a person would leave it: a README, some bytes, and maybe a dot file. */
async function entryIn(
  share: string,
  path: string,
  readme: string,
  extra: Record<string, Uint8Array> = {},
  meta: { entry_id: string; handle: string } | null = null,
): Promise<void> {
  const dir = share + "/" + path;
  await Deno.mkdir(dir, { recursive: true });
  await Deno.writeTextFile(dir + "/README.md", readme);
  for (const [name, bytes] of Object.entries(extra)) await Deno.writeFile(dir + "/" + name, bytes);
  if (meta !== null) {
    await Deno.writeTextFile(dir + "/.loom-entry.json", JSON.stringify(meta, null, 2));
  }
}

const README_STREAMS = [
  "---",
  "name: Relay streams",
  "description: Read when you are wiring a stream through the relay and it stalls.",
  "as_of: 2026-11-08",
  "---",
  "",
  "A stream is one socket with a name.",
  "",
].join("\n");

const README_RUNS = [
  "---",
  "name: Where loom runs",
  "description: Read when you wonder whether a session is on the machine or in a tab.",
  "as_of: 2026-11-08",
  "---",
  "",
  "Two entry points, one session.",
  "",
].join("\n");

/** A two-entry tree: one sub-entry at `relay/streams`, one top-level entry, and an AGENT.md to not send. */
async function twoEntries(share: string, withMeta = false): Promise<void> {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  await entryIn(
    share,
    "relay/streams",
    README_STREAMS,
    { "diagram.png": png, "AGENT.md": new TextEncoder().encode("read before changing the relay") },
  );
  await entryIn(
    share,
    "where-loom-runs",
    README_RUNS,
    {},
    withMeta ? { entry_id: "5f0c8e1a-0000-4000-8000-000000000001", handle: HANDLE } : null,
  );
}

/** A machine with a credential, a share tree and a temp directory - everything a verb is handed. */
interface Machine {
  readonly set: Setting;
  readonly share: string;
  readonly accounts: string;
  readonly into: string;
  readonly workdir: string;
}

async function machine(
  stub: Stub,
  name: string,
  opts: { credential?: boolean } = {},
): Promise<Machine> {
  const at = await scratch(name);
  const accounts = at + "/accounts";
  const workdir = at + "/work";
  const share = at + "/share";
  const into = at + "/tmp";
  for (const dir of [accounts, workdir, share, into]) await Deno.mkdir(dir, { recursive: true });
  if (opts.credential !== false) {
    const origin = stub.origin;
    await Deno.writeTextFile(
      accounts + "/" + slugOfOrigin(origin) + ".json",
      JSON.stringify({
        origin,
        deviceId: "9c82b858399e3ad4ca7631c97e663753",
        account: "u_70fd291e8a55d876",
        session: "test-session",
      }),
    );
  }
  return {
    set: { origin: stub.origin, accounts, workdir, share, into },
    share,
    accounts,
    into,
    workdir,
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

// ── sync: the plan ───────────────────────────────────────────────────────────────────────────────────

Deno.test("sync plan — one dry-run request, and nothing published on either end", async (t) => {
  const stub = stubAccount();
  const at = await machine(stub, "plan");
  try {
    await twoEntries(at.share);
    const said = await syncTool(at.set, {});
    assertEquals(
      stub.records.length,
      1,
      "a plan is ONE request: the dry run §6 computes the counts in",
    );
    assertEquals(stub.records[0].method, "POST");
    assertEquals(stub.records[0].path, "/apis/library/sync");
    assertEquals(
      stub.records[0].authorization,
      "Bearer test-session",
      "the machine's credential, never a key",
    );
    assertEquals(
      (stub.records[0].body as { sync: boolean }).sync,
      false,
      "a plan says sync: false",
    );
    assertEquals(stub.store.size, 0, "the account wrote nothing to its store");
    assertEquals(
      await exists(at.share + "/relay/streams/.loom-entry.json"),
      false,
      "no id was written here",
    );
    await t.step("the words are the counts, the paths, and what did not happen", () => {
      // THE NUMBERS, not the sentence carrying them: two entries, none with an id yet, so the plan is
      // 2 new / 0 changed / 0 removed. What a person reads must carry those counts in digits and name the
      // paths — the words between them are copy, and a copy edit must not red this.
      assertMatch(said, /\b2\b[^\n]*\b0\b[^\n]*\b0\b/, "the plan prints its three counts");
      for (const path of ["relay/streams", "where-loom-runs"]) assertStringIncludes(said, path);
      // And "nothing was published" is the store size asserted above plus the missing id file below.
    });
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

Deno.test("sync payload — §6's shape for a two-entry tree", async () => {
  const stub = stubAccount();
  const at = await machine(stub, "payload");
  try {
    await twoEntries(at.share, true);
    await syncTool(at.set, {});
    const body = stub.records[0].body as {
      sync: boolean;
      entries: {
        path: string;
        entry_id: string | null;
        files: { path: string; type: string; content: string }[];
      }[];
    };
    assertEquals(body, {
      sync: false,
      entries: [
        {
          path: "relay/streams",
          entry_id: null,
          files: [
            {
              path: "README.md",
              type: "text/markdown",
              content: new TextEncoder().encode(README_STREAMS).toBase64(),
            },
            {
              path: "diagram.png",
              type: "image/png",
              content: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
                .toBase64(),
            },
          ],
        },
        {
          path: "where-loom-runs",
          // §5: an entry that was shared before carries its id in the folder, and the payload keeps it
          entry_id: "5f0c8e1a-0000-4000-8000-000000000001",
          files: [{
            path: "README.md",
            type: "text/markdown",
            content: new TextEncoder().encode(README_RUNS).toBase64(),
          }],
        },
      ],
    });
    assertEquals(
      JSON.stringify(body).includes("AGENT.md"),
      false,
      "AGENT.md is never published (§2)",
    );
    assertEquals(
      JSON.stringify(body).includes("loom-entry.json"),
      false,
      "a dot file is metadata (§5)",
    );
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

Deno.test("sync apply — the tree is sent, and each entry's .loom-entry.json comes back", async (t) => {
  const stub = stubAccount();
  const at = await machine(stub, "apply");
  try {
    await twoEntries(at.share);
    const said = await syncTool(at.set, { plan: false });
    assertEquals(
      (stub.records[0].body as { sync: boolean }).sync,
      true,
      "an apply says sync: true",
    );
    assertEquals(stub.store.size, 2, "both entries are in the account's store");
    await t.step("the ids the account minted are in the folders", async () => {
      for (const path of ["relay/streams", "where-loom-runs"]) {
        const raw = await Deno.readTextFile(at.share + "/" + path + "/.loom-entry.json");
        const held = JSON.parse(raw) as { entry_id: string; handle: string };
        assertEquals(held.entry_id, stub.store.get(path)?.entry_id);
        assertEquals(held.handle, HANDLE, "the handle comes from the answer's own url");
      }
    });
    await t.step("the words name the ids written", () => {
      assertStringIncludes(said, "relay/streams");
      assertMatch(said, /\b2\b/, "both ids are counted");
      assertStringIncludes(said, ".loom-entry.json", "and the file they went into is named");
    });
    await t.step("a second apply rewrites nothing", async () => {
      const before = await Deno.readTextFile(at.share + "/relay/streams/.loom-entry.json");
      await syncTool(at.set, { plan: false });
      assertEquals(await Deno.readTextFile(at.share + "/relay/streams/.loom-entry.json"), before);
    });
    await t.step("and it keeps the ids rather than minting new ones", () => {
      const second = stub.records[stub.records.length - 1].body as {
        entries: { path: string; entry_id: string | null }[];
      };
      assertEquals(
        second.entries.find((entry) => entry.path === "relay/streams")?.entry_id,
        stub.store.get("relay/streams")?.entry_id,
      );
    });
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

Deno.test("sync apply — an entry the folder no longer names is removed, and says so in the plan", async () => {
  const stub = stubAccount();
  const at = await machine(stub, "remove");
  try {
    await twoEntries(at.share);
    await syncTool(at.set, { plan: false });
    await Deno.remove(at.share + "/where-loom-runs", { recursive: true });
    // relay/streams is already published, so the same bytes are an UPDATE; the entry the folder no longer
    // names is the one removal - and a deletion is listed BY PATH, because the plan is what a person presses.
    const said = await syncTool(at.set, {});
    // The plan's counts and the one removal BY PATH: a deletion is listed as the path it is, and the
    // counts are digits. Which words frame them is copy.
    assertMatch(said, /\b0\b[^\n]*\b1\b[^\n]*\b1\b/, "0 new, 1 changed, 1 to remove");
    assertStringIncludes(said, "where-loom-runs", "a removal is listed by path");
    assertEquals(stub.store.size, 2, "a plan removes nothing");
    const applied = await syncTool(at.set, { plan: false });
    assertEquals(stub.store.size, 1);
    assertMatch(applied, /\b1\b/, "the apply says what it removed, in the same count");
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

// ── sync: the refusals, and that none of them sends anything ─────────────────────────────────────────

Deno.test("sync refuses a folder with no README before any request", async () => {
  const stub = stubAccount();
  const at = await machine(stub, "no-readme");
  try {
    await twoEntries(at.share);
    await Deno.mkdir(at.share + "/notes");
    await Deno.writeTextFile(at.share + "/notes/scratch.md", "a note nobody will read");
    const refused = await assertRejects(() => syncTool(at.set, { plan: false }), Refused);
    // A REFUSAL NAMES THE FOLDER AND THE FILE IN IT that made it not an entry. That nothing was sent is
    // the request count below, not a sentence about it.
    assertStringIncludes(refused.message, "notes");
    assertStringIncludes(refused.message, "scratch.md");
    assertEquals(stub.records.length, 0, "not one request: the tree is refused HERE");
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

Deno.test("sync refuses a README whose front matter lacks a field, by file and field", async () => {
  const stub = stubAccount();
  const at = await machine(stub, "no-front-matter");
  try {
    await entryIn(
      at.share,
      "half-an-entry",
      "---\nname: Half\ndescription: Read when half.\n---\n\nbody\n",
    );
    const refused = await assertRejects(() => syncTool(at.set, {}), Refused);
    // The FILE and the missing KEY — two names, both of which a caller can act on.
    assertStringIncludes(refused.message, "half-an-entry/README.md");
    assertStringIncludes(refused.message, "as_of");
    assertEquals(stub.records.length, 0);
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

Deno.test("sync refuses a file outside the five types, and one over a size limit", async () => {
  const stub = stubAccount();
  const at = await machine(stub, "types");
  try {
    await entryIn(at.share, "a-picture", README_RUNS, {
      "diagram.svg": new TextEncoder().encode("<svg/>"),
    });
    const refused = await assertRejects(() => syncTool(at.set, {}), Refused);
    // The FILE, and the media types that ARE accepted — MIME strings are what a caller reads to fix it.
    assertStringIncludes(refused.message, "diagram.svg");
    for (const type of ["text/markdown", "text/plain", "image/png", "image/jpeg", "image/webp"]) {
      assertStringIncludes(refused.message, type);
    }
    assertEquals(stub.records.length, 0);
    await Deno.remove(at.share + "/a-picture", { recursive: true });
    await entryIn(at.share, "too-big", README_RUNS, {
      "big.txt": new Uint8Array(MAX_FILE_BYTES + 1),
    });
    const second = await assertRejects(() => syncTool(at.set, {}), Refused);
    // The FILE and the limit — the two numbers a person fixes a file with.
    assertStringIncludes(second.message, "big.txt");
    assertStringIncludes(second.message, "1024");
    assertEquals(stub.records.length, 0);
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

Deno.test("sync names EVERY problem at once, so one attempt is one fix list", async () => {
  const stub = stubAccount();
  const at = await machine(stub, "many");
  try {
    await entryIn(at.share, "one", "---\nname: One\n---\n\nbody\n");
    await entryIn(at.share, "two", README_RUNS, { "logo.svg": new TextEncoder().encode("<svg/>") });
    await Deno.mkdir(at.share + "/three");
    await Deno.writeTextFile(at.share + "/three/notes.md", "not an entry");
    const refused = await assertRejects(() => syncTool(at.set, {}), Refused);
    // ONE ATTEMPT, ONE FIX LIST: the count is a digit and each problem is named by path, plus the key or
    // the media type that fixes it. The sentence holding them together is copy.
    assertMatch(refused.message, /\b3\b/, "the count of problems is in the message");
    for (const word of ["share/three", "one/README.md", "description", "as_of", "logo.svg"]) {
      assertStringIncludes(refused.message, word);
    }
    assertEquals(stub.records.length, 0);
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

Deno.test("a machine with no device credential refuses by name, and sends nothing", async () => {
  const stub = stubAccount();
  const at = await machine(stub, "no-credential", { credential: false });
  try {
    await twoEntries(at.share);
    const refused = await assertRejects(() => syncTool(at.set, { plan: false }), Refused);
    // It names the ORIGIN this machine is not bound to, and the two files a person pairs it in.
    assertStringIncludes(refused.message, stub.origin);
    assertStringIncludes(refused.message, at.accounts + "/" + slugOfOrigin(stub.origin) + ".json");
    assertStringIncludes(refused.message, at.workdir + "/.loom/account.json");
    assertStringIncludes(refused.message, "/account page");
    assertEquals(stub.records.length, 0, "no credential, no request");
    await assertRejects(
      () => credentialOf({ origin: stub.origin, accounts: at.accounts, workdir: at.workdir }),
      Refused,
    );
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

Deno.test("a credential for another stack is not this stack's", async () => {
  const stub = stubAccount();
  const at = await machine(stub, "wrong-stack", { credential: false });
  try {
    await Deno.writeTextFile(
      at.accounts + "/" + slugOfOrigin(stub.origin) + ".json",
      JSON.stringify({
        origin: "https://loombot.ai",
        deviceId: "9c82b858399e3ad4ca7631c97e663753",
        session: "someone-elses",
      }),
    );
    const refused = await assertRejects(
      () => credentialOf({ origin: stub.origin, accounts: at.accounts, workdir: at.workdir }),
      Refused,
    );
    // The other stack's origin, as a value: that is what makes the credential the wrong one.
    assertStringIncludes(refused.message, "https://loombot.ai");
    assertEquals(
      refused.message.includes("someone-elses"),
      false,
      "a token never appears in a sentence",
    );
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

Deno.test("the workdir's own credential is read when the machine has none (§5's other slot)", async () => {
  const stub = stubAccount();
  const at = await machine(stub, "workdir-credential", { credential: false });
  try {
    await twoEntries(at.share);
    await Deno.mkdir(at.workdir + "/.loom", { recursive: true });
    await Deno.writeTextFile(
      at.workdir + "/.loom/account.json",
      JSON.stringify({
        origin: stub.origin,
        deviceId: "391719646ec02b295b6fb7270cc9ce17",
        session: "workdir-session",
      }),
    );
    const said = await syncTool(at.set, {});
    assertMatch(said, /\b2\b/, "the plan counts the two entries");
    assertEquals(stub.records[0].authorization, "Bearer workdir-session");
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

Deno.test("the account's own refusal is read back with the press that fixes it", async (t) => {
  for (const [status, fix] of [[401, "pair it again on"], [403, "was revoked on"]] as const) {
    await t.step("status " + status, async () => {
      const stub = stubAccount("json", { syncStatus: status });
      const at = await machine(stub, "refused-" + status);
      try {
        await twoEntries(at.share);
        const refused = await assertRejects(() => syncTool(at.set, {}), Refused);
        // The refusal IS the fact (assertRejects, and the account's own code named below).
        assertStringIncludes(
          refused.message,
          status === 401 ? "not_a_machine" : "machine_revoked",
        );
        assertStringIncludes(refused.message, fix);
        assertEquals(stub.store.size, 0);
      } finally {
        await stub.close();
        await Deno.remove(at.share + "/..", { recursive: true });
      }
    });
  }
});

// ── the walk, on its own ─────────────────────────────────────────────────────────────────────────────

Deno.test("walk — an entry is a folder holding README.md, and a nesting level is not an entry", async () => {
  const at = await scratch("walk");
  try {
    const share = at + "/share";
    await Deno.mkdir(share, { recursive: true });
    await twoEntries(share);
    await Deno.writeTextFile(
      share + "/README.md",
      "the published set is the folders inside this one",
    );
    await Deno.mkdir(share + "/empty/level", { recursive: true });
    const walked = await walkShare(share);
    assertEquals(walked.entries.map((entry) => entry.path), ["relay/streams", "where-loom-runs"]);
    assertEquals(
      walked.trouble.length,
      0,
      "a note at the top of share/ and an empty level are not refusals",
    );
    assertEquals(
      walked.strayed,
      ["README.md"],
      "named, so nobody wonders why it is not on the site",
    );
    const files = walked.entries[0].files.map((file) => file.path);
    assertEquals(files, ["README.md", "diagram.png"], "AGENT.md is not an entry's file");
    assertEquals(check(walked).length, 0, "a good tree is publishable");
  } finally {
    await Deno.remove(at, { recursive: true });
  }
});

Deno.test("walk — a missing share/ says what the folder is for", async () => {
  const refused = await assertRejects(() => walkShare("/nowhere/libmcp-share"), Refused);
  // The PATH it could not find, and one sentence saying what that folder would have been for. The path
  // is the fact; the sentence is the help copy, and a re-wording must not red this.
  assertStringIncludes(refused.message, "/nowhere/libmcp-share");
});

Deno.test("payloadOf — a plan and an apply differ in exactly one field", async () => {
  const at = await scratch("payload-of");
  try {
    const share = at + "/share";
    await Deno.mkdir(share, { recursive: true });
    await twoEntries(share);
    const walked = await walkShare(share);
    const plan = payloadOf(walked, false);
    const apply = payloadOf(walked, true);
    assertEquals(plan.entries, apply.entries);
    assertEquals(plan.sync, false);
    assertEquals(apply.sync, true);
  } finally {
    await Deno.remove(at, { recursive: true });
  }
});

Deno.test("handleIn — the handle a published entry carries is what `list` means by mine", async () => {
  const at = await scratch("handle");
  try {
    const share = at + "/share";
    await Deno.mkdir(share, { recursive: true });
    await twoEntries(share);
    assertEquals(await handleIn(share), null, "nothing published here yet");
    await twoEntries(share, true);
    assertEquals(await handleIn(share), HANDLE);
  } finally {
    await Deno.remove(at, { recursive: true });
  }
});

// ── get: a PATH, because the viewer and `read` are the readers ───────────────────────────────────────

Deno.test("get — the entry's files land in a temp folder `read` can open", async (t) => {
  const stub = stubAccount();
  const at = await machine(stub, "get");
  try {
    await twoEntries(at.share);
    await syncTool(at.set, { plan: false });
    const got = JSON.parse(await getTool(at.set, { handle: HANDLE, slug: "relay/streams" })) as {
      path: string;
      handle: string;
      slug: string;
      entry_id: string | null;
      id: string | null;
      name: string;
      description: string;
      published_at: string | null;
      files: { path: string; bytes: number }[];
    };
    await t.step("the answer is the entry's identities and a path", () => {
      assertEquals(got.path, at.into + "/" + HANDLE + "/relay/streams");
      assert(
        got.path.startsWith(at.into),
        "the path is under the run's temp directory, never a workdir",
      );
      assertEquals(got.entry_id, stub.store.get("relay/streams")?.entry_id);
      assertEquals(got.id, "c0ffee");
      assertEquals(got.published_at, "2026-11-08");
      assertEquals(got.files.map((file) => file.path), ["README.md", "diagram.png"]);
    });
    await t.step("and the bytes are the entry's own, read with a file reader", async () => {
      assertEquals(await Deno.readTextFile(got.path + "/README.md"), README_STREAMS);
      assertEquals(
        await Deno.readFile(got.path + "/diagram.png"),
        stub.store.get("relay/streams")?.files.get("diagram.png")?.bytes ?? new Uint8Array(),
      );
    });
    await t.step("a second get replaces the folder rather than mixing versions", async () => {
      await Deno.writeTextFile(got.path + "/stale.txt", "from an older version");
      const again = JSON.parse(
        await getTool(at.set, { handle: HANDLE, slug: "relay/streams" }),
      ) as { path: string };
      assertEquals(again.path, got.path);
      assertEquals(
        await exists(got.path + "/stale.txt"),
        false,
        "a stale file cannot be read as this entry's",
      );
    });
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

Deno.test("get — an entry id resolves to wherever the entry lives now", async () => {
  const stub = stubAccount();
  const at = await machine(stub, "get-id");
  try {
    await twoEntries(at.share);
    await syncTool(at.set, { plan: false });
    const id = stub.store.get("relay/streams")?.entry_id ?? "";
    const got = JSON.parse(await getTool(at.set, { id })) as {
      path: string;
      handle: string;
      slug: string;
    };
    assertEquals(got.handle, HANDLE);
    assertEquals(got.slug, "relay/streams");
    assertEquals(got.path, at.into + "/" + HANDLE + "/relay/streams");
    assertEquals(await Deno.readTextFile(got.path + "/README.md"), README_STREAMS);
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

Deno.test("get — both a place and an id is refused, and so is a content id", async () => {
  const machineAt = await scratch("get-refusals");
  const set: Setting = {
    origin: "http://127.0.0.1:1",
    accounts: machineAt + "/accounts",
    workdir: machineAt + "/work",
    share: machineAt + "/share",
    into: machineAt + "/tmp",
  };
  try {
    const both = await assertRejects(
      () =>
        fetchEntry(
          { origin: set.origin, session: "x" },
          { handle: "alice", slug: "a", id: "b" },
          set.into,
        ),
      Refused,
    );
    assertStringIncludes(both.message, "OR {id}, and both arrived");
    const content = await assertRejects(
      () => fetchEntry({ origin: set.origin, session: "x" }, { id: "c0ffee" }, set.into),
      Refused,
    );
    assertStringIncludes(content.message, "is not an entry id");
    assertStringIncludes(content.message, "CONTENT id");
  } finally {
    await Deno.remove(machineAt, { recursive: true });
  }
});

Deno.test("get — the site's own markup is read when the deployment answers HTML", async () => {
  const stub = stubAccount("html");
  const at = await machine(stub, "get-html");
  try {
    await twoEntries(at.share);
    await syncTool(at.set, { plan: false });
    const got = JSON.parse(await getTool(at.set, { handle: HANDLE, slug: "relay/streams" })) as {
      path: string;
      name: string;
      description: string;
      id: string | null;
      entry_id: string | null;
      published_at: string | null;
      files: { path: string }[];
    };
    assertEquals(got.name, "Relay streams", "the page's own og:title");
    assertStringIncludes(got.description, "Read when you are wiring a stream");
    assertEquals(got.id, "c0ffee", "the content id is the ?v= every asset URL carries");
    assertEquals(
      got.entry_id,
      null,
      "the page names no entry id, so the answer says null rather than guessing",
    );
    assertEquals(got.published_at, null);
    assertEquals(got.files.map((file) => file.path).sort(), ["README.md", "diagram.png"]);
    assertEquals(await Deno.readTextFile(got.path + "/README.md"), README_STREAMS);
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

// ── list: §4's listing, both shapes ──────────────────────────────────────────────────────────────────

Deno.test("list — json rows, a limit, and more to come", async () => {
  const stub = stubAccount("json");
  const at = await machine(stub, "list-json");
  try {
    await twoEntries(at.share);
    await syncTool(at.set, { plan: false });
    await entryIn(at.share, "third", README_RUNS);
    await syncTool(at.set, { plan: false });
    const answered = JSON.parse(await listTool(at.set, { handle: HANDLE, limit: 2 })) as {
      handle: string;
      count: number;
      more: boolean;
      entries: { slug: string; url: string; entry_id: string | null }[];
    };
    assertEquals(answered.handle, HANDLE);
    assertEquals(answered.count, 2);
    assert(
      answered.entries.every((entry) => entry.entry_id !== null),
      "a row carries the id a reference cites",
    );
    assertStringIncludes(answered.entries[0].url, "/library/" + HANDLE + "/");
    const all = JSON.parse(await listTool(at.set, { handle: HANDLE })) as {
      count: number;
      more: boolean;
    };
    assertEquals(all.count, 3, "PAGE is 20, so three rows are one page");
    assertEquals(all.more, false);
    const refused = await assertRejects(
      () => listTool(at.set, { handle: HANDLE, limit: 0 }),
      Refused,
    );
    // The RANGE it accepts, as two numbers — the one thing a caller needs to fix the call.
    assertMatch(refused.message, /\b1\b[^\n]*\b100\b/);
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

Deno.test("list — the site's markup is read when the deployment answers HTML", async () => {
  const stub = stubAccount("html");
  const at = await machine(stub, "list-html");
  try {
    await twoEntries(at.share);
    await syncTool(at.set, { plan: false });
    const answered = JSON.parse(await listTool(at.set, { handle: HANDLE })) as {
      count: number;
      entries: { slug: string; name: string; description: string }[];
    };
    assertEquals(answered.count, 2);
    const streams = answered.entries.find((entry) => entry.slug === "relay/streams");
    assertEquals(streams?.name, "Relay streams");
    assertStringIncludes(streams?.description ?? "", "Read when you are wiring a stream");
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

Deno.test("list — no handle means mine, read off this machine's own .loom-entry.json", async () => {
  const stub = stubAccount("json");
  const at = await machine(stub, "list-mine");
  try {
    await twoEntries(at.share, true);
    await syncTool(at.set, { plan: false });
    const answered = JSON.parse(await listTool(at.set, {})) as { handle: string };
    assertEquals(answered.handle, HANDLE);
    assertEquals(stub.records[stub.records.length - 1].path, "/library/" + HANDLE);
    for (const gone of ["where-loom-runs", "relay/streams/.loom-entry.json"]) {
      await Deno.remove(at.share + "/" + gone, { recursive: true });
    }
    const refused = await assertRejects(() => listTool(at.set, {}), Refused);
    assertStringIncludes(refused.message, "handle", "the missing argument is named");
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});

Deno.test("list — a name nothing is published at says so in the site's own words", async () => {
  const stub = stubAccount("json");
  try {
    const w = { origin: stub.origin, session: "test-session" };
    const refused = await assertRejects(() => listLibrary(w, "nobody-here", 5), Refused);
    assertMatch(refused.message, /\b404\b/, "the status the site answered with");
  } finally {
    await stub.close();
  }
});

// ── the file names a credential is looked for under ──────────────────────────────────────────────────

Deno.test("slugOfOrigin — the two names this machine's ~/.loom/accounts already has", () => {
  assertEquals(slugOfOrigin("https://loombot.ai"), "https-loombot.ai");
  assertEquals(slugOfOrigin("http://localhost:8798"), "http-localhost-8798");
  assertEquals(slugOfOrigin("https://loombot.ai/"), "https-loombot.ai");
});

// ── the server itself: one start, three verbs, over stdio ────────────────────────────────────────────

Deno.test("MCP — initialize, tools/list, and the plan over stdio", async () => {
  const stub = stubAccount();
  const at = await machine(stub, "mcp");
  try {
    await twoEntries(at.share);
    const child = new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "-A",
        ROOT + "/loom/library/mcp/library_mcp.ts",
        "--share",
        at.share,
        "--origin",
        stub.origin,
        "--accounts",
        at.accounts,
        "--workdir",
        at.workdir,
        "--tmp",
        at.into,
      ],
      stdin: "piped",
      stdout: "piped",
      stderr: "null",
    }).spawn();
    const writer = child.stdin.getWriter();
    const send = (msg: unknown) =>
      writer.write(new TextEncoder().encode(JSON.stringify(msg) + "\n"));
    const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    const next = async (): Promise<Record<string, unknown>> => {
      for (;;) {
        const nl = buf.indexOf("\n");
        if (nl >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (line.trim() === "") continue;
          return JSON.parse(line) as Record<string, unknown>;
        }
        const chunk = await reader.read();
        if (chunk.done) throw new Error("the server closed stdout: " + buf);
        buf += chunk.value;
      }
    };
    await send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05" },
    });
    const hello = await next();
    const result = hello.result as {
      serverInfo: { name: string };
      capabilities: { tools: object };
    };
    assertEquals(result.serverInfo.name, "loom-library-mcp");
    assertEquals(result.capabilities.tools !== undefined, true);
    await send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const tools = (await next()).result as { tools: { name: string }[] };
    assertEquals(tools.tools.map((tool) => tool.name), ["list", "get", "sync"]);
    await send({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "sync", arguments: {} },
    });
    const called = (await next()).result as {
      content: { type: string; text: string }[];
      isError?: boolean;
    };
    assertMatch(called.content[0].text, /\b2\b[^\n]*\b0\b[^\n]*\b0\b/, "the plan's three counts");
    assertEquals(called.isError ?? false, false);
    await send({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "nope", arguments: {} },
    });
    const unknown = (await next()).result as { isError: boolean; content: { text: string }[] };
    assertEquals(unknown.isError, true);
    assertStringIncludes(unknown.content[0].text, "list({handle?, limit?})");
    await writer.close();
    await child.status;
    assertEquals(stub.records.length, 1, "one plan through the protocol is one request");
  } finally {
    await stub.close();
    await Deno.remove(at.share + "/..", { recursive: true });
  }
});
