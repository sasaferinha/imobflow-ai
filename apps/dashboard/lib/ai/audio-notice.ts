// Only display fixed, translated notices. Never echo an upstream error body.
export function audioFailureNotice(reason: unknown, status: number) {
  switch (reason) {
    case 'disabled': return 'O assistente está desativado nesta imobiliária. Fale com o administrador.';
    case 'quota': return 'O serviço de transcrição informou falta de cota. Peça ao administrador para conferir o saldo e os limites da API.';
    case 'auth':
    case 'missing_key': return 'Confira com o administrador a chave de acesso do serviço de transcrição.';
    case 'model': return 'O modelo de transcrição está indisponível. Peça ao administrador para conferir a configuração.';
    case 'format': return 'Formato ou tamanho incompatível com a transcrição. Ouça o áudio original.';
    case 'malformed': return 'A transcrição veio vazia ou incompleta. Ouça o áudio antes de responder.';
    case 'media': return 'Não foi possível abrir o arquivo do áudio. Confira a gravação no WhatsApp.';
    case 'expired': return 'O arquivo de áudio expirou na ImobFlow. Confira a gravação no WhatsApp.';
    case 'save': return 'Não foi possível salvar a transcrição. Atualize a conversa antes de tentar de novo.';
    case 'conflict': return 'A mensagem mudou durante a análise. Atualize a conversa.';
    case 'timeout': return 'A transcrição demorou demais. Atualize a conversa antes de tentar de novo.';
    case 'network': return 'Falha de conexão durante a análise. Tente mais tarde.';
  }
  if (status === 401 || status === 403) return 'Confira seu acesso a esta conversa.';
  if (status === 404 || status === 410 || status === 422) return 'Áudio indisponível ou expirado. Confira se ainda é possível ouvi-lo no WhatsApp.';
  if (status === 429) return 'Limite de transcrições atingido. Tente mais tarde.';
  return 'Não foi possível transcrever agora. Tente mais tarde.';
}
