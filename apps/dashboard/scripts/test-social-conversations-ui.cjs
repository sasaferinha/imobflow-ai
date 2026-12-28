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
  vm.runInNewContext(source,{module:mod,exports:mod.exports,Date,Intl,URL,URLSearchParams,Error,AbortController,queueMicrotask,crypto:{randomUUID:()=> '00000000-0000-4000-8000-000000000999'},console,require:name=>{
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
 await tick();h.render(); // Let the explicitly requested lead open, without falling back to the first row.
 assert.equal(button(h.tree,'Assumir atendimento').props.disabled,true);
 assert.ok(text(h.tree).includes('Conclua os registros'),'compliance reason is actionable');
 subscription.apply([contact('a',{connectionReady:false})]);h.render();
 assert.ok(text(h.tree).includes('conexão deste canal está incompleta'),'connection problem is not misreported as messaging window');
 let demoCalls=0;
 const demo=harness({...props,demonstration:true},{subscribe:()=>{demoCalls++;},fetch:()=>{demoCalls++;}});
 assert.equal(demoCalls,0);assert.ok(text(demo.tree).includes('não envia mensagens'));
 assert.equal(find(demo.tree,n=>n.props?.className==='manage'),undefined);
 for (const channel of ['instagram','facebook']) {
  let sync;const posts=[];
  const isolated={read:()=>({drafts:{},photos:{}}),write:()=>{},requests:new Map()};
  const ui=harness({...props,channel,initialLeadId:undefined,memory:isolated},{subscribe:options=>{sync=options;return()=>{};},fetch:async(url,options)=>{
   posts.push({url,body:JSON.parse(options.body)});
   return {ok:false,json:async()=>({error:'Falha de teste. Confira a conversa.'})};
  }});
  const first=contact('direct-1',{channel,assignedBrokerId:'owner',canSend:true});
  const second=contact('direct-2',{channel,assignedBrokerId:'owner',canSend:true});
  let targetSync;
  const target=harness({...props,channel,initialLeadId:second.leadId,memory:isolated},{subscribe:options=>{targetSync=options;return()=>{};}});
  targetSync.apply([first]);target.render();await tick();target.render();
  assert.equal(button(target.tree,'Enviar'),undefined,'missing external target must never open a different customer');
  find(target.tree,n=>n.props?.className==='contact').props.onClick();target.render();
  targetSync.apply([second,first]);target.render();await tick();target.render();
  assert.equal(text(find(target.tree,n=>n.type==='h3')),'Cliente direct-1','manual choice supersedes a missing external target');
  const field=()=>find(ui.tree,n=>n.type==='textarea');
  const key=(extra={})=>field().props.onKeyDown({key:'Enter',nativeEvent:{isComposing:false},preventDefault(){},...extra});
  sync.apply([first]);ui.render();
  field().props.onChange({target:{value:'Teste local'}});ui.render();
  sync.apply([second,first]);ui.render();
  assert.equal(text(find(ui.tree,n=>n.type==='h3')),'Cliente direct-1','new incoming thread cannot steal the active draft');
  assert.equal(field().props.value,'Teste local');
  assert.equal(button(ui.tree,'Enviar').props.disabled,false);
  key();key({ctrlKey:true,repeat:true});key({ctrlKey:true,shiftKey:true});key({metaKey:true,nativeEvent:{isComposing:true}});
  assert.equal(posts.length,0,'newlines, repeat and IME do not send');
  key({ctrlKey:true});key({ctrlKey:true});await tick();ui.render();
  assert.equal(posts.length,1);assert.equal(posts[0].body.threadId,first.id);
  assert.equal(posts[0].url,'/api/integrations/meta/social/messages');
  sync.apply([second,first]);ui.render();
  assert.match(text(ui.tree),/Falha de teste/,'polling must not remove action errors');
  assert.equal(field().props.value,'Teste local');
  sync.onError(new Error('Sincronização interrompida'));ui.render();
  assert.match(text(ui.tree),/Sincronização interrompida/);
  sync.apply([second,first]);ui.render();
  assert.match(text(ui.tree),/Falha de teste/);assert.doesNotMatch(text(ui.tree),/Sincronização interrompida/);
  sync.apply([second]);ui.render();
  assert.equal(field(),undefined,'losing access must not silently switch the recipient');
  assert.match(text(ui.tree),/Escolha o contato/);
  find(ui.tree,n=>n.props?.className==='contact').props.onClick();ui.render();
  assert.equal(field().props.value,'');assert.doesNotMatch(text(ui.tree),/Falha de teste/);
  sync.apply([{...second,assignedBrokerId:null,canSend:false}]);ui.render();
  assert.ok(button(ui.tree,'Assumir atendimento'));assert.equal(posts.length,1);
  field().props.onChange({target:{value:'Outro teste'}});ui.render();
  key({ctrlKey:true});assert.equal(posts.length,1,'cannot send before taking ownership');
  assert.equal(button(ui.tree,'Enviar').props.disabled,true);
 }
 for (const channel of ['instagram','facebook']) {
  let slide,resolvePage;
  const history=harness({...props,channel,initialLeadId:undefined,memory:{read:()=>({drafts:{},photos:{}}),write:()=>{},requests:new Map()}},{
   subscribe:options=>{slide=options;return()=>{};},
   fetch:async url=>{
    assert.match(url,/before=older/);
    return new Promise(resolve=>{resolvePage=rows=>resolve({ok:true,json:async()=>({data:{contacts:rows}})});});
   },
  });
  const page=(start,nextCursor='older')=>contact('history',{channel,nextCursor,messages:Array.from({length:40},(_,i)=>({
   id:'id-'+(start+i),text:'item-'+(start+i),at:new Date().toISOString(),mediaUrls:[],status:'received',direction:'incoming'
  }))});
  const visibleIds=()=>nodes(history.tree).filter(n=>n.type==='article').map(n=>n.key);
  slide.apply([page(41)]);history.render();
  button(history.tree,'Carregar mensagens anteriores').props.onClick();history.render();
  slide.apply([page(42)]);history.render();
  resolvePage([page(1,null)]);await tick();history.render();
  assert.equal(visibleIds().length,81,'polling during pagination does not lose item 41');
  slide.apply([page(43)]);history.render();
  assert.deepEqual(visibleIds(),Array.from({length:82},(_,i)=>'id-'+(i+1)));
  slide.apply([page(100)]);history.render();
  assert.equal(visibleIds().length,40,'a disjoint history requires a fresh page');
  assert.ok(button(history.tree,'Carregar mensagens anteriores'));
  let sub,finish;
  const analyses=[];
  const assist=harness({...props,channel,initialLeadId:undefined,memory:{read:()=>({drafts:{},photos:{}}),write:()=>{},requests:new Map()}},{
   subscribe:options=>{sub=options;return()=>{};},
   fetch:async(url,options)=>{
    assert.equal(url,'/api/conversations/assist');
    analyses.push({body:JSON.parse(options.body),signal:options.signal});
    return new Promise(resolve=>{finish=(reply,leadId='lead-sample')=>resolve({ok:true,json:async()=>({assistance:{reply},review:{record:{id:'lead:'+leadId}}})});});
   },
  });
  const show=(id,patch={})=>{sub.apply([contact('sample',{channel,assignedBrokerId:'owner',mode:'suggestions',canSend:true,
    replySuggestion:'Como posso ajudar?',messages:[{id,direction:'incoming',text:'Oi',at:new Date().toISOString(),mediaUrls:[],status:'received'}],...patch})]);assist.render();};
  const click={id:'click',direction:'incoming',mediaType:'postback',text:'Clicou em “Visita”',at:new Date().toISOString(),mediaUrls:[],status:'received'};
  const clip={...click,id:'audio',text:'[Mídia recebida: audio. Consulte o canal para abrir.]',mediaType:'audio'};
  show('audio',{replySuggestion:undefined,messages:[clip]});
  const player=()=>find(assist.tree,n=>n.type==='audio');
  assert.match(text(assist.tree),/Áudio recebido/);
  assert.doesNotMatch(text(assist.tree),/Consulte o canal para abrir/);
  const clipPath='/api/integrations/meta/social/audio?channel='+channel+'&threadId=sample&messageId=audio';
  assert.match(text(assist.tree),/pode transcrever o áudio/);
  {
   assist.render({isAdministrator:false});
   show('audio',{assignedBrokerId:null,canSend:false,replySuggestion:undefined,messages:[clip]});
   assert.equal(player(),undefined);
   assert.match(text(assist.tree),/Assuma o atendimento para ouvir/);
   assist.render({isAdministrator:true});
   show('audio',{replySuggestion:undefined,messages:[clip]});
   assert.equal(player().props.src,clipPath);
   assert.equal(player().props.preload,'none');
   player().props.onError();assist.render();
   assert.match(text(assist.tree),channel==='facebook'?/Confira no Messenger/:/Confira no Instagram/);
   button(assist.tree,'Tentar de novo').props.onClick();assist.render();assert.ok(player());
  }
  const file='https://lookaside.fbsbx.com/fake';
  show('audio',{replySuggestion:undefined,messages:[{...clip,mediaUrls:[file]}]});
  assert.equal(player().props.src,clipPath);
  assert.equal(analyses.length,0);
  show('click',{messages:[click]});
  assert.match(text(assist.tree),/Clicou em “Visita”/);
  assert.equal(button(assist.tree,'Sugerir com IA'),undefined);
  show('1',{messages:[{...click,id:'1',text:'Oi',mediaType:null},click]});
  assert.equal(analyses.length,0,'polling should not trigger paid requests');
  assert.match(text(assist.tree),/Como posso ajudar/);
  const ask=()=>button(assist.tree,'Sugerir com IA').props.onClick();
  const draft=()=>find(assist.tree,n=>n.type==='textarea').props;
  draft().onChange({target:{value:'Olá!'}});assist.render();
  const twice=button(assist.tree,'Sugerir com IA');twice.props.onClick();twice.props.onClick();assist.render();
  assert.equal(analyses.length,1);
  assert.deepEqual(analyses[0].body,{leadId:'lead-sample',sector:'automatic',socialTarget:{channel,threadId:'sample',messageId:'1'}});
  show('2');assert.equal(analyses[0].signal.aborted,true);
  finish('Sugestão anterior');await tick();assist.render();assert.doesNotMatch(text(assist.tree),/Sugestão anterior/);
  ask();finish('Outro lead','lead-diferente');await tick();assist.render();
  assert.doesNotMatch(text(assist.tree),/Outro lead/);assert.match(text(assist.tree),/não pôde ser confirmada/);
  ask();finish('Qual é o seu orçamento?');await tick();assist.render();
  assert.equal(draft().value,'Olá!');
  assert.match(text(assist.tree),/Qual é o seu orçamento/);
  button(assist.tree,'Usar resposta').props.onClick();assist.render();
  assert.equal(draft().value,'Olá!\n\nQual é o seu orçamento?');
  assert.equal(analyses.length,3,'using the suggestion does not send');
  show('2',{mode:'automatic',canSend:false,automaticEnabled:false});assert.match(text(assist.tree),/IA automática está desativada/);
  assert.equal(button(assist.tree,'Usar resposta'),undefined);
  show('2',{assistantEnabled:false});assert.equal(button(assist.tree,'Sugerir com IA'),undefined);
  show('2');assert.doesNotMatch(text(assist.tree),/Resposta sugerida pela IA/);
  let sync,networkCalls=0;
  const memory={read:()=>({drafts:{},photos:{}}),write:()=>{},requests:new Map()};
  const ui=harness({...props,channel,initialLeadId:undefined,memory},{
   subscribe:options=>{sync=options;return()=>{};},
   fetch:async()=>{networkCalls++;throw Error('Templates must only edit the draft');},
  });
  const owned=contact('templates',{channel,assignedBrokerId:'owner',mode:'suggestions',canSend:true});
  const refresh=changes=>{sync.apply([{...owned,...changes}]);ui.render();};
  const field=()=>find(ui.tree,n=>n.type==='textarea').props;
  const typeDraft=value=>{field().onChange({target:{value}});ui.render();};
  const labels=['Boas-vindas','Preferências','Visita'];
  const replies=new Set();
  refresh({});
  assert.equal(field().maxLength,2000);
  ui.render({properties:[{id:'home',status:'Disponível',title:'Casa de teste',district:'Centro',city:'BH',price:'R$ 210 mil',images:['https://example.test/teste.jpg']}]});
  typeDraft('x'.repeat(1990));
  button(ui.tree,'Imóvel').props.onClick();ui.render();
  assert.ok(find(ui.tree,n=>n.type==='button'&&text(n).includes('Casa de teste')).props.disabled);
  assert.equal(field().value.length,1990);
  typeDraft('Separei esta opção.');
  button(ui.tree,'Casa de teste').props.onClick();ui.render();
  assert.equal(field().value,'Separei esta opção.\n\nCasa de teste\nCentro, BH · R$ 210 mil');
  button(ui.tree,'Imóvel').props.onClick();ui.render();
  assert.equal(button(ui.tree,'Casa de teste').props.disabled,true);
  assert.match(text(ui.tree),/Remova as fotos já selecionadas/);
  button(ui.tree,'Remover fotos').props.onClick();ui.render();
  assert.equal(button(ui.tree,'Casa de teste').props.disabled,false);
  button(ui.tree,'Imóvel').props.onClick();ui.render();
  assert.equal(networkCalls,0);
  for(const label of labels){
   typeDraft('');
   const template=button(ui.tree,label);
   assert.ok(template,`${channel} should offer ${label} to the assigned broker`);
   assert.equal(template.props.type,'button','a template must never submit the form');
   assert.ok(!template.props.disabled);
   template.props.onClick();ui.render();
   const reply=field().value.trim();
   assert.ok(reply,`${label} should fill the draft`);
   replies.add(reply);
   assert.equal(button(ui.tree,'Enviar').props.disabled,false);
   const prefix='Texto já escrito pelo corretor.';
   typeDraft(prefix);
   button(ui.tree,label).props.onClick();ui.render();
   assert.ok(field().value.startsWith(prefix),'a template must preserve the existing draft');
   assert.equal(field().value.slice(prefix.length).trim(),reply);
   const suffix=field().value.slice(prefix.length);
   const exact='x'.repeat(2000-suffix.length);
   typeDraft(exact);
   assert.ok(!button(ui.tree,label).props.disabled,'exactly 2000 characters must fit');
   button(ui.tree,label).props.onClick();ui.render();
   assert.equal(field().value,exact+suffix);
   typeDraft(exact+'x');
   const tooLong=button(ui.tree,label);
   assert.equal(tooLong.props.disabled,true,'even one excess character must block the template');
   tooLong.props.onClick();ui.render(); // The handler must also reject an oversized result.
   assert.equal(field().value,exact+'x','never truncate the draft or insert a partial template');
  }
  assert.equal(replies.size,labels.length,'each template must offer a distinct reply');
  typeDraft('Rascunho ainda não enviado');
  for(const changes of [
   {mode:'human'},{mode:'automatic'},{canSend:false},{assignedBrokerId:'other'},{assignedBrokerId:null},
   {deliveryPending:true},{deliveryReviewCount:1},{connectionReady:false},{windowEndsAt:new Date(0).toISOString()},
  ]){
   refresh(changes);
   for(const label of labels)assert.equal(button(ui.tree,label),undefined,`${channel} must hide ${label} for ${JSON.stringify(changes)}`);
  }
  refresh({});await tick();ui.render();
  assert.equal(field().value,'Rascunho ainda não enviado');
  assert.equal(networkCalls,0,'choosing templates never sends a message or calls a provider');
 }
 for (const channel of ['instagram','facebook']) {
  let source;
  const list = harness({...props,channel,initialLeadId:undefined},{subscribe:options=>{source=options;return()=>{};}});
  const visible = () => nodes(list.tree).filter(n=>n.type==='button' && n.props.className==='contact');
  const ordinary = contact('normal',{channel,deliveryPending:true});
  const disputed = contact('old',{channel,deliveryReviewCount:2,messages:[],urgent:true});
  source.apply([ordinary,disputed]);list.render();
  assert.equal(find(list.tree,n=>n.props?.className==='manage').props.href,'/painel?acesso=administrador&area=integrations&conectar='+channel+'#integrations');
  assert.match(text(visible()[0]),/Envio em andamento/);
  assert.doesNotMatch(text(visible()[0]),/Conferir envio/);
  assert.match(text(visible()[1]),/Conferir envio \(2\)/,'Review count covers messages outside history page');
  assert.match(text(visible()[1]),/Aguardando resposta/);
  button(list.tree,'Conferir envios (2)').props.onClick();list.render();
  assert.equal(visible().length,1);assert.match(text(visible()[0]),/Cliente old/);
  assert.equal(text(find(list.tree,n=>n.type==='h3')),'Cliente old','Desktop opens a matching conversation');
  assert.equal(list.tree.props['data-selected'],false,'Mobile keeps the filtered list visible');
  visible()[0].props.onClick();list.render();
  assert.equal(list.tree.props['data-selected'],true);
  button(list.tree,'Voltar').props.onClick();list.render();
  assert.equal(visible().length,1);
  source.apply([ordinary,{...disputed,deliveryReviewCount:0}]);list.render();
  assert.equal(visible().length,2);assert.doesNotMatch(text(list.tree),/Conferir envio/);
  source.apply([ordinary,disputed]);list.render({isAdministrator:false});
  assert.equal(visible().length,2,'An old empty filter cannot hide future conversations');
  assert.equal(find(list.tree,n=>n.props?.className==='manage'),undefined);
 }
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
 console.log('PASS social UI: initial target changes, mobile back, owner takeover, same-tick guard, compliance hint, connection status, local reply templates and demo no network.');
})().catch(error=>{console.error(error);process.exitCode=1;});
