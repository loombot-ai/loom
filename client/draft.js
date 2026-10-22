// THE DRAFT'S PICTURES, AND WHERE THEY LIVE UNTIL SOMEBODY SENDS THEM (card t20261022-030939-c6a3).
//
// **A PASTED IMAGE IS BYTES IN THIS BROWSER UNTIL THE MESSAGE IT BELONGS TO IS SENT.** It used to be a POST
// at the moment of the paste, with the draft keeping `{id, kind, name}` - a POINTER to a file on the machine.
// Xiaohu's report is what that costs: he pasted an image, did NOT send it, pressed refresh, and the words
// came back while the picture did not, because a restored pointer re-GETs a path that resolves for nobody -
// and the file it named was sitting on the machine belonging to no message at all.
//
// So the draft holds the BLOB. NOT sessionStorage, which was his own first suggestion and the one thing that
// does not work: a couple of megabytes of base64 is over the quota of the whole origin, and the same
// origin is where the panel's session lives. IndexedDB keeps a `Blob` as bytes, off the main thread, and
// `URL.createObjectURL` of it is a thumbnail with no fetch in it.
//
// WHAT IS KEPT WHERE, because the two halves have different lifetimes:
//
//   localStorage["loom.chips.<HERE>"]   [{ key, kind, name }]  - the list, small, in the same place as the draft
//   IndexedDB "loom.draft" / "blobs"    key -> Blob           - the bytes, and nothing reads them but the chip
//
// THE DECISIONS THAT CAN BE HELD BY A TEST ARE HERE, away from the page: what a chip's record is, whether a
// record is one this page can show, which chips a `sent` answer is about, and what a pasted file looks like.
// (The same move `client/platform.relay.js` made with `tunnelUp` and `assetSrc` - `tests/no_orphan_upload_test.ts`
// holds these, and the browser rig holds what only a browser can show.)
// deno-lint-ignore-file no-var
// (client/README.md: why `no-var` is off for the page scripts, and why every other rule is on.)

/** The database and the store the bytes go in. One record per chip, keyed by the chip's own `key`. */
export var DRAFT_DB = "loom.draft";
export var DRAFT_STORE = "blobs";

/** The open database, once: a transaction per call would reopen it every redraw. */
var opening = null;
export function openDraftDb() {
  if (opening !== null) return opening;
  opening = new Promise(function (resolve, reject) {
    // A BROWSER THAT WILL NOT HAVE ONE IS NOT AN ERROR HERE: `conversation.js` treats a failure as "no bytes
    // survived this page", which is what this page did before IndexedDB existed. It is only ever taken by a
    // test rig or a browser in a mode that forbids storage.
    var req = indexedDB.open(DRAFT_DB, 1);
    req.onupgradeneeded = function () {
      var db = req.result;
      if (!db.objectStoreNames.contains(DRAFT_STORE)) db.createObjectStore(DRAFT_STORE);
    };
    req.onsuccess = function () {
      resolve(req.result);
    };
    req.onerror = function () {
      reject(req.error);
    };
  });
  return opening;
}

/** One request against the store, as a promise. */
function ask(mode, fn) {
  return openDraftDb().then(function (db) {
    return new Promise(function (resolve, reject) {
      var req = fn(db.transaction(DRAFT_STORE, mode).objectStore(DRAFT_STORE));
      req.onsuccess = function () {
        resolve(req.result);
      };
      req.onerror = function () {
        reject(req.error);
      };
    });
  });
}

/** Keep one file's bytes under its chip's key. */
export function putBlob(key, blob) {
  return ask("readwrite", function (s) {
    return s.put(blob, key);
  });
}

/** The bytes under a key, or undefined: a draft that outlived its bytes is a chip that is not there. */
export function getBlob(key) {
  return ask("readonly", function (s) {
    return s.get(key);
  });
}

/** Drop the bytes: on `sent`, and when a person presses a chip's ×. */
export function delBlob(key) {
  return ask("readwrite", function (s) {
    return s.delete(key);
  });
}

/**
 * WHAT THE DRAFT KEEPS FOR ONE CHIP: the key its bytes are under, and the two words a chip shows. Never the
 * `id`, which only exists between an upload and the `sent` that takes it - a pointer written back into the
 * draft is exactly the bug this file is about.
 *
 * A CHIP FROM BEFORE THIS CHANGE is still a pointer, and it is written back as one: a page left open across
 * the deploy keeps its chips, and turning somebody's in-flight paste into nothing at all would be a second
 * fault caused by the fix.
 */
export function chipRecord(c) {
  var out = { kind: c.kind || "", name: c.name || "" };
  if (typeof c.key === "string") out.key = c.key;
  else if (typeof c.id === "string") out.id = c.id;
  return out;
}

/** WHETHER A STORED RECORD IS ONE THIS PAGE CAN SHOW: bytes under a key, or a pre-change pointer. */
export function loadable(rec) {
  if (!rec || typeof rec.name !== "string") return false;
  return typeof rec.key === "string" || typeof rec.id === "string";
}

/**
 * THE CHIPS THE MACHINE TOOK, from the `sent` answer's own `uploads` list. Their bytes go now: the transcript
 * holds them, and keeping a copy in this browser would be the draft holding a message that has already gone.
 * A `refused` answer matches nothing here, which is the point - the person may press send again.
 */
export function takenChips(chips, uploads) {
  var took = uploads || [];
  return chips.filter(function (c) {
    return typeof c.id === "string" && took.indexOf(c.id) >= 0;
  });
}

/**
 * WHAT A PASTED FILE LOOKS LIKE, for the chip's own drawing and for nothing else - the first bytes, the same
 * four images the machine takes and a PDF. **THE MACHINE IS STILL THE ONE THAT DECIDES**, at send, and its
 * refusal is the one that is said out loud: this is here only because a chip has to be drawn before any
 * server has been asked, and an `<img>` of a text file would spend its whole life saying "gone".
 */
export function looksOf(bytes) {
  var b = bytes || [];
  var at = function (i) {
    return b[i];
  };
  if (b.length >= 4) {
    // PNG
    if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return "image";
    // JPEG
    if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "image";
    // GIF87a / GIF89a
    if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return "image";
    // %PDF
    if (at(0) === 0x25 && at(1) === 0x50 && at(2) === 0x44 && at(3) === 0x46) return "pdf";
  }
  // WEBP is RIFF....WEBP, so the four bytes that name it are at 8.
  if (
    b.length >= 12 && at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 &&
    at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50
  ) return "image";
  return "";
}
