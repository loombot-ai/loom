// The page's markdown DOM OUTPUT and code highlighter, as a fragment of the page script.
//
// It parses nothing: `loom/markdown/parse.js` is the one parser (shared with the TUI and the file viewer).
// The import line below is how this fragment names that dependency; `web_parser_js.ts` strips it at
// assembly time and inlines that same file's source above this fragment, so the page fetches no parser at
// all. What is here turns that parser's tree into DOM nodes, and highlights fenced code.
//
// **textContent only, never innerHTML. This renders MODEL OUTPUT.** That is the reason loom hand-writes a
// renderer instead of using a markdown library, and the reason everything below builds nodes rather than
// markup strings. The rule is repeated at `codeBlock` where it is easiest to break.
//
// A FRAGMENT, not a page: it is interpolated into the page script by `web_page_js.ts` and shares one
// scope with it. One literal, last thing in the file, and inside it no backtick and no dollar-brace (BT
// and NL below are how those characters are written) — so a stray one can only unterminate this file.
export const MARKDOWN_JS = String
  .raw`// ---- Code blocks and syntax highlighting -------------------------------------------------------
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
var NL = String.fromCharCode(10);
var BS = String.fromCharCode(92);

var KEYWORDS = {
  js: ["const","let","var","function","return","if","else","for","while","of","in","new","class","await",
       "async","try","catch","finally","throw","typeof","instanceof","import","export","from","default",
       "null","undefined","true","false","this","extends","super","yield","do","switch","case","break",
       "continue","delete","void"],
  ts: ["interface","type","enum","implements","readonly","public","private","protected","namespace","as",
       "satisfies","declare","abstract","override","keyof","infer","is"],
  py: ["def","class","return","if","elif","else","for","while","in","not","and","or","import","from","as",
       "with","try","except","finally","raise","lambda","None","True","False","pass","break","continue",
       "yield","global","nonlocal","assert","del","async","await"],
  sh: ["if","then","else","elif","fi","for","while","do","done","case","esac","function","return","export",
       "local","echo","cd","set","unset","source","exit"],
  json: ["true","false","null"],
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
function isDigit(ch) { return ch >= "0" && ch <= "9"; }

// code -> [{t: text, c: cssClass}]. A scanner, so precedence is explicit: comments and strings win over
// keywords, which is the whole reason a naive keyword replace mangles code.
function tokenize(code, lang) {
  var sp = langSpec(lang);
  var out = [];
  var i = 0;
  var plain = "";
  function flushPlain() { if (plain.length) { out.push({ t: plain, c: "" }); plain = ""; } }
  function push(text, cls) { flushPlain(); out.push({ t: text, c: cls }); }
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
        if (c2 === BS) { j += 2; continue; }
        if (c2 === ch) { j++; break; }
        j++;
      }
      push(code.substring(i, j), "t-str");
      i = j;
      continue;
    }
    // Numbers, only when they start a word — so the 2 in 'x2' stays part of the identifier.
    if (isDigit(ch) && (i === 0 || !isWordChar(code.charAt(i - 1)))) {
      var k = i;
      while (k < code.length && (isDigit(code.charAt(k)) || code.charAt(k) === "." ||
             code.charAt(k) === "x" || (code.charAt(k) >= "a" && code.charAt(k) <= "f"))) k++;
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
function codeBlock(code, lang) {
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
    if (!tk.c) { el.appendChild(document.createTextNode(tk.t)); continue; }
    var sp2 = document.createElement("span");
    sp2.className = tk.c;
    sp2.textContent = tk.t;
    el.appendChild(sp2);
  }
  pre.appendChild(el);
  return pre;
}

// ---- Markdown: the DOM output of the shared parser ---------------------------------------------
//
// THE PARSER'S SOURCE IS NOT WRITTEN HERE, and it must not be. loom/markdown/parse.js is a real module,
// linted and type-checked, imported directly by the TUI (loom/cli/markdown.ts) and the file viewer
// (loom/library/file-viewer/render.ts), so a markdown bug is still fixed in one file. The import line
// below names it for this fragment; web_parser_js.ts strips that line and inlines the same file's
// source above, so the page needs no request to have a parser. What is left here only turns a tree into
// nodes.
//
// **textContent and createTextNode only.** Every string in the tree is model output; nothing below builds
// markup from it. A link becomes an anchor only for http(s) — anything else (javascript:, data:, a relative
// path) is drawn as its own source text, so the one injection a DOM renderer can still let through is shut.
import { parse } from "/markdown/parse.js";

// Inlines -> nodes. Adjacent text and soft breaks become ONE text node (a break is a newline, kept by the
// page's pre-wrap), so a paragraph reads as the text it was rather than as fragments.
function inlineInto(el, nodes) {
  var lit = "";
  function flush() { if (lit) { el.appendChild(document.createTextNode(lit)); lit = ""; } }
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (n.type === "text") { lit += n.text; continue; }
    if (n.type === "softbreak") { lit += NL; continue; }
    // A PICTURE THE REPLY SHOWS THE HUMAN: drawn from its snapshot when loom took one (loom/shown.ts), and
    // only then. The src is a route on THIS page's origin built from a content-hash name, never the href
    // itself, so model output cannot aim an img at anything. Anything not snapshotted (out of scope, not an
    // image, over the cap) falls through to the literal text below.
    if (n.type === "image" && Object.prototype.hasOwnProperty.call(shownNow, n.href)) {
      flush();
      var pic = document.createElement("img");
      pic.className = "shown";
      pic.src = base + "/shown/" + encodeURIComponent(shownNow[n.href]);
      pic.alt = altText(n.children);
      el.appendChild(pic);
      continue;
    }
    // Otherwise an image is drawn as it was before the shared parser: "!" and then the link inside it (an
    // empty description matched no link, so it stays its source text).
    var bang = n.type === "image" ? "!" : "";
    if (n.type === "image" && !n.children.length) { lit += "![](" + n.href + ")"; continue; }
    if ((n.type === "link" || n.type === "image") && !/^https?:\/\//i.test(n.href)) {
      // Its own text node, as the old renderer drew it; a label with structure keeps that structure.
      lit += bang;
      flush();
      if (n.children.every(function (k) { return k.type === "text"; })) {
        lit = "[" + n.children.map(function (k) { return k.text; }).join("") + "](" + n.href + ")";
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

function blockEl(b) {
  if (b.type === "code") return codeBlock(b.text, b.lang);
  if (b.type === "table") return tableEl(b);
  if (b.type === "rule") return document.createElement("hr");
  if (b.type === "list") {
    var list = document.createElement(b.ordered ? "ol" : "ul");
    list.className = "md";
    // A NUMBER THE MODEL CHOSE IS A REFERENCE, NOT A STYLE (Xiaohu, 2026-10-12). A list written 1. 4. 2. is a
    // deliberate order, and the text around it points at those numbers, so drawing it 1. 2. 3. makes the page
    // point at the wrong item. But a list written ALL 1s is the lazy convention and numbering it is exactly
    // what its writer wanted. So all 1s is left to the browser (which numbers 1..n), and ANY other numbering
    // is kept verbatim with li@value -- which also replaces the start= this used to set, since value on the
    // first item says where the list begins, which was the 2026-10-06 fixs reason.
    // parseInt stops at the marker punctuation, so no regex is needed in this template literal.
    var markers = [];
    var numbered = true;
    var allOne = true;
    for (var k = 0; k < b.items.length; k++) {
      var m = parseInt(b.items[k].marker, 10);
      if (isNaN(m)) {
        numbered = false;
        break;
      }
      markers.push(m);
      if (m !== 1) allOne = false;
    }
    var keep = numbered && !allOne;
    for (var i = 0; i < b.items.length; i++) {
      var li = document.createElement("li");
      if (keep) li.setAttribute("value", String(markers[i]));
      inlineInto(li, b.items[i].children);
      list.appendChild(li);
    }
    return list;
  }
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

// One markdown text -> the block nodes to append. shown is the item's snapshot map, absent for none.
function textNodes(text, shown) {
  shownNow = shown || {};
  var blocks = parse(text).children;
  var out = [];
  for (var i = 0; i < blocks.length; i++) out.push(blockEl(blocks[i]));
  shownNow = {};
  return out;
}`;
