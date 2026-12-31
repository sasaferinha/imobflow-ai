import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { ATTENDANCE_DEBOUNCE_MS } from './attendance-turns';
import { supabaseServiceRequest as db } from './supabase';
import { readSocialThreadForAI, sendSocialAutomatedMessage } from './social-messaging';
import { publicSocialProfile, socialUuid, type SocialMessage } from './social-model';
import { transcribeSocialAudio } from './social-audio';
import { basicPreferences, humanHandoffIntent } from './ai/basic-qualification';
import { configuredAIProvider } from './ai/openai-provider';
import { extractedPreferences, qualificationQuestion, qualificationSummary, toAIProfile, QUALIFICATION_COMPLETE_MESSAGE, type InterestProfile } from './ai/qualification';
import { changedPreferences, needsBrokerAnswer } from './ai/conversation-understanding';
import { readTenantAISettings } from './ai/tenant-settings-server';
import { handoffCopy, serviceAllowed, tenantQualificationQuestion, unsupportedServiceReply } from './ai/tenant-runtime';

type SocialAIInput = { companyId: string; threadId: string; leadId: string; messageId: string };
type SocialAIJob = SocialAIInput & { leaseId: string; attempts: number };
type Outcome = 'done' | 'retry' | 'failed';
type PreparedTurn = { message_id: string; reply: string; handoff: boolean };
const MAX_SEQUENCE_MS = 60_000;
const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;
class SocialAIDeadline extends Error {}
function remaining(deadline: number, minimum = 250) {
  const available = deadline-Date.now();
  if (available < minimum) throw new SocialAIDeadline();
  return Math.min(3000, available);
}

// finish_social_ai_turn only switches mode while its inbound is still the latest.
// A customer can reply between enqueue and that check. Follow the persisted link
// to the handoff, never a text match, and never send its acknowledgement twice.
async function finishInterruptedHandoff(input: SocialAIInput, outbound: SocialMessage | undefined, firstId: string, at: number, deadline: number) {
  if (outbound?.direction !== 'outgoing' || outbound.source !== 'ai' || !socialUuid(outbound.id)
    || !(Math.abs(at - Date.parse(outbound.at)) <= MAX_SEQUENCE_MS)) return false;
  const scope = `company_id=eq.${input.companyId}&thread_id=eq.${input.threadId}`;
  const [link] = await db<Array<{reply_to_id: string}>>(
    `social_messages?${scope}&id=eq.${outbound.id}&source=eq.ai&direction=eq.outgoing&select=reply_to_id&limit=1`,
    { timeoutMs: remaining(deadline) });
  if (!socialUuid(link?.reply_to_id) || link.reply_to_id === input.messageId) return false;
  const ids = [...new Set([link.reply_to_id, firstId, input.messageId])];
  const turns = await db<Array<{message_id: string; handoff: boolean}>>(
    `social_ai_turns?${scope}&message_id=in.(${ids.join(',')})&select=message_id,handoff`, { timeoutMs: remaining(deadline) });
  if (!turns.some(turn => turn.message_id === link.reply_to_id && turn.handoff)) return false;
  const jobs = await db<Array<{message_id: string; status: string; created_at: string; updated_at: string}>>(
    `social_ai_jobs?${scope}&lead_id=eq.${input.leadId}&message_id=in.(${ids.join(',')})&select=message_id,status,created_at,updated_at`,
    { timeoutMs: remaining(deadline) });
  const old = jobs.find(job => job.message_id === link.reply_to_id);
  const first = jobs.find(job => job.message_id === firstId);
  // A completed job before the first new inbound belongs to a prior attendance.
  // The owner may have explicitly switched automatic replies back on since then.
  if (!old || !first || (['done','failed'].includes(old.status) && Date.parse(old.updated_at) < Date.parse(first.created_at))) return false;
  await db(`social_threads?company_id=eq.${input.companyId}&id=eq.${input.threadId}&lead_id=eq.${input.leadId}&mode=eq.automatic&last_inbound_message_id=eq.${input.messageId}`,
    { method: 'PATCH', body: { mode: 'human' }, timeoutMs: remaining(deadline) });
  return true;
}

