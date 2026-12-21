import { canAccess, CrmError, normalize, type Actor, type CrmRecord, type CrmState } from '../evolution/model';

const brasilia = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
});

function instant(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return;
  const time = Date.parse(value);
  if (Number.isFinite(time) && new Date(value.slice(0, 10)).toISOString().slice(0, 10) === value.slice(0, 10)) return time;
}

// Use dated transitions only. Notes, price edits and updatedAt are not wins.
function datedEvents(state: CrmState) {
  const won = new Map<string, number>(), undone = new Map<string, number>();
  const negotiated = new Map<string, number>(), visited = new Map<string, number>();
  for (const { at, recordId, changes, type } of state.events) {
    const time = instant(at);
    if (time === undefined || !changes) continue;
    const latest = (map: Map<string, number>, date = time) => map.set(recordId, Math.max(map.get(recordId) ?? -Infinity, date));
    const status = changes.status;
    if (status?.to === 'Ganho' && status.from !== 'Ganho') latest(won);
    if (status?.from === 'Ganho' && status.to !== 'Ganho') latest(undone);
    if (changes.stage?.to === 'Negociado' && changes.stage.from !== 'Negociado') latest(negotiated);
    if (status?.to === 'Realizada' && status.from !== 'Realizada') {
      // A visit entered after the fact is created as Realizada with occurredAt
      // stored in dueAt. Never infer completion from a scheduled time alone.
      const occurred = type === 'created' ? instant(changes.dueAt?.to) : time;
      if (occurred !== undefined && occurred <= time) latest(visited, occurred);
    }
  }
  return { won, undone, negotiated, visited };
}

function assignedId(row: CrmRecord) {
  const id = row.data.assignedTo;
  if (typeof id !== 'string' || !id) return;
  // Legacy owner-only rows include ambiguous assignments. Never infer the
  // responsible broker from a label, an old task or the record creator.
  if (row.legacy && (row.legacy.access !== 'assigned' || row.legacy.assignedTo !== id)) return;
  return id;
}

function caseOwner(row: CrmRecord, records: Map<string, CrmRecord>) {
  const id = assignedId(row);
  const person = records.get(String(row.data.personId));
  const lead = records.get(String(row.data.leadId));
  if (!id || (row.data.personId && (person?.kind !== 'people' || assignedId(person) !== id))
    || (row.data.leadId && (lead?.kind !== 'leads' || assignedId(lead) !== id || lead.data.personId !== row.data.personId))) return;
  return id;
}

