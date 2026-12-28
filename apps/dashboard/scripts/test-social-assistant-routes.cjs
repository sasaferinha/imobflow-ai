// Exercise the real assistant route, CRM access rules, tenant policy and evidence
// validation. Inbox, account, storage, audio and provider responses are synthetic.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const actor = { companyId: id(1), brokerId: id(11), name: 'Corretora teste', role: 'broker' };
const leadId = id(2);
const channels = { whatsapp: null, instagram: id(5), facebook: id(6) };
const compiled = new Map();
function runtime(stubs, fetch) {
  const cache = new Map();
  function load(file) {
    if (Object.hasOwn(stubs, file)) return stubs[file];
    if (cache.has(file)) return cache.get(file);
    if (!file.startsWith('lib/') && !['app/api/conversations/assist/route','app/api/integrations/meta/social/inbox/route','app/api/integrations/meta/social/handoff/route'].includes(file)) throw Error(`Unexpected dependency ${file}`);
    if (!compiled.has(file)) {
      const source = fs.readFileSync(path.join(__dirname, '..', file + '.ts'), 'utf8');
      const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
      compiled.set(file, new vm.Script(outputText, { filename: file + '.ts' }));
    }
    const module = { exports: {} };
    cache.set(file, module.exports);
    compiled.get(file).runInNewContext({
      module, exports: module.exports, Buffer, Date, AbortSignal, console, fetch,
      process: { env: { OPENAI_API_KEY: 'synthetic' } },
      require: name => load(name.startsWith('.') ? path.posix.join(path.posix.dirname(file), name) : name.replace(/^@\//, '')),
    });
    return module.exports;
  }
  return load;
}

async function exercise(channel, options = {}) {
  const calls = { settings: [], inbox: [], audio: [], prompts: [], destinations: [], whatsapp: [] };
  const expected = { channel, threadId: channels[channel] };
  const purpose = channel === 'facebook' ? 'Aluguel' : 'Venda';
  const incoming = purpose === 'Venda' ? 'Quero comprar uma casa no Centro.' : 'Quero alugar um apartamento no Centro.';
  const transcript = purpose === 'Venda' ? 'Posso pagar até 500 mil.' : 'Até 2 mil por mês.';
  const messages = [
    { id: id(7), direction: 'incoming', text: incoming },
    { id: id(9), direction: 'incoming', mediaType: 'audio', text: '[Áudio indisponível]' },
    { id: id(8), direction: 'outgoing', status: options.failed ? 'failed' : 'sent', text: 'Qual é seu orçamento? Também temos opções no Jardim.' },
    { id: id(10), direction: 'incoming', mediaType: 'audio', text: '[Áudio]' },
    { id: id(54), direction: 'incoming', mediaType: 'postback', text: 'Clicou em “Visita”' },
  ];
  const lead = {
    id: `lead:${leadId}`, kind: 'leads', legacy: { id: leadId, table: 'leads', access: 'assigned', assignedTo: actor.brokerId },
    data: { name: 'Nome não enviado ao provedor', purpose, features: 'Varanda' },
  };
  const assistance = {
    reply: 'Quantos quartos você procura no Centro?', explanation: 'Falta confirmar a quantidade de quartos.',
    changes: [{ field: 'region', value: 'Centro', messageId: id(7), evidence: 'no Centro' }],
    missing: ['features'], summary: [{ text: 'Busca imóvel no Centro', messageId: id(7), evidence: incoming }],
  };
  if (options.brokerEvidence) assistance.changes = [{ field: 'region', value: 'Jardim', messageId: id(8), evidence: 'no Jardim' }];
  let snapshots = 0;
  const load = runtime({
    'node:util': require('node:util'), 'server-only': {}, 'next/server': { NextResponse: { json: Response.json } },
    'lib/accounts': { protectedRoute: f => f }, 'lib/tenant-context': { currentAccount: () => actor },
    'lib/request-security': { hasSameOrigin: () => true, hasSafeRequestSize: () => true, consumeRateLimit: async () => true },
    'lib/evolution/server': { EvolutionServerError: class extends Error {}, getEvolutionSnapshot: async () => {
      const record = structuredClone(lead);
      snapshots++;
      if (options.otherBroker || (options.reassigned && snapshots > 1)) record.legacy.assignedTo = id(12);
      return { state: { companyId: options.otherCompany ? id(99) : actor.companyId, records: [record], version: snapshots, sourceRevision: 'revision' } };
    } },
    'lib/ai/tenant-settings-server': { readTenantAISettings: async companyId => {
      calls.settings.push(companyId);
      const settings = load('lib/ai/tenant-settings').getTenantAISettings();
      return { ...settings, brokerAssistantEnabled: !options.disabled, serviceRegions: 'Centro e Vila Nova',
        tone: options.policyChanged && calls.settings.length > 1 ? 'formal' : 'objetivo',
        services: options.saleOnly ? ['Venda'] : settings.services };
    } },
    'lib/lead-channel-server': { leadMessageDestination: async target => {
      calls.destinations.push(target);
      if (calls.destinations.length > 1 && options.denied) throw new (load('lib/social-model').SocialError)('Carteira alterada', 403);
      return calls.destinations.length > 1 && options.changed ? options.changed : expected;
    } },
    'lib/social-messaging': { readSocialInbox: async ({ channel, threadId }) => {
      calls.inbox.push({ channel, threadId });
      const contact = { ...expected, id: expected.threadId, leadId, assignedBrokerId: actor.brokerId, mode: 'suggestions', canSend: true, messages,
        ...(calls.inbox.length > 1 && options.newMessage ? {messages: [...messages, {id: id(55),direction:'incoming',text:'Outra pergunta'}]} : {}),
        ...(calls.inbox.length > 1 && options.takenOver ? {canSend: false} : {}) };
      return { contacts: [
        { ...contact, id: id(40), messages: [{ ...messages[0], text: 'Outra conversa' }] },
        { ...contact, leadId: options.mismatchedLead ? id(41) : leadId },
      ] };
    } },
    'lib/social-audio': { transcribeSocialAudio: async (company, thread, message) => {
      calls.audio.push([company, thread, message]);
      return message === id(10) && !options.missingAudio ? transcript : null;
    } },
    'lib/supabase': { supabaseRequest: async resource => {
      calls.whatsapp.push(resource);
      return resource.startsWith('conversations?') ? [{ id: id(3), company_id: actor.companyId, lead_id: leadId }]
        : [...(options.missingAudio ? [{ id:id(10),company_id:actor.companyId,conversation_id:id(3),direction:'incoming',content:'Áudio recebido' }] : []),
          { id: id(7), company_id: actor.companyId, conversation_id: id(3), direction: 'incoming', content: incoming }];
    } },
    'lib/ai/audio-transcription': { audioNeedsTranscription: text => text === 'Áudio recebido', audioTranscriptText: () => null, transcribeConversationAudio: async () => null },
  }, async (url, request) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    const body = JSON.parse(request.body);
    calls.prompts.push({ ...JSON.parse(body.input[0].content), instructions: body.instructions });
    return Response.json({ status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify(assistance) }] }] });
  });
  const route = load('app/api/conversations/assist/route');
  const response = await route.POST(new Request('https://example.test/api/conversations/assist', {
    method: 'POST', headers: { origin: 'https://example.test' }, body: JSON.stringify({ leadId, sector: 'automatic', ...options.body }),
  }));
  const result = await response.json();
  if (channel !== 'whatsapp') assert.equal(calls.whatsapp.length, 0, 'a social conversation cannot fall back to WhatsApp');
  if (!response.ok) assert.deepEqual(Object.keys(result), ['error'], 'a rejected analysis must not return data');
  return { status: response.status, calls, result, expected, lead, assistance, messages, transcript };
}

