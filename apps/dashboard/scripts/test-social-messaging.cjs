const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript'),crypto=require('node:crypto');
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,company=id(1),thread=id(50),account={companyId:company,brokerId:id(11),role:'owner',name:'Owner'};
const messages=new Map(),batches=new Map(),calls=[],network=[];let provider='ok',nextId=100;
let clockOffset=0,aiThread=null;
let savedAccount={id:id(55),company_id:company,channel:'instagram',account_id:'456',page_id:'123',enabled:true,token_ciphertext:'protected',api_version:'v26.0'};
class TestDate extends Date { static now(){return Date.now()+clockOffset;} }
async function db(resource,options={}){
 calls.push(resource);const b=options.body;
 if(resource==='rpc/receive_social_postback'){
  if(provider==='schema-old')throw Error('postback migration not installed');
  assert.equal(options.method,'POST');
  assert.deepEqual({...b},{p_account_id:id(55),p_lead_id:id(51),p_recipient_id:'777',p_external_id:'postback:'+'a'.repeat(64),
   p_content:'Clicou em “Visita”',p_occurred_at:null,p_company_id:company,p_channel:'instagram',p_login_provider:'instagram'});
  return {saved:true,threadId:thread,companyId:company,leadId:id(51),messageId:id(53)};
 }
 if(resource==='rpc/enqueue_social_batch'){
  assert.equal(b.p_company_id,company);const old=batches.get(b.p_key);const signature=JSON.stringify([b.p_thread_id,b.p_parts,b.p_source,b.p_actor_id]);if(old){assert.equal(signature,old.signature);return old.ids;}
  const ids=b.p_parts.map(p=>{const key=id(++nextId);messages.set(key,{id:key,company_id:company,thread_id:thread,content:p.content,media_urls:p.media,source:b.p_source,status:'pending',direction:'outgoing',occurred_at:new Date().toISOString()});return key;});batches.set(b.p_key,{ids,signature});return ids;
 }
 if(resource==='rpc/claim_social_message'){const m=messages.get(b.p_message_id);if(m.status!=='pending')return null;m.status='sending';return{messageId:m.id,threadId:thread,accountId:id(55),recipientId:'777',content:m.content,mediaUrls:m.media_urls,deliveryProtocol:provider==='schema-old'?undefined:'manual-review-v1'};}
 if(resource==='rpc/finish_social_message'){
  const m=messages.get(b.p_message_id);assert.equal(b.p_company_id,company);if(provider==='finish-missing')return null;if(provider==='schema-old')throw Error('finish_social_message is not installed');
  // The live finish RPC rejects an empty or space-only external ID on a sent row.
  if(b.p_status==='sent' && !b.p_external_id?.trim()) throw Error('social_invalid: empty receipt');
  if(m.status==='sending'||m.status==='unknown'&&b.p_status==='sent'){
   Object.assign(m,{status:b.p_status,external_id:b.p_external_id,error_code:b.p_error_code,error_message:b.p_error_message});
   if(b.p_status!=='sent')for(const batch of batches.values())if(batch.ids.includes(m.id))for(const key of batch.ids){const sibling=messages.get(key);if(sibling.status==='pending')Object.assign(sibling,{status:'failed',error_code:'previous_part_failed'});}
  }
  return m.status;
 }
 if(resource.startsWith('social_accounts?')){assert.ok(resource.includes(`company_id=eq.${company}`));return[savedAccount];}
 if(resource.startsWith('social_threads?'))return aiThread?[aiThread]:[];
 if(resource.startsWith('leads?'))return[{id:id(51),name:'Lead',interest_profile:{}}];
 if(resource.startsWith('social_messages?')){
  if(resource.includes('order=occurred_at.desc')){
   const filter=new URLSearchParams(resource.split('?')[1]);
   assert.equal(filter.get('company_id'),'eq.'+company);assert.equal(filter.get('thread_id'),'eq.'+thread);
   assert.equal(filter.get('or'),'(media_type.is.null,media_type.neq.postback)','AI history must skip button activity before limiting rows');
   return [...messages.values()].filter(m=>m.media_type!=='postback');
  }
  const q=new URLSearchParams(resource.split('?')[1]);assert.equal(q.get('company_id'),`eq.${company}`);let rows=[...messages.values()];if(q.has('or'))return rows.filter(m=>m.direction==='outgoing'&&['human','workflow'].includes(m.source)&&(['pending','sending'].includes(m.status)||m.status==='unknown'&&!m.delivery_reviewed_at)).slice(0,1);if(q.get('id')?.startsWith('eq.'))rows=rows.filter(m=>m.id===q.get('id').slice(3));if(q.get('id')?.startsWith('in.'))rows=rows.filter(m=>q.get('id').includes(m.id));if(q.has('status'))rows=rows.filter(m=>m.status===q.get('status').slice(3));if(options.method==='PATCH'){rows.forEach(m=>Object.assign(m,b));return undefined;}return rows;
 }
 throw Error(`Unexpected resource ${resource}`);
}
const cache=new Map();function load(file){if(cache.has(file))return cache.get(file);const mod={exports:{}};cache.set(file,mod.exports);const src=ts.transpileModule(fs.readFileSync(path.join(__dirname,'../lib',file+'.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;vm.runInNewContext(src,{module:mod,exports:mod.exports,require:s=>s==='node:crypto'?crypto:s==='./supabase'?{supabaseServiceRequest:db}:s==='./tenant-context'?{currentAccount:()=>account}:s==='./social-connections'?{decryptSocialToken:value=>value==='protected-ig'?'instagram-token':'test-token',encryptSocialToken:()=> 'protected'}:s==='./meta-social'?{socialLeadId:()=>id(51),socialLoginProvider:value=>value===undefined||value==='facebook'?'facebook':value==='instagram'?'instagram':null}:load(s.slice(2)),Buffer,Date:TestDate,URL,AbortSignal,process:{env:{META_APP_SECRET:'test-secret',META_INSTAGRAM_APP_SECRET:'instagram-secret'}},fetch:async(url,options)=>{network.push({url,body:JSON.parse(options.body)});assert.equal(url,savedAccount.login_provider==='instagram'?'https://graph.instagram.com/v26.0/456/messages':'https://graph.facebook.com/v26.0/123/messages');assert.equal(JSON.parse(options.body).recipient.id,'777');assert.equal(options.headers.Authorization,savedAccount.login_provider==='instagram'?'Bearer instagram-token':'Bearer test-token');assert.equal(options.redirect,'error');if(provider==='timeout')throw new Error('simulated network interruption');if(provider==='rate')return Response.json({error:{code:4}},{status:429});if(provider==='slow')clockOffset+=12000;
if(provider==='empty-receipt')return Response.json({message_id:'',recipient_id:'777'});
if(provider==='blank-receipt')return Response.json({message_id:'   ',recipient_id:'777'});
if(provider==='wrong-recipient')return Response.json({message_id:'mid.other',recipient_id:'778'});
if(provider==='sweep-late'){
 const active=[...messages.values()].find(m=>m.status==='sending');assert.ok(active);active.status='unknown';active.error_code='dispatch_interrupted';
 for(const batch of batches.values())if(batch.ids.includes(active.id))for(const key of batch.ids){const sibling=messages.get(key);if(sibling.status==='pending')Object.assign(sibling,{status:'failed',error_code:'manual_interrupted'});}
}
return Response.json({message_id:`mid.${network.length}`,recipient_id:'777'});}},{filename:file});return mod.exports;}
(async()=>{
 const m=load('social-messaging'),model=load('social-model');
 const sent=await m.sendSocialMessage({threadId:thread,content:'Texto',requestId:id(70),images:['https://cdn.facebook.com/photo.jpg']});assert.equal(sent.messages.length,2);assert.ok(sent.messages.every(m=>m.status==='sent'));assert.equal(network.length,2);assert.equal(network[0].body.message.text,'Texto');assert.equal(network[1].body.message.attachment.type,'image');
 await m.sendSocialMessage({threadId:thread,content:'Texto',requestId:id(70),images:['https://cdn.facebook.com/photo.jpg']});assert.equal(network.length,2,'HTTP replay does not dispatch again');
 provider='timeout';const uncertain=await m.sendSocialMessage({threadId:thread,content:'Maybe',requestId:id(71)});assert.equal(uncertain.messages[0].status,'unknown');await m.sendSocialMessage({threadId:thread,content:'Maybe',requestId:id(71)});assert.equal(network.length,3,'uncertain sends never automatically retried');
 provider='rate';const limited=await m.sendSocialMessage({threadId:thread,content:'Rate',requestId:id(72),images:['https://cdn.facebook.com/photo.jpg']});assert.equal(limited.messages[0].status,'failed');assert.equal(limited.messages[1].status,'failed');assert.equal(network.length,4,'later parts not sent after refusal');
 assert.equal(m.socialSendFailure(400,{error:{code:190}}).code,'token_expired');assert.equal(m.socialSendFailure(400,{error:{error_subcode:2534022}}).code,'window_closed');assert.equal(m.socialSendFailure(503,{}).uncertain,true);
 await assert.rejects(()=>m.sendSocialMessage({threadId:thread,content:'x',requestId:id(73),images:['file:///secret']}));
 const beforeDeadline=calls.length;
 await assert.rejects(()=>m.sendSocialMessage({threadId:thread,content:'Expired',requestId:id(74),deadline:TestDate.now()+1000}),/preparação demorou/);
 assert.equal(calls.length,beforeDeadline,'expired preparation cannot even enqueue an intent');
 provider='slow';const beforeSlow=network.length,slowInput={threadId:thread,content:'Six parts',requestId:id(75),images:Array.from({length:5},(_,n)=>`https://cdn.facebook.com/photo-${n}.jpg`)};
 const bounded=await m.sendSocialMessage(slowInput);
 assert.equal(network.length-beforeSlow,3,'bounded request stops before starting the fourth slow provider send');
 assert.equal(bounded.messages.filter(item=>item.status==='sent').length,3);
 assert.equal(bounded.messages.filter(item=>item.status==='failed').length,3);
 assert([...messages.values()].filter(item=>item.error_code==='manual_deadline').length===3,'unsent manual parts are persisted as not sent, not a future queue');
 await m.sendSocialMessage(slowInput);assert.equal(network.length-beforeSlow,3,'retry never dispatches cancelled or confirmed parts');
 clockOffset=0;
 provider='sweep-late';const beforeLate=network.length;
 const lateInput={threadId:thread,content:'Late receipt after sweep',images:['https://cdn.facebook.com/late.jpg'],requestId:id(76)};
 const late=await m.sendSocialMessage(lateInput);assert.deepEqual(late.messages.map(item=>item.status),['sent','failed']);
 await m.sendSocialMessage(lateInput);assert.equal(network.length,beforeLate+1,'late receipt refines history without restarting cancelled photos or replaying the send');
 provider='ok';savedAccount={...savedAccount,login_provider:'instagram',page_id:'456',token_ciphertext:'protected-ig',token_expires_at:new Date(Date.now()+86400000).toISOString()};
 const native=await m.sendSocialMessage({threadId:thread,content:'Resposta pelo Instagram',images:['https://cdninstagram.com/photo.jpg'],requestId:id(80)});
 assert.ok(native.messages.every(item=>item.status==='sent'));
 const nativeRequests=network.slice(-2);assert.ok(nativeRequests.every(item=>new URL(item.url).hostname==='graph.instagram.com'));
 assert.deepEqual(nativeRequests[0].body,{recipient:{id:'777'},message:{text:'Resposta pelo Instagram'}});
 assert.deepEqual(nativeRequests[1].body,{recipient:{id:'777'},message:{attachments:[{type:'image',payload:{url:'https://cdninstagram.com/photo.jpg'}}]}});
 const boundary=await m.sendSocialMessage({threadId:thread,content:'é'.repeat(500),requestId:id(81)});assert.equal(boundary.messages[0].status,'sent','native text accepts the documented 1000 UTF-8 byte boundary');
 let beforeRejected=network.length;
 const tooLong=await m.sendSocialMessage({threadId:thread,content:'é'.repeat(501),requestId:id(82)});assert.equal(tooLong.messages[0].status,'failed');assert.equal(network.length,beforeRejected,'UTF-8 overflow never reaches Instagram');
 const liveNative={...savedAccount};
 for(const [number,patch] of [[83,{token_expires_at:new Date(Date.now()-1).toISOString()}],[84,{token_expires_at:null}],[85,{token_expires_at:'invalid'}],[86,{login_provider:'unknown'}],[87,{channel:'facebook'}],[88,{page_id:'123'}]]){
  savedAccount={...liveNative,...patch};const stopped=await m.sendSocialMessage({threadId:thread,content:'Must not send',requestId:id(number)});assert.equal(stopped.messages[0].status,'failed');assert.equal(network.length,beforeRejected,'invalid provider/identity or expired credentials cannot fall back to Facebook');
 }
 savedAccount={...liveNative,login_provider:'facebook',channel:'facebook',account_id:'123',page_id:'123',token_ciphertext:'protected',token_expires_at:null};
 const facebook=await m.sendSocialMessage({threadId:thread,content:'Página Facebook preservada',requestId:id(89)});assert.equal(facebook.messages[0].status,'sent');
 assert.equal(network.at(-1).body.messaging_type,'RESPONSE');assert.equal(network.at(-1).body.appsecret_proof,crypto.createHmac('sha256','test-secret').update('test-token').digest('hex'));
 const liveFacebook=savedAccount;
 let caseNumber=100;
 for(const connection of [liveNative,liveFacebook]){
  savedAccount=connection;
  for(const outcome of ['empty-receipt','blank-receipt','wrong-recipient']){
   provider=outcome;
   const before=network.length;
   const input={threadId:thread,content:'Receipt check',images:['https://cdn.facebook.com/photo.jpg'],requestId:id(caseNumber++)};
   const result=await m.sendSocialMessage(input);
   assert.deepEqual(result.messages.map(row=>row.status),['unknown','failed'],connection.channel+' '+outcome);
   assert.equal(messages.get(result.messages[0].id).error_code,'confirmation_missing');
   await m.sendSocialMessage(input);
   assert.equal(network.length,before+1,'ambiguous receipt cannot send the photo or repeat the text');
  }
 }
 provider='ok';
 aiThread={id:thread,company_id:company,lead_id:id(51),account_id:id(55),mode:'automatic',assigned_broker_id:null,last_inbound_at:new Date().toISOString(),last_inbound_message_id:id(90)};
 const blockedStart=calls.length;
 assert.equal(await m.readSocialThreadForAI(company,thread),null,'unreviewed manual uncertainty blocks AI before a paid turn');
 assert.ok(calls.slice(blockedStart).every(resource=>!resource.startsWith('leads?')),'manual blockers are checked before reading customer context');
 for(const message of messages.values())if(message.status==='unknown')message.delivery_reviewed_at=new Date().toISOString();
 assert.equal((await m.readSocialThreadForAI(company,thread)).channel,'facebook','legacy account without expiry remains eligible for AI');
 savedAccount={...liveNative};
 assert.equal((await m.readSocialThreadForAI(company,thread)).channel,'instagram','valid native account remains eligible for AI');
 const noAiNetwork=network.length;
 for(const patch of [{enabled:false},{token_ciphertext:null},{token_expires_at:new Date(Date.now()-1).toISOString()},{token_expires_at:null},{token_expires_at:'invalid'},{login_provider:'unknown'},{login_provider:null},{channel:'facebook'},{page_id:'123'},{account_id:'bad'},{api_version:'bad'}]){
  savedAccount={...liveNative,...patch};const start=calls.length;
  assert.equal(await m.readSocialThreadForAI(company,thread),null,'unusable authorization stops queued AI');
  assert.ok(calls.slice(start).every(resource=>!resource.startsWith('leads?')&&!resource.startsWith('social_messages?')),'invalid authorization is rejected before loading the lead or conversation for AI');
 }
 savedAccount={...liveNative,login_provider:'facebook',page_id:'123',token_expires_at:new Date(Date.now()-1).toISOString()};
 assert.equal(await m.readSocialThreadForAI(company,thread),null,'known expiry is enforced for legacy accounts too');
 savedAccount={...savedAccount,token_expires_at:undefined};
 assert.equal((await m.readSocialThreadForAI(company,thread)).channel,'instagram','legacy Instagram without expiry still works');
 assert.equal(network.length,noAiNetwork,'AI eligibility checks never dispatch external messages');
 aiThread=null;
 const click={kind:'instagram',connection:{companyId:company,instagramId:'456',loginProvider:'instagram',databaseId:id(55)},senderId:'777',
  mediaType:'postback',externalId:'postback:'+'a'.repeat(64),text:'Clicou em “Visita”'};
 assert.equal((await m.receiveSocialMessage(click)).saved,true);
 const beforeMigration=calls.length;provider='schema-old';
 await assert.rejects(()=>m.receiveSocialMessage(click),/postback migration not installed/);
 assert.deepEqual(calls.slice(beforeMigration),['rpc/receive_social_postback'],'missing migration must not fall back to an answerable message');
 provider='ok';
 await assert.rejects(()=>m.receiveSocialMessage({kind:'instagram',connection:{companyId:company,instagramId:'456',loginProvider:'instagram'},senderId:'777',externalId:'native-without-binding'}),/incompleta/,'native webhook cannot create a legacy environment binding');
 const profile=model.publicSocialProfile({regions:['Centro'],summaryConfirmed:true,socialSenderId:'sensitive',socialMessages:[{text:'private'}],financingIntent:'Sim'});assert.equal(profile.summaryConfirmed,true);assert.equal(profile.socialSenderId,undefined);assert.equal(profile.socialMessages,undefined);
 assert.ok(calls.every(resource=>!resource.includes('message_outbox')&&!resource.startsWith('messages?')));
 provider='finish-missing';savedAccount={...liveNative};const beforeMissing=network.length;
 const missing=await m.sendSocialMessage({threadId:thread,content:'Missing persisted outcome',images:['https://cdninstagram.com/missing.jpg'],requestId:id(95)});
 assert.equal(network.length,beforeMissing+1,'missing persisted result cannot allow the next photo to be sent');
 assert.equal(missing.messages[0].status,'sending');assert.equal(missing.messages[1].status,'failed');
 provider='schema-old';const beforeSchema=network.length;
 await assert.rejects(()=>m.sendSocialMessage({threadId:thread,content:'Migration required',requestId:id(96)}),/not installed/);
 assert.equal(network.length,beforeSchema,'application deployed before its migration must stop before contacting Meta');
 assert.equal([...messages.values()].find(message=>message.content==='Migration required').status,'sending','an old claim can remain sending until the migration enables conservative recovery; no non-atomic fallback');
 console.log('PASS social dispatch: isolated native Instagram/Facebook hosts and credentials, documented native text/image payloads, UTF-8 cap, expiry and invalid-provider denial, persistent dedup, uncertain no-retry, rate abort, safe profile and no WhatsApp fallback.');
})().catch(error=>{console.error(error);process.exit(1);});
