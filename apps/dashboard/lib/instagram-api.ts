import { SocialError, socialId, socialObject } from './social-model';
import type { InstagramConnectionIssue } from './instagram-connection-feedback';

export const INSTAGRAM_VERSION = 'v26.0';
export const INSTAGRAM_SCOPES = ['instagram_business_basic', 'instagram_business_manage_messages'];
export function instagramAvailable() {
  return /^\d+$/.test(process.env.META_INSTAGRAM_APP_ID || '') && Boolean(process.env.META_INSTAGRAM_APP_SECRET);
}
function single(value: unknown): Record<string, unknown> {
  const result = socialObject(value);
  if (!('data' in result)) return result;
  if (!Array.isArray(result.data) || result.data.length !== 1) throw new SocialError('O Instagram retornou uma resposta incompleta.', 502, 'authorization_incomplete');
  return socialObject(result.data[0]);
}
type Rejection = Extract<InstagramConnectionIssue, 'code_exchange_rejected' | 'token_exchange_rejected' | 'profile_rejected' | 'subscription_rejected'>;
// An unquoted app-scoped ID may exceed MAX_SAFE_INTEGER. Never compare a
// rounded number to /me.id, even on runtimes without JSON source context.
function shortTokenField(key: string, value: unknown, context?: { source?: string }) {
  if (key !== 'user_id' || typeof value !== 'number') return value;
  return context?.source ?? (Number.isSafeInteger(value) ? String(value) : null);
}
async function request(stage: Rejection, url: URL, init: RequestInit = {}) {
  let response: Response;
  try { response = await fetch(url, { ...init, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000) }); }
  catch { throw new SocialError('O Instagram não respondeu. Tente novamente.', 502, 'provider_unavailable'); }
  const payload = stage === 'code_exchange_rejected' && response.ok
    ? response.text().then(raw => JSON.parse(raw, shortTokenField))
    : response.json();
  const result = socialObject(await payload.catch(() => null));
  if (!response.ok || result.error || result.error_type) {
    if (response.status === 429) throw new SocialError('Aguarde antes de tentar conectar o Instagram novamente.', 429, 'provider_rate_limit');
    if (response.status >= 500) throw new SocialError('O Instagram não respondeu. Tente novamente.', 502, 'provider_unavailable');
    // Only fixed categories may reach diagnostics. Never log URLs, response
    // bodies, provider messages, access tokens, or account identifiers.
    const code = socialObject(result.error).code;
    const category = code === 190 ? 'token' : code === 10 || code === 200 ? 'permission' : code === 100 ? 'parameter' : 'other';
    console.warn('instagram_request_rejected', { stage, status: response.status, category });
    throw new SocialError('O Instagram recusou uma etapa da integração.', 502, stage);
  }
  return result;
}
function token(value: unknown) {
  if (typeof value !== 'string' || value.length < 10 || value.length > 8192 || /\s/.test(value)) throw new SocialError('O Instagram não retornou uma autorização válida.', 502, 'authorization_incomplete');
  return value;
}
/** Read-only identity check. Professional and app-scoped IDs are separate. */
export async function instagramProfile(accessToken: string) {
  const url = new URL(`https://graph.instagram.com/${INSTAGRAM_VERSION}/me`);
  url.searchParams.set('fields', 'id,user_id,username,account_type');
  const profile = single(await request('profile_rejected', url, { headers: { Authorization: `Bearer ${token(accessToken)}` } }));
  const accountId = socialId(profile.user_id), scopedId = socialId(profile.id);
  if (!accountId || profile.id !== undefined && !scopedId) throw new SocialError('Não foi possível confirmar a identidade do Instagram.', 502, 'identity_unconfirmed');
  if (!['BUSINESS', 'MEDIA_CREATOR'].includes(String(profile.account_type).toUpperCase())) throw new SocialError('Use uma conta profissional do Instagram (empresa ou criador).', 409, 'account_not_professional');
  if (typeof profile.username !== 'string' || !/^[a-z\d._]{1,30}$/i.test(profile.username)) throw new SocialError('O Instagram não retornou o nome da conta.', 502, 'identity_unconfirmed');
  return { accountId, scopedId, username: profile.username };
}
export async function instagramExchange(code: string, redirectUri: string) {
  if (!instagramAvailable()) throw new SocialError('A conexão direta do Instagram ainda precisa ser habilitada pela ImobFlow.', 503, 'instagram_unavailable');
  const form = new FormData();
  for (const [key, value] of Object.entries({ client_id: process.env.META_INSTAGRAM_APP_ID!, client_secret: process.env.META_INSTAGRAM_APP_SECRET!, grant_type: 'authorization_code', redirect_uri: redirectUri, code })) form.set(key, value);
  const short = single(await request('code_exchange_rejected', new URL('https://api.instagram.com/oauth/access_token'), { method: 'POST', body: form }));
  const shortToken = token(short.access_token);
  if (short.user_id !== undefined && !socialId(short.user_id)) throw new SocialError('Não foi possível confirmar a identidade do Instagram.', 502, 'identity_unconfirmed');
  if (short.permissions !== undefined) {
    const scopes = Array.isArray(short.permissions) ? short.permissions : typeof short.permissions === 'string' ? short.permissions.split(',').map(s => s.trim()) : [];
    if (!INSTAGRAM_SCOPES.every(scope => scopes.includes(scope))) throw new SocialError('Autorize o acesso às mensagens do Instagram para conectar.', 409, 'permissions_missing');
  }
  const exchangeUrl = new URL('https://graph.instagram.com/access_token');
  exchangeUrl.search = new URLSearchParams({ grant_type: 'ig_exchange_token', client_secret: process.env.META_INSTAGRAM_APP_SECRET!, access_token: shortToken }).toString();
  // Start the validity clock before the exchange; network/profile latency
  // must never extend the provider's token lifetime.
  const issuedAt = Date.now();
  const long = single(await request('token_exchange_rejected', exchangeUrl));
  const accessToken = token(long.access_token), seconds = Number(long.expires_in);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 61 * 86400) throw new SocialError('O Instagram não informou a validade da conexão.', 502, 'validity_unconfirmed');
  const { accountId, scopedId, username } = await instagramProfile(accessToken);
  // user_id from token exchange is app-scoped; /me.user_id identifies the
  // professional account in webhook events. They are different namespaces.
  if (scopedId && short.user_id !== undefined && scopedId !== short.user_id) throw new SocialError('Os identificadores da autorização e do perfil do Instagram não coincidem.', 502, 'identity_mismatch');
  return { token: accessToken, expiresAt: new Date(issuedAt + seconds * 1000).toISOString(), accountId, username };
}
export async function instagramSubscribe(accountId: string, accessToken: string) {
  if (!socialId(accountId)) throw new SocialError('Conta do Instagram inválida.', 400);
  const url = new URL(`https://graph.instagram.com/${INSTAGRAM_VERSION}/${accountId}/subscribed_apps`);
  url.searchParams.set('subscribed_fields', 'messages,messaging_postbacks');
  const result = await request('subscription_rejected', url, { method: 'POST', headers: { Authorization: `Bearer ${token(accessToken)}` } });
  if (result.success !== true) throw new SocialError('Não foi possível ativar o recebimento de mensagens do Instagram.', 502, 'subscription_failed');
}
