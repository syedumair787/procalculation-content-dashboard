# GA4 Read-only connection check

This function is a development-only readiness check for the ProCalculation GA4 property.

## Required Supabase Edge Function secrets

- `GA4_PROPERTY_ID`: GA4 numeric property ID (not the Measurement ID beginning with G-).
- `GA4_SERVICE_ACCOUNT_JSON`: complete JSON key contents for the dedicated `procalculation-ga4-reader` service account.

The service account must have **Viewer** access on the GA4 property. The Google Analytics Data API must be enabled in the associated Google Cloud project.

## Security and behavior

- Requires a valid Supabase session and an approved `super_admin` profile.
- Uses the service account's private key only on the Edge Function server.
- Requests only the `analytics.readonly` OAuth scope.
- Calls GA4 Data API `properties.runReport` for a rolling 30-day summary.
- Returns active users, sessions, event count, and page views, plus fetch time and coverage.
- Does not write to GA4, alter website tagging, modify dashboard data, or trigger publishing.
- Never returns the service-account JSON, private key, or access token.

## Verification

After code review and explicit approval, deploy the function to the intended Supabase environment and invoke it from an authenticated Super Admin session. A successful response must contain `ok: true`, the expected property ID, the four metrics, and `read_only: true`.

A deployment alone is not proof of connectivity. If the call fails, use the returned sanitized Google API error to correct the property ID, service-account key, API enablement, or Viewer access.