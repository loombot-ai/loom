// THE CLIENT'S PAGE AS A DOCUMENT: the markup, the style, and the client's bundle INLINED into it.
//
// WHY ONE FILE WITH NOTHING TO FETCH. The same reason the phone's page is one file (`relay/peer_page.ts`):
// a page that fetches its own script is a page that can arrive broken, and this repository already paid for
// that once (tracking:page-dies-silently-when-a-request-fails - a restored iOS tab fetched the module and the
// module never came, so the markup looked perfect and the page said nothing). The client's page is on a
// phone's screen just as often, and it holds a credential: a document with one inline script cannot die of a
// missing file, and it makes no request the relay has to answer.
//
// WHAT IS INLINE HERE AND WHAT IS NOT. The whole client - the DOM half, the transport, the tunnel socket -
// is `relay/peer/client_page.ts`, bundled by `relay/peer/build.ts`. NOTHING ELSE IS: there is no service
// worker (the socket is the push channel and the page's calls are same-origin), no stylesheet and no module
// the browser has to go and get.
//
// WHY THIS MODULE IS NOT A SCRIPT OF ITS OWN, unlike `relay/peer/shell.ts`. That file exists because
// `peer_page.ts` reads a committed bundle and imports the build for its marker, so the writer had to sit
// outside the cycle. This module imports NOTHING - the bundle and the banner come in as arguments - and the
// family is written by ONE command, which is the property worth keeping: an artifact that only sometimes
// gets rebuilt is the one thing a reader cannot tell from a current one.
//
// THE BANNER GOES AFTER THE DOCTYPE, never before it: the service worker's own shim is placed by the same
// rule and a test in `tests/relay_subresources_test.ts` pins it (`withFrameShim`). A comment before the
// doctype would also be a document a browser may parse in quirks mode.

/** The document, with one hole where the banner goes and one where the client's bundle goes. */
const SHELL = `<!doctype html>
<!--LOOM_CLIENT_BANNER-->
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>loom</title>
    <style>
    :root {
      color-scheme: dark light;
      --bg: #11131a;
      --fg: #dde;
      --line: #2a2f3a;
      --dim: #778;
      --you: #8bd;
      --warn: #b95;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #fbfbfd;
        --fg: #1a1d24;
        --line: #d4d7e0;
        --dim: #6b7180;
        --you: #1c5fa8;
        --warn: #8a5a00;
      }
    }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--fg);
      font: 16px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    main {
      max-width: 900px;
      margin: 0 auto;
      padding: 16px 16px 96px;
    }
    h1 {
      font-size: 16px;
      font-weight: normal;
      margin: 0 0 4px;
    }
    h2 {
      font-size: 14px;
      font-weight: normal;
      color: var(--dim);
      margin: 24px 0 8px;
    }
    p {
      margin: 0 0 8px;
    }
    #link,
    #provider,
    #empty {
      color: var(--dim);
      font-size: 14px;
    }
    #lease {
      color: var(--warn);
      border: 1px solid var(--warn);
      border-radius: 6px;
      padding: 8px 12px;
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    li {
      border-bottom: 1px solid var(--line);
      padding: 8px 0;
    }
    li .status {
      color: var(--dim);
      font-size: 12px;
      margin-left: 8px;
    }
    form {
      display: flex;
      gap: 8px;
      margin-top: 16px;
    }
    input {
      flex: 1;
      font: inherit;
      font-size: 14px;
      padding: 6px 8px;
      background: var(--bg);
      color: var(--fg);
      border: 1px solid var(--line);
      border-radius: 6px;
    }
    button {
      font: inherit;
      font-size: 14px;
      padding: 6px 12px;
      background: var(--bg);
      color: var(--you);
      border: 1px solid var(--line);
      border-radius: 6px;
      cursor: pointer;
    }
    button:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    #error {
      color: var(--warn);
      font-size: 14px;
      margin-top: 8px;
    }
    </style>
  </head>
  <body>
    <main>
      <h1>loom</h1>
      <p id="link">connecting...</p>
      <p id="lease" hidden></p>

      <h2>model</h2>
      <p id="provider"></p>

      <h2>sessions</h2>
      <p id="empty" hidden>no sessions yet</p>
      <ul id="sessions"></ul>
      <form id="new">
        <input id="text" type="text" placeholder="what should it do?" autocomplete="off">
        <button id="start" type="submit">start a session</button>
      </form>
      <p id="error" hidden></p>
    </main>
    <script>
/*LOOM_CLIENT_BUNDLE*/
    </script>
  </body>
</html>
`;

/**
 * THE PAGE. One document; the client's own bundle inlined, and nothing else to fetch.
 *
 * A BUNDLE THAT HOLDS A SCRIPT TAG CANNOT GO IN A SCRIPT TAG, and it is refused here rather than shipped:
 * the closing tag inside the bundle would end the inline script early and the rest of the client would
 * arrive as markup. `peer_page.ts` refuses the same way for the phone's page.
 */
export function clientPage(bundle: string, banner: string): string {
  if (bundle.includes("</" + "script")) {
    throw new Error(
      "the client's bundle contains a script tag, which cannot be inlined into a page",
    );
  }
  // A function as each replacement: a bundle full of `$&` must not be read as a replacement pattern.
  return SHELL
    .replace("<!--LOOM_CLIENT_BANNER-->", () => banner)
    .replace("/*LOOM_CLIENT_BUNDLE*/", () => bundle);
}
