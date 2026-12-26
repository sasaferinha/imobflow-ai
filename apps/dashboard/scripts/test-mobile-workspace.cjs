const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const cache=new Map();
function load(file){
  const full=path.resolve(__dirname,'../lib/evolution',file.endsWith('.ts')?file:file+'.ts');if(cache.has(full))return cache.get(full);
  const mod={exports:{}};cache.set(full,mod.exports);
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(full,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module:mod,exports:mod.exports,require:name=>load(path.resolve(path.dirname(full),name)),crypto:require('node:crypto').webcrypto,structuredClone,URL,Date,Error,console,process});return mod.exports;
}
const m=load('model'),{mobileWorkspace}=load('mobile-workspace');
const owner={companyId:'test',brokerId:'owner',role:'owner',name:'Owner'},broker={...owner,brokerId:'broker',role:'broker',name:'Broker'};
const state=m.emptyState('test');state.members=[{id:'owner',role:'owner',name:'Owner',specialization:'Ambos'},{id:'broker',role:'broker',name:'Broker',specialization:'Ambos',permissions:{cases:{readOthers:true,editOthers:false}}}];
const record=(id,kind,data)=>({id,kind,data,createdBy:'owner',createdAt:'2026-10-01T10:00:00Z',updatedAt:'2026-10-01T10:00:00Z'});
state.records=[
  record('case-owner','cases',{name:'Owner client',assignedTo:'owner',journey:'Negociação',stage:'Lead',status:'Aberto',purpose:'Venda'}),
  record('case-broker','cases',{name:'Broker client',assignedTo:'broker',journey:'Negociação',stage:'Atendimento',status:'Aberto',purpose:'Venda'}),
  record('capture-broker','cases',{assignedTo:'broker',journey:'Captação',stage:'Avaliação',status:'Aberto'}),
  record('visit-owner','tasks',{caseId:'case-owner',assignedTo:'owner',type:'Visita',status:'Confirmada',dueAt:'2026-11-08T13:00:00Z'}),
  record('visit-broker','tasks',{caseId:'case-broker',assignedTo:'broker',type:'Visita',status:'Confirmada',visitStartedAt:'2026-11-08T12:00:00Z',dueAt:'2026-11-08T16:00:00Z'}),
  record('visit-later','tasks',{caseId:'case-broker',assignedTo:'broker',type:'Visita',status:'Pendente',dueAt:'2026-11-08T14:00:00Z'}),
  record('visit-finished','tasks',{caseId:'case-broker',assignedTo:'broker',type:'Visita',status:'Realizada',visitEndedAt:'2026-11-07T12:00:00Z',dueAt:'2026-11-07T11:00:00Z'}),
  record('overdue-task','tasks',{caseId:'case-broker',assignedTo:'broker',type:'Tarefa',status:'Pendente',dueAt:'2026-11-07T10:00:00Z'}),
  record('won','cases',{assignedTo:'broker',journey:'Negociação',stage:'Negociado',status:'Ganho',purpose:'Venda'})
];
const before=JSON.stringify(state),now='2026-11-08T13:00:00Z';
const personal=mobileWorkspace(state,broker,'owner',now);
assert.deepEqual(Array.from(personal.open,row=>row.id),['case-broker'],'broker filter cannot be replaced even with readOthers access');
assert.deepEqual(Array.from(personal.activeVisits,row=>row.id),['visit-broker','visit-later'],'ongoing visit first');
assert.equal(personal.completedVisits.length,1);assert.equal(personal.pending[0].id,'overdue-task');assert.equal(personal.won,1);
assert.equal(personal.stages.find(group=>group.stage==='Atendimento').records.length,1);
assert.equal(mobileWorkspace(state,owner,'',now).open.length,2,'owner sees team');
assert.equal(mobileWorkspace(state,owner,'broker',now).open.length,1,'owner can select broker');
assert.equal(mobileWorkspace({...state,companyId:'foreign'},broker,'',now).open.length,0,'foreign company denied');
assert.equal(JSON.stringify(state),before,'view never writes records or advances stages');
const scheduled = (id, dueAt, extra = {}) => record(id, 'tasks', {
  name: id, caseId: 'case-broker', assignedTo: 'broker', type: 'Tarefa', status: 'Pendente', dueAt, ...extra,
});
const agenda = { ...state, records: [...state.records,
  scheduled('last-minute', '2026-11-09T02:59:59Z'),
  scheduled('tomorrow', '2026-11-09T03:00:00Z'),
  scheduled('next-week', '2026-11-15T18:00:00Z', { type: 'Compromisso', status: 'Confirmada' }),
  scheduled('appointment', '2026-11-08T15:00:00-03:00', { type: 'Compromisso', status: 'Confirmada' }),
  scheduled('right-now', now),
  scheduled('late', '2026-11-08T12:59:59Z'),
  scheduled('invalid', 'invalid'),
  scheduled('cancelled', now, { status: 'Cancelada' }),
  scheduled('finished', now, { status: 'Realizada' }),
  scheduled('other', now, { caseId: 'case-owner', assignedTo: 'owner' }),
  scheduled('another-assignee', now, { assignedTo: 'owner' }),
] };
const ids = rows => Array.from(rows, row => row.id);
const day = mobileWorkspace(agenda, broker, 'owner', now);
assert.deepEqual(ids(day.pending), ['overdue-task', 'late']);
assert.deepEqual(ids(day.laterToday), ['right-now', 'appointment', 'last-minute'], 'Brasília day, sorted, no visits or other brokers');
assert.deepEqual(ids(day.futureTasks), ['tomorrow', 'next-week']);
assert.deepEqual(ids(mobileWorkspace(agenda, owner, 'broker', now).laterToday), ids(day.laterToday));
assert.deepEqual(ids(mobileWorkspace({ ...agenda, companyId: 'other' }, broker, '', now).laterToday), []);
const midnight = mobileWorkspace(agenda, broker, '', '2026-11-09T03:00:00Z');
assert.deepEqual(ids(midnight.laterToday), ['tomorrow']);
assert.deepEqual(ids(midnight.futureTasks), ['next-week']);
assert.deepEqual(ids(midnight.pending), [...ids(day.pending), ...ids(day.laterToday)]);

