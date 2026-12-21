const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const cache = new Map();
function load(file) {
  const full = path.resolve(__dirname, '../lib', file + '.ts');
  if (cache.has(full)) return cache.get(full);
  const module = { exports: {} };
  cache.set(full, module.exports);
  const code = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, Date, Intl, URL, structuredClone,
    require: name => load(path.resolve(path.dirname(full), name)),
  }, { filename: full });
  return module.exports;
}

const { emptyState } = load('evolution/model');
const { clientBrief } = load('muse/client-brief');
const now = new Date('2026-12-21T15:00:00Z');
const agent = { role: 'broker', brokerId: 'ana', companyId: 'loja' };
const admin = { ...agent, role: 'owner', brokerId: 'dono' };
const other = { ...agent, brokerId: 'bia' };
const state = emptyState(agent.companyId);
const team = { readOthers: true, editOthers: true };
state.members = [agent, admin, other].map(({ brokerId, role }) => ({
  id: brokerId, role, permissions: { leads: team, people: team, cases: team, tasks: team },
}));
const createdAt = '2026-12-20T11:30:00Z';
const legacy = { table: 'leads', id: 'origem', access: 'assigned', assignedTo: 'ana' };
function add(id, kind, data, extra = {}) {
  const row = { id, kind, createdAt, createdBy: 'ana', updatedAt: now.toISOString(),
    data: { assignedTo: 'ana', notes: 'Notas internas', ...data }, ...extra };
  state.records.push(row);
  return row;
}
const person = add('p', 'people', {
  name: 'Cláudia Silva', address: 'Rua Privada', phone: '11999990000', email: 'cliente@example.invalid',
}, { legacy: { ...legacy, lastContactAt: '2026-12-21T10:05:00-03:00' } });
const lead = add('l', 'leads', {
  personId: 'p', purpose: 'Venda', status: 'Em atendimento', propertyType: 'Apartamento',
  region: 'Centro', city: 'São José', budgetMin: 140000, budgetMax: 200000, bedrooms: 2, parkingSpaces: 1,
  features: 'Piscina', qualificationNotes: 'Anotação confidencial',
}, { legacy: { ...legacy } });
const deal = add('c', 'cases', {
  personId: 'p', leadId: 'l', propertyId: 'imovel', purpose: 'Venda', status: 'Aberto', journey: 'Negociação',
  stage: 'Visita', nextActivityAt: '2026-12-21T15:01:00Z',
}, { legacy: { ...legacy } });
const property = add('imovel', 'properties', { code: 'AP-90', address: 'Rua Privada' });
function task(id, dueAt, data = {}, extra) {
  return add(id, 'tasks', { caseId: 'c', type: 'Tarefa', status: 'Pendente', dueAt, ...data }, extra);
}
task('past', '2026-12-21T14:59:59Z');
task('cancelled', '2026-12-21T15:05:00Z', { status: 'Cancelada' });
task('team', '2026-12-21T15:10:00Z', { assignedTo: 'bia' });
task('invalid', '2026-12-21T15:12:00');
task('conflict', '2026-12-21T15:20:00Z', {}, { legacy: { table: 'appointments', access: 'assigned', assignedTo: 'bia' } });
task('later', '2026-12-23T18:00:00Z');
task('next', '2026-12-21T13:00:00-03:00', { type: 'Visita', status: 'Confirmada' });
const brief = (id = 'c', actor = agent) => clientBrief(state, actor, id, now);
const before = JSON.stringify(state);
for (const registroId of ['p', 'l', 'c']) {
  assert.deepEqual(structuredClone(brief(registroId)), {
    cliente: 'Cláudia Silva', registroId, atendimentoId: 'c', etapa: 'Visita', finalidade: 'Venda',
    codigoImovel: 'AP-90', ultimoContato: '2026-12-21T13:05:00.000Z', proximaAtividade: '2026-12-21T16:00:00.000Z',
    cidade: 'São José', bairro: 'Centro', tipo: 'Apartamento', precoMin: 140000, precoMax: 200000, quartosMin: 2, vagasMin: 1,
  });
}
assert.equal(JSON.stringify(state), before, 'read only');
for (const denied of [other, admin, { ...agent, companyId: 'outra' }, { ...agent, role: 'owner' }, { ...agent, brokerId: 'x' }]) {
  for (const id of ['p', 'l', 'c']) assert.equal(brief(id, denied), null);
}
for (const id of ['imovel', 'next', 'missing', '']) assert.equal(brief(id), null);
assert.equal(clientBrief(state, agent, 'c', new Date('invalid')), null);
for (const row of [person, lead, deal]) {
  row.legacy.assignedTo = 'bia';
  assert.equal(brief(), null, 'legacy assignment conflict');
  row.legacy.assignedTo = 'ana';
  row.data.assignedTo = 'bia';
  assert.equal(brief(), null, 'team permission does not expand the personal portfolio');
  row.data.assignedTo = 'ana';
}
lead.data.personId = 'other';
assert.equal(brief(), null);
lead.data.personId = 'p';
lead.legacy.id = 'other';
assert.equal(brief(), null);
lead.legacy.id = 'origem';
lead.legacy.access = 'owner';
assert.equal(brief(), null);
lead.legacy.access = 'assigned';
property.legacy = { table: 'properties', access: 'owner', id: 'imovel' };
assert.equal(brief().codigoImovel, undefined);
delete property.legacy;
deal.data.status = 'Ganho';
for (const id of ['p', 'l', 'c']) assert.equal(brief(id), null);
deal.data.status = 'Aberto';
add('manual', 'cases', { ...deal.data, purpose: 'Aluguel', propertyId: '' }, { manualNegotiation: true });
assert.equal(brief('l'), null, 'one lead with two active negotiations');
assert.equal(brief('p'), null, 'one person with two active negotiations');
assert.equal(brief('c').precoMax, 200000);
assert.deepEqual(structuredClone(brief('manual')), {
  cliente: 'Cláudia Silva', registroId: 'manual', atendimentoId: 'manual', etapa: 'Visita',
  finalidade: 'Aluguel', ultimoContato: '2026-12-21T13:05:00.000Z',
});
for (const invalid of ['2026-12-01T15:00:00Z', '2026-12-30T09:00:00Z', '', '2026-12-21T10:00:00']) {
  person.legacy.lastContactAt = invalid;
  assert.equal(brief().ultimoContato, undefined);
}
person.data.name = 'WhatsApp 11999990000';
Object.assign(lead.data, { city: 'cliente@example.invalid', region: 'Rua Privada', propertyType: '5511999990000',
  budgetMin: 300000, budgetMax: 120000, bedrooms: 2.4, parkingSpaces: -1 });
deal.legacy.missingPurpose = true;
deal.data.stage = 'Notas internas';
property.data.code = '5511999990000';
assert.deepEqual(structuredClone(brief()), {
  cliente: 'Cliente sem nome', registroId: 'c', atendimentoId: 'c', proximaAtividade: '2026-12-21T16:00:00.000Z',
});
console.log('PASS Muse client brief: personal portfolio, linked records, ambiguity, chronology, preferences and privacy.');
