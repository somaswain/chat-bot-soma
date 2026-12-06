/* Minimal, safe Markdown renderer.
 * Builds DOM nodes with createElement/createTextNode only. It never uses
 * innerHTML, so model output cannot inject markup or script. Links are limited
 * to http(s) URLs. Exposes window.renderMarkdown(text) -> DocumentFragment.
 */
(function () {
  "use strict";

  var LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  var HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
  var HR_RE = /^\s*([-*_])(\s*\1){2,}\s*$/;
  var FENCE_RE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
  var TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  var INLINE_RE = new RegExp(
    [
      "(`+)([\\s\\S]*?[^`])\\1(?!`)",                       // 1,2 inline code
      "\\*\\*([\\s\\S]+?)\\*\\*",                            // 3 bold
      "__([\\s\\S]+?)__",                                     // 4 bold
      "~~([\\s\\S]+?)~~",                                     // 5 strike
      "\\*([^\\s*](?:[\\s\\S]*?[^\\s*])?)\\*",               // 6 italic
      "\\[([^\\]]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)",        // 7,8 link
      "(https?:\\/\\/[^\\s<]+[^\\s<.,;:!?)\\]'\"])"          // 9 bare url
    ].join("|"),
    "g"
  );

  function el(tag, parent, text) {
    var e = document.createElement(tag);
    if (text) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }

  function safeLink(parent, href, label) {
    var url;
    try { url = new URL(href); } catch (e) { parent.appendChild(document.createTextNode(label)); return; }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      parent.appendChild(document.createTextNode(label));
      return;
    }
    var a = el("a", parent);
    a.href = url.href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    if (label === href) a.textContent = label; else inline(a, label);
  }

  function inline(parent, text) {
    var last = 0, m;
    // Fresh regex per call: inline() recurses, and a shared /g regex would lose its position.
    var re = new RegExp(INLINE_RE.source, "g");
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      if (m[2] !== undefined) el("code", parent, m[2].trim());
      else if (m[3] !== undefined) inline(el("strong", parent), m[3]);
      else if (m[4] !== undefined) inline(el("strong", parent), m[4]);
      else if (m[5] !== undefined) inline(el("del", parent), m[5]);
      else if (m[6] !== undefined) inline(el("em", parent), m[6]);
      else if (m[7] !== undefined) safeLink(parent, m[8], m[7]);
      else if (m[9] !== undefined) safeLink(parent, m[9], m[9]);
      last = m.index + m[0].length;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }

  function inlineWithBreaks(parent, lines) {
    lines.forEach(function (line, i) {
      if (i > 0) parent.appendChild(document.createElement("br"));
      inline(parent, line.replace(/\s+$/, ""));
    });
  }

  function splitRow(line) {
    var s = line.trim();
    if (s.charAt(0) === "|") s = s.slice(1);
    if (s.charAt(s.length - 1) === "|") s = s.slice(0, -1);
    return s.split("|").map(function (c) { return c.trim(); });
  }

  function alignOf(cell) {
    var l = cell.charAt(0) === ":", r = cell.charAt(cell.length - 1) === ":";
    return l && r ? "center" : r ? "right" : l ? "left" : "";
  }

  function codeBlock(parent, lang, codeLines) {
    var wrap = el("div", parent);
    wrap.className = "code-block";
    var head = el("div", wrap);
    head.className = "code-head";
    el("span", head, lang || "code");
    var btn = el("button", head, "Copy");
    btn.type = "button";
    var code = codeLines.join("\n");
    btn.addEventListener("click", function () {
      if (!navigator.clipboard) return;
      navigator.clipboard.writeText(code).then(function () {
        btn.textContent = "Copied";
        setTimeout(function () { btn.textContent = "Copy"; }, 1500);
      });
    });
    var pre = el("pre", wrap);
    el("code", pre, code);
  }

  function parseList(lines, i, parent) {
    var first = lines[i].match(LIST_RE);
    var base = first[1].length;
    var ordered = /\d/.test(first[2].charAt(0));
    var list = el(ordered ? "ol" : "ul", parent);
    if (ordered) {
      var start = parseInt(first[2], 10);
      if (start !== 1) list.setAttribute("start", String(start));
    }
    while (i < lines.length) {
      var mm = lines[i].match(LIST_RE);
      if (!mm || mm[1].length !== base || /\d/.test(mm[2].charAt(0)) !== ordered) break;
      var li = el("li", list);
      var textLines = [mm[3]];
      i++;
      var nested = [];
      while (i < lines.length) {
        var l2 = lines[i];
        if (l2.trim() === "") {
          var j = i;
          while (j < lines.length && lines[j].trim() === "") j++;
          var nx = j < lines.length ? lines[j].match(LIST_RE) : null;
          if (nx && nx[1].length >= base) { i = j; continue; }
          break;
        }
        var n2 = l2.match(LIST_RE);
        if (n2 && n2[1].length > base) { nested.push(i); i = parseListInto(lines, i, li); continue; }
        if (n2) break;
        if (/^\s+/.test(l2) && l2.match(/^\s*/)[0].length > base) { textLines.push(l2.trim()); i++; continue; }
        break;
      }
      var holder = document.createDocumentFragment();
      inlineWithBreaks(holder, textLines);
      li.insertBefore(holder, li.firstChild);
    }
    return i;
  }

  function parseListInto(lines, i, li) { return parseList(lines, i, li); }

  function isBlockStart(lines, i) {
    var l = lines[i];
    return FENCE_RE.test(l) || HEADING_RE.test(l) || HR_RE.test(l) || LIST_RE.test(l) ||
      /^\s*>/.test(l) ||
      (l.indexOf("|") !== -1 && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]) && lines[i + 1].indexOf("-") !== -1);
  }

  function blocks(parent, lines) {
    var i = 0, m;
    while (i < lines.length) {
      var line = lines[i];
      if (line.trim() === "") { i++; continue; }

      if ((m = line.match(FENCE_RE))) {
        var fence = m[1], lang = m[2], buf = [];
        i++;
        while (i < lines.length && lines[i].trim().indexOf(fence) !== 0) { buf.push(lines[i]); i++; }
        i++; // closing fence (or end of input while streaming/unclosed)
        codeBlock(parent, lang, buf);
        continue;
      }
      if ((m = line.match(HEADING_RE))) {
        inline(el("h" + m[1].length, parent), m[2]);
        i++;
        continue;
      }
      if (HR_RE.test(line)) { el("hr", parent); i++; continue; }

      if (/^\s*>/.test(line)) {
        var q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, "")); i++; }
        blocks(el("blockquote", parent), q);
        continue;
      }
      if (line.indexOf("|") !== -1 && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]) && lines[i + 1].indexOf("-") !== -1) {
        var heads = splitRow(line), aligns = splitRow(lines[i + 1]).map(alignOf);
        var wrap = el("div", parent);
        wrap.className = "table-wrap";
        var table = el("table", wrap);
        var tr = el("tr", el("thead", table));
        heads.forEach(function (h, k) {
          var th = el("th", tr);
          if (aligns[k]) th.style.textAlign = aligns[k];
          inline(th, h);
        });
        var tbody = el("tbody", table);
        i += 2;
        while (i < lines.length && lines[i].trim() !== "" && lines[i].indexOf("|") !== -1) {
          var cells = splitRow(lines[i]);
          var row = el("tr", tbody);
          for (var k = 0; k < heads.length; k++) {
            var td = el("td", row);
            if (aligns[k]) td.style.textAlign = aligns[k];
            inline(td, cells[k] || "");
          }
          i++;
        }
        continue;
      }
      if (LIST_RE.test(line)) { i = parseList(lines, i, parent); continue; }

      var para = [];
      while (i < lines.length && lines[i].trim() !== "" && (para.length === 0 || !isBlockStart(lines, i))) {
        para.push(lines[i]);
        i++;
      }
      inlineWithBreaks(el("p", parent), para);
    }
  }

  window.renderMarkdown = function (text) {
    var frag = document.createDocumentFragment();
    blocks(frag, String(text).replace(/\r\n?/g, "\n").split("\n"));
    return frag;
  };
})();