// Superseded jobs finish without preparing a turn. Only those recent inputs
// from the same automatic attendance may still contribute to the latest reply.
async function readSequence(input: SocialAIInput, messages: SocialMessage[], deadline: number) {
  const end = messages.findIndex(item => item.id === input.messageId && item.direction === 'incoming' && item.status === 'received');
  if (end < 0) return null;
  const at = Date.parse(messages[end].at);
  if (!Number.isFinite(at) || Date.now() - at >= REPLY_WINDOW_MS) return null;
  let start = end;
  while (start > 0) {
    const previous = messages[start - 1];
    const age = at - Date.parse(previous.at);
    if (previous.direction !== 'incoming' || previous.status !== 'received' || !socialUuid(previous.id)
      || !Number.isFinite(age) || age < 0 || age > MAX_SEQUENCE_MS) break;
    start--;
  }
  const ids = messages.slice(start, end + 1).map(item => item.id);
  const scope = `company_id=eq.${input.companyId}&thread_id=eq.${input.threadId}&message_id=in.(${ids.join(',')})`;
  const prepared = await db<PreparedTurn[]>(`social_ai_turns?${scope}&select=message_id,reply,handoff`, { timeoutMs: remaining(deadline) });
  const prior = prepared.find(turn => turn.message_id === input.messageId);
  // A retry can already have its own outbound in the history. A fresh turn
  // must never answer over a newer reply or an inbound that raced the read.
  if (!prior && end !== messages.length - 1) {
    // The provider timestamp of the newer inbound may precede our enqueue time.
    if (end === messages.length - 2) await finishInterruptedHandoff(input, messages[end + 1], input.messageId, at, deadline);
    return null;
  }
  let handoff = false;
  if (!prior && ids.length > 1) {
    const jobs = await db<Array<{ message_id: string }>>(`social_ai_jobs?${scope}&lead_id=eq.${input.leadId}&status=neq.failed&select=message_id`, { timeoutMs: remaining(deadline) });
    const eligible = new Set(jobs.map(job => job.message_id));
    for (let i = end - 1; i >= start; i--) {
      const saved = prepared.find(turn => turn.message_id === messages[i].id);
      if (saved || !eligible.has(messages[i].id)) {
        // The earlier profile patch has already committed. Preserve an
        // interrupted handoff without applying the same answers twice.
        handoff = saved?.handoff === true;
        start = i + 1;
        break;
      }
    }
  }
  const previous = messages[start - 1];
  if (!prior && await finishInterruptedHandoff(input, previous, messages[start].id, at, deadline)) return null;
  const lastReply = previous?.direction === 'outgoing' && previous.status === 'sent'
    && previous.source === 'ai' && Date.parse(previous.at) <= at && at - Date.parse(previous.at) < REPLY_WINDOW_MS ? previous.text : '';
  const sequence = messages.slice(start, end + 1);
  // The history reader returns at most 40 rows. Never guess from a truncated burst.
  if (sequence.length >= 40) return { prior, sequence: [], lastReply: '', handoff: true };
  return { prior, sequence, lastReply, handoff };
}

