import { canAccess, CrmError, normalize, type Actor, type CrmRecord, type CrmState } from '../evolution/model';
import { CAPTURE_STAGES, NEGOTIATION_STAGES } from '../evolution/schema';

const LIMIT = 20;
export const actions = { ligar: 'Ligar para', retornar: 'Retornar para', pos_visita: 'Acompanhar visita de' };
const TIME_ZONE = 'America/Sao_Paulo';
const local = new Intl.DateTimeFormat('sv-SE', {
  timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const stages = new Set([...CAPTURE_STAGES, ...NEGOTIATION_STAGES]);
const localTime = (ms: number) => local.format(ms).replace(' ', 'T');
export const instant = (value: unknown) => typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;

function day(value: string) {
  const ms = Date.parse(value + 'T00:00:00Z');
  if (!/^\d{4}-\d\d-\d\d$/.test(value) || !Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value) {
    throw new CrmError('Informe uma data válida no formato AAAA-MM-DD.');
  }
  return ms;
}

// Imported contacts can have a phone number or email as their display name.
function displayName(person: CrmRecord) {
  const name = String(person.data.name || '').trim().replace(/\s+/g, ' ');
  if (!name || /@|https?:|www\.|[a-f0-9]{8}-[a-f0-9]{4}-/i.test(name) || name.replace(/\D/g, '').length >= 7) return 'Cliente sem nome';
  return name.slice(0, 120);
}

type ClientCase = { record: CrmRecord; person: CrmRecord; propertyCode?: string };

function visiblePropertyCode(state: CrmState, actor: Actor, property?: CrmRecord) {
  const code = property?.kind === 'properties' && canAccess(state, actor, property) ? String(property.data.code || '') : '';
  return /^[a-z0-9_-]{1,24}$/i.test(code) && code.replace(/\D/g, '').length < 7 ? code : undefined;
}

// A connector represents the individual, even if the dashboard also grants
// team-wide visibility. Never trust an old assignment on a task by itself.
export function personalAssignment(actor: Actor, record: CrmRecord) {
  return record.data.assignedTo === actor.brokerId
    ? !record.legacy?.assignedTo || record.legacy.assignedTo === actor.brokerId
    : actor.role === 'owner' && !record.data.assignedTo && !record.legacy?.assignedTo && !record.legacy?.label;
}

export function portfolio(state: CrmState, actor: Actor, caseId?: string) {
  const cases = new Map<string, ClientCase>();
  if (state.companyId !== actor.companyId || !state.members.some(m => m.id === actor.brokerId && m.role === actor.role)) return cases;
  const records = new Map(state.records.map(record => [record.id, record]));
  for (const record of state.records) {
    if (record.kind !== 'cases' || (caseId !== undefined && record.id !== caseId) || record.data.status !== 'Aberto') continue;
    const person = records.get(String(record.data.personId));
    if (!person || person.kind !== 'people' || !personalAssignment(actor, record) || !personalAssignment(actor, person)) continue;
    if (!canAccess(state, actor, record, 'write') || !canAccess(state, actor, person)) continue;
    const propertyCode = visiblePropertyCode(state, actor, records.get(String(record.data.propertyId)));
    cases.set(record.id, { record, person, propertyCode });
  }
  return cases;
}

export function getMuseCase(state: CrmState, actor: Actor, caseId: string): CrmRecord | undefined {
  return portfolio(state, actor, caseId).get(caseId)?.record;
}

export function museClientName(state: CrmState, actor: Actor, record: CrmRecord): string {
  const entry = portfolio(state, actor, record.id).get(record.id);
  if (!entry) throw new CrmError('Atendimento indisponível.', 404);
  return displayName(entry.person);
}

export function summary({ record, person, propertyCode }: ClientCase) {
  const { stage, purpose, journey } = record.data;
  return {
    atendimentoId: record.id, cliente: displayName(person),
    etapa: stages.has(String(stage)) ? stage : null,
    finalidade: purpose === 'Venda' || purpose === 'Aluguel' ? purpose : null,
    jornada: journey === 'Negociação' || journey === 'Captação' ? journey : null,
    ...(propertyCode ? { codigoImovel: propertyCode } : {}),
  };
}

export function findCases(state: CrmState, actor: Actor, query: string) {
  const term = normalize(query);
  if (typeof query !== 'string' || term.length < 2 || query.length > 120) throw new CrmError('Informe de 2 a 120 caracteres do nome do cliente.');
  const matches = [...portfolio(state, actor).values()].map(summary)
    .filter(item => item.cliente !== 'Cliente sem nome' && normalize(item.cliente).includes(term))
    .sort((a, b) => a.cliente.localeCompare(b.cliente, 'pt-BR') || a.atendimentoId.localeCompare(b.atendimentoId));
  return { total: matches.length, precisaEscolher: matches.length > 1, itens: matches.slice(0, LIMIT) };
}

export function pendingTasks(state: CrmState, actor: Actor, cases: Map<string, ClientCase>) {
  return state.records.flatMap(task => {
    if (task.kind !== 'tasks' || task.data.assignedTo !== actor.brokerId ||
      !['Pendente', 'Confirmada'].includes(String(task.data.status)) ||
      !['Visita', 'Compromisso', 'Tarefa'].includes(String(task.data.type))) return [];
    const entry = cases.get(String(task.data.caseId));
    const due = instant(task.data.dueAt);
    return entry && Number.isFinite(due) && canAccess(state, actor, task) ? [{ task, entry, due }] : [];
  }).sort((a, b) => a.due - b.due || a.task.id.localeCompare(b.task.id));
}

export function listAgenda(state: CrmState, actor: Actor, from: string, to: string) {
  const span = day(to) - day(from);
  if (span < 0 || span >= 31 * 86400000) throw new CrmError('Consulte um período de 1 a 31 dias, em ordem cronológica.');
  const agenda = pendingTasks(state, actor, portfolio(state, actor)).filter(({ due }) => {
    const date = localTime(due).slice(0, 10);
    return date >= from && date <= to;
  });
  const itens = agenda.slice(0, LIMIT).map(({ task, entry, due }) => {
    // A visit can refer to a different property than its case. Never fall back
    // to the case if the visit's property is missing, invalid or inaccessible.
    const propertyCode = task.data.type === 'Visita' || task.data.propertyId
      ? visiblePropertyCode(state, actor, state.records.find(r => r.id === task.data.propertyId))
      : entry.propertyCode;
    const item = summary({ ...entry, propertyCode });
    // Identify a known reminder without exposing a free-form task title or note.
    const action = task.data.type === 'Tarefa'
      ? Object.entries(actions).find(([, label]) => task.data.name === label + ' ' + item.cliente)?.[0]
      : undefined;
    return { ...item, horario: localTime(due), tipo: task.data.type, situacao: task.data.status,
      ...(action ? { acao: action } : {}) };
  });
  return { fuso: TIME_ZONE, de: from, ate: to, total: agenda.length, itens };
}

export function listFollowups(state: CrmState, actor: Actor, now: Date, hours: number) {
  if (!Number.isSafeInteger(hours) || hours < 1 || hours > 720 || !Number.isFinite(now.getTime())) {
    throw new CrmError('Informe um prazo entre 1 e 720 horas inteiras.');
  }
  const time = now.getTime();
  const cases = portfolio(state, actor);
  const overdue = new Map<string, number[]>();
  for (const { task, entry, due } of pendingTasks(state, actor, cases)) {
    if (task.data.type !== 'Tarefa' || due >= time) continue;
    const dates = overdue.get(entry.record.id) ?? [];
    dates.push(due);
    overdue.set(entry.record.id, dates);
  }
  let semReferencia = 0;
  const matches = [...cases.values()].flatMap(entry => {
    const { record, person } = entry;
    // An extra negotiation shares its contact's canonical interaction date.
    // A note, an edit or an old contact preceding this case is not a new contact.
    const last = instant(person.legacy?.lastContactAt ?? record.legacy?.lastContactAt);
    const created = instant(record.createdAt);
    const hasContact = Number.isFinite(last) && (!Number.isFinite(created) || last >= created);
    const base = hasContact ? last : created;
    const known = Number.isFinite(base) && base <= time;
    if (!known) semReferencia++;
    const stale = known && time - base >= hours * 3600000;
    const dates = overdue.get(record.id) ?? [];
    if (!stale && !dates.length) return [];
    return [{
      ...summary(entry), tarefasVencidas: dates.length, primeiraVencida: dates.length ? localTime(dates[0]) : null,
      semContatoNoPrazo: known ? stale : null,
      ultimoContato: known && hasContact ? localTime(last) : null,
      referencia: known ? (hasContact ? 'Último contato registrado' : 'Abertura do atendimento, sem contato registrado desde então') : 'Sem data disponível',
      desde: known ? localTime(base) : null,
    }];
  });
  matches.sort((a, b) => Number(!a.primeiraVencida) - Number(!b.primeiraVencida)
    || (a.primeiraVencida || '').localeCompare(b.primeiraVencida || '')
    || (a.desde || '').localeCompare(b.desde || '') || a.atendimentoId.localeCompare(b.atendimentoId));
  return { fuso: TIME_ZONE, prazoHoras: hours, total: matches.length, semReferencia, itens: matches.slice(0, LIMIT) };
}
