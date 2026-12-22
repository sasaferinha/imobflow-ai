const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript'),React=require('react');
const root=path.resolve(__dirname,'..');
const nodes=t=>!t||typeof t!=='object'?[]:Array.isArray(t)?t.flatMap(nodes):[t,...nodes(t.props?.children)];
const text=t=>t==null||typeof t==='boolean'?'':Array.isArray(t)?t.map(text).join(''):typeof t==='object'?text(t.props?.children):String(t);
const find=(tree,p)=>nodes(tree).find(p),button=(tree,label)=>find(tree,n=>n.type==='button'&&text(n).trim()===label);
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function harness(initial,environment={}) {
 let cursor=0,dirty=false,effects=[],tree,props=initial; const slots=[];
 const differs=(a,b)=>!a||!b||a.length!==b.length||a.some((v,i)=>v!==b[i]);
 const hooks={...React,useState(value){const i=cursor++;if(!(i in slots))slots[i]={value:typeof value==='function'?value():value};return[slots[i].value,update=>{const next=typeof update==='function'?update(slots[i].value):update;if(next!==slots[i].value){slots[i].value=next;dirty=true;}}];},useRef(value){const i=cursor++;return slots[i]||(slots[i]={current:value});},useEffect(effect,deps){const i=cursor++;if(!(i in slots)||differs(slots[i].deps,deps)){const old=slots[i];slots[i]={deps};effects.push(()=>{old?.cleanup?.();slots[i].cleanup=effect();});}}};
 const cache=new Map();
 function load(file){if(cache.has(file))return cache.get(file);const mod={exports:{}};cache.set(file,mod.exports);const source=ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  vm.runInNewContext(source,{module:mod,exports:mod.exports,Date,Intl,URL,queueMicrotask,crypto:{randomUUID:()=> '00000000-0000-4000-8000-000000000999'},console,require:name=>{
   if(name==='react')return hooks;if(name==='react/jsx-runtime')return require(name);
   if(name.endsWith('.css'))return{default:new Proxy({},{get:(_,key)=>String(key)})};
   if(name==='@/lib/dashboard-transport')return{dashboardFetch:environment.fetch||(()=>{throw Error('Unexpected network');}),isProductDemo:()=>false};
   if(name==='@/lib/dashboard-sync')return{subscribeDashboardSync:environment.subscribe||(()=>{throw Error('Unexpected subscription');}),announceDashboardChange:()=>{}};
   if(name==='@/lib/lead-channel')return{channelLabel:channel=>channel==='facebook'?'Facebook Messenger':'Instagram'};
   if(name==='./conversation-channels')return{ChannelIcon:()=>null};
   if(['./conversation-assistant','./conversation-registration'].includes(name))return{default:()=>null};
   if(name==='@/lib/social-model')return load('lib/social-model.ts');
   throw Error(`Unexpected dependency ${name}`);
  }});return mod.exports;
 }
 const Component=load('app/social-conversations.tsx').default;
 function render(update){props={...props,...update};let count=0;do{dirty=false;cursor=0;effects=[];tree=Component(props);effects.forEach(effect=>effect());assert(++count<20,'Render must settle');}while(dirty);return tree;}
 render();return{render,get tree(){return tree;}};
}
const contact=(id,extra={})=>({id,leadId:`lead-${id}`,channel:'instagram',name:`Cliente ${id}`,assignedTo:null,assignedBrokerId:null,lastMessageAt:new Date().toISOString(),lastInboundAt:new Date().toISOString(),mode:'human',messages:[],nextCursor:null,windowEndsAt:new Date(Date.now()+3600000).toISOString(),canSend:false,connectionReady:true,claimBlockedReason:null,leadProfile:{goal:'Comprar',propertyType:'Apartamento',region:'Centro'},...extra});
(async()=>{
 let subscription;const requests=[];let release;
 let savedDrafts={drafts:{},photos:{}};
 const props={channel:'instagram',currentBrokerId:'owner',isAdministrator:true,initialLeadId:'lead-b',memory:{read:()=>savedDrafts,write:(drafts,photos)=>{savedDrafts={drafts,photos};},requests:new Map()},onBusyChange:()=>{},notify:()=>{}};
 const h=harness(props,{subscribe:options=>{subscription=options;return()=>{};},fetch:async(url,options)=>{requests.push({url,body:JSON.parse(options.body)});await new Promise(resolve=>release=resolve);return{ok:true,json:async()=>({ok:true})};}});
 const rows=[contact('a'),contact('b',{assignedTo:'Outro corretor',assignedBrokerId:'other',urgent:true,waitingSince:new Date(Date.now()-7200000).toISOString()})];
 subscription.apply(rows);h.render();await tick();h.render();
 assert.equal(h.tree.props['data-selected'],true,'external lead opens mobile conversation');
 assert.equal(text(find(h.tree,n=>n.type==='h3')),'Cliente b');
 assert.ok(text(h.tree).includes('Aguardando resposta'),'server-confirmed alert is visible');
 assert.equal(button(h.tree,'Assumir atendimento').props.disabled,false,'administrator can explicitly take another portfolio');
 button(h.tree,'Voltar').props.onClick();h.render();
 assert.equal(h.tree.props['data-selected'],false,'back returns to list despite initialLeadId prop');
 h.render({initialLeadId:'lead-a'});await tick();h.render();assert.equal(text(find(h.tree,n=>n.type==='h3')),'Cliente a','new external target is followed');
 h.render({initialLeadId:'lead-b'});await tick();h.render();
 const claim=button(h.tree,'Assumir atendimento');claim.props.onClick();claim.props.onClick();h.render();
 assert.equal(requests.length,1,'same-tick double click makes one handoff');
 assert.equal(requests[0].body.threadId,'b');assert.equal(requests[0].body.mode,'human');
 release();await tick();h.render();
 subscription.apply([contact('a',{claimBlockedReason:'broker_compliance_pending'})]);h.render({initialLeadId:'lead-a',isAdministrator:false,currentBrokerId:'broker'});
 assert.equal(button(h.tree,'Assumir atendimento').props.disabled,true);
 assert.ok(text(h.tree).includes('Conclua os registros'),'compliance reason is actionable');
 subscription.apply([contact('a',{connectionReady:false})]);h.render();
 assert.ok(text(h.tree).includes('conexão deste canal está incompleta'),'connection problem is not misreported as messaging window');
 let demoCalls=0;
 const demo=harness({...props,demonstration:true},{subscribe:()=>{demoCalls++;},fetch:()=>{demoCalls++;}});
 assert.equal(demoCalls,0);assert.ok(text(demo.tree).includes('não envia mensagens'));
 // A review must work even when the uncertain message fell outside the history page.
 const uncertain={id:'uncertain-old',text:'Texto do rascunho',at:new Date().toISOString(),direction:'outgoing',status:'unknown',error:'Confira no canal.',mediaUrls:[],source:'human'};
 const oldRequest={id:'original-request',content:'Texto do rascunho',images:[]};
 const reviewMemory={read:()=>({drafts:{review:'Texto do rascunho'},photos:{}}),write:()=>{},requests:new Map([['review',oldRequest]])};
 let reviewSubscription,releaseReview;const reviewCalls=[],notices=[];
 const reviewProps={...props,initialLeadId:undefined,memory:reviewMemory,notify:message=>notices.push(message)};
 const reviewContact=extra=>contact('review',{assignedBrokerId:'owner',assignedTo:'Dono',canSend:false,messages:[],deliveryReviewCount:1,deliveryReviewMessages:[uncertain],deliveryPending:false,...extra});
 const reviewUI=harness(reviewProps,{subscribe:options=>{reviewSubscription=options;return()=>{};},fetch:async(url,options)=>{
  reviewCalls.push({url,body:JSON.parse(options.body)});
  if(url.endsWith('/messages/review')){await new Promise(resolve=>releaseReview=resolve);return{ok:true,json:async()=>({data:{messageId:uncertain.id,status:'unknown',reviewedAt:new Date().toISOString()}})};}
  return{ok:true,json:async()=>({data:{threadId:'review',messages:[{...uncertain,id:'new-send',status:'sent'}]}})};
 }});
 reviewSubscription.apply([reviewContact()]);reviewUI.render();
 assert.ok(text(reviewUI.tree).includes('Texto do rascunho'),'old uncertain content is shown separately from the history page');
 assert.ok(text(reviewUI.tree).includes('não confirma a entrega pela Meta e não envia nenhuma mensagem'));
 assert.equal(button(reviewUI.tree,'Enviar').props.disabled,true);
 find(reviewUI.tree,n=>n.type==='form').props.onSubmit({preventDefault(){}});await tick();assert.equal(reviewCalls.length,0);
 const reviewButton=button(reviewUI.tree,'Conferi no Instagram');reviewButton.props.onClick();reviewButton.props.onClick();reviewUI.render();
 assert.equal(reviewCalls.length,1,'same-tick duplicate review makes one request');
 assert.deepEqual(reviewCalls[0].body,{threadId:'review',messageId:'uncertain-old'});
 assert.equal(reviewMemory.requests.get('review').id,'original-request');
 releaseReview();await tick();reviewUI.render();
 assert.equal(reviewMemory.requests.get('review').id,'original-request','review never creates a new send key');
 assert.equal(reviewMemory.requests.get('review').terminal,true,'explicit preparation state survives section remount');
 assert.equal(reviewCalls.length,1,'recording review never sends a message');
 assert.ok(notices.at(-1).includes('continua sem confirmação'));
 const reviewedContact=reviewContact({canSend:true,deliveryReviewCount:0,deliveryReviewMessages:[],messages:[{...uncertain,deliveryReviewedAt:new Date().toISOString()}]});
 reviewSubscription.apply([reviewedContact]);reviewUI.render();
 assert.equal(button(reviewUI.tree,'Enviar').props.disabled,true,'review alone cannot retry the old draft');
 assert.equal(button(reviewUI.tree,'Preparar novo envio').props.disabled,false);
 assert.ok(text(reviewUI.tree).includes('Envio sem confirmação'));
 assert.ok(text(reviewUI.tree).includes('Histórico conferido'));
 // Remount with the same shared memory: no request is sent and preparation remains available.
 let remountSubscription;const remountCalls=[];
 const remount=harness(reviewProps,{subscribe:options=>{remountSubscription=options;return()=>{};},fetch:async(url,options)=>{
  remountCalls.push({url,body:JSON.parse(options.body)});
  return{ok:true,json:async()=>({data:{threadId:'review',messages:[{...uncertain,status:'sent'}]}})};
 }});
 remountSubscription.apply([reviewedContact]);remount.render();
 assert.equal(remountCalls.length,0);assert.equal(button(remount.tree,'Enviar').props.disabled,true);
 button(remount.tree,'Preparar novo envio').props.onClick();remount.render();
 assert.equal(remountCalls.length,0,'preparing an intent only changes the draft key; it does not dispatch');
 assert.equal(reviewMemory.requests.has('review'),false);
 find(remount.tree,n=>n.type==='form').props.onSubmit({preventDefault(){}});await tick();remount.render();
 assert.equal(remountCalls.length,1);assert.equal(remountCalls[0].url,'/api/integrations/meta/social/messages');
 assert.notEqual(remountCalls[0].body.requestId,'original-request');
 assert.equal(remountCalls[0].body.content,'Texto do rascunho');
 // A lost review response or a recovered pending->failed send can be discovered
 // through its original idempotency key, including after a remount.
 for(const terminalMessage of [{...uncertain,status:'failed'}, {...uncertain,deliveryReviewedAt:new Date().toISOString()}]){
  const memory={...reviewMemory,requests:new Map([['review',{...oldRequest}]])};let sub;const replayCalls=[];
  const replay=harness({...reviewProps,memory},{subscribe:options=>{sub=options;return()=>{};},fetch:async(url,options)=>{
   replayCalls.push({url,body:JSON.parse(options.body)});return{ok:true,json:async()=>({data:{threadId:'review',messages:[terminalMessage]}})};
  }});
  sub.apply([reviewContact({canSend:true,deliveryReviewCount:0,deliveryReviewMessages:[]})]);replay.render();
  find(replay.tree,n=>n.type==='form').props.onSubmit({preventDefault(){}});await tick();replay.render();
  assert.equal(replayCalls.length,1);assert.equal(replayCalls[0].body.requestId,'original-request','discovery uses only the original intent');
  assert.equal(memory.requests.get('review').id,'original-request');assert.equal(memory.requests.get('review').terminal,true);
  assert.equal(button(replay.tree,'Preparar novo envio').props.disabled,false);assert.equal(button(replay.tree,'Enviar').props.disabled,true);
 }
 // A page reload loses the memory, but not the server's unresolved-send guard.
 let freshSubscription;let freshCalls=0;
 const fresh=harness({...reviewProps,memory:{...reviewMemory,requests:new Map()}},{subscribe:options=>{freshSubscription=options;return()=>{};},fetch:async()=>{freshCalls++;throw Error('Unexpected send');}});
 freshSubscription.apply([reviewContact()]);fresh.render();
 assert.equal(button(fresh.tree,'Enviar').props.disabled,true);assert.equal(freshCalls,0);
 console.log('PASS social UI: initial target changes, mobile back, owner takeover, same-tick guard, compliance hint, connection status and demo no network.');
})().catch(error=>{console.error(error);process.exitCode=1;});
