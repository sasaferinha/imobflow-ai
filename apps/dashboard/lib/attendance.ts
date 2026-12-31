import { supabaseServiceRequest } from './supabase';
import { isSimpleGreeting, qualificationQuestion, qualificationSummary, QUALIFICATION_COMPLETE_MESSAGE, FINANCING_SIMULATOR_URL, extractedPreferences, toAIProfile, type InterestProfile } from './ai/qualification';
import { configuredAIProvider } from './ai/openai-provider';
import { changedPreferences, needsBrokerAnswer } from './ai/conversation-understanding';
import type { LLMConversationMessage } from './ai/provider';
import { basicPreferences, humanHandoffIntent, spokenPropertyQuestion } from './ai/basic-qualification';
import { clarificationReply } from './ai/natural-qualification';
import { businessTime } from './business-hours';
import { readBusinessHours } from './conversation-settings';
import {sendQueuedMessage} from './message-outbox';
import { setTimeout as delay } from 'node:timers/promises';
import { ATTENDANCE_DEBOUNCE_MS, claimAttendanceTurn, enqueueAttendanceTurn, releaseAttendanceTurn, reconcileAttendanceHandoffs } from './attendance-turns';
import { readTenantAISettings } from './ai/tenant-settings-server';
import type { TenantAISettings } from './ai/tenant-settings';
import { handoffCopy, mentionsUnsupportedService, serviceAllowed, tenantCopy, tenantQualificationQuestion, unsupportedServiceReply } from './ai/tenant-runtime';
import { audioNeedsTranscription, audioTranscriptText, transcribeConversationAudio } from './ai/audio-transcription';

const AUDIO_RETRY_MESSAGE = 'Recebemos seu áudio, mas não conseguimos transcrevê-lo com segurança. Pode enviar sua solicitação por texto ou pedir atendimento de um corretor?';
const FALLBACK_MESSAGE = 'Recebemos sua mensagem. Um corretor dará continuidade ao seu atendimento.';
const AFTER_HOURS_COMPLETE_MESSAGE = 'Muito obrigado pelas informações! Seu cadastro foi concluído. No momento não há corretores disponíveis. Nossa equipe dará continuidade ao seu atendimento no próximo horário comercial.';
export const attendanceTime = businessTime;
export type AttendanceInput = {
  companyId: string; leadId: string; conversationId: string; incomingExternalMessageId: string;
  message: string; hasImage: boolean; hasAudio?: boolean; fromAudio?: boolean; recipientPhone: string; phoneNumberId: string;
  accessToken: string | null; apiVersion: string; occurredAt: string;
};
type LeadRow = { interest_profile: InterestProfile; goal: string; property_type: string; region: string; budget_max: number; updated_at: string };
type AttendanceDraft = { profile: InterestProfile; skipAI?: boolean; declinedHandoff?: boolean; summaryUnseen?: boolean; aiSettings?: TenantAISettings; lastReply?: string; turnTexts: string[] };
function currentPreferences(row: LeadRow): InterestProfile {
  const known = (value: string) => Boolean(value && !['não informado','nao informado','null','undefined','-'].includes(value.trim().toLowerCase()));
  return { ...row.interest_profile,
    ...(['Comprar','Alugar'].includes(row.goal) ? { purpose: row.goal === 'Comprar' ? 'Venda' as const : 'Aluguel' as const } : {}),
    ...(known(row.property_type) ? { propertyType: row.property_type } : {}),
    ...(known(row.region) ? { regions: row.region.split(/[,;/]/).map(s => s.trim()).filter(Boolean) } : {}),
    ...(row.budget_max > 0 ? { budgetMax: Number(row.budget_max) } : {}) };
}

