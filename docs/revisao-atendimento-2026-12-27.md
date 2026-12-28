# Conversas, atendimento humano e ficha do imóvel

Revisão local de 27/12/2026 sobre a base `650ee311`. Não há migração, nova variável ou mudança do modo de atendimento. O roteiro separa a reprodução no site em uso do novo caminho de áudio, que precisa de validação após a publicação.

## O que muda

- A caixa do Instagram deixa de entregar ao navegador o endereço temporário do áudio. A leitura usa a rota privada já usada pelo Facebook. O canal é explícito. Solicitações antigas sem canal continuam no Facebook. A autorização é revalidada depois do download, antes de devolver os bytes.
- Um áudio ausente ou vencido no Instagram não usa a Página do Facebook como alternativa. O formato MP4 precisa conter trilhas de áudio e nenhuma trilha de vídeo. Ouvir a mensagem não solicita transcrição.
- O atendimento reconhece pedidos de transferência e negativas em português, inclusive quando o cliente divide uma frase em mensagens do mesmo turno. Não juntar trechos de clientes, carteiras ou turnos diferentes.
- A barra de canais cabe no celular. Ao abrir uma conversa, o foco vai para Voltar e o histórico exibe o fim da conversa. Ao inserir um imóvel, o texto do corretor é mantido. Fotos anteriores precisam ser retiradas antes de escolher outro imóvel.
- Em Integrações, uma conta vinculada dá destaque a Abrir Conversas. Escolha a aba do canal na caixa. Uma autorização pendente de renovação continua dando destaque à reconexão.
- No celular, em Integrações > WhatsApp, conferir se o status e a orientação de teste aparecem por inteiro e se os botões ficam ao alcance. Repetir com 320 e 390 px de largura.
- A ficha usa uma área de rolagem para chegar ao relatório do imóvel e às visitas mesmo com a lista de cadastro essencial aberta.

## Verificação em cópia isolada

Rodar em `apps/dashboard`, com as dependências do projeto. Os testes abaixo usam mídia, perfis e provedores simulados.

```powershell
node scripts/test-social-conversations-ui.cjs
node scripts/test-social-connections-ui.cjs
node scripts/test-conversation-viewport.cjs
node scripts/test-conversation-channels.cjs
node scripts/test-meta-sdk-readiness.cjs
node scripts/test-social-audio.cjs
node scripts/test-social-assistant-routes.cjs
node scripts/test-social-ai.cjs
node scripts/test-attendance-batches.cjs
node scripts/test-social-messaging.cjs
node scripts/test-meta-social-route.cjs
```

Na revisão visual foram usados dados fictícios no Edge. Repetir em 320 × 568, 390 × 844, 768 × 1024, 844 × 390 e 1366 × 768. Conferir seleção de canal, leitura da última mensagem, acesso à ficha, preservação de rascunho e fotos, limite do texto, inclusão de imóvel e abertura de Conversas pelos painéis clássico e integrado. Na ficha do imóvel, confirmar que o relatório, as abas e o fechamento da janela são alcançáveis.

## Depois de publicar

1. Comparar a versão do domínio principal com a publicação da Vercel. Conferir a conexão do banco.
2. Reproduzir um áudio já recebido em cada canal sem gerar sugestões pagas. Testar início, avanço, término e nova tentativa. Se o arquivo tiver vencido, usar outro áudio de teste autorizado. Não incluir links de mídia nos registros.
3. Repetir a revisão no aparelho físico. Com dados de demonstração, conferir duas visitas de uma pessoa ao mesmo imóvel e o PDF de totais sem identificação ou observações.
4. Testar transcrição real apenas com autorização e saldo na organização correta. Para a entrega externa, usar somente o destinatário e o texto combinados. Não alterar o modo geral da empresa para fazer um teste.
