import { NextRequest, NextResponse } from 'next/server';
import { leadMessageDestination } from '@/lib/lead-channel-server';
import { readSocialInbox } from '@/lib/social-messaging';
import { transcribeSocialAudio } from '@/lib/social-audio';
import { socialAssistantMessages, SocialError, type SocialContact } from '@/lib/social-model';
import { isDeepStrictEqual } from 'node:util';
import { protectedRoute } from '@/lib/accounts';
import { currentAccount } from '@/lib/tenant-context';
import { hasSameOrigin, hasSafeRequestSize, consumeRateLimit } from '@/lib/request-security';
import { supabaseRequest } from '@/lib/supabase';
import { canAccess, CrmError } from '@/lib/evolution/model';
import { getEvolutionSnapshot, EvolutionServerError } from '@/lib/evolution/server';
import { BrokerAssistantError, generateBrokerAssistance, type AssistantMessage, type AssistantSector } from '@/lib/ai/broker-assistant';
import { readTenantAISettings } from '@/lib/ai/tenant-settings-server';
import { audioNeedsTranscription, audioTranscriptText, transcribeConversationAudio } from '@/lib/ai/audio-transcription';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type SocialTarget = {channel: 'instagram' | 'facebook'; threadId: string; messageId: string};
function isSocialTarget(value: unknown): value is SocialTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const target = value as Record<string, unknown>;
  return Object.keys(target).length === 3 && (target.channel === 'instagram' || target.channel === 'facebook')
    && typeof target.threadId === 'string' && uuid.test(target.threadId)
    && typeof target.messageId === 'string' && uuid.test(target.messageId);
}
function currentSuggestion(contact: SocialContact | undefined, target: SocialTarget, leadId: string) {
  return contact?.id === target.threadId && contact.channel === target.channel && contact.leadId === leadId
    && contact.canSend && contact.mode === 'suggestions' && socialAssistantMessages(contact.messages).at(-1)?.id === target.messageId;
}

