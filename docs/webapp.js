import { parseTikTokBrowserFile } from "./tiktok_parser.js";
import {
  clearAllBrowserData,
  computeFlagCounts,
  computeSnapshotDiff,
  filterSnapshotAccounts,
  getAllFlagsMap,
  listSnapshots,
  saveSnapshot,
  setFlags,
} from "./storage.js";

const state = {
  snapshots: [],
  flagsMap: new Map(),
  selectedSnapshotId: null,
  selectedUsers: new Set(),
  filteredItems: [],
  pageItems: [],
  offset: 0,
  limit: 50,
  workerRequests: [],
};

const WORKER_URL_KEY = "sentinel_worker_url";
const LIVE_WORKER_URL = "https://sentinel-tiktok-oauth-worker.ghost-messenger.workers.dev";
const WORKER_SCOPE_KEY = "sentinel_worker_scope";
const WORKER_REQS_KEY = "sentinel_worker_requests";
const OAUTH_SESSION_KEY = "sentinel_oauth_session";
const OAUTH_META_KEY = "sentinel_oauth_meta";

const $ = (id) => document.getElementById(id);

function escapeHtml(text) {
  return String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function showToast(msg, isError = false) {
  const box = $("toastBox");
  box.textContent = msg;
  box.classList.remove("hidden", "error");
  if (isError) box.classList.add("error");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => box.classList.add("hidden"), 4500);
}

function getActiveSnapshot() {
  return state.snapshots.find((s) => s.id === Number(state.selectedSnapshotId)) || state.snapshots[0] || null;
}

function renderKpisAndHistory() {
  const snapSelect = $("snapshotSelect");
  snapSelect.innerHTML = state.snapshots.length
    ? state.snapshots.map((s) => `<option value="${s.id}">#${s.id} — ${escapeHtml(s.label)}</option>`).join("")
    : `<option value="">Nessuno snapshot locale</option>`;

  const active = getActiveSnapshot();
  if (active) {
    state.selectedSnapshotId = active.id;
    snapSelect.value = String(active.id);
  } else {
    state.selectedSnapshotId = null;
  }

  $("kpiFollowing").textContent = active ? active.following_count : "0";
  $("kpiFollowers").textContent = active ? active.followers_count : "0";
  $("kpiNonFollowers").textContent = active ? active.non_followers_count : "0";
  $("kpiMutual").textContent = active ? active.mutual_count : "0";

  const fc = computeFlagCounts(active, state.flagsMap);
  $("kpiWhitelist").textContent = fc.whitelist;
  $("kpiRemoved").textContent = fc.removed;

  const prev = active ? state.snapshots.find((s) => s.id < active.id) || null : null;
  const diff = computeSnapshotDiff(active, prev);

  $("diffSummary").textContent = diff.has_previous
    ? `Confronto rispetto a #${diff.previous_snapshot.id} (${diff.previous_snapshot.label}): ${diff.recent_unfollowers.length} unfollower, ${diff.new_followers.length} nuovi follower.`
    : "Carica almeno 2 esportazioni nel tempo per rilevare gli unfollower recenti.";

  $("unfollowersTbody").innerHTML = diff.recent_unfollowers.length
    ? diff.recent_unfollowers
        .map((u) => `<tr><td>@${escapeHtml(u.username)}</td><td><a class="link-user" href="${escapeHtml(u.profile_url)}" target="_blank" rel="noopener">Apri</a></td></tr>`)
        .join("")
    : `<tr><td colspan="2" class="empty-cell">Nessun unfollower rilevato.</td></tr>`;

  $("newFollowersTbody").innerHTML = diff.new_followers.length
    ? diff.new_followers
        .map((u) => `<tr><td>@${escapeHtml(u.username)}</td><td><a class="link-user" href="${escapeHtml(u.profile_url)}" target="_blank" rel="noopener">Apri</a></td></tr>`)
        .join("")
    : `<tr><td colspan="2" class="empty-cell">Nessun nuovo follower rilevato.</td></tr>`;

  $("snapshotsTbody").innerHTML = state.snapshots.length
    ? state.snapshots
        .map((s) => `<tr><td>#${s.id}</td><td>${escapeHtml(s.label)}</td><td>${s.following_count}</td><td>${s.followers_count}</td><td>${s.non_followers_count}</td><td>${escapeHtml(s.created_at)}</td></tr>`)
        .join("")
    : `<tr><td colspan="6" class="empty-cell">Nessuno snapshot salvato nel browser.</td></tr>`;
}

