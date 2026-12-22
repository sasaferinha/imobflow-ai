# Recuperação de envios sociais manuais — 22/12/2026

## Comportamento e alcance

Esta revisão resolve, no código, a pendência de envios manuais presos em `sending` registrada na [revisão de 04/12](revisao-2026-12-04.md). Abrange Instagram e Facebook, com mensagens de saída `human` e `workflow`. **A instalação e o funcionamento em produção ainda precisam ser verificados.**

Após dois minutos sem atualização, a recuperação classifica `sending` como `unknown` e encerra partes ainda `pending` do lote como `failed`. Um lote apenas pendente e abandonado também é encerrado; um lote com envio recente em andamento é preservado. A varredura examina até 100 candidatos por chamada e pode encerrar seus irmãos no lote, de até seis partes. Não chama a Meta, cria mensagens ou devolve estados terminais à fila.

Novos lotes ficam bloqueados enquanto houver envio manual pendente, em andamento ou incerto sem conferência. O bloqueio também vale para a IA. A pendência aparece separadamente no histórico, mesmo fora das últimas 40 mensagens; são mostradas até seis para conferência por vez.

O corretor ativo que detém o atendimento pode registrar **“Conferi no Instagram/Facebook”**, respeitando o portfólio atual. Isso preserva `unknown`, o resultado anterior e o primeiro revisor: **conferência humana não significa confirmação de entrega pela Meta e não envia mensagens**. O restante pendente do lote antigo é encerrado. Preparar e enviar uma nova mensagem exige outra ação explícita.

Um recibo `sent` tardio pode corrigir `unknown`, inclusive após a conferência, sem reabrir o lote. `sent` não é rebaixado, partes encerradas não são reclamadas novamente e um replay mantém os mesmos IDs.

## Preflight e aplicação

1. Execute `node scripts/check-sync.cjs`, preserve divergências e siga [sincronizacao.md](sincronizacao.md). Identifique o commit revisado, a publicação atual e o projeto Supabase correto; não infira schema instalado apenas pelo SHA do app.
2. Em uma conexão administrativa de leitura, execute o **bloco 1** de [social-manual-recovery-verify.sql](../supabase/operations/social-manual-recovery-verify.sql). Ele mostra presença de colunas, funções, marcador de protocolo, índices, constraints e grants, sem conteúdo de mensagens ou credenciais. Antes da migration, ausências são esperadas; não execute ainda o bloco 2, que depende das novas colunas.
3. Combine uma janela sem novas solicitações de envio manual e registre quando a última requisição da versão antiga começou. Aplique [20261222010000_social_manual_recovery.sql](../supabase/migrations/20261222010000_social_manual_recovery.sql) **antes de publicar o app correspondente**. A migration é transacional e não executa a recuperação.
4. Aguarde **pelo menos dois minutos desde a última requisição antiga**, antes de publicar/observar a nova rotina. O envio manual tem orçamento de 45 segundos e a rota permite até 120 segundos. Esse intervalo evita misturar requisições antigas, que finalizam por PATCH, com o novo protocolo. Não use rollback de estados para apressar a espera.
5. Confirme novamente o bloco 1: marcador `manual-review-v1` presente, índices válidos/prontos, constraints validadas, RPCs públicas negadas a `anon`/`authenticated` e helper interno negado também a `service_role`. Publique o app corrigido somente após essa verificação.
6. Execute o bloco 2 e, quando instalados, os blocos opcionais de agendamento. Acompanhe as contagens e a metadata do agendador no funcionamento normal. Não invoque recovery, dispatcher ou claims para “testar”: o worker compartilhado também pode processar envios WhatsApp e IA pendentes.

O claim devolve `deliveryProtocol: "manual-review-v1"`. O app exige esse marcador **antes de chamar a Meta**, sem fallback para o protocolo antigo. Se o app novo alcançar um schema antigo, o claim antigo ainda pode gravar `sending`; a verificação impede o HTTP externo, mas a finalização pode falhar porque `finish_social_message` ainda não existe. Depois da migration, a varredura tratará esse registro como `unknown` conservadoramente. Ele exigirá conferência humana, mesmo quando aquela execução do app não chegou à Meta. Isso é motivo para respeitar a ordem de aplicação, não para forçar a fila a reenviar.

## Agendamento e observação

A migration atualiza `dispatch_message_recovery()` **somente se já existir**. Não instala `pg_cron`, `pg_net`, job ou segredo. A ausência do agendador significa que a varredura geral ainda não está operacional.

A instalação existente deve conter o job `imobflow-message-recovery`, ativo a cada minuto, apontando para o dispatcher esperado, e metadata de execução coerente. `MESSAGE_RECOVERY_SECRET` no app e `imobflow_message_recovery_secret` no Vault precisam corresponder; consulte apenas presença/metadata, sem copiar seus valores para logs ou documentação. Uma instalação nova usa o procedimento separado em [message-recovery-cron.sql](../supabase/operations/message-recovery-cron.sql), após o endpoint corrigido estar publicado.

Queda de `stale_sending` acompanhada por aumento de `awaiting_review` demonstra classificação, não entrega. `last_http_status=200` comprova somente o retorno do worker. Entrega real, configuração Meta e uso autenticado continuam exigindo verificação própria com destinatário e conteúdo autorizados.

## Validação local

Na raiz do repositório:

```bash
pnpm --dir apps/dashboard test:social-recovery
node apps/dashboard/scripts/test-social-messaging.cjs
node apps/dashboard/scripts/test-message-recovery.cjs
node apps/dashboard/scripts/test-social-conversations-ui.cjs
```

O primeiro comando encadeia os três testes específicos: contratos/rotas, SQL e agendador. A tela é verificada pelo comando separado `test-social-conversations-ui.cjs`. O teste SQL usa a história real de migrations com dados sintéticos em PGlite. Verifica as duas ordens de varredura/recibo, lotes legados interrompidos, permissões, isolamento e bloqueios; não comprova contenção de locks entre conexões PostgreSQL concorrentes. Os testes não enviam mensagens reais.

Na worktree desta revisão, passaram `test:integrated` completo, incluindo os três testes novos e as 45 migrations posteriores ao isolamento; `NEXT_TELEMETRY_DISABLED=1 pnpm exec next build`, incluindo TypeScript; e lint geral com zero erros e oito avisos preexistentes fora do diff. A interface também foi verificada para conservar a memória do intento após remontagem e exigir preparação explícita após replay terminal: conferir/preparar não chama a rota de envio. Após o merge normal de `main@c4f4002` na revisão `be3000d`, o build Next/TypeScript do conjunto passou novamente, assim como os testes dirigidos de login Instagram, envio social, interface de conversas e recuperação compartilhada. As migrations não foram alteradas por esse merge. Esses resultados não comprovam schema, agendamento ou entrega em produção.

## Rollback

Conserve o schema aditivo, as funções de proteção e os dados de conferência. **Nunca converta `unknown` ou `failed` para `pending`, apague mensagens ou remova guardas para destravar atendimento.** A volta a uma UI antiga preserva os bloqueios do banco, mas essa UI não possui a ação de conferência; recupere o app corrigido para restabelecer o fluxo completo.

O cron é compartilhado com WhatsApp e IA. Alterações nele exigem avaliar esses consumidores separadamente; não são um rollback automático desta funcionalidade. Se a publicação falhar, prefira corrigir e republicar mantendo os registros, em vez de desfazer a classificação conservadora de envios cujo resultado pode ser incerto.
