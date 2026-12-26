'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { canAccess, dashboardMetrics, filterCases, freshness, type Actor, type CrmState, type CrmRecord, type CrmCommand as Command } from '@/lib/evolution/model';
import { CAPTURE_STAGES, MODULES, NEGOTIATION_STAGES, type Field, type Kind } from '@/lib/evolution/schema';
import s from './evolution.module.css';
import leadForm from './lead-registration.module.css';
import AccountMenu from './account-menu';
import OperationsCenter, { CatalogHealth, OperationsSettings } from './operations-center';
import { operationsSettings, operationsSummary } from '@/lib/evolution/operations';
import LeadSourcePicker from '../lead-source-picker';
import PropertySearchField from '../property-search-field';
import ConversationRegistration from '../conversation-registration';
import { historicalFunnel } from '@/lib/evolution/historical-funnel';
import GuidedRecordField from '../guided-record-field';
import { locationSuggestions, NEW_PROPERTY_FORM_ESSENTIALS, PROPERTY_FEATURE_CHOICES, PROPERTY_TYPE_CHOICES } from '@/lib/guided-record-fields';
import AISettings from './ai-settings';
import SettingsHub from './settings-hub';
import MetaAdsPanel from './meta-ads-panel';
import WebsiteSettings from './website-settings';
import ManagementSettings, { CommissionReport } from './management-settings';
import { personalFunnelFilter, brokerComplianceIssues } from '@/lib/evolution/management';
import BuyerReportPanel from './buyer-report-panel';
import { PropertyWorkflowPanel, VisitWorkflowPanel, PropertyPriceAlert, PropertyVisitStartPanel } from './property-workflows';
import PropertyFeedbackPanel from './property-feedback-panel';
import { workflowFieldKeys } from '@/lib/evolution/property-workflows';
import MobileWorkspace from './mobile-workspace';

export type OperationalPage = 'conversations' | 'opportunities' | 'appointments' | 'imports' | 'integrations' | 'account' | 'brokers' | 'results' | 'operational-goals' | 'portfolio' | 'customer-base';
type Page = Kind | 'dashboard' | 'reports' | 'members' | 'settings' | 'campaigns' | 'ai-settings' | 'website-settings' | 'operations' | 'leads/new' | OperationalPage;
const OPERATIONAL_TITLES: Record<OperationalPage, string> = {
  conversations: 'Conversas', opportunities: 'Oportunidades', appointments: 'Agenda de visitas', imports: 'Importar clientes', integrations: 'Integrações', account: 'Minha conta', brokers: 'Corretores e acessos', results: 'Resultados da operação', 'operational-goals': 'Metas da operação', portfolio: 'Catálogo e fotos', 'customer-base': 'Carteira de clientes',
};
const isOperationalPage = (page: string): page is OperationalPage => Object.hasOwn(OPERATIONAL_TITLES, page);
type Values = Record<string, string | number | boolean>;
export type AssistantSlot = {
  active: boolean; admin: boolean; screen: string; record?: CrmRecord;
  onClose: () => void; onOpen: (id: string) => boolean; onConfigure: () => void;
};
type Filters = { from: string; to: string; assignedTo: string; purpose: string; stage: string; journey: string; freshness: string; status: string };
type Editor = { kind: Kind; record?: CrmRecord; defaults?: Values };
const INITIAL_FILTERS: Filters = { from: '', to: '', assignedTo: '', purpose: '', stage: '', journey: '', freshness: '', status: '' };
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const integer = new Intl.NumberFormat('pt-BR');
const v = (record: CrmRecord, key: string) => String(record.data[key] ?? '');
const n = (record: CrmRecord, key: string) => Number(record.data[key] ?? 0) || 0;
const label = (record: CrmRecord) => v(record, 'name') || MODULES[record.kind].singular;
const initials = (name: string) => name.split(' ').filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase();
const validDate = (value: string) => value && Number.isFinite(Date.parse(value));
const date = (value: string, time = false) => validDate(value) ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: 'short', ...(time ? { hour: '2-digit', minute: '2-digit' } : { year: 'numeric' }) }).format(new Date(value.length === 10 ? `${value}T12:00:00-03:00` : value)) : '—';
const FRESHNESS_LABELS: Record<string, string> = { current: 'Em dia', near: 'Atenção', overdue: 'Atrasado' };
const FRESHNESS_KEYS: Record<string, string> = { 'Em dia': 'current', 'Atenção': 'near', Atrasado: 'overdue' };
const monthInSaoPaulo = (value: unknown) => {
  if (typeof value !== 'string' || !validDate(value)) return '';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).formatToParts(new Date(value));
  return `${parts.find(part => part.type === 'year')?.value}-${parts.find(part => part.type === 'month')?.value}`;
};
const STATUS_COLORS: Record<string, string> = { Aberto: 'blue', Pendente: 'amber', Confirmada: 'blue', Realizada: 'green', Ganho: 'green', Negociado: 'green', Captado: 'green', Aceita: 'green', Disponível: 'green', Devolvida: 'green', Perdido: 'red', Recusada: 'red', Expirada: 'red', Ausência: 'red', Cancelada: 'gray', Pausado: 'amber', Reservado: 'amber', Retirada: 'amber', Quente: 'red', Morno: 'amber', Frio: 'blue', Vendido: 'gray', Alugado: 'gray', 'Em atendimento': 'blue', Descartado: 'gray' };

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, ReactNode> = {
    dashboard: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>,
    people: <><circle cx="9" cy="8" r="3" /><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M18 15a5 5 0 0 1 3 5" /></>,
    home: <><path d="m3 11 9-8 9 8M5 10v11h14V10M10 21v-7h4v7" /></>,
    cases: <><rect x="3" y="7" width="18" height="14" rx="2" /><path d="M8 7V3h8v4M3 12a22 22 0 0 0 18 0M10 13h4" /></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 3v4M17 3v4M3 11h18M8 15h2M14 15h2M8 18h2" /></>,
    chart: <><path d="M4 3v18h17M8 16v-5M13 16V7M18 16V4" /></>,
    settings: <><path d="M4 6h16M4 12h16M4 18h16" /><circle cx="9" cy="6" r="2" fill="currentColor" /><circle cx="16" cy="12" r="2" fill="currentColor" /><circle cx="8" cy="18" r="2" fill="currentColor" /></>,
    tool: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h8M8 16h5" /></>,
    globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a19 19 0 0 1 0 18 19 19 0 0 1 0-18" /></>,
    search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" /></>,
    plus: <path d="M12 5v14M5 12h14" />,
    chevron: <path d="m8 10 4 4 4-4" />,
    arrow: <path d="M4 12h16m-6-6 6 6-6 6" />,
    close: <path d="m6 6 12 12M6 18 18 6" />,
    check: <path d="m4 12 5 5L20 6" />,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    shield: <><path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z" /><path d="m8 12 3 3 5-6" /></>,
    refresh: <><path d="M20 7v5h-5M4 17v-5h5M5 8a8 8 0 0 1 13-3l2 2M4 17l2 2a8 8 0 0 0 13-3" /></>,
    edit: <><path d="m15 4 5 5M4 20l5-1L21 7a2 2 0 0 0-4-4L5 15z" /></>,
    filter: <><path d="M3 5h18l-7 8v7l-4-2v-5z" /></>,
    list: <><path d="M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1" /></>,
    board: <><rect x="3" y="4" width="5" height="16" rx="1" /><rect x="10" y="4" width="5" height="11" rx="1" /><rect x="17" y="4" width="4" height="14" rx="1" /></>,
    external: <><path d="M14 3h7v7M21 3 10 14M10 3H4a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-6" /></>,
    alert: <><path d="m12 3 10 18H2zM12 9v5M12 17v1" /></>,
    key: <><circle cx="8" cy="9" r="5" /><path d="m12 13 8 8M16 17l3-3M18 19l3-3" /></>,
    conversation: <path d="M21 11a8 8 0 0 1-8 8H7l-5 3 2-6a8 8 0 1 1 17-5Z" />,
    bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></>,
    sparkles: <><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3ZM20 3v4M18 5h4" /></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] || paths.tool}</svg>;
}

function Pill({ children, tone }: { children: ReactNode; tone?: string }) {
  return <span className={`${s.pill} ${s[tone || STATUS_COLORS[String(children)] || 'gray']}`}>{children}</span>;
}

function Empty({ title = 'Nenhum registro encontrado', text = 'Cadastre um registro ou ajuste os filtros para começar.', action }: { title?: string; text?: string; action?: ReactNode }) {
  return <div className={s.empty}><span className={s.emptyIcon}><Icon name="tool" size={26} /></span><strong>{title}</strong><p>{text}</p>{action}</div>;
}

