const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const crypto = require('node:crypto').webcrypto;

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
    module, exports: module.exports, crypto, structuredClone, URL, Date, Intl,
    require: name => load(path.resolve(path.dirname(full), name)),
  }, { filename: full });
  return module.exports;
}

const crm = load('evolution/model');
const { findCases, getMuseCase, listAgenda, listFollowups, museClientName } = load('muse/queries');
const broker = { companyId: 'tenant-A', brokerId: 'broker-A', name: 'Corretor A', role: 'broker' };
const owner = { ...broker, brokerId: 'owner-A', name: 'Dono', role: 'owner' };
const second = { ...broker, brokerId: 'broker-B', name: 'Outro corretor' };
const now = new Date('2026-12-16T13:00:00Z');
const state = crm.emptyState(broker.companyId);
state.members = [broker, second, owner].map(actor => ({
  id: actor.brokerId, name: actor.name, role: actor.role, specialization: 'Ambos',
  permissions: { cases: { readOthers: true, editOthers: true }, people: { readOthers: true, editOthers: true } },
}));
function record(id, kind, data, extras = {}) {
  const row = { id, kind, createdAt: '2026-12-01T13:00:00Z', updatedAt: now.toISOString(),
    createdBy: broker.brokerId, data: { notes: 'ANOTAÇÃO INTERNA', ...data }, ...extras };
  state.records.push(row);
  return row;
}
function open(id, name, assignedTo = broker.brokerId, status = 'Aberto') {
  record('person-' + id, 'people', { name, assignedTo, email: 'privado@example.invalid', phone: '5511912345678' });
  return record(id, 'cases', { personId: 'person-' + id, purpose: 'Venda', stage: 'Atendimento', journey: 'Negociação', assignedTo, status });
}
function task(id, caseId, dueAt, extra = {}) {
  return record(id, 'tasks', {
    caseId, name: 'TÍTULO PRIVADO', type: 'Tarefa', status: 'Pendente', assignedTo: broker.brokerId, dueAt, ...extra,
  });
}
const first = open('ana-1', 'Ána Souza');
const homonym = open('ana-2', 'Ána Souza');
first.legacy = { table: 'leads', id: 'lead-1', access: 'assigned', assignedTo: broker.brokerId, lastContactAt: '2026-12-14T13:00:00Z' };
homonym.data.purpose = 'Aluguel';
homonym.data.propertyId = 'property';
record('property', 'properties', { assignedTo: broker.brokerId, code: 'AP-302', address: 'ENDEREÇO PRIVADO' });
open('shared', 'Ana de outra carteira', second.brokerId);
open('unassigned', 'Ana sem corretor', '');
open('closed', 'Ana encerrada', broker.brokerId, 'Ganho');
open('phone', 'WhatsApp +55 (11) 91234-5678');
open('email', 'privado@example.invalid');
const fresh = open('fresh', 'Pedro');
fresh.legacy = { ...first.legacy, lastContactAt: '2026-12-16T12:59:00Z' };
const noDate = open('no-date', 'Sem data');
noDate.createdAt = '';
task('yesterday', first.id, '2026-12-16T02:59:59Z', { type: 'Visita' });
task('start', first.id, '2026-12-16T03:00:00Z', { type: 'Visita', propertyId: 'property', status: 'Confirmada' });
task('late', fresh.id, '2026-12-16T12:00:00Z');
task('earlier', fresh.id, '2026-12-16T08:00:00Z');
task('end', first.id, '2026-12-17T02:59:59Z', { type: 'Compromisso' });
task('tomorrow', first.id, '2026-12-17T03:00:00Z');
task('cancelled', first.id, '2026-12-16T12:10:00Z', { status: 'Cancelada' });
task('other-calendar', first.id, '2026-12-16T11:00:00Z', { assignedTo: second.brokerId });
task('old-assignment', 'shared', '2026-12-16T11:00:00Z');
task('bad-time', first.id, 'invalid');
task('closed-case', 'closed', '2026-12-16T11:00:00Z');
const snapshot = crm.visibleState(state, broker);
const before = JSON.stringify(snapshot);
assert(snapshot.records.some(row => row.id === 'shared'), 'panel can read team data in this fixture');
const search = findCases(snapshot, broker, ' ANA  SOU ');
assert.equal(search.total, 2);
assert.equal(search.precisaEscolher, true);
assert.equal(search.itens[1].codigoImovel, 'AP-302');
assert.equal(getMuseCase(snapshot, broker, 'ana-1').id, 'ana-1');
assert.equal(getMuseCase(snapshot, broker, 'shared'), undefined);
assert.equal(getMuseCase(snapshot, broker, 'closed'), undefined);
assert.equal(getMuseCase(snapshot, broker, 'unassigned'), undefined);
assert.equal(getMuseCase(state, owner, 'unassigned').id, 'unassigned');
assert.equal(getMuseCase(state, owner, 'shared'), undefined);
assert.equal(getMuseCase(snapshot, { ...broker, companyId: 'tenant-B' }, 'ana-1'), undefined);
assert.equal(getMuseCase(snapshot, { ...broker, role: 'owner' }, 'ana-1'), undefined);
assert.equal(getMuseCase({ ...snapshot, records: snapshot.records.filter(r => r.id !== 'person-ana-1') }, broker, 'ana-1'), undefined);
assert.equal(museClientName(snapshot, broker, first), 'Ána Souza');
assert.throws(() => museClientName(snapshot, broker, { id: 'shared' }), /indisponível/);
assert.throws(() => findCases(snapshot, broker, ' '), /nome/);

