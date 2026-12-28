import { createHmac } from 'node:crypto';
import { supabaseServiceRequest as db } from './supabase';
import { socialAudioUrl, socialId, socialImageUrl, socialObject, socialUuid, type SocialChannel } from './social-model';
import { matchesAudioSignature } from './whatsapp-media';
import { playbackContainer, playbackLabel } from './messenger-playback';

type StoredClip = { media_urls: unknown; external_id: string; direction: string; media_type: string; transcript_text: string | null };
type Purpose = 'analysis' | 'playback';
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

async function bounded(response: Response, max: number, deadline: number, includeError = false) {
  if ((!response.ok && !includeError) || !response.body || Number(response.headers.get('content-length')) > max) {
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
  if (type === 'audio/mp3') return 'audio/mpeg';
  return ['audio/ogg', 'audio/mpeg', 'audio/mp4'].includes(type) ? type : '';
}

function mediaLabel(value: unknown, purpose: Purpose) {
  if (purpose === 'analysis') {
    return value === 'video/mp4' || value === 'application/octet-stream' ? value : audioType(value);
  }
  const mime = typeof value === 'string' ? value.split(';')[0].trim().toLowerCase() : '';
  if (mime === 'video/mp4' || mime === 'application/octet-stream') return mime;
  return audioType(mime) || playbackLabel(mime);
}

const mp4Family = (type: string) => ['audio/mp4', 'video/mp4', 'audio/aac'].includes(type);

// Static categories and numeric provider codes only. Never log the URL, response or errors.
function unavailable(stage: string, status = 0, code: unknown = 0, subcode: unknown = 0) {
  const numeric = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) ? value : 0;
  console.warn('messenger_audio', stage, numeric(status), numeric(code), numeric(subcode));
  return null;
}

async function pageRead(url: URL, token: string, deadline: number, stage: 'message' | 'attachments') {
  if (process.env.META_APP_SECRET) {
    url.searchParams.set('appsecret_proof', createHmac('sha256', process.env.META_APP_SECRET).update(token).digest('hex'));
  }
  try {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(timeLeft(deadline, 4000)) });
    const bytes = await bounded(response, 65536, deadline, true);
    if (!bytes) return unavailable(stage + '_body', response.status);
    const data = socialObject(JSON.parse(Buffer.from(bytes).toString('utf8')));
    if (!response.ok || data.error) {
      const error = socialObject(data.error);
      return unavailable(stage + '_refused', response.status, error.code, error.error_subcode);
    }
    return data;
  } catch { return unavailable(stage + '_read'); }
}

// Never follow a signed pagination URL or copy its credentials. Analysis needs
// a complete list. Listening can target a single confirmed ID without assuming
// anything about subsequent, unseen pages.
async function pageAttachment(base: string, token: string, deadline: number, playbackId?: string) {
  const edge = new URL(base + '/attachments');
  edge.searchParams.set('fields', 'id,mime_type,size,file_url');
  edge.searchParams.set('limit', '2');
  const result = await pageRead(edge, token, deadline, 'attachments');
  if (!result) return null;
  const files = result.data;
  if (!Array.isArray(files) || files.length !== 1) return unavailable('edge_count');
  const file = socialObject(files[0]);
  if (playbackId && playbackId !== file.id) return unavailable('attachment_identity');
  const paging = socialObject(result.paging);
  if (paging.next) {
    if (typeof paging.next !== 'string' || paging.next.length > 8192) return unavailable('paging_invalid');
    let next: URL;
    try { next = new URL(paging.next); } catch { return unavailable('paging_invalid'); }
    if (next.origin !== edge.origin || next.username || next.password ||
        next.pathname.replace(/\/$/, '') !== edge.pathname) return unavailable('paging_path');
    const after = socialObject(paging.cursors).after ?? next.searchParams.get('after');
    if (typeof after === 'string' && /^[a-zA-Z0-9._~+/=-]{1,2048}$/.test(after)) {
      edge.searchParams.set('after', after);
    } else if (after == null && /^[1-9]\d*$/.test(next.searchParams.get('offset') ?? '')) {
      // Check from the first unseen item. Never trust an offset that could skip an attachment.
      edge.searchParams.set('offset', '1');
    } else return unavailable('paging_cursor');
    const tail = await pageRead(edge, token, deadline, 'attachments');
    if (!tail) return null;
    if (!Array.isArray(tail.data) || tail.data.length > 1) return unavailable('tail_count');
    if (tail.data.length || socialObject(tail.paging).next) {
      if (!playbackId) return unavailable('paging_unconfirmed');
      if (tail.data.length) {
        const repeated = socialObject(tail.data[0]);
        if (repeated.id !== playbackId || repeated.video_data || repeated.image_data) return unavailable('distinct_attachment');
        if ((repeated.mime_type != null && repeated.mime_type !== file.mime_type) ||
            (repeated.size != null && Number(repeated.size) !== Number(file.size))) return unavailable('conflicting_attachment');
      }
    }
  }
  return file;
}