function profileAcknowledgement(patch: InterestProfile) {
  const details: string[]=[];
  if(patch.purpose)details.push(patch.purpose === 'Venda' ? 'compra' : 'aluguel');
  if(patch.propertyType)details.push(patch.propertyType.toLocaleLowerCase('pt-BR'));
  if(patch.city)details.push(`em ${patch.city}`);
  if(patch.regions?.length)details.push(patch.regions[0] === 'Qualquer região' ? 'sem preferência de bairro' : `na região de ${patch.regions.join(', ')}`);
  if(patch.budgetMax)details.push(`até ${new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL',maximumFractionDigits:0}).format(patch.budgetMax)}`);
  if(patch.bedrooms != null)details.push(patch.bedrooms === 0 ? 'sem preferência de quartos' : `${patch.bedrooms} ${patch.bedrooms === 1 ? 'quarto' : 'quartos'}`);
  if(patch.parkingSpaces != null)details.push(patch.parkingSpaces === 0 ? 'sem necessidade de garagem' : `${patch.parkingSpaces} ${patch.parkingSpaces === 1 ? 'vaga' : 'vagas'}`);
  if(patch.features?.length)details.push(patch.features.join(', ').toLocaleLowerCase('pt-BR'));
  return details.length ? `Perfeito, anotei: ${details.join(', ')}.` : 'Entendi.';
}

function informationalReply(message: string, current: InterestProfile, settings: TenantAISettings) {
  const text=message.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  const next=tenantQualificationQuestion(current, settings, qualificationQuestion(current));
  if(/\b(como funciona|como voces trabalham|o que voces fazem)\b/.test(text))return `Vou entender o imóvel que você procura e encaminhar seu perfil para um corretor com as informações organizadas.\n\n${next}`;
  if(/\b(tem|possuem|ha)\s+(?:algum|imovel|casa|apartamento)|\btem imoveis\b/.test(text))return `Posso ajudar a encontrar opções compatíveis. Primeiro preciso entender melhor o que você procura.\n\n${next}`;
  if(/\b(?:financiamento|financiar)\b/.test(text) && /\b(como|posso|consegue|faz|aceita)\b/.test(text))return `É possível simular o financiamento, mas a aprovação e as condições dependem do banco.\n\n${next}`;
  return null;
}

async function financingSimulatorUrl(companyId: string) {
  try {
    const [company] = await supabaseServiceRequest<Array<{ id: string; slug: unknown }>>(
      `companies?id=eq.${encodeURIComponent(companyId)}&select=id,slug&limit=1`, { timeoutMs: 4000 },
    );
    if (company?.id === companyId && typeof company.slug === 'string'
      && company.slug !== companyId && /^[a-z0-9][a-z0-9-]{0,159}$/.test(company.slug)) {
      const url = new URL(FINANCING_SIMULATOR_URL);
      url.searchParams.set('empresa', company.slug);
      return url.toString();
    }
  } catch {
    // The calculator remains usable if the optional company lookup fails.
  }
  return FINANCING_SIMULATOR_URL;
}

async function recentConversation(input: AttendanceInput): Promise<LLMConversationMessage[]> {
  try {
    if (!input.conversationId) return [];
    const before = Number.isFinite(Date.parse(input.occurredAt)) ? `&created_at=lte.${encodeURIComponent(input.occurredAt)}` : '';
    const rows = await supabaseServiceRequest<Array<{ direction: string; content: string; external_message_id: string | null }>>(
      `messages?company_id=eq.${encodeURIComponent(input.companyId)}&conversation_id=eq.${encodeURIComponent(input.conversationId)}&select=direction,content,external_message_id&order=created_at.desc&limit=6${before}`, { timeoutMs: 4000 });
    if (!Array.isArray(rows)) return [];
    return rows.filter(row => row.external_message_id !== input.incomingExternalMessageId && typeof row.content === 'string')
      .reverse().map(row => ({ role: row.direction === 'incoming' ? 'user' as const : 'assistant' as const, content: row.content.slice(0, 800) }));
  } catch { return []; }
}

