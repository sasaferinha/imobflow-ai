'use client';
import { useEffect, useMemo, useState } from 'react';
import type { Actor, CrmRecord, CrmState } from '@/lib/evolution/model';
import { mobileWorkspace } from '@/lib/evolution/mobile-workspace';
import s from './mobile-workspace.module.css';

type Props = { state: CrmState; actor: Actor; onSelect: (id: string) => void; onConversations?: () => void; onProperties: () => void; onNewLead: () => void; onFullFunnel: () => void };
const dateFormat = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
function displayDate(value: unknown) {
  const at = Date.parse(String(value));
  return Number.isFinite(at) ? dateFormat.format(at) : 'Sem horário definido';
}
const initialLimits = {
  pending: 4, laterToday: 4, futureTasks: 4, review: 4,
  ongoingVisits: 8, upcomingVisits: 8, overdueVisits: 8, undatedVisits: 8, completedVisits: 8,
};
export default function MobileWorkspace({ state, actor, onSelect, onConversations, onProperties, onNewLead, onFullFunnel }: Props) {
  const [tab, setTab] = useState<'today' | 'visits' | 'funnel'>('today');
  const [broker, setBroker] = useState('');
  const [limits, setLimits] = useState(initialLimits);
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const refresh = () => { if (!document.hidden) setNow(new Date().toISOString()); };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, []);
  const data = useMemo(() => mobileWorkspace(state, actor, broker, now), [state, actor, broker, now]);
  const name = (record: CrmRecord) => String(record.data.name || 'Atendimento');
  const customer = (record: CrmRecord) => {
    const deal = record.kind === 'cases' ? record : state.records.find(row => row.kind === 'cases' && row.id === record.data.caseId);
    return String(state.records.find(row => row.kind === 'people' && row.id === deal?.data.personId)?.data.name || deal?.data.name || record.data.name);
  };
  function visitRow(record: CrmRecord, review = false) {
    const action = review ? 'Revisar' : record.data.status === 'Realizada' ? 'Ver avaliação' : record.data.visitStartedAt ? 'Encerrar' : 'Iniciar';
    return <button type="button" className={s.row} key={record.id} onClick={() => onSelect(record.id)}>
      <span><strong>{customer(record)}</strong>
        <small>{String(state.records.find(row => row.kind === 'properties' && row.id === record.data.propertyId)?.data.name || name(record))}</small>
        <small>{displayDate(record.data.visitStartedAt || record.data.dueAt)}</small>
      </span>
      <span className={s.action}>{action}<b aria-hidden="true">→</b></span>
    </button>;
  }
  function recordList(group: keyof typeof initialLimits, title: string) {
    const records = data[group];
    const visible = limits[group];
    if (!records.length && group !== 'review' && group !== 'completedVisits') return null;
    const heading = <>{title} <span>{records.length}</span></>;
    const content = <>
      {records.slice(0, visible).map(record => {
        if (record.data.type === 'Visita') return visitRow(record, group === 'overdueVisits' || group === 'undatedVisits');
        const client = customer(record);
        const task = name(record);
        return <button type="button" key={record.id} className={s.row} onClick={() => onSelect(record.id)}>
          {group === 'review'
            ? <span><strong>{client}</strong><small>{String(record.data.stage)} · confira o próximo contato</small></span>
            : <span><strong>{task}</strong><small>{displayDate(record.data.dueAt)}{client !== task && ` · ${client}`}</small></span>}
          <b aria-hidden="true">→</b>
        </button>;
      })}
      {group === 'review' && !records.length && <p className={s.empty}>Nenhum atendimento com revisão vencida.</p>}
      {group === 'completedVisits' && !records.length && <p className={s.empty}>As visitas concluídas aparecerão aqui.</p>}
      {records.length > visible && <button type="button" className={s.more} aria-label={`Mostrar mais em ${title}`}
        onClick={() => setLimits(previous => ({ ...previous, [group]: previous[group] + 8 }))}>
        Mostrar mais <span>{visible} de {records.length}</span>
      </button>}
    </>;
    if (group === 'futureTasks' || group === 'completedVisits') {
      return <details className={s.block} aria-label={title}><summary>{heading}</summary>{content}</details>;
    }
    return <section className={s.block} aria-label={title}><h3>{heading}</h3>{content}</section>;
  }
  return <section data-motion-tabs className={s.workspace} aria-label="Atendimento no celular">
    <nav className={s.tabs} aria-label="Área de trabalho do corretor">{([['today','Hoje'],['visits','Visitas'],['funnel','Funil']] as const).map(([key,label]) => <button key={key} aria-current={tab === key ? 'page' : undefined} onClick={() => setTab(key)}>{label}</button>)}</nav>
    {actor.role === 'owner' && <label className={s.ownerFilter}>Responsável<select value={broker} onChange={event => { setBroker(event.target.value); setLimits(initialLimits); }}><option value="">Toda a equipe</option>{state.members.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label>}
    {tab === 'today' && <>
      <header className={s.heading}><div><span>Seu próximo passo</span><h2>Vamos atender?</h2></div><small>{data.open.length} negociações abertas</small></header>
      <div className={s.quickActions}>{onConversations && <button className={s.primary} onClick={onConversations}>Abrir conversas <span aria-hidden="true">→</span></button>}<button onClick={onNewLead}>Cadastrar cliente</button></div>
      <section className={s.block} aria-label="Resumo de visitas">
        {data.ongoingVisits.length > 0 && <><h3>Visita em andamento</h3>{visitRow(data.ongoingVisits[0])}</>}
        <h3>Próxima visita</h3>
        {data.upcomingVisits.length ? visitRow(data.upcomingVisits[0]) : <p className={s.empty}>Nenhuma visita futura agendada.</p>}
        {data.overdueVisits.length > 0 && <p className={s.empty}>Visitas em atraso para revisar ({data.overdueVisits.length})</p>}
        {data.undatedVisits.length > 0 && <p className={s.empty}>Visitas sem horário definido ({data.undatedVisits.length})</p>}
        <button type="button" className={s.textButton} onClick={() => setTab('visits')}>Ver visitas</button>
      </section>
      <section className={s.agenda} aria-label="Tarefas e compromissos">
        <div><h2>Tarefas e compromissos</h2><p className={s.help}>Horário de Brasília</p></div>
        {recordList('pending', 'Em atraso')}
        {recordList('laterToday', 'Ainda hoje')}
        {!data.pending.length && !data.laterToday.length && <p className={s.help}>Sem tarefas ou compromissos em atraso ou para o restante do dia.</p>}
        {recordList('futureTasks', 'Próximos dias')}
      </section>
      {recordList('review', 'Atendimentos a revisar')}
    </>}
    {tab === 'visits' && <>
      <header className={s.heading}><div><span>Horário de Brasília</span><h2>Suas visitas</h2></div></header>
      <button className={s.primary} onClick={onProperties}>Escolher imóvel para visitar <span aria-hidden="true">→</span></button>
      <p className={s.help}>Abra a visita para iniciar ou encerrar. Depois, copie o link de avaliação e envie ao cliente.</p>
      {!data.activeVisits.length && <p className={s.empty}>Nenhuma visita pendente. Você pode iniciar uma pela ficha do imóvel.</p>}
      {recordList('ongoingVisits', 'Em andamento')}
      {recordList('upcomingVisits', 'Próximas visitas')}
      {recordList('overdueVisits', 'Visitas em atraso')}
      {recordList('undatedVisits', 'Sem horário definido')}
      {recordList('completedVisits', 'Visitas encerradas')}
    </>}
    {tab === 'funnel' && <><header className={s.heading}><div><span>Um passo de cada vez</span><h2>{actor.role === 'owner' ? 'Funil da equipe' : 'Meu funil'}</h2></div><small>{data.open.length} abertas</small></header><p className={s.help}>Abra uma etapa para ver os clientes e registrar o próximo passo.</p><div className={s.stageList} aria-label="Etapas da negociação">{data.stages.filter(group => group.stage !== 'Negociado').map((group, index) => <details className={s.stage} key={group.stage}><summary aria-label={`${group.stage}: ${group.records.length} atendimentos abertos`}><span className={s.stageIndex} aria-hidden="true">{String(index + 1).padStart(2, '0')}</span><strong>{group.stage}</strong><span className={s.stageCount}>{group.records.length}<small>abertos</small></span></summary>{group.records.map(record => <button className={s.row} key={record.id} onClick={() => onSelect(record.id)}><span><strong>{customer(record)}</strong><small>{String(record.data.purpose)}{record.data.nextActivityAt ? ` · ${displayDate(record.data.nextActivityAt)}` : ''}</small></span><b aria-hidden="true">→</b></button>)}{!group.records.length && <p className={s.empty}>Nenhum cliente nesta etapa.</p>}</details>)}</div><p className={s.help}>{data.won} negociações concluídas na carteira consultada.</p><button className={s.textButton} onClick={onFullFunnel}>Abrir funil completo e filtros</button></>}
  </section>;
}
