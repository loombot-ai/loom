// THE PAGE'S MARKDOWN DOM OUTPUT AND CODE HIGHLIGHTER, as a MODULE (2026-10-15; it was a fragment
// interpolated into the page's script by `client/conversation.js`).
//
// **IT PARSES NOTHING.** `../loom/markdown/parse.js` is the one parser -- the CLI, the file viewer and
// this page all import the same file, so a markdown bug is still fixed in one place -- and the import
// below is a REAL import now: the bundler inlines it, where `web_parser_js.ts` used to read that file,
// strip its export keywords and paste it into a template literal. What is left here turns the parser's
// tree into DOM nodes and highlights fenced code.
//
// **textContent only, never innerHTML. This renders MODEL OUTPUT.** That is why loom hand-writes a
// renderer instead of using a markdown library, and why everything below builds nodes rather than markup
// strings. The rule is repeated at `codeBlock`, where it is easiest to break.
//
// **ONE DOOR, AND ONLY THE RENDERER'S PRODUCT WALKS IT.** Mathematics is the one thing a textContent
// renderer cannot draw -- typesetting is a library's job -- so a math node carries the LaTeX OUR PARSER
// delimited, `mathInto` below hands THAT STRING to KaTeX, and what reaches the DOM is KATEX'S OWN OUTPUT:
// with `output: "mathml"` the browser renders it itself, and it arrives through `DOMParser` -- an INERT
// document, no script run and no resource loaded -- and never through innerHTML. The library is a FILE OF
// ITS OWN that the document loads ahead of this script (`loomd/web_katex_js.ts`); `katex.js` is where
// that name is read, and the import below is what makes the dependency visible to the bundler and to
// `loomd/page_script_names.ts`.
// deno-lint-ignore-file no-var no-inner-declarations
// (client/README.md: why these two are off here, and why every other rule is on.)
import { parse } from "../loom/markdown/parse.js";
import { katexLib } from "./katex.js";
import { contentBase } from "./panel.js";
import { assetUrl } from "./platform.js";

// ---- Code blocks and syntax highlighting -------------------------------------------------------
//
// NO REGEX, NO BACKTICKS, NO BACKSLASH ESCAPES anywhere below. This whole page is a Deno template
// literal, so every one of those needs a second layer of escaping, and getting it wrong does not fail
// loudly: the file's own note above records a backslash escape turning into a line COMMENT and eating
// the next statement, reported by the browser two lines away from the real fault. A hand-written scanner
// costs more lines than a regex and cannot be broken by the layer it is embedded in.
//
// Characters that cannot be typed safely here are built with fromCharCode: 96 backtick, 10 newline,
// 92 backslash.
var BT = String.fromCharCode(96);
export var NL = String.fromCharCode(10);
var BS = String.fromCharCode(92);

var KEYWORDS = {
  js: [
    "const",
    "let",
    "var",
    "function",
    "return",
    "if",
    "else",
    "for",
    "while",
    "of",
    "in",
    "new",
    "class",
    "await",
    "async",
    "try",
    "catch",
    "finally",
    "throw",
    "typeof",
    "instanceof",
    "import",
    "export",
    "from",
    "default",
    "null",
    "undefined",
    "true",
    "false",
    "this",
    "extends",
    "super",
    "yield",
    "do",
    "switch",
    "case",
    "break",
    "continue",
    "delete",
    "void",
  ],
  ts: [
    "interface",
    "type",
    "enum",
    "implements",
    "readonly",
    "public",
    "private",
    "protected",
    "namespace",
    "as",
    "satisfies",
    "declare",
    "abstract",
    "override",
    "keyof",
    "infer",
    "is",
  ],
  py: [
    "def",
    "class",
    "return",
    "if",
    "elif",
    "else",
    "for",
    "while",
    "in",
    "not",
    "and",
    "or",
    "import",
    "from",
    "as",
    "with",
    "try",
    "except",
    "finally",
    "raise",
    "lambda",
    "None",
    "True",
    "False",
    "pass",
    "break",
    "continue",
    "yield",
    "global",
    "nonlocal",
    "assert",
    "del",
    "async",
    "await",
  ],
  sh: [
    "if",
    "then",
    "else",
    "elif",
    "fi",
    "for",
    "while",
    "do",
    "done",
    "case",
    "esac",
    "function",
    "return",
    "export",
    "local",
    "echo",
    "cd",
    "set",
    "unset",
    "source",
    "exit",
  ],
  json: ["true", "false", "null"],
};

