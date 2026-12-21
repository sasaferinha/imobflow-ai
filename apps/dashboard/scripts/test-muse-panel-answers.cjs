// Exercise the actual panel session guard, portfolio and interpreter. No HTTP or real sessions.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const company = id(1);
const broker = { broker_id: id(11), company_id: company, name: 'Joana', role: 'broker' };
const other = { ...broker, broker_id: id(12), name: 'Pedro' };
const owner = { ...broker, broker_id: id(13), name: 'Clara', role: 'owner' };
const sessions = new Map();
function session(row, letter) {
  const token = letter.repeat(64);
  sessions.set(crypto.createHash('sha256').update(token).digest('hex'), [row]);
  return token;
}
const personal = session(broker, 'a'), admin = session(owner, 'b');
const outside = session({ ...owner, company_id: id(2) }, 'c');
const env = { MUSE_ENABLED: 'true', MUSE_COMPANIES: company, CRM_EVOLUTION_ENABLED: 'true',
  CRM_EVOLUTION_INTEGRATED: 'true', CRM_EVOLUTION_COMPANIES: [company, id(2)].join(',') };
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : ['2026-12-16T15:00:00Z'])); }
}
const sources = { leads: [], conversations: [], social_threads: [] };
let allowed = true, foreign = false, reads = 0;
async function supabaseRequest(route, options) {
  if (route === 'rpc/account_session') return sessions.get(options.body.p_hash) || [];
  if (route === 'rpc/consume_rate_limit') return allowed;
  const [table, query] = route.split('?');
  assert.ok(Object.hasOwn(sources, table));
  assert.equal(new URLSearchParams(query).get('company_id'), 'eq.' + company);
  assert.equal(options.method ?? 'GET', 'GET');
  return structuredClone(sources[table]);
}
async function getEvolutionSnapshot(actor) {
  reads++;
  const state = model.visibleState(crm, actor);
  return { state: foreign ? { ...state, companyId: id(2) } : state };
}
const cache = new Map([['lib/supabase', { supabaseRequest }], ['lib/evolution/server', { getEvolutionSnapshot }]]);
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const source = fs.readFileSync(path.resolve(__dirname, '..', file + '.ts'), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const module = { exports: {} };
  cache.set(file, module.exports);
  vm.runInNewContext(code, {
    module, exports: module.exports, process: { env }, Date: Clock, URL, Buffer, Intl, structuredClone,
    require(name) {
      if (name === 'next/server') return { NextResponse: { json: Response.json } };
      if (['node:crypto', 'node:async_hooks'].includes(name)) return require(name);
      if (name.startsWith('@/')) return load(name.slice(2));
      if (name.startsWith('.')) return load(path.posix.join(path.posix.dirname(file), name));
      throw Error('Unexpected dependency ' + name);
    },
  }, { filename: file });
  return module.exports;
}
const model = load('lib/evolution/model');
const { POST } = load('app/api/integrations/muse/ask/route');
const crm = model.emptyState(company);
crm.members = [broker, other, owner].map(row => ({ id: row.broker_id, name: row.name, role: row.role }));
function add(kind, key, data, legacy) {
  crm.records.push({ id: key, kind, createdAt: '2026-12-01T13:00:00Z', legacy, data: { notes: 'PRIVATE', ...data } });
}
function client(n, name, assignee = broker, last = '2026-12-16T11:00:00Z', closed = false) {
  sources.leads.push({ id: id(n), company_id: company, assigned_to: assignee.name, last_contact_at: last });
  const assignedTo = assignee.broker_id, personId = 'p' + n, leadId = 'l' + n;
  const origin = { table: 'leads', id: id(n), assignedTo, access: 'assigned' };
  add('people', personId, { name, assignedTo, email: 'private@example.test', phone: '5535999990000' }, origin);
  add('leads', leadId, { personId, assignedTo, propertyType: 'Apartamento', region: 'Centro', budgetMax: 200000 }, origin);
  add('cases', 'c' + n, { personId, leadId, assignedTo, journey: 'Negociação', purpose: 'Venda',
    ...(closed ? { status: 'Ganho', stage: 'Negociado', closedAt: '2026-12-15T15:00:00Z' }
      : { status: 'Aberto', stage: 'Atendimento' }) }, origin);
}
client(21, 'Ana Paiva', broker, '2026-12-12T12:00:00Z');
client(22, 'Ana Paiva');
client(23, 'Caio');
client(24, 'Ana Oculta', other);
client(25, 'Ana Encerrada', other, null, true);
for (const [code, price, parkingSpaces, status, purpose, city, district, propertyType] of [
  ['AP1', 200000, 2], ['AP2', 210000, 1], ['AP3', 199000, 2, 'Reservado'],
  ['AP4', 1200, 1, 'Disponível', 'Aluguel'], ['AP5', 230000, 2, 'Disponível', 'Venda', 'Lavras'],
  ['AP6', 260000, 2, 'Disponível', 'Venda', 'Belo Horizonte', 'Savassi'],
  ['CS1', 300000, 2, 'Disponível', 'Venda', 'Belo Horizonte', 'Centro', 'Casa'],
]) {
  add('properties', code, { name: 'PRIVATE', address: 'Rua Oculta 123', code, price, parkingSpaces, bedrooms: 2,
    status: status || 'Disponível', purpose: purpose || 'Venda', propertyType: propertyType || 'Apartamento', district: district || 'Centro',
    city: city || 'Belo Horizonte' }, { table: 'properties', access: 'shared' });
}
for (const [key, caseId, dueAt, type, status] of [
  ['late', 'c21', '2026-12-15T12:00Z', 'Tarefa'], ['today', 'c23', '2026-12-17T01:30Z', 'Visita'],
  ['next', 'c22', '2026-12-21T12:30Z', 'Visita'], ['stop', 'c21', '2026-12-16T18:30Z', 'Visita', 'Cancelada'],
  ['stale', 'c24', '2026-12-16T14:30Z', 'Tarefa'],
]) add('tasks', key, { name: 'PRIVATE', caseId, dueAt, type, status: status || 'Pendente', assignedTo: broker.broker_id });