(async () => {
  const whatsapp = await exercise('whatsapp');
  const missingWA = await exercise('whatsapp',{missingAudio:true});
  assert.equal(missingWA.status,409);
  assert.equal(missingWA.calls.prompts.length,0);
  assert.equal(whatsapp.status, 200);
  assert.equal(whatsapp.result.messageCount, 1);
  assert.equal(whatsapp.calls.inbox.length, 0);
  assert.equal((await exercise('whatsapp', { changed: { channel: 'instagram', threadId: id(5) } })).status, 409);
  for (const channel of ['instagram', 'facebook']) {
    const inline = { socialTarget: { channel, threadId: channels[channel], messageId: id(10) } };
    for (const options of [{missingAudio:true},{missingAudio:true,body:inline},{failed:true,body:inline}]) {
      const blocked = await exercise(channel,options);
      assert.equal(blocked.status,409);
      assert.match(blocked.result.error,/transcrever/);
      assert.equal(blocked.calls.prompts.length,0,'never suggest from old history when unanswered speech is unavailable');
      if (options.missingAudio) assert.equal(blocked.calls.audio.length,1);
    }
    const quick = await exercise(channel, { body: inline });
    assert.equal(quick.status, 200);
    assert.equal(quick.calls.inbox.length, 2, 'inline suggestions recheck the latest message and the mode');
    for (const flag of ['newMessage','takenOver']) {
      assert.equal((await exercise(channel,{ body:inline, [flag]:true })).status,409,flag);
    }
    for (const invalid of [{messageId:id(54)},{messageId:id(99)},{threadId:id(88)},{channel: channel==='instagram'?'facebook':'instagram'}]) {
      const stale = await exercise(channel,{ body:{socialTarget:{ ...inline.socialTarget,...invalid }} });
      assert.equal(stale.status,409);
      assert.equal(stale.calls.prompts.length,0);
    }
    assert.equal((await exercise(channel,{body:{socialTarget:{...inline.socialTarget,text:'Mensagem falsa'}}})).status,400);
    const { status, calls, result, expected, lead, assistance, messages, transcript } = await exercise(channel);
    assert.equal(status, 200, channel);
    assert.deepEqual(calls.inbox, [expected]);
    assert.deepEqual(calls.destinations, [leadId, leadId]);
    assert.deepEqual(calls.settings, [actor.companyId, actor.companyId]);
    assert.deepEqual(calls.audio, [10, 9].map(n => [actor.companyId, expected.threadId, id(n)]));
    assert.equal(calls.prompts.length, 1);
    const [prompt] = calls.prompts;
    assert.equal(prompt.sector, lead.data.purpose);
    assert.equal(prompt.currentProfile.features, lead.data.features);
    assert.equal(prompt.currentProfile.name, undefined);
    assert.equal(prompt.companyBusinessContext.serviceRegions, 'Centro e Vila Nova');
    assert.match(prompt.instructions, /linguagem direta e objetiva/);
    assert.deepEqual(prompt.recentMessages, [
      { id: id(7), side: 'incoming', text: messages[0].text },
      { id: id(8), side: 'outgoing', text: messages[2].text },
      { id: id(10), side: 'incoming', text: transcript },
    ]);
    assert.equal(result.messageCount, 3);
    assert.equal(result.audioUnavailable, 1);
    assert.deepEqual(result.assistance, assistance);
    assert.deepEqual(result.review, { record: lead, expectedVersion: 2, expectedSourceRevision: 'revision' });

    for (const options of [{ otherBroker: true }, { otherCompany: true }, { disabled: true }, { mismatchedLead: true },
      { body: { channel } }, { body: { settings: { brokerAssistantEnabled: true } } }]) {
      const rejected = await exercise(channel, options);
      assert.equal(rejected.status, options.body ? 400 : options.mismatchedLead ? 409 : 403, JSON.stringify(options));
      assert.equal(rejected.calls.prompts.length, 0);
      assert.equal(rejected.calls.audio.length, 0);
      if (!options.mismatchedLead) assert.equal(rejected.calls.inbox.length, 0);
    }
    const other = channel === 'instagram' ? 'facebook' : 'instagram';
    for (const [options, code] of [
      [{ denied: true }, 403], [{ reassigned: true }, 403], [{ policyChanged: true }, 409],
      [{ changed: { channel: other, threadId: expected.threadId } }, 409],
      [{ changed: { channel, threadId: id(55) } }, 409], [{ brokerEvidence: true }, 502],
    ]) {
      const rejected = await exercise(channel, options);
      assert.equal(rejected.calls.prompts.length, 1, 'one simulated analysis before rejection');
      assert.equal(rejected.status, code, JSON.stringify(options));
    }
  }
  const restricted = await exercise('facebook', { saleOnly: true, body: { sector: 'Venda' } });
  assert.equal(restricted.status, 200);
  assert.equal(restricted.calls.prompts.length, 0, 'selecting a sector cannot override the company service policy');
  assert.deepEqual(restricted.result.assistance.changes, []);
  assert.match(restricted.result.assistance.reply, /não oferece locação/);
  const load = runtime({},()=>{ throw Error('No network for local suggestions'); });
  const { socialQuickReply } = load('lib/ai/social-replies');
  const settings = load('lib/ai/tenant-settings').DEFAULT_TENANT_AI_SETTINGS;
  const preview = (text, extra = {}, policy = {}) => socialQuickReply({
    mode:'suggestions', canSend:true, leadProfile:{interestProfile:{}},
    messages:[{direction:'incoming', text}], ...extra,
  }, {...settings,...policy});
  assert.match(preview('Oi!'), /comprar ou alugar/i);
  assert.match(preview('Quero comprar',{leadProfile:{goal:'Não informado',propertyType:'Não informado',region:'Não informado',interestProfile:{}}}), /casa, apartamento/);
  assert.match(preview('Quero alugar um apartamento'), /cidade/i);
  assert.match(preview('Gostaria de agendar uma visita'), /dia e horário/i);
  assert.match(preview('Oi', {messages:[{direction:'incoming',text:'Quero falar com um corretor'},{direction:'incoming',text:'Oi'}]}), /sou do atendimento/i);
  assert.doesNotMatch(preview('Oi',{}, {services:['Venda']}),/alugar/i);
  assert.equal(preview('Oi',{mode:'automatic'}),undefined);
  assert.equal(preview('Oi',{canSend:false}),undefined);
  assert.equal(preview('Oi',{},{brokerAssistantEnabled:false}),undefined);
  assert.equal(preview('Oi',{messages:[{direction:'incoming',mediaType:'audio',text:'[Áudio]'}]}),undefined);
  assert.equal(preview('Oi',{messages:[{direction:'incoming',mediaType:'audio',text:'[Áudio]'},{direction:'incoming',text:'Oi'}]}),undefined);
  const click={direction:'incoming',mediaType:'postback',text:'Clicou em “Agendar visita”'};
  assert.equal(preview('',{messages:[click]}),undefined);
  assert.equal(preview('',{messages:[click,{direction:'incoming',text:'Oi!'},click]}),preview('Oi!'));
  assert.equal(preview('Oi',{messages:[{direction:'outgoing',text:'Oi!'}]}),undefined);
  for (const channel of ['instagram','facebook']) {
    const changes = [];
    let policy = settings;
    const routes = runtime({
      'next/server': { NextResponse: { json: Response.json } },
      'lib/tenant-context': {currentAccount:()=>actor},
      'lib/accounts': {protectedRoute: action=>action},
      'lib/social-http': {socialBody: async body=>body, socialFailure: err=>Response.json({error:err.message},{status:err.status||503})},
      'lib/ai/tenant-settings-server': {readTenantAISettings:async companyId=>{
        assert.equal(companyId,actor.companyId);
        if(!policy) throw Error('Unavailable');
        return policy;
      }},
      'lib/social-messaging': {
        readSocialInbox:async input=>{
          assert.equal(input.channel,channel);
          return {contacts:[{channel,canSend:true,mode:'suggestions',leadProfile:{interestProfile:{}},messages:[{direction:'incoming',text:'Oi'}]},
            {channel,canSend:false,mode:'automatic',messages:[{direction:'incoming',mediaType:'audio',mediaUrls:['https://lookaside.fbsbx.com/fake']}]}]};
        },
        handoffSocialThread:async (threadId,mode)=>changes.push({threadId,mode}),
      },
    },()=>{throw Error('No paid request during polling');});
    const inbox = routes('app/api/integrations/meta/social/inbox/route');
    const handoff = routes('app/api/integrations/meta/social/handoff/route');
    const contacts = async(extra='')=> (await (await inbox.GET({ nextUrl:new URL('https://example.test/?channel='+channel+extra) })).json()).data.contacts;
    const setMode = async mode=>(await handoff.POST({mode,threadId:channels[channel]})).status;
    const ready=await contacts();
    assert.match(ready[0].replySuggestion,/comprar ou alugar/);
    assert.equal(ready[1].replySuggestion,undefined);
    assert.deepEqual(ready[1].messages[0].mediaUrls,[]);
    assert.deepEqual((await contacts('&before=older'))[1].messages[0].mediaUrls,[]);
    assert.equal(ready[1].automaticEnabled,true);
    policy={...settings,brokerAssistantEnabled:false,automaticMode:'human'};
    const disabled=await contacts();
    assert.equal(disabled[0].replySuggestion,undefined);
    assert.equal(disabled[1].automaticEnabled,false);
    assert.equal(await setMode('automatic'),409);
    assert.equal(await setMode('suggestions'),409);
    assert.equal(changes.length,0);
    policy=null;
    assert.equal((await contacts())[0].aiSettingsUnavailable,true);
    assert.equal(await setMode('human'),200,'must allow manual takeover when settings unavailable');
    policy=settings;
    assert.equal(await setMode('suggestions'),200);
    assert.equal(await setMode('automatic'),200);
    assert.deepEqual(changes.map(item=>item.mode),['human','suggestions','automatic']);
  }
  console.log('PASS assistant routes: WhatsApp, Instagram and Facebook, scoped history and audio, broker access, tenant policy, inline suggestions, evidence and destination changes.');
})().catch(error => { console.error(error); process.exitCode = 1; });
