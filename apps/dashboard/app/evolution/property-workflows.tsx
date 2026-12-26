'use client';

import { useEffect, useRef, useState } from 'react';
import { canAccess, type Actor, type CrmCommand, type CrmRecord, type CrmState } from '@/lib/evolution/model';
import type { RegistrationCommon } from '@/lib/evolution/registration-contract';
import { parseComparables, propertyPriceReview, valuation, type Comparable } from '@/lib/evolution/property-workflows';
import { conflictingVisit, propertyReport, propertyVisitOptions } from '@/lib/evolution/property-report';
import { printPropertyReport, publicPropertyCode } from '@/lib/evolution/property-print';
import PropertyFeedbackPanel from './property-feedback-panel';
import s from './property-workflows.module.css';

type Props = { record: CrmRecord; state?: CrmState; canEdit: boolean; busy: boolean; execute: (command: CrmCommand) => Promise<boolean> };
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const localDay = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const dateTime = (value: unknown) => value ? new Date(String(value)).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : 'Não registrada';
const captureKeys = ['capturedAt', 'captureCondition', 'captureDocumentation', 'captureReport'] as const;
const newReference = (): Comparable => ({ source: '', area: 0, price: 0, observedOn: localDay() });

export function PropertyPriceAlert({ record }: { record: CrmRecord }) {
  const review = propertyPriceReview(record);
  return review ? <div className={s.alert} role="status">{review.message}</div> : null;
}

