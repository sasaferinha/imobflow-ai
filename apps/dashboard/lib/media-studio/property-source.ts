import { preparePropertyPhotoFile } from '../property-media-renderer';

/** Only the browser reads the selected catalogue photo; there is no server URL proxy. */
export async function prepareMediaPropertySource(source: string, signal: AbortSignal): Promise<string> {
  if (source.startsWith('data:image/')) {
    const response = await fetch(source, { signal });
    const blob = await response.blob();
    return preparePropertyPhotoFile(new File([blob], 'imovel.jpg', { type: blob.type }), signal);
  }
  const url = new URL(source);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || source.length > 4096) throw new Error('Carregue uma foto JPEG, PNG ou WebP do imóvel.');
  const response = await fetch(url.href, { mode: 'cors', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal });
  const type = (response.headers.get('content-type') || '').split(';')[0];
  if (!response.ok || !/^image\/(jpeg|png|webp)$/.test(type) || Number(response.headers.get('content-length')) > 12 * 1024 * 1024 || !response.body) throw new Error('Não foi possível abrir esta foto. Carregue o arquivo original abaixo.');
  const reader = response.body.getReader(), chunks: Uint8Array<ArrayBuffer>[] = []; let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > 12 * 1024 * 1024) throw new Error('Escolha uma foto de até 12 MB.');
      chunks.push(new Uint8Array(value));
    }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  return preparePropertyPhotoFile(new File(chunks, 'imovel.jpg', { type }), signal);
}
