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
};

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
    state.selectedUsers.clear();
    await reloadFromDb();
    showToast("Tutti i dati salvati in questo browser sono stati eliminati.");
  });

  reloadFromDb().catch((err) => showToast(err.message, true));
});