// One language name -> its keyword list and its comment style. Unknown languages still get strings and
// numbers, which is most of the value and never wrong.
function langSpec(lang) {
  var l = (lang || "").toLowerCase();
  if (l === "js" || l === "javascript" || l === "jsx" || l === "mjs") {
    return { kw: KEYWORDS.js, line: "//", block: true };
  }
  if (l === "ts" || l === "typescript" || l === "tsx") {
    return { kw: KEYWORDS.js.concat(KEYWORDS.ts), line: "//", block: true };
  }
  if (l === "py" || l === "python") return { kw: KEYWORDS.py, line: "#", block: false };
  if (l === "sh" || l === "bash" || l === "shell" || l === "zsh" || l === "console") {
    return { kw: KEYWORDS.sh, line: "#", block: false };
  }
  if (l === "json") return { kw: KEYWORDS.json, line: "", block: false };
  if (l === "diff") return { kw: [], line: "", block: false, diff: true };
  return { kw: [], line: "#", block: false };
}

function isWordChar(ch) {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9") ||
    ch === "_" || ch === "$";
}
function isDigit(ch) {
  return ch >= "0" && ch <= "9";
}

// code -> [{t: text, c: cssClass}]. A scanner, so precedence is explicit: comments and strings win over
// keywords, which is the whole reason a naive keyword replace mangles code.
function tokenize(code, lang) {
  var sp = langSpec(lang);
  var out = [];
  var i = 0;
  var plain = "";
  function flushPlain() {
    if (plain.length) {
      out.push({ t: plain, c: "" });
      plain = "";
    }
  }
  function push(text, cls) {
    flushPlain();
    out.push({ t: text, c: cls });
  }
  while (i < code.length) {
    var ch = code.charAt(i);
    var two = code.substr(i, 2);
    // Line comment.
    if (sp.line && code.substr(i, sp.line.length) === sp.line) {
      var e = code.indexOf(NL, i);
      if (e < 0) e = code.length;
      push(code.substring(i, e), "t-com");
      i = e;
      continue;
    }
    // Block comment, C style only.
    if (sp.block && two === "/*") {
      var b = code.indexOf("*/", i + 2);
      var stop = b < 0 ? code.length : b + 2;
      push(code.substring(i, stop), "t-com");
      i = stop;
      continue;
    }
    // Strings, including template literals. A backslash escapes the next character, which is why this
    // cannot be a simple indexOf for the closing quote.
    if (ch === '"' || ch === "'" || ch === BT) {
      var j = i + 1;
      while (j < code.length) {
        var c2 = code.charAt(j);
        if (c2 === BS) {
          j += 2;
          continue;
        }
        if (c2 === ch) {
          j++;
          break;
        }
        j++;
      }
      push(code.substring(i, j), "t-str");
      i = j;
      continue;
    }
    // Numbers, only when they start a word — so the 2 in 'x2' stays part of the identifier.
    if (isDigit(ch) && (i === 0 || !isWordChar(code.charAt(i - 1)))) {
      var k = i;
      while (
        k < code.length && (isDigit(code.charAt(k)) || code.charAt(k) === "." ||
          code.charAt(k) === "x" || (code.charAt(k) >= "a" && code.charAt(k) <= "f"))
      ) k++;
      push(code.substring(i, k), "t-num");
      i = k;
      continue;
    }
    // Words: a keyword, a call, or plain.
    if (isWordChar(ch)) {
      var w = i;
      while (w < code.length && isWordChar(code.charAt(w))) w++;
      var word = code.substring(i, w);
      var isCall = code.charAt(w) === "(";
      if (sp.kw.indexOf(word) >= 0) push(word, "t-kw");
      else if (isCall) push(word, "t-fn");
      else plain += word;
      i = w;
      continue;
    }
    plain += ch;
    i++;
  }
  flushPlain();
  return out;
}