async function runTurn(input: SocialAIInput, deadline: number): Promise<Outcome> {
  const thread = await readSocialThreadForAI(input.companyId, input.threadId, deadline);
  if (!thread || thread.leadId !== input.leadId || thread.mode !== 'automatic' || thread.incomingMessageId !== input.messageId) return 'done';
  remaining(deadline, 4500);
  const settings = await readTenantAISettings(input.companyId);
  if (settings.automaticMode !== 'qualify') return 'done';
  const batch = await readSequence(input, thread.messages, deadline);
  if (!batch) return 'done';
  const { prior, sequence, lastReply } = batch;
  let patch: InterestProfile = {}, handoff = prior?.handoff ?? batch.handoff, reply = prior?.reply || '';
  if (!prior) {
    const current = publicSocialProfile(thread.lead.interest_profile) as InterestProfile;
    const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();
    let summaryVisible = Boolean(lastReply) && normalize(lastReply).endsWith(normalize(qualificationSummary(current)));
    const texts: string[] = [];
    let declined = false;
    // No more than one transcription per turn. Never parse an attachment
    // placeholder, use its URL as text, or silently skip unrecognized audio.
    const audioCount = sequence.filter(item => item.mediaType === 'audio').length;
    let unreadable = audioCount > 1;
    handoff ||= unreadable;
    // A clear written request avoids even a transcription. Never join text
    // across an unheard recording in this check.
    if (!handoff && audioCount === 1) {
      const written = sequence.map(item => item.mediaType === 'audio' ? '.' : item.text);
      handoff = written.some((text, index) => needsBrokerAnswer(text) || humanHandoffIntent(text, written.slice(0,index)) === 'requested');
    }
    for (const item of sequence) {
      let text = item.text.trim();
      if (item.mediaType === 'audio') {
        if (handoff) continue;
        remaining(deadline, 8000);
        text = (await transcribeSocialAudio(input.companyId, input.threadId, item.id, Math.min(deadline - 4500, Date.now() + 20000)))?.trim() || '';
      }
      if (!text || text.length > 4000 || /^\[(Foto recebida|Mídia recebida:)/i.test(text)) {
        unreadable = true;
        handoff = true;
        continue;
      }
      const intent = humanHandoffIntent(text, texts);
      texts.push(text);
      declined ||= intent === 'declined';
      if (intent === 'requested' || needsBrokerAnswer(text)) { handoff = true; continue; }
      const draft = { ...current, ...patch };
      const local = basicPreferences(text, draft);
      if (local.summaryConfirmed && !summaryVisible) continue;
      patch = { ...patch, ...local };
      if (Object.keys(changedPreferences(local, draft)).length) summaryVisible = false;
    }
    handoff ||= needsBrokerAnswer(texts.join(' '));
    const message = texts.at(-1);
    const simpleControl = /^(sim|não|nao|ok|isso|correto|certo|está certo|esta certo)[.!\s]*$/i.test(message || '');
    const provider = !handoff && !declined && !simpleControl ? configuredAIProvider() : null;
    if (provider && message) {
      remaining(deadline, 11000);
      try {
        const result = await provider.extractLeadProfile({ message, currentProfile: toAIProfile({ ...current, ...patch }),
          recentMessages: [...(lastReply ? [{ role: 'assistant' as const, content: lastReply.slice(0, 800) }] : []),
            ...texts.slice(-6, -1).map(text => ({ role: 'user' as const, content: text.slice(0, 800) }))] });
        patch = { ...extractedPreferences(result.data), ...patch };
        handoff ||= result.data.requestsHumanHandoff;
      } catch { /* Keep conservative local qualification if the provider is unavailable. */ }
    }
    patch = changedPreferences(patch, current);
    if (Object.keys(patch).some(key => !['summaryConfirmed','correctionRequested','correctionField'].includes(key))) {
      if (current.summaryConfirmed) patch.summaryConfirmed = false;
      else delete patch.summaryConfirmed;
    }
    const profile = { ...current, ...patch };
    reply = tenantQualificationQuestion(profile, settings, qualificationQuestion(profile));
    if (!serviceAllowed(settings, profile.purpose)) { reply = unsupportedServiceReply(settings); handoff = true; }
    else if (handoff || reply === QUALIFICATION_COMPLETE_MESSAGE) {
      reply = handoffCopy(settings, unreadable ? 'Recebi sua mensagem. Vou pedir a um corretor para conferir o conteúdo e continuar por aqui.' : 'Vou encaminhar sua conversa para um corretor continuar o atendimento por aqui.'); handoff = true;
    }
  }
  remaining(deadline, 4500);
  if (!isDeepStrictEqual(settings, await readTenantAISettings(input.companyId))) return 'done';
  const turn = await db<{ ready: boolean; reply?: string; handoff?: boolean }>('rpc/prepare_social_ai_turn', { method: 'POST', timeoutMs: remaining(deadline), body: {
    p_company_id: input.companyId, p_thread_id: input.threadId, p_message_id: input.messageId,
    p_patch: patch, p_reply: reply.slice(0,2000), p_handoff: handoff, p_expected_profile: thread.profileSnapshot,
  } });
  if (!turn.ready || !turn.reply) return 'done';
  // A prepared reply survives a deadline. Retry uses its existing text and the
  // immutable incoming-message ID, never a new outbound idempotency key.
  remaining(deadline, 4500);
  const result = await sendSocialAutomatedMessage({ companyId: input.companyId, threadId: input.threadId, incomingMessageId: input.messageId, requestId: input.messageId, content: turn.reply, deadline });
  if (!result.messages.length || result.messages.some(item => ['pending','sending'].includes(item.status))) return 'retry';
  if (turn.handoff) await db('rpc/finish_social_ai_turn', { method: 'POST', timeoutMs: remaining(deadline), body: { p_company_id: input.companyId, p_thread_id: input.threadId, p_message_id: input.messageId } });
  return result.messages.some(item => ['unknown','failed'].includes(item.status)) ? 'failed' : 'done';
}

async function executeJob(job: SocialAIJob, deadline: number): Promise<Outcome> {
  let outcome: Outcome = 'retry', code: string | null = null;
  try { outcome = await runTurn(job, deadline-2000); }
  catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/social_handoff|social_window_closed|social_connection_unavailable/.test(message)) { outcome = 'done'; code = 'precondition_changed'; }
    else code = error instanceof SocialAIDeadline ? 'deadline' : 'temporary_failure';
  }
  await db('rpc/finish_social_ai_job', { method: 'POST', timeoutMs: remaining(deadline), body: { p_company_id: job.companyId, p_message_id: job.messageId, p_lease_id: job.leaseId, p_outcome: outcome, p_error_code: code } });
  return outcome;
}

