import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const PROJECT_URL="https://ntvnnlrmwibbsloiygnn.supabase.co";
const REDIRECT_URI=PROJECT_URL+"/functions/v1/tiktok-oauth-callback";
const cors={"Access-Control-Allow-Origin":"https://syedumair787.github.io","Access-Control-Allow-Headers":"authorization, apikey, x-client-info, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin"};
const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{...cors,"Content-Type":"application/json","Cache-Control":"no-store"}});
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({ok:false,error:"POST required."},405);
 try{
  const jwt=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"").trim();
  if(!jwt)return reply({ok:false,error:"Sign-in required."},401);
  const clientKey=Deno.env.get("TIKTOK_CLIENT_KEY")?.trim(),clientSecret=Deno.env.get("TIKTOK_CLIENT_SECRET")?.trim();
  if(!clientKey||!clientSecret)return reply({ok:false,error:"TikTok developer credentials are not configured."},503);
  const supabaseUrl=Deno.env.get("SUPABASE_URL")||PROJECT_URL,serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!serviceKey)throw new Error("Supabase server configuration is incomplete.");
  const admin=createClient(supabaseUrl,serviceKey,{auth:{persistSession:false}});
  const {data:authData,error:authError}=await admin.auth.getUser(jwt);
  if(authError||!authData.user)return reply({ok:false,error:"Invalid or expired dashboard session."},401);
  const {data:profile,error:profileError}=await admin.from("profiles").select("role,status").eq("id",authData.user.id).maybeSingle();
  if(profileError||!profile||profile.status!=="approved"||profile.role!=="super_admin")return reply({ok:false,error:"Approved Super Admin access required."},403);
  const bytes=crypto.getRandomValues(new Uint8Array(32)),state=Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(state));
  const stateHash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
  const {error}=await admin.rpc("tiktok_oauth_state_store",{p_state_hash:stateHash,p_user_id:authData.user.id,p_expires_at:new Date(Date.now()+10*60*1000).toISOString()});
  if(error)throw new Error("Could not initialize secure TikTok authorization state.");
  const params=new URLSearchParams({client_key:clientKey,response_type:"code",scope:"user.info.basic,user.info.stats,video.list",redirect_uri:REDIRECT_URI,state});
  return reply({ok:true,authorization_url:"https://www.tiktok.com/v2/auth/authorize/?"+params.toString()});
 }catch(error){console.error("tiktok-oauth-start:",error instanceof Error?error.message:"Unexpected error");return reply({ok:false,error:"Could not start TikTok authorization. Check the Supabase function configuration."},500)}
});