async function ask(question, status = 200, { token = personal, origin = 'https://panel.example.test',
  mime = 'application/json', raw, ...fields } = {}) {
  const nextUrl = new URL('https://panel.example.test/api/integrations/muse/ask');
  const headers = new Headers({ 'content-type': mime });
  if (origin) headers.set('origin', origin);
  const res = await POST({ nextUrl, headers, cookies: { get: name => name === 'imobflow_session' && { value: token } },
    text: async () => raw ?? JSON.stringify({ question, ...fields }) });
  const data = await res.json();
  assert.equal(res.status, status, question.slice(0, 60) + ': ' + JSON.stringify(data));
  assert.match(res.headers.get('cache-control'), /private, no-store/);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE|553599999|@example|Oculta|Encerrada|c24|c25|imob_muse_|bearer /i);
  return data;
}

async function run() {
  const before = JSON.stringify(crm);
  await ask('Agenda', 401, { token: '' });
  await ask('Agenda', 403, { token: outside });
  await ask('Agenda', 403, { origin: '' });
  await ask('Agenda', 403, { origin: 'https://other.example.test' });
  await ask('Agenda', 415, { mime: 'text/plain' });
  await ask('Agenda', 413, { raw: 'á'.repeat(1550) });
  await ask('Agenda', 400, { raw: '{' });
  await ask('Agenda', 400, { companyId: id(2) });
  await ask('Agenda', 400, { role: 'owner' });
  await ask('imob_muse_exemplo', 400);
  await ask('Resumo semanal', 403);
  allowed = false;
  await ask('Agenda', 429);
  allowed = true;
  assert.equal(reads, 0);
  foreign = true;
  await ask('Minha agenda', 503);
  await ask('Resumo semanal', 503, { token: admin });
  foreign = false;

  const keys = result => result.cards.map(card => card.recordId);
  const cheap = await ask('Imóveis até 200 mil');
  assert.deepEqual(keys(cheap), ['AP1']);
  assert.match(cheap.detail, /Venda.*200\.000/);
  const apartment = await ask('Apê no Centro de BH com duas vagas');
  assert.deepEqual(keys(await ask('Tem apê no Centro de BH com duas vagas até 200 mil?')), ['AP1']);
  assert.deepEqual(keys(await ask('Apartamento em BH no Centro até R$ 200.000,00')), ['AP1']);
  assert.equal(cheap.inventorySearch, true);
  assert.deepEqual(keys(await ask('com duas vagas, Imóveis em BH até 200 mil')), ['AP1']);
  assert.deepEqual(keys(await ask('com três vagas, Imóveis até 200 mil')), []);
  assert.deepEqual(keys(await ask('com duas vagas, Imóveis para Caio')), ['AP1']);
  assert.deepEqual(keys(await ask('Qual o preço e a disponibilidade deste imóvel?', 200, { recordId: 'AP2' })), ['AP2']);
  await ask('Qual o preço e a disponibilidade deste imóvel?', 400, { recordId: 'AP3' });
  assert.deepEqual(keys(apartment), ['AP1']);
  assert.match(apartment.detail, /Apartamento.*Centro.*Belo Horizonte.*2\+ vagas/);
  assert.deepEqual(keys(await ask('Imóveis para alugar')), ['AP4']);
  assert.deepEqual(keys(await ask('Casas para comprar')), ['CS1']);
  await ask('Imóveis até 1500', 400);
  await ask('Casas com piscina', 400);
  assert.deepEqual(keys(await ask('Ficha da Ana Paiva')), ['c21', 'c22']);
  assert.deepEqual(keys(await ask('Ficha da Ana', 200, { token: admin })), []);
  const card = await ask('Ficha do Caio');
  assert.equal(card.suggestionRecordId, 'c23');
  assert.deepEqual(keys(await ask(card.suggestions[0], 200, { recordId: card.suggestionRecordId })), ['AP1']);
  assert.equal(card.title, 'Caio');
  assert.match(card.cards[1].detail, /16\/12\/2026.*22:30/);
  assert.deepEqual(keys(await ask('Quais imóveis combinam com esse cliente?', 200, { recordId: 'c23' })), ['AP1']);
  assert.deepEqual(keys(await ask('Imóveis para o cliente Caio')), ['AP1']);
  assert.deepEqual(keys(await ask('Imóveis para a cliente Ana')), ['c21', 'c22']);
  const named = await ask('Imóveis para Caio');
  await ask('Ficha do Caio', 400, { recordId: 'c21' });
  await ask('Ficha da Ana', 400, { recordId: 'c23' });
  assert.equal((await ask('Ficha do Caio', 200, { recordId: 'c23' })).title, 'Caio');
  const contact = await ask('Último contato com o Caio');
  assert.deepEqual({ matches: keys(named), client: contact.title }, { matches: ['AP1'], client: 'Caio' });
  await ask('Resumo da ficha', 400, { recordId: 'c24' });
  await ask('Resumo da ficha', 400, { recordId: 'c21', token: admin });
  const today = await ask('Minha agenda hoje');
  assert.deepEqual(keys(today), ['c23']);
  assert.equal(today.cards[0].value, '22:30');
  assert.deepEqual(keys(await ask('Agenda desta semana')), ['c21', 'c23']);
  assert.deepEqual(keys(await ask('Agenda da semana que vem')), ['c22']);
  await ask('Agenda de 31/02/2026', 400);
  const pending = await ask('Minhas pendências de 2 dias');
  assert.deepEqual(keys(pending), ['c21']);
  assert.deepEqual(keys(await ask('Quem precisa de retorno?')), ['c21']);
  assert.match(pending.cards[0].detail, /1 tarefa vencida.*12\/12\/2026/);
  const team = await ask('Resumo semanal', 200, { token: admin });
  assert.match(team.title, /1 venda e 0 locações/);
  assert.match(team.cards.find(row => row.title === other.name).value, /1 venda/);
  assert.doesNotMatch(JSON.stringify(team), /Ana Paiva|Caio|recordId/);
  for (const command of ['Agende uma visita', 'Crie uma tarefa', 'Envie uma mensagem ao cliente Caio']) {
    assert.match((await ask(command, 400)).error, /apenas consultas/);
  }
  assert.equal(JSON.stringify(crm), before);
  console.log('Muse panel passed: protected route, inventory, client scope, agenda, follow-ups, weekly owner summary and read-only answers.');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
