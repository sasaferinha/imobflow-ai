const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),ts=require('typescript'),crypto=require('node:crypto');
const company='11111111-1111-4111-a111-111111111111',foreign='22222222-2222-4222-a222-222222222222';
const env={META_APP_SECRET:'test-app-secret',META_INSTAGRAM_APP_SECRET:'native-instagram-secret',META_INSTAGRAM_WEBHOOK_VERIFY_TOKEN:'instagram-token',META_SOCIAL_WEBHOOK_VERIFY_TOKEN:'social-token',META_WHATSAPP_WEBHOOK_VERIFY_TOKEN:'whatsapp-token',META_SOCIAL_CONNECTIONS:JSON.stringify([{companyId:company,pageId:'123',instagramId:'456',accessToken:'secret-never-output',enabled:true},{companyId:foreign,pageId:'234',instagramId:'567',accessToken:'foreign-secret',enabled:true}])};
const sessions=new Map([['a'.repeat(64),'owner'],['b'.repeat(64),'broker']].map(([token,role])=>[crypto.createHash('sha256').update(token).digest('hex'),{broker_id:`${role}-example`,company_id:company,name:'Synthetic user',company:'Synthetic company',role}]));
const calls=[],saved=[],afterTasks=[];let failSave=false,extraConnections=[],onlyExtras=false,inboxResult=false;
async function db(resource,options={}){
  calls.push({resource,options});
  if(resource==='rpc/account_session')return sessions.has(options.body.p_hash)?[sessions.get(options.body.p_hash)]:[];
  assert.match(resource,/^leads\?/);assert.match(resource,new RegExp(`company_id=eq.${company}`));assert.doesNotMatch(resource,new RegExp(foreign));
  return [{id:'social-example',name:'Fictitious contact',source:'Instagram Direct',created_at:'2026-10-09T12:00:00Z',details:'Synthetic message',interest_profile:{socialMessages:[{id:'m1',text:'Synthetic',at:'2026-10-09T12:00:00Z'}]}}];
}
const cache=new Map();
function load(file){
  if(cache.has(file))return cache.get(file);
  const mod={exports:{}};cache.set(file,mod.exports);
  const requireLocal=specifier=>{
    if(specifier==='next/server')return{NextResponse:Response,NextRequest:Request,after:task=>afterTasks.push(task)};
    if(specifier==='@/lib/supabase'||specifier==='./supabase')return{supabaseRequest:db,supabaseServiceRequest:db};
    if(specifier==='@/lib/meta-social')return{...load('lib/meta-social.ts'),saveSocialEvent:async event=>{if(failSave)throw Error('synthetic-failure');saved.push(event);return inboxResult?{saved:true,companyId:event.connection.companyId,threadId:'synthetic-thread',leadId:'synthetic-lead',messageId:'synthetic-message'}:{created:true};}};
    if(specifier==='@/lib/social-connections')return{activeSocialConnections:async filter=>[...(onlyExtras?[]:load('lib/meta-social.ts').socialConnections()),...extraConnections].filter(c=>!filter.companyId||c.companyId===filter.companyId)};
    if(specifier==='./lead-import')return{importPhone:input=>input.replace(/\D/g,'')};
    if(specifier==='./leads')return{analyzeLead:()=>({score:0,temperature:'Frio'}),explainProfile:()=>''};
    if(specifier.startsWith('@/'))return load(specifier.slice(2)+'.ts');
    if(specifier.startsWith('.'))return load(path.posix.normalize(path.posix.join(path.posix.dirname(file),specifier))+'.ts');
    return require(specifier);
  };
  const source=ts.transpileModule(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  vm.runInNewContext(source,{module:mod,exports:mod.exports,require:requireLocal,Date,Buffer,URL,URLSearchParams,Request,Response,Headers,AbortSignal,process:{env},console:{error:()=>{}},fetch:()=>{throw Error('External network denied in route test');}},{filename:file});return mod.exports;
}
const signature=(body,secret=env.META_APP_SECRET)=>`sha256=${crypto.createHmac('sha256',secret).update(body).digest('hex')}`;
function request(method,{token,query='',body,headers={}}={}){
  const req=new Request(`https://app.example.invalid/api/integrations/meta/social${query?'?'+query:''}`,{method,headers:{...headers},...(body===undefined?{}:{body})});
  req.nextUrl=new URL(req.url);req.cookies={get:name=>name==='imobflow_session'&&token?{value:token}:undefined};return req;
}
(async()=>{
  const api=load('app/api/integrations/meta/social/route.ts');
  assert.equal((await api.GET(request('GET'))).status,401);
  assert.equal((await api.GET(request('GET',{token:'b'.repeat(64)}))).status,403);
  const status=await api.GET(request('GET',{token:'a'.repeat(64),query:`company_id=${foreign}`}));
  assert.equal(status.status,200);assert.match(status.headers.get('cache-control'),/no-store/);
  const json=await status.json();assert.equal(json.data.facebook,true);assert.equal(json.data.inbox.length,1);assert.doesNotMatch(JSON.stringify(json),/secret-never-output|foreign-secret|accessToken/);
  const challenge='hub.mode=subscribe&hub.challenge=1234&hub.verify_token=';
  assert.equal((await api.GET(request('GET',{query:challenge+'wrong'}))).status,403);
  const accepted=await api.GET(request('GET',{query:challenge+'social-token'}));assert.equal(accepted.status,200);assert.equal(await accepted.text(),'1234');
  delete env.META_SOCIAL_WEBHOOK_VERIFY_TOKEN;
  assert.equal((await api.GET(request('GET',{query:challenge+'whatsapp-token'}))).status,403,'missing social token does not fall back to WhatsApp');
  env.META_SOCIAL_WEBHOOK_VERIFY_TOKEN='social-token';
  const body=JSON.stringify({object:'instagram',entry:[{id:'456',messaging:[{sender:{id:'777'},recipient:{id:'456'},timestamp:Date.now(),message:{mid:'m1',text:'Synthetic inquiry'}}]}]});
  assert.equal((await api.POST(request('POST',{body}))).status,401);assert.equal(saved.length,0);
  assert.equal((await api.POST(request('POST',{body,headers:{'x-hub-signature-256':'sha256=wrong'}}))).status,401);
  assert.equal((await api.POST(request('POST',{body:'{',headers:{'x-hub-signature-256':signature('{')}}))).status,400);
  assert.equal((await api.POST(request('POST',{body:'x'.repeat(262145)}))).status,413);
  assert.equal((await api.POST(request('POST',{body,headers:{'x-hub-signature-256':signature(body)}}))).status,200);
  assert.equal(saved.length,1);assert.equal(saved[0].connection.companyId,company);
  const unknown=JSON.stringify({object:'instagram',entry:[{id:'999',messaging:[{sender:{id:'777'},recipient:{id:'999'},message:{mid:'m2',text:'Ignore unbound account'}}]}]});
  assert.equal((await api.POST(request('POST',{body:unknown,headers:{'x-hub-signature-256':signature(unknown)}}))).status,200);assert.equal(saved.length,1);
  const largeSignedBatch=JSON.stringify({object:'instagram',entry:[{id:'456',messaging:Array.from({length:65},(_,index)=>({sender:{id:'777'},recipient:{id:'456'},timestamp:Date.now()-index*1000,message:{mid:`large-${index}`,text:'Synthetic bounded batch'}}))}]});
  assert.ok(Buffer.byteLength(largeSignedBatch)<262144);
  assert.equal((await api.POST(request('POST',{body:largeSignedBatch,headers:{'x-hub-signature-256':signature(largeSignedBatch)}}))).status,200);
  assert.equal(saved.length,66,'large signed batch progresses instead of failing before processing');
  failSave=true;assert.equal((await api.POST(request('POST',{body,headers:{'x-hub-signature-256':signature(body)}}))).status,503,'failed commit asks Meta retry, not false success');
  delete env.META_APP_SECRET;
  assert.equal((await api.POST(request('POST',{body,headers:{'x-hub-signature-256':'sha256='+'0'.repeat(64)}}))).status,401);
  env.META_APP_SECRET='test-app-secret';failSave=false;
  const native=load('app/api/integrations/meta/instagram/route.ts');
  const nativeSecret=env.META_INSTAGRAM_APP_SECRET;
  const nativeHeaders={'x-hub-signature-256':signature(body,nativeSecret)};
  const nativeConnection={companyId:company,pageId:'456',instagramId:'456',enabled:true,apiVersion:'v26.0',channel:'instagram',loginProvider:'instagram',databaseId:'native-account',accessToken:'native-token-never-output'};
  extraConnections=[nativeConnection];
  assert.equal((await native.GET(request('GET',{query:challenge+'instagram-token'}))).status,200);
  assert.equal((await native.GET(request('GET',{query:challenge+'social-token'}))).status,403,'configured native verification token takes precedence');
  delete env.META_INSTAGRAM_WEBHOOK_VERIFY_TOKEN;
  assert.equal((await native.GET(request('GET',{query:challenge+'social-token'}))).status,200,'shared verification token may be explicitly reused');
  delete env.META_SOCIAL_WEBHOOK_VERIFY_TOKEN;
  assert.equal((await native.GET(request('GET',{query:challenge+'whatsapp-token'}))).status,403);
  env.META_SOCIAL_WEBHOOK_VERIFY_TOKEN='social-token';env.META_INSTAGRAM_WEBHOOK_VERIFY_TOKEN='instagram-token';
  let before=saved.length;
  assert.equal((await native.POST(request('POST',{body,headers:{'x-hub-signature-256':signature(body)}}))).status,401,'Facebook app signature cannot authenticate native Instagram');
  assert.equal((await api.POST(request('POST',{body,headers:nativeHeaders}))).status,401,'Instagram app signature cannot authenticate the legacy app');
  assert.equal(saved.length,before);
  inboxResult=true;
  assert.equal((await native.POST(request('POST',{body,headers:nativeHeaders}))).status,200);
  assert.equal(saved.length,before+1);assert.equal(saved.at(-1).connection.loginProvider,'instagram');assert.equal(saved.at(-1).connection.companyId,company);assert.equal(afterTasks.length,1,'only durable native incoming messages schedule AI');
  inboxResult=false;
  assert.equal((await api.POST(request('POST',{body,headers:{'x-hub-signature-256':signature(body)}}))).status,200);
  assert.equal(saved.length,before+2);assert.equal(saved.at(-1).connection.loginProvider,undefined,'legacy signed event stays with legacy identity despite the same Instagram ID');
  const pageBody=JSON.stringify({object:'page',entry:[{id:'456',messaging:[{sender:{id:'777'},recipient:{id:'456'},message:{mid:'page-native',text:'Must not route'}}]}]});
  before=saved.length;
  assert.equal((await native.POST(request('POST',{body:pageBody,headers:{'x-hub-signature-256':signature(pageBody,nativeSecret)}}))).status,200);assert.equal(saved.length,before,'native endpoint ignores all Page notifications');
  assert.equal((await native.POST(request('POST',{body:unknown,headers:{'x-hub-signature-256':signature(unknown,nativeSecret)}}))).status,200);assert.equal(saved.length,before);
  assert.equal((await native.POST(request('POST',{body:'{',headers:{'x-hub-signature-256':signature('{',nativeSecret)}}))).status,400);
  assert.equal((await native.POST(request('POST',{body:'x'.repeat(262145)}))).status,413);
  assert.equal((await native.POST(request('POST',{body:'',headers:{'content-length':'262145'}}))).status,413);
  onlyExtras=true;
  const nativeOnly=await api.GET(request('GET',{token:'a'.repeat(64)}));const nativeStatus=await nativeOnly.json();assert.equal(nativeStatus.data.facebook,false);assert.equal(nativeStatus.data.instagram,true);assert.doesNotMatch(JSON.stringify(nativeStatus),/native-token-never-output|accessToken/);
  assert.equal((await api.POST(request('POST',{body,headers:{'x-hub-signature-256':signature(body)}}))).status,200);assert.equal(saved.length,before,'Facebook signature never routes a native-only matching account');
  extraConnections=[{...nativeConnection,loginProvider:'facebook'}];
  assert.equal((await native.POST(request('POST',{body,headers:nativeHeaders}))).status,200);assert.equal(saved.length,before,'native signature never routes a legacy-only matching account');
  extraConnections=[{...nativeConnection,loginProvider:'invalid'}];
  assert.equal((await native.POST(request('POST',{body,headers:nativeHeaders}))).status,200);assert.equal(saved.length,before);
  assert.equal((await api.POST(request('POST',{body,headers:{'x-hub-signature-256':signature(body)}}))).status,200);assert.equal(saved.length,before,'invalid provider fails closed on both routes');
  extraConnections=[nativeConnection];failSave=true;
  assert.equal((await native.POST(request('POST',{body,headers:nativeHeaders}))).status,503,'native failed commit requests retry');failSave=false;
  for(const [endpoint,object,entry,connection,secret] of [[native,'instagram','456',nativeConnection,nativeSecret],[api,'page','123',{companyId:company,pageId:'123',enabled:true,apiVersion:'v26.0',channel:'facebook',loginProvider:'facebook',databaseId:'facebook-account'},env.META_APP_SECRET]]){
    extraConnections=[connection];const start=saved.length;
    const audioUrl=object==='instagram'?'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=123&signature=synthetic':'https://scontent.xx.fbcdn.net/voice.ogg?signature=synthetic';
    const audio=JSON.stringify({object,entry:[{id:entry,messaging:[{sender:{id:'777'},recipient:{id:entry},timestamp:Date.now(),message:{mid:'voice-'+object,attachments:[{type:'audio',payload:{url:audioUrl}}]}}]}]});
    const click={sender:{id:'777'},recipient:{id:entry},timestamp:Date.now(),postback:{mid:'click-123',title:'Consulta de visita',payload:'PRIVATE_BUTTON_CODE'}};
    const post=async(messaging,key=secret)=>{
      const body=JSON.stringify({object,entry:[{id:entry,messaging}]});
      return endpoint.POST(request('POST',{body,headers:{'x-hub-signature-256':signature(body,key)}}));
    };
    const taskCount=afterTasks.length;
    inboxResult=true;
    assert.equal((await post([click],'wrong-secret')).status,401);
    assert.equal((await post([{...click,recipient:{id:'999'}},{...click,sender:{id:entry}},
      {...click,postback:{...click.postback,title:' '}},{...click,postback:{...click.postback,mid:undefined}},
      {...click,postback:{...click.postback,is_echo:true}}])).status,200);
    assert.equal(saved.length,start,'no misrouted, unidentifiable or private-only button activity');
    const text={sender:click.sender,recipient:click.recipient,timestamp:click.timestamp,message:{mid:'click-123',text:'Olá'}};
    const batch=await post([text,click,JSON.parse(audio).entry[0].messaging[0]]);
    assert.equal(batch.status,200);
    assert.equal(saved.length,start+3);
    assert.equal(afterTasks.length,taskCount+2,'only text and audio schedule automatic turns');
    const button=saved[start+1];
    assert.equal(button.mediaType,'postback');assert.equal(button.text,'Clicou em “Consulta de visita”');
    assert.equal(button.kind,connection.channel);assert.equal(button.connection.companyId,company);
    assert.equal(button.senderId,'777');assert.equal(button.occurredAt,new Date(click.timestamp).toISOString());
    assert.match(button.externalId,/^postback:[0-9a-f]{64}$/);
    assert.notEqual(button.externalId,saved[start].externalId,'a button may reference an existing message');
    assert.doesNotMatch(JSON.stringify(button),/PRIVATE_BUTTON_CODE/);
    assert.equal((await post([click])).status,200);
    assert.equal(saved.at(-1).externalId,button.externalId,'redelivery has the same database key');
    assert.equal(afterTasks.length,taskCount+2);
    failSave=true;assert.equal((await post([click])).status,503,'never acknowledge a failed click write');failSave=false;
    saved.splice(start);inboxResult=false;
    assert.equal((await endpoint.POST(request('POST',{body:audio}))).status,401);assert.equal(saved.length,start,'unsigned audio cannot reach storage');
    assert.equal((await endpoint.POST(request('POST',{body:audio,headers:{'x-hub-signature-256':signature(audio,secret)}}))).status,200);
    assert.equal(saved.length,start+1);assert.equal(saved.at(-1).connection.companyId,company);assert.equal(saved.at(-1).mediaType,'audio');assert.equal(saved.at(-1).mediaUrls[0],audioUrl,'verified audio keeps the URL in its tenant-bound persisted event');
    const wrongRecipient=audio.replace('"recipient":{"id":"'+entry+'"}','"recipient":{"id":"999"}');
    assert.equal((await endpoint.POST(request('POST',{body:wrongRecipient,headers:{'x-hub-signature-256':signature(wrongRecipient,secret)}}))).status,200);assert.equal(saved.length,start+1,'audio cannot enter a different account inbox');
    for(const unsafeUrl of ['https://fbsbx.com/audio','https://cdn.fbsbx.com/audio','https://sub.lookaside.fbsbx.com/audio','https://lookaside.fbsbx.com.evil.example/audio','https://lookaside-fbsbx.com/audio','http://lookaside.fbsbx.com/ig_messaging_cdn/','https://user:password@lookaside.fbsbx.com/ig_messaging_cdn/','https://lookaside.fbsbx.com:444/ig_messaging_cdn/']){
      const unsafe=audio.replace(audioUrl,unsafeUrl),beforeUnsafe=saved.length;
      assert.equal((await endpoint.POST(request('POST',{body:unsafe,headers:{'x-hub-signature-256':signature(unsafe,secret)}}))).status,200);
      assert.equal(saved.length,beforeUnsafe+1);assert.equal(saved.at(-1).connection.companyId,company);assert.equal(saved.at(-1).mediaUrls,undefined,'signed audio cannot persist an unapproved media URL');assert.equal(saved.at(-1).mediaType,'audio');
    }
  }
  extraConnections=[nativeConnection];
  delete env.META_INSTAGRAM_APP_SECRET;
  assert.equal((await native.POST(request('POST',{body,headers:{'x-hub-signature-256':signature(body)}}))).status,401,'missing Instagram secret never defaults to Facebook app secret');
  assert.equal((await native.POST(request('POST',{body,headers:nativeHeaders}))).status,401);
  assert.ok(calls.every(c=>c.resource==='rpc/account_session'||c.resource.startsWith('leads?')));
  console.log('PASS Meta social/Instagram routes: tenant-scoped status, channel-correct connection state, separate HMAC secrets and provider namespaces, native handshake, bounded payloads, durable AI scheduling, unsigned/cross-app denial and retry on failed commit; no network or sends.');
})().catch(error=>{console.error(error);process.exit(1);});
