// Isolated PostgreSQL fixture. net.http_post only inserts a local record; no HTTP.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createDatabase,seedCompanies,id,migration,isolationMigration}=require('./helpers/tenant-test-database.cjs');
const target='20261222010000_social_manual_recovery.sql';
(async()=>{
 const db=await createDatabase();
 try {
  for(const file of fs.readdirSync(path.resolve(__dirname,'../../../supabase/migrations')).filter(file=>file.endsWith('.sql')&&file>isolationMigration&&file<target).sort())await db.exec(migration(file));
  const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
  assert.equal(await scalar("SELECT to_regprocedure('public.dispatch_message_recovery()')"),null,'migrations do not provision the scheduler');
  await db.exec(`
   CREATE SCHEMA net; CREATE SCHEMA vault;
   CREATE TABLE net._http_response(id bigint PRIMARY KEY,status_code integer,created timestamptz DEFAULT now());
   CREATE TABLE net.fixture_requests(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,url text,body jsonb,headers jsonb,timeout_ms integer);
   CREATE FUNCTION net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer)
   RETURNS bigint LANGUAGE plpgsql AS $$ DECLARE request_id bigint; BEGIN
    INSERT INTO net.fixture_requests(url,headers,body,timeout_ms) VALUES(url,headers,body,timeout_milliseconds) RETURNING id INTO request_id;
    RETURN request_id;
   END $$;
   CREATE TABLE vault.decrypted_secrets(name text,decrypted_secret text);
   INSERT INTO vault.decrypted_secrets VALUES('imobflow_message_recovery_secret',repeat('fixture-only-',4));
   CREATE TABLE public.message_recovery_scheduler(id boolean PRIMARY KEY,last_tick_at timestamptz,last_request_at timestamptz,last_request_id bigint,last_http_status integer,last_success_at timestamptz);
   INSERT INTO public.message_recovery_scheduler(id) VALUES(true);
   CREATE FUNCTION public.dispatch_message_recovery() RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
  `);
  await db.exec(migration(target));
  await seedCompanies(db);
  // Keep unrelated workers idle; the test must wake because of manual social work.
  await db.exec('DELETE FROM inbound_reply_jobs; DELETE FROM message_outbox; DELETE FROM social_ai_jobs;');
  const account=await scalar("SELECT bind_social_account($1,$2,'instagram','456','123','Scheduler fixture','fixture-ciphertext','v26.0')",[id(1),id(11)]);
  const incoming=await scalar("SELECT receive_social_message($1,$2,'7001','scheduler-incoming','Olá','[]',NULL,now())",[account,id(7001)]);
  await scalar("SELECT social_handoff($1,$2,$3,'human')",[id(1),id(11),incoming.threadId]);
  const enqueue=async key=>(await scalar("SELECT enqueue_social_batch($1,$2,$3,$4,$5,'human',NULL)",[id(1),incoming.threadId,id(11),key,JSON.stringify([{content:'Fixture',media:[]}])]))[0];
  const requests=()=>scalar('SELECT count(*)::int FROM net.fixture_requests');
  const dispatch=()=>db.query('SELECT public.dispatch_message_recovery()');
  await dispatch();assert.equal(await requests(),0,'no idle HTTP request');
  const pending=await enqueue('fresh-manual');await dispatch();assert.equal(await requests(),0,'fresh manual work is left to its request');
  await db.query("UPDATE social_messages SET updated_at=now()-interval '3 minutes' WHERE id=$1",[pending]);
  await dispatch();assert.equal(await requests(),1,'manual work wakes the existing scheduler without WhatsApp or AI work');
  assert.equal(await scalar('SELECT status FROM social_messages WHERE id=$1',[pending]),'pending','scheduler does not itself send or mutate the message');
  const recorded=(await db.query('SELECT url,body,timeout_ms FROM net.fixture_requests')).rows[0];
  assert.deepEqual(recorded,{url:'https://www.imobflow.net.br/api/automations/recover',body:{},timeout_ms:55000});
  await db.exec('INSERT INTO net._http_response(id,status_code) VALUES(1,200)');
  await scalar('SELECT recover_stale_social_manual($1,100)',[id(1)]);
  await dispatch();assert.equal(await requests(),1,'classified manual work stops waking the worker');
  assert.equal(await scalar('SELECT last_http_status FROM message_recovery_scheduler WHERE id'),200);
  assert.ok(await scalar('SELECT last_success_at FROM message_recovery_scheduler WHERE id'));
  const sending=await enqueue('interrupted-manual');await scalar('SELECT claim_social_message($1,$2)',[id(1),sending]);
  await db.query("UPDATE social_messages SET updated_at=now()-interval '3 minutes' WHERE id=$1",[sending]);
  await dispatch();assert.equal(await requests(),2);
  await scalar('SELECT recover_stale_social_manual($1,100)',[id(1)]);
  assert.equal(await scalar('SELECT status FROM social_messages WHERE id=$1',[sending]),'unknown');
  await dispatch();assert.equal(await requests(),2,'unknown awaits a human and does not cause retries');
  assert.equal(await scalar("SELECT to_regnamespace('cron')"),null,'conditional migration neither installs cron nor schedules a new job');
  for(const role of ['anon','authenticated','service_role']){
   await db.exec(`SET ROLE ${role}`);await assert.rejects(()=>dispatch(),error=>error.code==='42501');await db.exec('RESET ROLE');
  }
  // The operation script used in new environments must have the same behavior.
  const operation=fs.readFileSync(path.resolve(__dirname,'../../../supabase/operations/message-recovery-cron.sql'),'utf8');
  const start=operation.indexOf('CREATE OR REPLACE FUNCTION public.dispatch_message_recovery()');
  const end=operation.indexOf('END $$;',start)+'END $$;'.length;
  assert.ok(start>=0&&end>start);await db.exec(operation.slice(start,end));
  await dispatch();assert.equal(await requests(),2);
  await scalar('SELECT review_social_message($1,$2,$3,$4)',[id(1),id(11),incoming.threadId,sending]);
  const later=await enqueue('new-environment');await db.query("UPDATE social_messages SET updated_at=now()-interval '3 minutes' WHERE id=$1",[later]);
  await dispatch();assert.equal(await requests(),3,'fresh installation script also detects abandoned manual pending work');
  console.log('PASS social manual scheduler: existing installation only, idle/fresh no-op, stale manual wake, classified/unknown idle, preserved metadata, secret-protected dispatcher and matching operation script. Local HTTP stub only.');
 } finally {await db.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
