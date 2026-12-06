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
async function listChildren(parent: string, name: string, token: string) {
  const q = "'" + parent.replace(/'/g, "\\'") + "' in parents and name='" + name.replace(/'/g, "\\'") + "' and mimeType='application/vnd.google-apps.folder' and trashed=false";
  const data = await gapi("https://www.googleapis.com/drive/v3/files?q=" + enc(q) + "&pageSize=100&fields=" + enc("files(id,name,parents)"), token);
  const found = data.files || [];
  if (found.length !== 1) throw new Error("Expected exactly one folder named " + name + " under its parent; found " + found.length + ". No files were moved.");
  return found[0].id as string;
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
async function findPlatformCopy(token: string, destination: string, postId: string, sourceId: string) {
  const q = "'" + destination + "' in parents and trashed=false and appProperties has { key='post_id' and value='" + postId.replace(/'/g, "\\\\'") + "' } and appProperties has { key='source_file_id' and value='" + sourceId.replace(/'/g, "\\\\'") + "' }";
  const data = await gapi("https://www.googleapis.com/drive/v3/files?q=" + enc(q) + "&pageSize=100&fields=" + enc("files(id,name,parents,webViewLink,appProperties)"), token);
  return data.files || [];
}
async function getSheet(token: string, spreadsheetId: string) {
  return await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) + "/values/Posts!A1:M", token);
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
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!jwt) return reply({ error: "Sign-in required" }, 401);
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    const { data: userData, error: userError } = await admin.auth.getUser(jwt);
    if (userError || !userData.user) return reply({ error: "Invalid or expired session" }, 401);
    const { data: profile, error: profileError } = await admin.from("profiles").select("id,role,status").eq("id", userData.user.id).maybeSingle();
    if (profileError || !profile || profile.status !== "approved" || !["member", "super_admin"].includes(profile.role))
      return reply({ error: "Approved member or Super Admin access required" }, 403);

    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "list").toLowerCase();
    const stagingId = Deno.env.get("GOOGLE_DRIVE_STAGING_FOLDER_ID");
    const spreadsheetId = Deno.env.get("GOOGLE_SPREADSHEET_ID") || "1dulZD6bD1oEnZmAslbOt5VJlZ5zuX5V9TQT_2sNlUjg";
    if (!stagingId) throw new Error("GOOGLE_DRIVE_STAGING_FOLDER_ID is not configured.");
    const token = await googleToken();
    const folder = await driveFile(stagingId, "id,name,mimeType,trashed,parents", token);
    if (folder.mimeType !== "application/vnd.google-apps.folder" || folder.trashed) throw new Error("Staging folder is not active.");
    const sheet = await getSheet(token, spreadsheetId);
    const rows: string[][] = sheet.values || [];
    const headers = rows[0] || [];
    const idx = {
      id: getCol(headers, "Post #", 0), platform: getCol(headers, "Platform", 1),
      title: getCol(headers, "Post Title", 2), caption: getCol(headers, "Caption", 3),
      hashtags: getCol(headers, "Hashtags", 4), date: getCol(headers, "Schedule Date", 5),
      time: getCol(headers, "Schedule Time", 6), type: getCol(headers, "Media Type", 7),
      link: getCol(headers, "Drive Media Link", 8), status: getCol(headers, "Status", 9),
      files: getCol(headers, "Media File IDs", 10),
      week: getCol(headers, "Week ID", 11), rejectionReason: getCol(headers, "Rejection Reason", 12),
    };
    const canonicalPlatform = (value: string) => {
      const s = String(value || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
      if (s === "yt" || s === "ytshorts" || s.startsWith("youtube")) return "YouTube";
      if (s === "ig" || s === "reels" || s.startsWith("igreel") || s.startsWith("instagram")) return "Instagram";
      if (s === "fb" || s.startsWith("facebook")) return "Facebook";
      if (s === "li" || s.startsWith("linkedin")) return "LinkedIn";
      return String(value || "").trim();
    };
    const rowFileIds = (row: string[]) => {
      const ids = String(row[idx.files] || "").split(",").map((x) => x.trim()).filter(Boolean);
      const primary = extractId(row[idx.link] || "");
      if (primary && !ids.includes(primary)) ids.push(primary);
      return ids;
    };
    if (action === "repair_shared_video_placements") {
      if (profile.role !== "super_admin") return reply({ error: "Only the Super Admin can register shared-video placements." }, 403);
      const driveData = await gapi("https://www.googleapis.com/drive/v3/files?q=" + enc("'" + stagingId + "' in parents and trashed=false") +
        "&pageSize=1000&fields=" + enc("files(id,name,mimeType,webViewLink,appProperties),nextPageToken"), token);
      const stagedVideos = new Map<string, any>((driveData.files || []).filter((f: any) => String(f.mimeType || "").startsWith("video/")).map((f: any) => [f.id, f]));
      const existingIds = new Set(rows.slice(1).map((r) => String(r[idx.id] || "").trim()).filter(Boolean));
      const platformByFile = new Map<string, Set<string>>();
      for (const row of rows.slice(1)) {
        if (!String(row[idx.type] || "").toUpperCase().includes("VIDEO")) continue;
        const platform = canonicalPlatform(row[idx.platform]);
        for (const id of rowFileIds(row)) {
          if (!stagedVideos.has(id)) continue;
          const set = platformByFile.get(id) || new Set<string>(); set.add(platform); platformByFile.set(id, set);
        }
      }
      const additions: string[][] = [];
      const planned = new Set<string>();
      for (let i = 1; i < rows.length; i++) {
        const row = rows[i] || [];
        if (!String(row[idx.type] || "").toUpperCase().includes("VIDEO")) continue;
        const sourceId = String(row[idx.id] || "").trim();
        if (!sourceId) continue;
        for (const fileId of rowFileIds(row)) {
          const file = stagedVideos.get(fileId);
          if (!file) continue;
          for (const platform of ["YouTube", "Instagram"]) {
            const present = rows.slice(1).some((candidate) =>
              String(candidate[idx.type] || "").toUpperCase().includes("VIDEO") &&
              canonicalPlatform(candidate[idx.platform]) === platform && rowFileIds(candidate).includes(fileId));
            const key = platform + ":" + fileId;
            if (present || planned.has(key)) continue;
            const suffix = platform === "YouTube" ? "YOUTUBE" : "INSTAGRAM";
            let newId = sourceId + "-" + suffix;
            if (existingIds.has(newId)) newId = sourceId + "-" + suffix + "-" + fileId.slice(0, 8);
            if (existingIds.has(newId)) throw new Error("Cannot safely create unique " + platform + " review ID for source " + sourceId + ".");
            existingIds.add(newId); planned.add(key);
            const link = row[idx.link] || file.webViewLink || "https://drive.google.com/file/d/" + fileId + "/view";
            const values = Array(Math.max(headers.length, 13)).fill("");
            values[idx.id] = newId; values[idx.platform] = platform; values[idx.title] = row[idx.title] || file.name;
            values[idx.caption] = row[idx.caption] || ""; values[idx.hashtags] = row[idx.hashtags] || "";
            values[idx.date] = row[idx.date] || ""; values[idx.time] = row[idx.time] || "";
            values[idx.type] = "Video"; values[idx.link] = link; values[idx.status] = "DRAFT";
            values[idx.files] = fileId; values[idx.week] = row[idx.week] || "";
            values[idx.rejectionReason] = "";
            additions.push(values);
          }
        }
      }
      if (additions.length) {
        await gapi("https://sheets.googleapis.com/v4/spreadsheets/" + enc(spreadsheetId) +
          "/values/Posts!A:M:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS", token, "POST", { values: additions });
      }
      return reply({ ok: true, created_review_records: additions.length,
        existing_video_files: stagedVideos.size,
        message: additions.length ? "Created separate YouTube and Instagram review rows for existing staged master videos. No video files were created, moved, or published." :
          "Existing staged videos already have YouTube and Instagram review records. No changes were necessary." });
    }
    if (action === "list") {
      const driveData = await gapi("https://www.googleapis.com/drive/v3/files?q=" + enc("'" + stagingId + "' in parents and trashed=false") +
        "&pageSize=1000&orderBy=createdTime desc&fields=" + enc("files(id,name,mimeType,size,createdTime,modifiedTime,webViewLink,thumbnailLink,appProperties),nextPageToken"), token);
      const platformByFile = new Map<string, Set<string>>();
      for (const row of rows.slice(1)) {
        if (!String(row[idx.type] || "").toUpperCase().includes("VIDEO")) continue;
        for (const id of rowFileIds(row)) {
          const set = platformByFile.get(id) || new Set<string>(); set.add(canonicalPlatform(row[idx.platform])); platformByFile.set(id, set);
        }
      }
      const fullySharedVideoIds = new Set(Array.from(platformByFile.entries())
        .filter(([, platforms]) => platforms.has("YouTube") && platforms.has("Instagram")).map(([id]) => id));
      const posts = new Map<string, any>();
      for (let n = 1; n < rows.length; n++) {
        const row = rows[n] || [];
        const postId = row[idx.id] || "";
        if (!postId) continue;
        const ids = rowFileIds(row);
        const platform = canonicalPlatform(row[idx.platform]);
        const isVideo = String(row[idx.type] || "").toUpperCase().includes("VIDEO");
        if (isVideo && platform !== "YouTube" && platform !== "Instagram" && ids.some((id) => fullySharedVideoIds.has(id))) continue;
        posts.set(postId, {
          post_id: postId, platform, title: row[idx.title] || "",
          caption: row[idx.caption] || "", hashtags: row[idx.hashtags] || "",
          schedule_date: row[idx.date] || "", schedule_time: row[idx.time] || "",
          media_type: row[idx.type] || "", status: row[idx.status] || "DRAFT",
          week_id: row[idx.week] || "", rejection_reason: row[idx.rejectionReason] || "",
          sheet_row: n + 1, file_ids: ids, media: [],
        });
      }
      const byId = new Map<string, any[]>();
      for (const p of posts.values()) for (const id of p.file_ids) {
        const matches = byId.get(id) || []; matches.push(p); byId.set(id, matches);
      }
      for (const file of driveData.files || []) {
        const matches = byId.get(file.id) || [];
        const props = file.appProperties || {};
        const targets = matches.length ? matches : [props.post_id ? posts.get(props.post_id) : null];
        for (const target of targets) {
        const item = {
          file_id: file.id, name: file.name, mime_type: file.mimeType, size: file.size || "",
          created_time: file.createdTime || "", web_view_link: file.webViewLink || "https://drive.google.com/file/d/" + file.id + "/view",
          preview_link: "https://drive.google.com/file/d/" + file.id + "/preview",
          thumbnail_link: file.thumbnailLink || "", post_id: target?.post_id || props.post_id || "",
          platform: target?.platform || props.platform || "", title: target?.title || "",
          caption: target?.caption || "", schedule_date: target?.schedule_date || "",
          schedule_time: target?.schedule_time || "", media_type: target?.media_type || "",
          status: target?.status || "DRAFT", linked_to_sheet: !!target,
        };
        if (target) { target.media.push(item); target.file_ids = Array.from(new Set([...target.file_ids, file.id])); }
        else posts.set("orphan:" + file.id, { post_id: "orphan:" + file.id, platform: "", title: file.name, caption: "", status: "UNLINKED", media: [item], file_ids: [file.id], sheet_row: 0 });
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
    if (action === "approve" && currentStatus === "APPROVED") return reply({ ok: true, post_id: postId, status: "APPROVED", message: "This post is already approved." });
    if (action === "reject" && currentStatus === "REJECTED") return reply({ ok: true, post_id: postId, status: "REJECTED", message: "This post is already rejected." });
    if (action === "approve" && !["DRAFT", "PENDING", "APPROVAL_SYNC_PENDING"].includes(currentStatus))
      return reply({ error: "This post cannot be approved from status " + currentStatus + "." }, 409);
    if (action === "reject" && !["DRAFT", "PENDING", "REJECTION_SYNC_PENDING", "APPROVAL_SYNC_PENDING"].includes(currentStatus))
      return reply({ error: "This post cannot be rejected from status " + currentStatus + "." }, 409);

    const ids = String(row[idx.files] || "").split(",").map((x) => x.trim()).filter(Boolean);
    const primaryId = extractId(row[idx.link] || "");
    if (primaryId && !ids.includes(primaryId)) ids.push(primaryId);
    if (!ids.length) return reply({ error: "No associated Drive file IDs were recorded. No files were changed." }, 409);
    const files = [];
    for (const id of ids) {
      const file = await driveFile(id, "id,name,mimeType,parents,trashed,appProperties", token);
      if (file.trashed) continue;
      const parents = file.parents || [];
      if (action === "approve" ? (!parents.includes(stagingId) && !parents.includes(destination)) : !parents.includes(stagingId))
        throw new Error("Safety check stopped: " + file.name + " is outside the permitted review/queue folders.");
      const ownerPost = file.appProperties?.post_id;
      if (ownerPost && ownerPost !== postId) {
        const ownerRow = rows.find((candidate, i) => i > 0 && String(candidate[idx.id] || "").trim() === ownerPost);
        const ownerIds = String(ownerRow?.[idx.files] || "").split(",").map((x) => x.trim()).filter(Boolean);
        const ownerPrimary = extractId(ownerRow?.[idx.link] || "");
        const bothVideoPlacements = String(row[idx.type] || "").toUpperCase().includes("VIDEO") &&
          String(ownerRow?.[idx.type] || "").toUpperCase().includes("VIDEO");
        const explicitlyShared = ownerIds.includes(id) || ownerPrimary === id;
        if (!bothVideoPlacements || !explicitlyShared)
          throw new Error("Safety check stopped: " + file.name + " belongs to a different post and is not a verified shared-video asset.");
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
      const copied = [];
      for (const file of files) {
        const existing = await findPlatformCopy(token, destination, postId, file.id);
        if (existing.length > 1) throw new Error("Duplicate platform copies already exist for " + file.name + "; manual review required.");
        if (existing.length === 1) { copied.push(existing[0]); continue; }
        if ((file.parents || []).includes(stagingId)) {
          const created = await gapi("https://www.googleapis.com/drive/v3/files/" + enc(file.id) + "/copy?fields=id,name,parents,webViewLink",
            token, "POST", { name: file.name, parents: [destination], appProperties: { post_id: postId, platform: String(row[idx.platform] || "").toUpperCase(), source_file_id: file.id } });
          copied.push(created);
        }
      }
      try {
        await updateStatus(token, spreadsheetId, rowIndex + 1, "APPROVED", idx.status);
      } catch (e) {
        return reply({ ok: false, post_id: postId, status: "APPROVAL_SYNC_PENDING", copied_file_ids: copied.map((f) => f.id), error: String(e), message: "Assets moved to the publishing queue, but the sheet status update failed. Retry approval to synchronize." }, 502);
      }
      return reply({ ok: true, post_id: postId, status: "APPROVED", source_file_ids: files.map((f) => f.id), copied_file_ids: copied.map((f) => f.id), destination: path.join("/"), message: "Approved; platform-specific publishing copy created in " + path.join("/") + ". The master review asset remains available for other platform approvals." });
    } else {
      const isSharedVideo = String(row[idx.type] || "").toUpperCase().includes("VIDEO");
      if (isSharedVideo) {
        await updateStatus(token, spreadsheetId, rowIndex + 1, "REJECTED", idx.status);
        return reply({ ok: true, post_id: postId, status: "REJECTED", retained_master_file_ids: files.map((f) => f.id), message: "This platform placement was rejected. The shared master video remains in staging for the other platform review." });
      }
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
    return reply({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
});