export function PropertyWorkflowPanel({ record, canEdit, busy, execute }: Props) {
  const [capture, setCapture] = useState(() => Object.fromEntries(captureKeys.map(key => [key, String(record.data[key] || '')])));
  const [references, setReferences] = useState<Comparable[]>(() => { try { return parseComparables(record.data.valuationComparables); } catch { return []; } });
  const [adjustment, setAdjustment] = useState(String(record.data.valuationAdjustment || 0));
  const [notes, setNotes] = useState(String(record.data.valuationNotes || ''));
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  if (record.kind !== 'properties') return null;
  const draft = { ...record, data: { ...record.data, valuationComparables: JSON.stringify(references), valuationAdjustment: adjustment, valuationNotes: notes } };
  let estimate: ReturnType<typeof valuation> = null;
  try { estimate = valuation(draft); } catch { /* Incomplete draft remains editable. */ }
  const updateReference = (index: number, patch: Partial<Comparable>) => { setSaved(''); setReferences(rows => rows.map((row, i) => i === index ? { ...row, ...patch } : row)); };
  return <>
    <PropertyPriceAlert record={record} />
    <section className={s.panel} aria-label="Ficha de captação">
      <h3>Ficha de captação</h3><p>Registre a vistoria, a condição do imóvel e o que ainda precisa ser conferido com o proprietário.</p>
      <form onSubmit={async event => { event.preventDefault(); setError(''); setSaved(''); if (await execute({ type: 'save', kind: 'properties', id: record.id, data: capture })) setSaved('Ficha de captação salva.'); }}>
        <div className={s.grid}>
          <label>Data da captação<input type="date" max={localDay()} disabled={!canEdit || busy} value={capture.capturedAt} onChange={e => { setSaved(''); setCapture({ ...capture, capturedAt: e.target.value }); }} /></label>
          <label>Estado de conservação<textarea rows={3} maxLength={6000} disabled={!canEdit || busy} value={capture.captureCondition} onChange={e => { setSaved(''); setCapture({ ...capture, captureCondition: e.target.value }); }} /></label>
          <label>Documentos conferidos e pendências<textarea rows={3} maxLength={6000} disabled={!canEdit || busy} value={capture.captureDocumentation} onChange={e => { setSaved(''); setCapture({ ...capture, captureDocumentation: e.target.value }); }} /></label>
          <label>Relatório do imóvel<textarea rows={3} maxLength={6000} disabled={!canEdit || busy} value={capture.captureReport} placeholder="Diferenciais, reparos, autorização de divulgação e próximos passos…" onChange={e => { setSaved(''); setCapture({ ...capture, captureReport: e.target.value }); }} /></label>
        </div>{canEdit && <div className={s.actions}><button className={s.primary} disabled={busy}>Salvar ficha de captação</button></div>}
      </form>
    </section>
    <section className={s.panel} aria-label="Avaliação comparativa do imóvel">
      <h3>Avaliação comparativa</h3><p>Informe ao menos 3 imóveis da mesma região, tipo e finalidade. A estimativa usa a mediana do preço por m² e a área deste imóvel ({Number(record.data.area) || 'não informada'} m²). Para aluguel, use os valores mensais. A faixa reflete apenas as referências informadas; não é um laudo de avaliação.</p>
      <form onSubmit={async event => {
        event.preventDefault(); setError(''); setSaved('');
        try { parseComparables(JSON.stringify(references)); } catch (e) { setError((e as Error).message); return; }
        if (await execute({ type: 'save', kind: 'properties', id: record.id, data: { valuationComparables: JSON.stringify(references), valuationAdjustment: Number(adjustment || 0), valuationNotes: notes } })) setSaved('Referências da avaliação salvas.');
      }}>
        {references.map((row, index) => <fieldset className={s.reference} key={index} disabled={!canEdit || busy}><legend>Referência {index + 1}</legend><div className={s.grid}>
          <label>Fonte ou link<input required maxLength={300} value={row.source} onChange={e => updateReference(index, { source: e.target.value })} /></label>
          <label>Data da pesquisa<input type="date" required value={row.observedOn} max={localDay()} onChange={e => updateReference(index, { observedOn: e.target.value })} /></label>
          <label>Área (m²)<input type="number" required min="0.01" max="10000000" step="0.01" value={row.area || ''} onChange={e => updateReference(index, { area: Number(e.target.value) })} /></label>
          <label>{record.data.purpose === 'Aluguel' ? 'Aluguel mensal (R$)' : 'Preço (R$)'}<input type="number" required min="0.01" max="1000000000000" step="0.01" value={row.price || ''} onChange={e => updateReference(index, { price: Number(e.target.value) })} /></label>
        </div>{canEdit && <div className={s.actions}><button type="button" onClick={() => { setSaved(''); setReferences(rows => rows.filter((_, i) => i !== index)); }}>Remover referência</button></div>}</fieldset>)}
        {canEdit && <div className={s.actions}><button type="button" disabled={busy || references.length >= 10} onClick={() => { setSaved(''); setReferences(rows => [...rows, newReference()]); }}>Adicionar referência</button></div>}
        <div className={s.grid} style={{ marginTop: 14 }}><label>Ajuste por conservação e diferenças (%)<input type="number" min="-30" max="30" step="0.1" disabled={!canEdit || busy} value={adjustment} onChange={e => { setSaved(''); setAdjustment(e.target.value); }} /></label><label>Justificativa e observações<textarea rows={2} maxLength={6000} required={Number(adjustment) !== 0} disabled={!canEdit || busy} value={notes} onChange={e => { setSaved(''); setNotes(e.target.value); }} /></label></div>
        {estimate ? <div className={s.estimate}><span>Estimativa {record.data.purpose === 'Aluguel' ? 'de aluguel mensal' : 'de venda'}</span><strong>{money.format(estimate.estimate)}</strong><small>Faixa das referências: {money.format(estimate.low)} a {money.format(estimate.high)} · {estimate.count} imóveis · {money.format(estimate.perSquareMeter)}/m² antes do ajuste.</small><small>Alterar as referências não modifica o preço anunciado.</small></div> : <p>Adicione 3 referências completas e informe a área na ficha do imóvel para calcular a estimativa.</p>}
        {canEdit && <div className={s.actions}><button className={s.primary} disabled={busy}>Salvar avaliação</button></div>}
      </form>{error && <div className={s.error} role="alert">{error}</div>}{saved && <div className={s.success} role="status">{saved}</div>}
    </section>
  </>;
}

