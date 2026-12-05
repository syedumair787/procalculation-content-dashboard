ProCalculation Studio — authenticated content review dashboard

Live dashboard:
https://syedumair787.github.io/procalculation-content-dashboard/

Architecture
- Static front end hosted with GitHub Pages.
- Supabase Auth provides email/password sign-in and password recovery.
- The public registration form creates pending member accounts. A Super Admin approves, rejects, revokes, or restores access.
- The dashboard checks the authenticated user's Supabase profile and role before showing member/admin functions.
- The content-review Supabase Edge Function validates the caller's session and approved profile, then reads the configured Google Drive review-staging folder and the Google Sheets Posts tab using server-side Google OAuth secrets.
- Approved review actions move the associated media from review staging into the platform-specific publishing queue and update the Posts sheet.
- Rejected review actions save the rejection reason, move the associated staging assets to Google Drive trash, and update the sheet.
- A Super Admin can preview weekly retention. Automatic weekly cleanup remains disabled unless ENABLE_WEEKLY_QUEUE_RETENTION is explicitly enabled in the Edge Function environment.
- A labelled system-test post can be created by the Super Admin to test the review path.

Important security and operating rules
- Never place Google OAuth client secrets or refresh tokens in index.html, GitHub Pages, or browser code. Keep them in Supabase Edge Function secrets.
- Only upload DRAFT content into the review-staging folder.
- User approval is required before any asset moves to the publishing queue.
- The dashboard does not itself publish to Facebook, Instagram, YouTube, or LinkedIn.
- Do not enable automatic retention cleanup until the separate retention tests have passed and the owner explicitly approves it.

Related repositories
- Content engine: https://github.com/syedumair787/procalculation-content-engine
- Dashboard: https://github.com/syedumair787/procalculation-content-dashboard
