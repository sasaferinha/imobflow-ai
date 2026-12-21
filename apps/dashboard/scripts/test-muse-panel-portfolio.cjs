// Real projection and authorization checks, with isolated in-memory CRM and HTTP inputs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const broker = { companyId: id(1), brokerId: id(10), role: 'broker', name: 'João Silva' };
const owner = { ...broker, brokerId: id(11), role: 'owner', name: 'Paula' };
const other = { ...broker, brokerId: id(12), name: 'Lucas' };
const requests = [];
let sources, state, failing;
async function supabaseRequest(route, options) {
  const [table, query] = route.split('?');
  requests.push({ table, query, options });
  if (table === failing) throw Error('PRIVATE UPSTREAM ERROR');
  return structuredClone(sources[table]);
}

const modules = new Map();
function load(file) {
  const full = path.resolve(__dirname, '../lib', file + '.ts');
  if (modules.has(full)) return modules.get(full);
  const module = { exports: {} };
  modules.set(full, module.exports);
  const code = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, Date, URL, Intl, structuredClone,
    require(name) {
      if (name === '../supabase') return { supabaseRequest };
      if (name === '../evolution/server') return { getEvolutionSnapshot: async () => ({ state }) };
      return load(path.resolve(path.dirname(full), name));
    },
  }, { filename: full });
  return module.exports;
}

const { getPanelPortfolio } = load('muse/panel-portfolio');
const { findCases } = load('muse/queries');
const { emptyState } = load('evolution/model');
const last = '2026-12-17T18:30:00Z';
function reset(actor = broker, unassigned = false) {
  requests.length = 0;
  failing = undefined;
  state = emptyState(broker.companyId);
  state.members = [broker, owner, other].map(a => ({ id: a.brokerId, name: a.name, role: a.role }));
  state.events.push({ summary: 'PRIVATE EVENT' });
  const base = { id: id(21), company_id: broker.companyId, assigned_to: unassigned ? null : actor.name };
  const thread = { ...base, lead_id: base.id, assigned_broker_id: unassigned ? null : actor.brokerId };
  sources = {
    leads: [{ ...base, last_contact_at: last }],
    conversations: [{ ...thread, id: id(31) }],
    social_threads: [{ ...thread, id: id(41) }, { ...thread, id: id(42) }],
  };
  const assignedTo = unassigned ? '' : actor.brokerId;
  const legacy = { table: 'leads', access: unassigned ? 'owner' : 'assigned', assignedTo, id: base.id,
    lastContactAt: '2026-12-15T12:00:00Z' };
  state.records = [
    { id: 'p', kind: 'people', legacy, data: { name: 'Marina', assignedTo } },
    { id: 'l', kind: 'leads', legacy, data: { personId: 'p', assignedTo } },
    { id: 'c', kind: 'cases', legacy, data: { personId: 'p', leadId: 'l', status: 'Aberto', assignedTo } },
    { id: 't', kind: 'tasks', data: { caseId: 'c', assignedTo } },
    { id: 't-outside', kind: 'tasks', data: { caseId: 'c', assignedTo: other.brokerId } },
    { id: 'p-outside', kind: 'people', legacy: { ...legacy, id: id(23) }, data: { name: 'PRIVATE LEAD', assignedTo } },
    { id: 'outside', kind: 'notes', data: { notes: 'PRIVATE NOTE', assignedTo } },
    { id: 'visible', kind: 'properties', legacy: { access: 'shared' }, data: { assignedTo: other.brokerId } },
  ];
}
const list = async (actor = broker) => Array.from((await getPanelPortfolio(actor)).records, record => record.id);
const visible = ['p', 'l', 'c', 't', 'visible'];

async function test() {
  reset();
  const before = JSON.stringify(state);
  const result = await getPanelPortfolio(broker);
  assert.equal(findCases(result, broker, 'Marina').total, 1);
  assert.equal(result.records.find(r => r.id === 'p').legacy.lastContactAt, last);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  assert.equal(JSON.stringify(state), before);
  assert.deepEqual(requests.map(r => r.table).sort(), ['conversations', 'leads', 'social_threads']);
  for (const { table, query, options } of requests) {
    const params = new URLSearchParams(query);
    assert.equal(params.get('company_id'), 'eq.' + broker.companyId);
    assert.deepEqual(structuredClone(options), { allRows: true });
    const fields = ['id', 'company_id', 'assigned_to', ...(table === 'leads'
      ? ['last_contact_at'] : ['lead_id', 'assigned_broker_id'])];
    assert.deepEqual(params.get('select').split(',').sort(), fields.sort());
  }
  assert.deepEqual(await list(), visible);
  sources.leads[0].last_contact_at = null;
  assert.equal((await getPanelPortfolio(broker)).records.find(r => r.id === 'p').legacy.lastContactAt, '');
  for (const table of ['leads', 'conversations', 'social_threads']) {
    reset();
    sources[table].at(-1).assigned_to = other.name;
    assert.deepEqual(await list(), ['visible'], 'conflicting label on ' + table);
    reset();
    sources[table][0].company_id = id(2);
    await assert.rejects(list(), { status: 503 });
    reset();
    sources[table].push(sources[table][0]);
    await assert.rejects(list(), { status: 503 });
    reset();
    delete sources[table][0].assigned_to;
    await assert.rejects(list(), { status: 503 });
    reset();
    failing = table;
    await assert.rejects(list(), { status: 503, message: 'Não foi possível conferir sua carteira. Tente novamente.' });
  }
  for (const table of ['conversations', 'social_threads']) {
    reset();
    sources[table].at(-1).assigned_broker_id = other.brokerId;
    assert.deepEqual(await list(), ['visible'], 'another broker ID wins over a matching label');
    reset();
    delete sources[table][0].assigned_broker_id;
    await assert.rejects(list(), { status: 503 });
  }
  reset();
  sources.conversations = [];
  sources.social_threads = [];
  sources.leads[0].assigned_to = '  JOAO    silva ';
  assert.deepEqual(await list(), visible);
  state.members.push({ id: id(13), role: 'broker', name: 'Joao Silva' });
  assert.deepEqual(await list(), ['visible'], 'ambiguous label alone');
  sources.social_threads.push({ company_id: broker.companyId, id: id(77), lead_id: id(21),
    assigned_broker_id: broker.brokerId, assigned_to: null });
  assert.deepEqual(await list(), visible, 'explicit ID resolves duplicate names');
  reset();
  sources.conversations = [];
  sources.social_threads = [];
  sources.leads[0].assigned_to = null;
  assert.deepEqual(await list(), ['visible'], 'stale assignment after reassignment');
  reset(owner, true);
  assert.deepEqual(await list(owner), visible, 'owner can access truly unassigned leads');
  sources.social_threads[1].assigned_broker_id = other.brokerId;
  assert.deepEqual(await list(owner), ['visible']);
  reset();
  for (const change of [{ role: 'owner' }, { name: 'Lucas' }, { brokerId: id(88) }, { companyId: id(2) }]) {
    await assert.rejects(list({ ...broker, ...change }), { status: 403 });
  }
  assert.equal(requests.length, 0, 'reject changed identity before fetching personal assignments');
  console.log('PASS Panel assistant: tenant scope, active accounts, all channels, name ambiguity, closed failures and no secrets.');
}
test().catch(error => { console.error(error); process.exitCode = 1; });
