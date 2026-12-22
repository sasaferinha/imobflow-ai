const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const sharp = require('sharp');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function load(file, deps = {}, globals = {}) {
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,
    {module,exports:module.exports,require:n=>Object.hasOwn(deps,n)?deps[n]:require(n),Buffer,Uint8Array,URL,Response,Request,AbortSignal,Error,Date,process:{env:{}},...globals});
  return module.exports;
}
(async()=>{
  const websiteMedia = load('lib/website/media.ts',{'./model':{WebsiteError:Error}});
  const model = load('lib/media-studio/model.ts',{'../website/media':websiteMedia});
  const bytes = await sharp({create:{width:100,height:100,channels:3,background:'#b5c6ab'}}).jpeg().toBuffer();
  const input = {requestId:id(50),propertyId:id(301),sourceImageUrl:'https://images.example.org/a.jpg',photoIndex:0,kind:'photo',format:'landscape',imageDataUrl:`data:image/jpeg;base64,${bytes.toString('base64')}`};
  const parsed = model.parseMediaRequest(input); assert.equal(parsed.propertyId,input.propertyId); assert.equal(parsed.sourceImageUrl,input.sourceImageUrl);
  assert.notEqual(model.parseMediaRequest({...input,sourceImageUrl:'changed'}).hash,parsed.hash);
  const withoutSource = {...input}; delete withoutSource.sourceImageUrl; assert.throws(()=>model.parseMediaRequest(withoutSource),e=>e.code==='media_invalid_request');
  assert.throws(()=>model.parseMediaRequest({...input,companyId:id(2)}),e=>e.code==='media_invalid_request');
  const owner = {companyId:id(1),brokerId:id(11),role:'owner'};
  let actor=owner, active=true, properties=[{id:id(301),code:'P1',title:'Imóvel de teste',images:[input.sourceImageUrl],video_url:null,status:'Disponível'}];
  let job={id:id(900),company_id:id(1),actor_id:id(11),property_id:id(301),photo_index:0,kind:'photo',status:'completed',source_images:[input.sourceImageUrl],source_video_url:null,result_bytes:bytes.length,result_path:`${id(1)}/${id(900)}/result.jpg`,result_mime:'image/jpeg',expires_at:new Date(Date.now()+86400000).toISOString(),purged_at:null};
  const calls=[]; let published=0, streamed=0;
  const api=load('lib/media-studio/server.ts',{
    '../tenant-context':{currentAccount:()=>actor,withAccount:(_actor,fn)=>fn()},
    '../supabase':{supabaseServiceRequest:async(url,options)=>{
      calls.push({url,options});
      if(url==='rpc/media_studio_properties') {assert.equal(options.body.p_company_id,actor.companyId);assert.equal(options.body.p_actor_id,actor.brokerId);if(!active)throw Error('media_forbidden');return actor.companyId===owner.companyId?structuredClone(properties):[];}
      if(url==='rpc/approve_media_ai_job'){assert.equal(options.body.p_company_id,owner.companyId);assert.equal(options.body.p_actor_id,owner.brokerId);assert.equal(options.body.p_job_id,job.id);job={...job,approved_at:new Date().toISOString(),approved_url:options.body.p_public_url};properties[0].images[0]=job.approved_url;return structuredClone(job);}
      if(url.startsWith('media_ai_jobs?')){assert(url.includes(`company_id=eq.${actor.companyId}&actor_id=eq.${actor.brokerId}`));return actor.companyId===job.company_id && actor.brokerId===job.actor_id?[structuredClone(job)]:[];}
      throw Error('Unexpected request '+url);
    }},
    './model':model,
    './providers':{MediaProviderError:class extends Error{}},
    './storage':{mediaStoragePath:(c,j,f)=>`${c}/${j}/${f}`,streamMediaFile:async()=>{streamed++;return new Response(bytes);},publishMediaFile:async(c,j,k,output)=>{published++;assert.equal(c,owner.companyId);assert.equal(j,job.id);assert.equal(k,'photo');assert.deepEqual(Buffer.from(output),bytes);return `https://fixture.supabase.co/storage/v1/object/public/property-images/${c}/${j}.jpg`;}}
  });
  actor={...owner,role:'broker'};await assert.rejects(()=>api.mediaStudioProperties(),e=>e.code==='media_forbidden');assert.equal(calls.length,0);
  actor=owner;active=false;await assert.rejects(()=>api.approveMediaJob(job.id),e=>e.code==='media_forbidden');assert.equal(published,0);
  active=true;properties[0].images=['changed'];await assert.rejects(()=>api.approveMediaJob(job.id),e=>e.code==='media_property_changed');assert.equal(published,0);
  properties[0].images=[input.sourceImageUrl];actor={companyId:id(2),brokerId:id(21),role:'owner'};await assert.rejects(()=>api.approveMediaJob(job.id),e=>e.code==='media_not_found');assert.equal(published,0);
  actor=owner;const approved=await api.approveMediaJob(job.id);assert(approved.approved_at);assert.equal(published,1);assert.equal(streamed,1);
  await api.approveMediaJob(job.id);assert.equal(published,1,'an approved job is never uploaded/generated again');assert.equal(streamed,1);
  // Changes while the private preview is being read must stop before public
  // storage. Exercise the actual response stream, not only an initial preflight.
  async function approvalDuringStream(change, kind='photo') {
    let enabled=true, propertyReads=0, uploads=0, approvals=0, downloads=0;
    const publicUrl=`https://fixture.supabase.co/storage/v1/object/public/${kind==='photo'?'property-images':'property-videos'}/${owner.companyId}/${job.id}.${kind==='photo'?'jpg':'mp4'}`;
    let property={...properties[0],images:[input.sourceImageUrl],video_url:null};
    let row={...job,kind,approved_at:null,approved_url:null,source_images:[input.sourceImageUrl],source_video_url:null,
      result_path:`${owner.companyId}/${job.id}/result.${kind==='photo'?'jpg':'mp4'}`,result_mime:kind==='photo'?'image/jpeg':'video/mp4'};
    const commit=()=>{row={...row,approved_at:new Date().toISOString(),approved_url:publicUrl};if(kind==='photo')property.images[0]=publicUrl;else property.video_url=publicUrl;};
    const race=load('lib/media-studio/server.ts',{
      '../tenant-context':{currentAccount:()=>owner},'./model':model,'./providers':{MediaProviderError:class extends Error{}},
      '../supabase':{supabaseServiceRequest:async(url,options={})=>{
        if(url.startsWith('media_ai_jobs?')){assert(url.includes(`company_id=eq.${owner.companyId}&actor_id=eq.${owner.brokerId}`));return [structuredClone(row)];}
        if(url==='rpc/media_studio_properties'){
          propertyReads++;assert.equal(options.body.p_company_id,owner.companyId);assert.equal(options.body.p_actor_id,owner.brokerId);
          if(!enabled)throw Error('media_forbidden');
          if(change==='check_timeout'&&propertyReads>1)throw Error('synthetic database timeout');
          return [structuredClone(property)];
        }
        if(url==='rpc/approve_media_ai_job'){
          approvals++;
          if(!enabled)throw Error('media_forbidden');
          if(row.approved_at)return structuredClone(row);
          if(JSON.stringify(property.images)!==JSON.stringify(row.source_images)||(kind==='video'&&property.video_url!==row.source_video_url))throw Error('media_property_changed');
          commit();
          if(change==='commit_timeout')throw Error('synthetic response lost after commit');
          return structuredClone(row);
        }
        throw Error('Unexpected request '+url);
      }},
      './storage':{mediaStoragePath:(c,j,f)=>`${c}/${j}/${f}`,streamMediaFile:async()=>{
        downloads++;
        return new Response(new ReadableStream({pull(controller){
          if(change==='gallery')property.images=[input.sourceImageUrl,'added-while-reading'];
          if(change==='video')property.video_url='https://images.example.org/new-video.mp4';
          if(change==='revoked')enabled=false;
          if(change==='concurrent_approval')commit();
          if(change==='stream_timeout'){controller.error(Error('synthetic stream timeout'));return;}
          controller.enqueue(new Uint8Array(bytes));controller.close();
        }},{highWaterMark:0}));
      },publishMediaFile:async(c,j,k,output)=>{uploads++;assert.equal(c,owner.companyId);assert.equal(j,job.id);assert.equal(k,kind);assert.deepEqual(Buffer.from(output),bytes);return publicUrl;}}
    });
    if(change==='concurrent_approval'){
      const result=await race.approveMediaJob(row.id);assert.equal(result.approved_url,publicUrl);assert(result.approved_at);
      assert.equal(uploads,0,'another approval during download is returned without publishing again');assert.equal(approvals,0);
    }else if(change==='commit_timeout'){
      await assert.rejects(()=>race.approveMediaJob(row.id),e=>e.code==='media_database_unavailable');
      assert.equal(uploads,1);assert.equal(approvals,1);
      const result=await race.approveMediaJob(row.id);assert.equal(result.approved_url,publicUrl);
      assert.equal(uploads,1,'a lost commit response is recovered without upload or generation');assert.equal(approvals,1);assert.equal(downloads,1);
    }else{
      const expected=change==='revoked'?'media_forbidden':change==='check_timeout'?'media_database_unavailable':'media_property_changed';
      await assert.rejects(()=>race.approveMediaJob(row.id),e=>change==='stream_timeout'?e.message==='synthetic stream timeout':e.code===expected);
      assert.equal(uploads,0,`${change}: no public object is created`);assert.equal(approvals,0,`${change}: no approval mutation is attempted`);
    }
  }
  for(const kind of ['photo','video'])for(const change of ['gallery','revoked','concurrent_approval','stream_timeout','check_timeout','commit_timeout'])await approvalDuringStream(change,kind);
  await approvalDuringStream('video','video');
  for (const reused of [false,true]) {
    let providerCalls=0, gallery=[input.sourceImageUrl];
    let row={...job,approved_at:null,approved_url:null,source_images:[input.sourceImageUrl],status:'reserved',request_hash:parsed.hash};
    const raceApi=load('lib/media-studio/server.ts',{
      '../tenant-context':{currentAccount:()=>owner}, './model':model,
      '../supabase':{supabaseServiceRequest:async(url,options={})=>{
        if(url.startsWith('media_ai_jobs?')) {
          if(options.method==='PATCH'){row={...row,...options.body};return [structuredClone(row)];}
          return url.includes('request_id=') ? reused?[structuredClone(row)]:[] : [structuredClone(row)];
        }
        if(url==='rpc/media_studio_properties')return [{...properties[0],images:[...gallery]}];
        if(url.startsWith('media_ai_entitlements?'))return [{enabled:true,photo_enabled:true}];
        if(url==='rpc/reserve_media_ai_job')return {job:structuredClone(row),reused};
        if(url==='rpc/claim_media_ai_job'){row.status='submitting';return structuredClone(row);}
        throw Error('Unexpected request '+url);
      }},
      './providers':{MediaProviderError:class extends Error{},enhancePhoto:async()=>{providerCalls++;throw Error('Paid provider must not run');}},
      './storage':{mediaStoragePath:(c,j,f)=>`${c}/${j}/${f}`,storeMediaFile:async()=>{gallery=[input.sourceImageUrl,'changed-in-another-tab'];}}
    },{process:{env:{MEDIA_AI_OPENAI_KEY:'synthetic-only'}}});
    const failed=await raceApi.createMediaJob(input);
    assert.equal(failed.status,'failed');assert.equal(failed.error_code,'media_property_changed');assert.equal(providerCalls,0,`gallery change before provider aborts ${reused?'reused':'new'} reservation`);
  }
  const website=load('lib/website/model.ts');const projected=website.projectPublicProperty({...properties[0],purpose:'Venda',video_url:'https://fixture.supabase.co/storage/v1/object/public/property-videos/a.mp4'});assert(projected.videoUrl.endsWith('.mp4'));
  assert(!website.projectPublicProperty({...properties[0],purpose:'Venda',video_url:'javascript:alert(1)'}).videoUrl);
  const clientCalls=[];const client=load('lib/media-studio/client.ts',{}, {fetch:async(url,options)=>{clientCalls.push({url,options});return Response.json(url.endsWith('/properties')?{properties}:{job:model.jobView({...job,created_at:new Date().toISOString(),updated_at:new Date().toISOString(),format:'landscape'})});}});
  assert.equal((await client.getMediaProperties()).length,1);await client.approveMediaAiJob(job.id);assert.equal(clientCalls[1].url,`/api/media-studio/jobs/${job.id}/approve`);assert.equal(clientCalls[1].options.body,'{}');assert.equal(clientCalls[1].options.credentials,'same-origin');
  console.log('PASS real media server/client: UUID source required, source hash, owner/tenant/current-gallery checks, concurrent gallery change blocks paid calls for new/reused reservations, post-stream revocation/gallery checks before public upload, exact preview bytes, concurrent/idempotent approval and lost-commit recovery, public video projection, same-origin approval transport.');
})().catch(error=>{console.error(error);process.exitCode=1;});