// A Messenger recording can arrive with only its mid. Resolve the signed URL
// from that Page's message. Never accept a message ID, URL or token from the browser.
async function messengerAttachment(companyId: string, threadId: string, mid: string, deadline: number, purpose: Purpose) {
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
    (account.token_expires_at != null && !(Date.parse(account.token_expires_at) > Date.now()))) return unavailable('page');
  const { decryptSocialToken } = await import('./social-connections');
  let token: string;
  try { token = decryptSocialToken(account.token_ciphertext, companyId); }
  catch { return unavailable('credential'); }
  if (!token) return unavailable('credential');
  const base = `https://graph.facebook.com/${account.api_version}/${encodeURIComponent(mid)}`;
  const url = new URL(base);
  url.searchParams.set('fields', 'id,from,to,attachments');
  const data = await pageRead(url, token, deadline, 'message');
  if (!data) return null;
  if (data.id !== mid) return unavailable('message_identity');
  if (socialObject(data.from).id !== thread.recipient_id) return unavailable('sender');
  const to = socialObject(data.to).data;
  if (!Array.isArray(to) || to.length !== 1 || socialObject(to[0]).id !== account.page_id) return unavailable('recipient');
  const attachments = socialObject(data.attachments);
  const files = attachments.data;
  // A message may omit the attachment fields. Ask the same Page for this
  // message's attachment edge only after checking both participants.
  if (files != null && (!Array.isArray(files) || files.length > 1)) return unavailable('message_count');
  const first = socialObject(Array.isArray(files) && files[0]);
  if (first.image_data || first.video_data) return unavailable('non_audio');
  const paged = Boolean(socialObject(attachments.paging).next);
  if (paged && Array.isArray(files) && files.length && !first.id) return unavailable('paging_identity');
  const playbackId = purpose === 'playback' && typeof first.id === 'string' && first.id.trim() && first.id.length <= 255
    ? first.id : undefined;
  const file = paged || !first.file_url || !first.mime_type ? await pageAttachment(base, token, deadline, playbackId) : first;
  if (!file) return null;
  if (first.id && first.id !== file.id) return unavailable('attachment_identity');
  if (Number(first.size) > 0 && Number(file.size) > 0 && Number(first.size) !== Number(file.size)) return unavailable('conflicting_size');
  if (file.image_data || file.video_data) return unavailable('non_audio');
  let type = '';
  for (const entry of [first, file]) {
    if (entry.size != null && (!Number.isSafeInteger(Number(entry.size)) || Number(entry.size) < 0 || Number(entry.size) > maxBytes)) return unavailable('attachment_size');
    if (entry.mime_type == null) continue;
    const next = mediaLabel(entry.mime_type, purpose);
    if (next === 'application/octet-stream') continue;
    if (!next) return unavailable(typeof entry.mime_type === 'string' && /^audio\//i.test(entry.mime_type) ? 'unknown_audio_type' : 'attachment_mime');
    if (type && type !== next) {
      if (!mp4Family(type) || !mp4Family(next)) return unavailable('conflicting_mime');
      type = [type,next].includes('video/mp4') ? 'video/mp4' : 'audio/aac';
    } else type = next;
  }
  const link = socialImageUrl(file.file_url);
  if (!link) return unavailable('attachment_url');
  // Only trust this additional CDN on a verified Graph response, never arbitrary webhook URLs.
  if (!socialAudioUrl(link) && new URL(link).hostname !== 'cdn.fbsbx.com') return unavailable('attachment_host');
  return { link, type };
}

