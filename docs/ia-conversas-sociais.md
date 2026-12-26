# Atendimento no Instagram e no Facebook

Em **Conversas**, escolha o canal e abra o atendimento. O modo da conversa vale para o contato aberto. A escolha em **Integrações → Preferências de atendimento** só se aplica a novos contatos.

| Modo | Comportamento |
| --- | --- |
| Corretor | A pessoa responsável escreve e envia. |
| Corretor com assistente | Uma sugestão rápida considera o texto recente e o perfil do cliente. **Sugerir com IA** solicita uma análise ao mesmo serviço usado pelo WhatsApp. **Usar resposta** acrescenta o texto ao rascunho para revisão. Os modelos de mensagem também preenchem o rascunho. |
| IA automática | A partir da próxima entrada elegível, o sistema reúne mensagens seguidas, coleta preferências e encaminha situações que exigem atendimento humano. A troca de modo não responde às entradas antigas. |

A sugestão rápida por regras não consome créditos. A análise solicitada pelo corretor, a extração de preferências com provedor e a transcrição de áudio podem gerar cobrança. A análise de uma conversa pode usar até 40 mensagens recentes. **Assistente** permite revisar a ficha e o resumo.

O painel mantém o envio manual disponível ao responsável se as configurações de IA estiverem temporariamente indisponíveis. Se a conversa estiver automática, selecione **Corretor** para responder pessoalmente. Confira os envios pendentes e a janela do canal antes de tentar de novo.

## Verificação antes da publicação

Execute na pasta `apps/dashboard` com dados sintéticos.

```sh
node scripts/test-social-conversations-ui.cjs
node scripts/test-social-assistant-routes.cjs
node scripts/test-social-ai.cjs
node scripts/test-social-ai-sql.cjs
node scripts/test-social-messaging.cjs
node scripts/test-meta-social-route.cjs
node scripts/test-social-audio.cjs
node scripts/test-tenant-ai-runtime.cjs
```

Para validar em ambiente real, use um contato de teste autorizado em cada canal. Confira a sugestão e o rascunho antes de qualquer envio. Teste a automação somente com autorização para responder ao contato de teste e com as regras de atendimento da imobiliária conferidas. Envie duas partes de uma mesma solicitação e confirme uma única resposta, no canal correto. Verifique também o pedido de atendimento humano. Não altere o padrão da conta para testar uma única conversa.
