# Áudio, botões de conversa e escolha de atendimento

Revisão de 26 de dezembro de 2026. A verificação local usou pessoas, respostas da Meta, sessões e arquivos de teste fictícios. Não comprova a disponibilidade de um anexo real, a entrega no celular do cliente ou o saldo do provedor.

## Conversas

- Em **Conversas → Facebook**, um áudio recebido permite tocar a gravação sob demanda. Uma conversa sem responsável precisa ser assumida pelo corretor. O administrador também pode ouvir. Quando a gravação não abre, o painel oferece **Tentar de novo** e orienta conferir o Messenger. No Instagram, a reprodução continua dependendo da mídia recebida do canal.
- Ouvir usa uma rota privada com verificação da sessão, empresa, carteira e canal. Se o link salvo estiver ausente ou expirado, a ImobFlow consulta a [mensagem da Página](https://developers.facebook.com/docs/graph-api/reference/message/) e valida o [anexo](https://developers.facebook.com/docs/graph-api/reference/message/attachments/), o remetente e o destinatário. O áudio recuperado é temporário. O navegador não recebe a credencial nem a URL temporária da Página.
- A reprodução aceita Ogg, MP3, MP4 de áudio e, somente para escuta no Facebook, AAC em ADTS, WAV e WebM de áudio. O leitor verifica o tipo e o conteúdo binário com limite de 16 MiB. Redirecionamentos, anexos ambíguos e divergências de identidade são recusados. A reprodução também depende dos formatos que o navegador consegue decodificar. Se a Meta já não disponibilizar o arquivo, uma nova mensagem poderá ser necessária.
- Se a resposta da mensagem omitir os detalhes do arquivo, a ImobFlow pode consultar o anexo da mesma mensagem após validar os participantes. Em um MP4 de tipo ambíguo, o leitor precisa identificar apenas faixas de áudio. Para investigar uma falha, filtre os registros do servidor por `messenger_audio`. O diagnóstico contém uma etapa fixa e códigos numéricos. Não inclua URLs temporárias, credenciais ou conteúdo da conversa em chamados.
- Quando a [paginação da Meta](https://developers.facebook.com/docs/graph-api/results/) indica continuação, a verificação consulta a lista de anexos da mesma mensagem. A análise automática exige a confirmação do fim da lista sem um segundo arquivo. Para ouvir manualmente, se a consulta seguinte estiver vazia ou repetir o mesmo anexo, a ImobFlow pode abrir o áudio identificado pelo mesmo ID na mensagem e na lista, com um único item em cada. Isso não comprova que a lista inteira terminou. Um segundo arquivo distinto, metadados conflitantes ou falha na consulta bloqueiam a reprodução. O servidor não segue URLs de paginação nem copia credenciais dessas URLs.
- Ouvir não solicita transcrição. **Sugerir com IA** e **Assistente** podem consumir créditos de [transcrição](https://developers.openai.com/api/docs/guides/speech-to-text/) e análise. Se faltar a fala de uma mensagem que ainda aguarda resposta, o assistente interrompe a sugestão nos três canais. Um áudio anterior a uma resposta já enviada pode ficar fora do contexto, com aviso. O botão de usar uma sugestão apenas preenche o rascunho.
- Os cliques de Instagram e Messenger com identificador e título aparecem uma vez no histórico. O código interno do botão fica de fora. O clique não vira uma pergunta para a IA, não dispara notificação de nova mensagem e não prolonga a janela de resposta.

## Imóveis

Em **Imóveis → Relatório e visitas**, confira a referência no começo das opções repetidas. Ela distingue negociações e pessoas com rótulos iguais. O nome original fica preservado. A referência do seletor não deve aparecer no PDF de totais. Confira também a quebra de títulos longos na visita em andamento.

## Validação e publicação

Na raiz, execute `node scripts/check-sync.cjs` e compare as fontes com a versão atual da principal. Verifique arquivos ainda sem controle de versão. Uma cópia local antiga pode conter arquivos idênticos aos da principal, invisíveis ao comparar apenas o índice.

Na cópia isolada de `apps/dashboard`, rode pelo menos os testes abaixo. Eles usam dados sintéticos.

```sh
node scripts/test-social-audio.cjs
node scripts/test-social-conversations-ui.cjs
node scripts/test-social-assistant-routes.cjs
node scripts/test-audio-transcription.cjs
node scripts/test-social-ai.cjs
node scripts/test-meta-social-route.cjs
node scripts/test-social-messaging.cjs
node scripts/test-integrated-migrations.cjs
node scripts/test-property-report.cjs
node scripts/test-property-workflows.cjs
node scripts/test-mobile-workspace.cjs
node scripts/test-muse-mcp.cjs
```

1. Antes da publicação autorizada, revisar o conjunto de alterações e aplicar a [migração dos cliques](../supabase/migrations/20261226010000_social_postbacks.sql) no banco de destino. Ela troca o gatilho de entrada da fila social e cria a função restrita ao serviço. Sem ela, o recebimento dos cliques não fica disponível. A recuperação do áudio independe dessa migração.
2. Conferir a prévia, a revisão da versão publicada e a saúde do banco. A recepção identifica o histórico importado com `legacy_history`, sem suprimir mensagens recebidas fora de ordem. Em caso de reversão, voltar primeiro o aplicativo. Para desfazer também a migração, restaurar a função `receive_social_message` da [migração anterior](../supabase/migrations/20261118010000_instagram_native_login.sql) e o gatilho original de [entrada da fila](../supabase/migrations/20261108123000_social_ai.sql). Remover somente a função nova, preservando o histórico.
3. Com administrador autenticado, testar a reprodução do áudio no Messenger e o acesso de um corretor que perdeu o atendimento. Conferir um botão real de cada canal e uma agenda em aparelho físico. A transcrição paga e o envio de respostas reais exigem testes separados e combinados com o responsável.
