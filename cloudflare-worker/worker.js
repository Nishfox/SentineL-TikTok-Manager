/**
 * SentineL TikTok Manager — Stateless Cloudflare Worker (OAuth 2.0 + Data Portability Bridge)
 *
 * Zero database, zero persistent user storage.
 * Keeps TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET strictly in Cloudflare Secrets.
 * User OAuth tokens are sealed with AES-256-GCM and stored only in the user's browser sessionStorage.
 */

const TIKTOK_AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/";
const TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
const TIKTOK_DATA_ADD_URL = "https://open.tiktokapis.com/v2/user/data/add/?fields=request_id";
const TIKTOK_DATA_CHECK_URL =
  "https://open.tiktokapis.com/v2/user/data/check/" +
  "?fields=request_id,status,apply_time,collect_time,data_format,category_selection_list";
const TIKTOK_DATA_DOWNLOAD_URL = "https://open.tiktokapis.com/v2/user/data/download/";

const ALLOWED_SCOPES = new Set([
  "user.info.basic",
  "portability.postsandprofile.ongoing",
  "portability.postsandprofile.single",
  "portability.all.ongoing",
  "portability.all.single",
  "portability.activity.ongoing",
  "portability.activity.single",
]);

const DEFAULT_ALLOWED_ORIGIN = "https://nishfox.github.io";
const OAUTH_COOKIE_NAME = "sentinel_oauth_ctx";

function getAllowedOrigins(env) {
  const raw = (env.ALLOWED_ORIGIN || DEFAULT_ALLOWED_ORIGIN).split(",");
  return raw.map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
}

function resolveCorsOrigin(request, env) {
  const origin = (request.headers.get("Origin") || "").trim().replace(/\/+$/, "");
  const allowed = getAllowedOrigins(env);
  if (origin && allowed.includes(origin)) {
    return origin;
  }
  return allowed[0] || DEFAULT_ALLOWED_ORIGIN;
}

function isOriginAllowed(request, env) {
  const origin = (request.headers.get("Origin") || "").trim().replace(/\/+$/, "");
  if (!origin) return true;
  return getAllowedOrigins(env).includes(origin);
}

function corsHeaders(request, env) {
  return {
    "Access-Control-Allow-Origin": resolveCorsOrigin(request, env),
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function jsonResponse(request, env, status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(request, env),
      ...extraHeaders,
    },
  });
}

function base64UrlEncode(bytes) {
  let bin = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) {
    bin += String.fromCharCode(arr[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function randomBase64Url(byteLength = 32) {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return base64UrlEncode(buf);
}

async function sha256Base64Url(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return base64UrlEncode(new Uint8Array(digest));
}

async function deriveAesKey(env) {
  const master = env.SESSION_SIGNING_SECRET || env.TIKTOK_CLIENT_SECRET;
  if (!master) {
    throw new Error("Worker non configurato: imposta TIKTOK_CLIENT_SECRET o SESSION_SIGNING_SECRET.");
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`sentinel-v2:${master}`));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function sealJson(payloadObj, env) {
  const key = await deriveAesKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(payloadObj));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain);
  const combined = new Uint8Array(iv.length + cipher.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(cipher), iv.length);
  return base64UrlEncode(combined);
}

async function unsealJson(tokenStr, env) {
  const raw = base64UrlDecode(tokenStr);
  if (raw.length < 13) {
    throw new Error("Session token non valido.");
  }
  const iv = raw.subarray(0, 12);
  const cipher = raw.subarray(12);
  const key = await deriveAesKey(env);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, cipher);
  return JSON.parse(new TextDecoder().decode(plain));
}

function parseCookies(cookieHeader) {
  const map = {};
  for (const part of (cookieHeader || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    map[k] = v;
  }
  return map;
}

function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function validateRedirectTarget(redirectTo, env) {
  const allowed = getAllowedOrigins(env);
  const defaultTarget = `${allowed[0]}/SentineL-TikTok-Manager/app.html`;
  if (!redirectTo) return defaultTarget;
  try {
    const u = new URL(redirectTo);
    if (!allowed.includes(u.origin)) {
      throw new Error("Origin non autorizzato.");
    }
    return u.toString();
  } catch {
    throw new Error("Parametro redirect_to non valido.");
  }
}

function parseTikTokJson(text, status) {
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`Risposta non JSON da TikTok (${status}).`);
  }
  const errObj = payload.error;
  if (errObj && typeof errObj === "object" && errObj.code && errObj.code !== "ok") {
    throw new Error(`TikTok API [${errObj.code}]: ${errObj.message || payload.error_description || "Errore"}`);
  }
  if (typeof errObj === "string" && errObj) {
    throw new Error(`TikTok OAuth [${errObj}]: ${payload.error_description || errObj}`);
  }
  return payload;
}

