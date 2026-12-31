import { supabaseServiceRequest } from '../supabase';
import { isWhatsAppAudioPath, matchesAudioSignature, readStoredWhatsAppImage } from '../whatsapp-media';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIX = 'Transcrição automática do áudio (confira no original):\n';
const formats: Record<string, string> = { 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a' };
export const audioNeedsTranscription = (text: string) => /^(?:Áudio recebido|\[Áudio[^\]]*\])(?:\s|$)/i.test(text.trim());
export const audioTranscriptText = (text: string) => text.startsWith(PREFIX) ? text.slice(PREFIX.length) : null;

export type AudioFailure = 'missing_key' | 'format' | 'quota' | 'rate_limit' | 'auth' | 'model' | 'provider' | 'timeout'
  | 'malformed' | 'media' | 'expired' | 'conflict' | 'lookup' | 'save' | 'network';
type ReportFailure = (reason: AudioFailure) => void;

function fail(reason: AudioFailure, report?: ReportFailure, status?: number): null {
  // Never log provider bodies, transcripts, signed URLs, account or message identifiers.
  console.warn('audio_transcription_failed', { reason, ...(status ? { status } : {}) });
  report?.(reason);
  return null;
}
function timedOut(error: unknown) {
  return !!error && typeof error === 'object' && 'name' in error && ['AbortError','TimeoutError'].includes(String(error.name));
}
async function providerReason(response: Response): Promise<AudioFailure> {
  const body = await response.json().catch(() => null) as { error?: { code?: string; type?: string } } | null;
  const code = body?.error?.code || body?.error?.type || '';
  if (['insufficient_quota','billing_hard_limit_reached','billing_not_active'].includes(code)) return 'quota';
  if (code === 'model_not_found' || response.status === 404) return 'model';
  if (response.status === 401 || response.status === 403) return 'auth';
  if (response.status === 429) return 'rate_limit';
  if (response.status === 413 || response.status === 415 || ['invalid_audio','invalid_file_format'].includes(code)) return 'format';
  if (response.status === 408 || response.status === 504) return 'timeout';
  return 'provider';
}

/** Fixed provider URL, bounded private media, no model/tool instructions from the recording. */
export async function transcribeAudio(bytes: ArrayBuffer, contentType: string, timeoutMs = 12_000, onFailure?: ReportFailure): Promise<string | null> {
  const key = process.env.OPENAI_API_KEY?.trim();
  const extension = formats[contentType];
  if (!key) return fail('missing_key', onFailure);
  if (!extension || !bytes.byteLength || bytes.byteLength > 16 * 1024 * 1024
    || !matchesAudioSignature(new Uint8Array(bytes), contentType)) return fail('format', onFailure);
  const form = new FormData();
  form.set('model', process.env.OPENAI_TRANSCRIBE_MODEL?.trim() || 'gpt-transcribe');
  form.set('response_format', 'json');
  form.set('file', new Blob([bytes], { type: contentType }), `audio.${extension}`);
  try {
    const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form,
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(Math.max(1000, Math.min(timeoutMs, 12_000))),
    });
    if (!response.ok) return fail(await providerReason(response), onFailure, response.status);
    const body: unknown = await response.json().catch(() => null);
    if (!body || typeof body !== 'object' || !('text' in body) || typeof body.text !== 'string') return fail('malformed', onFailure);
    const text = body.text.trim();
    // Truncating speech could reverse a correction. Refuse instead of processing a partial transcript.
    if (!text || text.length > 6000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text)) return fail('malformed', onFailure);
    return text;
  } catch (error) { return fail(timedOut(error) ? 'timeout' : 'network', onFailure); }
}

type AudioMessage = { id: string; company_id: string; conversation_id: string; direction: string; content: string; media_urls: unknown };
/** Caller has already checked either the bot lease or the broker's portfolio access. */
export async function transcribeConversationAudio(input: { companyId: string; conversationId: string; messageId?: string; externalMessageId?: string; deadline?: number; onFailure?: ReportFailure }): Promise<string | null> {
  if (!UUID.test(input.companyId) || !UUID.test(input.conversationId) || (input.messageId && !UUID.test(input.messageId))
    || (!input.messageId && (!input.externalMessageId || input.externalMessageId.length > 300))) return null;
  const report = input.onFailure;
  if (input.deadline && Date.now() + 3000 > input.deadline) return fail('timeout', report);
  let stage: 'lookup' | 'media' | 'save' = 'lookup';
  try {
    const scope = `company_id=eq.${input.companyId}&conversation_id=eq.${input.conversationId}`;
    const selector = input.messageId ? `id=eq.${input.messageId}` : `external_message_id=eq.${encodeURIComponent(input.externalMessageId!)}`;
    const rows = await supabaseServiceRequest<AudioMessage[]>(`messages?${scope}&${selector}&select=id,company_id,conversation_id,direction,content,media_urls&limit=2`, { timeoutMs: 3000 });
    if (!Array.isArray(rows) || rows.length !== 1) return fail('lookup', report);
    const row = rows[0];
    if (row.company_id !== input.companyId || row.conversation_id !== input.conversationId || !UUID.test(row.id) || (input.messageId && input.messageId !== row.id)
      || !['incoming', 'Entrada'].includes(row.direction) || typeof row.content !== 'string') return fail('lookup', report);
    const cached = audioTranscriptText(row.content);
    if (cached) return cached;
    if (!audioNeedsTranscription(row.content) || !Array.isArray(row.media_urls)) return fail('media', report);
    const paths = row.media_urls.filter((path): path is string => typeof path === 'string' && isWhatsAppAudioPath(path, input.companyId));
    if (paths.length !== 1) return fail('media', report);
    if (!process.env.OPENAI_API_KEY?.trim()) return fail('missing_key', report);
    if (input.deadline && Date.now() + 3000 > input.deadline) return fail('timeout', report);
    stage = 'media';
    const media = await readStoredWhatsAppImage(paths[0]);
    if (input.deadline && Date.now() + 1500 > input.deadline) return fail('timeout', report);
    const transcript = await transcribeAudio(media.bytes, media.contentType, input.deadline ? input.deadline - Date.now() : 12_000, report);
    if (!transcript) return null;
    stage = 'save';
    // Never overwrite a concurrent correction. The media remains attached and playable.
    const saved = await supabaseServiceRequest<Array<{ id: string }>>(`messages?${scope}&id=eq.${row.id}&content=eq.${encodeURIComponent(row.content)}`, {
      method: 'PATCH', body: { content: PREFIX + transcript }, prefer: 'return=representation', timeoutMs: 3000,
    });
    return Array.isArray(saved) && saved.length === 1 && saved[0].id === row.id ? transcript : fail('conflict', report);
  } catch (error) {
    if (timedOut(error)) return fail('timeout', report);
    if (stage === 'media' && error && typeof error === 'object' && 'message' in error && error.message === 'Foto expirada.') return fail('expired', report);
    return fail(stage, report);
  }
}
