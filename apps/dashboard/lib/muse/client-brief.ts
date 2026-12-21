import { canAccess, type Actor, type CrmRecord, type CrmState } from '../evolution/model';
import { propertyLabel } from './properties';
import { instant, pendingTasks, personalAssignment, portfolio, summary } from './queries';

export type ClientBrief = {
  cliente: string;
  registroId: string;
  atendimentoId?: string;
  etapa?: string;
  finalidade?: 'Venda' | 'Aluguel';
  ultimoContato?: string;
  proximaAtividade?: string;
  tipo?: string;
  bairro?: string;
  cidade?: string;
  precoMin?: number;
  precoMax?: number;
  quartosMin?: number;
  vagasMin?: number;
  codigoImovel?: string;
};

function validId(id: string) {
  return /^(?:(?:person|lead|case):)?[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)
    || (/^(?:(?:person|lead|case):)?[a-z0-9_-]{1,64}$/i.test(id) && id.replace(/\D/g, '').length < 7 && !/imob_muse_/i.test(id));
}

function preferences(lead: CrmRecord, brief: ClientBrief) {
  const { propertyType, city, region, budgetMin, budgetMax, bedrooms, parkingSpaces } = lead.data;
  const tipo = propertyLabel(propertyType);
  const bairro = propertyLabel(region);
  const cidade = propertyLabel(city);
  if (tipo) brief.tipo = tipo;
  if (bairro) brief.bairro = bairro;
  if (cidade) brief.cidade = cidade;

  const amount = (v: unknown): v is number => typeof v === 'number' && v > 0 && v <= 1e12;
  if (!(amount(budgetMin) && amount(budgetMax) && budgetMin > budgetMax)) {
    if (amount(budgetMin)) brief.precoMin = budgetMin;
    if (amount(budgetMax)) brief.precoMax = budgetMax;
  }
  if (amount(bedrooms) && Number.isInteger(bedrooms) && bedrooms <= 999) brief.quartosMin = bedrooms;
  if (amount(parkingSpaces) && Number.isInteger(parkingSpaces) && parkingSpaces <= 999) brief.vagasMin = parkingSpaces;
}

/** Resolve an explicit record in the current personal portfolio, never by a display name. */
export function clientBrief(state: CrmState, actor: Actor, recordId: string, now: Date): ClientBrief | null {
  const time = now.getTime();
  if (!recordId || !validId(recordId) || !Number.isFinite(time) || state.companyId !== actor.companyId) return null;
  const selected = state.records.find(row => row.id === recordId);
  if (!selected || !['cases', 'people', 'leads'].includes(selected.kind)) return null;
  const cases = portfolio(state, actor, selected.kind === 'cases' ? selected.id : undefined);
  const matches = [...cases.values()].filter(({ record, person }) =>
    selected.kind === 'leads' ? record.data.leadId === selected.id :
      selected.kind === 'people' ? person.id === selected.id : record.id === selected.id);
  if (matches.length !== 1) return null;

  const entry = matches[0];
  const { person, record } = entry;
  const linked = (row: CrmRecord) =>
    (row.data.assignedTo || '') === (person.data.assignedTo || '') &&
    (!row.legacy || !person.legacy || (row.legacy.table === 'leads' && row.legacy.id === person.legacy.id));
  if (!validId(record.id) || !linked(record) || record.data.personId !== person.id || (person.legacy && person.legacy.table !== 'leads')) return null;
  const lead = record.data.leadId ? state.records.find(row => row.id === record.data.leadId) : undefined;
  if (record.data.leadId && (!lead || lead.kind !== 'leads' || lead.data.personId !== person.id ||
    !linked(lead) || !personalAssignment(actor, lead) || !canAccess(state, actor, lead, 'write'))) return null;

  const info = summary(entry);
  const brief: ClientBrief = {
    cliente: propertyLabel(info.cliente) || 'Cliente sem nome', registroId: selected.id, atendimentoId: record.id,
  };
  if (typeof info.etapa === 'string') brief.etapa = info.etapa;
  if (info.codigoImovel) brief.codigoImovel = info.codigoImovel;
  if ((info.finalidade === 'Venda' || info.finalidade === 'Aluguel') && !record.legacy?.missingPurpose) {
    brief.finalidade = info.finalidade;
  }

  // A separate negotiation reuses a contact, but not the original buying criteria.
  if (lead && !record.manualNegotiation && record.data.journey !== 'Captação' &&
    lead.data.status !== 'Descartado' && (!lead.data.purpose || !brief.finalidade || lead.data.purpose === brief.finalidade)) {
    preferences(lead, brief);
  }

  const last = instant(person.legacy?.lastContactAt ?? record.legacy?.lastContactAt);
  const created = instant(record.createdAt);
  if (Number.isFinite(last) && last <= time && (!Number.isFinite(created) || last >= created)) {
    brief.ultimoContato = new Date(last).toISOString();
  }
  // nextActivityAt can be stale after a cancellation or reassignment.
  const next = pendingTasks(state, actor, new Map([[record.id, entry]]))
    .find(({ task, due }) => due >= time && personalAssignment(actor, task));
  if (next) brief.proximaAtividade = new Date(next.due).toISOString();
  return brief;
}
