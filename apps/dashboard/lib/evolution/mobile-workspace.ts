import { canAccess, freshness, type Actor, type CrmRecord, type CrmState } from './model';
import { NEGOTIATION_STAGES } from './schema';

const brasiliaDay = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo' });

/** The compact view reuses the same records; it never changes assignment/stages. */
export function mobileWorkspace(state: CrmState, actor: Actor, requestedBroker = '', now = new Date().toISOString()) {
  const brokerId = actor.role === 'owner' ? requestedBroker : actor.brokerId;
  const records = state.records.filter(record => canAccess(state, actor, record));
  // The agenda follows the task assignee. The funnel follows the negotiation owner.
  const readableCases = records.filter(record => record.kind === 'cases' && record.data.journey === 'Negociação');
  const readableCaseIds = new Set(readableCases.map(record => record.id));
  const assigned = (record: CrmRecord) => !brokerId || record.data.assignedTo === brokerId;
  const cases = readableCases.filter(assigned);
  const tasks = records.filter(record => record.kind === 'tasks' && readableCaseIds.has(String(record.data.caseId)) && assigned(record));
  const time = Date.parse(now);
  const due = (value: unknown) => { const parsed = Date.parse(String(value || '')); return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER; };
  const byDeadline = (a: CrmRecord, b: CrmRecord) => due(a.data.dueAt) - due(b.data.dueAt);
  const today = Number.isFinite(time) ? brasiliaDay.format(time) : '';
  const pending: CrmRecord[] = [], laterToday: CrmRecord[] = [], futureTasks: CrmRecord[] = [];
  const ongoingVisits: CrmRecord[] = [], upcomingVisits: CrmRecord[] = [], overdueVisits: CrmRecord[] = [];
  const undatedVisits: CrmRecord[] = [], completedVisits: CrmRecord[] = [];
  for (const task of tasks) {
    const visit = task.data.type === 'Visita';
    if (visit && task.data.status === 'Realizada') { completedVisits.push(task); continue; }
    if (!['Pendente', 'Confirmada'].includes(String(task.data.status))) continue;
    const at = Date.parse(String(task.data.dueAt));
    if (visit) {
      if (task.data.visitEndedAt) continue;
      if (task.data.visitStartedAt) ongoingVisits.push(task);
      else if (!Number.isFinite(at)) undatedVisits.push(task);
      else if (at < time) overdueVisits.push(task);
      else if (at >= time) upcomingVisits.push(task);
      continue;
    }
    if (!Number.isFinite(at) || !today) continue;
    if (at < time) pending.push(task);
    else if (brasiliaDay.format(at) === today) laterToday.push(task);
    else futureTasks.push(task);
  }
  for (const group of [pending, laterToday, futureTasks, upcomingVisits, overdueVisits]) group.sort(byDeadline);
  ongoingVisits.sort((a,b) => due(a.data.visitStartedAt) - due(b.data.visitStartedAt));
  completedVisits.sort((a,b) => due(b.data.visitEndedAt || b.data.dueAt) - due(a.data.visitEndedAt || a.data.dueAt));
  const activeVisits = [...ongoingVisits, ...upcomingVisits, ...overdueVisits, ...undatedVisits];
  const open = cases.filter(record => record.data.status === 'Aberto');
  const review = open.filter(record => freshness(record, state.settings, now) === 'overdue' || due(record.data.nextActivityAt) <= time).sort((a,b) => due(a.data.nextActivityAt || a.updatedAt) - due(b.data.nextActivityAt || b.updatedAt));
  return { brokerId, open, activeVisits, ongoingVisits, upcomingVisits, overdueVisits, undatedVisits, completedVisits,
    pending, laterToday, futureTasks, review,
    stages: NEGOTIATION_STAGES.map(stage => ({ stage, records: open.filter(record => record.data.stage === stage) })),
    won: cases.filter(record => record.data.status === 'Ganho').length };
}
