import { basicPreferences, humanHandoffIntent, spokenPropertyQuestion } from './basic-qualification';
import { qualificationQuestion, qualificationSummary } from './qualification';
import { mentionsUnsupportedService, serviceAllowed, tenantQualificationQuestion } from './tenant-runtime';
import type { TenantAISettings } from './tenant-settings';

// A draft for the selected recording only. No second paid call, lead edits or automatic dispatch.
export function audioReply(transcript: string, settings: TenantAISettings): string {
  const greeting = settings.tone === 'formal' ? 'Olá!' : 'Oi, tudo bem?';
  const generic = greeting + ' Como posso te ajudar?';
  if (humanHandoffIntent(transcript) === 'requested') return greeting + ' Qual é o melhor horário para conversarmos?';
  const profile = basicPreferences(transcript, {});
  if (!serviceAllowed(settings, profile.purpose) || mentionsUnsupportedService(transcript, settings)) {
    return greeting + ' Posso confirmar com a equipe como atender ao seu pedido?';
  }
  // Never echo uncertain names, locations or numbers into an outbound draft.
  const clarification = spokenPropertyQuestion(profile.propertyType);
  if (!profile.purpose && clarification && settings.services.length === 2) return greeting + ' ' + clarification;
  if (!profile.purpose && !clarification && !profile.city && !profile.budgetMax && profile.bedrooms == null) return generic;
  const question = qualificationQuestion(profile);
  if (question === qualificationSummary(profile)) return greeting + ' Posso confirmar os detalhes da sua busca antes de verificar as opções?';
  const next = tenantQualificationQuestion(profile, settings, question);
  return mentionsUnsupportedService(next, settings) ? generic : greeting + ' ' + next;
}
