import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const cors = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(d:unknown,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{...cors,"Content-Type":"application/json"}});
const enc=(s:string)=>encodeURIComponent(s);
async function googleToken(){
 const id=Deno.env.get("GOOGLE_CLIENT_ID"), secret=Deno.env.get("GOOGLE_CLIENT_SECRET"), refresh=Deno.env.get("GOOGLE_REFRESH_TOKEN");
 if(!id||!secret||!refresh)throw new Error("Google OAuth secrets are missing");
 const r=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({client_id:id,client_secret:secret,refresh_token:refresh,grant_type:"refresh_token"})});
 const j=await r.json();if(!r.ok)throw new Error(j.error_description||j.error||"Google OAuth failed");return j.access_token as string;
}
async function api(url:string,t:string,method="GET",body?:unknown,headers:Record<string,string>={}){
 const r=await fetch(url,{method,headers:{Authorization:"Bearer "+t,...headers,...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
 const raw=await r.text();let j:any={};try{j=raw?JSON.parse(raw):{}}catch{j={raw}}if(!r.ok)throw new Error(j.error?.message||raw||String(r.status));return j;
}
function svg(title:string,subtitle:string,accent:string){
 const esc=(s:string)=>s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
 return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200" viewBox="0 0 1200 1200"><rect width="1200" height="1200" fill="#f7f4ed"/><rect x="70" y="70" width="1060" height="1060" rx="38" fill="#ffffff" stroke="#d8e0e8" stroke-width="4"/><rect x="70" y="70" width="1060" height="22" rx="11" fill="#102b4e"/><text x="130" y="190" font-family="Arial,sans-serif" font-size="38" font-weight="700" fill="#102b4e">ProCalculation</text><rect x="130" y="260" width="250" height="58" rx="29" fill="#102b4e"/><text x="255" y="299" text-anchor="middle" font-family="Arial,sans-serif" font-size="25" font-weight="700" fill="#fff">FREE STUDENT TOOL</text><text x="130" y="455" font-family="Arial,sans-serif" font-size="76" font-weight="700" fill="#102b4e">${esc(title)}</text><text x="130" y="555" font-family="Arial,sans-serif" font-size="38" fill="#344b64">${esc(subtitle)}</text><rect x="130" y="690" width="940" height="8" rx="4" fill="${accent}"/><text x="130" y="800" font-family="Arial,sans-serif" font-size="34" fill="#102b4e">Free tools. Clear answers. Smarter decisions.</text><text x="130" y="1010" font-family="Arial,sans-serif" font-size="30" font-weight="700" fill="#102b4e">procalculation.io</text></svg>`;
}
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({error:"POST required"},405);
 try{
  const jwt=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");if(!jwt)return reply({error:"Sign-in required"},401);
  const admin=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false}});
  const {data:u,error:ue}=await admin.auth.getUser(jwt);if(ue||!u.user)return reply({error:"Invalid session"},401);
  const {data:p}=await admin.from("profiles").select("role,status").eq("id",u.user.id).maybeSingle();
  if(p?.role!=="super_admin"||p?.status!=="approved")return reply({error:"Approved Super Admin access required"},403);
  const folder=Deno.env.get("GOOGLE_DRIVE_STAGING_FOLDER_ID"),sheet=Deno.env.get("GOOGLE_SPREADSHEET_ID");if(!folder||!sheet)throw new Error("Google staging configuration missing");
  const token=await googleToken();
  const values=await api("https://sheets.googleapis.com/v4/spreadsheets/"+enc(sheet)+"/values/Posts!A1:M",token);
  const rows=values.values||[];const headers=rows[0]||[];
  const expectedHeaders=["Post #","Platform","Post Title","Caption","Hashtags","Schedule Date","Schedule Time","Media Type","Drive Media Link","Status","Media File IDs","Week ID","Rejection Reason"];
  if(JSON.stringify(headers)!==JSON.stringify(expectedHeaders))throw new Error("Posts worksheet must retain the exact existing 13 headers A:M; no sheet writes were made.");
  const idx=(name:string,fallback:number)=>{const i=headers.findIndex((v:string)=>String(v||"").trim().toLowerCase()===name.toLowerCase());return i>=0?i:fallback};
  const cols={id:idx("Post #",0),platform:idx("Platform",1),title:idx("Post Title",2),caption:idx("Caption",3),hashtags:idx("Hashtags",4),date:idx("Schedule Date",5),time:idx("Schedule Time",6),type:idx("Media Type",7),link:idx("Drive Media Link",8),status:idx("Status",9),file:idx("Media File IDs",10),week:idx("Week ID",11)};
  const specs=[
   {id:"PC-CHATGPT-20261207-FB-001",platform:"Facebook",title:"Make Your GPA Easier to Understand",caption:"Your GPA is an important part of your academic journey. Use ProCalculation’s free GPA Calculator to understand your academic progress and plan your next steps with confidence. Try it free: https://procalculation.io/gpa-calculator/",hashtags:"#ProCalculation #GPACalculator #InternationalStudents #UniversityLife #StudySmart",svg:svg("Understand your GPA","Track your academic progress with confidence","#3b82f6")},
   {id:"PC-CHATGPT-20261207-LI-001",platform:"LinkedIn",title:"Make Informed Academic Decisions with a GPA Calculator",caption:"Tracking academic performance helps students make informed decisions. ProCalculation offers a free GPA Calculator to help students understand their GPA and plan their academic journey. Explore the free tool: https://procalculation.io/gpa-calculator/",hashtags:"#HigherEducation #StudentSuccess #AcademicPlanning #ProCalculation #EducationTechnology",svg:svg("Make informed academic decisions","A free GPA Calculator for students","#2563eb")}
  ];
  const created=[];
  for(const s of specs){
   const existing=rows.find((r:string[])=>String(r[cols.id]||"")===s.id);
   if(existing){created.push({post_id:s.id,status:"already_exists"});continue}
   const boundary="----pc"+crypto.randomUUID().replace(/-/g,"");
   const metadata={name:s.id+".svg",mimeType:"image/svg+xml",parents:[folder],appProperties:{post_id:s.id,platform:s.platform,week_id:"WEEK-2026-50"}};
   const body="--"+boundary+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+JSON.stringify(metadata)+"\r\n--"+boundary+"\r\nContent-Type: image/svg+xml\r\n\r\n"+s.svg+"\r\n--"+boundary+"--";
   const up=await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"multipart/related; boundary="+boundary},body});
   const file=await up.json();if(!up.ok)throw new Error(file.error?.message||"Drive media upload failed");
   const row=Array(13).fill("");row[cols.id]=s.id;row[cols.platform]=s.platform;row[cols.title]=s.title;row[cols.caption]=s.caption;row[cols.hashtags]=s.hashtags;row[cols.type]="IMAGE";row[cols.link]=file.webViewLink||"https://drive.google.com/file/d/"+file.id+"/view";row[cols.status]="DRAFT";row[cols.file]=file.id;row[cols.week]="WEEK-2026-50";
   await api("https://sheets.googleapis.com/v4/spreadsheets/"+enc(sheet)+"/values/Posts!A:M:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS",token,"POST",{values:[row]});
   created.push({post_id:s.id,platform:s.platform,title:s.title,file_id:file.id,status:"DRAFT"});
  }
  return reply({ok:true,created,message:"Facebook and LinkedIn draft packages created in Google Drive review staging. Nothing was published."});
 }catch(e){return reply({error:e instanceof Error?e.message:String(e)},500)}
});