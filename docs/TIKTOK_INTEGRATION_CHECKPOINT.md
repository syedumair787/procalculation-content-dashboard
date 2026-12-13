# TikTok integration — implementation checkpoint

Date: 2026-12-13
Branch: feature/tiktok-oauth-integration
Status: preparation only; no production deployment or live account authorization has occurred.

## Existing dashboard findings

- The dashboard already contains a TikTok Analytics page and UI controls.
- The Connect TikTok button currently redirects to `/functions/v1/tiktok-oauth-start`.
- The browser calls a `tiktok-analytics` Edge Function.
- The Supabase project currently has active Edge Functions named `tiktok-oauth-start`, `tiktok-oauth-callback`, and `tiktok-analytics` (all version 1).
- The OAuth-start function expects `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET` Supabase secrets and redirects to TikTok Web OAuth.
- The callback validates a one-time state via database RPCs, exchanges the authorization code server-side, verifies the profile, and stores the refresh-token bundle via a database RPC.
- The analytics function checks the signed-in approved super-admin, refreshes the token server-side, and requests profile and public-video fields.
- These active functions were absent from the repository's tracked `supabase/functions` source tree, so the repository and deployed backend are not yet source-aligned.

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

## Current blocker and verification status

The TikTok app is still in Draft and URL-prefix verification for `https://procalculation.io/` is pending. The signature file has not been placed on that domain, by explicit user instruction. GitHub Pages cannot serve a file at the root of `procalculation.io`. Therefore TikTok authorization cannot be considered ready yet.

The deployed OAuth functions use the callback URI `https://ntvnnlrmwibbsloiygnn.supabase.co/functions/v1/tiktok-oauth-callback`. This exact URI must be registered in TikTok Login Kit Web settings. The app must also have Login Kit enabled, and its requested scopes must be available to the app. Do not attempt authorization until those prerequisites are confirmed.

## Security finding requiring correction before activation

- The currently deployed `tiktok-oauth-start` and `tiktok-oauth-callback` functions are public (`verify_jwt=false`). The start handler does not validate the dashboard user's Supabase session or approved super-admin role.
- The callback stores one global TikTok token bundle, not a token bundle explicitly bound to the initiating approved administrator. A public caller could potentially initiate a separate OAuth flow and replace the dashboard's single connected TikTok account.
- The four database RPCs were checked: their execute privileges are restricted to `postgres` and `service_role`, which is appropriate for the function-only token/state access path.
- Do not use the current OAuth flow for a production account connection until the start/callback flow is redesigned to bind authorization to an authenticated admin session and the intended account, with single-use state, and then tested.

## Next implementation checks

- Verify the `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET` secrets are configured without displaying their values.
- Align the deployed function source with tracked repository source before changing or redeploying anything.
- Redesign OAuth start to require an authenticated approved super-admin and bind the callback state to that session; store tokens with explicit account ownership.
- Test only after TikTok Login Kit and the exact callback URI are configured.
- Keep all changes on this feature branch until reviewed; do not merge or deploy to the live dashboard without user approval.

This branch records the implementation plan and the missing backend pieces without changing the production dashboard.


## Security remediation completed — 13 Dec 2026

- OAuth start now requires a valid Supabase user JWT and an approved `super_admin` profile; the Edge Function platform JWT check is enabled.
- OAuth state records now bind the one-time, 10-minute state hash to the initiating Supabase user ID. The callback consumes the state once and rechecks that the initiating user remains an approved super-admin before storing tokens.
- The previous unbound OAuth state-store RPC overload was removed. The state RPCs are executable only by `service_role`; `anon` and `authenticated` cannot execute them.
- TikTok refresh-token bundle records the authorizing dashboard user. Analytics checks that the current super-admin matches that owner.
- Analytics Bearer-token parsing was corrected and platform JWT verification enabled.
- Dashboard Connect TikTok now invokes the OAuth-start function with the current Supabase session and redirects only to the returned authorization URL.
- Source for all three deployed Edge Functions is tracked under `supabase/functions/tiktok-*/index.ts`.
- Supabase Edge Function versions after remediation: `tiktok-oauth-start` v5 (JWT required), `tiktok-oauth-callback` v4 (provider callback, JWT not required), `tiktok-analytics` v5 (JWT required).
- Dashboard changes remain isolated on `feature/tiktok-oauth-integration`; no merge to the default branch or GitHub Pages deployment was performed.
- No Hostinger, WordPress, DNS, nameserver, or live ProCalculation website changes were made.

## Remaining activation checks

- The TikTok developer app must have the exact redirect URI registered: `https://ntvnnlrmwibbsloiygnn.supabase.co/functions/v1/tiktok-oauth-callback`.
- TikTok app review/permissions and the requested scopes must be approved.
- Complete one real OAuth consent flow, then refresh TikTok Analytics in the dashboard to verify profile and video API responses. The account is not marked connected until this succeeds.
