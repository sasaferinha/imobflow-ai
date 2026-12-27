import { createHmac } from 'node:crypto';
import { supabaseServiceRequest as db } from './supabase';
import { socialAudioUrl, socialId, socialImageUrl, socialObject, socialUuid } from './social-model';
import { matchesAudioSignature } from './whatsapp-media';

type StoredClip = { media_urls: unknown; external_id: string; direction: string; media_type: string; transcript_text: string | null };
const maxBytes = 16 * 1024 * 1024;
const timeLeft = (deadline: number, max: number) => {
  const left = deadline - Date.now();
  if (left < 250) throw Error('Tempo de leitura esgotado.');
  return Math.min(left, max);
};

export async function storedSocialAudio(companyId: string, threadId: string, messageId: string, deadline: number) {
  if (![companyId, threadId, messageId].every(socialUuid)) return null;
  const scope = `company_id=eq.${companyId}&thread_id=eq.${threadId}&id=eq.${messageId}`;
  const rows = await db<StoredClip[]>(`social_messages?${scope}&select=direction,media_type,media_urls,transcript_text,external_id&limit=1`,
    { timeoutMs: timeLeft(deadline, 3000) });
  const row = rows[0];
  return rows.length === 1 && row.direction === 'incoming' && row.media_type === 'audio' ? row : null;
}

async function bounded(response: Response, max: number, deadline: number) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > max || Date.now() >= deadline) return null;
      chunks.push(next.value);
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

function audioType(raw: unknown) {
  if (typeof raw !== 'string') return '';
  const type = raw.split(';')[0].trim().toLowerCase();
  if (type === 'audio/x-m4a' || type === 'audio/m4a') return 'audio/mp4';
  return ['audio/ogg', 'audio/mpeg', 'audio/mp4'].includes(type) ? type : '';
}

// A Messenger recording can arrive with only its mid. Resolve the signed URL
// from that Page's message. Never accept a message ID, URL or token from the browser.
async function messengerAttachment(companyId: string, threadId: string, mid: string, deadline: number) {
  if (typeof mid !== 'string' || !/^m_[A-Za-z0-9_-]{1,250}={0,2}$/.test(mid)) return null;
  const [thread] = await db<{ account_id: string; recipient_id: string }[]>(
    `social_threads?company_id=eq.${companyId}&id=eq.${threadId}&select=account_id,recipient_id&limit=1`,
    { timeoutMs: timeLeft(deadline, 2000) });
  if (!thread || !socialUuid(thread.account_id) || !socialId(thread.recipient_id)) return null;
  const [account] = await db<import('./social-connections').SocialAccountRow[]>(
    `social_accounts?company_id=eq.${companyId}&id=eq.${thread.account_id}&channel=eq.facebook&enabled=eq.true&select=id,company_id,channel,login_provider,page_id,account_id,enabled,api_version,token_ciphertext,token_expires_at&limit=1`,
    { timeoutMs: timeLeft(deadline, 2000) });
  if (!account?.enabled || account.company_id !== companyId || account.id !== thread.account_id ||
    account.channel !== 'facebook' || account.login_provider !== 'facebook' || !account.token_ciphertext ||
    !socialId(account.page_id) || account.account_id !== account.page_id || account.page_id === thread.recipient_id ||
    !/^v\d{1,3}\.\d$/.test(account.api_version) ||
    (account.token_expires_at != null && !(Date.parse(account.token_expires_at) > Date.now()))) return null;
  const { decryptSocialToken } = await import('./social-connections');
  const token = decryptSocialToken(account.token_ciphertext, companyId);
  if (!token) return null;
  const url = new URL(`https://graph.facebook.com/${account.api_version}/${encodeURIComponent(mid)}`);
  url.searchParams.set('fields', 'id,from{id},to{id},attachments.limit(2){mime_type,size,file_url}');
  if (process.env.META_APP_SECRET) {
    url.searchParams.set('appsecret_proof', createHmac('sha256', process.env.META_APP_SECRET).update(token).digest('hex'));
  }
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(timeLeft(deadline, 4000)) });
  const bytes = await bounded(response, 65536, deadline);
  if (!bytes) return null;
  const data = socialObject(JSON.parse(Buffer.from(bytes).toString('utf8')));
  const to = socialObject(data.to).data, attachments = socialObject(data.attachments), files = attachments.data;
  if (data.error || data.id !== mid || socialObject(data.from).id !== thread.recipient_id ||
    !Array.isArray(to) || to.length !== 1 || socialObject(to[0]).id !== account.page_id ||
    !Array.isArray(files) || files.length !== 1 || socialObject(attachments.paging).next) return null;
  const file = socialObject(files[0]);
  const type = audioType(file.mime_type);
  if (!type || (file.size != null && (!Number.isSafeInteger(Number(file.size)) || Number(file.size) <= 0 || Number(file.size) > maxBytes))) return null;
  const link = socialImageUrl(file.file_url);
  if (!link) return null;
  // Only trust this additional CDN on a verified Graph response, never arbitrary webhook URLs.
  if (!socialAudioUrl(link) && new URL(link).hostname !== 'cdn.fbsbx.com') return null;
  return { link, type };
}

async function download(link: string, deadline: number, declared = '') {
  const response = await fetch(link, { cache: 'no-store', redirect: 'error', credentials: 'omit',
    signal: AbortSignal.timeout(timeLeft(deadline, 7000)) });
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const type = mime === 'application/octet-stream' ? declared : audioType(mime);
  if (!type || (declared && type !== declared)) { await response.body?.cancel(); return null; }
  const bytes = await bounded(response, maxBytes, deadline);
  if (!bytes?.length || !matchesAudioSignature(bytes, type)) return null;
  return { bytes: bytes.buffer, contentType: type };
}

/** Server only. The caller must check the actor's access to this conversation. */
export async function readSocialClip(companyId: string, threadId: string, message: StoredClip, deadline: number) {
  if (!socialUuid(companyId) || !socialUuid(threadId) || message.direction !== 'incoming' || message.media_type !== 'audio' ||
      !Array.isArray(message.media_urls) || message.media_urls.length > 1) return null;
  if (message.media_urls.length) {
    const url = socialAudioUrl(message.media_urls[0]);
    if (!url) return null;
    const saved = await download(url, deadline).catch(() => null);
    if (saved) return saved;
  }
  const recovered = await messengerAttachment(companyId, threadId, message.external_id, deadline);
  return recovered ? download(recovered.link, deadline, recovered.type) : null;
}
