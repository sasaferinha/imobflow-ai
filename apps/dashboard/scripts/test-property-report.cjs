// Synthetic records and server-rendered markup only. Never call production.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
let hooks = React;
class FixtureDate extends Date {
  static now() { return Date.parse('2026-12-12T16:00:00Z'); }
}

const root = path.resolve(__dirname, '..');
const browser = { document: {}, print: () => assert.fail('Never print the dashboard') };
const modules = new Map();
function load(name) {
  const file = path.resolve(root, name.match(/\.tsx?$/) ? name : name + '.ts');
  if (modules.has(file)) return modules.get(file);
  const module = { exports: {} };
  modules.set(file, module.exports);
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  vm.runInNewContext(source, {
    module, exports: module.exports, structuredClone, crypto, Date: FixtureDate, Intl, URL, console, window: browser,
    fetch: () => assert.fail('No network in property report'),
    require(id) {
      if (id === 'react') return { useState: (...args) => hooks.useState(...args), useRef: (...args) => hooks.useRef(...args), useEffect: (...args) => hooks.useEffect(...args) };
      if (id === 'react/jsx-runtime') return require(id);
      if (id.endsWith('.css')) return { default: new Proxy({}, { get: (_, key) => String(key) }) };
      if (id === './property-feedback-panel') return { default: () => null };
      assert(id.startsWith('@/') || id.startsWith('.'), id);
      return load(id.startsWith('@/') ? id.slice(2) : path.resolve(path.dirname(file), id));
    },
  }, { filename: file });
  return module.exports;
}
const { emptyState, createDemoState, applyCommand, visibleState } = load('lib/evolution/model');
const { propertyReport, propertyVisitOptions, conflictingVisit } = load('lib/evolution/property-report');
const { printPropertyReport } = load('lib/evolution/property-print');
const { PropertyVisitStartPanel } = load('app/evolution/property-workflows.tsx');
const owner = { companyId: 'company', brokerId: 'owner', role: 'owner', name: 'Gestor' };
const broker = { ...owner, brokerId: 'a', role: 'broker', name: 'A' };
const state = emptyState(owner.companyId);
state.members = [owner, broker, { ...broker, brokerId: 'b', name: 'B' }].map(actor => ({ id: actor.brokerId, role: actor.role, name: actor.name }));
const add = (kind, id, data, legacy) => {
  const record = { id, kind, data: { assignedTo: 'a', ...data }, createdBy: 'a', legacy };
  state.records.push(record);
  return record;
};
const propertyId = 'p1';
const property = add('properties', propertyId, { code: 'IMO-1042', name: 'Casa', purpose: 'Venda', status: 'Disponível', ownerId: 'landlord', notes: 'PRIVATE_PROPERTY' }, { access: 'shared', assignedTo: 'b' });
add('properties', 'p2', {}, { access: 'owner' });
add('people', 'landlord', { name: 'PRIVATE_LANDLORD' });
add('cases', 'capture', { personId: 'landlord', journey: 'Captação', propertyId });
const customer = (id, assignedTo = 'a', linked = '') => {
  const legacy = { access: 'assigned', assignedTo };
  add('people', id, { name: assignedTo === 'a' ? 'Ana' : 'PRIVATE_CLIENT', phone: 'PRIVATE_PHONE', notes: 'PRIVATE_PERSON', assignedTo }, legacy);
  add('leads', 'lead-' + id, { personId: id, propertyId: linked, assignedTo, notes: 'PRIVATE_LEAD' }, legacy);
  return add('cases', 'case-' + id, { name: 'Negociação', journey: 'Negociação', status: 'Aberto', purpose: 'Venda',
    personId: id, leadId: 'lead-' + id, assignedTo, notes: 'PRIVATE_CASE' }, legacy);
};
const first = customer('first', 'a', propertyId);
first.data.propertyId = propertyId;
add('cases', 'extra', { ...first.data }).manualNegotiation = true;
customer('second');
customer('third');
customer('other', 'b', propertyId);
customer('unrelated');
customer('cancelled');
const visit = (id, caseId, status, data = {}, legacy) => add('tasks', id, {
  caseId, type: 'Visita', status, propertyId, dueAt: '2026-12-04T13:00:00Z', ...data,
}, legacy);
visit('visit-1', first.id, 'Realizada', { visitPersonId: 'first', visitStartedAt: '2026-12-05T01:15:00Z',
  visitEndedAt: '2026-12-05T02:00:00Z', notes: 'Procurou varanda', clientFeedback: 'Gostou <script>', reason: 'Gostou <script>' });