function rosterName(name: string) {
  const clean = name.trim().replace(/ +/g, ' ');
  if (!/^[\p{L}][\p{L}\p{M} '.’-]{0,79}$/u.test(clean) || /\b(?:www|https?|telefone|contato|whatsapp)\b/i.test(clean)) return 'Membro da equipe';
  return clean;
}

// Internal panel only. getEvolutionSnapshot rebuilds members from the active
// company accounts before applying the CRM's visibility rules.
export function teamOverview(state: CrmState, actor: Actor, now: Date) {
  if (actor.role !== 'owner' || actor.companyId !== state.companyId
    || !state.members.some(member => member.id === actor.brokerId && member.role === 'owner')) {
    throw new CrmError('Somente administradores podem consultar a equipe.', 403);
  }
  if (!Number.isFinite(now.getTime())) throw new CrmError('Data de referência inválida.');
  const today = brasilia.format(now);
  // Use local calendar days, including the Monday boundary and the current
  // instant only. UTC calendar arithmetic does not impose a fixed local offset.
  const monday = new Date(today + 'T00:00:00Z');
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  const semana = { inicio: monday.toISOString().slice(0, 10), fim: today, vendas: 0, locacoes: 0, semData: 0 };
  const inWeek = (ms: number | undefined) => ms !== undefined && ms <= now.getTime() && brasilia.format(ms) >= semana.inicio;
  const events = datedEvents(state);
  const members = new Map(state.members.map(member => [
    member.id, { nome: rosterName(member.name), abertos: 0, vencidas: 0, visitasHoje: 0, vendas: 0, locacoes: 0, novos: 0, visitasRealizadas: 0 },
  ]));
  const records = new Map(state.records.map(row => [row.id, row]));
  const assigned = new Map<string, string>();
  let abertos = 0, semResponsavel = 0, vencidas = 0;
  for (const row of state.records) {
    if (row.kind !== 'cases' || !canAccess(state, actor, row)) continue;
    const id = caseOwner(row, records);
    const member = id ? members.get(id) : undefined;
    const created = instant(row.createdAt);
    if (member && id) {
      assigned.set(row.id, id);
      if (inWeek(created)) member.novos++;
    }
    if (row.data.status === 'Aberto') {
      abertos++;
      if (member) member.abertos++;
      else semResponsavel++;
    }
    if (row.data.status !== 'Ganho' || row.data.stage !== 'Negociado' || row.data.journey === 'Captação'
      || row.legacy?.missingPurpose || !['Venda', 'Aluguel'].includes(String(row.data.purpose))) continue;
    const commissionAt = instant(row.commission?.calculatedAt);
    const closed = events.won.get(row.id) ?? instant(row.data.closedAt) ?? commissionAt
      ?? events.negotiated.get(row.id) ?? instant(row.data.stageEnteredAt);
    if (closed === undefined || closed > now.getTime() || closed < (created ?? -Infinity)
      || closed <= (events.undone.get(row.id) ?? -Infinity)) {
      // Count undated deals across the entire history, never as this week's sales.
      semana.semData++;
      continue;
    }
    if (!inWeek(closed)) continue;
    const metric = row.data.purpose === 'Venda' ? 'vendas' : 'locacoes';
    semana[metric]++;
    // The recorded closer can differ from the current contact owner. Unknown
    // assignments contribute to company totals only.
    const closer = row.commission
      ? (commissionAt === closed ? members.get(row.commission.brokerId) : undefined) : member;
    if (closer) closer[metric]++;
  }
  for (const task of state.records) {
    if (task.kind !== 'tasks' || (task.data.type !== 'Tarefa' && task.data.type !== 'Visita')) continue;
    const id = assignedId(task);
    const caseId = String(task.data.caseId);
    if (!id || assigned.get(caseId) !== id || !canAccess(state, actor, task)) continue;
    const member = members.get(id)!;
    if (task.data.type === 'Visita' && task.data.status === 'Realizada') {
      const ended = instant(task.data.visitEndedAt) ?? events.visited.get(task.id);
      const visitor = task.data.visitBrokerId ? members.get(String(task.data.visitBrokerId)) : member;
      if (visitor && inWeek(ended)) visitor.visitasRealizadas++;
      continue;
    }
    if (records.get(caseId)?.data.status !== 'Aberto' || !['Pendente', 'Confirmada'].includes(String(task.data.status))) continue;
    const due = instant(task.data.dueAt);
    if (due === undefined) continue;
    if (task.data.type === 'Tarefa' && due < now.getTime()) {
      member.vencidas++;
      vencidas++;
    }
    if (task.data.type === 'Visita' && brasilia.format(due) === today) member.visitasHoje++;
  }

  // Keep homonyms separate even when broker IDs must not be shown.
  const seen = new Map<string, number>();
  const corretores = state.members.flatMap(member => {
    const item = members.get(member.id)!;
    if (member.role === 'owner' && !item.abertos && !item.vendas && !item.locacoes && !item.novos && !item.visitasRealizadas) return [];
    const key = normalize(item.nome);
    const occurrence = (seen.get(key) ?? 0) + 1;
    seen.set(key, occurrence);
    return [{ ...item, nome: occurrence === 1 ? item.nome : `${item.nome} (${occurrence})` }];
  });
  return { abertos, semResponsavel, vencidas, semana, corretores };
}
