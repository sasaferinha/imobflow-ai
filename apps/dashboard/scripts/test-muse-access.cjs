// Real session wrapper, handlers and RPCs. Transport goes to isolated PostgreSQL only.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createDatabase, seedCompanies, id, migration, isolationMigration } = require('./helpers/tenant-test-database.cjs');

const origin = 'https://isolated.example.test';
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

async function run() {
  const db = await createDatabase();
  try {
    const files = fs.readdirSync(path.resolve(__dirname, '../../../supabase/migrations'))
      .filter(name => name.endsWith('.sql') && name > isolationMigration && name <= '20261216010000_muse_connections.sql').sort();
    for (const file of files) await db.exec(migration(file));
    await seedCompanies(db);
    await db.query("INSERT INTO broker_accounts(id,company_id,name,name_key,password_hash,role,active,email,email_key) VALUES ($1,$2,'Corretor','corretor','fixture','broker',true,'b@example.test','b@example.test')", [id(12),id(1)]);
    await db.query("INSERT INTO leads(id,company_id,name,phone,assigned_to) VALUES ($1,$2,'Cliente sintético','0000','Corretor')",[id(102),id(1)]);
    const owner = 'a'.repeat(64), broker = 'b'.repeat(64), other = 'c'.repeat(64);
    for (const [key, actor] of [[owner,11],[broker,12],[other,21]]) {
      await db.query("INSERT INTO account_sessions(token_hash,broker_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", [hash(key), id(actor)]);
    }
    const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
    assert.equal(await scalar("SELECT relrowsecurity FROM pg_class WHERE oid='public.muse_connections'::regclass"), true);
    for (const role of ['anon','authenticated','service_role']) {
      for (const privilege of ['SELECT','INSERT','UPDATE','DELETE']) {
        assert.equal(await scalar("SELECT has_table_privilege($1,'public.muse_connections',$2)", [role,privilege]),false);
      }
      assert.equal(await scalar("SELECT has_function_privilege($1,'muse_personal_leads(text,uuid)','EXECUTE')",[role]),false);
      for (const fn of ['manage_muse_connection(uuid,uuid,text,text,text,text)','authenticate_muse(text)','muse_portfolio(text)','mark_muse_query(text)','commit_muse_reminder(uuid,uuid,bigint,jsonb,jsonb,text)']) {
        assert.equal(await scalar("SELECT has_function_privilege($1,$2,'EXECUTE')",[role,fn]),role==='service_role');
      }
    }
    await db.exec('SET ROLE service_role');
    const env = { CRM_EVOLUTION_ENABLED:'true', CRM_EVOLUTION_INTEGRATED:'true', CRM_EVOLUTION_COMPANIES:[id(1),id(2)].join(',') };
    const calls = [], modules = new Map();
    async function supabaseRequest(url, { method, body }) {
      assert.equal(method,'POST');
      assert.match(url,/^rpc\/(manage_muse_connection|authenticate_muse|consume_rate_limit|account_session)$/);
      calls.push({url,body});
      const fn = url.slice(4);
      const params = Object.keys(body).map((name,index) => {
        assert.match(name,/^p_[a-z_]+$/);
        return name + ' => $' + (index + 1);
      });
      const rows = (await db.query('SELECT * FROM public.' + fn + '(' + params.join(',') + ')',Object.values(body))).rows;
      return ['manage_muse_connection','consume_rate_limit'].includes(fn) ? rows[0][fn] : rows;
    }
    function load(file) {
      if (modules.has(file)) return modules.get(file);
      if (file === 'lib/supabase') return {supabaseRequest};
      const code = fs.readFileSync(path.resolve(__dirname,'..',file + '.ts'),'utf8');
      const mod = {exports:{}};
      function local(name) {
        if (name === 'next/server') return {NextResponse:{json:Response.json}};
        if (name.startsWith('@/')) return load(name.slice(2));
        if (name.startsWith('.')) return load(path.posix.join(path.posix.dirname(file),name));
        if (name.startsWith('node:')) return require(name);
        throw Error('Unexpected module: ' + name);
      }
      vm.runInNewContext(ts.transpileModule(code, {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
        {module:mod,exports:mod.exports,require:local,process:{env},URL,Response,Buffer});
      modules.set(file,mod.exports);
      return mod.exports;
    }
    const api = load('app/api/integrations/muse/connection/route');
    const {authenticateMuse, museEnabled} = load('lib/muse/access');
    async function request(session, body, status = 200, options = {}) {
      const method = body === undefined ? 'GET' : 'POST';
      const headers = {'content-type':options.format || 'application/json'};
      if (options.origin !== null) headers.origin = options.origin || origin;
      const req = new Request(origin + '/api/integrations/muse/connection', {method,headers,
        body:typeof body === 'string' ? body : JSON.stringify(body)});
      req.nextUrl = new URL(req.url);
      req.cookies = {get:key=>key==='imobflow_session' && session ? {value:session} : undefined};
      const result = await api[method](req);
      assert.match(result.headers.get('cache-control'),/private.*no-store/);
      assert.equal(result.status,status);
      const json = await result.json();
      if (status !== 200 || body?.action !== 'issue') assert.equal('token' in json,false);
      return json;
    }
    const issue = {action:'issue',scope:'read'}, revoke = {action:'revoke'};
    const expected = {id:id(102),company_id:id(1),assigned_to:'Corretor'};
    const guard = {table:'leads',id:expected.id,operation:'update',expected,data:{}};
    const commit = (key,writes=[guard],version=0,actor=12,company=1) => {
      const task = {id:id(3011),kind:'tasks',createdBy:id(actor),data:{caseId:'case:' + expected.id,type:'Tarefa',assignedTo:id(actor)}};
      const document = {companyId:id(company),version:version+1,records:[task],events:[],members:[],settings:{}};
      return scalar('SELECT commit_muse_reminder($1,$2,$3,$4,$5,$6)',
        [id(company),id(actor),version,JSON.stringify(document),JSON.stringify(writes),hash(key)]);
    };
    await request(undefined,issue,401);
    assert.deepEqual(await request(broker),{enabled:false,connection:null});
    await request(broker,issue,403);
    env.MUSE_ENABLED = 'true';
    assert.equal(museEnabled(id(1)),false);
    env.MUSE_COMPANIES = id(1);
    env.CRM_EVOLUTION_INTEGRATED = 'false';
    assert.equal(museEnabled(id(1)),false);
    env.CRM_EVOLUTION_INTEGRATED = 'true';
    await request(other,issue,403);
    await request(broker,issue,403,{origin:'https://cross.example.test'});
    await request(broker,issue,403,{origin:null});
    await request(broker,issue,415,{format:'text/plain'});
    await request(broker,'x'.repeat(1025),413);
    for (const bad of ['{',[],{action:'issue'}, {...issue,scope:'owner'}, {...revoke,scope:'read'}, {...issue,companyId:id(2)}, {...issue,brokerId:id(11)},
      {...issue,catalog:false}, {...issue,catalog:'true'}, {...issue,catalog:1}, {...issue,catalog:null},
      {...issue,catalog:true,extra:true}, {...revoke,catalog:true}]) {
      await request(broker,bad,400);
    }
    await assert.rejects(() => db.query("SELECT manage_muse_connection($1,$2,$3,'issue',$4,'agenda')",[id(1),id(12),hash(owner),hash('bad')]),/session_required/);
    const first = await request(broker,issue);
    assert.match(first.token,/^imob_muse_[0-9a-f]{64}$/);
    assert.ok(Math.abs(Date.parse(first.connection.expiresAt)-Date.now()-30*86400000)<60000);
    assert.deepEqual(await request(broker),{enabled:true,connection:{scope:'read',expiresAt:first.connection.expiresAt}});
    assert.deepEqual(await request(owner),{enabled:true,connection:null});
    const auth = await authenticateMuse(first.token);
    assert.equal(auth.account.brokerId,id(12));
    assert.equal(auth.account.companyId,id(1));
    assert.equal(auth.account.role,'broker');
    assert.equal(auth.scope,'read');
    assert.equal(auth.catalog,false);
    assert.equal(await authenticateMuse(first.token.replace('imob_muse_', 'imob_muse_catalog_')),null,'adding a marker cannot upgrade an old grant');
    assert.equal((await request(broker)).connection.firstQueryAt, undefined, 'authentication alone is not a query');
    assert.equal(await scalar('SELECT mark_muse_query($1)',[hash(first.token)]), true);
    const queriedAt = (await request(broker)).connection.firstQueryAt;
    assert.ok(Number.isFinite(Date.parse(queriedAt)));
    assert.equal(await scalar('SELECT mark_muse_query($1)',[hash(first.token)]), true);
    assert.equal((await request(broker)).connection.firstQueryAt, queriedAt);
    assert.equal(await commit(first.token),false,'read-only key cannot commit');
    assert.equal(await authenticateMuse(broker),null);
    assert.equal(await authenticateMuse('imob_muse_' + '0'.repeat(64)),null);
    assert.ok(!JSON.stringify(calls).includes(first.token),'only the digest may reach SQL');
    assert.equal(calls.find(call=>call.url==='rpc/authenticate_muse').body.p_token_hash,hash(first.token));
    const rotated = await request(broker,{action:'issue',scope:'agenda'});
    assert.equal(rotated.connection.firstQueryAt, undefined);
    assert.equal(await scalar('SELECT mark_muse_query($1)',[hash(first.token)]), false);
    assert.equal(await scalar('SELECT muse_portfolio($1)',[hash(first.token)]), null);
    assert.notEqual(first.token,rotated.token);
    assert.equal(await authenticateMuse(first.token),null);
    assert.equal((await authenticateMuse(rotated.token)).scope,'agenda');
    assert.equal((await authenticateMuse(rotated.token)).catalog,false,'reminders do not grant inventory access');
    assert.equal(await commit(rotated.token,[guard],0,11),false,'another account in the same company');
    assert.equal(await commit(rotated.token,[guard],0,21,2),false,'different company');
    for (const change of ["role='owner'", "password_hash='changed-fixture'", 'active=false']) {
      await db.exec('BEGIN');
      try {
        if (change === "role='owner'") await db.query("UPDATE broker_accounts SET role='broker' WHERE id=$1",[id(11)]);
        await db.query('UPDATE broker_accounts SET ' + change + ' WHERE id=$1',[id(12)]);
        assert.equal(await authenticateMuse(rotated.token),null);
        assert.equal(await commit(rotated.token),false,'account changed after preview: ' + change);
      } finally { await db.exec('ROLLBACK'); }
    }
    for (const invalid of [null,{},[],[guard,guard],[{...guard,operation:'insert'}],[{...guard,table:'properties'}],
      [{...guard,data:{assigned_to:'Dono 1'}}],[{...guard,expected:{...expected,company_id:id(2)}}]]) {
      assert.equal(await commit(rotated.token,invalid),false,'only a single lead precondition is allowed');
    }
    assert.equal(await commit(rotated.token,[{...guard,expected:{...expected,assigned_to:'stale'}}]),false);
    await db.query("INSERT INTO conversations(id,company_id,lead_id,channel,status,assigned_broker_id) VALUES($1,$2,$3,'WhatsApp','Aberta',$4)",
      [id(502),id(1),id(102),id(11)]);
    assert.equal(await commit(rotated.token),false,'conversation transferred while preview was open');
    assert.equal(await scalar('SELECT count(*)::int FROM crm_evolution_workspaces'),0,'portfolio checks roll back the workspace');
    await db.query('UPDATE conversations SET assigned_broker_id=$1 WHERE id=$2',[id(12),id(502)]);
    assert.equal(await commit(rotated.token),true,'current agenda grant may create an internal task');
    assert.equal(await commit(rotated.token),false,'stale workspace version cannot overwrite');
    assert.equal(await scalar('SELECT assigned_to FROM leads WHERE id=$1',[id(102)]),'Corretor');
    await request(owner,revoke);
    assert.ok(await authenticateMuse(rotated.token),'one account cannot revoke another');
    env.MUSE_COMPANIES = id(2);
    assert.equal(await authenticateMuse(rotated.token),null);
    await request(broker,revoke);
    env.MUSE_COMPANIES = [id(1),id(2)].join(',');
    assert.equal(await authenticateMuse(rotated.token),null);
    assert.equal(await commit(rotated.token,[guard],1),false,'revoked after preview');
    const expiring = await request(broker,{action:'issue',scope:'agenda'});
    await db.exec("RESET ROLE; UPDATE muse_connections SET issued_at=now()-interval '2 days',expires_at=now()-interval '1 day'; SET ROLE service_role");
    assert.equal(await authenticateMuse(expiring.token),null);
    assert.equal(await commit(expiring.token,[guard],1),false,'expired after preview');
    assert.equal((await request(broker)).connection,null);
    const previous = await request(broker,{action:'issue',scope:'agenda'});
    const limited = await request(broker,{...issue,catalog:true});
    assert.match(limited.token,/^imob_muse_catalog_[0-9a-f]{64}$/);
    assert.equal((await authenticateMuse(limited.token)).catalog,true);
    assert.equal((await authenticateMuse(limited.token)).scope,'read');
    assert.equal(await authenticateMuse(limited.token.replace('catalog_', '')),null,'removing the marker also invalidates the key');
    assert.ok(!JSON.stringify(calls).includes(limited.token),'opt-in bearer stays out of SQL arguments');
    assert.equal(await commit(limited.token,[guard],1),false,'additional reads cannot enable writes');
    assert.equal(await commit(previous.token,[guard],1),false,'rotated after preview');
    assert.equal(await scalar('SELECT version::int FROM crm_evolution_workspaces WHERE company_id=$1',[id(1)]),1);
    await request(broker,issue,429);
    assert.ok(await authenticateMuse(limited.token));
    await request(broker,revoke);
    assert.equal(await authenticateMuse(limited.token),null);
    const a = await request(owner,{action:'issue',scope:'agenda'}), b = await request(other,issue);
    const portfolio = () => scalar('SELECT muse_portfolio($1)',[hash(a.token)]);
    assert.deepEqual(Object.keys(await portfolio()),[id(101)],'owner key excludes other brokers and tenants');
    const ownGuard = {...guard,id:id(101),expected:{...expected,id:id(101),assigned_to:null}};
    await db.query('UPDATE leads SET assigned_to=NULL WHERE id=$1',[id(101)]);
    assert.ok(Object.hasOwn(await portfolio(),id(101)),'owner can see truly unassigned clients');
    await db.query('UPDATE conversations SET assigned_broker_id=$1 WHERE id=$2',[id(12),id(501)]);
    assert.deepEqual(await portfolio(),{},'owner loses access on a conversation-only transfer');
    assert.equal(await commit(a.token,[ownGuard],1,11),false,'the owner role cannot bypass a transfer at commit');
    await db.query("INSERT INTO conversations(id,company_id,lead_id,channel,status,assigned_broker_id) VALUES($1,$2,$3,'WhatsApp','Aberta',$4)",
      [id(503),id(1),id(101),id(11)]);
    assert.deepEqual(await portfolio(),{},'conflicting IDs do not become unassigned');
    await db.query("UPDATE conversations SET assigned_broker_id=NULL,assigned_to='Inativo' WHERE id=$1",[id(501)]);
    assert.deepEqual(await portfolio(),{},'unresolved names do not become unassigned');
    await db.query("UPDATE conversations SET assigned_to=NULL WHERE id=$1",[id(501)]);
    assert.equal(await commit(a.token,[ownGuard],1,11),true,'confirmed personal assignment allows an owner reminder');
    await db.query("UPDATE broker_accounts SET password_hash='new-fixture' WHERE id=$1",[id(11)]);
    assert.equal(await authenticateMuse(a.token),null);
    assert.equal(await portfolio(),null,'invalidated grants cannot fetch contact IDs');
    await request(owner,issue,401);
    await assert.rejects(() => db.query("SELECT manage_muse_connection($1,$2,$3,'issue',$4,'read')",[id(1),id(11),hash(owner),hash('late')]),/session_required/);
    assert.equal((await authenticateMuse(b.token)).account.companyId,id(2));
    await db.query('UPDATE broker_accounts SET active=false WHERE id=$1',[id(21)]);
    assert.equal(await authenticateMuse(b.token),null);
    await db.query('UPDATE broker_accounts SET active=true WHERE id=$1',[id(21)]);
    assert.equal(await authenticateMuse(b.token),null,'reactivation must not resurrect a grant');
    console.log('PASS Muse session, opt-in, origin, exact scopes, expiry, rotation, revocation, atomic reminder, reassignment, DB privileges and tenant isolation.');
  } finally { await db.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
