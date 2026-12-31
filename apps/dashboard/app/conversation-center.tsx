'use client';
import { dashboardFetch as fetch } from '@/lib/dashboard-transport';
/* eslint-disable @next/next/no-img-element -- property previews use uploaded data URLs */

import { useEffect, useMemo, useRef, useState, type Dispatch, type FormEvent, type ComponentProps } from 'react';
import type { LeadProfile } from '@/lib/leads';
import type { ConversationMessage, ConversationAttendanceSummary } from '@/lib/conversations';
import type { PropertyRecord } from '@/lib/operations';
import type { DemoContact, DemoConversationAction, DemoConversationState } from '@/lib/demo-conversations';
import { announceDashboardChange, subscribeDashboardSync } from '@/lib/dashboard-sync';
import { ConversationMessageBubble } from './conversation-message';
import { ConversationSettings } from './conversation-settings';
import { ConversationWhatsAppHandoff } from './conversation-whatsapp-handoff';
import ConversationRegistration from './conversation-registration';
import ConversationAssistant from './conversation-assistant';
import ConversationAlerts from './conversation-alerts';
import ConversationUrgentAlert from './conversation-urgent-alert';
import BrowserPushSettings from './browser-push-settings';
import ConversationChannels, { type ConversationChannel } from './conversation-channels';
import SocialConversations, { createSocialDraftMemory } from './social-conversations';
import { leadChannel } from '@/lib/lead-channel';
import { isWhatsAppWindowError } from '@/lib/whatsapp-handoff';
import { ConversationAttendanceBadge, ConversationAttendanceBanner, describeConversationAttendance } from './conversation-attendance';
import { inboxByLead, compareInboxActivity, dutyPriorityBlocked, type ConversationInboxItem, type ConversationReadPosition } from '@/lib/conversation-inbox';

const isSocialLead = (lead: Pick<LeadProfile, 'source'>) => leadChannel(lead.source) !== 'whatsapp';

export default function ConversationCenter({ sessionCompany, ...props }: Omit<ComponentProps<typeof ConversationWorkspace>, 'onBusyChange'> & { sessionCompany?: string }) {
  const selectedLead = props.leads?.find(lead => `lead-${lead.id}` === props.state.selectedId);
  const [channel, setChannel] = useState<ConversationChannel>(() => selectedLead ? leadChannel(selectedLead.source) : 'whatsapp');
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [socialDrafts] = useState(createSocialDraftMemory);
  const selection = useRef(selectedLead?.id);
  const whatsappLeads = useMemo(() => props.leads?.filter(lead => !isSocialLead(lead)), [props.leads]);
  const whatsappInbox = useMemo(() => props.inbox?.filter(item => !props.leads?.some(lead => lead.id === item.leadId && isSocialLead(lead))), [props.inbox, props.leads]);
  useEffect(() => {
    if (!selectedLead || selection.current === selectedLead.id || workspaceBusy) return;
    if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      selection.current = selectedLead.id;
      setChannel(leadChannel(selectedLead.source));
    });
    return () => { active = false; };
  }, [selectedLead, workspaceBusy]);
  function changeChannel(next: ConversationChannel) {
    if (next === channel) return true;
    if (workspaceBusy || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) {
      props.notify('Conclua a operação ou feche a janela aberta antes de trocar de canal.');
      return false;
    }
    setChannel(next);
    return true;
  }
  return <>
    <div className="conversation-toolbar">
      <ConversationChannels channel={channel} onChange={changeChannel} busy={workspaceBusy} sessionCompany={sessionCompany} />
      <details className="conversation-options" onKeyDown={event => {
        if (event.key === 'Escape' && event.currentTarget.open) {
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary')?.focus();
        }
      }}>
        <summary>Alertas e horários</summary>
        {/* Native disclosure keeps alert subscriptions and preferences mounted when closed. */}
        <div className="conversation-tools" role="group" aria-label="Avisos do WhatsApp">
          {channel !== 'whatsapp' && <span style={{ fontSize: 12, color: 'var(--muted)' }}>Avisos do WhatsApp</span>}
          <ConversationAlerts inbox={whatsappInbox} ready={props.ready} demonstration={props.demonstration} />
          <BrowserPushSettings key={`${props.currentBrokerId || 'no-account'}-${Boolean(props.ready)}`} ready={props.ready} demonstration={props.demonstration} />
          {channel === 'whatsapp' && <ConversationSettings/>}
        </div>
      </details>
    </div>
    <ConversationUrgentAlert key={`${props.currentBrokerId || 'no-account'}-${Boolean(props.ready)}`} currentBrokerId={props.currentBrokerId}
      ready={props.ready} demonstration={props.demonstration} visibleLeadIds={whatsappLeads?.map(lead => lead.id)}
      onOpen={leadId => { if (changeChannel('whatsapp')) props.dispatch({ type: 'select', id: `lead-${leadId}` }); }} />
    {channel === 'whatsapp'
      ? <ConversationWorkspace {...props} leads={whatsappLeads} inbox={whatsappInbox} onBusyChange={setWorkspaceBusy} />
      : <SocialConversations memory={socialDrafts} key={`${props.currentBrokerId || 'preview'}:${channel}`} channel={channel} demonstration={props.demonstration} initialLeadId={selectedLead && leadChannel(selectedLead.source) === channel ? selectedLead.id : undefined} currentBrokerId={props.currentBrokerId} isAdministrator={props.isAdministrator} properties={props.properties} onBusyChange={setWorkspaceBusy} notify={props.notify} />}
  </>;
}