/** The verified webhook supplies scope; a durable DB job is required to proceed. */
export async function processSocialAI(input: SocialAIInput) {
  if (![input.companyId,input.threadId,input.leadId,input.messageId].every(socialUuid)) return;
  const deadline = Date.now()+55000;
  const job = await db<SocialAIJob | null>('rpc/claim_social_ai_job', { method: 'POST', timeoutMs: remaining(deadline), body: { p_lease_id: randomUUID(), p_company_id: input.companyId, p_message_id: input.messageId } });
  if (!job) return;
  if (job.companyId !== input.companyId || job.threadId !== input.threadId || job.leadId !== input.leadId || job.messageId !== input.messageId) throw new Error('social_ai_scope');
  // Runs after webhook acknowledgement. Recovery already has a shorter budget.
  if (job.attempts === 1) await delay(ATTENDANCE_DEBOUNCE_MS);
  await executeJob(job, deadline);
}

/** Existing secret-protected cron recovers interrupted jobs within a 20s budget. */
export async function recoverSocialAI(deadline = Date.now()+20000) {
  const stopAt = Math.min(deadline, Date.now()+20000);
  let processed = 0, deferred = 0, failed = 0;
  while (processed < 10 && Date.now()+15000 < stopAt) {
    const job = await db<SocialAIJob | null>('rpc/claim_social_ai_job', { method: 'POST', timeoutMs: remaining(stopAt), body: { p_lease_id: randomUUID(), p_company_id: null, p_message_id: null } });
    if (!job) break;
    const outcome = await executeJob(job, stopAt);
    processed++; if (outcome === 'retry') deferred++; if (outcome === 'failed') failed++;
  }
  return { processed, deferred, failed };
}
