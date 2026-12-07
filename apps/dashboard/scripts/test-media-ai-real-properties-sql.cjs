const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDatabase, seedCompanies, id, migration, isolationMigration } = require('./helpers/tenant-test-database.cjs');

// Actual migrations in isolated PostgreSQL/WASM, no remote DB or paid provider.
(async () => {
  const db = await createDatabase();
  try {
    for (const name of fs.readdirSync(path.resolve(__dirname, '../../../supabase/migrations')).filter(n => n.endsWith('.sql') && n > isolationMigration).sort()) await db.exec(migration(name));
    await seedCompanies(db);
    const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
    const company = id(1), actor = id(11), property = id(301), original = 'https://images.example.org/original.jpg';
    await db.query('UPDATE properties SET images=$1 WHERE id=$2', [JSON.stringify([original, 'https://images.example.org/second.jpg']), property]);
    await db.query('INSERT INTO media_ai_entitlements(company_id,enabled,video_enabled,photo_daily_limit,video_daily_limit) VALUES($1,true,true,10,10)', [company]);
    let request = 1000;
    const reserve = (overrides = {}) => scalar('SELECT reserve_media_ai_job($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', Object.values({ company, actor, request: id(request++), hash: 'a'.repeat(64), kind: 'photo', property, index: 0, format: 'landscape', provider: 'openai', model: 'fixture', source: original, ...overrides }));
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
    const job = (await reserve()).job;
    assert.deepEqual(job.source_images, [original,'https://images.example.org/second.jpg']);
    await assert.rejects(() => approve(job), /media_not_ready/);
    await finish(job);
    for (const invalid of [url(job).replace(company,id(2)), url(job).replace('.jpg','.png'), url(job)+'?x=1', 'http://fixture.supabase.co'+new URL(url(job)).pathname]) await assert.rejects(() => approve(job,invalid), /media_invalid_request/);
    await assert.rejects(() => approve(job,url(job),id(2),id(21)), /media_not_found/);
    await db.query('UPDATE broker_accounts SET active=false WHERE id=$1',[actor]);
    await assert.rejects(() => approve(job), /media_forbidden/);
    await db.query('UPDATE broker_accounts SET active=true WHERE id=$1',[actor]);
    const approved = await approve(job); assert.equal(approved.approved_url,url(job)); assert(approved.approved_at);
    assert.deepEqual((await list())[0].images,[url(job),'https://images.example.org/second.jpg']);
    const retries = await Promise.all([approve(job),approve(job)]); assert(retries.every(j => j.approved_at === approved.approved_at));
    const catalog = await scalar('SELECT website_catalog($1)',[company]); assert.equal(catalog[0].images[0],url(job));
    const stale = await finish((await reserve({source:url(job)})).job);
    await db.query('UPDATE properties SET images=$1 WHERE id=$2',[JSON.stringify([original]),property]);
    await assert.rejects(() => approve(stale), /media_property_changed/);
    const video = await finish((await reserve({kind:'video',provider:'runway'})).job);
    await approve(video); assert.equal((await list())[0].video_url,url(video));
    assert.equal((await scalar('SELECT website_catalog($1)',[company]))[0].video_url,url(video));
    const videoStale = await finish((await reserve({kind:'video',provider:'runway'})).job);
    await db.query('UPDATE properties SET video_url=$1 WHERE id=$2',['https://images.example.org/other.mp4',property]);
    await assert.rejects(() => approve(videoStale), /media_property_changed/);
    await db.query('UPDATE properties SET images=NULL WHERE id=$1',[property]);
    assert.deepEqual((await list())[0].images,[],'legacy null gallery behaves as an empty gallery');
    const empty = await finish((await reserve({source:''})).job); await approve(empty); assert.deepEqual((await list())[0].images,[url(empty)]);
    for (const role of ['anon','authenticated']) {
      await db.exec(`SET ROLE ${role}`);
      try { await assert.rejects(() => list(),/permission denied/); await assert.rejects(() => approve(job),/permission denied/); await assert.rejects(() => reserve(),/permission denied/); }
      finally { await db.exec('RESET ROLE'); }
    }
    assert.equal(await scalar("SELECT public FROM storage.buckets WHERE id='media-ai'"),false,'original generated files stay private');
    assert.equal(await scalar("SELECT public FROM storage.buckets WHERE id='property-videos'"),true,'approved videos use a separate catalogue bucket');
    assert.equal(await scalar('SELECT enabled FROM media_ai_entitlements WHERE company_id=$1',[id(2)]).catch(()=>null),null,'migration does not enable companies');
    console.log('PASS real media SQL: tenant/owner checks before quota, exact source snapshot, idempotent approval, conflict protection, photos/video persist in public catalogue, browser writes denied, private previews preserved.');
  } finally { await db.close(); }
})().catch(error => { console.error(error.message); process.exitCode=1; });