function updateSelectionUi() {
  const count = state.selectedUsers.size;
  $("selectedCount").textContent = String(count);
  const disabled = count === 0;
  $("btnOpenBatch").disabled = disabled;
  $("btnMarkRemoved").disabled = disabled;
  $("btnMarkWhitelist").disabled = disabled;
  $("btnMarkActive").disabled = disabled;

  $("selectAllPage").checked =
    state.pageItems.length > 0 && state.pageItems.every((i) => state.selectedUsers.has(i.username));
}

function renderAccountsTable() {
  const active = getActiveSnapshot();
  if (!active) {
    state.filteredItems = [];
    state.pageItems = [];
    $("accountsTbody").innerHTML = `<tr><td colspan="6" class="empty-cell">Carica il tuo file .zip o .json di TikTok qui sopra per iniziare l'analisi locale.</td></tr>`;
    $("paginationInfo").textContent = "0 risultati";
    $("btnPrevPage").disabled = true;
    $("btnNextPage").disabled = true;
    updateSelectionUi();
    return;
  }

  state.filteredItems = filterSnapshotAccounts(active, state.flagsMap, {
    category: $("categoryFilter").value,
    flagFilter: $("flagFilter").value,
    query: $("searchInput").value,
  });

  const total = state.filteredItems.length;
  if (state.offset >= total) state.offset = 0;
  state.pageItems = state.filteredItems.slice(state.offset, state.offset + state.limit);

  const tbody = $("accountsTbody");
  if (!state.pageItems.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">Nessun account trovato con questi filtri.</td></tr>`;
  } else {
    const flagLabelMap = {
      active: "Da gestire",
      queued: "Aperto / In coda",
      removed: "Rimosso",
      whitelist: "Whitelist",
    };

    tbody.innerHTML = state.pageItems
      .map((item) => {
        const checked = state.selectedUsers.has(item.username) ? "checked" : "";
        let relBadge = `<span class="badge badge-nf">Non ti segue</span>`;
        if (item.is_following && item.is_follower) relBadge = `<span class="badge badge-mutual">Reciproco</span>`;
        else if (!item.is_following && item.is_follower) relBadge = `<span class="badge badge-fan">Solo Follower</span>`;

        const flagBadge = `<span class="badge badge-${escapeHtml(item.flag_status)}">${escapeHtml(flagLabelMap[item.flag_status] || item.flag_status)}</span>`;
        return `
          <tr>
            <td><input type="checkbox" class="row-check" data-username="${escapeHtml(item.username)}" ${checked}></td>
            <td>
              <a class="link-user" href="${escapeHtml(item.profile_url)}" target="_blank" rel="noopener">@${escapeHtml(item.username)}</a>
              ${item.display_name && item.display_name !== item.username ? `<div class="muted">${escapeHtml(item.display_name)}</div>` : ""}
            </td>
            <td>${relBadge}</td>
            <td>${flagBadge}</td>
            <td class="muted">${escapeHtml(item.following_at || item.follower_at || "-")}</td>
            <td>
              <a class="btn btn-secondary btn-sm" href="${escapeHtml(item.profile_url)}" target="_blank" rel="noopener">Apri Profilo</a>
              <button class="btn btn-danger btn-sm" data-action="removed" data-user="${escapeHtml(item.username)}">Rimosso</button>
              <button class="btn btn-ghost btn-sm" data-action="whitelist" data-user="${escapeHtml(item.username)}">Whitelist</button>
            </td>
          </tr>
        `;
      })
      .join("");
  }

  const start = total === 0 ? 0 : state.offset + 1;
  const end = Math.min(total, state.offset + state.pageItems.length);
  $("paginationInfo").textContent = `${start}-${end} di ${total} risultati`;
  $("btnPrevPage").disabled = state.offset <= 0;
  $("btnNextPage").disabled = state.offset + state.limit >= total;
  updateSelectionUi();
}

async function reloadFromDb() {
  state.snapshots = await listSnapshots();
  state.flagsMap = await getAllFlagsMap();
  renderKpisAndHistory();
  renderAccountsTable();
}

async function handleFile(file) {
  if (!file) return;
  try {
    const buffer = await file.arrayBuffer();
    const parsed = await parseTikTokBrowserFile(file.name, buffer);
    const saved = await saveSnapshot({
      label: file.name,
      ...parsed,
    });
    state.selectedSnapshotId = saved.id;
    state.offset = 0;
    state.selectedUsers.clear();
    await reloadFromDb();
    showToast(`Analisi completata: ${saved.following_count} seguiti, ${saved.followers_count} follower, ${saved.non_followers_count} non ti seguono.`);
  } catch (err) {
    showToast(err.message || "Errore durante la lettura dell'archivio.", true);
  }
}

