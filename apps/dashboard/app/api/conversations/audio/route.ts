import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/accounts';
import { currentAccount, type Account } from '@/lib/tenant-context';
import { hasSameOrigin, hasSafeRequestSize, consumeRateLimit } from '@/lib/request-security';
import { supabaseRequest } from '@/lib/supabase';
import { canAccess } from '@/lib/evolution/model';
import { getEvolutionSnapshot } from '@/lib/evolution/server';
import { readTenantAISettings } from '@/lib/ai/tenant-settings-server';
import { audioNeedsTranscription, audioTranscriptText, transcribeConversationAudio, type AudioFailure } from '@/lib/ai/audio-transcription';
import { audioReply } from '@/lib/ai/audio-reply';
import { audioFailureNotice } from '@/lib/ai/audio-notice';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (data: object, status = 200) => NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const denied = () => json({ error: 'Esta conversa não está disponível para sua carteira.' }, 403);
function failure(reason: AudioFailure) {
  const status = { expired: 410, lookup: 404, conflict: 409, format: 422, media: 422,
    malformed: 422, rate_limit: 429, timeout: 504, quota: 503, auth: 503, model: 503,
    missing_key: 503, provider: 502, save: 503, network: 503 }[reason];
  return json({ reason, error: audioFailureNotice(reason, status) }, status);
}

type Message = { id: string; company_id: string; conversation_id: string; direction: string; content: string };
type Thread = { id: string; company_id: string; lead_id: string; channel: string; assigned_broker_id: string | null };
async function permitted(actor: Account, leadId: string, conversationId: string) {
  const { state } = await getEvolutionSnapshot(actor);
  const lead = state.records.find(record => record.kind === 'leads' && record.id === `lead:${leadId}`);
  if (!lead || lead.legacy?.table !== 'leads' || lead.legacy.id !== leadId || !canAccess(state, actor, lead, 'write')) return false;
  const rows = await supabaseRequest<Thread[]>(`conversations?company_id=eq.${actor.companyId}&id=eq.${conversationId}&lead_id=eq.${leadId}&select=id,company_id,lead_id,channel,assigned_broker_id&limit=1`);
  const thread = rows[0];
  return rows.length === 1 && thread?.id === conversationId && thread.company_id === actor.companyId
    && thread.lead_id === leadId && thread.channel?.toLowerCase() === 'whatsapp'
    && (actor.role === 'owner' || thread.assigned_broker_id === null || thread.assigned_broker_id === actor.brokerId);
}

// This action never replays the inbound job, changes ownership or dispatches a reply.
export const POST = protectedRoute(async (request: NextRequest) => {
  if (!request.headers.get('origin') || !hasSameOrigin(request)) return denied();
  if (!hasSafeRequestSize(request, 2048)) return json({ error: 'Requisição muito grande.' }, 413);
  let leadId: string, messageId: string;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, 'utf8') > 2048) return json({ error: 'Requisição muito grande.' }, 413);
    const input = JSON.parse(raw);
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 2
      || typeof input.leadId !== 'string' || !uuid.test(input.leadId)
      || typeof input.messageId !== 'string' || !uuid.test(input.messageId)) throw new Error('input');
    leadId = input.leadId.toLowerCase();
    messageId = input.messageId.toLowerCase();
  } catch { return json({ error: 'Selecione um áudio recebido.' }, 400); }
  try {
    const actor = currentAccount();
    if (!actor || !uuid.test(actor.companyId) || !uuid.test(actor.brokerId)) return denied();
    const bucket = `assist:${actor.companyId.replaceAll('-', '')}:${actor.brokerId.replaceAll('-', '')}`;
    if (!await consumeRateLimit(request, bucket, 6, 60) || !await consumeRateLimit(request, `${bucket}:hour`, 60, 3600)) return failure('rate_limit');
    const rows = await supabaseRequest<Message[]>(`messages?company_id=eq.${actor.companyId}&id=eq.${messageId}&select=id,company_id,conversation_id,direction,content&limit=1`);
    const row = rows[0];
    if (rows.length !== 1 || row?.id !== messageId || row.company_id !== actor.companyId || !uuid.test(row.conversation_id)
      || !['incoming', 'Entrada'].includes(row.direction) || typeof row.content !== 'string') return failure('lookup');
    if (!await permitted(actor, leadId, row.conversation_id)) return denied();
    const settings = await readTenantAISettings(actor.companyId);
    if (!settings.brokerAssistantEnabled) return json({ reason: 'disabled', error: audioFailureNotice('disabled', 403) }, 403);
    let transcript = audioTranscriptText(row.content);
    if (!transcript) {
      if (!audioNeedsTranscription(row.content)) return failure('media');
      const messageBucket = `audio:${actor.companyId.replaceAll('-', '')}:${messageId.replaceAll('-', '')}`;
      if (!await consumeRateLimit(request, messageBucket, 1, 30)) return failure('rate_limit');
      let reason: AudioFailure = 'provider';
      transcript = await transcribeConversationAudio({
        companyId: actor.companyId, conversationId: row.conversation_id, messageId,
        deadline: Date.now() + 25000, onFailure: code => { reason = code; },
      });
      if (!transcript) return failure(reason);
      if (!await permitted(actor, leadId, row.conversation_id)) return denied();
    }
    return json({ transcript, suggestion: audioReply(transcript, settings) });
  } catch { return failure('network'); }
});
