/*
 * Simulation du front-end du dashboard chat (Node, sans dépendance).
 *
 * Vérifie des comportements non testables côté serveur :
 * 1. deux rechargements concurrents de la barre latérale ne doivent pas
 * afficher les discussions en double (création + événement
 * `session.created`) ;
 * 2. après l'envoi d'un message, l'indicateur « l'agent est en cours de
 * réponse » s'affiche, puis la discussion est rechargée quand la
 * réponse de l'agent est terminée ;
 * 3. revert : chargement avec session.revert - les messages à partir du
 * boundary sont masqués, la saisie est renvoyée au message, le bandeau
 * s'affiche ; revert sur un message plus ancien ajoute des nœuds
 * masqués ; l'envoi valide (les nœuds masqués sont supprimés, le
 * bandeau s'efface) ; l'unrevert restaure les messages.
 *
 * Le mock `fetch` est stateful comme OpenCode : POST /revert pose
 * session.revert dans /info (messages conservés), POST prompt_async supprime
 * le boundary et l'au-delà (cleanup natif) et efface session.revert,
 * POST /unrevert remet session.revert à null.
 *
 * Usage : node tests/chat_frontend_sim.js <chemin/vers/sayrhazi-server.js>
 * Sortie : « OK : ... » si tout passe, « FAIL ... » sinon.
 */
const fs = require("fs");
const vm = require("vm");

const SRC_PATH = process.argv[2];
if (!SRC_PATH) {
  console.error("Usage : node chat_frontend_sim.js <sayrhazi-server.js>");
  process.exit(2);
}
const SRC = fs.readFileSync(SRC_PATH, "utf8");

function collectTree(root, pred, out) {
  out = out || [];
  const kids = (root && root.children) || [];
  for (const k of kids) {
    if (pred(k)) out.push(k);
    collectTree(k, pred, out);
  }
  return out;
}

function makeEl(tag) {
  const el = {
    tagName: (tag || "DIV").toUpperCase(),
    _html: "",
    children: [],
    dataset: {},
    style: {},
    textContent: "",
    value: "",
    parentNode: null,
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); },
      remove(c) { this._s.delete(c); },
      toggle(c, v) { v ? this._s.add(c) : this._s.delete(c); },
      contains(c) { return this._s.has(c); },
      _reset(tokens) { this._s = new Set(tokens.filter(Boolean)); },
    },
    addEventListener() {},
    removeEventListener() {},
    remove() {
      if (!el.parentNode) return;
      const kids = el.parentNode.children || [];
      const i = kids.indexOf(el);
      if (i >= 0) kids.splice(i, 1);
      el.parentNode = null;
    },
    insertBefore(c, ref) {
      if (c && c.tagName === "#FRAGMENT") {
        c.children.forEach((x) => { x.parentNode = el; });
        const idx = el.children.indexOf(ref);
        if (idx >= 0) el.children.splice(idx, 0, ...c.children);
        else el.children.push(...c.children);
        return c;
      }
      c.parentNode = el;
      const idx = ref ? el.children.indexOf(ref) : -1;
      if (idx >= 0) el.children.splice(idx, 0, c);
      else el.children.push(c);
      return c;
    },
    appendChild(c) {
      if (c && c.tagName === "#FRAGMENT") {
        c.children.forEach((x) => { x.parentNode = el; el.children.push(x); });
        return c;
      }
      c.parentNode = el;
      el.children.push(c);
      return c;
    },
    get firstElementChild() { return el.children[0] || null; },
    get firstChild() { return el.children[0] || null; },
    get nextElementSibling() {
      if (!el.parentNode) return null;
      const kids = el.parentNode.children || [];
      const i = kids.indexOf(el);
      return kids[i + 1] || null;
    },
    querySelector(sel) {
      if (sel === ".chat-session-delete") return makeEl("BUTTON");
      if (sel && sel.indexOf("[data-action=") === 0) return makeEl("BUTTON");
      if (sel && sel.indexOf("[data-act=") === 0) return makeEl("BUTTON");
      if (sel === ".sayrhazi-modal-close") return makeEl("BUTTON");
      const m = String(sel || "").match(/^\[data-([\w-]+)="([^"]*)"\]$/);
      if (m) {
        const key = m[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        return collectTree(el, (c) => c.dataset && String(c.dataset[key] || "") === m[2])[0] || null;
      }
      return null;
    },
    replaceWith(node) {
      if (!el.parentNode) return;
      const kids = el.parentNode.children || [];
      const i = kids.indexOf(el);
      if (i >= 0) kids.splice(i, 1, node);
      node.parentNode = el.parentNode;
      el.parentNode = null;
    },
    querySelectorAll(sel) {
 // Sélecteur simple composé de classes : « .a.b.c » - tous les tokens
 // doivent être présents (comme dans le DOM réel).
      const last = String(sel || "").split(/\s+/).filter(Boolean).pop() || "";
      const tokens = last.split(".").filter(Boolean);
      if (tokens.length === 0) return [];
      const matches = (c) => c.classList && tokens.every((t) => c.classList.contains(t));
      return collectTree(el, matches);
    },
    setAttribute() {},
    getAttribute() { return null; },
    focus() { el._focused = true; },
    contains(other) {
      const all = collectTree(el, () => true);
      return all.indexOf(other) >= 0;
    },
    getBoundingClientRect() { return { width: 100, height: 100, bottom: 100, top: 0 }; },
    set innerHTML(v) { el._html = String(v); el.children = []; },
    get innerHTML() { return el._html; },
    set textContent(v) { el._html = String(v); },
    get textContent() { return el._html; },
    set className(v) {
      el._cls = String(v == null ? "" : v);
      el.classList._reset(el._cls.split(/\s+/));
    },
    get className() { return el._cls || ""; },
  };
  return el;
}

function allText(el) {
  let out = String((el && el.textContent) || "") + " " + String((el && el._html) || "");
  ((el && el.children) || []).forEach((c) => { out += " " + allText(c); });
  return out;
}

const listEl = makeEl("div");
const convEl = makeEl("div");
const inputEl = makeEl("textarea");
const bannerEl = makeEl("div");
const bannerTextEl = makeEl("span");
const bannerFilesEl = makeEl("ul");
const agentWorkingEl = makeEl("div");
  const sendBtnEl = makeEl("button");
  const agentErrorBannerEl = makeEl("div");
  const agentErrorBannerIconEl = makeEl("span");
  const agentErrorBannerTextEl = makeEl("span");
  const agentErrorBannerInfoEl = makeEl("button");
  const compactionBadgeEl = makeEl("div");
  const compactionBadgeTextEl = makeEl("span");
  const highlightEl = makeEl("pre");
  const highlightCodeEl = makeEl("code");
  const autocompleteEl = makeEl("div");
  const warningBannerEl = makeEl("div");
  const warningBannerTextEl = makeEl("span");
  warningBannerEl.appendChild(warningBannerTextEl);
  const questionBannerEl = makeEl("div");
const questionTabsEl = makeEl("div");
const questionBodyEl = makeEl("div");
const questionDismissEl = makeEl("button");
const usageRingEl = makeEl("div");
const usageRingTextEl = makeEl("span");
const usageTokensEl = makeEl("span");
const usageRingFgEl = makeEl("circle");
usageRingFgEl.classList.add("chat-usage-ring-fg");
const btnWatcherStartEl = makeEl("button");
const btnWatcherStopEl = makeEl("button");
const watcherControlStatusEl = makeEl("span");
const activityRootEl = makeEl("p");
const activityActiveCountEl = makeEl("span");
const activityPendingCountEl = makeEl("span");
const activityMessageCountEl = makeEl("span");
const activityListEl = makeEl("div");
const activityRefreshEl = makeEl("button");
const activityAgentCardsEl = makeEl("div");
const activityAgentTitleEl = makeEl("span");
const activityAgentMetaEl = makeEl("span");
const activityAgentKpisEl = makeEl("div");
const activityAgentSessionsEl = makeEl("div");
const activityTracePreviewEl = makeEl("div");
const activityPendingListEl = makeEl("div");
const activityHeatmapEl = makeEl("div");
const traceFiltersEl = makeEl("div");
const traceFilterChipsEl = makeEl("div");
const traceFilterToolsEl = makeEl("div");
const traceFilterSearchEl = makeEl("input");
const traceFilterHideEl = makeEl("input");
usageRingEl.querySelector = (sel) => sel === ".chat-usage-ring-fg" ? usageRingFgEl : null;
const elements = {
  "chat-session-list": listEl,
  "chat-conversation": convEl,
  "chat-message-input": inputEl,
  "revert-banner": bannerEl,
  "revert-banner-text": bannerTextEl,
  "revert-banner-files": bannerFilesEl,
  "chat-agent-working": agentWorkingEl,
  "chat-send-btn": sendBtnEl,
  "agent-error-banner": agentErrorBannerEl,
  "agent-error-banner-icon": agentErrorBannerIconEl,
  "agent-error-banner-text": agentErrorBannerTextEl,
  "agent-error-banner-info": agentErrorBannerInfoEl,
  "compaction-badge": compactionBadgeEl,
  "compaction-badge-text": compactionBadgeTextEl,
  "chat-highlight": highlightEl,
  "chat-highlight-code": highlightCodeEl,
  "chat-autocomplete": autocompleteEl,
  "chat-warning-banner": warningBannerEl,
  "chat-warning-banner-text": warningBannerTextEl,
  "question-banner": questionBannerEl,
  "question-tabs": questionTabsEl,
  "question-body": questionBodyEl,
  "question-foot-dismiss": questionDismissEl,
  "chat-usage-ring": usageRingEl,
  "chat-usage-ring-text": usageRingTextEl,
  "chat-usage-tokens": usageTokensEl,
  "btn-watcher-start": btnWatcherStartEl,
  "btn-watcher-stop": btnWatcherStopEl,
  "watcher-control-status": watcherControlStatusEl,
  "activity-root": activityRootEl,
  "activity-active-count": activityActiveCountEl,
  "activity-pending-count": activityPendingCountEl,
  "activity-message-count": activityMessageCountEl,
  "activity-active-list": activityListEl,
  "activity-refresh": activityRefreshEl,
  "activity-agent-cards": activityAgentCardsEl,
  "activity-agent-title": activityAgentTitleEl,
  "activity-agent-meta": activityAgentMetaEl,
  "activity-agent-kpis": activityAgentKpisEl,
  "activity-agent-sessions": activityAgentSessionsEl,
  "activity-trace-preview": activityTracePreviewEl,
  "activity-pending-list": activityPendingListEl,
  "activity-heatmap": activityHeatmapEl,
  "trace-filters": traceFiltersEl,
  "trace-filter-chips": traceFilterChipsEl,
  "trace-filter-tools": traceFilterToolsEl,
  "trace-filter-search": traceFilterSearchEl,
  "trace-filter-hide-results": traceFilterHideEl,
 // Floating model tooltip : créé à la volée par ensureFloatTooltip
 // (via document.body.appendChild), reconnue via id.
 // Not registered here (the mock document tree tracks them through createElement)
};

let fetchLog = [];
let messagesPayload = { ok: true, messages: [] };
let infoPayload = null; // null => {ok: true} (aucun revert)
let currentModelPayload = null; // null => {ok: true} (catalogue indisponible)
let childrenPayload = null;    // null => aucun sous-agent listé
let statusPayload = null;      // null => aucun statut de session
let pendingPayload = null;     // null => aucune permission/question en attente

function jsonResponse(payload) {
  return Promise.resolve({
    ok: true,
    status: 200,
    json: () => Promise.resolve(payload),
  });
}

// Mock stateful façon OpenCode : revert conserve les messages et pose
// session.revert ; prompt_async supprime boundary+l'au-delà et efface
// session.revert ; unrevert remet session.revert à null.
function opencodeInfo() {
  return infoPayload || { ok: true };
}
function opencodeApplyRevertCommit() {
  if (!infoPayload || !infoPayload.revert) return;
  const boundary = infoPayload.revert.messageID;
  const idx = (messagesPayload.messages || []).findIndex((m) => m && m.message_id === boundary);
  if (idx >= 0) messagesPayload = { ok: true, messages: messagesPayload.messages.slice(0, idx) };
  infoPayload = { ok: true };
}

