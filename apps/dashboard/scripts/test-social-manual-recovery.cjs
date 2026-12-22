const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname,'..');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;

function fixture() {
  const calls = [];
  const state = { actor: { companyId:id(1),brokerId:id(11),role:'broker' }, result:{ recovered:2,uncertain:1,cancelled:1 }, authenticated:true, sameOrigin:true, rpcError:null, inbox:[] };
  let providerCalls = 0;
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file);
    const mod = { exports:{} }; cache.set(file,mod.exports);
    const source = ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{ compilerOptions:{ module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022 } }).outputText;
    vm.runInNewContext(source,{ module:mod,exports:mod.exports,Buffer,Date,URL,AbortSignal,Response,Error,console,
      process:{ env:{} }, fetch:()=>{ providerCalls++;throw Error('No provider request is permitted'); }, require(name) {
        if (name === 'next/server') return { NextResponse:{ json:Response.json } };
        if (name === '@/lib/accounts') return { protectedRoute:handler=>request=>state.authenticated ? handler(request) : Response.json({error:'Entre na conta.'},{status:401}) };
        if (name === './tenant-context') return { currentAccount:()=>state.actor };
        if (name === './social-connections') return { decryptSocialToken:()=>{ throw Error('No tokens required'); } };
        if (name === './meta-social') return {};
        if (name === './request-security') return { hasSameOrigin:()=>state.sameOrigin,hasSafeRequestSize:()=>true,consumeRateLimit:async()=>true };
        if (name === './supabase') return { supabaseServiceRequest:async (resource,options={})=>{
          calls.push({resource,...options});
          if (state.rpcError) throw state.rpcError;
          if (resource === 'rpc/recover_stale_social_manual') return state.result;
          if (resource === 'rpc/review_social_message') return {messageId:options.body.p_message_id,status:'unknown',reviewedAt:'2026-12-22T15:00:00.000Z'};
          if (resource === 'rpc/read_social_inbox') return state.inbox;
          if (resource === 'rpc/social_attention_state') return [];
          throw Error(`Unexpected database call: ${resource}`);
        } };
        if (name.startsWith('@/')) return load(name.slice(2)+'.ts');
        if (name.startsWith('./')) return load(path.posix.join(path.posix.dirname(file),name)+'.ts');
        return require(name);
      },
    },{filename:file});
    return mod.exports;
  }
  return { calls,state,load,get providerCalls(){return providerCalls;} };
}

(async()=>{
  const f=fixture(),api=f.load('lib/social-messaging.ts');
  const result=await api.recoverSocialManual(Date.now()+5000);
  assert.deepEqual(JSON.parse(JSON.stringify(result)),{recovered:2,uncertain:1,cancelled:1,failed:0});
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0].body)),{p_company_id:null,p_limit:100});
  assert.ok(f.calls[0].timeoutMs>0&&f.calls[0].timeoutMs<=3000);
  assert.equal(f.providerCalls,0,'recovery classifies stored state without contacting a provider');
  for(const invalid of [null,{recovered:2,uncertain:1,cancelled:0},{recovered:0,uncertain:-1,cancelled:1},{recovered:'2',uncertain:1,cancelled:1}]) {
    f.state.result=invalid;
    await assert.rejects(()=>api.recoverSocialManual(Date.now()+5000),/recuperação/);
  }
  const expiredCalls=f.calls.length;
  await assert.rejects(()=>api.recoverSocialManual(Date.now()-1),/Confira o histórico antes de preparar outro envio/);
  assert.equal(f.calls.length,expiredCalls,'expired worker budget cannot start a database operation');
  const beforeInvalid=f.calls.length;
  await assert.rejects(()=>api.reviewSocialMessage('foreign-id',id(100)),/inválida/);
  assert.equal(f.calls.length,beforeInvalid);
  const review=await api.reviewSocialMessage(id(50),id(100));
  assert.equal(review.status,'unknown');
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls.at(-1).body)),{p_company_id:id(1),p_actor_id:id(11),p_thread_id:id(50),p_message_id:id(100)});
  f.state.actor=null;
  await assert.rejects(()=>api.reviewSocialMessage(id(50),id(100)),/Entre na conta/);
  f.state.actor={companyId:id(1),brokerId:id(11),role:'broker'};

  const uncertain={id:id(100),content:'Mensagem antiga',direction:'outgoing',status:'unknown',occurred_at:'2026-12-01T12:00:00Z',source:'human',media_urls:[],error_message:'Confira no canal.'};
  f.state.inbox=[{id:id(50),leadId:id(51),name:'Fixture',assignedBrokerId:id(11),mode:'human',enabled:true,lastInboundAt:new Date().toISOString(),messages:[],leadProfile:{},deliveryPending:false,deliveryReviewCount:1,deliveryReviewMessages:[uncertain]}];
  let inbox=await api.readSocialInbox({channel:'instagram'});
  assert.equal(inbox.contacts[0].messages.length,0);
  assert.equal(inbox.contacts[0].deliveryReviewMessages[0].text,'Mensagem antiga');
  assert.equal(inbox.contacts[0].canSend,false,'an uncertainty outside the visible page still blocks sending');
  f.state.inbox[0].deliveryReviewCount=0;f.state.inbox[0].deliveryReviewMessages=[];f.state.inbox[0].deliveryPending=true;
  inbox=await api.readSocialInbox({channel:'instagram'});assert.equal(inbox.contacts[0].canSend,false);
  f.state.inbox[0].deliveryPending=false;
  inbox=await api.readSocialInbox({channel:'instagram'});assert.equal(inbox.contacts[0].canSend,true);

  const route=f.load('app/api/integrations/meta/social/messages/review/route.ts');
  const request=body=>new Request('https://example.test/api/integrations/meta/social/messages/review',{method:'POST',headers:{origin:'https://example.test'},body:JSON.stringify(body)});
  const valid={threadId:id(50),messageId:id(100)};
  f.state.authenticated=false;
  let start=f.calls.length;assert.equal((await route.POST(request(valid))).status,401);assert.equal(f.calls.length,start);
  f.state.authenticated=true;f.state.sameOrigin=false;
  assert.equal((await route.POST(request(valid))).status,403);assert.equal(f.calls.length,start);
  f.state.sameOrigin=true;
  for(const body of [{...valid,companyId:id(2)},{...valid,actorId:id(21)},{...valid,requestId:id(200)},{threadId:id(50)}]) {
    assert.equal((await route.POST(request(body))).status,400);assert.equal(f.calls.length,start);
  }
  const response=await route.POST(request(valid));assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.equal((await response.json()).data.status,'unknown','review does not fabricate a provider receipt');
  for(const code of ['social_delivery_review_required','social_delivery_pending','social_review_changed']) {
    f.state.rpcError=new Error(`Supabase 400: ${code}`);
    const rejected=await route.POST(request(valid));assert.equal(rejected.status,409);assert.equal((await rejected.json()).code,code);
  }
  assert.equal(f.providerCalls,0,'read, review and recovery never send to Meta');
  assert.ok(f.calls.every(call=>call.resource.startsWith('rpc/')),'these operations cannot write messages or requeue directly');
  console.log('PASS manual social server: bounded no-send recovery, verified RPC results, authenticated same-origin review, derived tenant/actor, old uncertainty outside history, accurate conflicts and no fabricated receipt.');
})().catch(error=>{console.error(error);process.exitCode=1;});
