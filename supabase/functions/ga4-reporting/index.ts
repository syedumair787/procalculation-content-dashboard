import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const allowedOrigin = "https://syedumair787.github.io";
const corsHeaders = {
  "Access-Control-Allow-Origin": allowedOrigin,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

function base64Url(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function pemToBytes(pem: string): Uint8Array {
  const body = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const binary = atob(body);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function googleAccessToken(serviceAccount: { client_email?: string; private_key?: string }) {
  if (!serviceAccount.client_email || !serviceAccount.private_key) {
    throw new Error("GA4 service-account JSON is missing client_email or private_key.");
  }
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64Url(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/analytics.readonly",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const unsigned = header + "." + claims;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToBytes(serviceAccount.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsigned),
  ));
  const assertion = unsigned + "." + base64Url(signature);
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
    throw new Error("Google OAuth token request failed: " + (result.error_description || result.error || response.status));
  }
  return result.access_token as string;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: { ...corsHeaders, "Access-Control-Allow-Origin": origin === allowedOrigin ? allowedOrigin : "null" } });
  }
  if (origin && origin !== allowedOrigin) {
    return Response.json({ error: "Origin not allowed." }, { status: 403, headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return Response.json({ error: "Method not allowed." }, { status: 405, headers: corsHeaders });
  }

  try {
    const authorization = req.headers.get("Authorization");
    if (!authorization?.startsWith("Bearer ")) {
      return Response.json({ error: "A signed-in dashboard session is required." }, { status: 401, headers: corsHeaders });
    }
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ??
      (Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ? JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS")!).default : undefined);
    if (!supabaseUrl || !anonKey) throw new Error("Supabase function environment is incomplete.");

    const supabase = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData.user) {
      return Response.json({ error: "Dashboard session is invalid or expired." }, { status: 401, headers: corsHeaders });
    }
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("role,status")
      .eq("id", userData.user.id)
      .maybeSingle();
    if (profileError || !profile || profile.role !== "super_admin" || profile.status !== "approved") {
      return Response.json({ error: "Super Admin access is required." }, { status: 403, headers: corsHeaders });
    }

    const serviceAccountText = Deno.env.get("GA4_SERVICE_ACCOUNT_JSON");
    const propertyId = Deno.env.get("GA4_PROPERTY_ID");
    if (!serviceAccountText || !propertyId || !/^\d+$/.test(propertyId)) {
      throw new Error("GA4 service-account credentials or property ID are missing or invalid.");
    }
    const serviceAccount = JSON.parse(serviceAccountText);
    const accessToken = await googleAccessToken(serviceAccount);
    const reportResponse = await fetch(
      `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`,
      {
        method: "POST",
        headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
        body: JSON.stringify({
          dateRanges: [{ startDate: "30daysAgo", endDate: "yesterday" }],
          dimensions: [{ name: "date" }],
          metrics: [
            { name: "activeUsers" },
            { name: "totalUsers" },
            { name: "sessions" },
            { name: "screenPageViews" },
            { name: "eventCount" },
          ],
          orderBys: [{ dimension: { dimensionName: "date" } }],
          limit: "31",
        }),
      },
    );
    const report = await reportResponse.json();
    if (!reportResponse.ok) {
      const message = report.error?.message || report.error?.status || reportResponse.status;
      throw new Error("GA4 Data API request failed: " + message);
    }
    return Response.json({
      ok: true,
      source: "Google Analytics 4 Data API",
      propertyId,
      period: { startDate: "30daysAgo", endDate: "yesterday" },
      fetchedAt: new Date().toISOString(),
      dimensionHeaders: report.dimensionHeaders || [],
      metricHeaders: report.metricHeaders || [],
      rows: report.rows || [],
      rowCount: report.rowCount || 0,
      totals: report.totals || [],
      note: report.rows?.length ? "Live GA4 report data." : "The API connection succeeded, but GA4 returned no rows for this period.",
    }, { headers: corsHeaders });
  } catch (error) {
    return Response.json({
      ok: false,
      error: error instanceof Error ? error.message : "Unexpected GA4 reporting error.",
      source: "Google Analytics 4 Data API",
      fetchedAt: new Date().toISOString(),
    }, { status: 502, headers: corsHeaders });
  }
});