type Report = NonNullable<ReturnType<typeof propertyReport>>;
const visitTime = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });

function PropertyReportPanel({ report, busy, onSelect }: { report: Report; busy: boolean; onSelect?: (id: string) => void }) {
  const [printFailed, setPrintFailed] = useState(false);
  const { code, companyWide, interested, completed, scheduled, ongoing, cancelled, absent, proposals } = report;
  const otherVisits = [
    report.ongoing && `${report.ongoing} em andamento`,
    report.cancelled && `${report.cancelled} cancelada${report.cancelled === 1 ? '' : 's'}`,
    report.absent && `${report.absent} com ausência`,
  ].filter(Boolean).join(', ');
  return <section className={`${s.panel} ${s.report}`} aria-label="Relatório do imóvel">
    <h3>Relatório do imóvel</h3>
    <dl className={s.counts}>
      <div><dt>Interessados</dt><dd>{interested}</dd></div>
      <div><dt>Visitas realizadas</dt><dd>{completed}</dd></div>
      <div><dt>Visitas agendadas</dt><dd>{scheduled}</dd></div>
      <div><dt>Propostas</dt><dd>{proposals}</dd></div>
    </dl>
    <p>Só entram registros que você pode consultar. Cada cliente vinculado conta uma vez. Propostas em rascunho ficam de fora.</p>
    {otherVisits && <p>Outras visitas ({otherVisits})</p>}
    {publicPropertyCode(code) ? <div className={s.printActions}>
      <button type="button" disabled={busy} onClick={() => setPrintFailed(!printPropertyReport({
        code, companyWide, interested, completed, scheduled, ongoing, cancelled, absent, proposals,
      }))}>Imprimir ou salvar PDF para o proprietário</button>
      <span>A versão para o proprietário inclui o código {code} e os totais, sem nomes nem observações.</span>
      {printFailed && <p role="alert" className={s.error}>Não foi possível abrir a impressão. Permita janelas pop-up para a ImobFlow e tente de novo.</p>}
    </div> : <p>Para imprimir o relatório, use um código público curto com número, como IMO-1042.</p>}
    {report.visits.length ? <details>
      <summary>Histórico de visitas ({report.visits.length})</summary>
      <p>Horário de Brasília. Quando não há registro de início ou fim, mostramos a data informada na agenda.</p>
      <ol className={s.visitList}>{report.visits.map(visit => <li key={visit.id}>
        <div className={s.visitHeading}><strong><bdi>{visit.client}</bdi></strong><span>{visit.status}</span></div>
        <div className={s.visitDates}>
          {visit.startedAt && <time dateTime={visit.startedAt}>Início em {visitTime.format(new Date(visit.startedAt))}</time>}
          {visit.endedAt && <time dateTime={visit.endedAt}>Fim em {visitTime.format(new Date(visit.endedAt))}</time>}
          {!visit.startedAt && !visit.endedAt && (visit.dueAt
            ? <time dateTime={visit.dueAt}>Agenda em {visitTime.format(new Date(visit.dueAt))}</time>
            : <span>Horário não informado</span>)}
        </div>
        {visit.observations.length
          ? <div><strong>Observações da visita</strong>{visit.observations.map((note, index) => <p key={index} className={s.readOnly}>{note}</p>)}</div>
          : <p>Sem observações.</p>}
        {onSelect && <button type="button" disabled={busy} onClick={() => onSelect(visit.id)}>Abrir visita</button>}
      </li>)}</ol>
    </details> : <p>Nenhuma visita registrada para este imóvel na sua carteira.</p>}
  </section>;
}

type VisitCommand = Extract<CrmCommand, { type: 'register' | 'visit-start' }>;
type VisitCase = ReturnType<typeof propertyVisitOptions>['cases'][number];

