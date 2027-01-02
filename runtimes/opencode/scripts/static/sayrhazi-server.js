/*
 * sayrhazi-serveur - interface du dashboard Sayrhazi
 * Lit l'API /api/data et /report/:agent depuis le serveur unifié.
 * Une seule page : sidebar à gauche, contenu principal à droite.
 */

let currentData = null;
let intervalSeconds = 1;
let selectedAgent = null;
let selectedChatAgent = null;
let currentSessionId = null;
// Sessions dont l'agent est actuellement en train de répondre. Permet de
// réafficher l'indicateur et le bouton Stop quand on revient sur une
// discussion dont l'agent travaille encore, et de suivre plusieurs
// sessions en parallèle (chaque onglet de session garde son état).
let workingSessions = new Set();
let pendingRevert = null;
let rawToolTexts = [];
let btnDebugJsonEl = null;
let watcherRunning = false;
let watcherBusy = ""; // "", "start" ou "stop" : transition en cours (spinner)
let currentView = null;
let isNavigating = false;
let lastPath = null;
// Pagination de la discussion : tours complets chargés à la fois (option B).
const CHAT_TURNS_PER_PAGE = 4;
// Un tour peut contenir des centaines de messages : plafond par page.
const CHAT_MAX_MESSAGES_PER_PAGE = 60;
var chatMessagePage = {
  sessionId: "", hasMore: false, nextBefore: null,
  total: 0, loaded: 0, loadingOlder: false,
};

// Charge diff.esm.js (implementation maison de diffLines) pour le split view
// des outils Edit/Patch. Le paquet npm "diff" n'est pas toujours installe,
// d'ou l'usage du module ES embarque dans static/.
// diff.esm.js expose {type, lines[]} : on convertit au format jsdiff attendu
// par buildSplitRows ({value, count, added, removed}).
(function loadDiffModule() {
  try {
    import("/diff.esm.js").then(function (m) {
      if (m && typeof m.diffLines === "function") {
        window.Diff = {
          diffLines: function (oldText, newText) {
            var ops = m.diffLines(oldText || "", newText || "") || [];
            return ops.map(function (op) {
              var lines = op.lines || [];
              return {
                value: lines.join("\n"),
                count: lines.length,
                added: op.type === "insert",
                removed: op.type === "delete",
              };
            });
          },
        };
      }
    }).catch(function () { /* module indisponible */ });
  } catch (e) { /* import dynamique non supporte */ }
})();

// SSE streaming (étape 4 du plan)
let eventSource = null;
let sseConnected = false;
let sseReconnectTimeout = null;
let sseSessionId = null;

// Cycle de vie des discussions (création / renommage natif / suppression).
// Flux SSE `/event` d'OpenCode : session.created, session.updated (titre
// généré par l'agent natif `title`), session.deleted.
let sessionEventSource = null;
let sessionEventRetry = null;

// Sessions affichées dans la barre latérale (indexées par identifiant).
let chatSessions = [];
let chatSessionMenu = null;
// Compteur de génération : deux rechargements concurrents (création + événement
// `session.created`) ne doivent pas se superposer dans la barre latérale.
let chatListGeneration = 0;
// Veille de la réponse de l'agent (indicateur « en cours de réponse »).
let agentReplyTimer = null;
let agentReplyWatch = null;
// Dernières données des messages de la session chargée (clés par message_id).
// Le flux SSE /api/chat/stream les met à jour en place ; le rechargement
// complet fait autorité.
let remoteMessages = {};

// Suivi des sous-agents lancés par l'outil Task : chaque Task ouvre une
// session enfant, suivie en direct comme dans la TUI.
let subagentState = {};    // childId -> {agent, description, status, tools, duration, seeded}
let subagentStreams = {};  // childId -> {source, retry, timer}
let subagentSiblings = {}; // parentId -> [childId] dans l'ordre de création
let subagentNav = null;    // {parentId, ids, index, currentId} quand on consulte un sous-agent
let subagentParent = null; // {id, title} quand on consulte un sous-agent
let sessionStreamSource = null;
let sessionStreamSessionId = null;
let sessionStreamRetry = 0;
let sessionStreamRetryTimer = null;
// Dernier signal `session.idle` reçu par session (OpenCode signale la fin de
// tour par cet événement) : permet de ne pas recharger trop tôt, quand un
// message d'outil est déjà terminé mais que l'agent continue.
let sessionIdleAt = {};
// Streaming actif (agent génère des tokens/parts). Le bouton d'arrêt n'est
// activable qu'après l'arrivée du premier delta d'agent.
let sessionStreaming = {};
// Sessions en cours d'exécution ({id: "busy"|"retry"}), connues par le flux
// d'événements global et par /api/chat/session-status : permet d'afficher
// « l'agent est en cours » même après déplacement ou rechargement.
let runningSessions = {};
// Session manuelle -> agent (fichier) qui la pilote : alimente la barre
// d'activité du lien sidebar de cet agent. Distinct du point watcher.
let sessionAgents = {};

function rememberSessionAgent(sessionId, agentFile) {
  if (sessionId && agentFile) sessionAgents[sessionId] = agentFile;
}

function manualRunningAgents() {
  const agents = new Set();
  const consider = (sid) => {
    const agent = sessionAgents[sid] || (sid === currentSessionId ? selectedChatAgent : null);
    if (agent) agents.add(agent);
  };
  Object.keys(runningSessions || {}).forEach(consider);
  (workingSessions || new Set()).forEach(consider);
  Object.keys(sessionStreaming || {}).forEach((sid) => { if (sessionStreaming[sid]) consider(sid); });
  return agents;
}

function syncSidebarManualRunning() {
  if (typeof document === "undefined" || !document.querySelectorAll) return;
  let links = null;
  try { links = document.querySelectorAll('.nav-list a[data-agent]'); } catch (e) { return; }
  if (!links || !links.forEach) return;
  const running = manualRunningAgents();
  links.forEach((a) => {
    const on = running.has(a.dataset.agent);
    a.classList.toggle("is-running", on);
    if (on) {
      const label = (a.textContent || "").trim().replace(/\s*\(en cours\)$/, "");
      a.setAttribute("aria-label", (label || a.dataset.agent) + " (en cours)");
    } else {
      a.removeAttribute("aria-label");
    }
  });
}

function isStopAvailable(sessionId) {
  return !!sessionStreaming[sessionId || currentSessionId];
}

// Apres l'ouverture d'une discussion chargee, le curseur attend dans la zone
// de saisie, sans clic prealable. Appele apres la fin du chargement (spinner
// disparu) ; le caret est place en fin de brouillon existant.
// Le requestAnimationFrame ne vit que pour ce chargement : un envoi de
// message (ou un nouveau chargement) l'annule immediatement.
let chatFocusRafId = null;
let chatFocusGeneration = 0;

function cancelChatInputFocus() {
  chatFocusGeneration++;
  if (chatFocusRafId !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(chatFocusRafId);
  }
  chatFocusRafId = null;
}

function focusChatInputAfterOpen() {
  cancelChatInputFocus();
  const generation = chatFocusGeneration;
  const input = document.getElementById("chat-message-input");
  if (!input || input.disabled) return;
  const apply = () => {
    if (generation !== chatFocusGeneration) return; // annule par un envoi ou un nouveau chargement
    chatFocusRafId = null;
    try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); }
    try {
      const end = (input.value || "").length;
      input.setSelectionRange(end, end);
    } catch (e) { /* type non selectionnable : le focus suffit */ }
  };
  if (typeof requestAnimationFrame === "function") {
    chatFocusRafId = requestAnimationFrame(apply);
  } else {
    apply();
  }
}

function setStopClickable(sessionId, on) {
  const btn = document.getElementById("chat-send-btn");
  if (!btn) return;
  if (btn.classList.contains("stop")) {
    btn.disabled = !on;
  }
  sessionStreaming[sessionId || currentSessionId] = !!on;
}

const AGENT_REPLY_POLL_MS = 1500;
const AGENT_REPLY_TIMEOUT_MS = 15 * 60 * 1000;
const AGENT_REPLY_STABLE_MS = 6000;

// Noms d'affichage des agents (au lieu des noms de fichiers)
const AGENT_DISPLAY_NAME = {
  architect: "Nasuya",
  "build-front": "Ali",
  "build-back": "Bamse",
  reviewer: "Hadji",
  security: "Hifadhui",
  qa: "Zawadi",
  frontend: "Ali",
  backend: "Bamse"
};

// Couleur d'identite par agent (remplie depuis /api/data, frontmatter des fiches).
const AGENT_COLORS = {};

// Monogramme de pied de bulle : 2 premieres lettres du nom affiche.
function agentMonogram(agentFile) {
  const name = getAgentDisplayName(agentFile || "");
  return (name || "Agent").slice(0, 2);
}

function agentAvatarHtml(agentFile, extraClass) {
  const color = AGENT_COLORS[agentFile] || "";
  const style = color ? ' style="--agent:' + escAttr(color) + '"' : "";
  return '<span class="avatar avatar-agent' + (extraClass ? " " + extraClass : "") + '"' + style +
    ' aria-hidden="true" title="' + escAttr(getAgentDisplayName(agentFile || "")) + '">' +
    esc(agentMonogram(agentFile)) + '</span>';
}

// Une seule pastille visible par série : les blocs intermédiaires gardent la
// colonne réservée (même largeur) pour que tous les fragments restent alignés.
// La pastille du dernier bloc reste affichée pendant la réponse (SSE live),
// sans attendre la fin de la série.
function markLastAgentRow() {
  const conv = document.getElementById("chat-conversation");
  if (!conv || !conv.querySelectorAll) return;
  const rows = conv.querySelectorAll(".chat-row--agent");
  if (!rows || !rows.length) return;
  rows.forEach((row, index) => {
    row.classList.toggle("is-last-avatar", index === rows.length - 1);
  });
}

document.addEventListener("DOMContentLoaded", async () => {
  // Vider complètement le sessionStorage pour éviter toute restauration d'ancien état
  // (les stashs de revert sont conservés : ils servent à re-remplir la saisie
  // au rechargement tant que le revert n'est ni annulé ni validé).
  const stashBackup = {};
  if (typeof sessionStorage.length === "number" && typeof sessionStorage.key === "function") {
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.indexOf("sayrhazi.revertStash") === 0) {
        const v = sessionStorage.getItem(k);
        if (v !== null) stashBackup[k] = v;
      }
    }
  } else {
    const v = sessionStorage.getItem("sayrhazi.revertStash");
    if (v !== null) stashBackup["sayrhazi.revertStash"] = v;
  }
  sessionStorage.clear();
  Object.keys(stashBackup).forEach(k => { try { sessionStorage.setItem(k, stashBackup[k]); } catch (e) {} });

  const script = document.querySelector('script[src*="sayrhazi-server"]');
  if (script && script.dataset.interval) {
    intervalSeconds = parseInt(script.dataset.interval, 10) || 1;
  }

  initNavigation();

  // Gérer les boutons retour/avance du navigateur
  window.addEventListener("popstate", initRouter);

  await loadData();
  await fetchWatcherStatus();
  startRefresh();

  initChatInput();
  initTraceFilters();
  initActivityPage();
  // Les mentions @fichier déjà présentes dans la saisie (ex. après un revert)
  // sont reflétées même avant la première frappe.
  renderMentionHighlight();

  // Titre du chat cliquable : menu déroulant Renommer / Supprimer.
  const titleBtn = document.getElementById("chat-agent-title");
  if (titleBtn) titleBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openChatTitleMenu(titleBtn);
  });

  const btnReport = document.getElementById("btn-view-report");
  if (btnReport) btnReport.addEventListener("click", (e) => { e.preventDefault(); showAgent(btnReport.dataset.agent); });

  const btnDebugJson = document.getElementById("btn-debug-json");
  btnDebugJsonEl = btnDebugJson;
  const debugPanel = document.getElementById("debug-json-panel");
  if (btnDebugJson && debugPanel) {
    btnDebugJson.addEventListener("click", (e) => {
      e.preventDefault();
      if (debugPanel.style.display === "none") {
        var lines = [];
        rawToolTexts.forEach(function (t, idx) {
          lines.push("=== #" + (idx + 1) + " ===");
          lines.push("tool: " + t.tool);
          lines.push("file: " + t.file);
          lines.push("time: " + t.time);
          lines.push("--- texte brut ---");
          lines.push(t.text);
          lines.push("");
        });
        debugPanel.textContent = lines.join("\n") || "(aucun message tool capturé)";
        debugPanel.style.display = "block";
        btnDebugJson.textContent = "Masquer JSON";
      } else {
        debugPanel.style.display = "none";
        btnDebugJson.textContent = "Debug JSON";
      }
    });
  }

  const btnBack = document.getElementById("btn-back-to-chat");
  if (btnBack) btnBack.addEventListener("click", (e) => { e.preventDefault(); showView("chat"); if (selectedChatAgent) showChat(selectedChatAgent); });

  initRouter();
});

function initRouter() {
  const path = window.location.pathname;
  if (path === lastPath) {
    return;
  }
  lastPath = path;
  if (path === "/" || path === "/dashboard") {
    selectedAgent = null;
    selectedChatAgent = null;
    sessionStorage.removeItem('sayrhazi_selected_agent');
    sessionStorage.removeItem('sayrhazi_selected_chat_agent');
    showView("dashboard");
    highlightNavLink(document.querySelector('.nav-list a[data-view="dashboard"]'));
    // Retirer l'active sur les liens agents si présent
    document.querySelectorAll('.nav-list a[data-agent]').forEach(a => a.classList.remove('active'));
    const btnReport = document.getElementById("btn-view-report");
    if (btnReport) btnReport.style.display = "none";
    if (btnDebugJsonEl) btnDebugJsonEl.style.display = "none";
  } else if (path === "/activity") {
    selectedAgent = null;
    selectedChatAgent = null;
    sessionStorage.removeItem('sayrhazi_selected_agent');
    sessionStorage.removeItem('sayrhazi_selected_chat_agent');
    showView("activity");
    highlightNavLink(document.querySelector('.nav-list a[data-view="activity"]'));
    document.querySelectorAll('.nav-list a[data-agent]').forEach(a => a.classList.remove("active"));
    const btnReport = document.getElementById("btn-view-report");
    if (btnReport) btnReport.style.display = "none";
    if (btnDebugJsonEl) btnDebugJsonEl.style.display = "none";
    connectSessionEvents();
    loadActivity();
  } else if (path.startsWith("/agents/")) {
    const agentFile = path.split("/agents/")[1];
    selectedAgent = null;
    sessionStorage.removeItem('sayrhazi_selected_agent');
    showView("chat");
    showChat(agentFile);
  }
}

let lastChatCall = 0;
// Session à ouvrir après le chargement de la liste (clic depuis Activité).
var pendingActivityOpen = null;

function navigateTo(url, viewName, agentFile) {
  if (isNavigating) {
    return false;
  }
  isNavigating = true;
  setTimeout(() => { isNavigating = false; }, 1000);

  const now = Date.now();
  if (now - lastChatCall < 300) {
    return false;
  }
  lastChatCall = now;

  lastPath = null; // Permettre à initRouter de s'exécuter sur le nouveau path
  history.pushState(null, "", url);
  selectedAgent = null;
  sessionStorage.removeItem('sayrhazi_selected_agent');

  if (viewName === "dashboard") {
    showView("dashboard");
    highlightNavLink(document.querySelector('.nav-list a[data-view="dashboard"]'));
    document.querySelectorAll('.nav-list a[data-agent]').forEach(a => a.classList.remove("active"));
  } else if (viewName === "activity") {
    showView("activity");
    highlightNavLink(document.querySelector('.nav-list a[data-view="activity"]'));
    document.querySelectorAll('.nav-list a[data-agent]').forEach(a => a.classList.remove("active"));
    connectSessionEvents();
    loadActivity();
  } else if (viewName === "chat") {
    showView("chat");
    if (agentFile) {
      sessionStorage.setItem('sayrhazi_selected_chat_agent', agentFile);
      showChat(agentFile);
    } else if (selectedChatAgent) {
      showChat(selectedChatAgent);
    } else {
      const chatLinkEl = document.querySelector('.nav-list a[data-view="chat"]');
      if (chatLinkEl) highlightNavLink(chatLinkEl);
      document.querySelectorAll('.nav-list a[data-agent]').forEach(a => a.classList.remove('active'));
      const btnReport = document.getElementById("btn-view-report");
      if (btnReport) btnReport.style.display = "none";
    if (btnDebugJsonEl) btnDebugJsonEl.style.display = "none";
    }
  }
  return true;
}

function initNavigation() {
  document.querySelectorAll(".nav-list a").forEach(link => {
    link.addEventListener("click", (e) => {
      e.preventDefault();
      const view = link.dataset.view;
      const agent = link.dataset.agent;

      if (view === "dashboard") {
        navigateTo("/dashboard", "dashboard");
      } else if (view === "activity") {
        navigateTo("/activity", "activity");
      } else if (agent) {
        navigateTo("/agents/" + agent, "chat", agent);
      }
    });
  });
}

function showView(viewName) {
  currentView = viewName;
  if (viewName !== "activity") stopActivityPolling();
  document.querySelectorAll(".view").forEach(el => {
    el.classList.remove("active");
    el.classList.add("hidden");
  });
  const view = document.getElementById("view-" + viewName);
  if (view) {
    view.classList.remove("hidden");
    view.classList.add("active");
  } else {
    console.warn("[app.js] vue introuvable:", viewName);
  }
}

function highlightNavLink(link) {
  document.querySelectorAll(".nav-list a").forEach(a => a.classList.remove("active"));
  link.classList.add("active");
}

async function loadData() {
  try {
    const response = await fetch("/api/data");
    if (!response.ok) throw new Error("Erreur HTTP " + response.status);
    const data = await response.json();

    // Comparer sans le champ 'now' pour éviter le rafraîchissement inutile
    const clone = (d) => { const c = JSON.parse(JSON.stringify(d)); delete c.now; return c; };
    const prev = currentData ? JSON.stringify(clone(currentData)) : null;
    const curr = JSON.stringify(clone(data));
    if (prev === curr) return;

    currentData = data;
    renderDashboard(currentData);
    await fetchWatcherStatus();
    await fetchWatcherLogs();
  } catch (err) {
    console.error("Erreur chargement données:", err);
    document.getElementById("dashboard-table-body").innerHTML =
      '<tr><td colspan="13">Erreur de chargement des données</td></tr>';
  }
}

function startRefresh() {
  setInterval(loadData, intervalSeconds * 1000);
}

function renderDashboard(data) {
  if (!data) return;

  // En-tête
  const hasTask = data.task_id && String(data.task_id).trim() !== "-";
  document.getElementById("page-title").textContent = hasTask ? "Sayrhazi - " + data.task_id : "Sayrhazi";
  document.getElementById("status-badge").textContent = data.status;
  document.getElementById("watcher-status").textContent = data.watcher;
  var runningEl = document.getElementById("running-agents");
  if (runningEl) {
    var runningList = Array.isArray(data.running) ? data.running : [];
    runningEl.textContent = runningList.length ? ("en cours: " + runningList.join(", ")) : "aucun agent en cours";
    runningEl.className = "badge " + (runningList.length ? "bg-warning" : "bg-secondary");
  }
  // Bandeau quota
  var quotaBadge = document.getElementById("quota-badge");
  if (quotaBadge) {
    if (data.quota_hit) {
      quotaBadge.hidden = false;
      quotaBadge.textContent = "QUOTA atteint" + (data.quota_agent ? (" - " + data.quota_agent) : "");
    } else {
      quotaBadge.hidden = true;
    }
  }

  // Cartes récapitulatives (compactes ; détail complet en infobulle)
  document.getElementById("card-scope").textContent = data.scope;
  const controlsEl = document.getElementById("card-controls");
  const controls = Object.entries(data.controls || {});
  const actifs = controls.filter(([, v]) => String(v).toUpperCase() !== "NON REQUIS");
  const nonRequis = controls.length - actifs.length;
  const ctlClass = (v) => {
    const s = String(v).toUpperCase();
    if (s === "OK") return "ctl-ok";
    if (s === "KO") return "ctl-ko";
    if (s.indexOf("ATTENTE") >= 0) return "ctl-wait";
    return "ctl-off";
  };
  if (controlsEl) {
    controlsEl.innerHTML = (actifs.map(([k, v]) =>
      '<span class="ctl ' + ctlClass(v) + '">' + esc(k) + " " + esc(v) + "</span>").join("") +
      (nonRequis ? '<span class="ctl ctl-off">+' + nonRequis + " non requis</span>" : "")) || "-";
    controlsEl.title = controls.map(([k, v]) => k + "=" + v).join(" · ");
  }
  const archivedEl = document.getElementById("card-archived");  const archived = Array.isArray(data.archived) ? data.archived : [];
  if (archivedEl) {
    archivedEl.innerHTML = archived.length
      ? '<span class="archived-count">' + archived.length + "</span>" + 
        '<span class="archived-last">' + esc(archived[archived.length - 1]) + "</span>"
      : "-";
    archivedEl.title = archived.join(", ");
  }
  // Prochain agent manuel : en-tête et carte, même valeur.
  ["header-next", "card-next"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = data.next_agent || "-";
  });

  // Carte Watcher : état + PID si en cours
  const watcher = data.watcher || "arrêté";
  const watcherStatusEl = document.getElementById("card-watcher-status");
  const watcherPidEl = document.getElementById("card-watcher-pid");
  const isRunning = watcher.toLowerCase().startsWith("en cours");
  if (watcherStatusEl) {
    watcherStatusEl.textContent = isRunning ? "en cours" : "arrêté";
    watcherStatusEl.className = "badge " + (isRunning ? "bg-success" : "bg-danger");
  }
  if (watcherPidEl) {
    const m = watcher.match(/PID\s+(\d+)/i);
    watcherPidEl.textContent = m ? ("PID " + m[1]) : "-";
  }

  // Tableau des agents
  const tbody = document.getElementById("dashboard-table-body");
  tbody.innerHTML = "";

  const running = data.running || [];
  const agentRunning = (role) => running.includes(role);

  data.agents.forEach(a => {
    AGENT_COLORS[a.agent_file] = a.color || "";
    const tr = document.createElement("tr");
    tr.dataset.agentFile = a.agent_file;
    tr.style.cursor = "pointer";
    tr.title = "Voir le rapport de l'agent";
    const dot = agentRunning(a.role) ? '<span class="agent-dot" title="Agent en cours"></span>' : "";
    tr.innerHTML = `
      <td class="agent">${colorizeReport(a.agent_file)}${dot}</td>
      <td class="role">${colorizeReport(a.role)}</td>
      <td>${esc(a.sid)}</td>
      <td>${esc(a.origine)}</td>
      <td>${esc(a.tokens)}</td>
      <td>${esc(a.usage_pct)}</td>
      <td>${esc(a.cout_sess)}</td>
      <td>${esc(a.calls)}</td>
      <td>${esc(a.manual_calls)}</td>
      <td>${esc(a.cout_projet)}</td>
      <td>${colorizeReport(a.report)}</td>
      <td class="etat" style="color:${a.etat_color}">${colorizeReport(a.etat)}</td>
    `;
    tr.addEventListener("click", () => {
      selectedAgent = a.agent_file;
      sessionStorage.setItem('sayrhazi_selected_agent', a.agent_file);
      showAgent(a.agent_file);
    });
    tbody.appendChild(tr);
  });

  // Sidebar : liste des agents avec noms d'affichage
  const agentList = document.getElementById("agent-list");
  agentList.innerHTML = "";
  data.agents.forEach(a => {
    const li = document.createElement("li");
    const dot = agentRunning(a.role) ? '<span class="agent-dot" title="Agent en cours"></span>' : "";
    li.innerHTML = '<a href="#" data-agent="' + esc(a.agent_file) + '">' +
      esc(getAgentDisplayName(a.agent_file)) + dot + '</a>';
    li.querySelector("a").addEventListener("click", (e) => {
      e.preventDefault();
      selectedAgent = null;
      sessionStorage.removeItem('sayrhazi_selected_agent');
      selectedChatAgent = a.agent_file;
      sessionStorage.setItem('sayrhazi_selected_chat_agent', a.agent_file);
      navigateTo("/agents/" + a.agent_file, "chat", a.agent_file);
      highlightNavLink(e.target);
    });
    if (a.agent_file === selectedAgent) {
      li.querySelector("a").classList.add("active");
    }
    agentList.appendChild(li);
  });
  syncSidebarManualRunning();

  // Synchroniser l'état active du lien "Vue d'ensemble" selon l'agent sélectionné
  const dashboardLink = document.querySelector('.nav-list a[data-view="dashboard"]');
  if (dashboardLink) {
    if (currentView !== "dashboard") {
      dashboardLink.classList.remove('active');
    } else if (selectedAgent) {
      dashboardLink.classList.remove('active');
    } else {
      dashboardLink.classList.add('active');
    }
  }

  // Restaurer le lien agent actif dans la sidebar si on est sur le chat d'un agent
  if (currentView === "chat" && selectedChatAgent) {
    document.querySelectorAll('.nav-list a[data-agent]').forEach(a => {
      a.classList.toggle('active', a.dataset.agent === selectedChatAgent);
    });
  }

  // Journal du dernier jour travaillé
  fetch("/api/logs")
    .then(r => r.text())
    .then(text => {
      document.getElementById("logs-content").textContent = text;
    })
    .catch(err => {
      document.getElementById("logs-content").textContent = "Erreur de chargement du journal.";
    });
}

function showAgent(agentFile) {

  if (!currentData) {
    console.error("[app.js] currentData est null!");
    return;
  }

  const agent = currentData.agents.find(a => a.agent_file === agentFile);
  if (!agent) {
    console.error("[app.js] agent non trouvé:", agentFile);
    return;
  }

  // Afficher la vue agent
  document.querySelectorAll(".view").forEach(el => {
    el.classList.remove("active");
    el.classList.add("hidden");
  });
  const agentView = document.getElementById("view-agent");
  agentView.classList.remove("hidden");
  agentView.classList.add("active");

  // Cacher le bouton Voir rapport, garder le lien agent actif
  const btnReport = document.getElementById("btn-view-report");
  if (btnReport) btnReport.style.display = "none";
    if (btnDebugJsonEl) btnDebugJsonEl.style.display = "none";
  document.querySelectorAll('.nav-list a[data-agent]').forEach(a => {
    a.classList.toggle('active', a.dataset.agent === agentFile);
  });
  const dashboardLink = document.querySelector('.nav-list a[data-view="dashboard"]');
  if (dashboardLink) dashboardLink.classList.remove('active');
  const chatLink = document.querySelector('.nav-list a[data-view="chat"]');
  if (chatLink) chatLink.classList.remove('active');
  // Une seule page active : Activité ne doit pas rester allumée en entrant
  // dans le chat d'un agent (ni l'inverse).
  document.querySelectorAll('.nav-list a[data-view="activity"]').forEach(a => a.classList.remove('active'));
  const el = (id) => document.getElementById(id);
  if (el("detail-agent-name")) el("detail-agent-name").textContent = agent.agent_file;
  if (el("detail-agent-role")) el("detail-agent-role").textContent = agent.role;
  if (el("detail-agent-file")) el("detail-agent-file").textContent = agent.report;
  if (el("detail-agent-etat")) {
    el("detail-agent-etat").textContent = agent.etat;
    el("detail-agent-etat").style.color = agent.etat_color;
  }
  if (el("detail-agent-session")) el("detail-agent-session").textContent = agent.sid;
  if (el("detail-agent-origine")) el("detail-agent-origine").textContent = agent.origine;
  if (el("detail-agent-report")) el("detail-agent-report").textContent = agent.report;

  // Charger le contenu du rapport
  fetch("/report/" + agent.report)
    .then(r => r.text())
    .then(text => {
      document.getElementById("report-content").innerHTML = colorizeReport(text);
    })
    .catch(err => {
      document.getElementById("report-content").textContent = "Erreur de chargement du rapport.";
    });
}

/* --- Chat avec les agents (deux panneaux : sessions | discussion) --- */

// Message centré du panneau de discussion, avec spinner optionnel.
function chatPlaceholder(text, withSpinner) {
  return '<div class="chat-empty">' +
    (withSpinner ? '<span class="chat-spinner" aria-hidden="true"></span>' : '') +
    '<span>' + esc(text) + '</span>' +
    '</div>';
}

function showChat(agentFile) {

  // Guard : ne pas afficher le chat si on n'est pas sur la vue chat
  if (currentView !== "chat") {
    return;
  }

  // Éviter les appels redondants si déjà sur ce chat
  if (selectedChatAgent === agentFile && document.getElementById("view-chat").classList.contains("active")) {
    selectedChatAgent = agentFile;
    sessionStorage.setItem('sayrhazi_selected_chat_agent', agentFile);
  } else {
    selectedChatAgent = agentFile;
    sessionStorage.setItem('sayrhazi_selected_chat_agent', agentFile);
    currentSessionId = null;
    selectedModel = null;
  }
  updateUsageRing(0);

  // Mettre à jour le header
  const statusEl = document.getElementById("chat-agent-status");
  updateChatHeaderTitle();
  if (statusEl) {
    var isRunning = currentData && Array.isArray(currentData.running) && currentData.running.indexOf(agentFile) >= 0;
    statusEl.textContent = isRunning ? "en cours (watcher)" : "en ligne";
    statusEl.className = "badge " + (isRunning ? "bg-warning" : "bg-success");
  }

  // Afficher le bouton Voir rapport
  const btnReport = document.getElementById("btn-view-report");
  if (btnReport) {
    btnReport.dataset.agent = agentFile;
    btnReport.style.display = "inline-block";
  }

  // Afficher le bouton Debug JSON
  const btnDebugJson = document.getElementById("btn-debug-json");
  if (btnDebugJson) btnDebugJson.style.display = "inline-block";

  // Afficher la vue chat
  showView("chat");

  // Mettre en surbrillance le lien agent dans la sidebar si présent
  document.querySelectorAll('.nav-list a[data-agent]').forEach(a => {
    a.classList.toggle('active', a.dataset.agent === agentFile);
  });
  // Retirer l'active des liens de vue quand on est sur un agent
  document.querySelectorAll('.nav-list a[data-view]').forEach(a => a.classList.remove('active'));

  // Réinitialiser les deux panneaux
  currentSessionId = null;
  disconnectSSE();
  disconnectSessionStream();
  stopAgentReplyWatch();
  const conv = document.getElementById("chat-conversation");
  if (conv) {
    conv.innerHTML = chatPlaceholder(
      "Sélectionnez une session à gauche pour commencer la discussion, ou créez une nouvelle session.", false);
  }

  // Charger la liste des sessions dans le panneau gauche, puis ouvrir
  // automatiquement la discussion la plus récente (haut de la liste) - la
  // conversation affiche « Chargement de la session... » en attendant.
  fetchChatSessions(agentFile).then(function () {
    if (selectedChatAgent !== agentFile) return;
    const container = document.getElementById("chat-conversation");
    if (pendingActivityOpen) {
      const target = pendingActivityOpen;
      pendingActivityOpen = null;
      if (container) container.innerHTML = chatPlaceholder("Chargement de la session...", true);
      loadSessionMessages(target);
      return;
    }
    if (!chatSessions.length) return;
    if (container) {
      container.innerHTML = chatPlaceholder("Chargement de la session...", true);
    }
    loadSessionMessages(chatSessions[0].session, chatSessions[0].title);
  });

  // Suivre le cycle de vie des discussions (titre natif, création, suppression)
  connectSessionEvents();
  refreshComposerModel();
}

async function fetchChatSessions(agentFile) {
  const listEl = document.getElementById("chat-session-list");
  if (!listEl) return;
  const generation = ++chatListGeneration;
  listEl.innerHTML = '';

  try {
    const response = await fetch("/api/chat/history/" + encodeURIComponent(agentFile));
    if (!response.ok) throw new Error("Erreur HTTP " + response.status);
    const data = await response.json();
    // Un rechargement plus récent a pris le relais : on ne rend rien, sinon
    // les discussions apparaissent en double dans la barre latérale.
    if (generation !== chatListGeneration) return;
    const messages = data.messages || [];
    chatSessions = messages.slice();
    messages.forEach((m) => { if (m && m.session) rememberSessionAgent(m.session, agentFile); });
    syncSidebarManualRunning();

    if (messages.length === 0) {
      listEl.innerHTML = '<div class="chat-empty">Aucune session encore. Cliquez sur « Nouvelle session » pour commencer une conversation.</div>';
      return;
    }

    const fragment = document.createDocumentFragment();
    var lastDateKey = null;
    messages.forEach(m => {
      // Regroupement par jour de création (style TUI OpenCode).
      var created = m.created || m.time_created || m.time_updated || 0;
      var dateKey = "";
      var dateLabel = "";
      if (created) {
        try {
          var d = new Date(Number(created));
          if (!isNaN(d.getTime())) {
            dateKey = d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
            var days = ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"];
            dateLabel = days[d.getDay()] + " " + d.toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
          }
        } catch (e) { /* ignore */ }
      }
      if (dateKey && dateKey !== lastDateKey) {
        lastDateKey = dateKey;
        var dateHeader = document.createElement("div");
        dateHeader.className = "chat-session-date";
        dateHeader.textContent = dateLabel;
        fragment.appendChild(dateHeader);
      }
      const item = document.createElement("div");
      item.className = "chat-session-item" + (m.session === currentSessionId ? " active" : "") + (m.auto ? " chat-session-auto" : "");
      item.dataset.sessionId = m.session || "";
      const title = chatSessionTitle(m);
      const time = m.time ? " · " + m.time : "";
      item.innerHTML =
        '<div class="chat-session-title">' + esc(title) + '</div>' +
        '<div class="chat-session-meta">' + esc(time) + '</div>';
      item.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (subagentParent) { subagentParent = null; renderSubagentBar(); }
        loadSessionMessages(m.session, m.title);
      });
      // Menu contextuel : suppression de la discussion.
      item.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openChatSessionMenu(e.clientX, e.clientY, m.session, title);
      });
      fragment.appendChild(item);
    });
    // Remplacement atomique : la liste n'est jamais à moitié rendue.
    listEl.innerHTML = '';
    listEl.appendChild(fragment);
  } catch (err) {
    if (generation !== chatListGeneration) return;
    console.error("Erreur chargement sessions:", err);
    listEl.innerHTML = '<div class="chat-empty">Erreur de chargement des sessions.</div>';
  }
}

// Affiche l'indicateur « l'agent est en cours de réponse » : bandeau
// persistant au-dessus de la saisie, visible tant que l'agent travaille.
function showAgentWorkingIndicator(sessionId) {
  const strip = document.getElementById("chat-agent-working");
  if (!strip) return null;
  strip.hidden = false;
  if (sessionId) strip.dataset.session = sessionId;
  return strip;
}

// Masque l'indicateur et oublie la discussion associée (fin de réponse ou
// erreur) - voir loadSessionMessages pour l'affichage conditionnel.
function hideAgentWorkingIndicator() {
  const strip = document.getElementById("chat-agent-working");
  if (!strip) return;
  strip.hidden = true;
  delete strip.dataset.session;
}

// ---------------------------------------------------------------------------
// Bandeau d'erreurs upstream : retry (ambre, agent toujours actif) et erreur
// définitive (rouge, tour terminé). Deux états distincts symétriques positionnés
// au-dessus du working strip, sous la conversation.
// ---------------------------------------------------------------------------
let agentErrorState = null; // { mode: 'retry'|'final', message, statusCode, attempt, next, name, responseBody }
let agentErrorCountdownTimer = null;

function formatRetryDelaySeconds(seconds) {
  var remain = Math.max(0, Math.round(Number(seconds) || 0));
  if (remain <= 0) return "retrying…";
  var days = Math.floor(remain / 86400);
  var hours = Math.floor((remain % 86400) / 3600);
  var minutes = Math.floor((remain % 3600) / 60);
  var secs = remain % 60;
  var parts = [];
  if (days) parts.push(days + "d");
  if (hours) parts.push(hours + "h");
  if (minutes) parts.push(minutes + "m");
  if (secs || !parts.length) parts.push(secs + "s");
  return "retrying in " + parts.join(" ");
}

function formatAgentErrorCountdown() {
  if (!agentErrorState || agentErrorState.mode !== "retry") return "";
  var remain = Math.max(0, Math.round((Number(agentErrorState.next || 0) - Date.now()) / 1000));
  return formatRetryDelaySeconds(remain);
}

function renderAgentErrorBanner() {
  var banner = document.getElementById("agent-error-banner");
  if (!banner) return;
  var icon = document.getElementById("agent-error-banner-icon");
  var textEl = document.getElementById("agent-error-banner-text");
  var info = document.getElementById("agent-error-banner-info");
  if (!agentErrorState) {
    banner.hidden = true;
    banner.className = "agent-error-banner";
    return;
  }
  banner.hidden = false;
  banner.className = "agent-error-banner agent-error-banner--" + agentErrorState.mode;
  if (icon) icon.textContent = agentErrorState.mode === "retry" ? "△" : "✕";  if (textEl) {
    if (agentErrorState.mode === "retry") {
      // Message reel du fournisseur (ex. « Free usage exceeded ») quand il est
      // connu, en francais pour un quota ; libelle generique seulement en dernier recours.
      var retryLabel = isQuotaError(agentErrorState)
        ? quotaLabelFr(agentErrorState)
        : (agentErrorState.message || "Upstream request failed");
      textEl.textContent = retryLabel +
        (agentErrorState.statusCode ? " [" + agentErrorState.statusCode + "]" : "") +
        " · " + formatAgentErrorCountdown() +
        " · attempt #" + (agentErrorState.attempt || 0);
    } else {
      var short = agentErrorState.statusCode ? " [" + agentErrorState.statusCode + "]" : "";
      var finalLabel = isQuotaError(agentErrorState)
        ? quotaLabelFr(agentErrorState)
        : (agentErrorState.message || agentErrorState.name || "Upstream request failed");
      textEl.textContent = finalLabel + short;
    }
  }
  if (info) info.hidden = agentErrorState.mode !== "final";
  if (agentErrorState.mode === "retry") {
    // Retry transitoire : l'agent travaille encore, le stop reste actif
    // pour pouvoir annuler l'attente.
    setSendButtonState("stop");
    setStopClickable(currentSessionId, true);
  } else {
    // Erreur définitive : le tour est terminé, comme la TUI qui rend le
    // prompt immédiatement - bouton Envoyer, plus de stop.
    setSendButtonState("send");
    setStopClickable(currentSessionId, false);
  }
}

function cancelAgentErrorTimers() {
  if (agentErrorCountdownTimer) { clearInterval(agentErrorCountdownTimer); agentErrorCountdownTimer = null; }
}

// Quota gratuit atteint : même invite que la TUI, en modal Sayrhazi.
var lastQuotaModalKey = "";

function isQuotaError(err) {
  var text = String((err && (err.message || err.error)) || "") + " " +
    String((err && err.name) || "");
  return /free (usage|limit)|usage exceeded|limit reached|quota|subscribe to go/i.test(text) ||
    Number(err && err.statusCode) === 402;
}

// Libelle francais : l'interface Sayrhazi reste en francais, le message brut
// du fournisseur reste accessible dans le corps de la reponse (bouton info).
function quotaLabelFr(err) {
  var text = String((err && (err.message || err.error)) || "");
  if (/free (usage|limit)|usage exceeded|limit reached/i.test(text)) return "Limite d'usage gratuite atteinte";
  if (/rate limit|too many requests/i.test(text)) return "Limite de debit atteinte";
  if (/quota/i.test(text)) return "Quota du fournisseur atteint";
  return "Limite du fournisseur atteinte";
}

function showQuotaModal(err) {
  var message = quotaLabelFr(err);
  if (message === lastQuotaModalKey) return;
  lastQuotaModalKey = message;
  sayrhaziModal({
    icon: "$",
    title: "Limite gratuite atteinte",
    bodyHTML:
      "<p>" + esc(message) + ".</p>" +
      "<p>Pour un accès fiable aux meilleurs modèles open-source, OpenCode propose " +
      "<strong>OpenCode Go</strong>, à partir de 5 $/mois.</p>" +
      '<p><a class="sayrhazi-modal-link" href="https://opencode.ai/go" ' +
      'target="_blank" rel="noopener noreferrer">opencode.ai/go</a></p>',
    cancelLabel: "Plus tard",
    confirmLabel: "Voir OpenCode Go",
    onConfirm: function () {
      try { window.open("https://opencode.ai/go", "_blank", "noopener"); } catch (e) { /* ignore */ }
    },
  });
}

function showAgentRetryBanner(ev) {
  cancelAgentErrorTimers();
  agentErrorState = {
    mode: "retry",
    attempt: Number(ev.attempt || 0),
    // Le RetryPart porte error_message / error_status (alias acceptes).
    message: String(ev.message || ev.error_message || ""),
    next: Number(ev.next || 0) || Date.now() + 5000,
    statusCode: ev.statusCode || ev.error_status || null,
  };
  renderAgentErrorBanner();
  agentErrorCountdownTimer = setInterval(function () {
    if (!agentErrorState || agentErrorState.mode !== "retry") return;
    renderAgentErrorBanner();
    if (Number(agentErrorState.next || 0) <= Date.now() && agentErrorCountdownTimer) {
      clearInterval(agentErrorCountdownTimer);
      agentErrorCountdownTimer = null;
    }
  }, 1000);
  if (isQuotaError(agentErrorState)) showQuotaModal(agentErrorState);
}

function showAgentFinalBanner(err) {
  cancelAgentErrorTimers();
  err = err || {};
  var name = String(err.name || "");
  var msg = String(err.message || err.error || "");
  // Interruption volontaire : silencieuse, aucun bandeau (le pied « Interrompu » de la bulle suffit).
  if (/MessageAbortedError/i.test(name) || /abort/i.test(msg)) {
    hideAgentErrorBanner();
    return;
  }
  var data = err || {};
  var body = "";
  if (typeof data.responseBody === "string" && data.responseBody) {
    body = data.responseBody;
    if (body.length > 8000) body = body.slice(0, 8000) + "\n… (tronqué)";
  }
  agentErrorState = {
    mode: "final",
    name: String(data.name || "UnknownError"),
    statusCode: data.statusCode || null,
    message: String(data.message || data.error || ""),
    responseBody: body,
    isRetryable: !!data.isRetryable,
  };
  hideAgentWorkingIndicator();
  renderAgentErrorBanner();
  if (isQuotaError(err)) showQuotaModal(err);
}

function hideAgentErrorBanner() {
  cancelAgentErrorTimers();
  agentErrorState = null;
  renderAgentErrorBanner();
}

// Une question resolue (repondue, refusee ou session interrompue) ne doit
// jamais laisser un indicateur « en cours » : la partie d'outil question
// passe en etat terminal, comme OpenCode la stocke quand elle est traitee.
function settleQuestionItems(sessionId) {
  // remoteMessages ne contient que la discussion ouverte : ne rien toucher
  // pour l'événement d'une autre session.
  if (sessionId && currentSessionId && sessionId !== currentSessionId) return;
  Object.keys(remoteMessages || {}).forEach((mid) => {
    const msg = remoteMessages[mid];
    if (!msg) return;
    (msg.items || []).forEach((it) => {
      if (!it || it.kind !== "tool") return;
      if (String(it.tool || "").toLowerCase() !== "question") return;
      const state = String(it.state || "").toLowerCase();
      if (state === "completed" || state === "error") return;
      it.state = "completed";
      if (typeof renderStreamItemInPlace === "function") renderStreamItemInPlace(msg, it);
    });
  });
}

// Identifiant de session d'une permission en attente (formes v1 et v2).
function pendingPermissionSessionId() {
  var req = pendingPermission && pendingPermission.request;
  return String((req && req.sessionID) || "");
}

// Interruption volontaire (abort TUI ou bouton stop) : jamais de bandeau
// d'erreur pour elle.
function errorIsAbort(err) {
  var name = String((err && err.name) || "");
  var msg = String((err && (err.message || err.error)) || "");
  return /MessageAbortedError/i.test(name) || /abort/i.test(msg);
}

// Forme commune des erreurs de session : {name, data:{...}} (evenement SSE)
// ou {name, statusCode, message, ...} (deja normalise par le flux chat).
function normalizeSessionError(err) {
  err = err || {};
  var data = err.data && typeof err.data === "object" ? err.data : {};
  return {
    name: String(err.name || "UnknownError"),
    statusCode: data.statusCode != null ? data.statusCode : err.statusCode,
    message: String(data.message || err.message || ""),
    isRetryable: !!(data.isRetryable != null ? data.isRetryable : err.isRetryable),
    responseBody: String(data.responseBody || err.responseBody || ""),
  };
}

// Ferme les demandes en attente rattachées à la session (ou toutes si vide).
function clearPendingRequests(sessionId) {
  var pendingPermSid = pendingPermissionSessionId();
  if (pendingPermission && (!sessionId || (pendingPermSid
      ? pendingPermSid === sessionId
      : sessionId === currentSessionId))) {
    hidePermissionModal();
  }
  var pendingQuesSid = pendingQuestion ? String(pendingQuestion.sessionID || "") : "";
  if (pendingQuestion && (!sessionId || (pendingQuesSid
      ? pendingQuesSid === sessionId
      : sessionId === currentSessionId))) {
    pendingQuestion = null;
    renderQuestionBanner();
  }
}

// Fin de tour (idle, abort, erreur définitive) : même état que la TUI OpenCode.
// `error` non nul s'affiche dans le bandeau rouge, sauf interruption volontaire.
// Fin de tour (idle, erreur, interruption) : aucun outil ne tourne plus
// dans cette session ; solder tous les items encore en cours pour ne
// jamais laisser un spinner éternel (tour coupé en plein appel d'outil).
function settleToolItems(sessionId) {
  if (sessionId && currentSessionId && sessionId !== currentSessionId) return;
  Object.keys(remoteMessages || {}).forEach((mid) => {
    const msg = remoteMessages[mid];
    if (!msg) return;
    (msg.items || []).forEach((it) => {
      if (!it || it.kind !== "tool") return;
      const state = String(it.state || "").toLowerCase();
      if (state !== "pending" && state !== "running") return;
      it.state = "completed";
      if (typeof renderStreamItemInPlace === "function") renderStreamItemInPlace(msg, it);
    });
  });
}

function finishSessionTurn(sessionId, error) {
  markSessionIdle(sessionId);
  settleQuestionItems(sessionId);
  settleToolItems(sessionId);
  clearPendingRequests(sessionId);
  if (!sessionId || sessionId !== currentSessionId) return;
  stopAgentReplyWatch();
  disconnectSessionStream();
  hideCompactionBadge();
  if (!error) return;
  if (errorIsAbort(error)) hideAgentErrorBanner();
  else showAgentFinalBanner(error);
}

// Reprise silencieuse : dès le premier token réel, on masque le bandeau.
function maybeShowResumedBanner() {
  if (!agentErrorState || agentErrorState.mode !== "retry") return;
  hideAgentErrorBanner();
}

// ---------------------------------------------------------------------------
// Erreur définitive : bouton « i » de la bannière → modale dédiée (jamais un
// toast). Bouton unique « Fermer ».
// ---------------------------------------------------------------------------
function openUpstreamErrorModal() {
  if (!agentErrorState || agentErrorState.mode !== "final") return;
  var name = agentErrorState.name || "UnknownError";
  var status = agentErrorState.statusCode ? String(agentErrorState.statusCode) : "—";
  var raw = agentErrorState.responseBody;
  var msg = agentErrorState.message || "Erreur du fournisseur de modèle.";
  var preBlock = raw
    ? '<pre class="sayrhazi-modal-note" style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:34vh;overflow:auto;">' + esc(raw) + '</pre>'
    : '<p class="sayrhazi-modal-note">Réponse brute indisponible.</p>';
  sayrhaziModal({
    icon: "!",
    title: "△ Upstream request failed",
    bodyHTML:
      '<p><strong>' + esc(name) + '</strong> · HTTP ' + esc(status) + '</p>' +
      '<p>' + esc(msg) + '</p>' +
      preBlock,
    cancelLabel: "Fermer",
    hideConfirm: true,
  });
}

// ---------------------------------------------------------------------------
// Tour interne de Compaction OpenCode : l'agent `compaction` tourne
// silencieusement (rôle=assistant, agent/mode "compaction"). Même élément
// que le working strip mais en plus discret ; disparaît dès la reprise.
// ---------------------------------------------------------------------------
let compactionMsgs = new Set();

function showCompactionBadge() {
  var badge = document.getElementById("compaction-badge");
  if (!badge) return;
  badge.hidden = false;
  hideAgentWorkingIndicator(); // le working strip disparait pendant la compaction
}

function hideCompactionBadge() {
  var badge = document.getElementById("compaction-badge");
  if (!badge) return;
  badge.hidden = true;
}

function isCompactionMessage(id) {
  return compactionMsgs.has(id);
}

function trackCompactionMessage(id) {
  compactionMsgs.add(id);
}

// ---------------------------------------------------------------------------
// Mentions @fichier.ext#start-end : coloration accent dans le composer,
// autocomplétion avec /api/chat/find-file, mentions envoyées comme pièces
// jointes natives OpenCode (parts `file`).
// ---------------------------------------------------------------------------
const MENTION_RE = /@([A-Za-z0-9_.\/-]+)(?:#(\d+)(?:-(\d*))?)?/g;
const ACTIVE_MENTION_RE = /@([A-Za-z0-9_.\/-]*)$/;

// Même règle que la TUI OpenCode (`parseFileLineRange`) :
//   #7    -> une seule ligne (7-7)
//   #7-10 -> plage 7 à 10
//   #7-   -> de la ligne 7 à la fin
//   #10-7 -> plage inversée : de 10 à la fin
function parseMentionLineRange(text) {
  var hash = text.lastIndexOf("#");
  if (hash <= 0) return { base: text };
  var m = text.slice(hash + 1).match(/^(\d+)(?:-(\d*))?$/);
  if (!m) return { base: text };
  var start = Number(m[1]);
  var end = m[2] === undefined ? start
    : (Number(m[2]) >= start ? Number(m[2]) : undefined);
  return { base: text.slice(0, hash), startLine: start, endLine: end };
}

function renderMentionHighlight() {
  var input = document.getElementById("chat-message-input");
  var pre = document.getElementById("chat-highlight");
  var code = document.getElementById("chat-highlight-code");
  if (!input || !pre || !code) return;
  var value = input.value || "";
  // Recopie le texte avec les mentions mises en évidence. Les offsets du
  // textarea naturel sont conservés : la couche est : exactement au-dessus.
  var html = "";
  var last = 0;
  var match;
  MENTION_RE.lastIndex = 0;
  while ((match = MENTION_RE.exec(value)) !== null) {
    html += esc(value.slice(last, match.index));
    html += '<span class="mention-accent">' + esc(match[0]) + '</span>';
    last = match.index + match[0].length;
  }
  html += esc(value.slice(last));
  code.innerHTML = html;
  pre.scrollTop = input.scrollTop;
  pre.scrollLeft = input.scrollLeft;
  updateMentionUnreadable();
}

var mentionUnreadableTimer = null;
var mentionUnreadablePaths = [];

function updateMentionUnreadable() {
  var input = document.getElementById("chat-message-input");
  if (!input) return;
  var value = input.value || "";
  var paths = [];
  var match;
  MENTION_RE.lastIndex = 0;
  while ((match = MENTION_RE.exec(value)) !== null) {
    var p = match[1];
    if (p && paths.indexOf(p) < 0) paths.push(p);
  }
  mentionUnreadablePaths = paths;
}

function showMentionWarning(message) {
  var banner = document.getElementById("chat-warning-banner");
  if (!banner) return;
  var text = document.getElementById("chat-warning-banner-text");
  if (text) text.textContent = message;
  banner.style.opacity = "1";
  banner.hidden = false;
  if (mentionUnreadableTimer) clearTimeout(mentionUnreadableTimer);
  mentionUnreadableTimer = setTimeout(function () {
    if (banner) banner.style.opacity = "0";
    setTimeout(function () { if (banner) banner.hidden = true; }, 180);
  }, 2500);
}

// ---------------------------------------------------------------------------
// Autocomplétion @fichier : liste d'items ancrée au-dessus du composer (similaire
// aux bandeaux). Navigation au clavier (Up/Down/Enter/Tab/Escape). Origine : OpenCode TUI.
// ---------------------------------------------------------------------------
let autocompleteState = null; // {start, end, items, labels, index, query}
let autocompleteDebounce = null;

function closeAutocomplete() {
  autocompleteState = null;
  var list = document.getElementById("chat-autocomplete");
  if (list) list.hidden = true;
}

function isAutocompleteOpen() {
  return autocompleteState !== null;
}

function getActiveMentionEnd(value, caretPos) {
  var active = ACTIVE_MENTION_RE.exec(value.slice(0, caretPos));
  if (!active) return null;
  return { start: caretPos - active[0].length, end: caretPos, query: active[1] || "" };
}

function fetchMentionMatches(query) {
  var activeQuery = (query || "").trim();
  if (!activeQuery) return Promise.resolve([]);
  return fetch("/api/chat/find-file?query=" + encodeURIComponent(activeQuery) + "&type=any&limit=12")
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (data) { return (data && data.matches) || []; })
    .catch(function () { return []; });
}

function renderAutocomplete() {
  var list = document.getElementById("chat-autocomplete");
  if (!list || !autocompleteState) return;
  var items = autocompleteState.items;
  if (!items.length) {
    list.innerHTML = '<div class="chat-autocomplete-empty">No matching items</div>';
    list.hidden = false;
    return;
  }
  var html = '<ul class="chat-autocomplete-list">';
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    var pathHtml = "";
    var needle = (autocompleteState.query || "").toLowerCase();
    var lower = it.path.toLowerCase();
    var pos = lower.indexOf(needle);
    if (pos >= 0) {
      pathHtml = esc(it.path.slice(0, pos)) +
        '<span class="mention-accent">' + esc(it.path.slice(pos, pos + needle.length)) + '</span>' +
        esc(it.path.slice(pos + needle.length));
    } else {
      pathHtml = esc(it.path);
    }
    html += '<li class="chat-autocomplete-item' +
      (autocompleteState.index === i ? " chat-autocomplete-item--active" : "") +
      '" data-index="' + i + '" role="option">'
      + (it.directory ? "📁 " : "") + pathHtml
      + '</li>';
  }
  html += "</ul>";
  list.innerHTML = html;
  list.hidden = false;
  var active = list.querySelector(".chat-autocomplete-item--active");
  if (active && active.scrollIntoView) {
    try { active.scrollIntoView({ block: "nearest" }); } catch (e) { /* ignore */ }
  }
  Array.prototype.forEach.call(list.querySelectorAll(".chat-autocomplete-item"), function (el) {
    el.addEventListener("mousedown", function (e) {
      e.preventDefault();
      var idx = parseInt(el.getAttribute("data-index"), 10);
      if (!isNaN(idx)) pickAutocompleteIndex(idx);
    });
  });
}

function openMentionPalette(start, end, query) {
  autocompleteState = { start: start, end: end, query: query, items: [], index: 0 };
  renderAutocomplete();
  if (autocompleteDebounce) clearTimeout(autocompleteDebounce);
  autocompleteDebounce = setTimeout(function () {
    if (!autocompleteState || autocompleteState.query !== query) return;
    fetchMentionMatches(query).then(function (matches) {
      if (!autocompleteState || autocompleteState.query !== query) return;
      autocompleteState.items = matches;
      autocompleteState.index = 0;
      renderAutocomplete();
    });
  }, 120);
}

function pickAutocompleteIndex(index) {
  if (!autocompleteState) return;
  var input = document.getElementById("chat-message-input");
  var item = autocompleteState.items[index];
  if (!input || !item) { closeAutocomplete(); return; }
  var before = input.value.slice(0, autocompleteState.start);
  var after = input.value.slice(autocompleteState.end);
  var inserted = "@" + item.path;
  input.value = before + inserted + after + " ";
  var pos = (before + inserted).length + 1;
  input.setSelectionRange(pos, pos);
  autocompleteState = null;
  var list = document.getElementById("chat-autocomplete");
  if (list) list.hidden = true;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
  renderMentionHighlight();
  updateSendButtonAvailability();
}

function moveAutocomplete(delta) {
  if (!autocompleteState) return;
  if (!autocompleteState.items.length) return;
  var n = autocompleteState.items.length;
  autocompleteState.index = ((autocompleteState.index + delta) % n + n) % n;
  renderAutocomplete();
}

function applyAutocompleteForInput() {
  var input = document.getElementById("chat-message-input");
  if (!input) return;
  var caret = input.selectionStart || 0;
  var active = getActiveMentionEnd(input.value, caret);
  if (!active) {
    closeAutocomplete();
    return;
  }
  var sameQuery = autocompleteState && autocompleteState.query === active.query && autocompleteState.end === active.end;
  if (sameQuery) return;
  openMentionPalette(active.start, active.end, active.query);
}

function handleAutocompleteKeydown(e) {
  if (!autocompleteState || !isAutocompleteOpen()) return false;
  if (e.key === "Escape") {
    e.preventDefault();
    closeAutocomplete();
    return true;
  }
  if (e.key === "ArrowDown") {
    e.preventDefault();
    moveAutocomplete(1);
    return true;
  }
  if (e.key === "ArrowUp") {
    e.preventDefault();
    moveAutocomplete(-1);
    return true;
  }
  if (e.key === "Enter" || e.key === "Tab") {
    e.preventDefault();
    if (autocompleteState.items.length) {
      pickAutocompleteIndex(autocompleteState.index);
    }
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Envoi avec mentions @fichier#1-19.
// ---------------------------------------------------------------------------
function buildMentionAttachments(text) {
  var attachments = [];
  var match;
  MENTION_RE.lastIndex = 0;
  while ((match = MENTION_RE.exec(text)) !== null) {
    var parsed = parseMentionLineRange(match[0].slice(1));
    var path = parsed.base;
    if (!path) continue;
    var att = { path: path };
    if (parsed.startLine !== undefined) {
      att.startLine = parsed.startLine;
      att.endLine = parsed.endLine;
    }
    attachments.push(att);
  }
  return attachments;
}

// Arrête la veille de la réponse en cours.
function stopAgentReplyWatch() {
  const etaitActive = agentReplyWatch !== null;
  if (agentReplyTimer !== null) {
    clearTimeout(agentReplyTimer);
    agentReplyTimer = null;
  }
  agentReplyWatch = null;
  disconnectSessionStream();
  // Si une attente était en cours (session changée, vue réinitialisée,
  // réponse détectée, erreur, ou timeout), le bouton d'envoi redevient
  // disponible.
  if (etaitActive) {
    setSendButtonState("send");
  }
}

// Arrête le flux SSE /api/chat/stream et réinitialise son compteur de
// réessaie.
function disconnectSessionStream() {
  if (sessionStreamRetryTimer !== null) {
    clearTimeout(sessionStreamRetryTimer);
    sessionStreamRetryTimer = null;
  }
  if (sessionStreamSource) {
    try { sessionStreamSource.close(); } catch (e) { /* ignore */ }
    sessionStreamSource = null;
  }
  sessionStreamSessionId = null;
  sessionStreamRetry = 0;
}

// Réconciliation finale après session.idle : récupère les messages en
// silence et pose le pied natif (durée de tour) sur les blocs existants,
// sans reconstruire la conversation ni afficher de chargement.
async function finalizeLiveConversation(sessionId, interrupted) {
  // Le pied natif dépend de l'état stocké (completed/series_end) qui peut
  // lagger derrière l'événement de fin de tour : réessayer brièvement tant
  // qu'aucun pied de fin de série n'a pu être posé.
  let posed = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await finalizeLiveConversationOnce(sessionId)) { posed = true; break; }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
  }
  // Tour interrompu : le pied « Interrompu » se pose en dernier, une fois
  // les blocs resynchronisés (un rebuild ne doit pas l'effacer).
  if (interrupted) injectInterruptionFooter(sessionId);
  return posed;
}

async function finalizeLiveConversationOnce(sessionId) {
  try {
    // Seul le dernier tour est nécessaire pour reposer les pieds de message.
    const response = await fetch(chatMessagesUrl(sessionId, null, 1));
    if (!response.ok) throw new Error("HTTP " + response.status);
    const data = await response.json();
    const messages = (data.messages || []).slice();
    let foundSeriesEnd = false;
    messages.forEach(m => { if (m && m.message_id) remoteMessages[m.message_id] = m; });
    messages.forEach(m => {
      if (!m || m.role !== "agent") return;
      const block = document.querySelector('[data-message-id="' + cssEscape(m.message_id) + '"]');
      if (!block) return;
      // Resynchroniser le bloc sur les items stockés : tout outil resté
      // « en cours » côté flux live (terminal manqué) reprend son état réel.
      if (m.items && m.items.length) {
        const div = document.createElement("div");
        div.className = "chat-message agent";
        div.dataset.messageId = m.message_id;
        div.innerHTML =
          '<div class="chat-row chat-row--agent' + (m.series_end ? ' chat-row--series-end' : '') + '">' +
            agentAvatarHtml(selectedChatAgent) +
            '<div class="chat-col chat-col--agent">' +
              renderAgentBlock(m.role || "agent", m.items, m.model || "", m.duration || "", m.series_end, m.model_provider || "", m.tok_s || "") +
            '</div>' +
          '</div>';
        wireAgentBlock(div);
        block.replaceWith(div);
        if (m.series_end) {
          foundSeriesEnd = true;
          // Tour interrompu : réappliquer « · Interrompu » après chaque
          // reconstruction (un rebuild ultérieur ne doit pas l'effacer).
          try {
            const stamp = parseInt(sessionStorage.getItem("sayrhazi.abortedAt." + sessionId) || "0", 10);
            const completedMs = Number(m.completed || 0);
            if (stamp && (!completedMs || completedMs <= stamp + 120000)) {
              const footEl = div.querySelector(".agent-block-foot");
              if (footEl) {
                if (String(footEl.textContent || "").indexOf("Interrompu") < 0) {
                  footEl.textContent = String(footEl.textContent || "") + " · Interrompu";
                }
              } else {
                const w = document.createElement("div");
                w.className = "agent-block-foot";
                w.textContent = "Interrompu";
                div.appendChild(w);
              }
            }
          } catch (e) { /* ignore */ }
        }
        return;
      }
      if (!m.series_end) return;
      const agentLabel = (selectedChatAgent ? getAgentDisplayName(selectedChatAgent) : "Agent");
      const model = m.model || "";
      const duration = m.duration || "";
      const tokS = m.tok_s || "";
      if (!model && !duration && !tokS) return;
      var bits = [];
      if (model) bits.push(esc(formatModelLabel(model)));
      if (duration) bits.push(esc(duration));
      if (tokS) bits.push(esc(tokS));
      if (!bits.length) return;
      const foot = '<div class="agent-block-foot">▣ ' + esc(agentLabel) + ' · ' + bits.join(' · ') + '</div>';
      const existing = block.querySelector('.agent-block-foot');
      if (existing) {
        existing.outerHTML = foot;
      } else {
        const wrapper = document.createElement("div");
        wrapper.innerHTML = foot;
        block.appendChild(wrapper.firstElementChild);
      }
      foundSeriesEnd = true;
    });
    scrollChatToBottom();
    return foundSeriesEnd;
  } catch (err) {
    console.error("Finalisation en direct impossible:", err);
    return false;
  }
}

// Calcule et remplace un item agent dans le DOM sans reconstruire tout le bloc.
const streamRenderTimers = {};
function scheduleItemRender(msg, item) {
  const key = (msg.message_id || "") + ":" + (item.part_id || "");
  if (streamRenderTimers[key]) clearTimeout(streamRenderTimers[key]);
  streamRenderTimers[key] = setTimeout(function () {
    delete streamRenderTimers[key];
    renderStreamItemInPlace(msg, item);
  }, 45);
}

function renderStreamItemInPlace(msg, item) {
  const container = document.getElementById("chat-conversation");
  if (!container) return;
  let block = container.querySelector('[data-message-id="' + cssEscape(msg.message_id) + '"]');
  if (!block) {
    block = document.createElement("div");
    block.className = "chat-message agent";
    block.dataset.messageId = msg.message_id;
    const row = document.createElement("div");
    row.className = "chat-row chat-row--agent";
    const avatar = document.createElement("span");
    avatar.className = "avatar avatar-agent";
    const color = AGENT_COLORS[selectedChatAgent] || "";
    if (color) avatar.style.setProperty("--agent", color);
    avatar.textContent = agentMonogram(selectedChatAgent);
    avatar.setAttribute("aria-hidden", "true");
    const col = document.createElement("div");
    col.className = "chat-col chat-col--agent";
    row.appendChild(avatar);
    row.appendChild(col);
    block.appendChild(row);
    container.appendChild(block);
    markLastAgentRow();
  }
  // Les fragments streamés vivent dans la colonne (même bord que le bloc complet).
  const host = block.querySelector(".chat-col--agent") || block;
  const itemHtml = renderAgentItemHtml(item, msg.role || "agent");
  const existing = block.querySelector('[data-part-id="' + cssEscape(item.part_id || "") + '"]');
  if (existing) {
    existing.outerHTML = itemHtml;
  } else {
    const wrapper = document.createElement("div");
    wrapper.innerHTML = itemHtml;
    const foot = host.querySelector('.agent-block-foot');
    while (wrapper.firstChild) {
      const node = wrapper.firstChild;
      if (foot) host.insertBefore(node, foot);
      else host.appendChild(node);
    }
  }
  const newEl = block.querySelector('[data-part-id="' + cssEscape(item.part_id || "") + '"]');
  if (newEl) applySyntaxHighlight(newEl);
  wireAgentBlock(block);

  // Une fois le contenu agent rendu dans le DOM, le bouton "stop" devient activable.
  if (sessionStreaming[currentSessionId]) {
    const btn = document.getElementById("chat-send-btn");
    if (btn && !btn.classList.contains("stop")) setSendButtonState("stop");
    if (btn) btn.disabled = false;
  }

  // Scroll après l'insertion/remplacement : `scrollChatToBottom` lit
  // scrollHeight, donc il voit le contenu ajouté à cette frame.
  scrollChatToBottom();
}

// Dernière bulle user sans id serveur dans la conversation affichée.
function lastUnidentifiedUserNode(scope) {
  const nodes = scope.querySelectorAll(".chat-message.user");
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (!nodes[i].dataset.messageId) return nodes[i];
  }
  return null;
}

// Attribue les ids serveur aux bulles user mais sans recharger la discussion :
// les nœuds live (envoyés depuis le composer) n'ont pas d'id jusqu'au premier
// appel à la re-rendu global ; on matche alors les nœuds aux messages du
// serveur, du plus récent au plus ancien.
async function syncLiveUserMessageIds(sessionId) {
  if (!sessionId) return;
  try {
    // Les bulles live concernent le tour courant : une page suffit.
    const response = await fetch(chatMessagesUrl(sessionId, null, 1));
    if (!response.ok) return;
    const data = await response.json();
    const serverUsers = (data.messages || []).filter(m => m && m.role === "user" && m.message_id);
    const scope = document.getElementById("chat-conversation");
    if (!scope) return;
    const domUsers = Array.from(scope.querySelectorAll(".chat-message.user"));
    const missing = domUsers.filter(n => !n.dataset.messageId);
    if (missing.length === 0) return;
    const claimed = new Set(domUsers.map(n => n.dataset.messageId).filter(Boolean));
    const candidates = serverUsers.filter(m => !claimed.has(m.message_id));
    for (let i = 0; i < missing.length && candidates.length > 0; i++) {
      const m = candidates[candidates.length - 1 - i];
      missing[missing.length - 1 - i].dataset.messageId = String(m.message_id);
    }
  } catch (err) {
    // id indisponible : le bouton ↩ fonctionnera après le prochain rechargement
  }
}

// Dernière bulle user sans id dans la conversation affichée (fallback clic ↩).
async function ensureLiveUserMessageId(anchorEl) {
  const scope = document.getElementById("chat-conversation");
  if (!scope || !anchorEl) return;
  if (anchorEl.dataset.messageId) return;
  await syncLiveUserMessageIds(currentSessionId);
  return !!anchorEl.dataset.messageId;
}

// Routeur des événements du flux SSE /api/chat/stream.
function handleSessionStreamEvent(ev) {
  if (!ev || !ev.kind) return;

  if (ev.kind === "part" || ev.kind === "text_delta") {
    // En attente que le rendu du premier contenu agent affiche le bouton stop
    sessionStreaming[currentSessionId] = true;
    // Reprise après une boucle de retry : le bandeau disparaît dès la reprise.
    maybeShowResumedBanner();
  }
  // L'anneau de contexte suit le streaming (throttlé à un appel /info/1,5 s).
  if (ev.kind === "part" || ev.kind === "text_delta" || ev.kind === "message") {
    scheduleUsageRingRefresh(currentSessionId);
  }

  if (ev.kind === "part") {
    if (isCompactionMessage(ev.messageID)) return;
    // RetryPart : inline rien ; elle alimente/actualise juste le bandeau ambre.
    if (ev.item && ev.item.kind === "retry") {
      if (agentErrorState && agentErrorState.mode === "retry") {
        if (ev.item.attempt) agentErrorState.attempt = ev.item.attempt;
        if (ev.item.error_status) agentErrorState.statusCode = ev.item.error_status;
        if (ev.item.error_message) agentErrorState.message = ev.item.error_message;
        renderAgentErrorBanner();
      }
      return;
    }
    const msg = remoteMessages[ev.messageID] || (remoteMessages[ev.messageID] = {
      role: "agent", text: "", reasoning: "", tools: [],
      items: [], model: "", parent_id: "",
      message_id: ev.messageID, time: "",
      metrics_only: false, duration: "", series_end: false, completed: null, seq: 0,
    });
    if (msg.role === "user") return;
    const items = msg.items || (msg.items = []);
    let idx = -1;
    for (let i = 0; i < items.length; i++) {
      if (items[i] && items[i].part_id === ev.item.part_id) { idx = i; break; }
    }
    if (idx >= 0) items[idx] = ev.item; else items.push(ev.item);
    scheduleItemRender(msg, ev.item);
    scrollChatToBottom();
    return;
  }

  if (ev.kind === "text_delta") {
    if (isCompactionMessage(ev.messageID)) return;
    const msg = remoteMessages[ev.messageID];
    if (!msg || msg.role === "user") return;
    const items = msg.items || (msg.items = []);
    let item = null;
    for (let i = 0; i < items.length; i++) {
      if (items[i] && items[i].part_id === ev.partID) { item = items[i]; break; }
    }
    if (!item) {
      // Un delta de raisonnement doit rester un raisonnement (replié), pas
      // un texte visible : le serveur transmet le champ d'origine.
      item = { kind: ev.field === "reasoning" ? "reasoning" : "text",
               text: "", part_id: ev.partID };
      items.push(item);
    }
    item.text = (item.text || "") + String(ev.delta || "");
    scheduleItemRender(msg, item);
    scrollChatToBottom();
    return;
  }

  if (ev.kind === "retry") {
    showAgentRetryBanner(ev);
    return;
  }

  if (ev.kind === "form_created") {
    if (ev.sessionID && currentSessionId && ev.sessionID !== currentSessionId) return;
    if (ev.formID) {
      openQuestionBanner({
        id: ev.formID,
        sessionID: ev.sessionID || currentSessionId,
        questions: ev.questions || [],
      });
    }
    return;
  }

  if (ev.kind === "form_replied" || ev.kind === "form_cancelled") {
    var frid = String(ev.formID || "");
    if (frid && pendingQuestion && pendingQuestion.requestID === frid) {
      resolvedQuestionIds.add(frid);
      pendingQuestion = null;
      renderQuestionBanner();
      if (currentSessionId) settleQuestionItems(currentSessionId);
      if (ev.kind === "form_cancelled" && currentSessionId) finishSessionTurn(currentSessionId);
    }
    return;
  }

  if (ev.kind === "message") {
    // Tour interne OpenCode (agent "compaction") ou replay post-compaction :
    // les deux passent par le même superviseur sans produire de bulle visible.
    var evAgent = String(ev.agent || "").toLowerCase();
    if (ev.role === "agent" && evAgent === "compaction") {
      trackCompactionMessage(ev.messageID);
      hideAgentErrorBanner();
      showCompactionBadge();
      return;
    }
    if (isCompactionMessage(ev.messageID)) {
      if (ev.completed !== null) {
        // Tour interne terminé : on laisse le replay post-compaction continuer.
        // Le badge reste jusqu'au message assistant rejoué.
      }
      return;
    }
    if (ev.role === "agent") {
      // Premier assistant du replay post-compaction : fin de la compaction.
      hideCompactionBadge();
      if (!currentSessionId) {
        // La session n'a pas été ouverte, on recharge dès la reprise.
      }
    }
    if (!remoteMessages[ev.messageID]) {
      remoteMessages[ev.messageID] = {
        role: ev.role || "agent", text: "", reasoning: "", tools: [],
        items: [], model: "", parent_id: "",
        message_id: ev.messageID, time: "",
        metrics_only: false, duration: "", series_end: false,
        completed: ev.completed || null, seq: 0,
      };
    } else {
      if (ev.role) remoteMessages[ev.messageID].role = ev.role;
      if (ev.completed) remoteMessages[ev.messageID].completed = ev.completed;
    }
    // Message assistant finalisé avec une erreur amont → bandeau rouge définitif.
    if (ev.error && ev.role === "agent" && ev.completed !== null) {
      showAgentFinalBanner(ev.error);
      return;
    }
    // Message utilisateur créé par prompt_async : on note son id serveur sur
    // la bulle live pour que le bouton ↩ (Revert) soit utilisable sur la
    // bulle sans rechargement de la page.
    if (ev.role === "user" && ev.messageID) {
      const scope = document.getElementById("chat-conversation");
      if (scope) {
        const node = lastUnidentifiedUserNode(scope);
        if (node) node.dataset.messageId = String(ev.messageID);
      }
    }
    return;
  }

  if (ev.kind === "idle" || ev.kind === "done") {
    // Fin de tour : même nettoyage que la TUI (indicateur, stop, demandes).
    if (ev.interrupted && currentSessionId) {
      try { sessionStorage.setItem("sayrhazi.abortedAt." + currentSessionId, String(Date.now())); } catch (e) { /* ignore */ }
    }
    finishSessionTurn(currentSessionId);
    if (currentSessionId) {
      // Rafraîchir l'indicateur d'usage après la fin de la réponse.
      refreshUsageRing(currentSessionId);
      // Pas de rechargement global : juste la pose du pied natif
      // (durée de tour) sur les blocs déjà rendus ; un tour interrompu
      // affiche « Interrompu » dès la fin, sans attendre un rechargement.
      finalizeLiveConversation(currentSessionId, !!ev.interrupted);
      // Sécurité : s'assurer que toutes les bulles user live portent leur id serveur.
      syncLiveUserMessageIds(currentSessionId);
    }
    syncSidebarManualRunning();
    return;
  }

  if (ev.kind === "error") {
    var err = normalizeSessionError(ev);
    // Interruption volontaire de l'utilisateur : silencieuse, pas de system message.
    if (errorIsAbort(err)) {
      try { sessionStorage.setItem("sayrhazi.abortedAt." + currentSessionId, String(Date.now())); } catch (e) { /* ignore */ }
      finishSessionTurn(currentSessionId);
      hideAgentErrorBanner();
      if (currentSessionId) loadSessionMessages(currentSessionId);
      return;
    }
    finishSessionTurn(currentSessionId, err);
  }
}

// Ouvre la connexion SSE /api/chat/stream pour la session, avec réessai.
function connectSessionStream(sessionId) {
  disconnectSessionStream();
  sessionStreamSessionId = sessionId;
  sessionStreamSource = new EventSource("/api/chat/stream?session_id=" + encodeURIComponent(sessionId));
  sessionStreamSource.onopen = function () { sessionStreamRetry = 0; };
  sessionStreamSource.onmessage = function (e) {
    let ev;
    try { ev = JSON.parse(e.data); } catch (err) { return; }
    handleSessionStreamEvent(ev);
  };
  sessionStreamSource.onerror = function () {
    disconnectSessionStream();
    sessionStreamRetry = (sessionStreamRetry || 0) + 1;
    if (sessionStreamRetry <= 3) {
      sessionStreamRetryTimer = setTimeout(function () { connectSessionStream(sessionId); }, 3000);
      return;
    }
    // Le flux est mort : on recharge uniquement quand aucun revert n'est en
    // cours localement (une rechargement ferait clignoter l'interface) ; sinon
    // on se contente de rendre l'envoi disponible - l'état local est le bon.
    if (!pendingRevert) loadSessionMessages(sessionId);
    setSendButtonState("send");
  };
}

// Attend la fin du tour de l'agent (time.completed du dernier message
// assistant) puis recharge la discussion. L'indicateur « en cours de
// réponse » disparait quand la réponse est arrivée.
function waitForAgentReply(sessionId, indicator) {
  stopAgentReplyWatch();
  const startedAt = Date.now();
  let lastCount = -1;
  let lastChangeAt = Date.now();
  agentReplyWatch = { sessionId: sessionId, indicator: indicator };

  const tick = async () => {
    if (!agentReplyWatch || agentReplyWatch.sessionId !== sessionId) return;
    let done = false;
    try {
    const response = await fetch(chatMessagesUrl(sessionId, null, 1));
      if (response.ok) {
        const data = await response.json();
        const messages = data.messages || [];
        const assistants = messages.filter(m => m.role === "agent");
        if (assistants.length !== lastCount) {
          lastCount = assistants.length;
          lastChangeAt = Date.now();
        }
        const last = assistants[assistants.length - 1];
        // `completed` n'est présent que lorsque le message agent est terminé.
        const completed = !!(last && last.completed);
        // Fin de tour confirmée par l'événement natif `session.idle`, ou à
        // défaut après quelques secondes sans nouveau message.
        const idle = (sessionIdleAt[sessionId] || 0) >= startedAt;
        const stable = Date.now() - lastChangeAt > AGENT_REPLY_STABLE_MS;
        if (completed && (idle || stable)) done = true;
      }
    } catch (err) {
      // Erreur réseau : on retentera au prochain tour.
    }
    if (done) {
      stopAgentReplyWatch();
      await loadSessionMessages(sessionId);
      setSendButtonState("send");
      return;
    }
    if (Date.now() - startedAt > AGENT_REPLY_TIMEOUT_MS) {
      stopAgentReplyWatch();
      if (indicator && indicator.parentNode) {
        indicator.innerHTML = '<div class="chat-empty">Aucune réponse de l’agent. Vérifie la session dans la TUI OpenCode.</div>';
      }
      setSendButtonState("send");
      return;
    }
    agentReplyTimer = setTimeout(tick, AGENT_REPLY_POLL_MS);
  };
  agentReplyTimer = setTimeout(tick, AGENT_REPLY_POLL_MS);
}

// Title affiché d'une session : tant qu'OpenCode n'a pas généré de titre,
// la discussion porte le titre par défaut ("New session - <horodatage>").
function chatSessionTitle(session) {
  const title = (session && session.title) ? String(session.title) : "";
  if (!title || session.default_title) return "Nouvelle session";
  return title;
}

// Met à jour le titre d'une discussion sans recharger toute la liste.
function updateChatSessionTitle(sessionId, title) {
  if (!sessionId || !title) return;
  const item = document.querySelector('.chat-session-item[data-session-id="' + cssEscape(sessionId) + '"]');
  if (item) {
    const titleEl = item.querySelector(".chat-session-title");
    if (titleEl) titleEl.textContent = title;
  }
  chatSessions.forEach(s => {
    if (s.session === sessionId) {
      s.title = title;
      s.default_title = false;
    }
  });
  updateChatHeaderTitle();
}

// Titre courant du header « Chat - <agent> : <discussion> » ; "" si aucune discussion ouverte.
function currentSessionLabel() {
  if (!currentSessionId) return "";
  const s = chatSessions.find(x => x.session === currentSessionId);
  return s ? chatSessionTitle(s) : "";
}

function updateChatHeaderTitle() {
  const sessionEl = document.getElementById("chat-session-name");
  const label = currentSessionLabel();
  if (sessionEl) {
    sessionEl.textContent = label;
    sessionEl.title = label || "";
  }
  const titleBtn = document.getElementById("chat-agent-title");
  if (titleBtn) {
    titleBtn.disabled = !currentSessionId;
    titleBtn.classList.toggle("chat-agent-title--active", !!currentSessionId);
    if (!currentSessionId) titleBtn.setAttribute("aria-expanded", "false");
  }
}

// Menu déroulant du titre du chat (Renommer / Supprimer).
function openChatTitleMenu(anchorEl) {
  if (!currentSessionId) return;
  if (chatSessionMenu) {
    closeChatSessionMenu();
    return;
  }
  const title = currentSessionLabel();
  const menu = document.createElement("div");
  menu.className = "chat-session-menu";
  menu.innerHTML =
    '<div class="chat-session-menu-title">' + esc(title || "Discussion") + '</div>' +
    '<button type="button" class="chat-session-menu-item" data-action="rename">Renommer la discussion</button>' +
    '<button type="button" class="chat-session-menu-item danger" data-action="delete">Supprimer la discussion</button>';
  document.body.appendChild(menu);
  chatSessionMenu = menu;

  const rect = anchorEl.getBoundingClientRect();
  const mw = menu.offsetWidth || 230;
  const mh = menu.offsetHeight || 130;
  menu.style.position = "fixed";
  menu.style.left = Math.min(Math.max(4, rect.left), Math.max(4, window.innerWidth - mw - 8)) + "px";
  menu.style.top = Math.min(rect.bottom + 4, Math.max(4, window.innerHeight - mh - 8)) + "px";

  menu.querySelector('[data-action="rename"]').addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    closeChatSessionMenu();
    openRenameSessionModal(currentSessionId, currentSessionLabel());
  });
  menu.querySelector('[data-action="delete"]').addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    closeChatSessionMenu();
    confirmAndDeleteSession(currentSessionId, currentSessionLabel());
  });

  const titleBtn = anchorEl;
  titleBtn.setAttribute("aria-expanded", "true");
  setTimeout(() => {
    document.addEventListener("click", closeChatSessionMenu, { once: true });
    document.addEventListener("keydown", onChatSessionMenuKey, { once: true });
  }, 0);
}


// Retire une discussion de la barre latérale (et ferme la discussion ouverte).
function removeChatSession(sessionId) {
  const item = document.querySelector('.chat-session-item[data-session-id="' + cssEscape(sessionId) + '"]');
  if (item) item.remove();
  chatSessions = chatSessions.filter(s => s.session !== sessionId);
  if (currentSessionId === sessionId) {
    currentSessionId = null;
    resetChatMessagePage("");
    updateUsageRing(0);
    disconnectSSE();
    const conv = document.getElementById("chat-conversation");
    if (conv) {
      conv.innerHTML = '<div class="chat-empty">Discussion supprimée. Créez une nouvelle session ou choisissez une autre discussion.</div>';
    }
  }
  updateChatHeaderTitle();
}

// Échappement minimal pour un sélecteur CSS d'identifiant.
function cssEscape(value) {
  return String(value).replace(/["\\]/g, "\\$&");
}

// Menu contextuel d'une discussion (clic droit).
function openChatSessionMenu(x, y, sessionId, title) {
  closeChatSessionMenu();
  const menu = document.createElement("div");
  menu.className = "chat-session-menu";
  menu.innerHTML =
    '<div class="chat-session-menu-title">' + esc(title || "Discussion") + '</div>' +
    '<button type="button" class="chat-session-menu-item danger" data-action="delete">Supprimer la discussion</button>';
  document.body.appendChild(menu);
  chatSessionMenu = menu;

  // Position : sous le curseur, recalée pour rester dans la fenêtre.
  const rect = menu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 8);
  const top = Math.min(y, window.innerHeight - rect.height - 8);
  menu.style.left = Math.max(4, left) + "px";
  menu.style.top = Math.max(4, top) + "px";

  menu.querySelector('[data-action="delete"]').addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    closeChatSessionMenu();
    confirmAndDeleteSession(sessionId, title);
  });

  setTimeout(() => {
    document.addEventListener("click", closeChatSessionMenu, { once: true });
    document.addEventListener("keydown", onChatSessionMenuKey, { once: true });
  }, 0);
}

function onChatSessionMenuKey(e) {
  if (e.key === "Escape") closeChatSessionMenu();
}

function closeChatSessionMenu() {
  if (chatSessionMenu) {
    chatSessionMenu.remove();
    chatSessionMenu = null;
  }
  const titleBtn = document.getElementById("chat-agent-title");
  if (titleBtn) titleBtn.setAttribute("aria-expanded", "false");
}

// Suppression : confirmation via un modal Sayrhazi (jamais de boîte native)
// puis endpoint natif DELETE /api/chat/session/:id. La session n'est retirée
// de l'interface qu'après confirmation du serveur.
function confirmAndDeleteSession(sessionId, title) {
  if (!sessionId) return;
  const label = title || "cette discussion";
  sayrhaziModal({
    icon: "⚠",
    title: "Supprimer la discussion",
    bodyHTML:
      '<p>Supprimer définitivement la discussion <strong>« ' + esc(label) + ' »</strong> ?</p>' +
      '<p class="sayrhazi-modal-note">Les messages et les sessions enfants seront supprimés par OpenCode. Cette action est irréversible.</p>',
    cancelLabel: "Annuler",
    confirmLabel: "Supprimer",
    onConfirm: function () { deleteSessionConfirmed(sessionId, label); },
  });
}

async function deleteSessionConfirmed(sessionId, label) {
  try {
    const response = await fetch("/api/chat/session/" + encodeURIComponent(sessionId), {
      method: "DELETE",
      headers: { "Content-Type": "application/json; charset=utf-8" }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok) {
      showChatErrorModal("Suppression impossible", (data && (data.message || data.error)) || "erreur " + response.status);
      return;
    }
    removeChatSession(sessionId);
  } catch (err) {
    console.error("Erreur suppression session:", err);
    showChatErrorModal("Suppression impossible", "Erreur de connexion au serveur lors de la suppression.");
  }
}

// Modal d'erreur sobre (un seul bouton « Fermer ») - jamais alert().
function showChatErrorModal(title, message) {
  sayrhaziModal({
    icon: "!",
    title: title,
    bodyHTML: '<p>' + esc(message) + '</p>',
    cancelLabel: "Fermer",
    hideConfirm: true,
  });
}

// Renommage : modal avec saisie pré-remplie du nom courant, Annuler / Confirmer.
function openRenameSessionModal(sessionId, currentTitle) {
  if (!sessionId) return;
  var pendingTitle = currentTitle || "";
  sayrhaziModal({
    icon: "✎",
    title: "Renommer la discussion",
    bodyHTML:
      '<label class="sayrhazi-modal-rename-label" for="sayrhazi-rename-input">Nom de la discussion</label>' +
      '<input type="text" id="sayrhazi-rename-input" class="sayrhazi-modal-rename-input" maxlength="200" autocomplete="off" spellcheck="false" />' +
      '<p class="sayrhazi-modal-note sayrhazi-modal-note--error" id="sayrhazi-rename-error" hidden>Le nom ne peut pas être vide.</p>',
    cancelLabel: "Annuler",
    confirmLabel: "Confirmer",
    beforeConfirm: function () {
      var input = document.getElementById("sayrhazi-rename-input");
      var error = document.getElementById("sayrhazi-rename-error");
      var value = input ? input.value.trim() : "";
      if (!value) {
        if (error) error.hidden = false;
        if (input) input.focus();
        return false;
      }
      pendingTitle = value;
      return true;
    },
    onConfirm: function () { submitRenameSession(sessionId, pendingTitle); },
  });
  setTimeout(function () {
    var input = document.getElementById("sayrhazi-rename-input");
    if (!input) return;
    input.value = pendingTitle;
    input.focus();
    input.select();
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        var btn = document.querySelector("#sayrhazi-modal-backdrop [data-act=\"confirm\"]");
        if (btn) btn.click();
      }
    });
  }, 0);
}

async function submitRenameSession(sessionId, newTitle) {
  if (!newTitle) return;
  try {
    const response = await fetch("/api/chat/session/" + encodeURIComponent(sessionId) + "/title", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ title: newTitle })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok) {
      showChatErrorModal("Renommage impossible", (data && (data.message || data.error)) || "erreur " + response.status);
      return;
    }
    updateChatSessionTitle(sessionId, newTitle);
  } catch (err) {
    console.error("Erreur renommage session:", err);
    showChatErrorModal("Renommage impossible", "Erreur de connexion au serveur lors du renommage.");
  }
}

// === Revert / Annuler le revert ===
// Sayrhazi orchestre la primitive native d'OpenCode (POST /revert, POST
// /unrevert, état `session.revert` lu via /info) : rien n'est supprimé avant
// un envoi validant (cleanup natif dans prompt_async) ; les messages
// reverted sont masqués côté GUI, jamais effacés côté lecture. Le bandeau
// persiste tant que le revert n'est ni annulé (unrevert) ni validé (envoi).
// Le stash sessionStorage garde le texte de la saisie éditée entre le revert
// et la validation, y compris après un rechargement de page.

var revertPreviewCache = null;    // { sessionId, messageId, diff, at }
var revertPreviewInflight = null; // { sessionId, messageId, promise }
// L'aperçu atomique (revert+unrevert) est LE moyen d'obtenir le diff d'un
// revert sans route v1 dédiée : il est donc lancé dès l'ouverture de la
// modal - l'utilisateur lit la confirmation pendant que OpenCode calcule,
// la confirmation affiche alors les fichiers instantanément. Le résultat
// n'est conservé que 10 s : le bandeau est un affichage, la vraie
// restauration des fichiers se fait sur le snapshot d'OpenCode au moment
// de l'envoi ; un disque modifié entre-temps change le diff réel, pas la
// décision « revert oui/non ».
function getRevertPreview(sid, messageId) {
  var now = Date.now();
  if (revertPreviewCache && revertPreviewCache.sessionId === sid && revertPreviewCache.messageId === messageId && (now - revertPreviewCache.at) < 10000) {
    return Promise.resolve(revertPreviewCache);
  }
  if (revertPreviewInflight && revertPreviewInflight.sessionId === sid && revertPreviewInflight.messageId === messageId) {
    return revertPreviewInflight.promise;
  }
  var promise = fetch("/api/chat/session/" + encodeURIComponent(sid) + "/revert/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ messageID: messageId })
  }).then(function (resp) {
    return resp.json().catch(function () { return {}; }).then(function (data) {
      if (!resp.ok || !data || !data.ok) {
        var err = new Error("aperçu non disponible : " + resp.status);
        err.status = resp.status;
        throw err;
      }
      var entry = { sessionId: sid, messageId: messageId, diff: String(data.diff || ""), at: Date.now() };
      revertPreviewCache = entry;
      return entry;
    });
  }).finally(function () {
    if (revertPreviewInflight && revertPreviewInflight.promise === promise) revertPreviewInflight = null;
  });
  revertPreviewInflight = { sessionId: sid, messageId: messageId, promise: promise };
  return promise;
}


// Heure 24 h (HH:MM), jamais AM/PM - comme la TUI OpenCode.
function formatClock(date) {
  var d = date instanceof Date ? date : new Date();
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

function nowTime() {
  return formatClock(new Date());
}

// Normalise un chemin de fichier : sépareurs homogènes, préfixe du dossier
// racine Sayrhazi retiré (insensible à la casse) - les diffs outils portent
// souvent un chemin absolu là où le git diff produit du relatif.
function normalizeDiffPath(name) {
  var s = String(name || "").trim().replace(/\\/g, "/");
  if (!s) return s;
  if (s.indexOf("./") === 0) s = s.slice(2);
  var root = String(window.__sayrhaziRoot || "").replace(/\\/g, "/");
  if (root) {
    if (root.slice(-1) !== "/") root += "/";
    if (s.toLowerCase().indexOf(root.toLowerCase()) === 0) s = s.slice(root.length);
  }
  if (s.charAt(0) === "/") s = s.slice(1);
  return s;
}

// Parse le patch unifié `session.revert.diff` : [{filename, additions, deletions}].
// Le diff produit par OpenCode est standard (diff --git + hunks).
function parseRevertDiff(diff) {
  var files = [];
  if (!diff) return files;
  var lines = String(diff).split(/\r?\n/);
  var current = null;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var m = line.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (m) {
      current = { filename: normalizeDiffPath(m[2] || m[1]), additions: 0, deletions: 0 };
      files.push(current);
      continue;
    }
    if (!current) continue;
    if (line.substr(0, 4) === "+++ ") {
      // Fichier supprimé : +++ /dev/null - le nom vient de la ligne diff --git.
      var pm = line.match(/^\+\+\+ b\/(.+)$/);
      if (pm) current.filename = normalizeDiffPath(pm[1]);
      continue;
    }
    if (line.substr(0, 4) === "--- ") continue;
    if (line.charAt(0) === "+") current.additions += 1;
    else if (line.charAt(0) === "-") current.deletions += 1;
  }
  return files;
}

// Remplit ou vide le bloc « fichiers concernés » du bandeau (masqué si aucun fichier).
function renderRevertBannerFiles(filesEl) {
  if (!filesEl) return;
  var pr = pendingRevert;
  if (pr && pr.filesLoading) {
    filesEl.innerHTML = '<li class="revert-banner-file revert-banner-file-pending"><span class="chat-spinner" aria-hidden="true"></span>Calcul du diff…</li>';
    filesEl.hidden = false;
    return;
  }
  var files = pr && Array.isArray(pr.diffFiles) ? pr.diffFiles : [];
  if (files.length === 0) {
    filesEl.innerHTML = "";
    filesEl.hidden = true;
    return;
  }
  filesEl.innerHTML = files.map(function (f) {
    const stats =
      (f.additions > 0 ? '<span class="revert-diff-add">+' + f.additions + "</span>" : "") +
      (f.deletions > 0 ? '<span class="revert-diff-del">-' + f.deletions + "</span>" : "");
    var name = String(f.filename || "");
    return '<li class="revert-banner-file"><span class="revert-banner-file-name" title="' + esc(name) + '">' +
      esc(name) + '</span><span class="revert-banner-file-stats">' + stats + "</span></li>";
  }).join("");
  filesEl.hidden = false;
}

// Stash du revert : une entrée PAR discussion (sayrhazi.revertStash.<id>) -
// un revert en attente dans la discussion A survit à un aller-retour vers
// la discussion B, comme côté TUI OpenCode.
function readRevertStash(sessionId) {
  try {
    if (!sessionId) return JSON.parse(sessionStorage.getItem("sayrhazi.revertStash") || "null");
    return JSON.parse(sessionStorage.getItem("sayrhazi.revertStash." + sessionId) || "null");
  } catch (err) {
    return null;
  }
}

function writeRevertStash(stash) {
  try {
    if (stash && stash.sessionId) sessionStorage.setItem("sayrhazi.revertStash." + stash.sessionId, JSON.stringify(stash));
  } catch (err) {
    // stockage plein : la restauration de la saisie ne survivra pas au reload
  }
}

function clearRevertStash(sessionId) {
  try {
    sessionStorage.removeItem("sayrhazi.revertStash" + (sessionId ? "." + sessionId : ""));
  } catch (err) {
    // ignore
  }
}

function truncateText(value, max) {
  var s = String(value || "").replace(/\s+/g, " ").trim();
  var limit = max || 240;
  if (s.length <= limit) return s;
  return s.slice(0, limit).replace(/\s+\S*$/, "") + "…";
}

function frenchCount(n, singular, plural) {
  return n === 1 ? "1 " + singular : n + " " + (plural || singular + "s");
}

// Compte les user messages masqués à partir du boundary inclus (même
// définition que la TUI OpenCode).
function countRevertHiddenUsers() {
  return document.querySelectorAll("#chat-conversation .chat-message.user.revert-hidden").length;
}

// Les nœuds masqués portent toujours la classe .revert-hidden (rendu à la
// volée ou après un clic ↩) : on les retire tous, quel que soit leur id.
function clearRevertHiddenNodes() {
  var removed = 0;
  document.querySelectorAll("#chat-conversation .revert-hidden").forEach(function (el) {
    el.remove();
    removed += 1;
  });
  return removed;
}

// Modal maison Sayrhazi : jamais de window.confirm/alert pour cette action.
// Renvoie vers onConfirm(confirmLabel) si l'utilisateur confirme, sinon rien.
function sayrhaziModal(opts) {
  var backdrop = document.createElement("div");
  backdrop.className = "sayrhazi-modal-backdrop";
  backdrop.id = "sayrhazi-modal-backdrop";
  var defaultFooterHTML =
    '<button type="button" class="sayrhazi-modal-btn sayrhazi-modal-btn-ghost" data-act="cancel">' + esc(opts.cancelLabel || "Annuler") + '</button>' +
    (opts.hideConfirm ? '' : '<button type="button" class="sayrhazi-modal-btn sayrhazi-modal-btn-accent" data-act="confirm">' + esc(opts.confirmLabel || "Confirmer") + '</button>');
  var footerHTML = typeof opts.footerHTML === "string" && opts.footerHTML.length ? opts.footerHTML : defaultFooterHTML;
  backdrop.innerHTML =
    '<div class="sayrhazi-modal" role="dialog" aria-modal="true" aria-labelledby="sayrhazi-modal-title">' +
      '<div class="sayrhazi-modal-header">' +
        '<span class="sayrhazi-modal-icon" aria-hidden="true">' + esc(opts.icon || "↩") + '</span>' +
        '<h3 class="sayrhazi-modal-title" id="sayrhazi-modal-title">' + esc(opts.title || "") + '</h3>' +
        '<button type="button" class="sayrhazi-modal-close" aria-label="Fermer">&times;</button>' +
      '</div>' +
      '<div class="sayrhazi-modal-body">' + opts.bodyHTML + '</div>' +
      '<div class="sayrhazi-modal-footer' + (opts.hideConfirm ? ' sayrhazi-modal-footer--single' : '') + '">' +
        footerHTML +
      '</div>' +
    '</div>';

  var previousFocus = document.activeElement;

  function close() {
    document.removeEventListener("keydown", onKey, true);
    backdrop.remove();
    if (previousFocus && previousFocus.focus) previousFocus.focus();
  }

  function onKey(ev) {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      close();
    }
  }

  backdrop.addEventListener("mousedown", function (ev) {
    if (ev.target === backdrop) close();
  });
  var closeBtn = backdrop.querySelector(".sayrhazi-modal-close");
  if (closeBtn) closeBtn.addEventListener("click", close);
  var cancelBtn = backdrop.querySelector('[data-act="cancel"]');
  if (cancelBtn) cancelBtn.addEventListener("click", function () {
    console.log("[modal] fermée via « " + (opts.cancelLabel || "Annuler") + " »");
    close();
  });
  if (!opts.hideConfirm) {
    var accentBtn = backdrop.querySelector('[data-act="confirm"]');
    if (accentBtn) accentBtn.addEventListener("click", function () {
      console.log("[modal] confirmée");
      if (typeof opts.beforeConfirm === "function" && opts.beforeConfirm() === false) return;
      close();
      if (typeof opts.onConfirm === "function") opts.onConfirm();
    });
  }

  document.body.appendChild(backdrop);
  document.addEventListener("keydown", onKey, true);
  var confirmBtn = backdrop.querySelector('[data-act="confirm"]') || backdrop.querySelector('[data-act="cancel"]');
  if (confirmBtn) confirmBtn.focus();
  return { close: close };
}

// Calcul local (synchrone) des fichiers concernés : union des diffs des
// outils edit/write/patch présents dans les messages masqués. Aucun aller-
// retour réseau ; affichage immédiat. Les diffs venus d'opérations bash non
// liées à un patch ne sont pas détectés - la suppression réelle avant ce
// clic se fait par snapshot à l'envoi, à cet instant précis.
function localDiffFiles(anchorEl) {
  var byFile = {};
  var node = anchorEl;
  while (node) {
    if (node.classList && node.classList.contains("chat-message")) {
      var id = node.dataset && node.dataset.messageId;
      if (id) {
        var m = remoteMessages[id];
        if (m && Array.isArray(m.items)) {
          mergeDiffFiles(byFile, m.items);
        }
      }
    }
    node = node.nextElementSibling;
  }
  return Object.keys(byFile).map(function (k) { return byFile[k]; });
}

// Union des diffs d’outils edit/write/patch sur une plage de messages
// (chemin JSON interne à /messages), utilisée au rechargement.
function diffFilesFromMessages(messages, boundaryIndex) {
  var byFile = {};
  for (var i = boundaryIndex; i < messages.length; i++) {
    var m = messages[i];
    if (m && Array.isArray(m.items)) mergeDiffFiles(byFile, m.items);
  }
  return Object.keys(byFile).map(function (k) { return byFile[k]; });
}

// Union des diffs outils présents dans les messages masqués.
// Le diff transporté par l'outil (edit/write/patch) est calculé dans le sens :
// fichiers avec les changements que l'agent a faits (création/modification).
// Le banner annonce ce que le revert fera : supprimer / restaurer - donc les
// ajouts de l'outil deviennent les suppressions du revert, et inversement.
function mergeDiffFiles(byFile, items) {
  items.forEach(function (item) {
    if (!item || item.kind !== "tool") return;
    var file = normalizeDiffPath(item.file || "");
    if (!file) return;
    if (typeof item.additions === "number" || typeof item.deletions === "number") {
      // Revert : l'ajout de l'outil devient la suppression du revert.
      upsertFile(byFile, file, item.deletions || 0, item.additions || 0);
    } else if (item.diff_content) {
      parseRevertDiff(item.diff_content).forEach(function (f) {
        // Revert : + ↔ - inversés pour chaque hunk.
        upsertFile(byFile, f.filename, f.deletions || 0, f.additions || 0);
      });
    }
  });
}

function upsertFile(byFile, file, add, del) {
  var b = byFile[file];
  if (!b) b = byFile[file] = { filename: file, additions: 0, deletions: 0 };
  b.additions += add;
  b.deletions += del;
}

// Modal A - « Restaurer ce message » : confirmation avant revert.
// Compte les messages postérieurs visibles entre le boundary et la fin.
function openRevertModal(anchorEl, text, messageId) {
  var posterior = 0;
  var posteriorUsers = 0;
  var node = anchorEl ? anchorEl.nextElementSibling : null;
  console.log("[revert] ouverture modal A", { messageId: messageId || "(sans id)", sessionId: currentSessionId, text: truncateText(text, 60) });
  // Lance le calcul du diff pendant que l'utilisateur lit la modal : à la
  // confirmation, les fichiers s'affichent sans attendre un second aperçu.
  if (messageId && currentSessionId) {
    getRevertPreview(currentSessionId, messageId).catch(function (err) {
      console.error("[revert] aperçu en tâche de fond impossible", err);
    });
  }
  while (node) {
    if (node.classList && node.classList.contains("chat-message")) {
      posterior += 1;
      if (node.classList.contains("user")) posteriorUsers += 1;
    }
    node = node.nextElementSibling;
  }
  console.log("[revert] messages postérieurs :", posterior, "dont", posteriorUsers, "user");
  var quote = truncateText(text, 240);
  var posteriorLi = posterior > 0
    ? '<li>' + esc(frenchCount(posterior, "message")) + ' postérieur' + (posterior > 1 ? "s" : "") +
      ' (' + esc(frenchCount(posteriorUsers, "message", "messages")) + ' de vous) seront <strong>masqués</strong> dans la conversation ;</li>'
    : '<li><strong>aucun</strong> message postérieur - le message sera seulement renvoyé dans la saisie ;</li>';
  var body =
    '<div class="sayrhazi-modal-quote">« ' + esc(quote || "(message vide)") + ' »</div>' +
    '<p>Sayrhazi reviendra à ce message :</p>' +
    '<ul class="sayrhazi-modal-list">' +
      posteriorLi +
      '<li>les fichiers seront <strong>restaurés à l’état antérieur</strong> (snapshot OpenCode) ;</li>' +
      '<li>rien n’est <strong>supprimé</strong> tant que vous n’envoyez pas un nouveau message - vous pourrez <strong>annuler ce revert</strong> depuis le bandeau.</li>' +
    '</ul>' +
    '<p class="sayrhazi-modal-note">Attention : les fichiers modifiés par les autres agents entre-temps seront eux aussi restaurés.</p>';

  sayrhaziModal({
    icon: "↩",
    title: "Restaurer ce message",
    bodyHTML: body,
    cancelLabel: "Annuler",
    confirmLabel: "Restaurer ce message",
    onConfirm: function () { confirmRevert(anchorEl, text, messageId); }
  });
}

// Clic « Restaurer ce message » : le bandeau s'affiche immédiatement avec un
// spinner dans le bloc fichiers ; les diffs outils locaux ne sont conservés
// qu'en secours. L'aperçu serveur (revert+unrevert atomique, sans effet de
// bord) renvoie le diff réel d'OpenCode, qui remplit le bloc dès qu'il répond.
async function confirmRevert(anchorEl, text, messageId) {
  var sid = currentSessionId;
  console.log("[revert] confirmRevert appelé", { sessionId: sid || "(aucune)", messageId: messageId || "(sans id)" });
  if (!sid || !messageId) {
    console.log("[revert] arrêt - session ou message introuvable");
    appendChatMessage("system", "Revert impossible : session ou message introuvable.", nowTime());
    return;
  }
  var filesLocales = localDiffFiles(anchorEl);
  applyRevertVisual(anchorEl, text, messageId, filesLocales, true);

  // Recalcul complet depuis le serveur (aperçu atomique, aucun effet) :
  // couvre les modifications faites par bash/autres outils sans __diff___.
  // L'aperçu a le plus souvent déjà été lancé à l'ouverture de la modal :
  // il ne reste alors qu'à l'attendre.
  try {
    var preview = await getRevertPreview(sid, messageId);
    var diff = String(preview.diff || "");
    if (diff && pendingRevert && pendingRevert.messageId === messageId) {
      var previewFiles = parseRevertDiff(diff);
      var merged = {};
      previewFiles.forEach(function (f) { merged[f.filename] = f; });
      (Array.isArray(pendingRevert.diffFiles) ? pendingRevert.diffFiles : []).forEach(function (f) {
        if (!merged[f.filename]) merged[f.filename] = f;
      });
      pendingRevert.diff = diff;
      pendingRevert.diffFiles = Object.keys(merged).map(function (k) { return merged[k]; });
      writeRevertStash({ sessionId: sid, messageId: messageId, text: pendingRevert.text || "", suppressedIds: pendingRevert.suppressedIds, revertedUsers: pendingRevert.revertedUsers, diff: diff });
    }
    finishRevertFilesLoading();
  } catch (err) {
    console.error("[revert] aperçu impossible", err);
    finishRevertFilesLoading();
  }
}

// Fin du chargement du bloc fichiers : le diff réel d'OpenCode (ou l'estimé
// local en secours) remplace le spinner.
function finishRevertFilesLoading() {
  if (!pendingRevert) return;
  pendingRevert.filesLoading = false;
  updateRevertBanner();
}


// Modal B - « Annuler le revert » : restauration via l'unrevert natif.
function openUnrevertModal() {
  var users = pendingRevert && typeof pendingRevert.revertedUsers === "number"
    ? pendingRevert.revertedUsers : countRevertHiddenUsers();
  var hidden = pendingRevert && Array.isArray(pendingRevert.suppressedIds)
    ? pendingRevert.suppressedIds.length
    : document.querySelectorAll("#chat-conversation .revert-hidden").length;
  var body =
    '<p>Les <strong>' + esc(frenchCount(users, "message", "messages")) + ' reverted</strong> (' +
      esc(frenchCount(hidden, "message")) + ' masqué' + (hidden > 1 ? "s" : "") + ' au total) seront restaurés dans la conversation, et les fichiers reprendront l’état qu’ils avaient <strong>avant le revert</strong>.</p>' +
    '<p class="sayrhazi-modal-note sayrhazi-modal-note--info">Aucune perte n’a eu lieu : les messages reverted n’ont jamais été effacés, ils étaient seulement masqués.</p>';

  sayrhaziModal({
    icon: "↩",
    title: "Annuler le revert",
    bodyHTML: body,
    cancelLabel: "Retour",
    confirmLabel: "Annuler le revert",
    onConfirm: function () { confirmUnrevert(); }
  });
}

// Unrevert natif : restaure l'état d'avant le revert et affiche les messages.
async function confirmUnrevert() {
  var sid = currentSessionId;
  if (!sid) return;
  try {
    var resp = await fetch("/api/chat/session/" + encodeURIComponent(sid) + "/unrevert", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" }
    });
    var data = await resp.json().catch(function () { return {}; });
    if (!resp.ok || !data.ok) {
      appendChatMessage("system", "Annulation impossible : " + ((data && (data.message || data.error)) || "erreur " + resp.status), nowTime());
      return;
    }
  } catch (err) {
    console.error("Erreur unrevert:", err);
    appendChatMessage("system", "Erreur de connexion au serveur lors de l’annulation.", nowTime());
    return;
  }
  clearRevertVisual(false);
}

// Applique l'état visuel du revert : boundary + postérieurs masqués, la
// saisie est renvoyée au message (comme la TUI), le bandeau s'affiche.
// Appelé juste après la confirmation côté client ; la suite dépend de l'aperçu.
// filesLoading : le bandeau s'affiche tout de suite mais le bloc fichiers
// reste en spinner jusqu'à ce que l'aperçu serveur (diff réel d'OpenCode)
// ait répondu - les estimés locaux ne sont affichés qu'en secours.
function applyRevertVisual(anchorEl, text, messageId, diffFiles, filesLoading) {
  if (!anchorEl) { console.log("[revert] applyRevertVisual - ancre introuvable"); return; }
  var sessionId = currentSessionId;
  console.log("[revert] applyRevertVisual", { messageId, sessionId });
  // Frontière reculée : tenir compte de l'état déjà masqué pour fusionner
  // le compteur et la liste des ids (boundary plus ancien que le précédent).
  var previousIds = pendingRevert && Array.isArray(pendingRevert.suppressedIds) ? pendingRevert.suppressedIds : [];
  var previousUsers = pendingRevert && typeof pendingRevert.revertedUsers === "number" ? pendingRevert.revertedUsers : 0;
  var hiddenUsersBefore = countRevertHiddenUsers();
  var hiddenNotInDom = Math.max(0, previousUsers - hiddenUsersBefore);
  var suppressedIds = previousIds.slice();
  var node = anchorEl;
  while (node) {
    if (node.classList && node.classList.contains("chat-message")) {
      var id = node.dataset && node.dataset.messageId;
      if (!node.classList.contains("revert-hidden")) node.classList.add("revert-hidden");
      if (id && suppressedIds.indexOf(id) === -1) suppressedIds.push(id);
    }
    node = node.nextElementSibling;
  }
  var revertedUsers = countRevertHiddenUsers() + hiddenNotInDom;
  console.log("[revert] masqués", suppressedIds.length, "nœuds -", revertedUsers, "user message(s) reverted");
  console.log("[revert] état appliqué - bandeau affiché, saisie renvoyée au boundary");
  var files = Array.isArray(diffFiles) ? diffFiles.slice() : [];
  pendingRevert = {
    messageId: String(messageId || ""),
    sessionId: sessionId,
    text: String(text || ""),
    suppressedIds: suppressedIds,
    revertedUsers: revertedUsers,
    diff: "",
    diffFiles: files,
    filesLoading: !!filesLoading,
  };
  writeRevertStash({ sessionId: sessionId, messageId: pendingRevert.messageId, text: pendingRevert.text, suppressedIds: pendingRevert.suppressedIds, revertedUsers: pendingRevert.revertedUsers, diff: "" });
  // On ne supprime pas remoteMessages : le bouton ↩ sur un message plus
  // ancien doit pouvoir recompter les diffs des messages masqués (calcul local).
  var input = document.getElementById("chat-message-input");
  if (input) {
    input.value = pendingRevert.text;
    input.style.height = "";
    input.style.height = input.scrollHeight + "px";
    input.focus();
    renderMentionHighlight();
  }
  // Restaurer les attachments (images/items via « + ») du message reverté.
  var revertMsg = remoteMessages && remoteMessages[messageId] ? remoteMessages[messageId] : null;
  var revertItems = revertMsg && Array.isArray(revertMsg.items) ? revertMsg.items : (Array.isArray(anchorEl.__liveItems) ? anchorEl.__liveItems : []);
  var restored = [];
  revertItems.forEach(function (it) {
    if (it && (it.kind === "tool") && (String(it.tool || "").toUpperCase() === "FILE" || it.url || it.mime)) {
      var sp = String(it.source_path || "");
      var isMentionFile = sp && sp.indexOf("data:") !== 0 && sp.indexOf("http") !== 0;
      if (isMentionFile && !it.directory) return;
        restored.push({
          url: it.url,
          filename: it.file || it.filename || "fichier",
          mime: it.mime || "text/plain",
          size: it.size,
          directory: !!it.directory,
          source_path: it.source_path || "",
        });
    }
  });
  composerAttachments = restored;
  renderComposerAttachments();
  updateSendButtonAvailability();
  updateRevertBanner();
}

// Retire l'état visuel : commit = les nœuds masqués sont supprimés (la
// suppression effective côté OpenCode a lieu à l'envoi, cleanup natif) ;
// annulation = les nœuds masqués réapparaissent.
// Vide la saisie si elle contient toujours le brouillon renvoyé par le revert.
function clearComposerIfMatches(text) {
  if (!text) return;
  var input = document.getElementById("chat-message-input");
  if (!input) return;
  if (input.value === text) {
    input.value = "";
    input.style.height = "";
    input.style.height = input.scrollHeight + "px";
    updateSendButtonAvailability();
    renderMentionHighlight();
    closeAutocomplete();
  }
}

// Vidage complet de la saisie (bouton « Annuler le revert »).
function clearComposer() {
  var input = document.getElementById("chat-message-input");
  if (!input) return;
  input.value = "";
  input.style.height = "";
  input.style.height = input.scrollHeight + "px";
  renderMentionHighlight();
  closeAutocomplete();
  clearComposerAttachments();
  updateSendButtonAvailability();
}

function clearRevertVisual(commit) {
  clearRevertStash(currentSessionId);
  if (commit) {
    clearRevertHiddenNodes();
    if (pendingRevert && Array.isArray(pendingRevert.suppressedIds)) {
      pendingRevert.suppressedIds.forEach(function (id) { delete remoteMessages[id]; });
    }
  } else {
    var hidden = document.querySelectorAll("#chat-conversation .revert-hidden");
    if (pendingRevert && hidden.length === 0) {
      // Revert venu du rechargement (rien n'a jamais été rendu) : l'unrevert
      // côté serveur est fait, on recharge la discussion complète.
      var sid = currentSessionId;
      pendingRevert = null;
      updateRevertBanner();
      clearComposer();
      if (sid) loadSessionMessages(sid);
      return;
    }
    hidden.forEach(function (el) { el.classList.remove("revert-hidden"); });
    // Le message renvoyé de la saisie est replacé dans l'historique : on vide la saisie.
    clearComposer();
  }
  pendingRevert = null;
  updateRevertBanner();
}

function updateRevertBanner() {
  var banner = document.getElementById("revert-banner");
  var label = document.getElementById("revert-banner-text");
  var filesEl = document.getElementById("revert-banner-files");
  if (!banner || !label) return;
  if (!pendingRevert) {
    banner.classList.remove("visible");
    if (filesEl) { filesEl.innerHTML = ""; filesEl.hidden = true; }
    return;
  }
  var users = pendingRevert && typeof pendingRevert.revertedUsers === "number"
    ? pendingRevert.revertedUsers : 0;
  label.textContent = users <= 1 ? "1 message reverted" : users + " messages reverted";
  renderRevertBannerFiles(filesEl);
  banner.classList.add("visible");
}

// Flux SSE des événements de session : renommage natif du titre, création
// et suppression d'une discussion (par Sayrhazi ou depuis la TUI OpenCode).
function connectSessionEvents() {
  if (sessionEventSource !== null) return;
  try {
    sessionEventSource = new EventSource("/api/chat/session/event");
    // Reconnexion (serveur redémarré, réseau, onglet réveillé) : le flux ne
    // rejoue pas les événements manqués. On relit donc l'état réel de la
    // session - statut d'exécution et demandes en attente - pour aligner
    // l'interface sur la TUI OpenCode.
    sessionEventSource.onopen = function () {
      if (!currentSessionId) return;
      // Des événements ont pu être manqués pendant la coupure : le statut
      // relu est autoritaire, on ne garde pas le marqueur idle local.
      delete sessionIdleAt[currentSessionId];
      refreshRunningSessions();
      refreshPendingQuiet();
      if (currentView === "activity") loadActivity();
    };
    sessionEventSource.onmessage = function (e) {
      let data;
      try {
        data = JSON.parse(e.data);
      } catch (err) {
        return;
      }
      handleSessionEvent(data);
    };
    sessionEventSource.onerror = function () {
      disconnectSessionEvents();
      sessionEventRetry = setTimeout(function () {
        sessionEventRetry = null;
        connectSessionEvents();
      }, 3000);
    };
  } catch (err) {
    console.error("[SSE session] impossible de se connecter:", err);
  }
}

function disconnectSessionEvents() {
  if (sessionEventSource !== null) {
    try {
      sessionEventSource.close();
    } catch (e) {
      // ignore
    }
    sessionEventSource = null;
  }
  if (sessionEventRetry !== null) {
    clearTimeout(sessionEventRetry);
    sessionEventRetry = null;
  }
}

// Lit le statut d'exécution des sessions du projet (après rechargement ou
// changement d'agent) : l'indicateur « en cours » ne dépend plus du seul flux
// SSE de la discussion ouverte. Retourne true si le statut serveur est frais.
async function refreshRunningSessions() {
  try {
    const resp = await fetch("/api/chat/session-status");
    if (!resp.ok) return false;
    const data = await resp.json().catch(function () { return {}; });
    const statuses = (data && data.statuses) || {};
    runningSessions = {};
    Object.keys(statuses).forEach(function (sid) {
      const type = String((statuses[sid] || {}).type || "");
      // Une session déjà vue idle localement n'est pas rallumée par un
      // statut serveur en retard ; un vrai nouveau run émettra `busy`.
      if (type && type !== "idle" && !sessionIdleAt[sid]) runningSessions[sid] = type;
    });
    if (currentSessionId && selectedChatAgent) rememberSessionAgent(currentSessionId, selectedChatAgent);
    (chatSessions || []).forEach((s) => { if (s && s.session) rememberSessionAgent(s.session, selectedChatAgent); });
    // Session ouverte au repos : une question restée « en cours » dans les
    // données stockées (tour interrompu) ne doit pas garder son spinner.
    if (currentSessionId && !runningSessions[currentSessionId]) settleQuestionItems(currentSessionId);
    applyRunningStateToCurrent();
    syncSidebarManualRunning();
    return true;
  } catch (err) {
    return false; // silencieux : l'état connu reste affiché
  }
}

// Fin de tour : efface tous les marqueurs locaux pour que l'indicateur et le
// bouton stop disparaissent immédiatement, sans attendre un refresh.
function markSessionIdle(sessionId) {
  if (!sessionId) return;
  delete runningSessions[sessionId];
  sessionIdleAt[sessionId] = Date.now();
  workingSessions.delete(sessionId);
  sessionStreaming[sessionId] = false;
  syncSidebarManualRunning();
  workingSessions.delete(sessionId);
  if (sessionId === currentSessionId) {
    hideAgentWorkingIndicator();
    setSendButtonState("send");
    updateSendButtonAvailability();
  }
}

// Aligne l'indicateur « L'agent est en cours » et le bouton stop sur la
// discussion ouverte, en reconnectant son flux SSE si elle tourne encore.
function applyRunningStateToCurrent() {
  const sessionId = currentSessionId;
  if (!sessionId) return;
  const enCours = !!runningSessions[sessionId]
    || !!sessionStreaming[sessionId]
    || workingSessions.has(sessionId);
  if (enCours) {
    showAgentWorkingIndicator(sessionId);
    setSendButtonState("stop");
    sessionStreaming[sessionId] = true;
    if (sessionStreamSessionId !== sessionId) connectSessionStream(sessionId);
  } else {
    hideAgentWorkingIndicator();
    setSendButtonState("send");
    sessionStreaming[sessionId] = false;
  }
  syncSidebarManualRunning();
}

// Format des événements OpenCode 1.19 : {id, type, properties: {...}}.
function handleSessionEvent(data) {
  if (!data || !data.type) return;
  const props = data.properties || {};
  const info = props.info || {};
  const sessionId = props.sessionID || info.id || "";
  // Les services v2 publient les mêmes demandes avec un suffixe .v2 :
  // l'interface les traite exactement comme les événements v1.
  const type = String(data.type).replace(/^(permission|question)\.v2\./, "$1.");

  if (type === "session.updated") {
    // OpenCode renomme la discussion après le premier message (agent natif
    // `title`) : le nouveau titre arrive dans l'événement.
    if (sessionId && info.title && !isDefaultSessionTitle(info.title)) {
      updateChatSessionTitle(sessionId, info.title);
    }
    // Un revert peut être (dé)clenché hors de Sayrhazi (TUI OpenCode) : on
    // resynchronise l'état du bandeau en relisant /info ; en cas d'écart, on
    // recharge la discussion (messages filtrés par session.revert).
    // Ne jamais déclencher de rechargement global quand le serveur n'a pas
    // de revert : c'est l'aperçu Sayrhazi (revert+unrevert immédiats) qui
    // génère ces événements et le rechargement ferait clignoter l'écran.
    if (sessionId && sessionId === currentSessionId) {
      fetch("/api/chat/session/" + encodeURIComponent(sessionId) + "/info")
        .then(r => (r.ok ? r.json() : null))
        .catch(() => null)
        .then(d => {
          if (!d || sessionId !== currentSessionId) return;
          const has = !!(d.revert && d.revert.messageID);
          const local = !!pendingRevert;
          if (has && !local) loadSessionMessages(sessionId);
        });
    }
    return;
  }

  if (type === "session.deleted") {
    if (sessionId) {
      clearPendingRequests(sessionId);
      removeChatSession(sessionId);
    }
    return;
  }

  if (type === "session.status") {
    // Statut d'exécution global : alimente l'indicateur quel que soit l'agent
    // affiché, y compris pour un run lancé depuis un autre onglet ou la TUI.
    const status = props.status || {};
    const statusType = String(status.type || "");
    if (sessionId) {
      if (!statusType || statusType === "idle") {
        finishSessionTurn(sessionId);
      } else {
        runningSessions[sessionId] = statusType;
        delete sessionIdleAt[sessionId]; // nouveau run : il peut être réaffiché
        if (statusType === "retry") {
          if (sessionId === currentSessionId) {
            showAgentRetryBanner({ attempt: status.attempt, message: status.message, next: status.next });
          }
        }
        if (sessionId === currentSessionId) rememberSessionAgent(sessionId, selectedChatAgent);
        if (sessionId === currentSessionId) applyRunningStateToCurrent();
        syncSidebarManualRunning();
      }
    }
    scheduleActivityRefresh();
    return;
  }

  if (type === "session.idle") {
    // OpenCode signale la fin de tour : l'agent a fini de répondre.
    finishSessionTurn(sessionId);
    scheduleActivityRefresh();
    return;
  }

  if (type === "session.error") {
    // Erreur d'un tour (abort TUI, erreur fournisseur, défaut d'outil) :
    // l'indicateur et les demandes en attente doivent retomber comme en TUI.
    const err = normalizeSessionError(props.error);
    const sid = sessionId || currentSessionId;
    if (errorIsAbort(err)) finishSessionTurn(sid);
    else finishSessionTurn(sid, err);
    scheduleActivityRefresh();
    return;
  }

  if (type === "message.updated") {
    // Filet de sécurité quand session.error ou session.idle n'arrive pas :
    // un message assistant terminé porte completed et/ou error.
    const role = String(info.role || "");
    if (role === "assistant" || role === "agent") {
      const completed = (info.time || {}).completed;
      if (info.error) {
        const err = normalizeSessionError(info.error);
        const sid = sessionId || currentSessionId;
        if (errorIsAbort(err)) finishSessionTurn(sid);
        else finishSessionTurn(sid, err);
      } else if (completed) {
        settleQuestionItems(sessionId);
      }
    }
    return;
  }

  if (type === "session.created") {
    // Une session peut être créée ailleurs (TUI OpenCode) : on recharge la
    // liste pour rester à jour sans dupliquer les discussions. Seules les
    // sessions du projet courant concernent cette barre latérale.
    if (selectedChatAgent && isCurrentProjectSession(info)) {
      fetchChatSessions(selectedChatAgent);
    }
  }

  if (type === "permission.asked") {
    // La session courante doit accepter/refuser la permission de l'agent.
    if (sessionId && sessionId === currentSessionId) {
      openPermissionModal(normalizePermissionRequest(props));
    }
    scheduleActivityRefresh();
    return;
  }

  if (type === "question.asked") {
    // L'agent attend une ou plusieurs réponses de l'utilisateur.
    if (sessionId && sessionId === currentSessionId) {
      openQuestionBanner(props);
    }
    scheduleActivityRefresh();
    return;
  }

  if (type === "permission.replied") {
    const rid = props && (props.requestID || props.id);
    if (rid && pendingPermission && pendingPermission.request && pendingPermission.request.id === rid) {
      resolvedPermissionIds.add(String(rid));
      hidePermissionModal();
    }
    // OpenCode a pu résoudre d'autres demandes (reject global, always) :
    // la liste serveur fait foi.
    refreshPendingQuiet();
    scheduleActivityRefresh();
    return;
  }

  if (type === "question.replied") {
    const rid = props && (props.requestID || props.id);
    if (rid && pendingQuestion && pendingQuestion.requestID === rid) {
      resolvedQuestionIds.add(String(rid));
      pendingQuestion = null;
      renderQuestionBanner();
    }
    settleQuestionItems(sessionId || currentSessionId);
    refreshPendingQuiet();
    scheduleActivityRefresh();
    return;
  }

  if (type === "question.rejected") {
    const rid = props && (props.requestID || props.id);
    if (rid) resolvedQuestionIds.add(String(rid));
    // OpenCode termine le tour quand une question est refusée (l'outil
    // question échoue) : la session repasse idle, comme dans la TUI.
    finishSessionTurn(sessionId || currentSessionId);
    scheduleActivityRefresh();
    return;
  }
}

// Vrai si la session appartient au projet affiché (même répertoire).
function isCurrentProjectSession(info) {
  if (!info || !info.directory) return true;
  const root = String(window.__sayrhaziRoot || "").replace(/\\/g, "/");
  if (!root) return true;
  const dir = String(info.directory).replace(/\\/g, "/");
  return dir === root || dir.indexOf(root) === 0;
}

function isDefaultSessionTitle(title) {
  return /^(New session|Child session) - \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(String(title || "").trim());
}

// === Permission / Question : demandes de l'agent (modal et bandeau)
// ===
var pendingPermission = null;
var pendingQuestion = null;
// Demandes deja repondues/annulees : empeche une reponse en retard du serveur
// (ou une reponse SSE perdue) de rouvrir le meme bandeau en double.
var resolvedQuestionIds = new Set();
var resolvedPermissionIds = new Set();

// Permission v2 (action/resources/save/source) ramenee sur la forme v1
// (permission/patterns/always/tool) : meme affichage que la TUI.
function normalizePermissionRequest(req) {
  req = req || {};
  if (!req.permission && req.action) {
    var src = req.source || {};
    return {
      id: req.id,
      sessionID: req.sessionID,
      permission: String(req.action),
      patterns: Array.isArray(req.resources) ? req.resources : [],
      metadata: req.metadata || {},
      always: Array.isArray(req.save) ? req.save : (Array.isArray(req.resources) ? req.resources : []),
      tool: src.type === "tool" ? { messageID: src.messageID, callID: src.callID } : undefined,
    };
  }
  return req;
}

function permissionKind(req) {
  var meta = (req && req.metadata) || {};
  var m = function (k) { return typeof meta[k] === "string" ? meta[k] : ""; };
  var t = function (s, n) { n = n || 200; s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
  var p = req && req.permission;
  if (p === "edit") return { icon: "→", title: "Edit " + t(m("filepath") || "(fichier)") };
  if (p === "read") return { icon: "→", title: "Read " + t(m("filePath") || m("filepath")) };
  if (p === "list") return { icon: "→", title: "List " + t(m("path") || m("filepath")) };
  if (p === "glob") return { icon: "✱", title: "Glob " + t(m("pattern")) };
  if (p === "grep") return { icon: "✱", title: "Grep " + t(m("pattern")) };
  if (p === "bash") return { icon: "#", title: "Shell command" };
  if (p === "webfetch") return { icon: "%", title: "WebFetch " + t(m("url")) };
  if (p === "websearch") return { icon: "◈", title: "WebSearch " + t(m("query")) };
  if (p === "external_directory") return { icon: "←", title: "Accès répertoire externe" };
  if (p === "task") return { icon: "#", title: "Task " + t(m("subagent_type")) };
  if (p === "doom_loop") return { icon: "⟳", title: "Poursuivre après échecs répétés" };
  return { icon: "⚙", title: "Call tool " + (p || "?") };
}

function permissionChoiceBodyAndFooter(request) {
  var kind = permissionKind(request);
  var html = '<div class="perm-head"><span class="perm-icon">' + esc(kind.icon) + '</span>'
    + '<span class="perm-title">' + esc(kind.title) + '</span></div>';
  if (Array.isArray(request.patterns) && request.patterns.length) {
    html += '<div class="perm-section-title">Patterns</div>';
    html += '<ul class="perm-patterns">';
    request.patterns.forEach(function (p) { html += '<li>' + esc(p) + '</li>'; });
    html += '</ul>';
  }
  var footer =
    '<button type="button" class="sayrhazi-modal-btn sayrhazi-modal-btn-danger sayrhazi-modal-btn-wide" data-perm-action="reject">Rejeter</button>' +
    '<button type="button" class="sayrhazi-modal-btn sayrhazi-modal-btn-ghost" data-perm-action="always">Autoriser toujours</button>' +
    '<button type="button" class="sayrhazi-modal-btn sayrhazi-modal-btn-accent" data-perm-action="once">Autoriser une fois</button>';
  return { body: html, footer: footer };
}

function openPermissionModal(request) {
  if (!request || !request.id) return;
  if (pendingPermission && pendingPermission.request && pendingPermission.request.id === request.id) return;
  // Une seule demande affichée à la fois, comme la TUI : les suivantes
  // reviennent par refreshPendingQuiet après résolution de celle-ci.
  if (pendingPermission) return;
  var choice = permissionChoiceBodyAndFooter(request);
  pendingPermission = { request: request };
  sayrhaziModal({
    icon: "△",
    title: "Permission required",
    bodyHTML: choice.body,
    footerHTML: choice.footer,
  });
  wirePermissionModal();
}

function hidePermissionModal() {
  pendingPermission = null;
  var backdrop = document.getElementById("sayrhazi-modal-backdrop");
  if (backdrop) backdrop.remove();
}

function wirePermissionModal() {
  var backdrop = document.getElementById("sayrhazi-modal-backdrop");
  if (!backdrop) return;
  backdrop.addEventListener("click", function (e) {
    var t = e.target && e.target.closest ? e.target.closest("[data-perm-action]") : null;
    if (!t) return;
    var action = t.getAttribute("data-perm-action");
    if (action === "once") respondPermission("once", "");
    else if (action === "always") renderPermissionAlwaysStep();
    else if (action === "reject") renderPermissionRejectStep();
    else if (action === "back") {
      var choice = permissionChoiceBodyAndFooter(pendingPermission && pendingPermission.request);
      swapModalBodyAndFooter(choice.body, choice.footer);
    }
    else if (action === "confirm-always") respondPermission("always", "");
    else if (action === "confirm-reject") {
      var ta = document.getElementById("perm-reject-message");
      respondPermission("reject", ta ? ta.value.trim() : "");
    }
  });
}

function swapModalBodyAndFooter(bodyHTML, footerHTML) {
  var backdrop = document.getElementById("sayrhazi-modal-backdrop");
  if (!backdrop) return;
  var body = backdrop.querySelector(".sayrhazi-modal-body");
  var foot = backdrop.querySelector(".sayrhazi-modal-footer");
  if (body) body.innerHTML = bodyHTML;
  if (foot) foot.innerHTML = footerHTML;
}

function renderPermissionAlwaysStep() {
  if (!pendingPermission) return;
  var req = pendingPermission.request;
  var always = Array.isArray(req.always) ? req.always.filter(Boolean) : [];
  var html = '<div class="perm-sub-title"><span class="perm-icon">△</span><span>Autoriser toujours</span></div>'
    + '<p class="perm-sub-note">Sera autorisé jusqu’au redémarrage d’OpenCode :</p>'
    + '<ul class="perm-patterns perm-patterns--always">';
  if (always.length) {
    always.forEach(function (p) { html += '<li>' + esc(p) + '</li>'; });
  } else {
    html += '<li><i>(aucun pattern)</i></li>';
  }
  html += '</ul>';
  swapModalBodyAndFooter(html,
    '<button type="button" class="sayrhazi-modal-btn sayrhazi-modal-btn-ghost" data-perm-action="back">Annuler</button>'
    + '<button type="button" class="sayrhazi-modal-btn sayrhazi-modal-btn-accent" data-perm-action="confirm-always">Confirmer</button>');
}

function renderPermissionRejectStep() {
  if (!pendingPermission) return;
  var html = '<div class="perm-sub-title"><span class="perm-icon">✕</span><span>Rejeter l’action</span></div>'
    + '<p class="perm-sub-note">L’agent lira ce message pour se corriger :</p>'
    + '<textarea id="perm-reject-message" class="perm-reject-message" rows="4" placeholder="Pourquoi refuser ? (optionnel)" spellcheck="false" autofocus></textarea>';
  swapModalBodyAndFooter(html,
    '<button type="button" class="sayrhazi-modal-btn sayrhazi-modal-btn-ghost" data-perm-action="back">Annuler</button>'
    + '<button type="button" class="sayrhazi-modal-btn sayrhazi-modal-btn-danger" data-perm-action="confirm-reject">Rejeter</button>');
  var ta = document.getElementById("perm-reject-message");
  if (ta) ta.focus();
}

function respondPermission(reply, message) {
  if (!pendingPermission || !currentSessionId) return;
  var rid = pendingPermission.request && pendingPermission.request.id;
  if (!rid) return;
  var sid = currentSessionId;
  fetch("/api/chat/session/" + encodeURIComponent(sid) + "/permission/" + encodeURIComponent(rid) + "/reply", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ reply: reply, message: message || undefined })
  }).then(function (resp) {
    return resp.json().catch(function () { return {}; });
  }).then(function (data) {
    // Ne marque « résolue » que si le serveur a bien traité la réponse :
    // sinon refreshPendingQuiet rouvrira la demande encore en attente.
    if (data && data.ok) resolvedPermissionIds.add(String(rid));
    hidePermissionModal();
    // Un rejet résout toutes les permissions de la session et « always »
    // peut en résoudre d'autres : la liste serveur fait foi.
    refreshPendingQuiet();
    // Recharger l'info de la session (fire des throws si absent — silencieux)
    fetch("/api/chat/session/" + encodeURIComponent(sid) + "/info").catch(function () {});
  }).catch(function (err) {
    console.error("[permission] erreur", err);
    hidePermissionModal();
    refreshPendingQuiet();
  });
}


// Rafraîchit silencieusement les demandes en attente (permission/question) pour
// la discussion courante, afin qu'après un reload les modals/bandeaux reviennent.
async function refreshPendingQuiet() {
  if (!currentSessionId) return;
  try {
    var resp = await fetch("/api/chat/session/" + encodeURIComponent(currentSessionId) + "/pending");
    var data = await resp.json().catch(function () { return {}; });
    if (!data || !data.ok) return;
    var perms = (Array.isArray(data.permission) ? data.permission : [])
      .map(normalizePermissionRequest);
    var ques = Array.isArray(data.question) ? data.question : [];
    // Permission : la liste serveur est la source de vérité. Une modal
    // périmée (répondue/annulée dans la TUI) se ferme, la suivante s'ouvre.
    if (perms.length) {
      var pendingPermId = pendingPermission && pendingPermission.request && pendingPermission.request.id;
      var permStillPending = perms.some(function (p) { return p && p.id === pendingPermId; });
      if (!permStillPending) {
        if (pendingPermission) hidePermissionModal();
        var nextPerm = perms.filter(function (p) {
          return p && !resolvedPermissionIds.has(String(p.id));
        })[0];
        if (nextPerm) openPermissionModal(nextPerm);
      }
    } else if (pendingPermission) {
      hidePermissionModal();
    }
    // Question : même logique, avec un bandeau unique.
    if (ques.length) {
      var pendingQid = pendingQuestion && pendingQuestion.requestID;
      var quesStillPending = ques.some(function (q) { return questionRequestId(q) === pendingQid; });
      if (!quesStillPending) {
        pendingQuestion = null;
        var nextQ = ques.filter(function (q) {
          return !resolvedQuestionIds.has(questionRequestId(q));
        })[0];
        if (nextQ) openQuestionBanner(nextQ);
        else renderQuestionBanner();
      }
    } else if (pendingQuestion) {
      // Plus rien en attente cote serveur : le bandeau est perime (repondu
      // ailleurs, TUI, ou evenement SSE perdu).
      pendingQuestion = null;
      renderQuestionBanner();
    }
  } catch (err) {
    console.error("[pending] chargement silencieux impossible", err);
  }
}

function resetChatMessagePage(sessionId) {
  chatMessagePage = {
    sessionId: sessionId || "", hasMore: false, nextBefore: null,
    total: 0, loaded: 0, loadingOlder: false,
  };
}

// URL des messages : paginée par tours complets (option B), ou complète quand
// `turns` vaut 0 (mode revert).
function chatMessagesUrl(sessionId, before, turns) {
  var url = "/api/chat/session/" + encodeURIComponent(sessionId) + "/messages";
  var t = turns === undefined ? CHAT_TURNS_PER_PAGE : Number(turns);
  if (!t) return url;
  url += "?turns=" + t;
  url += "&limit=" + CHAT_MAX_MESSAGES_PER_PAGE;
  if (before !== null && before !== undefined && before !== "") {
    url += "&before=" + encodeURIComponent(String(before));
  }
  return url;
}

function chatLoadOlderLabel() {
  var remaining = Math.max(0, Number(chatMessagePage.total || 0) - Number(chatMessagePage.loaded || 0));
  return "------- Afficher les anciens messages" +
    (remaining ? " (" + remaining + " restants)" : "") + " -------";
}

// Ligne en tête de conversation : charge la page plus ancienne au clic.
function renderLoadOlderRow() {
  var conv = document.getElementById("chat-conversation");
  if (!conv) return;
  var btn = document.getElementById("chat-load-older");
  if (!chatMessagePage.hasMore) {
    if (btn) btn.remove();
    return;
  }
  if (!btn) {
    btn = document.createElement("button");
    btn.type = "button";
    btn.id = "chat-load-older";
    btn.className = "chat-load-older";
    btn.addEventListener("click", function () { loadOlderMessages(); });
    conv.insertBefore(btn, conv.firstChild);
  }
  btn.disabled = !!chatMessagePage.loadingOlder;
  btn.innerHTML = chatMessagePage.loadingOlder
    ? '<span class="chat-spinner" aria-hidden="true"></span> Chargement des anciens messages…'
    : esc(chatLoadOlderLabel());
}

// Ajoute une page plus ancienne en tête sans casser la position de lecture.
function prependMessages(messages) {
  var conv = document.getElementById("chat-conversation");
  if (!conv) return;
  var btn = document.getElementById("chat-load-older");
  var anchor = btn ? btn.nextSibling : conv.firstChild;
  var before = conv.children.length;
  messages.forEach(function (m) {
    if (!m) return;
    if (m.message_id) remoteMessages[m.message_id] = m;
    appendChatMessage(m.role, m.text, m.time, m.metrics_only, m.is_reasoning,
      m.message_id, m.is_tool, m.tool, m.file, m.old_content, m.new_content,
      m.diff_content, m.tool_content, m.duration, m.reasoning, m.tools, m.items,
      m.model, m.series_end, m.model_provider, m.tok_s);
  });
  var added = Array.prototype.slice.call(conv.children).slice(before);
  added.forEach(function (node) {
    node.remove();
    conv.insertBefore(node, anchor);
  });
  markLastAgentRow();
}

async function loadOlderMessages() {
  if (chatMessagePage.loadingOlder || !chatMessagePage.hasMore) return;
  var sid = chatMessagePage.sessionId;
  if (!sid || sid !== currentSessionId) return;
  chatMessagePage.loadingOlder = true;
  renderLoadOlderRow();
  var conv = document.getElementById("chat-conversation");
  var distanceFromBottom = conv ? conv.scrollHeight - conv.scrollTop : 0;
  var stick = chatStickToBottom;
  chatStickToBottom = false;
  try {
    var resp = await fetch(chatMessagesUrl(sid, chatMessagePage.nextBefore));
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    var data = await resp.json();
    if (sid !== currentSessionId) return;
    var page = (data.messages || []).slice().sort(function (a, b) {
      return Number(a.seq || 0) - Number(b.seq || 0);
    });
    chatMessagePage.hasMore = !!data.has_more;
    chatMessagePage.nextBefore = data.next_before != null ? data.next_before : null;
    chatMessagePage.total = Number(data.total || chatMessagePage.total) || chatMessagePage.total;
    chatMessagePage.loaded += page.length;
    prependMessages(page);
    if (conv) conv.scrollTop = conv.scrollHeight - distanceFromBottom;
  } catch (err) {
    console.error("Erreur chargement des anciens messages:", err);
  } finally {
    chatMessagePage.loadingOlder = false;
    chatStickToBottom = stick;
    renderLoadOlderRow();
  }
}

async function loadSessionMessages(sessionId, sessionTitle) {
  // Changer de discussion annule l'attente de la réponse en cours.
  stopAgentReplyWatch();
  disconnectSessionStream();
  // La saisie appartient à la discussion : ouvrir une autre discussion vide
  // la zone de texte (un brouillon renvoyé par un revert ailleurs ne suit
  // jamais). Un simple rechargement de la même discussion conserve la saisie.
  // Le bandeau d'erreur appartient à la discussion ouverte : on l'efface
  // avant le rechargement ; le rendu final le réaffiche le cas échéant via
  // info.error du dernier message agent.
  hideAgentErrorBanner();
  const switching = sessionId !== currentSessionId;
  if (switching && currentSessionId) stashComposerAttachments(currentSessionId);
  remoteMessages = {};
  currentSessionId = sessionId;
  resetChatMessagePage(sessionId);
  pendingRevert = null;
  updateRevertBanner();
  // L'indicateur « agent travaille » appartient à la discussion en cours :
  // il suit l'utilisateur seulement quand il y travaille.
  const workingStrip = document.getElementById("chat-agent-working");
  if (workingStrip) {
    const workingSession = workingStrip.dataset ? workingStrip.dataset.session : null;
    // Une session dont l'agent travaille encore montre l'indicateur même
    // si l'utilisateur vient de changer de discussion et revient.
    const isWorking = sessionStreaming[sessionId] || workingSessions.has(sessionId) || (workingSession && workingSession === sessionId);
    workingStrip.hidden = !isWorking;
    if (isWorking) {
      workingStrip.dataset.session = sessionId;
    }
  }
  if (switching) {
    // Un focus programme du chargement precedent ne doit pas survivre a ce
    // nouveau chargement (ni a l'envoi qui suit).
    cancelChatInputFocus();
    // Les demandes resolues appartenaient a la discussion quittee.
    resolvedQuestionIds.clear();
    resolvedPermissionIds.clear();
    // Quitter une discussion coupe le suivi des sous-agents ouverts ; il sera
    // reconnecté au retour, quand le bloc Task sera rendu de nouveau.
    if (typeof disconnectAllSubagentStreams === "function") disconnectAllSubagentStreams();
    const switchInput = document.getElementById("chat-message-input");
    if (switchInput) {
      switchInput.value = "";
      switchInput.style.height = "";
      switchInput.style.height = switchInput.scrollHeight + "px";
      renderMentionHighlight();
      closeAutocomplete();
    }
    restoreComposerAttachments(sessionId);
    selectedModel = readModelStash(sessionId);
    refreshComposerModel();
    updateSendButtonAvailability();
    applyRunningStateToCurrent();
    await refreshRunningSessions();
  }
  // Rouvrir (ou ouvrir) une discussion : on relit en bas (dernier message).
  chatStickToBottom = true;
  const conv = document.getElementById("chat-conversation");
  if (!conv) return;
  if (switching) conv.innerHTML = chatPlaceholder("Chargement de la session...", true);
  try {
    const infoData = await fetch("/api/chat/session/" + encodeURIComponent(sessionId) + "/info")
      .then(r => (r.ok ? r.json() : null))
      .catch(() => null);
    // En revert, on garde le chargement complet : la frontière et les messages
    // masqués doivent être connus. Sinon, on ouvre par pages de tours complets.
    const revertActive = !!(infoData && infoData.revert && infoData.revert.messageID);
    const response = await fetch(chatMessagesUrl(sessionId, null, revertActive ? 0 : undefined));
    if (!response.ok) throw new Error("Erreur HTTP " + response.status);
    const data = await response.json();
    const messages = (data.messages || []).slice();
    // Garantir l'ordre chronologique selon la sequence retournee par le backend
    messages.sort((a, b) => {
      const sa = Number(a.seq);
      const sb = Number(b.seq);
      if (Number.isFinite(sa) && Number.isFinite(sb)) return sa - sb;
      return 0;
    });
    chatMessagePage.hasMore = !revertActive && !!data.has_more;
    chatMessagePage.nextBefore = data.next_before != null ? data.next_before : null;
    chatMessagePage.total = Number(data.total || messages.length) || messages.length;
    chatMessagePage.loaded = messages.length;
    conv.innerHTML = "";

    // Revert en cours (session.revert != null) : seuls les messages
    // antérieurs au boundary sont affichés ; le boundary et les suivants
    // sont masqués côté GUI (ils restent dans SQLite jusqu'à l'envoi).
    const revertInfo = infoData && infoData.revert && infoData.revert.messageID ? infoData.revert : null;
    let boundaryIndex = -1;
    let stashPending = null;
    if (revertInfo) {
      for (let i = 0; i < messages.length; i++) {
        if (messages[i] && messages[i].message_id === revertInfo.messageID) { boundaryIndex = i; break; }
      }
    } else {
      // Le revert est posé côté OpenCode uniquement à l'envoi ; un revert
      // en cours local est restauré depuis le stash sessionStorage.
      const stash = readRevertStash(sessionId);
      if (stash && stash.sessionId === sessionId && stash.messageId) {
        for (let i = 0; i < messages.length; i++) {
          if (messages[i] && messages[i].message_id === stash.messageId) { boundaryIndex = i; stashPending = stash; break; }
        }
      }
    }
    const suppressed = [];
    let revertedUsers = 0;
    if (boundaryIndex >= 0) {
      for (let i = boundaryIndex; i < messages.length; i++) {
        const m = messages[i];
        if (m && m.message_id) suppressed.push(m.message_id);
        if (m && m.role === "user") revertedUsers += 1;
      }
    }
    const toRender = boundaryIndex >= 0 ? messages.slice(0, boundaryIndex) : messages;

    if (messages.length === 0) {
      conv.innerHTML = '<div class="chat-empty">Aucun message dans cette session.</div>';
    } else if (toRender.length === 0 && (revertInfo || stashPending)) {
      conv.innerHTML = '<div class="chat-empty">La conversation sera renvoyée à son point de départ - écrivez un nouveau message pour valider le revert.</div>';
    } else {
      // Garder les messages en mémoire : le flux SSE /api/chat/stream les
      // remplace en place sans recharger toute la discussion.
      remoteMessages = {};
      toRender.forEach(m => { if (m && m.message_id) remoteMessages[m.message_id] = m; });
      toRender.forEach(m => appendChatMessage(m.role, m.text, m.time, m.metrics_only, m.is_reasoning, m.message_id, m.is_tool, m.tool, m.file, m.old_content, m.new_content, m.diff_content, m.tool_content, m.duration, m.reasoning, m.tools, m.items, m.model, m.series_end, m.model_provider, m.tok_s));
      // Redérouler les erreurs intermediaires (RetryPart) n'est pas utile
      // après rechargement ; seule l'erreur finale du tour (info.error) ré-affiche
      // le bandeau rouge.
      for (let i = toRender.length - 1; i >= 0; i--) {
        var mm = toRender[i];
        if (mm && mm.role === "agent") {
          if (mm.error) showAgentFinalBanner(mm.error);
          break;
        }
      }
    }
    if (boundaryIndex >= 0) {
      // La saisie est renvoyée au message du boundary (comme la TUI) ; si
      // l'utilisateur avait commencé à l'éditer avant un rechargement, le
      // stash sessionStorage prime.
      const boundaryMsg = messages[boundaryIndex];
      const stash = stashPending || readRevertStash(sessionId);
      const boundaryId = revertInfo ? revertInfo.messageID : stash.messageId;
      const draft = stash && stash.sessionId === sessionId && stash.messageId === boundaryId && typeof stash.text === "string"
        ? stash.text
        : (boundaryMsg && boundaryMsg.text) || "";
      const diff = revertInfo ? String(revertInfo.diff || "") : String(stash.diff || "");
      // Fichiers concernés : même sans texte diff complet, on les extrait des
      // outils edit/write/patch des messages chargés - rendu instantané.
      let diffFiles = parseRevertDiff(diff);
      if (!diffFiles.length) diffFiles = diffFilesFromMessages(messages, boundaryIndex);
      pendingRevert = {
        messageId: boundaryId,
        sessionId: sessionId,
        text: draft,
        suppressedIds: suppressed,
        revertedUsers: revertedUsers,
        diff: diff,
        diffFiles: diffFiles,
      };
      const input = document.getElementById("chat-message-input");
      if (input) {
        input.value = draft;
        input.style.height = "";
        input.style.height = input.scrollHeight + "px";
        renderMentionHighlight();
      }
      // Restaurer les attachments du message reverté.
      var restoredAttach = [];
      var bItems = boundaryMsg && Array.isArray(boundaryMsg.items) ? boundaryMsg.items : [];
      bItems.forEach(function (it) {
        if (it && (it.kind === "tool") && (String(it.tool || "").toUpperCase() === "FILE" || it.url || it.mime)) {
          var sp = String(it.source_path || "");
          var isMentionFile = sp && sp.indexOf("data:") !== 0 && sp.indexOf("http") !== 0;
          if (isMentionFile && !it.directory) return;
          restoredAttach.push({
            url: it.url,
            filename: it.file || it.filename || "fichier",
            mime: it.mime || "text/plain",
            size: it.size,
            directory: !!it.directory,
            source_path: it.source_path || "",
          });
        }
      });
      composerAttachments = restoredAttach;
      renderComposerAttachments();
      updateSendButtonAvailability();
    } else {
      pendingRevert = null;
      // Stash devenu obsolète (commit fait ailleurs depuis) : nettoyage -
      // uniquement celui de CETTE discussion ; une autre discussion en revert
      // en cours ne perd pas son stash.
      clearRevertStash(sessionId);
    }
    updateRevertBanner();
    updateChatHeaderTitle();
    refreshPendingQuiet();
    // Indicateur circulaire d'usage du contexte.
    refreshUsageRing(sessionId);
    // Si l'agent répond encore (dernier message assistant sans `completed`), on
    // rétablit l'indicateur et le bouton ■. L'événement session.idle stoppera
    // tout automatiquement.
    const latestAgent = (function () {
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i] && messages[i].role === "agent") return messages[i];
      }
      return null;
    })();
    // Si le dernier message agent est terminé (completed truthy), l'agent a
    // fini — même si workingSessions le contenait encore (idle manqué pendant
    // l'absence).
    const agentHasCompleted = !!(latestAgent && latestAgent.completed);
    if (agentHasCompleted) {
      workingSessions.delete(sessionId);
      sessionStreaming[sessionId] = false;
    }
    // Le statut OpenCode est la source de vérité (comme la TUI) : un dernier
    // message incomplet ne suffit pas à afficher « en cours ». Après un abort
    // TUI, le message peut rester sans `completed` alors que la session est
    // idle - l'indicateur et le stop doivent disparaître.
    const sessionStatusFresh = await refreshRunningSessions();
    if (sessionStatusFresh && !runningSessions[sessionId]) {
      workingSessions.delete(sessionId);
      sessionStreaming[sessionId] = false;
    }
    const sessionIsWorking = !agentHasCompleted && (
      !!runningSessions[sessionId] ||
      !!sessionStreaming[sessionId] ||
      workingSessions.has(sessionId) ||
      (!sessionStatusFresh && latestAgent && !latestAgent.completed)
    );
    if (sessionIsWorking) {
      setSendButtonState("stop");
      // Au rechargement : l'agent travaille encore - le bouton stop
      // accompagne depuis l'arrivée SSE.
      showAgentWorkingIndicator(sessionId);
      connectSessionStream(sessionId);
      // Le SSE ne renseigne pas sur le type de phase interne ; on laisse le
      // bouton grisé jusqu'à réception d'événements agent réels.
      var chatBtn = document.getElementById("chat-send-btn");
      if (chatBtn) chatBtn.disabled = true;
    } else {
      setSendButtonState("send");
      hideAgentWorkingIndicator();
      if (sessionStreaming[sessionId]) {
        delete sessionStreaming[sessionId];
      }
      if (workingSessions.has(sessionId)) {
        workingSessions.delete(sessionId);
      }
      // Tour terminé/interrompu : les questions stockées « en cours » ne
      // doivent pas ressusciter un spinner au rechargement.
      settleQuestionItems(sessionId);
    }
    // Foot Interrompu sur le dernier bloc agent si session aborted
    injectInterruptionFooter(sessionId);
    document.querySelectorAll(".chat-session-item").forEach(el => {
      el.classList.toggle("active", el.dataset.sessionId === sessionId);
    });
    renderLoadOlderRow();
    scrollChatToBottom();
    // Ouverture d'une autre discussion (spinner retire) ou rien n'a le focus :
    // le curseur attend dans la saisie. Un rechargement de la meme discussion
    // pendant la frappe ne deplace pas le caret.
    if (switching || !document.activeElement || document.activeElement === document.body) {
      focusChatInputAfterOpen();
    }
    // Le flux SSE /api/chat/stream est ouvert lors d'un envoi (sendChatMessage),
    // pas ici (sauf agent encore en cours de réponse).
  } catch (err) {
    console.error("Erreur chargement messages session:", err);
    pendingRevert = null;
    updateRevertBanner();
    updateChatHeaderTitle();
    conv.innerHTML = '<div class="chat-empty">Erreur de chargement des messages de la session.</div>';
  }
}

async function startNewSession() {
  if (!selectedChatAgent) return;
  try {
    // Création native : c'est OpenCode qui crée la session (vrai sessionID)
    // et qui renomme la discussion après le premier message.
    const response = await fetch("/api/chat/session", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ agent: selectedChatAgent })
    });
    if (!response.ok) throw new Error("Erreur HTTP " + response.status);
    const data = await response.json();
    if (data.ok && data.session_id) {
      stashComposerAttachments(currentSessionId);
      currentSessionId = data.session_id;
      selectedModel = null;
      refreshComposerModel();
      resetChatMessagePage(currentSessionId);
      updateUsageRing(0);
      pendingRevert = null;
      composerAttachments = [];
      composerAttachmentsBySession[currentSessionId] = [];
      renderComposerAttachments();
      const newSessionInput = document.getElementById("chat-message-input");
      if (newSessionInput) { newSessionInput.value = ""; newSessionInput.style.height = ""; }
      updateSendButtonAvailability();
      updateRevertBanner();
      updateChatHeaderTitle();
      await fetchChatSessions(selectedChatAgent);
      updateChatHeaderTitle();
      const conv = document.getElementById("chat-conversation");
      if (conv) {
        conv.innerHTML = '<div class="chat-empty">Nouvelle session prête. Écrivez votre premier message.</div>';
      }
      const input = document.getElementById("chat-message-input");
      if (input) focusChatInputAfterOpen();
    } else {
      showChatErrorModal("Création impossible", "Impossible de créer une session : " + (data.message || "inconnue"));
    }
  } catch (err) {
    console.error("Erreur création session:", err);
    showChatErrorModal("Création impossible", "Erreur de connexion au serveur.");
  }
}

async function abortAgent() {
  if (!currentSessionId) return;
  var sid = currentSessionId;
  // On coupe localement l'indicateur, le stop, le flux SSE et les demandes
  // en attente tout de suite, sans attendre l'événement session.error/idle.
  finishSessionTurn(sid);
  hideAgentErrorBanner();
  try {
    const resp = await fetch("/api/chat/session/" + encodeURIComponent(sid) + "/abort", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({})
    });
    const data = await resp.json().catch(function () { return {}; });
    if (!resp.ok || !data.ok) {
      const msg = (data && (data.message || data.error)) || "erreur " + resp.status;
      console.warn("abort refusée:", msg);
      return;
    }
    // Foot ▣ {agent} · {model} · Interrompu affiché au prochain render
    try { sessionStorage.setItem("sayrhazi.abortedAt." + sid, String(Date.now())); } catch (e) { /* ignore */ }
    // On recharge pour finaliser la vue.
    if (sid === currentSessionId) loadSessionMessages(sid);
  } catch (err) {
    console.error("abort refusée:", err);
  }
}

// Ajoute « Interrompu » comme pied au dernier bloc agent s'il n'en a pas.
// Lit le marqueur sessionStorage posé par abortAgent().
function injectInterruptionFooter(sessionId) {
  var stamp = 0;
  try { stamp = parseInt(sessionStorage.getItem("sayrhazi.abortedAt." + sessionId) || "0", 10); } catch (e) { return; }
  if (!stamp) return;
  var agentLabel = (selectedChatAgent ? getAgentDisplayName(selectedChatAgent) : "Agent");
  var modelLabel = "";
  var cm = composerModel();
  if (cm) {
    modelLabel = cm.name || formatModelLabel(cm.providerID + "/" + cm.modelID);
  }
  var conv = document.getElementById("chat-conversation");
  if (!conv) return;
  var blocks = conv.querySelectorAll(".chat-message.agent");
  var last = blocks && blocks.length ? blocks[blocks.length - 1] : null;
  var text = "▣ " + agentLabel + " · " + (modelLabel ? modelLabel + " · " : "") + "Interrompu";
  if (last) {
    var foot = last.querySelector(".agent-block-foot");
    if (foot) {
      // Pied existant (modèle · durée · tok/s) : ajouter « · Interrompu » en fin.
      var current = String(foot.textContent || "");
      if (current.indexOf("Interrompu") < 0) foot.textContent = current + " · Interrompu";
    } else {
      var wrapper = document.createElement("div");
      wrapper.className = "agent-block-foot";
      wrapper.textContent = text;
      last.appendChild(wrapper);
    }
    return;
  }
  // Aucun bloc agent : on ajoute un bloc minimal avec le pied seul.
  var div = document.createElement("div");
  div.className = "chat-message agent";
  var standaloneFoot = document.createElement("div");
  standaloneFoot.className = "agent-block-foot";
  standaloneFoot.textContent = text;
  div.appendChild(standaloneFoot);
  conv.appendChild(div);
  scrollChatToBottom();
}

function buildAttachmentsForSend(attachments) {
  var list = Array.isArray(attachments) ? attachments : [];
  return list.map(function (a) {
    var filename = a.filename || a.file || "fichier";
    var mention = "@" + filename;
    var out = {
      filename: filename,
      mention: mention,
      directory: !!a.directory
    };
    if (a.url) out.url = a.url;
    if (a.mime) out.mime = a.mime;
    if (a.path) out.path = a.path;
    if (a.source_path) out.source_path = a.source_path;
    return out;
  }).filter(function (a) {
    return !!(a.url || a.path || a.source_path);
  });
}

async function sendChatMessage() {
  const input = document.getElementById("chat-message-input");
  const text = (input.value || "").trim();
  const hasAttachments = Array.isArray(composerAttachments) && composerAttachments.length > 0;
  if ((!text && !hasAttachments) || !selectedChatAgent) return;

  // Le bandeau d'erreur définitive disparaît dès qu'on renvoie un message.
  hideAgentErrorBanner();

  // Si aucune session n'est ouverte, en créer une d'abord
  if (!currentSessionId) {
    await startNewSession();
    if (!currentSessionId) return;
  }

  // Désactiver l'input pendant l'attente
  input.disabled = true;
  const btn = document.getElementById("chat-send-btn");
  if (btn) btn.disabled = true;

  // Afficher le message utilisateur immédiatement. Les mentions et pièces
  // jointes restent des références textuelles (@fichier) : on n'insère
  // jamais le contenu de l'item dans la bulle, ni dans le message envoyé.
  var liveText = text;
  var liveItems = (Array.isArray(composerAttachments) ? composerAttachments : []).map(function (a) {
    var filename = a.filename || a.file || "fichier";
    return {
      kind: "tool",
      tool: "FILE",
      file: filename,
      filename: filename,
      directory: !!a.directory,
      size: a.size,
      // URL et mime conserves : l'image s'affiche des l'envoi, sans refresh.
      url: a.url,
      mime: a.mime
    };
  });
  appendChatMessage("user", liveText, nowTime(), false, false, null, false, null, null, null, null, null, null, null, null, null, liveItems);
  // Envoi en cours : le focus programme du chargement de session est annule
  // immediatement, il ne doit plus se declencher apres coup.
  cancelChatInputFocus();
  lastQuotaModalKey = ""; // un nouveau tour peut redemander le modal quota
  input.value = "";
  input.style.height = "";
  updateSendButtonAvailability();
  renderMentionHighlight();
  closeAutocomplete();
  scrollChatToBottom();

  // Si un revert est en attente, il n'est posé côté OpenCode qu'à cet instant :
  // la restauration des fichiers et la suppression des messages reverted se
  // produisent dans le même envoi (cleanup natif au moment du prompt).
  if (pendingRevert && pendingRevert.messageId) {
    try {
      var rresp = await fetch("/api/chat/session/" + encodeURIComponent(currentSessionId) + "/revert", {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ messageID: pendingRevert.messageId })
      });
      var rdata = await rresp.json().catch(function () { return {}; });
      if (!rresp.ok || !rdata.ok) {
        console.error("[revert] envoi du revert refusé par OpenCode", rresp.status, rdata);
        appendChatMessage("system", "Revert impossible : " + ((rdata && (rdata.message || rdata.error)) || "erreur " + rresp.status), nowTime());
        setSendButtonState("send");
        input.disabled = false;
        if (btn) btn.disabled = false;
        return;
      }
    } catch (err) {
      console.error("[revert] erreur lors de l'envoi du revert", err);
      appendChatMessage("system", "Erreur de connexion au serveur lors du revert.", nowTime());
      setSendButtonState("send");
      input.disabled = false;
      if (btn) btn.disabled = false;
      return;
    }
  }

  // La fiche a pu changer depuis l'ouverture : relire le modèle avant
  // d'envoyer pour que le box affiche la valeur à jour. Un choix explicite
  // du box reste prioritaire : c'est le modèle que l'utilisateur voit.
  await refreshComposerModel({ keepSelection: true });

  try {
    // Le changement de modèle de session est peut-être encore en vol : on
    // l'attend pour que la session et le prompt portent le même modèle.
    if (pendingModelPersist) {
      try { await pendingModelPersist; } catch (e) { /* déjà journalisé */ }
      pendingModelPersist = null;
    }
    var modelForSend = composerModelForSend();
    // Aucun contenu de fichier/dossier n'est inséré dans la bulle : les
    // pièces jointes sont des références ; le contenu reste filtré.
    var attachmentsForSend = buildAttachmentsForSend(composerAttachments);
    composerAttachments = [];
    renderComposerAttachments();
    var payload = { message: liveText, agent: selectedChatAgent };
    if (attachmentsForSend.length) payload.attachments = attachmentsForSend;
    if (modelForSend) {
      payload.model = { providerID: modelForSend.providerID, modelID: modelForSend.modelID };
      if (modelForSend.variant) payload.variant = modelForSend.variant;
    }
    const response = await fetch("/api/chat/session/" + encodeURIComponent(currentSessionId) + "/prompt_async", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload)
    });
    const data = await response.json().catch(() => ({ ok: false, message: "Réponse invalide" }));

    if (response.ok && data.ok) {
      // Marquer la session comme « agent en cours » pour que le retour sur
      // cette discussion affiche l'indicateur et le bouton Stop.
      if (currentSessionId) {
        workingSessions.add(currentSessionId);
        sessionStreaming[currentSessionId] = true;
        rememberSessionAgent(currentSessionId, selectedChatAgent);
        syncSidebarManualRunning();
      }
      setSendButtonState("stop");
      if (btn) btn.disabled = true;
      // Un envoi avec un revert en attente valide définitivement le revert
      // (cleanup côté OpenCode dans prompt_async) : la GUI supprime alors
      // les nœuds masqués au lieu de les réafficher.
      if (pendingRevert) clearRevertVisual(true);
      try { sessionStorage.removeItem("sayrhazi.abortedAt." + currentSessionId); } catch (e) { /* ignore */ }
      const indicator = showAgentWorkingIndicator(currentSessionId);
      // Fluid SSE : met à jour les parts dès leur réception pendant que
      // l'agent répond. Le rechargement complet se fait à l'arrivée de
      // l'événement session.idle (pied natif + alignement).
      connectSessionStream(currentSessionId);
      // Rafraîchir l'indicateur d'usage après l'envoi.
      refreshUsageRing(currentSessionId);
    } else {
      setSendButtonState("send");
      var attachCode = data && data.code ? String(data.code) : "";
      if (attachCode.indexOf("ATTACH_") === 0) {
        showMentionWarning((data && data.message) || "pièce jointe refusée");
      } else {
        appendChatMessage("system", "Erreur : " + ((data && (data.message || data.error)) || "inconnue"), nowTime());
      }
    }
  } catch (err) {
    setSendButtonState("send");
    console.error("Erreur envoi chat:", err);
    appendChatMessage("system", "Erreur de connexion au serveur.", nowTime());
  } finally {
    input.disabled = false;
    updateSendButtonAvailability();
    input.focus();
    scrollChatToBottom();

    // Réinitialiser la hauteur du textarea
    if (input.tagName === "TEXTAREA") {
      input.style.height = "";
      input.style.height = input.scrollHeight + "px";
    }
  }
}

function getToolColor(toolName, toolText) {
  if (!toolName) return "#94a3b8";
  var key = toolName.charAt(0).toUpperCase() + toolName.slice(1).toLowerCase();
  const colors = {
    Read: "#3B82F6",
    Edit: "#F97316",
    Write: "#22C55E",
    Grep: "#A855F7",
    Glob: "#EAB308",
    Bash: "#71717A",
    List: "#06B6D4",
    Patch: "#EA580C",
    LSP: "#38BDF8",
  };
  var color = colors[key] || "#94a3b8";
  // Outils Playwright (Playwright_browser_navigate, ...) : couleur dediee
  if (toolName.toLowerCase().indexOf("playwright") === 0) {
    color = "#8B5CF6";
  }
  // Si l'outil a échoué, forcer le rouge du badge (même comportement que la TUI OpenCode)
  if (toolText && isToolFailed(toolText)) {
    color = "#EF4444";
  }
  return color;
}

// Détecte si un outil a échoué à partir de son texte brut (repr Python d'OpenCode).
function isToolFailed(text) {
  if (!text) return false;
  var t = text.toLowerCase();
  if (t.includes("could not find oldstring")) return true;
  if (t.includes("oldstring not found")) return true;
  if (t.includes("edit failed")) return true;
  if (t.includes("patch failed")) return true;
  if (t.includes("write failed")) return true;
  if (t.includes("read failed")) return true;
  if (t.includes("grep failed")) return true;
  if (t.includes("bash failed")) return true;
  if (t.includes("lsp failed")) return true;
  if (t.includes("glob failed")) return true;
  if (t.includes("list failed")) return true;
  if (t.includes("'status': 'error'") || t.includes('"status": "error"')) return true;
  if (t.includes("'status': 'failed'") || t.includes('"status": "failed"')) return true;
  return false;
}

// Extrait le message d'erreur du champ 'error' du repr Python (OpenCode outil en échec).
function extractToolError(text) {
  if (!text) return "";
  // Cherche 'error': '...' (repr Python) ou "error": "..." (JSON)
  var m = text.match(/'error':\s*'((?:[^'\\]|\\.)*)'/);
  if (m) {
    return m[1].replace(/\\'/g, "'").replace(/\\\\/g, "\\");
  }
  m = text.match(/"error":\s*"((?:[^"\\]|\\.)*)"/);
  if (m) {
    return m[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return "";
}

// Wrappe un bloc d'outil dans un conteneur avec erreur déroulable (garde uniquement le badge + fichier).
function wrapToolError(div, rawText) {
  if (!isToolFailed(rawText || "")) return div;
  var errorText = extractToolError(rawText || "");
  if (!errorText) return div;

  // Récupère le HTML du header existant (badge + fichier) quelque soit la structure
  var headerEl = div.querySelector(".tool-header")
    || div.querySelector(".split-header")
    || div.querySelector(".tool-simple")
    || (/\btool-simple\b/.test(div.className || "") ? div : null)
    || div.children[0];
  if (!headerEl) return div;
  var headerHtml = headerEl.innerHTML;

  // Reconstruit le div : seulement badge + fichier dans un header cliquable, puis l'erreur
  div.innerHTML = "";

  var header = document.createElement("div");
  header.className = "tool-header tool-header-error";
  header.style.cursor = "pointer";
  header.title = "Afficher / masquer l'erreur";
  header.innerHTML = headerHtml;

  var content = document.createElement("div");
  content.className = "tool-error-content";
  content.style.display = "none";
  content.innerHTML = '<div style="white-space:pre-wrap; font-family:Fira Code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; color:#ef4444;   margin-top:0.4rem;">' + esc(errorText) + '</div>';

  div.appendChild(header);
  div.appendChild(content);

  header.addEventListener("click", (e) => {
    e.stopPropagation();
    var isOpen = content.style.display === "block";
    content.style.display = isOpen ? "none" : "block";
  });

  return div;
}

function detectToolsInText(text) {
  if (!text) return [];
  var tools = [];
  var simplified = text.replace(/[ \t]+/g, " ");
  // Cherche les motifs → Read, ? Edit, → Write, ? Patch n'importe où dans le texte
  var regex = /([→?])\s*(Read|Edit|Write|Patch)\s+([^\r\n]*?)(?=\s*(?:[→?]\s*(?:Read|Edit|Write|Patch)|$))/gi;
  var match;
  while ((match = regex.exec(simplified)) !== null) {
    var arrow = match[1];
    var toolName = match[2].charAt(0).toUpperCase() + match[2].slice(1).toLowerCase();
    var filePath = match[3].trim();
    if (filePath) {
      tools.push({
        tool: toolName,
        file: filePath,
        isDiff: (toolName === "Edit" || toolName === "Write" || toolName === "Patch")
      });
    }
  }
  return tools;
}

function extractFilePathFromText(text) {
  if (!text) return "";
  // 1. Clé structurée : filePath / file_path / path / filename entre quotes
  var m = text.match(/(?:filePath|file_path|path|filename)['"]?\s*:\s*['"]([^'"]+)['"]/i);
  if (m && (/[\\/]/.test(m[1]) || /^\./.test(m[1]))) return m[1];
  // 2. Chemin absolu : disque Windows C:\..., racine Unix /..., ou ./ ...
  m = text.match(/([A-Za-z]:\\[^\s'"]+|\/[^\s'"]+|\.[\\/][^\s'"]+)/);
  if (m && /[\\/]/.test(m[1])) return m[1];
  return "";
}

function extractDiffFromText(text) {
  if (!text) return "";
  // Le texte brut contient un JSON Python repr avec 'diff': "..." ou 'patch': "...".
  // Extraire la valeur du premier champ trouvé.
  var m = text.match(/'diff':\s*"([\s\S]*?)",\s*'filediff'/);
  if (!m) m = text.match(/'diff':\s*"([\s\S]*?)",\s*'additions'/);
  if (!m) m = text.match(/'patch':\s*"([\s\S]*?)",\s*'additions'/);
  if (!m) m = text.match(/'patch':\s*"([\s\S]*?)",\s*'filediff'/);
  if (!m) return "";
  var diff = m[1];
  // Nettoyer les séquences d'échappement du repr Python
  diff = diff.replace(/\\n/g, "\n");
  diff = diff.replace(/\\'/g, "'");
  diff = diff.replace(/\\"/g, '"');
  diff = diff.replace(/\\\\/g, "\\");
  return diff;
}

// Extraire le 'content' d'un appel Write depuis un JSON Python repr.
function extractContentFromText(text) {
  if (!text) return "";
  // Gère les séquences échappées (\' \\ \" \n ...) dans le repr Python.
  // Le content peut être entre guillemets simples (souvent sans apostrophe)
  // ou guillemets doubles (souvent avec apostrophe, ex: d\'Ali).
  var m = text.match(/'content':\s*"((?:[^"\\]|\\.)*)",\s*'filePath'/);
  if (!m) m = text.match(/'content':\s*'((?:[^'\\]|\\.)*)',\s*'filePath'/);
  if (!m) m = text.match(/'content':\s*"((?:[^"\\]|\\.)*)",\s*'output'/);
  if (!m) m = text.match(/'content':\s*'((?:[^'\\]|\\.)*)',\s*'output'/);
  if (!m) return "";
  var content = m[1];
  content = content.replace(/\\n/g, "\n");
  content = content.replace(/\\'/g, "'");
  content = content.replace(/\\"/g, '"');
  content = content.replace(/\\\\/g, "\\");
  return content;
}

function renderDetectedTools(tools, rawText) {
  var html = "";
  for (var i = 0; i < tools.length; i++) {
    var t = tools[i];
    if (t.isDiff) {
      // Pour les détections inline (→ Write, ? Edit, → Patch) dans un message agent,
      // le texte brut peut contenir plusieurs outils : on ne peut pas associer
      // fiablement le 'content' à chaque outil. On affiche juste badge + fichier.
      // Le contenu s'affichera via renderSplitDiff quand newContent est disponible.
      html += renderToolSimple(t.tool, t.file);
    } else {
      html += renderToolSimple(t.tool, t.file);
    }
  }
  return html;
}

function renderToolSimple(tool, file, toolContent, todos, params, running) {
  file = toRelativePath(file || "");
  var color = getToolColor(tool);
  var fileHtml = file ? '<span class="tool-file" style="color:' + color + ';">' + esc(file) + '</span>' : '';
  // Parametres d'appel (read [limit=40, offset=30], grep [pattern=...])
  var paramsHtml = params ? '<span class="tool-params">[' + esc(params) + ']</span>' : '';
  var runningHtml = running ? '<span class="chat-spinner tool-spinner" aria-hidden="true"></span>' : '';

  // Badge lisible pour les outils composes (Playwright_browser_navigate, ...)
  var badgeLabel = tool;
  var subLabel = "";
  if (tool && tool.toLowerCase().indexOf("playwright_") === 0) {
    badgeLabel = "Playwright";
    subLabel = tool.slice("Playwright_".length).replace(/^browser_/, "").replace(/_/g, " ");
  }
  var subHtml = subLabel ? '<span class="tool-sub">' + esc(subLabel) + '</span>' : '';

  // Liste de todos : rendu dedie (marqueurs colores)
  if (todos && todos.length) {
    return '<div class="tool-simple tool-simple-stacked">' +
      runningHtml +
      '<span class="tool-badge" style="background:' + color + ';">Todo</span>' +
      '<div class="tool-content-wrap todo-list">' + renderTodoList(todos) + '</div>' +
      '</div>';
  }

  var contentHtml = toolContent
    ? '<div class="tool-content-wrap">' +
      '<pre class="tool-content">' + ansiToHtml(toolContent) + '</pre>' +
      '<button type="button" class="tool-content-toggle" style="display:none;">\u22EF Click to expand</button>' +
      '</div>'
    : '';
  var wrapClass = toolContent ? "tool-simple tool-simple-stacked" : "tool-simple";
  return '<div class="' + wrapClass + '">' +
    runningHtml +
    '<span class="tool-badge" style="background:' + color + ';">' + esc(badgeLabel) + '</span>' +
    subHtml +
    fileHtml +
    paramsHtml +
    contentHtml +
    '</div>';
}

// Rend une liste de todos : [ ] blanc (a faire), [✓] vert (fait), [~] en cours.
function renderTodoList(todos) {
  var html = "";
  todos.forEach(function (td) {
    var status = String(td.status || "pending").toLowerCase();
    var done = (status === "completed" || status === "done" || status === "cancelled");
    var progress = (status === "in_progress" || status === "running" || status === "active");
    var markCls = done ? "todo-mark todo-mark-done" : (progress ? "todo-mark todo-mark-progress" : "todo-mark");
    var textCls = done ? "todo-text todo-text-done" : (progress ? "todo-text todo-text-progress" : "todo-text");
    var mark = done ? "[✓]" : (progress ? "[~]" : "[ ]");
    html += '<div class="todo-item">' +
      '<span class="' + markCls + '">' + mark + '</span>' +
      '<span class="' + textCls + '">' + esc(td.content) + '</span>' +
      '</div>';
  });
  return html;
}

// Active le depliage/repli des blocs d'outil trop longs (Bash, Playwright, ...).
// Mesure apres insertion dans le DOM pour savoir si le contenu deborde.
function setupToolContentToggles(container) {
  var wraps = container.querySelectorAll(".tool-content-wrap");
  for (var i = 0; i < wraps.length; i++) {
    (function (wrap) {
      if (wrap.dataset.wired) return;
      wrap.dataset.wired = "1";
      var pre = wrap.querySelector(".tool-content");
      var btn = wrap.querySelector(".tool-content-toggle");
      if (!pre || !btn) return;
      var update = function () {
        if (wrap.classList.contains("expanded")) {
          btn.style.display = "block";
          btn.textContent = "Click to collapse";
          return;
        }
        var overflow = pre.scrollHeight > pre.clientHeight + 2;
        wrap.classList.toggle("is-overflowing", overflow);
        btn.style.display = overflow ? "block" : "none";
        btn.textContent = "\u22EF Click to expand";
      };
      update();
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        wrap.classList.toggle("expanded");
        update();
      });
    })(wraps[i]);
  }
}

// Detecte le langage de coloration a partir de l'extension du fichier.
// highlight.js sait reconnaitre plus de 190 langages : on s'appuie sur lui
// pour la detection (aliases tsx, jsx, mjs, astro...) quand il est disponible.
function detectLang(file) {
  var f = String(file || "").toLowerCase();
  var ext = (f.match(/\.([a-z0-9]+)$/) || [])[1] || "";
  if (typeof hljs !== "undefined" && ext && hljs.getLanguage) {
    // L'extension est un nom ou un alias connu de highlight.js (ts, tsx, py, sh...)
    if (hljs.getLanguage(ext)) return ext;
    // Certains langages n'ont pas d'alias : on passe par une table
    var aliases = {
      tsx: "typescript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
      mts: "typescript", cts: "typescript", astro: "xml", vue: "xml", svelte: "xml",
      htm: "xml", html: "xml", scss: "scss", sass: "scss", less: "css",
      py: "python", rb: "ruby", rs: "rust", kt: "kotlin", ps1: "powershell",
      zsh: "bash", sh: "bash", yml: "yaml", md: "markdown",
    };
    if (aliases[ext] && hljs.getLanguage(aliases[ext])) return aliases[ext];
    return "";
  }
  // Repli sans highlight.js
  if (/\.(ts|tsx|mts|cts)$/.test(f)) return "typescript";
  if (/\.(js|jsx|mjs|cjs)$/.test(f)) return "javascript";
  if (/\.py$/.test(f)) return "python";
  if (/\.(css|scss|sass|less)$/.test(f)) return "css";
  if (/\.(html|htm|astro|vue|svelte|xml)$/.test(f)) return "html";
  if (/\.json$/.test(f)) return "json";
  if (/\.(sh|bash|zsh|ps1)$/.test(f)) return "bash";
  if (/\.(yml|yaml)$/.test(f)) return "yaml";
  if (/\.sql$/.test(f)) return "sql";
  if (/\.go$/.test(f)) return "go";
  if (/\.rs$/.test(f)) return "rust";
  if (/\.java$/.test(f)) return "java";
  if (/\.(c|h|cpp|hpp)$/.test(f)) return "cpp";
  if (/\.php$/.test(f)) return "php";
  if (/\.rb$/.test(f)) return "ruby";
  return "";
}

// Colorise une ligne de code avec highlight.js (moteur multi-langages).
function highlightCode(text, lang) {
  var src = String(text == null ? "" : text);
  if (!src || !lang) return esc(src);
  if (typeof hljs === "undefined" || !hljs.highlight) return esc(src);
  try {
    return hljs.highlight(src, { language: lang, ignoreIllegals: true }).value;
  } catch (e) {
    return esc(src);
  }
}

// Rend une ligne de code : markdown inline pour les .md, coloration syntaxique sinon.
function renderCodeLine(line, lang, isMd) {
  if (isMd) return colorizeMarkdownInline(line);
  if (lang) return highlightCode(line, lang);
  return esc(line);
}

// Cellule de diff : 3 zones delimitees (numero de ligne | signe +/- | code).
function diffCellHtml(cls, num, sign, content, lang, isMd) {
  return '<td class="' + cls + '"><div class="tool-diff-cell">' +
    '<span class="tool-diff-num">' + esc(num) + '</span>' +
    '<span class="tool-diff-sign">' + esc(sign) + '</span>' +
    '<span class="tool-diff-line-content">' + renderCodeLine(content, lang, isMd) + '</span>' +
    '</div></td>';
}

// Regroupe les lignes de diff en rangees alignees : une suppression et un ajout
// correspondants se retrouvent sur la meme rangee (meme niveau vertical).
function buildAlignedRows(rows) {
  var out = [];
  var i = 0;
  while (i < rows.length) {
    var r = rows[i];
    if (r.type === "equal") {
      out.push({ left: r, right: r });
      i++;
      continue;
    }
    var dels = [];
    var ins = [];
    while (i < rows.length && rows[i].type === "delete") { dels.push(rows[i]); i++; }
    while (i < rows.length && rows[i].type === "insert") { ins.push(rows[i]); i++; }
    var n = Math.max(dels.length, ins.length);
    for (var j = 0; j < n; j++) {
      out.push({ left: dels[j] || null, right: ins[j] || null });
    }
  }
  return out;
}

function renderToolDiff(tool, file, text, rawText, running) {
  file = toRelativePath(file || "");
  var color = getToolColor(tool, rawText || text);
  var runningHtml = running ? '<span class="chat-spinner tool-spinner" aria-hidden="true"></span>' : '';
  var isNewFile = (tool === "Write" || tool === "Wrote");
  var isMdFile = isNewFile && /\.(md|markdown)$/i.test(file || "");
  var diffLang = detectLang(file);
  var diffIsMd = /\.(md|markdown)$/i.test(file || "");

  if (isNewFile) {
    var content = text || "";
    var lines = content.split(/\r?\n/);
    if (lines.length > 0 && lines[lines.length - 1] === "") {
      lines.pop();
    }
    var lang = detectLang(file);
    var html = "";
    lines.forEach(function (line, idx) {
      var num = idx + 1;
      html += '<tr>' +
        '<td class="left write-cell"><div class="tool-diff-cell">' +
        '<span class="tool-diff-num">' + esc(String(num)) + '</span>' +
        '<span class="tool-diff-sign"> </span>' +
        '<span class="tool-diff-line-content">' + renderCodeLine(line, lang, isMdFile) + '</span>' +
        '</div></td>' +
        '</tr>';
    });
    if (!html) {
      html = '<tr><td class="left empty"><div class="tool-diff-cell">' +
        '<span class="tool-diff-num"></span><span class="tool-diff-sign"> </span><span class="tool-diff-line-content">-</span>' +
        '</div></td></tr>';
    }
    return '<div class="tool-diff-panel">' +
      '<div class="tool-header">' +
      runningHtml +
      '<span class="tool-badge" style="background:' + color + ';">' + esc(tool) + '</span>' +
      '<span class="tool-file" style="color:' + color + ';">' + esc(file) + '</span>' +
      '</div>' +
      '<div class="tool-diff-content" style="font-family:Fira Code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">' +
      '<table class="tool-diff-table tool-diff-table--one-col">' + html + '</table>' +
      '</div>' +
      '</div>';
  }

  var result = parseUnifiedPatch(text || "");
  var rows = result.rows;

  var trHtml = "";
  var hasContent = false;

  var i = 0;
  while (i < rows.length) {
    var r = rows[i];

    if (r.type === "equal") {
      var oldNum = (r.oldNo !== null && r.oldNo > 0) ? String(r.oldNo) : "";
      var newNum = (r.newNo !== null && r.newNo > 0) ? String(r.newNo) : "";
      trHtml += '<tr>' +
        diffCellHtml("left unchanged", oldNum, " ", r.left, diffLang, diffIsMd) +
        diffCellHtml("right unchanged", newNum, " ", r.right, diffLang, diffIsMd) +
        '</tr>';
      hasContent = true;
      i++;
      continue;
    }

    // Recueillir le run de deletes puis d'inserts consécutifs
    var dels = [];
    var ins = [];
    while (i < rows.length && rows[i].type === "delete") {
      dels.push(rows[i]);
      i++;
    }
    while (i < rows.length && rows[i].type === "insert") {
      ins.push(rows[i]);
      i++;
    }

    var n = Math.max(dels.length, ins.length);
    for (var j = 0; j < n; j++) {
      var d = dels[j];
      var insLine = ins[j];
      var oldNum = (d && d.oldNo !== null && d.oldNo > 0) ? String(d.oldNo) : "";
      var newNum = (insLine && insLine.newNo !== null && insLine.newNo > 0) ? String(insLine.newNo) : "";

      if (d && insLine) {
        trHtml += '<tr>' +
          diffCellHtml("left removed", oldNum, "-", d.left, diffLang, diffIsMd) +
          diffCellHtml("right added", newNum, "+", insLine.right, diffLang, diffIsMd) +
          '</tr>';
      } else if (d) {
        trHtml += '<tr>' +
          diffCellHtml("left removed", oldNum, "-", d.left, diffLang, diffIsMd) +
          diffCellHtml("right empty", "", " ", "", diffLang, diffIsMd) +
          '</tr>';
      } else if (insLine) {
        trHtml += '<tr>' +
          diffCellHtml("left empty", "", " ", "", diffLang, diffIsMd) +
          diffCellHtml("right added", newNum, "+", insLine.right, diffLang, diffIsMd) +
          '</tr>';
      }
      hasContent = true;
    }
  }

  if (!hasContent) {
    trHtml = '<tr>' +
      diffCellHtml("left empty", "", " ", "-") +
      diffCellHtml("right empty", "", " ", "-") +
      '</tr>';
  }
  return '<div class="tool-diff-panel">' +
    '<div class="tool-header">' +
    runningHtml +
    '<span class="tool-badge" style="background:' + color + ';">' + esc(tool) + '</span>' +
    '<span class="tool-file" style="color:' + color + ';">' + esc(file) + '</span>' +
    '</div>' +
    '<div class="tool-diff-content" style="font-family:Fira Code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">' +
    '<table class="tool-diff-table">' + trHtml + '</table>' +
    '</div>' +
    '</div>';
}

// Diff avec jsdiff (même bibliothèque qu'OpenCode) - split view colonnes gauche/droite.
function splitLineHtml(num, content, type) {
  var n = num !== null ? '<span class="split-num">' + num + '</span>' : '<span class="split-num"> </span>';
  return '<div class="split-line split-' + type + '">' + n + '<span class="split-content">' + esc(content || "") + '</span></div>';
}

function buildSplitRows(oldText, newText) {
  var rows = [];
  var oldNo = 0;
  var newNo = 0;
  var del = 0;
  var add = 0;

  var changes = (typeof window !== "undefined" && window.Diff)
    ? window.Diff.diffLines(oldText || "", newText || "")
    : [];

  if (!changes.length) return { rows: [], del: 0, add: 0 };

  changes.forEach(function (part) {
    if (!part) return;
    // Format jsdiff : {value, added, removed} - tolerance aux autres formats
    var lines;
    if (typeof part.value === "string") {
      lines = part.value.split(/\r?\n/);
    } else if (Array.isArray(part.lines)) {
      lines = part.lines.slice();
    } else {
      return;
    }
    // Le dernier élément vide après un \n final n'est pas une vraie ligne
    if (lines.length > 0 && lines[lines.length - 1] === "") {
      lines.pop();
    }

    var isAdded = part.added === true || part.type === "insert";
    var isRemoved = part.removed === true || part.type === "delete";

    if (isAdded) {
      add += lines.length;
      lines.forEach(function (line) {
        newNo++;
        rows.push({ type: "insert", left: "", right: line, oldNo: null, newNo: newNo });
      });
    } else if (isRemoved) {
      del += lines.length;
      lines.forEach(function (line) {
        oldNo++;
        rows.push({ type: "delete", left: line, right: "", oldNo: oldNo, newNo: null });
      });
    } else {
      lines.forEach(function (line) {
        oldNo++;
        newNo++;
        rows.push({ type: "equal", left: line, right: line, oldNo: oldNo, newNo: newNo });
      });
    }
  });

  return { rows: rows, del: del, add: add };
}

function parseUnifiedPatch(diffStr) {
  var rows = [];
  var oldNo = 0;
  var newNo = 0;
  var del = 0;
  var add = 0;
  var inHunk = false;

  var lines = (diffStr || "").split(/\r?\n/);

  for (var k = 0; k < lines.length; k++) {
    var line = lines[k];

    // Détecter le début d'un hunk
    if (line.startsWith("@@")) {
      inHunk = true;
      var m = line.match(/@@\s*-(\d+)(?:,\d+)?\s*\+(\d+)(?:,\d+)?/);
      if (m) {
        oldNo = parseInt(m[1], 10) - 1;
        newNo = parseInt(m[2], 10) - 1;
      }
      continue;
    }

    // Ignorer tout ce qui est avant le premier hunk (Index:, ====, ---, +++)
    if (!inHunk) continue;

    // À l'intérieur d'un hunk
    if (line.startsWith(" ")) {
      oldNo++;
      newNo++;
      rows.push({ type: "equal", left: line.slice(1), right: line.slice(1), oldNo: oldNo, newNo: newNo });
    } else if (line.startsWith("-")) {
      oldNo++;
      del++;
      rows.push({ type: "delete", left: line.slice(1), right: "", oldNo: oldNo, newNo: null });
    } else if (line.startsWith("+")) {
      newNo++;
      add++;
      rows.push({ type: "insert", left: "", right: line.slice(1), oldNo: null, newNo: newNo });
    } else if (line === "" || line.startsWith("\\")) {
      // Ligne vide ou marque de fin de patch \ No newline at end of file
      if (line === "" && k >= lines.length - 1) continue; // artefact du split final
      rows.push({ type: "equal", left: "", right: "", oldNo: null, newNo: null });
    } else if (line.startsWith("---") || line.startsWith("+++") || line.startsWith("Index:") || /^=+$/.test(line)) {
      // En-têtes de fichier à ignorer même à l'intérieur d'un hunk
      continue;
    } else {
      // Ligne inconnue à l'intérieur d'un hunk : traiter comme contexte
      oldNo++;
      newNo++;
      rows.push({ type: "equal", left: line, right: line, oldNo: oldNo, newNo: newNo });
    }
  }

  return { rows: rows, del: del, add: add };
}

function renderMarkdownBlock(text) {
  if (typeof marked === "undefined" || typeof DOMPurify === "undefined") {
    return '<pre><code style="white-space:pre-wrap;">' + esc(text || "") + '</code></pre>';
  }
  var html = marked.parse(text || "", { breaks: true });
  html = DOMPurify.sanitize(html || "", {
    ADD_ATTR: ["class"],
    ADD_TAGS: ["pre", "code", "span"],
  });
  return html;
}

function renderSplitDiff(tool, file, oldContent, newContent, diffContent, toolText) {
  file = toRelativePath(file || "");
  var color = getToolColor(tool, toolText);
  var isNewFile = (tool === "Write" || tool === "Wrote");
  var isMdFile = isNewFile && /\.(md|markdown)$/i.test(file || "");

  if (isNewFile) {
    var lines = (newContent || "").split(/\r?\n/);
    if (lines.length > 0 && lines[lines.length - 1] === "") {
      lines.pop();
    }
    var html = "";
    lines.forEach(function (line, idx) {
      var num = idx + 1;
      html += '<div class="split-line write-line" style="font-family:Fira Code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;display:flex;">' +
        '<span class="split-num">' + esc(String(num)) + '</span>' +
        '<span class="split-sign" style="width:1.1rem;color:var(--muted);text-align:right;padding-right:0.5rem;flex-shrink:0;"> </span>' +
        '<span class="split-content" style="flex:1;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;">' + (isMdFile ? colorizeMarkdownInline(line) : esc(line)) + '</span>' +
        '</div>';
    });
    if (!html) {
      html = '<div class="split-line write-line" style="font-family:Fira Code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">-</div>';
    }
    return '<div class="tool-split-diff">' +
      '<div class="split-header">' +
      '<span class="tool-badge" style="background:' + color + ';">' + esc(tool) + '</span>' +
      '<span class="split-file" style="color:' + color + ';">' + esc(file || "") + '</span>' +
      '</div>' +
      '<div class="split-lines" style="font-family:Fira Code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">' + html + '</div>' +
      '</div>';
  }

  var result;

  if (diffContent) {
    // Patch unifie : contient la fenetre de contexte et les vrais numeros
    // de ligne (via les en-tetes @@). C'est le rendu de la TUI OpenCode.
    result = parseUnifiedPatch(diffContent);
    if (result.rows.length === 0 && oldContent !== undefined && newContent !== undefined) {
      result = buildSplitRows(oldContent || "", newContent || "");
    }
    if (result.rows.length === 0) {
      // Dernier recours : afficher le diff brut d'un côté
      result = {
        rows: [{ type: "equal", left: diffContent, right: "", oldNo: 1, newNo: 1 }],
        del: 0,
        add: 0
      };
    }
  } else if (oldContent !== undefined && newContent !== undefined) {
    result = buildSplitRows(oldContent || "", newContent || "");
  } else {
    result = { rows: [], del: 0, add: 0 };
  }

  // Rangees alignees : une suppression et un ajout correspondant sur la meme ligne
  var aligned = buildAlignedRows(result.rows);
  var splitLang = detectLang(file);
  var splitIsMd = /\.(md|markdown)$/i.test(file || "");
  var trHtml = "";
  aligned.forEach(function (row) {
    var left = row.left;
    var right = row.right;
    var leftCls, leftNum, leftSign, leftText;
    if (left) {
      if (left.type === "delete") {
        leftCls = "left removed"; leftSign = "-"; leftText = left.left;
      } else {
        leftCls = "left unchanged"; leftSign = " "; leftText = left.left;
      }
      leftNum = (left.oldNo !== null && left.oldNo !== undefined) ? left.oldNo : "";
    } else {
      leftCls = "left empty"; leftNum = ""; leftSign = " "; leftText = "";
    }
    var rightCls, rightNum, rightSign, rightText;
    if (right) {
      if (right.type === "insert") {
        rightCls = "right added"; rightSign = "+"; rightText = right.right;
      } else {
        rightCls = "right unchanged"; rightSign = " "; rightText = right.right;
      }
      rightNum = (right.newNo !== null && right.newNo !== undefined) ? right.newNo : "";
    } else {
      rightCls = "right empty"; rightNum = ""; rightSign = " "; rightText = "";
    }
    trHtml += '<tr>' +
      diffCellHtml(leftCls, leftNum, leftSign, leftText, splitLang, splitIsMd) +
      diffCellHtml(rightCls, rightNum, rightSign, rightText, splitLang, splitIsMd) +
      '</tr>';
  });

  return '<div class="tool-diff-panel">' +
    '<div class="tool-header">' +
    '<span class="tool-badge" style="background:' + color + ';">' + esc(tool) + '</span>' +
    '<span class="tool-file" style="color:' + color + ';">' + esc(file || "") + '</span>' +
    '<span class="split-stats"><span class="split-stat-del">-' + result.del + '</span> <span class="split-stat-add">+' + result.add + '</span></span>' +
    '</div>' +
    '<div class="tool-diff-content" style="font-family:Fira Code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">' +
    '<table class="tool-diff-table">' + trHtml + '</table>' +
    '</div>' +
    '</div>';
}

function renderToolPanel(tool, file, text, rawText, toolContent) {
  var isDiffTool = (tool === "Edit" || tool === "Write" || tool === "Patch");
  if (isDiffTool) {
    return renderToolDiff(tool, file, text, rawText);
  }
  return renderToolSimple(tool, file, toolContent);
}

// Convertit un chemin absolu en chemin relatif a la racine du projet.
function toRelativePath(file) {
  if (!file) return "";
  try {
    // Chemins toujours affichés avec des '/' homogènes (comme la TUI), même sous Windows.
    var rf = String(file).trim().replace(/\\/g, "/");
    if (rf.indexOf("./") === 0) rf = rf.slice(2);
    var rootPath = (typeof window !== "undefined" && window.__sayrhaziRoot)
      ? String(window.__sayrhaziRoot).replace(/[\\/]+/g, "/").replace(/\/+$/, "")
      : "";
    if (!rootPath) return rf;
    if (rf.toLowerCase() === rootPath.toLowerCase()) return ".";
    if (rf.toLowerCase().indexOf(rootPath.toLowerCase() + "/") === 0) {
      return rf.slice(rootPath.length + 1);
    }
    return rf;
  } catch (e) {
    return String(file);
  }
}

// Rend un outil individuel (badge + fichier + contenu) dans un bloc agent.
// ---------------------------------------------------------------------------
// Sous-agents (outil Task) : chaque Task ouvre une session enfant. On suit son
// activité en direct et on la résume comme la TUI :
//   General Task · Run Hadji review
//   ↳ Bash yarn --cwd backend verify:security
//   └ 12 outil(s) · 2m 14s
// Un clic ouvre la session enfant dans le panneau de discussion.
// ---------------------------------------------------------------------------
function subagentToolLabel(item) {
  var tool = String(item.tool || "Outil");
  var label = String(item.file || "");
  if (!label && item.tool_content) {
    label = String(item.tool_content).split("\n")[0].replace(/^\$\s*/, "");
  }
  if (!label && item.params) label = String(item.params);
  var text = label ? tool + " " + label : tool;
  return text.slice(0, 90);
}

function upsertSubagentTool(childId, item) {
  if (!childId || !item || !item.part_id) return;
  var st = subagentState[childId] || (subagentState[childId] = { tools: [] });
  if (!st.tools) st.tools = [];
  var index = -1;
  for (var i = 0; i < st.tools.length; i++) {
    if (st.tools[i].part_id === item.part_id) { index = i; break; }
  }
  var entry = {
    part_id: item.part_id,
    tool: String(item.tool || ""),
    state: String(item.state || ""),
    label: subagentToolLabel(item),
  };
  if (index >= 0) st.tools[index] = entry; else st.tools.push(entry);
}

function renderSubagentLines(childId) {
  var st = subagentState[childId] || { tools: [] };
  var agent = st.agent ? st.agent.charAt(0).toUpperCase() + st.agent.slice(1) : "General";
  var position = (st.siblingIndex && st.siblingCount)
    ? " (" + st.siblingIndex + "/" + st.siblingCount + ")" : "";
  var html = '<div class="subagent-title">' + esc(agent + " Task") +
    (st.description ? ' <span class="subagent-sep">\u00b7</span> ' + esc(st.description) : '') +
    '</div>';
  var tools = st.tools || [];
  var status = String(st.status || "");
  if (status === "running" || status === "pending") {
    var current = null;
    for (var i = tools.length - 1; i >= 0; i--) {
      if (tools[i].state === "running" || tools[i].state === "completed" || !tools[i].state) {
        current = tools[i];
        break;
      }
    }
    if (current) {
      html += '<div class="subagent-line">\u21b3 ' + esc(current.label) + position + '</div>';
    } else if (tools.length) {
      html += '<div class="subagent-line">\u21b3 ' + tools.length + ' outil(s)' + position + '</div>';
    }
  } else if (status === "completed") {
    html += '<div class="subagent-line subagent-line--done">\u2514 ' + tools.length +
      ' outil(s)' + (st.duration ? ' \u00b7 ' + esc(st.duration) : '') + position + '</div>';
  } else if (status === "error") {
    html += '<div class="subagent-line subagent-line--error">\u2514 erreur' + position + '</div>';
  }
  return html;
}

function refreshSubagentBlocks(childId) {
  var nodes = document.querySelectorAll('[data-child-session="' + cssEscape(childId) + '"] .subagent-content');
  nodes.forEach(function (node) { node.innerHTML = renderSubagentLines(childId); });
}

function renderSubagentBlock(t) {
  var sub = t.subagent || {};
  var childId = String(sub.session_id || "");
  var st = childId ? subagentState[childId] : null;
  if (!st) st = subagentState[childId] = { tools: [] };
  if (sub.agent) st.agent = sub.agent;
  if (sub.description) st.description = sub.description;
  if (sub.status) st.status = sub.status;
  if (t.duration) st.duration = t.duration;
  // Le compte d'outils vient de l'historique de l'enfant, même terminé :
  // le flux seul raterait les outils produits avant son ouverture.
  if (childId && !st.seeded && !st.seeding) seedSubagentTools(childId);
  if (sub.parent_id) loadSubagentSiblings(String(sub.parent_id));
  if (childId && (st.status === "running" || st.status === "pending")) {
    ensureSubagentStream(childId);
  } else if (childId) {
    disconnectSubagentStream(childId);
  }
  return '<div class="subagent-block" data-child-session="' + esc(childId) + '"' +
    (childId ? ' role="button" tabindex="0" title="Voir le sous-agent"' : '') + '>' +
    '<div class="subagent-content">' + renderSubagentLines(childId) + '</div>' +
    '</div>';
}

function ensureSubagentStream(childId) {
  if (!childId || subagentStreams[childId]) return;
  subagentStreams[childId] = { source: null, retry: 0, timer: null };
  openSubagentStream(childId);
}

function openSubagentStream(childId) {
  var slot = subagentStreams[childId];
  if (!slot || typeof EventSource === "undefined") return;
  var source = new EventSource("/api/chat/stream?session_id=" + encodeURIComponent(childId));
  slot.source = source;
  source.onopen = function () { slot.retry = 0; };
  source.onmessage = function (e) {
    var ev;
    try { ev = JSON.parse(e.data); } catch (err) { return; }
    handleSubagentStreamEvent(childId, ev);
  };
  source.onerror = function () {
    try { source.close(); } catch (err) { /* ignore */ }
    slot.source = null;
    slot.retry = (slot.retry || 0) + 1;
    if (slot.retry <= 3) {
      slot.timer = setTimeout(function () { openSubagentStream(childId); }, 3000);
    }
  };
  seedSubagentTools(childId);
}

function disconnectSubagentStream(childId) {
  var slot = subagentStreams[childId];
  if (!slot) return;
  if (slot.timer) clearTimeout(slot.timer);
  if (slot.source) { try { slot.source.close(); } catch (err) { /* ignore */ } }
  delete subagentStreams[childId];
}

function disconnectAllSubagentStreams() {
  Object.keys(subagentStreams).forEach(disconnectSubagentStream);
}

// Amorçage : relit les messages déjà produits par l'enfant (avant le flux ou
// après coup, pour un Task terminé). Le compteur ne dépend donc pas du moment
// où la page a été ouverte.
async function seedSubagentTools(childId) {
  var st = subagentState[childId];
  if (!st || st.seeded || st.seeding) return;
  st.seeding = true;
  try {
    var response = await fetch("/api/chat/session/" + encodeURIComponent(childId) + "/messages");
    if (!response.ok) return;
    var data = await response.json();
    (data.messages || []).forEach(function (message) {
      (message.items || []).forEach(function (item) {
        if (item && item.kind === "tool") upsertSubagentTool(childId, item);
      });
    });
    st.seeded = true;
    refreshSubagentBlocks(childId);
  } catch (err) {
    /* silencieux : le flux prendra le relais */
  } finally {
    st.seeding = false;
  }
}

// Position du sous-agent parmi ses frères (General 2/3 de la TUI).
function loadSubagentSiblings(parentId) {
  if (!parentId || subagentSiblings[parentId]) return;
  subagentSiblings[parentId] = []; // évite les appels en boucle
  fetch("/api/chat/session/" + encodeURIComponent(parentId) + "/children")
    .then(function (response) { return response.ok ? response.json() : null; })
    .then(function (data) {
      var ids = ((data && data.children) || [])
        .filter(function (child) { return child && child.id; })
        .sort(function (a, b) {
          return Number((a.time || {}).created || 0) - Number((b.time || {}).created || 0);
        })
        .map(function (child) { return child.id; });
      subagentSiblings[parentId] = ids;
      ids.forEach(function (id, index) {
        var st = subagentState[id] || (subagentState[id] = { tools: [] });
        st.siblingIndex = index + 1;
        st.siblingCount = ids.length;
        refreshSubagentBlocks(id);
      });
      if (subagentNav && subagentNav.parentId === parentId) {
        subagentNav.ids = ids;
        var index = ids.indexOf(subagentNav.currentId);
        if (index >= 0) subagentNav.index = index;
        renderSubagentBar();
      }
    })
    .catch(function () { delete subagentSiblings[parentId]; });
}

function handleSubagentStreamEvent(childId, ev) {
  if (!ev || !ev.kind) return;
  var st = subagentState[childId] || (subagentState[childId] = { tools: [] });
  if (ev.kind === "part" && ev.item && ev.item.kind === "tool") {
    upsertSubagentTool(childId, ev.item);
  }
  refreshSubagentBlocks(childId);
}

function renderSubagentBar() {
  var bar = document.getElementById("chat-subagent-bar");
  var label = document.getElementById("chat-subagent-label");
  if (!bar) return;
  if (!subagentParent) { bar.hidden = true; return; }
  bar.hidden = false;
  var ids = (subagentNav && subagentNav.ids) || [];
  var pos = document.getElementById("chat-subagent-pos");
  var prev = document.getElementById("chat-subagent-prev");
  var next = document.getElementById("chat-subagent-next");
  if (pos) pos.textContent = ids.length > 1 ? (subagentNav.index + 1) + "/" + ids.length : "";
  if (prev) prev.disabled = ids.length < 2;
  if (next) next.disabled = ids.length < 2;
  if (label) {
    label.textContent = subagentParent.title
      ? "Sous-agent de : " + subagentParent.title
      : "Sous-agent";
  }
}

// Quitter/masquer la saisie quand on consulte un sous-agent : on n'écrit pas
// dans la session d'un sub-agent (la TUI masque aussi le prompt).
function setSubagentView(on) {
  var composer = document.getElementById("chat-composer");
  if (composer) composer.style.display = on ? "none" : "";
  var input = document.getElementById("chat-message-input");
  if (input) input.disabled = !!on;
}

function openSubagent(childId, title) {
  if (!childId) return;
  if (!subagentParent) {
    subagentParent = { id: currentSessionId, title: currentSessionLabel() };
  }
  var parentId = subagentParent.id || "";
  if (!subagentNav || subagentNav.parentId !== parentId) {
    subagentNav = { parentId: parentId, ids: subagentSiblings[parentId] || [],
                    index: 0, currentId: childId };
  }
  subagentNav.currentId = childId;
  var index = subagentNav.ids.indexOf(childId);
  if (index >= 0) subagentNav.index = index;
  loadSubagentSiblings(parentId);
  setSubagentView(true);
  renderSubagentBar();
  var st = subagentState[childId] || {};
  loadSessionMessages(childId, st.description || title || "Sous-agent");
}

function navigateSubagent(delta) {
  if (!subagentNav || !subagentNav.ids || subagentNav.ids.length < 2) return;
  var count = subagentNav.ids.length;
  var next = (subagentNav.index + delta + count) % count;
  var childId = subagentNav.ids[next];
  subagentNav.index = next;
  subagentNav.currentId = childId;
  var st = subagentState[childId] || {};
  loadSessionMessages(childId, st.description || "Sous-agent");
  renderSubagentBar();
}

function closeSubagent() {
  if (!subagentParent) return;
  var parent = subagentParent;
  subagentParent = null;
  subagentNav = null;
  setSubagentView(false);
  renderSubagentBar();
  if (parent.id) loadSessionMessages(parent.id, parent.title);
}

function renderToolBlock(t) {
  var toolName = (t.tool || "Tool").charAt(0).toUpperCase() + (t.tool || "Tool").slice(1).toLowerCase();
  var file = toRelativePath(t.file || "");
  var oldContent = t.old_content || "";
  var newContent = t.new_content || "";
  var diffContent = t.diff_content || "";
  var toolContent = t.tool_content || "";
  var errorMsg = t.error || "";
  // Outil encore en cours : petit indicateur d'activité dans l'en-tête.
  var running = ["pending", "running"].indexOf(String(t.state || "").toLowerCase()) >= 0;

  // Outil en erreur : badge rouge + message déroulable
  if (errorMsg) {
    var headerHtml = '<span class="tool-badge" style="background:#EF4444;">' + esc(toolName) + '</span>' +
      (file ? '<span class="tool-file" style="color:#EF4444;">' + esc(file) + '</span>' : '');
    return '<div class="tool-header tool-header-error" style="cursor:pointer;" title="Afficher / masquer l\'erreur">' +
      headerHtml +
      '</div>' +
      '<div class="tool-error-content" style="display:block;">' +
      '<div style="white-space:pre-wrap; font-family:Fira Code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; color:#ef4444; padding:0.6rem; background:#1a1a1a; border:1px solid #333; border-radius:0.35rem; margin-top:0.4rem; font-size:12px;">' + esc(errorMsg) + '</div>' +
      '</div>';
  }

  // Outil Task : session enfant (sous-agent) suivie et résumée comme la TUI.
  if (toolName === "Task" && t.subagent) {
    return renderSubagentBlock(t);
  }

  var isDiffTool = (toolName === "Edit" || toolName === "Write" || toolName === "Patch");
  if (isDiffTool) {
    // Write : rendu ligne par ligne (colonne unique), markdown colorise en inline si .md
    if (toolName === "Write") {
      if (newContent) {
        return renderToolDiff(toolName, file, newContent, "", running);
      }
      if (diffContent) {
        return renderToolDiff(toolName, file, diffContent, "", running);
      }
      return renderToolDiff(toolName, file, "", "", running);
    }
    // Edit / Patch : diff 2 colonnes Ancien | Nouveau
    if (newContent || oldContent || diffContent) {
      return renderSplitDiff(toolName, file, oldContent, newContent, diffContent, "");
    }
    return renderToolDiff(toolName, file, "", "", running);
  }
  return renderToolSimple(toolName, file, toolContent, t.todos || null, t.params || "", running);
}

// Seuil au-delà duquel un raisonnement devient repliable (comme le + Thought de la TUI).
var REASONING_FOLD_MIN_CHARS = 120;

// Branche sur un bloc agent tous les handlers interactifs (dépliage des
// raisonnements, dépliage erreur des outils) - utilisé au chargement et en
// remplacement in-place lors du streaming.
function wireAgentBlock(div) {
  div.querySelectorAll(".reasoning-header.reasoning-foldable").forEach(function (rHeader) {
    if (rHeader.dataset.wired) return;
    rHeader.dataset.wired = "1";
    var rContent = rHeader.nextElementSibling;
    if (!rContent || !rContent.classList.contains("reasoning-content")) return;
    var rToggle = rHeader.querySelector(".reasoning-toggle");
    rHeader.addEventListener("click", function (e) {
      e.stopPropagation();
      var isOpen = rContent.style.display === "block";
      rContent.style.display = isOpen ? "none" : "block";
      if (rToggle) rToggle.textContent = isOpen ? "\u25BC" : "\u25B2";
    });
  });
  div.querySelectorAll(".tool-header-error").forEach(function (header) {
    if (header.dataset.wired) return;
    header.dataset.wired = "1";
    var content = header.nextElementSibling;
    if (content && content.classList.contains("tool-error-content")) {
      header.addEventListener("click", function (e) {
        e.stopPropagation();
        var isOpen = content.style.display === "block";
        content.style.display = isOpen ? "none" : "block";
      });
    }
  });
  setupToolContentToggles(div);
  div.querySelectorAll(".subagent-block[data-child-session]").forEach(function (block) {
    if (block.dataset.wired) return;
    block.dataset.wired = "1";
    var open = function () {
      openSubagent(block.getAttribute("data-child-session"), "");
    };
    block.addEventListener("click", open);
    block.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
    });
  });
  applySyntaxHighlight(div);
}

// Libellé modèle du pied de bulle : « opencode/big-pickle » -> « Big Pickle »
// (fournisseur retiré, segments separes par - ou _ capitalises).
function formatModelLabel(modelKey) {
  var s = String(modelKey || "");
  var slash = s.lastIndexOf("/");
  if (slash >= 0) s = s.slice(slash + 1);
  return s.split(/[-_]+/).filter(Boolean).map(function (w) {
    return w.charAt(0).toUpperCase() + w.slice(1);
  }).join(" ");
}

// Rend un bloc agent complet : elements ordonnes (reasoning / outils / texte).
function renderAgentBlock(role, items, model, duration, seriesEnd, modelProvider, tokS) {
  var html = "";
  var list = items && items.length ? items : [];
  if (!list.length) return html;

  list.forEach(function (item) {
    html += renderAgentItemHtml(item, role);
  });

  // Pied de bulle : modele + fournisseur + duree totale (seulement en fin de reponse agent).
  // Rendu natif OpenCode : "▣ {agent} · {model} · {duration}"
  var foot = [];
  if (seriesEnd) {
    var agentLabel = (selectedChatAgent ? getAgentDisplayName(selectedChatAgent) : "Agent");
    if (model) foot.push(esc(formatModelLabel(model)));
    if (duration) foot.push(esc(duration));
    if (tokS) foot.push(esc(tokS));
    if (foot.length) {
      html += '<div class="agent-block-foot">▣ ' + esc(agentLabel) + ' · ' + foot.join(' · ') + '</div>';
    }
  }
  return html;
}

// Familles d'événements (A) : une seule par item, jamais deux. Les filtres de
// traces (C) réutiliseront cette classification.
function eventFamily(item) {
  if (!item) return "";
  var kind = String(item.kind || "").toLowerCase();
  if (kind === "reasoning") return "thinking";
  if (kind === "retry") return "retry";
  if (kind === "text") return "text";
  if (kind === "tool") {
    var state = String(item.state || "").toLowerCase();
    if (item.error || state === "error") return "error";
    if (String(item.tool || "").toLowerCase() === "question"
        && (state === "pending" || state === "running" || !state)) {
      return "request";
    }
    if (state === "completed") return "result";
    return "tool";
  }
  return "";
}

// Rend le HTML d'un item agent (reasoning | tool | text). Le wrapper externe
// est porteur de data-part-id pour permettre le remplacement en place, et de
// data-family pour la classification visuelle.
function renderAgentItemHtml(item, role) {
  var partId = item.part_id ? ' data-part-id="' + esc(item.part_id) + '"' : '';
  var family = eventFamily(item);
  var familyAttr = family ? ' data-family="' + esc(family) + '"' : '';
  var familyClass = family ? ' ev-' + family : '';
  if (item.kind === "reasoning") {
    // Comme la TUI : un raisonnement court (ou sans corps) reste visible et
    // n'a pas de chevron ; un raisonnement long est replié par défaut avec un
    // indicateur d'activité, et reste dépliable.
    var agentName = (selectedChatAgent ? getAgentDisplayName(selectedChatAgent) : "Agent");
    var enCours = !item.duration && !item.done;
    var texte = String(item.text || "");
    var foldable = texte.length >= REASONING_FOLD_MIN_CHARS;
    return '<div class="agent-item agent-item--reasoning' + familyClass + '"' + partId + familyAttr + '>' +
      '<div class="reasoning-header ' + (foldable ? 'reasoning-foldable' : 'reasoning-indicator') + '"' +
        (foldable ? ' style="cursor:pointer;"' : '') + '>' +
        (enCours
          ? '<span class="chat-spinner" aria-hidden="true"></span>'
          : '<span class="reasoning-done-mark" aria-hidden="true">\u2713</span>') +
        '<span class="reasoning-label">' + esc(agentName) +
          (enCours ? ' réfléchit…' : ' a réfléchi') +
          (item.duration ? ' · ' + item.duration : '') + '</span>' +
        (foldable ? '<span class="reasoning-toggle">\u25BC</span>' : '') +
      '</div>' +
      (texte
        ? '<div class="reasoning-content"' + (foldable ? ' style="display:none;"' : '') + '>' +
          '<div class="reasoning-body">' + renderChatMarkdown(texte, role) + '</div>' +
          '</div>'
        : '') +
    '</div>';
  }
  if (item.kind === "tool") {
    var toolKind = toolKindOf(item);
    var toolKindAttr = toolKind ? ' data-tool-kind="' + esc(toolKind) + '"' : '';
    return '<div class="agent-item agent-item--tool' + familyClass + '"' + partId + familyAttr + toolKindAttr + '>' + renderToolBlock(item) + '</div>';
  }
  if (item.kind === "text") {
    return '<div class="agent-item agent-item--text' + familyClass + '"' + partId + familyAttr + '>' +
      '<div class="agent-block-text"><div class="chat-bubble">' +
        renderChatMarkdown(item.text, role) +
      '</div></div>' +
    '</div>';
  }
  return '';
}

// === Filtres de traces (C) : masquer sans interrompre ========================
// Onglets principaux : un seul actif à la fois. L'onglet Tools regroupe les
// appels d'outils et leurs résultats (un outil terminé est un `result`).
var TRACE_TABS = [
  { key: "all", label: "Tout", glyph: "\u2261" },
  { key: "thinking", label: "Thinking", glyph: "\u2022" },
  { key: "tools", label: "Tools", glyph: "#" },
  { key: "errors", label: "Errors", glyph: "\u2715" },
  { key: "requests", label: "Requests", glyph: "\u25b3" },
  { key: "text", label: "Text", glyph: "\u00b6" },
];
var TRACE_TOOL_KINDS = [
  { key: "bash", label: "Bash" },
  { key: "edit", label: "Edit/Write" },
  { key: "read", label: "Read/Search" },
  { key: "mcp", label: "MCP" },
  { key: "browser", label: "Browser" },
  { key: "task", label: "Task" },
  { key: "web", label: "Web" },
  { key: "plan", label: "Plan" },
  // Tous les outils hors des familles nommées (question, file, …) : sans
  // cette entrée, « Tout désélectionner » les laissait visibles.
  { key: "other", label: "Autres" },
];
var TRACE_TOOL_KIND_KEYS = TRACE_TOOL_KINDS.map(function (t) { return t.key; });

function defaultTraceFilters() {
  return {
    tab: "all",
    toolKinds: TRACE_TOOL_KIND_KEYS.slice(),
    search: "",
    hideResults: false,
  };
}

var traceFilters = defaultTraceFilters();
var traceCounts = { all: 0, thinking: 0, tools: 0, errors: 0, requests: 0, text: 0 };
var traceToolKindCounts = {};
var traceToolsMenuOpen = false;
// Clé de persistance courante (ex. « activity:ali ») et items affichés dans
// l'aperçu de trace de la page Activité.
var traceContextKey = "";
var traceSourceItems = [];

function traceFiltersKey(sessionId) {
  return "sayrhazi.traceFilters." + (sessionId || "default");
}

function loadTraceFilters(sessionId) {
  var filters = defaultTraceFilters();
  try {
    var raw = JSON.parse(sessionStorage.getItem(traceFiltersKey(sessionId)) || "null");
    if (!raw || typeof raw !== "object") return filters;
    if (TRACE_TABS.some(function (t) { return t.key === raw.tab; })) filters.tab = raw.tab;
    if (typeof raw.hideResults === "boolean") filters.hideResults = raw.hideResults;
    if (Array.isArray(raw.toolKinds)) {
      filters.toolKinds = raw.toolKinds.filter(function (k) {
        return TRACE_TOOL_KIND_KEYS.indexOf(k) >= 0;
      });
    }
  } catch (e) { /* stockage indisponible : défaut */ }
  return filters;
}

function saveTraceFilters(sessionId, filters) {
  if (!sessionId || !filters) return;
  try {
    sessionStorage.setItem(traceFiltersKey(sessionId), JSON.stringify({
      tab: filters.tab || "all",
      toolKinds: filters.toolKinds || [],
      hideResults: !!filters.hideResults,
    }));
  } catch (e) { /* ignore */ }
}

// Contexte de l'aperçu de trace (page Activité) : les filtres sont mémorisés
// par agent, pas par session de chat.
function setTraceContext(key) {
  traceContextKey = key || "";
  traceFilters = loadTraceFilters(traceContextKey);
  renderTraceFilters();
}

// Grande famille d'un outil pour les sous-filtres (aucune donnée serveur).
function toolKindOf(item) {
  if (!item || item.kind !== "tool") return "";
  var name = String(item.tool || "").toLowerCase();
  if (!name) return "other";
  if (name.indexOf("playwright") === 0 || name.indexOf("browser") >= 0) return "browser";
  if (name === "bash" || name === "shell" || name === "terminal") return "bash";
  if (name === "edit" || name === "write" || name === "patch" || name === "multiedit") return "edit";
  if (name === "read" || name === "grep" || name === "glob" || name === "list" || name === "lsp") return "read";
  if (name === "task") return "task";
  if (name.indexOf("web") === 0 || name === "research") return "web";
  if (name === "todowrite" || name === "todo_write" || name === "todo" || name === "skill") return "plan";
  if (name.indexOf("mcp") >= 0 || name.indexOf("__") >= 0) return "mcp";
  return "other";
}

function traceMatchesSearch(text, query) {
  var q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  return String(text || "").toLowerCase().indexOf(q) >= 0;
}

// Bascule un type d'outil sans toucher aux autres (liste = types actifs).
function toggleToolKind(list, kind) {
  var out = (Array.isArray(list) ? list : []).slice();
  var i = out.indexOf(kind);
  if (i >= 0) out.splice(i, 1); else out.push(kind);
  return out;
}

// Browser est un serveur MCP : sélectionner MCP inclut les outils navigateur.
// L'inverse n'est pas vrai (Browser reste un sous-ensemble précis).
function traceToolKindSelected(kind, selected) {
  selected = Array.isArray(selected) ? selected : [];
  if (!selected.length) return false;
  if (selected.indexOf(kind) >= 0) return true;
  return kind === "browser" && selected.indexOf("mcp") >= 0;
}

function traceToolLabel(kind) {
  var hit = TRACE_TOOL_KINDS.filter(function (t) { return t.key === kind; })[0];
  return hit ? hit.label : String(kind || "");
}

// Une formulation par catégorie, commune à tous les agents ({agent} remplacé
// par le nom affiché). Affichée dans l'aperçu quand l'outil n'a pas servi.
var TRACE_TOOL_EMPTY_MESSAGES = {
  bash: "{agent} n'a pas eu besoin du terminal : aucune commande Bash dans cette trace.",
  edit: "{agent} n'a rien modifié : aucun Edit ou Write dans cette trace.",
  read: "{agent} n'a rien eu à relire : aucun Read, Grep ou Glob dans cette trace.",
  mcp: "{agent} n'a sollicité aucun serveur MCP dans cette trace.",
  browser: "{agent} n'a pas ouvert de navigateur dans cette trace.",
  task: "{agent} n'a délégué aucune tâche : aucun appel Task dans cette trace.",
  web: "{agent} n'a rien consulté en ligne : aucun WebFetch, WebSearch ou Research dans cette trace.",
  plan: "{agent} n'a rien planifié : aucun TodoWrite ou Skill dans cette trace.",
  other: "{agent} n'a mobilisé aucun autre outil dans cette trace.",
};

function activityAgentDisplayName(agentFile) {
  var hit = (activityData.agents || []).filter(function (a) {
    return a.agent_file === agentFile;
  })[0];
  return hit ? (hit.display_name || hit.agent_file) : (agentFile || "L'agent");
}

function traceToolEmptyMessage(kind, agentFile) {
  var tpl = TRACE_TOOL_EMPTY_MESSAGES[kind] || "";
  if (!tpl) return "";
  return tpl.replace("{agent}", activityAgentDisplayName(agentFile));
}

// Libellé de l'onglet Tools : Tools 50 (tout), Tools • Bash (un seul),
// Tools +N (plusieurs), Tools • aucun.
function traceToolsLabel() {
  var sel = traceFilters.toolKinds || [];
  if (sel.length === TRACE_TOOL_KIND_KEYS.length) return "Tools";
  if (!sel.length) return "Tools \u2022 aucun";
  if (sel.length === 1) return "Tools \u2022 " + traceToolLabel(sel[0]);
  return "Tools +" + sel.length;
}

// input = { family, toolKind, text }. Onglet actif + sous-filtre d'outils +
// recherche. Le texte simple n'est jamais masqué par les onglets.
function traceItemVisible(input, filters) {
  filters = filters || defaultTraceFilters();
  var family = String((input && input.family) || "");
  var tab = String(filters.tab || "all");
  if (tab === "thinking" && family !== "thinking") return false;
  if (tab === "tools" && ["tool", "result", "retry"].indexOf(family) < 0) return false;
  if (tab === "errors" && family !== "error") return false;
  if (tab === "requests" && family !== "request") return false;
  if (tab === "text" && family !== "text" && family !== "") return false;
  if (family === "result" && filters.hideResults) return false;
  var kind = String((input && input.toolKind) || "");
  if ((family === "tool" || family === "result")
      && kind
      && Array.isArray(filters.toolKinds)
      && !traceToolKindSelected(kind, filters.toolKinds)) {
    return false;
  }
  return traceMatchesSearch(input && input.text, filters.search);
}

function applyTraceFilterToNode(node) {
  if (!node || typeof node.getAttribute !== "function") return;
  var family = node.getAttribute("data-family");
  if (!family) return;
  var visible = traceItemVisible({
    family: family,
    toolKind: node.getAttribute("data-tool-kind") || "",
    text: node.textContent || "",
  }, traceFilters);
  if (node.classList && node.classList.toggle) node.classList.toggle("trace-hidden", !visible);
}

function applyTraceFilters(container) {
  container = container || document.getElementById("activity-trace-preview");
  if (!container) return;
  container.querySelectorAll("[data-family]").forEach(applyTraceFilterToNode);
}

function updateTraceCounts() {
  var counts = { all: 0, thinking: 0, tools: 0, errors: 0, requests: 0, text: 0 };
  var kindCounts = {};
  (traceSourceItems || []).forEach(function (it) {
    var fam = eventFamily(it);
    counts.all++;
    if (fam === "thinking") counts.thinking++;
    else if (fam === "tool" || fam === "result" || fam === "retry") counts.tools++;
    else if (fam === "error") counts.errors++;
    else if (fam === "request") counts.requests++;
    else counts.text++; // texte simple (ou famille inconnue)
    if (it && it.kind === "tool") {
      var k = toolKindOf(it) || "other";
      kindCounts[k] = (kindCounts[k] || 0) + 1;
      // Un outil navigateur est un outil MCP : il compte aussi dans MCP.
      if (k === "browser") kindCounts.mcp = (kindCounts.mcp || 0) + 1;
    }
  });
  traceCounts = counts;
  traceToolKindCounts = kindCounts;
  document.querySelectorAll("[data-trace-count]").forEach(function (el) {
    var key = el.getAttribute("data-trace-count");
    el.textContent = String(counts[key] || 0);
  });
  document.querySelectorAll("[data-tool-count]").forEach(function (el) {
    var key = el.getAttribute("data-tool-count");
    el.textContent = String(kindCounts[key] || 0);
  });
}

function renderTraceFilters() {
  var bar = document.getElementById("trace-filters");
  if (!bar) return;
  bar.hidden = !traceContextKey || !activityTraceSessionId;
  updateTraceCounts();
  var chips = document.getElementById("trace-filter-chips");
  var toolsTabBtn = null;
  if (chips) {
    chips.innerHTML = TRACE_TABS.map(function (t) {
      var on = (traceFilters.tab || "all") === t.key;
      var label = t.key === "tools" ? traceToolsLabel() : t.label;
      // Le compteur reste visible sauf quand le libellé Tools porte déjà
      // le sous-filtre (Tools • Bash / Tools +N).
      var showCount = !(t.key === "tools"
        && (traceFilters.toolKinds || []).length !== TRACE_TOOL_KIND_KEYS.length);
      var menuOpen = t.key === "tools" && traceToolsMenuOpen;
      return '<button type="button" role="tab" class="trace-tab' +
        (on ? " trace-tab--active" : "") + (menuOpen ? " trace-tab--menu" : "") +
        '" data-trace-tab="' + t.key + '" aria-selected="' + (on ? "true" : "false") + '"' +
        (t.key === "tools"
          ? ' aria-haspopup="menu" aria-expanded="' + (menuOpen ? "true" : "false") + '"' : '') + '>' +
        '<span class="trace-tab-glyph" aria-hidden="true">' + esc(t.glyph) + '</span>' +
        '<span class="trace-tab-label">' + esc(label) + '</span>' +
        (showCount
          ? ' <span class="trace-chip-count" data-trace-count="' + t.key + '">' +
            (traceCounts[t.key] || 0) + '</span>'
          : '') +
      '</button>';
    }).join("");
    chips.querySelectorAll(".trace-tab").forEach(function (btn) {
      if (btn.getAttribute("data-trace-tab") === "tools") toolsTabBtn = btn;
      btn.addEventListener("click", function () {
        var key = btn.getAttribute("data-trace-tab");
        if (key === "tools") {
          if (traceFilters.tab === "tools") traceToolsMenuOpen = !traceToolsMenuOpen;
          else { traceFilters.tab = "tools"; traceToolsMenuOpen = true; }
        } else {
          traceFilters.tab = key;
          traceToolsMenuOpen = false;
        }
        saveTraceFilters(traceContextKey, traceFilters);
        renderTraceFilters();
        renderActivityTrace();
      });
    });
  }
  var tools = document.getElementById("trace-filter-tools");
  if (tools) {
    tools.hidden = !traceToolsMenuOpen;
    if (traceToolsMenuOpen) {
      var tous = traceFilters.toolKinds.length === TRACE_TOOL_KIND_KEYS.length;
      tools.innerHTML =
        '<div class="trace-tools-actions">' +
          '<button type="button" data-tools-action="toggle">' +
            (tous ? "Tout désélectionner" : "Tout sélectionner") +
          '</button>' +
        '</div>' +
        TRACE_TOOL_KINDS.map(function (t) {
          var on = traceFilters.toolKinds.indexOf(t.key) >= 0;
          return '<button type="button" class="trace-tool-item' + (on ? " trace-tool-item--on" : "") +
            '" data-tool-kind="' + t.key + '" role="menuitemcheckbox" aria-checked="' + (on ? "true" : "false") + '"' +
            (t.key === "mcp" ? ' title="Inclut les outils navigateur (MCP)"' : '') + '>' +
            '<span class="trace-tool-check" aria-hidden="true">' + (on ? "\u2713" : "") + '</span>' +
            '<span class="trace-tool-name">' + esc(t.label) + '</span>' +
            '<span class="trace-tool-count" data-tool-count="' + t.key + '">' +
              (traceToolKindCounts[t.key] || 0) + '</span>' +
          '</button>';
        }).join("");
      tools.querySelectorAll(".trace-tool-item").forEach(function (btn) {
        btn.addEventListener("click", function () {
          // Bascule indépendante : les autres types gardent leur état.
          traceFilters.toolKinds = toggleToolKind(traceFilters.toolKinds, btn.getAttribute("data-tool-kind"));
          saveTraceFilters(traceContextKey, traceFilters);
          renderTraceFilters();
          renderActivityTrace();
        });
    });
      tools.querySelectorAll("[data-tools-action]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var all = traceFilters.toolKinds.length === TRACE_TOOL_KIND_KEYS.length;
          traceFilters.toolKinds = all ? [] : TRACE_TOOL_KIND_KEYS.slice();
          saveTraceFilters(traceContextKey, traceFilters);
          renderTraceFilters();
          renderActivityTrace();
        });
      });
      // Menu flottant sous l'onglet Tools (comme le menu du titre de session).
      if (toolsTabBtn) {
        var rect = toolsTabBtn.getBoundingClientRect();
        var mw = tools.offsetWidth || 240;
        var mh = tools.offsetHeight || 280;
        tools.style.position = "fixed";
        tools.style.left = Math.min(Math.max(4, rect.left),
          Math.max(4, window.innerWidth - mw - 8)) + "px";
        tools.style.top = Math.min(rect.bottom + 4,
          Math.max(4, window.innerHeight - mh - 8)) + "px";
      }
    }
  }
  var search = document.getElementById("trace-filter-search");
  if (search && search.value !== traceFilters.search) search.value = traceFilters.search || "";
  var hide = document.getElementById("trace-filter-hide-results");
  if (hide) hide.checked = !!traceFilters.hideResults;
}

function initTraceFilters() {
  var search = document.getElementById("trace-filter-search");
  if (search) {
    search.addEventListener("input", function () {
      traceFilters.search = search.value || "";
      applyTraceFilters();
    });
  }
  var hide = document.getElementById("trace-filter-hide-results");
  if (hide) {
    hide.addEventListener("change", function () {
      traceFilters.hideResults = !!hide.checked;
      saveTraceFilters(traceContextKey, traceFilters);
      applyTraceFilters();
    });
  }
  // Fermeture du menu Tools au clic extérieur ou avec Échap. pointerdown
  // arrive AVANT le clic qui reconstruit les onglets : le noeud cliqué est
  // encore dans le DOM et la détection d'appartenance reste fiable.
  document.addEventListener("pointerdown", function (e) {
    if (!traceToolsMenuOpen) return;
    var menu = document.getElementById("trace-filter-tools");
    var tab = document.querySelector('[data-trace-tab="tools"]');
    var target = e && e.target;
    if (menu && menu.contains && menu.contains(target)) return;
    if (tab && tab.contains && tab.contains(target)) return;
    traceToolsMenuOpen = false;
    renderTraceFilters();
  });
  document.addEventListener("keydown", function (e) {
    if (!traceToolsMenuOpen || e.key !== "Escape") return;
    traceToolsMenuOpen = false;
    renderTraceFilters();
  });
  window.addEventListener("resize", function () {
    if (!traceToolsMenuOpen) return;
    traceToolsMenuOpen = false;
    renderTraceFilters();
  });
}

function appendChatMessage(role, text, time, metricsOnly, isReasoning, messageId, isTool, tool, file, oldContent, newContent, diffContent, toolContent, duration, reasoning, tools, items, model, seriesEnd, modelProvider, tokS) {
  const container = document.getElementById("chat-conversation");
  if (!container) return;

  // Retirer le message "vide" s'il existe
  const empty = container.querySelector(".chat-empty");
  if (empty) empty.remove();

  const div = document.createElement("div");
  if (messageId) {
    div.dataset.messageId = messageId;
  }

  // Nouveau format : bloc agent avec elements ordonnes (reasoning / outils / texte)
  // Uniquement pour les messages agent : les messages user passent par le rendu classique.
  if (items && items.length && role === "agent") {
    div.className = "chat-message agent";
    // Parent unique : colonne pastille + colonne fragments (tous alignes).
    div.innerHTML =
      '<div class="chat-row chat-row--agent' + (seriesEnd ? ' chat-row--series-end' : '') + '">' +
        agentAvatarHtml(selectedChatAgent) +
        '<div class="chat-col chat-col--agent">' +
          renderAgentBlock(role, items, model, duration, seriesEnd, modelProvider, tokS) +
        '</div>' +
      '</div>';
    container.appendChild(div);
    markLastAgentRow();
    wireAgentBlock(div);
    scrollChatToBottom();
    return;
  }

  if (isTool) {
    rawToolTexts.push({
      tool: tool || "",
      file: file || "",
      text: text || "",
      time: time || "",
    });
    if (rawToolTexts.length > 100) rawToolTexts.shift();
    var resolvedTool = (tool || "Tool").charAt(0).toUpperCase() + (tool || "Tool").slice(1).toLowerCase();
    var resolvedFile = file || "";
    if (!resolvedFile && role === "agent" && !isReasoning) {
      var detectedFromText = detectToolsInText(text || "");
      if (detectedFromText.length > 0) {
        div.className = "chat-message tool";
        div.innerHTML = renderDetectedTools(detectedFromText, text || "");
        wrapToolError(div, text || "");
        container.appendChild(div);
        setupToolContentToggles(div);
        applySyntaxHighlight(div);
        scrollChatToBottom();
        return;
      }
      // Fallback : extraire un chemin de fichier depuis le texte brut de l'outil.
      // OpenCode envoie parfois le JSON de l'outil avec filePath/path à l'intérieur,
      // ex: edit [{'status':..., 'input':{'filePath': 'C:\\...\plan.txt'}}].
      // On ne retient que les tokens qui ressemblent à un chemin.
      resolvedFile = extractFilePathFromText(text || "");
      if (resolvedFile) {
        resolvedTool = (tool || "Tool").charAt(0).toUpperCase() + (tool || "Tool").slice(1).toLowerCase();
        // Afficher un chemin relatif à la racine du projet quand possible :
        // .opencode\agent\ali.md au lieu du chemin absolu.
        resolvedFile = toRelativePath(resolvedFile);
      }
    }
    var isDiffTool = (resolvedTool === "Edit" || resolvedTool === "Write" || resolvedTool === "Patch");
    // Split view style VS Code pour Edit/Write/Patch quand old/new ou diff sont disponibles.
    // Un Write sans fichier reconnu mais avec du contenu s'affiche aussi (contenu brut/markdown).
    if (isDiffTool && (resolvedFile || (resolvedTool === "Write" && newContent)) && (oldContent || newContent || diffContent)) {
      div.className = "chat-message tool";
      div.innerHTML = renderSplitDiff(resolvedTool, resolvedFile || "(sans fichier)", oldContent || "", newContent || "", diffContent || "", text || "");
      wrapToolError(div, text || "");
      container.appendChild(div);
      setupToolContentToggles(div);
      applySyntaxHighlight(div);
      scrollChatToBottom();
      return;
    }
    // Pour Read avec fichier trouvé : badge + fichier seulement, pas le texte brut.
    var displayText;
    if (resolvedFile && !isDiffTool) {
      displayText = "";
    } else if (resolvedFile && isDiffTool) {
      displayText = extractDiffFromText(text || "");
      if (!displayText && resolvedTool === "Write") {
        displayText = extractContentFromText(text || "") || "";
      }
      // Write sans contenu extractible : afficher juste le badge + fichier
      if (!displayText && resolvedTool === "Write") {
        div.className = "chat-message tool";
        div.innerHTML = renderToolSimple(resolvedTool, resolvedFile, toolContent || "");
        wrapToolError(div, text || "");
        container.appendChild(div);
        setupToolContentToggles(div);
        applySyntaxHighlight(div);
        scrollChatToBottom();
        return;
      }
    } else {
      displayText = text || "";
    }
    div.className = "chat-message tool";
    div.innerHTML = renderToolPanel(resolvedTool, resolvedFile, displayText, text || "", toolContent || "");
    wrapToolError(div, text || "");
    container.appendChild(div);
    setupToolContentToggles(div);
    scrollChatToBottom();
    return;
  }

  // Détecter les outils inline (→ Read, ? Edit, → Write, ? Patch) dans les messages agent
  if (role === "agent" && !isReasoning) {
    var detectedTools = detectToolsInText(text || "");
    if (detectedTools.length > 0) {
      div.className = "chat-message tool";
      div.innerHTML = renderDetectedTools(detectedTools, text || "");
      wrapToolError(div, text || "");
      container.appendChild(div);
      setupToolContentToggles(div);
      scrollChatToBottom();
      return;
    }
  }

  if (isReasoning) {
    div.className = "chat-message reasoning";

    const header = document.createElement("div");
    header.className = "reasoning-header";
    header.style.cursor = "pointer";
    header.title = "Afficher / masquer le raisonnement";

    const toggle = document.createElement("span");
    toggle.className = "reasoning-toggle";
    toggle.textContent = "\u25BC"; // chevron down

    const label = document.createElement("span");
    label.className = "reasoning-label";
    label.textContent = (selectedChatAgent ? getAgentDisplayName(selectedChatAgent) : "Agent") + " refléchi" + (duration ? " · " + duration : "");
    label.style.fontStyle = "italic";

    header.appendChild(toggle);
    header.appendChild(label);
    div.appendChild(header);

    const content = document.createElement("div");
    content.className = "reasoning-content";
    content.style.display = "none";

  const body = document.createElement("div");
  body.className = "reasoning-body";
    body.innerHTML = renderChatMarkdown(text, role);

    content.appendChild(body);
    div.appendChild(content);

    header.addEventListener("click", (e) => {
      e.stopPropagation();
      const isOpen = content.style.display === "block";
      content.style.display = isOpen ? "none" : "block";
      toggle.textContent = isOpen ? "\u25BC" : "\u25B2"; // down / up
    });

    container.appendChild(div);
    scrollChatToBottom();
    return;
  }

  // Marquer les bulles user lancees par watch-work (prompts contenant
  // "Sayrhazi task ") pour les distinguer des messages saisis a la main.
  var isWatchWorkUser = (role === "user" && text && String(text).indexOf("Sayrhazi task ") !== -1);
  div.className = "chat-message " + role + (metricsOnly ? " metrics-only" : "") + (isWatchWorkUser ? " watch-work" : "");
  if (messageId) div.dataset.messageId = messageId;
  if (role === "user") div.__liveItems = Array.isArray(items) ? items.slice() : [];

  // Images jointes via « + » : miniature au-dessus de la bulle utilisateur,
  // dans la même colonne qu'elle (la pastille reste dans sa colonne à part).
  var userImagesWrap = null;
  if (role === "user" && Array.isArray(items)) {
    var imageItems = items.filter(function (it) {
      if (!it || !isImageAttachment(it)) return false;
      // Sans URL affichable (data: ou http), pas d'<img> cassee : un chip texte.
      var url = String(it.url || "");
      if (url.indexOf("data:") !== 0 && url.indexOf("http") !== 0) return false;
      var sp = String(it.source_path || "");
      if (sp && sp.indexOf("data:") !== 0 && sp.indexOf("http") !== 0) return false;
      return true;
    });
    if (imageItems.length) {
      var imgWrap = document.createElement("div");
      imgWrap.className = "chat-user-images";
      imgWrap.innerHTML = imageItems.map(function (a) {
        return '<img class="chat-user-image" src="' + esc(a.url || "") + '" alt="' + esc(a.file || a.filename || "image") + '" />';
      }).join("");
      userImagesWrap = imgWrap;
    }
  }

  const bubble = document.createElement("div");
  bubble.className = "chat-bubble";

  const body = document.createElement("div");
  body.className = "chat-bubble-body";
  const pastedBlock = role === "user" && String(text || "").indexOf("\n") >= 0;
  if (pastedBlock) {
    // Bloc collé (console, logs, code) : texte brut préservé, sans Markdown -
    // les tildes et tirets du terminal ne doivent pas devenir barré/listes.
    body.classList.add("chat-bubble-body--plain");
    body.innerHTML = colorizeUserMentions(esc(text || ""));
  } else {
    body.innerHTML = renderChatMarkdown(text, role);
    if (role === "user") {
      body.innerHTML = colorizeUserMentions(body.innerHTML);
    }
  }
  bubble.appendChild(body);

  applySyntaxHighlight(body);

  const timeEl = document.createElement("span");
  timeEl.className = "chat-time";

  if (role === "user") {
    // Bulle user : l'heure sort de la bulle et passe sous celle-ci (comme le
    // pied modele/duree de l'agent). Le chevron de depliage reste dans la bulle.
    // Le bouton ↩ ouvre le revert (modal A) ; tant qu'aucun envoi ne suit, la
    // suppression definitive n'a pas lieu (API OpenCode : cleanup à l'envoi).
    const foldToggle = document.createElement("button");
    foldToggle.className = "chat-fold-toggle";
    foldToggle.type = "button";
    foldToggle.textContent = "\u25BC";
    foldToggle.title = "Dérouler / replier le message";
    foldToggle.style.display = "none";
    foldToggle.addEventListener("click", (e) => {
      e.stopPropagation();
      var expanded = body.classList.toggle("expanded");
      foldToggle.textContent = expanded ? "\u25B2" : "\u25BC";
    });
    // Bulles des items joints via « + » : même forme que dans le composer,
    // placées en bas de la bulle utilisateur.
    if (Array.isArray(items)) {
      var userAttachItems = items.filter(function (it) {
        if (!(it && (it.kind === "tool") &&
          (String(it.tool || "").toUpperCase() === "FILE" || it.url || it.mime))) return false;
        if (isImageAttachment(it)) return false;
        var sp = String(it.source_path || "");
        if (sp && sp.indexOf("data:") !== 0 && sp.indexOf("http") !== 0) return false;
        return true;
      });
      if (userAttachItems.length) {
        var attachWrap = document.createElement("div");
        attachWrap.className = "chat-user-attachments";
        attachWrap.innerHTML = userAttachItems.map(function (a) {
          var folderIcon = a.directory ? "📁 " : "";
          var label = folderIcon + esc(a.file || a.filename || "fichier") +
            (a.size ? ' <span class="chat-attach-chip-size">' + esc(formatFileSize(a.size)) + "</span>" : "");
          return '<div class="chat-attach-chip"><span class="chat-attach-chip-name">' + label + '</span></div>';
        }).join("");
        bubble.appendChild(attachWrap);
      }
    }
    bubble.appendChild(foldToggle);
    bubble.classList.add("chat-bubble-foldable");

    timeEl.className = "chat-time chat-time-outside chat-user-bar";
    timeEl.setAttribute("aria-label", "Actions du message");
    timeEl.innerHTML =
      '<button type="button" class="chat-icon-btn" data-action="revert" title="Revert - revenir à ce message" aria-label="Revert">↩</button>' +
      '<span class="chat-icon-separator" aria-hidden="true">•</span>' +
      '<button type="button" class="chat-icon-btn" data-action="copy" title="Copier le message" aria-label="Copier le message">copy</button>' +
      '<span class="chat-icon-separator" aria-hidden="true">•</span>' +
      '<span class="chat-time-text">' + esc(time + (duration ? " · " + duration : "")) + '</span>';
    timeEl.querySelector('[data-action="revert"]').addEventListener("click", async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      let id = messageId || "";
      if (!id) {
        console.log("[revert] id manquant sur la bulle live, résolution serveur…");
        await ensureLiveUserMessageId(div);
        id = div.dataset.messageId || "";
      }
      console.log("[revert] clic ↩ message", id || "(sans id)", "dans la session", currentSessionId);
      if (!id) {
        appendChatMessage("system", "Revert impossible : impossible de résoudre l'identifiant du message. Rechargez la page.", nowTime());
        return;
      }
      openRevertModal(div, text || "", id);
    });
    timeEl.querySelector('[data-action="copy"]').addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      copyTextToClipboard(text || "", ev.currentTarget);
    });
    const col = document.createElement("div");
    col.className = "chat-col chat-col--user";
    if (userImagesWrap) col.appendChild(userImagesWrap);
    col.appendChild(bubble);
    col.appendChild(timeEl);
    const row = document.createElement("div");
    row.className = "chat-row chat-row--user";
    row.appendChild(col);
    const userAvatar = document.createElement("span");
    userAvatar.className = "avatar avatar-user";
    userAvatar.setAttribute("aria-hidden", "true");
    userAvatar.textContent = "U";
    row.appendChild(userAvatar);
    div.appendChild(row);
    container.appendChild(div);
    setupUserFold(div);
    scrollChatToBottom();
    return;
  }

  timeEl.textContent = time + (duration ? " · " + duration : "");
  bubble.appendChild(timeEl);
  if (role === "agent") {
    const row = document.createElement("div");
    row.className = "chat-row chat-row--agent" + (seriesEnd ? " chat-row--series-end" : "");
    const col = document.createElement("div");
    col.className = "chat-col chat-col--agent";
    col.appendChild(bubble);
    const avatar = document.createElement("span");
    avatar.className = "avatar avatar-agent";
    const color = AGENT_COLORS[selectedChatAgent] || "";
    if (color) avatar.style.setProperty("--agent", color);
    avatar.textContent = agentMonogram(selectedChatAgent);
    avatar.setAttribute("aria-hidden", "true");
    avatar.title = getAgentDisplayName(selectedChatAgent);
    row.appendChild(avatar);
    row.appendChild(col);
    div.appendChild(row);
    markLastAgentRow();
  } else {
    div.appendChild(bubble);
  }
  container.appendChild(div);
  scrollChatToBottom();
}

// Affiche le chevron de deploiement d'une bulle user uniquement si le
// contenu depasse la hauteur limite (mesure realisee apres insertion dans le DOM).
function setupUserFold(container) {
  var bodies = container.querySelectorAll(".chat-message.user .chat-bubble-body");
  for (var i = 0; i < bodies.length; i++) {
    (function (body) {
      var toggle = container.querySelector(".chat-fold-toggle");
      if (!toggle) return;
      toggle.style.display = (body.scrollHeight > body.clientHeight + 2) ? "block" : "none";
    })(bodies[i]);
  }
}

// Copie un texte dans le presse-papier. Utilise l'API clipboard quand elle est
// disponible, sinon bascule sur un textarea invisible + execCommand('copy').
function copyTextToClipboard(text, button) {
  const value = String(text || "");
  const feedback = function () {
    if (!button) return;
    const avant = button.textContent;
    button.textContent = "copié";
    button.classList.add("chat-icon-btn-ok");
    setTimeout(function () {
      button.textContent = avant;
      button.classList.remove("chat-icon-btn-ok");
    }, 1400);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(value).then(feedback, feedback);
    return;
  }
  const ta = document.createElement("textarea");
  ta.value = value;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "0";
  ta.style.left = "0";
  ta.style.opacity = "0";
  ta.style.pointerEvents = "none";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  ta.setSelectionRange(0, ta.value.length);
  try { document.execCommand("copy"); } catch (e) { /* ignore */ }
  document.body.removeChild(ta);
  feedback();
}

// Promesse de scroll : tant que l'utilisateur n'a pas scrollé vers le haut,
// on suit automatiquement le fond pendant le streaming.
let chatStickToBottom = true;
function chatAttachStickListener() {
  const container = document.getElementById("chat-conversation");
  if (!container || container.dataset.stickReady) return;
  container.dataset.stickReady = "1";
  // Un seul indicateur : la position réelle. Tout scroll de l'utilisateur
  // (y compris le nôtre, toujours au fond) réaligne la sentinelle - pas de
  // drapeau intermédiaire qui raterait un événement.
  container.addEventListener("scroll", function () {
    chatStickToBottom = isNearBottom(container);
  }, { passive: true });
  container.addEventListener("wheel", function (e) {
    if (e.deltaY < 0) chatStickToBottom = false;
  }, { passive: true });
  container.addEventListener("touchmove", function () { chatStickToBottom = false; }, { passive: true });
}
function isNearBottom(container) {
  return container.scrollHeight - container.scrollTop - container.clientHeight < 80;
}
function scrollChatToBottom() {
  chatAttachStickListener();
  const container = document.getElementById("chat-conversation");
  if (container && chatStickToBottom) {
    container.scrollTop = container.scrollHeight;
  }
}

/* --- SSE streaming (étape 4 du plan) --- */

function connectSSE(sessionId) {
  if (sseSessionId === sessionId && eventSource !== null && sseConnected) {
    return;
  }
  disconnectSSE();

  sseSessionId = sessionId;
  const url = "/api/chat/global/event?session_id=" + encodeURIComponent(sessionId);

  try {
    eventSource = new EventSource(url);

    eventSource.onopen = function () {
      sseConnected = true;
      console.log("[SSE] connecté pour session " + sessionId);
    };

    eventSource.onmessage = function (e) {
      try {
        const data = JSON.parse(e.data);
        handleSSEEvent(data);
      } catch (err) {
        console.error("[SSE] erreur parsing message:", err);
      }
    };

    eventSource.onerror = function (err) {
      console.error("[SSE] erreur:", err);
      disconnectSSE();
      scheduleReconnect(sessionId);
    };
  } catch (err) {
    console.error("[SSE] impossible de se connecter:", err);
    scheduleReconnect(sessionId);
  }
}

function disconnectSSE() {
  if (eventSource !== null) {
    try {
      eventSource.close();
    } catch (err) {
      // ignore
    }
    eventSource = null;
  }
  sseConnected = false;
  sseSessionId = null;
}

function scheduleReconnect(sessionId) {
  if (sseReconnectTimeout !== null) {
    clearTimeout(sseReconnectTimeout);
  }
  sseReconnectTimeout = setTimeout(function () {
    sseReconnectTimeout = null;
    connectSSE(sessionId);
  }, 3000);
}

function handleSSEEvent(data) {
  if (!data || !data.session_id) {
    return;
  }

  if (sseSessionId && data.session_id !== sseSessionId) {
    return;
  }

  const eventType = data.event || data.type || "";

  switch (eventType) {
    case "message.updated":
    case "message.part.updated":
      handleMessageUpdated(data);
      break;
    case "message.part.removed":
      handleMessagePartRemoved(data);
      break;
    case "session.status":
      handleSessionStatus(data);
      break;
    case "session.idle":
      handleSessionIdle(data);
      break;
    case "session.error":
      handleSessionError(data);
      break;
    case "permission.asked":
      handlePermissionAsked(data);
      break;
    case "permission.replied":
      handlePermissionReplied(data);
      break;
    default:
      // événements ignorés pour l'instant
      break;
  }
}

function handleMessageUpdated(data) {
  if (!data) {
    return;
  }

  var existing = null;

  if (data.message_id) {
    existing = document.querySelector('[data-message-id="' + data.message_id + '"]');
  }

  if (!existing) {
    // Fallback : cibler le dernier message agent affiché (placeholder SSE)
    var agents = document.querySelectorAll(".chat-message.agent");
    if (agents.length > 0) {
      existing = agents[agents.length - 1];
    }
  }

  if (!existing) {
    return;
  }

  var bubble = existing.querySelector(".chat-bubble");
  if (!bubble) {
    return;
  }

  var html = "";
  if (data.text) {
    html = renderChatMarkdown(data.text, "agent");
  } else if (data.parts && Array.isArray(data.parts)) {
    html = data.parts
      .map(function (p) { return p.text || ""; })
      .join("");
    html = renderChatMarkdown(html, "agent");
  }

  if (html) {
    bubble.innerHTML = html;
    applySyntaxHighlight(bubble);
  }
}

function handleMessagePartRemoved(data) {
  console.log("[SSE] message.part.removed:", data);
}

function handleSessionStatus(data) {
  console.log("[SSE] session.status:", data);
}

function handleSessionIdle(data) {
  console.log("[SSE] session.idle:", data);
}

function handleSessionError(data) {
  console.log("[SSE] session.error:", data);
}

function handlePermissionAsked(data) {
  console.log("[SSE] permission.asked:", data);
}

function handlePermissionReplied(data) {
  console.log("[SSE] permission.replied:", data);
}

// Etat explicite du bouton d'envoi : "send" (prêt) ou "stop" (attente d'une
// réponse agent). Avant, un simple interrupteur togglé deux fois par clic sur
// le bouton, une fois par la touche Entree : le bouton restait bloqué sur
let stopArmed = false;
let stopArmedTimer = null;
const STOP_ARM_TIMEOUT_MS = 5000;

function disarmStop() {
  stopArmed = false;
  if (stopArmedTimer) { clearTimeout(stopArmedTimer); stopArmedTimer = null; }
  const btn = document.getElementById("chat-send-btn");
  if (!btn) return;
  if (btn.classList.contains("stop-armed")) {
    btn.classList.remove("stop-armed");
    btn.title = "Réponse de l'agent en cours...";
    btn.setAttribute("aria-label", "Réponse de l'agent en cours");
  }
}

function armStop() {
  const btn = document.getElementById("chat-send-btn");
  if (!btn) return;
  stopArmed = true;
  btn.classList.add("stop-armed");
  btn.title = "Cliquer encore pour interrompre";
  btn.setAttribute("aria-label", "Cliquer encore pour interrompre l'agent");
  if (stopArmedTimer) clearTimeout(stopArmedTimer);
  stopArmedTimer = setTimeout(function () {
    disarmStop();
  }, STOP_ARM_TIMEOUT_MS);
}

// "stop" pour les envois au clavier.
function setSendButtonState(mode) {
  disarmStop();
  const btn = document.getElementById("chat-send-btn");
  if (!btn) return;
  if (mode === "stop") {
    btn.classList.add("stop");
    btn.textContent = "\u25A0";
    btn.title = "Réponse de l'agent en cours...";
    btn.setAttribute("aria-label", "Réponse de l'agent en cours");
    btn.disabled = false;
  } else {
    btn.classList.remove("stop");
    btn.textContent = "\u2191";
    btn.title = "Envoyer";
    btn.setAttribute("aria-label", "Envoyer");
    btn.disabled = false;
  }
}

function toggleAttachPanel() {
  const btn = document.getElementById("chat-attach-btn");
  const panel = document.getElementById("chat-attach-panel");
  if (!btn || !panel) return;
  const show = panel.style.display !== "block";
  panel.style.display = show ? "block" : "none";
}

// ---------------------------------------------------------------------------
// Pièces jointes uploadées via le bouton « + » : liste composée
// [{url: dataUrl, filename, mime, size}]. Envoys pendant le prochain prompt
// au serveur (OpenCodeServer.prompt_async) qui convertit en parts OpenCode
// avec mime + url + mention.
// ---------------------------------------------------------------------------
var composerAttachments = [];
var composerAttachmentsBySession = {};

function stashComposerAttachments(sid) {
  if (!sid) return;
  composerAttachmentsBySession[sid] = (composerAttachments || []).slice();
}

function restoreComposerAttachments(sid) {
  composerAttachments = Array.isArray(composerAttachmentsBySession[sid])
    ? composerAttachmentsBySession[sid].slice()
    : [];
  renderComposerAttachments();
  updateSendButtonAvailability();
}

function formatFileSize(n) {
  if (!n || n < 0) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + " KB";
  return (n / (1024 * 1024)).toFixed(1) + " MB";
}

function renderComposerAttachments() {
  var list = document.getElementById("chat-attach-list");
  if (!list) return;
  if (!composerAttachments.length) {
    list.innerHTML = "";
    list.hidden = true;
    return;
  }
  var imageHtml = "";
  var fileHtml = "";
  composerAttachments.forEach(function (a, i) {
    var clearBtn = '<button type="button" class="chat-attach-chip-clear" data-idx="' + i + '" title="Retirer"><span aria-hidden="true">&times;</span></button>';
    if (isImageAttachment(a)) {
      imageHtml += '<div class="chat-attach-thumb">'
        + '<img src="' + esc(a.url || "") + '" alt="' + esc(a.filename || "image") + '" />'
        + clearBtn + '</div>';
    } else {
      var folderIcon = a.directory ? "📁 " : "";
      var label = folderIcon + esc(a.filename || "fichier") + (a.size ? ' <span class="chat-attach-chip-size">' + esc(formatFileSize(a.size)) + "</span>" : "");
      fileHtml += '<div class="chat-attach-chip">'
        + '<span class="chat-attach-chip-name">' + label + '</span>'
        + clearBtn + '</div>';
    }
  });
  var html = "";
  if (imageHtml) html += '<div class="chat-attach-images">' + imageHtml + '</div>';
  if (fileHtml) html += '<div class="chat-attach-files">' + fileHtml + '</div>';
  list.innerHTML = html;
  list.innerHTML = html;
  list.hidden = false;
  list.querySelectorAll(".chat-attach-chip-clear").forEach(function (btn) {
    btn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      var idx = parseInt(btn.getAttribute("data-idx"), 10);
      if (!isNaN(idx)) {
        composerAttachments.splice(idx, 1);
        renderComposerAttachments();
        updateSendButtonAvailability();
      }
    });
  });
}

function clearComposerAttachments() {
  composerAttachments = [];
  renderComposerAttachments();
}

function readFileAsDataUrl(file) {
  if (!file) return;
  var isImage = String(file.type || "").toLowerCase().indexOf("image/") === 0 ||
    /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(String(file.name || ""));
  if (isImage) {
    var imgCount = composerAttachments.filter(function (a) { return isImageAttachment(a); }).length;
    if (imgCount >= 10) {
      showMentionWarning("Limite atteinte : 10 images maximum par message.");
      return;
    }
  }
  if (file.size > 10 * 1024 * 1024) {
    showMentionWarning("Pièce jointe trop grande pour Sayrhazi (>10 MB) : " + esc(file.name || "fichier") + ".");
    return;
  }
  var reader = new FileReader();
  reader.onload = function () {
    composerAttachments.push({
      url: String(reader.result || ""),
      filename: file.name || "fichier",
      mime: file.type || "text/plain",
    });
    renderComposerAttachments();
    updateSendButtonAvailability();
  };
  reader.onerror = function () {
    showMentionWarning("Erreur de lecture du fichier : " + esc(file.name || "fichier") + ".");
  };
  reader.readAsDataURL(file);
}

function toggleAttachPanel() {
  const btn = document.getElementById("chat-attach-btn");
  const panel = document.getElementById("chat-attach-panel");
  if (!btn || !panel) return;
  const show = panel.style.display !== "block";
  panel.style.display = show ? "block" : "none";
}

function startAttachFilePicker() {
  const input = document.getElementById("chat-attach-file-input");
  if (!input) return;
  input.value = "";
  input.click();
}

function startAttachDirectoryPicker() {
  const input = document.getElementById("chat-attach-dir-input");
  if (!input) return;
  input.value = "";
  input.click();
}

function attachDirectoryFromPicker(files) {
  var list = files ? Array.prototype.slice.call(files) : [];
  if (!list.length) {
    showMentionWarning("Répertoire vide : aucune pièce jointe.");
    return;
  }
  var top = "";
  for (var i = 0; i < list.length; i++) {
    var rel = list[i].webkitRelativePath || list[i].name || "";
    var first = rel.split("/")[0] || rel.split("\\")[0] || "";
    if (first) { top = first; break; }
  }
  if (!top) {
    showMentionWarning("Impossible de déterminer le répertoire sélectionné.");
    return;
  }
  composerAttachments.push({ path: top, filename: top, directory: true });
  renderComposerAttachments();
  updateSendButtonAvailability();
}

function wireAttachInputs() {
  const fileInput = document.getElementById("chat-attach-file-input");
  const dirInput = document.getElementById("chat-attach-dir-input");
  if (fileInput && !fileInput.__wiredAttach) {
    fileInput.__wiredAttach = true;
    fileInput.addEventListener("change", function () {
      var files = fileInput.files ? Array.prototype.slice.call(fileInput.files) : [];
      fileInput.value = "";
      const panel = document.getElementById("chat-attach-panel");
      if (panel) panel.style.display = "none";
      files.forEach(readFileAsDataUrl);
    });
  }
  if (dirInput && !dirInput.__wiredAttach) {
    dirInput.__wiredAttach = true;
    dirInput.addEventListener("change", function () {
      var files = dirInput.files ? Array.prototype.slice.call(dirInput.files) : [];
      dirInput.value = "";
      const panel = document.getElementById("chat-attach-panel");
      if (panel) panel.style.display = "none";
      attachDirectoryFromPicker(files);
    });
  }
}

function handleAttachAction(action) {
  const panel = document.getElementById("chat-attach-panel");
  if (panel) panel.style.display = "none";
  if (action === "files") startAttachFilePicker();
  else if (action === "directory") startAttachDirectoryPicker();
}

function closeAttachPanelOnClickOutside(e) {
  const btn = document.getElementById("chat-attach-btn");
  const panel = document.getElementById("chat-attach-panel");
  if (!btn || !panel) return;
  if (!btn.contains(e.target) && !panel.contains(e.target)) {
    panel.style.display = "none";
  }
}

/* Modèle dans le composer : même résolution que la TUI OpenCode.
   Le serveur applique la règle « la modification la plus récente gagne » :
   fiche éditée après la dernière activité de la discussion > dernier message
   utilisateur > modèle de session > fiche. Le choix explicite du box est
   mémorisé par session, pour la version de fiche où il a été fait, et
   enregistré dans la session OpenCode. */
let agentDefaultModel = null;   // {providerID, modelID, name, providerName, free, source} - résolu
let selectedModel = null;       // même forme - choix explicite pour la session ouverte
let agentFicheModel = null;     // fiche courante de l'agent (réponse /api/chat/current-model)

const MODEL_STASH_KEY = "sayrhazi.model";
const MODEL_RECENT_KEY = "sayrhazi.model.recent";

function modelKey(m) {
  return m && m.providerID && m.modelID ? m.providerID + "/" + m.modelID : "";
}

function modelStashKey(sessionId) {
  return MODEL_STASH_KEY + "." + (sessionId || "default");
}
function readModelStash(sessionId) {
  try { return JSON.parse(sessionStorage.getItem(modelStashKey(sessionId)) || "null"); } catch (e) { return null; }
}
function writeModelStash(sessionId, sel) {
  try {
    if (sel) sessionStorage.setItem(modelStashKey(sessionId), JSON.stringify(sel));
    else sessionStorage.removeItem(modelStashKey(sessionId));
  } catch (e) { /* ignore */ }
}
function readModelRecent() {
  try {
    const raw = JSON.parse(sessionStorage.getItem(MODEL_RECENT_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter(x => x && typeof x.providerID === "string" && typeof x.modelID === "string").slice(0, 5) : [];
  } catch (e) { return []; }
}
function rememberRecent(sel) {
  if (!sel) return;
  function keyOf(x) { return x.providerID + "/" + x.modelID + "/" + (x.variant || ""); }
  var self = { providerID: sel.providerID, modelID: sel.modelID, variant: sel.variant || "" };
  var next = [self]
    .concat(readModelRecent().filter(x => keyOf(x) !== keyOf(self)))
    .slice(0, 5);
  try { sessionStorage.setItem(MODEL_RECENT_KEY, JSON.stringify(next)); } catch (e) { /* ignore */ }
}

function prettyVariant(v) {
  v = v && typeof v === "object" ? String(v.id || "") : String(v || "");
  return v ? v.charAt(0).toUpperCase() + v.slice(1) : "";
}

function composerModel() {
  return selectedModel || agentDefaultModel || null;
}
function renderComposerModel() {
  const el = document.getElementById("chat-composer-model");
  if (!el) return;
  const agentLabel = selectedChatAgent ? getAgentDisplayName(selectedChatAgent) : "";
  const m = composerModel();
  var html = "";
  if (agentLabel) html += '<span class="chat-composer-model-agent">' + esc(agentLabel) + '</span>';
  if (m) {
    if (html) html += '<span class="chat-composer-model-sep" aria-hidden="true">•</span>';
    html += '<span class="chat-composer-model-name">' + esc(m.name) + '</span>';
    if (m.providerName || m.providerID) {
      html += '<span class="chat-composer-model-sep" aria-hidden="true">•</span>';
      html += '<span class="chat-composer-model-provider">' + esc(m.providerName || m.providerID) + '</span>';
    }
    if (m.variant) {
      html += '<span class="chat-composer-model-sep" aria-hidden="true">•</span>';
      html += '<span class="chat-composer-model-variant">' + esc(prettyVariant(m.variant)) + '</span>';
    }
  }
  if (!html) html = '<span class="chat-composer-model-name">Modèle par défaut</span>';
  el.innerHTML = html;
  el.title = m
    ? "Modèle de la discussion - cliquer pour changer"
    : "Catalogue indisponible - cliquer pour réessayer";
}

// Rafraîchit le modèle affiché pour l'agent et la discussion ouverts.
// La résolution vient du serveur (même ordre que la TUI). Idempotent ; un
// résultat arrivé après un changement d'agent/discussion est ignoré.
async function refreshComposerModel(opts) {
  if (!selectedChatAgent) { renderComposerModel(); return; }
  var agentAtCall = selectedChatAgent;
  var sessionAtCall = currentSessionId;
  // keepSelection : un choix explicite du box reste prioritaire (envoi).
  var keepSelection = !!(opts && opts.keepSelection);
  try {
    var url = "/api/chat/current-model?agent=" + encodeURIComponent(agentAtCall);
    if (sessionAtCall) url += "&session=" + encodeURIComponent(sessionAtCall);
    const resp = await fetch(url);
    const data = await resp.json().catch(function () { return {}; });
    if (selectedChatAgent !== agentAtCall || currentSessionId !== sessionAtCall) return;
    if (resp.ok && data && data.ok && data.model) {
      agentFicheModel = data.agentModel || null;
      var ficheKey = modelKey(agentFicheModel);
      // Un choix explicite n'est valable que pour la version de fiche où il a été fait.
      if (!keepSelection && selectedModel && ficheKey && selectedModel.fiche !== ficheKey) {
        selectedModel = null;
        writeModelStash(sessionAtCall, null);
      }
      agentDefaultModel = data.model;
      agentDefaultModel.source = data.source || "";
    }
  } catch (err) {
    console.error("[model] résolution indisponible", err);
  }
  renderComposerModel();
}

// Modèle à envoyer avec le message : exactement celui affiché, comme la TUI
// qui transmet sa sélection à chaque tour.
function composerModelForSend() {
  var m = composerModel();
  if (!m) return undefined;
  var out = { providerID: m.providerID, modelID: m.modelID };
  if (m.variant) out.variant = m.variant;
  return out;
}

// Enregistre le choix dans la session OpenCode (même API que la TUI).
// La requête est retenue pour que l'envoi suivant attende l'alignement de la
// session avant de poster le prompt.
var pendingModelPersist = null;
function persistSessionModel(sel) {
  if (!currentSessionId || !sel) return;
  pendingModelPersist = fetch("/api/chat/session/" + encodeURIComponent(currentSessionId) + "/model", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ providerID: sel.providerID, modelID: sel.modelID, variant: sel.variant || undefined }),
  }).catch(function (err) { console.error("[model] session non mise à jour", err); });
}

function selectComposerModel(sel) {
  selectedModel = {
    providerID: sel.providerID,
    modelID: sel.modelID,
    name: sel.name || sel.modelID,
    providerName: sel.providerName || sel.providerID,
    free: !!sel.free,
    variant: sel.variant ? String(sel.variant).toLowerCase() : "",
    // Version de fiche sous laquelle ce choix a été fait : une fiche
    // modifiée plus tard invalidera ce choix.
    fiche: modelKey(agentFicheModel),
  };
  writeModelStash(currentSessionId, selectedModel);
  persistSessionModel(selectedModel);
  rememberRecent(selectedModel);
  renderComposerModel();
}

function formatTokens(n) {
  var num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return "";
  return num.toLocaleString("fr-FR");
}

// ---------------------------------------------------------------------------
// Tooltip flottant modèle (façon OpenCode Desktop) — un seul élément ancré
// sur le row hovered/focused ; affiche Entrées et Raisonnement.
// ---------------------------------------------------------------------------
function getFloatTooltipCapabilities(item) {
  var rawCaps = item.getAttribute("data-capabilities");
  var rawMods = item.getAttribute("data-modalities");
  var caps = null;
  var mods = null;
  try { caps = rawCaps ? JSON.parse(rawCaps) : null; } catch (e) { caps = null; }
  try { mods = rawMods ? JSON.parse(rawMods) : null; } catch (e) { mods = null; }
  var inputs = [];
  if (caps && caps.input && typeof caps.input === "object") {
    ["text", "image", "audio", "video", "pdf"].forEach(function (k) {
      if (caps.input[k]) inputs.push(k);
    });
  } else if (mods && Array.isArray(mods)) {
    inputs = mods.map(function (v) { return String(v).toLowerCase(); });
  }
  var reasoning = caps && typeof caps.reasoning === "boolean" ? !!caps.reasoning : false;
  return { inputs: inputs, reasoning: reasoning };
}

function ensureFloatTooltip() {
  var tip = document.getElementById("model-float-tooltip");
  if (tip) return tip;
  tip = document.createElement("div");
  tip.id = "model-float-tooltip";
  tip.className = "model-float-tooltip";
  tip.hidden = true;
  document.body.appendChild(tip);
  return tip;
}

function showFloatTooltip(item) {
  var tip = ensureFloatTooltip();
  var info = getFloatTooltipCapabilities(item);
  var providerID = item.getAttribute("data-provider") || "";
  var modelID = item.getAttribute("data-id") || "";
  var fullModelId = providerID + (modelID ? "/" + modelID : "");
  var inputsText = info.inputs.length ? info.inputs.join(", ") : "aucun";
  var reasoningText = info.reasoning ? "Raisonnement" : "Pas de raisonnement";
  tip.innerHTML =
    '<div class="model-float-tooltip-line"><span class="model-float-tooltip-label">Entrées</span>' +
    '<span class="model-float-tooltip-value">' + esc(inputsText) + '</span></div>' +
    '<div class="model-float-tooltip-line"><span class="model-float-tooltip-label">Raisonnement</span>' +
    '<span class="model-float-tooltip-value">' + esc(reasoningText) + '</span></div>' +
    '<div class="model-float-tooltip-line model-float-tooltip-copy" data-copy="' + escAttr(fullModelId) + '"><span class="model-float-tooltip-label">ProviderID</span>' +
    '<span class="model-float-tooltip-value">' + esc(fullModelId || "—") + '</span></div>';
  tip.hidden = false;
  tip.style.visibility = "hidden";
  tip.style.left = "0px";
  tip.style.top = "0px";
  var r = item.getBoundingClientRect();
  var width = tip.offsetWidth || 240;
  var height = tip.offsetHeight || 60;
  // OpenCode Desktop : tooltip à droite du sélecteur, aligné en haut avec la ligne survolée.
  var left = r.right + 6;
  if (left + width > window.innerWidth - 8) {
    left = Math.max(8, r.left - width - 6);
  }
  var top = Math.max(8, Math.min(r.top, window.innerHeight - height - 8));
  tip.style.left = left + "px";
  tip.style.top = top + "px";
  tip.style.visibility = "visible";
}

function hideFloatTooltip() {
  var tip = document.getElementById("model-float-tooltip");
  if (tip) tip.hidden = true;
}

function modelRowHtml(item) {
  var providerName = item.providerName || item.providerID;
  var variants = (Array.isArray(item.variants) ? item.variants : [])
    .map(function (v) { return v && typeof v === "object" ? String(v.id || "") : String(v || ""); })
    .filter(Boolean);
  var currentVariant = selectedModel && selectedModel.providerID === item.providerID && selectedModel.modelID === item.modelID ? String(selectedModel.variant || "") : null;
  var isCurrent = currentVariant !== null;
  var contextHtml = item.context ? '<span class="model-item-ctx" title="Contexte">- ' + esc(formatTokens(item.context)) + '</span>' : '';
  var flags = '';
  if (isCurrent) flags += '<span class="model-item-check" aria-hidden="true">✓</span>';
  if (variants.length) flags += '<span class="model-item-arrow" aria-hidden="true">→</span>';
  if (item.free) flags += '<span class="model-badge model-badge--free">FREE</span>';
  var searchHay = (item.name + ' ' + item.modelID + ' ' + providerName).toLowerCase();
  var capsJson = item.capabilities ? escAttr(JSON.stringify(item.capabilities)) : "";
  var modsJson = item.modalities && Array.isArray(item.modalities.input) ? escAttr(JSON.stringify(item.modalities.input)) : "";
  return '<div class="model-item-wrap">'
    + '<button type="button" class="model-item' + (isCurrent ? ' model-item--current' : '') + (variants.length ? ' model-item--has-variants' : '') + '" data-provider="' + escAttr(item.providerID) + '" data-id="' + escAttr(item.modelID) + '" data-name="' + escAttr(item.name) + '" data-provider-name="' + escAttr(providerName) + '" data-free="' + (item.free ? '1' : '0') + '" data-context="' + escAttr(item.context || 0) + '" data-variants="' + escAttr(variants.join(",")) + '" data-search="' + escAttr(searchHay) + '" data-capabilities="' + capsJson + '" data-modalities="' + modsJson + '">'
    + '<span class="model-item-name">' + esc(item.name) + '</span>'
    + '<span class="model-item-sep" aria-hidden="true"> </span>'
    + '<span class="model-item-provider">' + esc(providerName) + '</span>'
    + contextHtml
    + '<span class="model-item-flags">' + flags + '</span>'
    + '</button>'
    + '</div>';
}

async function openModelModal() {
  // La fiche de l'agent doit être à jour AVANT le choix : la sélection est
  // mémorisée pour cette version de fiche et ne doit pas être invalidée
  // ensuite par une résolution plus récente.
  await refreshComposerModel();
  var catalog;
  try {
    var resp = await fetch("/api/chat/providers");
    var data = await resp.json().catch(function () { return {}; });
    if (!resp.ok || !data || !data.ok) {
      showChatErrorModal("Modèles", (data && data.message) || "Catalogue indisponible - OpenCode ne répond pas.");
      return;
    }
    catalog = Array.isArray(data.providers) ? data.providers : [];
  } catch (err) {
    console.error("[model] catalogue indisponible", err);
    showChatErrorModal("Modèles", "Erreur de connexion au serveur lors de la récupération du catalogue.");
    return;
  }
  if (!catalog.length) {
    showChatErrorModal("Modèles", "OpenCode ne renvoie aucun modèle pour le moment.");
    return;
  }

  var available = {};
  catalog.forEach(function (p) {
    p.models.forEach(function (m) { available[p.id + "/" + m.id] = { providerID: p.id, modelID: m.id, name: m.name, providerName: p.name, free: !!m.free, context: m.context || 0, variants: m.variants || [], capabilities: m.capabilities || null, modalities: m.modalities || null }; });
  });
  var recent = readModelRecent().map(function (r) {
    var hit = available[r.providerID + "/" + r.modelID];
    return hit ? Object.assign({}, hit, { variant: r.variant || "" }) : null;
  }).filter(Boolean);

  var body = '<div class="model-step" id="model-step-picker">'
    + '<div class="model-search-wrap"><input type="text" id="model-search" class="model-search" placeholder="Rechercher un modèle…" autocomplete="off" spellcheck="false" /></div>'
    + '<div class="model-list" id="model-list" role="listbox" aria-label="Modèles disponibles">'
    + (recent.length
      ? '<div class="model-section" data-section="recent"><div class="model-section-title">Recent</div>' + recent.map(modelRowHtml).join("") + '</div>'
      : '')
    + catalog.map(function (p) {
        return '<div class="model-section" data-section="' + escAttr(p.id) + '"><div class="model-section-title">' + esc(p.name) + '</div>'
          + p.models.map(function (m) {
              return modelRowHtml({ providerID: p.id, modelID: m.id, name: m.name, providerName: p.name, free: m.free, context: m.context || 0, variants: m.variants || [], capabilities: m.capabilities || null, modalities: m.modalities || null });
            }).join("")
          + '</div>';
      }).join("")
    + '</div><p class="model-empty" id="model-empty" hidden>Aucun modèle ne correspond à la recherche.</p>'
    + '</div>'
    + '<div class="model-step" id="model-step-variant" hidden>'
    + '<div class="model-variant-header">'
    + '<button type="button" class="model-back-btn" id="model-variant-back" aria-label="Retour à la liste des modèles">‹ Modèles</button>'
    + '<div class="model-variant-model"><span class="model-variant-name" id="model-variant-name"></span><span class="model-variant-provider" id="model-variant-provider"></span></div>'
    + '</div>'
    + '<div class="model-list model-variant-list" id="model-variant-list" role="listbox" aria-label="Variantes du modèle"></div>'
    + '</div>';

  var modal = sayrhaziModal({
    icon: "?",
    title: "Sélectionner un modèle",
    bodyHTML: body,
    cancelLabel: "Fermer",
    hideConfirm: true,
  });
  var _close = modal && modal.close;
  if (_close) {
    modal.close = function () {
      hideFloatTooltip();
      _close();
    };
  }

  setTimeout(function () {
    var search = document.getElementById("model-search");
    var list = document.getElementById("model-list");
    var empty = document.getElementById("model-empty");
    if (search) search.focus();
    function applyFilter() {
      var q = (search.value || "").trim().toLowerCase();
      var any = false;
      list.querySelectorAll(".model-section").forEach(function (section) {
        var visible = 0;
        section.querySelectorAll(".model-item-wrap").forEach(function (wrap) {
          var item = wrap.querySelector(".model-item");
          var ok = !q || (item.getAttribute("data-search") || "").indexOf(q) >= 0;
          wrap.hidden = !ok;
          if (ok) visible++;
        });
        section.hidden = visible === 0;
        if (visible) any = true;
      });
      if (empty) empty.hidden = any;
    }
    if (search) search.addEventListener("input", applyFilter);

    function applyModelSelection(item, variant) {
      selectComposerModel({
        providerID: item.getAttribute("data-provider"),
        modelID: item.getAttribute("data-id"),
        name: item.getAttribute("data-name"),
        providerName: item.getAttribute("data-provider-name"),
        free: item.getAttribute("data-free") === "1",
        variant: variant || "",
      });
      if (modal && modal.close) modal.close();
    }

    function showVariantStep(item) {
      var providerID = item.getAttribute("data-provider");
      var modelID = item.getAttribute("data-id");
      var name = item.getAttribute("data-name");
      var providerName = item.getAttribute("data-provider-name");
      var variants = (item.getAttribute("data-variants") || "").split(",").filter(Boolean);
      var currentVariant = selectedModel && selectedModel.providerID === providerID && selectedModel.modelID === modelID
        ? String(selectedModel.variant || "") : null;
      var picker = document.getElementById("model-step-picker");
      var step = document.getElementById("model-step-variant");
      var nameEl = document.getElementById("model-variant-name");
      var providerEl = document.getElementById("model-variant-provider");
      var listEl = document.getElementById("model-variant-list");
      if (!picker || !step || !listEl) return;
      if (nameEl) nameEl.textContent = name;
      if (providerEl) providerEl.textContent = providerName;
      function variantRow(v) {
        var active = currentVariant !== null && currentVariant === v;
        return '<button type="button" class="model-item model-variant-item' + (active ? ' model-item--current' : '') + '" data-variant="' + escAttr(v) + '">'
          + '<span class="model-item-name">' + esc(v ? prettyVariant(v) : "Default") + '</span>'
          + (active ? '<span class="model-item-check" aria-hidden="true">✓</span>' : '')
          + '</button>';
      }
      listEl.innerHTML = variantRow("") + variants.map(variantRow).join("");
      picker.hidden = true;
      step.hidden = false;
      var backBtn = document.getElementById("model-variant-back");
      if (backBtn) backBtn.focus();
      listEl.querySelectorAll(".model-variant-item").forEach(function (btn) {
        btn.addEventListener("click", function () {
          selectComposerModel({
            providerID: providerID,
            modelID: modelID,
            name: name,
            providerName: providerName,
            free: item.getAttribute("data-free") === "1",
            variant: btn.getAttribute("data-variant") || "",
          });
          if (modal && modal.close) modal.close();
        });
      });
    }

    var backBtnMain = document.getElementById("model-variant-back");
    if (backBtnMain) {
      backBtnMain.addEventListener("click", function () {
        var picker = document.getElementById("model-step-picker");
        var step = document.getElementById("model-step-variant");
        if (picker) picker.hidden = false;
        if (step) step.hidden = true;
        var first = list.querySelector(".model-item-wrap:not([hidden]) .model-item");
        if (first) first.focus();
      });
    }

    list.querySelectorAll(".model-item").forEach(function (item) {
      item.addEventListener("mouseenter", function () { showFloatTooltip(item); });
      item.addEventListener("mouseleave", hideFloatTooltip);
      item.addEventListener("focus", function () { showFloatTooltip(item); });
      item.addEventListener("blur", hideFloatTooltip);
      item.addEventListener("click", hideFloatTooltip);
      item.addEventListener("click", function () {
        if (item.classList.contains("model-item--has-variants")) {
          // Modèle à variantes : ouvre la vue des variantes (comme la TUI).
          showVariantStep(item);
          return;
        }
        // Pas de variante : sélection directe, comme la liste simple.
        applyModelSelection(item, "");
      });
    });

    list.querySelectorAll(".model-variant").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var wrap = btn.closest(".model-item-wrap");
        var item = wrap ? wrap.querySelector(".model-item") : null;
        if (item) applyModelSelection(item, btn.getAttribute("data-variant") || "");
      });
    });
  }, 0);
}

/* Écouteurs du formulaire de chat */
function updateSendButtonAvailability() {
  const input = document.getElementById("chat-message-input");
  const btn = document.getElementById("chat-send-btn");
  if (!input || !btn) return;
  if (btn.classList.contains("stop")) return;
  var hasText = String(input.value || "").trim().length > 0;
  var hasAttachments = Array.isArray(composerAttachments) && composerAttachments.length > 0;
  btn.disabled = !(hasText || hasAttachments);
}

function initChatInput() {
  const input = document.getElementById("chat-message-input");
  const btn = document.getElementById("chat-send-btn");
  const btnNew = document.getElementById("btn-new-session");
  const composerModelBtn = document.getElementById("chat-composer-model");
  wireAttachInputs();
  if (composerModelBtn) {
    composerModelBtn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      openModelModal();
    });
  }
  renderComposerModel();
  if (input) {
    input.addEventListener("input", function () {
      if (input.tagName === "TEXTAREA") {
        input.style.height = "";
        input.style.height = input.scrollHeight + "px";
      }
      renderMentionHighlight();
      applyAutocompleteForInput();
      updateSendButtonAvailability();
      // Le texte édité en cours de revert doit survivre au rechargement de la page.
      if (pendingRevert) {
        writeRevertStash({ sessionId: currentSessionId, messageId: pendingRevert.messageId, text: input.value });
      }
    });
    input.addEventListener("scroll", function () {
      var pre = document.getElementById("chat-highlight");
      if (pre) { pre.scrollTop = input.scrollTop; pre.scrollLeft = input.scrollLeft; }
    });
    input.addEventListener("paste", function (e) {
      var cd = e.clipboardData || window.clipboardData;
      if (!cd) return;
      var files = [];
      // Préférer les items du presse-papiers (évite la duplication avec cd.files)
      // ; repli sur cd.files si aucun item fichier.
      var itemFiles = [];
      if (cd.items && cd.items.length) {
        for (var i = 0; i < cd.items.length; i++) {
          var it = cd.items[i];
          if (it && it.kind === "file") {
            var f = it.getAsFile();
            if (f) itemFiles.push(f);
          }
        }
      }
      if (itemFiles.length) {
        files = itemFiles;
      } else if (cd.files && cd.files.length) {
        for (var i = 0; i < cd.files.length; i++) files.push(cd.files[i]);
      }
      if (!files.length) return;
      e.preventDefault();
      files.forEach(readFileAsDataUrl);
    });
    input.addEventListener("keydown", (e) => {
      if (handleAutocompleteKeydown(e)) return;
      if (e.key === "Escape" && isAutocompleteOpen()) {
        e.preventDefault();
        closeAutocomplete();
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        var caret = input.selectionStart || 0;
        var activeMention = getActiveMentionEnd(input.value, caret);
        if (activeMention) {
          e.preventDefault();
          if (!isAutocompleteOpen()) {
            openMentionPalette(activeMention.start, activeMention.end, activeMention.query);
          }
          return;
        }
        e.preventDefault();
        sendChatMessage();
      }
    });
  }
  if (btn) {
    btn.addEventListener("click", (e) => {
      // Mode « stop » pendant la réponse : premier clic = armer, second = aborter.
      if (btn.classList.contains("stop")) {
        e.preventDefault();
        e.stopPropagation();
        if (stopArmed) {
          disarmStop();
          abortAgent();
        } else {
          armStop();
        }
        return;
      }
      e.preventDefault();
      sendChatMessage();
    });
  }
  const errorInfoBtn = document.getElementById("agent-error-banner-info");
  if (errorInfoBtn) {
    errorInfoBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openUpstreamErrorModal();
    });
  }
  if (btnNew) {
    btnNew.addEventListener("click", (e) => {
      e.preventDefault();
      startNewSession();
    });
  }

  const attachBtn = document.getElementById("chat-attach-btn");
  const panel = document.getElementById("chat-attach-panel");
  if (attachBtn) {
    attachBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleAttachPanel();
    });
  }
  if (panel) {
    panel.querySelectorAll(".chat-attach-item").forEach(function (item) {
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        handleAttachAction(item.dataset.action);
      });
    });
  }
  document.addEventListener("click", closeAttachPanelOnClickOutside);
  updateSendButtonAvailability();
  const subagentBack = document.getElementById("chat-subagent-back");
  if (subagentBack) subagentBack.addEventListener("click", closeSubagent);
  const subagentPrev = document.getElementById("chat-subagent-prev");
  if (subagentPrev) subagentPrev.addEventListener("click", function () { navigateSubagent(-1); });
  const subagentNext = document.getElementById("chat-subagent-next");
  if (subagentNext) subagentNext.addEventListener("click", function () { navigateSubagent(1); });
  renderSubagentBar();

  // Chips de prompts de test retirées : la fonctionnalité question/permission est en place.

  renderComposerModel();
  refreshComposerModel();

  // Bandeau « Revert en cours » : le bouton ouvre la modal B (jamais de
  // commande /redo côté Sayrhazi - seul un futur POST /unrevert sera fait).
  var bannerUndo = document.getElementById("revert-banner-undo");
  if (bannerUndo) {
    bannerUndo.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      openUnrevertModal();
    });
  }
}

function getAgentDisplayName(agentFile) {
  const name = AGENT_DISPLAY_NAME[agentFile] || agentFile;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function esc(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

// esc() pour un attribut double-quote (échappé comme esc, plus les guillemets).
function escAttr(text) {
  return esc(text).replace(/"/g, "&quot;");
}

function ansiToHtml(text) {
  if (!text) return "";
  // Certains terminaux remplacent le caractere ESC par le symbole U+241B
  var src = String(text).replace(/␛/g, "\x1b");
  const parts = src.split(/(\x1b\[[0-9;]*m)/);
  let html = '<span class="ansi">';
  const colorMap = {
    "1": "ansi-bold", "31": "ansi-red", "32": "ansi-green",
    "33": "ansi-yellow", "34": "ansi-blue", "35": "ansi-magenta",
    "36": "ansi-cyan", "37": "ansi-white",
    // Couleurs brillantantes (90-97) et resets (39/49)
    "90": "ansi-bright-black", "91": "ansi-bright-red", "92": "ansi-bright-green",
    "93": "ansi-bright-yellow", "94": "ansi-bright-blue", "95": "ansi-bright-magenta",
    "96": "ansi-bright-cyan", "97": "ansi-bright-white",
  };
  for (const part of parts) {
    if (/^\x1b\[[0-9;]*m$/.test(part)) {
      if (part === "\x1b[0m" || part === "\x1b[39m" || part === "\x1b[49m") {
        html += '</span><span class="ansi">';
      } else {
        const codes = part.slice(2, -1).split(";").filter(Boolean);
        const classes = codes.map(c => colorMap[c] || "").filter(Boolean).join(" ");
        html += `</span><span class="ansi ${classes}">`;
      }
    } else {
      html += esc(part);
    }
  }
  html += '</span>';
  return html;
}

function colorizeReport(text) {
  if (!text) return "";
  let html = esc(text);
  const rules = [
    [/\b(VALIDÉ|VALIDE)\b/gi, "kw-valide"],
    [/\b(EN COURS)\b/gi, "kw-cours"],
    [/\b(ATTENTE|EN ATTENTE)\b/gi, "kw-attente"],
    [/\b(ERREUR|ECHEC|FAILED)\b/gi, "kw-erreur"],
    [/\b(WARNING)\b/gi, "kw-warning"],
    [/\b(OK)\b/gi, "kw-ok"],
    [/\b(TODO|FIXME)\b/gi, "kw-todo"],
  ];
  for (const [pattern, className] of rules) {
    html = html.replace(pattern, `<span class="${className}">$1</span>`);
  }
  return html;
}

window.esc = esc;

// Rendu Markdown sécurisé pour les messages (marked + DOMPurify + highlight.js)
function renderChatMarkdown(text, role) {
  if (typeof marked === "undefined" || typeof DOMPurify === "undefined") {
    return esc(text || "");
  }
  let cleaned = cleanOpenCodeFileBlock(text || "");
  // Le parsing Markdown consomme les backslashes d'echappement (\. devient .) :
  // on les double pour afficher le texte brut, comme dans la TUI
  // (ex: "PS C:\Users\...\mon-projet\.opencode>").
  cleaned = cleaned.replace(/\\/g, "\\\\");
  let markedText = colorizeKeywords(cleaned);
  let html = marked.parse(markedText || "", { breaks: true });
  html = DOMPurify.sanitize(html || "", {
    ADD_ATTR: ["class"],
    ADD_TAGS: ["pre", "code", "span"],
  });
  // En streaming le rôle OpenCode arrive en « assistant », au rechargement en
  // « agent » : même rendu dans les deux cas.
  if (/^(agent|assistant)$/i.test(String(role || ""))) html = unwrapInlineCode(html);
  return html;
}

// Dans les bulles agents, le code inline (`mot`) n'est pas enveloppé dans une
// balise <code> : on garde le mot en vert via un span, comme la TUI. Les blocs
// de code (<pre>) ne sont jamais touchés.
function unwrapInlineCode(html) {
  var parts = String(html || "").split(/(<pre[\s\S]*?<\/pre>)/gi);
  for (var i = 0; i < parts.length; i++) {
    if (i % 2 === 1) continue; // segment <pre>...</pre> : conservé tel quel
    parts[i] = parts[i].replace(/<code(?:\s[^>]*)?>([\s\S]*?)<\/code>/gi,
      '<span class="md-code-inline">$1</span>');
  }
  return parts.join("");
}

// Nettoie le balisage OpenCode injecte dans les parts de fichier lues:
// <path>...</path>, <type>...</type>, <content>...</content> et numerotation de ligne
function cleanOpenCodeFileBlock(text) {
  if (!text) return text;
  let result = text;
  // Supprimer les balises d'encadrement OpenCode
  result = result.replace(/<path>.*?<\/path>/gis, "");
  result = result.replace(/<type>.*?<\/type>/gis, "");
  result = result.replace(/<content>/gis, "");
  result = result.replace(/<\/content>/gis, "");
  // Supprimer les numerotations de ligne en debut de ligne (ex: "1: ", "42: ")
  result = result.replace(/^\s*\d+:\s*/gm, "");
  // Nettoyer les lignes vides multiples creees par la suppression
  result = result.replace(/\n{3,}/g, "\n\n");
  return result.trim();
}

function colorizeKeywords(text) {
  const rules = [
    [/\b(VALIDÉ|VALIDE)\b/gi, "kw-valide"],
    [/\b(EN COURS)\b/gi, "kw-cours"],
    [/\b(ATTENTE|EN ATTENTE)\b/gi, "kw-attente"],
    [/\b(ERREUR|ECHEC|FAILED)\b/gi, "kw-erreur"],
    [/\b(WARNING)\b/gi, "kw-warning"],
    [/\b(OK)\b/gi, "kw-ok"],
    [/\b(TODO|FIXME)\b/gi, "kw-todo"],
  ];
  // Ne jamais injecter de balises dans un segment de code (inline ou bloc) :
  // le parseur Markdown les échapperait et afficherait le HTML en clair.
  const segments = String(text || "").split(/(```[\s\S]*?```|`[^`\n]*`)/g);
  for (let i = 0; i < segments.length; i++) {
    if (i % 2 === 1) continue; // segment de code : laissé intact
    let result = segments[i];
    for (const [pattern, className] of rules) {
      result = result.replace(pattern, `<span class="${className}">$1</span>`);
    }
    segments[i] = result;
  }
  return segments.join("");
}

// Colore les éléments markdown inline tout en gardant le texte brut ligne par ligne (pas de preview HTML).
function colorizeMarkdownInline(text) {
  if (!text) return "";
  var t = esc(text);
  // Titres en début de ligne : # ## etc. - couleur uniforme sur toute la ligne, h1 souligné
  t = t.replace(/^(#{1,6})\s(.*)$/gm, function (m, marks, rest) {
    var level = marks.length;
    var cls = "md-title";
    if (level === 1) cls += " md-title--h1";
    return '<span class="' + cls + '">' + esc(marks) + ' ' + esc(rest) + '</span>';
  });
  // Gras **texte** (avant italique)
  t = t.replace(/\*\*(.*?)\*\*/g, '<span class="md-bold">$1</span>');
  // Italique *texte*
  t = t.replace(/\*([^*]+?)\*/g, '<span class="md-italic">$1</span>');
  // Code inline `texte`
  t = t.replace(/`([^`]+)`/g, '<span class="md-code">$1</span>');
  // Listes en début de ligne - * 1. - seul le symbole est coloré
  t = t.replace(/^([\-*])\s(.*)$/gm, '<span class="md-bullet">$1</span> $2');
  t = t.replace(/^(\d+\.)\s(.*)$/gm, '<span class="md-bullet">$1</span> $2');
  // Liens [texte](url)
  t = t.replace(/\[([^\]]*)\]\(([^)]*)\)/g, '<span class="md-link">$1</span>');
  return t;
}

function isImageAttachment(it) {
  if (!it) return false;
  var mime = String(it.mime || "").toLowerCase();
  if (mime.indexOf("image/") === 0) return true;
  var name = String(it.file || it.filename || "").toLowerCase();
  return /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/.test(name);
}

function colorizeUserMentions(html) {
  if (!html) return html;
  return String(html).replace(/@([A-Za-z0-9_.\/-]+)(?:#[0-9]+(?:-[0-9]+)?)?/g, function (m) {
    return '<span class="mention-accent">' + esc(m) + '</span>';
  });
}

// Remplace le couple <pre><code class="language-* hljs"> par un simple
// conteneur <div class="chat-code-block"> : la TUI n'affiche pas ces wrappers
// autour du contenu colore, et ils produisaient un double encadrement.
function unwrapHighlightedCode(block) {
  if (!block || !block.parentNode) return;
  var pre = block.parentNode;
  if (String(pre.tagName || "").toUpperCase() !== "PRE") return;
  var holder = document.createElement("div");
  holder.className = "chat-code-block";
  var kids = block.childNodes
    ? Array.prototype.slice.call(block.childNodes)
    : Array.prototype.slice.call(block.children || []);
  kids.forEach(function (child) { holder.appendChild(child); });
  if (pre.parentNode) {
    pre.parentNode.insertBefore(holder, pre);
    pre.remove();
  }
}

function applySyntaxHighlight(container) {
  if (typeof hljs === "undefined") return;
  try {
    container.querySelectorAll("pre code").forEach((block) => {
      hljs.highlightElement(block);
      unwrapHighlightedCode(block);
    });
  } catch (e) {
    // ignore
  }
}

window.renderChatMarkdown = renderChatMarkdown;

/* --- Contrôle du watcher (start/stop depuis l'interface web) --- */

async function fetchWatcherStatus() {
  try {
    const response = await fetch("/api/worker/status");
    if (!response.ok) throw new Error("Erreur HTTP " + response.status);
    const data = await response.json();
    watcherRunning = !!data.running;
    updateWatcherUI();
  } catch (err) {
    console.error("Erreur statut watcher:", err);
  }
}

async function fetchWatcherLogs() {
  try {
    const response = await fetch("/api/watcher-logs");
    if (!response.ok) throw new Error("Erreur HTTP " + response.status);
    const data = await response.json();
    const logs = data.logs || [];
    const el = document.getElementById("watcher-logs-content");
    if (el) {
      el.innerHTML = logs.length ? logs.map(l => ansiToHtml(l)).join("<br>") : "Aucune sortie console";
      el.scrollTop = el.scrollHeight;
    }
  } catch (err) {
    console.error("Erreur logs watcher:", err);
  }
}

function updateWatcherUI() {
  const btnStart = document.getElementById("btn-watcher-start");
  const btnStop = document.getElementById("btn-watcher-stop");
  const status = document.getElementById("watcher-control-status");
  const busy = watcherBusy;
  if (btnStart) {
    btnStart.disabled = watcherRunning || !!busy;
    btnStart.innerHTML = busy === "start"
      ? '<span class="chat-spinner watcher-spinner" aria-hidden="true"></span>Démarrage…'
      : "Démarrer le watcher";
  }
  if (btnStop) {
    btnStop.disabled = !watcherRunning || !!busy;
    btnStop.innerHTML = busy === "stop"
      ? '<span class="chat-spinner watcher-spinner" aria-hidden="true"></span>Arrêt…'
      : "Arrêter le watcher";
  }
  if (status) {
    status.textContent = busy === "start" ? "démarrage…"
      : busy === "stop" ? "arrêt…"
      : watcherRunning ? "en cours" : "arrêté";
    status.className = "badge " + (busy ? "bg-warning" : watcherRunning ? "bg-success" : "bg-danger");
  }
}

async function startWatcher() {
  if (watcherBusy) return;
  watcherBusy = "start";
  updateWatcherUI();
  try {
    const response = await fetch("/api/worker/start", { method: "POST" });
    const data = await response.json();
    if (data.ok) {
      watcherRunning = true;
    } else {
      alert(data.message || "Impossible de démarrer le watcher.");
      await fetchWatcherStatus();
    }
  } catch (err) {
    console.error("Erreur démarrage watcher:", err);
    alert("Erreur de connexion au serveur.");
    await fetchWatcherStatus();
  } finally {
    watcherBusy = "";
    updateWatcherUI();
    if (typeof loadData === "function") loadData();
  }
}

async function stopWatcher() {
  if (watcherBusy) return;
  watcherBusy = "stop";
  updateWatcherUI();
  try {
    const response = await fetch("/api/worker/stop", { method: "POST" });
    const data = await response.json();
    if (data.ok) {
      watcherRunning = false;
    } else {
      alert(data.message || "Impossible d'arrêter le watcher.");
      await fetchWatcherStatus();
    }
  } catch (err) {
    console.error("Erreur arrêt watcher:", err);
    alert("Erreur de connexion au serveur.");
    await fetchWatcherStatus();
  } finally {
    watcherBusy = "";
    updateWatcherUI();
    if (typeof loadData === "function") loadData();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const btnStart = document.getElementById("btn-watcher-start");
  const btnStop = document.getElementById("btn-watcher-stop");
  if (btnStart) btnStart.addEventListener("click", (e) => { e.preventDefault(); startWatcher(); });
  if (btnStop) btnStop.addEventListener("click", (e) => { e.preventDefault(); stopWatcher(); });
});
// === Question banner (agent asks) ================================================================
// Identifiant stable quelle que soit la forme de la demande (SSE ou /pending).
function questionRequestId(props) {
  if (!props) return "";
  return String(props.id || props.requestID || (props.request && props.request.id) || "");
}

function openQuestionBanner(props) {
  if (!props) return;
  var requestId = questionRequestId(props);
  if (!requestId) return;
  if (resolvedQuestionIds.has(requestId)) return;
  if (pendingQuestion && pendingQuestion.requestID === requestId) return;
  // Une seule question affichée à la fois : si une autre est déjà ouverte,
  // on réconcilie avec la liste serveur au lieu de remplacer le bandeau.
  if (pendingQuestion) {
    refreshPendingQuiet();
    return;
  }
  var questions = Array.isArray(props.questions) ? props.questions : [];
  pendingQuestion = {
    requestID: requestId,
    sessionID: props.sessionID || currentSessionId,
    questions: questions,
    answers: [],
    customs: [],
    tab: 0,
  };
  renderQuestionBanner();
  installQuestionKeys();
}

function renderQuestionBanner() {
  var banner = document.getElementById("question-banner");
  if (!banner) return;
  if (!pendingQuestion) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  renderQuestionTabs();
  renderQuestionBody();
  var dismiss = document.getElementById("question-foot-dismiss");
  if (dismiss) dismiss.onclick = function () { cancelQuestion(); };
}

function questionEntriesSingle(pending) {
  return pending && pending.questions.length === 1 && pending.questions[0] && pending.questions[0].multiple !== true;
}

// Comportement aligné sur OpenCode (Enter du TUI) : une seule question
// single-select -> sélectionner une option soumet immédiatement.
function shouldAutoSubmit(pending) {
  return questionEntriesSingle(pending);
}

function renderQuestionTabs() {
  var strip = document.getElementById("question-tabs");
  if (!strip || !pendingQuestion) return;
  var html = "";
  var total = pendingQuestion.questions.length;
  var single = shouldAutoSubmit(pendingQuestion);
  for (var i = 0; i < total; i++) {
    var q = pendingQuestion.questions[i];
    var label = ((q && q.header && String(q.header).trim()) || ("Série " + (i + 1))).slice(0, 30);
    html += '<button type="button" class="question-tab' + (pendingQuestion.tab === i ? " question-tab--active" : "") + '" data-tab="' + i + '">' + esc(label) + '</button>';
  }
  if (!single) {
    html += '<button type="button" class="question-tab question-tab-confirm' + (pendingQuestion.tab === total ? " question-tab--active" : "") + '" data-tab="' + total + '">Confirm</button>';
  }
  strip.innerHTML = html;
  strip.querySelectorAll(".question-tab").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var idx = parseInt(btn.getAttribute("data-tab"), 10);
      if (!isNaN(idx) && pendingQuestion) {
        flushCustomText();
        pendingQuestion.tab = idx;
        renderQuestionBanner();
      }
    });
  });
}

function flushCustomText() {
  if (!pendingQuestion) return;
  var input = document.getElementById("question-custom-input");
  if (input) pendingQuestion.customs[pendingQuestion.tab] = input.value.slice(0, 2000);
}

function renderQuestionBody() {
  var body = document.getElementById("question-body");
  if (!body || !pendingQuestion) return;
  var total = pendingQuestion.questions.length;
  if (pendingQuestion.tab < total) {
    renderQuestionScreen(body, pendingQuestion.tab);
  } else {
    renderQuestionConfirm(body);
  }
}

function renderQuestionScreen(body, idx) {
  var q = pendingQuestion.questions[idx];
  var ans = pendingQuestion.answers[idx] || (pendingQuestion.answers[idx] = []);
  var html = '<div class="question-title">' + esc((q && q.question) || "") + '</div>';
  html += '<div class="question-options" role="group">';
  var opts = (q && q.options) || [];
  opts.forEach(function (opt) {
    var picked = ans.indexOf(opt.label) >= 0;
    html += '<div class="question-option' + (picked ? " question-option--picked" : "") + '" data-label="' + escAttr(opt.label || "") + '" role="checkbox" aria-checked="' + (picked ? "true" : "false") + '" tabindex="0">'
      + '<span class="question-option-mark" aria-hidden="true">' + (picked ? "✓" : "") + '</span>'
      + '<span class="question-option-label">' + esc(opt.label || "") + '</span>'
      + (opt.description ? '<span class="question-option-desc">' + esc(opt.description) + '</span>' : "")
      + "</div>";
  });
  html += "</div>";
  if (q && q.custom !== false) {
    var customText = pendingQuestion.customs[idx] || "";
    html += '<div class="question-custom-row"><label class="question-custom-label" for="question-custom-input">Type your answer :</label>'
      + '<input type="text" id="question-custom-input" class="question-custom-input" placeholder="Votre réponse..." autocomplete="off" spellcheck="false" value="' + escAttr(customText) + '" />'
      + "</div>";
  }
  body.innerHTML = html;
  body.querySelectorAll(".question-option").forEach(function (row) {
    row.addEventListener("click", function () { toggleQuestionOption(row); });
    row.addEventListener("keydown", function (ev) {
      if (ev.key === " " || ev.key === "Enter") { ev.preventDefault(); toggleQuestionOption(row); }
    });
  });
  var input = document.getElementById("question-custom-input");
  if (input) {
    input.addEventListener("input", function () {
      pendingQuestion.customs[idx] = input.value.slice(0, 2000);
    });
    input.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") { ev.preventDefault(); submitQuestion(); }
    });
  }
}

function toggleQuestionOption(row) {
  if (!pendingQuestion) return;
  var total = pendingQuestion.questions.length;
  var idx = pendingQuestion.tab;
  var q = pendingQuestion.questions[idx];
  var multiple = q && q.multiple === true;
  var ans = pendingQuestion.answers[idx] || (pendingQuestion.answers[idx] = []);
  var label = row.getAttribute("data-label") || "";
  var i = ans.indexOf(label);
  if (i >= 0) pendingQuestion.answers[idx] = ans.filter(function (a) { return a !== label; });
  else pendingQuestion.answers[idx] = multiple ? ans.concat([label]) : [label];
  var wasPick = i < 0;
  var autoSubmit = shouldAutoSubmit(pendingQuestion);
  flushCustomText();
  if (wasPick && !multiple) {
    if (autoSubmit) {
      submitQuestion();
      return;
    }
    pendingQuestion.tab = Math.min(idx + 1, total);
  }
  renderQuestionBanner();
}

function renderQuestionConfirm(body) {
  var html = '<div class="question-review">';
  pendingQuestion.questions.forEach(function (q, i) {
    var ans = pendingQuestion.answers[i] || [];
    var customText = pendingQuestion.customs[i] || "";
    var chosen = ans.join(", ");
    if (customText) chosen = (chosen ? chosen + ", " : "") + customText;
    if (!chosen) chosen = "(aucune réponse)";
    html += '<div class="question-review-item">';
    html += '<div class="question-review-q">' + (i + 1) + ". " + esc((q && q.question) || "") + "</div>";
    html += '<div class="question-review-a">' + esc(chosen) + "</div>";
    html += "</div>";
  });
  html += "</div>";
  html += '<div class="question-confirm-row"><button type="button" class="question-confirm-btn" id="question-submit-btn">Confirmer les réponses</button></div>';
  body.innerHTML = html;
  var btn = document.getElementById("question-submit-btn");
  if (btn) btn.addEventListener("click", function () { submitQuestion(); });
}

var questionKeysInstalled = false;
function installQuestionKeys() {
  if (questionKeysInstalled) return;
  questionKeysInstalled = true;
  document.addEventListener("keydown", function (e) {
    if (!pendingQuestion) return;
    var tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : "";
    if (tag === "textarea" || tag === "input" || tag === "select") return;
    if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); submitQuestion(); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancelQuestion(); }
  }, true);
}

function submitQuestion() {
  if (!pendingQuestion) return;
  flushCustomText();
  var answers = pendingQuestion.questions.map(function (q, i) {
    var parts = [];
    var a = pendingQuestion.answers[i];
    if (a && a.length) parts = parts.concat(a);
    var ct = pendingQuestion.customs[i];
    if (ct) parts.push(ct);
    return parts;
  });
  var rid = pendingQuestion.requestID;
  var sid = pendingQuestion.sessionID;
  fetch("/api/chat/session/" + encodeURIComponent(sid) + "/question/" + encodeURIComponent(rid) + "/reply", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ answers: answers })
  }).then(function (resp) {
    return resp.json().catch(function () { return {}; });
  }).then(function (data) {
    if (data && data.ok) resolvedQuestionIds.add(String(rid));
    pendingQuestion = null;
    renderQuestionBanner();
    settleQuestionItems(sid);
    refreshPendingQuiet();
  }).catch(function (err) { console.error("[question] submit erreur", err); });
}

function cancelQuestion() {
  if (!pendingQuestion) return;
  var rid = pendingQuestion.requestID;
  var sid = pendingQuestion.sessionID;
  fetch("/api/chat/session/" + encodeURIComponent(sid) + "/question/" + encodeURIComponent(rid) + "/reject", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({})
  }).then(function (resp) {
    return resp.json().catch(function () { return {}; });
  }).then(function (data) {
    if (data && data.ok) resolvedQuestionIds.add(String(rid));
    pendingQuestion = null;
    renderQuestionBanner();
    settleQuestionItems(sid);
    // OpenCode termine le tour quand la question est refusée : même état
    // que la TUI (indicateur et stop retirés). Si le serveur n'a pas traité
    // le rejet (déjà résolu ailleurs), la liste en attente tranche.
    if (data && data.ok) finishSessionTurn(sid);
    else refreshPendingQuiet();
  }).catch(function (err) {
    console.error("[question] cancel erreur", err);
    pendingQuestion = null;
    renderQuestionBanner();
    refreshPendingQuiet();
  });
}

// === Page Activité (D) : sessions actives du projet =========================
var activityRefreshTimer = null;
var activityLoading = false;
var ACTIVITY_STALE_MS = 5 * 60 * 1000;
var ACTIVITY_CONTEXT_WARN = 85;
var activityPeriod = "all";
var activityPollTimer = null;
var activityData = { agents: [], sessionsByAgent: {}, statuses: {}, pendingBySession: {} };
var activitySelectedAgent = "";
var activityTraceSessionId = "";
var activityTraceItems = [];
var activityTraceTokens = null;
var activityTraceTokensAvailable = false;
var activityTraceHourly = null;
var activityTraceLoadId = 0;
var activityTracePending = false;
var activityLoadedOnce = false;

function activityIsActive(status) {
  var t = String((status && status.type) || "");
  return t === "busy" || t === "retry";
}

// Bornes de la période choisie (0 = tout). Les sessions actives restent
// toujours incluses.
function activityPeriodCutoff(period, nowMs) {
  var now = Number(nowMs) || Date.now();
  if (period === "today") {
    var d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  if (period === "7d") return now - 7 * 24 * 3600 * 1000;
  return 0;
}

// Runs watcher en cours ramenés à la forme des sessions de l'historique.
function activityWatcherSessions() {
  var out = {};
  (activityData.watcherCalls || []).forEach(function (c) {
    var agent = String((c && c.agent) || "");
    var sid = String((c && c.session_id) || "");
    if (!agent || !sid) return;
    (out[agent] = out[agent] || []).push({
      session: sid,
      title: String(c.title || sid),
      created: Number(c.started_at || 0) || Date.now(),
      updated: Number(c.started_at || 0) || Date.now(),
      agent_file: agent,
      watcher: true,
    });
  });
  return out;
}

function activityMergedSessions() {
  var merged = {};
  Object.keys(activityData.sessionsByAgent || {}).forEach(function (agent) {
    merged[agent] = (activityData.sessionsByAgent[agent] || []).slice();
  });
  var extra = activityWatcherSessions();
  Object.keys(extra).forEach(function (agent) {
    var list = merged[agent] || (merged[agent] = []);
    extra[agent].forEach(function (s) {
      if (!list.some(function (x) { return x && x.session === s.session; })) list.unshift(s);
    });
  });
  return merged;
}

function activityMergedStatuses() {
  var statuses = Object.assign({}, activityData.statuses || {});
  (activityData.watcherCalls || []).forEach(function (c) {
    if (c && c.session_id && !statuses[c.session_id]) {
      statuses[c.session_id] = { type: "busy", source: "watcher" };
    }
  });
  return statuses;
}

// Signature stable : le heartbeat change à chaque tick, pas le sens.
function activityCallsSignature(calls) {
  return (calls || []).map(function (c) {
    return [String(c.id || ""), String(c.session_id || ""), c.stale ? "1" : "0"].join(":");
  }).sort().join("|");
}

function activitySessionsFor(agentFile) {
  var list = activityMergedSessions()[agentFile] || [];
  var cutoff = activityPeriodCutoff(activityPeriod, Date.now());
  if (!cutoff) return list.slice();
  var statuses = activityMergedStatuses();
  return list.filter(function (s) {
    return activityIsActive(statuses[s.session]) || Number(s.created || 0) >= cutoff;
  });
}

// Agent sélectionné par défaut : le plus récent actif, watcher compris.
function activityDefaultAgent(files, rows, watcherCalls) {
  var candidates = (rows || []).map(function (r) { return String(r.agentFile || ""); })
    .filter(Boolean);
  if (!candidates.length) {
    var latest = (watcherCalls || []).slice().sort(function (a, b) {
      return Number(b.started_at || 0) - Number(a.started_at || 0);
    })[0];
    if (latest && latest.agent) candidates.push(String(latest.agent));
  }
  for (var i = 0; i < candidates.length; i++) {
    if ((files || []).indexOf(candidates[i]) >= 0) return candidates[i];
  }
  return (files || [])[0] || "";
}

function pendingCount(pending, key) {
  if (!pending) return 0;
  var value = pending[key];
  return Array.isArray(value) ? value.length : Number(value || 0);
}

function activityLastEventTime(messages, items) {
  var last = 0;
  (items || []).forEach(function (it) {
    var t = Number(it && it.time) || 0;
    if (t > last) last = t;
  });
  (messages || []).forEach(function (m) {
    var t = Number(m && m.time_raw) || 0;
    if (t > last) last = t;
  });
  return last;
}

function activityHasError(messages, items) {
  for (var i = (items || []).length - 1; i >= 0; i--) {
    var it = items[i];
    if (it && it.kind === "tool"
        && (it.error || String(it.state || "").toLowerCase() === "error")) return true;
  }
  for (var j = (messages || []).length - 1; j >= 0; j--) {
    if (messages[j] && messages[j].error) return true;
  }
  return false;
}

// Anomalies d'une session active : inactivité prolongée, retry, erreur,
// contexte proche de la limite.
function activityAlerts(input, nowMs) {
  var now = Number(nowMs) || Date.now();
  var out = [];
  var status = String((input && input.status) || "");
  var last = Number((input && input.lastActivity) || 0);
  if ((status === "busy" || status === "retry") && last && now - last > ACTIVITY_STALE_MS) {
    out.push("stale");
  }
  if (Number(input && input.retryCount) >= 1) out.push("retry");
  if (input && input.hasError) out.push("error");
  if (Number(input && input.usagePct) >= ACTIVITY_CONTEXT_WARN) out.push("context");
  return out;
}

function activityAlertLabel(code, row) {
  if (code === "stale") return "inactif depuis " + activityElapsedLabel(row && row.lastActivity);
  if (code === "retry") return "retry en cours";
  if (code === "error") return "erreur";
  if (code === "context") {
    return "contexte " + Math.round(Number(row && row.usage) || 0) + " %";
  }
  return "";
}

function activityItemsFromMessages(messages) {
  var out = [];
  (messages || []).forEach(function (m) {
    ((m && m.items) || []).forEach(function (it) { out.push(it); });
  });
  return out;
}

function activityCurrentTool(items) {
  for (var i = (items || []).length - 1; i >= 0; i--) {
    var it = items[i];
    if (!it || it.kind !== "tool") continue;
    var state = String(it.state || "").toLowerCase();
    if (state === "running" || state === "pending") return it;
  }
  return null;
}

function activityToolLabel(item) {
  if (!item) return "";
  var tool = String(item.tool || "outil");
  var detail = String(item.file || item.params || "");
  if (!detail && item.tool_content) {
    detail = String(item.tool_content).split("\n")[0].replace(/^\$\s*/, "");
  }
  return tool + (detail ? " " + detail : "");
}

function activitySubagentCount(items) {
  var n = 0;
  (items || []).forEach(function (it) {
    if (!it || it.kind !== "tool" || String(it.tool || "").toLowerCase() !== "task") return;
    var status = String((it.subagent || {}).status || "").toLowerCase();
    if (status === "running" || status === "pending") n += 1;
  });
  return n;
}

function activityTurnStart(messages) {
  for (var i = (messages || []).length - 1; i >= 0; i--) {
    var m = messages[i];
    if (m && m.role === "agent") return Number(m.time_raw || 0) || 0;
  }
  return 0;
}

function activityElapsedLabel(startMs, nowMs) {
  var start = Number(startMs || 0);
  if (!start) return "";
  var total = Math.max(0, Math.floor(((nowMs || Date.now()) - start) / 1000));
  var sec = total % 60;
  var min = Math.floor(total / 60) % 60;
  var hours = Math.floor(total / 3600);
  if (hours) return hours + " h " + String(min).padStart(2, "0") + " min";
  if (min) return min + " min " + String(sec).padStart(2, "0") + " s";
  return sec + " s";
}

function activityFetchJson(url, fallback) {
  return fetch(url).then(function (resp) {
    if (!resp.ok) return fallback;
    return resp.json().catch(function () { return fallback; });
  }).catch(function () { return fallback; });
}

// Blocs dont le contenu arrive après une requête : un placeholder
// « spinner + Chargement en cours… » occupe la zone tant que le rendu
// correspondant n'a pas remplacé les données.
var ACTIVITY_PROJECT_CHART_IDS = [
  "chart-cost-agent", "chart-sessions-agent", "chart-tokens-agent", "chart-sessions-share",
];
var ACTIVITY_AGENT_CHART_IDS = [
  "chart-agent-tools", "chart-agent-top-tools", "chart-agent-tokens-type", "chart-agent-activity",
];

function activityLoadingHtml() {
  return '<div class="activity-loading" role="status">' +
    '<span class="chat-spinner" aria-hidden="true"></span>' +
    '<span>Chargement en cours…</span>' +
  '</div>';
}

function activityLoadingChild(el) {
  if (!el) return null;
  for (var i = 0; i < el.children.length; i++) {
    var child = el.children[i];
    if (child.classList && child.classList.contains("activity-loading")) return child;
  }
  return null;
}

function setActivityChartLoading(ids, loading) {
  (ids || []).forEach(function (id) {
    var canvas = document.getElementById(id);
    var box = canvas ? canvas.parentNode : null;
    if (!box) return;
    var existing = activityLoadingChild(box);
    if (!loading) {
      if (existing) existing.parentNode.removeChild(existing);
      return;
    }
    if (existing) return;
    var overlay = document.createElement("div");
    overlay.className = "activity-loading activity-loading--overlay";
    overlay.setAttribute("role", "status");
    overlay.innerHTML = '<span class="chat-spinner" aria-hidden="true"></span>' +
      '<span>Chargement en cours…</span>';
    box.appendChild(overlay);
  });
}

function setActivityListLoading(id, loading) {
  var el = document.getElementById(id);
  if (!el) return;
  var existing = activityLoadingChild(el);
  if (!loading) {
    if (existing) existing.parentNode.removeChild(existing);
    return;
  }
  if (existing || el.children.length) return;
  el.innerHTML = activityLoadingHtml();
}

// Toutes les discussions connues du projet (l'historique est déjà borné au
// répertoire du projet par le backend), fusionnées par session.
async function loadActivity() {
  var listEl = document.getElementById("activity-active-list");
  if (!listEl || activityLoading) return;
  activityLoading = true;
  // Premier chargement : les blocs encore vides affichent un placeholder le
  // temps des requêtes ; chaque rendu remplace ensuite le placeholder.
  if (!activityLoadedOnce) {
    setActivityChartLoading(ACTIVITY_PROJECT_CHART_IDS, true);
    setActivityChartLoading(ACTIVITY_AGENT_CHART_IDS, true);
    setActivityListLoading("activity-agent-sessions", true);
    setActivityListLoading("activity-trace-preview", true);
    setActivityListLoading("activity-heatmap", true);
  }
  try {
    var rootEl = document.getElementById("activity-root");
    if (rootEl) rootEl.textContent = String(window.__sayrhaziRoot || "");
    var stats = await activityFetchJson("/api/chat/activity-stats", {});
    var watcherCalls = await activityFetchJson("/api/chat/watcher-calls", { calls: [] });
    var statusData = await activityFetchJson("/api/chat/session-status", { statuses: {} });
    var statuses = statusData.statuses || {};
    var agents = await activityFetchAgents();
    var histories = await Promise.all(agents.map(function (a) {
      return activityFetchJson("/api/chat/history/" + encodeURIComponent(a.agent_file), { messages: [] });
    }));
    var sessionsByAgent = {};
    var bySession = {};
    agents.forEach(function (a, i) {
      var list = (histories[i].messages || []).filter(function (m) { return m && m.session; });
      sessionsByAgent[a.agent_file] = list;
      list.forEach(function (m) { bySession[m.session] = m; });
    });
    var activeIds = Object.keys(statuses).filter(function (sid) {
      return activityIsActive(statuses[sid]);
    });
    var pendingBySession = {};
    var rows = await Promise.all(activeIds.map(async function (sid) {
      var entry = bySession[sid] || {};
      var info = await activityFetchJson("/api/chat/session/" + encodeURIComponent(sid) + "/info", {});
      var pending = await activityFetchJson("/api/chat/session/" + encodeURIComponent(sid) + "/pending", {});
      var msgs = await activityFetchJson("/api/chat/session/" + encodeURIComponent(sid) + "/messages", { messages: [] });
      var items = activityItemsFromMessages(msgs.messages || []);
      var agentFile = String(info.agent || entry.agent_file || entry.agent || "");
      pendingBySession[sid] = {
        permission: Array.isArray(pending.permission) ? pending.permission : [],
        question: Array.isArray(pending.question) ? pending.question : [],
      };
      // Session active absente de l'historique (plus ancienne que sa fenêtre) :
      // on la garde visible et cliquable.
      if (!bySession[sid]) {
        var synth = {
          session: sid,
          title: String(info.title || sid),
          created: Number(info.created || 0) || Date.now(),
          agent_file: agentFile,
        };
        bySession[sid] = synth;
        if (!sessionsByAgent[agentFile]) sessionsByAgent[agentFile] = [];
        sessionsByAgent[agentFile].unshift(synth);
      }
      var status = String((statuses[sid] || {}).type || "busy");
      var usage = typeof info.usage_pct === "number" ? info.usage_pct : null;
      var lastActivity = activityLastEventTime(msgs.messages || [], items);
      return {
        sessionID: sid,
        agentFile: agentFile,
        title: String(info.title || entry.title || sid),
        status: status,
        currentTool: activityCurrentTool(items),
        subagentCount: activitySubagentCount(items),
        pendingPermission: pendingCount(pendingBySession[sid], "permission"),
        pendingQuestion: pendingCount(pendingBySession[sid], "question"),
        start: activityTurnStart(msgs.messages || []),
        lastActivity: lastActivity,
        usage: usage,
        alerts: activityAlerts({
          status: status,
          lastActivity: lastActivity,
          retryCount: status === "retry" ? 1 : 0,
          hasError: activityHasError(msgs.messages || [], items),
          usagePct: usage,
        }),
      };
    }));
    rows.sort(function (a, b) {
      return Number(b.lastActivity || b.start || 0) - Number(a.lastActivity || a.start || 0);
    });
    var pendingRequests = activityPendingRequests(rows, pendingBySession);
    // Un endpoint absent (serveur pas encore redémarré) ou en erreur ne doit
    // pas afficher un faux zéro : la carte montre alors n/d.
    var statsOk = stats && stats.ok !== false
      && stats.messages !== undefined && stats.messages !== null
      && Number.isFinite(Number(stats.messages));
    activityData = {
      agents: agents,
      sessionsByAgent: sessionsByAgent,
      statuses: statuses,
      pendingBySession: pendingBySession,
      pendingRequests: pendingRequests,
      activeRows: rows,
      projectSessions: (stats && stats.sessions !== undefined && stats.sessions !== null)
        ? Number(stats.sessions) : undefined,
      projectMessages: statsOk ? Number(stats.messages) : null,
      daily: (stats && Array.isArray(stats.daily)) ? stats.daily : [],
      watcherCalls: Array.isArray(watcherCalls.calls) ? watcherCalls.calls : [],
    };
    var msgCountEl = document.getElementById("activity-message-count");
    if (msgCountEl) {
      msgCountEl.textContent = activityData.projectMessages === null
        ? "n/d" : String(activityData.projectMessages || 0);
    }
    renderActivityRows(rows);
    renderActivityPending(pendingRequests);
    renderActivityHeatmap();
    renderProjectActivityCharts();
    var files = agents.map(function (a) { return a.agent_file; });
    if (!activitySelectedAgent || files.indexOf(activitySelectedAgent) < 0) {
      activitySelectedAgent = activityDefaultAgent(files, rows, activityData.watcherCalls);
    }
    renderActivityAgentCards();
    loadActivityTraceForAgent(activitySelectedAgent);
    renderActivityAgentPanel();
    startActivityPolling();
    activityLoadedOnce = true;
  } finally {
    activityLoading = false;
  }
}

// Nombre de sessions distinctes du projet (toutes sections confondues).
function activityProjectSessionCount() {
  // Compteur serveur (toutes les sessions, pas seulement les 10 de l'historique).
  if (activityData.projectSessions !== null && activityData.projectSessions !== undefined) {
    return Number(activityData.projectSessions) || 0;
  }
  var seen = {};
  var n = 0;
  var merged = activityMergedSessions();
  Object.keys(merged).forEach(function (agent) {
    (merged[agent] || []).forEach(function (s) {
      if (s && s.session && !seen[s.session]) {
        seen[s.session] = true;
        n += 1;
      }
    });
  });
  return n;
}

// Coût cumulé des sessions du projet (la carte de synthèse remplace le
// compteur de demandes en attente, déjà visible sur chaque session active).
function activityProjectCost() {
  var total = 0;
  var merged = activityMergedSessions();
  Object.keys(merged).forEach(function (agent) {
    (merged[agent] || []).forEach(function (s) {
      var c = parseFloat(String((s && s.cost) || "").replace(/[^0-9.\-]/g, ""));
      if (isFinite(c)) total += c;
    });
  });
  return total;
}

// Fusionne les appels watcher publiés avec les sessions actives du serveur.
// Une session déjà connue est simplement marquée `watcher`.
function activityDisplayRows(baseRows) {
  var rows = (baseRows || []).slice();
  var seen = {};
  rows.forEach(function (r) { if (r && r.sessionID) seen[String(r.sessionID)] = r; });
  (activityData.watcherCalls || []).forEach(function (call) {
    if (!call) return;
    var sid = String(call.session_id || "");
    if (sid && seen[sid]) {
      seen[sid].source = "watcher";
      if (call.stale) {
        seen[sid].alerts = (seen[sid].alerts || []).concat(["stale"]);
        seen[sid].lastActivity = Number(call.last_seen || 0);
      }
      return;
    }
    rows.push({
      sessionID: sid,
      agentFile: String(call.agent || ""),
      title: String(call.title || sid || "Appel watcher"),
      status: "busy",
      source: "watcher",
      currentTool: null,
      subagentCount: 0,
      pendingPermission: 0,
      pendingQuestion: 0,
      start: Number(call.started_at || 0),
      lastActivity: Number(call.last_seen || call.started_at || 0),
      usage: null,
      alerts: call.stale ? ["stale"] : [],
      associationPending: !sid,
    });
  });
  return rows;
}

function renderActivityRows(rows) {
  activityData.activeRows = rows || [];
  var display = activityDisplayRows(rows);
  var listEl = document.getElementById("activity-active-list");
  var activeEl = document.getElementById("activity-active-count");
  var labelEl = document.getElementById("activity-active-label");
  var costEl = document.getElementById("activity-cost-total");
  var activeCount = display.length;
  if (activeEl) activeEl.textContent = String(activityProjectSessionCount());
  if (labelEl) labelEl.textContent = "sessions du projet · " + activeCount +
    " active" + (activeCount > 1 ? "s" : "");
  if (costEl) costEl.textContent = "$" + activityProjectCost().toFixed(2);
  if (!listEl) return;
  if (!display.length) {
    listEl.innerHTML = '<div class="activity-empty">Aucune session active pour ce projet.</div>';
    return;
  }
  listEl.innerHTML = display.map(function (r) {
    var badges = "";
    if (r.source === "watcher") {
      badges += '<span class="activity-badge activity-badge--watcher">watcher</span>';
    }
    if (r.associationPending) {
      badges += '<span class="activity-badge">association\u2026</span>';
    }
    if (r.pendingPermission) badges += '<span class="activity-badge activity-badge--request">\u25b3 ' + r.pendingPermission + '</span>';
    if (r.pendingQuestion) badges += '<span class="activity-badge activity-badge--request">? ' + r.pendingQuestion + '</span>';
    if (r.subagentCount) badges += '<span class="activity-badge"># ' + r.subagentCount + '</span>';
    (r.alerts || []).forEach(function (code) {
      badges += '<span class="activity-alert activity-alert--' + code + '">' +
        esc(activityAlertLabel(code, r)) + '</span>';
    });
    var sub = [];
    if (r.currentTool) sub.push(esc(activityToolLabel(r.currentTool)));
    var elapsed = activityElapsedLabel(r.start);
    if (elapsed) sub.push(esc(elapsed));
    if (r.usage !== null && r.usage !== undefined) sub.push(esc(String(r.usage) + " % contexte"));
    return '<button type="button" class="activity-row"' +
      (r.associationPending ? ' disabled' : '') +
      ' data-session-id="' + escAttr(r.sessionID) + '" data-agent="' + escAttr(r.agentFile) + '">' +
      '<span class="activity-dot activity-dot--' + (r.status === "retry" ? "retry" : "busy") + '" aria-hidden="true"></span>' +
      '<span class="activity-main">' +
        '<span class="activity-title">' + esc(r.title) + '</span>' +
        '<span class="activity-sub">' + (sub.join(" · ") || "en cours") + '</span>' +
      '</span>' +
      '<span class="activity-badges">' + badges + '</span>' +
    '</button>';
  }).join("");
  listEl.querySelectorAll(".activity-row").forEach(function (row) {
    row.addEventListener("click", function () {
      if (!row.getAttribute("data-session-id")) return;
      openActivitySession(row.getAttribute("data-agent"), row.getAttribute("data-session-id"));
    });
  });
}

// Rafraîchit uniquement les appels watcher (léger) pendant que /activity est ouvert.
async function refreshWatcherCalls() {
  if (currentView !== "activity") return;
  var data = await activityFetchJson("/api/chat/watcher-calls", { calls: [] });
  var calls = Array.isArray(data.calls) ? data.calls : [];
  // Le heartbeat varie sans changer l'état : on ne reconstruit que si la
  // signature (appels, session associée, alerte) change.
  var changed = activityCallsSignature(calls) !== activityCallsSignature(activityData.watcherCalls || []);
  activityData.watcherCalls = calls;
  if (!changed) return;
  renderActivityRows(activityData.activeRows || []);
  // Les cartes et graphiques par agent comptent aussi les runs watcher.
  renderActivityAgentCards();
  renderProjectActivityCharts();
  renderActivityAgentPanel();
}

function startActivityPolling() {
  if (activityPollTimer !== null) return;
  activityPollTimer = setInterval(refreshWatcherCalls, 5000);
  if (activityPollTimer && typeof activityPollTimer.unref === "function") activityPollTimer.unref();
}

function stopActivityPolling() {
  if (activityPollTimer === null) return;
  clearInterval(activityPollTimer);
  activityPollTimer = null;
}

// Demandes en attente (permissions/questions) des sessions actives.
function activityPendingRequests(rows, pendingBySession) {
  var out = [];
  (rows || []).forEach(function (r) {
    var pending = (pendingBySession || {})[r.sessionID] || {};
    (pending.permission || []).forEach(function (req) {
      var kind = permissionKind(req);
      out.push({
        sessionID: r.sessionID,
        agentFile: r.agentFile,
        title: r.title,
        kind: "permission",
        label: kind.title,
        detail: Array.isArray(req.patterns) ? req.patterns.join(", ") : "",
      });
    });
    (pending.question || []).forEach(function (req) {
      var first = (req && req.questions && req.questions[0]) || {};
      out.push({
        sessionID: r.sessionID,
        agentFile: r.agentFile,
        title: r.title,
        kind: "question",
        label: String(first.header || "Question"),
        detail: String(first.question || ""),
      });
    });
  });
  return out;
}

function renderActivityPending(list) {
  var el = document.getElementById("activity-pending-list");
  if (!el) return;
  if (!list || !list.length) {
    el.innerHTML = '<div class="activity-empty">Aucune demande en attente.</div>';
    return;
  }
  el.innerHTML = list.map(function (r) {
    return '<button type="button" class="activity-row activity-pending-row" data-agent="' +
      escAttr(r.agentFile) + '" data-session-id="' + escAttr(r.sessionID) + '">' +
      '<span class="activity-badge activity-badge--request">' +
        (r.kind === "permission" ? "\u25b3" : "?") + '</span>' +
      '<span class="activity-main">' +
        '<span class="activity-title">' + esc(r.label) + '</span>' +
        '<span class="activity-sub">' + esc(r.title) +
          (r.detail ? " · " + esc(r.detail) : "") + '</span>' +
      '</span>' +
      '<span class="activity-open-hint">Ouvrir \u2197</span>' +
    '</button>';
  }).join("");
  el.querySelectorAll(".activity-row").forEach(function (row) {
    row.addEventListener("click", function () {
      openActivitySession(row.getAttribute("data-agent"), row.getAttribute("data-session-id"));
    });
  });
}

// Export des sessions du projet (période courante, sessions actives gardées).
function activityExportRows(agents, sessionsByAgent, statuses, period, nowMs) {
  var cutoff = activityPeriodCutoff(period, nowMs);
  var rows = [["agent", "session", "titre", "etat", "cree_le", "modele", "tokens", "cout"]];
  (agents || []).forEach(function (a) {
    (sessionsByAgent[a.agent_file] || []).forEach(function (s) {
      var status = (statuses || {})[s.session] || null;
      var active = activityIsActive(status);
      if (cutoff && !active && Number(s.created || 0) < cutoff) return;
      rows.push([
        a.display_name || a.agent_file,
        String(s.session || ""),
        String(s.title || ""),
        active ? String(status.type || "busy") : "idle",
        s.created ? new Date(Number(s.created)).toISOString() : "",
        String(s.model || ""),
        String(s.tokens == null ? "" : s.tokens),
        String(s.cost || ""),
      ]);
    });
  });
  return rows;
}

function csvCell(value) {
  var s = String(value == null ? "" : value);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function activityCsv(agents, sessionsByAgent, statuses, period, nowMs) {
  return activityExportRows(agents, sessionsByAgent, statuses, period, nowMs)
    .map(function (r) { return r.map(csvCell).join(","); })
    .join("\n");
}

function activityExportJson(agents, sessionsByAgent, statuses, period, nowMs) {
  var rows = activityExportRows(agents, sessionsByAgent, statuses, period, nowMs);
  var header = rows.shift();
  var sessions = rows.map(function (r) {
    var obj = {};
    header.forEach(function (h, i) { obj[h] = r[i]; });
    return obj;
  });
  return JSON.stringify({
    project: String((typeof window !== "undefined" && window.__sayrhaziRoot) || ""),
    period: period || "all",
    generated_at: new Date(nowMs || Date.now()).toISOString(),
    sessions: sessions,
  }, null, 2);
}

function downloadActivityText(filename, mime, text) {
  try {
    var blob = new Blob([text], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  } catch (e) {
    console.error("[activity] export impossible", e);
  }
}

function activityExport(kind) {
  var agents = activityData.agents || [];
  var byAgent = {};
  agents.forEach(function (a) { byAgent[a.agent_file] = activitySessionsFor(a.agent_file); });
  var stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  var statuses = activityMergedStatuses();
  if (kind === "csv") {
    downloadActivityText("sayrhazi-activite-" + activityPeriod + "-" + stamp + ".csv",
      "text/csv;charset=utf-8", activityCsv(agents, byAgent, statuses, activityPeriod));
    return;
  }
  downloadActivityText("sayrhazi-activite-" + activityPeriod + "-" + stamp + ".json",
    "application/json", activityExportJson(agents, byAgent, statuses, activityPeriod));
}

// Une entrée par agent : les rôles legacy (frontend/backend) doublonnent
// Ali et Bamse dans la réponse brute.
function dedupeAgentEntries(list) {
  var seen = {};
  return (Array.isArray(list) ? list : []).filter(function (a) {
    var file = a && a.agent_file;
    if (!file || seen[file]) return false;
    seen[file] = true;
    return true;
  });
}

async function activityFetchAgents() {
  var data = await activityFetchJson("/api/chat/agents", { agents: [] });
  return dedupeAgentEntries(data.agents);
}

// Resume d'un agent a partir de ses sessions du projet (aucune donnee machine).
function activityAgentSummary(agentFile, sessions) {
  var statuses = activityMergedStatuses();
  var pendingMap = activityData.pendingBySession || {};
  var ids = {};
  var active = 0, cost = 0, tokens = 0, last = 0, pending = 0;
  var models = {};
  (sessions || []).forEach(function (s) {
    if (!s) return;
    if (s.session) ids[s.session] = true;
    if (activityIsActive(statuses[s.session])) active++;
    var c = parseFloat(String(s.cost || "").replace(/[^0-9.\-]/g, ""));
    if (isFinite(c)) cost += c;
    var tk = Number(s.tokens);
    if (isFinite(tk)) tokens += tk;
    var created = Number(s.created || 0);
    if (created > last) last = created;
    if (s.model && s.model !== "n/d") models[s.model] = true;
  });
  Object.keys(ids).forEach(function (sid) {
    var p = pendingMap[sid] || {};
    pending += pendingCount(p, "permission") + pendingCount(p, "question");
  });
  return {
    active: active, total: (sessions || []).length, cost: cost, tokens: tokens,
    last: last, pending: pending, models: Object.keys(models),
  };
}

function activityDateTime(ms) {
  try {
    return new Date(Number(ms)).toLocaleString("fr-FR", {
      day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
    });
  } catch (e) { return ""; }
}

function activityKpi(label, value) {
  return '<div class="activity-kpi">' +
    '<span class="activity-kpi-value">' + esc(value) + '</span>' +
    '<span class="activity-kpi-label">' + esc(label) + '</span>' +
  '</div>';
}

function renderActivityAgentCards() {
  var strip = document.getElementById("activity-agent-cards");
  if (!strip) return;
  var statuses = activityMergedStatuses();
  strip.innerHTML = (activityData.agents || []).map(function (a) {
    var sessions = activitySessionsFor(a.agent_file);
    var active = sessions.filter(function (s) {
      return activityIsActive(statuses[s.session]);
    }).length;
    // Run watcher pas encore associé à une session : l'agent est quand même actif.
    active += (activityData.watcherCalls || []).filter(function (c) {
      return String(c.agent || "") === a.agent_file && !c.session_id;
    }).length;
    var selected = a.agent_file === activitySelectedAgent;
    var color = AGENT_COLORS[a.agent_file] || "#94a3b8";
    return '<button type="button" role="tab" aria-selected="' + (selected ? "true" : "false") +
      '" class="activity-agent-card' + (selected ? " activity-agent-card--selected" : "") +
      '" data-agent="' + escAttr(a.agent_file) + '" style="--agent:' + escAttr(color) + '">' +
      '<span class="activity-agent-mono">' + esc(agentMonogram(a.agent_file)) + '</span>' +
      '<span class="activity-agent-name">' + esc(a.display_name || a.agent_file) + '</span>' +
      '<span class="activity-agent-state">' + (active
        ? '<span class="activity-dot activity-dot--busy" aria-hidden="true"></span>' +
          active + ' active' + (active > 1 ? 's' : '')
        : 'au repos') + '</span>' +
    '</button>';
  }).join("");
  strip.querySelectorAll(".activity-agent-card").forEach(function (card) {
    card.addEventListener("click", function () {
      selectActivityAgent(card.getAttribute("data-agent"));
    });
  });
}

function renderActivityAgentPanel() {
  var agent = (activityData.agents || []).filter(function (a) {
    return a.agent_file === activitySelectedAgent;
  })[0] || null;
  var sessions = activitySessionsFor(activitySelectedAgent);
  var summary = activityAgentSummary(activitySelectedAgent, sessions);
  var titleEl = document.getElementById("activity-agent-title");
  if (titleEl) titleEl.textContent = agent ? (agent.display_name || agent.agent_file) : "-";
  var metaEl = document.getElementById("activity-agent-meta");
  if (metaEl) {
    metaEl.textContent = [(agent && agent.role) || "", summary.models.join(", ")]
      .filter(Boolean).join(" · ");
  }
  var kpis = document.getElementById("activity-agent-kpis");
  if (kpis) {
    kpis.innerHTML = [
      activityKpi("Sessions actives", String(summary.active)),
      activityKpi("Sessions", String(summary.total)),
      activityKpi("Coût", "$" + summary.cost.toFixed(2)),
      activityKpi("Contexte cumulé", formatTokensCompact(summary.tokens)),
      activityKpi("Demandes", String(summary.pending)),
      activityKpi("Dernière activité", summary.last ? activityDateTime(summary.last) : "-"),
    ].join("");
  }
  renderActivityAgentSessions(activitySelectedAgent, sessions);
}

function renderActivityAgentSessions(agentFile, sessions) {
  var el = document.getElementById("activity-agent-sessions");
  if (!el) return;
  var statuses = activityMergedStatuses();
  var pendingMap = activityData.pendingBySession || {};
  // Même ordre que la barre latérale du chat : dernière session utilisée en
  // tête (time_updated décroissant, fourni par l'historique).
  var sorted = (sessions || []).slice().sort(function (a, b) {
    return Number(b.updated || b.created || 0) - Number(a.updated || a.created || 0);
  });
  if (!sorted.length) {
    el.innerHTML = '<div class="activity-empty">Aucune session pour cet agent.</div>';
    return;
  }
  el.innerHTML = sorted.map(function (s) {
    var st = statuses[s.session];
    var active = activityIsActive(st);
    var pending = pendingMap[s.session] || {};
    var badges = "";
    if (pendingCount(pending, "permission")) badges += '<span class="activity-badge activity-badge--request">\u25b3 ' + pendingCount(pending, "permission") + '</span>';
    if (pendingCount(pending, "question")) badges += '<span class="activity-badge activity-badge--request">? ' + pendingCount(pending, "question") + '</span>';
    var sub = [
      s.time || activityDateTime(s.created),
      s.model && s.model !== "n/d" ? s.model : "",
      s.tokens ? formatTokensCompact(s.tokens) + " tok" : "",
      s.cost && s.cost !== "n/d" ? s.cost : "",
    ].filter(Boolean).join(" · ");
    var dot = active
      ? (String(st.type) === "retry" ? "activity-dot--retry" : "activity-dot--busy")
      : "activity-dot--idle";
    var selected = String(s.session) === String(activityTraceSessionId);
    return '<div class="activity-row activity-session-row' +
        (selected ? " activity-session-row--selected" : "") +
        '" role="button" tabindex="0" title="Inspecter la trace de cette session"' +
        ' data-session-id="' + escAttr(s.session) + '" data-agent="' + escAttr(agentFile) + '">' +
      '<span class="activity-dot ' + dot + '" aria-hidden="true"></span>' +
      '<span class="activity-main">' +
        '<span class="activity-title">' + esc(String(s.title || s.session)) + '</span>' +
        '<span class="activity-sub">' + esc(sub) + '</span>' +
      '</span>' +
      '<span class="activity-badges">' + badges + '</span>' +
      '<button type="button" class="activity-session-open" data-agent="' + escAttr(agentFile) +
        '" data-open-session="' + escAttr(s.session) +
        '" title="Ouvrir dans le chat" aria-label="Ouvrir dans le chat">\u2197</button>' +
    '</div>';
  }).join("");
  el.querySelectorAll(".activity-session-row").forEach(function (row) {
    var select = function () {
      selectActivityTraceSession(row.getAttribute("data-agent"), row.getAttribute("data-session-id"));
    };
    row.addEventListener("click", select);
    row.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(); }
    });
  });
  el.querySelectorAll(".activity-session-open").forEach(function (btn) {
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      openActivitySession(btn.getAttribute("data-agent"), btn.getAttribute("data-open-session"));
    });
  });
}

// Sélectionne la session dont on inspecte la trace (sans quitter la page).
function selectActivityTraceSession(agentFile, sessionId) {
  if (!agentFile || !sessionId) return;
  loadActivityTraceForAgent(agentFile, sessionId);
  renderActivityAgentSessions(agentFile, activityData.sessionsByAgent[agentFile] || []);
}

// === Graphiques de la page Activité (Chart.js local) =======================
var activityCharts = {};

function activityChartPalette(n) {
  var base = ["#38bdf8", "#22c55e", "#f59e0b", "#ef4444", "#a78bfa",
              "#14b8a6", "#f472b6", "#84cc16", "#f97316"];
  var out = [];
  for (var i = 0; i < n; i++) out.push(base[i % base.length]);
  return out;
}

function activityCostByAgent(agents, sessionsByAgent) {
  var rows = [];
  (agents || []).forEach(function (a) {
    var cost = 0;
    (sessionsByAgent[a.agent_file] || []).forEach(function (s) {
      var c = parseFloat(String((s && s.cost) || "").replace(/[^0-9.\-]/g, ""));
      if (isFinite(c)) cost += c;
    });
    if (cost > 0) rows.push({ label: a.display_name || a.agent_file, value: Number(cost.toFixed(2)) });
  });
  rows.sort(function (x, y) { return y.value - x.value; });
  return {
    labels: rows.map(function (r) { return r.label; }),
    values: rows.map(function (r) { return r.value; }),
  };
}

function activitySessionsByAgent(agents, sessionsByAgent, statuses) {
  var labels = [], fullLabels = [], active = [], inactive = [];
  (agents || []).forEach(function (a) {
    var list = sessionsByAgent[a.agent_file] || [];
    if (!list.length) return;
    var nActive = list.filter(function (s) {
      return activityIsActive((statuses || {})[s.session]);
    }).length;
    // Initiales sur l'axe (comme les pastilles), nom complet en infobulle.
    labels.push(String(agentMonogram(a.agent_file) || "").toUpperCase());
    fullLabels.push(a.display_name || a.agent_file);
    active.push(nActive);
    inactive.push(Math.max(0, list.length - nActive));
  });
  return { labels: labels, fullLabels: fullLabels, active: active, inactive: inactive };
}

function activityTokensByAgent(agents, sessionsByAgent) {
  var labels = [], fullLabels = [], values = [];
  // Tous les agents, dans l'ordre de la configuration (pas de tri ni de
  // suppression des zéros) : l'axe reste stable et complet.
  (agents || []).forEach(function (a) {
    var tokens = 0;
    (sessionsByAgent[a.agent_file] || []).forEach(function (s) {
      var n = Number(s && s.tokens);
      if (isFinite(n)) tokens += n;
    });
    labels.push(String(agentMonogram(a.agent_file) || "").toUpperCase());
    fullLabels.push(a.display_name || a.agent_file);
    values.push(tokens);
  });
  return { labels: labels, fullLabels: fullLabels, values: values };
}

// Nombre de tokens abrégé pour les axes : 4K, 1.2M (jamais 4.0K).
function formatChartTokens(n) {
  var num = Number(n);
  if (!isFinite(num) || num === 0) return "0";
  if (Math.abs(num) >= 1000000) return (num / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
  if (Math.abs(num) >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, "") + "K";
  return String(Math.round(num));
}

function activitySessionShare(agents, sessionsByAgent) {
  var labels = [], values = [];
  (agents || []).forEach(function (a) {
    var n = (sessionsByAgent[a.agent_file] || []).length;
    if (!n) return;
    labels.push(a.display_name || a.agent_file);
    values.push(n);
  });
  return { labels: labels, values: values };
}

// Heatmap : une ligne par agent, une colonne par jour (N derniers jours),
// valeur = nombre de sessions créées ce jour-là. Données du projet seulement.
// Clé de jour locale (AAAA-MM-JJ), alignée sur l'agrégat serveur.
function activityDayKey(ms) {
  var d = new Date(Number(ms));
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") +
    "-" + String(d.getDate()).padStart(2, "0");
}

function activityHeatmapData(agents, sessionsByAgent, nowMs, days, daily) {
  var n = Math.max(1, Number(days) || 14);
  var now = Number(nowMs) || Date.now();
  var dayMs = 24 * 3600 * 1000;
  var startDate = new Date(now);
  startDate.setHours(0, 0, 0, 0);
  var start = startDate.getTime() - (n - 1) * dayMs;
  var labels = [];
  for (var i = 0; i < n; i++) {
    labels.push(new Date(start + i * dayMs).toLocaleDateString("fr-FR", {
      day: "2-digit", month: "2-digit",
    }));
  }
  // Activité réelle par jour et par agent (agrégée côté serveur sur toutes
  // les sessions) ; repli sur la dernière utilisation des sessions connues.
  var dailyMap = {};
  var hasDaily = Array.isArray(daily) && daily.length > 0;
  (hasDaily ? daily : []).forEach(function (row) {
    if (!row || !row.day) return;
    var key = String(row.agent || "") + "|" + String(row.day);
    dailyMap[key] = (dailyMap[key] || 0) + Number(row.count || 0);
  });
  var rows = (agents || []).map(function (a) {
    var cells = [];
    for (var j = 0; j < n; j++) cells.push(0);
    if (hasDaily) {
      for (var k = 0; k < n; k++) {
        // Midi pour éviter les surprises de changement d'heure.
        var key = a.agent_file + "|" + activityDayKey(start + k * dayMs + 12 * 3600 * 1000);
        cells[k] = dailyMap[key] || 0;
      }
    } else {
      (sessionsByAgent[a.agent_file] || []).forEach(function (s) {
        // Jour d'activité = dernière utilisation de la session.
        var c = Number((s && (s.updated || s.created))) || 0;
        if (!c || c < start) return;
        var idx = Math.floor((c - start) / dayMs);
        if (idx >= 0 && idx < n) cells[idx]++;
      });
    }
    return {
      file: a.agent_file,
      label: a.display_name || a.agent_file,
      monogram: String(agentMonogram(a.agent_file) || "").toUpperCase(),
      cells: cells,
    };
  });
  var max = 0;
  rows.forEach(function (r) {
    r.cells.forEach(function (v) { if (v > max) max = v; });
  });
  return { labels: labels, rows: rows, max: max, daily: hasDaily };
}

function renderActivityHeatmap() {
  var el = document.getElementById("activity-heatmap");
  if (!el) return;
  var data = activityHeatmapData(
    activityData.agents || [], activityData.sessionsByAgent || {},
    Date.now(), 14, activityData.daily || []);
  if (!data.rows.length) {
    el.innerHTML = '<div class="activity-empty">Aucune session pour ce projet.</div>';
    return;
  }
  var cols = "style=\"grid-template-columns: 2.2rem repeat(" + data.labels.length +
    ", minmax(0, 1fr));\"";
  var head = '<div class="heatmap-row heatmap-row--head" ' + cols + '>' +
    '<span class="heatmap-agent"></span>' +
    data.labels.map(function (l) {
      return '<span class="heatmap-label">' + esc(l) + '</span>';
    }).join("") + '</div>';
  var body = data.rows.map(function (r) {
    return '<div class="heatmap-row" ' + cols + '>' +
      '<span class="heatmap-agent" title="' + escAttr(r.label) + '">' + esc(r.monogram) + '</span>' +
      r.cells.map(function (v, i) {
        return '<span class="heatmap-cell heatmap-cell--' + Math.min(4, v) + '" title="' +
          escAttr(r.label + " · " + data.labels[i] + " : " + v + " activité(s) ce jour") + '">' +
          (v ? v : "") + '</span>';
      }).join("") +
    '</div>';
  }).join("");
  var legend = '<div class="heatmap-legend"><span>moins</span>' +
    [0, 1, 2, 3, 4].map(function (n) {
      return '<span class="heatmap-cell heatmap-cell--' + n + '" aria-hidden="true"></span>';
    }).join("") +
    '<span>plus</span></div>';
  el.innerHTML = head + body + legend;
}

function traceFamilyDistribution(items) {
  var counts = {};
  (items || []).forEach(function (it) {
    if (!it || it.kind !== "tool") return;
    var k = toolKindOf(it) || "other";
    counts[k] = (counts[k] || 0) + 1;
  });
  var labels = [], values = [];
  TRACE_TOOL_KINDS.forEach(function (t) {
    if (counts[t.key]) {
      labels.push(t.label);
      values.push(counts[t.key]);
    }
  });
  return { labels: labels, values: values };
}

function traceTopToolData(items, limit) {
  var counts = {};
  (items || []).forEach(function (it) {
    if (!it || it.kind !== "tool") return;
    var name = String(it.tool || "?");
    counts[name] = (counts[name] || 0) + 1;
  });
  var rows = Object.keys(counts).map(function (k) { return { label: k, value: counts[k] }; });
  rows.sort(function (a, b) { return b.value - a.value; });
  rows = rows.slice(0, limit || 8);
  return {
    labels: rows.map(function (r) { return r.label; }),
    values: rows.map(function (r) { return r.value; }),
  };
}

// Activité par minute sur les N dernières minutes (items horodatés par le
// serveur avec le time_created de leur part).
// Libellé horaire court (15h), calculé depuis l'heure locale - aucune date en dur.
function formatHourTick(ms) {
  var d = new Date(Number(ms));
  return String(d.getHours()).padStart(2, "0") + "h";
}

// Activité par heure : 24 heures complètes + l'heure en cours, de la même
// heure hier à la même heure aujourd'hui (25 points).
function traceActivityLast24h(items, anchorMs) {
  var anchor = Number(anchorMs) || Date.now();
  var hourMs = 3600000;
  var endHour = Math.floor(anchor / hourMs);
  var startHour = endHour - 24;
  var buckets = [];
  for (var i = 0; i < 25; i++) buckets.push(0);
  (items || []).forEach(function (it) {
    var t = Number(it && it.time);
    if (!isFinite(t)) return;
    var h = Math.floor(t / hourMs);
    if (h < startHour || h > endHour) return;
    buckets[h - startHour]++;
  });
  var labels = [], values = [], total = 0;
  for (var h = startHour; h <= endHour; h++) {
    labels.push(formatHourTick(h * hourMs));
    var n = buckets[h - startHour];
    values.push(n);
    total += n;
  }
  return { labels: labels, values: values, total: total,
           start: startHour * hourMs, end: endHour * hourMs };
}

// Variante pré-agrégée : [[heure_ms, nombre], …] fournie par le serveur pour
// toute la session (indépendant de la pagination).
function traceHourlyFromBuckets(hourly, anchorMs) {
  var anchor = Number(anchorMs) || Date.now();
  var hourMs = 3600000;
  var endHour = Math.floor(anchor / hourMs);
  var startHour = endHour - 24;
  var map = {};
  (hourly || []).forEach(function (pair) {
    if (!pair) return;
    map[Number(pair[0])] = Number(pair[1]) || 0;
  });
  var labels = [], values = [], total = 0;
  for (var h = startHour; h <= endHour; h++) {
    labels.push(formatHourTick(h * hourMs));
    var n = map[h * hourMs] || 0;
    values.push(n);
    total += n;
  }
  return { labels: labels, values: values, total: total,
           start: startHour * hourMs, end: endHour * hourMs };
}
// Somme de la répartition native des tokens des messages d'une session.
function traceTokenBreakdown(messages) {
  var out = { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0 };
  (messages || []).forEach(function (m) {
    var t = m && m.tokens_breakdown;
    if (!t || typeof t !== "object") return;
    Object.keys(out).forEach(function (k) {
      var n = Number(t[k]);
      if (isFinite(n)) out[k] += n;
    });
  });
  return out;
}

function chartsAvailable() {
  if (typeof Chart !== "undefined") return true;
  ["activity-project-charts", "activity-agent-charts"].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.hidden = true;
  });
  return false;
}

// === Vague lumineuse sur les barres des agents actifs ========================
var activityWaveRegistered = false;

function activityReducedMotion() {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function activityWavePlugin() {
  return {
    id: "activityWave",
    afterDatasetsDraw: function (chart) {
      var opts = chart.options && chart.options.plugins && chart.options.plugins.activityWave;
      var active = opts && opts.active;
      if (!active || !active.length || !chart.ctx) return;
      var meta = chart.getDatasetMeta(0);
      if (!meta || !meta.data) return;
      var seconds = Date.now() / 1000;
      active.forEach(function (index) {
        var bar = meta.data[index];
        if (!bar || typeof bar.getProps !== "function") return;
        var p = bar.getProps(["x", "y", "base", "width", "height", "horizontal"], true);
        var rect;
        if (p.horizontal) {
          rect = { x: Math.min(p.base, p.x), y: p.y - p.height / 2,
                   w: Math.abs(p.x - p.base), h: p.height };
        } else {
          rect = { x: p.x - p.width / 2, y: Math.min(p.y, p.base),
                   w: p.width, h: Math.abs(p.base - p.y) };
        }
        if (!rect.w || !rect.h) return;
        var ctx = chart.ctx;
        // Effet « liquide dans un tube » : surface ondulante animée, remplissage
        // dégradé sous la vague.
        var amp = Math.min(4, Math.max(1.5, rect.h / 6));
        var phase = seconds * 2.4;
        var steps = Math.max(10, Math.floor(rect.w / 2));
        var surface = function (ratio) {
          return rect.y
            + amp * Math.sin(ratio * Math.PI * 4 + phase)
            + amp * 0.45 * Math.sin(ratio * Math.PI * 6 - phase * 1.3);
        };
        ctx.save();
        ctx.beginPath();
        ctx.rect(rect.x, rect.y, rect.w, rect.h);
        ctx.clip();
        var grad = ctx.createLinearGradient(0, rect.y, 0, rect.y + rect.h);
        grad.addColorStop(0, "rgba(134,239,172,.75)");
        grad.addColorStop(1, "rgba(34,197,94,.22)");
        ctx.beginPath();
        ctx.moveTo(rect.x, rect.y + rect.h);
        for (var i = 0; i <= steps; i++) {
          var ratio = i / steps;
          ctx.lineTo(rect.x + ratio * rect.w, surface(ratio));
        }
        ctx.lineTo(rect.x + rect.w, rect.y + rect.h);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
        // Ligne de surface plus claire.
        ctx.beginPath();
        for (var j = 0; j <= steps; j++) {
          var ratio2 = j / steps;
          var yy = surface(ratio2);
          if (j === 0) ctx.moveTo(rect.x, yy);
          else ctx.lineTo(rect.x + ratio2 * rect.w, yy);
        }
        ctx.strokeStyle = "rgba(220,252,231,.85)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      });
    },
  };
}

function ensureActivityWavePlugin() {
  if (activityWaveRegistered || typeof Chart === "undefined") return;
  Chart.register(activityWavePlugin());
  activityWaveRegistered = true;
}

function stopActivityWave(chart) {
  if (!chart) return;
  chart.__activityWave = false;
  if (chart.__activityWaveRaf) cancelAnimationFrame(chart.__activityWaveRaf);
  chart.__activityWaveRaf = null;
}

// Boucle continue uniquement tant qu'un agent est actif ; aucune donnée
// n'est modifiée, seul un reflet est dessiné par-dessus les barres vertes.
function setActivityWave(chart, active) {
  if (!chart) return;
  if (!chart.options.plugins) chart.options.plugins = {};
  chart.options.plugins.activityWave = { active: active || [] };
  var wants = active && active.length && !activityReducedMotion();
  if (!wants) {
    stopActivityWave(chart);
    return;
  }
  if (chart.__activityWave) return;
  chart.__activityWave = true;
  var tick = function () {
    if (!chart.__activityWave) return;
    if (!(typeof document !== "undefined" && document.hidden)) chart.draw();
    chart.__activityWaveRaf = requestAnimationFrame(tick);
  };
  tick();
}

function destroyActivityChart(id) {
  if (!activityCharts[id]) return;
  stopActivityWave(activityCharts[id]);
  try { activityCharts[id].destroy(); } catch (e) { /* ignore */ }
  delete activityCharts[id];
}

function upsertActivityChart(id, type, data, options) {
  if (typeof Chart === "undefined") return null;
  var canvas = document.getElementById(id);
  if (!canvas || typeof canvas.getContext !== "function") return null;
  destroyActivityChart(id);
  activityCharts[id] = new Chart(canvas.getContext("2d"), {
    type: type,
    data: data,
    options: Object.assign({
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: { legend: { display: false } },
    }, options || {}),
  });
  return activityCharts[id];
}

function activityAxis() {
  return {
    x: { grid: { color: "rgba(148,163,184,.12)" }, ticks: { color: "#94a3b8" } },
    y: { grid: { display: false }, ticks: { color: "#94a3b8" } },
  };
}

function renderProjectActivityCharts() {
  if (!chartsAvailable()) return;
  // Les graphiques du projet vont être (re)dessinés : retirer le placeholder.
  setActivityChartLoading(ACTIVITY_PROJECT_CHART_IDS, false);
  if (Chart.defaults) {
    Chart.defaults.color = "#94a3b8";
    Chart.defaults.borderColor = "rgba(148,163,184,.15)";
    if (Chart.defaults.font) Chart.defaults.font.family = "'Fira Code', monospace";
  }
  var agents = activityData.agents || [];
  var byAgent = {};
  agents.forEach(function (a) { byAgent[a.agent_file] = activitySessionsFor(a.agent_file); });
  ensureActivityWavePlugin();
  var cost = activityCostByAgent(agents, byAgent);
  upsertActivityChart("chart-cost-agent", "bar", {
    labels: cost.labels,
    datasets: [{ label: "Coût ($)", data: cost.values, backgroundColor: "#38bdf8", borderRadius: 4 }],
  }, { indexAxis: "y", scales: activityAxis() });
  var ses = activitySessionsByAgent(agents, byAgent, activityMergedStatuses());
  var sessionsChart = upsertActivityChart("chart-sessions-agent", "bar", {
    labels: ses.labels,
    datasets: [
      { label: "Actives", data: ses.active, backgroundColor: "#22c55e" },
      { label: "Inactives", data: ses.inactive, backgroundColor: "#475569" },
    ],
  }, {
    plugins: {
      legend: { display: true, labels: { color: "#94a3b8", boxWidth: 10 } },
      tooltip: {
        callbacks: {
          title: function (items) {
            var i = items && items.length ? items[0].dataIndex : 0;
            return ses.fullLabels[i] || (items && items.length ? items[0].label : "");
          },
        },
      },
    },
    scales: {
      x: { stacked: true, grid: { color: "rgba(148,163,184,.12)" }, ticks: { color: "#94a3b8" } },
      y: { stacked: true, grid: { display: false }, ticks: { color: "#94a3b8" } },
    },
  });
  // Vague lumineuse uniquement sur les barres des agents actifs (segment vert).
  var activeIdx = [];
  ses.active.forEach(function (n, i) { if (n > 0) activeIdx.push(i); });
  setActivityWave(sessionsChart, activeIdx);
  var tokens = activityTokensByAgent(agents, byAgent);
  upsertActivityChart("chart-tokens-agent", "line", {
    labels: tokens.labels,
    datasets: [{
      label: "Tokens",
      data: tokens.values,
      borderColor: "#14b8a6",
      // Dégradé vertical sous la courbe (haut plus dense, bas transparent).
      backgroundColor: function (context) {
        var chart = context && context.chart;
        var area = chart && chart.chartArea;
        var canvasCtx = chart && chart.ctx;
        if (!area || !canvasCtx || !canvasCtx.createLinearGradient) return "rgba(20,184,166,.18)";
        var gradient = canvasCtx.createLinearGradient(0, area.top, 0, area.bottom);
        gradient.addColorStop(0, "rgba(20,184,166,.38)");
        gradient.addColorStop(1, "rgba(20,184,166,0)");
        return gradient;
      },
      pointBackgroundColor: "#14b8a6",
      pointBorderColor: "#0f172a",
      pointRadius: 2,
      pointHoverRadius: 4,
      borderWidth: 1.5,
      fill: true,
      tension: 0.3,
    }],
  }, {
    plugins: {
      tooltip: {
        callbacks: {
          title: function (items) {
            var i = items && items.length ? items[0].dataIndex : 0;
            return tokens.fullLabels[i] || "";
          },
          label: function (item) {
            return "Tokens : " + formatChartTokens(item.parsed.y);
          },
        },
      },
    },
    scales: {
      x: { grid: { color: "rgba(148,163,184,.12)" }, ticks: { color: "#94a3b8" } },
      y: {
        grid: { color: "rgba(148,163,184,.12)" },
        ticks: {
          color: "#94a3b8",
          callback: function (value) { return formatChartTokens(value); },
        },
      },
    },
  });
  var share = activitySessionShare(agents, byAgent);
  upsertActivityChart("chart-sessions-share", "doughnut", {
    labels: share.labels,
    datasets: [{ data: share.values, backgroundColor: activityChartPalette(share.values.length), borderWidth: 0 }],
  }, { plugins: { legend: { display: true, position: "bottom", labels: { color: "#94a3b8", boxWidth: 10 } } } });
}

function renderAgentActivityCharts() {
  if (!chartsAvailable()) return;
  // Les graphiques de l'agent vont être (re)dessinés : retirer le placeholder.
  setActivityChartLoading(ACTIVITY_AGENT_CHART_IDS, false);
  var dist = traceFamilyDistribution(traceSourceItems);
  upsertActivityChart("chart-agent-tools", "doughnut", {
    labels: dist.labels,
    datasets: [{ data: dist.values, backgroundColor: activityChartPalette(dist.values.length), borderWidth: 0 }],
  }, { plugins: { legend: { display: true, position: "bottom", labels: { color: "#94a3b8", boxWidth: 10 } } } });
  var top = traceTopToolData(traceSourceItems, 8);
  upsertActivityChart("chart-agent-top-tools", "bar", {
    labels: top.labels,
    datasets: [{ label: "Appels", data: top.values, backgroundColor: "#a78bfa", borderRadius: 4 }],
  }, { indexAxis: "y", scales: activityAxis() });

  // Toujours la fenêtre [heure actuelle - 24 h, heure actuelle], que l'agent
  // soit actif ou non : les événements de la session restent dans cette
  // fenêtre. Aucune date en dur.
  var perHour = activityTraceHourly
    ? traceHourlyFromBuckets(activityTraceHourly, Date.now())
    : traceActivityLast24h(traceSourceItems, Date.now());
  var activityWrap = document.getElementById("chart-agent-activity-wrap");
  var hasTime = !!activityTraceHourly || (traceSourceItems || []).some(function (it) {
    return Number(it && it.time) > 0;
  });
  // Sans horodatage du tout (serveur pas encore redémarré), on masque.
  if (hasTime) {
    if (activityWrap) activityWrap.hidden = false;
    upsertActivityChart("chart-agent-activity", "line", {
    labels: perHour.labels,
    datasets: [{
      label: "Événements",
      data: perHour.values,
      borderColor: "#38bdf8",
      backgroundColor: function (context) {
        var chart = context && context.chart;
        var area = chart && chart.chartArea;
        var canvasCtx = chart && chart.ctx;
        if (!area || !canvasCtx || !canvasCtx.createLinearGradient) return "rgba(56,189,248,.18)";
        var gradient = canvasCtx.createLinearGradient(0, area.top, 0, area.bottom);
        gradient.addColorStop(0, "rgba(56,189,248,.38)");
        gradient.addColorStop(1, "rgba(56,189,248,0)");
        return gradient;
      },
      pointRadius: 1.5,
      borderWidth: 1.5,
      fill: true,
      tension: 0.3,
    }],
  }, {
    plugins: {
      tooltip: {
        callbacks: {
          label: function (item) { return item.parsed.y + " événement(s)"; },
        },
      },
    },
    scales: {
      x: { grid: { display: false }, ticks: { color: "#94a3b8", autoSkip: true, maxTicksLimit: 25, maxRotation: 0 } },
      y: {
        beginAtZero: true,
        grid: { color: "rgba(148,163,184,.12)" },
        ticks: { color: "#94a3b8", precision: 0 },
      },
    },
    });
  } else {
    destroyActivityChart("chart-agent-activity");
    if (activityWrap) activityWrap.hidden = true;
  }

  var tb = activityTraceTokens || { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0 };
  var tokenCanvas = document.getElementById("chart-agent-tokens-type");
  var tokenNote = document.getElementById("chart-agent-tokens-type-note");
  if (activityTraceTokensAvailable) {
    if (tokenCanvas) tokenCanvas.hidden = false;
    if (tokenNote) tokenNote.hidden = true;
    upsertActivityChart("chart-agent-tokens-type", "bar", {
    labels: ["Entrée", "Sortie", "Raisonnement", "Cache lu", "Cache écrit"],
    datasets: [{
      label: "Tokens",
      data: [tb.input, tb.output, tb.reasoning, tb.cache_read, tb.cache_write],
      backgroundColor: activityChartPalette(5),
      borderRadius: 4,
    }],
  }, {
    indexAxis: "y",
    plugins: {
      legend: { display: false },
      tooltip: {
        callbacks: {
          label: function (item) { return " " + formatChartTokens(item.parsed.x); },
        },
      },
    },
    scales: {
      x: {
        grid: { color: "rgba(148,163,184,.12)" },
        ticks: { color: "#94a3b8", callback: function (v) { return formatChartTokens(v); } },
      },
      y: { grid: { display: false }, ticks: { color: "#94a3b8" } },
    },
    });
  } else {
    destroyActivityChart("chart-agent-tokens-type");
    if (tokenCanvas) tokenCanvas.hidden = true;
    if (tokenNote) tokenNote.hidden = false;
  }
}

function selectActivityAgent(agentFile) {
  if (!agentFile) return;
  activitySelectedAgent = agentFile;
  traceToolsMenuOpen = false;
  renderActivityAgentCards();
  loadActivityTraceForAgent(agentFile);
  renderActivityAgentPanel();
}

// Session inspectée : celle demandée, sinon la plus pertinente (active
// d'abord, puis la plus récente).
function activityTraceTargetForAgent(agentFile, sessionId) {
  if (sessionId) return String(sessionId);
  // Même ordre que le chat : la session la plus récemment utilisée d'abord.
  var sessions = (activityData.sessionsByAgent[agentFile] || []).slice().sort(function (a, b) {
    return Number(b.updated || b.created || 0) - Number(a.updated || a.created || 0);
  });
  return sessions[0] ? String(sessions[0].session) : "";
}

async function loadActivityTraceForAgent(agentFile, sessionId) {
  var loadId = ++activityTraceLoadId;
  if (!agentFile) {
    activityTraceSessionId = "";
    activityTraceItems = [];
    traceSourceItems = [];
    activityTracePending = false;
    renderActivityTrace();
    setActivityChartLoading(ACTIVITY_AGENT_CHART_IDS, false);
    return;
  }
  var targetId = activityTraceTargetForAgent(agentFile, sessionId);
  // Même agent + même session : on garde l'affichage courant pendant le
  // rechargement (pas de boîte d'outils vidée ni de décalage visuel).
  var sameContext = activityTraceSessionId === targetId
    && traceContextKey === "activity:" + agentFile;
  activityTraceSessionId = targetId;
  if (!sameContext) {
    activityTraceItems = [];
    traceSourceItems = [];
    activityTraceTokens = null;
    activityTraceTokensAvailable = false;
    activityTraceHourly = null;
    setTraceContext("activity:" + agentFile);
    // Trace et graphiques vidés : placeholder le temps de la réponse.
    activityTracePending = !!activityTraceSessionId;
    renderActivityTrace();
    if (activityTracePending) setActivityChartLoading(ACTIVITY_AGENT_CHART_IDS, true);
  }
  if (!activityTraceSessionId) {
    setActivityChartLoading(ACTIVITY_AGENT_CHART_IDS, false);
    return;
  }
  var msgs = await activityFetchJson(
    "/api/chat/session/" + encodeURIComponent(activityTraceSessionId) + "/messages",
    { messages: null });
  if (loadId !== activityTraceLoadId) return; // un autre agent a été sélectionné
  if (!msgs || !Array.isArray(msgs.messages)) {
    // Échec : garder l'existant, mais ne pas laisser tourner le placeholder.
    activityTracePending = false;
    renderActivityTrace();
    setActivityChartLoading(ACTIVITY_AGENT_CHART_IDS, false);
    return;
  }
  // Remplacement atomique : la trace et le menu ne passent jamais par vide.
  activityTraceItems = activityItemsFromMessages(msgs.messages || []);
  traceSourceItems = activityTraceItems.slice();
  activityTraceTokens = msgs.tokens_breakdown_total || traceTokenBreakdown(msgs.messages || []);
  activityTraceTokensAvailable = !!msgs.tokens_breakdown_total
    || (msgs.messages || []).some(function (m) { return m && m.tokens_breakdown; });
  activityTraceHourly = Array.isArray(msgs.hourly) ? msgs.hourly : null;
  activityTracePending = false;
  renderActivityTrace();
  // Menu ouvert : ne pas le reconstruire, seuls les compteurs changent.
  if (!traceToolsMenuOpen) renderTraceFilters();
  renderAgentActivityCharts();
}

function renderActivityTraceItem(item) {
  if (!item) return "";
  var family = eventFamily(item) || "text";
  var kind = item.kind === "tool" ? toolKindOf(item) : "";
  var label = "";
  var body = "";
  if (item.kind === "reasoning") {
    label = "Thinking";
    body = String(item.text || "");
  } else if (item.kind === "text") {
    label = "Text";
    body = String(item.text || "");
  } else if (item.kind === "retry") {
    label = "Retry";
    body = String(item.error_message || "");
  } else if (item.kind === "tool") {
    label = String(item.tool || "Tool") + (item.state ? " · " + item.state : "");
    var bits = [];
    if (item.file) bits.push(item.file);
    if (item.params) bits.push(item.params);
    if (item.error) bits.push(item.error);
    if (!bits.length && item.tool_content) {
      bits.push(String(item.tool_content).split("\n").slice(0, 4).join("\n"));
    }
    body = bits.join(" · ");
  }
  if (body.length > 600) body = body.slice(0, 599) + "…";
  return '<div class="activity-trace-item ev-' + escAttr(family) +
    '" data-family="' + escAttr(family) + '" data-tool-kind="' + escAttr(kind) + '">' +
    '<div class="activity-trace-head"><span class="activity-trace-family">' + esc(label) + '</span></div>' +
    (body ? '<div class="activity-trace-body">' + esc(body) + '</div>' : '') +
  '</div>';
}

function renderActivityTrace() {
  var el = document.getElementById("activity-trace-preview");
  if (!el) return;
  updateTraceCounts();
  var html = "";
  if (!activityTraceSessionId) {
    html = '<div class="activity-empty">Aucune session pour cet agent.</div>';
  } else if (!activityTraceItems.length) {
    html = activityTracePending
      ? activityLoadingHtml()
      : '<div class="activity-empty">Aucun événement dans cette session.</div>';
  } else {
    html = activityTraceItems.map(renderActivityTraceItem).join("");
  }
  // Bilan des outils non sollicités (onglet Tools) : uniquement les types
  // réellement sélectionnés. Aucun type sélectionné = rien du tout.
  var selectedKinds = traceFilters.toolKinds || [];
  if (activityTraceSessionId && (traceFilters.tab || "all") === "tools" && selectedKinds.length) {
    var zeros = TRACE_TOOL_KINDS.filter(function (t) {
      return selectedKinds.indexOf(t.key) >= 0 && !(traceToolKindCounts[t.key] > 0);
    });
    if (zeros.length) {
      html += '<div class="trace-unsolicited">' +
        '<div class="trace-unsolicited-title">Non sollicités</div>' +
        zeros.map(function (t) {
          return '<div class="trace-unsolicited-line" data-tool-empty="' + t.key + '">' +
            '<span class="trace-unsolicited-tool">' + esc(t.label) + '</span>' +
            '<span class="trace-unsolicited-msg">' +
              esc(traceToolEmptyMessage(t.key, activitySelectedAgent)) +
            '</span>' +
          '</div>';
        }).join("") +
      '</div>';
    }
  }
  el.innerHTML = html;
  applyTraceFilters(el);
}


function openActivitySession(agentFile, sessionId) {
  if (!sessionId) return;
  if (!agentFile) agentFile = selectedChatAgent || "";
  if (!agentFile) return;
  pendingActivityOpen = sessionId;
  if (!navigateTo("/agents/" + encodeURIComponent(agentFile), "chat", agentFile)) {
    showView("chat");
    history.pushState(null, "", "/agents/" + encodeURIComponent(agentFile));
    lastPath = null;
    showChat(agentFile);
  }
}

function scheduleActivityRefresh() {
  if (currentView !== "activity") return;
  if (activityRefreshTimer !== null) clearTimeout(activityRefreshTimer);
  activityRefreshTimer = setTimeout(function () {
    activityRefreshTimer = null;
    loadActivity();
  }, 500);
}

function initActivityPage() {
  var btn = document.getElementById("activity-refresh");
  if (btn) btn.addEventListener("click", function () { loadActivity(); });
  var period = document.getElementById("activity-period");
  if (period) {
    try {
      var saved = sessionStorage.getItem("sayrhazi.activityPeriod");
      if (saved === "today" || saved === "7d" || saved === "all") activityPeriod = saved;
    } catch (e) { /* ignore */ }
    period.value = activityPeriod;
    period.addEventListener("change", function () {
      activityPeriod = period.value || "all";
      try { sessionStorage.setItem("sayrhazi.activityPeriod", activityPeriod); } catch (e) { /* ignore */ }
      renderActivityRows(activityData.activeRows || []);
      renderProjectActivityCharts();
      renderActivityAgentPanel();
      renderActivityHeatmap();
    });
  }
  var csv = document.getElementById("activity-export-csv");
  if (csv) csv.addEventListener("click", function () { activityExport("csv"); });
  var jsonBtn = document.getElementById("activity-export-json");
  if (jsonBtn) jsonBtn.addEventListener("click", function () { activityExport("json"); });
}


// === Indicateur circulaire d'usage du contexte (à côté du bouton Envoyer) ===
// Format compact comme la TUI : 87000 -> "87.0K", 1.2M -> "1.2M".
function formatTokensCompact(n) {
  var num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return "0.0K";
  if (num >= 1000000) return (num / 1000000).toFixed(1) + "M";
  return (num / 1000).toFixed(1) + "K";
}

function updateUsageRing(pct, tokens, limit, cachedPct) {
  const ring = document.getElementById("chat-usage-ring");
  const text = document.getElementById("chat-usage-ring-text");
  const tokensEl = document.getElementById("chat-usage-tokens");
  const fg = ring ? ring.querySelector(".chat-usage-ring-fg") : null;
  if (!ring || !text || !fg) return;
  var cachedLabel = (typeof cachedPct === "number" && Number.isFinite(cachedPct))
    ? " · " + cachedPct.toFixed(1) + "% cached" : "";
  if (typeof pct !== "number" || !Number.isFinite(pct)) {
    fg.style.strokeDasharray = "0 100";
    text.textContent = "—";
    if (tokensEl) {
      if ((tokens && Number(tokens) > 0) || cachedLabel) {
        tokensEl.textContent = "(" + formatTokensCompact(tokens || 0) + cachedLabel + ")";
        tokensEl.classList.add("has-usage");
        tokensEl.title = "Tokens utilisés" +
          (cachedLabel ? " · " + cachedPct.toFixed(1) + "% en cache" : "");
      } else {
        tokensEl.textContent = "";
        tokensEl.classList.remove("has-usage");
      }
    }
    ring.classList.remove("has-usage");
    ring.title = "Usage du contexte : inconnu" + cachedLabel;
    return;
  }
  const clamped = Math.max(0, Math.min(100, pct));
  fg.style.strokeDasharray = clamped + " 100";
  text.textContent = Math.round(clamped) + "%";
  if (tokensEl) {
    tokensEl.textContent = "(" + formatTokensCompact(tokens) + cachedLabel + ")";
    tokensEl.classList.add("has-usage");
    tokensEl.title = "Tokens utilisés" +
      (limit ? " : " + Number(tokens || 0).toLocaleString("fr-FR")
        + " / " + Number(limit).toLocaleString("fr-FR") : "") +
      (cachedLabel ? " · " + cachedPct.toFixed(1) + "% en cache" : "");
  }
  ring.classList.add("has-usage");
  ring.title = "Usage du contexte : " + Math.round(clamped) + " %" +
    (tokens ? " (" + tokens.toLocaleString("fr-FR") + " tok" + (limit ? " / " + limit.toLocaleString("fr-FR") : "") + ")" : "");
}

// Rafraîchit l'anneau au fil du streaming, sans dépasser un appel /info
// toutes les 1,5 s (les événements part/text_delta arrivent très vite).
var usageRingTimer = null;
var usageRingLastRefresh = 0;
function scheduleUsageRingRefresh(sessionId) {
  if (!sessionId || usageRingTimer) return;
  var wait = Math.max(0, 1500 - (Date.now() - usageRingLastRefresh));
  usageRingTimer = setTimeout(function () {
    usageRingTimer = null;
    usageRingLastRefresh = Date.now();
    refreshUsageRing(sessionId);
  }, wait);
}

async function refreshUsageRing(sessionId) {
  if (!sessionId) { updateUsageRing(0); return; }
  try {
    const resp = await fetch("/api/chat/session/" + encodeURIComponent(sessionId) + "/info");
    if (!resp.ok) return;
    const data = await resp.json().catch(function () { return {}; });
    if (data && data.ok) {
      updateUsageRing(data.usage_pct, data.usage_tokens, data.usage_limit, data.cached_pct);
    }
  } catch (err) {
    // Silencieux : l'indicateur reste sur sa dernière valeur.
  }
}
