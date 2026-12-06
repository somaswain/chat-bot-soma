(function () {
  "use strict";
  var MAX_CHARS = 4000, MAX_IMAGES = 3, MAX_IMAGE_BYTES = 1048576, MAX_DIM = 1568, MAX_MESSAGES = 20;
  var MAX_NOTES = 10, MAX_NOTE_CHARS = 200, MAX_CHATS = 50, MAX_SAVED_MESSAGES = 200;
  var CHATS_KEY = "wigglebonk.chats.v1", MEMORY_KEY = "wigglebonk.memory.v1";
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

  // Keep only well-formed saved data; anything else in storage is dropped.
  function sanitizeChats(raw) {
    var out = { activeId: null, chats: [] };
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.chats)) return out;
    raw.chats.slice(0, MAX_CHATS).forEach(function (c) {
      if (!c || typeof c.id !== "string" || !Array.isArray(c.messages)) return;
      var msgs = [];
      c.messages.slice(-MAX_SAVED_MESSAGES).forEach(function (m) {
        if (m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string") {
          var item = { role: m.role, content: m.content.slice(0, MAX_CHARS * 4) };
          if (m.role === "user" && typeof m.imageCount === "number" && m.imageCount > 0) item.imageCount = Math.min(m.imageCount, MAX_IMAGES);
          msgs.push(item);
        }
      });
      out.chats.push({
        id: c.id.slice(0, 40),
        title: typeof c.title === "string" ? c.title.slice(0, 60) : "New chat",
        updated: typeof c.updated === "number" ? c.updated : 0,
        messages: msgs
      });
    });
    if (typeof raw.activeId === "string") out.activeId = raw.activeId;
    return out;
  }

  function sanitizeMemory(raw) {
    var out = { enabled: true, notes: [] };
    if (!raw || typeof raw !== "object") return out;
    if (raw.enabled === false) out.enabled = false;
    if (Array.isArray(raw.notes)) {
      raw.notes.forEach(function (n) {
        if (typeof n === "string" && n.trim() && out.notes.length < MAX_NOTES) out.notes.push(n.trim().slice(0, MAX_NOTE_CHARS));
      });
    }
    return out;
  }

  if (typeof window !== "undefined") {
    window.ChatHelpers = {
      validateMessage: validateMessage, isHttpsUrl: isHttpsUrl, computeTargetSize: computeTargetSize,
      sanitizeChats: sanitizeChats, sanitizeMemory: sanitizeMemory
    };
  }
  if (typeof document === "undefined" || !document.getElementById("form")) return;

  // Clickjacking guard: GitHub Pages cannot send frame-ancestors headers, so refuse to run
  // (and never show the sign-in form) when the page is embedded in another site's frame.
  if (window.top !== window.self) {
    document.body.textContent = "Open Wigglebonk directly in its own tab.";
    return;
  }

  var $ = function (id) { return document.getElementById(id); };
  var apiUrl = (window.CHAT_CONFIG && window.CHAT_CONFIG.apiUrl) || "";
  var attachments = [];  // [{file, url}]
  var pending = false;

  // ---------- sign-in (Amazon Cognito user pool, admin-created users only) ----------
  var AUTH_KEY = "wigglebonk.auth"; // sessionStorage: the token is dropped when the tab closes
  var cog = (window.CHAT_CONFIG && window.CHAT_CONFIG.cognito) || {};
  var started = false;

  function jwtExpiry(token) {
    try {
      var part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      return JSON.parse(atob(part)).exp * 1000;
    } catch (e) { return 0; }
  }
  function readAuth() {
    try {
      var a = JSON.parse(sessionStorage.getItem(AUTH_KEY));
      if (a && typeof a.token === "string" && typeof a.exp === "number" && a.exp > Date.now() + 60000) return a;
    } catch (e) { /* ignore */ }
    return null;
  }
  function clearAuth() { try { sessionStorage.removeItem(AUTH_KEY); } catch (e) { /* ignore */ } }

  function signIn(username, password) {
    if (!cog.region || !cog.clientId) return Promise.reject(new Error("config"));
    return fetch("https://cognito-idp." + cog.region + ".amazonaws.com/", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-amz-json-1.1",
        "X-Amz-Target": "AWSCognitoIdentityProviderService.InitiateAuth"
      },
      body: JSON.stringify({
        AuthFlow: "USER_PASSWORD_AUTH",
        ClientId: cog.clientId,
        AuthParameters: { USERNAME: username, PASSWORD: password }
      })
    }).then(function (res) {
      return res.json().then(function (d) { return { ok: res.ok, d: d }; });
    }).then(function (r) {
      if (!r.ok) {
        var t = (r.d && r.d.__type) || "";
        if (/NotAuthorized|UserNotFound/.test(t)) throw new Error("bad");
        if (/TooManyRequests|LimitExceeded/.test(t)) throw new Error("later");
        throw new Error("fail");
      }
      if (r.d.ChallengeName || !r.d.AuthenticationResult) throw new Error("challenge");
      var token = r.d.AuthenticationResult.IdToken;
      var exp = jwtExpiry(token);
      if (!exp) throw new Error("fail");
      try { sessionStorage.setItem(AUTH_KEY, JSON.stringify({ token: token, exp: exp })); } catch (e) { /* ignore */ }
    });
  }

  function showLogin(msg) {
    $("shell").hidden = true;
    $("login").hidden = false;
    $("loginError").textContent = msg || "";
    $("loginPass").value = "";
    $("loginBtn").disabled = false;
    $(msg ? "loginPass" : "loginUser").focus();
  }
  function showApp() {
    $("login").hidden = true;
    $("shell").hidden = false;
    if (!started) { started = true; startApp(); }
  }

  $("loginForm").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var user = $("loginUser").value.trim(), pass = $("loginPass").value;
    if (!user || !pass) { $("loginError").textContent = "Enter your username and password."; return; }
    $("loginBtn").disabled = true;
    $("loginError").textContent = "";
    signIn(user, pass).then(function () {
      $("loginPass").value = "";
      showApp();
    }).catch(function (e) {
      var msgs = {
        bad: "Incorrect username or password.",
        later: "Too many attempts. Wait a few minutes and try again.",
        challenge: "This account needs a password reset. Ask the owner.",
        config: "Sign-in is not configured."
      };
      $("loginError").textContent = msgs[e.message] || "Could not sign in. Please try again.";
      $("loginPass").value = "";
      $("loginBtn").disabled = false;
    });
  });
  $("signOut").addEventListener("click", function () {
    if (pending) return;
    clearAuth();
    showLogin("");
  });

  // ---------- storage ----------
  function readStore(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
  }
  function writeStore(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }
  var store = sanitizeChats(readStore(CHATS_KEY));
  var memory = sanitizeMemory(readStore(MEMORY_KEY));

  function saveChats() {
    store.chats.sort(function (a, b) { return b.updated - a.updated; });
    if (store.chats.length > MAX_CHATS) store.chats.length = MAX_CHATS;
    if (!writeStore(CHATS_KEY, store)) setStatus("Could not save chat history (browser storage is full or blocked).");
  }
  function saveMemory() { writeStore(MEMORY_KEY, memory); }

  function newId() {
    var a = new Uint32Array(3);
    (window.crypto || window.msCrypto).getRandomValues(a);
    return Array.prototype.map.call(a, function (n) { return n.toString(36); }).join("");
  }

  function activeChat() {
    for (var i = 0; i < store.chats.length; i++) if (store.chats[i].id === store.activeId) return store.chats[i];
    return null;
  }

  function startChat() {
    var chat = { id: newId(), title: "New chat", updated: Date.now(), messages: [] };
    store.chats.unshift(chat);
    store.activeId = chat.id;
    return chat;
  }

  // ---------- helpers ----------
  function setStatus(msg) { $("status").textContent = msg || ""; }
  function refreshControls() {
    $("send").disabled = pending || !isHttpsUrl(apiUrl);
    $("loader").hidden = !pending;
    if (pending) $("messages").scrollTop = $("messages").scrollHeight;
    $("privacy").hidden = attachments.length === 0;
  }
  function openSide(open) {
    $("sidebar").classList.toggle("open", open);
    $("backdrop").hidden = !open;
  }

  // ---------- sidebar: chats ----------
  function renderChatList() {
    var list = $("chatList");
    list.textContent = "";
    var visible = store.chats.filter(function (c) { return c.messages.length > 0; });
    $("noChats").hidden = visible.length > 0;
    visible.forEach(function (c) {
      var li = document.createElement("li");
      li.className = "chat-item" + (c.id === store.activeId ? " active" : "");
      var open = document.createElement("button");
      open.type = "button";
      open.className = "chat-open";
      open.textContent = c.title;
      open.title = c.title;
      open.addEventListener("click", function () { selectChat(c.id); });
      var del = document.createElement("button");
      del.type = "button";
      del.className = "x-btn";
      del.textContent = "\u00d7";
      del.setAttribute("aria-label", "Delete chat");
      del.addEventListener("click", function () { deleteChat(c.id); });
      li.appendChild(open);
      li.appendChild(del);
      list.appendChild(li);
    });
  }

  function selectChat(id) {
    if (pending) return;
    store.activeId = id;
    saveChats();
    clearAttachments();
    setStatus("");
    renderAll();
    openSide(false);
  }

  function deleteChat(id) {
    if (pending) return;
    store.chats = store.chats.filter(function (c) { return c.id !== id; });
    if (store.activeId === id) { store.activeId = null; startChat(); }
    saveChats();
    renderAll();
  }

  function newChat() {
    if (pending) return;
    var cur = activeChat();
    if (!cur || cur.messages.length > 0) startChat();
    saveChats();
    clearAttachments();
    setStatus("");
    renderAll();
    openSide(false);
    $("input").focus();
  }

  // ---------- sidebar: memory ----------
  function renderMemory() {
    $("memoryOn").checked = memory.enabled;
    var list = $("memoryList");
    list.textContent = "";
    memory.notes.forEach(function (note, i) {
      var li = document.createElement("li");
      var span = document.createElement("span");
      span.textContent = note;
      var del = document.createElement("button");
      del.type = "button";
      del.className = "x-btn";
      del.textContent = "\u00d7";
      del.setAttribute("aria-label", "Remove note");
      del.addEventListener("click", function () {
        memory.notes.splice(i, 1);
        saveMemory();
        renderMemory();
      });
      li.appendChild(span);
      li.appendChild(del);
      list.appendChild(li);
    });
  }

  $("memoryOn").addEventListener("change", function (ev) { memory.enabled = ev.target.checked; saveMemory(); });
  $("memoryForm").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var v = $("memoryInput").value.trim();
    if (!v) return;
    if (memory.notes.length >= MAX_NOTES) { setStatus("Memory is full (" + MAX_NOTES + " notes). Remove one first."); return; }
    memory.notes.push(v.slice(0, MAX_NOTE_CHARS));
    $("memoryInput").value = "";
    saveMemory();
    renderMemory();
  });

  $("clearAll").addEventListener("click", function () {
    if (pending) return;
    if (!window.confirm("Delete all saved chats and memory from this browser?")) return;
    try { localStorage.removeItem(CHATS_KEY); localStorage.removeItem(MEMORY_KEY); } catch (e) { /* ignore */ }
    store = { activeId: null, chats: [] };
    memory = { enabled: true, notes: [] };
    startChat();
    renderAll();
  });

  $("newChat").addEventListener("click", newChat);
  $("openSide").addEventListener("click", function () { openSide(true); });
  $("closeSide").addEventListener("click", function () { openSide(false); });
  $("backdrop").addEventListener("click", function () { openSide(false); });
  document.addEventListener("keydown", function (ev) { if (ev.key === "Escape") openSide(false); });

  // ---------- messages ----------
  function addMessage(role, text, urls, imageCount) {
    var div = document.createElement("div");
    div.className = "msg " + role;
    (urls || []).forEach(function (u) {
      var img = document.createElement("img");
      img.src = u;
      img.alt = "";
      div.appendChild(img);
    });
    if (imageCount && !(urls && urls.length)) {
      var note = document.createElement("span");
      note.className = "attach-note";
      note.textContent = "\ud83d\udcce " + imageCount + (imageCount === 1 ? " image (not saved)" : " images (not saved)");
      div.appendChild(note);
    }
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
    scrollDown(list, div);
    return div;
  }

  function scrollDown(list, div) {
    var down = function () { list.scrollTop = list.scrollHeight; };
    down();
    Array.prototype.forEach.call(div.querySelectorAll("img"), function (im) {
      im.addEventListener("load", down);
    });
  }

  function renderMessages() {
    var list = $("messages");
    Array.prototype.slice.call(list.querySelectorAll(".msg")).forEach(function (n) { list.removeChild(n); });
    var chat = activeChat();
    var has = chat && chat.messages.length > 0;
    $("empty").hidden = !!has;
    if (has) chat.messages.forEach(function (m) { addMessage(m.role, m.content, null, m.imageCount); });
  }

  function renderAll() {
    renderChatList();
    renderMemory();
    renderMessages();
    refreshControls();
  }

  // ---------- attachments ----------
  function clearAttachments() {
    attachments.forEach(function (a) { URL.revokeObjectURL(a.url); });
    attachments = [];
    renderThumbs();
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
    var fail = function () { var e = new Error(file.name); e.name = "ImageError"; throw e; };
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
        r.onerror = function () { var e = new Error(file.name); e.name = "ImageError"; reject(e); };
        r.readAsDataURL(blob);
      });
    }, fail);
  }

  // ---------- send ----------
  $("form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    if (pending || !isHttpsUrl(apiUrl)) return;
    var auth = readAuth();
    if (!auth) { showLogin("Your session expired. Please sign in again."); return; }
    var text = $("input").value;
    if (!validateMessage(text)) { setStatus("Message must be 1 to " + MAX_CHARS + " characters."); return; }
    setStatus("");
    pending = true;
    refreshControls();

    var chat = activeChat() || startChat();
    var current = attachments.slice();
    // Show the visitor message right away; it is removed again if the request fails.
    var userDiv = addMessage("user", text, current.map(function (a) { return a.url; }));
    Promise.all(current.map(function (a) { return prepareImage(a.file); })).then(function (images) {
      var last = { role: "user", content: text };
      if (images.length) last.images = images;
      // Saved replies can be longer than the server's per-message limit, or empty; send a
      // trimmed copy so one long answer cannot make every later request in this chat fail.
      var history = chat.messages.map(function (m) {
        var c = m.content.slice(0, MAX_CHARS);
        return { role: m.role, content: /\S/.test(c) ? c : "(empty)" };
      });
      var messages = history.concat([{ role: "user", content: text }]).slice(-MAX_MESSAGES);
      if (messages[0].role !== "user") messages = messages.slice(1);
      var body = { messages: messages.slice(0, -1).concat([last]) };
      if (memory.enabled && memory.notes.length) body.memory = memory.notes.slice(0, MAX_NOTES);
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 30000);
      return fetch(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": auth.token },
        body: JSON.stringify(body),
        signal: ctrl.signal
      }).then(function (res) {
        clearTimeout(timer);
        if (res.status === 401 || res.status === 403) throw new Error("auth");
        if (!res.ok) throw new Error("http");
        return res.json();
      }).then(function (data) {
        if (typeof data.reply !== "string") throw new Error("bad");
        addMessage("assistant", data.reply);
        var userMsg = { role: "user", content: text };
        if (images.length) userMsg.imageCount = images.length;
        chat.messages.push(userMsg, { role: "assistant", content: data.reply });
        if (chat.messages.length > MAX_SAVED_MESSAGES) chat.messages = chat.messages.slice(-MAX_SAVED_MESSAGES);
        if (chat.title === "New chat") chat.title = text.replace(/\s+/g, " ").trim().slice(0, 40);
        chat.updated = Date.now();
        saveChats();
        renderChatList();
        $("input").value = "";
        autoGrow();
        attachments = [];
        renderThumbs();
      }).catch(function (e) { clearTimeout(timer); throw e; });
    }).catch(function (e) {
      if (userDiv.parentNode) userDiv.parentNode.removeChild(userDiv);
      if (e && e.message === "auth") {
        clearAuth();
        pending = false;
        showLogin("Your session expired. Please sign in again.");
        return;
      }
      var isImage = e && e.name === "ImageError";
      setStatus(isImage ? "Could not attach image: " + e.message : "Could not retrieve a reply. Please try again.");
    }).then(function () {
      pending = false;
      refreshControls();
    });
  });

  // ---------- init ----------
  function startApp() {
    if (!activeChat()) {
      var existing = store.chats.slice().sort(function (a, b) { return b.updated - a.updated; })[0];
      if (existing && existing.messages.length === 0) store.activeId = existing.id; else startChat();
    }
    store.chats = store.chats.filter(function (c) { return c.messages.length > 0 || c.id === store.activeId; });
    if (!isHttpsUrl(apiUrl)) setStatus("Chat API URL is not configured.");
    renderAll();
  }

  if (readAuth()) showApp(); else showLogin("");
})();
