import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-worker-secret","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{...cors,"Content-Type":"application/json"}});
const enc=(s:string)=>encodeURIComponent(s);
async function googleToken(){
 const id=Deno.env.get("GOOGLE_CLIENT_ID"),secret=Deno.env.get("GOOGLE_CLIENT_SECRET"),refresh=Deno.env.get("GOOGLE_REFRESH_TOKEN");
 if(!id||!secret||!refresh) throw new Error("Google OAuth secrets are missing");
 const r=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({client_id:id,client_secret:secret,refresh_token:refresh,grant_type:"refresh_token"})});
 const d=await r.json(); if(!r.ok) throw new Error("Google OAuth: "+(d.error_description||d.error||r.status)); return d.access_token as string;
}
async function google(url:string,token:string,method="GET",body?:BodyInit,contentType?:string){
 const headers:Record<string,string>={Authorization:"Bearer "+token};
 if(contentType) headers["Content-Type"]=contentType;
 const r=await fetch(url,{method,headers,body});
 const raw=await r.text(); let d:any={}; try{d=raw?JSON.parse(raw):{}}catch{d={raw}};
 if(!r.ok) throw new Error("Google API "+r.status+": "+(d.error?.message||raw));
 return d;
}
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS") return new Response("ok",{headers:cors});
 if(req.method!=="POST") return reply({error:"POST required"},405);
 const url=Deno.env.get("SUPABASE_URL"),service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!url||!service) return reply({error:"Server configuration missing"},500);
 const admin=createClient(url,service,{auth:{persistSession:false}});
 try {
  let authorized=false;
  const workerSecret=req.headers.get("x-worker-secret");
  if(workerSecret){
    const {data,error}=await admin.rpc("verify_procal_queue_worker_key",{p_key:workerSecret});
    if(error) throw new Error("Worker authentication check failed: "+error.message);
    authorized=data===true;
  }
  if(!authorized){
    const jwt=(req.headers.get("Authorization")||"").replace(/^Bearer\\s+/i,"");
    if(jwt){
      const {data:u,error:ue}=await admin.auth.getUser(jwt);
      if(!ue&&u.user){
        const {data:p}=await admin.from("profiles").select("role,status").eq("id",u.user.id).maybeSingle();
        authorized=!!p&&p.status==="approved"&&p.role==="super_admin";
      }
    }
  }
  if(!authorized) return reply({error:"Worker key or approved Super Admin session required"},401);
  const folder=Deno.env.get("GOOGLE_DRIVE_STAGING_FOLDER_ID");
  const sheetId=Deno.env.get("GOOGLE_SPREADSHEET_ID");
  if(!folder||!sheetId) throw new Error("Google staging folder or spreadsheet secret missing");
  const body=await req.json().catch(()=>({}));
  const limit=Math.min(10,Math.max(1,Number(body.limit)||2));
  const {data:pending,error:pendingError}=await admin.from("social_content_handoff_queue")
    .select("*").in("status",["queued","failed"]).lt("attempts",3).order("created_at",{ascending:true}).limit(limit);
  if(pendingError) throw pendingError;
  if(!pending?.length) return reply({ok:true,processed:0,results:[],message:"No queued posts to process"});
  const token=await googleToken();
  const sheetCheck=await google("https://sheets.googleapis.com/v4/spreadsheets/"+enc(sheetId)+"/values/Posts!A1:M1",token);
  const expectedHeaders=["Post #","Platform","Post Title","Caption","Hashtags","Schedule Date","Schedule Time","Media Type","Drive Media Link","Status","Media File IDs","Week ID","Rejection Reason"];
  if(JSON.stringify(sheetCheck.values?.[0]||[])!==JSON.stringify(expectedHeaders)) throw new Error("Posts worksheet must retain the exact existing 13 headers A:M; no sheet writes were made.");
  const results=[];
  for(const item of pending){
    const {data:claimed,error:claimError}=await admin.from("social_content_handoff_queue")
      .update({status:"processing",locked_at:new Date().toISOString(),attempts:(item.attempts||0)+1,error_message:null,updated_at:new Date().toISOString()})
      .eq("id",item.id).eq("status",item.status).select("*").maybeSingle();
    if(claimError||!claimed){results.push({id:item.id,status:"skipped",reason:"Already claimed by another worker"});continue;}
    let uploadedId:string|null=null;
    try{
      if(!item.media_url) throw new Error("Queue row has no private Storage path");
      const {data:file,error:fileError}=await admin.storage.from("social-post-assets").download(item.media_url);
      if(fileError||!file) throw new Error("Could not retrieve queued media: "+(fileError?.message||"file missing"));
      const bytes=new Uint8Array(await file.arrayBuffer());
      if(bytes.length>100*1024*1024) throw new Error("Media exceeds 100 MB");
      const postId="PC-"+String(item.platform).toUpperCase()+"-"+String(item.id).replace(/-/g,"").slice(0,20).toUpperCase();
      // Recover a prior successful Sheet append if the worker crashed before updating Supabase.
      const prior = await google("https://sheets.googleapis.com/v4/spreadsheets/"+enc(sheetId)+"/values/Posts!A:M",token);
      const priorRows: string[][] = prior.values || [];
      const priorIndex = priorRows.findIndex((row, index) => index > 0 && String(row[0] || "") === postId);
      if (priorIndex > 0) {
        const priorRow = priorRows[priorIndex];
        const priorFileId = String(priorRow[10] || "").split(",")[0].trim();
        const priorLink = String(priorRow[8] || (priorFileId ? "https://drive.google.com/file/d/"+priorFileId+"/view" : ""));
        if (!priorFileId) throw new Error("A prior Posts row exists for "+postId+" but has no Media File IDs value; manual reconciliation required.");
        const {error:recoveredError}=await admin.from("social_content_handoff_queue").update({
          status:"staged",drive_file_id:priorFileId,drive_file_url:priorLink,spreadsheet_post_id:postId,
          processed_at:new Date().toISOString(),locked_at:null,error_message:null,updated_at:new Date().toISOString()
        }).eq("id",item.id);
        if (recoveredError) throw recoveredError;
        results.push({id:item.id,status:"staged_recovered",platform:item.platform,post_id:postId,drive_file_id:priorFileId});
        continue;
      }
      const filename=(item.media_filename||"media").replace(/[\\\\/]/g,"_");
      const mime=item.media_mime_type||file.type||"application/octet-stream";
      const metadata={name:postId+"-"+filename,mimeType:mime,parents:[folder],appProperties:{post_id:postId,platform:item.platform,source:"procalculation-social-queue"}};
      const boundary="pc_queue_"+crypto.randomUUID().replace(/-/g,"");
      const multipart=new Blob([
        "--"+boundary+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+JSON.stringify(metadata)+"\r\n",
        "--"+boundary+"\r\nContent-Type: "+mime+"\r\nContent-Transfer-Encoding: binary\r\n\r\n",
        bytes,
        "\r\n--"+boundary+"--"
      ],{type:"multipart/related; boundary="+boundary});
      const uploaded=await google("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,parents,webViewLink",token,"POST",multipart,"multipart/related; boundary="+boundary);
      uploadedId=uploaded.id;
      const mediaType=mime.startsWith("video/")?"VIDEO":"IMAGE";
      const driveLink=uploaded.webViewLink||"https://drive.google.com/file/d/"+uploaded.id+"/view";
      const now = new Date();
      const iso = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      iso.setUTCDate(iso.getUTCDate() + 4 - (iso.getUTCDay() || 7));
      const yearStart = new Date(Date.UTC(iso.getUTCFullYear(), 0, 1));
      const week = Math.ceil((((iso.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
      const weekId = "WEEK-" + iso.getUTCFullYear() + "-" + String(week).padStart(2, "0");
      const values=[[postId,item.platform,item.title,item.caption,item.hashtags||"","","",mediaType.toLowerCase(),driveLink,"DRAFT",uploaded.id,weekId,""]];
      try{
        await google("https://sheets.googleapis.com/v4/spreadsheets/"+enc(sheetId)+"/values/Posts!A:M:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS",token,"POST",JSON.stringify({values}),"application/json");
      }catch(sheetError){
        await google("https://www.googleapis.com/drive/v3/files/"+enc(uploaded.id),token,"PATCH",JSON.stringify({trashed:true}),"application/json");
        uploadedId=null;
        throw new Error("Sheet registration failed; Drive upload was moved to trash: "+String(sheetError));
      }
      const {error:updateError}=await admin.from("social_content_handoff_queue").update({
        status:"staged",drive_file_id:uploaded.id,drive_file_url:driveLink,spreadsheet_post_id:postId,
        processed_at:new Date().toISOString(),locked_at:null,error_message:null,updated_at:new Date().toISOString()
      }).eq("id",item.id);
      if(updateError) throw updateError;
      await admin.storage.from("social-post-assets").remove([item.media_url]);
      results.push({id:item.id,status:"staged",platform:item.platform,post_id:postId,drive_file_id:uploaded.id});
    }catch(e){
      const message=e instanceof Error?e.message:String(e);
      await admin.from("social_content_handoff_queue").update({status:"failed",error_message:message.slice(0,1500),locked_at:null,updated_at:new Date().toISOString()}).eq("id",item.id);
      results.push({id:item.id,status:"failed",error:message,drive_file_id:uploadedId});
    }
  }
  return reply({ok:true,processed:results.length,results});
 }catch(e){console.error("process-social-queue",e);return reply({error:e instanceof Error?e.message:String(e)},500);}
});