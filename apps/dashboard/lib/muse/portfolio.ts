import { CrmError, type CrmRecord, type CrmState } from '../evolution/model';
import { getEvolutionSnapshot } from '../evolution/server';
import { supabaseRequest } from '../supabase';
import type { Account } from '../tenant-context';

/** Apply the connector's narrower, cross-channel portfolio after the CRM's normal visibility rules. */
export async function getMuseSnapshot(actor: Account, tokenHash: string): Promise<CrmState> {
  const { state } = await getEvolutionSnapshot(actor, { leadPreferences: true });
  const contacts = await supabaseRequest<Record<string, string | null>>('rpc/muse_portfolio', {
    method: 'POST', body: { p_token_hash: tokenHash },
  });
  if (!contacts || typeof contacts !== 'object' || Array.isArray(contacts)) {
    throw new CrmError('Não foi possível conferir sua carteira.', 503);
  }
  return filterMusePortfolio(state, contacts);
}

/** Both callers supply a verified personal allowlist. Owner visibility alone is insufficient. */
export function filterMusePortfolio(state: CrmState, contacts: Record<string, string | null>): CrmState {
  const people = new Map<string, CrmRecord>();
  for (const record of state.records) {
    const source = record.legacy;
    if (record.kind !== 'people' || source?.table !== 'leads' || !Object.hasOwn(contacts, source.id)) continue;
    people.set(record.id, { ...record, legacy: { ...source, lastContactAt: contacts[source.id] || '' } });
  }
  const cases = new Set(state.records.filter(r => r.kind === 'cases' && people.has(String(r.data.personId))).map(r => r.id));
  const records = state.records.filter(r => r.kind === 'properties'
    || (r.kind === 'leads' && people.has(String(r.data.personId)))
    || (r.kind === 'cases' && cases.has(r.id))
    || (r.kind === 'tasks' && cases.has(String(r.data.caseId))));
  return { ...state, records: [...people.values(), ...records], events: [] };
}