const visit = (id, dueAt, extra = {}) => scheduled(id, dueAt, { type: 'Visita', ...extra });
const appointments = [
  visit('late-visit', '2026-11-07T12:00:00Z', { status: 'Confirmada' }),
  visit('no-date', 'invalid'),
  visit('tomorrow-visit', '2026-11-09T00:00:00-03:00'),
  visit('visit-now', now),
  visit('missed', now, { status: 'Ausência' }),
  visit('cancelled-visit', now, { status: 'Cancelada' }),
  visit('ended-visit', now, { visitEndedAt: '2026-11-08T12:55:00Z' }),
];
const dayWithVisits = { ...agenda, records: [...agenda.records, ...appointments] };
const schedule = mobileWorkspace(dayWithVisits, broker, 'owner', now);
assert.deepEqual(ids(schedule.ongoingVisits), ['visit-broker']);
assert.deepEqual(ids(schedule.upcomingVisits), ['visit-now', 'visit-later', 'tomorrow-visit']);
assert.deepEqual(ids(schedule.overdueVisits), ['late-visit']);
assert.deepEqual(ids(schedule.undatedVisits), ['no-date']);
assert.deepEqual(ids(schedule.activeVisits), ['visit-broker', 'visit-now', 'visit-later', 'tomorrow-visit', 'late-visit', 'no-date']);
assert.deepEqual(ids(schedule.futureTasks), ['tomorrow', 'next-week']);
const afterLastVisit = mobileWorkspace(dayWithVisits, broker, '', '2026-11-09T03:00:01Z');
assert.deepEqual(ids(afterLastVisit.upcomingVisits), []);
assert.deepEqual(ids(afterLastVisit.ongoingVisits), ['visit-broker'], 'a visit already started stays open after its due time');
assert.deepEqual(ids(afterLastVisit.overdueVisits), ['late-visit', 'visit-now', 'visit-later', 'tomorrow-visit']);
assert.deepEqual(ids(mobileWorkspace({ ...dayWithVisits, companyId: 'other' }, broker, '', now).activeVisits), []);

