import { newToken, tokenHash } from '../accounts';
import { evolutionEnabled } from '../evolution/feature';
import { supabaseRequest } from '../supabase';
import type { Account } from '../tenant-context';

export type MuseScope = 'read' | 'agenda';
export type MuseConnection = { scope: MuseScope; expiresAt: string; firstQueryAt?: string };
export type MuseAction = { action: 'status' | 'revoke' } | { action: 'issue'; scope: MuseScope; catalog?: true };
const catalogPrefix = 'imob_muse_catalog_';

export function museEnabled(companyId: string): boolean {
  return process.env.MUSE_ENABLED === 'true' && process.env.CRM_EVOLUTION_INTEGRATED === 'true'
    && evolutionEnabled(companyId) && (process.env.MUSE_COMPANIES || '').split(',')
      .some(id => id.trim().toLowerCase() === companyId.toLowerCase());
}

type MuseRow = {
  company_id: string; broker_id: string; name: string; company: string;
  role: Account['role']; scope: MuseScope; first_query_at: string | null;
};

/** The bearer key is not a panel session. Neither URL parameters nor tool inputs identify the actor. */
export async function authenticateMuse(token: string): Promise<{ account: Account; scope: MuseScope; queried: boolean; catalog: boolean } | null> {
  if (process.env.MUSE_ENABLED !== 'true' || !/^imob_muse_(?:catalog_)?[0-9a-f]{64}$/.test(token)) return null;
  // Hash the entire key, including the opt-in marker. Adding or stripping a
  // prefix changes the digest and cannot change permissions on a valid grant.
  const rows = await supabaseRequest<MuseRow[]>('rpc/authenticate_muse', {
    method: 'POST', body: { p_token_hash: tokenHash(token) },
  });
  const row = rows.length === 1 ? rows[0] : null;
  if (!row || !museEnabled(row.company_id) || !['owner', 'broker'].includes(row.role)
    || !['read', 'agenda'].includes(row.scope)) return null;
  const account = {
    companyId: row.company_id, brokerId: row.broker_id, role: row.role, name: row.name, company: row.company,
  };
  return { account, scope: row.scope, queried: Boolean(row.first_query_at), catalog: token.startsWith(catalogPrefix) };
}

export function allowMuseTool(account: Account) {
  return supabaseRequest<boolean>('rpc/consume_rate_limit', {
    method: 'POST',
    body: {
      p_bucket: 'muse-tools', p_identifier_hash: tokenHash(account.companyId + ':' + account.brokerId),
      p_limit: 40, p_window_seconds: 60,
    },
  });
}

/** Separate, actor-bound limits keep revocation available even after too many rotations. */
export async function allowMuseManagement(account: Account, action: MuseAction['action']) {
  return supabaseRequest<boolean>('rpc/consume_rate_limit', {
    method: 'POST',
    body: {
      p_bucket: 'muse-connection-' + action,
      p_identifier_hash: tokenHash(account.companyId + ':' + account.brokerId),
      p_limit: action === 'issue' ? 5 : 60,
      p_window_seconds: action === 'issue' ? 900 : 60,
    },
  });
}

export async function manageMuseConnection(account: Account, session: string, input: MuseAction) {
  const enabled = museEnabled(account.companyId);
  if (!enabled && input.action !== 'revoke') return { enabled, connection: null };
  const token = input.action === 'issue' ? (input.catalog === true ? catalogPrefix : 'imob_muse_') + newToken() : null;
  const row = await supabaseRequest<MuseConnection | null>('rpc/manage_muse_connection', {
    method: 'POST',
    body: {
      p_company_id: account.companyId, p_broker_id: account.brokerId, p_session_hash: tokenHash(session),
      p_action: input.action, p_token_hash: token ? tokenHash(token) : null,
      p_scope: input.action === 'issue' ? input.scope : null,
    },
  });
  if ((input.action === 'issue' && row?.scope !== input.scope) || (input.action === 'revoke' && row)
    || (row && (!['read', 'agenda'].includes(row.scope) || !Number.isFinite(Date.parse(row.expiresAt))))) {
    throw new Error('invalid_muse_connection_response');
  }
  const connection = row ? { scope: row.scope, expiresAt: row.expiresAt,
    ...(row.firstQueryAt && Number.isFinite(Date.parse(row.firstQueryAt)) ? { firstQueryAt: row.firstQueryAt } : {}),
  } : null;
  return { enabled, connection, ...(token ? { token } : {}) };
}
