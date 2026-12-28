// Real playback and transcription code with synthetic sessions, Page responses, files and provider.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const vm = require('node:vm'), ts = require('typescript');
const compiled = new Map();
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const company = id(1), thread = id(2), message = id(3), page = id(4), broker = id(5);
const mid = 'm_fake-0001', cdn = 'https://cdn.fbsbx.com/fake-clip';
const instagram = 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=123&signature=synthetic';
const graph = 'https://graph.facebook.com/v26.0/' + mid;
const provider = 'https://api.openai.com/v1/audio/transcriptions';
const box = (kind,...values)=>{
  const payload=Buffer.concat(values),head=Buffer.alloc(8);
  head.writeUInt32BE(payload.length+8);head.write(kind,4);return Buffer.concat([head,payload]);
};
const track=kind=>box('trak',box('mdia',box('hdlr',Buffer.alloc(8),Buffer.from(kind))));
const mp4=(...tracks)=>Buffer.concat([box('ftyp',Buffer.from('M4A ')),box('moov',...tracks)]);
const recording = mp4(track('soun'));
const signatureOnly = Buffer.from('....ftyp synthetic clip');
const file = {mime_type:'audio/mp4',file_url:cdn,size:recording.length};
const details = {id:mid,from:{id:'100'},to:{data:[{id:'200'}]},attachments:{data:[file]}};
function fixture(options={}) {
  const cache=new Map(), network=[], reads=[], scopes=[], limits=[], warnings=[];
  const actor = {companyId: company,brokerId: broker,role: options.role || 'broker'};
  const db = async (resource, opts={})=>{
    reads.push({resource,opts});
    if(resource.startsWith('social_messages?')) {
      if(!resource.includes('company_id=eq.'+company+'&thread_id=eq.'+thread+'&id=eq.'+message)) return [];
      if(opts.method==='PATCH') return [{transcript_text:opts.body.transcript_text}];
      return [{media_type:'audio',direction:'incoming',media_urls:[],external_id:mid, ...options.message}];
    }
    if(resource.startsWith('social_threads?company_id=eq.'+company+'&id=eq.'+thread+'&'))
      return [{account_id:page,recipient_id:'100'}];
    if(resource.startsWith('social_accounts?company_id=eq.'+company+'&id=eq.'+page+'&channel=eq.facebook&enabled=eq.true&'))
      return [{id:page,company_id:company,channel:'facebook',login_provider:'facebook',account_id:'200',page_id:'200',
        enabled:true,token_ciphertext:'mock',api_version:'v26.0',...options.account}];
    throw Error('Unexpected scope');
  };
  const fetch = async (url, opts) => {
    url=String(url); network.push({url,opts});
    if(url.startsWith(graph+'?')) {
      assert.equal(new URL(url).searchParams.get('fields'),'id,from,to,attachments');
      return Response.json(options.graph||details,{status:options.graphStatus||200});
    }
    if(url.startsWith(graph+'/attachments?')) {
      assert.equal(new URL(url).searchParams.get('fields'),'id,mime_type,size,file_url');
      assert.equal(new URL(url).searchParams.get('limit'),'2');
      const params = new URL(url).searchParams;
      if(params.has('after') || params.has('offset')) return Response.json(options.tail||{}, {status:options.tailStatus||200});
      return Response.json(options.edge||{}, {status:options.edgeStatus||200});
    }
    if(url===cdn || url===instagram) {
      if (options.redirect) throw Error('redirect forbidden');
      return new Response(options.bytes||recording,{status:options.cdnStatus||200,headers:{'Content-Type':options.mime||'application/octet-stream',
        ...(options.length ? {'Content-Length':String(options.length)} : {})}});
    }
    if(url===provider) return Response.json({text:'Casa de dois quartos.'});
    return new Response(null,{status:403});
  };
  const stubs = {
    'lib/accounts':{protectedRoute: handler=>request=> options.signedOut ? new Response(null,{status:401}):handler(request)},
    'lib/tenant-context':{currentAccount:()=>actor},
    'lib/request-security':{hasSameOrigin:()=>!options.crossOrigin,consumeRateLimit:async (_,bucket)=>{limits.push(bucket);return !options.limited;}},
    'lib/social-messaging':{readSocialInbox:async scope=>{
      scopes.push(scope);
      const reassigned = options.reassigned && scopes.length>1;
      return {contacts:options.hidden?[]:[{id:thread,channel:'facebook',assignedBrokerId:reassigned?id(8):broker,connectionReady:true,...options.contact}]};
    }},
    'lib/supabase':{supabaseServiceRequest:db},
    'lib/social-connections':{decryptSocialToken:(value,tenant)=>value==='mock'&&tenant===company?'page-test':null},
  };
  function load(name) {
    if(stubs[name]) return stubs[name];
    if(cache.has(name)) return cache.get(name);
    const mod={exports:{}};cache.set(name,mod.exports);
    if (!compiled.has(name)) {
      const code=ts.transpileModule(fs.readFileSync(path.join(__dirname,'..',name+'.ts'),'utf8'),
        {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
      compiled.set(name,new vm.Script(code,{filename:name}));
    }
    compiled.get(name).runInNewContext({module:mod,exports:mod.exports,console:{warn:(...args)=>warnings.push(args)},require:dep=>dep.startsWith('@/')?load(dep.slice(2)):
      dep.startsWith('.')?load(path.posix.join(path.posix.dirname(name),dep)):require(dep),
      process:{env:{META_APP_SECRET:'fixture-only',...(options.key?{OPENAI_API_KEY:'test-only'}:{})}},URL,Buffer,Blob,Date,AbortSignal,Uint8Array,
      ReadableStream,Headers,FormData,Response,fetch});
    return mod.exports;
  }
  const play = (extra='',headers={}) => load('app/api/integrations/meta/social/audio/route').GET({
    nextUrl:new URL('https://example.test/?threadId='+thread+'&messageId='+(options.messageId||message)+extra),headers:new Headers(headers),
  });
  const analyze = () => load('lib/social-audio').transcribeSocialAudio(company,thread,message);
  return {play,analyze,reads,scopes,network,limits,warnings,model:load('lib/social-model')};
}
module.exports = async function checkMessengerAudio(){
  let f=fixture(), res=await f.play('',{range:'bytes=4-7'});
  assert.equal(res.status,206);
  assert.equal(f.limits.length,1);
  assert.ok(f.limits[0].length <= 80,'bucket must fit consume_rate_limit');
  const limitBucket=f.limits[0];
  assert.equal(await res.text(),'ftyp');
  assert.equal(res.headers.get('content-type'),'audio/mp4');
  assert.match(res.headers.get('cache-control'),/private, no-store/);
  assert.equal(res.headers.get('cross-origin-resource-policy'),'same-origin');
  assert.equal(f.scopes.length,2);
  assert.ok(f.scopes.every(s=>s.threadId===thread && s.channel==='facebook'));
  assert.equal(f.network.length,2);
  assert.ok(f.network[0].url.startsWith(graph+'?'));
  assert.ok(!f.network[0].url.includes('page-test'));
  assert.equal(new URL(f.network[0].url).searchParams.get('appsecret_proof').length,64);
  assert.ok(!f.network[0].url.includes('fixture-only'));
  assert.equal(f.network[0].opts.headers.Authorization,'Bearer page-test');
  assert.equal(f.network[1].url,cdn);
  assert.ok(!f.network[1].opts.headers);
  assert.ok(f.network.every(r=>r.opts.redirect==='error' && r.opts.credentials==='omit' && r.opts.cache==='no-store'));
  assert.ok(f.reads.every(r=>!r.opts.method));
  const partial = {...details, attachments:{data:[{id:'clip'}]}};
  const edge = {data:[{...file,id:'clip'}]};
  f=fixture({graph:partial,edge});
  assert.equal((await f.play()).status,200);
  assert.equal(f.network.length,3);
  assert.equal(f.network[1].opts.headers.Authorization,'Bearer page-test');
  assert.equal(f.network[2].url,cdn);
  assert.ok(!f.network[2].opts.headers);
  assert.deepEqual(f.warnings,[]);
  const continuation = graph+'/attachments?limit=2&access_token=excluded&offset=2';
  const paged = {...details,attachments:{...edge,paging:{next:continuation}}};
  f=fixture({graph:paged,edge});assert.equal((await f.play()).status,200);
  assert.equal(f.network.length,3);
  for (const paging of [{next:continuation},{next:continuation,cursors:{after:'opaque=='}}]) {
    f=fixture({graph:paged,edge:{...edge,paging},tail:{data:[]}});
    assert.equal((await f.play()).status,200);
    const url=new URL(f.network[2].url);
    assert.equal(url.origin+url.pathname,graph+'/attachments');
    assert.equal(url.searchParams.get(paging.cursors?'after':'offset'),paging.cursors?'opaque==':'1');
    assert.equal(url.searchParams.has('access_token'),false);
    assert.equal(f.network.length,4);
    assert.equal(f.network[3].url,cdn);
  }
  for(const tail of [edge,{data:[],paging:{next:continuation}}]) {
    f=fixture({graph:paged,edge:paged.attachments,tail,key:true});
    assert.equal((await f.play('',{range:'bytes=4-7'})).status,206);
    assert.equal(f.network.filter(r=>r.url===cdn).length,1);
    assert.equal(await f.analyze(),null);
    assert.equal(f.network.filter(r=>r.url===cdn).length,1);
    assert.ok(f.network.every(r=>r.url!==provider));
    assert.ok(f.reads.every(r=>!r.opts.method));
  }
  for(const opts of [{tailStatus:403},{tail:{data:[...edge.data,...edge.data]}},
    {tail:{data:[{...edge.data[0],size:999}]}},{tail:{data:[{...edge.data[0],mime_type:'audio/mpeg'}]}},
    {graph:{...details,attachments:undefined},tail:edge},{tail:{data:[file]}},
    {graph:{...details,attachments:{data:[{...file,id:'other'}],paging:{next:continuation}}},tail:edge},
    {graph:{...details,attachments:{data:[{...file,id:'clip',size:999}],paging:{next:continuation}}},tail:edge},
    {tail:{data:[{...file,id:'other'}]}},{tail:{}},{edge:{...edge,paging:{next:'https://example.com/a?offset=1'}}}]) {
    f=fixture({graph:paged,edge:paged.attachments,...opts});
    assert.equal((await f.play()).status,404);
    assert.ok(f.network.every(item=>item.url.startsWith(graph)));
  }
  f=fixture({graph:{error:{code:190,error_subcode:463,message:'private text'}},graphStatus:400});
  assert.equal((await f.play()).status,404);
  assert.deepEqual(f.warnings,[['messenger_audio','message_refused',400,190,463]]);
  for(const opts of [{edge:{data:[file]}},{edge:{data:[edge.data[0],file]}},{edgeStatus:403},
    {edge:{data:edge.data,paging:{next:'more'}}},{edge:{data:[{...edge.data[0],file_url:'https://example.org/fake'}]}}]){
    f=fixture({graph:partial,...opts});assert.equal((await f.play()).status,404);assert.equal(f.network.length,2);
  }
  const query='&channel=instagram';
  const ig={contact:{channel:'instagram'},message:{media_urls:[instagram]},mime:'audio/mp4',bytes:mp4(track('soun')),key:true};
  f=fixture(ig);
  const projection=f.model.publicSocialMessage;
  assert.equal(projection({direction:'incoming',media_type:'audio',media_urls:[instagram]}).mediaUrls.length,0);
  assert.equal(projection({direction:'incoming',media_type:'image',media_urls:[instagram]}).mediaUrls[0],instagram);
  res=await f.play(query,{range:'bytes=4-7'});
  assert.equal(res.status,206);
  assert.equal(await res.text(),'ftyp');
  assert.equal(res.headers.get('content-type'),'audio/mp4');
  assert.equal(res.headers.get('cross-origin-resource-policy'),'same-origin');
  assert.match(res.headers.get('cache-control'),/private, no-store/);
  assert.equal(res.headers.get('x-content-type-options'),'nosniff');
  assert.equal(f.limits[0],limitBucket,'one playback limit per tenant and actor across channels');
  assert.equal(f.scopes.length,2);
  assert.ok(f.scopes.every(s=>s.channel==='instagram' && s.threadId===thread));
  assert.equal(f.reads.length,1);
  assert.ok(!f.reads[0].opts.method);
  assert.deepEqual(f.network.map(r=>r.url),[instagram]);
  assert.ok(f.network.every(r=>r.opts.redirect==='error' && !r.opts.headers && r.opts.credentials==='omit' && r.opts.cache==='no-store'));
  for (const extra of ['&channel=', '&channel=whatsapp', query+query, query+'&channel=facebook', query+'&url='+instagram]) {
    f=fixture(ig); assert.equal((await f.play(extra)).status,400); assert.equal(f.network.length,0);
  }
  for (const opts of [{signedOut:true},{crossOrigin:true},{limited:true},{hidden:true},{messageId:id(11)},
    {contact:{channel:'facebook'}},{contact:{channel:'instagram',assignedBrokerId:null}},
    {contact:{channel:'instagram',connectionReady:false}},{contact:{channel:'instagram',assignedBrokerId:id(8)}},
    {message:{media_urls:[]}},{message:{media_urls:[instagram,instagram]}},
    {message:{media_urls:['https://cdn.fbsbx.com/ig']}},{message:{media_urls:[instagram],direction:'outgoing'}}]) {
    f=fixture({...ig,...opts}); assert.ok(!(await f.play(query)).ok); assert.equal(f.network.length,0);
  }
  for (const opts of [{reassigned:true},{redirect:true},{cdnStatus:403},{mime:'text/html'},{length:16777217},
    {bytes:Buffer.from('not audio')},{mime:'video/mp4',bytes:mp4(track('soun'),track('vide'))}]) {
    f=fixture({...ig,...opts}); res=await f.play(query);
    assert.equal(res.status,404); assert.equal(await res.text(),'');
    assert.deepEqual(f.network.map(r=>r.url),[instagram],'no Page recovery or transcription for Instagram playback');
    assert.equal(f.reads.length,1);
    assert.ok(!JSON.stringify(f.warnings).includes('synthetic'));
  }
  f=fixture({...ig,role:'owner',contact:{channel:'instagram',assignedBrokerId:id(8)},mime:'video/mp4'});
  assert.equal((await f.play(query)).status,200);
  for (const bytes of [signatureOnly, mp4(track('vide')), mp4(track('soun'),track('vide'))]) {
    for (const channel of ['instagram','facebook']) {
      f=fixture({key:true,bytes,mime:'audio/mp4',contact:{channel},...(channel==='instagram'
        ? {message:{media_urls:[instagram],external_id:'ig_recording'}} : {})});
      assert.equal((await f.play('&channel='+channel)).status,404);
      assert.equal(await f.analyze(),null);
      assert.ok(f.network.every(r=>r.url!==provider),'a false audio/mp4 label cannot send video to transcription');
    }
  }
  f=fixture(ig); assert.equal((await f.play('&channel=facebook')).status,404); assert.equal(f.network.length,0);
  f=fixture(); assert.equal((await f.play('&channel=facebook')).status,200);
  console.log('PASS Instagram audio: private scoped ranges, visibility, content checks, no Page recovery, no transcription or signed links.');
  const metadataOnly = mime_type=>({...details,attachments:{data:[{id:'clip',mime_type}]}});
  const linkOnly = {data:[{id:'clip',file_url:cdn}]};
  const frame = Buffer.from([255,241,80,128,1,31,252,0]);
  const aac = Buffer.concat([frame,frame]);
  const wave = Buffer.alloc(46);
  wave.write('RIFF');wave.writeUInt32LE(38,4);wave.write('WAVEfmt ',8);
  wave.writeUInt32LE(16,16);wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);
  wave.writeUInt32LE(16000,24);wave.writeUInt32LE(32000,28);wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);
  wave.write('data',36);wave.writeUInt32LE(2,40);
  const ebml=(hex,...values)=>{
    const body=Buffer.concat(values);
    return Buffer.concat([Buffer.from(hex,'hex'),Buffer.from([128+body.length]),body]);
  };
  const audioTrack=ebml('ae',ebml('83',Buffer.from([2])),ebml('86',Buffer.from('A_OPUS')));
  const videoTrack=ebml('ae',ebml('83',Buffer.from([1])),ebml('86',Buffer.from('V_VP9')));
  const webm=(...tracks)=>Buffer.concat([ebml('1a45dfa3',ebml('4282',Buffer.from('webm'))),
    Buffer.from('1853806701ffffffffffffff','hex'),ebml('1654ae6b',...tracks),ebml('1f43b675',Buffer.from([1,2]))]);
  for (const [label,mime,bytes,expected] of [
    ['audio/aac','application/octet-stream',aac,'audio/aac'],
    ['audio/aac','audio/mp4',mp4(track('soun')),'audio/mp4'],
    ['application/mp4','application/octet-stream',mp4(track('vide')),null],
    ['audio/3gpp','application/octet-stream',mp4(track('vide')),null],
    ['video/mp4; codecs=mp4a','audio/aac',mp4(track('soun')),'audio/mp4'],
    ['audio/x-wav','audio/wav',wave,'audio/wav'],
    ['audio/webm;codecs=opus','video/webm',webm(audioTrack),'audio/webm'],
    ['audio/webm','application/octet-stream',webm(audioTrack,videoTrack),null],
    ['video/webm','video/webm',webm(videoTrack),null],
    ['audio/webm','audio/webm',webm(audioTrack).subarray(0,36),null],
    ['audio/wav','audio/wav',wave.subarray(0,44),null],
    ['audio/aac','audio/aac',frame,null],['audio/mpeg','audio/mpeg',aac,null],
    ['audio/aac','audio/aac',mp4(track('vide')),null],['audio/aac','text/html',aac,null],
  ]) {
    const attachment={...file,id:'clip',mime_type:label,size:bytes.length};
    const list={data:[attachment],paging:{next:continuation}};
    f=fixture({graph:{...details,attachments:list},edge:list,tail:list,mime,bytes,key:true});
    const result=await f.play('',{range:'bytes=0-3'});
    assert.equal(result.status,expected?206:404,label+' via '+mime);
    assert.equal(result.headers.get('content-type'),expected);
    assert.ok(f.network.every(r=>r.url!==provider));
    assert.ok(f.reads.every(r=>!r.opts.method));
  }
  for (const [mime_type,bytes] of [['audio/webm',webm(audioTrack)],['audio/aac',aac],['audio/wav',wave],
    ['video/mp4; codecs=mp4a',mp4(track('soun'))],['application/octet-stream; custom=1',mp4(track('soun'))]]) {
    f=fixture({graph:{...details,attachments:{data:[{...file,mime_type}]}},bytes,key:true});
    assert.equal(await f.analyze(),null);
    assert.ok(f.network.every(r=>r.url!==provider));
  }
  f=fixture({graph:metadataOnly('audio/mpeg'),edge:linkOnly,bytes:Buffer.from('ID3 synthetic')});
  assert.equal((await f.play()).status,200);
  f=fixture({graph:metadataOnly('audio/mpeg'),edge});assert.equal((await f.play()).status,404);
  for (const second of [linkOnly,edge]) {
    f=fixture({graph:metadataOnly('video/mp4'),edge:second,mime:'audio/mp4',bytes:mp4(track('vide'))});
    assert.equal((await f.play()).status,404);
  }
  for(const mime of ['video/mp4','application/octet-stream']){
    for(const [bytes,expected] of [[mp4(track('soun')),200],[mp4(track('soun'),track('vide')),404],
      [mp4(track('vide')),404],[signatureOnly,404],[mp4(Buffer.alloc(8)),404],[mp4(track('soun')).subarray(0,32),404]]){
      f=fixture({graph:partial,edge:{data:[{id:'clip',file_url:cdn,size:0}]},mime,bytes});
      assert.equal((await f.play()).status,expected);
    }
  }
  f=fixture({graph:partial,edge:{data:[{id:'clip',file_url:cdn}]},mime:'audio/mp4'});
  assert.equal((await f.play()).status,200);
  f=fixture({cdnStatus:403});assert.equal((await f.play()).status,404);
  assert.deepEqual(f.warnings,[['messenger_audio','media_refused',403,0,0]]);
  f=fixture({role:'owner',contact:{assignedBrokerId:id(8)}});
  assert.equal((await f.play()).status,200);
  f=fixture({key:true,message:{media_urls:['https://scontent.xx.fbcdn.net/expired']}});
  assert.equal(await f.analyze(),'Casa de dois quartos.');
  assert.equal(f.network.length,4);
  assert.equal(f.network.at(-1).url,provider);
  assert.equal(f.network.at(-1).opts.body.get('file').type,'audio/mp4');
  assert.equal(f.reads.filter(r=>r.opts.method==='PATCH').length,1);
  for(const options of [{signedOut:true},{contact:{assignedBrokerId:id(8)}},{hidden:true},{contact:{channel:'instagram'}},
    {contact:{connectionReady:false}},{crossOrigin:true},{limited:true},{messageId:'invalid'},{messageId:id(11)},
    {message:{direction:'outgoing'}},{message:{media_type:'image'}},{message:{external_id:'m_fake/path'}},
    {account:{enabled:false}},{account:{channel:'instagram'}},{account:{login_provider:'instagram'}},
    {account:{company_id:id(9)}},{account:{token_expires_at:'2020-01-01'}},{account:{account_id:'999'}}]) {
    f=fixture(options);assert.ok(!(await f.play()).ok);assert.equal(f.network.length,0);
  }
  f=fixture();assert.equal((await f.play('&url=https://example.test')).status,400);
  assert.equal((await f.play('&messageId='+message)).status,400);
  assert.equal((await f.play('',{'sec-fetch-site':'cross-site'})).status,403);
  assert.equal(f.network.length,0);
  f=fixture({reassigned:true});res=await f.play();assert.equal(res.status,404);
  assert.equal(await res.text(),'');assert.equal(f.scopes.length,2);
  for(const graph of [{id:'other'},{error:{code:200}},{from:{id:'900'}},{to:{data:[{id:'999'}]}},
    {attachments:{data:[file,file]}},{attachments:{data:[file],paging:{next:'more'}}},
    ...[{file_url:'https://cdn.fbsbx.com.evil.org/file'},{file_url:'http://cdn.fbsbx.com/file'},
      {file_url:'https://cdn.fbsbx.com:1234/file'},{size:16777217},{mime_type:'text/html'}].map(patch=>({attachments:{data:[{...file,...patch}]}}))]) {
    f=fixture({key:true,graph:{...details,...graph}});
    assert.equal(await f.analyze(),null);
    assert.equal(f.network.length,1);
  }
  for(const options of [{graphStatus:403},{bytes:Buffer.from('<html>')},{mime:'text/html'},{mime:'audio/ogg'}]) {
    f=fixture({key:true,...options});
    assert.equal(await f.analyze(),null);
    assert.ok(f.network.every(r=>r.url!==provider));
    assert.ok(f.reads.every(r=>!r.opts.method));
  }
  console.log('PASS Messenger audio: scoped access, ranges, Page and participant checks, expired links, no playback transcription, invalid files and reassignment.');
};