async function applyBulkFlag(status) {
  const usernames = [...state.selectedUsers];
  if (!usernames.length) return;
  const updated = await setFlags(usernames, status);
  state.selectedUsers.clear();
  await reloadFromDb();
  showToast(`Aggiornati ${updated} account a "${status}".`);
}

function exportCsv() {
  if (!state.filteredItems.length) {
    return showToast("Nessun account da esportare.", true);
  }
  const escapeCsv = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
  const lines = [
    ["username", "display_name", "profile_url", "is_following", "is_follower", "flag_status", "following_at", "follower_at"].join(","),
    ...state.filteredItems.map((r) =>
      [r.username, r.display_name, r.profile_url, r.is_following ? 1 : 0, r.is_follower ? 1 : 0, r.flag_status, r.following_at, r.follower_at]
        .map(escapeCsv)
        .join(",")
    ),
  ];
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `sentinel_${$("categoryFilter").value}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  const dropzone = $("dropzone");
  const fileInput = $("fileInput");
  $("btnPickFile").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", (e) => handleFile(e.target.files?.[0]));

  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("dragover");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
    handleFile(e.dataTransfer?.files?.[0]);
  });

  $("snapshotSelect").addEventListener("change", (e) => {
    state.selectedSnapshotId = e.target.value ? Number(e.target.value) : null;
    state.offset = 0;
    state.selectedUsers.clear();
    renderKpisAndHistory();
    renderAccountsTable();
  });

  ["categoryFilter", "flagFilter"].forEach((id) => {
    $(id).addEventListener("change", () => {
      state.offset = 0;
      renderAccountsTable();
    });
  });

  $("searchInput").addEventListener("input", () => {
    state.offset = 0;
    renderAccountsTable();
  });

  $("accountsTbody").addEventListener("change", (e) => {
    if (!e.target.classList.contains("row-check")) return;
    const uname = e.target.dataset.username;
    if (e.target.checked) state.selectedUsers.add(uname);
    else state.selectedUsers.delete(uname);
    updateSelectionUi();
  });

  $("accountsTbody").addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    await setFlags([btn.dataset.user], btn.dataset.action);
    await reloadFromDb();
    showToast(`@${btn.dataset.user} aggiornato a "${btn.dataset.action}".`);
  });

  $("selectAllPage").addEventListener("change", (e) => {
    for (const item of state.pageItems) {
      if (e.target.checked) state.selectedUsers.add(item.username);
      else state.selectedUsers.delete(item.username);
    }
    renderAccountsTable();
  });

  $("btnPrevPage").addEventListener("click", () => {
    state.offset = Math.max(0, state.offset - state.limit);
    renderAccountsTable();
  });
  $("btnNextPage").addEventListener("click", () => {
    state.offset += state.limit;
    renderAccountsTable();
  });

  $("btnOpenBatch").addEventListener("click", async () => {
    const batch = [...state.selectedUsers].slice(0, 5);
    if (!batch.length) return;
    let blocked = 0;
    for (const uname of batch) {
      const win = window.open(`https://www.tiktok.com/@${uname}`, "_blank", "noopener");
      if (!win) blocked++;
    }
    await setFlags(batch, "queued");
    await reloadFromDb();
    if (blocked > 0) {
      showToast("Il browser ha bloccato alcuni popup: consenti i popup per aprire più profili insieme.", true);
    } else {
      showToast(`Aperti ${batch.length} profili nel browser.`);
    }
  });

  $("btnMarkRemoved").addEventListener("click", () => applyBulkFlag("removed"));
  $("btnMarkWhitelist").addEventListener("click", () => applyBulkFlag("whitelist"));
  $("btnMarkActive").addEventListener("click", () => applyBulkFlag("active"));
  $("btnExportCsv").addEventListener("click", exportCsv);

  $("btnClearStorage").addEventListener("click", async () => {
    await clearAllBrowserData();
    sessionStorage.removeItem(OAUTH_SESSION_KEY);
    sessionStorage.removeItem(OAUTH_META_KEY);
    localStorage.removeItem(WORKER_REQS_KEY);
    state.selectedUsers.clear();
    state.workerRequests = [];
    renderWorkerUi();
    await reloadFromDb();
    showToast("Tutti i dati salvati in questo browser sono stati eliminati.");
  });

  initWorkerConnect();
  reloadFromDb().catch((err) => showToast(err.message, true));
});

