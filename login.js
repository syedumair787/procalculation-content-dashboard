/* Independent ProCalculation login bootstrap.
   Kept separate from the dashboard's analytics/workspace script so a failure
   elsewhere in index.html cannot silently disable the sign-in button. */
(function(){
 'use strict';
 const SUPABASE_URL='https://ntvnnlrmwibbsloiygnn.supabase.co';
 const SUPABASE_PUBLISHABLE_KEY='sb_publishable_WViM5atTlboYiYlxML1yJg_Z2AbjfQa';
 let client=null;
 let inFlight=false;
 function init(){
  const form=document.getElementById('loginForm');
  const button=form?.querySelector('button[type="submit"]');
  const email=document.getElementById('loginEmail');
  const password=document.getElementById('loginPassword');
  const message=document.getElementById('authMessage');
  if(!form||!button||!email||!password||!message)return;
  const say=value=>{message.textContent=value;};
  if(!window.supabase?.createClient){
   say('Login could not start: the Supabase library did not load. Check your connection or browser content blocker, then reload.');
   return;
  }
  try{
   client=window.supabase.createClient(SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,{
    auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}
   });
  }catch(error){
   say('Login could not initialise: '+(error?.message||String(error)));
   return;
  }
  async function signIn(){
   if(inFlight)return;
   if(!email.checkValidity()){email.reportValidity();return;}
   if(!password.value){password.focus();say('Enter your password.');return;}
   inFlight=true;button.disabled=true;button.textContent='Signing in…';
   say('Connecting to ProCalculation authentication…');
   try{
    const {data,error}=await client.auth.signInWithPassword({
     email:email.value.trim().toLowerCase(),
     password:password.value
    });
    if(error)throw error;
    if(!data?.user)throw new Error('Authentication returned no user.');
    say('Credentials accepted. Checking your dashboard permissions…');
    if(typeof window.checkAccess==='function'){
     await window.checkAccess();
     const authPanel=document.getElementById('authPanel');
     if(!authPanel?.classList.contains('hidden')&&!message.textContent){
      say('Signed in, but dashboard access could not be confirmed. Please contact the administrator.');
     }
    }else{
     say('Your credentials were accepted, but the dashboard application did not initialise. The login request succeeded; the dashboard needs a JavaScript startup fix.');
     console.error('ProCalculation: checkAccess() is unavailable; main dashboard script may have failed to initialise.');
    }
   }catch(error){
    say('Sign-in failed: '+(error?.message||String(error)));
    console.error('ProCalculation independent login error:',error);
   }finally{
    inFlight=false;button.disabled=false;button.textContent='Sign in';
   }
  }
  // Capture the click so the browser's native submit path cannot swallow feedback.
  button.addEventListener('click',event=>{event.preventDefault();signIn();},true);
  form.addEventListener('submit',event=>{event.preventDefault();signIn();},true);
  window.proCalculationLoginReady=true;
 }
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});
 else init();
})();