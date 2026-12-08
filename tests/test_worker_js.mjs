import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import worker from "../cloudflare-worker/worker.js";

const ENV = {
  TIKTOK_CLIENT_KEY: "aw_test_client_key",
  TIKTOK_CLIENT_SECRET: "test_client_secret_value_123456",
  SESSION_SIGNING_SECRET: "super_strong_random_signing_secret_32_bytes",
  ALLOWED_ORIGIN: "https://nishfox.github.io",
};

const WORKER_BASE = "https://sentinel-tiktok-oauth-worker.example.workers.dev";
const FRONTEND_URL = "https://nishfox.github.io/SentineL-TikTok-Manager/app.html";

// 1. Health endpoint
{
  const req = new Request(`${WORKER_BASE}/health`, {
    headers: { Origin: "https://nishfox.github.io" },
  });
  const resp = await worker.fetch(req, ENV);
  assert.equal(resp.status, 200);
  assert.equal(resp.headers.get("Access-Control-Allow-Origin"), "https://nishfox.github.io");
  const data = await resp.json();
  assert.equal(data.ok, true);
  assert.equal(data.stateless, true);
  assert.equal(data.configured, true);
}

// 2. Reject untrusted origin on /api/*
{
  const req = new Request(`${WORKER_BASE}/api/portability/add`, {
    method: "POST",
    headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
    body: "{}",
  });
  const resp = await worker.fetch(req, ENV);
  assert.equal(resp.status, 403);
}

// 3. Reject open-redirect on /oauth/start
{
  const req = new Request(
    `${WORKER_BASE}/oauth/start?scope=user.info.basic&redirect_to=${encodeURIComponent("https://evil.example/steal")}`
  );
  const resp = await worker.fetch(req, ENV);
  assert.equal(resp.status, 400);
}

// 4. Full OAuth Start -> Callback -> Portability Add/Check/Download with mocked TikTok fetch
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel_worker_test_"));
const origFetch = globalThis.fetch;

try {
  const zipPath = path.join(tmpDir, "mock.zip");
  const jsonPath = path.join(tmpDir, "mock.json");
  fs.writeFileSync(
    jsonPath,
    JSON.stringify({
      Activity: {
        "Follower List": { FansList: [{ UserName: "@user_a" }] },
        "Following List": { Following: [{ UserName: "@user_a" }, { UserName: "@user_b" }] },
      },
    })
  );
  execFileSync("python", [
    "-c",
    "import zipfile, sys; z=zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED); z.write(sys.argv[2], arcname='user_data_tiktok.json'); z.close()",
    zipPath,
    jsonPath,
  ]);
  const mockZipBytes = fs.readFileSync(zipPath);

  globalThis.fetch = async (targetUrl, init) => {
    const u = String(targetUrl);
    if (u.startsWith("https://open.tiktokapis.com/v2/oauth/token/")) {
      assert.equal(init.method, "POST");
      assert.ok(String(init.body).includes("client_secret=test_client_secret_value_123456"));
      return new Response(
        JSON.stringify({
          open_id: "open_123",
          access_token: "tik_access_secret_xyz",
          refresh_token: "tik_refresh_secret_abc",
          expires_in: 86400,
          scope: "portability.postsandprofile.ongoing",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (u.startsWith("https://open.tiktokapis.com/v2/user/data/add/")) {
      assert.equal(init.headers.Authorization, "Bearer tik_access_secret_xyz");
      return new Response(JSON.stringify({ data: { request_id: "99887766" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (u.startsWith("https://open.tiktokapis.com/v2/user/data/check/")) {
      return new Response(JSON.stringify({ data: { request_id: "99887766", status: "ready" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (u.startsWith("https://open.tiktokapis.com/v2/user/data/download/")) {
      return new Response(mockZipBytes, {
        status: 200,
        headers: { "Content-Type": "application/zip" },
      });
    }
    throw new Error(`Unexpected fetch URL: ${u}`);
  };

  // Step A: /oauth/start
  const startResp = await worker.fetch(
    new Request(
      `${WORKER_BASE}/oauth/start?scope=portability.postsandprofile.ongoing&redirect_to=${encodeURIComponent(FRONTEND_URL)}`
    ),
    ENV
  );
  assert.equal(startResp.status, 302);
  const authLocation = new URL(startResp.headers.get("Location"));
  assert.equal(authLocation.origin, "https://www.tiktok.com");
  assert.equal(authLocation.searchParams.get("client_key"), "aw_test_client_key");
  assert.equal(authLocation.searchParams.get("code_challenge_method"), "S256");
  const state = authLocation.searchParams.get("state");
  const setCookie = startResp.headers.get("Set-Cookie");
  assert.ok(setCookie && setCookie.includes("sentinel_oauth_ctx="));
  const cookiePair = setCookie.split(";")[0];

  // Step B: /oauth/callback
  const cbResp = await worker.fetch(
    new Request(`${WORKER_BASE}/oauth/callback?code=auth_code_999&state=${encodeURIComponent(state)}`, {
      headers: { Cookie: cookiePair },
    }),
    ENV
  );
  assert.equal(cbResp.status, 302);
  const redirectBack = new URL(cbResp.headers.get("Location"));
  assert.equal(`${redirectBack.origin}${redirectBack.pathname}`, FRONTEND_URL);
  const fragParams = new URLSearchParams(redirectBack.hash.replace(/^#/, ""));
  const sealedSession = fragParams.get("oauth_session");
  assert.ok(sealedSession && !sealedSession.includes("tik_access_secret_xyz"));

  // Step C: /api/portability/add
  const addResp = await worker.fetch(
    new Request(`${WORKER_BASE}/api/portability/add`, {
      method: "POST",
      headers: {
        Origin: "https://nishfox.github.io",
        Authorization: `Bearer ${sealedSession}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ data_format: "json", category_selection_list: ["profile", "activity"] }),
    }),
    ENV
  );
  assert.equal(addResp.status, 200);
  const addData = await addResp.json();
  assert.equal(addData.data.request_id, "99887766");

  // Step D: /api/portability/check
  const checkResp = await worker.fetch(
    new Request(`${WORKER_BASE}/api/portability/check`, {
      method: "POST",
      headers: {
        Origin: "https://nishfox.github.io",
        Authorization: `Bearer ${sealedSession}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ request_id: "99887766" }),
    }),
    ENV
  );
  assert.equal(checkResp.status, 200);
  const checkData = await checkResp.json();
  assert.equal(checkData.data.status, "ready");

  // Step E: /api/portability/download
  const dlResp = await worker.fetch(
    new Request(`${WORKER_BASE}/api/portability/download`, {
      method: "POST",
      headers: {
        Origin: "https://nishfox.github.io",
        Authorization: `Bearer ${sealedSession}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ request_id: "99887766" }),
    }),
    ENV
  );
  assert.equal(dlResp.status, 200);
  assert.equal(dlResp.headers.get("Content-Type"), "application/zip");
  const dlBytes = new Uint8Array(await dlResp.arrayBuffer());
  assert.equal(dlBytes.length, mockZipBytes.length);

  console.log("Cloudflare Worker tests OK (CORS, PKCE, AES-GCM seal/unseal, Portability add/check/download)");
} finally {
  globalThis.fetch = origFetch;
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
