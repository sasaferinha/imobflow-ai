const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const modules = new Map();
function load(file) {
  const full = path.resolve(__dirname, '../lib', file + '.ts');
  if (modules.has(full)) return modules.get(full);
  const module = { exports: {} };
  modules.set(full, module.exports);
  const js = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(js, {
    module, exports: module.exports, URL, Date, Intl,
    require: name => load(path.resolve(path.dirname(full), name)),
  }, { filename: full });
  return module.exports;
}

const { emptyState, CrmError } = load('evolution/model');
const { teamOverview } = load('muse/team-overview');
const admin = { companyId: 'test-company', brokerId: 'gestor', name: 'Gestor', role: 'owner' };
const now = new Date('2026-12-21T01:00:00Z'); // Still December 20 in Brasília.
const state = emptyState(admin.companyId);
state.members = [
  { id: 'gestor', name: 'Gestor', role: 'owner' },
  { id: 'a', name: 'Maria', role: 'broker' },
  { id: 'b', name: 'Maria', role: 'broker' },
  { id: 'c', name: 'contato@example.invalid', role: 'broker' },
  { id: 'd', name: 'Contato 11 99999-1122', role: 'broker' },
];
for (const changed of [{ role: 'broker' }, { brokerId: 'a', role: 'broker' }, { brokerId: 'a' },
  { brokerId: 'inactive' }, { companyId: 'different-company' }]) {
  assert.throws(() => teamOverview(state, { ...admin, ...changed }, now),
    error => error instanceof CrmError && error.status === 403);
}
assert.throws(() => teamOverview(state, admin, new Date('invalid')), CrmError);
assert.equal(teamOverview(state, admin, now).corretores.length, 4, 'owner without a portfolio is not a broker row');

function add(kind, id, assignedTo, fields = {}, legacy) {
  const row = { id, kind, createdBy: 'b', legacy, data: { assignedTo, name: 'Nome privado', notes: 'Não transmitir', ...fields } };
  state.records.push(row);
  return row;
}
function addCase(id, assignedTo, status = 'Aberto') {
  add('people', 'person-' + id, assignedTo, { phone: '11111111111' });
  add('leads', 'lead-' + id, assignedTo, { personId: 'person-' + id });
  return add('cases', id, assignedTo, { status, personId: 'person-' + id, leadId: 'lead-' + id });
}
addCase('first', 'a');
addCase('second', 'a');
addCase('third', 'b');
addCase('owner-case', 'gestor');
addCase('ended', 'b', 'Ganho');
addCase('paused', 'a', 'Pausado');
addCase('inactive', 'inactive');
addCase('unassigned', '');
addCase('ambiguous', 'a').legacy = { table: 'leads', access: 'owner', label: 'Maria' };
addCase('conflicting', 'a').legacy = { table: 'leads', access: 'assigned', assignedTo: 'b' };
addCase('stale', 'b');
state.records.find(row => row.id === 'person-stale').data.assignedTo = 'a';
addCase('mismatched-lead', 'b').data.leadId = 'lead-first';

const late = '2026-12-20T21:59:59-03:00';
function task(caseId, assignedTo, dueAt = late, type = 'Tarefa', status = 'Pendente') {
  return add('tasks', 'task-' + state.records.length, assignedTo, { caseId, type, dueAt, status });
}
task('first', 'a');
task('second', 'a', late, 'Tarefa', 'Confirmada');
task('owner-case', 'gestor');
task('third', 'b', now.toISOString());
task('first', 'a', '2026-12-20T21:00:00'); // Missing offset.
task('first', 'a', 'invalid');
task('first', 'a', late, 'Compromisso');
task('first', 'a', late, 'Tarefa', 'Realizada');
task('first', 'a', late, 'Tarefa', 'Cancelada');
task('first', 'b');
task('stale', 'b');
task('ended', 'b');
task('inactive', 'inactive');
task('paused', 'a');
task('missing', 'a');
task('ambiguous', 'a');
task('conflicting', 'a');
task('mismatched-lead', 'b');
task('first', 'a', '2026-12-20T02:59:59Z', 'Visita');
task('first', 'a', '2026-12-20T03:00:00Z', 'Visita', 'Confirmada');
task('third', 'b', '2026-12-21T02:59:59Z', 'Visita');
task('third', 'b', '2026-12-21T03:00:00Z', 'Visita');
task('third', 'b', late, 'Visita', 'Realizada');
task('third', 'b', late, 'Visita', 'Cancelada');
task('third', 'a', late, 'Visita');
task('first', 'a', late, 'Visita').legacy = { table: 'appointments', access: 'assigned', assignedTo: 'b' };