function PastVisitForm({ state, actor, record, selected, report, busy, submit, onSelect }: {
  state: CrmState; actor: Actor; record: CrmRecord; selected: VisitCase; report: Report; busy: boolean;
  submit: (command: VisitCommand) => Promise<string | null>; onSelect?: (id: string) => void;
}) {
  const [contextAt, setContextAt] = useState(() => Date.now());
  const [confirmedLink, setConfirmedLink] = useState(false);
  const [taskId, setTaskId] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [notes, setNotes] = useState('');
  const visits = report.visits.filter(item => item.personId === selected.personId);
  const previous = visits.find(item => item.status === 'Realizada');
  const previousAt = previous?.startedAt || previous?.dueAt || previous?.endedAt;
  const running = visits.find(item => item.status === 'Em andamento');
  const tasks = new Map(state.records.filter(item => item.kind === 'tasks').map(item => [item.id, item]));
  const appointments = visits.filter(item => {
    const task = tasks.get(item.id);
    return item.caseId === selected.id && ['Pendente', 'Confirmada'].includes(item.status) && item.dueAt
      && Date.parse(item.dueAt) <= contextAt && task && !task.data.visitStartedAt && !task.data.visitEndedAt
      && canAccess(state, actor, task, 'write');
  });
  const appointment = appointments.find(item => item.id === taskId);
  const manual = taskId === 'manual' || (!appointments.length && !taskId);
  const occurredAt = `${date}T${time}`;
  const when = Date.parse(appointment?.dueAt || (manual && date && time ? occurredAt + '-03:00' : ''));
  const conflict = conflictingVisit(visits, selected.personId, when, taskId);
  const original = String(tasks.get(appointment?.id || '')?.data.notes || '');
  const room = 2000 - original.length - (original ? 1 : 0);
  const purpose = record.data.purpose;
  // Earlier funnel stages update the primary property when registering a visit.
  const changesLink = selected.linkedElsewhere && state.records.some(item => item.id === selected.id
    && ['Lead', 'Atendimento', 'Agendamento', 'Visita'].includes(String(item.data.stage)));
  const valid = Number.isFinite(when) && when <= contextAt && !conflict
    && (!changesLink || confirmedLink) && (!notes.trim() || notes.trim().length <= room);
  return <form className={s.pastVisit} onSubmit={async event => {
    event.preventDefault();
    if (busy || !valid || (purpose !== 'Venda' && purpose !== 'Aluguel')) return;
    // Omit notes when unchanged. The registration contract replaces this field.
    const common: RegistrationCommon = { ...(selected.needsPurpose ? { purpose } : {}),
      ...(notes.trim() ? { notes: [original, notes.trim()].filter(Boolean).join('\n') } : {}) };
    await submit({ type: 'register', action: 'visit', caseId: selected.id, requestId: crypto.randomUUID(),
      data: appointment ? { ...common, taskId: appointment.id } : { ...common, propertyId: record.id, occurredAt } });
  }}>
    {running && <div className={s.visitHint} role="status">Para concluir a visita em andamento, use Encerrar visita. Aqui você pode registrar uma visita anterior.</div>}
    {previous && <div className={s.visitHint}>
      <span>Última visita realizada por este cliente{previousAt
        ? ` em ${visitTime.format(new Date(previousAt))}` : ' sem horário informado'}.</span>
      {onSelect && <button type="button" disabled={busy} onClick={() => onSelect(previous.id)}>Abrir visita</button>}
    </div>}
    {(appointments.length > 0 || (taskId && !manual)) && <label>Agendamento da visita
      <select required disabled={busy} value={taskId} onChange={e => setTaskId(e.target.value)}>
        <option value="">Selecione a visita que aconteceu</option>
        {appointments.map(item => <option key={item.id} value={item.id}>{visitTime.format(new Date(item.dueAt!))} · {item.status}</option>)}
        <option value="manual">Visita sem agendamento</option>
      </select>
    </label>}
    {appointment && <span>O agendamento existente será marcado como realizado.</span>}
    {manual && <div className={s.grid}>
      <label>Data em que aconteceu<input type="date" required disabled={busy} max={localDay()} value={date} onChange={e => { setDate(e.target.value); setContextAt(Date.now()); }} /></label>
      <label>Horário da visita<input type="time" required disabled={busy} value={time} onChange={e => { setTime(e.target.value); setContextAt(Date.now()); }} /></label>
    </div>}
    <span>Use o horário de Brasília.{selected.needsPurpose ? ` Este atendimento ficará classificado como ${purpose}.` : ''}</span>
    {when > contextAt && <div role="alert" className={s.error}>Informe uma data e um horário que já passaram.</div>}
    {conflict && <div role="alert" className={s.visitHint}>
      <span>{conflict.status === 'Em andamento' ? 'O horário informado coincide com a visita em andamento.' : 'Já existe uma visita para este cliente, imóvel e horário.'}</span>
      {appointments.some(item => item.id === conflict.id) ? <button type="button" disabled={busy} onClick={() => setTaskId(conflict.id)}>Usar agendamento</button>
        : onSelect && <button type="button" disabled={busy} onClick={() => onSelect(conflict.id)}>Abrir visita</button>}
    </div>}
    {original && <span className={s.readOnly}>Observação do agendamento<br />{original}</span>}
    {room > 0 || notes ? <label>Adicionar observação (opcional)<textarea rows={2} disabled={busy} maxLength={Math.max(0, room)} value={notes} onChange={e => setNotes(e.target.value)} /></label>
      : <span>As observações existentes serão mantidas. Para acrescentar detalhes, abra o histórico da visita.</span>}
    {notes.trim().length > Math.max(0, room) && <div role="alert" className={s.error}>Reduza a observação ou limpe o campo antes de confirmar.</div>}
    {changesLink && <label className={s.linkConsent}>
      <input type="checkbox" required disabled={busy} checked={confirmedLink} onChange={e => setConfirmedLink(e.target.checked)} />
      Este atendimento já tem outro imóvel. Quero substituir o vínculo pelo imóvel desta ficha.
    </label>}
    <div><button className={s.primary} disabled={busy || !valid}>{appointment ? 'Confirmar visita realizada' : 'Registrar visita realizada'}</button></div>
  </form>;
}

