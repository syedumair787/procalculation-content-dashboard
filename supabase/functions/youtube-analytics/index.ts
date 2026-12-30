import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "https://syedumair787.github.io",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
});
const dateOK = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const DAY = 86400000;
const CHANNEL_ID = "UCCqdPtIrL74pNyTC-PXTDjw";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ ok: false, error: "POST required." }, 405);
  try {
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!jwt) return reply({ ok: false, error: "Sign-in required." }, 401);
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) throw new Error("Supabase server configuration is incomplete.");
    const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
    const { data: authData, error: authError } = await admin.auth.getUser(jwt);
    if (authError || !authData.user) return reply({ ok: false, error: "Invalid or expired dashboard session." }, 401);
    const { data: profile, error: profileError } = await admin.from("profiles").select("role,status").eq("id", authData.user.id).maybeSingle();
    if (profileError || !profile || profile.status !== "approved" || profile.role !== "super_admin") return reply({ ok: false, error: "Approved Super Admin access required." }, 403);

    const body = await req.json().catch(() => ({}));
    const end = dateOK(body.until) ? body.until : new Date(Date.now() - DAY).toISOString().slice(0, 10);
    const startDate = dateOK(body.since) ? new Date(body.since + "T00:00:00Z") : new Date(Date.parse(end + "T00:00:00Z") - 29 * DAY);
    const endDate = new Date(end + "T00:00:00Z");
    if (!Number.isFinite(startDate.getTime()) || !Number.isFinite(endDate.getTime()) || startDate > endDate) return reply({ ok: false, error: "Invalid reporting date range." }, 400);
    const days = Math.floor((endDate.getTime() - startDate.getTime()) / DAY) + 1;
    if (days > 365) return reply({ ok: false, error: "Choose a reporting period of 365 days or less." }, 400);
    const start = startDate.toISOString().slice(0, 10);

    const { data: refreshToken, error: vaultError } = await admin.rpc("youtube_oauth_token_get");
    if (vaultError || typeof refreshToken !== "string" || refreshToken.length < 20) throw new Error("YouTube refresh token is unavailable in secure Vault. Reconnect the YouTube account.");
    const clientId = Deno.env.get("YOUTUBE_GOOGLE_CLIENT_ID")?.trim();
    const clientSecret = Deno.env.get("YOUTUBE_GOOGLE_CLIENT_SECRET")?.trim();
    if (!clientId || !clientSecret) throw new Error("YouTube OAuth credentials are not configured.");
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
    });
    const token = await tokenRes.json();
    if (!tokenRes.ok || !token.access_token) {
      console.error("YouTube token refresh failed:", token.error || tokenRes.status);
      return reply({ ok: false, error: "Google could not refresh the YouTube connection. Reconnect the account.", stage: "token_refresh" }, 401);
    }
    const access = token.access_token as string;
    const tokenDiagnostics = { refresh_succeeded: true, access_token_expires_at: new Date(Date.now() + Number(token.expires_in || 3600) * 1000).toISOString(), granted_scopes: typeof token.scope === "string" ? token.scope.split(" ").filter(Boolean) : null, refresh_token_expiry: "not_exposed_by_google" };
    const google = async (url: string) => {
      const r = await fetch(url, { headers: { Authorization: "Bearer " + access } });
      const j = await r.json().catch(() => ({}));
      return { ok: r.ok, status: r.status, data: j };
    };
    const channelUrl = new URL("https://www.googleapis.com/youtube/v3/channels");
    channelUrl.search = new URLSearchParams({ part: "snippet,statistics,contentDetails,brandingSettings", id: CHANNEL_ID }).toString();
    const channelResult = await google(channelUrl.toString());
    if (!channelResult.ok) return reply({ ok: false, stage: "channel", error: channelResult.data.error?.message || "YouTube Data API channel lookup failed.", google_status: channelResult.status }, 502);
    const channel = channelResult.data.items?.[0];
    if (!channel) return reply({ ok: false, stage: "channel", error: "The configured ProCalculation channel was not returned for this Google account." }, 404);

    const reports: Record<string, unknown> = {};
    const runReport = async (key: string, dimensions: string, metrics: string, extra: Record<string,string> = {}) => {
      const request = async (metricList: string) => {
        const u = new URL("https://youtubeanalytics.googleapis.com/v2/reports");
        const params: Record<string,string> = { ids: "channel==MINE", startDate: start, endDate: end, metrics: metricList, ...(dimensions ? { dimensions } : {}), ...extra };
        for (const [k,v] of Object.entries(params)) u.searchParams.set(k,v);
        return await google(u.toString());
      };
      const result = await request(metrics);
      if (result.ok) {
        reports[key] = { ok: true, partial: false, columnHeaders: result.data.columnHeaders || [], rows: result.data.rows || [], rowCount: (result.data.rows || []).length, metric_coverage: { successful: metrics.split(",").length, requested: metrics.split(",").length } };
        return;
      }
      // A single unsupported metric/dimension combination can reject an entire
      // multi-metric YouTube report. Retry each metric separately so valid
      // metrics are retained rather than losing the complete report.
      const metricNames = metrics.split(",").map(x => x.trim()).filter(Boolean);
      if (metricNames.length <= 1) {
        reports[key] = { ok: false, error: result.data.error?.message || "YouTube Analytics report unavailable.", status: result.status, rows: [], metric_coverage: { successful: 0, requested: metricNames.length } };
        return;
      }
      const dimCount = dimensions ? dimensions.split(",").length : 0;
      const merged = new Map<string, { dimensions: unknown[], metrics: Record<string, unknown> }>();
      const successfulMetrics: string[] = [];
      const failures: string[] = [];
      let dimensionHeaders: any[] = [];
      for (const metric of metricNames) {
        const single = await request(metric);
        if (!single.ok) { failures.push(metric + ": " + (single.data.error?.message || "unavailable")); continue; }
        successfulMetrics.push(metric);
        const headers = single.data.columnHeaders || [];
        if (!dimensionHeaders.length) dimensionHeaders = headers.slice(0, dimCount);
        for (const row of single.data.rows || []) {
          const dims = row.slice(0, dimCount);
          const keyValue = JSON.stringify(dims);
          const item = merged.get(keyValue) || { dimensions: dims, metrics: {} };
          const metricHeader = headers[dimCount]?.name || metric;
          item.metrics[metricHeader] = row[dimCount];
          merged.set(keyValue, item);
        }
      }
      if (!successfulMetrics.length) {
        reports[key] = { ok: false, error: failures.join(" | ") || result.data.error?.message || "YouTube Analytics report unavailable.", status: result.status, rows: [], metric_coverage: { successful: 0, requested: metricNames.length }, metric_errors: failures };
        return;
      }
      const metricHeaders = successfulMetrics.map(name => ({ name, columnType: "METRIC", dataType: "INTEGER" }));
      const rows = Array.from(merged.values()).map(item => [...item.dimensions, ...successfulMetrics.map(name => item.metrics[name] ?? null)]);
      reports[key] = { ok: true, partial: failures.length > 0, columnHeaders: [...dimensionHeaders, ...metricHeaders], rows, rowCount: rows.length, metric_coverage: { successful: successfulMetrics.length, requested: metricNames.length }, metric_errors: failures };
    };
    await Promise.all([
      runReport("daily", "day", "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,subscribersLost,likes,comments,shares"),
      runReport("videos", "video", "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,subscribersLost,likes,comments,shares", { sort: "-views", maxResults: "200" }),
      runReport("trafficSources", "insightTrafficSourceType", "views,estimatedMinutesWatched", { sort: "-views", maxResults: "25" }),
      runReport("countries", "country", "views,estimatedMinutesWatched", { sort: "-views", maxResults: "25" }),
      runReport("devices", "deviceType", "views,estimatedMinutesWatched", { sort: "-views" }),
      runReport("demographics", "ageGroup,gender", "viewerPercentage"),
      // This optional audience segmentation report currently returns
      // INTERNAL_ERROR from YouTube for this channel, including filtered fallbacks.
      // Keep it visible as unavailable without retrying it or failing core analytics.
      Promise.resolve().then(() => {
        reports.subscribedStatus = {
          ok: false,
          optional: true,
          error: "Optional audience segmentation is not currently returned by YouTube Analytics for this channel (API internal error). Other reports are unaffected.",
          rows: [],
        };
      }),
    ]);

    const uploadsId = channel.contentDetails?.relatedPlaylists?.uploads;
    const videoReport = reports.videos as any;
    const videoHeaders = videoReport?.columnHeaders || [];
    const videoRows = videoReport?.rows || [];
    const videoIdIndex = videoHeaders.findIndex((header: any) => header.name === "video");
    const periodVideoIds = videoIdIndex >= 0
      ? [...new Set(videoRows.map((row: any[]) => String(row[videoIdIndex] || "")).filter(Boolean))]
      : [];

    // Build the content inventory from the channel's uploads playlist, not only
    // from the Analytics "video" dimension. YouTube omits videos with no views
    // from that report, even when those videos were published in the selected
    // period. Keep metadata inventory separate from performance measurements.
    const publishedPeriodVideoIds: string[] = [];
    let playlistError: string | null = null;
    if (!uploadsId) {
      playlistError = "The channel uploads playlist is unavailable.";
    } else {
      let pageToken: string | undefined;
      for (let page = 0; page < 20; page++) {
        const playlistUrl = new URL("https://www.googleapis.com/youtube/v3/playlistItems");
        const params: Record<string, string> = {
          part: "snippet,contentDetails",
          playlistId: uploadsId,
          maxResults: "50",
        };
        if (pageToken) params.pageToken = pageToken;
        playlistUrl.search = new URLSearchParams(params).toString();
        const playlistResult = await google(playlistUrl.toString());
        if (!playlistResult.ok) {
          playlistError = playlistResult.data.error?.message || "YouTube uploads playlist could not be retrieved.";
          break;
        }
        const items = playlistResult.data.items || [];
        for (const item of items) {
          const videoId = String(item.contentDetails?.videoId || item.snippet?.resourceId?.videoId || "");
          const publishedAt = String(item.contentDetails?.videoPublishedAt || item.snippet?.publishedAt || "");
          const publishedDate = publishedAt.slice(0, 10);
          if (videoId && publishedDate >= start && publishedDate <= end) publishedPeriodVideoIds.push(videoId);
        }
        pageToken = playlistResult.data.nextPageToken || undefined;
        if (!pageToken || items.length === 0) break;
      }
    }

    // Include videos with selected-period activity plus all videos published
    // during the selected period, including videos with zero recorded views.
    const selectedVideoIds = [...new Set([...periodVideoIds, ...publishedPeriodVideoIds])];
    let videos: Record<string, unknown>[] = [];
    if (selectedVideoIds.length) {
      const batches: string[][] = [];
      for (let i = 0; i < selectedVideoIds.length; i += 50) batches.push(selectedVideoIds.slice(i, i + 50));
      const metadataResults = await Promise.all(batches.map(async (ids) => {
        const videoUrl = new URL("https://www.googleapis.com/youtube/v3/videos");
        videoUrl.search = new URLSearchParams({ part: "snippet,statistics,contentDetails", id: ids.join(",") }).toString();
        return await google(videoUrl.toString());
      }));
      const failed = metadataResults.find((result) => !result.ok);
      if (failed) playlistError = playlistError || failed.data.error?.message || "Video metadata unavailable.";
      videos = metadataResults.flatMap((result) => result.ok ? (result.data.items || []).map((v: any) => ({
        id: v.id, title: v.snippet?.title || "", description: v.snippet?.description || "",
        publishedAt: v.snippet?.publishedAt || null, thumbnail: v.snippet?.thumbnails?.medium?.url || v.snippet?.thumbnails?.default?.url || null,
        url: "https://www.youtube.com/watch?v=" + v.id, duration: v.contentDetails?.duration || null,
        definition: v.contentDetails?.definition || null, caption: v.contentDetails?.caption || null,
        publicStatistics: { viewCount: v.statistics?.viewCount ?? null, likeCount: v.statistics?.likeCount ?? null, commentCount: v.statistics?.commentCount ?? null },
      })) : []);
    }

    const videoMetricMap: Record<string, Record<string, number | string>> = {};
    for (const row of videoRows) {
      const item: Record<string, number | string> = {};
      videoHeaders.forEach((header: any, i: number) => { item[header.name] = row[i]; });
      const id = String(item.video || "");
      if (id) videoMetricMap[id] = item;
    }
    videos = videos.map(v => ({ ...v, analytics: videoMetricMap[String(v.id)] || null }));
    const coreReportKeys = ["daily", "videos", "trafficSources", "countries", "devices"];
    const successes = coreReportKeys.filter((key) => (reports[key] as any)?.ok).length;
    return reply({
      ok: successes > 0, connected: true, primary_report_ok: (reports.daily as any)?.ok === true, data_available: ((reports.daily as any)?.rows || []).length > 0, token_diagnostics: tokenDiagnostics, source: "YouTube Analytics API v2 + YouTube Data API v3",
      channel: { id: channel.id, title: channel.snippet?.title || "ProCalculation", description: channel.snippet?.description || "", customUrl: channel.snippet?.customUrl || null, publishedAt: channel.snippet?.publishedAt || null, thumbnails: channel.snippet?.thumbnails || {}, country: channel.snippet?.country || null, statistics: channel.statistics || {}, uploadsPlaylistId: uploadsId || null },
      period: { since: start, until: end, days }, reports,
      audience: { demographics: reports.demographics, activity: { ok: false, unavailable: true, reason: "YouTube Analytics API does not provide follower online-hour/day activity for channel audiences." } },
      content: { ok: !playlistError, videos, returned: videos.length, error: playlistError, analytics_available: videoReport?.ok === true, analytics_error: videoReport?.ok === true ? null : (videoReport?.error || "Selected-period per-video analytics were not returned.") },
      availableReports: successes, requestedReports: coreReportKeys.length,
      notes: ["Analytics API values are reported exactly as returned by YouTube.", "Some metrics and dimensions may be unavailable for this channel, date range, or reporting combination; those report errors are preserved.", "Public Data API lifetime statistics are shown separately from selected-period YouTube Analytics."],
      read_only: true, fetched_at: new Date().toISOString(),
    });
  } catch (error) {
    console.error("youtube-analytics:", error instanceof Error ? error.message : "Unexpected error");
    return reply({ ok: false, error: error instanceof Error ? error.message : "Unexpected YouTube Analytics error.", read_only: true }, 500);
  }
});