# Fechamento dos serviços — 22 de dezembro de 2026

## Base conferida

A revisão parte de `f8d6238e1f555feae2d06ee6154483550b2b1634`, merge do [PR #35](https://github.com/sasaferinha/imobflow-ai/pull/35). O GitHub informa sucesso da Vercel para `dpl_AyZYT8CjTq8m7LCGfu9Fg23Zdnhs`. Na conferência de 22/12, o domínio oficial retornou o mesmo identificador em `/api/version`, e `/api/health/supabase` respondeu HTTP 200 com `configured`, `connected` e `companyFound` verdadeiros. Isso confirma a revisão servida e a conectividade básica; não comprova migrações específicas, permissões de integração ou entrega de mensagens.

O [PR #31](https://github.com/sasaferinha/imobflow-ai/pull/31), atualizado depois do documento de 7/12, registra a aplicação de `20261207010000_media_ai_real_properties.sql` e a publicação do estúdio real. Não reaplicar essa migração a partir de uma instrução histórica sem antes consultar o ledger remoto. A autorização registrada de geração continua limitada a duas fotos por dia para a empresa do piloto, com vídeos desabilitados.

O [PR #28](https://github.com/sasaferinha/imobflow-ai/pull/28) ficou desatualizado após os PRs [#29](https://github.com/sasaferinha/imobflow-ai/pull/29) e [#30](https://github.com/sasaferinha/imobflow-ai/pull/30). A versão atual já contém a orientação de conexão e a preservação do áudio social. Não integrar a antiga branch inteira: ela diverge da implementação de dezembro e contém diagnósticos históricos que deixaram de ser atuais.

## Correções desta revisão

### Diagnóstico do Instagram

Respostas HTTP 5xx da Meta passam a produzir `provider_unavailable`. HTTP 400 continua como autorização recusada e HTTP 429 como limite temporário. A mudança vale tanto para a troca da autorização quanto para a assinatura das mensagens. Nenhuma solicitação é repetida automaticamente e o retorno público continua sem códigos de autorização, tokens ou resposta bruta da Meta.

### Aprovação da mídia de um imóvel

Depois de consumir a prévia privada e antes de publicar os bytes, o servidor revalida o proprietário ativo e a galeria atual. Se o imóvel mudar ou o acesso for revogado durante o download, a aprovação para antes do upload público. Se outra solicitação já aprovou o mesmo job, retorna essa aprovação sem criar outro upload.

A comparação transacional no banco continua sendo a autoridade final. Ainda existe uma janela entre a última conferência e o commit: um conflito nessa janela pode deixar um arquivo público já autorizado sem vínculo com a galeria. Não foi adicionada exclusão automática, pois uma resposta perdida depois do commit ou uma aprovação concorrente tornaria essa exclusão insegura. A mudança reduz essa janela e não declara o problema de objetos órfãos integralmente resolvido.

As duas correções não acrescentam migração, variável, cota ou chamada paga. A recuperação de envios sociais manuais interrompidos será entregue separadamente, pois exige contrato de banco e conferência humana persistente.

### Validação

As regressões foram reproduzidas antes das correções e passaram depois. Os testes de Instagram cobrem troca de autorização, assinatura, HTTP 400/429/500/502/503, falha de rede e ausência de repetição automática ou segredos no erro. Os testes de mídia exercitam o stream real da prévia com mudanças de galeria/vídeo, revogação, aprovação concorrente, erro de leitura e resposta perdida após commit.

Passaram os testes dirigidos de login Instagram, retorno OAuth, servidor e armazenamento de mídia, imóveis reais e SQL de imóveis reais nas variantes `text[]` e JSONB. A revisão independente da aprovação de mídia não encontrou bloqueio. O ESLint completo terminou sem erros e com oito avisos em arquivos não alterados. O resultado final do build de produção e da publicação deve ser registrado no PR desta revisão.

## Conferências operacionais restantes

| Serviço | Evidência atual | Próxima verificação autenticada |
| --- | --- | --- |
| Instagram | Em 7/12 o webhook nativo não tinha configuração salva; o banco registrava somente Facebook ativo. Credenciais nativas haviam sido cadastradas em novembro. | Conferir configuração atual, salvar/verificar webhook, concluir OAuth da conta profissional e verificar autorização. A entrega exige teste autorizado separado. |
| WhatsApp | A conectividade geral do banco responde; isso não comprova o token do canal. | Usar a verificação autenticada `GET /api/conversations/whatsapp?verify=1`. Não executar o worker como teste, pois ele pode enviar mensagens pendentes. |
| Assistente no painel | Código do PR #35 publicado. Consultas internas usam a sessão do CRM e não precisam de uma chave do Muse externo. | Conferir as duas migrações de dezembro, flags da empresa autorizada e consultas como proprietário e corretor. |
| Recuperação e notificações | Rotinas e verificações existem no repositório. | Conferir cron, última execução, resposta HTTP e entrega real quando aplicável. Um tick de SQL não comprova HTTP 200 nem entrega. |
| Estúdio de imagens | Migração e publicação reais registradas no PR #31. | Conferir acesso do proprietário, seleção do imóvel e cota existente sem disparar geração paga. |

### Instagram

- Callback OAuth: `https://www.imobflow.net.br/api/integrations/meta/instagram/callback`.
- Webhook: `https://www.imobflow.net.br/api/integrations/meta/instagram`.
- Campos previstos: `messages` e `messaging_postbacks`.
- Escopos nativos: `instagram_business_basic` e `instagram_business_manage_messages`.
- A ação **Conferir autorização** verifica a identidade na Meta sem enviar mensagens; não comprova recebimento do webhook.

Na última conferência autenticada, o segredo compartilhado `META_SOCIAL_WEBHOOK_VERIFY_TOKEN` era somente de escrita na Vercel e `META_INSTAGRAM_WEBHOOK_VERIFY_TOKEN` não existia. Não inferir que continuam assim sem nova consulta. Um segredo somente de escrita não pode ser recuperado pela interface. Para concluir, o administrador pode preencher um valor existente que possua em campo seguro ou configurar um segredo exclusivo do Instagram nos dois serviços, com publicação da configuração antes da verificação. Não rotacionar o segredo compartilhado do Facebook para resolver esse bloqueio. Não colocar segredos no chat, Git ou relatório.

App publicado, credencial cadastrada, conta vinculada, autorização confirmada e entrega de mensagem são evidências diferentes. Advanced Access para contas externas continua sem comprovação nesta revisão. Qualquer envio real precisa de destinatário e conteúdo autorizados.

### Assistente

Consultar o ledger do projeto antes de aplicar qualquer alteração. Ainda é necessário confirmar remotamente as migrações, nesta ordem:

1. `20261216010000_muse_connections.sql`.
2. `20261216011000_muse_drafts.sql`.

Depois, conferir RLS em `muse_connections` e `muse_drafts`, privilégios das RPCs e as flags da imobiliária: `CRM_EVOLUTION_ENABLED`, `CRM_EVOLUTION_COMPANIES`, `CRM_EVOLUTION_INTEGRATED`, `MUSE_ENABLED` e `MUSE_COMPANIES`. Não ampliar a lista de empresas para fazer o piloto funcionar. O procedimento completo está em [muse-assistente-corretor.md](muse-assistente-corretor.md).

### Agendadores

Conferir somente metadados dos jobs `imobflow-message-recovery`, `imobflow-web-push` e `imobflow-media-ai-recovery`: presença, estado ativo, agenda, último tick, última solicitação e último sucesso HTTP. Consultar a existência das tabelas antes de ler seus campos. Para notificações, usar [web-push-verify.sql](../supabase/operations/web-push-verify.sql).

Não retornar valores descriptografados do Vault, cabeçalhos HTTP, tokens de integração ou conteúdo de conversas. Não executar um dispatcher ou uma recuperação real apenas para medir saúde.

## Aplicação e retorno

As correções de Instagram e aprovação de mídia usam o schema já existente e podem ser publicadas separadamente da recuperação manual. A migração do estúdio de 7/12 deve estar presente para usar imóveis reais; esta revisão não a reaplica.

Publicar somente a revisão testada e enviada ao GitHub, conferir o resultado da Vercel e comparar `/api/version` no domínio oficial com o deploy associado. O rollback dessas duas correções é o retorno à revisão anterior da aplicação, sem reversão de banco. A mídia já aprovada não é revertida por um rollback de código.

A publicação dessas correções não significa que Instagram, notificações e piloto do assistente foram homologados com uma sessão real. Registrar cada verificação autenticada e seu resultado sem segredos antes de declarar esses serviços concluídos.