// Tokens -> DOM. **textContent only, never innerHTML**: this renders MODEL OUTPUT, so building markup
// from it as a string is an injection waiting to happen. Spans carry the colour and the text stays data.
// THE ONE EXCEPTION IS MATH, below: there the DOM is handed KATEX'S OWN OUTPUT, and never model text.
function codeBlock(code, lang) {
  // A FENCE THAT ASKS FOR MATH. Here rather than in the parser on purpose: a math fence IS a code block
  // to the two outputs that cannot typeset (the CLI and the file viewer draw its source, as they always
  // did), and only this output can do something better with it. The math fence is the one way to write
  // a display formula that cannot be confused with anything else, so it is worth these lines.
  //
  // AND WHEN THERE IS NOTHING TO TYPESET WITH, IT FALLS THROUGH TO THE CODE BLOCK BELOW -- which is
  // exactly what a math fence was before any of this existed, lang chip and all. This fall-through is the
  // degradation story of the whole feature in four lines: the library changes how a formula is DRAWN, it
  // is never what makes what was written survive.
  if (lang === "math") {
    var math = mathEl("div", code.trim(), true);
    if (math) return math;
  }
  var pre = document.createElement("pre");
  pre.className = "code";
  if (lang) {
    var tag = document.createElement("span");
    tag.className = "lang";
    tag.textContent = lang;
    pre.appendChild(tag);
  }
  var el = document.createElement("code");
  var toks = tokenize(code, lang);
  for (var n = 0; n < toks.length; n++) {
    var tk = toks[n];
    if (!tk.c) {
      el.appendChild(document.createTextNode(tk.t));
      continue;
    }
    var sp2 = document.createElement("span");
    sp2.className = tk.c;
    sp2.textContent = tk.t;
    el.appendChild(sp2);
  }
  pre.appendChild(el);
  return pre;
}

// ---- Mathematics: the ONE door markup comes through ---------------------------------------------
//
// THE IRON RULE ABOVE HAS EXACTLY ONE EXCEPTION, and this is it: what walks through the door is THE
// RENDERING LIBRARY'S OUTPUT for a span OUR PARSER delimited -- never model text. The LaTeX a model wrote
// is DATA, handed to KaTeX as a string, and what comes back is KaTeX's own MathML. innerHTML is still not
// used anywhere in this file.
//
// MATHML, AND THAT IS THE POINT OF THE OPTION: the browser renders MathML itself, so the page pulls no
// KaTeX font and no KaTeX stylesheet -- nothing but the script is vendored, cached or fetched, which is
// what a phone reading through the relay needs. The string reaches the DOM through DOMParser, which builds
// an INERT document (no script in it runs, no resource in it loads), and its children are then adopted by
// a node of this document.
//
// Each option is KaTeX's own and each is here for a reason: trust stays at its default of false, so a link
// or a url written in model LaTeX cannot become an anchor; maxSize (in multiples of the surrounding font
// size) keeps a formula from being drawn taller than any screen; throwOnError: false turns a formula KaTeX
// cannot read into the source text in its own error colour, which is what a reader wants to SEE rather
// than a blank where a formula was.
function mathInto(el, latex, display) {
  var html;
  try {
    html = katexLib.renderToString(latex, {
      displayMode: display,
      output: "mathml",
      throwOnError: false,
      maxSize: 10,
      trust: false,
    });
  } catch {
    // TWO DIFFERENT FAILURES ARRIVE HERE, AND BOTH MEAN THE SAME THING: there is no typesetting to be had.
    //
    // THE LIBRARY IS NOT THERE AT ALL. katex is a name the inlined bundle declares (web_katex_js.ts), so
    // the line above is a REFERENCE ERROR -- not a ParseError, which is all throwOnError ever answers -- in
    // the one state this catch is really for: a page whose KaTeX did not arrive. That cannot happen while
    // the bundle is in the page's own bytes, and it is exactly what a browser is in the day the library is
    // split out into a second request that 404s, times out, or is blocked. NOTHING BELOW ASSUMES THE
    // LIBRARY IS PRESENT, which is what makes that split a decision about bytes and not about behaviour.
    //
    // OR THE LIBRARY THREW SOMETHING throwOnError DOES NOT COVER: it answers every formula KaTeX cannot
    // READ, but nesting a formula thousands deep exhausts the stack inside KaTeX, and a RangeError is not
    // a ParseError.
    //
    // FALSE IS THE ANSWER TO BOTH -- an exception out of here would take the rest of the message with it --
    // and the SOURCE is the CALLER's to draw, because the caller is the one that knows what the source WAS.
    return false;
  }
  var body = new DOMParser().parseFromString(html, "text/html").body;
  // MOVED, one at a time: appendChild adopts a node from another document, which is how the library's
  // output becomes part of this one. The list is COPIED first -- childNodes is live in a browser, so a
  // loop over it would be chasing the collection it is emptying.
  var kids = Array.prototype.slice.call(body.childNodes);
  for (var k = 0; k < kids.length; k++) el.appendChild(kids[k]);
  return true;
}