export const POST = protectedRoute(async (request: NextRequest) => {
  if (!request.headers.get('origin') || !hasSameOrigin(request)) return NextResponse.json({ error: 'Origem não permitida.' }, { status: 403 });
  if (!hasSafeRequestSize(request, 2048)) return NextResponse.json({ error: 'Requisição muito grande.' }, { status: 413 });
  let leadId: string, sector: AssistantSector;
  let target: SocialTarget | undefined;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, 'utf8') > 2048) return NextResponse.json({ error: 'Requisição muito grande.' }, { status: 413 });
    const body: unknown = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('body');
    const input = body as Record<string, unknown>;
    if (Object.keys(input).some(key => !['leadId', 'sector', 'socialTarget'].includes(key)) || typeof input.leadId !== 'string' || !uuid.test(input.leadId)
      || !['automatic', 'Venda', 'Aluguel', 'Geral'].includes(String(input.sector))) throw new Error('body');
    if ('socialTarget' in input) {
      if (!isSocialTarget(input.socialTarget)) throw new Error('body');
      target = input.socialTarget;
    }
    leadId = input.leadId; sector = input.sector as AssistantSector;
  } catch { return NextResponse.json({ error: 'Dados de análise inválidos.' }, { status: 400 }); }
  try {
    const actor = currentAccount()!;
    const snapshot = await getEvolutionSnapshot(actor);
    const lead = snapshot.state.records.find(record => record.kind === 'leads' && record.id === `lead:${leadId}`);
    if (!lead || lead.legacy?.id !== leadId || lead.legacy.table !== 'leads' || !canAccess(snapshot.state, actor, lead, 'write')) {
      return NextResponse.json({ error: 'Este cliente não está disponível para análise na sua carteira.' }, { status: 403 });
    }
    // Broker snapshots intentionally omit private owner settings. Resolve only
    // the authenticated tenant on the server; never accept policy from the UI.
    const settings = await readTenantAISettings(actor.companyId);
    if (!settings.brokerAssistantEnabled) return NextResponse.json({ error: 'O assistente do corretor está desativado para esta imobiliária.' }, { status: 403 });
    // Existing rate-limit storage caps bucket names at 80 characters.
    const bucket = `assist:${actor.companyId.replaceAll('-', '')}:${actor.brokerId.replaceAll('-', '')}`;
    if (!await consumeRateLimit(request, bucket, 6, 60) || !await consumeRateLimit(request, `${bucket}:hour`, 60, 3600)) {
      return NextResponse.json({ error: 'Limite de análises atingido. Aguarde antes de solicitar novamente.' }, { status: 429 });
    }
    let audioUnavailable = 0;
    const missingTurnAudio = () => NextResponse.json({
      error: 'Não foi possível transcrever um áudio que ainda aguarda resposta. Ouça a gravação antes de responder. Nenhuma sugestão foi gerada.',
    }, { status: 409 });
    let messages: AssistantMessage[] = [];
    const destination = await leadMessageDestination(leadId);
    if (target && (target.channel !== destination.channel || target.threadId !== destination.threadId)) {
      return NextResponse.json({ error: 'A conversa mudou. Selecione o cliente novamente.' }, { status: 409 });
    }
    if (destination.channel !== 'whatsapp' && destination.threadId) {
      const inbox = await readSocialInbox({ channel: destination.channel, threadId: destination.threadId });
      const contact = inbox.contacts.find(item => item.id === destination.threadId && item.leadId === leadId);
      if (!contact) return NextResponse.json({ error: 'Conversa indisponível neste canal.' }, { status: 409 });
      if (target && !currentSuggestion(contact,target,leadId)) return NextResponse.json({ error: 'A mensagem ou o atendimento mudou. Atualize a conversa.' }, { status: 409 });
      const audioDeadline = Date.now()+20000;
      // Give the unanswered turn priority over old recordings in the shared time budget.
      let awaitingReply = true;
      for (const row of socialAssistantMessages(contact.messages).reverse()) {
        if (row.direction === 'outgoing' && row.status === 'sent') awaitingReply = false;
        let text = row.text;
        if (row.direction === 'incoming' && row.mediaType === 'audio') {
          text = await transcribeSocialAudio(actor.companyId,contact.id,row.id,audioDeadline) || '';
          if (!text.trim() && awaitingReply) return missingTurnAudio();
          if (!text) audioUnavailable++;
        }
        if (text.trim()) messages.unshift({ id: row.id, side: row.direction, text: text.slice(0,6000) });
      }
    } else {
    const company = encodeURIComponent(actor.companyId);
    const conversations = await supabaseRequest<Array<{ id: string; company_id: string; lead_id: string }>>(`conversations?company_id=eq.${company}&lead_id=eq.${leadId}&select=id,company_id,lead_id&limit=101`);
    if (!Array.isArray(conversations) || conversations.length > 100 || conversations.some(row => !uuid.test(row.id) || row.company_id !== actor.companyId || row.lead_id !== leadId)) throw new Error('scope');
    if (!conversations.length) return NextResponse.json({ error: 'Este cliente ainda não possui conversa para analisar.' }, { status: 409 });
    const conversationIds = new Set(conversations.map(row => row.id));
    const rows = await supabaseRequest<Array<{ id: string; company_id: string; conversation_id: string; direction: string; content: string; delivery_status: string | null; external_message_id: string | null }>>(`messages?company_id=eq.${company}&conversation_id=in.(${[...conversationIds].join(',')})&select=id,company_id,conversation_id,direction,content,delivery_status,external_message_id&order=created_at.desc,id.desc&limit=40`);
    if (!Array.isArray(rows) || rows.length > 40 || rows.some(row => !uuid.test(row.id) || row.company_id !== actor.companyId || !conversationIds.has(row.conversation_id))) throw new Error('scope');

    const audioDeadline = Date.now() + 20000;
    const answered = new Set<string>();
    for (const row of rows) {
      if (['outgoing', 'Saída'].includes(row.direction) &&
        (row.delivery_status === 'sent' || (!row.delivery_status && row.external_message_id))) answered.add(row.conversation_id);
      if (!['incoming', 'Entrada'].includes(row.direction) || typeof row.content !== 'string') continue;
      const cached = audioTranscriptText(row.content);
      if (cached) row.content = cached;
      else if (audioNeedsTranscription(row.content)) {
        const transcript = await transcribeConversationAudio({ companyId: actor.companyId, conversationId: row.conversation_id, messageId: row.id, deadline: audioDeadline });
        if (transcript) row.content = transcript;
        else if (!answered.has(row.conversation_id)) return missingTurnAudio();
        else { audioUnavailable++; row.content = ''; }
      }
    }
    messages = rows.slice().reverse().filter(row => typeof row.content === 'string' && row.content.trim()).map(row => ({ id: row.id, side: row.direction === 'incoming' || row.direction === 'Entrada' ? 'incoming' : 'outgoing', text: row.content.slice(0, 6000) }));
    }
    const assistance = await generateBrokerAssistance({ sector, profile: lead.data, messages, settings });
    // Recheck access after the external request; never return stale review data after reassignment.
    const fresh = await getEvolutionSnapshot(actor);
    const current = fresh.state.records.find(record => record.id === lead.id && record.kind === 'leads');
    if (!current || !canAccess(fresh.state, actor, current, 'write')) return NextResponse.json({ error: 'Seu acesso a este cliente mudou. Atualize a conversa.' }, { status: 403 });
    // Social thread ownership can change independently of the CRM record.
    const currentDestination = await leadMessageDestination(leadId);
    if (currentDestination.channel !== destination.channel || currentDestination.threadId !== destination.threadId) return NextResponse.json({ error: 'O canal ou a conversa mudou durante a análise. Atualize e analise novamente.' }, { status: 409 });
    if (target) {
      const latest = await readSocialInbox({channel: target.channel, threadId: target.threadId});
      if (!currentSuggestion(latest.contacts.find(row => row.id === target?.threadId), target, leadId)) {
        return NextResponse.json({ error: 'A conversa mudou durante a análise. Peça uma nova sugestão.' }, { status: 409 });
      }
    }
    if (!isDeepStrictEqual(settings, await readTenantAISettings(actor.companyId))) return NextResponse.json({ error: 'A configuração da IA mudou durante a análise. Analise novamente com as regras atuais.' }, { status: 409 });
    // Another customer's update must not discard this analysis. Compare the
    // complete target (including ownership/source metadata), then return the
    // fresh global version/revision so saving still uses the normal strict CAS.
    if (!isDeepStrictEqual(current, lead)) return NextResponse.json({ error: 'A ficha foi atualizada durante a análise. Analise novamente para revisar os dados atuais.' }, { status: 409 });
    return NextResponse.json({ assistance, review: { record: current, expectedVersion: fresh.state.version, expectedSourceRevision: fresh.state.sourceRevision }, messageCount: messages.length, audioUnavailable });
  } catch (error) {
    if (error instanceof BrokerAssistantError || error instanceof EvolutionServerError || error instanceof CrmError || error instanceof SocialError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('broker_assistant_failed');
    return NextResponse.json({ error: 'Não foi possível analisar a conversa com segurança. Nada foi enviado ou alterado.' }, { status: 503 });
  }
});