const before = JSON.stringify(state);
const overview = teamOverview(state, admin, now);
const noActivity = { vendas: 0, locacoes: 0, novos: 0, visitasRealizadas: 0 };
assert.deepEqual(JSON.parse(JSON.stringify(overview)), {
  abertos: 10, semResponsavel: 6, vencidas: 3,
  semana: { inicio: '2026-12-14', fim: '2026-12-20', vendas: 0, locacoes: 0, semData: 0 },
  corretores: [
    { ...noActivity, nome: 'Gestor', abertos: 1, vencidas: 1, visitasHoje: 0 },
    { ...noActivity, nome: 'Maria', abertos: 2, vencidas: 2, visitasHoje: 1 },
    { ...noActivity, nome: 'Maria (2)', abertos: 1, vencidas: 0, visitasHoje: 1 },
    { ...noActivity, nome: 'Membro da equipe', abertos: 0, vencidas: 0, visitasHoje: 0 },
    { ...noActivity, nome: 'Membro da equipe (2)', abertos: 0, vencidas: 0, visitasHoje: 0 },
  ],
});
assert.equal(JSON.stringify(state), before);

const monday = '2026-12-14T03:00:00Z';
const sunday = '2026-12-14T02:59:59Z';
const future = '2026-12-21T01:00:01Z';
const event = (recordId, at, to, from = 'Aberto', type = 'updated', fields = {}) =>
  state.events.push({ recordId, at, actorId: 'gestor', type, changes: { status: { from, to }, ...fields } });
function won(id, assignee, extra = {}) {
  const row = addCase(id, assignee, 'Ganho');
  Object.assign(row.data, { purpose: 'Venda', journey: 'Negociação', stage: 'Negociado', ...extra });
  row.createdAt = '2026-10-01T13:30:00Z';
  row.updatedAt = late;
  return row;
}
won('monday-sale', 'a', { closedAt: monday }).createdAt = monday;
won('last-sunday', 'a', { closedAt: sunday });
won('event-rent', 'b', { purpose: 'Aluguel' });
event('event-rent', sunday, 'Ganho');
event('event-rent', monday, 'Aberto', 'Ganho');
event('event-rent', late, 'Ganho');
event('event-rent', late, 'Ganho');
won('commission-only', 'a').commission = { brokerId: 'b', calculatedAt: late, amount: 1000 };
won('stage-only', 'a', { purpose: 'Aluguel', stageEnteredAt: now.toISOString() });
won('not-attributed', 'inactive', { closedAt: late });
won('undated', 'a');
won('future', 'b', { closedAt: future });
won('invalid', 'b', { closedAt: '2026-02-30T00:00:00Z' });
won('pre-creation', 'a', { closedAt: monday }).createdAt = late;
won('capture', 'a', { journey: 'Captação', stage: 'Captado', closedAt: late });
won('wrong-stage', 'a', { stage: 'Proposta', closedAt: late });
won('missing-purpose', 'a', { purpose: '', closedAt: late });
addCase('reopened', 'a').createdAt = sunday;
event('reopened', monday, 'Ganho');
event('reopened', late, 'Aberto', 'Ganho');
add('proposals', 'proposal', 'b', { status: 'Aceita', caseId: 'third', acceptedAt: late });
addCase('new', 'b').createdAt = now.toISOString();
addCase('future-new', 'b').createdAt = future;
const done = (id = 'first', due = late) => task(id, 'a', due, 'Visita', 'Realizada');
done('monday-sale').data.visitEndedAt = monday; // Count completed visits even after a sale.
done().data.visitEndedAt = sunday;
done().data.visitEndedAt = future;
done(); // Schedule and status alone cannot date the completion.
const conducted = done();
conducted.data.visitEndedAt = late;
conducted.data.visitBrokerId = 'b';
event(conducted.id, late, 'Realizada', 'Confirmada');
event(done().id, late, 'Realizada', 'Confirmada');
event(done('first', sunday).id, late, 'Realizada', '', 'created', { dueAt: { to: sunday } });
const report = teamOverview(state, admin, now);
assert.deepEqual({ ...report.semana }, { inicio: '2026-12-14', fim: '2026-12-20', vendas: 3, locacoes: 2, semData: 4 });
const activity = ({ nome, vendas, locacoes, novos, visitasRealizadas }) => ({ nome, vendas, locacoes, novos, visitasRealizadas });
assert.deepEqual(activity(report.corretores[1]), { nome: 'Maria', vendas: 1, locacoes: 1, novos: 2, visitasRealizadas: 2 });
assert.deepEqual(activity(report.corretores[2]), { nome: 'Maria (2)', vendas: 1, locacoes: 1, novos: 1, visitasRealizadas: 1 });
const nextWeek = teamOverview(state, admin, new Date('2026-12-21T03:00:00Z'));
assert.deepEqual({ ...nextWeek.semana }, { inicio: '2026-12-21', fim: '2026-12-21', vendas: 0, locacoes: 0, semData: 3 });
assert.equal(teamOverview(state, admin, new Date('2027-01-02T04:00:00Z')).semana.inicio, '2026-12-28');
console.log('Muse: visão da equipe, escopo, atribuição, semana em Brasília e fechamentos validados.');
