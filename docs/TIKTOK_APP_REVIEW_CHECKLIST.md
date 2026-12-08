# TikTok App Review Checklist - SentineL

## Production draft prepared

- Category: Productivity
- Platform: Web
- Web URL: `https://nishfox.github.io/SentineL-TikTok-Manager/`
- Terms URL: `https://nishfox.github.io/SentineL-TikTok-Manager/terms.html`
- Privacy URL: `https://nishfox.github.io/SentineL-TikTok-Manager/privacy.html`
- Redirect URI: `https://sentinel-tiktok-oauth-worker.ghost-messenger.workers.dev/oauth/callback`
- Products: Login Kit, Data Portability API
- Login scope: `user.info.basic`
- App icon: loaded from `assets/sentinel_icon_1024.png`

## Complete before submitting for review

1. Verify all configured URLs in TikTok for Developers.
2. Record an MP4/MOV demo video showing:
   - the GitHub Pages web app domain;
   - Official Connect;
   - TikTok Login Kit consent;
   - successful return to the app;
   - Data Portability request, status check and download/import;
   - read-only local snapshot analysis;
   - no automated follow/unfollow behavior.
3. Complete the separate Data Portability API application and add the required portability scopes.
4. Complete Login Kit review and Data Portability API review.
5. After TikTok approval, switch the Cloudflare Worker to the Production Client Key and matching Production Client Secret.
6. Retain the Sandbox credentials only for testing and never mix Sandbox and Production pairs.
7. Run a real Production login and one Data Portability request/check/download before public release.

## Test script

- Web app: `https://nishfox.github.io/SentineL-TikTok-Manager/app.html`
- Worker health: `https://sentinel-tiktok-oauth-worker.ghost-messenger.workers.dev/health`
- Worker callback: `https://sentinel-tiktok-oauth-worker.ghost-messenger.workers.dev/oauth/callback`
