# Workstream 2 — Audit and implementation baseline

Date: 2026-12-09
Status: Audit baseline only; no production UI, schema, credentials, or data changed.

## Objective

Extend the existing ProCalculation administration dashboard into a unified administration and social-media analytics workspace while preserving the working authentication and Workstream 1 approval/handoff process.

## Production safeguards

- Keep the existing Supabase authentication and profile-based roles.
- Keep the existing Admin, Member, and Social Content Review workflows operational.
- Do not change Google Drive/Sheets handoff, Grok trigger semantics, or media retention while building the new UI.
- Develop on a feature branch and preview; merge/deploy only after user review and approval.
- Never display invented metrics. Every metric must show its source, reporting period, last-updated time, and coverage; otherwise show Not connected / No data.
- No automatic publishing. No new paid services or dependencies without explicit approval.

## Audit findings

### Existing dashboard

- Repository: `syedumair787/procalculation-content-dashboard`
- Default branch: `main`
- Existing deployed frontend is a single-page `index.html`.
- Current functional panels identified in the source: authentication, admin, member, and social content review.
- Existing Supabase browser client is loaded from the Supabase JS v2 CDN.
- The frontend directly reads the signed-in user's `profiles` row; admin registration management and review actions are backed by existing Supabase/Edge Function workflows.
- The dashboard currently has no unified 23-section navigation, no analytics charting layer, and no theme preference system.

### Supabase production project

Project: `ntvnnlrmwibbsloiygnn`

Existing public tables inspected:
- `profiles` — 3 rows; RLS enabled; roles are super_admin/member and statuses are approval-controlled.
- `registration_requests` — 0 rows; RLS enabled.
- `social_content_handoff_queue` — 3 rows; RLS enabled; operational handoff state and media references.
- `social_media_retention` — 1 row; RLS enabled; 21-day publishing-queue media retention ledger.

Existing Edge Functions include:
- Authentication/admin: `member-registration`, `admin-review`, `set-admin-password`
- Review and handoff: `content-review` (v40), `stage-social-post` (v7), `stage-social-pair` (v6), `process-social-queue` (v5)
- Google/Drive: `google-drive-connection-check` (v4), `procalculation-drive-mcp` (v4), `github-drive-handoff` (v5)
- Video/content: `heygen-video-ingest` (v11), `stage-approved-heygen-video` (v7), `generate-social-creative` (v9)
- Retention: `media-retention` (v3)

No dedicated analytics tables were found in the public schema. No social-platform insights ingestion function was identified in the deployed Edge Function inventory.

### Connected services and evidence

| Service | Evidence found | Workstream 2 readiness |
|---|---|---|
| Supabase Auth | Existing live login/profile/role flow | Connected; preserve |
| Google Drive | Existing staging/queue Edge Functions and OAuth-backed integration | Connected for media workflow; not analytics |
| Google Sheets | Existing Posts handoff workflow | Connected for publishing handoff; not analytics |
| Grok publishing bot | External friend-operated bot; `APPROVED` trigger recorded in project context | Publishing-result schema/ownership still needs confirmation |
| YouTube Analytics API | Repository contains a YouTube upload helper; upload capability is not proof of Analytics API authorization | Not verified |
| Meta/Facebook/Instagram Insights | Marketing automation README says official developer apps, permissions and tokens are not enabled | Not connected / needs setup |
| TikTok Analytics | No deployed analytics connector found | Not connected / needs setup |
| LinkedIn Analytics | No deployed analytics connector found | Not connected / needs setup |
| GA4 | Existing GA4 property is identified in the product spec, but no GA4 ingestion or dashboard query was found in the inspected dashboard code or Supabase public tables | Existing property; dashboard connection not verified |

### Product specification

The existing `docs/DASHBOARD_PRODUCT_SPEC.md` records the approved 23-section direction:
1. Dashboard Overview
2. Facebook Analytics
3. Instagram Analytics
4. YouTube Analytics
5. LinkedIn Analytics
6. TikTok Analytics
7. Statistics & Comparisons
8. Publishing Schedule
9. Approval Centre
10. Content Library
11. Content Intelligence
12. Audience Insights
13. Engagement Monitor
14. Account Health
15. Smart Alerts
16. Experiments
17. Goals & KPI Tracking
18. AI Reports
19. AI Recommendations
20. Export Centre
21. Website Analytics (existing GA4 property)
22. Automation & Activity Logs
23. Settings

Visual direction: Executive Dark (charcoal/emerald), user-selectable Light/Dark modes, Inter + Roboto Mono, collapsible responsive sidebar.

## Architecture recommendation

1. **Frontend shell:** preserve existing authentication and existing operational panels. Add the navigation shell around the authenticated app; do not rewrite login or approval functions.
2. **Read-only analytics ingestion first:** connect GA4 and each social platform only through official authorized APIs. Keep tokens server-side in Supabase secrets; never expose refresh/access tokens or service-role credentials to browser code.
3. **Normalized analytics store:** create dedicated tables only after each source's available metrics, dimensions, retention, and API scopes are verified. Store source, account, platform, metric, value, period start/end, fetched_at, and source payload reference.
4. **Ingestion jobs:** scheduled server-side sync with rate-limit handling, retry/backoff, idempotent upserts, and per-source health state.
5. **UI:** build each analytics view against real normalized data; show unavailable states until a source is connected.
6. **Reports/AI:** generate summaries only from stored measurements and clearly disclose missing coverage.
7. **Operations:** activity logs, alerts, goals, experiments and exports follow once ingestion is reliable.

## Delivery sequence

### Phase 0 — Audit baseline (this document)
Complete. Read-only inspection only.

### Phase 1 — Safe frontend foundation
- Build on a feature branch.
- Add sidebar, responsive navigation, theme toggle, and empty-state page shell.
- Embed existing Admin, Member and Social Content Review panels without changing their behavior.
- Add automated static checks for syntax and required existing controls.
- Preview deployment only; no production merge until reviewed.

### Phase 2 — Data-source readiness
- Verify GA4 property access and available reporting dimensions/metrics.
- Verify official platform account ownership, developer app status, scopes, and token availability.
- Confirm publishing-result writeback contract with the Grok bot owner.
- Produce a source/metric coverage matrix before building charts.

### Phase 3 — Analytics ingestion
- Implement server-side connectors only for approved and verified sources.
- Add normalized analytics schema with RLS and service-role-only ingestion.
- Validate counts and totals against each platform's own reporting interface.

### Phase 4 — Analytics views
- Overview, per-platform views, comparisons, schedule, content library and insights.
- Audience and engagement details only where APIs expose them.

### Phase 5 — Intelligence and administration
- Health, alerts, goals, experiments, reports, recommendations, exports, activity logs and settings.

### Phase 6 — Acceptance and production release
- Regression-test login, role permissions, registration, approval/rejection, Drive/Sheets handoff and retention.
- User reviews the preview and explicitly approves production deployment.

## Known blockers / decisions

- GA4 dashboard access and credential method are not verified.
- Meta, Instagram, LinkedIn and TikTok analytics credentials/scopes are not evidenced as connected.
- YouTube upload code exists, but Analytics API access is not confirmed.
- Grok publication writeback fields and owner remain to be agreed.
- Do not create mock analytics data or claim a platform integration is live until a real API call and reconciliation test pass.

## Acceptance criteria

- Existing login and role restrictions remain unchanged.
- Existing Social Content Review continues to load and approve/reject exactly as before.
- All navigation items work and clearly label unavailable integrations.
- No fake or hard-coded performance metrics.
- Each live metric carries source and period metadata.
- No API secrets in browser assets.
- No production change without explicit user approval.
