// Entire migration history plus cross-feature smoke checks, using isolated PostgreSQL only.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createDatabase,seedCompanies,id,migration,isolationMigration}=require('./helpers/tenant-test-database.cjs');
async function testSocialPostbacks(db,scalar) {
 const past = minutes => new Date(Date.now()-minutes*60000).toISOString();
 const native = await scalar("SELECT bind_instagram_account($1,$2,'470','Native','fixture-ig','v26.0',now()+interval '10 days')",[id(2),id(21)]);
 const page = await scalar("SELECT bind_social_account($1,$2,'facebook','120','120','Page','fixture-fb','v26.0')",[id(1),id(11)]);
 const sharedId='postback:'+'a'.repeat(64), title='Clicou em “Agendar visita”';
 const post = args => scalar('SELECT receive_social_postback($1,$2,$3,$4,$5,$6,$7,$8,$9)',args);
 const clickTime=past(5);
 for (const [account,channel,company,owner,lead] of [[native,'instagram',id(2),id(21),id(8002)],[page,'facebook',id(1),id(11),id(8001)]]) {
  await scalar("SELECT configure_social_account($1,$2,$3,'mode','automatic')",[company,owner,channel]);
  const args=[company,account,channel,channel,lead,'788',sharedId,title,clickTime];
  for(const [index,invalid] of [[0,company===id(1)?id(2):id(1)],[2,'wrong'],[3,'wrong'],[6,'bad-id'],[7,' ']]) {
   const bad=args.slice();bad[index]=invalid;
   await assert.rejects(()=>post(bad),/social_connection_unavailable|social_invalid/);
  }
  const click=await post(args);
  assert.equal(click.companyId,company);assert.equal(click.leadId,lead);assert.equal(click.mode,'automatic');
  assert.equal((await post(args)).saved,false,'one click per thread and external ID');
  const thread=click.threadId;
  const state=async()=>(await db.query('SELECT last_inbound_at,last_inbound_message_id,last_message_at FROM social_threads WHERE company_id=$1 AND id=$2',[company,thread])).rows[0];
  assert.deepEqual(await state(),{last_inbound_at:null,last_inbound_message_id:null,last_message_at:new Date(clickTime)});
  assert.equal(await scalar("SELECT count(*)::int FROM social_messages WHERE company_id=$1 AND thread_id=$2 AND media_type='postback' AND content=$3 AND NOT notification_eligible",[company,thread,title]),1);
  assert.equal(await scalar('SELECT count(*)::int FROM social_ai_jobs WHERE thread_id=$1',[thread]),0);
  assert.equal(await scalar('SELECT count(*)::int FROM social_threads WHERE company_id<>$1 AND id=$2',[company,thread]),0);
  const receive = (mid,at,type=null) => scalar("SELECT receive_social_message($1,$2,'788',$3,'Olá','[]',$4,$5)",[account,lead,mid,type,at]);
  const expired=await receive('old',past(1500));
  await post([...args.slice(0,6),'postback:'+'b'.repeat(64),title,past(4)]);
  assert.equal((await state()).last_inbound_message_id,expired.messageId);
  assert.ok((await state()).last_inbound_at < new Date(past(1440)),'click cannot reopen a closed window');
  const message=await receive('new',past(3));
  const voice=await receive('voice',past(2),'audio');
  const before=await state();
  assert.equal(before.last_inbound_message_id,voice.messageId);
  await post([...args.slice(0,6),'postback:'+'c'.repeat(64),title,past(10)]);
  assert.deepEqual(await state(),before,'late click preserves display order and reply target');
  const recent=past(1);
  await post([...args.slice(0,6),'postback:'+'d'.repeat(64),title,recent]);
  assert.deepEqual(await state(),{...before,last_message_at:new Date(recent)},'only display time advances');
  assert.equal(await scalar("SELECT count(*)::int FROM social_ai_jobs WHERE thread_id=$1 AND status='pending'",[thread]),2);
  for(const input of [message,voice])assert.equal(await scalar('SELECT status FROM social_ai_jobs WHERE message_id=$1',[input.messageId]),'pending');
  const inbox=await scalar('SELECT read_social_inbox($1,$2,$3,$4)',[company,owner,channel,thread]);
  assert.equal(inbox[0].messages[0].content,title);assert.equal(inbox[0].messages[0].media_type,'postback');
  assert.deepEqual(await scalar('SELECT read_social_inbox($1,$2,$3,$4)',company===id(1)?[id(2),id(21),channel,thread]:[id(1),id(11),channel,thread]),[]);
 }
 for(const role of ['anon','authenticated']){
  await db.exec('RESET ROLE;SET ROLE '+role);
  await assert.rejects(()=>post([id(2),native,'instagram','instagram',id(8002),'788',sharedId,title,clickTime]),/permission denied/);
 }
 await db.exec('RESET ROLE;SET ROLE service_role');
}
(async()=>{
 const db=await createDatabase();try{
  const files=fs.readdirSync(path.resolve(__dirname,'../../../supabase/migrations')).filter(f=>f.endsWith('.sql')&&f>isolationMigration).sort();
  const names=['20261108120000_visit_feedback.sql','20261108121000_social_messaging.sql','20261108122000_website_domains.sql','20261108123000_social_ai.sql','20261108124000_meta_ads_drafts_attribution.sql','20261108125000_social_notifications.sql'];
  assert.deepEqual(files.filter(f=>names.includes(f)),names);assert.ok(files.indexOf('20261108020000_admin_conversation_control.sql')<files.indexOf(names[0]));
  for(const file of files)await db.exec(migration(file));
  await seedCompanies(db);const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
  await db.exec('SET ROLE service_role');
  assert.equal(await scalar('SELECT change_conversation_owner($1,$2,$3,false)',[id(1),id(101),id(11)]),true);assert.equal(await scalar('SELECT count(*)::int FROM conversation_owner_events WHERE company_id=$1',[id(1)]),1,'recent main administrator audit survives all six migrations');
  const account=await scalar("SELECT bind_social_account($1,$2,'instagram','456','123','Synthetic','encrypted-fixture','v26.0')",[id(1),id(11)]);
  await scalar("SELECT configure_social_account($1,$2,'instagram','mode','automatic')",[id(1),id(11)]);
  const receive=()=>scalar("SELECT receive_social_message($1,$2,'7001','integrated-incoming','Quero uma casa','[]',NULL,$3)",[account,id(7001),new Date().toISOString()]);
  const incoming=await receive();assert.equal(incoming.saved,true);assert.equal((await receive()).saved,false);
  assert.equal(await scalar('SELECT notification_eligible FROM social_messages WHERE id=$1',[incoming.messageId]),true,'notification wrapper retains verified arrival');
  assert.equal(await scalar('SELECT count(*)::int FROM social_ai_jobs WHERE company_id=$1 AND message_id=$2',[id(1),incoming.messageId]),1,'notification replacement and AI trigger coexist without duplicate jobs');
  const snapshot=await scalar('SELECT social_ai_profile($1,$2)',[id(1),incoming.leadId]);
  const prepared=await scalar("SELECT prepare_social_ai_turn($1,$2,$3,'{}','Qual bairro?',false,$4)",[id(1),incoming.threadId,incoming.messageId,JSON.stringify(snapshot)]);assert.equal(prepared.ready,true);
  const queued=await scalar("SELECT enqueue_social_batch($1,$2,NULL,'integrated-ai',$3,'ai',$4)",[id(1),incoming.threadId,JSON.stringify([{content:'Qual bairro?',media:[]}]),incoming.messageId]);
  await scalar("SELECT receive_social_postback($1,$2,'instagram','facebook',$3,'7001',$4,'Clicou em “Ver”',now())",[id(1),account,incoming.leadId,'postback:'+'f'.repeat(64)]);
  assert.ok(await scalar('SELECT claim_social_message($1,$2)',[id(1),queued[0]]),'combined grants and latest guards allow authorized AI dispatch reservation');
  assert.equal(await scalar('SELECT count(*)::int FROM messages WHERE company_id=$1',[id(1)]),1,'social flow never creates WhatsApp messages');
  const domain=await scalar("SELECT manage_website_domain($1,$2,'create','imobiliaria-fixture.example.com',NULL,NULL,$3)",[id(1),id(11),'b'.repeat(64)]);assert.ok(domain.id);assert.equal(domain.status,'pending','domain starts pending with no fake DNS/provider success');
  await assert.rejects(()=>scalar("SELECT manage_website_domain($1,$2,'create','imobiliaria-fixture.example.com',NULL,NULL,$3)",[id(2),id(21),'c'.repeat(64)]),/website_domain_reserved/);
  await db.query("INSERT INTO leads(id,company_id,name,phone,interest_profile) VALUES($1,$2,'Synthetic website contact','',$3)",[id(7002),id(1),JSON.stringify({websiteAttribution:{source:'facebook',medium:'paid',campaign:'123456',content:'987654',term:'',campaignId:'123456',adId:'987654'}})]);
  assert.equal(await scalar('SELECT campaign_id FROM lead_ad_attributions WHERE company_id=$1 AND lead_id=$2',[id(1),id(7002)]),'123456','attribution trigger survives combined migrations');
  for(const table of ['property_feedback_requests','company_website_domains','social_ai_jobs','lead_ad_attributions','social_messages'])assert.equal(await scalar('SELECT count(*)::int FROM '+table+' WHERE company_id=$1',[id(2)]),0,'no cross-company rows in '+table);
  await testSocialPostbacks(db,scalar);
  const recent = new Date(Date.now()-60000).toISOString();
  await db.query("INSERT INTO leads(id,company_id,name,phone,interest_profile) VALUES($1,$2,'Synthetic history','',$3)",
   [id(8100),id(1),JSON.stringify({socialMessages:[{id:'history-only',at:recent,text:'Mensagem histórica'}]})]);
  const legacy = await scalar("SELECT receive_social_postback($1,$2,'instagram','facebook',$3,'8100',$4,'Clicou em “Ver”',now())",
   [id(1),account,id(8100),'postback:'+'e'.repeat(64)]);
  assert.equal(await scalar('SELECT count(*)::int FROM social_messages WHERE thread_id=$1 AND NOT notification_eligible',[legacy.threadId]),2);
  assert.equal(await scalar('SELECT count(*)::int FROM social_ai_jobs WHERE thread_id=$1',[legacy.threadId]),0,'restored history and click are silent');
  const reply=await scalar("SELECT receive_social_message($1,$2,'8100','new-text','Mensagem nova','[]',NULL,now())",[account,id(8100)]);
  assert.equal(await scalar('SELECT count(*)::int FROM social_ai_jobs WHERE thread_id=$1 AND message_id=$2',[legacy.threadId,reply.messageId]),1,'new inbound still schedules');
  assert.equal(await scalar("SELECT media_type FROM social_messages WHERE thread_id=$1 AND external_id='history-only'",[legacy.threadId]),'legacy_history');
  const late=await scalar("SELECT receive_social_message($1,$2,'8100','late-text','Quero falar com um corretor','[]',NULL,$3)",[account,id(8100),new Date(Date.now()-1000).toISOString()]);
  assert.equal(await scalar('SELECT count(*)::int FROM social_ai_jobs WHERE thread_id=$1 AND message_id=$2',[legacy.threadId,late.messageId]),1,'out-of-order requests remain part of the sequence');
  assert.equal(await scalar('SELECT last_inbound_message_id FROM social_threads WHERE id=$1',[legacy.threadId]),reply.messageId,'late message does not supersede the latest');
  await db.exec('RESET ROLE;SET ROLE anon');await assert.rejects(()=>db.query('SELECT * FROM social_ai_jobs'),/permission denied/);await assert.rejects(()=>db.query('SELECT * FROM company_website_domains'),/permission denied/);await db.exec('RESET ROLE');
  console.log(`PASS combined migrations: ${files.length} post-isolation migrations, recent administrator control before all six new migrations, service-role cross-feature smoke, notifications+AI job dedup, domains pending/isolation, attribution, no WhatsApp fallback and anonymous denial. No external network.`);
 }finally{await db.close();}
})().catch(error=>{console.error(error);process.exit(1);});
