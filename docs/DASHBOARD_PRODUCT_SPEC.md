# ProCalculation dashboard product specification

Status: approved design direction and proposed implementation scope; not deployed.

## Navigation (23 sections)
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

## Visual system
- Executive Dark: charcoal surfaces with emerald accents.
- Include both Dark and Light modes, user-selectable in Settings.
- Typography: Inter for interface; Roboto Mono for technical IDs and selected numeric data.
- Modern SaaS layout: collapsible icon sidebar, responsive navigation, rounded cards/buttons, restrained shadows, accessible contrast, clear status chips.
- Avoid fake analytics, sample values presented as real, and non-functional controls.

## Functional requirements
- Dashboard overview: cross-platform KPI cards and trend charts.
- Platform analytics: platform-specific metrics only where authorized APIs supply them.
- Statistics & Comparisons: shared date filters and cross-platform comparison.
- Publishing Schedule: calendar and per-post status.
- Approval Centre: preview, approve/reject per platform assignment, rejection reason, retryable handoff errors.
- Content Library: search, filters, previews and content history.
- Content Intelligence: topics, formats and performance summaries based on collected data.
- Audience Insights: demographics/geography only where source APIs expose them.
- Engagement Monitor: comments/feedback only with authorized access.
- Account Health: connection state, token/API health and errors.
- Smart Alerts: actionable workflow/API alerts.
- Experiments: record variants, hypotheses and observed results; do not claim statistical significance without sufficient data.
- Goals & KPI Tracking: editable targets and progress.
- AI Reports/Recommendations: grounded in actual available metrics, with data coverage and period shown.
- Export Centre: PDF/Excel reports.
- Website Analytics: existing GA4 property; no duplicate tracking installation.
- Automation & Activity Logs: workflow runs, actor, timestamps, outcomes and errors.
- Settings: users, roles, connected accounts, preferences and theme.

## Implementation constraints
- Preserve existing authentication and admin/member controls.
- Reuse current Supabase, GitHub Actions, Drive, Sheets and GA4 connections.
- Do not add paid dependencies.
- Features requiring unavailable API permissions must show a clear unavailable/not-connected state.
- Keep production unchanged until user reviews and approves the pull request/deployment.
