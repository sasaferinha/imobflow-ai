import { createHash } from 'node:crypto';
import { applyCommand, CrmError, normalize, visibleState, type CrmState } from '../evolution/model';
import { serializeLegacyWorkspace } from '../evolution/legacy-bridge';
import { readIntegratedWorkspace } from '../evolution/server';
import { supabaseRequest } from '../supabase';
import type { Account } from '../tenant-context';
import { actions, getMuseCase, museClientName } from './queries';

export const zone = 'America/Sao_Paulo';
const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
type Draft = { caseId: string; leadId: string; identity: string; dueAt: string; name: string; notes: string };
type Receipt = { estado: 'salvo' | 'ja_salvo'; atividadeId: string };
const invalid = () => new CrmError('Prévia inválida, expirada ou de outra conexão. Prepare o retorno novamente.', 409);
const changed = () => new CrmError('O atendimento, o horário ou o acesso mudou. Confira a agenda e prepare outra prévia.', 409);

export function localDay(value: string, now: Date) {
  const relative = normalize(value);
  const offset = relative === 'hoje' ? 0 : relative === 'amanha' ? 1 : relative === 'depois de amanha' ? 2 : null;
  if (offset !== null) {
    const midnight = Date.parse(calendar.format(now) + 'T00:00:00Z');
    return new Date(midnight + offset * 86_400_000).toISOString().slice(0, 10);
  }
  const parsed = new Date(value + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== value) {
    throw new CrmError('Use hoje, amanhã, depois de amanhã ou uma data válida no formato AAAA-MM-DD.');
  }
  return value;
}

function client(state: CrmState, actor: Account, caseId: string) {
  const record = getMuseCase(state, actor, caseId);
  const person = record && state.records.find(r => r.kind === 'people' && r.id === record.data.personId);
  if (!record || !person || person.legacy?.table !== 'leads') {
    throw new CrmError('Escolha um atendimento aberto da sua carteira com cliente vinculado.', 404);
  }
  const name = museClientName(state, actor, record);
  if (name === 'Cliente sem nome') throw new CrmError('Confira o nome do cliente no painel antes de registrar o retorno.');
  const identity = createHash('sha256').update(JSON.stringify([record.id, person.id, person.data.name,
    record.data.assignedTo, record.data.purpose, record.data.journey, record.data.propertyId, record.data.stage])).digest('hex');
  return { name, leadId: person.legacy.id, identity };
}

function checkTime(state: CrmState, actor: Account, dueAt: string, now: Date) {
  const when = Date.parse(dueAt);
  if (!Number.isFinite(when) || when <= +now) throw new CrmError('Informe um horário futuro, no horário de Brasília.');
  if (state.records.some(r => r.kind === 'tasks' && r.data.assignedTo === actor.brokerId
    && ['Pendente', 'Confirmada'].includes(String(r.data.status)) && Date.parse(String(r.data.dueAt)) === when)) {
    throw new CrmError('Já há uma atividade sua nesse horário. Confira a agenda e escolha outro horário.', 409);
  }
}

export async function prepareReminder(state: CrmState, actor: Account, hash: string,
  input: { caseId: string; date: string; time: string; action: keyof typeof actions; notes: string }, now: Date) {
  const { caseId, date, time, action, notes } = input;
  const person = client(state, actor, caseId);
  const day = localDay(date, now);
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new CrmError('Informe a hora exata em HH:MM.');
  // The CRM's datetime-local contract is Brasília (UTC−03:00).
  const dueAt = new Date(day + 'T' + time + ':00-03:00').toISOString();
  checkTime(state, actor, dueAt, now);
  const name = actions[action] + ' ' + person.name;
  const payload: Draft = { caseId, leadId: person.leadId, identity: person.identity, dueAt, name, notes };
  const draft = await supabaseRequest<{ id: string; expiresAt: string } | null>('rpc/prepare_muse_draft', {
    method: 'POST', body: { p_token_hash: hash, p_payload: payload },
  });
  if (!draft?.id) throw changed();
  return {
    estado: 'aguardando_confirmacao', confirmacao: draft.id, expiraEm: draft.expiresAt,
    resumo: { cliente: person.name, atividade: name, data: day, hora: time, fuso: zone, observacao: notes },
    aviso: 'Ainda não salvo. Mostre a prévia completa e peça confirmação ao corretor. Nenhuma mensagem será enviada.',
  };
}

export async function getDraft(hash: string, id: string) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) throw invalid();
  const entry = await supabaseRequest<{ payload: Draft | null; taskId: string | null } | null>('rpc/read_muse_draft', {
    method: 'POST', body: { p_token_hash: hash, p_id: id },
  });
  if (!entry || (!entry.payload && !entry.taskId)) throw invalid();
  return entry;
}

export async function commitReminder(actor: Account, hash: string, id: string, now: Date): Promise<Receipt> {
  const { payload: draft, taskId } = await getDraft(hash, id);
  if (taskId) return { estado: 'ja_salvo', atividadeId: taskId };
  if (!draft) throw invalid();
  const { stored, bridge, state } = await readIntegratedWorkspace(actor);
  const visible = visibleState(state, actor);
  const person = client(visible, actor, draft.caseId);
  if (person.leadId !== draft.leadId || person.identity !== draft.identity) throw changed();
  try {
    checkTime(visible, actor, draft.dueAt, now);
  } catch (error) {
    // Another request may have committed this very draft while the workspace loaded.
    const receipt = await getDraft(hash, id);
    if (receipt.taskId) return { estado: 'ja_salvo', atividadeId: receipt.taskId };
    throw error;
  }
  const row = bridge.leads.find(lead => lead.id === person.leadId);
  if (!row) throw changed();

  // A native task + its case timeline event are the only changes. No visit,
  // stage transition, outbound message, or write to the imported lead.
  const next = applyCommand(state, actor, { type: 'save', kind: 'tasks', data: {
    name: draft.name, caseId: draft.caseId, assignedTo: actor.brokerId,
    type: 'Tarefa', status: 'Pendente', priority: 'Normal', dueAt: draft.dueAt, notes: draft.notes,
  } }, now.toISOString());
  const event = next.events.at(-1);
  if (!event || event.type !== 'created' || event.caseId !== draft.caseId || next.version !== stored.version + 1) throw changed();
  event.summary = 'Retorno agendado pelo Muse';
  const document = serializeLegacyWorkspace(next, stored);
  if (Buffer.byteLength(JSON.stringify(document)) > 1_500_000) throw new CrmError('A agenda atingiu o limite de armazenamento.', 413);

  const result = await supabaseRequest<Receipt | null>('rpc/confirm_muse_draft', {
    method: 'POST', body: {
      p_company_id: actor.companyId, p_actor_id: actor.brokerId, p_id: id, p_token_hash: hash,
      p_expected_version: stored.version, p_document: document, p_task_id: event.recordId,
      p_writes: [{ table: 'leads', id: row.id, operation: 'update', expected: row, data: {} }],
    },
  });
  if (!result || !['salvo','ja_salvo'].includes(result.estado) || !result.atividadeId) throw changed();
  return { estado: result.estado, atividadeId: result.atividadeId };
}
