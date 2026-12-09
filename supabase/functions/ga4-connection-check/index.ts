import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "https://syedumair787.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

function base64url(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function googleAccessToken(credentials: { client_email: string; private_key: string }) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(JSON.stringify({
    iss: credentials.client_email,
    scope: "https://www.googleapis.com/auth/analytics.readonly",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const unsigned = header + "." + claims;
  const pem = credentials.private_key.replace(/\\n/g, "\n");
  const der = Uint8Array.from(atob(pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "")), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)));
  const assertion = unsigned + "." + base64url(signature);
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  const result = await response.json();
  if (!response.ok || !result.access_token) {
    throw new Error("Google service-account authentication failed: " + (result.error_description || result.error || response.status));
  }
  return result.access_token as string;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "POST required." }, 405);
  try {
    const authHeader = req.headers.get("Authorization") || "";
    const userJwt = authHeader.replace(/^Bearer\s+/i, "");
    if (!userJwt) return reply({ error: "Sign-in required." }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) throw new Error("Supabase server configuration is incomplete.");
    const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
    const { data: authData, error: authError } = await admin.auth.getUser(userJwt);
    if (authError || !authData.user) return reply({ error: "Invalid or expired dashboard session." }, 401);

    const { data: profile, error: profileError } = await admin
      .from("profiles").select("id,role,status").eq("id", authData.user.id).maybeSingle();
    if (profileError || !profile || profile.status !== "approved" || profile.role !== "super_admin") {
      return reply({ error: "Approved Super Admin access required." }, 403);
    }

    const propertyId = Deno.env.get("GA4_PROPERTY_ID");
    const credentialsRaw = Deno.env.get("GA4_SERVICE_ACCOUNT_JSON");
    if (!propertyId || !credentialsRaw) {
      throw new Error("GA4_PROPERTY_ID or GA4_SERVICE_ACCOUNT_JSON secret is missing.");
    }
    const credentials = JSON.parse(credentialsRaw);
    if (!credentials.client_email || !credentials.private_key) {
      throw new Error("GA4 service-account JSON is missing client_email or private_key.");
    }

    const accessToken = await googleAccessToken(credentials);
    const reportResponse = await fetch(
      "https://analyticsdata.googleapis.com/v1beta/properties/" + encodeURIComponent(propertyId) + ":runReport",
      {
        method: "POST",
        headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
        body: JSON.stringify({
          dateRanges: [{ startDate: "30daysAgo", endDate: "today" }],
          metrics: [
            { name: "activeUsers" },
            { name: "sessions" },
            { name: "eventCount" },
            { name: "screenPageViews" },
          ],
        }),
      },
    );
    const reportText = await reportResponse.text();
    let report: any = {};
    try { report = reportText ? JSON.parse(reportText) : {}; } catch { report = {}; }
    if (!reportResponse.ok) {
      throw new Error("GA4 Data API request failed (" + reportResponse.status + "): " +
        (report.error?.message || reportResponse.statusText));
    }

    const totals = report.rows?.[0]?.metricValues || [];
    const metrics = ["activeUsers", "sessions", "eventCount", "screenPageViews"];
    const summary: Record<string, string> = {};
    metrics.forEach((name, index) => summary[name] = totals[index]?.value ?? "0");

    return reply({
      ok: true,
      source: "Google Analytics 4 Data API",
      property_id: propertyId,
      period: "Last 30 days (rolling)",
      metrics: summary,
      rows_returned: report.rowCount ?? 0,
      fetched_at: new Date().toISOString(),
      read_only: true,
      message: "GA4 read-only access verified. No Analytics settings or website data were changed.",
    });
  } catch (error) {
    console.error("ga4-connection-check:", error);
    return reply({
      ok: false,
      error: error instanceof Error ? error.message : "Unexpected GA4 connection error.",
      read_only: true,
    }, 502);
  }
});