export async function buildAttendanceReply(input: AttendanceInput, onHandoff?: (reason?: 'unsupported_service' | 'scope_closed') => void, draft?: AttendanceDraft): Promise<string> {
  // Only server-loaded settings enter a turn. A read failure must defer the turn,
  // never replace an unknown tenant policy with permissive legacy defaults.
  const aiSettings = draft?.aiSettings ?? await readTenantAISettings(input.companyId);
  const intent = humanHandoffIntent(input.message, draft?.turnTexts);
  // Later details may refine the profile, but a model must not reverse a refusal in this turn.
  if (draft && intent === 'declined') draft.declinedHandoff = true;
  if (aiSettings.automaticMode === 'human' || intent === 'requested') {
    onHandoff?.();
    return handoffCopy(aiSettings, FALLBACK_MESSAGE);
  }
  const lead = draft ? undefined : (await supabaseServiceRequest<LeadRow[]>(`leads?company_id=eq.${input.companyId}&id=eq.${input.leadId}&select=interest_profile,goal,property_type,region,budget_max,updated_at&limit=1`))[0];
  if (!lead && !draft) return FALLBACK_MESSAGE;
  const current = draft ? draft.profile : currentPreferences(lead!);
  const savePreferences = async (patch: InterestProfile) => {
    if (!Object.keys(patch).length) return;
    if (draft) draft.profile = { ...current, ...patch };
    else {
      const saved = await supabaseServiceRequest<boolean>('rpc/merge_attendance_profile', { method: 'POST', body: {
        p_company_id: input.companyId, p_lead_id: input.leadId, p_version: lead!.updated_at, p_profile: patch,
      } });
      if (!saved) throw new Error('attendance_profile_conflict');
    }
  };
  const localPatch = basicPreferences(input.message, current);
  // A short answer may confirm a single-service question only if that exact
  // question was previously sent. Company services alone never fill intent.
  const purposeQuestion = tenantQualificationQuestion(current, aiSettings, qualificationQuestion(current));
  if (!current.purpose && !localPatch.purpose && aiSettings.services.length === 1
    && draft?.lastReply?.trim().endsWith(purposeQuestion)) {
    const answer = input.message.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[.!]+$/, '');
    if (aiSettings.services[0] === 'Aluguel' && /^(?:sim|isso|correto|sim por favor)$/.test(answer)) localPatch.purpose = 'Aluguel';
    if (aiSettings.services[0] === 'Venda' && /^(?:(?:para )?(?:morar|investir)|sim|isso|correto|sim por favor)$/.test(answer)) localPatch.purpose = 'Venda';
  }
  const outsideScope = async (purpose: InterestProfile['purpose']) => {
    // Record the customer's actual intent, never the tenant's enabled service.
    // The worker keeps this draft in the same CAS transaction as its handoff.
    if (purpose && purpose !== current.purpose) await savePreferences({ purpose, summaryConfirmed: false, correctionRequested: false });
    onHandoff?.(aiSettings.unsupportedService === 'explain_close' ? 'scope_closed' : 'unsupported_service');
    return unsupportedServiceReply(aiSettings);
  };
  if (!serviceAllowed(aiSettings, localPatch.purpose ?? current.purpose)) return outsideScope(localPatch.purpose ?? current.purpose);
  if (input.hasAudio || audioNeedsTranscription(input.message)) return AUDIO_RETRY_MESSAGE;
  // On an incomplete voice enquiry, do not commit a guessed city or let a model
  // invent the transaction. A later message in the same turn can still clarify it.
  const clarifyAudio = input.fromAudio && !current.city && !current.purpose && !localPatch.purpose
    && !current.summaryConfirmed && !current.correctionRequested && !needsBrokerAnswer(input.message)
    && spokenPropertyQuestion(localPatch.propertyType);
  if (clarifyAudio) {
    const safe = { ...localPatch };
    delete safe.city;
    delete safe.regions;
    await savePreferences(changedPreferences(safe, current));
    if (aiSettings.services.length === 2) return clarifyAudio;
    return tenantQualificationQuestion(current, aiSettings, qualificationQuestion(current));
  }
  if (isSimpleGreeting(input.message) && !localPatch.summaryConfirmed) {
    const question = tenantQualificationQuestion(current, aiSettings, qualificationQuestion(current));
    if (question === QUALIFICATION_COMPLETE_MESSAGE) {
      onHandoff?.();
      return handoffCopy(aiSettings, 'Seu cadastro já está registrado. Vou direcionar sua conversa para um corretor continuar o atendimento.');
    }
    if (question === qualificationSummary(current)) return 'Olá! Já tenho suas preferências registradas.\n\nVocê quer manter essa busca ou mudar alguma informação?';
    const assistantName = tenantCopy(aiSettings.assistantName, aiSettings, 'assistente da imobiliária');
    const greeting = tenantCopy(aiSettings.greeting, aiSettings, `Olá! Sou o ${assistantName}. Vou te ajudar a encontrar um imóvel.`);
    return !current.purpose ? `${greeting}\n\n${question}` : question;
  }
  if (input.hasImage && (!input.message.trim() || input.message === '[Foto]')) return 'Recebemos sua foto. Pode descrever o que você gostaria de encontrar nesse imóvel?';
  try {
    let patch = localPatch;
    let confirmed = patch.summaryConfirmed === true;
    let rejected = patch.correctionRequested === true;
    let needsHuman = needsBrokerAnswer(input.message);
    if (needsHuman) patch = confirmed ? { summaryConfirmed: true, correctionRequested: false } : {};
    const simpleControl = /^(sim|nao|não|ok|isso|correto|certo|está certo|esta certo)[.!\s]*$/i.test(input.message.trim());
    // Recent context is scoped to this company and conversation, never other leads.
    if (!needsHuman && intent !== 'declined' && !simpleControl && !rejected && !draft?.skipAI && input.message.length <= 4000) {
      try {
        const provider = configuredAIProvider();
        if (provider) {
          const history = await recentConversation(input);
          const { data } = await provider.extractLeadProfile({ message: input.message,
            currentProfile: toAIProfile(current), recentMessages: [...history.slice(-5), { role: 'assistant', content: tenantQualificationQuestion(current, aiSettings, qualificationQuestion(current)) }] });
          // Explicit deterministic corrections win over stale fields echoed by a model.
          patch = { ...extractedPreferences(data), ...patch };
          if (Number.isFinite(data.confidence) && data.confidence >= .85) {
            needsHuman ||= data.requestsHumanHandoff;
            if (qualificationQuestion(current) === qualificationSummary(current)) {
              confirmed ||= data.summaryDecision === 'confirmed';
              rejected ||= data.summaryDecision === 'correction';
            }
          }
          console.info('whatsapp_ai_extraction_ok');
        }
      } catch { console.warn('whatsapp_ai_fallback'); }
    }
    if (!serviceAllowed(aiSettings, patch.purpose ?? current.purpose)) return outsideScope(patch.purpose ?? current.purpose);
    // Echoed fields from the model are not a profile update or a reason to repeat the summary.
    delete patch.summaryConfirmed;
    delete patch.correctionRequested;
    patch = changedPreferences(patch, current);
    // A short confirmation cannot approve a summary composed only in memory:
    // it has not been shown to the customer yet.
    if (draft?.summaryUnseen || draft?.declinedHandoff) confirmed = false;
    // A concrete correction takes priority over a classifier's generic rejection.
    const preferenceChanged = Object.keys(patch).some(key => key !== 'correctionField');
    if (rejected && !preferenceChanged) patch.correctionRequested = true;
    else if (rejected && preferenceChanged) { patch.summaryConfirmed = false; patch.correctionRequested = false; }
    else if (confirmed && !preferenceChanged) {
      patch.summaryConfirmed = true;
      patch.correctionRequested = false;
    } else if (preferenceChanged && (current.summaryConfirmed || current.correctionRequested)) {
      patch.summaryConfirmed = false;
      patch.correctionRequested = false;
    }
    if (draft?.declinedHandoff && current.summaryConfirmed && !Object.keys(patch).length) {
      return 'Suas preferências estão registradas. Podemos continuar por aqui sem chamar um corretor.';
    }
    if (!needsHuman && !Object.keys(patch).length) {
      const information=informationalReply(input.message,current,aiSettings);
      if(information)return information;
      if (/^(?:oi|olá|ola|bom dia|boa tarde|boa noite)\b/i.test(input.message.trim())
        && qualificationQuestion(current) === qualificationSummary(current)) {
        return 'Olá! Já tenho suas preferências registradas.\n\nVocê quer manter essa busca ou mudar alguma informação?';
      }
      needsHuman = current.summaryConfirmed === true || /\?|\b(onde|como|qual|quanto|quando|por que|porque|me diga|me explica)\b/i.test(input.message);
    }
    await savePreferences(patch);
    if (needsHuman) {
      onHandoff?.();
      return `${confirmed ? 'Cadastro confirmado. ' : ''}${handoffCopy(aiSettings, 'Para te passar essa informação com segurança, vou direcionar sua conversa para um corretor continuar o atendimento.')}`;
    }
    const next = tenantQualificationQuestion({ ...current, ...patch }, aiSettings, qualificationQuestion({ ...current, ...patch }));
    if(patch.financingIntent === 'Sim' && current.financingIntent !== 'Sim') {
      const simulatorUrl = await financingSimulatorUrl(input.companyId);
      return `Ótimo! Você pode fazer sua simulação de financiamento aqui:\n${simulatorUrl}\n\nO resultado é uma estimativa e não representa aprovação ou condições definitivas do banco.\n\n${next}`;
    }
    if(next === QUALIFICATION_COMPLETE_MESSAGE) return next;
    if (next === qualificationSummary({ ...current, ...patch })) return next;
    if(Object.keys(patch).length) return `${profileAcknowledgement(patch)}\n\n${next}`;
    return tenantQualificationQuestion(current, aiSettings, clarificationReply(current));
  } catch (error) { console.error('attendance_profile_unavailable'); throw error; }
}