function Dialog({ title, subtitle, onClose, children, wide }: { title: string; subtitle?: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} className={`${s.dialog} ${wide ? s.wideDialog : ''}`} onCancel={onClose} aria-labelledby="evolution-dialog-title" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className={s.dialogInner}><header className={s.dialogHead}><div><h2 id="evolution-dialog-title">{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button type="button" className={s.iconButton} onClick={onClose} aria-label="Fechar janela"><Icon name="close" /></button></header>{children}</div>
  </dialog>;
}

const recordFreshness = (record: CrmRecord, state: CrmState) => FRESHNESS_LABELS[freshness(record, state.settings)];

/** The stage marker is informational; opening a card never advances a lead. */
function StageProgress({ stage, journey }: { stage: string; journey: string }) {
  const stages = journey === 'Captação' ? CAPTURE_STAGES : NEGOTIATION_STAGES;
  const index = stages.indexOf(stage);
  return <div className={s.stageProgress} data-journey={journey} role="img" aria-label={`Funil de ${journey.toLowerCase()}: ${index >= 0 ? `etapa ${stage}, ${index + 1} de ${stages.length}` : 'sem etapa de atendimento'}`}>
    <div className={s.stageProgressHeading}><span>Etapa atual</span><small>{index >= 0 ? `${index + 1} de ${stages.length}` : 'A definir'}</small></div>
    <strong>{index >= 0 ? stage : 'Sem atendimento definido'}</strong>
    <div className={s.stagePosition} aria-hidden="true">{stages.map((item, position) => <span key={item} data-current={position === index} />)}</div>
  </div>;
}

function PropertyPhotoAction({ record, demonstration = false, allowed }: { record: CrmRecord; demonstration?: boolean; allowed: boolean }) {
  if (!allowed) return null;
  const propertyId = record.legacy?.table === 'properties' ? record.legacy.id : record.id.replace(/^property:/, '');
  if (!demonstration && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(propertyId)) return <small className={s.propertyMediaHint}>Salve o cadastro do imóvel para preparar as fotos.</small>;
  return <a className={s.propertyPhotoAction} href={demonstration ? '/modelo-imobiliaria/midias' : `/painel/midias?imovel=${encodeURIComponent(propertyId)}`}><Icon name="sparkles" size={17} />{demonstration ? 'Experimentar edição de fotos' : 'Melhorar fotos com IA'}<Icon name="arrow" size={14} /></a>;
}

function matches(record: CrmRecord, filters: Filters, state: CrmState) {
  const relatedCase = record.kind === 'cases' ? record : state.records.find(candidate => candidate.id === v(record, 'caseId'));
  if (relatedCase && ['cases', 'tasks', 'proposals'].includes(record.kind)) {
    const caseFilter = { ...filters, freshness: FRESHNESS_KEYS[filters.freshness] || filters.freshness, ...(record.kind === 'cases' ? {} : { status: '', stage: '', journey: '', freshness: '' }) };
    return filterCases({ ...state, records: [relatedCase] }, caseFilter).length > 0 && (!filters.status || v(record, 'status') === filters.status);
  }
  const timestamp = Date.parse(record.createdAt);
  const purpose = v(record, 'purpose') || (relatedCase ? v(relatedCase, 'purpose') : '');
  const assignedTo = v(record, 'assignedTo') || (relatedCase ? v(relatedCase, 'assignedTo') : '');
  return (!filters.from || timestamp >= Date.parse(`${filters.from}T00:00:00-03:00`)) && (!filters.to || timestamp < Date.parse(`${filters.to}T00:00:00-03:00`) + 86400000)
    && (!filters.assignedTo || assignedTo === filters.assignedTo)
    && (!filters.purpose || purpose === filters.purpose)
    && (!filters.status || v(record, 'status') === filters.status)
    && (!filters.stage || v(record, 'stage') === filters.stage)
    && (!filters.journey || v(record, 'journey') === filters.journey)
    && (!filters.freshness || (v(record, 'status') === 'Aberto' && recordFreshness(record, state) === filters.freshness));
}

const COLUMNS: Partial<Record<Kind, string[]>> = {
  people: ['category', 'phone', 'email', 'assignedTo'], leads: ['source', 'purpose', 'temperature', 'status', 'assignedTo'], cases: ['personId', 'purpose', 'stage', 'status', 'assignedTo', 'nextActivityAt'], tasks: ['type', 'caseId', 'dueAt', 'priority', 'status', 'assignedTo'], proposals: ['caseId', 'propertyId', 'amount', 'status', 'expiresAt'], properties: ['code', 'purpose', 'price', 'status', 'assignedTo'], keys: ['propertyId', 'borrower', 'dueAt', 'status'], goals: ['assignedTo', 'month', 'purpose', 'amount'], neighborhoods: ['city', 'aliases'], condominiums: ['city', 'address'], messages: ['recipientId', 'text'], channels: ['url', 'dependency'], content: ['type', 'text'], teams: ['leaderId'],
};

export default function EvolutionClient({ initialState, actor, mode, integrated = false, initialPage, musePanel, renderAssistant, renderOperationalPanel }: { initialState: CrmState; actor: Actor; mode: 'preview' | 'live'; integrated?: boolean; initialPage?: 'integrations' | 'settings' | 'campaigns'; musePanel?: ReactNode; renderAssistant?: (props: AssistantSlot) => ReactNode; renderOperationalPanel?: (page: OperationalPage, refreshKey: number, onNavigate: (page: OperationalPage) => void, onOpenProperty: (id: string) => void) => ReactNode }) {
  const firstPage = mode === 'live' && actor.role === 'owner' && (initialPage === 'settings' || initialPage === 'campaigns' || initialPage === 'integrations' && integrated && Boolean(renderOperationalPanel)) ? initialPage : 'dashboard';
  const [state, setState] = useState(initialState);
  const [page, setPage] = useState<Page>(firstPage);
  const motionSurface = useRef<HTMLElement>(null);
  useEffect(() => {
    const surface = motionSurface.current;
    if (!surface?.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Animate the existing surface; never remount forms or conversation state.
    const animation = surface.animate([
      { opacity: 0 },
      { opacity: 1 },
    ], { duration: 500, easing: 'ease' });
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const stop = () => animation.cancel();
    preference.addEventListener('change', stop);
    return () => { animation.cancel(); preference.removeEventListener('change', stop); };
  }, [page]);
  const [filters, setFilters] = useState<Filters>(INITIAL_FILTERS);
  const [query, setQuery] = useState('');
  const [globalQuery, setGlobalQuery] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null);
  const leadDraftRef = useRef({ active: false, dirty: false, busy: false });
  const campaignDraftRef = useRef({ active: firstPage === 'campaigns', dirty: false, busy: false });
  const reportCampaignDraft = useRef((draft: { dirty: boolean; busy: boolean }) => { campaignDraftRef.current = { ...campaignDraftRef.current, ...draft }; }).current;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const refreshSequence = useRef(0);
  const writing = useRef(false);
  const [clockMinute, setClockMinute] = useState(() => Date.now());
  const [recordLimit, setRecordLimit] = useState(40);
  useEffect(() => {
    if (typeof window.setInterval !== 'function' || typeof document === 'undefined') return;
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') setClockMinute(Date.now()); }, 60000);
    return () => window.clearInterval(timer);
  }, []);

  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [view, setView] = useState<'cards' | 'list' | 'board'>('cards');
  const [recordView, setRecordView] = useState<'cards' | 'list'>('cards');
  const [taskRange, setTaskRange] = useState('all');
  const [menu, setMenu] = useState<string | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const navigationRef = useRef<HTMLElement>(null);
  const mobileTriggerRef = useRef<HTMLButtonElement>(null);
  const mobileCloseRef = useRef<HTMLButtonElement>(null);
  const pageHeadingRef = useRef<HTMLHeadingElement>(null);
  const drawerWasOpenRef = useRef(false);
  const focusContentOnCloseRef = useRef(false);
  const [dashboardPurpose, setDashboardPurpose] = useState('Venda');
  const [funnelMode, setFunnelMode] = useState<'current' | 'historical'>('current');
  const [historicalDrill, setHistoricalDrill] = useState<{ ids: string[]; label: string } | null>(null);
  const [recordWindow, setRecordWindow] = useState({ page, filters, query, taskRange, historicalDrill });
  if (recordWindow.page !== page || recordWindow.filters !== filters || recordWindow.query !== query || recordWindow.taskRange !== taskRange || recordWindow.historicalDrill !== historicalDrill) {
    setRecordWindow({ page, filters, query, taskRange, historicalDrill }); setRecordLimit(40);
  }
  const [memberId, setMemberId] = useState<string | null>(null);
  const [operationalRefresh, setOperationalRefresh] = useState(0);
  const [retainedOperationalPage, setRetainedOperationalPage] = useState<OperationalPage | null>(null);
  const hasLiveOperation = mode === 'live' && integrated && Boolean(renderOperationalPanel);
  const [museOpen, setMuseOpen] = useState(false);
  const openMuse = hasLiveOperation && musePanel ? () => setMuseOpen(true) : undefined;
  const [assistant, setAssistant] = useState<{ source?: string; preview?: boolean } | null>(null);
  const ask = openMuse && renderAssistant ? (record?: CrmRecord) => setAssistant({ source: record?.id }) : undefined;
  const source = assistant?.source ? state.records.find(record => record.id === assistant.source) : undefined;
  const operationalPage = hasLiveOperation && isOperationalPage(page) ? page : null;
  const mountedOperationalPage = operationalPage || retainedOperationalPage;
  if (operationalPage && operationalPage !== retainedOperationalPage) setRetainedOperationalPage(operationalPage);
  const isAdmin = actor.role === 'owner';
  const selected = state.records.find(record => record.id === selectedId);
  const member = state.members.find(item => item.id === memberId);
  const pageTitle = (item: Page) => item === 'ai-settings' ? 'Configurar IA' : item === 'website-settings' ? 'Conectar site externo' : item in MODULES ? MODULES[item as Kind].title : isOperationalPage(item) ? OPERATIONAL_TITLES[item] : { dashboard: 'Dashboard', reports: 'Relatórios', members: 'Usuários e permissões', settings: 'Configurações', campaigns: 'Campanhas', operations: 'Central de gestão' }[item as 'dashboard' | 'reports' | 'members' | 'settings' | 'campaigns' | 'operations'];
  const aiDraftRef = useRef({ active: false, dirty: false, busy: false });
  const websiteDraftRef = useRef({ active: false, dirty: false, busy: false });
  const creatingLeadPage = page === 'leads/new';
  const title = creatingLeadPage ? 'Cadastrar lead' : pageTitle(page);

  useEffect(() => {
    if (mode !== 'live' || typeof document === 'undefined' || typeof window.setInterval !== 'function' || typeof document.addEventListener !== 'function') return;
    const heartbeat = () => { if (document.visibilityState === 'visible') void fetch('/api/team/presence', { method: 'POST', credentials: 'same-origin' }).catch(() => {}); };
    heartbeat();
    const timer = window.setInterval(heartbeat, 30000);
    document.addEventListener('visibilitychange', heartbeat);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', heartbeat); };
  }, [mode]);

  useEffect(() => {
    if (mobileNavOpen) { drawerWasOpenRef.current = true; return; }
    if (!drawerWasOpenRef.current) return;
    drawerWasOpenRef.current = false;
    // Run after the DOM commit removes inert; synchronous focus in the close
    // handler would still target an inert workspace and be discarded.
    if (focusContentOnCloseRef.current) pageHeadingRef.current?.focus();
    else mobileTriggerRef.current?.focus();
    focusContentOnCloseRef.current = false;
  }, [mobileNavOpen]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    mobileCloseRef.current?.focus();
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault(); setMobileNavOpen(false); setMenu(null);
      }
      if (event.key !== 'Tab') return;
      const items = Array.from(navigationRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href]') || []).filter(item => item.getClientRects().length);
      const first = items[0], last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    const resize = () => { if (window.innerWidth > 1000) setMobileNavOpen(false); };
    document.addEventListener('keydown', keyboard);
    window.addEventListener('resize', resize);
    return () => { document.body.style.overflow = previousOverflow; document.removeEventListener('keydown', keyboard); window.removeEventListener('resize', resize); };
  }, [mobileNavOpen]);

  function canLeaveLeadPage() {
    const campaign = campaignDraftRef.current;
    if (campaign.active && (campaign.busy || campaign.dirty && !window.confirm('Sair de campanhas e descartar os dados não salvos? Se houve uma criação sem confirmação, confira a Meta antes de iniciar outra solicitação.'))) return false;
    const draft = leadDraftRef.current;
    const ai = aiDraftRef.current;
    if (ai.active && (ai.busy || ai.dirty && !window.confirm('Sair da configuração de IA e descartar os ajustes não salvos?'))) return false;
    const website = websiteDraftRef.current;
    if (website.active && (website.busy || website.dirty && !window.confirm('Sair da preparação do site e descartar os dados não salvos?'))) return false;
    return !draft.active || (!draft.busy && (!draft.dirty || window.confirm('Sair do cadastro e descartar os dados não salvos?')));
  }

  useEffect(() => { leadDraftRef.current.busy = busy; aiDraftRef.current.busy = busy; websiteDraftRef.current.busy = busy; }, [busy]);

  useEffect(() => {
    const syncHash = () => {
      const museLink = hasLiveOperation && Boolean(musePanel) && window.location.hash === '#muse';
      const hash = (museLink ? 'tasks' : window.location.hash.slice(1) || firstPage) as Page;
      if (['ai-settings', 'website-settings', 'campaigns'].includes(hash) && !isAdmin) { setPage('dashboard'); window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#dashboard`); return; }
      if (!(hash in MODULES || ['dashboard', 'reports', 'members', 'settings', 'campaigns', 'ai-settings', 'website-settings', 'operations', 'leads/new'].includes(hash) || (hasLiveOperation && isOperationalPage(hash) && (isAdmin || !['imports', 'brokers', 'operational-goals'].includes(hash))))) return;
      if (campaignDraftRef.current.active && hash !== 'campaigns') {
        if (!canLeaveLeadPage()) { window.history.pushState(null, '', `${window.location.pathname}${window.location.search}#campaigns`); return; }
        campaignDraftRef.current = { active: false, dirty: false, busy: false };
      }
      if (aiDraftRef.current.active && hash !== 'ai-settings') {
        if (!canLeaveLeadPage()) { window.history.pushState(null, '', `${window.location.pathname}${window.location.search}#ai-settings`); return; }
        aiDraftRef.current = { active: false, dirty: false, busy: false };
      }
      if (websiteDraftRef.current.active && hash !== 'website-settings') {
        if (!canLeaveLeadPage()) { window.history.pushState(null, '', `${window.location.pathname}${window.location.search}#website-settings`); return; }
        websiteDraftRef.current = { active: false, dirty: false, busy: false };
      }
      if (leadDraftRef.current.active && hash !== 'leads/new') {
        if (!canLeaveLeadPage()) {
          window.history.pushState(null, '', `${window.location.pathname}${window.location.search}#leads/new`);
          return;
        }
        leadDraftRef.current = { active: false, dirty: false, busy: false };
        setEditor(null); setError('');
      }
      if (hash === 'leads/new' && !leadDraftRef.current.active) {
        leadDraftRef.current = { active: true, dirty: false, busy: false };
        setEditor({ kind: 'leads' }); setSelectedId(null); setError('');
      }
      campaignDraftRef.current.active = hash === 'campaigns';
      aiDraftRef.current.active = hash === 'ai-settings';
      websiteDraftRef.current.active = hash === 'website-settings';
      if (museLink) {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#tasks`);
        setMuseOpen(true);
      }
      setPage(hash);
    };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      const draft = leadDraftRef.current;
      const ai = aiDraftRef.current;
      const website = websiteDraftRef.current;
      if (campaignDraftRef.current.active && (campaignDraftRef.current.dirty || campaignDraftRef.current.busy) || draft.active && (draft.dirty || draft.busy) || ai.active && (ai.dirty || ai.busy) || website.active && (website.dirty || website.busy)) { event.preventDefault(); event.returnValue = ''; }
    };
    syncHash();
    window.addEventListener?.('popstate', syncHash);
    window.addEventListener?.('hashchange', syncHash);
    window.addEventListener?.('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener?.('popstate', syncHash);
      window.removeEventListener?.('hashchange', syncHash);
      window.removeEventListener?.('beforeunload', beforeUnload);
    };
  }, [hasLiveOperation, isAdmin, firstPage, musePanel]);

  useEffect(() => {
    if (creatingLeadPage) pageHeadingRef.current?.focus();
  }, [creatingLeadPage]);

  useEffect(() => {
    const museTasks = page === 'tasks' && Boolean(musePanel);
    if (mode !== 'live' || (page !== 'operations' && !museTasks) || busy || editor || selectedId || memberId || typeof window.setInterval !== 'function') return;
    let disposed = false;
    let loading = false;
    const controller = new AbortController();
    const sync = async () => {
      if (loading || document.visibilityState === 'hidden') return;
      loading = true;
      const sequence = refreshSequence.current;
      try {
        const response = await fetch('/api/evolution', { cache: 'no-store', signal: controller.signal });
        if (!response.ok || disposed) return;
        const payload = await response.json() as { state: CrmState };
        if (!disposed && sequence === refreshSequence.current && !writing.current && payload.state?.companyId === actor.companyId) setState(current => JSON.stringify(current) === JSON.stringify(payload.state) ? current : payload.state);
      } catch { /* Explicit refresh still reports errors; a background retry never interrupts a draft. */ }
      finally { loading = false; }
    };
    const timer = window.setInterval(sync, 60000);
    if (museTasks) document.addEventListener('visibilitychange', sync);
    return () => {
      disposed = true; window.clearInterval(timer); controller.abort();
      if (museTasks) document.removeEventListener('visibilitychange', sync);
    };
  }, [mode, page, busy, editor, selectedId, memberId, actor.companyId, musePanel]);

  function navigate(next: Page, nextFilters: Partial<Filters> = {}) {
    if (['ai-settings', 'website-settings', 'campaigns'].includes(next) && !isAdmin) return;
    if (next === 'campaigns' && page === 'campaigns') { setMenu(null); setMobileNavOpen(false); return; }
    if (isOperationalPage(next) && (!hasLiveOperation || (!isAdmin && ['imports', 'brokers', 'operational-goals'].includes(next)))) return;
    if (!canLeaveLeadPage()) return;
    setAssistant(null);
    campaignDraftRef.current = { active: next === 'campaigns', dirty: next === 'campaigns' && campaignDraftRef.current.dirty, busy: false };
    aiDraftRef.current = { active: next === 'ai-settings', dirty: next === 'ai-settings' && aiDraftRef.current.dirty, busy: false };
    websiteDraftRef.current = { active: next === 'website-settings', dirty: next === 'website-settings' && websiteDraftRef.current.dirty, busy: false };
    if (leadDraftRef.current.active) {
      leadDraftRef.current = { active: false, dirty: false, busy: false };
      setEditor(null); setError('');
    }
    setHistoricalDrill(null);
    if (operationalPage && !isOperationalPage(next)) void refresh(true);
    if (mobileNavOpen) focusContentOnCloseRef.current = true;
    setMobileNavOpen(false);
    if (next === 'cases') setView('cards');
    if (next === 'leads') setRecordView('cards');
    setPage(next); setFilters({ ...INITIAL_FILTERS, ...nextFilters }); setQuery(''); setMenu(null); setGlobalQuery(''); setSelectedId(null); setTaskRange('all');
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${next}`);
  }

  async function refresh(workspace = false) {
    if (operationalPage && !workspace) { setOperationalRefresh(current => current + 1); return; }
    if (writing.current) return;
    const sequence = ++refreshSequence.current;
    setRefreshing(true); setError('');
    try {
      const response = await fetch('/api/evolution', { cache: 'no-store' });
      const payload = await response.json() as { state: CrmState; error?: string };
      if (!response.ok) throw new Error(payload.error || 'Não foi possível atualizar os dados.');
      if (sequence !== refreshSequence.current || writing.current) return;
      setState(payload.state); setNotice('Dados atualizados.');
    } catch (issue) { if (sequence === refreshSequence.current) setError(issue instanceof Error ? issue.message : 'Falha de conexão. Tente novamente.'); }
    finally { if (sequence === refreshSequence.current) setRefreshing(false); }
  }

  async function execute(command: Command): Promise<boolean> {
    if (writing.current) return false;
    writing.current = true; refreshSequence.current++; setRefreshing(false);
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/evolution', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command, expectedVersion: state.version, expectedSourceRevision: state.sourceRevision }) });
      const payload = await response.json() as { state: CrmState; error?: string };
      if (!response.ok) {
        if (response.status === 409) {
          const latest = await fetch('/api/evolution', { cache: 'no-store' });
          if (latest.ok) setState((await latest.json() as { state: CrmState }).state);
          throw new Error(payload.error || 'Há um conflito com os dados atuais. A base foi atualizada; revise seu formulário antes de salvar novamente.');
        }
        throw new Error(payload.error || 'Não foi possível salvar. Seus dados continuam no formulário.');
      }
      setState(payload.state); setNotice(command.type === 'settings' ? 'Configurações salvas.' : 'Alteração salva e registrada no histórico.');
      return true;
    } catch (issue) { setError(issue instanceof Error ? issue.message : 'Falha de conexão. Seus dados não foram enviados.'); return false; }
    finally { writing.current = false; setBusy(false); }
  }

  const personalFilters = useMemo(() => ({ ...filters, ...personalFunnelFilter(actor, filters) }), [actor, filters]);
  const scope = useMemo(() => state.records.filter(record => matches(record, { ...personalFilters, stage: '', journey: '', freshness: '' }, state)), [state, personalFilters]);
  const metrics = useMemo(() => dashboardMetrics(state, { ...personalFilters, freshness: FRESHNESS_KEYS[filters.freshness] || filters.freshness }, new Date(clockMinute).toISOString()), [state, personalFilters, filters.freshness, clockMinute]);
  const scopedCases = metrics.cases;
  const openCases = metrics.active;
  const properties = metrics.inventory;
  const filteredRecords = useMemo(() => state.records.filter(record => record.kind === page && (page !== 'cases' || !historicalDrill || historicalDrill.ids.includes(record.id)) && matches(record, page === 'cases' ? personalFilters : filters, state) && (!query || Object.values(record.data).some(value => String(value).toLocaleLowerCase('pt-BR').includes(query.toLocaleLowerCase('pt-BR')))) && (page !== 'tasks' || taskRange === 'all' || (taskRange === 'done' ? v(record, 'status') === 'Realizada' : ['Pendente', 'Confirmada'].includes(v(record, 'status')) && (taskRange === 'late' ? Date.parse(v(record, 'dueAt')) < clockMinute : taskRange === 'today' ? new Date(v(record, 'dueAt')).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) === new Date(clockMinute).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : Date.parse(v(record, 'dueAt')) >= clockMinute)))), [state, page, historicalDrill, filters, personalFilters, query, taskRange, clockMinute]);
  const searchIndex = useMemo(() => state.records.map(record => ({ record, text: Object.values(record.data).map(value => String(value).toLocaleLowerCase('pt-BR')).join('\n') })), [state.records]);
  const globalResults = useMemo(() => {
    const term = globalQuery.toLocaleLowerCase('pt-BR');
    if (term.trim().length < 2) return [];
    const result: CrmRecord[] = [];
    for (const item of searchIndex) { if (item.text.includes(term)) result.push(item.record); if (result.length === 8) break; }
    return result;
  }, [searchIndex, globalQuery]);
  const recordsById = useMemo(() => new Map(state.records.map(record => [record.id, record])), [state.records]);
  const membersById = useMemo(() => new Map(state.members.map(member => [member.id, member])), [state.members]);
  const accepted = metrics.accepted;
  const memberName = (id: string) => membersById.get(id)?.name || 'Sem responsável';
  const refName = (id: string) => recordsById.get(id)?.data.name || 'Registro indisponível';
  const drillCases = (extra: Partial<Filters>) => navigate('cases', { ...personalFilters, ...extra });
  const drillHistory = (purpose: string, journey: string, ids: string[], label: string) => {
    navigate('cases', { from: filters.from, to: filters.to, assignedTo: personalFilters.assignedTo, purpose, journey });
    setHistoricalDrill({ ids, label });
  };
  const clearFilters = () => { setFilters(INITIAL_FILTERS); setHistoricalDrill(null); };
  const canCreate = (kind: Kind) => isAdmin || (!MODULES[kind].admin && !['followups', 'captureGoals', 'shifts'].includes(kind));
  const create = (kind: Kind, defaults?: Values) => {
    if (!canCreate(kind) || !canLeaveLeadPage()) return;
    setAssistant(null);
    aiDraftRef.current = { active: false, dirty: false, busy: false };
    websiteDraftRef.current = { active: false, dirty: false, busy: false };
    setError(''); setEditor({ kind, defaults });
    if (kind === 'leads') {
      leadDraftRef.current = { active: true, dirty: false, busy: false };
      setPage('leads/new'); setSelectedId(null); setGlobalQuery(''); setMenu(null); setMobileNavOpen(false);
      window.history.pushState(null, '', `${window.location.pathname}${window.location.search}#leads/new`);
    }
  };
  const closeLeadPage = (saved = false) => {
    if (!saved && !canLeaveLeadPage()) return;
    leadDraftRef.current = { active: false, dirty: false, busy: false };
    setEditor(null); setError(''); setSelectedId(null); setPage('leads');
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#leads`);
    pageHeadingRef.current?.focus();
  };
  const saveEditor = async (data: Values) => {
    if (!editor || busy || leadDraftRef.current.busy) return;
    if (creatingLeadPage) leadDraftRef.current.busy = true;
    const saved = await execute({ type: 'save', kind: editor.kind, ...(editor.record ? { id: editor.record.id } : {}), data });
    leadDraftRef.current.busy = false;
    if (saved) {
      if (creatingLeadPage) closeLeadPage(true);
      else setEditor(null);
    }
  };
  const attentionCount = useMemo(() => operationsSummary(state, new Date(clockMinute).toISOString()).followups.overdue, [state, clockMinute]);

  function acceptedAmounts(records: CrmRecord[], compact = false) {
    const purposes = filters.purpose ? [filters.purpose] : ['Venda', 'Aluguel'];
    return <span className={`${s.acceptedTotals} ${compact ? s.compactTotals : ''}`}>{purposes.map(purpose => {
      const total = records.filter(record => state.records.some(parent => parent.id === v(record, 'caseId') && parent.kind === 'cases' && v(parent, 'purpose') === purpose)).reduce((sum, record) => sum + n(record, 'amount'), 0);
      return <span key={purpose}><small>{purpose === 'Aluguel' ? 'Locação' : 'Venda'}</small><b>{money.format(total)}{purpose === 'Aluguel' && <i>/mês</i>}</b></span>;
    })}</span>;
  }

  function display(record: CrmRecord, key: string): ReactNode {
    const field = MODULES[record.kind].fields.find(item => item.key === key);
    const value = v(record, key);
    if (!value) return <span className={s.muted}>—</span>;
    if (field?.ref === 'members') return <span className={s.personCell}><i>{initials(memberName(value))}</i>{memberName(value)}</span>;
    if (field?.ref) return <span className={s.truncate}>{String(refName(value))}</span>;
    if (['amount', 'price', 'budgetMin', 'budgetMax'].includes(key)) return <span className={s.numeric}>{money.format(n(record, key))}</span>;
    if (field?.type === 'datetime-local' || field?.type === 'date') return date(value, field.type === 'datetime-local');
    if (['status', 'temperature', 'purpose', 'priority'].includes(key)) return <Pill>{value}</Pill>;
    if (key === 'stage') return <span className={s.stageLabel}><i />{value}</span>;
    return <span className={s.truncate}>{value}</span>;
  }

  function recordTable(records: CrmRecord[], kind: Kind, compact = false) {
    const fields = COLUMNS[kind] || MODULES[kind].fields.filter(field => field.key !== 'name').slice(0, 3).map(field => field.key);
    if (!compact && records.length && ((kind === 'cases' && view === 'cards') || (kind === 'leads' && recordView === 'cards'))) return <div className={s.attendanceGrid}>{records.map(record => {
      const linkedCases = kind === 'leads' ? state.records.filter(candidate => candidate.kind === 'cases' && v(candidate, 'leadId') === record.id) : [];
      // One lead can have several journeys. Never silently choose one of them.
      const attendance = kind === 'cases' ? record : linkedCases.length === 1 ? linkedCases[0] : undefined;
      const person = state.records.find(candidate => candidate.kind === 'people' && candidate.id === v(record, 'personId'));
      const journey = attendance ? v(attendance, 'journey') : 'Negociação';
      const stage = attendance ? v(attendance, 'stage') : kind === 'leads' && v(record, 'status') === 'Pendente' && !linkedCases.length ? 'Lead' : '';
      const phone = person ? v(person, 'phone') : '';
      const isOpen = attendance && v(attendance, 'status') === 'Aberto';
      const health = isOpen ? freshness(attendance, state.settings) : '';
      const elapsedDays = attendance ? Math.max(0, Date.now() - Date.parse(attendance.updatedAt)) / 86400000 : 0;
      const remainingDays = attendance ? Math.max(0, Math.ceil((state.settings.inactivityDays[stage] ?? 7) - elapsedDays)) : 0;
      return <article key={record.id} className={s.attendanceCard} data-record-id={record.id}>
        <header className={s.attendanceCardHead}><span className={s.attendanceCode} title={record.id}>{v(record, 'code') || `Ref. ${record.id.slice(-8)}`}</span><button className={s.recordName} onClick={() => setSelectedId(record.id)}>{label(record)}</button><button className={s.iconButton} aria-label={`Abrir ${label(record)}`} onClick={() => setSelectedId(record.id)}><Icon name="arrow" size={18} /></button></header>
        <div className={s.attendanceCardBody}><div className={s.attendanceProgress}><StageProgress stage={stage} journey={journey} /><Pill>{v(record, 'status')}</Pill>{!stage && <small>{linkedCases.length > 1 ? `${linkedCases.length} atendimentos vinculados` : 'Sem atendimento vinculado'}</small>}</div>
          <dl className={s.attendanceFields}><div><dt>Cliente</dt><dd>{person ? <button className={s.recordName} onClick={() => setSelectedId(person.id)}>{label(person)}</button> : <span>Não informado</span>}<span className={s.attendancePhone}>{phone || 'Telefone não informado'}</span></dd></div><div><dt>Jornada</dt><dd>{attendance ? journey : 'Triagem de lead'}</dd></div><div><dt>Negociação</dt><dd>{v(record, 'purpose') === 'Aluguel' ? 'Locação' : v(record, 'purpose') || 'Não informada'}</dd></div><div><dt>Atendente</dt><dd>{memberName(v(record, 'assignedTo'))}</dd></div><div><dt>Origem</dt><dd>{v(record, 'source') || 'Não informada'}</dd></div></dl>
          {attendance && isOpen && <div className={s.attendanceNext}><Icon name="calendar" size={19} /><span><small>Próximo passo</small><strong>{validDate(v(attendance, 'nextActivityAt')) ? date(v(attendance, 'nextActivityAt'), true) : 'Nenhuma atividade agendada'}</strong></span><button className={s.textButton} onClick={() => setSelectedId(attendance.id)}>Ver atendimento <Icon name="arrow" size={14} /></button></div>}
        </div>
        <footer className={s.attendanceCardFooter}><span className={s.attendanceHealth} data-health={health}><Icon name="clock" size={23} /><span>{isOpen ? health === 'overdue' ? 'Atualização atrasada' : `${remainingDays} ${remainingDays === 1 ? 'dia' : 'dias'}` : v(record, 'status')}<small>{isOpen ? health === 'overdue' ? 'Revisar atendimento' : 'para revisar atendimento' : 'Situação atual'}</small></span></span><span>Criado em <time dateTime={record.createdAt}>{date(record.createdAt, true)}</time></span><span>Alterado em <time dateTime={record.updatedAt}>{date(record.updatedAt, true)}</time></span></footer>
        {kind === 'leads' && linkedCases.length > 0 && <div className={s.attendanceLinks}>{linkedCases.map(item => <button key={item.id} className={s.textButton} onClick={() => setSelectedId(item.id)}>Abrir atendimento · {v(item, 'journey')} · {v(item, 'stage')} <Icon name="arrow" size={14} /></button>)}</div>}
      </article>;
    })}</div>;
    if (!compact && records.length && ['people', 'properties'].includes(kind) && recordView === 'cards') return <div className={s.cardGrid}>{records.map(record => <article className={s.recordCard} key={record.id}>
      <header className={s.recordCardHead}><Icon name={kind === 'people' ? 'people' : 'home'} size={21} /><button className={s.recordName} onClick={() => setSelectedId(record.id)}>{label(record)}</button><button className={s.iconButton} aria-label={`Abrir ${label(record)}`} onClick={() => setSelectedId(record.id)}><Icon name="arrow" size={19} /></button></header>
      {kind === 'properties' && <PropertyPriceAlert record={record} />}<dl className={s.recordCardBody}>{fields.map(key => <div key={key}><dt>{MODULES[kind].fields.find(field => field.key === key)?.label || key}</dt><dd>{display(record, key)}</dd></div>)}</dl>
      <div className={s.catalogCardStatus}><CatalogHealth state={state} record={record} compact /></div>
      {kind === 'properties' && <div className={s.propertyCardMedia}><PropertyPhotoAction record={record} demonstration={mode === 'preview'} allowed={(isAdmin || mode === 'preview') && canAccess(state, actor, record, 'write')} /></div>}
      <footer className={s.recordCardFooter}><span>{record.legacy ? `Cadastro operacional · ${date(record.createdAt)}` : `Criado em ${date(record.createdAt)}`}</span><button className={s.textButton} onClick={() => setSelectedId(record.id)}>Abrir ficha <Icon name="arrow" size={14} /></button></footer>
    </article>)}</div>;
    return records.length === 0 ? <Empty text="Não há registros para os filtros selecionados." /> : <div className={s.tableWrap}><table className={s.table}><thead><tr><th>{MODULES[kind].singular}</th>{fields.slice(0, compact ? 3 : undefined).map(key => <th key={key}>{MODULES[kind].fields.find(field => field.key === key)?.label || key}</th>)}<th><span className={s.srOnly}>Abrir</span></th></tr></thead><tbody>{records.map(record => <tr key={record.id}><td><button className={s.recordName} onClick={() => setSelectedId(record.id)}>{label(record)}</button><small>{kind === 'cases' ? v(record, 'journey') : `Criado em ${date(record.createdAt)}`}</small>{!compact && <CatalogHealth state={state} record={record} compact />}</td>{fields.slice(0, compact ? 3 : undefined).map(key => <td key={key}>{display(record, key)}</td>)}<td><button className={s.iconButton} onClick={() => setSelectedId(record.id)} aria-label={`Abrir ${label(record)}`}><Icon name="arrow" size={16} /></button></td></tr>)}</tbody></table></div>;
  }

  function funnel(purpose: string, journey = 'Negociação') {
    const rows = scopedCases.filter(record => v(record, 'purpose') === purpose && v(record, 'journey') === journey);
    const stages = journey === 'Captação' ? CAPTURE_STAGES : NEGOTIATION_STAGES;
    const open = rows.filter(record => v(record, 'status') === 'Aberto');
    return <section className={s.journeyCard} key={`${purpose}-${journey}`} data-journey={journey} aria-label={`${journey} de ${purpose.toLowerCase()}`}>
      <header className={s.journeyHeading}><span className={s.journeyEmblem}><Icon name={journey === 'Captação' ? 'home' : 'conversation'} size={22} /></span><div><small>{journey === 'Captação' ? 'Da oportunidade ao imóvel captado' : 'Da conversa ao fechamento'}</small><h3>{journey}</h3></div><span className={s.journeyTotal}><strong>{integer.format(rows.length)}</strong><small>atendimentos</small></span></header>
      <div className={s.journeyPath}>
        {stages.map((stage, index) => {
          const count = rows.filter(record => v(record, 'stage') === stage).length;
          const percentage = rows.length ? Math.round(count / rows.length * 100) : 0;
          return <button key={stage} className={s.funnelRow} onClick={() => drillCases({ purpose, journey, stage, freshness: '' })} aria-label={`${stage}: ${count} atendimentos, ${percentage}% da carteira de ${purpose.toLowerCase()} em ${journey.toLowerCase()}`}>
            <span className={s.funnelStepIndex} aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
            <span className={s.funnelStepLabel}><strong>{stage}</strong><span className={s.funnelStepBar} aria-hidden="true"><i style={{ width: `${percentage}%` }} /></span></span>
            <span className={s.funnelStepMetric}><strong>{integer.format(count)}</strong><small>{percentage}% da carteira</small></span>
            <Icon name="arrow" size={16} />
          </button>;
        })}
      </div>
      <div className={s.journeyHealth}>{['Em dia', 'Atenção', 'Atrasado'].map((status, index) => {
        const count = open.filter(record => recordFreshness(record, state) === status).length;
        return <button key={status} onClick={() => drillCases({ purpose, journey, stage: '', freshness: status })} aria-label={`${status}: ${count} atendimentos abertos em ${journey.toLowerCase()}`}><span className={[s.blue, s.amber, s.red][index]}><i aria-hidden="true" /><strong>{count}</strong></span><small>{status}</small></button>;
      })}</div>
      <button className={s.journeyBrowse} onClick={() => drillCases({ purpose, journey, stage: '', freshness: '' })}>Ver todos os atendimentos <Icon name="arrow" size={15} /></button>
    </section>;
  }

  function historicalJourney(purpose: string, journey: string) {
    const history = historicalFunnel(state, { from: filters.from, to: filters.to, assignedTo: personalFilters.assignedTo, purpose, journey });
    const percent = (rate: number | null) => rate === null ? '—' : `${(rate * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
    return <section className={`${s.journeyCard} ${s.historicalJourney}`} data-journey={journey} aria-label={`Histórico de ${journey.toLowerCase()} de ${purpose.toLowerCase()}`}>
      <header className={s.journeyHeading}><span className={s.journeyEmblem}><Icon name="chart" size={22} /></span><div><small>Passagens documentadas</small><h3>{journey}</h3></div><span className={s.journeyTotal}><strong>{integer.format(history.cohortIds.length)}</strong><small>no grupo</small></span></header>
      {history.invalidRange && <p className={s.error} role="alert">Confira as datas: o início precisa ser anterior ou igual ao fim do período.</p>}
      <div className={s.historicalStages}>{history.rows.map((row, index) => <div key={row.stage} className={s.historicalStep}>
        <button className={s.funnelRow} onClick={() => drillHistory(purpose, journey, row.caseIds, row.stage === 'Negociado' ? 'Fechamentos com histórico e ainda confirmados' : `Passaram por ${row.stage}`)} aria-label={`${row.stage}: ${row.count} atendimentos com passagem comprovada, ${percent(row.cohortRate)} do grupo selecionado`}>
          <span className={s.funnelStepIndex} aria-hidden="true">{String(index + 1).padStart(2, '0')}</span><span className={s.funnelStepLabel}><strong>{row.stage}</strong><span className={s.funnelStepBar} aria-hidden="true"><i style={{ width: `${(row.cohortRate ?? 0) * 100}%` }} /></span></span><span className={s.funnelStepMetric}><strong>{integer.format(row.count)}</strong><small>{percent(row.cohortRate)} do grupo</small></span><Icon name="arrow" size={16} />
        </button>
        {row.previousStage && <button className={s.historyConversion} onClick={() => drillHistory(purpose, journey, row.convertedCaseIds, `Avançaram de ${row.previousStage} para ${row.stage}`)} aria-label={`Conversão de ${row.previousStage} para ${row.stage}: ${row.conversionRate === null ? 'sem base comprovada' : `${row.convertedCaseIds.length} de ${row.previousCaseIds.length}, ${percent(row.conversionRate)}`}`}><span>{row.previousStage} → {row.stage}</span><strong>{row.conversionRate === null ? 'Sem base' : percent(row.conversionRate)}</strong><small>{row.convertedCaseIds.length} de {row.previousCaseIds.length} com registro da etapa anterior avançaram depois</small></button>}
      </div>)}</div>
      <div className={s.historyCoverage}><strong>{history.cohortIds.length - history.noEvidenceIds.length} de {history.cohortIds.length} com alguma passagem comprovada</strong><button className={s.textButton} onClick={() => drillHistory(purpose, journey, history.noEvidenceIds, 'Sem passagem comprovada no histórico')}>{history.noEvidenceIds.length} sem nenhuma etapa documentada · ver registros <Icon name="arrow" size={13} /></button></div>
      <button className={s.textButton} onClick={() => drillHistory(purpose, journey, history.cohortIds, 'Grupo do histórico selecionado')}>Ver todos os atendimentos do grupo <Icon name="arrow" size={13} /></button>
    </section>;
  }

  function dashboard() {
    const counts = ['Em dia', 'Atenção', 'Atrasado'].map(status => openCases.filter(record => recordFreshness(record, state) === status).length);
    const upcoming = metrics.upcoming.slice(0, 5);
    const available = properties.filter(record => v(record, 'status') === 'Disponível');
    const pendingLeads = scope.filter(record => record.kind === 'leads' && v(record, 'status') === 'Pendente');
    const total = counts.reduce((sum, count) => sum + count, 0);
    return <>
      <div className={s.dashboardOverview}>
      <div className={s.summaryGrid}>
        <button className={s.summaryCard} onClick={() => drillCases({ status: 'Aberto' })}><span className={s.summaryIcon}><Icon name="people" size={30} /></span><span><small>Atendimentos ativos</small><strong>{integer.format(openCases.length)}</strong><em>{scopedCases.length} na carteira do período</em></span></button>
        <button className={s.summaryCard} onClick={() => navigate('leads', { ...filters, status: 'Pendente' })}><span className={s.summaryIcon}><Icon name="filter" size={30} /></span><span><small>Leads para triagem</small><strong>{pendingLeads.length}</strong><em>Contatos pendentes</em></span></button>
        <button className={s.summaryCard} onClick={() => navigate('properties', { purpose: filters.purpose, assignedTo: filters.assignedTo, status: 'Disponível' })}><span className={s.summaryIcon}><Icon name="home" size={30} /></span><span><small>Imóveis disponíveis</small><strong>{available.length}</strong><em>Inventário atual</em></span></button>
        <button className={s.summaryCard} onClick={() => navigate('proposals', { ...filters, status: 'Aceita' })}><span className={s.summaryIcon}><Icon name="tool" size={30} /></span><span><small>Propostas aceitas</small>{acceptedAmounts(accepted)}<em>{accepted.length} propostas · valores separados</em></span></button>
      </div>
      <div className={s.dashboardControls}>
        <div className={s.dashboardFilterStack}>
          <details className={s.periodFilter}><summary><Icon name="calendar" size={16} /><span>{filters.from || filters.to ? 'Período personalizado' : 'Todo o período'}</span><Icon name="chevron" size={12} /></summary><div data-motion-menu="period" className={s.periodPopover}><label>De<input type="date" aria-label="Data inicial" value={filters.from} onChange={event => setFilters(current => ({ ...current, from: event.target.value }))} /></label><label>Até<input type="date" aria-label="Data final" min={filters.from || undefined} value={filters.to} onChange={event => setFilters(current => ({ ...current, to: event.target.value }))} /></label><label>Finalidade<select aria-label="Finalidade" value={filters.purpose} onChange={event => setFilters(current => ({ ...current, purpose: event.target.value }))}><option value="">Venda e aluguel</option><option>Venda</option><option>Aluguel</option></select></label><button className={s.textButton} onClick={clearFilters}>Limpar filtros</button><small>Período por data de criação. Inventário sem recorte de data.</small></div></details>
          {isAdmin ? <select aria-label="Responsável" value={filters.assignedTo} onChange={event => setFilters(current => ({ ...current, assignedTo: event.target.value }))}><option value="">Todos os responsáveis</option>{state.members.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select> : <span className={s.filterHint}>Meu funil · {actor.name}</span>}
        </div>
        <button className={`${s.primaryButton} ${s.dashboardCreate}`} onClick={() => create('cases')}><Icon name="plus" size={23} /><span>Novo atendimento</span></button>
      </div>
      </div>
      <section className={s.crmPanel}>
        <header className={s.crmPanelHead}><div><span className={s.funnelEyebrow}>ImobFlow · Jornada comercial</span><h2>Seu funil de relacionamento</h2><p>Escolha uma etapa para acompanhar os clientes e o próximo passo.</p></div><button className={s.textButton} onClick={() => navigate('cases', filters)}>Abrir atendimentos <Icon name="arrow" size={16} /></button></header>
        <div className={s.historyTabs} aria-label="Análise dos atendimentos"><button aria-pressed={funnelMode === 'current'} onClick={() => setFunnelMode('current')}>Carteira atual</button><button aria-pressed={funnelMode === 'historical'} onClick={() => setFunnelMode('historical')}>Conversão histórica</button></div>
        <div className={s.purposeTabs} aria-label="Finalidade dos funis">{['Venda', 'Aluguel'].map(purpose => <button key={purpose} className={(filters.purpose || dashboardPurpose) === purpose ? s.segmentActive : ''} aria-pressed={(filters.purpose || dashboardPurpose) === purpose} disabled={Boolean(filters.purpose && filters.purpose !== purpose)} title={filters.purpose && filters.purpose !== purpose ? 'Limpe o filtro de finalidade para visualizar esta aba' : undefined} onClick={() => setDashboardPurpose(purpose)}>{purpose === 'Aluguel' ? 'Locação' : 'Venda'}</button>)}</div>
        {funnelMode === 'historical' && <div className={s.historyExplanation}><strong>Atendimentos criados no período: {filters.from ? date(filters.from) : 'desde o início'} até {filters.to ? date(filters.to) : 'hoje'}.</strong><p>Evolução registrada até {date(new Date().toISOString(), true)}. Cada negociação conta uma vez por etapa; duas negociações do mesmo cliente contam separadamente. O filtro de responsável considera a carteira atual.</p><p>Histórico parcial: importações e a classificação automática de Lead/Atendimento podem não ter eventos registrados. Etapas puladas não são preenchidas. Um registro sem evidência não prova que a etapa não aconteceu.</p></div>}
        <div className={s.journeyGrid}>{funnelMode === 'current' ? funnel(filters.purpose || dashboardPurpose) : historicalJourney(filters.purpose || dashboardPurpose, 'Negociação')}{funnelMode === 'current' ? funnel(filters.purpose || dashboardPurpose, 'Captação') : historicalJourney(filters.purpose || dashboardPurpose, 'Captação')}</div>
        <div className={s.panelFoot}><Icon name="filter" size={13} />{funnelMode === 'current' ? 'Carteira atual no filtro selecionado. Percentuais indicam distribuição, não conversão entre etapas.' : 'Alcance: atendimentos com passagem comprovada ÷ grupo selecionado. Conversão: os que avançaram depois ÷ os que têm registro da etapa anterior, pela data dos registros no CRM. Fechamentos desfeitos ficam fora de Negociado.'}</div>
      </section>
      <div className={s.dashboardFollowups}>
        <section className={s.panel}><div className={s.panelHead}><div><h2><Icon name="calendar" size={22} />Próximas atividades</h2><p>Sua agenda e os próximos passos</p></div><button className={s.iconButton} onClick={() => create('tasks')} aria-label="Criar atividade"><Icon name="plus" size={16} /></button></div>{upcoming.length ? <div className={s.agendaList}>{upcoming.map(task => { const late = Date.parse(v(task, 'dueAt')) < Date.now(); return <button key={task.id} onClick={() => setSelectedId(task.id)}><span className={`${s.agendaIcon} ${late ? s.red : s.blue}`}><Icon name={v(task, 'type') === 'Visita' ? 'home' : 'calendar'} size={17} /></span><span><strong>{label(task)}</strong><small>{memberName(v(task, 'assignedTo'))}</small><time className={late ? s.redText : ''}>{date(v(task, 'dueAt'), true)}{late ? ' · Atrasada' : ''}</time></span><Icon name="arrow" size={13} /></button>; })}</div> : <Empty title="Agenda livre" text="Nenhuma atividade pendente neste filtro." />}<button className={s.panelLink} onClick={() => navigate('tasks', filters)}>Abrir agenda completa <Icon name="arrow" size={14} /></button></section>
        <section className={s.panel}><div className={s.panelHead}><div><h2><Icon name="list" size={22} />Últimas movimentações</h2><p>Histórico registrado na plataforma</p></div><Icon name="clock" /></div><div className={s.eventList}>{state.events.slice().sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5).map(event => <button key={event.id} onClick={() => setSelectedId(event.recordId)}><span className={s.eventDot} /><span><strong>{event.summary}</strong><small>{event.actorName} · {date(event.at, true)}</small></span></button>)}{!state.events.length && <p className={s.inlineEmpty}>As movimentações aparecerão aqui após o primeiro registro.</p>}</div></section>
      </div>
      <details className={s.dashboardDetails}><summary>Mais indicadores da operação <Icon name="chevron" size={16} /></summary>
        <div className={s.dashboardSecondary}>
        <section className={s.panel}><div className={s.panelHead}><div><h2>Saúde dos atendimentos</h2><p>Atualização conforme a etapa</p></div><Icon name="clock" size={18} /></div><div className={s.healthBody}><div className={s.donut} style={{ background: total ? `conic-gradient(var(--health-current) 0 ${counts[0] / total * 100}%, var(--health-near) ${counts[0] / total * 100}% ${(counts[0] + counts[1]) / total * 100}%, var(--health-overdue) ${(counts[0] + counts[1]) / total * 100}% 100%)` : 'var(--border)' }}><span><strong>{total}</strong><small>abertos</small></span></div><div className={s.healthLegend}>{['Em dia', 'Atenção', 'Atrasado'].map((status, index) => <button key={status} onClick={() => drillCases({ freshness: status })}><span className={`${s.legendDot} ${[s.greenDot, s.amberDot, s.redDot][index]}`} />{status}<strong>{counts[index]}</strong><Icon name="arrow" size={12} /></button>)}</div></div><div className={s.panelFoot}>Considera a última atualização de cada atendimento aberto.</div></section>
        <section className={`${s.panel} ${s.inventoryPanel}`}><div className={s.panelHead}><div><h2>Inventário disponível</h2><p>Valores anunciados, não receita</p></div><Icon name="home" /></div>{['Venda', 'Aluguel'].map(purpose => { const rows = available.filter(record => v(record, 'purpose') === purpose); return <button className={s.inventoryRow} key={purpose} onClick={() => navigate('properties', { purpose, assignedTo: filters.assignedTo, status: 'Disponível' })}><span>{purpose}<small>{rows.length} imóveis</small></span><strong>{money.format(rows.reduce((sum, record) => sum + n(record, 'price'), 0))}{purpose === 'Aluguel' && <small>/ mês</small>}</strong></button>; })}</section>
        </div>
        <section className={s.panel}><div className={s.panelHead}><div><h2>Desempenho da equipe</h2><p>Atendimentos e propostas do período selecionado</p></div><button className={s.textButton} onClick={() => navigate('reports', filters)}>Relatório <Icon name="arrow" size={14} /></button></div><div className={s.tableWrap}><table className={s.table}><thead><tr><th>Responsável</th><th>Atendimentos</th><th>Abertos</th><th>Ganhos</th><th>Propostas aceitas</th></tr></thead><tbody>{state.members.filter(person => isAdmin || person.id === actor.brokerId).map(person => { const cases = scopedCases.filter(record => v(record, 'assignedTo') === person.id); const ids = new Set(cases.map(record => record.id)); return <tr key={person.id}><td><button className={s.recordName} onClick={() => drillCases({ assignedTo: person.id })}>{person.name}</button></td><td>{cases.length}</td><td>{cases.filter(record => v(record, 'status') === 'Aberto').length}</td><td>{cases.filter(record => v(record, 'status') === 'Ganho').length}</td><td>{acceptedAmounts(accepted.filter(record => ids.has(v(record, 'caseId'))), true)}</td></tr>; })}</tbody></table></div></section>
      </details>
    </>;
  }

  function moduleView(kind: Kind) {
    const definition = MODULES[kind];
    const stages = filters.journey === 'Captação' ? CAPTURE_STAGES : filters.journey === 'Negociação' ? NEGOTIATION_STAGES : [...NEGOTIATION_STAGES, 'Avaliação', 'Captado'];
    return <>{kind === 'properties' && (isAdmin || mode === 'preview') && <section className={s.propertyMediaBanner} aria-label="IA para fotos dos imóveis"><span className={s.propertyMediaIcon}><Icon name="sparkles" size={25} /></span><div><span>IA para seus imóveis</span><h2>Fotos melhores, imóvel em destaque</h2><p>{mode === 'preview' ? 'Conheça a edição de fotos com imóveis de demonstração, sem alterar sua carteira.' : 'Escolha um imóvel, melhore as fotos e aprove o que vai para a galeria.'}</p></div><a href={mode === 'preview' ? '/modelo-imobiliaria/midias' : '/painel/midias'}>{mode === 'preview' ? 'Experimentar edição de fotos' : 'Melhorar fotos com IA'}<Icon name="arrow" size={17} /></a></section>}{kind === 'cases' && <nav className={s.attendanceBreadcrumb} aria-label="Filtro dos atendimentos"><button className={s.textButton} onClick={() => navigate('dashboard', { from: filters.from, to: filters.to, assignedTo: filters.assignedTo })}>Dashboard</button><span>›</span><strong>Atendimentos</strong>{[filters.purpose === 'Aluguel' ? 'Locação' : filters.purpose, filters.journey, filters.stage].filter(Boolean).map(item => <span key={item}>› {item}</span>)}</nav>}<section className={s.panel}>
      <div className={s.listToolbar}>{['people', 'properties', 'leads'].includes(kind) && <div className={s.segmented}><button aria-label="Visualização em cartões" aria-pressed={recordView === 'cards'} className={recordView === 'cards' ? s.segmentActive : ''} onClick={() => setRecordView('cards')}><Icon name="dashboard" size={18} /></button><button aria-label="Visualização em tabela" aria-pressed={recordView === 'list'} className={recordView === 'list' ? s.segmentActive : ''} onClick={() => setRecordView('list')}><Icon name="list" size={18} /></button></div>}<div className={s.searchInput}><Icon name="search" size={17} /><input aria-label={`Buscar em ${definition.title}`} placeholder={`Buscar em ${definition.title.toLowerCase()}…`} value={query} onChange={event => setQuery(event.target.value)} /></div><span className={s.resultCount}>{filteredRecords.length} {filteredRecords.length === 1 ? 'registro' : 'registros'}</span>{definition.fields.some(field => field.key === 'status') && <select aria-label="Situação" value={filters.status} onChange={event => setFilters(current => ({ ...current, status: event.target.value }))}><option value="">Todas as situações</option>{definition.fields.find(field => field.key === 'status')?.options?.map(status => <option key={status}>{status}</option>)}</select>}{kind === 'cases' && <><select aria-label="Jornada" value={filters.journey} onChange={event => setFilters(current => ({ ...current, journey: event.target.value, stage: '' }))}><option value="">Todas as jornadas</option><option>Negociação</option><option>Captação</option></select><select aria-label="Etapa" value={filters.stage} onChange={event => setFilters(current => ({ ...current, stage: event.target.value }))}><option value="">Todas as etapas</option>{[...NEGOTIATION_STAGES, 'Avaliação', 'Captado'].map(stage => <option key={stage}>{stage}</option>)}</select><div className={s.segmented}><button onClick={() => setView('cards')} className={view === 'cards' ? s.segmentActive : ''} aria-label="Visualização em cartões" aria-pressed={view === 'cards'}><Icon name="dashboard" size={17} /></button><button onClick={() => setView('list')} className={view === 'list' ? s.segmentActive : ''} aria-label="Visualização em lista" aria-pressed={view === 'list'}><Icon name="list" size={17} /></button><button onClick={() => setView('board')} className={view === 'board' ? s.segmentActive : ''} aria-label="Visualização em funil" aria-pressed={view === 'board'}><Icon name="board" size={17} /></button></div></>}</div>
      {kind === 'tasks' && <div className={s.taskTabs}>{[['all', 'Todas'], ['today', 'Hoje'], ['upcoming', 'Próximas'], ['late', 'Atrasadas'], ['done', 'Realizadas']].map(([key, text]) => <button key={key} aria-pressed={taskRange === key} className={taskRange === key ? s.taskTabActive : ''} onClick={() => setTaskRange(key)}>{text}</button>)}</div>}{definition.description && <div className={s.infoStrip}><Icon name="shield" size={15} />{definition.description}</div>}
      {kind === 'cases' && historicalDrill && <div className={s.historyDrill}><div><strong>{historicalDrill.label}</strong><span>Registros selecionados pelo histórico. Os cartões mostram a etapa atual.</span></div><button className={s.textButton} onClick={() => setHistoricalDrill(null)}>Remover recorte histórico ×</button></div>}
      {filters.status && <div className={s.appliedFilters}><Pill>{filters.status}</Pill><button onClick={() => setFilters(current => ({ ...current, status: '' }))}>Remover situação ×</button></div>}{filters.freshness && <div className={s.appliedFilters}><Pill>{filters.freshness}</Pill><button onClick={() => setFilters(current => ({ ...current, freshness: '' }))}>Remover filtro ×</button></div>}
      {kind === 'cases' && view === 'board' ? <div className={s.board}>{stages.map(stage => { const cards = filteredRecords.filter(record => v(record, 'stage') === stage); return <section className={s.boardColumn} key={stage}><header><span>{stage}</span><b>{cards.length}</b></header>{cards.slice(0, recordLimit).map(record => <button className={s.boardCard} key={record.id} onClick={() => setSelectedId(record.id)}><small>{v(record, 'purpose')} · {v(record, 'source')}</small><strong>{label(record)}</strong><span>{String(refName(v(record, 'personId')))}</span><div><Pill>{v(record, 'status')}</Pill><i title={memberName(v(record, 'assignedTo'))}>{initials(memberName(v(record, 'assignedTo')))}</i></div>{v(record, 'nextActivityAt') && <time><Icon name="clock" size={12} />{date(v(record, 'nextActivityAt'), true)}</time>}</button>)}{cards.length > recordLimit && <button className={s.textButton} onClick={() => setRecordLimit(limit => limit + 40)}>Mostrar mais nesta etapa ({cards.length - recordLimit})</button>}<button className={s.boardAdd} onClick={() => create('cases', { stage, journey: filters.journey || (['Avaliação', 'Captado'].includes(stage) ? 'Captação' : 'Negociação'), purpose: filters.purpose || 'Venda' })}><Icon name="plus" size={14} />Adicionar</button></section>; })}</div> : recordTable(filteredRecords.slice(0, recordLimit), kind)}
      {!(kind === 'cases' && view === 'board') && filteredRecords.length > 40 && <div className={s.tableFooter}><span>Mostrando {Math.min(recordLimit, filteredRecords.length)} de {filteredRecords.length} registros · a busca considera todos</span>{recordLimit < filteredRecords.length && <button className={s.textButton} onClick={() => setRecordLimit(limit => limit + 40)}>Mostrar mais 40</button>}</div>}
      <div className={s.tableFooter}><span>Dados salvos na plataforma · versão {state.version}</span><span>{mode === 'preview' ? 'Base fictícia isolada' : 'Sua carteira autorizada'}</span></div>
    </section>{kind === 'properties' && <div className={s.helpNote}><Icon name="shield" size={15} />{hasLiveOperation ? <>Os imóveis operacionais são consultados diretamente do catálogo existente. Fotos, características e divulgação são gerenciadas em <button className={s.textButton} onClick={() => navigate('portfolio')}>Catálogo e fotos</button>.</> : 'Os registros desta nova experiência não substituem o catálogo clássico. Fotos, anúncios e integrações já existentes continuam preservados.'}</div>}</>;
  }

  function reports() {
    const sources = Array.from(new Set(scopedCases.map(record => v(record, 'source') || 'Não informada')));
    const ids = new Set(scope.map(record => record.id));
    const events = state.events.filter(event => ids.has(event.recordId) && (!filters.from || event.at.slice(0, 10) >= filters.from) && (!filters.to || event.at.slice(0, 10) <= filters.to));
    const visits = metrics.visits;
    const losses = scopedCases.filter(record => v(record, 'status') === 'Perdido');
    const reasons = Array.from(new Set(losses.map(record => v(record, 'reason') || 'Não informado')));
    const goals = scope.filter(record => record.kind === 'goals');
    return <><CommissionReport state={state} caseIds={scopedCases.map(record => record.id)} />{isAdmin && <BuyerReportPanel frequency={state.settings.buyerReportFrequency || 'monthly'} />}<div className={s.infoStrip}><Icon name="chart" size={17} />{hasLiveOperation ? <>Relatórios do CRM integrado. Eventos antigos não são inventados; vendas e aluguéis efetivamente registrados continuam em <button className={s.textButton} onClick={() => navigate('results')}>Resultados da operação</button>.</> : 'Relatórios calculados sobre registros da nova experiência. Não são importados eventos históricos que não foram registrados.'}</div><div className={s.reportStats}>{[['Visitas registradas', visits.length], ['Visitas realizadas', visits.filter(record => v(record, 'status') === 'Realizada').length], ['Propostas aceitas', accepted.length], ['Eventos no histórico', events.length]].map(([name, count]) => <div className={s.reportStat} key={name}><span>{name}</span><strong>{count}</strong></div>)}</div><div className={s.bottomGrid}><section className={s.panel}><div className={s.panelHead}><div><h2>Origem dos atendimentos</h2><p>Resultados atuais por canal de entrada</p></div></div><div className={s.tableWrap}><table className={s.table}><thead><tr><th>Origem</th><th>Total</th><th>Ganhos</th><th>Perdidos</th><th>Abertos / pausados</th></tr></thead><tbody>{sources.map(source => { const rows = scopedCases.filter(record => (v(record, 'source') || 'Não informada') === source); return <tr key={source}><td>{source}</td><td>{rows.length}</td><td>{rows.filter(record => v(record, 'status') === 'Ganho').length}</td><td>{rows.filter(record => v(record, 'status') === 'Perdido').length}</td><td>{rows.filter(record => ['Aberto', 'Pausado'].includes(v(record, 'status'))).length}</td></tr>; })}</tbody></table>{!sources.length && <Empty />}</div></section><section className={s.panel}><div className={s.panelHead}><div><h2>Motivos de perda</h2><p>Informados no encerramento do atendimento</p></div></div><div className={s.barList}>{reasons.map(reason => { const count = losses.filter(record => (v(record, 'reason') || 'Não informado') === reason).length; return <div key={reason}><span>{reason}<b>{count}</b></span><i><em style={{ width: `${count / losses.length * 100}%` }} /></i></div>; })}{!losses.length && <Empty title="Nenhuma perda registrada" text="Os motivos serão apresentados após um encerramento como perdido." />}</div></section></div><section className={s.panel}><div className={s.panelHead}><div><h2>Metas e resultados</h2><p>Meta manual × propostas aceitas no mês de aceite (São Paulo), por finalidade</p></div>{isAdmin && <button className={s.textButton} onClick={() => create('goals')}>Cadastrar meta <Icon name="plus" size={14} /></button>}</div><div className={s.goalsGrid}>{goals.map(goal => { const assignedCases = new Set(state.records.filter(record => record.kind === 'cases' && v(record, 'assignedTo') === v(goal, 'assignedTo') && v(record, 'purpose') === v(goal, 'purpose')).map(record => record.id)); const achieved = state.records.filter(record => record.kind === 'proposals' && v(record, 'status') === 'Aceita' && assignedCases.has(v(record, 'caseId')) && monthInSaoPaulo(record.data.acceptedAt) === v(goal, 'month')).reduce((sum, record) => sum + n(record, 'amount'), 0); const percent = n(goal, 'amount') ? achieved / n(goal, 'amount') * 100 : 0; return <button className={s.goalCard} key={goal.id} onClick={() => setSelectedId(goal.id)}><strong>{label(goal)}</strong><small>{memberName(v(goal, 'assignedTo'))} · {v(goal, 'month')} · {v(goal, 'purpose')}</small><div><b>{money.format(achieved)}{v(goal, 'purpose') === 'Aluguel' ? '/mês' : ''}</b><span>de {money.format(n(goal, 'amount'))}{v(goal, 'purpose') === 'Aluguel' ? '/mês' : ''}</span></div><i><em style={{ width: `${Math.min(100, percent)}%` }} /></i><span>{Math.round(percent)}% da meta informada</span></button>; })}{!goals.length && <Empty title="Nenhuma meta cadastrada" text="Defina metas para acompanhar resultados registrados, sem estimativas fictícias." />}</div></section><details className={s.methodology}><summary>Como os indicadores são calculados</summary><p>O período do funil filtra a criação dos atendimentos no fuso de São Paulo. Propostas e visitas pertencem aos atendimentos dessa mesma seleção, independentemente de sua data individual. Nas demais listas, o período filtra a criação do próprio registro. O inventário do dashboard é atual, sem recorte de data; respeita finalidade e responsável. Contagens do funil são a distribuição atual da carteira, não conversões entre etapas. Ganhos e perdas vêm da situação atual dos atendimentos. Venda e locação são totalizadas separadamente: preço de venda e aluguel mensal não são somados. Os valores vêm de propostas aceitas e não representam receita recebida, comissão ou lucro. As metas são preenchidas manualmente, com resultados pelo mês de acceptedAt no fuso de São Paulo e pelo responsável preservado no fechamento. Mudanças de etapa e demais ações ficam no histórico; a taxa histórica entre etapas só deve ser usada quando houver eventos suficientes e um cálculo de coorte validado.</p></details></>;
  }

  const groups: { title: string; icon: string; target: Page; items: Page[]; disabled?: boolean }[] = [
    { title: 'Dashboard', icon: 'home', target: 'dashboard', items: [] },
    { title: 'Conversas', icon: 'conversation', target: 'conversations', items: hasLiveOperation ? ['opportunities'] : [], disabled: !hasLiveOperation },
    { title: 'Leads', icon: 'people', target: 'leads', items: ['leads', 'people', 'cases', 'proposals', ...(hasLiveOperation ? ['customer-base', ...(isAdmin ? ['imports'] : [])] as Page[] : [])] },
    { title: 'Imóveis', icon: 'home', target: 'properties', items: ['properties', ...(hasLiveOperation ? ['portfolio'] as Page[] : []), 'condominiums', 'neighborhoods', 'keys'] },
    { title: 'Agenda', icon: 'calendar', target: hasLiveOperation ? 'appointments' : 'tasks', items: [...(hasLiveOperation ? ['appointments'] as Page[] : []), 'tasks', 'notes'] },
    { title: 'Equipe', icon: 'people', target: isAdmin ? 'members' : 'shifts', items: [...(isAdmin ? ['members', 'teams', ...(hasLiveOperation ? ['brokers'] : [])] as Page[] : []), 'shifts', 'followups', 'captureGoals', 'messages', 'notices'] },
    { title: 'Relatórios', icon: 'chart', target: 'reports', items: ['reports', ...(hasLiveOperation ? ['results'] as Page[] : []), ...(isAdmin ? ['goals', ...(hasLiveOperation ? ['operational-goals'] : [])] as Page[] : [])] },
    ...(isAdmin ? [{ title: 'Campanhas', icon: 'chart', target: 'campaigns' as Page, items: [] }] : []),
    { title: 'Configurações', icon: 'settings', target: 'settings', items: [...(isAdmin ? ['settings', 'ai-settings', 'website-settings', 'content', 'channels'] as Page[] : []), ...(hasLiveOperation ? ['account', 'integrations'] as Page[] : []), 'links'] },
  ];

  const museAction = openMuse && (page === 'appointments' || page === 'tasks') && (
    <button className={s.secondaryButton} type="button" aria-haspopup="dialog" onClick={ask ? () => ask() : openMuse}>
      <Icon name="sparkles" size={17} />{ask ? 'Perguntar sobre a agenda' : 'Assistente Muse'}
    </button>
  );
  const showCreate = page in MODULES && canCreate(page as Kind);
  return <div className={s.app} data-design="linha" data-view={page} data-operational-page={operationalPage || undefined}>
    {mobileNavOpen && <button className={s.sidebarBackdrop} aria-label="Fechar navegação" onClick={() => { setMobileNavOpen(false); }} />}
    <aside data-motion-menu={mobileNavOpen ? "drawer" : undefined} ref={navigationRef} className={`${s.sidebar} ${mobileNavOpen ? s.sidebarOpen : ''}`} role={mobileNavOpen ? 'dialog' : undefined} aria-modal={mobileNavOpen || undefined} aria-label="Navegação ImobFlow">
      <div className={s.sidebarBrand}><button className={s.brand} onClick={() => navigate('dashboard')} aria-label="ImobFlow: ir para o dashboard"><svg width="29" height="36" viewBox="0 0 29 36" fill="none" aria-hidden="true"><path d="M2 34V19l8-4m0 19V8L22 2v32m0-20h5v20" stroke="currentColor" strokeWidth="2" /></svg><span>Imob<b>Flow</b></span></button><button ref={mobileCloseRef} className={s.sidebarClose} aria-label="Fechar navegação lateral" onClick={() => { setMobileNavOpen(false); }}><Icon name="close" /></button></div>
      <nav id="evolution-navigation" className={s.nav} aria-label="Navegação principal" onKeyDown={event => { if (event.key === 'Escape') setMenu(null); }}>
        {groups.map((group, index) => <div className={s.navGroup} key={group.title}>
          <div className={`${s.navItem} ${page === group.target || group.items.includes(page) || creatingLeadPage && group.target === 'leads' ? s.navActive : ''}`}>
            <button className={s.navButton} disabled={group.disabled} title={group.disabled ? 'Disponível no painel integrado' : undefined} aria-current={page === group.target ? 'page' : undefined} onClick={() => navigate(group.target)}><Icon name={group.icon} size={21} /><span>{group.title}</span></button>
            {group.items.length > 0 && <button className={s.navExpand} aria-label={`Opções de ${group.title}`} aria-expanded={menu === group.title} aria-controls={`navigation-group-${index}`} onClick={() => setMenu(menu === group.title ? null : group.title)}><Icon name="chevron" size={13} /></button>}
          </div>
          {menu === group.title && <div id={`navigation-group-${index}`} data-motion-menu="navigation" className={s.navDropdown}>{group.items.map(item => <button key={item} className={page === item ? s.dropdownActive : ''} aria-current={page === item ? 'page' : undefined} onClick={() => navigate(item)}>{pageTitle(item)}</button>)}</div>}
        </div>)}
      </nav>
      <div className={s.sidebarFooter}><button className={`${s.workspaceShortcut} ${page === 'operations' ? s.shortcutActive : ''}`} onClick={() => navigate('operations')}><Icon name="dashboard" size={18} /><span>Central de gestão</span>{attentionCount > 0 && <b className={s.attentionBadge}>{attentionCount}</b>}</button><a className={s.legacyLink} href="/painel?experiencia=classica">Painel clássico <Icon name="external" size={13} /></a><small>Seu negócio, em um só fluxo.</small></div>
    </aside>
    <div className={s.workspace} inert={mobileNavOpen || undefined}>
    <header className={s.pageHead}>
      <button ref={mobileTriggerRef} className={s.mobileMenu} aria-label="Abrir navegação" aria-expanded={mobileNavOpen} aria-controls="evolution-navigation" onClick={() => setMobileNavOpen(true)}><Icon name="list" size={23} /></button>
      <div className={s.pageHeading}><h1 ref={pageHeadingRef} tabIndex={-1}>{title}</h1><p>{creatingLeadPage ? 'Organize o contato e o que ele procura, em um só lugar' : page === 'dashboard' ? 'Visão geral do seu negócio imobiliário' : page === 'conversations' ? 'Relacionamentos que se transformam em oportunidades' : 'Sua operação organizada, do início ao próximo passo'}</p></div>
      <div className={s.headerTools}>
        <div className={s.headerSearch}><Icon name="search" size={18} /><input aria-label="Busca global" placeholder="Pesquisar leads, imóveis, clientes…" value={globalQuery} onChange={event => setGlobalQuery(event.target.value)} />{globalQuery.length >= 2 && <div data-motion-menu="search" className={s.searchResults}>{globalResults.length ? globalResults.map(record => <button key={record.id} onClick={() => { setSelectedId(record.id); setGlobalQuery(''); }}><span>{label(record)}<small>{MODULES[record.kind].title}</small></span><Icon name="arrow" size={15} /></button>) : <p>Nenhum registro encontrado.</p>}</div>}</div>
        {ask && (
          <button type="button" className={s.museShortcut} onClick={() => ask()} aria-haspopup="dialog"
            aria-label="Perguntar ao assistente da ImobFlow" title="Consultar a ImobFlow ou abrir o Muse da Meta">
            <span>Perguntar</span>
          </button>
        )}
        <button className={s.iconButton} aria-label="Atualizar" title="Atualizar dados" onClick={() => void refresh()} disabled={busy || refreshing} aria-busy={refreshing}><Icon name="refresh" size={19} /></button>
        <button className={s.iconButton} aria-label="Mural de avisos" title="Mural de avisos" onClick={() => navigate('notices')}><Icon name="bell" size={22} /></button>
        <AccountMenu onMuse={openMuse} name={actor.name} role={actor.role} preview={mode === 'preview'} onOpen={() => setMenu(null)} />
      </div>
    </header>
    <main ref={motionSurface} className={s.main}>
      {operationalPage && museAction && <div className={s.moduleActions}>{museAction}</div>}
      {mode === 'preview' && <div className={s.previewStrip}><Icon name="shield" size={14} /><strong>Prévia privada</strong><span>Dados fictícios · integrações desligadas · painel clássico preservado.</span></div>}
      {hasLiveOperation && page === 'dashboard' && <details className={s.integrationNote}><summary><Icon name="shield" size={13} />Sua operação real, no novo painel <Icon name="chevron" size={12} /></summary><div><p>Clientes, imóveis e visitas conectados à carteira. Conversas, oportunidades e resultados mantêm as mesmas permissões.</p><button className={s.textButton} onClick={() => navigate('conversations')}>Abrir conversas <Icon name="arrow" size={14} /></button></div></details>}
      {creatingLeadPage && editor && <RecordEditor editor={editor} state={state} actor={actor} busy={busy} error={error} fullPage onDirtyChange={dirty => { leadDraftRef.current.dirty = dirty; }} onClose={() => closeLeadPage()} onSave={saveEditor} />}
      {(page === 'ai-settings' || page === 'website-settings') && isAdmin && <button className={s.secondaryButton} onClick={() => navigate('settings')} style={{ marginBottom: 20 }}>← Voltar às configurações</button>}
      {page === 'ai-settings' && <>{error && <div className={s.error} role="alert">{error}</div>}<AISettings key={actor.companyId} state={state} isAdmin={isAdmin} busy={busy} preview={mode !== 'live'} execute={execute} onDirtyChange={dirty => { aiDraftRef.current.dirty = dirty; }} /></>}
      {page === 'website-settings' && <>{error && <div className={s.error} role="alert">{error}</div>}<WebsiteSettings key={actor.companyId} state={state} isAdmin={isAdmin} busy={busy} execute={execute} onDirtyChange={dirty => { websiteDraftRef.current.dirty = dirty; }} /></>}
      {page === 'campaigns' && isAdmin && <MetaAdsPanel integrated={hasLiveOperation} standalone onDraftState={reportCampaignDraft} />}
      {!operationalPage && !creatingLeadPage && page !== 'campaigns' && page !== 'ai-settings' && page !== 'website-settings' && <>
      {(showCreate || museAction) && <div className={s.moduleActions}>
        {museAction}
        {showCreate && <button className={s.primaryButton} onClick={() => create(page as Kind)}><Icon name="plus" size={17} />{MODULES[page as Kind].singular}</button>}
      </div>}
      {error && !editor && !memberId && <div className={s.error} role="alert"><Icon name="alert" />{error}<button onClick={() => setError('')} aria-label="Fechar aviso"><Icon name="close" size={15} /></button></div>}
      {notice && !editor && !selected && !memberId && <div className={s.success} role="status"><Icon name="check" size={15} />{notice}<button onClick={() => setNotice('')} aria-label="Fechar confirmação"><Icon name="close" size={15} /></button></div>}
      {!['dashboard', 'settings', 'members', 'notes', 'links', 'content', 'channels', 'messages', 'notices', 'teams', 'operations'].includes(page) && <details className={s.moduleFilters}><summary>Filtros de período e responsável</summary><div className={s.filterBar}><span className={s.filterLabel}><Icon name="filter" size={15} />Filtros</span><label>De<input type="date" aria-label="Data inicial" value={filters.from} onChange={event => setFilters(current => ({ ...current, from: event.target.value }))} /></label><label>Até<input type="date" aria-label="Data final" min={filters.from || undefined} value={filters.to} onChange={event => setFilters(current => ({ ...current, to: event.target.value }))} /></label>{isAdmin ? <select aria-label="Responsável" value={filters.assignedTo} onChange={event => setFilters(current => ({ ...current, assignedTo: event.target.value }))}><option value="">Todos os responsáveis</option>{state.members.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select> : <span className={s.filterHint}>Meu funil · {actor.name}</span>}<select aria-label="Finalidade" value={filters.purpose} onChange={event => setFilters(current => ({ ...current, purpose: event.target.value }))}><option value="">Venda e aluguel</option><option>Venda</option><option>Aluguel</option></select><button className={s.textButton} onClick={clearFilters}>Limpar</button><span className={s.filterHint}>{filters.from || filters.to ? 'Por data de criação' : 'Todo o período'}</span></div></details>}
      {page === 'operations' ? <OperationsCenter preview={mode === 'preview'} state={state} actor={actor} busy={busy} execute={execute} onOpenConversations={hasLiveOperation ? () => navigate('conversations') : undefined} onCreate={create} onSelect={setSelectedId} onEdit={record => { setError(''); setEditor({ kind: record.kind, record }); }} /> : <>
      {!isAdmin && brokerComplianceIssues(state, actor.brokerId).length > 0 && <div className={s.warning}><Icon name="alert" size={17} />Novos leads pausados: {brokerComplianceIssues(state, actor.brokerId)[0].message} Regularize os registros para voltar a receber.</div>}{page === 'dashboard' ? <><div className={s.desktopDashboard}>{dashboard()}</div><div className={s.mobileDashboard}><MobileWorkspace state={state} actor={actor} onSelect={setSelectedId} onConversations={hasLiveOperation ? () => navigate('conversations') : undefined} onProperties={() => navigate('properties')} onNewLead={() => create('leads')} onFullFunnel={() => navigate('cases')} /></div></> : page === 'reports' ? reports() : page === 'members' ? <section className={s.panel}><div className={s.infoStrip}><Icon name="shield" size={17} />A especialidade não oculta nem redistribui atendimentos enquanto a regra de separação estiver desligada.</div><div className={s.tableWrap}><table className={s.table}><thead><tr><th>Usuário</th><th>Perfil</th><th>Especialidade</th><th>Equipe</th><th>Ações</th></tr></thead><tbody>{state.members.map(item => <tr key={item.id}><td><span className={s.personCell}><i>{initials(item.name)}</i>{item.name}</span></td><td>{item.role === 'owner' ? 'Administrador' : 'Corretor'}</td><td><Pill>{item.specialization || 'Ambos'}</Pill></td><td>{item.teamId ? String(refName(item.teamId)) : 'Sem equipe'}</td><td>{isAdmin && <button className={s.textButton} onClick={() => { setError(''); setMemberId(item.id); }}><Icon name="edit" size={14} />Editar acesso</button>}</td></tr>)}</tbody></table></div><div className={s.panelFoot}>{hasLiveOperation ? <>Cadastre corretores e gerencie credenciais em <button className={s.textButton} onClick={() => navigate('brokers')}>Corretores e acessos</button>. As permissões desta tela aplicam-se aos módulos adicionais do CRM.</> : 'Novos usuários e credenciais continuam sendo gerenciados no painel clássico. Nenhuma senha é exibida nesta tela.'}</div></section> : page === 'settings' ? <SettingsView state={state} busy={busy} execute={execute} isAdmin={isAdmin} integrated={hasLiveOperation} onCaptureGoal={() => create('captureGoals')} onIntegrations={() => navigate('integrations')} onCampaigns={() => navigate('campaigns')} onAI={() => navigate('ai-settings')} onWebsite={() => navigate('website-settings')} onTeam={() => navigate('brokers')} onAccount={() => navigate('account')} /> : moduleView(page as Kind)}
      </>}
      </>}
      {hasLiveOperation && mountedOperationalPage && renderOperationalPanel && <div className={s.operationalPanel} hidden={!operationalPage} inert={!operationalPage} aria-hidden={!operationalPage}>{renderOperationalPanel(mountedOperationalPage, operationalRefresh, next => navigate(next), id => {
        const property = state.records.find(record => record.kind === 'properties' && (record.legacy?.id === id || record.id === id));
        if (property && canAccess(state, actor, property)) { setSelectedId(property.id); setError(''); }
        else setNotice('Atualize o painel para consultar o relatório e as visitas deste imóvel.');
      })}</div>}
      <footer className={s.footer}><span>ImobFlow <b>·</b> Operação conectada</span><a className={s.textButton} href="/painel?experiencia=classica">Painel clássico <Icon name="external" size={14} /></a><span>{mode === 'preview' ? 'Prévia protegida' : hasLiveOperation ? 'Operação real integrada' : 'Nova experiência'} · versão dos dados {state.version}</span></footer>
    </main>
    </div>
    {editor && !creatingLeadPage && <RecordEditor editor={editor} state={state} actor={actor} busy={busy} error={error} onClose={() => { if (!busy) { setEditor(null); setError(''); } }} onSave={saveEditor} />}
    {selected && !editor && <RecordDetail key={selected.id} onAsk={ask && ['cases', 'people', 'leads', 'properties'].includes(selected.kind) ? () => ask(selected) : undefined} demonstration={mode !== 'live'} onSaved={() => { void refresh(true); }} onDemoSaved={setState} notify={setNotice} onOpenOperational={hasLiveOperation ? next => navigate(next) : undefined} record={selected} state={state} actor={actor} busy={busy} error={error} onClose={() => {
      setSelectedId(assistant?.preview ? assistant.source ?? null : null);
      if (assistant?.preview) setAssistant({ source: assistant.source });
      setError('');
    }} onEdit={() => { setAssistant(null); setError(''); setEditor({ kind: selected.kind, record: selected }); }} onCreate={create} onSelect={setSelectedId} execute={execute} />}
    {member && <MemberEditor member={member} state={state} busy={busy} error={error} onClose={() => setMemberId(null)} onSave={async command => { if (await execute(command)) setMemberId(null); }} />}
    {openMuse && assistant && renderAssistant && (!assistant.source || source) && renderAssistant({
      active: !assistant.preview, record: source, admin: isAdmin, screen: title,
      onClose: () => setAssistant(null),
      onConfigure: () => { setAssistant(null); openMuse(); },
      onOpen: id => {
        const item = state.records.find(row => row.id === id);
        if (!item || !canAccess(state, actor, item) || !['properties', 'cases'].includes(item.kind)) return false;
        setSelectedId(id);
        setAssistant(id === assistant.source ? null : { source: assistant.source, preview: true });
        return true;
      },
    })}
    {openMuse && museOpen && <Dialog key={`${actor.companyId}:${actor.brokerId}`} title="Configurar Muse da Meta" subtitle="Conecte a carteira da ImobFlow à sua conta pessoal" onClose={() => setMuseOpen(false)} wide>{musePanel}</Dialog>}
  </div>;
}

function fieldSection(kind: Kind, field: Field) {
  if (field.key === 'source') return 'Origem do cliente';
  if (kind === 'people') return ['name', 'personType', 'category', 'assignedTo'].includes(field.key) ? 'Identificação e responsável' : ['phone', 'email'].includes(field.key) ? 'Como falar com o cliente' : 'Informações complementares';
  if (kind === 'leads') return ['name', 'personId', 'assignedTo', 'status'].includes(field.key) ? 'Cliente e atendimento' : ['purpose', 'propertyType', 'city', 'region', 'budgetMax'].includes(field.key) ? 'Interesse principal do cliente' : 'Preferências e informações complementares';
  if (kind === 'properties') return ['name', 'code', 'purpose', 'price', 'status', 'assignedTo', 'propertyType'].includes(field.key) ? 'Identificação e negociação' : ['city', 'district', 'address', 'area', 'description'].includes(field.key) ? 'Localização e apresentação' : ['bedrooms', 'parkingSpaces'].includes(field.key) ? 'Características principais' : 'Características e informações complementares';
  return 'Informações do registro';
}

function RecordEditor({ editor, state, actor, busy, error, onClose, onSave, fullPage = false, onDirtyChange }: { editor: Editor; state: CrmState; actor: Actor; busy: boolean; error: string; onClose: () => void; onSave: (data: Values) => Promise<void>; fullPage?: boolean; onDirtyChange?: (dirty: boolean) => void }) {
  const definition = MODULES[editor.kind];
  const guided = ['people', 'leads', 'properties'].includes(editor.kind);
  const brokerReply = actor.role !== 'owner' && editor.kind === 'followups';
  const creatingLead = editor.kind === 'leads' && !editor.record;
  const completeLeadRequired = creatingLead && operationsSettings(state).requireCompleteClassification;
  const creatingProperty = editor.kind === 'properties' && !editor.record;
  const fieldRequired = (field: Field) => Boolean(field.required || creatingProperty && NEW_PROPERTY_FORM_ESSENTIALS.some(key => key === field.key));
  const initial: Values = {};
  for (const field of definition.fields) {
    if (editor.record?.legacy) initial[field.key] = '';
    else {
      if (field.required && field.options?.length && !(guided && ['purpose', 'temperature', 'propertyType'].includes(field.key))) initial[field.key] = field.options[0];
      if (field.ref === 'members') initial[field.key] = ['followups', 'captureGoals', 'shifts'].includes(editor.kind) ? '' : actor.brokerId;
    }
  }
  const rawValues = { ...initial, ...(editor.record?.data || {}), ...(editor.defaults || {}) };
  const prepared: Values = {};
  for (const field of definition.fields) {
    if (workflowFieldKeys.has(field.key)) continue;
    let value = rawValues[field.key] ?? '';
    if (field.type === 'datetime-local' && typeof value === 'string' && validDate(value)) {
      const parts = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value));
      const part = (name: string) => parts.find(item => item.type === name)?.value;
      value = `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
    }
    prepared[field.key] = value;
  }
  if (editor.kind === 'tasks' && !editor.record && actor.role !== 'owner') prepared.assignedTo = actor.brokerId;
  const [data, setData] = useState<Values>(prepared);
  const taskCase = editor.kind === 'tasks' ? state.records.find(record => record.kind === 'cases' && record.id === data.caseId) : undefined;
  const propertyOptions = useMemo(() => {
    const names = new Map(state.records.map(record => [record.id, record.data.name]));
    return state.records.filter(record => record.kind === 'properties').map(record => ({
      id: record.id, name: label(record),
      detail: [v(record, 'code'), v(record, 'propertyType'), v(record, 'district'), v(record, 'city'), v(record, 'purpose'), v(record, 'status')].filter(Boolean).join(' · '),
      search: [v(record, 'address'), names.get(String(record.data.neighborhoodId)) || ''].join(' '),
    }));
  }, [state.records]);
  const [editedLeadFields, setEditedLeadFields] = useState<string[]>(() => Object.keys(editor.defaults || {}));
  const selectedPerson = editor.kind === 'leads' ? state.records.find(record => record.kind === 'people' && record.id === data.personId) : undefined;
  const existingSourceLead = !editor.record && ['leads', 'cases'].includes(editor.kind) ? state.records.find(record => record.kind === 'leads' && record.legacy?.table === 'leads' && record.data.personId === data.personId) : undefined;
  const duplicate = editor.kind === 'people' && state.records.some(record => record.kind === 'people' && record.id !== editor.record?.id && ((data.email && v(record, 'email').toLowerCase() === String(data.email).toLowerCase()) || (data.phone && v(record, 'phone').replace(/\D/g, '') === String(data.phone).replace(/\D/g, ''))));
  const fields = definition.fields.filter(field => !workflowFieldKeys.has(field.key)).filter(field => !brokerReply || ['response', 'status'].includes(field.key));
  if (creatingLead) {
    const firstFields = ['personId', 'name', 'assignedTo', 'status', 'purpose', 'source'];
    const order = (field: Field) => firstFields.includes(field.key) ? firstFields.indexOf(field.key) : firstFields.length;
    fields.sort((a, b) => order(a) - order(b));
  }
  const sectionFor = (field: Field) => !creatingLead ? fieldSection(editor.kind, field)
    : fieldRequired(field) ? 'Dados essenciais'
    : ['propertyType', 'city', 'region', 'budgetMax', 'budgetMin', 'propertyId', 'bedrooms', 'parkingSpaces', 'features'].includes(field.key) ? 'Preferências do imóvel'
    : 'Outros detalhes';
  const sections = [...new Set(fields.map(sectionFor))].sort((a, b) => creatingLead
    ? ['Dados essenciais', 'Preferências do imóvel', 'Outros detalhes'].indexOf(a) - ['Dados essenciais', 'Preferências do imóvel', 'Outros detalhes'].indexOf(b)
    : Number(a.toLowerCase().includes('complementares')) - Number(b.toLowerCase().includes('complementares')));
  const draftRecord: CrmRecord = { id: editor.record?.id || 'draft', kind: editor.kind, data: existingSourceLead ? { ...data, source: existingSourceLead.data.source ?? '' } : data, createdAt: editor.record?.createdAt || new Date().toISOString(), updatedAt: editor.record?.updatedAt || new Date().toISOString(), createdBy: actor.brokerId };
  const update = (field: Field, value: string) => {
    onDirtyChange?.(true);
    if (creatingLead) setEditedLeadFields(current => current.includes(field.key) ? current : [...current, field.key]);
    setData(current => {
    const next: Values = { ...current, [field.key]: field.type === 'number' && value !== '' ? Number(value) : value };
    if (editor.kind === 'leads' && field.key === 'personId') {
      const person = state.records.find(item => item.kind === 'people' && item.id === value);
      const previousPerson = state.records.find(item => item.kind === 'people' && item.id === current.personId);
      if (creatingLead) {
        const linkedLead = state.records.find(item => item.kind === 'leads' && item.legacy?.table === 'leads' && item.data.personId === value);
        for (const candidate of fields) {
          if (candidate.key === 'personId' || editedLeadFields.includes(candidate.key)) continue;
          // Reuse the canonical contact instead of submitting empty preferences
          // over an existing lead. Explicit changes in this draft always win.
          next[candidate.key] = linkedLead?.data[candidate.key] ?? (candidate.key === 'name' ? person?.data.name : candidate.key === 'assignedTo' ? person?.data.assignedTo : undefined) ?? prepared[candidate.key] ?? '';
        }
      } else if (person && (!String(current.name || '').trim() || current.name === previousPerson?.data.name)) next.name = person.data.name;
    }
    if (field.key === 'journey') next.stage = 'Lead';
    if (['caseId', 'leadId'].includes(field.key)) {
      const record = state.records.find(item => item.id === value);
      if (record) for (const key of ['assignedTo', 'propertyId', ...(field.key === 'leadId' ? ['personId', 'source', 'purpose'] : [])]) {
        if (record.data[key] && definition.fields.some(item => item.key === key)) next[key] = record.data[key];
      }
      if (editor.kind === 'tasks' && actor.role !== 'owner') next.assignedTo = actor.brokerId;
    }
    return next;
    });
  };
  function fieldControl(field: Field) {
    const missingOriginal = Boolean(editor.record?.legacy && (editor.record.data[field.key] === undefined || editor.record.data[field.key] === ''));
    const required = fieldRequired(field) && !missingOriginal;
    const storedPhoto = field.key === 'photoUrl' && editor.record?.legacy && /^data:image\//.test(String(data[field.key] || ''));
    let options = field.key === 'stage' ? (data.journey === 'Captação' ? CAPTURE_STAGES : NEGOTIATION_STAGES) : field.key === 'category' ? [...new Set([...state.settings.categories, 'Cliente e proprietário'])] : field.options;
    if (editor.kind === 'followups' && field.key === 'status') {
      options = !editor.record ? ['Pendente'] : brokerReply ? (editor.record.data.status === 'Respondida' ? ['Respondida'] : editor.record.data.status === 'Em andamento' ? ['Em andamento', 'Respondida'] : ['Pendente', 'Em andamento', 'Respondida']) : options?.filter(option => option !== 'Concluída' || editor.record?.data.status === 'Respondida');
    }
    const assignmentFromConversation = Boolean(editor.record?.legacy?.table === 'leads' && field.key === 'assignedTo');
    const linkedSource = field.key === 'source' && (Boolean(existingSourceLead) || (editor.kind === 'cases' && Boolean(data.leadId)) || editor.record?.legacy?.table === 'leads');
    const locked = linkedSource || assignmentFromConversation || Boolean(editor.record && ((editor.kind === 'cases' && ['source', 'personId', 'leadId', 'journey'].includes(field.key)) || (['tasks', 'proposals'].includes(editor.kind) && field.key === 'caseId')));
    const references = field.ref === 'members'
      ? state.members.filter(item => {
        if (editor.kind === 'shifts') return item.role === 'broker';
        if (editor.kind !== 'tasks' || field.key !== 'assignedTo') return true;
        if (editor.record?.data.assignedTo === item.id) return true;
        if (actor.role !== 'owner' && item.id !== actor.brokerId) return false;
        return !taskCase || canAccess(state, { companyId: state.companyId, brokerId: item.id, name: item.name, role: item.role }, taskCase, 'write');
      }).map(item => ({ id: item.id, name: item.name }))
      : field.ref ? state.records.filter(record => record.kind === field.ref).map(record => ({ id: record.id, name: label(record) })) : null;
    const id = `edit-${field.key}`;
    const rental = data.purpose === 'Aluguel' || (editor.kind === 'proposals' && state.records.some(item => item.id === data.caseId && item.data.purpose === 'Aluguel'));
    const fieldLabel = creatingLead && field.key === 'personId' ? 'Cliente' : creatingLead && field.key === 'name' ? 'Nome do lead' : rental && field.key === 'amount' ? (editor.kind === 'goals' ? 'Meta de aluguel mensal contratado (R$)' : 'Aluguel mensal proposto (R$)') : rental && field.key === 'price' ? 'Aluguel mensal (R$)' : field.label;
    if (field.key === 'source') return <div key={field.key} className={s.fullField}><LeadSourcePicker id={id} value={String((existingSourceLead ? existingSourceLead.data.source : data.source) ?? '')} onChange={source => update(field, source)} options={state.settings.sources} disabled={locked || busy} required={required} compact={creatingLead} />{locked && <p className={s.formNote}>Origem vinculada ao lead. Para corrigir, use Registro em Conversas.</p>}</div>;
    if (guided && field.control) {
      const suggestions = field.key === 'propertyType' ? PROPERTY_TYPE_CHOICES : field.key === 'features' ? PROPERTY_FEATURE_CHOICES
        : ['city', 'district', 'region'].includes(field.key) ? locationSuggestions(state.records, field.key as 'city' | 'district' | 'region', String(data.city || '')) : options || [];
      const choices = field.key === 'purpose' && editor.kind === 'leads' ? [{ value: 'Venda', label: 'Comprar' }, { value: 'Aluguel', label: 'Alugar' }] : suggestions;
      const hint = creatingProperty && field.control === 'count' && required ? 'Selecione uma quantidade. Informe 0 quando não houver.' : field.hint;
      return <div key={field.key} className={['choices', 'multi'].includes(field.control) ? s.fullField : ''}><GuidedRecordField id={id} label={fieldLabel} value={String(data[field.key] ?? '')} onChange={value => update(field, value)} mode={field.control} options={choices} required={required} disabled={locked || busy} hint={hint} allowCustom={field.key === 'propertyType'} /></div>;
    }
    if (field.ref === 'properties') return <div key={field.key}><label htmlFor={id}><span>{fieldLabel}{required && <b> *</b>}</span></label><PropertySearchField id={id} value={String(data[field.key] ?? '')} required={required} disabled={locked || busy} onChange={value => update(field, value)} options={propertyOptions} /></div>;
    return <label key={field.key} htmlFor={id} className={field.type === 'textarea' ? s.fullField : ''}>
      <span>{fieldLabel}{required && <b> *</b>}</span>
      {storedPhoto ? <small>Foto existente preservada. Gerencie imagens em Catálogo e fotos.</small>
        : references ? <><select id={id} disabled={locked || busy} required={required} value={String(data[field.key] ?? '')} onChange={event => update(field, event.target.value)}><option value="">Selecione…</option>{references.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select>{assignmentFromConversation && <small>O responsável é definido ao assumir ou devolver o atendimento em Conversas.</small>}{references.length === 0 && <small>Cadastre {field.ref === 'members' ? 'um usuário' : MODULES[field.ref as Kind].singular.toLowerCase()} antes de vincular.</small>}{field.key === 'personId' && editor.kind === 'leads' && <small>{selectedPerson ? [v(selectedPerson, 'phone'), v(selectedPerson, 'email')].filter(Boolean).join(' · ') || 'Contato não informado. Complete telefone ou email na ficha da pessoa para catalogar este lead.' : 'Selecione a pessoa já cadastrada para reutilizar seu telefone ou email, sem duplicar o cliente.'}</small>}</>
        : options ? <select id={id} disabled={locked || busy} required={required} value={String(data[field.key] ?? '')} onChange={event => update(field, event.target.value)}><option value="">{required ? 'Selecione…' : 'Não informado'}</option>{options.map(option => <option key={option}>{option}</option>)}</select>
        : field.type === 'textarea' ? <textarea id={id} disabled={busy} rows={field.key === 'response' ? 5 : 3} required={required || field.key === 'response' && data.status === 'Respondida'} value={String(data[field.key] ?? '')} onChange={event => update(field, event.target.value)} />
        : <input id={id} disabled={locked || busy} list={field.key === 'reason' ? 'evolution-reasons' : undefined} type={field.type || 'text'} required={required} min={creatingProperty && ['area', 'price'].includes(field.key) ? 0.01 : field.min} step={field.type === 'number' ? field.key === 'target' ? '1' : 'any' : undefined} value={String(data[field.key] ?? '')} onChange={event => update(field, event.target.value)} {...(field.key === 'month' ? { pattern: '[0-9]{4}-(0[1-9]|1[0-2])', placeholder: '2026-10' } : {})} />}
    </label>;
  }
  const form = <form className={fullPage ? `${s.registrationForm} ${creatingLead ? leadForm.form : ''}` : undefined} aria-label={fullPage ? 'Cadastro de lead' : undefined} onSubmit={event => { event.preventDefault(); if (busy) return; void onSave(brokerReply ? { status: data.status, response: data.response } : { ...data, ...(existingSourceLead ? { source: existingSourceLead.data.source ?? '' } : typeof data.source === 'string' && data.source !== prepared.source ? { source: data.source.trim() } : {}) }); }}>
      <div className={fullPage ? creatingLead ? leadForm.layout : s.registrationLayout : s.modalFormLayout}>
      <div className={fullPage ? s.registrationFields : s.formBody}>
        {error && <div className={s.error} role="alert"><Icon name="alert" size={16} />{error}</div>}
        {duplicate && <div className={s.warning}><Icon name="alert" size={16} />Já existe uma pessoa com este telefone ou email. Confira o cadastro existente; os contatos não serão mesclados automaticamente.</div>}
        {definition.description && <p className={s.formNote}>{definition.description}</p>}
        {brokerReply && editor.record && <div className={s.followupContext}><strong>{v(editor.record, 'name')}</strong><p>{v(editor.record, 'request')}</p><small>Prazo: {date(v(editor.record, 'dueAt'), true)} · a conclusão depende da revisão do gestor.</small></div>}
        {creatingLead && <div className={leadForm.intro}><p>Selecione o cliente e confira os campos com *. {completeLeadRequired ? 'A empresa exige também o interesse completo do cliente.' : 'As preferências podem ser preenchidas depois.'}</p>{existingSourceLead && <p role="status">Cadastro existente selecionado. Os dados já informados foram reaproveitados para revisão.</p>}{completeLeadRequired && <CatalogHealth state={state} record={draftRecord} />}</div>}
        {guided && !fullPage && !creatingLead && <div className={s.guidedIntro}><span className={s.guidedIntroIcon}><Icon name={editor.kind === 'properties' ? 'home' : 'people'} size={20} /></span><div><strong>{creatingProperty ? 'Selecione as opções e preencha os dados essenciais' : 'Selecione as opções e complete só o que souber'}</strong><p>{editor.kind === 'leads' ? 'Para uma ficha comercial completa: nome, telefone ou email da pessoa vinculada, responsável, origem, compra ou aluguel, tipo de imóvel, cidade ou região e orçamento máximo.' : editor.kind === 'properties' ? 'Comece pela identificação, finalidade, valor, tipo, localização e descrição. Informe área, quartos e vagas; selecione 0 quando não houver. Características adicionais e fotos ficam na seção complementar.' : 'Informe um telefone ou email para facilitar o próximo atendimento. Os demais detalhes podem ser preenchidos depois.'} Campos obrigatórios para salvar continuam marcados com *.</p></div></div>}
        {!fullPage && !creatingLead && ['people', 'leads', 'properties'].includes(editor.kind) && <CatalogHealth state={state} record={draftRecord} />}
        {sections.map((section, index) => {
          const sectionFields = fields.filter(field => sectionFor(field) === section);
          const optional = guided && (creatingLead ? section !== 'Dados essenciais' && !(completeLeadRequired && section === 'Preferências do imóvel') : section.toLowerCase().includes('complementares')) && sectionFields.every(field => !fieldRequired(field));
          if (optional) return <details key={section} id={fullPage ? `lead-section-${index}` : undefined} className={`${s.guidedOptional} ${fullPage ? s.registrationOptional : ''}`} onInvalidCapture={event => { event.currentTarget.open = true; }}><summary><span>{section}</span><small>Opcional · {sectionFields.filter(field => String(data[field.key] ?? '').trim()).length} preenchidos</small></summary><div className={s.formGrid}>{sectionFields.map(fieldControl)}</div></details>;
          if (fullPage) return <section key={section} id={`lead-section-${index}`} className={`${s.registrationSection} ${creatingLead ? leadForm.section : ''}`} aria-labelledby={`lead-section-title-${index}`}><header>{!creatingLead && <span className={s.registrationStep} aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>}<div><h2 id={`lead-section-title-${index}`}>{section}</h2>{!creatingLead && <p>{section === 'Cliente e atendimento' ? 'Vincule o cliente e defina quem vai acompanhar o contato.' : section === 'Origem do cliente' ? 'Selecione como o cliente chegou até a imobiliária.' : 'Escolha o perfil de imóvel e a faixa de investimento.'}</p>}</div></header><div className={s.formGrid}>{sectionFields.map(fieldControl)}</div></section>;
          return section === 'Origem do cliente' ? <div className={s.formSection} key={section}>{sectionFields.map(fieldControl)}</div> : <fieldset className={s.formSection} key={section}><legend>{section}</legend><div className={s.formGrid}>{sectionFields.map(fieldControl)}</div></fieldset>;
        })}
        {creatingLead && !completeLeadRequired && <details className={leadForm.completeness}><summary>Conferir ficha comercial</summary><CatalogHealth state={state} record={draftRecord} /></details>}
        <datalist id="evolution-reasons">{state.settings.lossReasons.map(item => <option key={item} value={item} />)}</datalist>
        {editor.kind === 'proposals' && <p className={s.formNote}>Marcar como “Enviada” registra o status interno. Não envia uma mensagem ao cliente.</p>}
        {editor.kind === 'cases' && <p className={s.formNote}>Pausas e perdas precisam de motivo. Uma mudança de etapa mantém o histórico anterior.</p>}
        {editor.kind === 'followups' && <p className={s.formNote}>O corretor envia o retorno como “Respondida”. O gestor confere, escreve a avaliação e conclui ou solicita um novo retorno. Não há envio ao cliente.</p>}
      </div>
      {fullPage && !creatingLead && <aside className={s.registrationAside} aria-label="Resumo do preenchimento"><div className={s.registrationSummary}><span className={s.registrationEyebrow}>SEU NOVO LEAD</span><h2>Complete no seu ritmo</h2><p>Os campos com * são obrigatórios para salvar. Você pode complementar a ficha depois.</p><CatalogHealth state={state} record={draftRecord} /><nav aria-label="Seções do cadastro">{sections.map((section, index) => <button type="button" key={section} onClick={() => { const target = document.getElementById(`lead-section-${index}`); if (target instanceof HTMLDetailsElement) target.open = true; target?.scrollIntoView({ block: 'start', behavior: 'auto' }); target?.querySelector<HTMLElement>('input:not([type="hidden"]), select, textarea, summary')?.focus({ preventScroll: true }); }}><span>{String(index + 1).padStart(2, '0')}</span>{section}<Icon name="arrow" size={14} /></button>)}</nav><div className={s.registrationSafety}><Icon name="shield" size={17} /><span>Nenhuma mensagem será enviada ao cliente ao cadastrar.</span></div></div></aside>}
      </div>
      <footer className={fullPage ? s.registrationActions : s.dialogActions}>{fullPage && <span><Icon name="shield" size={16} />O cadastro só é criado ao salvar.</span>}<button type="button" className={s.secondaryButton} onClick={onClose} disabled={busy}>Cancelar</button><button type="submit" className={s.primaryButton} disabled={busy}><Icon name="check" size={16} />{busy ? 'Salvando…' : fullPage ? 'Salvar lead' : brokerReply && data.status === 'Respondida' ? 'Enviar retorno ao gestor' : 'Salvar registro'}</button></footer>
    </form>;
  if (fullPage) return <section className={s.leadRegistrationPage} aria-label="Página de cadastro de lead"><div className={s.registrationBreadcrumb}><button type="button" className={s.textButton} onClick={onClose} disabled={busy}><span aria-hidden="true">←</span> Voltar para leads</button><span aria-hidden="true">/</span><span>Novo cadastro</span></div>{form}</section>;
  return <Dialog title={brokerReply ? 'Responder ao gestor' : `${editor.record ? 'Editar' : 'Cadastrar'} ${definition.singular.toLowerCase()}`} subtitle="Os campos com * são obrigatórios. Alterações ficam registradas no histórico." onClose={onClose} wide>{form}</Dialog>;
}