// One formula as the node it becomes, or NULL when there is nothing to typeset with. An INLINE one is a
// span inside the text it sits in; a DISPLAY one is its own block; the ONLY difference between them is the
// tag the caller asks for. WHAT TO DRAW INSTEAD IS THE CALLER's, not this function's: the two call sites
// are the only places that know what was written -- the parser's raw slice, delimiters and all, for
// delimited math, and the ordinary code block for a fence (see codeBlock above).
function mathEl(tag, latex, display) {
  var el2 = document.createElement(tag);
  el2.className = display ? "math display" : "math";
  return mathInto(el2, latex, display) ? el2 : null;
}

// ---- Markdown: the DOM output of the shared parser ---------------------------------------------
//
// THE PARSER'S SOURCE IS NOT WRITTEN HERE, and it must not be. loom/markdown/parse.js is a real module,
// linted and type-checked, imported directly by the TUI (loom/cli/markdown.ts) and the file viewer
// (loom/library/file-viewer/render.ts), so a markdown bug is still fixed in one file. THE IMPORT LINE BELOW
// IS THE WHOLE OF IT: the bundler carries that module's source in with this one, so the page needs no
// request to have a parser and there is no second copy to keep in step. What is left here only turns a tree
// into nodes.
//
// **textContent and createTextNode only.** Every string in the tree is model output; nothing below builds
// markup from it. A link becomes an anchor only for http(s) — anything else (javascript:, data:, a relative
// path) is drawn as its own source text, so the one injection a DOM renderer can still let through is shut.
// (THE PARSER IS IMPORTED ONCE, at the top: a second binding of the same name is a SyntaxError in a real
// module, and esbuild only tolerated it while this file was spelled `.ts`.)