/** Only called with an inbound event verified and saved by the Meta webhook.
 * Opportunities never call this function. All failures remain outside webhook ACK. */
export async function respondToIncomingMessage(input: AttendanceInput, outerDeadline?: number) {
  const elapsed = Date.now() - Date.parse(input.occurredAt);
  if (!/^\d{5,30}$/.test(input.recipientPhone) || !/^\d{5,30}$/.test(input.phoneNumberId)
    || !/^v\d{1,3}\.\d{1,2}$/.test(input.apiVersion) || !Number.isFinite(elapsed) || elapsed < -300_000 || elapsed >= 86400000) return;
  // Persisted jobs survive the webhook process. Never hold an HTTP response for this pause.
  const deadline = Math.min(Date.now() + 48000, outerDeadline ?? Infinity);
  await delay(ATTENDANCE_DEBOUNCE_MS);
  for (let attempt = 0; attempt < 3 && Date.now() < deadline - 28000; attempt++) {
    const turn = await claimAttendanceTurn(input).catch(() => {
      console.error('attendance_turn_claim_deferred');
      return null;
    });
    if (!turn) return;
    if (turn.status === 'ignored') return;
    if (turn.status === 'deferred') {
      await delay(Math.min(Math.max(turn.retryAfterMs || ATTENDANCE_DEBOUNCE_MS, 250), 4000));
      continue;
    }
    try {
      const aiSettings = await readTenantAISettings(input.companyId);
      const settings = await readBusinessHours(input.companyId);
      const now = attendanceTime(new Date(), settings);
      const [lead] = await supabaseServiceRequest<LeadRow[]>(`leads?company_id=eq.${input.companyId}&id=eq.${input.leadId}&select=interest_profile,goal,property_type,region,budget_max,updated_at&limit=1`, { timeoutMs: 4000 });
      if (!lead) throw new Error('attendance_lead_missing');
      const original = currentPreferences(lead);
      const draft: AttendanceDraft = { profile: { ...original }, aiSettings, lastReply: typeof turn.lastReply === 'string' ? turn.lastReply : undefined, turnTexts: [] };
      const normalizeReply = (text: string) => text.replace(/\s+/g, ' ').trim();
      const summaryVisible = turn.lastReply === undefined || (typeof turn.lastReply === 'string'
        && (normalizeReply(turn.lastReply).endsWith(normalizeReply(qualificationSummary(original)))
          || turn.lastReply.includes('Você quer manter essa busca ou mudar alguma informação?')));
      let humanRequested = Boolean(turn.overflow) || aiSettings.automaticMode === 'human';
      let scopeHandoff = false, scopeClosed = false;
      let unreadableAudio = false;
      let beforeClosing: InterestProfile | undefined;
      let content = humanRequested ? handoffCopy(aiSettings, turn.overflow ? 'Recebi suas mensagens. Vou chamar um corretor para analisar tudo com você.' : FALLBACK_MESSAGE) : '';
      let simulator: string | undefined;
      for (const [index, message] of turn.messages.entries()) {
        if (humanRequested) break;
        // The database lease prevents a second bot worker interpreting this turn
        // concurrently. Cached transcripts remain useful on a recovered turn.
        const cachedAudio = audioTranscriptText(message.message);
        const fromAudio = Boolean(cachedAudio || message.hasAudio || audioNeedsTranscription(message.message));
        if (cachedAudio) { message.message = cachedAudio; message.hasAudio = false; }
        else if (message.hasAudio || audioNeedsTranscription(message.message)) {
          const transcript = await transcribeConversationAudio({ companyId: input.companyId, conversationId: input.conversationId,
            externalMessageId: message.externalMessageId, deadline: Math.min(deadline - 20000, Date.now() + 14000) });
          if (transcript) { message.message = transcript; message.hasAudio = false; }
          else { message.hasAudio = true; unreadableAudio = true; }
        }
        // A "sim" only confirms the visible summary provisionally. Polite
        // acknowledgements keep it, but any new information must be parsed
        // against the last visible profile, not a closing we haven't sent.
        if (beforeClosing) {
          if (!message.hasAudio && !message.hasImage && isSimpleGreeting(message.message)) {
            draft.turnTexts.push(message.message);
            continue;
          }
          draft.profile = beforeClosing;
          beforeClosing = undefined;
        }
        const beforeMessage = draft.profile;
        // Interpret short consecutive answers in order, then send only the final reply.
        // Only the last item may call the model; earlier items use the local parser.
        draft.skipAI = unreadableAudio || draft.declinedHandoff || index < turn.messages.length - 1;
        draft.summaryUnseen = unreadableAudio || !summaryVisible || Object.keys(changedPreferences(draft.profile, original)).length > 0;
        // A service mismatch may be corrected by a later message in this burst.
        // Explicit requests for a person still take immediate priority.
        scopeHandoff = false; scopeClosed = false;
        content = await buildAttendanceReply({ ...input, ...message, fromAudio, incomingExternalMessageId: message.externalMessageId }, reason => {
          if (reason) { scopeHandoff = true; scopeClosed = reason === 'scope_closed'; }
          else humanRequested = true;
        }, draft);
        if (!beforeMessage.summaryConfirmed && draft.profile.summaryConfirmed && content === QUALIFICATION_COMPLETE_MESSAGE) {
          beforeClosing = beforeMessage;
        }
        draft.turnTexts.push(message.hasAudio || message.hasImage ? '.' : message.message);
        simulator ||= content.match(/https:\/\/www\.imobflow\.net\.br\/simulador-financiamento[^\s]*/)?.[0];
      }
      humanRequested ||= scopeHandoff;
      // Preserve a failed recording across later short answers in this turn.
      // A requested broker or a tenant service decision still takes priority.
      if (unreadableAudio && !humanRequested) content = AUDIO_RETRY_MESSAGE;
      // Decide after the whole burst. A later correction can invalidate a "sim".
      // Queue the actual handoff atomically with the final confirmed closing.
      if (beforeClosing && !unreadableAudio && !draft.declinedHandoff) {
        humanRequested = true;
      }
      if (!humanRequested && mentionsUnsupportedService(content, aiSettings)) {
        humanRequested = true; scopeClosed = aiSettings.unsupportedService === 'explain_close';
        content = unsupportedServiceReply(aiSettings);
      }
      if (!content.trim()) throw new Error('attendance_empty_reply');
      if (simulator && !unreadableAudio && !content.includes(simulator) && !humanRequested && draft.profile.financingIntent === 'Sim') {
        content = `Você pode simular o financiamento aqui:\n${simulator}\n\nO resultado é uma estimativa, não uma aprovação de crédito.\n\n${content}`;
      }
      if (now.afterHours && content.includes(QUALIFICATION_COMPLETE_MESSAGE)) {
        // Keep any preceding simulator link, but do not promise an immediate handoff.
        // Qualification remains available 24h; only the completed profile gets this notice.
        content = content.replace(QUALIFICATION_COMPLETE_MESSAGE, AFTER_HOURS_COMPLETE_MESSAGE);
      } else if(now.afterHours && humanRequested && !scopeClosed) {
        content += '\n\nNo momento não há corretores disponíveis. Sua solicitação já ficou registrada e a equipe continuará o atendimento no próximo horário comercial.';
      }
      const result = await enqueueAttendanceTurn(input, turn, content, { handoff: humanRequested,
        profilePatch: changedPreferences(draft.profile, original), profileVersion: lead.updated_at });
      if (result.status === 'queued') {
        await sendQueuedMessage(input.companyId, result.messageId, deadline);
        if (humanRequested) await reconcileAttendanceHandoffs(input);
        return;
      }
      if (result.status !== 'superseded') return;
      // A new input arrived while composing. Leave all inputs unconsumed and coalesce again.
    } catch {
      console.error('attendance_turn_deferred');
      return; // Durable recovery retries later; no generic error message is sent to the client.
    } finally {
      await releaseAttendanceTurn(input, turn).catch(() => { console.error('attendance_turn_release_failed'); });
    }
    await delay(ATTENDANCE_DEBOUNCE_MS);
  }
}
