# Workstream 2 — Social Analytics Implementation Plan

Date: 2026-12-10
Status: Planning/readiness document only. No production UI, schema, credentials, connected accounts, or live workflows changed.

## Decision

Build first-party, read-only analytics for ProCalculation's five social platforms:
- Facebook
- Instagram
- YouTube
- LinkedIn Company Page
- TikTok

Collection target: one scheduled daily sync per connected platform, with retry/backoff and source-health logging. Provide CSV/XLSX import for metrics that cannot be retrieved through an approved API. Metricool is optional and is not a dependency.

## Non-negotiable safeguards

- Do not change the friend's Grok publishing automation or its Google Sheet contract.
- No publishing, scheduling, editing, liking, commenting, or other write actions through this analytics workstream.
- Preserve the existing Supabase Auth, profile roles, approval/review workflow, Google Drive/Sheets handoff, retention process, and GA4 connection.
- Keep OAuth tokens, refresh tokens, app secrets, and service-role credentials server-side in Supabase secrets.
- Build on a feature branch; no production deployment or schema migration until the user reviews and explicitly approves.
- No paid service, paid API plan, or billing activation.
- No fake/sample metrics presented as live. Every data point records platform, account, metric, date range, collection timestamp, and source/method.
- CSV/XLSX imports must be validated, deduplicated, attributable to an account and reporting period, and clearly labeled as manually imported.

## Existing foundation

- Dashboard repository: syedumair787/procalculation-content-dashboard
- Existing production GA4 connection is live and should remain untouched.
- Supabase project: ntvnnlrmwibbsloiygnn
- Existing 23-section dashboard foundation is on main.
- Earlier audit found no social-platform analytics tables or deployed social analytics ingestion functions.
- This document updates the earlier audit: GA4 is now connected and has been verified by the user in the live dashboard.

## Platform readiness matrix

| Platform | Official route | What it can provide | Current status / caveat | Fallback |
|---|---|---|---|---|
| Facebook Page | Meta Graph API / Page Insights | Page and post impressions, engagement, follows and available breakdowns | Developer app, Page role, permissions, token and any required App Review must be verified. Some metrics have API-version changes and Page eligibility thresholds. | Export Page Insights CSV/XLSX |
| Instagram Professional account | Meta Instagram Insights API | Account and media insights, including supported Reel/post metrics | Must be Professional account and linked/authorized as required by Meta. App permissions and review must be verified. | Export Instagram Insights CSV/XLSX |
| YouTube channel | YouTube Analytics API | Views, watch time, likes, subscribers and supported date/geography/video reports | Requires OAuth consent from a Google account that owns/manages the channel and read-only Analytics scope. Existing upload helper does not prove Analytics authorization. | YouTube Studio CSV export |
| LinkedIn Company Page | LinkedIn Community Management API | Organization follower, page, share and post/social-action analytics | Vetted API product. Development access requires LinkedIn approval; Standard tier is a further approval step. Company Page admin verification and app eligibility required. | Export LinkedIn Page analytics |
| TikTok account | TikTok-approved analytics route | Native TikTok analytics can provide account/video performance, subject to account and API access | Public Display API exposes profile/video metadata, not a complete creator analytics feed. Do not treat Display API as performance analytics. Need verify eligible official analytics product/API access for this account. | Export TikTok Analytics CSV/XLSX |

## Proposed delivery phases

### Phase A — Account and permission inventory
For each network, confirm:
- Exact ProCalculation account/Page/channel URL and account type.
- User who can authorize it and whether that user has admin/owner rights.
- Existing developer app, if any.
- Official API product, scopes, approval status, token method and expiry/refresh behavior.
- Metrics and dimensions actually available for this account.

Do not ask the user to paste passwords, access tokens, refresh tokens, private keys or app secrets into chat. Use the provider's authorization flow or secure Supabase secret configuration.

### Phase B — Metric and import contract
Define a normalized metric model with:
- platform
- account_id / account_label
- source_method (official_api or manual_import)
- metric_name and metric_value
- metric_unit
- dimension values (post, country, device, date, etc. only where available)
- period_start and period_end
- collected_at / imported_at
- source_report_id or source_file_hash
- import_batch_id and validation status

Create a platform-specific import template and mapping guide. Reject malformed files, duplicate rows and unsupported metrics; retain import history and error details.

### Phase C — Secure ingestion
- Server-side Supabase Edge Functions per platform or a shared dispatcher.
- Supabase secrets only for credentials.
- Daily scheduled execution, with retries, rate-limit handling, idempotent upserts and per-platform health state.
- Persist raw provider response references or safe normalized payloads for audit; never store unnecessary personal data.
- Record missing coverage explicitly instead of treating it as zero.

### Phase D — Dashboard views
- Overview: cross-platform totals only for genuinely comparable metrics.
- Platform pages: native metric definitions and trends.
- Post-level performance and top content.
- Audience/geography/device reports only when the official source provides them.
- Manual-import badge and source details for imported data.
- Date filters, last successful sync, stale-data warnings and export.

### Phase E — Validation and release
- Reconcile API totals with each platform's own native analytics interface.
- Test imports, duplicate handling, gaps, time zones, token expiry, API errors and retry behavior.
- Regression-test existing login, roles, approval/rejection, Drive/Sheets handoff, retention and GA4.
- User reviews preview/PR and explicitly approves any production release.

## Initial implementation order

1. Inventory all five accounts and existing developer/API access.
2. Start with YouTube and Meta if their owner/admin OAuth permissions are available.
3. Submit LinkedIn Community Management API access request for the ProCalculation Company Page.
4. Verify TikTok's eligible official analytics route; use native CSV import until a permitted API route is confirmed.
5. Build the normalized storage/import path before adding charts.

## Official documentation references

- Meta Insights overview: https://developers.facebook.com/docs/insights/overview
- Meta Page Insights: https://developers.facebook.com/docs/graph-api/reference/insights/
- YouTube Analytics channel reports: https://developers.google.com/youtube/analytics/channel_reports
- YouTube Analytics authorization: https://developers.google.com/youtube/reporting/guides/authorization
- LinkedIn Community Management overview: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview
- LinkedIn access tiers: https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access
- TikTok Display API overview: https://developers.tiktok.com/docs/en/display-api-overview

## Acceptance criteria

- Five platform pages exist, but show Not connected until authorization succeeds.
- Daily collection runs only for sources that have passed authorization and test reconciliation.
- CSV/XLSX fallback is available with validation and import history.
- Source, reporting period, last-updated time and coverage are visible for every metric.
- No secrets in browser code or Git history.
- No changes to publishing, scheduling, Grok, Drive/Sheets handoff, GA4 or existing production workflows.
- No production release without explicit user approval.
