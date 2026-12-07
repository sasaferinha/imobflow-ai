import { supabaseServiceRequest as db } from './supabase';
import { instagramProfile } from './instagram-api';
import { decryptSocialToken, requireSocialOwner, type SocialAccountRow } from './social-connections';
import { SocialError, socialId } from './social-model';

export type InstagramConnectionCheck = { accountId: string; authorizationConfirmed: boolean; reconnectRequired: boolean; deliveryVerified: false; message: string };

/** Never renews tokens, changes bindings, subscribes fields or sends messages. */
export async function checkInstagramConnection(companyId: string, brokerId: string): Promise<InstagramConnectionCheck> {
  await requireSocialOwner(companyId, brokerId);
  const resource = `social_accounts?company_id=eq.${companyId}&channel=eq.instagram&enabled=eq.true&select=id,company_id,channel,account_id,page_id,name,enabled,login_provider,token_ciphertext,token_expires_at&limit=2`;
  const accounts = await db<SocialAccountRow[]>(resource);
  const account = accounts[0];
  if (accounts.length !== 1 || !account || account.company_id !== companyId || account.channel !== 'instagram' || !account.enabled) throw new SocialError('Atualize as conexões e confira a conta vinculada.', 409, 'connection_changed');
  if (account.login_provider !== 'instagram') throw new SocialError('Esta conta usa a conexão pelo Facebook. Confira a autorização pela Página vinculada.', 409, 'legacy_connection');
  const result = (authorizationConfirmed: boolean, reconnectRequired: boolean, message: string): InstagramConnectionCheck => ({ accountId: account.id, authorizationConfirmed, reconnectRequired, deliveryVerified: false, message });
  const expiresAt = Date.parse(account.token_expires_at || '');
  if (!socialId(account.account_id) || account.page_id !== account.account_id || !account.token_ciphertext || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return result(false, true, 'A autorização precisa ser renovada. Reconecte a mesma conta; o histórico será preservado.');
  let profile: Awaited<ReturnType<typeof instagramProfile>>;
  try {
    profile = await instagramProfile(decryptSocialToken(account.token_ciphertext, companyId));
  } catch (error) {
    await requireSocialOwner(companyId, brokerId);
    if (error instanceof SocialError && ['token_invalid', 'account_not_professional'].includes(error.code)) return result(false, true, 'Não foi possível confirmar a autorização profissional. Reconecte a mesma conta; o histórico será preservado.');
    // A timeout, rejection or malformed provider response is not evidence that
    // the saved connection should be disabled. Never return provider details.
    return result(false, false, 'Não foi possível conferir a autorização agora. Tente conferir novamente ou reconecte a mesma conta.');
  }
  await requireSocialOwner(companyId, brokerId);
  const current = await db<SocialAccountRow[]>(resource);
  if (current.length !== 1 || ['id', 'company_id', 'account_id', 'page_id', 'name', 'enabled', 'login_provider', 'token_ciphertext', 'token_expires_at'].some(field => current[0][field as keyof SocialAccountRow] !== account[field as keyof SocialAccountRow])) throw new SocialError('A conta vinculada mudou. Atualize as conexões antes de conferir novamente.', 409, 'connection_changed');
  if (!profile.scopedId || profile.accountId !== account.account_id || profile.username.toLowerCase() !== account.name.toLowerCase()) return result(false, true, 'Os dados da conta precisam ser confirmados novamente. Reconecte a mesma conta; o histórico será preservado.');
  return result(true, false, 'Autorização confirmada para esta conta. O recebimento de mensagens ainda precisa ser testado em Conversas.');
}
