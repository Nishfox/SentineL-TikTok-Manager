/**
 * Client-side TikTok JSON/ZIP archive parser for SentineL Web App.
 */

import { extractJsonFilesFromZip } from "./zip_reader.js";

const USERNAME_KEYS = ["UserName", "username", "user_name", "unique_id", "handle", "Handle", "name"];
const DISPLAY_KEYS = ["DisplayName", "display_name", "nickname", "NickName"];
const DATE_KEYS = ["Date", "date", "Timestamp", "timestamp", "created_at"];
const URL_KEYS = ["Link", "link", "profile_url", "url"];

const FOLLOWER_HINTS = ["follower", "followers", "fanslist", "fans_list", "follower_list"];
const FOLLOWING_HINTS = ["following", "following_list", "followinglist"];

export function normalizeUsername(raw) {
  let text = String(raw || "").trim();
  if (!text) return "";
  const m = text.match(/tiktok\.com\/@([A-Za-z0-9._]+)/);
  if (m) text = m[1];
  text = text.replace(/^@+/, "").trim().toLowerCase();
  if (!/^[a-z0-9._]{1,64}$/.test(text)) return "";
  return text;
}

function extractEntry(item) {
  if (typeof item === "string") {
    const uname = normalizeUsername(item);
    if (!uname) return null;
    return [uname, { display_name: uname, date: "", profile_url: `https://www.tiktok.com/@${uname}` }];
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return null;
  }

  let rawUser = "";
  for (const key of USERNAME_KEYS) {
    if (item[key]) {
      rawUser = String(item[key]);
      break;
    }
  }

  let rawUrl = "";
  for (const key of URL_KEYS) {
    if (item[key]) {
      rawUrl = String(item[key]);
      break;
    }
  }

  const uname = normalizeUsername(rawUser) || normalizeUsername(rawUrl);
  if (!uname) return null;

  let displayName = "";
  for (const key of DISPLAY_KEYS) {
    if (item[key]) {
      displayName = String(item[key]).trim();
      break;
    }
  }

  let dateVal = "";
  for (const key of DATE_KEYS) {
    if (item[key]) {
      dateVal = String(item[key]).trim();
      break;
    }
  }

  const profileUrl = rawUrl.startsWith("http") ? rawUrl : `https://www.tiktok.com/@${uname}`;
  return [
    uname,
    {
      display_name: displayName || uname,
      date: dateVal,
      profile_url: profileUrl,
    },
  ];
}

function classifyPath(pathParts) {
  const joined = pathParts.map((p) => p.toLowerCase().replace(/\s+/g, "_")).join("/");
  if (FOLLOWING_HINTS.some((hint) => joined.includes(hint))) return "following";
  if (FOLLOWER_HINTS.some((hint) => joined.includes(hint))) return "followers";
  return null;
}

function walkJson(node, pathParts, followers, following) {
  if (Array.isArray(node)) {
    const bucket = classifyPath(pathParts);
    if (!bucket) return;
    const target = bucket === "followers" ? followers : following;
    for (const item of node) {
      const parsed = extractEntry(item);
      if (!parsed) continue;
      const [uname, info] = parsed;
      if (!target.has(uname) || (info.date && !target.get(uname).date)) {
        target.set(uname, info);
      }
    }
    return;
  }

  if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      walkJson(value, [...pathParts, String(key)], followers, following);
    }
  }
}

export function buildSnapshotRecords(followersMap, followingMap) {
  const allUsernames = new Set([...followersMap.keys(), ...followingMap.keys()]);
  const accounts = [];
  let mutualCount = 0;
  let nonFollowersCount = 0;

  for (const uname of [...allUsernames].sort()) {
    const f = followersMap.get(uname);
    const g = followingMap.get(uname);
    const isFollower = Boolean(f);
    const isFollowing = Boolean(g);
    if (isFollower && isFollowing) mutualCount++;
    if (isFollowing && !isFollower) nonFollowersCount++;

    accounts.push({
      username: uname,
      display_name: (g && g.display_name) || (f && f.display_name) || uname,
      profile_url: (g && g.profile_url) || (f && f.profile_url) || `https://www.tiktok.com/@${uname}`,
      is_follower: isFollower,
      is_following: isFollowing,
      follower_at: (f && f.date) || "",
      following_at: (g && g.date) || "",
    });
  }

  return {
    followers_count: followersMap.size,
    following_count: followingMap.size,
    mutual_count: mutualCount,
    non_followers_count: nonFollowersCount,
    accounts,
  };
}

export async function parseTikTokBrowserFile(fileName, arrayBuffer) {
  const followers = new Map();
  const following = new Map();
  const parsedFiles = [];
  const lower = fileName.toLowerCase();

  if (lower.endsWith(".json")) {
    const text = new TextDecoder("utf-8").decode(arrayBuffer);
    const data = JSON.parse(text);
    const stem = fileName.replace(/\.json$/i, "");
    walkJson(data, [stem], followers, following);
    parsedFiles.push(fileName);
  } else if (lower.endsWith(".zip")) {
    const entries = await extractJsonFilesFromZip(arrayBuffer);
    for (const entry of entries) {
      try {
        const data = JSON.parse(entry.text);
        const parts = entry.name.replace(/\.json$/i, "").split("/").filter(Boolean);
        walkJson(data, parts, followers, following);
        parsedFiles.push(entry.name);
      } catch {
        // Ignore malformed non-data JSON entries
      }
    }
  } else {
    throw new Error("Formato non supportato: carica un file .zip o .json scaricato da TikTok.");
  }

  if (!parsedFiles.length) {
    throw new Error("Nessun file JSON trovato nell'archivio.");
  }
  if (!followers.size && !following.size) {
    throw new Error("Archivio letto, ma non contiene elenchi Follower o Following riconoscibili.");
  }

  return {
    ...buildSnapshotRecords(followers, following),
    parsed_files: parsedFiles,
  };
}