// A team member may visit or call for a negotiation owned by a different broker.
const shared = { ...state, records: [
  state.records[0],
  record('case-broker', 'cases', { ...state.records[1].data, personId: 'client' }),
  record('client', 'people', { name: 'Synthetic client', assignedTo: 'broker' }),
  record('unit', 'properties', { name: 'Synthetic property', status: 'Disponível', purpose: 'Venda' }),
  scheduled('owner-late', '2026-11-07T11:00:00Z', { assignedTo: 'owner' }),
  scheduled('owner-today', now, { assignedTo: 'owner' }),
  scheduled('owner-later', '2026-11-09T03:00:00Z', { assignedTo: 'owner', type: 'Compromisso' }),
  visit('owner-missed-time', '2026-11-08T12:30:00Z', { assignedTo: 'owner' }),
  visit('owner-next', '2026-11-09T15:30:00Z', { assignedTo: 'owner' }),
  scheduled('delegated-to-broker', now, { caseId: 'case-owner' }),
] };
const start = { type: 'visit-start', caseId: 'case-broker', propertyId: 'unit', requestId: '64f72741-fd71-4cea-9e0f-4e429c298cf0' };
const delegated = m.applyCommand(shared, owner, start, now);
assert.equal(delegated.records.find(row => row.id === start.requestId).data.assignedTo, 'owner');
const team = mobileWorkspace(delegated, owner, '', now);
const own = mobileWorkspace(delegated, owner, 'owner', now);
const teammate = mobileWorkspace(delegated, owner, 'broker', now);
assert.deepEqual(ids(team.ongoingVisits), [start.requestId]);
assert.deepEqual(ids(own.ongoingVisits), [start.requestId], 'the owner sees the visit they started on a broker negotiation');
assert.deepEqual(ids(own.overdueVisits), ['owner-missed-time']);
assert.deepEqual(ids(own.upcomingVisits), ['owner-next']);
assert.deepEqual(ids(own.pending), ['owner-late']);
assert.deepEqual(ids(own.laterToday), ['owner-today']);
assert.deepEqual(ids(own.futureTasks), ['owner-later']);
assert.deepEqual(ids(own.open), ['case-owner']);
assert.deepEqual(ids(own.stages.find(stage => stage.stage === 'Atendimento').records), []);
assert.deepEqual(ids(teammate.open), ['case-broker']);
assert.deepEqual(ids(teammate.stages.find(stage => stage.stage === 'Atendimento').records), ['case-broker']);
assert.deepEqual(ids(teammate.laterToday), ['delegated-to-broker']);
for (const key of ['activeVisits', 'pending', 'futureTasks']) assert.deepEqual(ids(teammate[key]), []);
const rollover = mobileWorkspace(delegated, owner, 'owner', '2026-11-09T03:00:00Z');
assert.deepEqual(ids(rollover.pending), ['owner-late', 'owner-today']);
assert.deepEqual(ids(rollover.laterToday), ['owner-later']);
assert.deepEqual(ids(rollover.futureTasks), []);
assert.deepEqual(ids(mobileWorkspace(delegated, broker, 'owner', now).laterToday), ['delegated-to-broker']);
const restricted = structuredClone(delegated);
restricted.members[1].permissions.cases.readOthers = false;
restricted.records.find(row => row.id === 'delegated-to-broker').legacy = { id: 'task', assignedTo: 'broker' };
assert.equal(m.canAccess(restricted, broker, restricted.records.find(row => row.id === 'delegated-to-broker')), true);
assert.deepEqual(ids(mobileWorkspace(restricted, broker, '', now).laterToday), [], 'task access alone cannot reveal an unreadable negotiation');

