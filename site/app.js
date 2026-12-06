(function () {
  "use strict";
  var MAX_CHARS = 4000, MAX_IMAGES = 3, MAX_IMAGE_BYTES = 1048576, MAX_DIM = 1568, MAX_MESSAGES = 20;
  var ALLOWED = ["image/jpeg", "image/png", "image/gif", "image/webp"];

  function validateMessage(text) {
    return typeof text === "string" && text.length >= 1 && text.length <= MAX_CHARS && /\S/.test(text);
  }

  function isHttpsUrl(value) {
    try {
      var u = new URL(value);
      return u.protocol === "https:" && u.hostname.length > 0;
    } catch (e) { return false; }
  }

  function computeTargetSize(w, h, max) {
    max = max || MAX_DIM;
    var longest = Math.max(w, h);
    if (longest <= max) return { w: w, h: h };
    var s = max / longest;
    return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
  }

  if (typeof window !== "undefined") {
    window.ChatHelpers = { validateMessage: validateMessage, isHttpsUrl: isHttpsUrl, computeTargetSize: computeTargetSize };
  }
  if (typeof document === "undefined" || !document.getElementById("form")) return;

  var $ = function (id) { return document.getElementById(id); };
  var apiUrl = (window.CHAT_CONFIG && window.CHAT_CONFIG.apiUrl) || "";
  var history = [];      // [{role, content}] text only
  var attachments = [];  // [{file, url}]
  var pending = false;

  function setStatus(msg) { $("status").textContent = msg || ""; }
  function refreshControls() {
    $("send").disabled = pending || !isHttpsUrl(apiUrl);
    $("loader").hidden = !pending;
    if (pending) $("messages").scrollTop = $("messages").scrollHeight;
    $("privacy").hidden = attachments.length === 0;
  }

  function renderThumbs() {
    var box = $("thumbs");
    box.textContent = "";
    attachments.forEach(function (a, i) {
      var wrap = document.createElement("div");
      wrap.className = "thumb";
      var img = document.createElement("img");
      img.src = a.url;
      img.alt = "";
      var rm = document.createElement("button");
      rm.type = "button";
      rm.textContent = "\u00d7";
      rm.setAttribute("aria-label", "Remove image");
      rm.addEventListener("click", function () {
        URL.revokeObjectURL(a.url);
        attachments.splice(i, 1);
        renderThumbs();
      });
      wrap.appendChild(img);
      wrap.appendChild(rm);
      box.appendChild(wrap);
    });
    refreshControls();
  }

  $("file").addEventListener("change", function (ev) {
    var files = Array.prototype.slice.call(ev.target.files);
    ev.target.value = "";
    setStatus("");
    files.forEach(function (f) {
      if (ALLOWED.indexOf(f.type) === -1 || attachments.length >= MAX_IMAGES) {
        setStatus("Up to " + MAX_IMAGES + " images; allowed types: JPEG, PNG, GIF, WebP.");
        return;
      }
      attachments.push({ file: f, url: URL.createObjectURL(f) });
    });
    renderThumbs();
  });

  function addMessage(role, text, urls) {
    var div = document.createElement("div");
    div.className = "msg " + role;
    (urls || []).forEach(function (u) {
      var img = document.createElement("img");
      img.src = u;
      img.alt = "";
      div.appendChild(img);
    });
    if (role === "assistant" && window.renderMarkdown) {
      // Safe renderer: builds DOM nodes only, never innerHTML.
      var md = document.createElement("div");
      md.className = "md";
      md.appendChild(window.renderMarkdown(text));
      div.appendChild(md);
    } else {
      var span = document.createElement("span");
      span.textContent = text;
      div.appendChild(span);
    }
    var empty = $("empty");
    if (empty) empty.hidden = true;
    var list = $("messages");
    list.appendChild(div);
    img_scroll(list, div);
    return div;
  }

  function img_scroll(list, div) {
    var down = function () { list.scrollTop = list.scrollHeight; };
    down();
    Array.prototype.forEach.call(div.querySelectorAll("img"), function (im) {
      im.addEventListener("load", down);
    });
  }

  function autoGrow() {
    var t = $("input");
    t.style.height = "auto";
    t.style.height = Math.min(t.scrollHeight, 160) + "px";
  }
  $("input").addEventListener("input", autoGrow);
  $("input").addEventListener("keydown", function (ev) {
    // Enter sends on desktop; on touch devices Enter inserts a newline.
    var touch = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing && !touch) {
      ev.preventDefault();
      $("form").requestSubmit();
    }
  });

  function loadBitmap(file) {
    if (window.createImageBitmap) return window.createImageBitmap(file);
    return new Promise(function (resolve, reject) {
      var img = new Image(), u = URL.createObjectURL(file);
      img.onload = function () { URL.revokeObjectURL(u); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(u); reject(new Error("decode")); };
      img.src = u;
    });
  }

  function prepareImage(file) {
    var fail = function () { throw new Error(file.name); };
    return loadBitmap(file).then(function (bmp) {
      var size = computeTargetSize(bmp.width, bmp.height);
      var canvas = document.createElement("canvas");
      canvas.width = size.w;
      canvas.height = size.h;
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, size.w, size.h);
      ctx.drawImage(bmp, 0, 0, size.w, size.h);
      return new Promise(function (resolve) { canvas.toBlob(resolve, "image/jpeg", 0.85); });
    }).then(function (blob) {
      if (!blob || blob.size > MAX_IMAGE_BYTES) fail();
      return new Promise(function (resolve, reject) {
        var r = new FileReader();
        r.onload = function () { resolve({ mediaType: "image/jpeg", data: String(r.result).split(",")[1] }); };
        r.onerror = function () { reject(new Error(file.name)); };
        r.readAsDataURL(blob);
      });
    }, fail);
  }

  $("form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    if (pending || !isHttpsUrl(apiUrl)) return;
    var text = $("input").value;
    if (!validateMessage(text)) { setStatus("Message must be 1 to " + MAX_CHARS + " characters."); return; }
    setStatus("");
    pending = true;
    refreshControls();

    var current = attachments.slice();
    // Show the visitor message right away; it is removed again if the request fails.
    var userDiv = addMessage("user", text, current.map(function (a) { return a.url; }));
    Promise.all(current.map(function (a) { return prepareImage(a.file); })).then(function (images) {
      var last = { role: "user", content: text };
      if (images.length) last.images = images;
      var messages = history.concat([{ role: "user", content: text }]).slice(-MAX_MESSAGES);
      if (messages[0].role !== "user") messages = messages.slice(1);
      var payload = messages.slice(0, -1).concat([last]);
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 30000);
      return fetch(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: payload }),
        signal: ctrl.signal
      }).then(function (res) {
        clearTimeout(timer);
        if (!res.ok) throw new Error("http");
        return res.json();
      }).then(function (data) {
        if (typeof data.reply !== "string") throw new Error("bad");
        addMessage("assistant", data.reply);
        history.push({ role: "user", content: text }, { role: "assistant", content: data.reply });
        history = history.slice(-(MAX_MESSAGES - 1));
        $("input").value = "";
        autoGrow();
        attachments = [];
        renderThumbs();
      }).catch(function (e) { clearTimeout(timer); throw e; });
    }).catch(function (e) {
      if (userDiv.parentNode) userDiv.parentNode.removeChild(userDiv);
      var isImage = e && e.message && e.message !== "http" && e.message !== "bad" && e.name !== "AbortError" && e.name !== "TypeError";
      setStatus(isImage ? "Could not attach image: " + e.message : "Could not retrieve a reply. Please try again.");
    }).then(function () {
      pending = false;
      refreshControls();
    });
  });

  if (!isHttpsUrl(apiUrl)) setStatus("Chat API URL is not configured.");
  refreshControls();
})();
