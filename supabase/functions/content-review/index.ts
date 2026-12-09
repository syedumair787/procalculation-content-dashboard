import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function googleToken() {
  const clientId = Deno.env.get("GOOGLE_CLIENT_ID");
  const clientSecret = Deno.env.get("GOOGLE_CLIENT_SECRET");
  const refreshToken = Deno.env.get("GOOGLE_REFRESH_TOKEN");
  if (!clientId || !clientSecret || !refreshToken) throw new Error("Google OAuth secrets are not configured.");
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error("Google token refresh failed: " + (data.error_description || data.error || response.status));
  return data.access_token as string;
}
async function gapi(url: string, token: string, method = "GET", body?: unknown) {
  const response = await fetch(url, {
    method, headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const raw = await response.text();
  let data: any = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { raw }; }
  if (!response.ok) throw new Error("Google API " + method + " failed (" + response.status + "): " + (data.error?.message || raw));
  return data;
}
const enc = (v: string) => encodeURIComponent(v);
const driveFile = (id: string, fields: string, token: string) =>
  gapi("https://www.googleapis.com/drive/v3/files/" + enc(id) + "?fields=" + enc(fields), token);
async function findChild(parent: string, name: string, token: string) {
  const q = "'" + parent.replace(/'/g, "\\'") + "' in parents and name='" + name.replace(/'/g, "\\'") + "' and mimeType='application/vnd.google-apps.folder' and trashed=false";
  const data = await gapi("https://www.googleapis.com/drive/v3/files?q=" + enc(q) + "&pageSize=100&fields=" + enc("files(id,name,parents)"), token);
  const found = data.files || [];
  if (found.length > 1) throw new Error("Duplicate folders named " + name + " found under the same parent; no files were moved.");
  return found.length ? found[0].id as string : "";
}
async function ensureChild(parent: string, name: string, token: string) {
  const existing = await findChild(parent, name, token);
  if (existing) return existing;
  const made = await gapi("https://www.googleapis.com/drive/v3/files?fields=id,name,parents", token, "POST", { name, mimeType: "application/vnd.google-apps.folder", parents: [parent] });
  return made.id as string;
}
async function listChildren(parent: string, name: string, token: string) {
  const found = await findChild(parent, name, token);
  if (!found) throw new Error("Expected exactly one folder named " + name + " under its parent; found 0. No files were moved.");
  return found;
}
const platformFolder: Record<string, string> = {
  "YOUTUBE": "SHORTS",
  "INSTAGRAM_REELS": "REELS",
  "INSTAGRAM_CAROUSELS": "CAROUSELS_AND_IMAGES",
  "INSTAGRAM_IMAGES": "CAROUSELS_AND_IMAGES",
  "FACEBOOK_IMAGES": "TEXT_AND_IMAGES",
  "FACEBOOK_TEXT": "TEXT_AND_IMAGES",
  "FACEBOOK_VIDEOS": "VIDEOS",
  "LINKEDIN_POSTS": "PROFESSIONAL_POSTS",
  "LINKEDIN_IMAGES": "IMAGES",
  "LINKEDIN_VIDEOS": "VIDEOS",
};
function targetPath(platform: string, mediaType: string) {
  const p = platform.trim().toUpperCase();
  const m = mediaType.trim().toUpperCase();
  if (p === "YOUTUBE") return ["YOUTUBE", "SHORTS"];
  if (p === "INSTAGRAM") return ["INSTAGRAM", m.includes("CAROUSEL") || m.includes("IMAGE") ? "CAROUSELS_AND_IMAGES" : "REELS"];
  if (p === "FACEBOOK") return ["FACEBOOK", m.includes("VIDEO") ? "VIDEOS" : "TEXT_AND_IMAGES"];
  if (p === "LINKEDIN") return ["LINKEDIN", m.includes("VIDEO") ? "VIDEOS" : m.includes("IMAGE") ? "IMAGES" : "PROFESSIONAL_POSTS"];
  if (p === "TIKTOK") return ["TIKTOK", m.includes("IMAGE") ? "IMAGES" : "VIDEOS"];
  throw new Error("Unsupported platform: " + platform);
}
function getCol(headers: string[], name: string, fallback: number) {
  const i = headers.findIndex((v) => String(v || "").trim().toLowerCase() === name.toLowerCase());
  return i >= 0 ? i : fallback;
}
function extractId(link: string) {
  const m = String(link || "").match(/(?:\/d\/|[?&]id=)([A-Za-z0-9_-]{10,})/);
  return m ? m[1] : "";
}
async function getSheet(token: string, spreadsheetId: string) {
  return await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) + "/values/Posts!A1:N", token);
}
async function updateStatus(token: string, spreadsheetId: string, rowNumber: number, status: string, columnIndex: number) {
  let n = columnIndex + 1, col = "";
  while (n > 0) { const rem = (n - 1) % 26; col = String.fromCharCode(65 + rem) + col; n = Math.floor((n - 1) / 26); }
  await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) +
    "/values/Posts!" + col + rowNumber + ":" + col + rowNumber + "?valueInputOption=RAW",
    token, "PUT", { values: [[status]] });
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);
  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "list").toLowerCase();
    let profile: any = null;
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const workerSecret = req.headers.get("x-worker-secret") || "";
    if (jwt) {
      const { data: userData, error: userError } = await admin.auth.getUser(jwt);
      if (userError || !userData.user) return reply({ error: "Invalid or expired session" }, 401);
      const { data, error: profileError } = await admin.from("profiles").select("id,role,status").eq("id", userData.user.id).maybeSingle();
      if (profileError || !data || data.status !== "approved" || !["member", "super_admin"].includes(data.role))
        return reply({ error: "Approved member or Super Admin access required" }, 403);
      profile = data;
    } else if (workerSecret) {
      const { data: valid, error } = await admin.rpc("verify_procal_queue_worker_key", { p_key: workerSecret });
      if (error || valid !== true) return reply({ error: "Invalid internal worker authorization" }, 401);
      profile = { role: "super_admin", status: "approved" };
    } else return reply({ error: "Sign-in required" }, 401);

    const stagingId = Deno.env.get("GOOGLE_DRIVE_STAGING_FOLDER_ID");
    const spreadsheetId = Deno.env.get("GOOGLE_SPREADSHEET_ID") || "1dulZD6bD1oEnZmAslbOt5VJlZ5zuX5V9TQT_2sNlUjg";
    if (!stagingId) throw new Error("GOOGLE_DRIVE_STAGING_FOLDER_ID is not configured.");
    const token = await googleToken();
    const folder = await driveFile(stagingId, "id,name,mimeType,trashed,parents", token);
    if (folder.mimeType !== "application/vnd.google-apps.folder" || folder.trashed) throw new Error("Staging folder is not active.");
    const tiktokStagingId = await findChild(stagingId, "TIKTOK", token);
    if (action === "ensure_tiktok_folders") {
      if (profile.role !== "super_admin") return reply({ error: "Only Super Admin can set up platform folders." }, 403);
      const parent = (folder.parents || [])[0];
      if (!parent) throw new Error("Cannot resolve the parent of 00_REVIEW_STAGING.");
      const stagingTikTok = tiktokStagingId || await ensureChild(stagingId, "TIKTOK", token);
      const queueRoot = await listChildren(parent, "05_PUBLISHING_QUEUE", token);
      const queueTikTok = await ensureChild(queueRoot, "TIKTOK", token);
      const queueImages = await ensureChild(queueTikTok, "IMAGES", token);
      const queueVideos = await ensureChild(queueTikTok, "VIDEOS", token);
      return reply({ ok: true, folders: { staging_tiktok: stagingTikTok, queue_tiktok: queueTikTok, queue_tiktok_images: queueImages, queue_tiktok_videos: queueVideos }, message: "TikTok staging and publishing folders are ready." });
    }
    if (action === "repair_video_pairs") {
      if (profile.role !== "super_admin") return reply({ error: "Only Super Admin can repair video staging." }, 403);
      const pairs = [
        { base: "PROC_CALC_AVATAR_PROMO_01_VIDEO", fileId: "1qSKYPuR9i2t752rC-93fegIYbiGedVWu" },
        { base: "PROC_CALC_AVATAR_PROMO_02_VIDEO", fileId: "1urBCYlp0nSdltjyFtD7eqrlCCFVEpAEZ" },
        { base: "PROC_CALC_AVATAR_PROMO_03_VIDEO", fileId: "1wBOG6fwpAr1-tYle_Cxj5O7j0vzlrHmY" },
      ];
      const sheet = await getSheet(token, spreadsheetId);
      const values: string[][] = sheet.values || [];
      const h = values[0] || [];
      const idCol = getCol(h, "Post #", 0), platformCol = getCol(h, "Platform", 1), typeCol = getCol(h, "Media Type", 7), linkCol = getCol(h, "Drive Media Link", 8), filesCol = getCol(h, "Media File IDs", 10);
      const result = [];
      for (const pair of pairs) {
        const yId = pair.base + "-YOUTUBE", iId = pair.base + "-INSTAGRAM";
        const yIndex = values.findIndex((row, i) => i > 0 && String(row[idCol] || "") === yId);
        const iIndex = values.findIndex((row, i) => i > 0 && String(row[idCol] || "") === iId);
        if (yIndex < 1 || iIndex < 1) throw new Error("Missing paired YouTube/Instagram sheet rows for " + pair.base);
        if (!String(values[yIndex][typeCol] || "").toUpperCase().includes("VIDEO") || !String(values[iIndex][typeCol] || "").toUpperCase().includes("VIDEO")) throw new Error("Paired rows are not both video posts: " + pair.base);
        const original = await driveFile(pair.fileId, "id,name,mimeType,size,parents,trashed,appProperties", token);
        if (original.mimeType !== "video/mp4") throw new Error("Expected MP4 for " + pair.base + ", found " + original.mimeType);
        if (original.trashed) await gapi("https://www.googleapis.com/drive/v3/files/" + enc(pair.fileId), token, "PATCH", { trashed: false });
        const refreshed = await driveFile(pair.fileId, "id,name,mimeType,size,parents,trashed,appProperties", token);
        if (!(refreshed.parents || []).includes(stagingId)) throw new Error("Original MP4 is not in 00_REVIEW_STAGING: " + refreshed.name);
        await gapi("https://www.googleapis.com/drive/v3/files/" + enc(pair.fileId), token, "PATCH", { appProperties: { ...(refreshed.appProperties || {}), post_id: iId, platform: "Instagram", media_type: "Video" } });
        const copy = await gapi("https://www.googleapis.com/drive/v3/files/" + enc(pair.fileId) + "/copy?fields=" + enc("id,name,mimeType,parents,webViewLink,appProperties"), token, "POST", {
          name: pair.base + "-YOUTUBE.mp4",
          parents: [stagingId],
          appProperties: { post_id: yId, platform: "YouTube", media_type: "Video", source_asset_id: pair.fileId },
        });
        const copyLink = copy.webViewLink || "https://drive.google.com/file/d/" + copy.id + "/view";
        await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) + "/values/Posts!K" + (yIndex + 1) + "?valueInputOption=RAW", token, "PUT", { values: [[copy.id]] });
        await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) + "/values/Posts!I" + (yIndex + 1) + "?valueInputOption=RAW", token, "PUT", { values: [[copyLink]] });
        result.push({ video: pair.base, restored_original: pair.fileId, instagram_file_id: pair.fileId, youtube_copy_id: copy.id, youtube_file_name: copy.name, youtube_sheet_row: yIndex + 1 });
      }
      return reply({ ok: true, repaired: result.length, videos: result, message: "All three shared source videos are restored in review staging; each Instagram row retains the original MP4 and each YouTube row now has its own identical MP4 copy, correctly linked for independent review and approval." });
    }
    if (action === "inspect_video_assets") {
      if (profile.role !== "super_admin") return reply({ error: "Super Admin required." }, 403);
      const ids = ["1qSKYPuR9i2t752rC-93fegIYbiGedVWu","1urBCYlp0nSdltjyFtD7eqrlCCFVEpAEZ","1wBOG6fwpAr1-tYle_Cxj5O7j0vzlrHmY"];
      const inspected = [];
      for (const id of ids) {
        try {
          const f = await driveFile(id, "id,name,mimeType,size,parents,trashed,webViewLink,appProperties", token);
          inspected.push({ id: f.id, name: f.name, mimeType: f.mimeType, size: f.size, parents: f.parents, trashed: f.trashed, appProperties: f.appProperties || {} });
        } catch (e) { inspected.push({ id, error: String(e) }); }
      }
      return reply({ staging_folder_id: stagingId, assets: inspected });
    }
    if (action === "preview") {
      if (profile.role !== "super_admin") return reply({ error: "Only the Super Admin can preview staged media." }, 403);
      const fileId = String(body.file_id || "").trim();
      if (!/^[A-Za-z0-9_-]{10,}$/.test(fileId)) return reply({ error: "A valid Drive file ID is required." }, 400);
      const meta = await driveFile(fileId, "id,name,mimeType,parents,trashed,size", token);
      if (meta.trashed || !((meta.parents || []).includes(stagingId) || (tiktokStagingId && (meta.parents || []).includes(tiktokStagingId)))) return reply({ error: "File is not in the review staging folder." }, 404);
      if (!String(meta.mimeType || "").startsWith("image/")) return reply({ error: "Only image files can be previewed." }, 415);
      if (Number(meta.size || 0) > 8 * 1024 * 1024) return reply({ error: "Image is too large for inline preview (8 MB limit)." }, 413);
      const mediaResponse = await fetch("https://www.googleapis.com/drive/v3/files/" + enc(fileId) + "?alt=media", { headers: { Authorization: "Bearer " + token } });
      if (!mediaResponse.ok) throw new Error("Could not retrieve image preview from Drive (" + mediaResponse.status + ").");
      const bytes = new Uint8Array(await mediaResponse.arrayBuffer());
      if (bytes.length > 8 * 1024 * 1024) return reply({ error: "Image is too large for inline preview (8 MB limit)." }, 413);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
      const base64 = btoa(binary);
      return reply({ ok: true, file_id: fileId, mime_type: meta.mimeType, data_url: "data:" + meta.mimeType + ";base64," + base64 });
    }
    const sheet = await getSheet(token, spreadsheetId);
    const rows: string[][] = sheet.values || [];
    const headers = rows[0] || [];
    const idx = {
      id: getCol(headers, "Post #", 0), platform: getCol(headers, "Platform", 1),
      title: getCol(headers, "Post Title", 2), caption: getCol(headers, "Caption", 3),
      hashtags: getCol(headers, "Hashtags", 4), date: getCol(headers, "Schedule Date", 5),
      time: getCol(headers, "Schedule Time", 6), type: getCol(headers, "Media Type", 7),
      link: getCol(headers, "Drive Media Link", 8), status: getCol(headers, "Status", 9),
      files: getCol(headers, "Media File IDs", 10), week: getCol(headers, "Week ID", 11),
      rejection: getCol(headers, "Rejection Reason", 12),
    };
    const expectedHeaders = ["Post #","Platform","Post Title","Caption","Hashtags","Schedule Date","Schedule Time","Media Type","Drive Media Link","Status","Media File IDs","Week ID","Rejection Reason"];
    if (expectedHeaders.some((name, i) => String(headers[i] || "").trim() !== name)) {
      return reply({ error: "Posts worksheet schema mismatch. Expected the existing 13 headers A:M; no sheet changes were made.", expected_headers: expectedHeaders, actual_headers: headers }, 409);
    }
    const queueTimestampHeader = String(headers[13] || "").trim();
    if (queueTimestampHeader && queueTimestampHeader !== "Queue Moved At") {
      return reply({ error: "Column N is already in use; expected Queue Moved At. No sheet changes were made.", actual_column_n: queueTimestampHeader }, 409);
    }
    if (!queueTimestampHeader) {
      await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) + "/values/Posts!N1?valueInputOption=RAW", token, "PUT", { values: [["Queue Moved At"]] });
    }
    if (action === "remove_selected") {
      if (profile.role !== "super_admin") return reply({ error: "Only Super Admin can remove posts." }, 403);
      const requested = Array.isArray(body.post_ids) ? body.post_ids.map((x: unknown) => String(x)) : [];
      const allowed = new Set(["PC-CHATGPT-20261207-FB-001", "PC-FACEBOOK-20261207120455-f9b33efa"]);
      if (requested.length !== 2 || requested.some((id: string) => !allowed.has(id)) || new Set(requested).size !== 2)
        return reply({ error: "Removal is restricted to the two explicitly identified Facebook posts." }, 400);
      const sheet = await getSheet(token, spreadsheetId);
      const rows: string[][] = sheet.values || [];
      const headers = rows[0] || [];
      const idCol = getCol(headers, "Post #", 0), platformCol = getCol(headers, "Platform", 1), statusCol = getCol(headers, "Status", 9), filesCol = getCol(headers, "Media File IDs", 10), linkCol = getCol(headers, "Drive Media Link", 8);
      const targets = requested.map(postId => {
        const rowIndex = rows.findIndex((r, i) => i > 0 && String(r[idCol] || "").trim() === postId);
        if (rowIndex < 1) throw new Error("Post not found in sheet: " + postId);
        const row = rows[rowIndex];
        if (String(row[platformCol] || "").toUpperCase() !== "FACEBOOK") throw new Error("Safety check: not a Facebook post: " + postId);
        if (!["DRAFT", "PENDING", "REJECTED"].includes(String(row[statusCol] || "DRAFT").toUpperCase())) throw new Error("Safety check: post is not an unapproved draft: " + postId);
        const ids = String(row[filesCol] || "").split(",").map(x => x.trim()).filter(Boolean);
        const linked = extractId(row[linkCol] || "");
        if (linked && !ids.includes(linked)) ids.push(linked);
        if (!ids.length) throw new Error("No media IDs recorded for " + postId);
        return { postId, rowNumber: rowIndex + 1, ids };
      });
      const allFiles: any[] = [];
      for (const target of targets) for (const fileId of target.ids) {
        const file = await driveFile(fileId, "id,name,mimeType,parents,trashed,appProperties", token);
        if (file.trashed) continue;
        if (!(file.parents || []).includes(stagingId)) throw new Error("Safety check: file is not in the staging folder: " + file.name);
        if (file.appProperties?.post_id && file.appProperties.post_id !== target.postId) throw new Error("Safety check: file belongs to another post: " + file.name);
        allFiles.push(file);
      }
      for (const file of allFiles) await gapi("https://www.googleapis.com/drive/v3/files/" + enc(file.id), token, "PATCH", { trashed: true });
      const meta = await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) + "?fields=" + enc("sheets.properties(sheetId,title)"), token);
      const postsSheet = (meta.sheets || []).find((s: any) => s.properties?.title === "Posts");
      if (!postsSheet) throw new Error("Posts sheet tab not found.");
      const rowDeletes = targets.map(t => ({ deleteDimension: { range: { sheetId: postsSheet.properties.sheetId, dimension: "ROWS", startIndex: t.rowNumber - 1, endIndex: t.rowNumber } } }))
        .sort((a,b) => b.deleteDimension.range.startIndex - a.deleteDimension.range.startIndex);
      await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) + ":batchUpdate", token, "POST", { requests: rowDeletes });
      const queueIds = targets.map(t => t.postId);
      const { data: qrows } = await admin.from("social_content_handoff_queue").select("id,spreadsheet_post_id").in("spreadsheet_post_id", queueIds);
      if (qrows?.length) await admin.from("social_content_handoff_queue").delete().in("id", qrows.map((x: any) => x.id));
      return reply({ ok: true, removed_posts: requested, drive_files_trashed: allFiles.map(f => ({id:f.id,name:f.name})), sheet_rows_removed: targets.length, message: "Only the two specified Facebook drafts were removed from the staging view; their Drive media was moved to trash." });
    }
    if (action === "create_test") {
      if (profile.role !== "super_admin") return reply({ error: "Only the Super Admin can create a test package." }, 403);
      const existing = rows.find((r, i) => i > 0 && String(r[0] || "").startsWith("SYSTEM-TEST-"));
      if (existing) return reply({ ok: true, already_exists: true, post_id: existing[0], message: "A system test post already exists. Refresh the review queue to view it." });
      if (headers.length < 11 || String(headers[10] || "").trim().toLowerCase() !== "media file ids") {
        await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) + "/values/Posts!K1?valueInputOption=RAW", token, "PUT", { values: [["Media File IDs"]] });
      }
      const postId = "SYSTEM-TEST-" + new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
      const pngBytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lS8AAAAASUVORK5CYII="), c => c.charCodeAt(0));
      const metadata = { name: postId + "-DO-NOT-PUBLISH.png", mimeType: "image/png", parents: [stagingId], appProperties: { post_id: postId, platform: "Instagram", test: "true" } };
      const form = new FormData();
      form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
      form.append("file", new Blob([pngBytes], { type: "image/png" }), metadata.name);
      const upload = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,parents,webViewLink,appProperties", { method: "POST", headers: { Authorization: "Bearer " + token }, body: form });
      const uploaded = await upload.json();
      if (!upload.ok) throw new Error("Could not create test media in staging: " + (uploaded.error?.message || upload.status));
      const values = [[postId, "Instagram", "SYSTEM TEST — DO NOT PUBLISH", "This is a controlled ProCalculation approval workflow test. Do not publish.", "#SYSTEMTEST #DONTpublish", "", "", "IMAGE", uploaded.webViewLink || ("https://drive.google.com/file/d/" + uploaded.id + "/view"), "DRAFT", uploaded.id, "", ""]];
      await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) + "/values/Posts!A:M:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS", token, "POST", { values });
      return reply({ ok: true, post_id: postId, file_id: uploaded.id, message: "Created a labelled system test post and PNG in review staging. Refresh the review queue." });
    }
    if (action === "retention_preview") {
      if (profile.role !== "super_admin") return reply({ error: "Only the Super Admin can inspect retention cleanup." }, 403);
      const groups = new Map<string, { rows: number; terminal: boolean; statuses: string[] }>();
      for (let n = 1; n < rows.length; n++) {
        const row = rows[n] || [];
        const weekId = String(row[idx.week] || "").trim();
        if (!/^WEEK-\d{4,}$/.test(weekId)) continue;
        const status = String(row[idx.status] || "DRAFT").toUpperCase();
        const group = groups.get(weekId) || { rows: 0, terminal: true, statuses: [] };
        group.rows++;
        group.statuses.push(status);
        if (status !== "APPROVED") group.terminal = false;
        groups.set(weekId, group);
      }
      const eligible = Array.from(groups.entries()).filter(([,g]) => g.terminal)
        .sort((a,b) => Number(a[0].slice(5)) - Number(b[0].slice(5)));
      const expired = eligible.slice(0, Math.max(0, eligible.length - 2)).map(([week_id, g]) => ({ week_id, rows: g.rows, statuses: g.statuses }));
      return reply({ ok: true, eligible_batches: eligible.map(([week_id,g]) => ({week_id,rows:g.rows})), batches_to_remove: expired, delete_performed: false, message: "Preview only. No Drive files were changed or deleted." });
    }
    if (action === "list") {
      const stagingQuery = tiktokStagingId ? "'" + stagingId + "' in parents or '" + tiktokStagingId + "' in parents" : "'" + stagingId + "' in parents";
      const driveData = await gapi("https://www.googleapis.com/drive/v3/files?q=" + enc("(" + stagingQuery + ") and trashed=false") +
        "&pageSize=1000&orderBy=createdTime desc&fields=" + enc("files(id,name,mimeType,size,createdTime,modifiedTime,webViewLink,thumbnailLink,appProperties,parents),nextPageToken"), token);
      const posts = new Map<string, any>();
      for (let n = 1; n < rows.length; n++) {
        const row = rows[n] || [];
        const postId = row[idx.id] || "";
        if (!postId) continue;
        const ids = String(row[idx.files] || "").split(",").map((x) => x.trim()).filter(Boolean);
        const primary = extractId(row[idx.link] || "");
        if (primary && !ids.includes(primary)) ids.push(primary);
        posts.set(postId, {
          post_id: postId, platform: row[idx.platform] || "", title: row[idx.title] || "",
          caption: row[idx.caption] || "", hashtags: row[idx.hashtags] || "",
          schedule_date: row[idx.date] || "", schedule_time: row[idx.time] || "",
          media_type: row[idx.type] || "", status: row[idx.status] || "DRAFT", week_id: row[idx.week] || "",
          sheet_row: n + 1, file_ids: ids, media: [],
        });
      }
      const byId = new Map<string, any[]>();
      for (const p of posts.values()) for (const id of p.file_ids) {
        if (!byId.has(id)) byId.set(id, []);
        byId.get(id)!.push(p);
      }
      for (const file of driveData.files || []) {
        const targets = byId.get(file.id) || [];
        const props = file.appProperties || {};
        const fallback = targets.length ? targets : (props.post_id && posts.has(props.post_id) ? [posts.get(props.post_id)] : []);
        if (fallback.length) {
          for (const target of fallback) {
            const item = {
              file_id: file.id, name: file.name, mime_type: file.mimeType, size: file.size || "",
              created_time: file.createdTime || "", web_view_link: file.webViewLink || "https://drive.google.com/file/d/" + file.id + "/view",
              preview_link: "https://drive.google.com/file/d/" + file.id + "/preview",
              thumbnail_link: file.thumbnailLink || "", post_id: target.post_id,
              platform: target.platform, week_id: target.week_id, title: target.title,
              caption: target.caption, schedule_date: target.schedule_date,
              schedule_time: target.schedule_time, media_type: target.media_type,
              status: target.status, linked_to_sheet: true,
            };
            target.media.push(item);
            target.file_ids = Array.from(new Set([...target.file_ids, file.id]));
          }
        } else {
          const item = {
            file_id: file.id, name: file.name, mime_type: file.mimeType, size: file.size || "",
            created_time: file.createdTime || "", web_view_link: file.webViewLink || "https://drive.google.com/file/d/" + file.id + "/view",
            preview_link: "https://drive.google.com/file/d/" + file.id + "/preview",
            thumbnail_link: file.thumbnailLink || "", post_id: props.post_id || "",
            platform: props.platform || "", week_id: props.week_id || "", title: file.name,
            caption: "", schedule_date: "", schedule_time: "", media_type: "",
            status: "UNLINKED", linked_to_sheet: false,
          };
          posts.set("orphan:" + file.id, { post_id: "orphan:" + file.id, platform: "", title: file.name, caption: "", status: "UNLINKED", media: [item], file_ids: [file.id], sheet_row: 0 });
        }
      }
      return reply({ folder: folder.name, count: posts.size, posts: Array.from(posts.values()), items: Array.from(posts.values()).flatMap((p) => p.media), note: "Only assets in the review staging folder are shown. Unlinked assets are read-only." });
    }
    if (action !== "approve" && action !== "reject") return reply({ error: "Unsupported action. Use list, approve, or reject." }, 400);
    const postId = String(body.post_id || "").trim();
    if (!postId || postId.startsWith("orphan:")) return reply({ error: "A valid post_id is required." }, 400);
    const rowIndex = rows.findIndex((r, i) => i > 0 && String(r[idx.id] || "").trim() === postId);
    if (rowIndex < 1) return reply({ error: "Post was not found in the Posts sheet." }, 404);
    const row = rows[rowIndex] || [];
    let destination = "";
    if (action === "approve") {
      const path = targetPath(row[idx.platform] || "", row[idx.type] || "");
      const parent = (folder.parents || [])[0];
      if (!parent) throw new Error("Cannot resolve the publishing queue parent folder.");
      const queueRoot = await listChildren(parent, "05_PUBLISHING_QUEUE", token);
      const platformRoot = await listChildren(queueRoot, path[0], token);
      destination = await listChildren(platformRoot, path[1], token);
    }
    const currentStatus = String(row[idx.status] || "DRAFT").toUpperCase();
    const weekId = String(row[idx.week] || "").trim();
    // APPROVED is idempotently rechecked below so retries can repair partial handoffs.
    if (action === "reject" && currentStatus === "REJECTED") return reply({ ok: true, post_id: postId, status: "REJECTED", message: "This post is already rejected." });
    if (action === "approve" && !["DRAFT", "PENDING", "APPROVED", "APPROVAL_SYNC_PENDING"].includes(currentStatus))
      return reply({ error: "This post cannot be approved from status " + currentStatus + "." }, 409);
    if (action === "reject" && !["DRAFT", "PENDING", "REJECTION_SYNC_PENDING", "APPROVAL_SYNC_PENDING"].includes(currentStatus))
      return reply({ error: "This post cannot be rejected from status " + currentStatus + "." }, 409);

    const ids = String(row[idx.files] || "").split(",").map((x) => x.trim()).filter(Boolean);
    const primaryId = extractId(row[idx.link] || "");
    if (primaryId && !ids.includes(primaryId)) ids.push(primaryId);
    if (!ids.length) return reply({ error: "No associated Drive file IDs were recorded. No files were changed." }, 409);
    const files = [];
    const sharedSourceIds = new Set<string>();
    for (const id of ids) {
      const references = rows.slice(1).filter((candidate) => {
        const candidateIds = String(candidate[idx.files] || "").split(",").map((x) => x.trim()).filter(Boolean);
        const candidateLink = extractId(candidate[idx.link] || "");
        if (candidateLink && !candidateIds.includes(candidateLink)) candidateIds.push(candidateLink);
        return candidateIds.includes(id);
      }).length;
      if (references > 1) sharedSourceIds.add(id);
    }
    for (const id of ids) {
      const file = await driveFile(id, "id,name,mimeType,parents,trashed,appProperties", token);
      if (file.trashed) continue;
      const parents = file.parents || [];
      if (action === "approve" ? (!parents.includes(stagingId) && !(tiktokStagingId && parents.includes(tiktokStagingId)) && !parents.includes(destination)) : (!parents.includes(stagingId) && !(tiktokStagingId && parents.includes(tiktokStagingId))))
        throw new Error("Safety check stopped: " + file.name + " is outside the permitted review/queue folders.");
      const ownerPost = file.appProperties?.post_id;
      if (file.appProperties?.shared_source === "true") sharedSourceIds.add(id);
      if (ownerPost && ownerPost !== postId && !(action === "approve" && sharedSourceIds.has(id) && parents.includes(stagingId))) {
        throw new Error("Safety check stopped: " + file.name + " belongs to a different post and is not a verified shared staging asset.");
      }
      files.push(file);
    }
    if (!files.length && action === "reject") {
      await updateStatus(token, spreadsheetId, rowIndex + 1, "REJECTED", idx.status);
      return reply({ ok: true, post_id: postId, status: "REJECTED", message: "Rejected. All associated staging assets were already in Drive trash." });
    }
    if (!files.length) return reply({ error: "No active associated files remain. Sheet status was not changed." }, 409);
    if (action === "approve") {
      const path = targetPath(row[idx.platform] || "", row[idx.type] || "");
      const queuedFileIds: string[] = [];
      const queuedLinks: string[] = [];
      const queueEnteredAt = new Date().toISOString();
      for (const file of files) {
        if ((file.parents || []).includes(destination)) {
          const existingEntry = String(file.appProperties?.queue_entered_at || "").trim();
          if (!existingEntry) {
            await gapi("https://www.googleapis.com/drive/v3/files/" + enc(file.id), token, "PATCH", {
              appProperties: { ...(file.appProperties || {}), queue_entered_at: queueEnteredAt },
            });
          }
          queuedFileIds.push(file.id);
          queuedLinks.push("https://drive.google.com/file/d/" + file.id + "/view");
          continue;
        }
        const sourceStagingId = (file.parents || []).includes(tiktokStagingId) ? tiktokStagingId : stagingId;
        if (!(file.parents || []).includes(sourceStagingId)) {
          throw new Error("Safety check stopped: " + file.name + " is not in review staging or its destination.");
        }
        if (sharedSourceIds.has(file.id)) {
          if (file.appProperties?.shared_source !== "true") {
            await gapi("https://www.googleapis.com/drive/v3/files/" + enc(file.id), token, "PATCH", {
              appProperties: { ...(file.appProperties || {}), shared_source: "true" },
            });
          }
          const copyQuery = "'" + destination + "' in parents and trashed=false and appProperties has { key='post_id' and value='" + postId.replace(/'/g, "\\'") + "' } and appProperties has { key='source_asset_id' and value='" + file.id.replace(/'/g, "\\'") + "' }";
          const existingCopies = await gapi("https://www.googleapis.com/drive/v3/files?q=" + enc(copyQuery) + "&pageSize=10&fields=" + enc("files(id,name,mimeType,parents,webViewLink,appProperties)"), token);
          if ((existingCopies.files || []).length > 1) throw new Error("Multiple queue copies already exist for shared asset " + file.id + " and post " + postId + "; manual reconciliation is required.");
          const copied = (existingCopies.files || [])[0] || await gapi("https://www.googleapis.com/drive/v3/files/" + enc(file.id) + "/copy?fields=" + enc("id,name,mimeType,parents,webViewLink,appProperties"), token, "POST", {
            name: file.name,
            parents: [destination],
            appProperties: { ...(file.appProperties || {}), post_id: postId, platform: String(row[idx.platform] || ""), week_id: weekId, source_asset_id: file.id, queue_entered_at: queueEnteredAt },
          });
          queuedFileIds.push(copied.id);
          queuedLinks.push(copied.webViewLink || "https://drive.google.com/file/d/" + copied.id + "/view");
        } else {
          await gapi("https://www.googleapis.com/drive/v3/files/" + enc(file.id) + "?addParents=" + enc(destination) + "&removeParents=" + enc(sourceStagingId) + "&fields=id,parents,appProperties",
            token, "PATCH", { appProperties: { ...(file.appProperties || {}), post_id: postId, platform: String(row[idx.platform] || ""), ...(weekId ? { week_id: weekId } : {}), queue_entered_at: queueEnteredAt } });
          queuedFileIds.push(file.id);
          queuedLinks.push("https://drive.google.com/file/d/" + file.id + "/view");
        }
      }
      try {
        await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) + "/values/Posts!K" + (rowIndex + 1) + "?valueInputOption=RAW", token, "PUT", { values: [[queuedFileIds.join(",")]] });
        if (queuedLinks.length) await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) + "/values/Posts!I" + (rowIndex + 1) + "?valueInputOption=RAW", token, "PUT", { values: [[queuedLinks[0]]] });
        const timestampCell = await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) + "/values/Posts!N" + (rowIndex + 1), token);
        const existingQueueTimestamp = String(timestampCell.values?.[0]?.[0] || "").trim();
        if (!existingQueueTimestamp) {
          await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) + "/values/Posts!N" + (rowIndex + 1) + "?valueInputOption=RAW", token, "PUT", { values: [[queueEnteredAt]] });
        }
        const queueCellTimestamp = await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) + "/values/Posts!N" + (rowIndex + 1), token);
        const recordedQueueEntry = String(queueCellTimestamp.values?.[0]?.[0] || queueEnteredAt).trim() || queueEnteredAt;
        const expiry = new Date(new Date(recordedQueueEntry).getTime() + 21 * 24 * 60 * 60 * 1000);
        for (const driveFileId of queuedFileIds) {
          const queuedMeta = await driveFile(driveFileId, "id,appProperties", token);
          await gapi("https://www.googleapis.com/drive/v3/files/" + enc(driveFileId), token, "PATCH", {
            appProperties: { ...(queuedMeta.appProperties || {}), post_id: postId, platform: String(row[idx.platform] || ""), queue_entered_at: recordedQueueEntry },
          });
        }
        const retentionRows = queuedFileIds.map((driveFileId) => ({
          drive_file_id: driveFileId,
          post_id: postId,
          platform: String(row[idx.platform] || ""),
          queue_entered_at: recordedQueueEntry,
          deletion_due_at: expiry.toISOString(),
          status: "retention_pending",
        }));
        const { error: retentionError } = await admin.from("social_media_retention").upsert(retentionRows, { onConflict: "drive_file_id", ignoreDuplicates: true });
        if (retentionError) throw new Error("Queue retention registration failed: " + retentionError.message);
        await updateStatus(token, spreadsheetId, rowIndex + 1, "APPROVED", idx.status);
      } catch (e) {
        return reply({ ok: false, post_id: postId, status: "APPROVAL_SYNC_PENDING", moved_file_ids: files.map((f) => f.id), error: String(e), message: "Assets moved to the publishing queue, but the sheet status update failed. Retry approval to synchronize." }, 502);
      }
      return reply({ ok: true, post_id: postId, status: "APPROVED", week_id: weekId, queued_file_ids: queuedFileIds, queue_entered_at: queueEnteredAt, expires_after_days: 21, destination: path.join("/"), message: "Approved and moved to " + path.join("/") + "; all queued media is registered for automatic deletion 21 days after queue entry, regardless of publishing status." });
    } else {
      const failures = [];
      for (const file of files) {
        try { await gapi("https://www.googleapis.com/drive/v3/files/" + enc(file.id), token, "PATCH", { trashed: true }); }
        catch (e) { failures.push({ file_id: file.id, error: String(e) }); }
      }
      if (failures.length) return reply({ ok: false, post_id: postId, status: "REJECTION_SYNC_PENDING", failures, message: "Some assets could not be moved to Drive trash. The sheet remains unchanged; retry rejection." }, 502);
      await updateStatus(token, spreadsheetId, rowIndex + 1, "REJECTED", idx.status);
      return reply({ ok: true, post_id: postId, status: "REJECTED", trashed_file_ids: files.map((f) => f.id), message: "Rejected. Associated staging assets were moved to Drive trash." });
    }
  } catch (error) {
    console.error("content-review failure:", error instanceof Error ? error.stack || error.message : String(error));
    return reply({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
});