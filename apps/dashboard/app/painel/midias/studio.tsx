'use client';
/* eslint-disable @next/next/no-img-element -- Private generated previews and company catalogue photos. */
import { useEffect, useRef, useState } from 'react';
import { approveMediaAiJob, createMediaAiJob, followMediaAiJob, getMediaAiStatus, getMediaProperties, loadMediaAiResult, MediaAiRequestError, refreshMediaAiJob, type MediaAiInput, type MediaAiJob, type MediaAiKind, type MediaAiStatus, type MediaProperty } from '@/lib/media-studio/client';
import { preparePropertyPhotoFile } from '@/lib/property-media-renderer';
import { prepareMediaPropertySource } from '@/lib/media-studio/property-source';
import s from './studio.module.css';

const labels: Record<MediaAiJob['status'], string> = { reserved: 'Na fila', submitting: 'Enviando à IA', processing: 'Gerando', completed: 'Pronto para revisar', failed: 'Não concluído', unknown: 'Confirmação pendente' };
const message = (error: unknown) => error instanceof Error ? error.message : 'Não foi possível concluir. Tente novamente.';
export default function Studio() {
  const [properties, setProperties] = useState<MediaProperty[]>([]), [selected, setSelected] = useState(''), [query, setQuery] = useState('');
  const [status, setStatus] = useState<MediaAiStatus | null>(null), [loaded, setLoaded] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [index, setIndex] = useState(0), [kind, setKind] = useState<MediaAiKind>('photo'), [format, setFormat] = useState<'landscape' | 'portrait'>('landscape');
  const [imported, setImported] = useState(''), [consent, setConsent] = useState(false), [publishConsent, setPublishConsent] = useState(false);
  const [busy, setBusy] = useState(''), [job, setJob] = useState<MediaAiJob | null>(null), [result, setResult] = useState(''), [pending, setPending] = useState<MediaAiInput | null>(null);
  const operation = useRef<AbortController | null>(null), resultUrl = useRef('');
  const property = properties.find(p => p.id === selected), source = imported || property?.images[index] || '';
  const locked = Boolean(busy || pending), unapproved = Boolean(result && !job?.approvedAt);
  function preview(url: string) { if (resultUrl.current) URL.revokeObjectURL(resultUrl.current); resultUrl.current = url; setResult(url); }
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([getMediaProperties(controller.signal), getMediaAiStatus(controller.signal)]).then(([items, access]) => {
      if (controller.signal.aborted) return;
      setProperties(items); setStatus(access);
      const requested = new URLSearchParams(window.location.search).get('imovel');
      setSelected(items.find(p => p.id === requested)?.id || items[0]?.id || '');
      if (requested && !items.some(p => p.id === requested)) setNotice('Este imóvel não está disponível para edição. Escolha um cadastro da sua empresa.');
    }).catch(e => { if (!controller.signal.aborted) setError(message(e)); }).finally(() => { if (!controller.signal.aborted) setLoaded(true); });
    return () => { controller.abort(); operation.current?.abort(); if (resultUrl.current) URL.revokeObjectURL(resultUrl.current); };
  }, []);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (busy || pending || unapproved) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn);
  }, [busy, pending, unapproved]);
  function clearSelection() { setImported(''); setConsent(false); setPublishConsent(false); setJob(null); preview(''); setError(''); setNotice(''); }
  function choose(id: string, photo = 0) {
    if (locked || (unapproved && !window.confirm('A prévia ainda não foi salva. Continuar para outra foto? Você poderá recuperá-la no histórico.'))) return;
    clearSelection(); setSelected(id); setIndex(photo);
  }
  function remember(next: MediaAiJob) {
    setJob(next); setStatus(previous => previous && ({ ...previous, jobs: [next, ...previous.jobs.filter(j => j.id !== next.id)].slice(0, 20) }));
  }
  async function review(initial: MediaAiJob, signal: AbortSignal) {
    const finished = await followMediaAiJob(initial, signal, next => { if (!signal.aborted) { remember(next); setBusy(labels[next.status]); } });
    if (signal.aborted) return;
    if (finished.status === 'completed' && finished.resultAvailable) preview(URL.createObjectURL(await loadMediaAiResult(finished, signal)));
    else setError(finished.error || 'A geração não foi concluída. Confira o histórico antes de solicitar outra.');
  }
  async function generate(retry?: MediaAiInput) {
    if (operation.current || !property || (!retry && (!consent || !source || !status?.[kind].available || pending))) return;
    if (!retry && unapproved && !window.confirm('Gerar outra prévia usa uma nova cota. Continuar?')) return;
    const controller = new AbortController(); operation.current = controller; setBusy('Preparando foto'); setError(''); setNotice(''); setPublishConsent(false); preview('');
    let input = retry;
    try {
      input ||= { requestId: crypto.randomUUID(), kind, propertyId: property.id, photoIndex: index, sourceImageUrl: property.images[index] || '', format, imageDataUrl: imported || await prepareMediaPropertySource(source, controller.signal) };
      setPending(input); setBusy('Enviando à IA');
      const next = await createMediaAiJob(input, controller.signal); setPending(null); setConsent(false); await review(next, controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) { if (!(e instanceof MediaAiRequestError && e.ambiguous)) setPending(null); setError(message(e)); }
    } finally { if (operation.current === controller) { operation.current = null; setBusy(''); } }
  }
  async function recover(previous: MediaAiJob) {
    if (operation.current || pending || (unapproved && !window.confirm('Abrir outra prévia? O resultado atual continua no histórico.'))) return;
    clearSelection(); setIndex(previous.photoIndex); setKind(previous.kind); setFormat(previous.format);
    const controller = new AbortController(); operation.current = controller; setBusy('Consultando geração');
    try { await review(await refreshMediaAiJob(previous.id, controller.signal), controller.signal); }
    catch (e) { if (!controller.signal.aborted) setError(message(e)); }
    finally { operation.current = null; setBusy(''); }
  }
  async function approve() {
    if (operation.current || !job || !result || !publishConsent || job.approvedAt) return;
    const controller = new AbortController(); operation.current = controller; setBusy('Salvando no imóvel'); setError('');
    try {
      const approved = await approveMediaAiJob(job.id, controller.signal); remember(approved);
      setProperties(await getMediaProperties(controller.signal)); setPublishConsent(false); setNotice('Mídia salva no imóvel. Se ele estiver disponível em um site publicado, esta versão também aparecerá lá.');
    } catch (e) { if (!controller.signal.aborted) setError(`${message(e)} Você pode tentar salvar esta mesma prévia novamente, sem gerar outra.`); }
    finally { operation.current = null; setBusy(''); }
  }
  async function upload(file?: File) {
    if (!file || locked || (unapproved && !window.confirm('Carregar outra foto? A prévia atual continua disponível no histórico.'))) return;
    const controller = new AbortController(); operation.current = controller; setBusy('Abrindo foto'); setError('');
    try { const photo = await preparePropertyPhotoFile(file, controller.signal); clearSelection(); setImported(photo); }
    catch (e) { setError(message(e)); }
    finally { operation.current = null; setBusy(''); }
  }
  const visible = properties.filter(p => `${p.title} ${p.code || ''}`.toLocaleLowerCase('pt-BR').includes(query.toLocaleLowerCase('pt-BR')));
  return <main className={s.page}>
    <header className={s.header}><a href="/painel#properties">← Voltar aos imóveis</a><span>IMOBFLOW · ESTÚDIO</span></header>
    <section className={s.intro}><p>Uma apresentação melhor começa pela foto.</p><h1>Melhorar fotos com IA</h1><p>Escolha o imóvel, gere uma prévia e aprove somente o que representar bem o espaço.</p></section>
    {error && <p className={s.error} role="alert">{error}</p>}{notice && <p className={s.notice} role="status">{notice}</p>}
    {!loaded ? <p role="status">Carregando seus imóveis…</p> : error && !properties.length ? <section className={s.panel}><h2>Não foi possível abrir o estúdio</h2><p>Confira o aviso acima e tente novamente depois de resolver o acesso.</p><a href="/painel/midias">Tentar novamente</a></section> : !properties.length ? <section className={s.panel}><h2>Cadastre seu primeiro imóvel</h2><p>Os imóveis salvos pela sua empresa aparecem aqui para editar as fotos.</p><a href="/painel#properties">Abrir imóveis</a></section> : <div className={s.layout}>
      <aside className={s.panel}><h2><b>1</b> Escolha o imóvel</h2><label>Buscar imóvel<input value={query} onChange={e => setQuery(e.target.value)} placeholder="Nome ou código" disabled={locked} /></label><div className={s.properties}>{visible.map(p => <button type="button" key={p.id} aria-pressed={p.id === selected} disabled={locked} onClick={() => choose(p.id)}><strong>{p.title}</strong><small>{p.code || 'Sem código'} · {p.images.length} fotos</small></button>)}{!visible.length && <p>Nenhum imóvel encontrado.</p>}</div></aside>
      {property && <div className={s.workspace}><section className={s.panel}><h2><b>2</b> Escolha a foto</h2><h3>{property.title}</h3><div className={s.thumbs}>{property.images.map((url, i) => <button key={`${url}-${i}`} type="button" aria-label={`Editar foto ${i + 1}`} aria-pressed={i === index} disabled={locked} onClick={() => choose(property.id, i)}><img src={url} alt={`Foto ${i + 1}`} /><span>{i + 1}</span></button>)}</div><label className={s.upload}>{property.images.length ? 'Usar outro arquivo para esta foto' : 'Carregar a primeira foto'}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={locked} onChange={e => { void upload(e.target.files?.[0]); e.target.value = ''; }} /></label><small>JPEG, PNG ou WebP, até 12 MB. Carregar uma foto aqui ainda não altera o imóvel.</small></section>
        <section className={s.panel}><h2><b>3</b> Gere e compare</h2><div className={s.options}><label>O que criar<select value={kind} disabled={locked} onChange={e => { setKind(e.target.value as MediaAiKind); setConsent(false); }}><option value="photo">Foto melhorada</option><option value="video">Vídeo curto com IA</option></select></label><label>Formato<select value={format} disabled={locked} onChange={e => setFormat(e.target.value as 'landscape' | 'portrait')}><option value="landscape">Horizontal</option><option value="portrait">Vertical</option></select></label></div>
          {!status?.[kind].available && <p className={s.notice}>{status?.[kind].message || 'A IA ainda não está habilitada para esta empresa.'}</p>}
          <p>{kind === 'video'
            ? 'Vídeo de 5 segundos no Runway. Estimativa de 25 créditos (US$ 0,25) por geração, antes de câmbio e impostos.'
            : 'A OpenAI cobra pelo processamento da imagem. O custo varia conforme o uso.'}</p>
          {status?.[kind].available && status[kind].dailyLimit !== undefined && <p className={s.notice}>
            Limite diário da imobiliária para {kind === 'photo' ? 'fotos' : 'vídeos'} — {status[kind].dailyLimit}.
            Cada nova solicitação reservada conta no limite, mesmo se falhar. A contagem reinicia às 21h de Brasília.
          </p>}
          <div className={s.compare}><figure>{source ? <img src={source} alt="Foto de origem" /> : <div className={s.empty}>Carregue uma foto para começar</div>}<figcaption>Foto de origem</figcaption></figure><figure>{result ? job?.kind === 'video' ? <video src={result} controls playsInline /> : <img src={result} alt="Prévia gerada pela IA" /> : <div className={s.empty}>{busy || 'Sua prévia aparece aqui'}</div>}<figcaption>{job?.approvedAt ? 'Salva no imóvel' : 'Prévia · ainda não salva'}</figcaption></figure></div>
          <label className={s.check}><input type="checkbox" checked={consent} disabled={locked} onChange={e => setConsent(e.target.checked)} />Autorizo enviar esta foto ao serviço de IA e consumir uma geração da cota da empresa. Tenho autorização para usar a imagem.</label>
          <div className={s.actions}><button type="button" className={s.primary} disabled={locked || !source || !consent || !status?.[kind].available} onClick={() => void generate()}>{kind === 'photo' ? 'Gerar foto melhorada' : 'Gerar vídeo com IA'}</button>{pending && !busy && <button type="button" onClick={() => void generate(pending)}>Verificar a mesma solicitação</button>}{busy && <span role="status" aria-live="polite">{busy}…</span>}</div><small>Confira a fidelidade do imóvel. A IA pode alterar detalhes; a publicação depende da sua revisão.</small>
        </section>
        {result && job && <section className={s.panel}><h2><b>4</b> Aprove a prévia</h2>{job.approvedAt ? <p className={s.notice}>Esta versão já foi salva no imóvel.</p> : <><p>{job.kind === 'photo' ? `A aprovação substitui a foto ${job.photoIndex + 1} na galeria.` : 'A aprovação substitui o vídeo do imóvel.'} A mídia aprovada ficará em um endereço público e aparecerá no site quando o imóvel estiver disponível em um site publicado.</p><label className={s.check}><input type="checkbox" checked={publishConsent} disabled={locked} onChange={e => setPublishConsent(e.target.checked)} />Revisei a prévia e autorizo salvar e publicar esta mídia.</label><button type="button" className={s.primary} disabled={locked || !publishConsent} onClick={() => void approve()}>Aprovar e salvar no imóvel</button></>}<a className={s.download} href={result} download={`imovel-${property.code || property.id}-${job.kind === 'photo' ? 'foto.jpg' : 'video.mp4'}`}>Baixar {job.kind === 'photo' ? 'foto' : 'vídeo'}</a></section>}
        <section className={s.panel}><h2>Gerações recentes deste imóvel</h2><p>As prévias ficam disponíveis por 7 dias. A mídia aprovada permanece na galeria.</p><div className={s.history}>{status?.jobs.filter(j => j.propertyId === selected).map(j => <button key={j.id} type="button" disabled={locked} onClick={() => void recover(j)}><span>{j.kind === 'photo' ? 'Foto' : 'Vídeo'} {j.photoIndex + 1} · {new Date(j.createdAt).toLocaleString('pt-BR')}</span><strong>{j.approvedAt ? 'Salva no imóvel' : labels[j.status]}</strong></button>)}</div></section>
      </div>}
    </div>}
  </main>;
}
