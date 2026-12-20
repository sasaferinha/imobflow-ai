// Muse tools, CRM bridge and migrations run together. Only the HTTP transport is local.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createDatabase, seedCompanies, id, migration, isolationMigration } = require('./helpers/tenant-test-database.cjs');
const { stageMessageQuery } = require('./helpers/stage-message-query.cjs');

const company = id(1), broker = id(12), caseId = 'case:' + id(102);
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const env = {
  SUPABASE_URL: 'https://muse-isolated.example.test', SUPABASE_SECRET_KEY: 'synthetic-key',
  ADMIN_PANEL_SECRET: 'x'.repeat(64), MUSE_ENABLED: 'true', MUSE_COMPANIES: company,
  CRM_EVOLUTION_ENABLED: 'true', CRM_EVOLUTION_INTEGRATED: 'true', CRM_EVOLUTION_COMPANIES: [company, id(2)].join(','),
};

async function seed(db, session) {
  const files = fs.readdirSync(path.resolve(__dirname, '../../../supabase/migrations'))
    .filter(name => name.endsWith('.sql') && name > isolationMigration && name <= '20261216011000_muse_drafts.sql').sort();
  for (const file of files) await db.exec(migration(file));
  await seedCompanies(db);
  // Same name in another portfolio and another company.
  await db.exec("UPDATE leads SET name='Mariana Prado'");
  for (const n of [12, 13]) {
    await db.query(`INSERT INTO broker_accounts(id,company_id,name,name_key,password_hash,role,active,email,email_key)
      VALUES($1,$2,$3,$3,'fixture','broker',true,$4,$4)`, [id(n), company, 'Broker ' + n, 'broker' + n + '@example.test']);
  }
  await db.query(`INSERT INTO leads(id,company_id,name,phone,goal,property_type,region,budget_max,assigned_to,source,lifecycle_status,created_at,last_contact_at)
    VALUES($1,$2,'Mariana Prado','5535999990012','Comprar','Casa','Centro',500000,'Broker 12','WhatsApp','Novo',
      now()-interval '6 days',now()-interval '4 days')`, [id(102), company]);
  await db.query(`INSERT INTO conversations(id,company_id,lead_id,channel,status,assigned_broker_id,assigned_to)
    VALUES($1,$2,$3,'WhatsApp','Aberta',$4,'Broker 12')`, [id(502), company, id(102), broker]);
  await db.query("INSERT INTO account_sessions(token_hash,broker_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", [hash(session), broker]);
  await db.exec('SET ROLE service_role');
}

function loadMuse(fetch) {
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file);
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const mod = { exports: {} };
    const localRequire = name => {
      if (name === 'next/server') return { NextResponse: { json: Response.json } };
      if (name.startsWith('@/')) return load(name.slice(2) + '.ts');
      if (name.startsWith('.')) return load(path.posix.join(path.posix.dirname(file), name) + '.ts');
      if (['node:crypto', 'node:async_hooks'].includes(name)) return require(name);
      throw new Error('Unexpected module: ' + name);
    };
    vm.runInNewContext(output, {
      module: mod, exports: mod.exports, require: localRequire, process: { env }, Buffer, Date, URL, URLSearchParams,
      Request, Response, Headers, AbortSignal, structuredClone, crypto: crypto.webcrypto, console, fetch,
    }, { filename: file });
    cache.set(file, mod.exports);
    return mod.exports;
  }
  return { ...load('lib/muse/access.ts'), ...load('lib/muse/tools.ts') };
}

function identifier(value) {
  assert.match(value, /^[a-z_][a-z0-9_]*$/);
  return '"' + value + '"';
}

