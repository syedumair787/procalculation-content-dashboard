# ProCalculation Drive MCP

A Model Context Protocol (MCP) Streamable HTTP endpoint backed by Supabase Edge Functions and Google Drive/Sheets.

## Endpoint

`https://ntvnnlrmwibbsloiygnn.supabase.co/functions/v1/procalculation-drive-mcp`

Transport: Streamable HTTP, JSON-RPC 2.0.

## Authentication

The endpoint requires an Authorization header containing a valid Supabase Auth access token for an approved ProCalculation Super Admin. The endpoint verifies the token with Supabase Auth and checks the user's `profiles` row (`status=approved`, `role=super_admin`) before executing tools. Do not use the Supabase service-role key as a client credential.

## Tools

- `stage_post`: accepts platform, title, caption, optional hashtags, filename, MIME type and base64 media (maximum 12 MiB); stages media in `00_REVIEW_STAGING` and adds a `DRAFT` row to the `Posts` sheet through the existing `stage-social-post` function.
- `list_staged_posts`: read-only listing of files in the staging folder.
- `verify_upload`: read-only check that a Drive file belongs to the staging folder and its post ID/file ID appear in the Posts sheet.

No tool publishes content. `stage_post` delegates to the existing authenticated upload function, which handles upload and sheet registration.

## Supabase configuration

The Edge Function uses the project's existing secrets:
- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REFRESH_TOKEN`
- `GOOGLE_DRIVE_STAGING_FOLDER_ID`
- `GOOGLE_SPREADSHEET_ID` (optional; known Posts spreadsheet ID is used as fallback)
- Supabase-provided `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` for server-side user verification only.

## Deployment

Function slug: `procalculation-drive-mcp`

URL: same as Endpoint above.

The function's Supabase gateway JWT verification is disabled because it performs its own user-token verification for JSON-RPC tool calls. Unauthenticated requests cannot execute tools.

## Connector registration

Register the endpoint as a custom MCP connector in a ChatGPT environment that supports remote MCP servers. Configure OAuth or another supported bearer-token mechanism to supply a current Supabase Auth access token for the approved Super Admin. The endpoint is deployed, but connector registration and an end-to-end tool call from ChatGPT are separate steps.
