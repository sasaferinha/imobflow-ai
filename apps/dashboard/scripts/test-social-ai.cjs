const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const input={companyId:id(1),threadId:id(2),leadId:id(3),messageId:id(4)};
const time = Date.parse('2026-11-26T15:00:00Z');
const incoming = (n, text, age = 0, mediaType = null) => ({
 id: id(n), text, at: new Date(time-age).toISOString(), direction: 'incoming', status: 'received', source: 'client', mediaType,
});
const outgoing = (text, status = 'sent', age = 3000) => ({
 id: id(99), text, at: new Date(time-age).toISOString(), direction: 'outgoing', status, source: 'ai',
});
// Run the same deterministic extraction and tenant policies as production.
// Keep all persistence, timers, provider calls and transcriptions in memory.
const source = new Map();
function load(name, mocks = {}, DateClass = Date) {
 if (!source.has(name)) source.set(name, ts.transpileModule(fs.readFileSync(path.join(__dirname, '../lib', name+'.ts'), 'utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText);
 const mod = {exports:{}};
 vm.runInNewContext(source.get(name), {module:mod, exports:mod.exports, Date:DateClass, console, require:spec => {
  if (mocks[spec]) return mocks[spec];
  if (spec === 'node:crypto' || spec === 'node:util') return require(spec);
  const file = path.posix.join(path.posix.dirname(name), spec);
  if (!['social-model','ai/basic-qualification','ai/natural-qualification','ai/qualification','ai/conversation-understanding','ai/tenant-runtime'].includes(file))
   throw Error('Unmocked dependency '+spec);
  return load(file);
 }}, {filename:name+'.ts'});
 return mod.exports;
}
const {qualificationSummary} = load('ai/qualification');
function fixture(options = {}) {
 let now = time, claims = 0;
 const sent = [], calls = [], finished = [], transcriptions = [], extractions = [], waits = [];
 const profile = {interestProfile:options.profile || {},goal:'Venda',region:'Centro',propertyType:'Casa',budgetMin:null,budgetMax:500000};
 const thread = {...input, mode:'automatic', incomingMessageId:input.messageId, lead:{interest_profile:profile.interestProfile},
  profileSnapshot:profile, messages:options.messages || [incoming(4,'Busco imóvel')], ...options.thread};
 async function db(resource,o = {}) {
  calls.push({resource,...o});
  assert.ok(o.timeoutMs > 0 && o.timeoutMs <= 3000);
  if (resource === 'rpc/claim_social_ai_job') return options.noJob || claims++ ? null : {...input,leaseId:o.body.p_lease_id,attempts:1};
  if (resource === 'rpc/finish_social_ai_job') { finished.push(o.body); return true; }
  if (resource.startsWith('social_messages?')) {
   const q = new URLSearchParams(resource.split('?')[1]);
   assert.equal(q.get('company_id'),'eq.'+input.companyId);
   assert.equal(q.get('thread_id'),'eq.'+input.threadId);
   assert.equal(q.get('id'),'eq.'+id(99));
   assert.equal(q.get('source'),'eq.ai');
   assert.equal(q.get('direction'),'eq.outgoing');
   assert.equal(q.get('select'),'reply_to_id');
   return options.replyTo ? [{reply_to_id:options.replyTo}] : [];
  }
  if (resource.startsWith('social_threads?')) {
   const q = new URLSearchParams(resource.split('?')[1]);
   assert.equal(q.get('company_id'),'eq.'+input.companyId);
   assert.equal(q.get('lead_id'),'eq.'+input.leadId);
   assert.equal(q.get('id'),'eq.'+input.threadId);
   assert.equal(q.get('last_inbound_message_id'),'eq.'+input.messageId);
   assert.equal(q.get('mode'),'eq.automatic');
   assert.equal(o.method,'PATCH');
   assert.deepEqual(JSON.parse(JSON.stringify(o.body)),{mode:'human'});
   return;
  }
  if (resource.startsWith('social_ai_turns?') || resource.startsWith('social_ai_jobs?')) {
   const q = new URLSearchParams(resource.split('?')[1]);
   assert.equal(q.get('company_id'), 'eq.'+input.companyId);
   assert.equal(q.get('thread_id'), 'eq.'+input.threadId);
   const ids = q.get('message_id').slice(4,-1).split(',');
   assert.ok(ids.includes(input.messageId));
   if (resource.startsWith('social_ai_turns?')) return options.prior
    ? [{message_id:input.messageId, reply:'Resposta persistida', handoff:true}]
    : (options.prepared || []).filter(turn => ids.includes(turn.message_id));
   assert.equal(q.get('lead_id'), 'eq.'+input.leadId);
   if (q.get('select').includes('updated_at')) {
    assert.ok(ids.includes(options.replyTo));
    return ids.map(message_id => message_id === options.replyTo
     ? {message_id,status:options.previousStatus || 'done',updated_at:new Date(time+(options.finishedAt ?? 500)).toISOString()}
     : {message_id,status:'running',created_at:new Date(time-(message_id===id(6)?1000:0)).toISOString()});
   }
   assert.equal(q.get('status'), 'neq.failed');
   return ids.filter(key => key !== options.ineligible).map(message_id => ({message_id}));
  }
  if (resource === 'rpc/prepare_social_ai_turn') {
   assert.equal(o.body.p_expected_profile,profile);
   return {ready:!options.conflict, reply:options.prior ? 'Resposta persistida' : o.body.p_reply, handoff:o.body.p_handoff};
  }
  if (resource === 'rpc/finish_social_ai_turn') return;
  throw Error(resource);
 }
 const modules = {
  'node:timers/promises':{setTimeout:async ms => {waits.push(ms); now += ms;}},
  './attendance-turns':{ATTENDANCE_DEBOUNCE_MS:3000},
  './supabase':{supabaseServiceRequest:db},
  './social-messaging':{readSocialThreadForAI:async () => thread,sendSocialAutomatedMessage:async o => {
   sent.push(o); return {messages:[{status:options.status || 'sent'}]};
  }},
  './social-audio':{transcribeSocialAudio:async (...args) => {
   transcriptions.push(args); now += options.audioDelay || 0; return options.transcript || null;
  }},
  './ai/openai-provider':{configuredAIProvider:() => options.provider ? {extractLeadProfile:async request => {
   extractions.push(request);
   now += options.delay || 0;
   if (options.providerError) throw Error('offline');
   return {data:{confidence:1,requestsHumanHandoff:false,extractedFields:{},...options.modelResult}};
  }} : null},
  './ai/tenant-settings-server':{readTenantAISettings:async () => ({automaticMode:'qualify',services:['Venda','Aluguel'],handoffMessage:'',...options.settings})},
 };
 class Clock extends Date { static now(){return now;} }
 const api = load('social-ai', modules, Clock);
 return {api,sent,calls,finished,transcriptions,extractions,waits,now:() => now};
}
async function run(messages, options = {}) {
 const f = fixture({messages,...options});
 await f.api.processSocialAI(input);
 assert.equal(f.sent.length,1,'one response for the most recent eligible turn');
 assert.equal(f.sent[0].requestId,input.messageId);
 const turns = f.calls.filter(call => call.resource === 'rpc/prepare_social_ai_turn');
 assert.equal(turns.length,1);
 const turn = turns[0].body;
 return {...f,turn,patch:JSON.parse(JSON.stringify(turn.p_patch))};
}
(async()=>{
 let f=fixture();await f.api.processSocialAI(input);assert.equal(f.sent.length,1);assert.equal(f.sent[0].requestId,input.messageId);assert.equal(f.finished[0].p_outcome,'done');assert.ok(f.calls.some(c=>c.resource==='rpc/prepare_social_ai_turn'));
 f=fixture({noJob:true});await f.api.processSocialAI(input);assert.equal(f.sent.length,0,'webhook cannot invent an unpersisted job');
 f=fixture({thread:{incomingMessageId:id(9)}});await f.api.processSocialAI(input);assert.equal(f.sent.length,0);assert.equal(f.finished[0].p_outcome,'done','stale event is skipped');
 f=fixture({conflict:true});await f.api.processSocialAI(input);assert.equal(f.sent.length,0,'profile conflict never sends');assert.equal(f.finished[0].p_outcome,'done');
 f=fixture({prior:true,provider:true});await f.api.processSocialAI(input);assert.equal(f.sent[0].content,'Resposta persistida');assert.equal(f.sent[0].requestId,input.messageId);assert.ok(f.calls.some(c=>c.resource==='rpc/finish_social_ai_turn'));
 f=fixture({status:'unknown'});await f.api.processSocialAI(input);assert.equal(f.finished[0].p_outcome,'failed','uncertain provider delivery goes to human, never blind retry');
 f=fixture({status:'sending'});await f.api.processSocialAI(input);assert.equal(f.finished[0].p_outcome,'retry');
 f=fixture({provider:true,delay:15000});const start=f.now();const recovery=await f.api.recoverSocialAI();assert.equal(recovery.deferred,1);assert.equal(f.sent.length,0,'bounded recovery persists retry before deadline');assert.ok(f.now()-start<=20000);assert.equal(f.finished[0].p_error_code,'deadline');
 f=fixture();await f.api.recoverSocialAI(f.now()+5000);assert.equal(f.calls.length,0,'short remaining cron budget does not burn another attempt');
 const burst = [incoming(8,'Quero comprar',4000),incoming(7,'Casa',3000),incoming(6,'Lavras',2000),
  incoming(5,'Centro',1000),incoming(4,'500 mil')];
 f = await run(burst, {provider:true, modelResult:{extractedFields:{propertyType:'APARTMENT', city:'Cidade errada', maxPrice:20000}}});
 assert.deepEqual(f.waits,[3000]);
 assert.deepEqual(f.patch,{purpose:'Venda',propertyType:'Casa',city:'Lavras',regions:['Centro'],budgetMax:500000});
 assert.equal(f.extractions.length,1);
 assert.equal(f.extractions[0].message,'500 mil');
 assert.equal(f.extractions[0].currentProfile.propertyType,'HOUSE');
 assert.equal(f.extractions[0].recentMessages.length,4);
 assert.match(f.sent[0].content,/financiar/);
 f = await run(burst,{provider:true,providerError:true});
 assert.equal(f.patch.budgetMax,500000,'local answers survive provider failure');
 f = await run([incoming(5,'Comprar casa',0),incoming(4,'Lavras')]);
 assert.equal(f.patch.city,'Lavras','same provider timestamp follows creation order');
 assert.match(fs.readFileSync(path.join(__dirname,'../lib/social-messaging.ts'),'utf8'),/order=occurred_at\.desc,created_at\.desc,id\.desc&limit=40/);
 for (const prompt of ['Quero falar com um corretor','Onde fica a imobiliária?','Quais documentos preciso levar?']) {
  f = await run([incoming(6,'Quero comprar',2000),incoming(5,prompt,1000),incoming(4,'Casa')],{provider:true});
  assert.equal(f.turn.p_handoff,true,prompt);
  assert.equal(f.patch.purpose,'Venda');
  assert.equal(f.extractions.length,0,'an earlier handoff takes precedence over the provider');
  assert.ok(f.calls.some(c=>c.resource==='rpc/finish_social_ai_turn'));
 }
 f = await run([incoming(5,'Quero falar',1000),incoming(4,'com um corretor')],{provider:true});
 assert.equal(f.turn.p_handoff,true);
 for (const channel of ['instagram','facebook']) {
  const options={provider:true,thread:{channel}};
  for (const prompt of [
   'Quero que um corretor me ligue', 'Me passa pra um corretor', 'Me transfere pra uma pessoa', 'Me chama um corretor',
   'Quero atendimento com alguém', 'Não quero falar com robô', 'Me passa pro atendente, por favor!',
   'Não quero comprar e quero falar com alguém', 'Não quero alugar, mas me encaminha para uma corretora',
   'Não quero mais ser atendida por um robô', 'NÃO QUERO ROBÔ',
  ]) {
   f=await run([incoming(4,prompt)],options);
   assert.equal(f.turn.p_handoff,true,channel+' '+prompt);
   assert.equal(f.extractions.length+f.transcriptions.length,0,prompt);
  }
  for (const prompt of [
   'Não precisa me transferir pro corretor', 'Não é preciso chamar uma corretora',
    'Não é pra chamar o corretor', 'Não quero que uma corretora me ligue',
   'Não quero falar com um corretor', 'Não passe para o corretor', 'Não me transfira para o corretor',
   'Não me chama um corretor', 'Não quero atendimento com alguém', 'Não quero que me passe pra uma pessoa',
   'Não quero mais falar com um atendente', 'Não me encaminhe para uma corretora, por favor',
   'Preciso de uma casa para uma pessoa', 'Meu corretor me indicou esse bairro', 'Posso falar com um robô?',
  ]) {
   f=await run([incoming(4,prompt)],options);
   assert.equal(f.turn.p_handoff,false,channel+' '+prompt);
  }
  for (const [first,last,expected] of [
   ['Me transfere','pra uma pessoa',true], ['Não quero','falar com robô',true], ['Casa','Corretor',true],
   ['Não é para','chamar um corretor',false], ['Quero que uma corretora','me ligue',true],
   ['Não precisa','me transferir pro corretor',false], ['Não precisa comprar','mas quero falar com um corretor',true],
   ['Não quero','falar com um corretor',false], ['Não me','transfira para um corretor',false],
   ['Não quero falar com','um corretor',false], ['Não quero comprar','me chama um corretor',true],
  ]) {
   f=await run([incoming(5,first,1000),incoming(4,last)],options);
   assert.equal(f.turn.p_handoff,expected,channel+' '+first+' / '+last);
   assert.equal(f.extractions.length,0);
  }
  f=await run([incoming(6,'Não quero',2000),incoming(5,'falar com',1000),incoming(4,'um corretor')],options);
  assert.equal(f.turn.p_handoff,false);
  assert.equal(f.extractions.length,0);
  f=await run([incoming(5,'Não quero',3000),outgoing('Tudo bem','sent',1000),incoming(4,'falar com um corretor')],options);
  assert.equal(f.turn.p_handoff,true);
  assert.equal(f.extractions.length,0);
  for (const [prompt, expected] of [
    ['Quero uma pessoa para morar comigo', false],
    ['Preciso de alguém pra dividir o aluguel', false],
    ['Quero falar com uma pessoa', true],
    ['Preciso de um atendente pra dividir o aluguel', true],
    ['Preciso de alguém pra dividir o aluguel, mas quero falar com uma pessoa', true],
  ]) {
    f=await run([incoming(4,prompt)],options);
    assert.equal(f.turn.p_handoff,expected,channel+' '+prompt);
  }
  f=await run([incoming(5,'Não precisa chamar o corretor',1000),incoming(4,'Apartamento')],
    {...options,modelResult:{requestsHumanHandoff:true}});
  assert.equal(f.turn.p_handoff,false);
  assert.equal(f.extractions.length,0);
  assert.equal(f.turn.p_patch.propertyType,'Apartamento');
  f=await run([incoming(5,'Não precisa chamar o corretor',1000),incoming(4,'Agora quero que um corretor me ligue')],options);
  assert.equal(f.turn.p_handoff,true);
  f=await run([incoming(4,'[Áudio]',0,'audio')],{...options,transcript:'Não precisa me transferir pro corretor'});
  assert.equal(f.turn.p_handoff,false);
  assert.equal(f.transcriptions.length,1);
  assert.equal(f.extractions.length,0);
  f=await run([incoming(4,'[Áudio]',0,'audio')],{...options,transcript:'Me chama um corretor'});
  assert.equal(f.turn.p_handoff,true);
  assert.equal(f.transcriptions.length,1);
  assert.equal(f.extractions.length,0);
 }
 f = await run([incoming(4,'Quero comprar')],{provider:true,modelResult:{requestsHumanHandoff:true}});
 assert.equal(f.turn.p_handoff,true,'provider can also request a human');
 const old = incoming(5,'Quero falar com alguém',5000);
 for (const [history,options] of [
  [[old,outgoing('Em qual cidade?')],{}],
  [[incoming(5,old.text,61000)],{}],
  [[old],{ineligible:old.id}],
  [[old],{prepared:[{message_id:old.id,handoff:false}]}],
 ]) {
  f = await run([...history,incoming(4,'Quero alugar')],{provider:true,...options});
  assert.equal(f.turn.p_handoff,false,'do not replay earlier sessions, prepared turns or manual inputs');
  assert.ok(!JSON.stringify(f.extractions).includes(old.text),'old inputs stay out of the model context');
 }
 f = await run([old,incoming(4,'Quero comprar')],{prepared:[{message_id:old.id,handoff:true}]});
 assert.equal(f.turn.p_handoff,true,'a newer inbound cannot cancel an interrupted handoff');
 const interrupted = {replyTo:old.id,prepared:[{message_id:old.id,handoff:true}],provider:true};
 for(const status of ['pending','sending','sent','unknown','failed']){
  const reply = outgoing('Vou chamar um corretor.',status);
  f = fixture({...interrupted,messages:[old,reply,incoming(4,'Casa')]});
  await f.api.processSocialAI(input);
  assert.equal(f.calls.filter(c=>c.resource.startsWith('social_threads?')).length,1,'preserve a handoff racing the next inbound: '+status);
  assert.equal(f.finished[0].p_outcome,'done');
  assert.equal(f.sent.length+f.extractions.length+f.transcriptions.length,0,'never duplicate a handoff or keep qualifying');
 }
 f = fixture({...interrupted,finishedAt:-500,messages:[old,outgoing('Encaminhando'),incoming(6,'Oi',1000),incoming(4,'Casa')]});
 await f.api.processSocialAI(input);
 assert.equal(f.calls.filter(c=>c.resource.startsWith('social_threads?')).length,1,'the first message in a burst raced the previous job');
 assert.equal(f.sent.length+f.extractions.length,0);
 f = fixture({...interrupted,previousStatus:'running',finishedAt:-2000,messages:[old,incoming(4,'Casa',1500),outgoing('Encaminhando','sending',1000)]});
 await f.api.processSocialAI(input);
 assert.equal(f.calls.filter(c=>c.resource.startsWith('social_threads?')).length,1,'provider time may sort the newer inbound before the outgoing');
 assert.equal(f.sent.length+f.extractions.length,0);
 f = await run([old,outgoing('Encaminhando'),incoming(4,'Casa')],{...interrupted,finishedAt:-1000});
 assert.equal(f.turn.p_handoff,false,'a completed handoff must not override later reactivation');
 assert.equal(f.calls.some(c=>c.resource.startsWith('social_threads?')),false);
 f = await run([old,outgoing('Encaminhando'),incoming(4,'Casa')],{...interrupted,replyTo:id(88)});
 assert.equal(f.turn.p_handoff,false,'do not match a handoff by text or proximity alone');
 f = await run([old,{...outgoing('Encaminhando'),source:'human'},incoming(4,'Casa')],interrupted);
 assert.equal(f.calls.some(c=>c.resource.startsWith('social_messages?')||c.resource.startsWith('social_threads?')),false,'a manual reply is not an interrupted automatic handoff');
 f = fixture({messages:[incoming(4,'Casa',1000),outgoing('Respondido','sent',0)]});
 await f.api.processSocialAI(input);
 assert.equal(f.sent.length,0,'a newer outbound prevents a fresh reply');
 f = fixture({messages:[incoming(4,'Casa',86400000)],provider:true});
 await f.api.processSocialAI(input);
 assert.equal(f.sent.length+f.extractions.length,0,'expired turns must not invoke inference');
 f = fixture({messages:[incoming(4,'Casa',1200),incoming(5,'Apartamento')],provider:true});
 await f.api.processSocialAI(input);
 assert.equal(f.sent.length+f.extractions.length,0,'a newer inbound racing the history read supersedes this turn');
 f = await run([...Array.from({length:39},(_,i)=>incoming(100+i,'Comprar casa',4000-i)),incoming(4,'Lavras')],{provider:true});
 assert.equal(f.turn.p_handoff,true,'bring a broker in if the history may be truncated');
 assert.equal(f.extractions.length,0);
 assert.deepEqual(f.patch,{});
 f = fixture({messages:burst,provider:true,settings:{automaticMode:'human'}});
 await f.api.processSocialAI(input);
 assert.equal(f.sent.length+f.extractions.length,0,'company policy overrides the thread mode');

 const full = {purpose:'Aluguel',propertyType:'Casa',city:'Lavras',regions:['Centro'],budgetMax:2500,bedrooms:2};
 const summary = qualificationSummary(full);
 for (const channel of ['instagram','facebook']) {
  for (const [text,key,value] of [['Sim, quero 4 quartos','bedrooms',4],['Sim, bairro: São Pedro','regions',['São Pedro']],
    ['Sim, até 3 mil','budgetMax',3000]]) {
   f = await run([outgoing(summary),incoming(4,text)],{profile:full,thread:{channel}});
   assert.deepEqual(f.patch[key],value,channel+' '+text);
   assert.notEqual(f.patch.summaryConfirmed,true);
   assert.equal(f.turn.p_handoff,false);
   assert.match(f.turn.p_reply,/Está certo\?$/);
  }
 }
 for (const history of [[],[outgoing('Quer garagem?')],[outgoing(qualificationSummary({...full,bedrooms:3}))],
  [outgoing(summary,'failed')],[outgoing(summary,'unknown')],[outgoing(summary,'pending')],[outgoing(summary,'sending')],
  [outgoing(summary,'sent',86401000)],[outgoing(summary),outgoing('Outra pergunta?','sent',1000)]]) {
  f = await run([...history,incoming(4,'Sim')],{profile:full,provider:true,modelResult:{summaryDecision:'confirmed'}});
  assert.equal(f.patch.summaryConfirmed,undefined);
  assert.equal(f.turn.p_handoff,false);
  assert.equal(f.sent[0].content,summary,'ask for confirmation of the actual current profile');
 }
 f = await run([outgoing('Confira os dados.\n'+summary),incoming(4,'Sim')],{profile:full});
 assert.equal(f.patch.summaryConfirmed,true);
 assert.equal(f.turn.p_handoff,true);
 f = await run([outgoing(summary),incoming(5,'3 quartos',500),incoming(4,'Sim')],{profile:full});
 assert.equal(f.patch.bedrooms,3);
 assert.notEqual(f.patch.summaryConfirmed,true,'a changed profile needs its own sent summary');
 assert.equal(f.turn.p_handoff,false);
 f = await run([incoming(5,'2 quartos',500),incoming(4,'Sim')],{profile:{...full,bedrooms:undefined}});
 assert.notEqual(f.patch.summaryConfirmed,true,'an in-memory summary cannot be confirmed');
 assert.equal(f.turn.p_handoff,false);

 const audio = incoming(5,'[Mídia recebida: audio. Consulte o canal para abrir.]',800,'audio');
 f = await run([audio,incoming(4,'Casa')],{provider:true,transcript:'Quero comprar'});
 assert.equal(f.transcriptions.length,1);
 assert.deepEqual(f.transcriptions[0].slice(0,3),[input.companyId,input.threadId,audio.id]);
 assert.equal(f.patch.purpose,'Venda');
 assert.equal(f.patch.propertyType,'Casa');
 assert.ok(!JSON.stringify(f.extractions).includes('Mídia recebida'));
 f = await run([audio,incoming(4,'Casa')],{provider:true});
 assert.equal(f.turn.p_handoff,true,'no transcript must not be ignored');
 assert.equal(f.extractions.length,0);
 f = await run([audio,{...audio,id:id(4)}],{provider:true});
 assert.equal(f.turn.p_handoff,true);
 assert.equal(f.transcriptions.length+f.extractions.length,0,'multiple unverified audio messages require review');
 f = await run([audio,incoming(4,'Casa')],{prior:true,provider:true});
 assert.equal(f.transcriptions.length+f.extractions.length,0,'retries never infer or transcribe again');
 assert.deepEqual(f.patch,{});
 f = fixture({provider:true,messages:[{...audio,id:id(4)}],transcript:'Casa',audioDelay:13000});
 const recovered = await f.api.recoverSocialAI();
 assert.equal(recovered.deferred,1);
 assert.equal(f.sent.length+f.extractions.length,0,'a short recovery deadline prevents further work');
 console.log('PASS social AI: ordered bursts, one scoped reply, broker escalation, visible summaries, audio fallback, retry safety and bounded recovery.');
})().catch(error=>{console.error(error);process.exit(1);});
