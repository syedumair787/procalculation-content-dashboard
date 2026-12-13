# TikTok integration — implementation checkpoint

Date: 2026-12-13
Branch: feature/tiktok-oauth-integration
Status: preparation only; no production deployment or live account authorization has occurred.

## Existing dashboard findings

- The dashboard already contains a TikTok Analytics page and UI controls.
- The Connect TikTok button currently redirects to `/functions/v1/tiktok-oauth-start`.
- The browser calls a `tiktok-analytics` Edge Function.
- Neither `tiktok-oauth-start` nor `tiktok-analytics` exists in the repository's current Supabase function tree. The existing button therefore points to a missing backend endpoint.
- No TikTok OAuth callback handler or token storage implementation is present in the inspected repository.

## Required official TikTok setup

Before a real connection can be tested:

1. TikTok app must have Login Kit added and configured for Web.
2. A static HTTPS redirect URI must be registered in Login Kit settings.
3. The app must have its required website/URL properties verified and pass any applicable review requirements.
4. TikTok scopes must be enabled/approved for the intended profile and video fields.
5. The client key and client secret must be stored as Supabase Edge Function secrets — never in `index.html`, GitHub source, or browser storage.

## Proposed callback and endpoints

Use the Supabase Edge Function host for OAuth callbacks so the ProCalculation production website and Hostinger do not need to be changed. Register the exact callback URI in TikTok Login Kit settings only after the backend endpoint has been prepared.

Planned Edge Functions:
- `tiktok-oauth-start`: validate signed-in approved super-admin, generate one-time state, redirect to TikTok Web OAuth.
- `tiktok-oauth-callback`: validate state, exchange authorization code server-side, persist tokens securely, and redirect back to the dashboard.
- `tiktok-analytics`: validate the signed-in approved super-admin, refresh tokens server-side as needed, and request only approved Display API fields.

## Security and production safeguards

- Never commit TikTok client secret, access token, refresh token, or Supabase service-role key.
- Never expose TikTok tokens to the browser.
- Preserve existing login, role checks, approval workflow, Google Drive/Sheets handoff, and publishing queue.
- Analytics must be read-only. No publishing is enabled by this integration.
- Do not claim connected status until an authenticated API request succeeds.
- Do not alter Hostinger, WordPress, DNS, nameservers, or the live ProCalculation website.
- Do not merge this branch or deploy Edge Functions to production until the callback URI, app setup, secrets, and test path are confirmed.

## Current blocker

The TikTok app is still in Draft and URL-prefix verification for `https://procalculation.io/` is pending. The signature file has not been placed on that domain, by explicit user instruction. GitHub Pages cannot serve a file at the root of `procalculation.io`. Therefore TikTok authorization cannot be considered ready yet.

This branch records the implementation plan and the missing backend pieces without changing the production dashboard.