type ConversationContact = DemoContact & { sourceLead?: LeadProfile };
const emptyThread: DemoConversationState['threads'][string] = { messages: [], draft: '', unread: 0, humanMode: false };
const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || 'LD';
const liveTemperature = (temperature: string) => {
  const value = normalize(temperature);
  return value.includes('indefinido') ? 'Indefinido' : value.includes('frio') ? 'Frio' : value.includes('morno') ? 'Morno' : 'Quente';
};
const contactTemperature = (contact: ConversationContact) => liveTemperature(contact.sourceLead?.temperature || 'Frio');
const formatDate = (value: string | null) => value ? new Date(`${value.slice(0, 10)}T12:00:00`).toLocaleDateString('pt-BR') : 'Sem registro';

function ConversationIcon({ name }: { name: 'inbox' | 'search' | 'person' | 'property' | 'send' | 'message' }) {
  const paths = {
    inbox: <><path d="M4 4h16v16H4zM4 13h5l2 3h2l2-3h5"/><path d="M8 8h8"/></>,
    search: <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></>,
    person: <><circle cx="12" cy="8" r="3"/><path d="M5 21v-3a7 7 0 0 1 14 0v3"/></>,
    property: <><path d="m3 10 9-7 9 7M5 9v12h14V9M10 21v-7h4v7"/></>,
    send: <><path d="m3 3 18 9-18 9 4-9-4-9ZM7 12h14"/></>,
    message: <><path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-1 1V11.5a8.5 8.5 0 0 1 17 0Z"/><path d="M7 9h9M7 13h6"/></>,
  };
  return <svg className="conversation-ui-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

function ConversationWorkspace({ state, dispatch, notify, openAgenda, persistMessage, refreshProperties, claimLead, currentBrokerName, currentBrokerId, isAdministrator = false, leads = [], properties = [], inbox = [], demonstration = false, ready: parentReady = true, onBusyChange }: {
  state: DemoConversationState; dispatch: Dispatch<DemoConversationAction>;
  notify: (message: string) => void; openAgenda: () => void;
  persistMessage: (input: { leadId: string; content: string; images?: string[]; propertyId?: string }) => Promise<{ id: string; time: string }>;
  refreshProperties: () => Promise<void>;
  claimLead: (lead: LeadProfile) => Promise<void>;
  currentBrokerId?:string;
  isAdministrator?: boolean;
  currentBrokerName: string;
  leads?: LeadProfile[]; properties?: PropertyRecord[];
  demonstration?: boolean;
  ready?: boolean;
  inbox?: ConversationInboxItem[];
  onBusyChange?: (busy: boolean) => void;
}) {
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [sendNotice, setSendNotice] = useState('');
  const [whatsappHandoff, setWhatsAppHandoff] = useState<{ leadId: string; incomingId?: string; text: string } | null>(null);
  const [search, setSearch] = useState('');
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const profileToggleRef = useRef<HTMLButtonElement>(null);
  const profileWasOpen = useRef(false);
  useEffect(() => {
    if (profileOpen) { profileWasOpen.current = true; return; }
    if (profileWasOpen.current) { profileWasOpen.current = false; profileToggleRef.current?.focus(); }
  }, [profileOpen]);
  const [propertyPickerOpen, setPropertyPickerOpen] = useState(false);
  const [loadingProperties, setLoadingProperties] = useState(false);
  const summaries = useMemo(() => inboxByLead(inbox), [inbox]);
  const contacts = useMemo<ConversationContact[]>(() => {
    return leads.map((lead, index) => ({
      id: `lead-${lead.id}`, name: lead.name, initials: initials(lead.name), tone: index % 4,
      category: lead.lifecycleStatus || 'Lead da base', style: 'Atendimento da base',
      goal: lead.goal, propertyType: lead.propertyType, region: lead.region, budget: lead.budget,
      rooms: lead.details || 'Preferências registradas', payment: 'Consultar dados do lead', score: lead.score,
      stage: lead.lifecycleStatus, unread: 0, messages: [], sourceLead: lead,
      suggestion: `Olá, ${lead.name.split(' ')[0]}! Como posso ajudar na sua busca por um imóvel?`,
    }));
  }, [leads]);
  const contactIds = useMemo(() => contacts.map((contact) => ({ id: contact.id, unread: contact.unread })), [contacts]);
  useEffect(() => { dispatch({ type: 'sync', contacts: contactIds }); }, [contactIds, dispatch]);

  const selected = contacts.find((contact) => contact.id === state.selectedId) || contacts[0];
  const bodyRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLInputElement>(null);
  const thread = selected ? state.threads[selected.id] || emptyThread : emptyThread;
  const lead = selected?.sourceLead;
  const [historyPage, setHistoryPage] = useState<{ leadId: string; cursor: string | null; ready: boolean; positions?: ConversationReadPosition[] }>({ leadId: '', cursor: null, ready: false });
  const [loadingOlder, setLoadingOlder] = useState(false);
  useEffect(() => {
    onBusyChange?.(saving || loadingProperties || loadingOlder);
    return () => onBusyChange?.(false);
  }, [saving, loadingProperties, loadingOlder, onBusyChange]);
  const selectedLeadRef = useRef(lead?.id);
  useEffect(() => { selectedLeadRef.current = lead?.id; }, [lead?.id]);
  useEffect(() => {
    let active = true;
    queueMicrotask(() => { if (active) { setSendNotice(''); setWhatsAppHandoff(null); } });
    return () => { active = false; };
  }, [selected?.id]);
  const preserveScroll = useRef<number | null>(null);
  const newestSeen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (demonstration || !lead?.id) return;
    const id = lead.id;
    let active = true;
    newestSeen.current = undefined;
    queueMicrotask(() => {
      if (!active) return;
      setHistoryPage({ leadId: id, cursor: null, ready: false });
      setLoadingOlder(false);
    });
    const unsubscribe = subscribeDashboardSync({ skipUnchanged: true, entities: ['conversations'], interval: 10000,
      load: async signal => {
        // Capture the read boundary BEFORE loading messages. Arrivals during/after the read remain unread.
        const inboxResponse = await fetch(`/api/conversations/inbox?leadId=${encodeURIComponent(id)}`, {signal,cache:'no-store'});
        if (!inboxResponse.ok) throw new Error('Não foi possível carregar o estado de leitura.');
        const snapshot = await inboxResponse.json() as {data:ConversationInboxItem[]};
        const response = await fetch(`/api/conversations?leadId=${encodeURIComponent(id)}`, { signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Não foi possível carregar o histórico.');
        const result = await response.json() as { data: ConversationMessage[]; attendance: ConversationAttendanceSummary[]; nextCursor?: string | null };
        return {...result, positions:snapshot.data.map(item=>({conversationId:item.conversationId,position:item.incomingCount}))};
      },
      apply: result => {
        const messages = result.data.filter(message => message.leadId === id);
        const gap = Boolean(newestSeen.current && messages.length && !messages.some(message => message.id === newestSeen.current));
        newestSeen.current = messages.at(-1)?.id;
        dispatch({ type: 'hydrate', merge: true, contacts: [{ id: `lead-${id}`, messages, attendance: result.attendance?.find(item => item.leadId === id) || null }] });
        setHistoryPage(current => ({ leadId: id, cursor: !gap && current.leadId === id && current.ready ? current.cursor : result.nextCursor || null, ready: true, positions:result.positions }));
      },
      onError: () => setHistoryPage(current => ({ ...current, ready: false })),
    });
    return () => { active = false; unsubscribe(); };
  }, [lead?.id, demonstration, dispatch]);
  async function loadOlderMessages() {
    if (!lead || !historyPage.cursor || loadingOlder) return;
    const id = lead.id;
    setLoadingOlder(true);
    try {
      const response = await fetch(`/api/conversations?leadId=${encodeURIComponent(id)}&before=${encodeURIComponent(historyPage.cursor)}`, { cache: 'no-store' });
      if (!response.ok) throw new Error('Não foi possível carregar mensagens anteriores.');
      const result = await response.json() as { data: ConversationMessage[]; nextCursor: string | null };
      if (selectedLeadRef.current !== id) return;
      if (bodyRef.current) preserveScroll.current = bodyRef.current.scrollHeight - bodyRef.current.scrollTop;
      dispatch({ type: 'hydrate', merge: true, contacts: [{ id: `lead-${id}`, messages: result.data.filter(message => message.leadId === id) }] });
      setHistoryPage(current => ({ ...current, cursor: result.nextCursor }));
    } catch { if (selectedLeadRef.current === id) notify('Não foi possível carregar mensagens anteriores. Tente novamente.'); }
    finally { if (selectedLeadRef.current === id) setLoadingOlder(false); }
  }
  useEffect(() => {
    if (!bodyRef.current) return;
    bodyRef.current.scrollTop = preserveScroll.current === null ? bodyRef.current.scrollHeight : bodyRef.current.scrollHeight - preserveScroll.current;
    preserveScroll.current = null;
  }, [selected?.id, thread.messages.length]);
  const ready = parentReady && (!lead || demonstration || historyPage.leadId === lead.id && historyPage.ready);
  const acknowledged = useRef(new Map<string, number>());
  useEffect(() => {
    if (demonstration || !ready || !lead?.id || !historyPage.ready || historyPage.leadId !== lead.id || !historyPage.positions?.length) return;
    let active = true;
    let sending = false;
    const positions = historyPage.positions.filter(item => item.position > (acknowledged.current.get(item.conversationId) ?? -1));
    if (!positions.length) return;
    const controller = new AbortController();
    const markRead = async () => {
      if (!active || sending || document.visibilityState !== 'visible' || !document.hasFocus()) return;
      if (positions.every(item => item.position <= (acknowledged.current.get(item.conversationId) ?? -1))) return;
      // Do not mark a new arrival read while the user is browsing older history.
      const body = bodyRef.current;
      if (body && body.getClientRects().length === 0) return;
      if (body && body.scrollHeight - body.scrollTop - body.clientHeight > 80) return;
      sending = true;
      try {
        const response = await fetch('/api/conversations/inbox', {method:'POST',headers:{'Content-Type':'application/json'},signal:controller.signal,body:JSON.stringify({leadId:lead.id,positions})});
        if (!response.ok) return;
        for (const item of positions) acknowledged.current.set(item.conversationId,Math.max(item.position,acknowledged.current.get(item.conversationId) || 0));
        announceDashboardChange('conversation-inbox');
      } catch { /* A failed acknowledgement is retried on the next history refresh. */ }
      finally { sending = false; }
    };
    const onVisible = () => { void markRead(); };
    const body = bodyRef.current;
    onVisible();
    window.addEventListener('focus',onVisible);
    window.addEventListener('resize',onVisible);
    document.addEventListener('visibilitychange',onVisible);
    body?.addEventListener('scroll',onVisible);
    return () => { active=false;controller.abort();window.removeEventListener('focus',onVisible);window.removeEventListener('resize',onVisible);document.removeEventListener('visibilitychange',onVisible);body?.removeEventListener('scroll',onVisible); };
  }, [demonstration,ready,lead?.id,historyPage,profileOpen]);
  if(!ready&&!selected)return <div id="conversation-channel-content" className="conversation-demo conversation-clean"><section className="panel empty-live-data conversation-empty-state" role="status"><span className="conversation-empty-icon"><ConversationIcon name="inbox"/></span><h2>Sincronizando conversas</h2><p>Aguarde a confirmação do carregamento. Em caso de falha, os controles permanecerão desabilitados.</p></section></div>;
  if (!selected || !lead) return <div id="conversation-channel-content" className="conversation-demo conversation-clean"><section className="panel empty-live-data conversation-empty-state"><span className="conversation-empty-icon"><ConversationIcon name="message"/></span><h2>Nenhuma conversa disponível</h2><p>As conversas aparecerão aqui quando houver clientes cadastrados no banco de dados.</p></section></div>;
  const leadId = lead.id;
  const query = normalize(search);
  const phoneDigits = /^\+?[\d\s().-]+$/.test(query) ? query.replace(/\D/g, '') : '';
  const filtered = contacts.filter((contact) => {
    const current = state.threads[contact.id] || emptyThread;
    const unread = demonstration ? current.unread : summaries.get(contact.sourceLead!.id)?.unread || 0;
    if (onlyUnread && unread <= 0) return false;
    if (!query || normalize(`${contact.name} ${contact.style} ${contact.region}`).includes(query)) return true;
    return phoneDigits.length >= 4 && contact.sourceLead?.phone?.replace(/\D/g, '').endsWith(phoneDigits);
  }).sort((left,right) => {
    const latest = (contact: ConversationContact) => {
      const last = state.threads[contact.id]?.messages.at(-1) as (ConversationMessage | undefined);
      const summary = demonstration ? undefined : summaries.get(contact.sourceLead!.id);
      const local = {lastMessageAt:last?.createdAt,lastMessageId:last?.id};
      return compareInboxActivity(local,summary) < 0 ? local : summary || local;
    };
    return compareInboxActivity(latest(left),latest(right));
  });
  const stage = lead?.lifecycleStatus || selected.stage;
  const temperature = contactTemperature(selected);
  const unreadContacts = contacts.filter(contact => demonstration
    ? (state.threads[contact.id]?.unread || 0) > 0
    : (summaries.get(contact.sourceLead!.id)?.unread || 0) > 0).length;
  const ownership = thread.attendance ?? thread.messages.find(message => message.attendanceMode);
  const attendance = describeConversationAttendance({
    snapshot: { ...ownership, assignedTo: thread.attendance ? thread.attendance.assignedTo : lead.assignedTo },
    currentBrokerId, isAdministrator, lifecycleStatus: lead.lifecycleStatus, hasMessages: thread.messages.length > 0,
  });
  const assignedBroker = (demonstration ? thread.assignedTo : attendance.owner)?.trim() || null;
  const isCurrentBroker = demonstration ? Boolean(assignedBroker && normalize(assignedBroker) === normalize(currentBrokerName)) : attendance.isCurrentBroker;
  const dutyWaiting = !demonstration && dutyPriorityBlocked(summaries.get(lead.id));
  const canClaim = demonstration ? !isCurrentBroker : attendance.canClaim && (isAdministrator || !dutyWaiting);
  const canSend = demonstration || attendance.canSend;
  const latestIncomingId = thread.messages.filter(message => message.side === 'incoming').at(-1)?.id;
  const lastMessage = thread.messages.at(-1);
  const rejectedText = whatsappHandoff?.leadId === leadId && whatsappHandoff.incomingId === latestIncomingId
    ? whatsappHandoff.text
    : lastMessage?.side === 'outgoing' && lastMessage.deliveryStatus === 'failed' && isWhatsAppWindowError(lastMessage.deliveryError)
      ? lastMessage.text : undefined;
  const showWhatsAppHandoff = !demonstration && ready && canSend && rejectedText !== undefined;
  const sourceLabel = demonstration ? 'Perfil fictício para demonstração' : 'Dados do banco de leads';
  // This exact legacy registration note is metadata, not a housing preference.
  // Mixed or unfamiliar text stays visible; never change the stored lead data.
  const registrationNote = normalize(lead.details || '').replace(/\s+/g, ' ').replace(/[.!]+$/, '')
    === normalize('Lead criado automaticamente a partir de uma mensagem recebida no WhatsApp');
  const leadHighlights = lead
    ? [['Objetivo', lead.goal], ['Tipo de imóvel', lead.propertyType], ['Região / bairro', lead.region], ['Investimento', lead.budget], ...(lead.details && !registrationNote ? [['Preferências', lead.details]] : [])]
    : [['Objetivo', selected.goal], ['Tipo de imóvel', selected.propertyType], ['Região desejada', selected.region], ['Investimento', selected.budget]];
  const leadOperationalData = lead
    ? [['Último contato', formatDate(lead.lastContactAt)], ['Telefone', lead.phone ? `•••• ${lead.phone.slice(-4)}` : 'Não informado'], ...(lead.email ? [['E-mail', lead.email]] : []), ...(registrationNote ? [['Registro', lead.details!]] : [])]
    : [['Quartos', selected.rooms], ['Pagamento', selected.payment], ['Estilo de atendimento', selected.style]];

  function appendAudioSuggestion(suggestion: string) {
    if (!ready || savingRef.current || selectedLeadRef.current !== leadId) return false;
    const reply = suggestion.replace(/[\r\n]+/g, ' ').trim();
    const text = thread.draft ? thread.draft + ' ' + reply : reply;
    if (text.length > 4000) {
      notify('O rascunho ultrapassaria 4.000 caracteres. Encurte o texto antes de adicionar a sugestão.');
      return false;
    }
    setSendNotice('');
    dispatch({ type: 'draft', id: selected.id, text });
    composerRef.current?.focus();
    return true;
  }
  async function submitDraft() {
    if (!lead || !thread.draft.trim() || !ready || !canSend || savingRef.current) return;
    const content = thread.draft.trim();
    setSendNotice('');
    savingRef.current = true; setSaving(true);
    try {
      const saved = await persistMessage({ leadId, content });
      dispatch({ type: 'send', id: selected.id, messageId: saved.id, time: saved.time, text: content });
      if (selectedLeadRef.current === leadId) setWhatsAppHandoff(null);
      notify(demonstration ? 'Mensagem adicionada à prévia. Nenhum cliente foi contatado.' : 'Mensagem salva no histórico do lead.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Não foi possível salvar a mensagem.';
      if (selectedLeadRef.current !== leadId) return;
      setSendNotice(message);
      if (isWhatsAppWindowError(message)) setWhatsAppHandoff({ leadId, incomingId: latestIncomingId, text: content });
      notify(message);
    } finally {
      savingRef.current = false; setSaving(false);
    }
  }
  async function send(event: FormEvent) {
    event.preventDefault();
    await submitDraft();
  }
  async function shareProperty(property: PropertyRecord) {
    if (!lead || !ready || !canSend || savingRef.current) return;
    savingRef.current = true; setSaving(true);
    const text = `Separei uma opção que combina com o seu perfil:\n\n${property.purpose} · ${property.propertyType || 'Imóvel'}\n${property.district}${property.city ? `, ${property.city}` : ''}\n${property.meta}\n${property.price}${property.publicUrl ? `\n\nVeja os detalhes: ${property.publicUrl}` : ''}`;
    try {
      const saved = await persistMessage({ leadId, content: text, images: property.images, propertyId: property.id });
      dispatch({ type: 'share-property', id: selected.id, messageId: saved.id, time: saved.time, text, images: demonstration?property.images:[], propertyTitle: property.title });
      if (selectedLeadRef.current === leadId) setWhatsAppHandoff(null);
      setPropertyPickerOpen(false);
      notify(demonstration ? `${property.title} adicionado apenas à demonstração.` : `${property.title} salvo na conversa com ${selected.name}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Não foi possível salvar o imóvel na conversa.';
      if (selectedLeadRef.current !== leadId) return;
      if (isWhatsAppWindowError(message)) {
        setWhatsAppHandoff({ leadId, incomingId: latestIncomingId, text });
        setPropertyPickerOpen(false);
      }
      notify(message);
    } finally {
      savingRef.current = false; setSaving(false);
    }
  }
  async function openPropertyPicker() {
    setLoadingProperties(true);
    try {
      await refreshProperties();
      setPropertyPickerOpen(true);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Não foi possível atualizar a lista de imóveis.');
    } finally {
      setLoadingProperties(false);
    }
  }
  async function claimConversation() {
    if (!lead || !canClaim || !ready || savingRef.current) return;
    savingRef.current = true; setSaving(true);
    try {
      await claimLead(lead);
      notify(`${selected.name} agora está no seu atendimento.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Não foi possível assumir este atendimento.');
    } finally {
      savingRef.current = false; setSaving(false);
    }
  }
  async function releaseConversation(){
    if(demonstration || !attendance.canRelease || !ready || savingRef.current)return;
    savingRef.current = true; setSaving(true);
    try{const response=await fetch('/api/conversations/owner',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({leadId,release:true})});const result=await response.json() as {error?:string};if(!response.ok)throw Error(result.error || 'Não foi possível devolver o atendimento.');announceDashboardChange('conversations');notify('Atendimento automático retomado para as próximas mensagens.');}
    catch(e){notify(e instanceof Error?e.message:'Não foi possível devolver o atendimento.');}finally{savingRef.current = false; setSaving(false);}
  }
  return <div id="conversation-channel-content" className="conversation-demo conversation-clean">
    {!ready&&<p className="conversation-sync-notice" role="status">Não foi possível atualizar a conversa. Tentaremos novamente automaticamente. <button type="button" onClick={() => { announceDashboardChange('leads'); announceDashboardChange('conversations'); }}>Tentar novamente</button></p>}
    <div className={`inbox-layout${profileOpen ? ' has-profile' : ''}`}>
      <aside className="inbox-list panel" aria-label="Conversas">
        <div className="conversation-inbox-heading"><h2>Caixa de entrada</h2><span aria-label={`${contacts.length} conversas`}>{contacts.length}</span></div>
        <div className="inbox-search"><ConversationIcon name="search"/><input value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Buscar conversa" placeholder="Nome, região ou final do telefone" /></div>
        <div className="inbox-tabs"><button type="button" aria-pressed={!onlyUnread} className={!onlyUnread ? 'selected' : ''} onClick={() => setOnlyUnread(false)}>Todas <span>{contacts.length}</span></button><button type="button" aria-pressed={onlyUnread} className={onlyUnread ? 'selected' : ''} onClick={() => setOnlyUnread(true)}>Não lidas <span>{unreadContacts}</span></button></div>
        <div className="conversation-contact-list">
        {filtered.map((contact) => {
          const current = state.threads[contact.id] || emptyThread;
          const last = current.messages[current.messages.length - 1];
          const summary = demonstration ? undefined : summaries.get(contact.sourceLead!.id);
          const unread = demonstration ? current.unread : summary?.unread || 0;
          const preview = summary && compareInboxActivity(summary,{lastMessageAt:(last as ConversationMessage | undefined)?.createdAt,lastMessageId:last?.id}) <= 0 ? summary : undefined;
          const currentOwnership = current.attendance ?? current.messages.find(message => message.attendanceMode);
          const currentAttendance = describeConversationAttendance({
            snapshot: { ...currentOwnership, assignedTo: current.attendance ? current.attendance.assignedTo : contact.sourceLead?.assignedTo },
            currentBrokerId, isAdministrator, lifecycleStatus: contact.sourceLead?.lifecycleStatus, hasMessages: current.messages.length > 0,
          });
          const contactBroker = (demonstration ? current.assignedTo : currentAttendance.owner)?.trim();
          return <button type="button" className={`contact-row ${selected.id === contact.id ? 'selected' : ''}${unread > 0 ? ' has-unread' : ''}`} aria-pressed={selected.id === contact.id} onClick={() => dispatch({ type: 'select', id: contact.id })} key={contact.id}>
            <span className={`lead-avatar avatar-${contact.tone}`}>{contact.initials}</span>
            <span className="conversation-contact-copy"><strong>{contact.name}</strong><small className="conversation-message-preview">{current.draft.trim() ? <><em>Rascunho: </em>{current.draft}</> : preview?.lastMessageText || last?.text || 'Ainda sem mensagens'}</small><small className="conversation-contact-broker" title={contactBroker ? `Corretor responsável: ${contactBroker}` : 'Sem corretor responsável'}>{contactBroker ? `Corretor: ${contactBroker}` : 'Sem corretor responsável'}</small>{!demonstration && <ConversationAttendanceBadge attendance={currentAttendance}/>}</span>
            <span className="conversation-contact-meta"><time>{preview ? new Date(preview.lastMessageAt).toLocaleTimeString('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit'}) : last?.time || ''}</time>{unread > 0 && <b aria-label={`${unread} mensagens não lidas`}>{unread > 99 ? '99+' : unread}</b>}</span>
          </button>;
        })}
        {!filtered.length && <p className="empty-filter">Nenhuma conversa encontrada. Ajuste a busca ou selecione “Todas”.</p>}
        </div>
        <div className="conversation-inbox-footer">{filtered.length} {filtered.length === 1 ? 'conversa' : 'conversas'}{search || onlyUnread ? ' neste filtro' : ' na sua caixa de entrada'}</div>
      </aside>
      <section className="full-chat panel" aria-label={`Conversa com ${selected.name}`}>
        <div className="full-chat-head">
          <span className={`lead-avatar avatar-${selected.tone}`}>{selected.initials}</span>
          <div className="conversation-contact-heading"><strong>{selected.name}</strong><span className="conversation-owner-line">{assignedBroker ? `Corretor responsável: ${assignedBroker}${isCurrentBroker ? ' (você)' : ''}` : 'Sem corretor responsável'}</span></div>
          <div className="conversation-head-actions">
            {canClaim && <button type="button" className="conversation-claim-button" disabled={!ready || saving} onClick={() => void claimConversation()}>Assumir atendimento</button>}
            {dutyWaiting && <p className="conversation-duty-wait" role="status">Preferência do plantão: outros corretores poderão assumir após cinco minutos da chegada do lead.</p>}
            <ConversationRegistration key={leadId} leadId={leadId} customerName={selected.name} allowNewNegotiation demonstration={demonstration} disabled={!ready || saving} notify={notify} onSaved={() => {
              for (const entity of ['leads', 'appointments', 'properties', 'opportunities', 'performance']) announceDashboardChange(entity);
            }} />
            <ConversationAssistant key={`assistant-${leadId}`} leadId={leadId} customerName={selected.name} demonstration={demonstration} disabled={!ready || saving} notify={notify}
              onUseReply={text => { dispatch({ type: 'draft', id: selected.id, text: thread.draft.trim() ? `${thread.draft}\n\n${text}`.slice(0, 4000) : text }); composerRef.current?.focus(); }}
              onSaved={() => { announceDashboardChange('leads'); announceDashboardChange('opportunities'); }} />
            <button ref={profileToggleRef} type="button" aria-expanded={profileOpen} aria-controls="conversation-client-profile" onClick={() => setProfileOpen(open => !open)}><ConversationIcon name="person"/>Ficha do cliente</button>
          </div>
        </div>
        {!demonstration && <ConversationAttendanceBanner attendance={attendance} ready={ready} saving={saving} release={() => void releaseConversation()}/>}
        <div className="full-chat-body" ref={bodyRef}>{!demonstration && historyPage.leadId === leadId && historyPage.cursor && <button type="button" className="conversation-property-button conversation-load-history" disabled={loadingOlder} onClick={() => void loadOlderMessages()}>{loadingOlder ? 'Carregando…' : 'Carregar mensagens anteriores'}</button>}{thread.messages.length ? thread.messages.map(message => <ConversationMessageBubble key={message.id} message={message} demo={demonstration}
          audioAction={!demonstration && message.audios?.length && !isSocialLead(lead) ? { leadId, disabled: !ready || saving, onUse: appendAudioSuggestion } : undefined} />) : <div className="conversation-empty-thread"><ConversationIcon name="message"/><p>{ready ? 'Ainda não há mensagens deste lead no painel.' : 'Carregando histórico…'}</p></div>}</div>
        <div className="conversation-reply-area">
        <details className="conversation-quick-reply" key={selected.id}><summary>Resposta sugerida</summary><div><p>{selected.suggestion}</p><button type="button" onClick={() => { dispatch({ type: 'draft', id: selected.id, text: selected.suggestion }); composerRef.current?.focus(); }}>Usar resposta</button></div></details>
        {sendNotice && <p className="conversation-send-notice" role="alert">{sendNotice}</p>}
        {showWhatsAppHandoff && <ConversationWhatsAppHandoff phone={lead.phone || ''} text={thread.draft.trim() || rejectedText || ''} />}
        <form className="full-composer" onSubmit={send}><button type="button" className="conversation-property-button" disabled={loadingProperties || !ready || saving || !canSend} onClick={() => void openPropertyPicker()}><ConversationIcon name="property"/>{loadingProperties ? 'Atualizando…' : 'Imóvel'}</button><input ref={composerRef} value={thread.draft} onChange={(event) => { setSendNotice(''); dispatch({ type: 'draft', id: selected.id, text: event.target.value }); }} aria-label={`Mensagem para ${selected.name}`} placeholder={canSend ? 'Escreva uma resposta…' : attendance.mode === 'closed' ? 'Conversa encerrada' : canClaim ? 'Assuma o atendimento para enviar' : 'Envio disponível ao corretor responsável'} maxLength={4000}/><button className="send-button" type="button" onClick={() => void submitDraft()} disabled={!thread.draft.trim() || !ready || saving || !canSend} aria-label="Adicionar mensagem"><ConversationIcon name="send"/></button></form>
        </div>
      </section>
      <aside data-motion-menu="profile" id="conversation-client-profile" hidden={!profileOpen} className="lead-profile panel" aria-label={`Ficha comercial de ${selected.name}`}>
        <div className="conversation-profile-title"><h2>Ficha do cliente</h2><button type="button" aria-label="Fechar ficha do cliente" onClick={() => setProfileOpen(false)}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div>
        <div className="conversation-profile-identity"><span className={`lead-avatar avatar-${selected.tone}`}>{selected.initials}</span><div><strong>{selected.name}</strong><span>Perfil comercial</span></div></div>
        <div className="conversation-priority-line"><span>Score do lead</span><strong data-defined={Boolean(lead.scoreDefined)} aria-label={lead.scoreDefined ? `${lead.score}/100` : 'Indefinido'}>{lead.scoreDefined ? <>{lead.score}<small>/100</small></> : 'Indefinido'}</strong></div>
        <h3 className="conversation-profile-section">Interesses do cliente</h3>
        <dl className="conversation-lead-highlights" aria-label="Critérios de busca do lead">{leadHighlights.map(([label, value]) => <div className={label === 'Preferências' ? 'profile-preferences' : undefined} key={label}><dt>{label}</dt><dd>{value || 'Não informado'}</dd></div>)}</dl>
        <details className="conversation-lead-details conversation-extra-details" key={selected.id}><summary>Mais dados do cliente<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg></summary>
          <span className="conversation-data-source">{sourceLabel}{lead?.source ? ` · ${lead.source}` : ''}</span>
          <div className="conversation-classifications" aria-label="Classificação do cliente"><span className="conversation-stage conversation-badge" aria-label={`Etapa: ${stage}`}>{stage}</span><span className="conversation-temperature" data-temperature={temperature}>{temperature}</span></div>
          <dl>{leadOperationalData.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        </details>
        <button type="button" className="profile-action" onClick={openAgenda}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="4" y="5" width="16" height="16" rx="2"/><path d="M8 3v4m8-4v4M4 11h16"/></svg>Agendar visita</button>
      </aside>
    </div>
    {propertyPickerOpen && <ConversationPropertyPicker properties={properties} customerName={selected.name} close={() => setPropertyPickerOpen(false)} select={shareProperty} />}
  </div>;
}

function ConversationPropertyPicker({ properties, customerName, close, select }: { properties:PropertyRecord[]; customerName:string; close:()=>void; select:(property:PropertyRecord)=>void }) {
  const [search, setSearch] = useState('');
  const [purpose, setPurpose] = useState<'Todos' | 'Venda' | 'Aluguel'>('Todos');
  const shareable = properties.filter((property) => property.status !== 'Vendido' && property.status !== 'Alugado' && (purpose === 'Todos' || property.purpose === purpose) && normalize(`${property.title} ${property.code || ''} ${property.district} ${property.city || ''} ${property.propertyType || ''}`).includes(normalize(search)));
  return <div className="modal-backdrop" role="presentation" onMouseDown={close}><section className="modal-card conversation-property-picker" role="dialog" aria-modal="true" aria-label={`Enviar imóvel para ${customerName}`} onMouseDown={(event) => event.stopPropagation()}><div className="modal-head"><div><p className="eyebrow">Conversa com {customerName}</p><h2>Selecionar imóvel</h2></div><button type="button" aria-label="Fechar" onClick={close}>×</button></div><div className="picker-search">⌕<input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Pesquisar por nome, código, bairro ou cidade" autoFocus /></div><div className="picker-categories" role="group" aria-label="Filtrar por finalidade">{(['Todos', 'Venda', 'Aluguel'] as const).map((item) => <button type="button" key={item} aria-pressed={purpose === item} onClick={() => setPurpose(item)}>{item}</button>)}</div><div className="conversation-property-results">{shareable.map((property) => <button type="button" key={property.id} onClick={() => select(property)}><span className="picker-property-image">{property.images[0] ? <img src={property.images[0]} alt="" /> : '▦'}</span><span><strong>{property.title}</strong><small>{property.code ? `${property.code} · ` : ''}{property.district}{property.city ? `, ${property.city}` : ''}{property.status === 'Reservado' ? ' · Reservado' : ''}</small><em>{property.meta}</em></span><b>{property.price}</b></button>)}{!shareable.length && <p className="picker-empty">Nenhum imóvel disponível ou reservado encontrado com esses filtros.</p>}</div><p className="share-channel-note"><span>Fotos e informações incluídas.</span> Imóveis reservados aparecem identificados; vendidos e alugados não podem ser enviados.</p></section></div>;
}