// Exercise the actual buttons and filters with a deterministic clock and no browser or network.
const react = require('react'), slots = [];
let index, selected, tick, cleanup, clock = now;
const hooks = {
  useMemo: compute => compute(),
  useEffect: effect => { cleanup ??= effect(); },
  useState(initial) {
    const slot = index++;
    if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
    return [slots[slot], next => { slots[slot] = typeof next === 'function' ? next(slots[slot]) : next; }];
  },
};
const view = { exports: {} };
const source = fs.readFileSync(path.join(__dirname, '../app/evolution/mobile-workspace.tsx'), 'utf8');
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
} }).outputText, {
  module: view, exports: view.exports,
  Date: class extends Date { constructor(value = clock) { super(value); } },
  window: { setInterval(fn) { tick = fn; return 1; }, clearInterval() { tick = undefined; } },
  document: { hidden: false, addEventListener() {}, removeEventListener() {} },
  require(id) {
    if (id === 'react') return hooks;
    if (id === 'react/jsx-runtime') return require(id);
    if (id.endsWith('.css')) return { default: {} };
    if (id === '@/lib/evolution/mobile-workspace') return { mobileWorkspace };
    throw new Error('Unexpected import: ' + id);
  },
});
const many = { ...state, records: [...state.records, scheduled('private-owner', now, { caseId: 'case-owner', assignedTo: 'owner' })] };
for (let i = 1; i <= 13; i++) {
  many.records.push(scheduled('due-' + i, now), scheduled('past-' + i, '2026-11-08T12:30:00Z'),
    record('review-' + i, 'cases', { ...state.records[1].data, name: 'Review ' + i }));
}
function render() {
  index = 0;
  return view.exports.default({ state: many, actor: owner, onSelect: id => { selected = id; } });
}
function nodes(element) {
  return [element, ...react.Children.toArray(element.props.children).filter(react.isValidElement).flatMap(nodes)];
}
const labelled = label => nodes(render()).find(node => node.props['aria-label'] === label);
const rows = label => nodes(labelled(label)).filter(node => node.type === 'button' && !node.props['aria-label']);
const select = () => nodes(render()).find(node => node.type === 'select');
select().props.onChange({ target: { value: 'broker' } });
const groups = ['Em atraso', 'Ainda hoje', 'Atendimentos a revisar'];
assert.deepEqual(groups.map(group => rows(group).length), [4, 4, 4]);
for (const [position, group] of groups.entries()) {
  const more = () => labelled('Mostrar mais em ' + group);
  more().props.onClick();
  assert.equal(rows(group).length, 12);
  more().props.onClick();
  assert.equal(more(), undefined);
  assert.equal(select().props.value, 'broker');
  if (position < 2) assert.equal(rows(groups[position + 1]).length, 4, 'other groups retain their own page sizes');
}
assert.deepEqual(groups.map(group => rows(group).length), [14, 13, 14]);
const markup = require('react-dom/server').renderToStaticMarkup(render());
assert.match(markup, /10:00 · Broker client/, 'shows the client and the Brasília time even on another device timezone');
assert.doesNotMatch(markup, /private-owner|Owner client/, 'expanding the lists keeps the selected portfolio');
rows('Ainda hoje').at(-1).props.onClick();
assert.equal(selected, 'due-13', 'expanded row opens its own task');
clock = '2026-11-08T13:01:00Z';
tick();
assert.equal(labelled('Ainda hoje'), undefined, 'due tasks move to overdue while the tab stays open');
many.records.push(...appointments, ...agenda.records.filter(row => ids(day.futureTasks).includes(row.id)));
const html = label => require('react-dom/server').renderToStaticMarkup(labelled(label));
const click = text => nodes(render()).find(node => node.type === 'button' && node.props.children === text).props.onClick();
const overview = html('Resumo de visitas');
assert.match(overview, /Visita em andamento.*Encerrar.*Próxima visita.*11:00.*Iniciar/);
assert.match(overview, /Visitas em atraso para revisar \(2\)/);
assert.doesNotMatch(overview, /late-visit|visit-now|no-date/);
rows('Resumo de visitas')[1].props.onClick();
assert.equal(selected, 'visit-later', 'the next appointment opens even with an ongoing one and overdue visits');
assert.equal(labelled('Próximos dias').type, 'details');
rows('Próximos dias')[0].props.onClick();
assert.equal(selected, 'tomorrow');
click('Ver visitas');
assert.match(html('Visitas em atraso'), /late-visit.*Revisar.*visit-now.*Revisar/);
assert.doesNotMatch(html('Próximas visitas'), /late-visit|visit-now|no-date/);
assert.equal(rows('Próximas visitas').length, 2);
rows('Visitas em atraso')[0].props.onClick();
assert.equal(selected, 'late-visit');
rows('Sem horário definido')[0].props.onClick();
assert.equal(selected, 'no-date');
click('Hoje');
many.records = many.records.filter(row => row.id !== 'visit-broker');
clock = '2026-11-09T03:00:00Z';
tick();
assert.equal(rows('Ainda hoje').length, 1);
assert.equal(rows('Próximos dias').length, 1);
rows('Resumo de visitas')[0].props.onClick();
assert.equal(selected, 'tomorrow-visit', 'overdue visits never occupy the next visit slot');
clock = '2026-11-09T03:01:00Z';
tick();
assert.match(html('Resumo de visitas'), /Nenhuma visita futura agendada.*Visitas em atraso para revisar \(4\)/);
assert.doesNotMatch(html('Resumo de visitas'), /Iniciar|Encerrar/);
cleanup();
assert.equal(tick, undefined);
console.log('PASS mobile workspace: portfolio access, visits, Brasília deadlines, filtered lists, opening tasks and clock refresh.');
