import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"https://syedumair787.github.io","Access-Control-Allow-Headers":"authorization, apikey, x-client-info, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{...cors,"Content-Type":"application/json","Cache-Control":"no-store"}});
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({ok:false,error:"POST required."},405);
 try{
  const jwt=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
  if(!jwt)return reply({ok:false,error:"Sign-in required."},401);
  const url=Deno.env.get("SUPABASE_URL"),serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!url||!serviceKey)throw new Error("Supabase server configuration is incomplete.");
  const admin=createClient(url,serviceKey,{auth:{persistSession:false}});
  const {data:authData,error:authError}=await admin.auth.getUser(jwt);
  if(authError||!authData.user)return reply({ok:false,error:"Invalid or expired dashboard session."},401);
  const {data:profile,error:profileError}=await admin.from("profiles").select("role,status").eq("id",authData.user.id).maybeSingle();
  if(profileError||!profile||profile.status!=="approved"||profile.role!=="super_admin")return reply({ok:false,error:"Approved Super Admin access required."},403);
  const {data:stored,error:vaultError}=await admin.rpc("tiktok_oauth_token_get");
  if(vaultError||typeof stored!=="string")return reply({ok:false,error:"TikTok is not authorized yet. Connect the TikTok account first.",stage:"authorization"},409);
  let bundle:any;try{bundle=JSON.parse(stored)}catch{return reply({ok:false,error:"Stored TikTok authorization data is invalid. Reconnect TikTok.",stage:"vault"},409)}
  if(bundle.authorized_by&&bundle.authorized_by!==authData.user.id)return reply({ok:false,error:"This TikTok connection belongs to a different dashboard administrator.",stage:"authorization_owner"},403);
  const clientKey=Deno.env.get("TIKTOK_CLIENT_KEY")?.trim(),clientSecret=Deno.env.get("TIKTOK_CLIENT_SECRET")?.trim();
  if(!clientKey||!clientSecret)throw new Error("TikTok developer app credentials are not configured.");
  const tokenRes=await fetch("https://open.tiktokapis.com/v2/oauth/token/",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded","Cache-Control":"no-cache"},body:new URLSearchParams({client_key:clientKey,client_secret:clientSecret,grant_type:"refresh_token",refresh_token:bundle.refresh_token})});
  const token=await tokenRes.json();
  if(!tokenRes.ok||!token.access_token||!token.refresh_token){
   console.error("TikTok refresh failed:",token.error||tokenRes.status);
   return reply({ok:false,error:"TikTok could not refresh the connection. Reauthorize the account.",stage:"token_refresh"},401);
  }
  bundle={...bundle,refresh_token:token.refresh_token,open_id:token.open_id||bundle.open_id,scope:token.scope||bundle.scope,refresh_expires_at:new Date(Date.now()+Number(token.refresh_expires_in||0)*1000).toISOString(),last_refreshed_at:new Date().toISOString()};
  const {error:saveError}=await admin.rpc("tiktok_oauth_token_upsert",{p_token_bundle:JSON.stringify(bundle)});
  if(saveError)throw new Error("Could not rotate and securely store the TikTok refresh token.");
  const fields="open_id,display_name,avatar_url,username,follower_count,following_count,likes_count,video_count";
  let userRes=await fetch("https://open.tiktokapis.com/v2/user/info/?fields="+fields,{headers:{Authorization:"Bearer "+token.access_token}});
  let userData=await userRes.json();
  if(!userRes.ok||userData.error?.code!=="ok"){
   userRes=await fetch("https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url,username",{headers:{Authorization:"Bearer "+token.access_token}});
   userData=await userRes.json();
  }
  if(!userRes.ok||userData.error?.code!=="ok"||!userData.data?.user)return reply({ok:false,error:userData.error?.message||"TikTok profile report unavailable.",stage:"profile"},502);
  const videoFields="id,create_time,cover_image_url,share_url,video_description,duration,like_count,comment_count,share_count,view_count";
  const videoRes=await fetch("https://open.tiktokapis.com/v2/video/list/?fields="+videoFields,{method:"POST",headers:{Authorization:"Bearer "+token.access_token,"Content-Type":"application/json"},body:JSON.stringify({max_count:20})});
  const videoData=await videoRes.json();
  if(!videoRes.ok||videoData.error?.code!=="ok")return reply({ok:false,error:videoData.error?.message||"TikTok video report unavailable.",stage:"videos",profile:userData.data.user,scopes:bundle.scope||"",fetched_at:new Date().toISOString()},502);
  const videos=(videoData.data?.videos||[]).map((v:any)=>({id:v.id,create_time:v.create_time??null,cover_image_url:v.cover_image_url||null,share_url:v.share_url||null,video_description:v.video_description||"",duration:v.duration??null,view_count:v.view_count??null,like_count:v.like_count??null,comment_count:v.comment_count??null,share_count:v.share_count??null}));
  const sum=(k:string)=>videos.reduce((a:number,v:any)=>a+(Number.isFinite(Number(v[k]))?Number(v[k]):0),0);
  return reply({ok:true,fetched_at:new Date().toISOString(),profile:userData.data.user,scopes:bundle.scope||"",token:{refresh_succeeded:true,refresh_expires_at:bundle.refresh_expires_at},videos,video_count_returned:videos.length,has_more:!!videoData.data?.has_more,cursor:videoData.data?.cursor??null,video_totals:{views:videos.some((v:any)=>v.view_count!==null)?sum("view_count"):null,likes:videos.some((v:any)=>v.like_count!==null)?sum("like_count"):null,comments:videos.some((v:any)=>v.comment_count!==null)?sum("comment_count"):null,shares:videos.some((v:any)=>v.share_count!==null)?sum("share_count"):null},limitations:["Display API returns current public profile and video counters, not historical daily analytics or creator audience demographics. Video totals are sums for the returned recent videos only."]});
 }catch(error){console.error("tiktok-analytics:",error instanceof Error?error.message:"Unexpected error");return reply({ok:false,error:"TikTok analytics could not be retrieved. Check the connection and developer app configuration."},500)}
});