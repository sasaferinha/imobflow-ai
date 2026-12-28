'use client';
/* eslint-disable @next/next/no-img-element -- images received from connected channels */
import { useEffect, useRef, useState } from 'react';
import { dashboardFetch, isProductDemo } from '@/lib/dashboard-transport';
import { announceDashboardChange, subscribeDashboardSync } from '@/lib/dashboard-sync';
import type { SocialContact, SocialMessage, SocialMode, SocialChannel } from '@/lib/social-model';
import { socialAssistantMessages, socialClaimBlockedMessage, socialObject } from '@/lib/social-model';
import type { PropertyRecord } from '@/lib/operations';
import { channelLabel } from '@/lib/lead-channel';
import { ChannelIcon } from './conversation-channels';
import ConversationAssistant from './conversation-assistant';
import ConversationRegistration from './conversation-registration';
import s from './social-conversations.module.css';

const time = (value: string) => new Date(value).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
function messageLabel(message?: SocialMessage) {
  return message?.direction === 'incoming' && message.mediaType === 'audio' && message.text === '[Mídia recebida: audio. Consulte o canal para abrir.]'
    ? 'Áudio recebido' : message?.text;
}
const money = (value: number | null | undefined) => value ? new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value) : 'Não informado';
type SocialDraftValues = { drafts: Record<string,string>; photos: Record<string,string[]> };
export type SocialDraftMemory = { read: () => SocialDraftValues; write: (drafts: SocialDraftValues['drafts'], photos: SocialDraftValues['photos']) => void; requests: Map<string,{content:string;images:string[];id:string;terminal?:boolean}> };
export function createSocialDraftMemory(): SocialDraftMemory {
  let value: SocialDraftValues = { drafts: {}, photos: {} };
  return { read: () => value, write: (drafts, photos) => { value = { drafts, photos }; }, requests: new Map() };
}
function readContacts(body: unknown, channel: SocialChannel): SocialContact[] {
  const contacts = socialObject(socialObject(body).data).contacts;
  if (!Array.isArray(contacts) || contacts.some(item => !item || typeof item !== 'object' || item.channel !== channel || typeof item.id !== 'string' || typeof item.leadId !== 'string' || typeof item.name !== 'string' || !Array.isArray(item.messages) || !item.leadProfile)) throw new Error('A consulta do canal não pôde ser confirmada.');
  return contacts as SocialContact[];
}
const status = { received: 'Recebida', pending: 'Na fila', sending: 'Enviando', sent: 'Enviada', failed: 'Falhou', unknown: 'Envio sem confirmação' };
const replyModels = [
  { label: 'Boas-vindas', text: 'Oi! Tudo bem? Como posso ajudar na sua busca por um imóvel?' },
  { label: 'Preferências', text: 'Qual região você prefere e qual faixa de valor tem em mente? Assim consigo separar opções para você.' },
  { label: 'Visita', text: 'Você gostaria de visitar o imóvel? Me diga um dia e um horário que funcionem para você e eu confiro a disponibilidade.' },
];
const maxDraftLength = 2000;
type InboxRow = SocialContact & { expandedHistory?: boolean };
// The inbox polls a sliding window. Only splice pages with an established
// overlap. Otherwise keep the server cursor to let the broker recover the gap.
function retainHistory(previous: InboxRow | undefined, fresh: InboxRow): InboxRow {
  if (!previous?.expandedHistory || previous.id !== fresh.id || previous.leadId !== fresh.leadId ||
      previous.channel !== fresh.channel || !fresh.nextCursor || !fresh.messages.length) return fresh;
  const first = previous.messages.findIndex(m => m.id === fresh.messages[0].id);
  if (first < 0) return fresh;
  const updated = new Set(fresh.messages.map(m => m.id));
  return { ...fresh, expandedHistory: true, nextCursor: previous.nextCursor,
    messages: [...previous.messages.slice(0, first).filter(m => !updated.has(m.id)), ...fresh.messages] };
}
function replyBlock(contact: SocialContact, needsClaim: boolean, checkedAt: number) {
  if (contact.deliveryPending) return 'Um envio ainda está em andamento. Aguarde a atualização do histórico.';
  if (contact.deliveryReviewCount) return 'Confira os envios sem confirmação no histórico antes de preparar outra mensagem.';
  if (contact.connectionReady === false) return 'A conexão deste canal está incompleta ou desativada. O administrador pode reconectar em Integrações.';
  if (!contact.windowEndsAt || Date.parse(contact.windowEndsAt) <= checkedAt) return 'Aguarde uma nova mensagem do cliente neste canal para reabrir a janela de resposta.';
  if (contact.mode === 'automatic') {
    if (contact.aiSettingsUnavailable) return 'Não foi possível confirmar a configuração da IA. Assuma como corretor para responder.';
    if (contact.automaticEnabled === false) return 'A IA automática está desativada na imobiliária. Assuma como corretor para responder.';
    return 'A IA responde a partir da próxima mensagem do cliente. Para responder agora, assuma como corretor.';
  }
  if (needsClaim) return '';
  return contact.canSend ? '' : 'Atualize a conversa para confirmar a disponibilidade de envio.';
}

