import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const cors = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{...cors,"Content-Type":"application/json"}});
const enc=(s:string)=>encodeURIComponent(s);
async function googleToken(){
 const id=Deno.env.get("GOOGLE_CLIENT_ID"),secret=Deno.env.get("GOOGLE_CLIENT_SECRET"),refresh=Deno.env.get("GOOGLE_REFRESH_TOKEN");
 if(!id||!secret||!refresh)throw new Error("Google OAuth secrets are missing.");
 const r=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({client_id:id,client_secret:secret,refresh_token:refresh,grant_type:"refresh_token"})});
 const d=await r.json();if(!r.ok)throw new Error("Google OAuth: "+(d.error_description||d.error||r.status));return d.access_token as string;
}
async function api(url:string,token:string,method="GET",body?:unknown,contentType="application/json"){
 const r=await fetch(url,{method,headers:{Authorization:"Bearer "+token,...(body?{"Content-Type":contentType}:{})},...(body?{body:body as BodyInit}:{})});
 const t=await r.text();let d:any={};try{d=t?JSON.parse(t):{}}catch{d={raw:t}}if(!r.ok)throw new Error("Google API "+r.status+": "+(d.error?.message||t));return d;
}
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({error:"POST required"},405);
 try{
  const jwt=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");if(!jwt)return reply({error:"Sign-in required"},401);
  const admin=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false}});
  const {data:u,error:ue}=await admin.auth.getUser(jwt);if(ue||!u.user)return reply({error:"Invalid or expired session"},401);
  const {data:p}=await admin.from("profiles").select("role,status").eq("id",u.user.id).maybeSingle();
  if(!p||p.status!=="approved"||p.role!=="super_admin")return reply({error:"Approved Super Admin access required"},403);
  const form=await req.formData();
  const platform=String(form.get("platform")||"").trim(),title=String(form.get("title")||"").trim(),caption=String(form.get("caption")||"").trim(),hashtags=String(form.get("hashtags")||"").trim();
  const file=form.get("file");
  if(!["Facebook","Instagram","LinkedIn","YouTube","TikTok"].includes(platform))return reply({error:"Platform must be Facebook, Instagram, LinkedIn, YouTube or TikTok."},400);
  if(!title||!caption)return reply({error:"Title and caption are required."},400);
  if(!(file instanceof File)||!file.size)return reply({error:"Select a media file."},400);
  if(file.size>100*1024*1024)return reply({error:"Maximum media size is 100 MB."},413);
  if(!/^image\/(png|jpeg|webp)$/.test(file.type)&&!/^video\/(mp4|quicktime|webm)$/.test(file.type))return reply({error:"Supported media: JPG, PNG, WebP, MP4, MOV or WebM."},415);
  const staging=Deno.env.get("GOOGLE_DRIVE_STAGING_FOLDER_ID"),sheetId=Deno.env.get("GOOGLE_SPREADSHEET_ID")||"1dulZD6bD1oEnZmAslbOt5VJlZ5zuX5V9TQT_2sNlUjg";
  if(!staging)throw new Error("Staging folder secret is not configured.");
  const token=await googleToken();
  const sheetCheck=await api("https://sheets.googleapis.com/v4/spreadsheets/"+enc(sheetId)+"/values/Posts!A1:M1",token);
  const expectedHeaders=["Post #","Platform","Post Title","Caption","Hashtags","Schedule Date","Schedule Time","Media Type","Drive Media Link","Status","Media File IDs","Week ID","Rejection Reason"];
  if(JSON.stringify(sheetCheck.values?.[0]||[])!==JSON.stringify(expectedHeaders)) throw new Error("Posts worksheet must retain the exact existing 13 headers A:M; no sheet writes were made.");
  const meta=await api("https://www.googleapis.com/drive/v3/files/"+enc(staging)+"?fields=id,name,mimeType,trashed",token);
  if(meta.mimeType!=="application/vnd.google-apps.folder"||meta.trashed)throw new Error("Configured staging folder is unavailable.");
  let uploadParent=staging;
  if(platform==="TikTok"){
   const q="'"+staging.replace(/'/g,"\\'")+"' in parents and name='TIKTOK' and mimeType='application/vnd.google-apps.folder' and trashed=false";
   const found=await api("https://www.googleapis.com/drive/v3/files?q="+enc(q)+"&pageSize=10&fields="+enc("files(id,name)"),token);
   if((found.files||[]).length>1)throw new Error("Duplicate TIKTOK staging folders exist; upload stopped.");
   if((found.files||[]).length===1)uploadParent=found.files[0].id;
   else {const made=await api("https://www.googleapis.com/drive/v3/files?fields=id,name",token,"POST",{name:"TIKTOK",mimeType:"application/vnd.google-apps.folder",parents:[staging]});uploadParent=made.id;}
  }
  const postId="PC-"+platform.toUpperCase()+"-"+new Date().toISOString().replace(/[-:.TZ]/g,"").slice(0,14)+"-"+crypto.randomUUID().slice(0,8);
  const mediaType=file.type.startsWith("video/")?"VIDEO":"IMAGE";
  const metadata={name:postId+"-"+file.name.replace(/[\\/]/g,"_"),mimeType:file.type,parents:[uploadParent],appProperties:{post_id:postId,platform,source:"procalculation-admin-uploader"}};
  const boundary="pc_stage_"+crypto.randomUUID().replace(/-/g,"");
  const fileBytes=await file.arrayBuffer();
  const multipart=new Blob([
   "--"+boundary+"\\r\\nContent-Type: application/json; charset=UTF-8\\r\\n\\r\\n"+JSON.stringify(metadata)+"\\r\\n",
   "--"+boundary+"\\r\\nContent-Type: "+file.type+"\\r\\nContent-Transfer-Encoding: binary\\r\\n\\r\\n",
   fileBytes,
   "\\r\\n--"+boundary+"--"
  ],{type:"multipart/related; boundary="+boundary});
  const uploadResponse=await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,parents,webViewLink",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"multipart/related; boundary="+boundary},body:multipart});
  const uploaded=await uploadResponse.json();
  if(!uploadResponse.ok)throw new Error("Google Drive upload failed ("+uploadResponse.status+"): "+(uploaded.error?.message||"unknown error"));
  const values=[[postId,platform,title,caption,hashtags,"","",mediaType.toLowerCase(),uploaded.webViewLink||"https://drive.google.com/file/d/"+uploaded.id+"/view","DRAFT",uploaded.id,"",""]];
  try{
   await api("https://sheets.googleapis.com/v4/spreadsheets/"+enc(sheetId)+"/values/Posts!A:M:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS",token,"POST",{values});
  }catch(e){
   await api("https://www.googleapis.com/drive/v3/files/"+enc(uploaded.id)+"?fields=id,trashed",token,"PATCH",{trashed:true});
   throw new Error("Sheet registration failed; uploaded media was moved to Drive trash to avoid an orphan. "+String(e));
  }
  return reply({ok:true,post_id:postId,file_id:uploaded.id,file_name:uploaded.name,folder:platform==="TikTok"?"00_REVIEW_STAGING/TIKTOK":meta.name,platform,status:"DRAFT",message:"Media uploaded to review staging and post registered in Posts sheet. Publishing has not occurred."});
 }catch(e){return reply({error:e instanceof Error?e.message:String(e)},500)}
});