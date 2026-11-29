// THE STORED FORM OF A TRACE SEGMENT, from the side that WRITES it: gzip, and a key that says so.
//
// THE RULE: a segment key whose last component ends `.gz` holds gzip; every other key holds the bytes loom wrote.
// The reader of that rule is `apps/loom-account/src/trace_gzip.ts` (the account service gunzips on the way out,
// the run bundle copies the stored bytes into its `.tar.gz` as they are, and the page reads the gzip trailer for
// the file's own size). The two repositories share no module, so the SUFFIX is the contract between them and
// `tests/trace_gzip_test.ts` pins this constant and that file to the same string.
//
// WHY THE SUFFIX AND NOT AN OBJECT METADATA FIELD: the run bundle and the transcripts page both work from a
// LISTING, and a listing carries a key and a size and no metadata — so a metadata field would need a HEAD per key
// before a tar header could be written or a size printed. A suffix is in the listing already.
//
// A SEGMENT IS COMPRESSED ONCE, HERE, and never twice: the bytes put are the recorded range, gzipped; nothing
// downstream compresses a segment again (the bundle's gzip is round the whole tar and finds no second gain in a
// deflate stream).

/** The suffix a compressed segment's key carries. `apps/loom-account/src/trace_gzip.ts` spells the same one. */
export const GZIP_SUFFIX = ".gz";

/** Does this stored key hold gzip? By its KEY, which is the one thing a listing carries. */
export function isGzipKey(key: string): boolean {
  return key.endsWith(GZIP_SUFFIX);
}

/** The gzip magic: RFC 1952's two bytes, which every gzip stream begins with. */
const MAGIC = [0x1f, 0x8b] as const;

/**
 * Do these bytes begin with the gzip magic? For a test, and for a reader that has the bytes and wants to be sure
 * the suffix told the truth: `apps/loom-account/src/trace_gzip.ts` keys on the suffix alone, because a store
 * written before this change has plain keys and must be served as it is.
 */
export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= MAGIC.length && bytes[0] === MAGIC[0] && bytes[1] === MAGIC[1];
}

/** An object key and the bytes to store under it: the pair `gzipForStore` answers with. */
export interface StoredForm {
  readonly key: string;
  readonly bytes: Uint8Array;
}

/**
 * THE BYTES TO PUT, AND THE KEY THAT SAYS WHAT THEY ARE: `bytes` gzipped, under `key + ".gz"`.
 *
 * ONE FUNCTION, because the bytes and the name have to agree: a key without `.gz` over gzip is an object the read
 * path serves as garbage, and a `.gz` key over plain bytes is one it fails to gunzip. Both are produced here or
 * neither is.
 *
 * `CompressionStream("gzip")` IS THE PLATFORM'S OWN — Deno, Node 18+, every browser and workerd — so there is no
 * dependency and no second implementation to disagree with the reader's. A PLATFORM WITHOUT IT LOSES NOTHING BUT
 * THE SAVING: the bytes go as they always did, under a key that says so, and the reader is unchanged.
 */
export async function gzipForStore(key: string, bytes: Uint8Array): Promise<StoredForm> {
  if (typeof CompressionStream === "undefined") return { key, bytes };
  const gz = await new Response(
    new Blob([bytes as unknown as BlobPart]).stream().pipeThrough(new CompressionStream("gzip")),
  ).arrayBuffer();
  return { key: key + GZIP_SUFFIX, bytes: new Uint8Array(gz) };
}
