import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { parseTikTokBrowserFile } from "../docs/tiktok_parser.js";
import { computeFlagCounts, computeSnapshotDiff, filterSnapshotAccounts } from "../docs/storage.js";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel_js_test_"));

try {
  const zipPath = path.join(tmpDir, "tiktok_export.zip");
  const jsonPath = path.join(tmpDir, "tiktok_export.json");

  const payload = {
    Activity: {
      "Follower List": {
        FansList: [
          { Date: "2026-01-10 10:00:00", UserName: "@AlphaUser" },
          { Date: "2026-01-11 12:00:00", UserName: "FanOnly" },
        ],
      },
      "Following List": {
        Following: [
          { Date: "2026-01-01 09:00:00", UserName: "alphauser" },
          { Date: "2026-01-02 09:00:00", UserName: "NotFollowingBack" },
        ],
      },
    },
  };

  fs.writeFileSync(jsonPath, JSON.stringify(payload), "utf-8");
  execFileSync("python", [
    "-c",
    `import zipfile, sys; z = zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED); z.write(sys.argv[2], arcname='user_data_tiktok.json'); z.close()`,
    zipPath,
    jsonPath,
  ]);

  const zipBuf = fs.readFileSync(zipPath);
  const zipRes = await parseTikTokBrowserFile("tiktok_export.zip", zipBuf.buffer.slice(zipBuf.byteOffset, zipBuf.byteOffset + zipBuf.byteLength));
  assert.equal(zipRes.followers_count, 2);
  assert.equal(zipRes.following_count, 2);
  assert.equal(zipRes.mutual_count, 1);
  assert.equal(zipRes.non_followers_count, 1);

  const jsonBuf = fs.readFileSync(jsonPath);
  const jsonRes = await parseTikTokBrowserFile("tiktok_export.json", jsonBuf.buffer.slice(jsonBuf.byteOffset, jsonBuf.byteOffset + jsonBuf.byteLength));
  assert.equal(jsonRes.non_followers_count, 1);

  const flags = new Map([["notfollowingback", { username: "notfollowingback", status: "whitelist" }]]);
  const counts = computeFlagCounts(zipRes, flags);
  assert.equal(counts.whitelist, 1);

  const filtered = filterSnapshotAccounts(zipRes, flags, { category: "non_followers", flagFilter: "whitelist" });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].username, "notfollowingback");

  const prevSnap = {
    id: 1,
    label: "Prev",
    created_at: "2026-01-01T00:00:00Z",
    accounts: [
      ...zipRes.accounts,
      { username: "lostfollower", display_name: "lostfollower", profile_url: "https://www.tiktok.com/@lostfollower", is_follower: true, is_following: true },
    ],
  };
  const diff = computeSnapshotDiff({ ...zipRes, id: 2 }, prevSnap);
  assert.equal(diff.has_previous, true);
  assert.equal(diff.recent_unfollowers.length, 1);
  assert.equal(diff.recent_unfollowers[0].username, "lostfollower");

  console.log("JS web app tests OK (ZIP deflate + JSON parser + diff + filters)");
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
