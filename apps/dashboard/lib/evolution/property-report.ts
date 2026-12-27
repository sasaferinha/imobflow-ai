import { canAccess, sameVisitMinute, type Actor, type CrmRecord, type CrmState, type Value } from './model';

type PropertyVisit = {
  id: string;
  caseId: string;
  personId: string;
  client: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  dueAt: string | null;
  observations: string[];
};

const text = (value: Value) => typeof value === 'string' ? value.trim() : '';
const instant = (value: Value) => {
  const raw = text(value);
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d.*(?:Z|[+-]\d\d:\d\d)$/.test(raw) && Number.isFinite(Date.parse(raw)) ? raw : null;
};
const dateOf = (visit: PropertyVisit) => Date.parse(visit.startedAt ?? visit.endedAt ?? visit.dueAt ?? '') || 0;
const proposalStatuses = new Set(['Enviada', 'Em negociação', 'Aceita', 'Recusada', 'Expirada']);
const visitStatuses = new Set(['Pendente', 'Confirmada', 'Realizada', 'Cancelada', 'Ausência']);

type VisitOption = { id: string; label: string; linkedElsewhere?: boolean; name?: string };

/** Disambiguate only visible duplicates, using the reference on the attendance card. */
function distinguishVisitOptions(options: VisitOption[]) {
  const groups = new Map<string, VisitOption[]>();
  for (const option of options) {
    const label = option.label + (option.linkedElsewhere ? ' · Outro imóvel' : '');
    const key = label.normalize('NFC').replace(/\s+/g, ' ');
    const group = groups.get(key);
    if (group) group.push(option);
    else groups.set(key, [option]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const collision = new Set(group.map(option => option.id.slice(-8))).size !== group.length;
    // Keep the original option order. Only the tie-breaker uses sorted IDs.
    if (collision) group.sort((a, b) => a.id.localeCompare(b.id));
    group.forEach((option, index) => {
      // A closed mobile select clips its right edge. Keep the reference first.
      const reference = `Ref. ${option.id.slice(-8)}${collision ? ` (${index + 1})` : ''}`;
      option.label = option.name ? `${reference} · ${option.name} · Criar atendimento` : `${reference} · ${option.label}`;
    });
  }
}

/** Offer a new negotiation when there is no suitable open one for this
 * property. Both the original negotiation and the lead stay intact. */
export function propertyVisitOptions(state: CrmState, actor: Actor, propertyId: string) {
  const cases: Array<{ id: string; personId: string; label: string; needsPurpose: boolean; linkedElsewhere: boolean }> = [];
  const contacts = new Map<string, { id: string; name: string; label: string }>();
  const records = new Map(state.records.map(record => [record.id, record]));
  const property = records.get(propertyId);
  const purpose = property?.data.purpose;
  if (!actor.companyId || actor.companyId !== state.companyId ||
    !state.members.some(member => member.id === actor.brokerId && member.role === actor.role) ||
    property?.kind !== 'properties' || !canAccess(state, actor, property) || (purpose !== 'Venda' && purpose !== 'Aluguel')) {
    return { cases, contacts: [] };
  }
  const closed = new Set(state.records.filter(item => item.kind === 'proposals' && item.data.status === 'Aceita'
    && canAccess(state, actor, item)).map(item => item.data.caseId));
  for (const item of records.values()) {
    if (item.kind !== 'cases' || item.data.journey !== 'Negociação' || !canAccess(state, actor, item, 'write')) continue;
    const person = records.get(text(item.data.personId));
    const lead = records.get(text(item.data.leadId));
    if (person?.kind !== 'people' || !canAccess(state, actor, person) ||
      (item.data.leadId && (lead?.kind !== 'leads' || lead.data.personId !== person.id || !canAccess(state, actor, lead)))) continue;
    const name = text(person.data.name) || 'Cliente sem nome';
    if (item.data.status === 'Aberto' && item.data.stage !== 'Negociado' && !closed.has(item.id)
      && item.legacy?.lifecycleStatus !== 'Convertido' && (!item.data.purpose || item.data.purpose === purpose)) {
      const title = text(item.data.name);
      cases.push({ id: item.id, personId: person.id, label: title && !title.includes(name) ? `${name} · ${title}` : title || name,
        needsPurpose: !item.data.purpose, linkedElsewhere: Boolean(item.data.propertyId && item.data.propertyId !== propertyId) });
    }
    if (lead && canAccess(state, actor, person, 'write') && canAccess(state, actor, lead, 'write')
      && ['Disponível', 'Reservado'].includes(text(property.data.status))) {
      contacts.set(person.id, { id: item.id, name, label: `Criar atendimento · ${name}` });
    }
  }
  for (const item of cases) if (!item.linkedElsewhere) contacts.delete(item.personId);
  const availableContacts = Array.from(contacts.values());
  distinguishVisitOptions([...cases, ...availableContacts]);
  return { cases, contacts: availableContacts };
}

/** Dates are entered to the minute, including when a conversation stored seconds.
 * Compare the actual client across negotiations, never the display name. */
export function conflictingVisit(visits: PropertyVisit[], personId: string, at: number, taskId: string, starting = false) {
  return visits.find(visit => visit.personId === personId && visit.id !== taskId
    && !['Cancelada', 'Ausência'].includes(visit.status)
    && ((visit.status === 'Em andamento' && (starting || at >= Date.parse(visit.startedAt || '')))
      || sameVisitMinute(at, visit.dueAt, visit.startedAt)));
}

/** A shared property never grants access to a client's portfolio. Only explicit links count. */
export function propertyReport(state: CrmState, actor: Actor, propertyId: string) {
  if (!propertyId || !actor.companyId || actor.companyId !== state.companyId ||
    !state.members.some(member => member.id === actor.brokerId && member.role === actor.role)) return null;
  const records = new Map(state.records.map(record => [record.id, record]));
  function readable(id: Value, kind: CrmRecord['kind']) {
    const record = typeof id === 'string' && id ? records.get(id) : undefined;
    return record?.kind === kind && canAccess(state, actor, record) ? record : undefined;
  }
  const property = readable(propertyId, 'properties');
  if (!property) return null;

  const people = new Set<string>();
  const visits: PropertyVisit[] = [];
  let scheduled = 0, completed = 0, ongoing = 0, cancelled = 0, absent = 0, proposals = 0;
  for (const item of records.values()) {
    const data = item.data;
    if (data.propertyId !== propertyId || !canAccess(state, actor, item)) continue;
    if (item.kind === 'leads') {
      const person = readable(data.personId, 'people');
      if (person) people.add(person.id);
      continue;
    }
    const visit = item.kind === 'tasks' && data.type === 'Visita' && visitStatuses.has(String(data.status));
    const proposal = item.kind === 'proposals' && proposalStatuses.has(String(data.status));
    if (item.kind !== 'cases' && !visit && !proposal) continue;
    const parent = item.kind === 'cases' ? item : readable(data.caseId, 'cases');
    if (parent?.data.journey !== 'Negociação') continue;
    const person = readable(parent.data.personId, 'people');
    if (!person || (parent.data.leadId && readable(parent.data.leadId, 'leads')?.data.personId !== person.id)) continue;
    if (visit) {
      if (data.visitPersonId && data.visitPersonId !== person.id) continue;
      const startedAt = instant(data.visitStartedAt), endedAt = instant(data.visitEndedAt);
      const active = data.status === 'Pendente' || data.status === 'Confirmada';
      const status = active && startedAt && !endedAt ? 'Em andamento' : String(data.status);
      // Finishing a visit copies its first 500 feedback characters into reason.
      const feedback = text(data.clientFeedback), reason = text(data.reason);
      const observations = [...new Set([feedback, text(data.notes), reason === feedback.slice(0, 500).trim() ? '' : reason].filter(Boolean))];
      visits.push({ id: item.id, caseId: parent.id, personId: person.id, client: text(person.data.name) || 'Cliente sem nome',
        status, startedAt, endedAt, dueAt: instant(data.dueAt), observations });
      if (status === 'Cancelada') { cancelled++; continue; }
      if (status === 'Ausência') { absent++; continue; }
      if (status === 'Realizada') completed++;
      else if (status === 'Em andamento') ongoing++;
      else scheduled++;
    }
    if (proposal) proposals++;
    people.add(person.id);
  }
  visits.sort((a, b) => dateOf(b) - dateOf(a) || a.id.localeCompare(b.id));
  return { interested: people.size, completed, scheduled, ongoing, cancelled, absent, proposals, visits,
    code: text(property.data.code), companyWide: actor.role === 'owner' };
}