function getWorkerBaseUrl() {
  const raw = ($("workerUrlInput").value || localStorage.getItem(WORKER_URL_KEY) || LIVE_WORKER_URL).trim().replace(/\/+$/, "");
  if (!raw || !raw.startsWith("https://")) {
    throw new Error("Inserisci un URL HTTPS valido del tuo Cloudflare Worker.");
  }
  localStorage.setItem(WORKER_URL_KEY, raw);
  return raw;
}

function getOAuthSession() {
  return sessionStorage.getItem(OAUTH_SESSION_KEY) || "";
}

function getOAuthMeta() {
  try {
    return JSON.parse(sessionStorage.getItem(OAUTH_META_KEY) || "null");
  } catch {
    return null;
  }
}

function saveWorkerRequests() {
  localStorage.setItem(WORKER_REQS_KEY, JSON.stringify(state.workerRequests.slice(0, 20)));
}

function hasDataPortabilityScope(meta) {
  const scope = String(meta?.scope || "");
  return scope.split(/[ ,]+/).some((value) =>
    value.startsWith("portability.postsandprofile.") || value.startsWith("portability.all.")
  );
}

function renderWorkerUi() {
  const session = getOAuthSession();
  const meta = getOAuthMeta();
  const box = $("workerSessionBox");
  const hasSession = Boolean(session);
  const hasPortabilityScope = hasSession && hasDataPortabilityScope(meta);

  $("btnWorkerRefresh").disabled = !hasSession || !meta?.has_refresh_token;
  $("btnWorkerLogout").disabled = !hasSession;
  $("btnWorkerRequestData").disabled = !hasPortabilityScope;

  if (hasSession && meta) {
    box.innerHTML = `
      <strong>Connesso via Cloudflare Worker</strong><br>
      Open ID: <code>${escapeHtml(meta.open_id || "n/d")}</code><br>
      Scope: <code>${escapeHtml(meta.scope || "n/d")}</code><br>
      Scadenza: <code>${escapeHtml(meta.expires_at || "n/d")}</code><br>
      ${hasPortabilityScope
        ? "<span>Data Portability disponibile per questa sessione.</span>"
        : "<span>Sessione Sandbox/Login Kit: la Data Portability richiede App Review e uno scope <code>portability.*</code> approvato.</span>"}
    `;
  } else {
    box.textContent = 'Non connesso. Configura e verifica l\'URL del tuo Cloudflare Worker, poi premi "Connetti con TikTok".';
  }

  const tbody = $("workerRequestsTbody");
  if (!state.workerRequests.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="empty-cell">Nessuna richiesta avviata via Worker.</td></tr>`;
    return;
  }
  tbody.innerHTML = state.workerRequests
    .map(
      (r) => `
      <tr>
        <td><code>${escapeHtml(r.request_id)}</code></td>
        <td><span class="badge badge-queued">${escapeHtml(r.status || "pending")}</span></td>
        <td class="muted">${escapeHtml(r.updated_at || "")}</td>
        <td>
          <button class="btn btn-secondary btn-sm" data-w-check="${escapeHtml(r.request_id)}">Controlla</button>
          <button class="btn btn-primary btn-sm" data-w-download="${escapeHtml(r.request_id)}">Scarica &amp; Analizza</button>
        </td>
      </tr>
    `
    )
    .join("");
}

async function workerApiJson(path, bodyObj) {
  const base = getWorkerBaseUrl();
  const token = getOAuthSession();
  if (!token) throw new Error("Effettua prima il login TikTok.");
  const resp = await fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(bodyObj || {}),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `Errore Worker (${resp.status})`);
  return data;
}

function consumeOAuthFragment() {
  const hash = window.location.hash || "";
  if (!hash.includes("oauth_")) return;
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const err = params.get("oauth_error");
  const session = params.get("oauth_session");
  const metaRaw = params.get("oauth_meta");
  history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);

  if (err) {
    showToast(`OAuth TikTok: ${err}`, true);
    return;
  }
  if (session) {
    sessionStorage.setItem(OAUTH_SESSION_KEY, session);
    if (metaRaw) sessionStorage.setItem(OAUTH_META_KEY, metaRaw);
    document.querySelector('[data-tab="connect"]')?.click();
    showToast("Accesso TikTok completato in sicurezza!");
  }
}

function initWorkerConnect() {
  $("workerUrlInput").value = localStorage.getItem(WORKER_URL_KEY) || LIVE_WORKER_URL;
  const savedScope = localStorage.getItem(WORKER_SCOPE_KEY);
  if (savedScope) $("workerScopeSelect").value = savedScope;
  try {
    state.workerRequests = JSON.parse(localStorage.getItem(WORKER_REQS_KEY) || "[]");
  } catch {
    state.workerRequests = [];
  }

  consumeOAuthFragment();
  renderWorkerUi();

  $("btnCheckWorker").addEventListener("click", async () => {
    try {
      const base = getWorkerBaseUrl();
      const resp = await fetch(`${base}/health`);
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || "Worker non raggiungibile.");
      showToast(data.configured ? "Worker online e configurato!" : "Worker online, ma mancano i Secrets TikTok su Cloudflare.", !data.configured);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $("btnWorkerLogin").addEventListener("click", () => {
    try {
      const base = getWorkerBaseUrl();
      const scope = $("workerScopeSelect").value;
      localStorage.setItem(WORKER_SCOPE_KEY, scope);
      const redirectTo = `${window.location.origin}${window.location.pathname}`;
      window.location.href = `${base}/oauth/start?scope=${encodeURIComponent(scope)}&redirect_to=${encodeURIComponent(redirectTo)}`;
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $("btnWorkerRefresh").addEventListener("click", async () => {
    try {
      const res = await workerApiJson("/api/oauth/refresh", {});
      sessionStorage.setItem(OAUTH_SESSION_KEY, res.oauth_session);
      sessionStorage.setItem(OAUTH_META_KEY, JSON.stringify(res.meta));
      renderWorkerUi();
      showToast("Sessione TikTok rinnovata.");
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $("btnWorkerLogout").addEventListener("click", () => {
    sessionStorage.removeItem(OAUTH_SESSION_KEY);
    sessionStorage.removeItem(OAUTH_META_KEY);
    renderWorkerUi();
    showToast("Disconnesso da TikTok.");
  });

  $("btnWorkerRequestData").addEventListener("click", async () => {
    try {
      const res = await workerApiJson("/api/portability/add", {
        data_format: "json",
        category_selection_list: ["profile", "activity"],
      });
      const reqId = String(res.data?.request_id || "");
      if (!reqId) throw new Error("TikTok non ha restituito un request_id.");
      state.workerRequests.unshift({ request_id: reqId, status: "pending", updated_at: new Date().toISOString() });
      saveWorkerRequests();
      renderWorkerUi();
      showToast(`Richiesta creata: ${reqId}`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $("workerRequestsTbody").addEventListener("click", async (e) => {
    const checkBtn = e.target.closest("button[data-w-check]");
    if (checkBtn) {
      try {
        const reqId = checkBtn.dataset.wCheck;
        const res = await workerApiJson("/api/portability/check", { request_id: Number(reqId) || reqId });
        const item = state.workerRequests.find((r) => r.request_id === reqId);
        if (item) {
          item.status = res.data?.status || "unknown";
          item.updated_at = new Date().toISOString();
          saveWorkerRequests();
          renderWorkerUi();
        }
        showToast(`Stato ${reqId}: ${res.data?.status || "aggiornato"}`);
      } catch (err) {
        showToast(err.message, true);
      }
      return;
    }

    const dlBtn = e.target.closest("button[data-w-download]");
    if (dlBtn) {
      try {
        const reqId = dlBtn.dataset.wDownload;
        const base = getWorkerBaseUrl();
        const token = getOAuthSession();
        const resp = await fetch(`${base}/api/portability/download`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ request_id: Number(reqId) || reqId }),
        });
        if (!resp.ok) {
          const errData = await resp.json().catch(() => ({}));
          throw new Error(errData.error || `Download fallito (${resp.status})`);
        }
        const zipBuf = await resp.arrayBuffer();
        const parsed = await parseTikTokBrowserFile(`tiktok_portability_${reqId}.zip`, zipBuf);
        const saved = await saveSnapshot({ label: `Official Connect #${reqId}`, ...parsed });
        state.selectedSnapshotId = saved.id;
        state.offset = 0;
        const item = state.workerRequests.find((r) => r.request_id === reqId);
        if (item) {
          item.status = "downloaded";
          item.updated_at = new Date().toISOString();
          saveWorkerRequests();
        }
        renderWorkerUi();
        await reloadFromDb();
        document.querySelector('[data-tab="accounts"]')?.click();
        showToast(`Archivio scaricato e analizzato in locale: ${saved.non_followers_count} non ti seguono!`);
      } catch (err) {
        showToast(err.message, true);
      }
    }
  });
}
