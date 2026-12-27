import { socialAssistantMessages, type SocialContact } from '../social-model';
import type { TenantAISettings } from './tenant-settings';
import { requestsHuman } from './basic-qualification';
import { needsBrokerAnswer } from './conversation-understanding';
import { naturalPreferences } from './natural-qualification';
import { qualificationQuestion, QUALIFICATION_COMPLETE_MESSAGE, type InterestProfile } from './qualification';
import { serviceAllowed, tenantQualificationQuestion, unsupportedServiceReply } from './tenant-runtime';

function known(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || /^n[aã]o informad[oa]$/i.test(value.trim())) return undefined;
  return value.trim();
}

// Polling an inbox must never invoke a paid model, send a message or update the lead.
export function socialQuickReply(contact: SocialContact, settings: TenantAISettings): string | undefined {
  const messages = socialAssistantMessages(contact.messages);
  const last = messages.at(-1);
  if (contact.mode !== 'suggestions' || !contact.canSend || !settings.brokerAssistantEnabled ||
      last?.direction !== 'incoming' || !last.text.trim() || last.mediaType === 'audio') return;
  const { goal, propertyType, region, budgetMax, interestProfile: p } = contact.leadProfile;
  const profile: InterestProfile = {
    purpose: p.purpose === 'Venda' || p.purpose === 'Aluguel' ? p.purpose
      : goal === 'Aluguel' || goal === 'Alugar' ? 'Aluguel' : goal === 'Venda' || goal === 'Comprar' ? 'Venda' : undefined,
    propertyType: known(p.propertyType) ?? known(propertyType),
    city: known(p.city),
    regions: (Array.isArray(p.regions) ? p.regions : [region]).filter((v): v is string => Boolean(known(v))),
    budgetMax: typeof p.budgetMax === 'number' ? p.budgetMax : budgetMax || undefined,
    financingIntent: p.financingIntent === 'Sim' || p.financingIntent === 'Não' || p.financingIntent === 'Indeciso' ? p.financingIntent : undefined,
    preferencesRecorded: p.preferencesRecorded === true || typeof p.bedrooms === 'number' || typeof p.parkingSpaces === 'number',
  };
  // Only consider this customer's unbroken turn. Never echo raw message contents in the preview.
  const recent: string[] = [];
  for (const message of messages.slice().reverse()) {
    if (message.direction === 'outgoing' && message.status === 'sent') break;
    if (message.direction !== 'incoming') continue;
    if (message.mediaType === 'audio') return;
    if (recent.length < 6) recent.unshift(message.text.slice(0, 1500));
  }
  if (recent.some(requestsHuman)) return 'Oi! Sou do atendimento da imobiliária. Como posso ajudar você?';
  for (const text of recent) Object.assign(profile, naturalPreferences(text, profile));
  if (!serviceAllowed(settings, profile.purpose)) return unsupportedServiceReply(settings);
  if (/\b(?:agendar|marcar|visitar|visita)\b/i.test(last.text)) return 'Qual dia e horário seriam melhores para a visita? Vou verificar a disponibilidade.';
  if (recent.some(needsBrokerAnswer)) return 'Vou conferir essa informação para você. Pode me passar a referência do imóvel ou o link do anúncio?';
  const question = tenantQualificationQuestion(profile, settings, qualificationQuestion(profile));
  if (question === QUALIFICATION_COMPLETE_MESSAGE || question.includes('\n')) return 'Posso conferir as opções que combinam com o que você procura e enviar por aqui?';
  const greeting = /^(?:oi+|olá|ola|bom dia|boa (?:tarde|noite))\b/iu.test(last.text.trim()) ? 'Olá! Tudo bem? ' : '';
  return greeting + question;
}
