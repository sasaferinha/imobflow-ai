// Exercise actual WhatsApp workspace and audio handlers offline. No media, provider or send request.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const leadId = '00000000-0000-4000-8000-000000000001';
const messageId = '00000000-0000-4000-8000-000000000002';
const message = { id: messageId, leadId, side: 'incoming', text: 'Áudio recebido', time: '13:00',
  audios: ['/api/conversations/media?messageId=' + messageId + '&index=0'] };
const actions = [], requests = [], notices = [];
let demo = false, respond, slots, cursor, unmount;
const hooks = {
  useEffect: effect => { if (slots) unmount = effect(); },
  useMemo: fn => fn(),
  useState(initial) {
    if (!slots) return [initial?.leadId === '' ? {leadId, ready:true} : initial, () => {}];
    const index = cursor++;
    if (!(index in slots)) slots[index] = initial;
    return [slots[index], value => { slots[index] = value; }];
  },
  useRef(initial) {
    if (!slots) return {current:initial};
    return slots[cursor++] ??= {current:initial};
  },
};
function load(file, deps = {}, suffix = '') {
  const exports = {};
  const source = fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8') + suffix;
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.ReactJSX,
  }}).outputText, {exports, AbortController, require:name => ({
    react:hooks, 'react/jsx-runtime':require('react/jsx-runtime'),
    '@/lib/dashboard-transport':{isProductDemo:()=>demo, dashboardFetch:(url, init)=>{
      requests.push({url,init});
      return new Promise(resolve => { respond = (data,status=200) => resolve(Response.json(data,{status})); });
    }}, ...deps,
  })[name] || {}});
  return exports;
}
const bubbles = load('app/conversation-message.tsx', {'@/lib/ai/audio-notice':load('lib/ai/audio-notice.ts')});
const { ConversationWorkspace } = load('app/conversation-center.tsx', {
  './conversation-message':bubbles,
  './conversation-attendance':{describeConversationAttendance:()=>({canSend:true})},
  '@/lib/lead-channel':load('lib/lead-channel.ts'),
  '@/lib/conversation-inbox':{inboxByLead:()=>new Map(),dutyPriorityBlocked:()=>false},
}, '\nexport { ConversationWorkspace };');
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return tree?.props ? [tree,...nodes(tree.props.children)] : [tree];
}
const text = tree => nodes(tree).filter(item => typeof item === 'string').join(' ');
const button = tree => nodes(tree).find(element => element?.type === 'button')?.props;
function guidance({source='WhatsApp', demonstration=false, draft='Olá!', incoming=message}={}) {
  slots = null;
  const selectedId = 'lead-' + leadId;
  const workspace = ConversationWorkspace({
    leads:[{id:leadId, name:'Cliente', source, temperature:'Frio'}], demonstration,
    state:{selectedId, threads:{[selectedId]:{messages:[incoming,{id:'bot',side:'outgoing',text:'Pode escrever?',time:'13:01'}],draft}}},
    dispatch:action=>actions.push(action), notify:notice=>notices.push(notice), persistMessage:()=>assert.fail('unexpected send'),
  });
  const bubble = nodes(workspace).find(item => item?.type === bubbles.ConversationMessageBubble);
  return nodes(bubble.type(bubble.props)).find(item => item?.type?.name === 'AudioGuidance');
}
function mount(options) {
  const child = guidance(options);
  slots = [];
  return () => { cursor = 0; return child.type(child.props); };
}
(async()=>{
  for (const options of [{demonstration:true},{source:'Instagram'},{source:'Facebook'},
    ...[{id:'bad'}, {leadId:messageId}, {side:'outgoing'}, {audios:[]}].map(x=>({incoming:{...message,...x}}))]) {
    assert.equal(guidance(options),undefined);
  }
  demo = true;
  assert.equal(guidance(),undefined);
  demo = false;
  assert.notEqual(guidance().key, guidance({incoming:{...message,id:leadId}}).key);
  const render = mount();
  assert.match(text(render()), /pode consumir saldo/);
  const click = button(render());
  assert.equal(click.type,'button');
  assert.equal(requests.length,0);
  const pending = click.onClick();
  await click.onClick();
  assert.equal(button(render()).disabled,true);
  assert.equal(requests.length,1);
  const {url,init} = requests[0];
  assert.equal(url,'/api/conversations/audio');
  assert.equal(init.method,'POST');
  assert.deepEqual(JSON.parse(init.body),{leadId,messageId});
  const result = {transcript:'Procuro uma casa',suggestion:'Qual bairro?'};
  respond(result);
  await pending;
  assert.match(text(render()),/Procuro uma casa/);
  assert.match(text(render()),/Qual bairro/);
  assert.equal(actions.length,0);
  assert.equal(button(render()).type,'button');
  button(render()).onClick();
  assert.deepEqual({...actions[0]}, {type:'draft', id:'lead-'+leadId, text:'Olá! Qual bairro?'});
  assert.equal(button(render()),undefined);

  const cached = mount({draft:'X'.repeat(4000), incoming:{...message,text:'Transcrição automática do áudio (confira no original):\nProcuro uma casa'}});
  assert.match(text(cached()),/sem nova cobrança/);
  const reuse = button(cached()).onClick();
  respond(result);
  await reuse;
  button(cached()).onClick();
  assert.equal(actions.length,1);
  assert.match(notices[0],/4.000/);

  const old = mount(), inFlight = button(old()).onClick();
  unmount();
  assert.ok(requests.at(-1).init.signal.aborted);
  const fresh = mount({incoming:{...message,id:leadId}});
  respond(result);
  await inFlight;
  assert.doesNotMatch(text(fresh()),/Procuro uma casa|Qual bairro/);
  for (const [status, expected] of [[404,/expirado/],[429,/Limite/],[503,/mais tarde/]]) {
    const retry = button(fresh()).onClick();
    respond({error:'private'},status);
    await retry;
    assert.match(text(fresh()),expected);
    assert.doesNotMatch(text(fresh()),/private/);
  }
  for (const [reason, expected] of [['quota', /cota/], ['auth', /chave/], ['save', /salvar/], ['timeout', /demorou/], ['bogus', /mais tarde/]]) {
    const check = button(fresh()).onClick();
    respond({reason, error:'private'},503);
    await check;
    assert.match(text(fresh()),expected);
    assert.doesNotMatch(text(fresh()),/private|bogus/);
  }
  assert.ok(requests.every(request => request.url === '/api/conversations/audio'));
  assert.equal(actions.length,1);
  console.log('WhatsApp audio UI passed: explicit single request, demo/channel gating, cache, draft, abort, safe errors.');
})().catch(error => {console.error(error); process.exitCode=1;});
