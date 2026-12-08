const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDatabase, seedCompanies, id, migration, isolationMigration } = require('./helpers/tenant-test-database.cjs');

// Actual migrations in isolated PostgreSQL/WASM, no remote DB or paid provider.
// Run production's text[] NOT NULL/default shape and legacy JSONB independently.
async function run(storageType) {
  const db = await createDatabase();
  try {
    if (storageType === 'text[]') {
      // Fixture-only: the helper starts with an EMPTY legacy table. Set the
      // production shape before seeding data or executing the migration tested.
      await db.exec("ALTER TABLE properties ALTER COLUMN images DROP DEFAULT; ALTER TABLE properties ALTER COLUMN images TYPE text[] USING ARRAY[]::text[]; ALTER TABLE properties ALTER COLUMN images SET DEFAULT '{}'::text[]; ALTER TABLE properties ALTER COLUMN images SET NOT NULL;");
    }
    const currentMigration='20261207010000_media_ai_real_properties.sql';
    const migrations=fs.readdirSync(path.resolve(__dirname, '../../../supabase/migrations')).filter(n => n.endsWith('.sql') && n > isolationMigration).sort();
    for (const name of migrations.filter(n => n < currentMigration)) await db.exec(migration(name));
    await seedCompanies(db);
    const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
    const company = id(1), actor = id(11), property = id(301), original = 'https://images.example.org/original.jpg';
    const neighbours=['https://images.example.org/first.jpg?crop=1,2&room={sala}','https://images.example.org/last.jpg?caption="janela"'];
    const initialGallery=[neighbours[0],original,neighbours[1]];
    const setGallery = images => images === null ? db.query('UPDATE properties SET images=NULL WHERE id=$1',[property])
      : storageType === 'text[]' ? db.query(`UPDATE properties SET images=ARRAY[${images.map((_,i)=>`$${i+1}`).join(',')}]::text[] WHERE id=$${images.length+1}`,[...images,property])
      : db.query('UPDATE properties SET images=$1::jsonb WHERE id=$2',[JSON.stringify(images),property]);
    const shape = async () => (await db.query("SELECT format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull,pg_get_expr(d.adbin,d.adrelid) AS default_value FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid='public.properties'::regclass AND a.attname='images'")).rows[0];
    await setGallery(initialGallery);
    const beforeShape=await shape(), beforeStorage=await scalar("SELECT relfilenode FROM pg_class WHERE oid='public.properties'::regclass");
    const beforeRow=await scalar('SELECT to_jsonb(p) FROM properties p WHERE id=$1',[property]);
    assert.equal(beforeShape.type,storageType);
    if(storageType==='text[]'){assert.equal(beforeShape.attnotnull,true);assert.equal(beforeShape.default_value,"'{}'::text[]");}
    for (const name of migrations.filter(n => n >= currentMigration)) await db.exec(migration(name));
    assert.deepEqual(await shape(),beforeShape,'migration must preserve type, nullability and default');
    assert.equal(await scalar("SELECT relfilenode FROM pg_class WHERE oid='public.properties'::regclass"),beforeStorage,'migration must not rewrite the property table');
    assert.deepEqual(await scalar("SELECT to_jsonb(p)-'video_url' FROM properties p WHERE id=$1",[property]),beforeRow,'migration must not mutate existing property data');
    await db.query('INSERT INTO media_ai_entitlements(company_id,enabled,video_enabled,photo_daily_limit,video_daily_limit) VALUES($1,true,true,10,10)', [company]);
    let request = 1000, photoIndex=1;
    const reserve = (overrides = {}) => scalar('SELECT reserve_media_ai_job($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', Object.values({ company, actor, request: id(request++), hash: 'a'.repeat(64), kind: 'photo', property, index: photoIndex, format: 'landscape', provider: 'openai', model: 'fixture', source: original, ...overrides }));
    const list = (c = company, a = actor, p = null) => scalar('SELECT media_studio_properties($1,$2,$3)', [c,a,p]);
    const url = job => `https://fixture.supabase.co/storage/v1/object/public/${job.kind === 'photo' ? 'property-images' : 'property-videos'}/${company}/${job.id}.${job.kind === 'photo' ? 'jpg' : 'mp4'}`;
    const approve = (job, u = url(job), c = company, a = actor) => scalar('SELECT approve_media_ai_job($1,$2,$3,$4)', [c,a,job.id,u]);
    const finish = async job => { await db.query('UPDATE media_ai_jobs SET status=$1,result_path=$2,result_mime=$3,result_bytes=200 WHERE id=$4', ['completed', `${company}/${job.id}/result.${job.kind === 'photo' ? 'jpg' : 'mp4'}`, job.kind === 'photo' ? 'image/jpeg' : 'video/mp4', job.id]); return job; };
    assert.deepEqual((await list()).map(p => p.id), [property]);
    assert.deepEqual(await list(company, actor, id(401)), []);
    await assert.rejects(() => list(company,id(21)), /media_forbidden/);
    await assert.rejects(() => reserve({ property: id(401) }), /media_property_changed/);
    await assert.rejects(() => reserve({ source: 'stale' }), /media_property_changed/);
    assert.equal(await scalar('SELECT count(*)::int FROM media_ai_jobs'), 0, 'cross-tenant/stale property cannot consume quota');
    await db.exec('SET ROLE service_role');
    const firstRequest=id(request), job = (await reserve()).job;
    await db.exec('RESET ROLE');
    assert.deepEqual(job.source_images, initialGallery);
    assert.equal((await reserve({request:firstRequest})).job.id,job.id,'same reservation retains one quota slot');
    assert.equal(await scalar('SELECT count(*)::int FROM media_ai_jobs'),1);
    await assert.rejects(() => approve(job), /media_not_ready/);
    await finish(job);
    for (const invalid of [url(job).replace(company,id(2)), url(job).replace('.jpg','.png'), url(job)+'?x=1', 'http://fixture.supabase.co'+new URL(url(job)).pathname]) await assert.rejects(() => approve(job,invalid), /media_invalid_request/);
    await assert.rejects(() => approve(job,url(job),id(2),id(21)), /media_not_found/);
    await db.query('UPDATE broker_accounts SET active=false WHERE id=$1',[actor]);
    await assert.rejects(() => approve(job), /media_forbidden/);
    await db.query('UPDATE broker_accounts SET active=true WHERE id=$1',[actor]);
    await db.exec('SET ROLE service_role');
    const approved = await approve(job); assert.equal(approved.approved_url,url(job)); assert(approved.approved_at);
    await db.exec('RESET ROLE');
    assert.deepEqual((await list())[0].images,[neighbours[0],url(job),neighbours[1]],'only the chosen middle slot changes, including array-special characters in neighbours');
    assert.deepEqual(await scalar('SELECT to_jsonb(images) FROM properties WHERE id=$1',[property]),[neighbours[0],url(job),neighbours[1]]);
    assert.equal(await scalar('SELECT title FROM properties WHERE id=$1',[property]),beforeRow.title,'partial typed record must not overwrite other fields');
    assert.deepEqual(await shape(),beforeShape);
    const retries = await Promise.all([approve(job),approve(job)]); assert(retries.every(j => j.approved_at === approved.approved_at));
    const catalog = await scalar('SELECT website_catalog($1)',[company]); assert.deepEqual(catalog[0].images,[neighbours[0],url(job),neighbours[1]]);
    const stale = await finish((await reserve({source:url(job)})).job);
    await setGallery([original]); photoIndex=0;
    await assert.rejects(() => approve(stale), /media_property_changed/);
    const video = await finish((await reserve({kind:'video',provider:'runway'})).job);
    await approve(video); assert.equal((await list())[0].video_url,url(video)); assert.deepEqual((await list())[0].images,[original],'video approval preserves photos');
    assert.equal((await scalar('SELECT website_catalog($1)',[company]))[0].video_url,url(video));
    const videoStale = await finish((await reserve({kind:'video',provider:'runway'})).job);
    await db.query('UPDATE properties SET video_url=$1 WHERE id=$2',['https://images.example.org/other.mp4',property]);
    await assert.rejects(() => approve(videoStale), /media_property_changed/);
    if(storageType==='jsonb') { await setGallery(null); assert.deepEqual((await list())[0].images,[],'legacy null gallery behaves as an empty gallery'); }
    else { await setGallery([]); assert.deepEqual((await list())[0].images,[],'production empty text[] is an empty JSON gallery'); }
    assert.deepEqual((await scalar('SELECT website_catalog($1)',[company]))[0].images,[]);
    const empty = await finish((await reserve({source:''})).job); await approve(empty); assert.deepEqual((await list())[0].images,[url(empty)]);
    assert.deepEqual(await shape(),beforeShape,'first-photo approval retains the production array schema');
    const demoArgs=[company,actor,id(request++),'d'.repeat(64),'photo','demo-casa-jardim',0,'landscape','openai','fixture'];
    const demo=await scalar('SELECT reserve_media_ai_job($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',demoArgs);
    assert.equal(demo.job.property_id,'demo-casa-jardim');assert.equal(demo.job.source_images,null);
    assert.equal((await scalar('SELECT reserve_media_ai_job($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',demoArgs)).job.id,demo.job.id);
    await assert.rejects(()=>scalar('SELECT reserve_media_ai_job($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[...demoArgs.slice(0,5),property,...demoArgs.slice(6)]),/media_invalid_request/,'real UUID still requires the source argument');
    await assert.rejects(()=>approve(demo.job),/media_not_found/,'demo output never changes a real property');
    const beforeDenied=await scalar('SELECT count(*)::int FROM media_ai_jobs');
    await db.query('UPDATE media_ai_entitlements SET photo_daily_limit=1 WHERE company_id=$1',[company]);
    await assert.rejects(()=>reserve({source:url(empty)}),/media_daily_limit/);
    assert.equal(await scalar('SELECT count(*)::int FROM media_ai_jobs'),beforeDenied);
    const functions=['reserve_media_ai_job(uuid,uuid,uuid,text,text,text,integer,text,text,text)','reserve_media_ai_job(uuid,uuid,uuid,text,text,text,integer,text,text,text,text)','media_studio_properties(uuid,uuid,uuid)','approve_media_ai_job(uuid,uuid,uuid,text)'];
    for(const signature of functions) {
      assert.equal(await scalar('SELECT has_function_privilege($1,$2,$3)',['service_role',signature,'EXECUTE']),true);
      for(const role of ['anon','authenticated'])assert.equal(await scalar('SELECT has_function_privilege($1,$2,$3)',[role,signature,'EXECUTE']),false);
    }
    for (const role of ['anon','authenticated']) {
      await db.exec(`SET ROLE ${role}`);
      try { await assert.rejects(() => list(),/permission denied/); await assert.rejects(() => approve(job),/permission denied/); await assert.rejects(() => reserve(),/permission denied/); }
      finally { await db.exec('RESET ROLE'); }
    }
    assert.equal(await scalar("SELECT public FROM storage.buckets WHERE id='media-ai'"),false,'original generated files stay private');
    assert.equal(await scalar("SELECT public FROM storage.buckets WHERE id='property-videos'"),true,'approved videos use a separate catalogue bucket');
    assert.equal(await scalar('SELECT enabled FROM media_ai_entitlements WHERE company_id=$1',[id(2)]).catch(()=>null),null,'migration does not enable companies');
    console.log(`PASS real media SQL (${storageType}): schema/default/data/storage preserved; typed middle-slot and empty-gallery approval; snapshot/CAS; owner/tenant; idempotence/quotas; photo/video catalogue; demo compatibility; service-only grants/private previews.`);
  } finally { await db.close(); }
}
(async()=>{for(const storageType of ['text[]','jsonb'])await run(storageType);})().catch(error => { console.error(error.message); process.exitCode=1; });