visit('visit-2', 'extra', 'Realizada', { dueAt: '2026-12-01T12:00:00Z', notes: 'Retorno' });
visit('visit-3', 'case-second', 'Realizada', { dueAt: 'invalid', reason: 'Segunda pessoa com mesmo nome' });
visit('scheduled', first.id, 'Confirmada');
visit('pending', first.id, 'Pendente');
visit('live', first.id, 'Confirmada', { visitStartedAt: '2026-12-04T13:00:00Z' });
visit('cancel', 'case-cancelled', 'Cancelada');
visit('absent', 'case-cancelled', 'Ausência');
visit('other-visit', 'case-other', 'Realizada', { notes: 'PRIVATE_OTHER' }, { access: 'assigned', assignedTo: 'a' });
visit('wrong-person', first.id, 'Realizada', { visitPersonId: 'other', notes: 'PRIVATE_MISMATCH' });
visit('different-property', first.id, 'Realizada', { propertyId: 'p2', notes: 'PRIVATE_OTHER_PROPERTY' });
visit('not-visit', first.id, 'Realizada', { type: 'Tarefa', notes: 'PRIVATE_TASK' });
visit('orphan', 'not-found', 'Realizada', { notes: 'PRIVATE_ORPHAN' });
visit('capture-visit', 'capture', 'Realizada', { notes: 'PRIVATE_CAPTURE' });
add('proposals', 'proposal', { propertyId, caseId: 'case-third', status: 'Enviada', conditions: 'PRIVATE_TERMS' });
add('proposals', 'rejected', { propertyId, caseId: first.id, status: 'Recusada' });
add('proposals', 'draft', { propertyId, caseId: 'case-unrelated', status: 'Rascunho' });
add('proposals', 'different', { propertyId: 'p2', caseId: 'case-unrelated', status: 'Aceita' });
add('proposals', 'hidden', { propertyId, caseId: 'case-other', status: 'Aceita' });
const snapshot = JSON.stringify(state);
const report = propertyReport(state, broker, propertyId);
assert.equal(report.interested, 3, 'Each person counts once, even across negotiations. Names are not IDs.');
assert.equal(report.completed, 3);
assert.equal(report.scheduled, 2);
assert.equal(report.ongoing, 1);
assert.equal(report.cancelled, 1);
assert.equal(report.absent, 1);
assert.equal(report.proposals, 2);
assert.equal(report.visits.length, 8);
assert.equal(conflictingVisit(report.visits, 'first', Date.parse('2026-12-05T01:15:33Z'), '').id, 'visit-1');
assert.equal(conflictingVisit(report.visits, 'first', Date.parse('2026-12-01T12:00:00Z'), '').id, 'visit-2', 'same client across negotiations');
assert.equal(conflictingVisit(report.visits, 'second', Date.parse('2026-12-01T12:00:00Z'), ''), undefined, 'same name is not the same client');
assert.equal(conflictingVisit(report.visits, 'cancelled', Date.parse('2026-12-04T13:00:00Z'), ''), undefined);
const options = propertyVisitOptions(state, broker, propertyId);
assert.equal(options.cases.some(row => row.personId === 'other' || row.personId === 'landlord'), false);
assert.equal(new Set(options.cases.map(row => row.label)).size, options.cases.length, 'namesakes and multiple negotiations of one customer must be distinguishable');
assert.equal(options.cases.find(row => row.id === first.id).label, 'Ref. ' + first.id.slice(-8) + ' · Ana · Negociação');
assert.equal(options.cases.find(row => row.id === 'extra').label, 'Ref. extra · Ana · Negociação');
const visitChoices = structuredClone(state);
const choice = id => visitChoices.records.find(row => row.id === id);
choice('case-second').data.purpose = 'Aluguel';
choice('case-third').data.purpose = 'Aluguel';
choice('different').data.status = 'Recusada';
choice('case-unrelated').data.name = 'Proposta em análise';
choice('case-cancelled').data.propertyId = 'p2';
const visibleChoices = propertyVisitOptions(visitChoices, broker, propertyId);
assert.equal(visibleChoices.cases.find(row => row.id === 'case-unrelated').label, 'Ana · Proposta em análise');
assert.equal(visibleChoices.cases.find(row => row.id === 'case-cancelled').label, 'Ana · Negociação', 'the existing other-property suffix already distinguishes this option');
assert.equal(visibleChoices.contacts.length, 3);
for (const item of visibleChoices.contacts) {
  assert.equal(item.name, 'Ana', 'the confirmation still uses the client name alone');
  assert.equal(item.label, 'Ref. ' + item.id.slice(-8) + ' · Ana · Criar atendimento');
}
const distinctContacts = structuredClone(visitChoices);
distinctContacts.records.find(row => row.id === 'second').data.name = 'Beatriz';
assert.equal(propertyVisitOptions(distinctContacts, broker, propertyId).contacts.find(row => row.id === 'case-second').label,
  'Criar atendimento · Beatriz', 'unique labels keep their original presentation');
