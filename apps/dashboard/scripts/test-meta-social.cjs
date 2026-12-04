const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript'),crypto=require('node:crypto');
const company='11111111-1111-4111-a111-111111111111',other='22222222-2222-4222-a222-222222222222',calls=[],received=[],rows=new Map();let graphFailure=false;
async function db(resource,options={}){calls.push({resource,options});if(options.method==='POST'){const row=options.body;if(rows.has(row.id))return[];rows.set(row.id,row);return[{id:row.id}];}const q=new URLSearchParams(resource.split('?')[1]);assert.equal(q.get('company_id'),`eq.${company}`);return rows.has(q.get('id').slice(3))?[{id:q.get('id').slice(3)}]:[];}
const cache=new Map();function load(name){if(cache.has(name))return cache.get(name);const mod={exports:{}};cache.set(name,mod.exports);const src=ts.transpileModule(fs.readFileSync(path.join(__dirname,'../lib',name+'.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;vm.runInNewContext(src,{module:mod,exports:mod.exports,require:s=>s==='node:crypto'?crypto:s==='./supabase'?{supabaseServiceRequest:db}:s==='./social-messaging'?{receiveSocialMessage:async e=>{received.push(e);return{saved:true,threadId:'thread',leadId:'lead'};}}:s==='./lead-import'?{importPhone:s=>s.replace(/\D/g,'')}:s==='./leads'?{analyzeLead:()=>({score:0,temperature:'Frio'}),explainProfile:()=>''}:load(s.replace('./','')),process:{env:{}},URL,URLSearchParams,Buffer,Date,AbortSignal,fetch:async(url,options)=>{assert.equal(new URL(url).origin,'https://graph.facebook.com');assert.equal(options.headers.Authorization,'Bearer secret');return graphFailure?Response.json({}, {status:403}):Response.json({id:'999',field_data:[{name:'full_name',values:['Pessoa fictícia']},{name:'phone_number',values:['5535999999999']},{name:'objetivo',values:['Comprar']}]});}},{filename:name});return mod.exports;}
(async()=>{
 const m=load('meta-social'),connections=m.socialConnections(JSON.stringify([{companyId:company,pageId:'123',instagramId:'456',enabled:true,accessToken:'secret'},{companyId:other,pageId:'321',instagramId:'654',enabled:true}]));
 assert.equal(m.socialConnections().length,0);assert.throws(()=>m.socialConnections('{}'));assert.throws(()=>m.socialConnections(JSON.stringify([{companyId:company,pageId:'123'},{companyId:other,pageId:'123'}])));
 const message=(entry,sender,mid,text='Olá',extra={})=>({sender:{id:sender},recipient:{id:entry},timestamp:Date.now(),message:{mid,text,...extra}});
 const instagram=m.parseSocialEvents({object:'instagram',entry:[{id:'456',messaging:[message('456','777','ig-1'),message('456','777','echo','Ignore',{is_echo:true}),message('999','777','wrong')]}]},connections);
 assert.equal(instagram.length,1);assert.equal(instagram[0].kind,'instagram');assert.equal(instagram[0].connection.companyId,company);await m.saveSocialEvent(instagram[0]);assert.equal(received.length,1);
 const nativeConnection={...connections[0],pageId:'456',instagramId:'456',channel:'instagram',loginProvider:'instagram',databaseId:'native-account'};
 const nativePayload={object:'instagram',entry:[{id:'456',messaging:[message('456','777','native-1')]}]};
 const native=m.parseSocialEvents(nativePayload,[nativeConnection]);assert.equal(native.length,1);
 assert.notEqual(m.socialLeadId(native[0]),m.socialLeadId(instagram[0]),'same Instagram IDs under different login providers never share a lead');
 assert.equal(m.socialLeadId({...instagram[0],connection:{...instagram[0].connection,loginProvider:'facebook'}}),m.socialLeadId(instagram[0]),'explicit legacy provider preserves every historical lead ID');
 assert.notEqual(m.socialLeadId({...native[0],connection:{...nativeConnection,companyId:other}}),m.socialLeadId(native[0]));
 assert.equal(m.parseSocialEvents({...nativePayload,object:'page'},[nativeConnection]).length,0,'native Instagram never consumes Page notifications');
 assert.equal(m.parseSocialEvents(nativePayload,[{...nativeConnection,channel:'facebook'}]).length,0);
 assert.equal(m.parseSocialEvents(nativePayload,[{...nativeConnection,loginProvider:'unknown'}]).length,0);
 assert.throws(()=>m.socialLeadId({...native[0],connection:{...nativeConnection,loginProvider:'unknown'}}),/configuration_invalid/);
 assert.throws(()=>m.socialConnections(JSON.stringify([{companyId:company,instagramId:'456',loginProvider:'instagram',enabled:true}])),'native connections cannot be provisioned via the legacy environment path');
 const facebook=m.parseSocialEvents({object:'page',entry:[{id:'123',changes:[{field:'leadgen',value:{leadgen_id:'999',page_id:'123'}}],messaging:[message('123','777','fb-1')]}]},connections);
 assert.equal(facebook.length,2);assert.equal(facebook[0].senderId,undefined);assert.equal(facebook[1].senderId,'777');assert.notEqual(m.socialLeadId(facebook[0]),m.socialLeadId(facebook[1]));assert.notEqual(m.socialLeadId(instagram[0]),m.socialLeadId(facebook[1]));
 const photo=m.parseSocialEvents({object:'instagram',entry:[{id:'456',messaging:[message('456','777','photo','',{attachments:[{type:'image',payload:{url:'https://cdn.facebook.com/test.jpg'}}]})]}]},connections)[0];assert.equal(photo.mediaUrls[0],'https://cdn.facebook.com/test.jpg');assert.equal(photo.text,'[Foto recebida]');
 const beforeAudio=received.length;
 for(const [root,entry,binding] of [['instagram','456',nativeConnection],['page','123',connections[0]]]){
  const audioUrl=root==='instagram'?'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=123&signature=synthetic':'https://scontent.xx.fbcdn.net/audio.ogg?signature=synthetic';
  const audioPayload={object:root,entry:[{id:entry,messaging:[message(entry,'777','audio-'+root,'',{attachments:[{type:'audio',payload:{url:audioUrl}}]})]}]};
  const audio=m.parseSocialEvents(audioPayload,[binding])[0];
  assert.equal(audio.mediaType,'audio');assert.equal(audio.mediaUrls?.[0],audioUrl,'verified audio must retain its CDN URL for transcription');
  assert.equal(audio.connection.companyId,company);await m.saveSocialEvent(audio);assert.equal(received.at(-1).mediaUrls[0],audioUrl,'audio URL reaches durable inbox ingestion');
  assert.equal(m.parseSocialEvents(audioPayload,[{...binding,enabled:false}]).length,0);
  assert.equal(m.parseSocialEvents(audioPayload,[{...binding,pageId:'999',instagramId:'999'}]).length,0,'audio does not bypass account matching');
 }
 for(const audioUrl of ['https://lookaside.facebook.com/audio','https://scontent.cdninstagram.com/audio']){
  const audio=m.parseSocialEvents({object:'instagram',entry:[{id:'456',messaging:[message('456','777','audio-host','',{attachments:[{type:'audio',payload:{url:audioUrl}}]})]}]},[nativeConnection])[0];
  assert.equal(audio.mediaUrls?.[0],audioUrl);
 }
 for(const audioUrl of ['http://fbcdn.net/audio','https://fbcdn.net.evil.example/audio','https://evilfbcdn.net/audio','https://127.0.0.1/audio','https://user:password@fbcdn.net/audio','https://fbcdn.net:444/audio','https://untrusted.com/audio','javascript:alert(1)','https://fbsbx.com/audio','https://cdn.fbsbx.com/audio','https://sub.lookaside.fbsbx.com/audio','https://lookaside.fbsbx.com.evil.example/audio','https://lookaside-fbsbx.com/audio','http://lookaside.fbsbx.com/ig_messaging_cdn/','https://user:password@lookaside.fbsbx.com/ig_messaging_cdn/','https://lookaside.fbsbx.com:444/ig_messaging_cdn/']){
  const audio=m.parseSocialEvents({object:'instagram',entry:[{id:'456',messaging:[message('456','777','unsafe-audio','',{attachments:[{type:'audio',payload:{url:audioUrl}}]})]}]},[nativeConnection])[0];
  assert.equal(audio.mediaUrls,undefined,'untrusted audio URL is not persisted for transcription');assert.equal(audio.mediaType,'audio','unsafe audio still leaves a visible channel fallback');
 }
 received.splice(beforeAudio);
 const malicious=m.parseSocialEvents({object:'instagram',entry:[{id:'456',messaging:[message('456','777','bad','',{attachments:[{type:'image',payload:{url:'javascript:alert(1)'}}]})]}]},connections)[0];assert.equal(malicious.mediaUrls,undefined);
 const future=m.parseSocialEvents({object:'instagram',entry:[{id:'456',messaging:[{...message('456','777','future'),timestamp:Date.now()+999999}]}]},connections)[0];assert.equal(future.occurredAt,undefined);
 assert.equal((await m.saveSocialEvent(facebook[0])).created,true);assert.equal((await m.saveSocialEvent(facebook[0])).created,false);assert.equal(rows.size,1);const lead=[...rows.values()][0];assert.equal(lead.source,'Facebook Lead Ads');assert.equal(lead.phone,'5535999999999');
 await m.saveSocialEvent(facebook[1]);assert.equal(received.length,2);assert.equal(received[1].kind,'facebook');assert.equal(rows.size,1,'Messenger never enters Lead Ads ingestion');
 graphFailure=true;await assert.rejects(()=>m.saveSocialEvent({...facebook[0],externalId:'888'}),/social_retrieval_failed/);
 assert.ok(calls.every(c=>!c.resource.includes('message_outbox')&&!c.resource.startsWith('messages')),'no WhatsApp routing');
 console.log('PASS Meta social parsing: tenant/account/channel identity, Messenger distinct from Lead Ads, photos, echoes, delegated durable inbox and retry-safe Lead Ads.');
})().catch(error=>{console.error(error);process.exit(1);});
