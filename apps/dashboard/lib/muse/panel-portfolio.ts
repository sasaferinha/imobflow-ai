import { CrmError, normalize, type CrmState } from '../evolution/model';
import { getEvolutionSnapshot } from '../evolution/server';
import { supabaseRequest } from '../supabase';
import type { Account } from '../tenant-context';
import { filterMusePortfolio } from './portfolio';
import { personalAssignment } from './queries';

type Row = { id: string; company_id: string; assigned_to: string | null };
type Lead = Row & { last_contact_at: string | null };
type Thread = Row & { lead_id: string; assigned_broker_id: string | null };
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const unavailable = () => new CrmError('Não foi possível conferir sua carteira. Tente novamente.', 503);

// Match public.match_normalize followed by the whitespace collapse in
// muse_personal_leads. The SQL translates lower-case accents before lower().
const accented = 'áàâãäéèêëíìîïóòôõöúùûüç';
function identity(value: string | null) {
  return (value ?? '').replace(/^ +| +$/g, '')
    .replace(/[áàâãäéèêëíìîïóòôõöúùûüç]/g, ch => 'aaaaaeeeeiiiiooooouuuuc'[accented.indexOf(ch)])
    .toLowerCase().replace(/\s+/g, ' ');
}

async function assignments<T extends Row>(company: string, table: 'leads' | 'conversations' | 'social_threads') {
  const columns = table === 'leads' ? 'last_contact_at' : 'lead_id,assigned_broker_id';
  const rows = await supabaseRequest<T[]>(
    `${table}?company_id=eq.${company}&select=id,company_id,assigned_to,${columns}`, { allRows: true },
  );
  if (!Array.isArray(rows) || rows.some(row => !row || row.company_id !== company || !uuid.test(row.id)
    || (row.assigned_to !== null && typeof row.assigned_to !== 'string')) ||
    new Set(rows.map(row => row.id)).size !== rows.length) throw unavailable();
  return rows;
}

/** Personal queries from the authenticated panel never require a Muse credential.
 * Keep this state server-side and return only the requested query's projection. */
export async function getPanelPortfolio(actor: Account): Promise<CrmState> {
  const { companyId, brokerId, role } = actor;
  const denied = () => new CrmError('Seu acesso mudou. Entre novamente para continuar.', 403);
  if (!uuid.test(companyId) || !uuid.test(brokerId)) throw denied();
  const { state } = await getEvolutionSnapshot(actor, { leadPreferences: true });
  const member = state.members.find(row => row.id === brokerId);
  if (state.companyId !== companyId || member?.role !== role || !normalize(member.name) ||
    identity(member.name) !== identity(actor.name)) throw denied();
  const name = identity(member.name);
  // An explicit broker ID may disambiguate names. A label alone cannot.
  const unique = state.members.filter(row => identity(row.name) === name ||
    normalize(row.name) === normalize(member.name)).length === 1;
  const [leads, conversations, social] = await Promise.all([
    assignments<Lead>(companyId, 'leads'),
    assignments<Thread>(companyId, 'conversations'),
    assignments<Thread>(companyId, 'social_threads'),
  ]).catch(() => { throw unavailable(); });

  const byLead = new Map<string, Thread[]>();
  for (const thread of [...conversations, ...social]) {
    if (!uuid.test(thread.lead_id) || (thread.assigned_broker_id !== null && !uuid.test(thread.assigned_broker_id))) {
      throw unavailable();
    }
    const group = byLead.get(thread.lead_id) ?? [];
    group.push(thread);
    byLead.set(thread.lead_id, group);
  }
  const contacts: Record<string, string | null> = {};
  for (const lead of leads) {
    if (lead.last_contact_at !== null && typeof lead.last_contact_at !== 'string') throw unavailable();
    const threads = byLead.get(lead.id) ?? [];
    if (threads.some(row => row.assigned_broker_id && row.assigned_broker_id !== brokerId)) continue;
    const labels = [lead, ...threads].map(row => identity(row.assigned_to)).filter(Boolean);
    if (labels.some(label => label !== name)) continue;
    if (threads.some(row => row.assigned_broker_id === brokerId) || (labels.length ? unique : role === 'owner')) {
      contacts[lead.id] = lead.last_contact_at;
    }
  }
  const records = state.records.filter(row => row.kind === 'properties' || personalAssignment(actor, row));
  return filterMusePortfolio({ ...state, records }, contacts);
}
