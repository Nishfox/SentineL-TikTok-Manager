/**
 * Local-only browser storage (IndexedDB) & snapshot diff engine.
 * Zero data leaves the user's browser.
 */

const DB_NAME = "sentinel_tiktok_local_db";
const DB_VERSION = 1;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("snapshots")) {
        db.createObjectStore("snapshots", { keyPath: "id", autoIncrement: true });
      }
      if (!db.objectStoreNames.contains("flags")) {
        db.createObjectStore("flags", { keyPath: "username" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Impossibile aprire IndexedDB locale."));
  });
}

function txPromise(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveSnapshot(snapshotData) {
  const db = await openDb();
  const tx = db.transaction("snapshots", "readwrite");
  const store = tx.objectStore("snapshots");
  const record = {
    label: snapshotData.label,
    source: snapshotData.source || "tiktok_archive_browser",
    followers_count: snapshotData.followers_count,
    following_count: snapshotData.following_count,
    mutual_count: snapshotData.mutual_count,
    non_followers_count: snapshotData.non_followers_count,
    accounts: snapshotData.accounts,
    created_at: new Date().toISOString(),
  };
  const id = await reqPromise(store.add(record));
  await txPromise(tx);
  db.close();
  return { ...record, id };
}

export async function listSnapshots() {
  const db = await openDb();
  const tx = db.transaction("snapshots", "readonly");
  const all = await reqPromise(tx.objectStore("snapshots").getAll());
  db.close();
  return all.sort((a, b) => b.id - a.id);
}

export async function getAllFlagsMap() {
  const db = await openDb();
  const tx = db.transaction("flags", "readonly");
  const rows = await reqPromise(tx.objectStore("flags").getAll());
  db.close();
  const map = new Map();
  for (const r of rows) {
    map.set(r.username, r);
  }
  return map;
}

export async function setFlags(usernames, status) {
  const allowed = new Set(["active", "queued", "removed", "whitelist"]);
  if (!allowed.has(status)) {
    throw new Error(`Stato non valido: ${status}`);
  }
  const db = await openDb();
  const tx = db.transaction("flags", "readwrite");
  const store = tx.objectStore("flags");
  const now = new Date().toISOString();
  let updated = 0;
  for (const raw of usernames) {
    const uname = String(raw || "").trim().replace(/^@+/, "").toLowerCase();
    if (!uname) continue;
    store.put({ username: uname, status, updated_at: now });
    updated++;
  }
  await txPromise(tx);
  db.close();
  return updated;
}

export async function clearAllBrowserData() {
  const db = await openDb();
  const tx = db.transaction(["snapshots", "flags"], "readwrite");
  tx.objectStore("snapshots").clear();
  tx.objectStore("flags").clear();
  await txPromise(tx);
  db.close();
}

export function computeFlagCounts(snapshot, flagsMap) {
  const counts = { active: 0, queued: 0, removed: 0, whitelist: 0 };
  if (!snapshot) return counts;
  for (const acc of snapshot.accounts) {
    if (acc.is_following && !acc.is_follower) {
      const st = flagsMap.get(acc.username)?.status || "active";
      if (st in counts) counts[st]++;
    }
  }
  return counts;
}

export function filterSnapshotAccounts(snapshot, flagsMap, { category = "non_followers", flagFilter = "all", query = "" } = {}) {
  if (!snapshot) return [];
  const q = String(query || "").trim().replace(/^@+/, "").toLowerCase();

  return snapshot.accounts
    .filter((acc) => {
      if (category === "non_followers" && !(acc.is_following && !acc.is_follower)) return false;
      if (category === "mutual" && !(acc.is_following && acc.is_follower)) return false;
      if (category === "followers_only" && !(!acc.is_following && acc.is_follower)) return false;
      if (category === "all_following" && !acc.is_following) return false;
      if (category === "all_followers" && !acc.is_follower) return false;

      const flagStatus = flagsMap.get(acc.username)?.status || "active";
      if (flagFilter !== "all" && flagStatus !== flagFilter) return false;

      if (q && !acc.username.includes(q) && !acc.display_name.toLowerCase().includes(q)) return false;
      return true;
    })
    .map((acc) => ({
      ...acc,
      flag_status: flagsMap.get(acc.username)?.status || "active",
    }));
}

export function computeSnapshotDiff(currentSnapshot, previousSnapshot) {
  if (!currentSnapshot || !previousSnapshot) {
    return { has_previous: false, recent_unfollowers: [], new_followers: [] };
  }
  const currFollowers = new Map();
  for (const a of currentSnapshot.accounts) {
    if (a.is_follower) currFollowers.set(a.username, a);
  }
  const prevFollowers = new Map();
  for (const a of previousSnapshot.accounts) {
    if (a.is_follower) prevFollowers.set(a.username, a);
  }

  const recentUnfollowers = [];
  for (const [uname, a] of prevFollowers.entries()) {
    if (!currFollowers.has(uname)) recentUnfollowers.push(a);
  }
  const newFollowers = [];
  for (const [uname, a] of currFollowers.entries()) {
    if (!prevFollowers.has(uname)) newFollowers.push(a);
  }

  return {
    has_previous: true,
    previous_snapshot: { id: previousSnapshot.id, label: previousSnapshot.label, created_at: previousSnapshot.created_at },
    recent_unfollowers: recentUnfollowers.sort((a, b) => a.username.localeCompare(b.username)),
    new_followers: newFollowers.sort((a, b) => a.username.localeCompare(b.username)),
  };
}