function RecordDetail({ record, state, actor, onAsk, busy, error, onClose, onEdit, onCreate, onSelect, execute, onOpenOperational, demonstration, onSaved, onDemoSaved, notify }: { onAsk?: () => void; demonstration?: boolean; onSaved?: () => void; onDemoSaved?: (state: CrmState) => void; notify?: (message: string) => void; record: CrmRecord; state: CrmState; actor: Actor; busy: boolean; error: string; onClose: () => void; onEdit: () => void; onCreate: (kind: Kind, defaults?: Values) => void; onSelect: (id: string) => void; execute: (command: Command) => Promise<boolean>; onOpenOperational?: (page: OperationalPage) => void }) {
  const [tab, setTab] = useState<'details' | 'history' | 'related'>('details');
  const [comment, setComment] = useState('');
  const definition = MODULES[record.kind];
  const events = state.events.filter(event => event.recordId === record.id || (record.kind === 'cases' && event.caseId === record.id)).slice().sort((a, b) => b.at.localeCompare(a.at));
  const related = state.records.filter(item => item.id !== record.id && ['personId', 'caseId', 'propertyId', 'leadId', 'ownerId', 'condominiumId', 'neighborhoodId'].some(key => v(item, key) === record.id));
  const closureCase = record.kind === 'cases' ? record : record.kind === 'proposals' && v(record, 'status') === 'Aceita' ? state.records.find(item => item.kind === 'cases' && item.id === record.data.caseId) : undefined;
  const closedCase = closureCase && closureCase.data.journey === 'Negociação' && (closureCase.data.status === 'Ganho' || closureCase.data.stage === 'Negociado' || closureCase.legacy?.lifecycleStatus === 'Convertido');
  const canCorrectClosure = Boolean(closedCase && closureCase && canAccess(state, actor, closureCase, 'write') && canAccess(state, actor, record, 'write'));
  const canEdit = canAccess(state, actor, record, 'write'); const resultLocked = (record.kind === 'cases' && closedCase) || (record.kind === 'followups' && ['Concluída', 'Cancelada'].includes(v(record, 'status'))) || (record.kind === 'proposals' && v(record, 'status') === 'Aceita') || (record.kind === 'keys' && v(record, 'status') === 'Devolvida');
  return <Dialog title={label(record)} subtitle={`${definition.singular} · criado em ${date(record.createdAt, true)}`} onClose={onClose} wide>{record.legacy && <div className={s.sourceNotice}><Icon name="shield" size={18} /><div><strong>Cadastro da operação ImobFlow</strong><span>Dados vinculados ao registro original. {canEdit ? "As alterações permitidas nesta ficha atualizam o cadastro real." : "Seu acesso a esta ficha é de consulta."}{record.legacy.missingPurpose ? " A finalidade ainda não foi informada no cadastro de origem." : ""}</span></div>{onOpenOperational && record.kind !== 'properties' && <button className={s.secondaryButton} onClick={() => onOpenOperational(record.kind === 'tasks' ? 'appointments' : 'conversations')}>{record.kind === 'tasks' ? 'Abrir agenda' : 'Abrir conversas'}<Icon name="arrow" size={14} /></button>}</div>}{['people', 'leads', 'properties'].includes(record.kind) && <div className={s.detailCatalog}><CatalogHealth state={state} record={record} /></div>}<div className={s.detailActions}>{onAsk && <button type="button" className={s.secondaryButton} aria-haspopup="dialog" onClick={onAsk}><Icon name="sparkles" size={16} />{record.kind === 'properties' ? 'Perguntar sobre este imóvel' : 'Perguntar sobre este cliente'}</button>}{record.kind === 'properties' && <PropertyPhotoAction record={record} demonstration={demonstration} allowed={canEdit && (actor.role === 'owner' || Boolean(demonstration))} />}{v(record, 'status') && <Pill>{v(record, 'status')}</Pill>}{v(record, 'purpose') && <Pill tone="blue">{v(record, 'purpose')}</Pill>}{record.kind === 'cases' && canEdit && v(record, 'status') === 'Aberto' && <><button className={s.secondaryButton} onClick={() => onCreate('tasks', { caseId: record.id, assignedTo: record.data.assignedTo, propertyId: record.data.propertyId || '', type: 'Visita' })}><Icon name="calendar" size={15} />Agendar</button><button className={s.secondaryButton} onClick={() => onCreate('proposals', { caseId: record.id, propertyId: record.data.propertyId || '' })}><Icon name="tool" size={15} />Proposta</button></>}{record.kind === 'leads' && canEdit && <button className={s.secondaryButton} onClick={() => onCreate('cases', { name: `Atendimento · ${label(record)}`, personId: record.data.personId, leadId: record.id, assignedTo: record.data.assignedTo, source: record.data.source, purpose: record.data.purpose, propertyId: record.data.propertyId || '', journey: 'Negociação', stage: 'Atendimento', status: 'Aberto' })}><Icon name="cases" size={15} />Iniciar atendimento</button>}{canCorrectClosure && closureCase && <ConversationRegistration caseId={closureCase.id} customerName={String(state.records.find(item => item.id === closureCase.data.personId)?.data.name || closureCase.data.name)} triggerAction="correct_close" demonstration={demonstration} demoSnapshot={{ state, actor }} onDemoSaved={onDemoSaved} onSaved={onSaved} notify={notify} disabled={busy} />}{canEdit && !resultLocked && <button className={s.primaryButton} onClick={onEdit}><Icon name="edit" size={15} />Editar</button>}</div>{record.kind === 'cases' && v(record, 'status') !== 'Aberto' && <div className={s.infoStrip}><Icon name="shield" size={15} />{v(record, 'status') === 'Ganho' ? 'Atendimento concluído. Para corrigir um erro neste registro, use Editar fechamento. O histórico será preservado.' : 'Este atendimento não está aberto. Para agendar atividades ou criar propostas, reabra-o em Editar e registre o motivo.'}</div>}<div className={s.tabs}>{([['details', 'Informações'], ['history', `Histórico (${events.length})`], ['related', `Relacionados (${related.length})`]] as const).map(([key, text]) => <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)} className={tab === key ? s.tabActive : ''}>{text}</button>)}</div><div className={s.detailBody}>{error && <div className={s.error} role="alert">{error}</div>}{tab === 'details' ? <><PropertyVisitStartPanel record={record} state={state} actor={actor} busy={busy} execute={execute} onSelect={onSelect} demonstration={demonstration} /><PropertyWorkflowPanel record={record} state={state} canEdit={canEdit} busy={busy} execute={execute} /><VisitWorkflowPanel record={record} state={state} canEdit={canEdit} busy={busy} execute={execute} demonstration={demonstration} />{record.kind === 'cases' && <PropertyFeedbackPanel caseId={record.id} disabled={busy} demonstration={demonstration} />}<dl className={s.detailGrid}>{definition.fields.filter(field => !workflowFieldKeys.has(field.key)).map(field => { const value = v(record, field.key); let text: ReactNode = value || 'Não informado'; if (field.ref === 'members') text = state.members.find(item => item.id === value)?.name || 'Não informado'; else if (field.ref && value) text = <button className={s.textButton} onClick={() => onSelect(value)}>{state.records.find(item => item.id === value)?.data.name || 'Abrir registro'}<Icon name="arrow" size={13} /></button>; else if (field.type === 'date' || field.type === 'datetime-local') text = date(value, field.type === 'datetime-local'); else if (['price', 'amount', 'budgetMin', 'budgetMax'].includes(field.key)) text = value ? money.format(Number(value)) : 'Não informado'; else if (field.type === 'url' && /^https?:\/\//i.test(value)) text = <a className={s.textButton} href={value} target="_blank" rel="noreferrer">Abrir link <Icon name="external" size={13} /></a>; return <div key={field.key} className={field.type === 'textarea' ? s.fullField : ''}><dt>{field.label}</dt><dd>{text}</dd></div>; })}</dl></> : tab === 'history' ? <><div className={s.history}>{events.map(event => <article key={event.id}><span className={s.historyDot}><Icon name={event.type.includes('stage') ? 'arrow' : 'check'} size={12} /></span><header><strong>{event.summary}</strong><time>{date(event.at, true)}</time></header><p>{event.actorName}</p>{event.changes && <dl>{Object.entries(event.changes).map(([key, change]) => <div key={key}><dt>{definition.fields.find(field => field.key === key)?.label || key}</dt><dd>{typeof change === 'object' ? `${String(change.from || '—')} → ${String(change.to || '—')}` : String(change)}</dd></div>)}</dl>}</article>)}{events.length === 0 && <Empty title="Sem eventos anteriores" text="Não criamos históricos fictícios de períodos anteriores ao cadastro." />}</div>{canEdit && <form className={s.commentForm} onSubmit={async event => { event.preventDefault(); if (await execute({ type: 'comment', id: record.id, text: comment })) setComment(''); }}><label htmlFor="history-note">Registrar observação interna</label><textarea id="history-note" required maxLength={4000} rows={3} value={comment} onChange={event => setComment(event.target.value)} placeholder="Descreva o contato, o retorno ou o próximo passo…" /><button className={s.primaryButton} disabled={busy || !comment.trim()}>{busy ? 'Salvando…' : 'Adicionar ao histórico'}</button></form>}</> : related.length ? <div className={s.relatedList}>{related.map(item => <button key={item.id} onClick={() => onSelect(item.id)}><span><small>{MODULES[item.kind].singular}</small><strong>{label(item)}</strong></span>{v(item, 'status') && <Pill>{v(item, 'status')}</Pill>}<Icon name="arrow" size={16} /></button>)}</div> : <Empty title="Nenhum vínculo registrado" text="Atendimentos, imóveis e atividades vinculados a este registro aparecerão aqui." />}</div><footer className={s.detailFooter}><Icon name="shield" size={13} />Registro preservado. Última atualização: {date(record.updatedAt, true)}.</footer></Dialog>;
}

function SettingsView({ state, busy, execute, isAdmin, integrated, onIntegrations, onCampaigns, onAI, onWebsite, onTeam, onAccount, onCaptureGoal }: { state: CrmState; busy: boolean; execute: (command: Command) => Promise<boolean>; isAdmin: boolean; integrated: boolean; onIntegrations: () => void; onCampaigns: () => void; onAI: () => void; onWebsite: () => void; onTeam: () => void; onAccount?: () => void; onCaptureGoal: () => void }) {
  const [days, setDays] = useState<Record<string, number>>(state.settings.inactivityDays);
  const [sources, setSources] = useState(state.settings.sources.join('\n'));
  const [categories, setCategories] = useState(state.settings.categories.join('\n'));
  const [reasons, setReasons] = useState(state.settings.lossReasons.join('\n'));
  const toList = (value: string) => value.split('\n').map(item => item.trim()).filter(Boolean);
  return <SettingsHub state={state} isAdmin={isAdmin} integrated={integrated} onWhatsApp={onIntegrations} onCampaigns={onCampaigns} onAI={onAI} onWebsite={onWebsite} onTeam={onTeam} onAccount={onAccount} onCaptureGoal={onCaptureGoal}><div className={s.settingsGrid}>
    <OperationsSettings state={state} isAdmin={isAdmin} busy={busy} execute={execute} />
    {isAdmin && <ManagementSettings state={state} busy={busy} execute={execute} />}
    <section className={s.panel}>
      <div className={s.panelHead}><div><h2>Distribuição por especialidade</h2><p>Preferências de venda e aluguel</p></div><Icon name="people" /></div>
      <div className={s.settingsBody}>
        <Pill tone="amber">Distribuição automática desligada</Pill>
        <p>As especialidades podem ser cadastradas por usuário. Elas não ocultam nem redistribuem automaticamente a carteira existente.</p>
        <div className={s.warning}><Icon name="alert" size={17} />A separação automática ainda não está habilitada. Atendimentos continuam sujeitos ao responsável e às permissões de carteira configuradas.</div>
        <p>O acesso por módulo permite consultar ou editar a carteira de outros corretores, quando autorizado pelo administrador.</p>
      </div>
    </section>
    <section className={s.panel}>
      <div className={s.panelHead}><div><h2>Prazos de acompanhamento</h2><p>Dias sem atualização por etapa do atendimento</p></div><Icon name="clock" /></div>
      <form className={s.settingsBody} onSubmit={event => { event.preventDefault(); void execute({ type: 'settings', settings: { inactivityDays: days } }); }}>
        <div className={s.thresholdGrid}>{[...NEGOTIATION_STAGES, 'Avaliação', 'Captado'].map(stage => <label key={stage}>{stage}<span><input type="number" min={1} max={365} required disabled={!isAdmin} value={days[stage] ?? 7} onChange={event => setDays(current => ({ ...current, [stage]: Number(event.target.value) }))} />dias</span></label>)}</div>
        <p className={s.formNote}>Em atenção a partir de 80% do prazo. Atrasado quando atingir o limite. São alertas internos, sem envio de mensagens.</p>
        <button className={s.primaryButton} disabled={busy || !isAdmin}>{busy ? 'Salvando…' : 'Salvar prazos'}</button>
      </form>
    </section>
    <section className={s.panel}>
      <div className={s.panelHead}><div><h2>Origens, categorias e motivos</h2><p>Uma opção por linha · até 50 por lista</p></div><Icon name="settings" /></div>
      <form className={s.settingsBody} onSubmit={event => { event.preventDefault(); void execute({ type: 'settings', settings: { sources: toList(sources), categories: toList(categories), lossReasons: toList(reasons) } }); }}>
        <div className={s.formGrid}>
          <label className={s.fullField}>Origens dos leads<textarea required rows={4} maxLength={5000} value={sources} disabled={!isAdmin} onChange={event => setSources(event.target.value)} /></label>
          <label>Categorias de pessoas<textarea required rows={4} maxLength={5000} value={categories} disabled={!isAdmin} onChange={event => setCategories(event.target.value)} /></label>
          <label>Motivos de perda<textarea required rows={4} maxLength={5000} value={reasons} disabled={!isAdmin} onChange={event => setReasons(event.target.value)} /></label>
        </div>
        <p className={s.formNote}>As opções orientam novos cadastros. Valores e históricos já registrados são preservados.</p>
        <button className={s.primaryButton} disabled={busy || !isAdmin}>{busy ? 'Salvando…' : 'Salvar opções'}</button>
      </form>
    </section>
    <section className={s.panel}>
      <div className={s.panelHead}><div><h2>Integrações e segurança</h2><p>Operação externa preservada</p></div><Icon name="shield" /></div>
      <div className={s.settingsBody}>{integrated ? <><Pill tone="blue">Operação real conectada</Pill><p>Clientes, imóveis e visitas são consultados a partir dos cadastros existentes. Os módulos operacionais preservam as mensagens, conexões, fotos, credenciais e permissões atuais.</p><p>Os módulos adicionais do CRM não enviam mensagens automaticamente nem publicam conteúdo em portais. Envio pelo WhatsApp continua sujeito às ações explícitas e verificações da central de conversas.</p><button onClick={onIntegrations} className={s.secondaryButton}>Gerenciar integrações <Icon name="arrow" size={14} /></button></> : <><Pill tone="amber">Nenhum disparo nesta prévia</Pill><p>WhatsApp, email e publicação em portais não são acionados por esta nova experiência. As conexões da plataforma atual não são alteradas.</p><p>A nova base é independente. Os dados da operação clássica não são importados, migrados nem substituídos por estes cadastros.</p><a href="/painel?experiencia=classica" className={s.secondaryButton}>Acessar experiência clássica <Icon name="external" size={14} /></a></>}</div>
    </section>
  </div></SettingsHub>;
}

function MemberEditor({ member, state, busy, error, onClose, onSave }: { member: CrmState['members'][number]; state: CrmState; busy: boolean; error: string; onClose: () => void; onSave: (command: Command) => Promise<void> }) {
  const [specialization, setSpecialization] = useState<'Venda' | 'Aluguel' | 'Ambos'>(member.specialization || 'Ambos');
  const [teamId, setTeamId] = useState(member.teamId || '');
  const [permissions, setPermissions] = useState<NonNullable<typeof member.permissions>>(member.permissions || {});
  const permissionKinds = (Object.keys(MODULES) as Kind[]).filter(kind => !MODULES[kind].admin && !['notes', 'messages', 'tasks', 'proposals', 'followups', 'captureGoals', 'shifts'].includes(kind));
  function changePermission(kind: Kind, permission: 'readOthers' | 'editOthers', checked: boolean) {
    setPermissions(current => {
      const next = { readOthers: current[kind]?.readOthers || false, editOthers: current[kind]?.editOthers || false, [permission]: checked };
      if (permission === 'editOthers' && checked) next.readOthers = true;
      if (permission === 'readOthers' && !checked) next.editOthers = false;
      return { ...current, [kind]: next };
    });
  }
  return <Dialog title={`Acesso · ${member.name}`} subtitle="Estas alterações não transferem automaticamente a carteira." onClose={onClose} wide>
    <form onSubmit={event => { event.preventDefault(); void onSave({ type: 'member', id: member.id, specialization, teamId, permissions }); }}>
      <div className={s.formBody}>{error && <div className={s.error} role="alert">{error}</div>}
        <div className={s.formGrid}>
          <label>Especialidade<select value={specialization} onChange={event => setSpecialization(event.target.value as typeof specialization)}><option value="Ambos">Venda e aluguel</option><option value="Venda">Apenas venda</option><option value="Aluguel">Apenas aluguel</option></select></label>
          <label>Equipe<select value={teamId} onChange={event => setTeamId(event.target.value)}><option value="">Sem equipe</option>{state.records.filter(record => record.kind === 'teams').map(record => <option key={record.id} value={record.id}>{label(record)}</option>)}</select></label>
        </div>
        <p className={s.formNote}>{member.role === 'owner' ? 'Administradores têm acesso administrativo à empresa. Notas pessoais e mensagens internas continuam privadas.' : 'Por padrão, o corretor trabalha com a própria carteira. Os controles abaixo ampliam apenas os acessos explicitamente selecionados.'}</p>
        <div className={s.tableWrap}><table className={`${s.table} ${s.permissionTable}`}><thead><tr><th>Módulo</th><th>Consultar carteira de outros</th><th>Editar carteira de outros</th></tr></thead><tbody>{permissionKinds.map(kind => <tr key={kind}><td>{MODULES[kind].title}</td><td><input type="checkbox" disabled={member.role === 'owner'} checked={member.role === 'owner' || Boolean(permissions[kind]?.readOthers)} aria-label={`Consultar outros: ${MODULES[kind].title}`} onChange={event => changePermission(kind, 'readOthers', event.target.checked)} /></td><td><input type="checkbox" disabled={member.role === 'owner'} checked={member.role === 'owner' || Boolean(permissions[kind]?.editOthers)} aria-label={`Editar outros: ${MODULES[kind].title}`} onChange={event => changePermission(kind, 'editOthers', event.target.checked)} /></td></tr>)}</tbody></table></div>
        <p className={s.formNote}>Propostas e atividades herdam o acesso do atendimento. Bairros, condomínios e links têm leitura compartilhada. Notas pessoais e mensagens não são abertas por estas permissões. As regras são verificadas pelo servidor em cada operação.</p>
      </div>
      <footer className={s.dialogActions}><button type="button" className={s.secondaryButton} onClick={onClose} disabled={busy}>Cancelar</button><button className={s.primaryButton} disabled={busy}>{busy ? 'Salvando…' : 'Salvar acesso'}</button></footer>
    </form>
  </Dialog>;
}