const agenda = listAgenda(snapshot, broker, '2026-12-16', '2026-12-16');
assert.equal(agenda.fuso, 'America/Sao_Paulo');
assert.equal(agenda.total, 4);
assert.equal(agenda.itens[0].codigoImovel, 'AP-302', 'use the property on an imported visit even when the case has none');
const visits = structuredClone(snapshot);
visits.records.find(r => r.id === first.id).data.propertyId = 'property';
visits.records.push({ id:'alternate', kind:'properties', data:{ assignedTo: broker.brokerId, code:'CA-401' } });
visits.records.push({ id:'private', kind:'properties', data:{ assignedTo: second.brokerId, code:'CA-999' } });
visits.records.push({ id:'invalid', kind:'properties', data:{ assignedTo: broker.brokerId, code:'55119999999' } });
for (const [propertyId, code] of [['alternate', 'CA-401'], ['private', undefined], ['invalid', undefined], ['missing', undefined], ['', undefined]]) {
  visits.records.find(r => r.id === 'start').data.propertyId = propertyId;
  assert.equal(listAgenda(visits, broker, '2026-12-16', '2026-12-16').itens[0].codigoImovel, code);
}
assert.deepEqual(Array.from(agenda.itens, item => item.horario), [
  '2026-12-16T00:00', '2026-12-16T05:00', '2026-12-16T09:00', '2026-12-16T23:59',
]);
assert.throws(() => listAgenda(snapshot, broker, '2026-02-29', '2026-03-02'), /válida/);
assert.throws(() => listAgenda(snapshot, broker, '2026-12-01', '2027-01-01'), /31/);
assert.throws(() => listAgenda(snapshot, broker, '2026-12-16', '2026-12-15'), /31/);
assert.equal(listAgenda(snapshot, broker, '2026-12-01', '2026-12-31').total, 6);
const pending = listFollowups(snapshot, broker, now, 48);
assert.equal(pending.semReferencia, 1);
assert.equal(pending.itens[0].atendimentoId, 'fresh', 'overdue tasks before lack of contact');
assert.equal(pending.itens[0].tarefasVencidas, 2);
assert.equal(pending.itens[0].primeiraVencida, '2026-12-16T05:00');
assert.equal(pending.itens[0].semContatoNoPrazo, false, 'overdue task despite recent contact');
const stale = pending.itens.find(x => x.atendimentoId === 'ana-1');
assert.equal(stale.semContatoNoPrazo, true, '48 hours exactly, despite a recent edit');
assert.equal(stale.tarefasVencidas, 0, 'visits, cancelled tasks and another broker’s reminders are excluded');
assert.equal(stale.ultimoContato, '2026-12-14T10:00');
const never = pending.itens.find(x => x.atendimentoId === 'ana-2');
assert.equal(never.ultimoContato, null);
assert.match(never.referencia, /Abertura/);
assert.throws(() => listFollowups(snapshot, broker, now, 0), /horas/);
assert.throws(() => listFollowups(snapshot, broker, now, 721), /horas/);
assert.doesNotMatch(JSON.stringify([search, agenda, pending]), /broker-A|tenant-A|ANA DE OUTRA|outra carteira|@|5511|91234|PRIVADO|INTERNA|shared|unassigned|closed/);
assert.equal(JSON.stringify(snapshot), before);
for (let i = 0; i < 25; i++) {
  const added = open('m-' + i, 'Marina ' + i);
  task('t-' + i, added.id, '2026-12-16T10:00:00Z');
}
for (const page of [findCases(state, broker, 'Marina'), listAgenda(state, broker, '2026-12-16', '2026-12-16'), listFollowups(state, broker, now, 48)]) {
  assert.equal(page.itens.length, 20);
  assert(page.total >= 25);
}
console.log('PASS Muse queries: scoped agenda, São Paulo dates, disambiguation, stale contacts and redaction.');
