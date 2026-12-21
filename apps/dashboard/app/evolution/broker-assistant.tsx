'use client';

import { useEffect, useRef, useState } from 'react';
import type { PanelAnswer } from '@/lib/muse/panel-answers';
import type { AssistantSlot } from './evolution-client';
import s from './broker-assistant.module.css';

type Turn = { question: string; answer?: PanelAnswer; error?: string };
type Glyph = 'close' | 'send' | 'open' | 'spark' | 'arrow' | 'source';
const paths = {
  close: 'M6 6l12 12M18 6 6 18', send: 'M12 20V4m-7 7 7-7 7 7', open: 'M9 4H4v16h16v-5M13 4h7v7m0-7L10 14',
  spark: 'M10 3c0 6-2 8-8 9 6 1 8 3 8 9 1-6 3-8 9-9-6-1-8-3-9-9Zm9-2v6m-3-3h6',
  arrow: 'M4 12h16m-7-7 7 7-7 7', source: 'M6 3h9l4 4v14H5V3h1Zm8 0v6h5M9 13h6m-6 4h4',
};
function Icon({ name }: { name: Glyph }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

function starters({ record, admin, screen }: AssistantSlot) {
  if (record?.kind === 'properties') return ['Qual o preço e a disponibilidade deste imóvel?'];
  if (record) return ['Quais imóveis combinam com esse cliente?', 'Quando foi o último contato?', 'Qual é a próxima atividade?'];
  const base = ['Imóveis à venda até 200 mil', 'Minha agenda de hoje', 'Quem precisa de retorno?'];
  if (/agenda|tarefas/i.test(screen)) base.unshift('O que tenho amanhã?');
  else if (/imóveis|catálogo/i.test(screen)) base.unshift('Apartamentos para alugar com 2 quartos');
  if (admin) base.unshift('Como estão as vendas e a equipe nesta semana?');
  return base;
}

export default function BrokerAssistant(props: AssistantSlot) {
  const { active, admin, screen, record, onClose, onOpen, onConfigure } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [notice, setNotice] = useState('');
  const waiting = !!turns.length && !turns.at(-1)?.answer && !turns.at(-1)?.error;
  const context = record ? String(record.data.name || record.data.code || 'Ficha aberta') : screen;

  useEffect(() => {
    const panel = dialog.current;
    if (!panel || !active) return;
    panel.showModal();
    if (!window.matchMedia('(pointer: coarse)').matches) input.current?.focus({ preventScroll: true });
    return () => { panel.close(); request.current?.abort(); request.current = null; };
  }, [active]);

  useEffect(() => {
    if (scroll.current && turns.length) {
      const last = scroll.current.lastElementChild as HTMLElement | null;
      if (last) scroll.current.scrollTop = last.offsetTop;
    }
  }, [turns]);

  async function ask(raw: string, suggestedId?: string) {
    let question = raw.trim();
    if (question.length < 2 || request.current) return;
    if (/imob_muse_|bearer\s+/i.test(question)) { setNotice('Retire a chave de acesso da pergunta.'); return; }
    const prior = turns.at(-1);
    if (!suggestedId && prior?.answer?.inventorySearch && /^(?:e\s+)?com\s+(?:\d+|um|uma|dois|duas|três|tres|quatro|cinco)\s+(?:quartos?|vagas?|dormitórios?)\b/i.test(question)) {
      const extra = question.replace(/^e\s+/i, '').replace(/[?!.]+$/, '');
      // Prepend the refinement to retain the original ending, including a customer's name.
      question = extra + ', ' + prior.question;
      suggestedId = prior.answer.suggestionRecordId;
      if (question.length > 400) { setNotice('Encurte a busca original em “Refinar pergunta”.'); return; }
    }
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 25000);
    request.current = controller;
    if (window.matchMedia('(pointer: coarse)').matches) input.current?.blur();
    setNotice('');
    setDraft('');
    setTurns(previous => [...previous.slice(-7), { question }]);
    try {
      const response = await fetch('/api/integrations/muse/ask', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, recordId: record?.id ?? suggestedId }),
      });
      const result = await response.json().catch(() => null) as (PanelAnswer & { error?: string }) | null;
      if (request.current !== controller) return;
      if (response.status === 401 || response.status === 403) {
        setTurns([]);
        setNotice(response.status === 401 ? 'Sua sessão expirou. Entre novamente para continuar.' : 'Você não tem acesso a esta consulta.');
        return;
      }
      if (!response.ok || !result?.title || !Array.isArray(result.cards)) {
        const error = typeof result?.error === 'string' && [400, 429].includes(response.status)
          ? result.error : 'Não consegui conferir os dados agora. Tente novamente.';
        setTurns(items => [...items.slice(0, -1), { question, error }]);
      } else {
        setTurns(items => [...items.slice(0, -1), { question, answer: result }]);
      }
    } catch {
      if (request.current === controller) {
        setTurns(items => [...items.slice(0, -1), { question, error: 'A consulta foi interrompida. Confira a conexão e tente novamente.' }]);
      }
    } finally {
      window.clearTimeout(timeout);
      if (request.current === controller) {
        request.current = null;
        if (!window.matchMedia('(pointer: coarse)').matches) input.current?.focus({ preventScroll: true });
      }
    }
  }

  const suggestions = (list: string[], suggestedId?: string) => <div className={s.choices}>{list.map(item =>
    <button key={item} type="button" disabled={waiting} onClick={() => void ask(item, suggestedId)}>{item}<Icon name="arrow" /></button>)}</div>;

  return <dialog ref={dialog} className={s.panel} onCancel={onClose} aria-label="Assistente da ImobFlow"
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className={s.inner}>
      <header className={s.header}>
        <span className={s.mark}><Icon name="spark" /></span>
        <div><strong>Assistente da ImobFlow</strong><small>{admin ? 'Administrador' : 'Corretor'} · Só consulta</small></div>
        <button type="button" aria-label="Fechar assistente" onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className={s.context}><Icon name="source" /><span>{record ? 'Ficha' : 'Tela'}</span><strong title={context}>{context}</strong></div>
      <div ref={scroll} className={s.body} aria-live="polite" aria-relevant="additions text">
        {!turns.length ? <div className={s.welcome}>
          <h2>{record ? 'O que você quer saber sobre esta ficha?' : 'O que você quer consultar?'}</h2>
          <p>{record ? 'Uso a ficha aberta para responder. Você pode conferir os dados na origem.' :
            'Consulte sua carteira, agenda e imóveis disponíveis.' + (admin ? ' Veja também o resumo da equipe.' : '')}</p>
          {suggestions(starters(props))}
        </div> : turns.map(({ question, answer, error }, index) => <section className={s.turn} key={index}>
          <p className={s.question}>{question}</p>
          {answer ? <>
            <h3>{answer.title}</h3>
            <p>{answer.detail}</p>
            {answer.cards.map((card, i) => {
              const content = <><strong>{card.title}</strong>{card.value && <b>{card.value}</b>}<small>{card.detail}</small></>;
              const id = card.recordId;
              return id ? <button className={s.card} type="button" key={i} disabled={waiting}
                onClick={() => { setNotice(''); if (!onOpen(id)) setNotice('Atualize o painel para conferir esta ficha.'); }}>
                {content}<span>Abrir ficha <Icon name="arrow" /></span>
              </button> : <div className={s.card} key={i}>{content}</div>;
            })}
            <div className={s.source}><Icon name="source" />{answer.source}</div>
            {index === turns.length - 1 && answer.suggestions && suggestions(answer.suggestions, answer.suggestionRecordId)}
          </> : error ? <p role="alert">{error}</p> : <p role="status">Consultando a ImobFlow…</p>}
          {(answer || error) && <button className={s.revise} type="button" disabled={waiting}
            onClick={() => { setDraft(question); input.current?.focus(); }}>Refinar pergunta</button>}
        </section>)}
      </div>
      {notice && <p className={s.notice} role="alert">{notice}</p>}
      <form className={s.compose} onSubmit={event => { event.preventDefault(); void ask(draft); }}>
        <input ref={input} aria-label="Pergunta sobre a ImobFlow" maxLength={400} autoComplete="off"
          placeholder={record ? 'Pergunte sobre a ficha…' : 'Ex. Tem apê no Centro de BH?'} value={draft}
          onChange={event => setDraft(event.target.value)} />
        <button type="submit" aria-label="Enviar pergunta" disabled={waiting || draft.trim().length < 2}><Icon name="send" /></button>
      </form>
      <footer className={s.footer}>
        <a href="https://muse.ai/" target="_blank" rel="noopener noreferrer" aria-label="Abrir Muse da Meta em outra aba">Abrir Muse da Meta <Icon name="open" /></a>
        <button type="button" onClick={onConfigure}>Configurar conexão</button>
      </footer>
    </div>
  </dialog>;
}