export default function SocialConversations({ channel, demonstration = false, initialLeadId, currentBrokerId, isAdministrator = false, properties = [], onBusyChange, notify, memory }: {
  channel: SocialChannel; demonstration?: boolean; initialLeadId?: string; currentBrokerId?: string; isAdministrator?: boolean;
  memory: SocialDraftMemory; properties?: PropertyRecord[]; onBusyChange: (busy: boolean) => void; notify: (text: string) => void;
}) {
  const demo = demonstration || isProductDemo(), label = channelLabel(channel);
  const [contacts, setContacts] = useState<InboxRow[] | null>(null), [syncError, setSyncError] = useState('');
  const [actionError, setActionError] = useState<{threadId:string; message:string} | null>(null);
  const [desktopId, setDesktopId] = useState('');
  const [changingMode, setChangingMode] = useState(false);
  const [selectedId, setSelectedId] = useState(''), [search, setSearch] = useState(''), [busy, setBusy] = useState(false);
  const [reviewOnly, setReviewOnly] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>(() => memory.read().drafts), [profileOpen, setProfileOpen] = useState(false), [picker, setPicker] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [audioErrors, setAudioErrors] = useState<Record<string,boolean>>({});
  const [photos, setPhotos] = useState<Record<string, string[]>>(() => memory.read().photos);
  const [checkedAt, setCheckedAt] = useState(0);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const pending = useRef(memory.requests), lock = useRef(false);
  const [appliedInitialLead, setAppliedInitialLead] = useState<string | null>(null);
  const history = useRef<HTMLDivElement>(null), nearBottom = useRef(true), mounted = useRef(true);
  const editor = useRef<HTMLTextAreaElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const analysisRequest = useRef<AbortController | null>(null);
  const [analysis, setAnalysis] = useState<{ key: string; loading?: boolean; reply?: string; notice?: string } | null>(null);
  useEffect(() => { memory.write(drafts,photos); }, [memory,drafts,photos]);
  // Reordering the inbox must never redirect a draft or an open editor to a different customer.
  const pendingLead = !busy && initialLeadId && initialLeadId !== appliedInitialLead ? initialLeadId : null;
  const selected = pendingLead ? contacts?.find(contact => contact.leadId === pendingLead)
    : contacts?.find(contact => contact.id === (selectedId || desktopId));
  const error = selected && actionError?.threadId === selected.id ? actionError.message : '';
  function setError(message: string) {
    setActionError(message && selected ? { threadId: selected.id, message } : null);
  }
  useEffect(() => {
    if (!pendingLead) return;
    const contact = contacts?.find(item => item.leadId === pendingLead);
    if (!contact) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setAppliedInitialLead(pendingLead); setSelectedId(contact.id); setPicker(false); setProfileOpen(false);
      nearBottom.current = true;
    });
    return () => { cancelled = true; };
  }, [contacts,pendingLead]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; onBusyChange(false); }; }, [onBusyChange]);
  useEffect(() => {
    if (demo) return;
    return subscribeDashboardSync({ entities: ['social-conversations', 'leads'], interval: 5000,
      load: async signal => {
        const response = await dashboardFetch(`/api/integrations/meta/social/inbox?channel=${channel}`, { signal, cache: 'no-store' });
        const body = socialObject(await response.json());
        if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : 'Não foi possível consultar este canal.');
        return readContacts(body,channel);
      }, apply: rows => {
        setContacts(previous => {
          const byId = new Map(previous?.map(row => [row.id, row]));
          return rows.map(row => retainHistory(byId.get(row.id), row));
        });
        setCheckedAt(Date.now()); setSyncError('');
        setDesktopId(id => id || rows[0]?.id || '');
        if (!rows.some(row => row.deliveryReviewCount)) setReviewOnly(false);
      }, onError: reason => { setContacts(null); setSyncError(reason instanceof Error ? reason.message : 'Falha na consulta.'); } });
  }, [channel, demo]);
  // On mobile the first thread may already be selected on desktop but still be hidden.
  useEffect(() => {
    if (nearBottom.current && history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [selectedId, selected?.id, selected?.messages.length]);
  useEffect(() => {
    if (selectedId && backButton.current && window.matchMedia('(max-width: 760px)').matches) {
      backButton.current.focus({ preventScroll: true });
      backButton.current.closest('section')?.scrollIntoView({ block: 'start' });
    }
  }, [selectedId]);
  const canEdit = Boolean(selected && (isAdministrator || selected.assignedBrokerId === currentBrokerId));
  const claimBlocked = socialClaimBlockedMessage(selected?.claimBlockedReason);
  const needsClaim = Boolean(selected && selected.assignedBrokerId !== currentBrokerId);
  const canClaim = needsClaim && (isAdministrator || !selected?.assignedBrokerId);
  const draft = selected ? drafts[selected.id] || '' : '';
  const images = selected ? photos[selected.id] || [] : [];
  const previousRequest = selected ? memory.requests.get(selected.id) : undefined;
  const needsNewIntent = Boolean(selected && previousRequest?.terminal
    && previousRequest.content === draft.trim() && JSON.stringify(previousRequest.images) === JSON.stringify(images));
  function setDraft(text: string) { if (selected) setDrafts(previous => ({ ...previous, [selected.id]: text })); }
  function choose(id: string) {
    if (busy) return;
    if (pendingLead) setAppliedInitialLead(pendingLead);
    setSelectedId(id); setDesktopId(id || selected?.id || '');
    setPicker(false); setProfileOpen(false); nearBottom.current = true;
    if (id && id !== selected?.id) setError('');
  }
  async function perform(path: string, body: object) {
    const response = await dashboardFetch(`/api/integrations/meta/social/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = socialObject(await response.json());
    if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : `Não foi possível concluir no ${label}.`);
    return socialObject(data.data);
  }
  async function loadOlder() {
    if (!selected || loadingOlder) return;
    const id = selected.id, before = selected.nextCursor;
    if (!before) return;
    setLoadingOlder(true);
    try {
      const response = await dashboardFetch('/api/integrations/meta/social/inbox?' + new URLSearchParams({ channel, threadId: id, before }), { cache: 'no-store' });
      const body = socialObject(await response.json());
      if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : 'Não foi possível carregar o histórico.');
      const contact = readContacts(body,channel).find(row => row.id === id && row.leadId === selected.leadId);
      if (!contact) throw new Error('Seu acesso à conversa mudou. Atualize a lista.');
      const page = { ...contact, expandedHistory: true, messages: [...contact.messages, ...selected.messages] };
      setContacts(previous => previous?.map(row => row.id === id ? retainHistory(page,row) : row) ?? null);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Falha ao carregar histórico.'); }
    finally { setLoadingOlder(false); }
  }
  async function changeMode(mode: SocialMode) {
    if (!selected || lock.current || demo || (needsClaim && (!canClaim || claimBlocked || mode !== 'human'))) return;
    lock.current = true; setBusy(true); setChangingMode(true); onBusyChange(true); setError('');
    try { await perform('handoff', { threadId: selected.id, mode }); announceDashboardChange('social-conversations'); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Falha ao alterar atendimento.'); }
    finally { lock.current = false; if (mounted.current) { setChangingMode(false); setBusy(false); onBusyChange(false); } }
  }
  const blocked = selected ? replyBlock(selected, needsClaim, checkedAt) : '';
  const showModels = selected?.mode === 'suggestions' && selected.canSend && canEdit && !needsClaim && !blocked && !needsNewIntent && !demo;
  const lastMessage = selected && socialAssistantMessages(selected.messages).at(-1);
  const analysisKey = showModels && selected?.assistantEnabled !== false && !selected?.aiSettingsUnavailable && lastMessage
    ? JSON.stringify([channel,selected?.id,selected?.leadId,lastMessage.id]) : '';
  const visibleAnalysis = analysis?.key === analysisKey ? analysis : null;
  const suggestion = analysisKey && (visibleAnalysis?.reply || selected?.replySuggestion);
  useEffect(() => {
    return () => {
      analysisRequest.current?.abort();
      analysisRequest.current = null;
      setAnalysis(previous => previous?.key === analysisKey ? null : previous);
    };
  }, [analysisKey]);
  async function suggestReply() {
    if (!selected || !analysisKey || analysisRequest.current || busy || lock.current) return;
    const controller = new AbortController();
    analysisRequest.current = controller;
    setAnalysis({ key: analysisKey, loading: true });
    try {
      const response = await dashboardFetch('/api/conversations/assist', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ leadId: selected.leadId, sector: 'automatic', socialTarget: {channel, threadId: selected.id, messageId: lastMessage?.id} }),
      });
      const data = socialObject(await response.json());
      if (!response.ok) throw Error(typeof data.error === 'string' ? data.error : 'Não foi possível gerar a sugestão.');
      const reply = socialObject(data.assistance).reply;
      if (typeof reply !== 'string' || !reply.trim() || socialObject(socialObject(data.review).record).id !== 'lead:' + selected.leadId) {
        throw Error('A sugestão não pôde ser confirmada. Tente novamente.');
      }
      if (!controller.signal.aborted) setAnalysis({ key: analysisKey, reply: reply.trim(),
        notice: Number(data.audioUnavailable) > 0 ? 'Há áudio que a IA não conseguiu analisar. Ouça antes de responder.' : undefined });
    } catch (reason) {
      if (!controller.signal.aborted) setAnalysis({ key: analysisKey, notice: reason instanceof Error ? reason.message : 'Erro ao analisar a conversa.' });
    } finally { if (analysisRequest.current === controller) analysisRequest.current = null; }
  }
  const withReply = (text: string) => draft ? `${draft}\n\n${text}` : text;
  function addModel(text: string) {
    if (!showModels || lock.current || busy) return;
    const next = withReply(text);
    if (next.length > maxDraftLength) return;
    setDraft(next);
    editor.current?.focus();
  }
  const sendReady = Boolean(selected?.canSend && canEdit && !needsClaim && !blocked && !needsNewIntent && draft.trim() && !busy && !demo);
  async function send() {
    if (!selected || !sendReady || lock.current) return;
    const id = selected.id, content = draft.trim(), media = [...images];
    let request = pending.current.get(id);
    if (!request || request.content !== content || JSON.stringify(request.images) !== JSON.stringify(media)) {
      request = { content, images: media, id: crypto.randomUUID() }; pending.current.set(id, request);
    }
    lock.current = true; setBusy(true); onBusyChange(true); setError('');
    try {
      const result = await perform('messages', { threadId: id, content, images: media, requestId: request.id });
      if (result.threadId !== id || !Array.isArray(result.messages) || !result.messages.length || result.messages.some(message => !message || typeof message.id !== 'string' || message.direction !== 'outgoing' || !['sent','pending','sending','failed','unknown'].includes(message.status))) throw new Error('O envio ainda não pôde ser confirmado. O rascunho foi mantido.');
      const messages = result.messages as SocialMessage[];
      const uncertain = messages.some(message => message.status !== 'sent');
      if (uncertain) {
        const terminal = messages.every(message => message.status === 'sent' || message.status === 'failed' || message.status === 'unknown' && Boolean(message.deliveryReviewedAt));
        if (terminal) pending.current.set(id,{ ...request, terminal:true });
        setError(terminal ? 'Este envio terminou. Confira o histórico e escolha Preparar novo envio se quiser usar o rascunho novamente.' : 'O envio teve falha ou ainda aguarda confirmação. Confira o histórico antes de repetir.');
      }
      else {
        setDrafts(previous => previous[id]?.trim() === content ? { ...previous, [id]: '' } : previous);
        setPhotos(previous => ({ ...previous, [id]: [] })); pending.current.delete(id);
      }
      nearBottom.current = true; announceDashboardChange('social-conversations'); announceDashboardChange('leads');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível confirmar o envio. O rascunho foi mantido.'); }
    finally { lock.current = false; if (mounted.current) { setBusy(false); onBusyChange(false); } }
  }
  async function reviewDelivery(messageId: string) {
    if (!selected || lock.current || demo || !canEdit || needsClaim || selected.mode === 'automatic') return;
    const threadId = selected.id;
    lock.current = true; setBusy(true); setReviewingId(messageId); onBusyChange(true); setError('');
    try {
      const result = await perform('messages/review',{ threadId, messageId });
      if (result.messageId !== messageId || !['unknown','sent','failed'].includes(String(result.status))
        || result.status === 'unknown' && typeof result.reviewedAt !== 'string') throw new Error('A conferência não pôde ser confirmada. Atualize a conversa.');
      if (result.status === 'unknown') {
        const request = pending.current.get(threadId);
        if (request) pending.current.set(threadId,{ ...request, terminal:true });
        notify('Conferência registrada. A entrega continua sem confirmação da Meta. Nenhuma mensagem foi enviada.');
      } else notify('O resultado do envio foi atualizado. Confira o histórico antes de preparar outra mensagem.');
      announceDashboardChange('social-conversations');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível registrar a conferência.'); }
    finally { lock.current = false; if (mounted.current) { setBusy(false); setReviewingId(null); onBusyChange(false); } }
  }
  function prepareNewIntent() {
    if (!selected || lock.current || demo || !selected.canSend || !canEdit || !needsNewIntent) return;
    // Only this explicit action releases the old idempotency key. A refresh,
    // timeout or review by itself must never retry an uncertain provider send.
    pending.current.delete(selected.id);
    setDrafts(previous => ({ ...previous }));
    notify('Rascunho preparado. Revise o texto e as fotos antes de clicar em Enviar.');
  }
  const inbox = contacts || [];
  const reviewTotal = inbox.reduce((sum, item) => sum + (item.deliveryReviewCount || 0), 0);
  const reviewing = reviewOnly && reviewTotal > 0;
  const lastInbound = inbox.reduce((last, item) => Math.max(last, Date.parse(item.lastInboundAt || '') || 0), 0);
  const filtered = inbox.filter(contact => (!reviewing || Boolean(contact.deliveryReviewCount))
    && contact.name.toLocaleLowerCase('pt-BR').includes(search.trim().toLocaleLowerCase('pt-BR')));
  const manageLink = isAdministrator && !demo && <a className={s.manage} target="_blank" rel="noopener noreferrer"
    href={channel === 'instagram' ? '/painel?acesso=administrador&area=integrations&conectar=instagram#integrations' : '/painel?acesso=administrador&area=integrations&conectar=facebook#integrations'}
    aria-label={`Gerenciar ${label} em outra aba`}>Gerenciar {label} ↗</a>;
  const available = properties.filter(property => property.status === 'Disponível' || property.status === 'Reservado');
  return <section id="conversation-channel-content" className={s.root} data-selected={Boolean(selectedId)} aria-label={`Conversas do ${label}`}>
    {demo ? <div className={s.empty}><ChannelIcon channel={channel}/><h2>{label}</h2><p>No ambiente real, conecte a conta da imobiliária para atender seus clientes por este canal. A demonstração não envia mensagens.</p></div>
      : !contacts?.length ? <div className={s.empty}><ChannelIcon channel={channel}/><h2>{contacts ? `Nenhuma conversa do ${label}` : syncError ? 'Canal indisponível' : 'Carregando conversas…'}</h2><p>{syncError || (contacts ? 'As novas mensagens da conta conectada aparecerão aqui. O administrador pode conferir a conexão em Integrações.' : '')}</p>{manageLink}</div>
      : <div className={s.grid}>
        <aside className={s.list}>
          <h2>{label} · Caixa de entrada</h2>
          <div className={s.overview}>
            {lastInbound > 0 && <small>Última entrada nesta lista · {time(new Date(lastInbound).toISOString())}</small>}
            {manageLink}
            {reviewTotal > 0 && <button type="button" disabled={busy} className={s.reviewFilter} aria-pressed={reviewing}
              onClick={() => {
                if (!reviewing && !selected?.deliveryReviewCount) {
                  choose(''); setDesktopId(inbox.find(item => item.deliveryReviewCount)?.id || '');
                }
                setReviewOnly(!reviewing); setSearch('');
              }}>
              {reviewing ? 'Ver todas as conversas' : `Conferir envios (${reviewTotal})`}
            </button>}
          </div>
          <label className={s.search}><input aria-label={`Buscar contato no ${label}`} placeholder="Buscar cliente" value={search} onChange={event => setSearch(event.target.value)}/></label>
          <div className={s.contacts}>
            {filtered.length === 0 && <p className={s.hint}>Nenhuma conversa nesta busca.</p>}
            {filtered.map(contact => <button type="button" disabled={busy} className={s.contact} aria-pressed={contact.id === selected?.id} key={contact.id} onClick={() => choose(contact.id)}>
              <strong>{contact.name}</strong>
              {Boolean(contact.deliveryReviewCount) && <small className={s.reviewBadge}>Conferir envio ({contact.deliveryReviewCount})</small>}
              {contact.deliveryPending && <small className={s.attention}>Envio em andamento</small>}
              <span>{drafts[contact.id] ? `Rascunho: ${drafts[contact.id]}` : messageLabel(contact.messages.at(-1)) || 'Mensagem recebida'}</span>
              <small>{contact.assignedTo || 'Aguardando responsável'}{contact.lastMessageAt ? ` · ${time(contact.lastMessageAt)}` : ''}</small>
              {contact.urgent && <small className={s.attention}>Aguardando resposta</small>}
            </button>)}
          </div>
        </aside>
        <section className={s.thread}>{!selected ? <div className={s.empty} role="status">
          <p>A conversa saiu desta lista. Escolha o contato antes de responder.</p>
          <button className={`${s.button} ${s.back}`} type="button" onClick={() => choose('')}>Voltar</button>
        </div> : <>
          <header className={s.head}><button ref={backButton} className={`${s.button} ${s.back}`} disabled={busy} onClick={() => choose('')} type="button">Voltar</button><div><h3>{selected.name}</h3><p>{label} · {selected.assignedTo || 'Sem responsável'}</p></div><div className={s.actions}>
            <ConversationRegistration leadId={selected.leadId} customerName={selected.name} allowNewNegotiation disabled={busy || !canEdit} notify={notify} onSaved={() => announceDashboardChange('leads')}/>
            <ConversationAssistant key={selected.id} leadId={selected.leadId} customerName={selected.name} disabled={busy || !canEdit} notify={notify} onUseReply={text => {
              const next = withReply(text);
              if (next.length > maxDraftLength) return notify('A sugestão ultrapassa 2.000 caracteres com o rascunho. Encurte o texto antes de inserir.');
              setDraft(next);
            }} onSaved={() => announceDashboardChange('leads')}/>
            <button className={s.button} type="button" onClick={() => setProfileOpen(value => !value)} aria-expanded={profileOpen}>Ficha do cliente</button>
          </div></header>
          <div className={s.mode}><label>Atendimento <select aria-label={`Modo de atendimento no ${label}`} disabled={busy || !canEdit || needsClaim} value={selected.mode} onChange={event => void changeMode(event.target.value as SocialMode)}><option value="human">Corretor</option><option value="suggestions">Corretor com assistente</option>{isAdministrator && <option value="automatic">IA automática</option>}</select></label>{needsClaim && !canClaim && <span>Atendimento de outro corretor.</span>}{selected.urgent && selected.waitingSince && <span className={s.attention} role="status">Aguardando resposta desde {time(selected.waitingSince)}</span>}</div>
          {profileOpen && <aside data-motion-menu="profile" className={s.profile} aria-label="Ficha do cliente"><dl>{Object.entries({ Origem: label, Objetivo: selected.leadProfile.goal, 'Tipo de imóvel': selected.leadProfile.propertyType, Região: selected.leadProfile.region, 'Orçamento máximo': money(selected.leadProfile.budgetMax) }).map(([key,value]) => <div key={key}><dt>{key}</dt><dd>{value || 'Não informado'}</dd></div>)}</dl><a href="#opportunities">Ver imóveis compatíveis</a></aside>}
          <div className={s.history} ref={history} onScroll={event => { const el = event.currentTarget; nearBottom.current = el.scrollHeight-el.scrollTop-el.clientHeight < 100; }}>
            {selected.nextCursor && <button type="button" className={s.button} disabled={loadingOlder} onClick={() => void loadOlder()}>{loadingOlder ? 'Carregando…' : 'Carregar mensagens anteriores'}</button>}
            {selected.messages.map(message => {
              const receivedAudio = message.direction === 'incoming' && message.mediaType === 'audio';
              const audioKey = selected.channel + ':' + selected.id + ':' + message.id;
              const privateAudio = receivedAudio && !demo;
              const audioUrl = privateAudio
                ? '/api/integrations/meta/social/audio?' + new URLSearchParams({channel:selected.channel, threadId:selected.id, messageId:message.id})
                : message.mediaUrls[0];
              return <article className={s.message} key={message.id} data-outgoing={message.direction === 'outgoing'}>
                <p>{messageLabel(message)}</p>
                {privateAudio && !canEdit
                  ? <p>{selected.assignedBrokerId ? 'Áudio reservado ao responsável pelo atendimento.' : 'Assuma o atendimento para ouvir o áudio.'}</p>
                  : message.mediaType === 'audio' ? audioUrl && !audioErrors[audioKey]
                  ? <audio controls preload="none" key={audioKey} src={audioUrl} aria-label={`Ouvir áudio do ${label}`}
                    onError={() => setAudioErrors(previous => ({...previous,[audioKey]:true}))}/>
                  : <div role="status">Não foi possível abrir o áudio. Confira no {selected.channel === 'facebook' ? 'Messenger' : 'Instagram'}.
                    {audioUrl && <button type="button" className={s.button} onClick={() => setAudioErrors(previous => ({...previous,[audioKey]:false}))}>Tentar de novo</button>}
                  </div>
                  : message.mediaUrls.map((url,index) => message.mediaType === 'video' ? <video key={url} controls preload="none" src={url}/> : message.mediaType === 'image' ? <a key={url} href={url} target="_blank" rel="noreferrer"><img src={url} alt={`Imagem ${index+1} da conversa`} loading="lazy"/></a> : <a key={url} href={url} target="_blank" rel="noreferrer">Abrir anexo</a>)}<small>{time(message.at)} · {status[message.status] || 'Recebida'}{message.source === 'ai' ? ' · IA' : ''}{message.deliveryReviewedAt ? ' · Histórico conferido' : ''}</small>{message.deliveryReviewedAt && message.status === 'unknown' ? <p role="status">Conferência registrada; a entrega continua sem confirmação da Meta.</p> : message.error && <p role="status">{message.error}</p>}</article>;
            })}
            {Boolean(selected.deliveryReviewCount) && <aside className={s.deliveryReview} aria-label="Envios que precisam de conferência">
              <strong>{selected.deliveryReviewCount} envio(s) sem confirmação</strong>
              <p>Abra o {label} e confira cada mensagem abaixo antes de preparar outro envio. Registrar a conferência não confirma a entrega pela Meta e não envia nenhuma mensagem.</p>
              {(selected.deliveryReviewMessages || []).map(message => <article key={message.id}>
                <small>{time(message.at)}</small><p>{message.text || 'Foto enviada sem confirmação'}</p>
                {message.mediaUrls.map(url => <a key={url} href={url} target="_blank" rel="noreferrer"><img src={url} alt="Foto do envio sem confirmação" loading="lazy"/></a>)}
                <button className={s.button} type="button" disabled={busy || !canEdit || needsClaim || selected.mode === 'automatic'} onClick={() => void reviewDelivery(message.id)}>{reviewingId === message.id ? 'Registrando…' : `Conferi no ${label}`}</button>
              </article>)}
              {(selected.deliveryReviewCount || 0) > (selected.deliveryReviewMessages?.length || 0) && <p>As próximas pendências aparecerão após conferir estas mensagens.</p>}
              {(needsClaim || selected.mode === 'automatic') && <p>Assuma o atendimento como corretor para registrar a conferência.</p>}
            </aside>}
          </div>
          {picker && <div className={s.picker}>
            <strong>Escolha um imóvel do catálogo</strong>
            {images.length > 0 && <p role="status">Remova as fotos já selecionadas antes de incluir outro imóvel.</p>}
            <div>{available.map(property => {
              const location = [property.district,property.city].filter(Boolean).join(', ');
              const details = [location,property.price].filter(Boolean).join(' · ');
              const next = withReply([property.title,details].filter(Boolean).join('\n'));
              const tooLong = next.length > maxDraftLength;
              return <button className={s.button} type="button" key={property.id}
                disabled={busy || !canEdit || images.length > 0 || tooLong}
                onClick={() => {
                  if (lock.current || !canEdit || images.length || tooLong) return;
                  setDraft(next);
                  setPhotos(previous => ({ ...previous, [selected.id]: property.images.filter(url => url.startsWith('https://')).slice(0,5) }));
                  setPicker(false);
                  editor.current?.focus();
                }}>{property.title}{tooLong && <small>Encurte o rascunho para incluir este imóvel.</small>}</button>;
            })}</div>
            {!available.length && <p>Nenhum imóvel disponível no catálogo carregado.</p>}
          </div>}
          <div className={s.replyBar}>
          {error && <p role="alert" className={s.error}>{error}</p>}
          {canClaim && <div className={s.replyAction}>
            <span>{claimBlocked || (selected.assignedBrokerId
              ? 'Ao assumir, você passa a cuidar deste cliente. O rascunho fica salvo.'
              : 'Assuma a conversa para responder. Isso não envia mensagem.')}</span>
            <button type="button" className={s.button} disabled={busy || Boolean(claimBlocked)} onClick={() => void changeMode('human')}>
              {changingMode ? 'Assumindo…' : 'Assumir atendimento'}
            </button>
          </div>}
          {blocked && <p className={s.hint} role="status">{blocked}</p>}
          {needsNewIntent && <p className={s.hint}>Este rascunho pertence a um envio encerrado. Confira quais mensagens e fotos já estão no canal antes de reutilizá-lo. <button className={s.button} type="button" disabled={busy || !selected.canSend || !canEdit} onClick={prepareNewIntent}>Preparar novo envio</button></p>}
          {images.length > 0 && <p className={s.hint}>{images.length} foto(s) do imóvel selecionadas <button type="button" disabled={busy} onClick={() => setPhotos(previous => ({ ...previous, [selected.id]: [] }))}>Remover fotos</button></p>}
          {showModels && selected.aiSettingsUnavailable && <p role="status" className={s.hint}>Não foi possível conferir a configuração da IA. Você pode responder manualmente.</p>}
          {showModels && selected.assistantEnabled === false && <p role="status" className={s.hint}>Sugestões desativadas nas configurações de IA da imobiliária.</p>}
          {analysisKey && <section className={s.suggestion} aria-label="Resposta sugerida" aria-busy={!!visibleAnalysis?.loading}>
            <div><strong>Resposta sugerida{visibleAnalysis?.reply ? ' pela IA' : ''}</strong>
              <button type="button" className={s.button} disabled={busy || !!visibleAnalysis?.loading} onClick={() => void suggestReply()}>
                {visibleAnalysis?.loading ? 'Analisando…' : visibleAnalysis?.reply ? 'Gerar novamente' : 'Sugerir com IA'}
              </button>
            </div>
            {visibleAnalysis?.notice && <p role="status">{visibleAnalysis.notice}</p>}
            {suggestion && <div><p>{suggestion}</p>
              <button type="button" className={s.button} disabled={busy || !!visibleAnalysis?.loading || withReply(suggestion).length > maxDraftLength}
                onClick={() => addModel(suggestion)}>Usar resposta</button></div>}
            {suggestion && withReply(suggestion).length > maxDraftLength && <small>Encurte o rascunho para incluir a resposta.</small>}
            {!visibleAnalysis?.reply && <small>{lastMessage?.mediaType === 'audio'
              ? 'Ouça o áudio acima. Ao pedir uma sugestão, o provedor pode transcrever o áudio e analisar a conversa e a ficha. Pode haver custo.'
              : 'Ao pedir à IA, a conversa e a ficha são analisadas pelo provedor. Pode haver custo.'}</small>}
          </section>}
          {showModels && <details key={selected.id} className={s.templates}><summary>Modelos de mensagem</summary>
            <div className={s.models} role="group" aria-label="Modelos de mensagem">
            {replyModels.map(model => <button type="button" key={model.label} className={s.button}
              title={model.text} disabled={busy || withReply(model.text).length > maxDraftLength}
              onClick={() => addModel(model.text)}>{model.label}</button>)}
            {replyModels.some(model => withReply(model.text).length > maxDraftLength) &&
              <span role="status">Encurte o rascunho para inserir os modelos que excedem 2.000 caracteres.</span>}
            </div>
          </details>}
          {selected.canSend && !blocked && !needsClaim && !needsNewIntent && !busy &&
            <p className={s.replyHint}>{!draft.trim() ? (showModels ? 'Escolha um modelo ou escreva. Revise antes de enviar.' : 'Escreva uma mensagem para liberar o envio.') :
              <>Pronto para enviar pelo {label}. <span className={s.shortcut}>Ctrl + Enter envia. Enter pula uma linha.</span></>}</p>}
          <form className={s.composer} onSubmit={event => { event.preventDefault(); void send(); }}>
            <button type="button" className={s.button} aria-expanded={picker} disabled={busy || !canEdit} onClick={() => setPicker(value => !value)}>Imóvel</button>
            <textarea ref={editor} rows={showModels && draft.length > 30 ? 3 : 1} maxLength={maxDraftLength} aria-label={`Mensagem para ${selected.name} no ${label}`}
              placeholder={needsClaim ? 'Assuma para responder' : `Mensagem pelo ${label}…`}
              value={draft} disabled={busy || !canEdit} onChange={event => setDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                if (!event.repeat && sendReady) void send();
              }}/>
            <button className={s.button} disabled={!sendReady} type="submit" aria-keyshortcuts="Control+Enter Meta+Enter">
              {reviewingId ? 'Conferindo…' : busy && !changingMode ? 'Enviando…' : 'Enviar'}
            </button>
          </form>
          </div>
        </>}</section>
      </div>}
  </section>;
}