async function readRows(db, table, params) {
  if (['messages', 'message_delivery_events'].includes(table)) return stageMessageQuery(db, table, params);
  assert.ok(['broker_accounts', 'crm_evolution_workspaces', 'leads', 'properties', 'appointments', 'conversations'].includes(table), table);
  const values = [], filters = [];
  for (const [key, value] of params) {
    if (['select', 'order', 'offset', 'limit'].includes(key)) continue;
    assert.ok(value.startsWith('eq.'));
    values.push(key === 'active' ? value === 'eq.true' : value.slice(3));
    filters.push(identifier(key) + '=$' + values.length);
  }
  assert.equal(params.get('company_id'), 'eq.' + company);
  const selected = params.get('select') || '*';
  const columns = selected === '*' ? '*' : selected.split(',').map(identifier).join(',');
  const order = table === 'crm_evolution_workspaces' ? 'company_id' : 'id';
  values.push(Number(params.get('limit') || 100), Number(params.get('offset') || 0));
  const sql = `SELECT to_jsonb(q) payload FROM (SELECT ${columns} FROM public.${identifier(table)}
    WHERE ${filters.join(' AND ')} ORDER BY ${order} LIMIT $${values.length - 1} OFFSET $${values.length}) q`;
  return (await db.query(sql, values)).rows.map(row => row.payload);
}