assert.doesNotMatch(JSON.stringify(visibleChoices), /PRIVATE_/);
choice('case-first').id = '00000000-0000-4000-8000-100012345678';
choice('extra').id = '00000000-0000-4000-8000-200012345678';
const tied = records => propertyVisitOptions({ ...visitChoices, records }, broker, propertyId).cases.filter(row => row.personId === 'first');
const original = tied(visitChoices.records);
assert.equal(original.length, 2);
assert.notEqual(original[0].label, original[1].label, 'a shared ID suffix still gives unique options');
assert.deepEqual(tied(visitChoices.records.slice().reverse()).reverse(), original, 'references remain stable across ordering changes');
assert.equal(propertyVisitOptions(state, { ...broker, role: 'owner' }, propertyId).cases.length, 0);
assert.equal(propertyVisitOptions(state, broker, 'p2').cases.length, 0);
assert.equal(report.visits[0].id, 'visit-1');
assert.equal(report.visits[0].observations.length, 2);
assert.equal(report.visits.at(-1).dueAt, null);
assert.doesNotMatch(JSON.stringify(report), /PRIVATE_/);
assert.deepEqual(propertyReport(visibleState(state, broker), broker, propertyId), report);
assert.equal(propertyReport(state, owner, propertyId).completed, 4);
assert.equal(propertyReport(state, owner, propertyId).interested, 4);
assert.equal(propertyReport(state, owner, propertyId).proposals, 3);
assert.equal(propertyReport(state, broker, 'p2'), null);
assert.equal(propertyReport(state, owner, 'missing'), null);
for (const actor of [{ ...broker, role: 'owner' }, { ...broker, companyId: 'foreign' }, { ...owner, brokerId: 'removed' }]) {
  assert.equal(propertyReport(state, actor, propertyId), null);
}
assert.equal(JSON.stringify(state), snapshot);
const render = (state, actor = broker) => renderToStaticMarkup(React.createElement(PropertyVisitStartPanel, {
  state, actor, record: state.records.find(item => item.id === propertyId), busy: false, execute: () => assert.fail('No writes on render'), onSelect: () => {},
}));
const html = render(state);
assert.match(html, /value="extra">Ref\. extra · Ana · Negociação<\/option>/);
assert.match(render(visitChoices), /value="create:case-second">Ref\. e-second · Ana · Criar atendimento<\/option>/);
for (const status of ['Vendido','Alugado']) {
  const closed = structuredClone(state);
  closed.records.find(item => item.id === propertyId).data.status = status;
  const summary = render(closed);
  assert.match(summary, /Relatório do imóvel/);
  assert.match(summary, /Histórico de visitas/);
  assert.doesNotMatch(summary, /Iniciar visita|registre o início da visita/);
}
assert.match(html, /Relatório do imóvel/);
assert.match(html, /Visita em andamento/);
assert.doesNotMatch(html, /\bundefined\b/);
assert.match(html, /Histórico de visitas \(8\)/);
assert.match(html, /04\/12\/2026, 22:15/);
assert.match(html, /04\/12\/2026, 23:00/);
assert.match(html, /Horário não informado/);
assert.match(html, /Gostou &lt;script&gt;/);
assert.match(html, /Abrir visita/);
assert.match(html, /Imprimir ou salvar PDF para o proprietário/);
assert.match(html, /Iniciar visita/);
assert.match(html, /Visita já realizada/);
assert.doesNotMatch(html, /PRIVATE_|Invalid Date/);
assert.equal(render(state, { ...owner, companyId: 'foreign' }), '');
const empty = { ...state, records: [property] };
assert.equal(propertyReport(empty, broker, propertyId).interested, 0);
assert.match(render(empty), /Nenhuma visita registrada/);

