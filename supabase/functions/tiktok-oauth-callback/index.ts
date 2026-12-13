import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const PROJECT_URL = "https://ntvnnlrmwibbsloiygnn.supabase.co";
const REDIRECT_URI = PROJECT_URL + "/functions/v1/tiktok-oauth-callback";
function page(title: string, message: string, status = 200) {
  return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body style="font:16px system-ui;max-width:680px;margin:12vh auto;padding:24px;color:#182230"><h2>${title}</h2><p>${message}</p><p>You may close this tab and return to the ProCalculation dashboard.</p></body></html>`, {status,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
}
Deno.serve(async (req: Request) => {
  if (req.method !== "GET") return page("Method not allowed","Please restart TikTok authorization.",405);
  const u = new URL(req.url), code = u.searchParams.get("code"), state = u.searchParams.get("state"), providerError = u.searchParams.get("error");
  if (providerError) return page("TikTok authorization not completed","TikTok returned: "+providerError+". Please restart the connection.",400);
  if (!code || !state || state.length < 40) return page("Invalid authorization response","The response was incomplete. Please restart the connection.",400);
  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || PROJECT_URL;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const clientKey = Deno.env.get("TIKTOK_CLIENT_KEY")?.trim();
    const clientSecret = Deno.env.get("TIKTOK_CLIENT_SECRET")?.trim();
    if (!serviceKey || !clientKey || !clientSecret) throw new Error("Server OAuth configuration is incomplete.");
    const admin = createClient(supabaseUrl, serviceKey, {auth:{persistSession:false}});
    const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(state));
    const stateHash = Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
    const {data:initiatingUserId,error:stateError} = await admin.rpc("tiktok_oauth_state_consume",{p_state_hash:stateHash});
    if (stateError || !initiatingUserId) return page("Authorization link expired","This link is invalid, expired or already used. Please start again.",400);
    const {data:initiator,error:initiatorError}=await admin.from("profiles").select("role,status").eq("id",initiatingUserId).maybeSingle();
    if(initiatorError||!initiator||initiator.status!=="approved"||initiator.role!=="super_admin")return page("Dashboard access changed","The account that initiated authorization is no longer an approved Super Admin.",403);
    const tokenRes = await fetch("https://open.tiktokapis.com/v2/oauth/token/",{
      method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded","Cache-Control":"no-cache"},
      body:new URLSearchParams({client_key:clientKey,client_secret:clientSecret,code,grant_type:"authorization_code",redirect_uri:REDIRECT_URI})
    });
    const token = await tokenRes.json();
    if (!tokenRes.ok || !token.access_token || !token.refresh_token || !token.open_id) {
      console.error("TikTok token exchange failed:",token.error||tokenRes.status);
      return page("TikTok connection failed","TikTok could not complete the token exchange. Check the registered redirect URI and app approval.",502);
    }
    const profileUrl = "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url,username,follower_count,following_count,likes_count,video_count";
    let profileRes = await fetch(profileUrl,{headers:{Authorization:"Bearer "+token.access_token}});
    let profileData = await profileRes.json();
    if (!profileRes.ok || profileData.error?.code !== "ok") {
      const fallbackUrl = "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url,username";
      profileRes = await fetch(fallbackUrl,{headers:{Authorization:"Bearer "+token.access_token}});
      profileData = await profileRes.json();
    }
    const user = profileData.data?.user;
    if (!profileRes.ok || !user || user.open_id !== token.open_id) {
      console.error("TikTok profile verification failed:",profileData.error?.code||profileRes.status);
      return page("TikTok profile verification failed","Authorization succeeded, but the account profile could not be verified. No token was stored.",502);
    }
    const bundle = {
      refresh_token:token.refresh_token,open_id:token.open_id,scope:token.scope||"",
      refresh_expires_at:new Date(Date.now()+Number(token.refresh_expires_in||0)*1000).toISOString(),
      profile:{display_name:user.display_name||"",username:user.username||"",avatar_url:user.avatar_url||"",follower_count:user.follower_count??null,following_count:user.following_count??null,likes_count:user.likes_count??null,video_count:user.video_count??null},
      authorized_by:initiatingUserId,connected_at:new Date().toISOString()
    };
    const {error:saveError}=await admin.rpc("tiktok_oauth_token_upsert",{p_token_bundle:JSON.stringify(bundle)});
    if(saveError) throw new Error("Could not securely store the TikTok refresh token.");
    return page("TikTok connected successfully","The TikTok account was authorized and verified. Return to ProCalculation and refresh TikTok Analytics.");
  } catch(error) {
    console.error("tiktok-oauth-callback:",error instanceof Error?error.message:"Unexpected error");
    return page("Connection setup error","The authorization response could not be securely saved. Please contact the dashboard administrator.",500);
  }
});