// A MIME label and ftyp signature identify the container, not the tracks.
// Require sound handlers on every track before playback or transcription.
function audioOnlyMp4(bytes: Uint8Array) {
  if (!matchesAudioSignature(bytes, 'audio/mp4')) return false;
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const path = ['moov', 'trak', 'mdia', 'hdlr'];
  let budget = 2048;
  function audioBoxes(start: number, end: number, level: number): boolean {
    let found = false;
    while (start < end) {
      if (--budget < 0 || end - start < 8) return false;
      const size = data.readUInt32BE(start);
      if (size < 8 || size > end - start) return false;
      if (data.toString('latin1', start + 4, start + 8) === path[level]) {
        if (level === 3) {
          if (size < 20 || data.toString('latin1', start + 16, start + 20) !== 'soun') return false;
        } else if (!audioBoxes(start + 8, start + size, level + 1)) return false;
        found = true;
      }
      start += size;
    }
    return found;
  }
  return audioBoxes(0, bytes.length, 0);
}

function playableType(bytes: Uint8Array, declared: string, header: string) {
  const labels = [declared, header].filter(type => type && type !== 'application/octet-stream');
  const container = playbackContainer(bytes);
  if (container === 'audio/aac') {
    return labels.every(t => t === 'audio/aac' || t === 'audio/mp4') ? container : '';
  }
  if (container) return labels.every(t => t === container) ? container : '';
  if (labels.every(mp4Family)) return audioOnlyMp4(bytes) ? 'audio/mp4' : '';
  const type = labels[0];
  if (!labels.every(t => t === type) || !['audio/mpeg','audio/ogg'].includes(type)) return '';
  if (type === 'audio/mpeg' && matchesAudioSignature(bytes,'audio/aac')) return '';
  return matchesAudioSignature(bytes,type) ? type : '';
}

async function download(link: string, deadline: number, purpose: Purpose, declared?: string) {
  const response = await fetch(link, { cache: 'no-store', redirect: 'error', credentials: 'omit',
    signal: AbortSignal.timeout(timeLeft(deadline, 7000)) }).catch(() => null);
  if (!response) return unavailable('media_read');
  if (!response.ok) { await response.body?.cancel(); return unavailable('media_refused', response.status); }
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (purpose === 'playback') {
    const header = mediaLabel(mime,purpose);
    if (!header || (header === 'application/octet-stream' && declared === undefined)) {
      await response.body?.cancel();
      return unavailable('playback_header');
    }
    const bytes = await bounded(response, maxBytes, deadline);
    if (!bytes?.length) return unavailable('media_size');
    const contentType = playableType(bytes, declared || '', header);
    if (!contentType) return unavailable('playback_signature');
    return { bytes: bytes.buffer, contentType };
  }
  const generic = mime === 'application/octet-stream' && declared !== undefined;
  const ambiguousMp4 = declared !== undefined && (mime === 'video/mp4' || declared === 'video/mp4' || (generic && !declared));
  const type = ambiguousMp4 ? 'audio/mp4' : generic ? declared : audioType(mime);
  if (!type || (declared && declared !== 'video/mp4' && type !== declared) ||
      (ambiguousMp4 && !generic && mime !== 'video/mp4' && audioType(mime) !== 'audio/mp4')) {
    await response.body?.cancel();
    return unavailable('media_mime');
  }
  const bytes = await bounded(response, maxBytes, deadline);
  if (!bytes?.length) return unavailable('media_size');
  if (type === 'audio/mp4' ? !audioOnlyMp4(bytes) : !matchesAudioSignature(bytes, type)) return unavailable('media_signature');
  return { bytes: bytes.buffer, contentType: type };
}

/** Server only. The caller must check the actor's access to this conversation. */
export async function readSocialClip(companyId: string, threadId: string, message: StoredClip, deadline: number, purpose: Purpose = 'analysis', channel?: SocialChannel) {
  if (!socialUuid(companyId) || !socialUuid(threadId) || message.direction !== 'incoming' || message.media_type !== 'audio' ||
      !Array.isArray(message.media_urls) || message.media_urls.length > 1) return null;
  if (message.media_urls.length) {
    const url = socialAudioUrl(message.media_urls[0]);
    if (!url) return null;
    const saved = await download(url, deadline, purpose).catch(() => null);
    if (saved) return saved;
  }
  // A missing or expired Instagram recording is never a Facebook Page message.
  if (channel === 'instagram') return null;
  const recovered = await messengerAttachment(companyId, threadId, message.external_id, deadline, purpose);
  return recovered ? download(recovered.link, deadline, purpose, recovered.type) : null;
}