const element = tag => ({
  tag, children: [], appendChild(child) { this.children.push(child); },
  set innerHTML(value) { assert.fail('Unsafe HTML: ' + value); },
});
const doc = { body: element('body'), head: element('head'), documentElement: {}, createElement: element };
let printed = 0, closed = false;
const popup = { document: doc, opener: browser, print() { printed++; }, close() { closed = true; } };
browser.open = (url, target) => {
  assert.equal(url, 'about:blank'); assert.equal(target, '_blank'); return popup;
};
// Even passing the full internal object cannot put visits or CRM details in the owner's copy.
assert.equal(printPropertyReport(report), true);
assert.equal(popup.opener, null);
assert.equal(printed, 1);
assert.match(doc.title, /IMO-1042/);
const page = JSON.stringify(doc);
assert.match(page, /carteira consultada/);
assert.match(page, /Visitas realizadas/);
assert.doesNotMatch(page, /PRIVATE_|script|Ana|visit-1|case-first|varanda|Retorno|22:15|2026-12-05/);
const totals = doc.body.children.find(item => item.tag === 'dl').children.map(item => item.children[1].textContent);
assert.deepEqual(totals, ['3', '3', '2', '1', '1', '1', '2']);
for (const code of ['', '<script>1', 'Rua Dois 23', '11999994444', 'cliente@dominio.com', 'ANA']) {
  assert.equal(printPropertyReport({ ...report, code }), false);
}
assert.equal(printed, 1);
popup.print = () => { throw Error('Unavailable in browser'); };
assert.equal(printPropertyReport(report), false); assert.equal(closed, true);
for (const unavailable of [null, browser, { ...popup, document: browser.document }, { closed: true }]) {
  browser.open = () => unavailable;
  assert.equal(printPropertyReport(report), false);
}
console.log('PASS print preview simulation: standalone document, totals only, blocked pop-up, parent isolation and print failure.');

const now = '2026-12-12T16:00:00Z', caseId = 'demo-case-1', homeId = 'demo-property-1';
let demo = createDemoState(owner.companyId, owner.brokerId, now);
demo.records.find(record => record.id === 'demo-task-1').data.dueAt = '2026-12-11T15:00:00Z';
const register = data => ({ type: 'register', caseId, action: 'visit', data, requestId: crypto.randomUUID() });
const done = register({ taskId: 'demo-task-1', notes: 'Visita confirmada' });
demo = applyCommand(demo, owner, done, now);
const confirmed = propertyReport(demo, owner, homeId);
assert.equal(confirmed.completed, 1);
assert.equal(confirmed.scheduled, 0);
assert.equal(confirmed.visits.length, 1, 'Confirming an appointment reuses its task');
assert.equal(confirmed.visits[0].observations[0], 'Visita confirmada');
const past = { propertyId: homeId, occurredAt: '2026-12-10T14:00', notes: 'Sem agendamento' };
demo = applyCommand(demo, owner, register(past), now);
assert.equal(propertyReport(demo, owner, homeId).completed, 2);
assert.equal(propertyReport(demo, owner, homeId).interested, 1);
assert.throws(() => applyCommand(demo, owner, register(past), now), /Já existe uma visita/);
const appointmentState = createDemoState(owner.companyId, owner.brokerId, now);
const booked = appointmentState.records.find(item => item.id === 'demo-task-1');
booked.data.dueAt = now;
const start = target => ({ type:'visit-start', caseId:target, propertyId:homeId, requestId:crypto.randomUUID() });
const sameMinute = '2026-12-12T16:00:53Z';
assert.throws(() => applyCommand(appointmentState, owner, start(caseId), sameMinute), /Abra o agendamento/);
const duplicated = { type:'save', kind:'tasks', data:{ ...booked.data, dueAt:sameMinute } };
assert.throws(() => applyCommand(appointmentState, owner, duplicated, now), /Já existe uma visita/);
const otherCase = { ...booked, id:'same-customer', kind:'cases', data:{...appointmentState.records.find(row => row.id === caseId).data} };
appointmentState.records.push(otherCase);
assert.throws(() => applyCommand(appointmentState, owner, start(otherCase.id), sameMinute), /Abra o agendamento/);
const differentTime = '2026-12-12T16:10:02Z';
const progress = action => ({ type:'visit-progress', id:booked.id, action });
const inProgress = applyCommand(appointmentState, owner, progress('start'), differentTime);
assert.throws(() => applyCommand(inProgress, owner, start(otherCase.id), '2026-12-12T16:13:00Z'), /em andamento/);
assert.throws(() => applyCommand(inProgress, owner, register({propertyId:homeId,occurredAt:'2026-12-12T16:12:50Z'}), '2026-12-12T16:13:00Z'), /em andamento/);
const earlierDay = applyCommand(inProgress, owner, register(past), '2026-12-12T16:13:00Z');
assert.equal(propertyReport(earlierDay,owner,homeId).completed,1,'a different historical visit remains allowed');
assert.equal(propertyReport(earlierDay,owner,homeId).ongoing,1);
const completed = applyCommand(inProgress, owner, progress('finish'), '2026-12-12T16:25:00Z');
for (const occurredAt of ['2026-12-12T16:00:40Z','2026-12-12T16:10:50Z']) {
  assert.throws(() => applyCommand(completed, owner, { ...register({ propertyId:homeId, occurredAt }), caseId:otherCase.id },
    '2026-12-12T18:00:00Z'), /Já existe uma visita realizada/);
}
for (const status of ['Cancelada','Ausência']) {
  const free = structuredClone(appointmentState);
  free.records.find(item => item.id === booked.id).data.status = status;
  assert.equal(propertyReport(applyCommand(free, owner, start(caseId), sameMinute), owner, homeId).ongoing,1);
}
const namesakes = structuredClone(appointmentState);
namesakes.records.find(row => row.id === 'demo-person-3').data.name = namesakes.records.find(row => row.id === 'demo-person-1').data.name;
assert.equal(propertyReport(applyCommand(namesakes, owner, start('demo-case-3'), sameMinute), owner, homeId).ongoing,1);
console.log('PASS visit model: matching scheduled/actual minutes, generic task save, other cases, homonyms and released slots.');
console.log('PASS property report: portfolio, explicit links, unique people, visits, proposals, private notes, Brasília dates, SSR and post-visit registration.');