export function PropertyVisitStartPanel({ record, state, actor, busy, execute, onSelect, demonstration = false }: { record: CrmRecord; state: CrmState; actor: Actor; busy: boolean; execute: Props['execute']; onSelect?: (id: string) => void; demonstration?: boolean }) {
  const [caseId, setCaseId] = useState('');
  const [history, setHistory] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (!caseId || history) return;
    const timer = window.setTimeout(() => setClock(Date.now()), 60000 - (Date.now() % 60000));
    return () => window.clearTimeout(timer);
  }, [caseId, history, clock]);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const inFlight = useRef(false);
  const request = useRef<{ fingerprint: string; id: string } | null>(null);
  if (record.kind !== 'properties') return null;
  const report = propertyReport(state, actor, record.id);
  if (!report) return null;
  const { cases, contacts } = propertyVisitOptions(state, actor, record.id);
  const selected = cases.find(item => item.id === caseId);
  const contact = contacts.find(item => `create:${item.id}` === caseId);
  const available = ['Disponível', 'Reservado'].includes(String(record.data.status));
  const past = !available || history;
  const activeIds = new Set(report.visits.filter(visit => visit.status === 'Em andamento').map(visit => visit.id));
  const visits = state.records.filter(item => item.kind === 'tasks' && activeIds.has(item.id) && canAccess(state, actor, item, 'write'));
  const scheduled = report.visits.filter(visit => visit.personId === selected?.personId && ['Pendente', 'Confirmada'].includes(visit.status));
  const conflict = selected && conflictingVisit(report.visits, selected.personId, clock, '', true);
  const purpose = record.data.purpose;
  async function submit(command: VisitCommand) {
    if (busy || inFlight.current) return null;
    inFlight.current = true; setError(''); setSaved('');
    const fingerprint = JSON.stringify({ ...command, requestId: '' });
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: command.requestId };
    const id = request.current.id;
    try {
      if (!await execute({ ...command, requestId: id })) return null;
      request.current = null;
      if (command.type === 'register' && command.action === 'new_negotiation') {
        setCaseId(id);
        setSaved('Atendimento criado e selecionado. Agora registre a visita.');
      } else {
        setCaseId('');
        if (command.type === 'register') setSaved('Visita registrada. Confira o histórico no relatório deste imóvel.');
        else onSelect?.(record.legacy ? `appointment:${id}` : id);
      }
      return id;
    } catch {
      setError('Não foi possível confirmar o registro. Atualize antes de tentar novamente.');
      return null;
    } finally { inFlight.current = false; }
  }
  return <>
    <PropertyReportPanel key={record.id} report={report} busy={busy} onSelect={onSelect} />
    <section className={s.panel} aria-label="Visitar este imóvel"><h3>Visitar este imóvel</h3>
    {visits.map(visit => <div className={s.reference} key={visit.id}><strong>{String(visit.data.name || '').trim() || 'Visita em andamento'}</strong><p>Em andamento desde {dateTime(visit.data.visitStartedAt)}</p><VisitWorkflowPanel record={visit} state={state} canEdit busy={busy} execute={execute} demonstration={demonstration} /></div>)}
    {available ? <div className={s.visitMode} role="group" aria-label="Quando foi a visita?">
      <button type="button" aria-pressed={!past} disabled={busy} onClick={() => { setHistory(false); setSaved(''); setClock(Date.now()); }}>Iniciar agora</button>
      <button type="button" aria-pressed={past} disabled={busy} onClick={() => { setHistory(true); setSaved(''); }}>Visita já realizada</button>
    </div> : <p>Este imóvel está indisponível para novas visitas. Você pode registrar uma visita já realizada.</p>}
    {cases.length || contacts.length ? <>
      <label>Cliente / atendimento<select required disabled={busy} value={caseId} onChange={event => { setCaseId(event.target.value); setError(''); setSaved(''); setClock(Date.now()); }}>
        <option value="">Escolha o cliente</option>
        {cases.map(item => <option key={item.id} value={item.id}>{item.label}{item.linkedElsewhere ? ' · Outro imóvel' : ''}</option>)}
        {contacts.length > 0 && <optgroup label="Criar atendimento para este imóvel">
          {contacts.map(item => <option key={item.id} value={`create:${item.id}`}>Criar atendimento · {item.name}</option>)}
        </optgroup>}
      </select></label>
      {selected?.linkedElsewhere && contacts.some(item => item.id === selected.id) && <p>Para manter o imóvel atual do cliente, escolha <strong>Criar atendimento</strong> na lista.</p>}
      {contact && (purpose === 'Venda' || purpose === 'Aluguel') ? <div className={s.reference}>
        <p>Crie uma negociação de {purpose.toLocaleLowerCase('pt-BR')} para este imóvel. O cadastro de {contact.name} e os atendimentos anteriores serão preservados.</p>
        <button type="button" disabled={busy} onClick={() => void submit({ type: 'register', action: 'new_negotiation',
          requestId: crypto.randomUUID(), caseId: contact.id, data: { purpose, propertyId: record.id,
            name: `${purpose} · ${report.code || record.data.name || 'Imóvel'}`.slice(0, 200) } })}>Criar atendimento</button>
      </div> : past ? selected && <PastVisitForm key={selected.id} {...{ state, actor, record, selected, report, busy, submit, onSelect }} /> :
      <form onSubmit={async event => {
        event.preventDefault();
        if (!selected || conflict) return;
        await submit({ type: 'visit-start', caseId, propertyId: record.id, requestId: crypto.randomUUID() });
      }}>
        {conflict ? <div className={s.reference} role="status">
          <p>{conflict.status === 'Em andamento' ? 'Este cliente já está em visita neste imóvel. Abra a visita para encerrá-la.'
            : conflict.status === 'Realizada' ? 'A visita deste horário já foi registrada. Confira o histórico.'
            : 'Já existe uma visita para este cliente e horário. Inicie pelo agendamento existente.'}</p>
          {onSelect && <button type="button" className={s.primary} disabled={busy} onClick={() => onSelect(conflict.id)}>
            {['Pendente', 'Confirmada'].includes(conflict.status) ? 'Abrir agendamento' : 'Abrir visita'}
          </button>}
        </div> : onSelect && scheduled.length > 0 && <div className={s.reference}>
          <p>Já existe agendamento. Abra a visita marcada para evitar um registro duplicado.</p>
          <div className={s.actions}>{scheduled.map(visit => <button type="button" key={visit.id} disabled={busy} onClick={() => onSelect(visit.id)}>Abrir agendamento{visit.dueAt && ` de ${visitTime.format(new Date(visit.dueAt))}`}</button>)}</div>
        </div>}
        {!conflict && <div className={s.actions}><button className={s.primary} disabled={busy || !selected}>{scheduled.length ? 'Iniciar outra visita' : 'Iniciar visita'}</button></div>}
      </form>}
    </> : <p>Você ainda não possui atendimento aberto compatível com este imóvel. Em Leads, cadastre o cliente ou confira a carteira e a finalidade do atendimento.</p>}
    {saved && <p role="status" className={s.success}>{saved}</p>}
    {error && <p role="alert" className={s.error}>{error}</p>}
  </section></>;
}

