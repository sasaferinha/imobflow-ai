"use client";
import { dashboardFetch as fetch, isProductDemo } from '@/lib/dashboard-transport';
/* eslint-disable @next/next/no-img-element -- authenticated private media proxy */
import { useEffect, useRef, useState } from "react";
import { audioFailureNotice } from '@/lib/ai/audio-notice';
import type { DemoMessage } from "@/lib/demo-conversations";
import { announceDashboardChange } from "@/lib/dashboard-sync";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type AudioAction = {
  leadId: string;
  disabled: boolean;
  onUse: (suggestion: string) => boolean;
};
type AudioResult = { transcript: string; suggestion: string };

function AudioGuidance({ leadId, messageId, cached, disabled, onUse }: AudioAction & {
  messageId: string;
  cached: boolean;
}) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [result, setResult] = useState<AudioResult | null>(null);
  const [applied, setApplied] = useState(false);

  useEffect(() => () => { request.current?.abort(); }, []);

  async function transcribe() {
    if (disabled || request.current || result || isProductDemo()) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/conversations/audio", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leadId, messageId }),
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        const failure = await response.json().catch(() => null) as { reason?: unknown } | null;
        if (!controller.signal.aborted) setNotice(audioFailureNotice(failure?.reason, response.status));
        return;
      }
      const data = (await response.json()) as Partial<AudioResult> | null;
      if (controller.signal.aborted) return;
      if (typeof data?.transcript !== "string" || !data.transcript.trim() || typeof data.suggestion !== "string") {
        setNotice(audioFailureNotice(null, 0));
        return;
      }
      setResult({ transcript: data.transcript.trim(), suggestion: data.suggestion.trim() });
    } catch {
      if (!controller.signal.aborted) setNotice(audioFailureNotice(null, 0));
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <div aria-live="polite" style={{ marginTop: 8, maxWidth: 360, overflowWrap: "anywhere" }}>
      {result ? (
        <>
          {!cached && <p><strong>Transcrição automática</strong> (confira no original){"\n"}{result.transcript}</p>}
          {result.suggestion && <>
            <p><strong>Resposta sugerida</strong>{"\n"}{result.suggestion}</p>
            {applied ? <p role="status">Adicionada ao rascunho. Revise antes de enviar.</p> :
              <button type="button" style={{ minHeight: 44 }} disabled={disabled}
                onClick={() => { if (!disabled && onUse(result.suggestion)) setApplied(true); }}>
                Adicionar ao rascunho
              </button>}
          </>}
        </>
      ) : (
        <>
          <p>{cached ? "Usa a transcrição salva sem nova cobrança." : "Transcrever este áudio com IA pode consumir saldo."} Nada é enviado ao cliente.</p>
          <button type="button" style={{ minHeight: 44 }} disabled={disabled || busy} onClick={transcribe}>
            {busy ? "Aguarde…" : cached ? "Ver sugestão" : "Transcrever áudio"}
          </button>
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}

function AudioMessage({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  return <div style={{ width: 300, maxWidth: '100%', marginBottom: 8 }}>
    <audio controls preload="none" aria-label="Ouvir áudio da conversa" src={src}
      style={{ width: '100%', maxWidth: '100%' }} onError={() => setFailed(true)} />
    {failed && <p role="status">Não foi possível reproduzir. O áudio pode ter expirado ou o formato não ser compatível com este navegador.</p>}
    <a href={src} download>Baixar áudio</a>
  </div>;
}
function Photo({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  return failed ? (
    <span role="status">Foto indisponível ou expirada.</span>
  ) : (
    <div>
      {!loaded && <span>Carregando foto…</span>}
      <img
        src={src}
        alt="Foto da conversa"
        loading="lazy"
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
      />
    </div>
  );
}
export function ConversationMessageBubble({
  message,
  demo,
  audioAction,
}: {
  message: DemoMessage & { leadId?: string };
  audioAction?: AudioAction;
  demo: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function retry() {
    setBusy(true);
    try {
      const r = await fetch("/api/conversations/retry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: message.id }),
      });
      const v = (await r.json()) as { error?: string };
      if (!r.ok) throw Error(v.error);
      announceDashboardChange("conversations");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Não foi possível repetir.");
    } finally {
      setBusy(false);
    }
  }
  const labels = {
    pending: "Pendente",
    sent: "Enviado",
    delivered: "Entregue",
    read: "Lido",
    failed: "Falhou",
  };
  return (
    <div
      className={`bubble ${message.side}`}
      data-delivery={message.deliveryStatus}
    >
      {message.images?.length ? (
        <div className="message-property-images">
          {message.images.slice(0, 5).map((src, i) => (
            <Photo key={`${src}-${i}`} src={src} />
          ))}
        </div>
      ) : null}
      {message.propertyTitle && <strong>{message.propertyTitle}</strong>}
      {message.audios?.map((src) => <AudioMessage key={src} src={src} />)}
      <p>{message.text}</p>
      {audioAction && !demo && !isProductDemo() && message.side === "incoming" &&
        message.audios?.length === 1 && UUID.test(message.id) && UUID.test(audioAction.leadId) &&
        message.leadId === audioAction.leadId && (
          <AudioGuidance
            key={audioAction.leadId + ":" + message.id}
            {...audioAction}
            messageId={message.id}
            cached={message.text.startsWith("Transcrição automática do áudio (confira no original):\n")}
          />
        )}
      <small>
        {message.time} ·{" "}
        {demo
          ? "Demonstração"
          : message.sender ||
            (message.side === "incoming" ? "Cliente" : "Corretor")}
        {!demo && message.deliveryStatus
          ? ` · ${labels[message.deliveryStatus]}`
          : ""}
      </small>
      {message.deliveryError && <p role="status">{message.deliveryError}</p>}
      {!demo && message.nextAttemptAt && (
        <small>Nova tentativa agendada · {message.attempts}/3 tentativas</small>
      )}
      {!demo && message.canRetry && (
        <button type="button" disabled={busy} onClick={() => void retry()}>
          Tentar novamente
        </button>
      )}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
