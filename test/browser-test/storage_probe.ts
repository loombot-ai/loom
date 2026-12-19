/**
 * CAN A DRAFT LIVE IN `sessionStorage`? Measured in a real Chrome, on the relay's own origin, 2026-10-22.
 *
 * The question the shape of the fix rests on is one NAVIGATION wide: a draft written on the picker is read on
 * the session page, which is the same origin in the same tab — so sessionStorage would carry it IF it survives
 * a navigation. (`localStorage` certainly does; the point of sessionStorage is that it does not leak between
 * tabs, which is what makes a draft the tab's own.)
 *
 * The second question is SIZE. sessionStorage stores STRINGS, a pasted screenshot is bytes, and the machine
 * accepts up to `uploadCap(limits)` per file (`loombot/uploads.ts`: 3,750,000 for an image on the default
 * provider) — so the base64 the page would have to hold is a third larger than the file.
 */
import { evaluate, launchChrome, navigate } from "./lib/cdp.ts";
import { precondition } from "./lib/rig.ts";

const ORIGIN = "https://relay.loombot.ai";
// THE DEPLOYED RELAY IS THE PRECONDITION: no answer from it in 15 s, and there is nothing here to measure.
await fetch(ORIGIN + "/client/", { signal: AbortSignal.timeout(15_000) }).then((r) =>
  r.body?.cancel()
)
  .catch((e) => precondition("the deployed relay " + ORIGIN + " did not answer (" + e + ")"));
const chrome = await launchChrome();
const out: Record<string, unknown> = {};
try {
  // TWO DIFFERENT DOCUMENTS AT THIS ORIGIN, one navigation apart. `/client/` without a lease redirects to
  // `/account`, so the pair used here is the redirect's destination and `/settings`: same origin, same tab,
  // two documents.
  await navigate(chrome, ORIGIN + "/client/", { timeoutMs: 60_000 });
  out.landed = await evaluate<string>(chrome, "location.pathname");
  await evaluate<string>(
    chrome,
    `sessionStorage.setItem("probe", "a draft that has not been sent")`,
  );
  await navigate(chrome, ORIGIN + "/settings", { timeoutMs: 60_000 });
  out.afterMove = {
    path: await evaluate<string>(chrome, "location.pathname"),
    read: await evaluate<string>(chrome, `sessionStorage.getItem("probe")`),
  };
  // AND THE SIZE: the largest string this origin's storage takes, in 1 MB steps.
  out.size = await evaluate<Record<string, unknown>>(
    chrome,
    `(() => {
      const out = {};
      for (const megabytes of [1, 2, 3, 4, 5, 6]) {
        try {
          sessionStorage.setItem("blob", "x".repeat(megabytes * 1024 * 1024));
          out[megabytes + "MB"] = "stored";
        } catch (e) {
          out[megabytes + "MB"] = String(e && e.name);
        }
      }
      sessionStorage.removeItem("blob");
      return out;
    })()`,
  );
  // THE COMPARISON THAT MATTERS FOR BYTES: IndexedDB, which the draft uses today.
  out.indexedDB = await evaluate<string>(
    chrome,
    `new Promise((resolve) => {
      const req = indexedDB.open("probe", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("blobs");
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction("blobs", "readwrite");
        tx.objectStore("blobs").put(new Blob([new Uint8Array(6 * 1024 * 1024)]), "six");
        tx.oncomplete = () => resolve("a 6 MB Blob was stored in IndexedDB");
        tx.onerror = () => resolve("refused: " + String(tx.error));
      };
      req.onerror = () => resolve("no indexedDB: " + String(req.error));
    })`,
  );
  console.log(JSON.stringify(out, null, 2));
} finally {
  await chrome.stop();
  await chrome.removeProfile();
}