async function exchangeTikTokToken(formParams, env) {
  const body = new URLSearchParams({
    client_key: env.TIKTOK_CLIENT_KEY,
    client_secret: env.TIKTOK_CLIENT_SECRET,
    ...formParams,
  });
  const resp = await fetch(TIKTOK_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: body.toString(),
  });
  const text = await resp.text();
  return parseTikTokJson(text, resp.status);
}

async function requireSealedSession(request, env) {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) {
    throw new Error("Token sessione mancante.");
  }
  const sealed = auth.slice(7).trim();
  const session = await unsealJson(sealed, env);
  if (!session || !session.access_token) {
    throw new Error("Sessione OAuth non valida.");
  }
  return session;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      if (!isOriginAllowed(request, env)) {
        return new Response("Forbidden origin", { status: 403 });
      }
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    if (path.startsWith("/api/") && !isOriginAllowed(request, env)) {
      return jsonResponse(request, env, 403, { error: "Origin non autorizzato." });
    }

    try {
      if (path === "/health" && request.method === "GET") {
        return jsonResponse(request, env, 200, {
          ok: true,
          service: "sentinel-tiktok-oauth-worker",
          stateless: true,
          configured: Boolean(env.TIKTOK_CLIENT_KEY && env.TIKTOK_CLIENT_SECRET),
        });
      }

      if (path === "/oauth/start" && request.method === "GET") {
        if (!env.TIKTOK_CLIENT_KEY || !env.TIKTOK_CLIENT_SECRET) {
          return jsonResponse(request, env, 500, { error: "Worker non configurato con TIKTOK_CLIENT_KEY/SECRET." });
        }
        const scope = (url.searchParams.get("scope") || "portability.postsandprofile.ongoing").trim();
        const scopeParts = scope.split(",").map((s) => s.trim()).filter(Boolean);
        if (!scopeParts.length || !scopeParts.every((s) => ALLOWED_SCOPES.has(s))) {
          return jsonResponse(request, env, 400, { error: "Scope non valido." });
        }

        const redirectTo = validateRedirectTarget(url.searchParams.get("redirect_to"), env);
        const state = randomBase64Url(24);
        const codeVerifier = randomBase64Url(48);
        const codeChallenge = await sha256Base64Url(codeVerifier);
        const callbackUri = `${url.origin}/oauth/callback`;

        const sealedCtx = await sealJson(
          {
            state,
            code_verifier: codeVerifier,
            redirect_to: redirectTo,
            exp: Date.now() + 15 * 60 * 1000,
          },
          env
        );

        const authUrl = new URL(TIKTOK_AUTH_URL);
        authUrl.searchParams.set("client_key", env.TIKTOK_CLIENT_KEY);
        authUrl.searchParams.set("scope", scopeParts.join(","));
        authUrl.searchParams.set("response_type", "code");
        authUrl.searchParams.set("redirect_uri", callbackUri);
        authUrl.searchParams.set("state", state);
        authUrl.searchParams.set("code_challenge", codeChallenge);
        authUrl.searchParams.set("code_challenge_method", "S256");

        return new Response(null, {
          status: 302,
          headers: {
            Location: authUrl.toString(),
            "Cache-Control": "no-store",
            "Set-Cookie": `${OAUTH_COOKIE_NAME}=${sealedCtx}; Path=/oauth/callback; HttpOnly; Secure; SameSite=Lax; Max-Age=900`,
          },
        });
      }

      if (path === "/oauth/callback" && request.method === "GET") {
        const err = url.searchParams.get("error");
        const cookies = parseCookies(request.headers.get("Cookie"));
        const rawCookie = cookies[OAUTH_COOKIE_NAME];
        let ctx = null;
        if (rawCookie) {
          try {
            ctx = await unsealJson(rawCookie, env);
          } catch {
            ctx = null;
          }
        }

        const fallbackTarget = validateRedirectTarget(ctx?.redirect_to, env);
        const clearCookie = `${OAUTH_COOKIE_NAME}=; Path=/oauth/callback; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

        if (err) {
          const desc = url.searchParams.get("error_description") || err;
          return new Response(null, {
            status: 302,
            headers: {
              Location: `${fallbackTarget}#oauth_error=${encodeURIComponent(desc)}`,
              "Set-Cookie": clearCookie,
              "Cache-Control": "no-store",
            },
          });
        }

        const code = url.searchParams.get("code") || "";
        const state = url.searchParams.get("state") || "";
        if (!code || !state || !ctx || ctx.exp < Date.now() || !timingSafeEqual(state, ctx.state)) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: `${fallbackTarget}#oauth_error=${encodeURIComponent("State OAuth scaduto o non valido.")}`,
              "Set-Cookie": clearCookie,
              "Cache-Control": "no-store",
            },
          });
        }

        const tokenPayload = await exchangeTikTokToken(
          {
            code,
            grant_type: "authorization_code",
            redirect_uri: `${url.origin}/oauth/callback`,
            code_verifier: ctx.code_verifier,
          },
          env
        );

        const expiresIn = Number(tokenPayload.expires_in || 0);
        const expiresAt = expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : "";
        const sealedSession = await sealJson(
          {
            open_id: tokenPayload.open_id || "",
            access_token: tokenPayload.access_token || "",
            refresh_token: tokenPayload.refresh_token || "",
            scope: tokenPayload.scope || "",
            expires_at: expiresAt,
          },
          env
        );

        const meta = {
          open_id: tokenPayload.open_id || "",
          scope: tokenPayload.scope || "",
          expires_at: expiresAt,
          has_refresh_token: Boolean(tokenPayload.refresh_token),
        };
        const fragment = `oauth_session=${encodeURIComponent(sealedSession)}&oauth_meta=${encodeURIComponent(JSON.stringify(meta))}`;

        return new Response(null, {
          status: 302,
          headers: {
            Location: `${fallbackTarget}#${fragment}`,
            "Set-Cookie": clearCookie,
            "Cache-Control": "no-store",
          },
        });
      }

      if (path === "/api/oauth/refresh" && request.method === "POST") {
        const session = await requireSealedSession(request, env);
        if (!session.refresh_token) {
          return jsonResponse(request, env, 400, { error: "Refresh token non disponibile." });
        }
        const tokenPayload = await exchangeTikTokToken(
          {
            grant_type: "refresh_token",
            refresh_token: session.refresh_token,
          },
          env
        );
        const expiresIn = Number(tokenPayload.expires_in || 0);
        const expiresAt = expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : "";
        const newSealed = await sealJson(
          {
            open_id: tokenPayload.open_id || session.open_id,
            access_token: tokenPayload.access_token || "",
            refresh_token: tokenPayload.refresh_token || session.refresh_token,
            scope: tokenPayload.scope || session.scope,
            expires_at: expiresAt,
          },
          env
        );
        return jsonResponse(request, env, 200, {
          oauth_session: newSealed,
          meta: {
            open_id: tokenPayload.open_id || session.open_id,
            scope: tokenPayload.scope || session.scope,
            expires_at: expiresAt,
            has_refresh_token: true,
          },
        });
      }

      if (path === "/api/portability/add" && request.method === "POST") {
        const session = await requireSealedSession(request, env);
        const body = await request.json().catch(() => ({}));
        const dataFormat = body.data_format === "text" ? "text" : "json";
        const categories = Array.isArray(body.category_selection_list) && body.category_selection_list.length
          ? body.category_selection_list
          : ["profile", "activity"];

        const resp = await fetch(TIKTOK_DATA_ADD_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ data_format: dataFormat, category_selection_list: categories }),
        });
        const parsed = parseTikTokJson(await resp.text(), resp.status);
        return jsonResponse(request, env, 200, { data: parsed.data || parsed });
      }

      if (path === "/api/portability/check" && request.method === "POST") {
        const session = await requireSealedSession(request, env);
        const body = await request.json().catch(() => ({}));
        const requestId = body.request_id;
        if (!requestId) {
          return jsonResponse(request, env, 400, { error: "request_id obbligatorio." });
        }
        const resp = await fetch(TIKTOK_DATA_CHECK_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ request_id: requestId }),
        });
        const parsed = parseTikTokJson(await resp.text(), resp.status);
        return jsonResponse(request, env, 200, { data: parsed.data || parsed });
      }

      if (path === "/api/portability/download" && request.method === "POST") {
        const session = await requireSealedSession(request, env);
        const body = await request.json().catch(() => ({}));
        const requestId = body.request_id;
        if (!requestId) {
          return jsonResponse(request, env, 400, { error: "request_id obbligatorio." });
        }
        const resp = await fetch(TIKTOK_DATA_DOWNLOAD_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ request_id: requestId }),
        });
        const ct = (resp.headers.get("Content-Type") || "").toLowerCase();
        if (!resp.ok || ct.includes("application/json")) {
          const text = await resp.text();
          parseTikTokJson(text, resp.status);
          return jsonResponse(request, env, resp.status || 400, { error: text });
        }
        return new Response(resp.body, {
          status: 200,
          headers: {
            "Content-Type": "application/zip",
            "Cache-Control": "no-store",
            ...corsHeaders(request, env),
          },
        });
      }

      return jsonResponse(request, env, 404, { error: `Endpoint non trovato: ${path}` });
    } catch (err) {
      return jsonResponse(request, env, 400, { error: err.message || "Errore interno Worker." });
    }
  },
};