const mockEventSources = [];
const createdEls = [];
const ctx = {
  document: {
    addEventListener() {},
    getElementById: (id) => elements[id]
      || createdEls.filter((el) => el.id === id).slice(-1)[0]
      || null,
    querySelector: (sel) => {
      const m = String(sel || "").match(/^\[data-([\w-]+)="([^"]*)"\]$/);
      if (!m) return null;
      const key = m[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      return collectTree(convEl, (c) => c.dataset && String(c.dataset[key] || "") === m[2])[0] || null;
    },
    querySelectorAll: (sel) => {
 // Sélecteur simple « .a.b.c… » : tous les tokens doivent être présents.
      const last = String(sel || "").split(/\s+/).filter(Boolean).pop() || "";
      const tokens = last.split(".").filter(Boolean);
      if (tokens.length === 0) return [];
      const matches = (c) => c.classList && tokens.every((t) => c.classList.contains(t));
      return collectTree(convEl, matches);
    },
    createElement: (t) => {
      const el = makeEl(t);
      createdEls.push(el);
      return el;
    },
    createDocumentFragment: () => makeEl("#fragment"),
    body: makeEl("body"),
    title: "",
  },
  window: { addEventListener() {}, innerWidth: 1200, innerHeight: 800 },
  navigator: { clipboard: {}, userAgent: "node" },
  console, setTimeout, clearTimeout, setInterval, clearInterval,
  fetch: function (url, opts) {
    const u = String(url);
    const method = (opts && opts.method) || "GET";
    fetchLog.push({ url: u, method, body: opts && opts.body ? String(opts.body) : "" });
    if (u.indexOf("/info") >= 0) return jsonResponse(opencodeInfo());
    if (u.indexOf("/revert/preview") >= 0 && method === "POST") {
 // Comme le backend serveur : pose puis annule le revert côté OpenCode.
      let messageID = "msg_u2";
      try { messageID = (JSON.parse((opts && opts.body) || "{}").messageID) || messageID; } catch (e) {}
      infoPayload = { ok: true, session_id: "ses_a", revert: { messageID, snapshot: "snap1", diff: "" }, summary: null };
      const diff = infoPayload.revert.diff;
      infoPayload = { ok: true };
      return jsonResponse({ ok: true, session_id: "ses_a", diff, summary: null });
    }
    if (u.indexOf("/revert") >= 0 && method === "POST") {
      let messageID = "msg_u2";
      try { messageID = (JSON.parse((opts && opts.body) || "{}").messageID) || messageID; } catch (e) {}
      infoPayload = { ok: true, session_id: "ses_a", revert: { messageID, snapshot: "snap1", diff: "" }, summary: null };
      return jsonResponse({ ok: true, session_id: "ses_a", revert: infoPayload.revert, summary: null });
    }
    if (u.indexOf("/unrevert") >= 0 && method === "POST") {
      infoPayload = { ok: true };
      return jsonResponse({ ok: true, session_id: "ses_a", revert: null, summary: null });
    }
    if (u.indexOf("/api/chat/history/") >= 0) {
      return jsonResponse({
        ok: true,
        messages: [
          { session: "ses_a", title: "Discussion A", time: "10:00" },
          { session: "ses_b", title: "Discussion B", time: "10:01" },
          { session: "ses_c", title: "Discussion C", time: "10:02" },
        ],
      });
    }
    if (u.indexOf("/messages") >= 0) return jsonResponse(messagesPayload);
    if (u.indexOf("/api/chat/current-model") >= 0) return jsonResponse(currentModelPayload || { ok: true });
    if (u.indexOf("/children") >= 0) return jsonResponse(childrenPayload || { ok: true, children: [] });
    if (u.indexOf("/api/chat/session-status") >= 0) return jsonResponse(statusPayload || { ok: true, statuses: {} });
    if (u.indexOf("/pending") >= 0) return jsonResponse(pendingPayload || { ok: true });
    if (u.indexOf("prompt_async") >= 0) { opencodeApplyRevertCommit(); return jsonResponse({ ok: true }); }
    if (u.indexOf("/api/chat/session") === 0) return jsonResponse({ ok: true, session_id: "ses_a" });
    return jsonResponse({ ok: true });
  },
  EventSource: function (url) {
    this.close = function () {};
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    const ns = { url, instance: this };
    mockEventSources.push(ns);
    const steps = [
      { kind: "message", messageID: "msg_u", role: "user", completed: null },
      { kind: "message", messageID: "msg_a", role: "agent", completed: null },
      { kind: "part", messageID: "msg_a", partID: "prt_a1",
        item: { kind: "text", text: "Bonjour !", part_id: "prt_a1" } },
      { kind: "idle", sessionID: "ses_a" },
    ];
    setTimeout(() => {
      if (typeof this.onopen === "function") this.onopen();
      steps.forEach((step) => {
        if (typeof this.onmessage === "function") {
          this.onmessage({ data: JSON.stringify(step) });
        }
      });
    }, 200);
  },
    mockEventSources,    mockEventSources: mockEventSources,
  localStorage: (function () {
    const store = {};
    return {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    };
  })(),
  sessionStorage: (function () {
    const store = new Map();
    return {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      clear: () => store.clear(),
      removeItem: (k) => store.delete(k),
    };
  })(),
  Intl, Date, Math, JSON, URLSearchParams, FormData, Blob, XMLHttpRequest: function () {},
};
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(SRC, ctx);

function check(label, got, expected) {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  console.log((ok ? "OK   " : "FAIL ") + label + " -> " + JSON.stringify(got) +
    (ok ? "" : " (attendu " + JSON.stringify(expected) + ")"));
  if (!ok) process.exitCode = 1;
}

const SIX_MESSAGES = [
  { role: "user", text: "bonjour", message_id: "msg_u1", seq: 1 },
  { role: "agent", text: "Salut", message_id: "msg_a1", seq: 2,
    items: [{ kind: "text", text: "Salut", part_id: "prt_a1" }] },
  { role: "user", text: "comment ça va", message_id: "msg_u2", seq: 3 },
  { role: "agent", text: "Ça va", message_id: "msg_a2", seq: 4,
    items: [
      { kind: "text", text: "Ça va", part_id: "prt_a2" },
      { kind: "tool", tool: "edit", file: "projet/a.txt", part_id: "prt_tool_a2",
        diff_content: "diff --git a/projet/a.txt b/projet/a.txt\n--- a/projet/a.txt\n+++ b/projet/a.txt\n@@ -1 +1 @@\n-old\n+new\n" },
    ] },
  { role: "user", text: "liste-moi les fichiers", message_id: "msg_u3", seq: 5 },
  { role: "agent", text: "Voici", message_id: "msg_a3", seq: 6,
    items: [
      { kind: "text", text: "Voici", part_id: "prt_a3" },
      { kind: "tool", tool: "write", file: "projet/nouveau.txt", part_id: "prt_tool_a3",
        diff_content: "diff --git a/projet/nouveau.txt b/projet/nouveau.txt\nnew file mode 100644\n--- /dev/null\n+++ b/projet/nouveau.txt\n@@ -0,0 +1,2 @@\n+ligne 1\n+ligne 2\n" },
    ] },
];

function resetChatState() {
  convEl.children = [];
  listEl.children = [];
  bannerEl.classList._s = new Set();
  bannerTextEl.textContent = "";
  bannerFilesEl.innerHTML = "";
  bannerFilesEl.hidden = true;
  inputEl.value = "";
  vm.runInContext('selectedChatAgent = "build"; currentSessionId = "ses_a"; remoteMessages = {}; pendingRevert = null; sessionIdleAt = {};', ctx);
}

(async function () {
 // 1. Deux rechargements concurrents (création + événement `session.created`)
  const p1 = ctx.fetchChatSessions("build");
  const p2 = ctx.fetchChatSessions("build");
  await Promise.all([p1, p2]);
  check("pas de doublon dans la barre latérale", listEl.children.length, 3);

 // 2. Indicateur « l'agent est en cours de réponse »
 // (les `let` du script sont des liaisons lexicales : on les modifie depuis
 // le contexte, pas via une propriété globale)
  resetChatState();
  inputEl.value = "bonjour";
  const sending = ctx.sendChatMessage();
  sending.catch((e) => console.log("ERREUR sendChatMessage:", e && e.message));
  await new Promise((r) => setTimeout(r, 100));
  const hasIndicator = agentWorkingEl.hidden === false;
  check("indicateur « agent en cours » affiché", hasIndicator, true);

 // 3. Fin de tour : le flux SSE émet la réponse puis session.idle.
  messagesPayload = {
    ok: true,
    messages: [
      { role: "user", text: "bonjour", message_id: "msg_u", seq: 1 },
      { role: "agent", text: "Bonjour !", message_id: "msg_a",
        completed: 1794500000000, seq: 2,
        items: [{ kind: "text", text: "Bonjour !", part_id: "prt_a1" }] },
    ],
  };
  vm.runInContext("sessionIdleAt = { ses_a: Date.now() + 1000 };", ctx);
  await sending;
  await new Promise((r) => setTimeout(r, 600));
 // Après session.idle, le pied natif est posé par finaliseLiveConversation.
  await new Promise((r) => setTimeout(r, 1200));
  const rechargements = fetchLog.filter((f) => f.url.indexOf("/messages") >= 0).length;
  check("la discussion est rechargée après la réponse", rechargements >= 1, true);
  check("indicateur masqué en fin de réponse", agentWorkingEl.hidden, true);
  check("la réponse est rendue en direct même sans attendre idle",
    convEl.children.length >= 2, true);
  const liveUserNodes = convEl.children.filter((c) => c.classList && c.classList.contains("user"));
  const liveUser = liveUserNodes[liveUserNodes.length - 1];
  check("bulle user live identifiee (id serveur) pour le bouton Revert",
    liveUser && liveUser.dataset && liveUser.dataset.messageId, "msg_u");

 // 4. Revert en cours au chargement : boundary masqué côté GUI
  resetChatState();
  messagesPayload = { ok: true, messages: SIX_MESSAGES.slice() };
  infoPayload = { ok: true, session_id: "ses_a",
    revert: {
      messageID: "msg_u3",
      snapshot: "snap1",
      diff: "diff --git a/projet/a.txt b/projet/a.txt\n" +
            "--- a/projet/a.txt\n" +
            "+++ b/projet/a.txt\n" +
            "@@ -1 +1 @@\n" +
            "-new\n" +
            "+old\n" +
            "diff --git a/projet/nouveau.txt b/projet/nouveau.txt\n" +
            "deleted file mode 100644\n" +
            "--- a/projet/nouveau.txt\n" +
            "+++ /dev/null\n" +
            "@@ -1,2 +0,0 @@\n" +
            "-ligne 1\n" +
            "-ligne 2\n",
    },
    summary: null };
  await ctx.loadSessionMessages("ses_a");
  check("revert au chargement : les messages à partir du boundary sont absents", convEl.children.length, 4);
  check("saisie renvoyée au message du boundary", inputEl.value, "liste-moi les fichiers");
  check("bandeau visible au chargement", bannerEl.classList.contains("visible"), true);
  check("bandeau : compteur de messages reverted", bannerTextEl.textContent, "1 message reverted");
  check("bloc fichiers affiché quand le revert touche des fichiers", bannerFilesEl.hidden, false);
  check("bloc fichiers : nom du fichier modifié", bannerFilesEl.innerHTML.indexOf("projet/a.txt") >= 0, true);
  check("bloc fichiers : nouveau fichier listé", bannerFilesEl.innerHTML.indexOf("projet/nouveau.txt") >= 0, true);
  check("bloc fichiers : suppressions comptées (revert)", bannerFilesEl.innerHTML.indexOf("-2") >= 0, true);
  check("bloc fichiers : format -N/+N", bannerFilesEl.innerHTML.indexOf("-1") >= 0 && bannerFilesEl.innerHTML.indexOf("+1") >= 0, true);

 // 4b. Revert local (sans marqueur serveur) : persistance via stash sessionStorage
  resetChatState();
  messagesPayload = { ok: true, messages: SIX_MESSAGES.slice() };
  infoPayload = null;
  await ctx.loadSessionMessages("ses_a");
  check("4b chargement initial sans revert", convEl.children.length, 6);
  const anchorStash = convEl.children[2]; // msg_u2
  const confirmP = ctx.confirmRevert(anchorStash, "comment ça va", "msg_u2");
  check("bloc fichiers : spinner affiche le temps de l'apercu serveur", bannerFilesEl.innerHTML.indexOf("revert-banner-file-pending") >= 0, true);
  check("bloc fichiers : aucune stat affichee avant l'apercu", bannerFilesEl.innerHTML.indexOf("revert-diff-") < 0, true);
  await confirmP;
  check("bloc fichiers : stats affichees une fois l'apercu recu", bannerFilesEl.innerHTML.indexOf("revert-diff-") >= 0, true);

  check("4b bandeau visible après revert local", bannerEl.classList.contains("visible"), true);
  await ctx.loadSessionMessages("ses_a");
  check("4b le stash restaure le masquage après rechargement", convEl.children.length, 2);
  check("4b le stash restaure le bandeau", bannerEl.classList.contains("visible"), true);
  check("4b saisie renvoyée au boundary via stash", inputEl.value, "comment ça va");

 // 5. Revert sur un message plus ancien (frontière reculée)
  resetChatState();
  vm.runInContext("sessionStorage.removeItem('sayrhazi.revertStash.ses_a'); sessionStorage.removeItem('sayrhazi.revertStash');", ctx);
  messagesPayload = { ok: true, messages: SIX_MESSAGES.slice() };
  infoPayload = null;
  await ctx.loadSessionMessages("ses_a");
 // Saisie renvoyée au boundary par le stash de 4b - il faut le réinitialiser
 // pour le scénario (session différente / stash vidé).
  const anchor = convEl.children[2]; // msg_u2
  await ctx.confirmRevert(anchor, "comment ça va", "msg_u2");
  check("bloc fichiers spontané sans réseau : projet/a.txt présent", bannerFilesEl.innerHTML.indexOf("projet/a.txt") >= 0, true);
  check("bloc fichiers spontané sans réseau : projet/nouveau.txt présent", bannerFilesEl.innerHTML.indexOf("projet/nouveau.txt") >= 0, true);
  check("revert plus ancien : u2 + a2 + u3 + a3 masqués",
    convEl.children.filter((c) => c.classList.contains("revert-hidden")).length, 4);
  check("saisie renvoyée au message du revert", inputEl.value, "comment ça va");
  check("bandeau : 2 user messages reverted", bannerTextEl.textContent, "2 messages reverted");

 // 6. Envoi validant : les nœuds masqués sont supprimés, le bandeau s'efface
  inputEl.value = "comment ça va";
  await ctx.sendChatMessage();
  await new Promise((r) => setTimeout(r, 100));
  const postsRevertAfterSend = fetchLog.filter((f) => f.method === "POST" && f.url.indexOf("/api/chat/session/ses_a/revert") >= 0 && f.url.indexOf("/revert/preview") < 0).length;
  check("POST /revert posé à l'envoi validant", postsRevertAfterSend >= 1, true);
  check("revert validé : plus aucun nœud masqué",
    convEl.children.some((c) => c.classList.contains("revert-hidden")), false);
  check("bandeau masqué après validation", bannerEl.classList.contains("visible"), false);
  check("prompt_async a bien supprimé le boundary côté backend mock",
    messagesPayload.messages.length, 2);

 // 7. Unrevert : les messages réapparaissent
  resetChatState();
  messagesPayload = { ok: true, messages: SIX_MESSAGES.slice() };
  infoPayload = { ok: true, session_id: "ses_a",
    revert: { messageID: "msg_u3", snapshot: "snap1", diff: "" }, summary: null };
  await ctx.loadSessionMessages("ses_a");
  check("re-chargement avec revert en cours", bannerEl.classList.contains("visible"), true);
  await ctx.confirmUnrevert();
  await new Promise((r) => setTimeout(r, 100));
  const postsUnrevert = fetchLog.filter((f) => f.method === "POST" && f.url.indexOf("/unrevert") >= 0).length;
  check("POST /unrevert appelé", postsUnrevert >= 1, true);
  check("messages restaurés après annulation", convEl.children.length, 6);
  check("bandeau masqué après annulation", bannerEl.classList.contains("visible"), false);
  check("saisie vidée après annulation", inputEl.value, "");
  check("bloc fichiers masqué après annulation", bannerFilesEl.hidden, true);

 // 8. Après annulation, un second revert affiche les fichiers immédiatement
 // (remoteMessages n'est plus vidé à la confirmation - régression corrigée)
  resetChatState();
  vm.runInContext("sessionStorage.removeItem('sayrhazi.revertStash.ses_a'); sessionStorage.removeItem('sayrhazi.revertStash');", ctx);
  messagesPayload = { ok: true, messages: SIX_MESSAGES.slice() };
  infoPayload = null;
  await ctx.loadSessionMessages("ses_a");
  await ctx.confirmRevert(convEl.children[4], "liste-moi les fichiers", "msg_u3");
  check("8a premier revert (u3) : fichier de l'agent détecté", bannerFilesEl.innerHTML.indexOf("projet/nouveau.txt") >= 0, true);
  await ctx.confirmUnrevert();
  check("8b annulation : messages restaurés", convEl.children.length, 6);
  await ctx.confirmRevert(convEl.children[2], "comment ça va", "msg_u2");
  check("8c second revert (u2) : fichiers visibles immédiatement",
    bannerFilesEl.innerHTML.indexOf("projet/a.txt") >= 0 && bannerFilesEl.innerHTML.indexOf("projet/nouveau.txt") >= 0, true);

 // 9. Composeur : la saisie appartient a chaque discussion (jamais partagee)
 // (nettoyage : la section 8c a laisse un revert en attente dans A)
  resetChatState();
  vm.runInContext("sessionStorage.removeItem('sayrhazi.revertStash.ses_a'); sessionStorage.removeItem('sayrhazi.revertStash');", ctx);
  messagesPayload = { ok: true, messages: SIX_MESSAGES.slice() };
  infoPayload = null;
  await ctx.loadSessionMessages("ses_a");
  inputEl.value = "brouillon de la discussion A";
  await ctx.loadSessionMessages("ses_b");
  check("9a changement de discussion : la saisie repart vide", inputEl.value, "");
  inputEl.value = "brouillon de la discussion B";
  await ctx.loadSessionMessages("ses_a");
  check("9b retour a la discussion A : la saisie repart vide a son tour", inputEl.value, "");
  inputEl.value = "brouillon conserve";
  await ctx.loadSessionMessages("ses_a");
  check("9c meme discussion rechargee : la saisie est preservee", inputEl.value, "brouillon conserve");

 // 10. Revert local en cours : aller-retour A -> B -> A (le revert survit, comme la TUI)
  resetChatState();
  vm.runInContext("sessionStorage.removeItem('sayrhazi.revertStash.ses_a');", ctx);
  messagesPayload = { ok: true, messages: SIX_MESSAGES.slice() };
  infoPayload = null;
  await ctx.loadSessionMessages("ses_a");
  await ctx.confirmRevert(convEl.children[2], "comment ça va", "msg_u2");
  check("10a bandeau visible dans la discussion A", bannerEl.classList.contains("visible"), true);
  await ctx.loadSessionMessages("ses_b");
  check("10b discussion B : pas de bandeau de revert de A", bannerEl.classList.contains("visible"), false);
  check("10b discussion B : saisie vide", inputEl.value, "");
  await ctx.loadSessionMessages("ses_a");
  check("10c retour a A : revert toujours present", bannerEl.classList.contains("visible"), true);
  check("10c retour a A : saisie renvoyee au message revert", inputEl.value, "comment ça va");

 // 11. Composer : fleche d'envoi grisee si la saisie est vide, verte sinon
  resetChatState();
  messagesPayload = { ok: true, messages: SIX_MESSAGES.slice() };
  infoPayload = null;
  await ctx.loadSessionMessages("ses_a");
  inputEl.value = "";
  sendBtnEl.disabled = true;
  sendBtnEl.classList.remove("stop");
  ctx.updateSendButtonAvailability();
  check("envoi grise quand la saisie est vide", sendBtnEl.disabled, true);
  inputEl.value = "bonjour";
  ctx.updateSendButtonAvailability();
  check("envoi actif quand la saisie est remplie", sendBtnEl.disabled, false);
  inputEl.value = "   ";
  ctx.updateSendButtonAvailability();
  check("espaces seuls comptent comme une saisie vide", sendBtnEl.disabled, true);

 // 11b. Image jointe : affichee dans la bulle des l'envoi, sans refresh.
  resetChatState();
  inputEl.value = "image";
  vm.runInContext("composerAttachments = [{url: 'data:image/png;base64,AAA', filename: 'x.png', mime: 'image/png'}];", ctx);
  const sendingImg = ctx.sendChatMessage();
  sendingImg.catch(() => {});
  const liveHtml = allText(convEl);
  check("image jointe visible des l'envoi", liveHtml.indexOf("chat-user-image") >= 0
    && liveHtml.indexOf("data:image/png") >= 0, true);
  await sendingImg;

 // 12. Composer : le modèle choisi (et sa variante) sont transmis dans prompt_async
  resetChatState();
  messagesPayload = { ok: true, messages: [] };
  infoPayload = null;
  inputEl.value = "bonjour";
  ctx.selectComposerModel({ providerID: "google", modelID: "gemini-2.5-pro", name: "Gemini 2.5 Pro", providerName: "Google", free: false, variant: "high" });
  const stashedModel = vm.runInContext("JSON.parse(sessionStorage.getItem('sayrhazi.model.ses_a') || 'null')", ctx);
  check("modele selectionne persiste dans le stash de la session", stashedModel && stashedModel.modelID, "gemini-2.5-pro");
  check("variante selectionnee persistee dans le stash", stashedModel && stashedModel.variant, "high");
  const persistPosts = fetchLog.filter((f) => f.method === "POST" && f.url.indexOf("/api/chat/session/ses_a/model") >= 0);
  check("le modele choisi est enregistre dans la session OpenCode", persistPosts.length >= 1, true);
  await ctx.sendChatMessage();
  const modelPosts = fetchLog.filter((f) => f.method === "POST" && f.url.indexOf("prompt_async") >= 0);
  const modelBody = modelPosts.length ? JSON.parse(modelPosts[modelPosts.length - 1].body || "{}") : {};
  check("prompt_async contient le modele choisi", modelBody.model, { providerID: "google", modelID: "gemini-2.5-pro" });
  check("prompt_async contient la variante", modelBody.variant, "high");
  vm.runInContext("sessionStorage.removeItem('sayrhazi.model.ses_a');", ctx);

 // 12b. Le choix du box ne survit pas à un changement de fiche ; tant que la
 // fiche ne change pas, il reste prioritaire. La résolution (fiche récente vs
  // discussion) est décidée par le serveur.
  resetChatState();
  messagesPayload = { ok: true, messages: [] };
  infoPayload = null;
  vm.runInContext("selectedModel = { providerID: 'google', modelID: 'vieux', name: 'Vieux', fiche: '' };", ctx);
  const modelPayload = (fiche, discussion, source) => ({
    ok: true,
    source: source,
    model: { providerID: "opencode", modelID: discussion, name: discussion, providerName: "OpenCode" },
    agentModel: { providerID: "opencode", modelID: fiche, name: fiche, providerName: "OpenCode" },
  });
  currentModelPayload = modelPayload("big-pickle", "seaglass-alpha-free", "session");
  await ctx.refreshComposerModel();
  check("choix sans version de fiche : ignore",
    ctx.composerModel().modelID, "seaglass-alpha-free");
  ctx.selectComposerModel({ providerID: "google", modelID: "gemini-2.5-pro", name: "Gemini 2.5 Pro", providerName: "Google" });
  await ctx.refreshComposerModel();
  check("choix sous la fiche courante : conserve",
    ctx.composerModel().modelID, "gemini-2.5-pro");
  currentModelPayload = modelPayload("tidepool-alpha-free", "seaglass-alpha-free", "session");
  await ctx.refreshComposerModel();
  check("fiche modifiee : le choix du box est invalide",
    ctx.composerModel().modelID, "seaglass-alpha-free");

 // 12c. L'envoi relit la résolution juste avant : un changement survenu
 // pendant que la discussion est ouverte est pris en compte sans la rouvrir.
  resetChatState();
  messagesPayload = { ok: true, messages: [] };
  infoPayload = null;
  inputEl.value = "bonjour";
  vm.runInContext("selectedModel = null;", ctx);
  currentModelPayload = modelPayload("big-pickle", "seaglass-alpha-free", "session");
  await ctx.refreshComposerModel();
  currentModelPayload = modelPayload("big-pickle", "tidepool-alpha-free", "message");
  await ctx.sendChatMessage();
  const sendPosts = fetchLog.filter((f) => f.method === "POST" && f.url.indexOf("prompt_async") >= 0);
  const sendBody = sendPosts.length ? JSON.parse(sendPosts[sendPosts.length - 1].body || "{}") : {};
  check("envoi : la resolution a jour est transmise sans rouvrir la discussion",
    sendBody.model, { providerID: "opencode", modelID: "tidepool-alpha-free" });
  currentModelPayload = null;

 // 12d. Choix explicite : il survit à la relance de résolution de l'envoi et
 // c'est bien lui qui part dans le prompt (comme /models dans la TUI).
  resetChatState();
  messagesPayload = { ok: true, messages: [] };
  infoPayload = null;
  inputEl.value = "bonjour";
  currentModelPayload = modelPayload("big-pickle", "seaglass-alpha-free", "session");
  await ctx.refreshComposerModel();
  ctx.selectComposerModel({ providerID: "google", modelID: "gemini-2.5-pro", name: "Gemini 2.5 Pro", providerName: "Google" });
  currentModelPayload = modelPayload("tidepool-alpha-free", "tidepool-alpha-free", "message");
  await ctx.sendChatMessage();
  const chosenPosts = fetchLog.filter((f) => f.method === "POST" && f.url.indexOf("prompt_async") >= 0);
  const chosenBody = chosenPosts.length ? JSON.parse(chosenPosts[chosenPosts.length - 1].body || "{}") : {};
  check("envoi : le choix explicite du box est transmis",
    chosenBody.model, { providerID: "google", modelID: "gemini-2.5-pro" });
  const modelSwitches = fetchLog.filter((f) => f.method === "POST" && f.url.indexOf("/model") >= 0);
  const lastSwitch = modelSwitches.length ? JSON.parse(modelSwitches[modelSwitches.length - 1].body || "{}") : {};
  check("envoi : le modèle de session a été aligné avant le prompt",
    lastSwitch, { providerID: "google", modelID: "gemini-2.5-pro" });
  currentModelPayload = null;

 // 13. Question SSE : le bandeau s'affiche avec onglets + options
  resetChatState();
  messagesPayload = { ok: true, messages: [] };
  infoPayload = null;
  questionBannerEl.innerHTML = "";
  questionBannerEl.hidden = true;
  vm.runInContext(`
    if (typeof pendingQuestion !== 'undefined') pendingQuestion = null;
    pendingPermission = null;
    pendingRevert = null;
    if (typeof openQuestionBanner === 'function') {
      openQuestionBanner({
        id: 'que_test_42',
        sessionID: 'ses_a',
        questions: [{
          header: 'Forme',
          question: 'Quelle forme ?',
          options: [
            { label: 'Modal', description: 'fullscreen' },
            { label: 'Banner', description: 'like revert banner' },
          ],
          multiple: false,
          custom: true,
        }],
      });
    }
  `, ctx);
  check("question banner visible", questionBannerEl.hidden, false);
  check("question banner single-select : pas d'onglet Confirm", questionTabsEl.innerHTML.indexOf("Confirm") >= 0, false);
  check("question banner a rendu les options", questionBodyEl.innerHTML.indexOf("Modal") >= 0 && questionBodyEl.innerHTML.indexOf("Banner") >= 0, true);

 // 13b. Deux séries => l'onglet Confirm réapparaît (alignement OpenCode : plusieurs questions)
  resetChatState();
  questionBannerEl.innerHTML = "";
  questionBannerEl.hidden = true;
  vm.runInContext(`
    if (typeof pendingQuestion !== 'undefined') pendingQuestion = null;
    pendingPermission = null;
    pendingRevert = null;
    if (typeof openQuestionBanner === 'function') {
      openQuestionBanner({
        id: 'que_test_43',
        sessionID: 'ses_a',
        questions: [{
          header: 'Forme',
          question: 'Quelle forme ?',
          options: [ { label: 'Modal', description: 'fullscreen' } ],
          multiple: false,
          custom: true,
        }, {
          header: 'Cible',
          question: 'Quelle cible ?',
          options: [ { label: 'Agent', description: 'le tour actif' } ],
          multiple: false,
          custom: true,
        }],
      });
    }
  `, ctx);
  check("question banner multi-séries : onglet Confirm présent", questionTabsEl.innerHTML.indexOf("Confirm") >= 0, true);

 // 13c. Pas de doublon : une demande déjà traitée ne se rouvre pas (réponse
 // serveur en retard ou événement SSE perdu), et un bandeau périmé se ferme.
  resetChatState();
  questionBannerEl.hidden = true;
  vm.runInContext("if (typeof pendingQuestion !== 'undefined') pendingQuestion = null;", ctx);
  pendingPayload = {
    ok: true,
    permission: [],
    question: [{ id: "que_pend_1", sessionID: "ses_a",
                 questions: [{ header: "Q", question: "Suite ?", options: [{ label: "Oui" }] }] }],
  };
  await ctx.refreshPendingQuiet();
  check("pending ouvre le bandeau",
    vm.runInContext("pendingQuestion && pendingQuestion.requestID", ctx), "que_pend_1");
  ctx.submitQuestion();
  await new Promise((r) => setTimeout(r, 100));
  check("bandeau fermé après réponse",
    vm.runInContext("pendingQuestion === null", ctx), true);
  await ctx.refreshPendingQuiet(); // le serveur liste encore la demande : course
  check("pas de réouverture en double",
    vm.runInContext("pendingQuestion === null", ctx), true);
  pendingPayload = null;
  vm.runInContext(`
    if (typeof openQuestionBanner === 'function') {
      openQuestionBanner({ id: 'que_pend_2', sessionID: 'ses_a',
        questions: [{ header: 'Q', question: 'Suite ?', options: [{ label: 'Oui' }] }] });
    }`, ctx);
  await ctx.refreshPendingQuiet(); // plus rien en attente côté serveur
  check("bandeau périmé refermé",
    vm.runInContext("pendingQuestion === null", ctx), true);

 // 14. Permission : modal de confirmation / choix d'option
  resetChatState();
  messagesPayload = { ok: true, messages: [] };
  infoPayload = null;
  try {
    vm.runInContext(`
      pendingPermission = null;
      pendingQuestion = null;
      pendingRevert = null;
      if (typeof openPermissionModal === 'function') {
        openPermissionModal({
          id: 'per_test_99',
          sessionID: 'ses_a',
          permission: 'edit',
          patterns: ['src/a.ts'],
          metadata: { filepath: 'src/a.ts' },
          always: ['src/**'],
          tool: { messageID: 'msg_a1', callID: 'call_a' },
        });
      }
    `, ctx);
 // openPermissionModal regarde pendingPermission en globale non rattachée — on lit via vm
    const permState = vm.runInContext("typeof pendingPermission !== 'undefined' && pendingPermission ? 'set' : 'unset'", ctx);
    check("permission modal en attente", permState, "set");
  } catch (e) {
    console.error("permission sim err:", e);
    check("permission modal ouverte", false, true);
  }

 // 15. Bandeau d'erreurs upstream : retry (ambre, transitoire) puis erreur définitive (rouge)
  resetChatState();
  messagesPayload = { ok: true, messages: [] };
  infoPayload = null;
  try {
    vm.runInContext(`
      if (typeof showAgentRetryBanner === 'function') {
        currentSessionId = 'ses_error_sim';
        showAgentRetryBanner({ attempt: 2, message: 'Upstream request failed', next: Date.now() + 5000, statusCode: 429 });
      }
    `, ctx);
    check("bandeau retry affiche", agentErrorBannerEl.hidden, false);
    check("bandeau retry contient attempt",
      agentErrorBannerTextEl.textContent.indexOf("attempt #2") >= 0, true);
    check("bandeau retry = mode orange",
      agentErrorBannerEl.className.indexOf("--retry") >= 0, true);
    check("info masquee en retry", agentErrorBannerInfoEl.hidden, true);
 // Le message reel du fournisseur (RetryPart) prime sur le libelle generique.
    vm.runInContext(`
      showAgentRetryBanner({ attempt: 1, error_message: 'Free usage exceeded, subscribe to Go',
                             error_status: 429, next: Date.now() + 60000 });
    `, ctx);
    check("bandeau retry affiche le message du fournisseur (francais)",
      agentErrorBannerTextEl.textContent.indexOf("Limite d'usage gratuite atteinte") >= 0, true);
    check("bandeau retry affiche le statut",
      agentErrorBannerTextEl.textContent.indexOf("[429]") >= 0, true);
    check("quota detecte (message fournisseur)",
      vm.runInContext("isQuotaError({ message: 'Free usage exceeded, subscribe to Go' })", ctx), true);
    check("quota detecte (statut 402)",
      vm.runInContext("isQuotaError({ message: 'Payment required', statusCode: 402 })", ctx), true);
    check("erreur ordinaire non quota",
      vm.runInContext("isQuotaError({ message: 'File not found' })", ctx), false);
  } catch (e) {
    console.error("retry banner err:", e);
    check("bandeau retry rendu", false, true);
  }

  try {
    vm.runInContext(`
      if (typeof showAgentFinalBanner === 'function') {
        showAgentFinalBanner({
          name: 'APIError',
          statusCode: 400,
          message: 'prefill_bad_request',
          responseBody: '{"code":"context_length_exceeded"}',
          isRetryable: false,
        });
      }
    `, ctx);
    check("bandeau final affiche", agentErrorBannerEl.hidden, false);
    check("bandeau final = mode rouge",
      agentErrorBannerEl.className.indexOf("--final") >= 0, true);
    check("bandeau final contient 400",
      agentErrorBannerTextEl.textContent.indexOf("400") >= 0, true);
    check("info visible en final", agentErrorBannerInfoEl.hidden, false);
  } catch (e) {
    console.error("final banner err:", e);
    check("bandeau final rendu", false, true);
  }

  try {
    vm.runInContext(`
      if (typeof hideAgentErrorBanner === 'function') hideAgentErrorBanner();
    `, ctx);
    check("bandeau masque a nouveau", agentErrorBannerEl.hidden, true);
  } catch (e) {
    console.error("hide banner err:", e);
    check("hideAgentErrorBanner ok", false, true);
  }

 // 16. Erreur définitive via session.error : bandeau rouge + bouton Envoyer réarmé
  resetChatState();
  messagesPayload = { ok: true, messages: [] };
  infoPayload = null;
  try {
    vm.runInContext(`
      currentSessionId = 'ses_error_sim';
      pendingRevert = null;
      disconnectSessionStream();
      if (typeof handleSessionStreamEvent === 'function') {
        handleSessionStreamEvent({
          kind: 'error',
          sessionID: 'ses_error_sim',
          name: 'APIError',
          statusCode: 400,
          message: 'prefill_bad_request',
          responseBody: '{"code":"context_length_exceeded"}',
          isRetryable: false,
        });
      }
    `, ctx);
    check("session.error -> bandeau rouge", agentErrorBannerEl.hidden, false);
    check("session.error -> mode final", agentErrorBannerEl.className.indexOf("--final") >= 0, true);
    check("session.error -> bouton d'envoi redevient Envoyer", sendBtnEl.textContent.trim(), "↑");
    check("session.error -> info visible", agentErrorBannerInfoEl.hidden, false);
  } catch (e) {
    console.error("session.error sim err:", e);
    check("session.error simulateur", false, true);
  }

 // 17. Erreur définitive via message.updated avec error (path live alternatif)
  resetChatState();
  messagesPayload = { ok: true, messages: [] };
  infoPayload = null;
  try {
    vm.runInContext(`
      currentSessionId = 'ses_msgerr_sim';
      remoteMessages = {};
      if (typeof handleSessionStreamEvent === 'function') {
        handleSessionStreamEvent({
          kind: 'message',
          messageID: 'msg_broken',
          role: 'agent',
          completed: 9999,
          error: {
            name: 'APIError',
            statusCode: 400,
            message: 'prefill_bad_request',
            responseBody: '{}',
            isRetryable: false,
          },
        });
      }
    `, ctx);
    check("message.updated avec error -> bandeau rouge", agentErrorBannerEl.hidden, false);
    check("message.updated -> mode final", agentErrorBannerEl.className.indexOf("--final") >= 0, true);
 // Une interruption volontaire ne doit pas lever le bandeau
    vm.runInContext(`
      if (typeof hideAgentErrorBanner === 'function') hideAgentErrorBanner();
      if (typeof handleSessionStreamEvent === 'function') {
        handleSessionStreamEvent({
          kind: 'message',
          messageID: 'msg_abort',
          role: 'agent',
          completed: 9999,
          error: {
            name: 'MessageAbortedError',
            statusCode: null,
            message: 'Aborted',
            responseBody: '',
            isRetryable: false,
          },
        });
      }
    `, ctx);
    check("message.updated MessageAbortedError -> pas de bandeau", agentErrorBannerEl.hidden, true);
  } catch (e) {
    console.error("message.updated err sim err:", e);
    check("message.updated simulateur", false, true);
  }

 // 18. Rechargement sur une session dont le dernier tour assistant porte info.error
  resetChatState();
  messagesPayload = { ok: true, messages: [
    { role: 'user', text: 'debug moi', message_id: 'msg_u_err', seq: 1 },
    { role: 'agent', text: 'Voici…', message_id: 'msg_a_err', seq: 2,
      items: [{ kind: 'text', text: 'Voici…', part_id: 'prt_a_err' }],
      error: {
        name: 'APIError',
        statusCode: 400,
        message: 'prefill_bad_request',
        responseBody: '{"code":"context_length_exceeded"}',
        isRetryable: false,
      } },
  ] };
  infoPayload = null;
  try {
    await ctx.loadSessionMessages('ses_error_sim');
    check("reload avec info.error -> bandeau rouge", agentErrorBannerEl.hidden, false);
    check("reload avec info.error -> mode final", agentErrorBannerEl.className.indexOf("--final") >= 0, true);
  } catch (e) {
    console.error("reload info.error sim err:", e);
    check("reload avec info.error simulateur", false, true);
  }

 // 19. Tour interne Compaction : message agent compaction affiche le badge,
 // puis le replay post-compaction (agent normal) le masque silencieusement.
  resetChatState();
  messagesPayload = { ok: true, messages: [] };
  infoPayload = null;
  try {
    vm.runInContext(`
      currentSessionId = 'ses_compact_sim';
      if (typeof handleSessionStreamEvent === 'function') {
        handleSessionStreamEvent({
          kind: 'message',
          messageID: 'msg_compaction',
          role: 'agent',
          agent: 'compaction',
          completed: null,
        });
      }
    `, ctx);
    check("compaction badge affiche", compactionBadgeEl.hidden, false);
    check("working strip masqué pendant Compaction", agentWorkingEl.hidden, true);
  } catch (e) {
    console.error("compaction sim err:", e);
    check("compaction simulateur", false, true);
  }
  try {
    vm.runInContext(`
      if (typeof handleSessionStreamEvent === 'function') {
        handleSessionStreamEvent({
          kind: 'message',
          messageID: 'msg_replay',
          role: 'agent',
          agent: 'bamse',
          completed: null,
        });
      }
    `, ctx);
    check("compaction badge masqué à la reprise", compactionBadgeEl.hidden, true);
  } catch (e) {
    console.error("compaction replay sim err:", e);
    check("compaction replay simulateur", false, true);
  }

 // 20. Mentions @fichier : parse attachements et coloration --accent
  resetChatState();
  messagesPayload = { ok: true, messages: [] };
  infoPayload = null;
  try {
    const matchData = vm.runInContext(`
      ({
        single: buildMentionAttachments('debug @src/foo.ts please'),
        range:  buildMentionAttachments('explique @docs/cli.md#20-50 en détails'),
        line:   buildMentionAttachments('@src/README.md#42'),
        open:   buildMentionAttachments('@src/README.md#7-'),
        reverse: buildMentionAttachments('@src/README.md#10-3'),
        empty:  buildMentionAttachments('salut'),
      });
    `, ctx);
    check("mention simple détectée", matchData.single.map((a) => a.path), ["src/foo.ts"]);
    check("plage de lignes détectée", matchData.range.map((a) => ({ path: a.path, start: a.startLine, end: a.endLine })), [{ path: "docs/cli.md", start: 20, end: 50 }]);
    check("ligne unique détectée", matchData.line.map((a) => ({ start: a.startLine, end: a.endLine })), [{ start: 42, end: 42 }]);
    check("plage ouverte détectée", matchData.open.map((a) => ({ start: a.startLine, end: a.endLine })), [{ start: 7, end: undefined }]);
    check("plage inversée = jusqu'à la fin", matchData.reverse.map((a) => ({ start: a.startLine, end: a.endLine })), [{ start: 10, end: undefined }]);
    check("texte sans mention", matchData.empty, []);
  } catch (e) {
    console.error("mentions sim err:", e);
    check("mentions parse simulateur", false, true);
  }
  try {
    vm.runInContext(`
      if (typeof renderMentionHighlight === 'function') {
        currentSessionId = 'ses_mention';
        var input = document.getElementById('chat-message-input');
        input.value = 'blackbox @src/foo.ts done';
        renderMentionHighlight();
      }
    `, ctx);
    check("mention colorée dans --accent",
      highlightCodeEl.innerHTML.indexOf('mention-accent') >= 0, true);
    check("mention filename visible",
      highlightCodeEl.innerHTML.indexOf('src/foo.ts') >= 0, true);
  } catch (e) {
    console.error("highlight sim err:", e);
    check("highlight simulateur", false, true);
  }

 // 20b. Bandeau d'avertissement éphémère : attaché au-dessus du composer (emplacement des bandeaux)
  resetChatState();
  messagesPayload = { ok: true, messages: [] };
  infoPayload = null;
  warningBannerEl.hidden = true;
  elements["chat-warning-banner"] = warningBannerEl;
  try {
    vm.runInContext(`
      currentSessionId = 'ses_warn_sim';
      if (typeof showMentionWarning === 'function') showMentionWarning('Test : fichier non lisible.');
    `, ctx);
    check("warning banner affiche", warningBannerEl.hidden, false);
    check("warning banner contient le texte",
      warningBannerTextEl.textContent.indexOf('fichier non lisible') >= 0, true);
  } catch (e) {
    console.error("warning banner err:", e);
    check("warning banner rendu", false, true);
  }

 // 21. Nouvelle discussion : l'anneau d'usage ne reprend pas la session quittee.
  resetChatState();
  messagesPayload = { ok: true, messages: [] };
  infoPayload = null;
  vm.runInContext("updateUsageRing(87, 87000, 100000);", ctx);
  check("anneau : pourcentage affiche", usageRingTextEl.textContent, "87%");
  check("anneau : tokens en format compact", usageTokensEl.textContent, "(87.0K)");
  vm.runInContext("updateUsageRing(87, 87000, 100000, 99.9);", ctx);
  check("anneau : pourcentage caché", usageTokensEl.textContent, "(87.0K · 99.9% cached)");
  vm.runInContext("updateUsageRing(null, 5000, null, 88.0);", ctx);
  check("anneau sans limite : tokens et cache visibles",
    usageTokensEl.textContent, "(5.0K · 88.0% cached)");
  try {
    await vm.runInContext(`
      new Promise(function (resolve, reject) {
        currentSessionId = 'ses_usage_old';
        updateUsageRing(87, 87000, 100000);
        startNewSession().then(resolve, reject);
      })
    `, ctx);
    check("usage apres nouvelle session", usageRingTextEl.textContent, "0%");
    check("anneau apres nouvelle session", usageRingFgEl.style.strokeDasharray, "0 100");
  } catch (e) {
    console.error("usage ring sim err:", e);
    check("usage ring nouvelle session", false, true);
  }

 // 21. Raisonnement masqué (indicateur seul) et indicateur d'outil en cours
  resetChatState();
  try {
    const reasonLive = ctx.renderAgentItemHtml(
      { kind: "reasoning", text: "Court.", duration: "" }, "agent");
    check("reasoning court : visible sans chevron",
      reasonLive.indexOf("display:none") < 0 && reasonLive.indexOf("reasoning-toggle") < 0, true);
    check("reasoning : indicateur affiché",
      reasonLive.indexOf("chat-spinner") >= 0, true);
    const reasonLong = ctx.renderAgentItemHtml(
      { kind: "reasoning", text: "x".repeat(150), duration: "" }, "agent");
    check("reasoning long : replié et dépliable",
      reasonLong.indexOf("display:none") >= 0 && reasonLong.indexOf("reasoning-toggle") >= 0, true);
    const reasonDone = ctx.renderAgentItemHtml(
      { kind: "reasoning", text: "fini", duration: "2s" }, "agent");
    check("reasoning terminé : plus de spinner",
      reasonDone.indexOf("chat-spinner") < 0, true);
    const reasonDoneFlag = ctx.renderAgentItemHtml(
      { kind: "reasoning", text: "fini", duration: "", done: true }, "agent");
    check("reasoning terminé (done sans durée) : plus de spinner",
      reasonDoneFlag.indexOf("chat-spinner") < 0, true);
    const toolRunning = ctx.renderAgentItemHtml(
      { kind: "tool", tool: "bash", state: "running", tool_content: "$ ls" }, "agent");
    check("outil en cours : indicateur affiché",
      toolRunning.indexOf("chat-spinner") >= 0, true);
    const toolDone = ctx.renderAgentItemHtml(
      { kind: "tool", tool: "bash", state: "completed", tool_content: "$ ls" }, "agent");
    check("outil terminé : pas d'indicateur",
      toolDone.indexOf("chat-spinner") < 0, true);

 // Delta de raisonnement en direct : il reste un raisonnement replié.
    vm.runInContext("currentSessionId = 'ses_live'; remoteMessages = {};", ctx);
    ctx.handleSessionStreamEvent({ kind: "message", messageID: "msg_live", role: "agent" });
    ctx.handleSessionStreamEvent({ kind: "text_delta", messageID: "msg_live",
      partID: "prt_live", field: "reasoning", delta: "I should think" });
    check("delta de raisonnement : type reasoning",
      vm.runInContext("remoteMessages['msg_live'].items[0].kind", ctx), "reasoning");
    ctx.handleSessionStreamEvent({ kind: "message", messageID: "msg_live2", role: "agent" });
    ctx.handleSessionStreamEvent({ kind: "text_delta", messageID: "msg_live2",
      partID: "prt_live2", field: "text", delta: "Bonjour" });
    check("delta de texte : type text",
      vm.runInContext("remoteMessages['msg_live2'].items[0].kind", ctx), "text");

 // La colorisation des mots-clés ne doit jamais entrer dans le code,
 // sinon le HTML est échappé et affiché en clair.
    check("colorisation : code inline préservé",
      ctx.colorizeKeywords("`VALIDE` puis VALIDE"),
      "`VALIDE` puis <span class=\"kw-valide\">VALIDE</span>");
    check("colorisation : bloc de code préservé",
      ctx.colorizeKeywords("```\nEn attente\n```\nEn attente"),
      "```\nEn attente\n```\n<span class=\"kw-attente\">En attente</span>");
    const chargement = ctx.chatPlaceholder("Chargement de la session...", true);
    check("placeholder de chargement : spinner et texte",
      chargement.indexOf("chat-spinner") >= 0 && chargement.indexOf("Chargement de la session...") >= 0, true);

 // Outil Task : ligne en direct du sous-agent, puis bilan.
    vm.runInContext(`
      subagentStreams['ses_child_x'] = { source: null, retry: 0, timer: null };
      subagentState['ses_child_x'] = {
        agent: 'general', description: 'Run Hadji review', status: 'running',
        tools: [{ part_id: 'p1', tool: 'bash', state: 'running', label: 'Bash yarn verify:security' }],
      };
    `, ctx);
    const taskLive = ctx.renderAgentItemHtml({
      kind: "tool", tool: "task", state: "running",
      subagent: { session_id: "ses_child_x", agent: "general", description: "Run Hadji review", status: "running" },
    }, "agent");
    check("task : ligne du sous-agent en direct",
      taskLive.indexOf("Bash yarn verify:security") >= 0, true);
    const taskDone = ctx.renderAgentItemHtml({
      kind: "tool", tool: "task", state: "completed", duration: "2m 14s",
      subagent: { session_id: "ses_child_x", agent: "general", description: "Run Hadji review", status: "completed" },
    }, "agent");
    check("task terminé : outils et durée",
      taskDone.indexOf("1 outil(s)") >= 0 && taskDone.indexOf("2m 14s") >= 0, true);
    ctx.handleSubagentStreamEvent("ses_child_y", {
      kind: "part", item: { kind: "tool", part_id: "p2", tool: "read", file: "a.ts", state: "running" },
    });
    check("sous-agent : outil ajouté depuis le flux",
      vm.runInContext("subagentState['ses_child_y'].tools[0].label", ctx), "read a.ts");

 // Un Task terminé compte ses outils depuis l'historique de l'enfant
 // (pas seulement depuis le flux, qui peut être ouvert trop tard).
    messagesPayload = { ok: true, messages: [
      { items: [{ kind: "tool", part_id: "seed1", tool: "bash", file: "x.sh", state: "completed" }] },
    ] };
    ctx.renderAgentItemHtml({
      kind: "tool", tool: "task", state: "completed", duration: "1m",
      subagent: { session_id: "ses_seed", parent_id: "ses_parent_seed", agent: "general",
                  description: "Tâche", status: "completed" },
    }, "agent");
    await new Promise((resolve) => setTimeout(resolve, 20));
    check("task terminé : outils relus depuis l'historique",
      vm.runInContext("subagentState['ses_seed'].tools.length", ctx), 1);

 // Position parmi les sous-agents frères (General 2/3 de la TUI).
    childrenPayload = { ok: true, children: [
      { id: "ses_seed", time: { created: 1 } },
      { id: "ses_autre", time: { created: 2 } },
    ] };
    ctx.renderAgentItemHtml({
      kind: "tool", tool: "task", state: "completed",
      subagent: { session_id: "ses_seed", parent_id: "ses_parent_pos", agent: "general",
                  description: "Tâche", status: "completed" },
    }, "agent");
    await new Promise((resolve) => setTimeout(resolve, 20));
    check("task : position parmi les sous-agents",
      vm.runInContext("subagentState['ses_seed'].siblingCount", ctx), 2);
  } catch (e) {
    console.error("indicateurs sim err:", e);
    check("indicateurs raisonnement/outil", false, true);
  }

 // 22. Statut d'exécution global : l'indicateur suit un agent même hors écran
  resetChatState();
  statusPayload = { ok: true, statuses: { ses_a: { type: "busy" } } };
  await ctx.refreshRunningSessions();
  check("statut en cours lu au chargement",
    vm.runInContext("runningSessions['ses_a']", ctx), "busy");
  ctx.handleSessionEvent({ type: "session.status", properties: { sessionID: "ses_a", status: { type: "idle" } } });
  check("statut idle effacé",
    vm.runInContext("runningSessions['ses_a'] || ''", ctx), "");
  check("bouton stop retiré à la fin", sendBtnEl.textContent, "↑");
  await ctx.refreshRunningSessions(); // le statut serveur peut être en retard
  check("un statut en retard ne rallume pas l'indicateur",
    vm.runInContext("runningSessions['ses_a'] || ''", ctx), "");
  ctx.handleSessionEvent({ type: "session.status", properties: { sessionID: "ses_a", status: { type: "busy" } } });
  check("un nouveau run rallume l'indicateur",
    vm.runInContext("runningSessions['ses_a']", ctx), "busy");
  vm.runInContext("rememberSessionAgent('ses_a', 'ali.md')", ctx);
  check("agent manuel en cours pour la sidebar",
    vm.runInContext("Array.from(manualRunningAgents()).join(',')", ctx), "ali.md");
  ctx.handleSessionEvent({ type: "session.status", properties: { sessionID: "ses_a", status: { type: "idle" } } });
  check("agent manuel retiré à la fin du run",
    vm.runInContext("Array.from(manualRunningAgents()).join(',')", ctx), "");
  resetChatState();
  inputEl._focused = false;
  await ctx.loadSessionMessages("ses_b");
  check("focus saisie après ouverture d'une session", inputEl._focused, true);
 // Le rAF de fin de chargement est annulé dès l'envoi du message.
  let rafCb = null, rafCancelled = false;
  ctx.requestAnimationFrame = (cb) => { rafCb = cb; return 42; };
  ctx.cancelAnimationFrame = () => { rafCancelled = true; };
  inputEl._focused = false;
  ctx.focusChatInputAfterOpen();
  check("focus rAF pas encore appliqué", inputEl._focused, false);
  ctx.cancelChatInputFocus();
  check("rAF annulé à l'envoi", rafCancelled, true);
  if (rafCb) rafCb();
  check("rAF annulé ne focalise plus", inputEl._focused, false);
  ctx.focusChatInputAfterOpen();
  if (rafCb) rafCb();
  check("rAF de chargement focalise", inputEl._focused, true);
 // Arrêt watcher : les deux boutons sont désactivés, spinner sur Arrêt…
  vm.runInContext("watcherRunning = true; watcherBusy = 'stop'; updateWatcherUI();", ctx);
  check("arrêt watcher : démarrer désactivé", btnWatcherStartEl.disabled, true);
  check("arrêt watcher : arrêter désactivé", btnWatcherStopEl.disabled, true);
  check("arrêt watcher : spinner visible", btnWatcherStopEl.innerHTML.includes("watcher-spinner"), true);
  check("arrêt watcher : statut arrêt", watcherControlStatusEl.textContent, "arrêt…");
  vm.runInContext("watcherRunning = false; watcherBusy = ''; updateWatcherUI();", ctx);
  check("watcher arrêté : démarrer actif", btnWatcherStartEl.disabled, false);
  check("watcher arrêté : arrêter désactivé", btnWatcherStopEl.disabled, true);
  check("watcher arrêté : libellés restaurés", btnWatcherStopEl.innerHTML, "Arrêter le watcher");
  delete ctx.requestAnimationFrame;
  delete ctx.cancelAnimationFrame;
  statusPayload = null;

 // 23. Pastilles de pied de message : U côté user, monogramme côté agent.
  resetChatState();
  messagesPayload = { ok: true, messages: SIX_MESSAGES.slice() };
  infoPayload = null;
  await ctx.loadSessionMessages("ses_a");
  const firstUser = convEl.children.find((el) => el.classList.contains("user"));
  const userRow = firstUser && firstUser.children[0];
  const userCol = userRow && userRow.children[0];
  const userAvatar = userRow && userRow.children[1];
  check("avatar U a droite de la colonne user",
    userAvatar && userAvatar.classList.contains("avatar-user") ? userAvatar.textContent : "", "U");
  check("avatar user hors de la ligne heure/copy/revert",
    userCol.children[1].textContent.indexOf("avatar") < 0, true);
  resetChatState();
  messagesPayload = { ok: true, messages: [
    { role: "agent", text: "Partiel", message_id: "msg_a_mid", seq: 1, series_end: false,
      items: [{ kind: "text", text: "Partiel", part_id: "prt_mid" }] },
    { role: "agent", text: "Fini", message_id: "msg_a_foot", seq: 2, series_end: true,
      model: "opencode/big-pickle", duration: "4.0s", tok_s: "150.0 tok/s",
      items: [{ kind: "text", text: "Fini", part_id: "prt_foot" }] }] };
  await ctx.loadSessionMessages("ses_a");
  const footHtml = convEl.children.map((c) => String(c._html || "")).join("\n");
  check("avatar agent et fragments dans un parent unique",
    footHtml.indexOf("chat-row--agent") >= 0 && footHtml.indexOf("chat-col--agent") >= 0, true);
  check("une pastille par bloc agent", (footHtml.match(/avatar-agent/g) || []).length, 2);
  check("fin de serie marquee pour la pastille visible",
    (footHtml.match(/chat-row--series-end/g) || []).length, 1);
  const mono = footHtml.match(/avatar-agent[^>]*>([A-Za-z]{2})</);
  check("avatar agent = 2 lettres", mono ? mono[1].length : 0, 2);
  check("pied agent : tok/s affiche", footHtml.indexOf("150.0 tok/s") >= 0, true);
  check("pied agent : modele humanise", footHtml.indexOf("Big Pickle") >= 0 && footHtml.indexOf("opencode/big-pickle") < 0, true);
  resetChatState();
  ctx.renderStreamItemInPlace({ message_id: "msg_live", role: "agent" },
    { kind: "text", text: "En direct", part_id: "prt_live" });
  const liveRows = convEl.querySelectorAll(".chat-row--agent");
  check("avatar visible en direct pendant la reponse",
    liveRows.length >= 1 && liveRows[liveRows.length - 1].classList.contains("is-last-avatar"), true);

 // 24. Bloc collé multi-lignes (console) : texte brut, sans Markdown.
  resetChatState();
  messagesPayload = { ok: true, messages: [
    { role: "user", text: "lawi@datasas:$ cd ~\n~~b~~\n- c", message_id: "msg_u_plain", seq: 1 }] };
  await ctx.loadSessionMessages("ses_a");
  const plain = convEl.querySelectorAll(".chat-bubble-body--plain");
  check("bloc colle rendu en texte brut", plain.length, 1);
  check("markdown non interprete dans un bloc colle",
    String(plain[0] && plain[0]._html).indexOf("~~b~~") >= 0, true);

 // 25. Question interrompue : la partie d'outil passe en etat terminal.
  vm.runInContext(`
    remoteMessages = { m1: { items: [
      { kind: 'tool', tool: 'question', state: 'running', part_id: 'p1' },
      { kind: 'tool', tool: 'read', state: 'running', part_id: 'p2' } ] } };
    var __rendered = [];
    var __orig = renderStreamItemInPlace;
    renderStreamItemInPlace = function (msg, item) { __rendered.push(item.part_id + ':' + item.state); };
    settleQuestionItems('ses_a');
    renderStreamItemInPlace = __orig;
  `, ctx);
  check("question interrompue marquee terminee",
    vm.runInContext("remoteMessages.m1.items[0].state", ctx), "completed");
  check("autre outil non touche",
    vm.runInContext("remoteMessages.m1.items[1].state", ctx), "running");
  vm.runInContext(`
    var __orig2 = renderStreamItemInPlace;
    renderStreamItemInPlace = function () {};
    settleToolItems('ses_a');
    renderStreamItemInPlace = __orig2;
  `, ctx);
  check("autre outil solde en fin de tour",
    vm.runInContext("remoteMessages.m1.items[1].state", ctx), "completed");

  // 25b. Tour interrompu en direct : pied Interrompu sans rechargement.
  resetChatState();
  messagesPayload = { ok: true, messages: [
    { role: "user", text: "Q", message_id: "msg_u9", seq: 1 },
    { role: "agent", text: "R", message_id: "msg_a9", seq: 2, series_end: true,
      model: "opencode/big-pickle", duration: "4.0s", tok_s: "10.0 tok/s",
      items: [{ kind: "tool", tool: "read", state: "running", part_id: "prt_9" }] } ] };
  await ctx.loadSessionMessages("ses_a");
  vm.runInContext("handleSessionStreamEvent({kind:'idle', interrupted:true, sessionID:'ses_a'});", ctx);
  let interruptedShown = false;
  for (let i = 0; i < 50 && !interruptedShown; i++) {
    await new Promise((r) => setTimeout(r, 100));
    interruptedShown = allText(convEl).indexOf("Interrompu") >= 0;
  }
  check("tour interrompu en direct : pied Interrompu", interruptedShown, true);
  check("tour interrompu : duree conservee avant Interrompu",
    allText(convEl).indexOf("4.0s") >= 0 && allText(convEl).indexOf("10.0 tok/s") >= 0, true);

 // 26. session.error (abort TUI) : indicateur et stop retires, pas de bandeau.
  resetChatState();
  vm.runInContext(`
    runningSessions['ses_a'] = 'busy';
    workingSessions.add('ses_a');
    sessionStreaming['ses_a'] = true;
    showAgentWorkingIndicator('ses_a');
    setSendButtonState('stop');
    hideAgentErrorBanner();
  `, ctx);
  ctx.handleSessionEvent({
    type: "session.error",
    properties: { sessionID: "ses_a",
      error: { name: "MessageAbortedError", data: { message: "Aborted" } } },
  });
  check("session.error abort -> indicateur masque", agentWorkingEl.hidden, true);
  check("session.error abort -> bouton Envoyer", sendBtnEl.textContent, "↑");
  check("session.error abort -> session plus en cours",
    vm.runInContext("runningSessions['ses_a'] || ''", ctx), "");
  check("session.error abort -> pas de bandeau d'erreur", agentErrorBannerEl.hidden, true);

 // 27. Question refusee : comme la TUI, le tour se termine et le bandeau ferme.
  resetChatState();
  vm.runInContext(`
    runningSessions['ses_a'] = 'busy';
    workingSessions.add('ses_a');
    pendingQuestion = { requestID: 'que_x', sessionID: 'ses_a',
      questions: [], answers: [], customs: [], tab: 0 };
    renderQuestionBanner();
    remoteMessages = { m1: { message_id: 'm1', items: [
      { kind: 'tool', tool: 'question', state: 'running', part_id: 'p1' } ] } };
  `, ctx);
  ctx.handleSessionEvent({
    type: "question.rejected",
    properties: { sessionID: "ses_a", requestID: "que_x" },
  });
  check("question refusee -> bandeau ferme",
    vm.runInContext("pendingQuestion === null", ctx), true);
  check("question refusee -> session idle",
    vm.runInContext("runningSessions['ses_a'] || ''", ctx), "");
  check("question refusee -> item terminal",
    vm.runInContext("remoteMessages.m1.items[0].state", ctx), "completed");
  check("question refusee -> bouton Envoyer", sendBtnEl.textContent, "↑");

 // 28. Rechargement : un message agent incomplet mais session idle (abort TUI)
 // n'affiche plus l'indicateur ni le stop.
  resetChatState();
  messagesPayload = { ok: true, messages: [
    { role: "user", text: "x", message_id: "u1", seq: 1 },
    { role: "agent", text: "travail...", message_id: "a1", seq: 2, completed: null,
      items: [{ kind: "tool", tool: "question", state: "running", part_id: "p1" }] },
  ] };
  statusPayload = { ok: true, statuses: {} };
  infoPayload = null;
  vm.runInContext(`
    currentSessionId = 'ses_old';
    runningSessions = {};
    workingSessions.clear();
    sessionStreaming = {};
    document.getElementById('chat-agent-working').hidden = false;
  `, ctx);
  await ctx.loadSessionMessages("ses_a");
  check("reload session idle -> indicateur masque", agentWorkingEl.hidden, true);
  check("reload session idle -> bouton Envoyer", sendBtnEl.textContent, "↑");
  check("reload session idle -> question non en cours",
    vm.runInContext("remoteMessages['a1'].items[0].state", ctx), "completed");
  statusPayload = null;

 // 29. Permission resolue hors GUI (TUI) : la liste serveur vide ferme la modal.
  resetChatState();
  vm.runInContext(`
    pendingPermission = { request: { id: 'per_tui', sessionID: 'ses_a',
      permission: 'bash', patterns: [], always: [], metadata: {} } };
  `, ctx);
  pendingPayload = { ok: true, permission: [], question: [] };
  await ctx.refreshPendingQuiet();
  check("permission resolue ailleurs -> modal fermee",
    vm.runInContext("pendingPermission === null", ctx), true);
  pendingPayload = null;

 // 30. Bloc de code : les wrappers <pre><code class="language-* hljs"> sont
 // remplaces par un conteneur simple, le contenu colore est conserve.
  vm.runInContext(`
    var host = document.createElement('div');
    var pre = document.createElement('pre');
    var code = document.createElement('code');
    code.className = 'language-bash hljs';
    var span = document.createElement('span');
    span.textContent = 'git status';
    code.appendChild(span);
    pre.appendChild(code);
    host.appendChild(pre);
    unwrapHighlightedCode(code);
    globalThis.__hostChildren = host.children.length;
    globalThis.__hostFirstTag = host.children[0] && host.children[0].tagName;
    globalThis.__hostFirstClass = host.children[0] && host.children[0].className;
    globalThis.__hostFirstContent = host.children[0] && host.children[0].children.length;
  `, ctx);
  check("pre et code remplaces par un conteneur",
    vm.runInContext("__hostFirstTag", ctx), "DIV");
  check("conteneur sans classe hljs",
    vm.runInContext("__hostFirstClass", ctx), "chat-code-block");
  check("contenu colore conserve dans le conteneur",
    vm.runInContext("__hostFirstContent", ctx), 1);
  check("un seul conteneur de code",
    vm.runInContext("__hostChildren", ctx), 1);

 // 31. Code inline des bulles agents : plus de balise <code>, mot garde en
 // vert via un span ; les blocs <pre> ne sont pas touches.
  check("code inline remplace par un span vert",
    ctx.unwrapInlineCode('<p>un <code>mot</code> ici</p>'),
    '<p>un <span class="md-code-inline">mot</span> ici</p>');
  check("code d'un bloc pre conserve",
    ctx.unwrapInlineCode('<pre><code class="language-bash">ls</code></pre><p><code>x</code></p>'),
    '<pre><code class="language-bash">ls</code></pre><p><span class="md-code-inline">x</span></p>');

 // 32. Heure de la bulle user : 24 h, jamais AM/PM.
  check("heure 24h matin", ctx.formatClock(new Date(2026, 0, 1, 8, 5)), "08:05");
  check("heure 24h midi", ctx.formatClock(new Date(2026, 0, 1, 12, 0)), "12:00");
  check("heure 24h soir", ctx.formatClock(new Date(2026, 0, 1, 22, 0)), "22:00");
  check("heure 24h nuit", ctx.formatClock(new Date(2026, 0, 1, 19, 30)), "19:30");

 // 33. Familles d'evenements (A) : une seule famille par item, portee par le
 // wrapper (donc identique en direct et au rechargement).
  const familyOf = (item) => vm.runInContext("eventFamily(" + JSON.stringify(item) + ")", ctx);
  check("famille raisonnement", familyOf({ kind: "reasoning" }), "thinking");
  check("famille outil en cours", familyOf({ kind: "tool", tool: "bash", state: "running" }), "tool");
  check("famille resultat", familyOf({ kind: "tool", tool: "bash", state: "completed" }), "result");
  check("famille erreur", familyOf({ kind: "tool", tool: "bash", state: "error", error: "x" }), "error");
  check("famille question en attente", familyOf({ kind: "tool", tool: "question", state: "running" }), "request");
  check("famille retry", familyOf({ kind: "retry" }), "retry");
  check("famille texte", familyOf({ kind: "text" }), "text");

  const reasoningHtml = ctx.renderAgentItemHtml({ kind: "reasoning", text: "court", duration: "" }, "agent");
  const toolHtml = ctx.renderAgentItemHtml({ kind: "tool", tool: "bash", state: "running", tool_content: "$ ls" }, "agent");
  const doneHtml = ctx.renderAgentItemHtml({ kind: "tool", tool: "bash", state: "completed", tool_content: "$ ls" }, "agent");
  const errHtml = ctx.renderAgentItemHtml({ kind: "tool", tool: "bash", state: "error", error: "echec" }, "agent");
  const questionHtml = ctx.renderAgentItemHtml({ kind: "tool", tool: "question", state: "running" }, "agent");
  check("raisonnement classe thinking",
    reasoningHtml.indexOf("ev-thinking") >= 0 && reasoningHtml.indexOf('data-family="thinking"') >= 0, true);
  check("outil en cours classe tool", toolHtml.indexOf("ev-tool") >= 0, true);
  check("outil termine classe result",
    doneHtml.indexOf("ev-result") >= 0 && doneHtml.indexOf("chat-spinner") < 0, true);
  check("erreur classe error", errHtml.indexOf("ev-error") >= 0, true);
  check("erreur visible sans clic", errHtml.indexOf('tool-error-content" style="display:block;"') >= 0, true);
  check("question en attente classe request", questionHtml.indexOf("ev-request") >= 0, true);
  const countFamilies = (html) => (String(html).match(/ev-(thinking|tool|result|error|request|retry|meta|text)/g) || []).length;
  check("une seule famille par item",
    [reasoningHtml, toolHtml, doneHtml, errHtml, questionHtml].map(countFamilies), [1, 1, 1, 1, 1]);

 // 34. Filtres de trace (C) : masquer sans interrompre.
  const kindOf = (item) => vm.runInContext("toolKindOf(" + JSON.stringify(item) + ")", ctx);
  check("type d'outil bash", kindOf({ kind: "tool", tool: "bash" }), "bash");
  check("type d'outil edit", kindOf({ kind: "tool", tool: "write" }), "edit");
  check("type d'outil read", kindOf({ kind: "tool", tool: "grep" }), "read");
  check("type d'outil task", kindOf({ kind: "tool", tool: "task" }), "task");
  check("type d'outil browser", kindOf({ kind: "tool", tool: "playwright_browser_navigate" }), "browser");
  check("type d'outil mcp", kindOf({ kind: "tool", tool: "mcp__serveur__outil" }), "mcp");
  check("type d'outil web", kindOf({ kind: "tool", tool: "websearch" }), "web");
  check("type d'outil plan", kindOf({ kind: "tool", tool: "todowrite" }), "plan");
  const visible = (input, patch) => vm.runInContext(
    "traceItemVisible(" + JSON.stringify(input) + ", Object.assign(defaultTraceFilters(), " + JSON.stringify(patch) + "))", ctx);
  check("onglet thinking : thinking visible", visible({ family: "thinking" }, { tab: "thinking" }), true);
  check("onglet thinking : outil masque", visible({ family: "tool" }, { tab: "thinking" }), false);
  check("onglet tools : outil visible", visible({ family: "tool" }, { tab: "tools" }), true);
  check("onglet tools : resultat visible", visible({ family: "result" }, { tab: "tools" }), true);
  check("onglet tools : thinking masque", visible({ family: "thinking" }, { tab: "tools" }), false);
  check("onglet errors : erreur visible", visible({ family: "error" }, { tab: "errors" }), true);
  check("onglet requests : demande visible", visible({ family: "request" }, { tab: "requests" }), true);
  check("resultat masque par la case", visible({ family: "result" }, { hideResults: true }), false);
  check("sous-filtre outil", visible({ family: "tool", toolKind: "bash" }, { tab: "tools", toolKinds: ["edit"] }), false);
  check("sous-filtre outil accepte", visible({ family: "tool", toolKind: "bash" }, { tab: "tools", toolKinds: ["bash"] }), true);
  check("bascule outil independante",
    ctx.toggleToolKind(["bash", "edit"], "bash").join(","), "edit");
  check("bascule outil ajoute",
    ctx.toggleToolKind(["edit"], "bash").join(","), "edit,bash");
  check("outil inconnu (invalid) classe Autres",
    kindOf({ kind: "tool", tool: "invalid" }), "other");
  check("outil inconnu filtre comme les autres",
    visible({ family: "tool", toolKind: "other" }, { tab: "tools", toolKinds: ["bash"] }), false);
  check("outil inconnu visible si Autres selectionne",
    visible({ family: "tool", toolKind: "other" }, { tab: "tools", toolKinds: ["other"] }), true);
  check("aucun outil selectionne ne laisse rien passer",
    visible({ family: "tool", toolKind: "other" }, { tab: "tools", toolKinds: [] }), false);
  check("MCP inclut les outils navigateur",
    visible({ family: "tool", toolKind: "browser" }, { tab: "tools", toolKinds: ["mcp"] }), true);
  check("Browser n'inclut pas MCP",
    visible({ family: "tool", toolKind: "mcp" }, { tab: "tools", toolKinds: ["browser"] }), false);
  vm.runInContext("traceFilters.toolKinds = TRACE_TOOL_KIND_KEYS.slice();", ctx);
  check("libelle tools complet", ctx.traceToolsLabel(), "Tools");
  vm.runInContext("traceFilters.toolKinds = ['bash'];", ctx);
  check("libelle tools un outil", ctx.traceToolsLabel(), "Tools \u2022 Bash");
  vm.runInContext("traceFilters.toolKinds = ['bash', 'edit'];", ctx);
  check("libelle tools plusieurs", ctx.traceToolsLabel(), "Tools +2");
  vm.runInContext("traceFilters.toolKinds = [];", ctx);
  check("libelle tools aucun", ctx.traceToolsLabel(), "Tools \u2022 aucun");
  vm.runInContext("traceFilters.toolKinds = TRACE_TOOL_KIND_KEYS.slice();", ctx);
  check("recherche insensible a la casse", visible({ family: "text", text: "Bonjour" }, { search: "bonJ" }), true);
  check("texte visible dans l'onglet Tout", visible({ family: "text", text: "x" }, { tab: "all" }), true);
  check("texte masque hors de l'onglet Tout", visible({ family: "text", text: "x" }, { tab: "thinking" }), false);
  check("texte visible dans l'onglet Text", visible({ family: "text", text: "x" }, { tab: "text" }), true);
  check("thinking masque dans l'onglet Text", visible({ family: "thinking" }, { tab: "text" }), false);
  vm.runInContext(`
    var __f = defaultTraceFilters();
    __f.tab = 'tools';
    __f.toolKinds = ['bash'];
    __f.hideResults = true;
    saveTraceFilters('ses_filters_test', __f);
    globalThis.__loadedFilters = loadTraceFilters('ses_filters_test');
  `, ctx);
  check("filtres persistes : onglet", vm.runInContext("__loadedFilters.tab", ctx), "tools");
  check("filtres persistes : outils", vm.runInContext("__loadedFilters.toolKinds.join(',')", ctx), "bash");
  check("filtres persistes : resultats", vm.runInContext("__loadedFilters.hideResults", ctx), true);

 // 35. Page Activite (D) : etat des sessions et resume.
  check("statut busy actif", ctx.activityIsActive({ type: "busy" }), true);
  check("statut retry actif", ctx.activityIsActive({ type: "retry" }), true);
  check("statut idle inactif", ctx.activityIsActive({ type: "idle" }), false);
  const activityItems = [
    { kind: "tool", tool: "bash", state: "completed" },
    { kind: "tool", tool: "task", state: "running", subagent: { status: "running" } },
    { kind: "tool", tool: "task", state: "completed", subagent: { status: "completed" } },
    { kind: "tool", tool: "edit", state: "running", file: "a.ts" },
  ];
  check("outil courant = dernier en cours",
    ctx.activityToolLabel(ctx.activityCurrentTool(activityItems)), "edit a.ts");
  check("sous-agents actifs", ctx.activitySubagentCount(activityItems), 1);
  check("duree du tour", ctx.activityElapsedLabel(1000, 1000 + 65 * 1000), "1 min 05 s");
  check("duree inconnue", ctx.activityElapsedLabel(0, 0), "");
  check("debut du tour = dernier message agent",
    ctx.activityTurnStart([{ role: "agent", time_raw: 10 }, { role: "user" }, { role: "agent", time_raw: 20 }]), 20);
  vm.runInContext(`
    activityData = {
      agents: [],
      sessionsByAgent: { ali: [
        { session: 'old', created: 1, updated: 30 },
        { session: 'new', created: 2, updated: 10 },
        { session: 'run', created: 3, updated: 20 },
      ] },
      statuses: { run: { type: 'busy' } },
      pendingBySession: {},
    };
    globalThis.__targetDefault = activityTraceTargetForAgent('ali');
    globalThis.__targetExplicit = activityTraceTargetForAgent('ali', 'old');
  `, ctx);
  check("trace cible : dernière session utilisée d'abord", vm.runInContext("__targetDefault", ctx), "old");
  check("trace cible : session choisie", vm.runInContext("__targetExplicit", ctx), "old");

 // 36. Page Activite : rendu des sessions actives et des compteurs.
  vm.runInContext(`
    activityData = { agents: [],
                     sessionsByAgent: { ali: [{ session: 's1', cost: '$0.50' }, { session: 's2', cost: '$0.25' }] },
                     statuses: {}, pendingBySession: {} };
  `, ctx);
  ctx.renderActivityRows([{
    sessionID: "ses_a", agentFile: "ali", title: "Travail en cours", status: "busy",
    currentTool: { kind: "tool", tool: "bash", tool_content: "$ ls" },
    subagentCount: 2, pendingPermission: 1, pendingQuestion: 1,
    start: Date.now() - 65000, usage: 12,
  }]);
  check("activite : compteur sessions du projet", activityActiveCountEl.textContent, "2");
  check("activite : coût du projet", ctx.activityProjectCost(), 0.75);
  check("activite : titre rendu", activityListEl.innerHTML.indexOf("Travail en cours") >= 0, true);
  check("activite : outil courant", activityListEl.innerHTML.indexOf("bash") >= 0, true);
  check("activite : badges", activityListEl.innerHTML.indexOf("# 2") >= 0, true);
  check("activite : contexte", activityListEl.innerHTML.indexOf("12 % contexte") >= 0, true);
  ctx.renderActivityRows([]);
  check("activite : etat vide", activityListEl.innerHTML.indexOf("Aucune session active") >= 0, true);
  check("activite : total conserve sans session active",
    activityActiveCountEl.textContent, "2");
  vm.runInContext("activityData.projectSessions = 7;", ctx);
  check("activite : compteur serveur prioritaire", ctx.activityProjectSessionCount(), 7);

 // 37. Code inline en streaming : le role « assistant » est traite comme
 // « agent », donc plus de balise <code> sans actualiser la page.
  ctx.marked = { parse: function (text) { return String(text).replace(/`([^`]+)`/g, "<code>$1</code>"); } };
  ctx.DOMPurify = { sanitize: function (html) { return html; } };
  const liveMd = ctx.renderChatMarkdown("un `mot` ici", "assistant");
  check("assistant : pas de balise code", liveMd.indexOf("<code>") < 0, true);
  check("assistant : mot en span md-code-inline", liveMd.indexOf('class="md-code-inline"') >= 0, true);
  const agentMd = ctx.renderChatMarkdown("un `mot` ici", "agent");
  check("agent : pas de balise code", agentMd.indexOf("<code>") < 0, true);
  delete ctx.marked;
  delete ctx.DOMPurify;

 // 38. Page Activite : resume par agent, cartes et panneau selectionne.
  vm.runInContext(`
    activityData = {
      agents: [
        { agent_file: 'ali', display_name: 'Ali', role: 'build-front' },
        { agent_file: 'bamse', display_name: 'Bamse', role: 'build-back' },
      ],
      sessionsByAgent: {
        ali: [
          { session: 's1', title: 'Discussion A', cost: '$0.50', tokens: 100, created: 10, model: 'opencode/a' },
          { session: 's2', title: 'Discussion B', cost: '$0.25', tokens: 200, created: 20, model: 'opencode/b' },
        ],
        bamse: [],
      },
      statuses: { s1: { type: 'busy' }, s2: { type: 'idle' } },
      pendingBySession: { s1: { permission: 1, question: 2 } },
    };
    activitySelectedAgent = 'ali';
    globalThis.__summary = activityAgentSummary('ali', activityData.sessionsByAgent.ali);
    renderActivityAgentCards();
    renderActivityAgentPanel();
  `, ctx);
  check("resume agent : actives", vm.runInContext("__summary.active", ctx), 1);
  check("resume agent : sessions", vm.runInContext("__summary.total", ctx), 2);
  check("resume agent : cout", vm.runInContext("__summary.cost", ctx), 0.75);
  check("resume agent : tokens", vm.runInContext("__summary.tokens", ctx), 300);
  check("resume agent : demandes", vm.runInContext("__summary.pending", ctx), 3);
  check("resume agent : derniere activite", vm.runInContext("__summary.last", ctx), 20);
  check("resume agent : modeles", vm.runInContext("__summary.models.join(',')", ctx), "opencode/a,opencode/b");
  check("cartes agents : une carte par agent",
    (activityAgentCardsEl.innerHTML.match(/class="activity-agent-card/g) || []).length, 2);
  check("cartes agents : selection",
    activityAgentCardsEl.innerHTML.indexOf("activity-agent-card--selected") >= 0, true);
  check("cartes agents : active", activityAgentCardsEl.innerHTML.indexOf("1 active") >= 0, true);
  check("panneau agent : titre", activityAgentTitleEl.textContent, "Ali");
  check("panneau agent : kpi actives", activityAgentKpisEl.innerHTML.indexOf("Sessions actives") >= 0, true);
  check("panneau agent : sessions listees", activityAgentSessionsEl.innerHTML.indexOf("Discussion A") >= 0, true);
  check("agents dedoublonnes",
    ctx.dedupeAgentEntries([{ agent_file: "ali" }, { agent_file: "bamse" }, { agent_file: "ali" }])
      .map((a) => a.agent_file).join(","), "ali,bamse");

  const traceThinking = ctx.renderActivityTraceItem({ kind: "reasoning", text: "je réfléchis", part_id: "p1" });
  check("trace : famille thinking", traceThinking.indexOf('data-family="thinking"') >= 0, true);
  check("trace : aucun wrapper pre/code",
    traceThinking.indexOf("<pre") < 0 && traceThinking.indexOf("<code") < 0, true);
  const traceTool = ctx.renderActivityTraceItem({ kind: "tool", tool: "bash", state: "running", file: "a.sh" });
  check("trace : type d'outil", traceTool.indexOf('data-tool-kind="bash"') >= 0, true);

 // 39. Pagination de la discussion : URL par tours, libelle et page ancienne.
  check("url messages paginee",
    ctx.chatMessagesUrl("ses_a"), "/api/chat/session/ses_a/messages?turns=4&limit=60");
  check("url messages avec curseur",
    ctx.chatMessagesUrl("ses_a", 12), "/api/chat/session/ses_a/messages?turns=4&limit=60&before=12");
  check("url messages complete",
    ctx.chatMessagesUrl("ses_a", null, 0), "/api/chat/session/ses_a/messages");
  vm.runInContext(
    "chatMessagePage = { sessionId: 'ses_a', hasMore: true, nextBefore: 5, total: 40, loaded: 15, loadingOlder: false };",
    ctx);
  check("libelle anciens messages",
    ctx.chatLoadOlderLabel(), "------- Afficher les anciens messages (25 restants) -------");
  ctx.renderLoadOlderRow();
  check("ligne anciens messages en tete",
    convEl.children[0] && convEl.children[0].id, "chat-load-older");
  messagesPayload = { ok: true, has_more: false, next_before: null, total: 40, messages: [
    { role: "user", text: "vieux 1", message_id: "msg_old1", seq: 3 },
    { role: "agent", text: "vieux 2", message_id: "msg_old2", seq: 4,
      items: [{ kind: "text", text: "vieux 2", part_id: "p_old2" }] },
  ] };
  const beforeChildren = convEl.children.length;
  await ctx.loadOlderMessages();
  check("page ancienne ajoutee", convEl.children.length > beforeChildren, true);
  check("plus de page ancienne apres chargement",
    vm.runInContext("chatMessagePage.hasMore", ctx), false);
  check("messages anciens comptes",
    vm.runInContext("chatMessagePage.loaded", ctx), 17);
  messagesPayload = { ok: true, messages: [] };
  convEl.children = [];
  vm.runInContext(
    "chatMessagePage = { sessionId: '', hasMore: false, nextBefore: null, total: 0, loaded: 0, loadingOlder: false };",
    ctx);

 // 40. Menu Tools : rendu du menu deroulant et resume de la selection.
  vm.runInContext(`
    traceContextKey = 'activity:ali';
    activityTraceSessionId = 's1';
    traceSourceItems = [
      { kind: 'tool', tool: 'bash' },
      { kind: 'tool', tool: 'bash' },
      { kind: 'tool', tool: 'edit' },
    ];
    traceFilters = defaultTraceFilters();
    traceFilters.tab = 'tools';
    traceFilters.toolKinds = ['bash'];
    traceToolsMenuOpen = true;
    renderTraceFilters();
  `, ctx);
  check("menu tools visible", traceFilterToolsEl.hidden, false);
  check("menu tools liste bash", traceFilterToolsEl.innerHTML.indexOf("Bash") >= 0, true);
  check("menu tools compteur bash", traceFilterToolsEl.innerHTML.indexOf(">2<") >= 0, true);
  check("onglet tools actif", traceFilterChipsEl.innerHTML.indexOf("trace-tab--active") >= 0, true);
  check("onglet tools resume selection",
    traceFilterChipsEl.innerHTML.indexOf("Tools \u2022 Bash") >= 0, true);
  check("menu tools action selectionner",
    traceFilterToolsEl.innerHTML.indexOf("Tout sélectionner") >= 0, true);
  vm.runInContext(
    "traceFilters.toolKinds = TRACE_TOOL_KIND_KEYS.slice(); traceToolsMenuOpen = true; renderTraceFilters();",
    ctx);
  check("menu tools action deselectionner",
    traceFilterToolsEl.innerHTML.indexOf("Tout désélectionner") >= 0, true);
  vm.runInContext("traceToolsMenuOpen = false; renderTraceFilters();", ctx);
  check("menu tools masque quand ferme", traceFilterToolsEl.hidden, true);

 // 42. Graphiques : agrégations pures (aucun canvas requis).
  vm.runInContext(`
    activityData = {
      agents: [
        { agent_file: 'ali', display_name: 'Ali' },
        { agent_file: 'bamse', display_name: 'Bamse' },
      ],
      sessionsByAgent: {
        ali: [
          { session: 's1', title: 'A', cost: '$0.50', tokens: 100, created: 1 },
          { session: 's2', title: 'B', cost: '$0.25', tokens: 200, created: 2 },
        ],
        bamse: [ { session: 's3', title: 'C', cost: '$1.00', tokens: 500, created: 3 } ],
      },
      statuses: { s1: { type: 'busy' }, s2: { type: 'idle' }, s3: { type: 'retry' } },
      pendingBySession: {},
    };
    globalThis.__costByAgent = activityCostByAgent(activityData.agents, activityData.sessionsByAgent);
    globalThis.__sessionsByAgent = activitySessionsByAgent(activityData.agents, activityData.sessionsByAgent, activityData.statuses);
    globalThis.__tokensByAgent = activityTokensByAgent(activityData.agents, activityData.sessionsByAgent);
    globalThis.__share = activitySessionShare(activityData.agents, activityData.sessionsByAgent);
    globalThis.__familyDist = traceFamilyDistribution([
      { kind: 'tool', tool: 'bash' }, { kind: 'tool', tool: 'bash' },
      { kind: 'tool', tool: 'playwright_browser_click' },
    ]);
    globalThis.__topTools = traceTopToolData([
      { kind: 'tool', tool: 'bash' }, { kind: 'tool', tool: 'bash' },
      { kind: 'tool', tool: 'read' },
    ], 8);
  `, ctx);
  check("graphique : coût par agent",
    vm.runInContext("__costByAgent.labels.join(',')", ctx), "Bamse,Ali");
  check("graphique : coût par agent valeurs",
    vm.runInContext("__costByAgent.values.join(',')", ctx), "1,0.75");
  check("graphique : sessions actives", vm.runInContext("__sessionsByAgent.active.join(',')", ctx), "1,1");
  check("graphique : sessions inactives", vm.runInContext("__sessionsByAgent.inactive.join(',')", ctx), "1,0");
  check("graphique : initiales des agents",
    vm.runInContext("__sessionsByAgent.labels.join(',')", ctx), "AL,BA");
  check("graphique : noms complets en infobulle",
    vm.runInContext("__sessionsByAgent.fullLabels.join(',')", ctx), "Ali,Bamse");
  check("graphique : tokens par agent",
    vm.runInContext("__tokensByAgent.labels.join(',')", ctx), "AL,BA");
  check("graphique : noms des agents en infobulle tokens",
    vm.runInContext("__tokensByAgent.fullLabels.join(',')", ctx), "Ali,Bamse");
  check("graphique : tokens par agent valeurs",
    vm.runInContext("__tokensByAgent.values.join(',')", ctx), "300,500");
  vm.runInContext(`
    globalThis.__tokensAll = activityTokensByAgent([
      { agent_file: 'nasuya', display_name: 'Nasuya' },
      { agent_file: 'ali', display_name: 'Ali' },
      { agent_file: 'bamse', display_name: 'Bamse' },
      { agent_file: 'hadji', display_name: 'Hadji' },
      { agent_file: 'hifadhui', display_name: 'Hifadhui' },
      { agent_file: 'zawadi', display_name: 'Zawadi' },
    ], { ali: [{ tokens: 4000 }], bamse: [{ tokens: 1200000 }] });
  `, ctx);
  check("graphique tokens : six agents dans l'ordre",
    vm.runInContext("__tokensAll.labels.join(',')", ctx), "NA,AL,BA,HA,HI,ZA");
  check("graphique tokens : zéros conservés",
    vm.runInContext("__tokensAll.values.join(',')", ctx), "0,4000,1200000,0,0,0");
  check("tokens abrégés K", ctx.formatChartTokens(4000), "4K");
  check("tokens abrégés M", ctx.formatChartTokens(1200000), "1.2M");
  check("tokens abrégés zéro", ctx.formatChartTokens(0), "0");
  check("tokens abrégés petits", ctx.formatChartTokens(999), "999");
  const hourAnchor = new Date(2026, 0, 1, 12, 30, 0).getTime();
  const hourAt = (d, h, m) => new Date(2026, 0, d, h, m, 0).getTime();
  vm.runInContext(`
    globalThis.__perHour = traceActivityLast24h([
      { time: ${hourAt(1, 12, 10)} },
      { time: ${hourAt(1, 11, 50)} },
      { time: ${hourAt(0, 13, 0)} },
      { time: ${hourAt(0, 12, 0)} },
      { time: ${hourAt(0, 11, 0)} },
    ], ${hourAnchor});
    globalThis.__tb = traceTokenBreakdown([
      { tokens_breakdown: { input: 10, output: 5, reasoning: 2, cache_read: 7, cache_write: 3 } },
      { tokens_breakdown: { input: 1, output: 0, reasoning: 0, cache_read: 2, cache_write: 0 } },
      {},
    ]);
  `, ctx);
  check("activité sur 24h : 25 points", vm.runInContext("__perHour.values.length", ctx), 25);
  check("activité sur 24h : bornes 14h hier / 14h aujourd'hui",
    vm.runInContext("__perHour.values[0] + '/' + __perHour.values[24]", ctx), "1/1");
  check("activité sur 24h : heures intermédiaires",
    vm.runInContext("__perHour.values[1] + '/' + __perHour.values[23]", ctx), "1/1");
  check("activité sur 24h : total", vm.runInContext("__perHour.total", ctx), 4);
  check("activité sur 24h : bornes de la même heure",
    vm.runInContext("__perHour.labels[0] + '/' + __perHour.labels[24]", ctx), "12h/12h");
  check("activité sur 24h : heure suivante",
    vm.runInContext("__perHour.labels[1]", ctx), "13h");
  vm.runInContext(`
    globalThis.__fromBuckets = traceHourlyFromBuckets([
      [${hourAt(1, 12, 0)}, 3],
      [${hourAt(1, 11, 0)}, 2],
    ], ${hourAnchor});
  `, ctx);
  check("buckets horaires : dernier point", vm.runInContext("__fromBuckets.values[24]", ctx), 3);
  check("buckets horaires : avant-dernier", vm.runInContext("__fromBuckets.values[23]", ctx), 2);
  check("buckets horaires : total", vm.runInContext("__fromBuckets.total", ctx), 5);
  check("tokens par type : entrée", vm.runInContext("__tb.input", ctx), 11);
  check("tokens par type : cache lu", vm.runInContext("__tb.cache_read", ctx), 9);
  check("tokens par type : cache écrit", vm.runInContext("__tb.cache_write", ctx), 3);

 // 43. Activite : periode, heatmap, alertes, demandes et export.
  const fixedNow = new Date(2026, 0, 10, 12, 0, 0).getTime();
  check("periode tout", ctx.activityPeriodCutoff("all", fixedNow), 0);
  check("periode 7 jours",
    ctx.activityPeriodCutoff("7d", fixedNow), fixedNow - 7 * 24 * 3600 * 1000);
  const todayCut = ctx.activityPeriodCutoff("today", fixedNow);
  check("periode aujourd'hui = minuit local",
    new Date(todayCut).getHours() === 0 && todayCut <= fixedNow, true);

  vm.runInContext(`
    globalThis.__heat = activityHeatmapData(
      [{ agent_file: 'ali', display_name: 'Ali' }],
      { ali: [
        { session: 'a', created: ${fixedNow - 5 * 24 * 3600 * 1000}, updated: ${fixedNow} },
        { session: 'b', created: ${fixedNow - 24 * 3600 * 1000}, updated: ${fixedNow - 24 * 3600 * 1000} },
        { session: 'c', created: ${fixedNow - 5 * 24 * 3600 * 1000}, updated: ${fixedNow - 5 * 24 * 3600 * 1000} },
      ] },
      ${fixedNow}, 3);
  `, ctx);
  check("heatmap : 3 jours", vm.runInContext("__heat.labels.length", ctx), 3);
  check("heatmap : jours d'activité", vm.runInContext("__heat.rows[0].cells.join(',')", ctx), "0,1,1");
  check("heatmap : monogramme", vm.runInContext("__heat.rows[0].monogram", ctx), "AL");
  const dayKey = (ms) => {
    const d = new Date(ms);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") +
      "-" + String(d.getDate()).padStart(2, "0");
  };
  vm.runInContext(`
    globalThis.__heatDaily = activityHeatmapData(
      [{ agent_file: 'ali', display_name: 'Ali' }],
      {},
      ${fixedNow}, 3,
      [{ agent: 'ali', day: '${dayKey(fixedNow)}', count: 3 },
       { agent: 'ali', day: '${dayKey(fixedNow - 24 * 3600 * 1000)}', count: 1 }]);
  `, ctx);
  check("heatmap quotidienne : aujourd'hui",
    vm.runInContext("__heatDaily.rows[0].cells[2]", ctx), 3);
  check("heatmap quotidienne : hier",
    vm.runInContext("__heatDaily.rows[0].cells[1]", ctx), 1);
  ctx.renderActivityHeatmap();
  check("heatmap : rendu", activityHeatmapEl.innerHTML.indexOf("heatmap-cell") >= 0, true);

  const alerts = (input) => vm.runInContext(
    "activityAlerts(" + JSON.stringify(input) + ", " + fixedNow + ")", ctx);
  check("alerte : inactivite",
    alerts({ status: "busy", lastActivity: fixedNow - 6 * 60000 }), ["stale"]);
  check("alerte : aucun bruit",
    alerts({ status: "busy", lastActivity: fixedNow - 60000 }), []);
  check("alerte : retry + erreur + contexte",
    alerts({ status: "retry", lastActivity: fixedNow - 60000, retryCount: 1, hasError: true, usagePct: 90 }),
    ["retry", "error", "context"]);

  vm.runInContext(`
    globalThis.__pendingReqs = activityPendingRequests(
      [{ sessionID: 's1', agentFile: 'ali', title: 'T' }],
      { s1: { permission: [{ id: 'p', permission: 'bash', patterns: ['x'] }],
              question: [{ id: 'q', questions: [{ header: 'H', question: 'Q' }] }] } });
  `, ctx);
  check("demandes : deux entrees", vm.runInContext("__pendingReqs.length", ctx), 2);
  check("demandes : permission", vm.runInContext("__pendingReqs[0].kind", ctx), "permission");
  check("demandes : question", vm.runInContext("__pendingReqs[1].kind", ctx), "question");
  check("demandes : libelle question", vm.runInContext("__pendingReqs[1].label", ctx), "H");
  ctx.renderActivityPending(vm.runInContext("__pendingReqs", ctx));
  check("demandes : rendu", activityPendingListEl.innerHTML.indexOf("Ouvrir") >= 0, true);

  vm.runInContext(`
    globalThis.__csv = activityCsv(
      [{ agent_file: 'ali', display_name: 'Ali' }],
      { ali: [{ session: 's1', title: 'A, B', created: ${fixedNow}, model: 'opencode/a', tokens: 10, cost: '$0.50' }] },
      {}, 'all', ${fixedNow});
    globalThis.__jsonExport = activityExportJson(
      [{ agent_file: 'ali', display_name: 'Ali' }],
      { ali: [{ session: 's1', title: 'A, B', created: ${fixedNow}, model: 'opencode/a', tokens: 10, cost: '$0.50' }] },
      {}, 'all', ${fixedNow});
  `, ctx);
  check("export csv : entete", vm.runInContext("__csv.split('\\n')[0]", ctx),
    "agent,session,titre,etat,cree_le,modele,tokens,cout");
  check("export csv : titre echappe",
    vm.runInContext("__csv.indexOf('\"A, B\"') >= 0", ctx), true);
  check("export json : une session",
    vm.runInContext("JSON.parse(__jsonExport).sessions.length", ctx), 1);
  check("export json : periode",
    vm.runInContext("JSON.parse(__jsonExport).period", ctx), "all");
  check("graphique : part des sessions",
    vm.runInContext("__share.values.join(',')", ctx), "2,1");
  check("graphique : familles d'outils",
    vm.runInContext("__familyDist.labels.join(',')", ctx), "Bash,Browser");
  check("graphique : top outils",
    vm.runInContext("__topTools.labels.join(',')", ctx), "bash,read");

 // 41. Outils non sollicités : six formulations distinctes dans l'aperçu.
  vm.runInContext(`
    activityData = { agents: [{ agent_file: 'ali', display_name: 'Ali' }],
                     sessionsByAgent: {}, statuses: {}, pendingBySession: {} };
    activitySelectedAgent = 'ali';
    traceFilters = defaultTraceFilters();
    traceFilters.tab = 'tools';
    traceSourceItems = [{ kind: 'tool', tool: 'bash' }];
    activityTraceSessionId = 's1';
    activityTraceItems = [{ kind: 'tool', tool: 'bash', state: 'completed', part_id: 'p1' }];
    globalThis.__emptyMcp = traceToolEmptyMessage('mcp', 'ali');
    globalThis.__emptyAll = TRACE_TOOL_KINDS.map(function (t) {
      return traceToolEmptyMessage(t.key, 'ali');
    });
    renderActivityTrace();
  `, ctx);
  check("message MCP personnalise",
    vm.runInContext("__emptyMcp", ctx),
    "Ali n'a sollicité aucun serveur MCP dans cette trace.");
  check("messages distincts par outil",
    vm.runInContext("new Set(__emptyAll).size", ctx), 9);
  check("bloc non sollicites affiche",
    activityTracePreviewEl.innerHTML.indexOf("Non sollicités") >= 0, true);
  check("Bash sollicite absent du bloc",
    activityTracePreviewEl.innerHTML.indexOf('data-tool-empty="bash"') < 0, true);
  check("MCP non sollicite liste",
    activityTracePreviewEl.innerHTML.indexOf('data-tool-empty="mcp"') >= 0, true);
  vm.runInContext("traceFilters.toolKinds = []; renderActivityTrace();", ctx);
  check("aucun outil selectionne -> aucun bloc",
    activityTracePreviewEl.innerHTML.indexOf("Non sollicités") < 0, true);
  vm.runInContext(`
    traceFilters.toolKinds = TRACE_TOOL_KIND_KEYS.slice();
    traceSourceItems = [
      { kind: 'reasoning' },
      { kind: 'tool', tool: 'bash' },
      { kind: 'tool', tool: 'bash', state: 'completed' },
      { kind: 'text', text: 'x' },
      { kind: 'retry' },
      { kind: 'tool', tool: 'question', state: 'running' },
    ];
    updateTraceCounts();
  `, ctx);
  check("compteurs coherents",
    vm.runInContext("traceCounts.all === traceCounts.thinking + traceCounts.tools"
      + " + traceCounts.errors + traceCounts.requests + traceCounts.text", ctx), true);

 // 44. Appels watcher : fusion dans les sessions actives sans doublon.
  vm.runInContext(`
    activityData = { agents: [], sessionsByAgent: {}, statuses: {}, pendingBySession: {},
      watcherCalls: [
        { session_id: 'ws1', agent: 'bamse', title: 'Run Bamse', started_at: 1000 },
        { session_id: '', agent: 'hadji', title: 'Run Hadji', started_at: 2000 },
        { session_id: 'ws2', agent: 'zawadi', title: 'Run Zawadi', started_at: 3000,
          last_seen: 3000, stale: true },
      ] };
    globalThis.__mergedRows = activityDisplayRows([
      { sessionID: 'ws1', agentFile: 'bamse', title: 'Session Bamse', status: 'busy',
        pendingPermission: 0, pendingQuestion: 0, subagentCount: 0 },
    ]);
  `, ctx);
  check("fusion watcher : pas de doublon", vm.runInContext("__mergedRows.length", ctx), 3);
  check("fusion watcher : session existante marquee",
    vm.runInContext("__mergedRows[0].source", ctx), "watcher");
  check("fusion watcher : association en attente",
    vm.runInContext("__mergedRows[1].associationPending", ctx), true);
  check("fusion watcher : alerte inactivite",
    vm.runInContext("__mergedRows[2].alerts.join(',')", ctx), "stale");
  vm.runInContext(`
    activityData = { agents: [], sessionsByAgent: { bamse: [{ session: 's1' }] },
      statuses: {}, pendingBySession: {},
      watcherCalls: [
        { session_id: 's1', agent: 'bamse', title: 'Run', started_at: 5 },
        { session_id: 's2', agent: 'bamse', title: 'Run 2', started_at: 6 },
      ] };
    globalThis.__mergedSessions = activityMergedSessions();
    globalThis.__mergedStatuses = activityMergedStatuses();
  `, ctx);
  check("sessions fusionnees : dedupe",
    vm.runInContext("__mergedSessions.bamse.length", ctx), 2);
  check("sessions fusionnees : watcher ajoute",
    vm.runInContext("__mergedSessions.bamse[0].session", ctx), "s2");
  check("statuts fusionnes : busy",
    vm.runInContext("__mergedStatuses.s2.type", ctx), "busy");
  check("signature watcher stable au heartbeat",
    vm.runInContext("activityCallsSignature([{ id: 'a', session_id: 's1', stale: false, heartbeat_at: 1 }])"
      + " === activityCallsSignature([{ id: 'a', session_id: 's1', stale: false, heartbeat_at: 99 }])", ctx),
    true);
  check("signature watcher change avec la session",
    vm.runInContext("activityCallsSignature([{ id: 'a', session_id: '' }])"
      + " !== activityCallsSignature([{ id: 'a', session_id: 's1' }])", ctx), true);
  vm.runInContext(`
    activityData = { agents: [{ agent_file: 'ali', display_name: 'Ali' }],
      sessionsByAgent: {}, statuses: {}, pendingBySession: {},
      watcherCalls: [{ id: 'c1', agent: 'ali', session_id: '' }] };
    renderActivityAgentCards();
  `, ctx);
  check("carte agent active avant association",
    activityAgentCardsEl.innerHTML.indexOf("1 active") >= 0, true);
  check("agent par defaut : actif manuel",
    ctx.activityDefaultAgent(["nasuya", "ali"], [{ agentFile: "nasuya" }], []), "nasuya");
  check("agent par defaut : watcher le plus recent",
    ctx.activityDefaultAgent(["nasuya", "ali"], [],
      [{ agent: "nasuya", started_at: 1 }, { agent: "ali", started_at: 2 }]), "ali");
  check("agent par defaut : repli premier agent",
    ctx.activityDefaultAgent(["nasuya", "ali"], [], []), "nasuya");
  check("agent par defaut : watcher inconnu ignore",
    ctx.activityDefaultAgent(["nasuya", "ali"], [], [{ agent: "build", started_at: 2 }]),
    "nasuya");

  console.log(process.exitCode ? "ECHEC" : "OK : simulation front-end validee");
})();
