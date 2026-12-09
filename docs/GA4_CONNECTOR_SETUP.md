# GA4 reporting connector — implementation notes

## Status
Source code only on the `workstream-2-ga4-integration` development branch. It has **not** been deployed to Supabase or connected to the live dashboard.

## Required Supabase Edge Function secrets
- `GA4_SERVICE_ACCOUNT_JSON`: full service-account JSON key contents (never commit this value).
- `GA4_PROPERTY_ID`: GA4 numeric property ID.

## Endpoint behavior
- Requires a valid Supabase user JWT.
- Checks the caller's `profiles` row and requires `role = super_admin` and `status = approved`.
- Uses the service account only server-side with the `analytics.readonly` scope.
- Requests a daily 30-day report (ending yesterday) for active users, total users, sessions, page views, and event count.
- Returns source, property ID, reporting period, fetch timestamp, headers, rows, and totals.
- Does not write analytics data to the database and does not change any existing workflow.

## Before deployment
1. Confirm the service-account JSON is the downloaded key for `procalculation-ga4-reader` and its private key is active.
2. Confirm Google Analytics Data API is enabled in the same Google Cloud project.
3. Deploy with JWT verification enabled.
4. Invoke as an approved Super Admin and compare the totals/date range with the GA4 UI.
5. Only after a successful live test, wire the Website Analytics dashboard page to this endpoint.

## Security
No credential values, private keys, OAuth tokens, or service-role keys belong in the repository or browser code.
