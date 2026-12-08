const state = {
  bootstrap: null,
  selectedSnapshotId: null,
  selectedUsers: new Set(),
  pageItems: [],
  offset: 0,
  limit: 50,
  total: 0,
};

const $ = (id) => document.getElementById(id);

function showToast(message, isError = false) {
  const box = $("toastBox");
  box.textContent = message;
  box.classList.remove("hidden", "error");
  if (isError) box.classList.add("error");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => box.classList.add("hidden"), 4500);
}

async function apiFetch(url, options = {}) {
  const resp = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `Errore HTTP ${resp.status}`);
  }
  return data;
}

function escapeHtml(text) {
  return String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function applyBootstrap(data) {
  state.bootstrap = data;
  const s = data.settings || {};
  $("cfgClientKey").value = s.client_key || "";
  $("cfgRedirectUri").value = s.redirect_uri || "";
  $("cfgScope").value = s.scope || "portability.postsandprofile.ongoing";
  $("cfgCategories").value = s.categories || "profile,activity";
  $("secretHint").textContent = s.has_client_secret ? `(salvato: ${s.client_secret_masked})` : "(non impostato)";

  const oauth = data.oauth || {};
  const badge = $("oauthBadge");
  const details = $("oauthDetailsBox");
  if (oauth.connected) {
    badge.textContent = "OAuth Connesso";
    badge.className = "status-pill ok";
    details.innerHTML = `
      <strong>Connesso a TikTok</strong><br>
      Open ID: <code>${escapeHtml(oauth.open_id || "n/d")}</code><br>
      Scope: <code>${escapeHtml(oauth.scope || s.scope)}</code><br>
      Scadenza token: <code>${escapeHtml(oauth.expires_at || "n/d")}</code>
    `;
  } else {
    badge.textContent = "OAuth non connesso";
    badge.className = "status-pill warn";
    details.textContent = "Non connesso. Configura Client Key, Client Secret e Redirect URI HTTPS approvati su TikTok for Developers.";
  }

  const snapSelect = $("snapshotSelect");
  const snaps = data.snapshots || [];
  snapSelect.innerHTML = snaps.length
    ? snaps.map((sn) => `<option value="${sn.id}">#${sn.id} — ${escapeHtml(sn.label)}</option>`).join("")
    : `<option value="">Nessuno snapshot</option>`;

  if (!state.selectedSnapshotId && data.latest_snapshot) {
    state.selectedSnapshotId = data.latest_snapshot.id;
  }
  if (state.selectedSnapshotId && snaps.some((sn) => sn.id === Number(state.selectedSnapshotId))) {
    snapSelect.value = String(state.selectedSnapshotId);
  } else if (data.latest_snapshot) {
    state.selectedSnapshotId = data.latest_snapshot.id;
    snapSelect.value = String(state.selectedSnapshotId);
  }

  const activeSnap = snaps.find((sn) => sn.id === Number(state.selectedSnapshotId)) || data.latest_snapshot;
  $("kpiFollowing").textContent = activeSnap ? activeSnap.following_count : "0";
  $("kpiFollowers").textContent = activeSnap ? activeSnap.followers_count : "0";
  $("kpiNonFollowers").textContent = activeSnap ? activeSnap.non_followers_count : "0";
  $("kpiMutual").textContent = activeSnap ? activeSnap.mutual_count : "0";
  const fc = data.flag_counts || {};
  $("kpiWhitelist").textContent = fc.whitelist ?? 0;
  $("kpiRemoved").textContent = fc.removed ?? 0;

  renderRequests(data.data_requests || []);
  renderHistory(data);
}

function renderRequests(requests) {
  const tbody = $("requestsTbody");
  if (!requests.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">Nessuna richiesta Data Portability inviata.</td></tr>`;
    return;
  }
  tbody.innerHTML = requests
    .map(
      (r) => `
      <tr>
        <td><code>${escapeHtml(r.request_id)}</code></td>
        <td><span class="badge badge-queued">${escapeHtml(r.status)}</span></td>
        <td>${escapeHtml(r.data_format)}</td>
        <td>${escapeHtml((r.categories || []).join(", "))}</td>
        <td>${escapeHtml(r.updated_at)}</td>
        <td>
          <button class="btn btn-secondary btn-sm" onclick="checkRequest('${escapeHtml(r.request_id)}')">Controlla</button>
          <button class="btn btn-primary btn-sm" onclick="downloadRequest('${escapeHtml(r.request_id)}')">Scarica &amp; Importa</button>
        </td>
      </tr>
    `
    )
    .join("");
}

function renderHistory(data) {
  const diff = data.diff || {};
  const unfollowers = diff.recent_unfollowers || [];
  const newFollowers = diff.new_followers || [];

  $("diffSummary").textContent = diff.has_previous
    ? `Confronto rispetto allo snapshot precedente (#${diff.previous_snapshot.id} - ${diff.previous_snapshot.label}): ${unfollowers.length} unfollower, ${newFollowers.length} nuovi follower.`
    : "Servono almeno 2 snapshot per calcolare chi ha smesso di seguirti.";

  $("unfollowersTbody").innerHTML = unfollowers.length
    ? unfollowers
        .map(
          (u) => `<tr><td>@${escapeHtml(u.username)}</td><td><a class="link-user" href="${escapeHtml(u.profile_url)}" target="_blank" rel="noopener">Apri</a></td></tr>`
        )
        .join("")
    : `<tr><td colspan="2" class="empty-cell">Nessun unfollower rilevato.</td></tr>`;

  $("newFollowersTbody").innerHTML = newFollowers.length
    ? newFollowers
        .map(
          (u) => `<tr><td>@${escapeHtml(u.username)}</td><td><a class="link-user" href="${escapeHtml(u.profile_url)}" target="_blank" rel="noopener">Apri</a></td></tr>`
        )
        .join("")
    : `<tr><td colspan="2" class="empty-cell">Nessun nuovo follower rilevato.</td></tr>`;

  $("snapshotsTbody").innerHTML = (data.snapshots || []).length
    ? data.snapshots
        .map(
          (sn) => `<tr><td>#${sn.id}</td><td>${escapeHtml(sn.source)}</td><td>${sn.following_count}</td><td>${sn.followers_count}</td><td>${sn.non_followers_count}</td><td>${escapeHtml(sn.created_at)}</td></tr>`
        )
        .join("")
    : `<tr><td colspan="6" class="empty-cell">Nessuno snapshot.</td></tr>`;

  $("logsTbody").innerHTML = (data.logs || []).length
    ? data.logs
        .map(
          (l) => `<tr><td><code>${escapeHtml(l.event_type)}</code></td><td>${escapeHtml(l.message)}</td><td>${escapeHtml(l.created_at)}</td></tr>`
        )
        .join("")
    : `<tr><td colspan="3" class="empty-cell">Nessun evento registrato.</td></tr>`;
}

function updateSelectionUi() {
  const count = state.selectedUsers.size;
  $("selectedCount").textContent = String(count);
  const disabled = count === 0;
  $("btnOpenBatch").disabled = disabled;
  $("btnMarkRemoved").disabled = disabled;
  $("btnMarkWhitelist").disabled = disabled;
  $("btnMarkActive").disabled = disabled;

  const allChecked = state.pageItems.length > 0 && state.pageItems.every((i) => state.selectedUsers.has(i.username));
  $("selectAllPage").checked = allChecked;
}

async function loadAccounts() {
  if (!state.selectedSnapshotId) {
    $("accountsTbody").innerHTML = `<tr><td colspan="6" class="empty-cell">Nessuno snapshot caricato. Collega TikTok Official Connect oppure importa il tuo archivio (.zip / .json) nella scheda 2.</td></tr>`;
    $("paginationInfo").textContent = "0 risultati";
    return;
  }

  const params = new URLSearchParams({
    snapshot_id: String(state.selectedSnapshotId),
    category: $("categoryFilter").value,
    flag_filter: $("flagFilter").value,
    q: $("searchInput").value.trim(),
    limit: String(state.limit),
    offset: String(state.offset),
  });

  const res = await apiFetch(`/api/accounts?${params.toString()}`);
  state.pageItems = res.items || [];
  state.total = res.total || 0;

  if (res.flag_counts) {
    $("kpiWhitelist").textContent = res.flag_counts.whitelist ?? 0;
    $("kpiRemoved").textContent = res.flag_counts.removed ?? 0;
  }

  const tbody = $("accountsTbody");
  if (!state.pageItems.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">Nessun account trovato con questi filtri.</td></tr>`;
  } else {
    tbody.innerHTML = state.pageItems
      .map((item) => {
        const checked = state.selectedUsers.has(item.username) ? "checked" : "";
        let relBadge = `<span class="badge badge-nf">Non ti segue</span>`;
        if (item.is_following && item.is_follower) relBadge = `<span class="badge badge-mutual">Reciproco</span>`;
        else if (!item.is_following && item.is_follower) relBadge = `<span class="badge badge-fan">Solo Follower</span>`;

        const flagLabelMap = {
          active: "Da gestire",
          queued: "Aperto / In coda",
          removed: "Rimosso",
          whitelist: "Whitelist",
        };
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
              <button class="btn btn-danger btn-sm" onclick="updateSingleFlag('${escapeHtml(item.username)}', 'removed')">Rimosso</button>
              <button class="btn btn-ghost btn-sm" onclick="updateSingleFlag('${escapeHtml(item.username)}', 'whitelist')">Whitelist</button>
            </td>
          </tr>
        `;
      })
      .join("");
  }

  const start = state.total === 0 ? 0 : state.offset + 1;
  const end = Math.min(state.total, state.offset + state.pageItems.length);
  $("paginationInfo").textContent = `${start}-${end} di ${state.total} risultati`;
  $("btnPrevPage").disabled = state.offset <= 0;
  $("btnNextPage").disabled = state.offset + state.limit >= state.total;
  updateSelectionUi();
}

async function refreshAll() {
  const data = await apiFetch("/api/bootstrap");
  applyBootstrap(data);
  await loadAccounts();
}

window.updateSingleFlag = async (username, status) => {
  try {
    const res = await apiFetch("/api/accounts/flags", {
      method: "POST",
      body: JSON.stringify({ usernames: [username], status }),
    });
    applyBootstrap(res.bootstrap);
    await loadAccounts();
    showToast(`@${username} aggiornato a "${status}".`);
  } catch (err) {
    showToast(err.message, true);
  }
};

window.checkRequest = async (requestId) => {
  try {
    const res = await apiFetch("/api/portability/check", {
      method: "POST",
      body: JSON.stringify({ request_id: requestId }),
    });
    applyBootstrap(res.bootstrap);
    showToast(`Stato richiesta ${requestId}: ${res.data?.status || "aggiornato"}`);
  } catch (err) {
    showToast(err.message, true);
  }
};

window.downloadRequest = async (requestId) => {
  try {
    const res = await apiFetch("/api/portability/download", {
      method: "POST",
      body: JSON.stringify({ request_id: requestId }),
    });
    state.selectedSnapshotId = res.snapshot.id;
    applyBootstrap(res.bootstrap);
    await loadAccounts();
    showToast(`Archivio scaricato e analizzato! Snapshot #${res.snapshot.id} creato.`);
  } catch (err) {
    showToast(err.message, true);
  }
};

async function runBulkFlag(status) {
  const usernames = Array.from(state.selectedUsers);
  if (!usernames.length) return;
  try {
    const res = await apiFetch("/api/accounts/flags", {
      method: "POST",
      body: JSON.stringify({ usernames, status }),
    });
    state.selectedUsers.clear();
    applyBootstrap(res.bootstrap);
    await loadAccounts();
    showToast(`Aggiornati ${res.updated} account a "${status}".`);
  } catch (err) {
    showToast(err.message, true);
  }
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

  $("snapshotSelect").addEventListener("change", async (e) => {
    state.selectedSnapshotId = e.target.value ? Number(e.target.value) : null;
    state.offset = 0;
    state.selectedUsers.clear();
    applyBootstrap(state.bootstrap);
    await loadAccounts();
  });

  ["categoryFilter", "flagFilter"].forEach((id) => {
    $(id).addEventListener("change", () => {
      state.offset = 0;
      loadAccounts().catch((err) => showToast(err.message, true));
    });
  });

  let searchTimer = null;
  $("searchInput").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.offset = 0;
      loadAccounts().catch((err) => showToast(err.message, true));
    }, 220);
  });

  $("accountsTbody").addEventListener("change", (e) => {
    if (!e.target.classList.contains("row-check")) return;
    const uname = e.target.dataset.username;
    if (e.target.checked) state.selectedUsers.add(uname);
    else state.selectedUsers.delete(uname);
    updateSelectionUi();
  });

  $("selectAllPage").addEventListener("change", (e) => {
    for (const item of state.pageItems) {
      if (e.target.checked) state.selectedUsers.add(item.username);
      else state.selectedUsers.delete(item.username);
    }
    loadAccounts().catch((err) => showToast(err.message, true));
  });

  $("btnPrevPage").addEventListener("click", () => {
    state.offset = Math.max(0, state.offset - state.limit);
    loadAccounts().catch((err) => showToast(err.message, true));
  });

  $("btnNextPage").addEventListener("click", () => {
    state.offset += state.limit;
    loadAccounts().catch((err) => showToast(err.message, true));
  });

  $("btnOpenBatch").addEventListener("click", async () => {
    const usernames = Array.from(state.selectedUsers);
    try {
      const res = await apiFetch("/api/accounts/open-batch", {
        method: "POST",
        body: JSON.stringify({ usernames, mark_queued: true }),
      });
      applyBootstrap(res.bootstrap);
      await loadAccounts();
      const extra = res.truncated ? " (limitato ai primi 5 per sicurezza)" : "";
      showToast(`Aperti ${res.opened_urls.length} profili nel browser${extra}.`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $("btnMarkRemoved").addEventListener("click", () => runBulkFlag("removed"));
  $("btnMarkWhitelist").addEventListener("click", () => runBulkFlag("whitelist"));
  $("btnMarkActive").addEventListener("click", () => runBulkFlag("active"));

  $("btnExportCsv").addEventListener("click", () => {
    if (!state.selectedSnapshotId) return showToast("Nessuno snapshot selezionato.", true);
    const params = new URLSearchParams({
      snapshot_id: String(state.selectedSnapshotId),
      category: $("categoryFilter").value,
      flag_filter: $("flagFilter").value,
      q: $("searchInput").value.trim(),
    });
    window.location.href = `/api/export.csv?${params.toString()}`;
  });

  $("settingsForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await apiFetch("/api/settings", {
        method: "POST",
        body: JSON.stringify({
          client_key: $("cfgClientKey").value,
          client_secret: $("cfgClientSecret").value,
          redirect_uri: $("cfgRedirectUri").value,
          scope: $("cfgScope").value,
          categories: $("cfgCategories").value,
        }),
      });
      $("cfgClientSecret").value = "";
      applyBootstrap(res.bootstrap);
      showToast("Configurazione salvata localmente.");
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $("btnStartOAuth").addEventListener("click", async () => {
    try {
      const res = await apiFetch("/api/oauth/start", {
        method: "POST",
        body: JSON.stringify({ open_browser: true, use_pkce: true }),
      });
      showToast("Browser aperto per autorizzazione TikTok Login Kit.");
      console.log("Authorize URL:", res.authorize_url);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $("btnExchangeCode").addEventListener("click", async () => {
    try {
      const res = await apiFetch("/api/oauth/exchange", {
        method: "POST",
        body: JSON.stringify({ callback_url_or_code: $("manualCallbackInput").value }),
      });
      $("manualCallbackInput").value = "";
      applyBootstrap(res.bootstrap);
      showToast("Token TikTok scambiato e salvato!");
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $("btnRefreshToken").addEventListener("click", async () => {
    try {
      const res = await apiFetch("/api/oauth/refresh", { method: "POST", body: "{}" });
      applyBootstrap(res.bootstrap);
      showToast("Access token rinnovato.");
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $("btnLogoutOAuth").addEventListener("click", async () => {
    try {
      const res = await apiFetch("/api/oauth/logout", { method: "POST", body: "{}" });
      applyBootstrap(res.bootstrap);
      showToast("Sessione OAuth disconnessa.");
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $("btnRequestData").addEventListener("click", async () => {
    try {
      const res = await apiFetch("/api/portability/request", { method: "POST", body: "{}" });
      applyBootstrap(res.bootstrap);
      showToast(`Richiesta Data Portability creata: ${res.request_id}`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $("btnUploadArchive").addEventListener("click", async () => {
    const file = $("archiveFileInput").files?.[0];
    if (!file) return showToast("Seleziona un file .zip o .json.", true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const res = await apiFetch("/api/archive/import-upload", {
        method: "POST",
        body: JSON.stringify({ filename: file.name, content_base64: btoa(bin) }),
      });
      state.selectedSnapshotId = res.snapshot.id;
      state.offset = 0;
      applyBootstrap(res.bootstrap);
      await loadAccounts();
      showToast(`Archivio importato: ${res.snapshot.non_followers_count} non ti seguono.`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  refreshAll().catch((err) => showToast(err.message, true));
});