// Inlines -> nodes. Adjacent text and soft breaks become ONE text node (a break is a newline, kept by the
// page's pre-wrap), so a paragraph reads as the text it was rather than as fragments.
function inlineInto(el, nodes) {
  var lit = "";
  function flush() {
    if (lit) {
      el.appendChild(document.createTextNode(lit));
      lit = "";
    }
  }
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (n.type === "text") {
      lit += n.text;
      continue;
    }
    if (n.type === "softbreak") {
      lit += NL;
      continue;
    }
    // THE ONE PLACE MODEL OUTPUT LEAVES THIS LOOP AS MARKUP, and it leaves as the LIBRARY'S markup and not
    // as its own: n.text is the LaTeX the parser delimited, and mathEl is what hands it to KaTeX.
    //
    // NO LIBRARY (OR A FORMULA IT THREW ON): n.raw, the source slice WITH its delimiters, which is one
    // more time what this page drew before any of this existed. Never an empty span -- a formula that
    // cannot be typeset must still be READABLE, and the reader is the one who can see what was meant.
    if (n.type === "math") {
      flush();
      var m = mathEl("span", n.text, n.display);
      el.appendChild(m || document.createTextNode(n.raw));
      continue;
    }
    // A PICTURE THE REPLY SHOWS THE HUMAN: drawn from its snapshot when loom took one (loom/shown.ts), and
    // only then. The src is a route on THIS page's origin built from a content-hash name, never the href
    // itself, so model output cannot aim an img at anything. Anything not snapshotted (out of scope, not an
    // image, over the cap) falls through to the literal text below.
    if (n.type === "image" && Object.prototype.hasOwnProperty.call(shownNow, n.href)) {
      flush();
      var pic = document.createElement("img");
      pic.className = "shown";
      // THE PICTURE IS ASKED FOR THROUGH THE PLATFORM: WHERE it is depends on the home - on the machine
      // this is a path loomd serves itself, and through the relay the same path is one the relay does NOT
      // have, so the bytes have to come down the tunnel (platform.relay.js assetUrl). A blank goes in
      // first, so no browser request is ever made for the un-mapped path (measured 2026-10-18: it 404ed
      // at the relay, and the log said so).
      pic.src = BLANK_PIXEL;
      shownUrl(shownNow[n.href]).then(function (u) {
        pic.src = u;
      });
      // **A PICTURE WHOSE BYTES DID NOT COME IS SAID, NOT LEFT AS A BROKEN GLYPH** (2026-10-24, card
      // t20261023-235935-762c). `platform.relay.js` `assetUrl` answers `data:,` when the machine's bytes could
      // not be fetched, and that is deliberate: it makes this <img> fire `error` so that the caller draws the
      // sentence. This renderer had NO such handler, so a reply's picture that failed over the relay was an
      // empty box with a question mark in it - the one thing a person cannot read.
      pic.onerror = function () {
        var note = document.createElement("span");
        note.className = "picgone";
        note.appendChild(
          document.createTextNode(
            "(a picture here is not shown: it could not be fetched from the machine)",
          ),
        );
        // THE SAME TWO HOLES AS THE TRANSCRIPT'S BLOCK PICTURE, for the same reasons: the real parent first,
        // and `el` when a rig's DOM does not answer `parentNode`.
        var holder = pic.parentNode || el;
        try {
          holder.replaceChild(note, pic);
        } catch (_) {
          try {
            el.replaceChild(note, pic);
          } catch (_) { /* a re-render got there first */ }
        }
      };
      pic.alt = altText(n.children);
      el.appendChild(pic);
      continue;
    }
    // Otherwise an image is drawn as it was before the shared parser: "!" and then the link inside it (an
    // empty description matched no link, so it stays its source text).
    var bang = n.type === "image" ? "!" : "";
    if (n.type === "image" && !n.children.length) {
      lit += "![](" + n.href + ")";
      continue;
    }
    if ((n.type === "link" || n.type === "image") && !/^https?:\/\//i.test(n.href)) {
      // Its own text node, as the old renderer drew it; a label with structure keeps that structure.
      lit += bang;
      flush();
      if (
        n.children.every(function (k) {
          return k.type === "text";
        })
      ) {
        lit = "[" + n.children.map(function (k) {
          return k.text;
        }).join("") + "](" + n.href + ")";
        flush();
        continue;
      }
      lit += "[";
      flush();
      inlineInto(el, n.children);
      lit += "](" + n.href + ")";
      flush();
      continue;
    }
    lit += bang;
    flush();
    if (n.type === "code") {
      var c = document.createElement("code");
      c.className = "inline";
      c.textContent = n.text;
      el.appendChild(c);
    } else if (n.type === "link" || n.type === "image") {
      var a = document.createElement("a");
      a.href = n.href;
      a.target = "_blank";
      a.rel = "noreferrer noopener";
      inlineInto(a, n.children);
      el.appendChild(a);
    } else {
      var w = document.createElement(n.type === "strike" ? "s" : n.type);
      inlineInto(w, n.children);
      el.appendChild(w);
    }
  }
  flush();
}

function tableEl(b) {
  // IN A SCROLL CONTAINER OF ITS OWN, so a table wider than the transcript scrolls instead of being
  // squeezed: the wrapper carries the width cap and the scrollbar, the table keeps the width its columns
  // ask for (.tablewrap and table.md in web_shell_css.ts say why the two cannot be one element). The
  // wrapper is the node the item gets; the table is still a real table inside it, and a narrow one still
  // fills the column.
  var wrap = document.createElement("div");
  wrap.className = "tablewrap";
  var tbl = document.createElement("table");
  tbl.className = "md";
  var rows = [b.head].concat(b.rows);
  for (var r = 0; r < rows.length; r++) {
    var tr = document.createElement("tr");
    for (var c = 0; c < rows[r].length; c++) {
      var cell = document.createElement(r === 0 ? "th" : "td");
      if (b.align[c]) cell.style.textAlign = b.align[c];
      inlineInto(cell, rows[r][c]);
      tr.appendChild(cell);
    }
    tbl.appendChild(tr);
  }
  wrap.appendChild(tbl);
  return wrap;
}

