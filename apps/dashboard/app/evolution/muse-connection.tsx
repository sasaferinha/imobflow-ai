'use client';

import { useEffect, useRef, useState } from 'react';
import ui from './evolution.module.css';
import s from './muse-connection.module.css';

type Scope = 'read' | 'agenda';
type Connection = { scope: Scope; expiresAt: string; firstQueryAt?: string };
type Status = { enabled: boolean; connection: Connection | null };
type Action = 'issue' | 'revoke';
const path = '/api/integrations/muse/connection';
const labels = { read: 'Só consultar', agenda: 'Consultar e salvar retornos' };
const expiry = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });

async function request(signal: AbortSignal, action?: Action, scope?: Scope, catalog = false): Promise<Status & { token?: string }> {
  const response = await fetch(path, {
    credentials: 'same-origin', cache: 'no-store', signal, redirect: 'error',
    ...(action && {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(action === 'issue' ? { action, scope, ...(catalog ? { catalog: true } : {}) } : { action }),
    }),
  });
  if (!response.ok) throw new Error(String(response.status));
  const data: unknown = await response.json();
  if (!data || typeof data !== 'object') throw new Error('invalid');
  const { enabled, connection, token } = data as Record<string, unknown>;
  if (typeof enabled !== 'boolean') throw new Error('invalid');
  if (connection === null && action !== 'issue') return { enabled, connection: null };
  if (!connection || typeof connection !== 'object' || action === 'revoke') throw new Error('invalid');
  const { scope: granted, expiresAt, firstQueryAt } = connection as Record<string, unknown>;
  if ((granted !== 'read' && granted !== 'agenda') || typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt))
    || (firstQueryAt !== undefined && (typeof firstQueryAt !== 'string' || !Number.isFinite(Date.parse(firstQueryAt))))) throw new Error('invalid');
  const status: Status = { enabled, connection: { scope: granted, expiresAt, firstQueryAt } };
  if (action !== 'issue') return status;
  const expectedKey = catalog ? /^imob_muse_catalog_[0-9a-f]{64}$/ : /^imob_muse_[0-9a-f]{64}$/;
  if (!enabled || granted !== scope || typeof token !== 'string' || !expectedKey.test(token)) throw new Error('invalid');
  return { ...status, token };
}

function failure(error: unknown, writing = false) {
  if (error instanceof Error && error.message === '401') return 'Sua sessão expirou. Entre novamente para gerenciar o acesso do Muse.';
  if (error instanceof Error && error.message === '429') return 'Houve muitas tentativas. Aguarde alguns minutos e consulte o acesso novamente.';
  return writing
    ? 'Não foi possível confirmar a alteração. Consulte o acesso antes de tentar de novo.'
    : 'Não foi possível consultar seu acesso ao Muse. A agenda continua disponível no painel.';
}