// Execute the actual controls with in-memory hooks and the same model used by
// the conversation. State changes only after a successful command.
const nodes = tree => tree?.props ? [tree, ...[tree.props.children].flat(Infinity).flatMap(nodes)] : [];
const find = (tree, type) => nodes(tree).find(node => node.type === type).props;
const button = (tree, label) => nodes(tree).find(node => node.type === 'button' && node.props.children === label).props;
const change = (props, value) => props.onChange({ target: { value } });
const event = { preventDefault() {} };
const enter = (tree, date, time) => {
  const [day, hour] = nodes(tree).filter(node => node.type === 'input');
  change(day.props, date); change(hour.props, time);
};
function interactivePanel() {
  let current = createDemoState(owner.companyId, owner.brokerId, now);
  const task = current.records.find(item => item.id === 'demo-task-1');
  task.data.dueAt = '2026-12-11T14:30:00Z';
  task.data.notes = 'Anotação da conversa';
  const commands = [];
  const opened = [];
  let fail = false;
  const execute = async command => {
    commands.push(command);
    if (fail) { fail = false; return false; }
    current = applyCommand(current, owner, command, now);
    return true;
  };
  const slots = new Map();
  function renderFunction(fn, props, key) {
    if (!slots.has(key)) slots.set(key, []);
    const values = slots.get(key);
    let index = 0;
    hooks = {
      useState(initial) {
        const slot = index++;
        if (!(slot in values)) values[slot] = typeof initial === 'function' ? initial() : initial;
        return [values[slot], value => { values[slot] = value; }];
      },
      useRef(initial) { return values[index++] ||= { current: initial }; },
      useEffect() {},
    };
    return fn(props);
  }
  const panel = () => renderFunction(PropertyVisitStartPanel, { state: current, actor: owner, busy: false,
    record: current.records.find(item => item.id === homeId), execute, onSelect: id => opened.push(id) }, 'panel');
  const pastForm = () => {
    const node = nodes(panel()).find(row => row.type?.name === 'PastVisitForm');
    return renderFunction(node.type, node.props, node.key);
  };
  button(panel(), 'Visita já realizada').onClick();
  return { panel, pastForm, commands, opened, failNext: () => { fail = true; }, state: () => current };
}
(async () => {
  const appointment = interactivePanel();
  appointment.state().records.find(item => item.id === 'demo-task-1').data.dueAt = '2026-12-12T16:00:35Z';
  button(appointment.panel(), 'Iniciar agora').onClick();
  change(find(appointment.panel(), 'select'), caseId);
  button(appointment.panel(), 'Abrir agendamento').onClick();
  assert.deepEqual(appointment.opened, ['demo-task-1']);
  await find(appointment.panel(), 'form').onSubmit(event);
  assert.equal(appointment.commands.length, 0, 'the property panel must reuse this minute’s appointment');
  const ui = interactivePanel();
  change(find(ui.panel(), 'select'), caseId);
  change(find(ui.pastForm(), 'select'), 'manual');
  enter(ui.pastForm(), '2026-12-11', '11:30');
  assert.equal(button(ui.pastForm(), 'Usar agendamento').disabled, false);
  assert.equal(button(ui.pastForm(), 'Registrar visita realizada').disabled, true);
  await find(ui.pastForm(), 'form').onSubmit(event);
  assert.equal(ui.commands.length, 0, 'cannot insert over an appointment booked in the conversation');
  button(ui.pastForm(), 'Usar agendamento').onClick();
  change(find(ui.pastForm(), 'textarea'), 'Cliente gostou da cozinha');
  const form = find(ui.pastForm(), 'form');
  await Promise.all([form.onSubmit(event), form.onSubmit(event)]);
  assert.equal(ui.commands.length, 1, 'double tap submits once');
  assert.equal(ui.commands[0].action, 'visit');
  assert.equal(ui.commands[0].data.taskId, 'demo-task-1');
  assert.equal(ui.commands[0].data.occurredAt, undefined);
  assert.equal(ui.commands[0].data.notes, 'Anotação da conversa\nCliente gostou da cozinha');
  assert.equal(propertyReport(ui.state(), owner, homeId).completed, 1);

  const linked = interactivePanel();
  change(find(linked.panel(), 'select'), 'demo-case-3');
  enter(linked.pastForm(), '2026-12-11', '10:30');
  await find(linked.pastForm(), 'form').onSubmit(event);
  assert.equal(linked.commands.length, 0, 'never replace an existing property link silently');
  assert.equal(linked.state().records.find(row => row.id === 'demo-case-3').data.propertyId, 'demo-property-3');
  assert.ok(propertyVisitOptions(linked.state(), owner, homeId).contacts.some(row => row.id === 'demo-case-3'),
    'a separate negotiation can preserve the original link');

  const fresh = interactivePanel();
  change(find(fresh.panel(), 'select'), 'create:demo-case-2');
  const originalCase = JSON.stringify(fresh.state().records.find(row => row.id === 'demo-case-2'));
  const create = button(fresh.panel(), 'Criar atendimento');
  create.onClick();
  await new Promise(resolve => setImmediate(resolve));
  const created = fresh.commands[0];
  assert.equal(created.action, 'new_negotiation');
  assert.equal(created.data.propertyId, homeId);
  assert.equal(find(fresh.panel(), 'select').value, created.requestId);
  assert.equal(JSON.stringify(fresh.state().records.find(row => row.id === 'demo-case-2')), originalCase);
  assert.ok(!propertyVisitOptions(fresh.state(), owner, homeId).contacts.some(row => row.id === 'demo-case-2'));
  enter(fresh.pastForm(), '2026-12-13', '16:30');
  await find(fresh.pastForm(), 'form').onSubmit(event);
  assert.equal(fresh.commands.length, 1, 'future visit is blocked');
  enter(fresh.pastForm(), '2026-12-10', '14:30');
  fresh.failNext();
  await find(fresh.pastForm(), 'form').onSubmit(event);
  await find(fresh.pastForm(), 'form').onSubmit(event);
  assert.equal(fresh.commands[1].requestId, fresh.commands[2].requestId, 'same request after an unconfirmed result');
  const pastVisit = fresh.commands[2];
  assert.equal(pastVisit.caseId, created.requestId);
  assert.equal(pastVisit.data.occurredAt, '2026-12-10T14:30');
  assert.equal(pastVisit.data.propertyId, homeId);
  const report = propertyReport(fresh.state(), owner, homeId);
  assert.equal(report.completed, 1);
  assert.equal(report.visits.find(row => row.caseId === created.requestId).dueAt, '2026-12-10T17:30:00.000Z');
  console.log('PASS property visit controls: reuse conversation appointment, preserve notes, prevent duplicates, create linked negotiation and retry safely.');
})().catch(error => { console.error(error); process.exitCode = 1; });