/**
 * A LIST, AND EVERY LIST INSIDE IT. The parser is the one place indentation becomes depth (`nestItems` in
 * loom/markdown/parse.js), so an item's `items` are a list of the same kind appended INSIDE its `<li>` --
 * and that nesting is the whole of what indents it, because the browser's own `ol { padding-left: 40px }`
 * gives each level another step. **Never compare indents here**: two renderers that each did is exactly
 * what flattened a three-level document into seventeen siblings.
 *
 * THE NUMBERING RULE IS PER LEVEL. A NUMBER THE MODEL CHOSE IS A REFERENCE, NOT A STYLE (Xiaohu,
 * 2026-10-12). A list written 1. 4. 2. is a deliberate order, and the text around it points at those
 * numbers, so drawing it 1. 2. 3. makes the page point at the wrong item. But a list written ALL 1s is the
 * lazy convention and numbering it is exactly what its writer wanted: so all 1s is left to the browser
 * (which numbers 1..n), and ANY other numbering is kept verbatim with li@value -- value on the first item
 * says where the list begins, which is the whole of what a start= would have said (the 2026-10-06 fix).
 * Each nested level is its own list, so four `1.`s written under a parent number 1..4 THERE, instead of
 * continuing the outer count -- which is exactly what their author meant by all 1s.
 *
 * parseInt stops at the marker punctuation, so no regex is needed in this template literal.
 */
function listEl(items, ordered) {
  var list = document.createElement(ordered ? "ol" : "ul");
  list.className = "md";
  var markers = [];
  var numbered = true;
  var allOne = true;
  for (var k = 0; k < items.length; k++) {
    var m = parseInt(items[k].marker, 10);
    if (isNaN(m)) {
      numbered = false;
      break;
    }
    markers.push(m);
    if (m !== 1) allOne = false;
  }
  var keep = numbered && !allOne;
  for (var i = 0; i < items.length; i++) {
    var li = document.createElement("li");
    if (keep) li.setAttribute("value", String(markers[i]));
    inlineInto(li, items[i].children);
    if (items[i].items) li.appendChild(listEl(items[i].items, ordered));
    list.appendChild(li);
  }
  return list;
}

function blockEl(b) {
  if (b.type === "code") return codeBlock(b.text, b.lang);
  if (b.type === "table") return tableEl(b);
  if (b.type === "rule") return document.createElement("hr");
  if (b.type === "list") return listEl(b.items, b.ordered);
  var el;
  if (b.type === "heading") {
    el = document.createElement("h" + b.level);
    el.className = "md";
  } else if (b.type === "quote") {
    el = document.createElement("blockquote");
  } else {
    el = document.createElement("div");
    el.className = "para";
  }
  inlineInto(el, b.children);
  return el;
}

// An image's description as plain text, for alt.
function altText(nodes) {
  var s = "";
  for (var i = 0; i < nodes.length; i++) {
    if (nodes[i].children) s += altText(nodes[i].children);
    else if (nodes[i].type === "softbreak") s += " ";
    else s += nodes[i].text || "";
  }
  return s;
}

// The snapshots of the reply being drawn, {href: name} -- set by textNodes for one walk, read by inlineInto.
var shownNow = {};

/**
 * THE ONE RESOLVER FOR A SNAPSHOT'S BYTES, and it is exported because TWO renderers draw the same picture
 * now: a reply's `![alt](path)` here, and an image BLOCK in the transcript (`conversation.js`) -- which
 * used to carry the bytes inline and now carries this same content-hash name
 * (card t20261023-035736-5d77). One function so the two cannot disagree about where a picture lives, and
 * so the platform's answer (on the machine the path is loomd's own; through the relay the bytes come down
 * the tunnel, `platform.relay.js` `assetUrl`) is asked in one place.
 */
export function shownUrl(name) {
  return assetUrl(contentBase() + "/shown/" + encodeURIComponent(name));
}

/** A 1x1 transparent GIF: what a picture is drawn as until its bytes arrive. */
export var BLANK_PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

// One markdown text -> the block nodes to append. shown is the item's snapshot map, absent for none.
export function textNodes(text, shown) {
  shownNow = shown || {};
  var blocks = parse(text).children;
  var out = [];
  for (var i = 0; i < blocks.length; i++) out.push(blockEl(blocks[i]));
  shownNow = {};
  return out;
}