async function run() {
  const db = await createDatabase();
  let beforeCommit;
  async function transport(input, options) {
    const url = new URL(input);
    assert.equal(url.origin, env.SUPABASE_URL, 'no external requests');
    assert.equal(options.headers.apikey, env.SUPABASE_SECRET_KEY);
    const resource = url.pathname.replace('/rest/v1/', '');
    if (options.method === 'GET') return Response.json(await readRows(db, resource, url.searchParams));
    assert.equal(options.method, 'POST');
    assert.ok(resource.startsWith('rpc/'));
    const fn = resource.slice(4);
    assert.ok(['manage_muse_connection', 'authenticate_muse', 'muse_portfolio', 'mark_muse_query', 'prepare_muse_draft', 'read_muse_draft', 'confirm_muse_draft'].includes(fn), fn);
    const entries = Object.entries(JSON.parse(options.body));
    const args = entries.map(([key], i) => identifier(key) + ' => $' + (i + 1)).join(',');
    const values = entries.map(([,v]) => v && typeof v === 'object' ? JSON.stringify(v) : v);
    if (fn === 'confirm_muse_draft' && beforeCommit) {
      await beforeCommit();
      beforeCommit = undefined;
    }
    const { rows } = await db.query(`SELECT * FROM public.${identifier(fn)}(${args})`, values);
    return Response.json(fn === 'authenticate_muse' ? rows : rows[0][fn]);
  }

  try {
    const session = 'a'.repeat(64);
    await seed(db, session);
    const muse = loadMuse(transport);
    const account = { companyId: company, brokerId: broker, name: 'Broker 12', company: 'Empresa 1', role: 'broker' };
    const manage = input => muse.manageMuseConnection(account, session, input);
    const authorize = async (token, scope) => {
      const auth = await muse.authenticateMuse(token);
      assert.equal(auth?.account.brokerId, broker);
      assert.equal(auth.account.role, 'broker');
      assert.equal(auth.scope, scope);
      return { ...auth, tokenHash: hash(token) };
    };
    const now = new Date();
    const tomorrow = new Date(now.getTime() + (24 - 3) * 3600000).toISOString().slice(0, 10);
    const draft = { atendimentoId: caseId, data: 'amanhã', hora: '10:00', acao: 'ligar', observacao: 'Rever a proposta da casa' };
    const workspace = async () => (await db.query('SELECT document FROM crm_evolution_workspaces WHERE company_id=$1', [company])).rows[0]?.document;
    const canonical = async () => (await db.query(`SELECT (SELECT jsonb_agg(l ORDER BY id) FROM leads l) AS leads,
      (SELECT jsonb_agg(m ORDER BY id) FROM messages m) AS messages, (SELECT jsonb_agg(a ORDER BY id) FROM appointments a) AS appointments`)).rows[0];
    const baseline = await canonical();
    const readKey = (await manage({ action: 'issue', scope: 'read' })).token;
    const reader = await authorize(readKey, 'read');
    await assert.rejects(muse.callMuseTool(reader, 'consultar_agenda', { de: '2032-02-31' }, now));
    assert.equal((await manage({ action: 'status' })).connection.firstQueryAt, undefined);
    await assert.rejects(muse.callMuseTool(reader, 'consultar_agenda', { companyId: id(2) }, now));
    const matches = await muse.callMuseTool(reader, 'buscar_atendimentos', { nome: 'Mariana' }, now);
    assert.ok((await manage({ action: 'status' })).connection.firstQueryAt);
    assert.equal((await authorize(readKey, 'read')).queried, true);
    assert.equal(matches.total, 1);
    assert.equal(matches.itens[0].atendimentoId, caseId);
    assert.doesNotMatch(JSON.stringify(matches), /553599999/);
    await assert.rejects(muse.callMuseTool(reader, 'preparar_retorno', draft, now));

    const token = (await manage({ action: 'issue', scope: 'agenda' })).token;
    assert.equal(await muse.authenticateMuse(readKey), null);
    const grant = await authorize(token, 'agenda');
    const call = (name, args) => muse.callMuseTool(grant, name, args, now);
    const agenda = () => call('consultar_agenda', { de: tomorrow, ate: tomorrow });
    const prepare = hora => call('preparar_retorno', { ...draft, hora });
    const confirm = ({ confirmacao }) => call('confirmar_retorno', { confirmacao, confirmado: true });
    const pending = await call('listar_pendencias', { horas: 48 });
    assert.equal(pending.total, 1);
    assert.equal(pending.itens[0].atendimentoId, caseId);
    assert.equal(pending.itens[0].semContatoNoPrazo, true);
    for (const other of [101, 201]) await assert.rejects(call('preparar_retorno', { ...draft, atendimentoId: 'case:' + id(other) }));
    const preview = await prepare('10:00');
    assert.equal(preview.estado, 'aguardando_confirmacao');
    assert.ok(preview.confirmacao && preview.resumo);
    const receipt = () => call('consultar_retorno', { confirmacao: preview.confirmacao });
    assert.equal((await receipt()).estado, 'aguardando_confirmacao');
    assert.ok(!JSON.stringify(await receipt()).includes(draft.observacao));
    await assert.rejects(call('confirmar_retorno', { confirmacao: preview.confirmacao, confirmado: false }));
    await assert.rejects(call('confirmar_retorno', { confirmacao: preview.confirmacao, confirmado: true, hora: '15:00' }));
    assert.equal((await agenda()).total, 0);
    assert.equal(await workspace(), undefined);

    const attempts = await Promise.all([confirm(preview), confirm(preview)]);
    assert.deepEqual(attempts.map(a => a.estado).sort(), ['ja_salvo', 'salvo']);
    const saved = attempts.find(a => a.estado === 'salvo');
    assert.equal(attempts[0].atividadeId, attempts[1].atividadeId);
    assert.equal((await receipt()).atividadeId, saved.atividadeId);
    await assert.rejects(prepare('10:00'), /horário/);
    const document = await workspace();
    assert.equal(document.version, 1);
    const tasks = document.records.filter(record => record.kind === 'tasks');
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].id, saved.atividadeId);
    assert.equal(tasks[0].createdBy, broker);
    const task = tasks[0].data;
    assert.equal(task.assignedTo, broker);
    assert.equal(task.caseId, caseId);
    assert.equal(task.type, 'Tarefa');
    assert.equal(task.status, 'Pendente');
    assert.equal(new Date(task.dueAt).toISOString(), tomorrow + 'T13:00:00.000Z');
    assert.ok(task.notes.includes(draft.observacao));
    const schedule = await agenda();
    assert.equal(schedule.total, 1);
    assert.equal(schedule.itens[0].atendimentoId, caseId);
    assert.equal(schedule.itens[0].horario, tomorrow + 'T10:00');
    assert.equal(schedule.itens[0].acao, 'ligar');
    assert.equal(schedule.itens[0].etapa, matches.itens[0].etapa);
    assert.ok(!JSON.stringify(schedule).includes(draft.observacao));

    // Client missed the response. A fresh process has only the original confirmation and the DB receipt.
    const retry = loadMuse(transport);
    const replay = await retry.callMuseTool(grant, 'confirmar_retorno', { confirmacao: preview.confirmacao, confirmado: true }, now);
    assert.equal(replay.estado, 'ja_salvo');
    assert.equal(replay.atividadeId, saved.atividadeId);
    assert.deepEqual(await workspace(), document);

    // Keep the canonical baseline intact. The same lead is contacted on all
    // three channels without changing leads.last_contact_at in this fixture.
    await db.exec('BEGIN');
    try {
      const pendingAfter = async horas => (await call('listar_pendencias', { horas })).total;
      const ago = hours => new Date(+now - hours * 3600000).toISOString();
      await db.query(`INSERT INTO messages(company_id,conversation_id,direction,sender_type,content,external_message_id,delivery_status,created_at)
        VALUES($1,$2,'outgoing','human','Synthetic WhatsApp','wamid.synthetic.muse','failed',$3)`, [company,id(502),ago(36)]);
      assert.equal(await pendingAfter(48), 1, 'failed WhatsApp delivery is not a contact');
      await db.query("UPDATE messages SET delivery_status='sent' WHERE company_id=$1 AND conversation_id=$2", [company,id(502)]);
      assert.equal(await pendingAfter(48), 0, 'confirmed WhatsApp delivery supersedes the stale lead date');

      for (const [channel, n, hours] of [['instagram', 1, 24], ['facebook', 2, 12]]) {
        const accountId = id(1400 + n), threadId = id(1500 + n);
        await db.query(`INSERT INTO social_accounts(id,company_id,channel,account_id,page_id)
          VALUES($1,$2,$3,$4,$4)`, [accountId,company,channel,String(2000 + n)]);
        await db.query(`INSERT INTO social_threads(id,company_id,account_id,lead_id,recipient_id,assigned_broker_id,assigned_to)
          VALUES($1,$2,$3,$4,'3030',$5,'Broker 12')`, [threadId,company,accountId,id(102),broker]);
        await db.query(`INSERT INTO social_messages(company_id,thread_id,direction,content,status,source,actor_id,external_id,occurred_at,updated_at)
          VALUES($1,$2,'outgoing','Synthetic social text','failed','human',$3,$4,$5,$5)`,
          [company,threadId,broker,'muse-' + channel,ago(hours)]);
        assert.equal(await pendingAfter(hours + 6), 1, channel + ' failed delivery is not a contact');
        await db.query("UPDATE social_messages SET status='sent' WHERE thread_id=$1", [threadId]);
        assert.equal(await pendingAfter(hours + 6), 0, channel + ' confirmed reply supersedes older channels');
        const recent = await call('listar_pendencias', { horas: hours - 1 });
        assert.equal(recent.total, 1, channel + ' contact is still older than the shorter interval');
        assert.doesNotMatch(JSON.stringify(recent), /Synthetic social text|Synthetic WhatsApp/);
      }

      // WhatsApp and the lead still belong to this broker. A single conflicting
      // Instagram assignment must hide the case and invalidate an in-flight write.
      const transfer = await prepare('11:30');
      beforeCommit = () => db.query("UPDATE social_threads SET assigned_broker_id=$1, assigned_to='Broker 13' WHERE id=$2",
        [id(13),id(1501)]);
      await assert.rejects(confirm(transfer));
      assert.equal(beforeCommit, undefined);
      assert.deepEqual(await workspace(), document);
      assert.equal((await call('buscar_atendimentos', { nome: 'Mariana' })).total, 0);
      assert.equal((await agenda()).total, 0);
      assert.equal(await pendingAfter(1), 0);
      await assert.rejects(prepare('11:45'));
    } finally {
      await db.exec('ROLLBACK');
    }
    assert.deepEqual(await canonical(), baseline);
    assert.equal((await agenda()).total, 1);

    // Change authorization after the last application read, immediately before the SQL transaction.
    const assign = n => db.query('UPDATE conversations SET assigned_broker_id=$1, assigned_to=$2 WHERE id=$3', [id(n), 'Broker ' + n, id(502)]);
    const moved = await prepare('11:00');
    beforeCommit = () => assign(13);
    await assert.rejects(confirm(moved));
    assert.equal(beforeCommit, undefined);
    assert.deepEqual(await workspace(), document);
    assert.equal((await agenda()).total, 0);
    await assign(12);
    const revoked = await prepare('12:00');
    beforeCommit = () => manage({ action: 'revoke' });
    await assert.rejects(confirm(revoked));
    assert.equal(beforeCommit, undefined);
    assert.equal(await muse.authenticateMuse(token), null);
    await assert.rejects(receipt());
    assert.deepEqual(await workspace(), document);
    assert.deepEqual(await canonical(), baseline);
    console.log('Muse integration passed: isolated portfolio, agenda, WhatsApp/Instagram/Facebook contacts, failed delivery, confirmation, replay, reassignment and revocation.');
  } finally {
    await db.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