export function VisitWorkflowPanel({ record, canEdit, busy, execute, demonstration = false }: Props & { demonstration?: boolean }) {
  const [feedback, setFeedback] = useState(String(record.data.clientFeedback || ''));
  const inFlight = useRef(false);
  if (record.kind !== 'tasks' || record.data.type !== 'Visita') return null;
  const started = Boolean(record.data.visitStartedAt), finished = Boolean(record.data.visitEndedAt);
  const active = ['Pendente', 'Confirmada'].includes(String(record.data.status));
  async function progress(action: 'start' | 'finish') {
    if (inFlight.current || busy) return;
    inFlight.current = true;
    try { await execute({ type: 'visit-progress', id: record.id, action, ...(action === 'finish' ? { feedback } : {}) }); }
    finally { inFlight.current = false; }
  }
  return <section className={s.panel} aria-label="Registro da visita"><h3>Registro da visita</h3><p>Início e encerramento ficam no histórico. Ao encerrar, você recebe o link para enviar a avaliação ao cliente.</p>
    <div className={s.times}><span>Início<strong>{dateTime(record.data.visitStartedAt)}</strong></span><span>Encerramento<strong>{dateTime(record.data.visitEndedAt)}</strong></span></div>
    {canEdit && active && !started && <button className={s.primary} disabled={busy} onClick={() => void progress('start')}>Iniciar visita</button>}
    {canEdit && active && started && !finished ? <form onSubmit={async event => { event.preventDefault(); await progress('finish'); }}><details><summary>Adicionar observação (opcional)</summary><label>Observação da visita<textarea rows={2} maxLength={6000} value={feedback} disabled={busy} onChange={e => setFeedback(e.target.value)} placeholder="Algo que deseja guardar sobre esta visita…" /></label></details><div className={s.actions}><button className={s.primary} disabled={busy}>Encerrar visita</button></div></form> : record.data.clientFeedback ? <p className={s.readOnly}>{String(record.data.clientFeedback)}</p> : !active && <p>Visita {String(record.data.status).toLocaleLowerCase('pt-BR')}. Os registros anteriores foram preservados.</p>}
    {finished && Boolean(record.data.caseId) && <PropertyFeedbackPanel key={record.id} caseId={String(record.data.caseId)} visitId={record.id} disabled={!canEdit || busy} demonstration={demonstration} />}
  </section>;
}