export default function MuseConnection() {
  const [status, setStatus] = useState<Status | null>(null);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const [scope, setScope] = useState<Scope>('read');
  const [confirm, setConfirm] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [promptNotice, setPromptNotice] = useState('');
  const [notice, setNotice] = useState('');
  const [token, setToken] = useState('');
  const [reveal, setReveal] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [catalog, setCatalog] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    let mounted = true;
    request(controller.signal)
      .then(({ enabled, connection }) => { if (mounted) setStatus({ enabled, connection }); })
      .catch(reason => { if (mounted) setError(failure(reason)); })
      .finally(() => clearTimeout(timer));
    return () => {
      mounted = false;
      clearTimeout(timer);
      controller.abort();
      pending.current?.abort();
    };
  }, [retry]);

  async function update(action: Action) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const timer = setTimeout(() => controller.abort(), 15_000);
    setBusy(true);
    setPromptNotice('');
    setNotice('');
    setToken('');
    setReveal(false);
    try {
      const result = await request(controller.signal, action, scope, catalog);
      setStatus({ enabled: result.enabled, connection: result.connection });
      if (action === 'issue') {
        // The server returns the secret once. Keep it out of URLs, stored state and the setup prompt.
        setToken(result.token!);
        setNotice(catalog ? 'Chave criada com acesso ao estoque e às fichas. Guarde-a no cofre do Muse.'
          : 'Chave criada sem acesso ao estoque e às fichas. Guarde-a no cofre do Muse.');
      } else {
        setScope('read');
        setNotice('Acesso revogado. Os registros da agenda foram preservados.');
      }
    } catch (reason) {
      setStatus(null);
      setError(failure(reason, true));
    } finally {
      clearTimeout(timer);
      pending.current = null;
      setBusy(false);
      setCatalog(false);
      setConfirm(null);
    }
  }

  async function copy(text: string, secret = false) {
    const notify = secret ? setNotice : setPromptNotice;
    if (secret) setPromptNotice('');
    try {
      await navigator.clipboard.writeText(text);
      notify(secret ? 'Chave copiada. Cole somente no cofre de credenciais do Muse.' : 'Pedido copiado. Cole na conversa com o Muse.');
    } catch {
      notify(secret ? 'Copie a chave manualmente. Use “Mostrar chave” se estiver oculta.' : 'Abra “Ver pedido” e copie o texto manualmente.');
    }
  }

  if (error) return <div className={s.body}>
    <p role="alert">{error}</p>
    <button type="button" className={ui.secondaryButton} onClick={() => { setError(''); setRetry(n => n + 1); }}>Consultar acesso</button>
  </div>;
  if (!status) return <div className={s.body} role="status">Consultando seu acesso…</div>;
  if (!status.enabled) return <div className={s.body} role="status">O Muse ainda não está disponível para sua imobiliária.</div>;

  const { connection } = status;
  const choosing = !connection || confirm === 'issue';
  const allowsWriting = choosing ? scope === 'agenda' : connection.scope === 'agenda';
  const address = new URL('/api/integrations/muse/mcp', window.location.origin).href;
  const prompt = `Crie um conector personalizado chamado ImobFlow usando MCP via Streamable HTTP em ${address}
Use autenticação Bearer. Peça minha chave de API somente pelo cofre de credenciais, nunca na conversa.
Consulte minha carteira, agenda e pendências. Só consulte estoque e fichas se essas ferramentas estiverem habilitadas na chave. Informe a origem e os filtros aplicados.
Se houver mais de um cliente ou atendimento com o mesmo nome, peça que eu escolha. Antes de salvar um retorno, mostre o cliente, a data, a hora e a observação e espere minha confirmação explícita.`;

  return <div className={s.body}>
    <section>
      <h3><span>1</span>Adicione a ImobFlow ao Muse</h3>
      <p>Entre no <a href="https://muse.ai/" target="_blank" rel="noopener noreferrer">Muse</a> com sua Conta Meta. Se precisar, <a href="https://www.meta.com/pt-br/help/superintelligence/1331373868832401/" target="_blank" rel="noopener noreferrer">veja como criar uma conta</a>.</p>
      <p>Cole o pedido na conversa com o Muse para criar um conector personalizado. O pedido inclui o endereço da ImobFlow, sem a sua chave.</p>
      <div className={s.row}>
        <button type="button" className={ui.secondaryButton} onClick={() => void copy(prompt)}>Copiar pedido para o Muse</button>
        <details className={s.prompt}><summary>Ver pedido</summary><p>{prompt}</p></details>
      </div>
      {promptNotice && <p className={s.notice} role="status">{promptNotice}</p>}
    </section>

    <section aria-busy={busy}>
      <h3><span>2</span>{connection ? 'Gerencie sua chave pessoal' : 'Autorize o acesso à sua conta'}</h3>
      {connection && <div className={s.keyInfo}>
        <strong>{labels[connection.scope]}</strong>
        <p>Chave válida até {expiry.format(new Date(connection.expiresAt))} (Brasília).</p>
        {!confirm && <p>O acesso ao estoque e às fichas exige autorização ao criar a chave. Para mudar essa permissão, use “Trocar chave ou permissão”.</p>}
        <p role="status">{connection.firstQueryAt
          ? 'Primeira consulta com esta chave em ' + expiry.format(new Date(connection.firstQueryAt)) + ' (Brasília).'
          : 'Aguardando a primeira consulta. Peça ao Muse para consultar sua agenda.'}</p>
        {!token && !confirm && !connection.firstQueryAt && <button type="button" className={ui.textButton}
          onClick={() => { setStatus(null); setNotice(''); setRetry(n => n + 1); }}>Verificar conexão</button>}
        {token && !confirm && <div className={s.secret}>
          <p><strong>Copie antes de fechar.</strong> A chave só aparece desta vez. Cole no campo de chave de API do cofre do Muse. Nunca a envie em conversas nem a inclua no endereço.</p>
          <div className={s.row}>
            <button type="button" className={ui.primaryButton} onClick={() => void copy(token, true)}>Copiar chave</button>
            <button type="button" className={ui.secondaryButton} aria-expanded={reveal} onClick={() => setReveal(!reveal)}>{reveal ? 'Ocultar chave' : 'Mostrar chave'}</button>
            <button type="button" className={ui.textButton} onClick={() => { setReveal(false); setToken(''); setNotice('Agora teste a conexão no Muse.'); }}>Já guardei</button>
          </div>
          {reveal && <code className={s.value} translate="no">{token}</code>}
        </div>}
        {!confirm && !busy && <div className={s.row}>
          <button type="button" className={ui.textButton} onClick={() => { setScope(connection.scope); setCatalog(false); setReveal(false); setConfirm('issue'); setNotice(''); }}>Trocar chave ou permissão</button>
          <button type="button" className={`${ui.textButton} ${s.revoke}`} onClick={() => { setReveal(false); setConfirm('revoke'); setNotice(''); }}>Revogar acesso</button>
        </div>}
      </div>}
      {choosing && <>
        <fieldset className={s.choices} disabled={busy}>
          <legend>O que o Muse poderá fazer?</legend>
          {(['read', 'agenda'] as const).map(value => <label key={value} data-selected={scope === value}>
            <input type="radio" name="muse-scope" value={value} checked={scope === value} onChange={() => setScope(value)} />
            <span><strong>{labels[value]}</strong>
              <small>{value === 'read' ? 'Buscar clientes pelo nome e consultar agenda, retornos atrasados e clientes sem contato recente.' : 'Além das consultas, criar uma tarefa com data, hora e a observação que você ditar.'}</small>
            </span>
          </label>)}
          <label data-selected={catalog} style={{ gridColumn: '1 / -1' }}>
            <input type="checkbox" name="muse-catalog" checked={catalog} onChange={event => setCatalog(event.currentTarget.checked)} />
            <span><strong>Autorizar também estoque e fichas (opcional)</strong>
              <small>O Muse poderá consultar os imóveis disponíveis do estoque compartilhado que você pode ver e as fichas da sua carteira, incluindo preferências, orçamento, último contato e próxima atividade.</small>
            </span>
          </label>
        </fieldset>
        <p>A chave é pessoal e vale por 30 dias. Por esta conexão, o Muse não envia mensagens a clientes nem muda etapas do funil.</p>
        {connection && <p><strong>A troca invalida a chave atual.</strong> Atualize o conector no Muse com a nova chave.</p>}
      </>}
      {allowsWriting && confirm !== 'revoke' && <p className={s.guidance}>Confira o resumo no Muse antes de confirmar cada retorno. Se houver uma opção de aprovação por ação, deixe-a ativada.</p>}
      {confirm === 'revoke' && <p>Revogar impede novas consultas e gravações com esta chave. Suas tarefas continuam na agenda.</p>}
      {(!connection || confirm) && <div className={s.row}>
        <button type="button" disabled={busy} className={confirm === 'revoke' ? `${ui.secondaryButton} ${s.revoke}` : ui.primaryButton} onClick={() => void update(confirm || 'issue')}>
          {busy ? 'Aguarde…' : confirm === 'revoke' ? 'Confirmar revogação' : connection ? 'Substituir chave' : 'Criar chave pessoal'}
        </button>
        {confirm && <button type="button" className={ui.secondaryButton} disabled={busy} onClick={() => setConfirm(null)}>Cancelar</button>}
      </div>}
      {notice && <p className={s.notice} role="status">{notice}</p>}
    </section>

    <section className={s.example}>
      <h3><span>3</span>Teste com um áudio no WhatsApp</h3>
      <p>Abra a conversa com o próprio Muse e pergunte <q>O que tenho amanhã na ImobFlow? Quais retornos estão atrasados?</q></p>
      {allowsWriting && <p>Use o nome de um cliente seu. Por exemplo, <q>Busque a Mariana na ImobFlow e me lembre de ligar amanhã às 10h. Ela gostou do apartamento e quer negociar o preço.</q> Após confirmar no Muse, abra <a href="/painel#tasks" target="_blank" rel="noopener noreferrer">Agenda e tarefas</a> para conferir o retorno.</p>}
    </section>
  </div>;
}
