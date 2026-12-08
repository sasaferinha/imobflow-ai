# Ajustes de mídias e funil — 7 de dezembro de 2026

## Estúdio de fotos dos imóveis

O acesso real é `/painel/midias`, com seleção opcional por `/painel/midias?imovel=<UUID da tabela properties>`. O proprietário pode escolher um imóvel da empresa, selecionar uma foto existente ou carregar um arquivo, gerar uma prévia, comparar e aprovar. O painel clássico e o integrado têm entrada na área de Imóveis, nos cards e na ficha. A demonstração continua separada em `/modelo-imobiliaria/midias`.

A geração exige consentimento para enviar a foto ao provedor e consumir a cota existente. Aprovar é uma segunda ação: o usuário declara que revisou a mídia e autoriza salvar/publicar. A imagem aprovada substitui somente o slot escolhido; o vídeo aprovado substitui o vídeo do imóvel. Fotos entram no bucket já existente `property-images`, preservando a compatibilidade com ofertas pelo WhatsApp. Vídeos entram em `property-videos`. O catálogo do site lê a galeria atual e o novo `video_url` apenas dos imóveis disponíveis.

Não foram habilitadas cotas, alteradas credenciais, realizadas gerações pagas ou alterados imóveis de produção durante a implementação. Ausência de schema, entitlement ou credencial produz mensagem de indisponibilidade; o estúdio não simula sucesso.

### Migração necessária antes da publicação

Arquivo: `supabase/migrations/20261207010000_media_ai_real_properties.sql`.

Aplicar uma única vez após todas as migrações anteriores, em uma transação, usando o papel administrativo de migrations do Supabase. O papel precisa ser proprietário das tabelas/funções alteradas e poder criar políticas em `storage.objects`, inserir em `storage.buckets`, revogar/conceder execução às funções e emitir `NOTIFY`. Não executar com chave pública ou sessão de usuário do CRM.

Preflight sem segredos:

```sql
select to_regclass('public.properties') as properties,
       to_regclass('public.media_ai_jobs') as jobs,
       to_regclass('public.media_ai_entitlements') as entitlements,
       to_regclass('public.broker_accounts') as accounts;

select conname, pg_get_constraintdef(oid)
from pg_constraint
where conrelid = 'public.media_ai_jobs'::regclass
  and conname in ('media_ai_jobs_property_id_check', 'media_ai_jobs_check');

select id, public, file_size_limit, allowed_mime_types
from storage.buckets
where id in ('media-ai', 'property-images', 'property-videos');

select column_name, data_type, udt_name, is_nullable, column_default
from information_schema.columns
where table_schema = 'public' and table_name = 'properties'
  and column_name in ('id', 'company_id', 'images', 'updated_at', 'video_url');
```

Esperado: tabelas existentes; `media_ai_jobs_property_id_check` restringindo os quatro IDs demo; `media_ai_jobs_check` contendo a regra antiga de `photo_index`; `media-ai` privado; `property-images` público com limite de 800000 bytes. O preflight real confirmou `properties.images` como `text[]` (`data_type=ARRAY`, `udt_name=_text`), `NOT NULL`, default `'{}'::text[]`. A migração preserva esse tipo, nulabilidade, default e dados; também aceita instalações legadas em JSONB. Outro tipo aborta com `property_images_configuration_conflict`, sem conversão automática. `property-videos` deve estar ausente ou já público, com limite exato de 30000000 bytes e apenas `video/mp4`. A migração aborta se o bucket de vídeos existente tiver outra configuração, sem tornar objetos antigos públicos.

Reservas, listagem, comparação de alterações e catálogo usam `to_jsonb(images)` para transportar a galeria como array JSON. Ao aprovar uma foto, `jsonb_populate_record(NULL::public.properties, ...)` reconstrói somente o campo `images` no tipo efetivo da tabela. Não há `ALTER COLUMN TYPE`, reescrita da tabela nem mudança de outros campos do imóvel a partir desse registro parcial. Os testes SQL executam as mesmas aprovações, conflitos, cotas, demonstração e permissões em dois bancos isolados: `text[] NOT NULL DEFAULT '{}'::text[]` e JSONB legado, incluindo preservação dos slots vizinhos e galeria vazia.

A migração adiciona `properties.video_url` e quatro campos opcionais ao histórico de geração, amplia constraints e RPC de reserva para UUID real, cria RPCs de leitura/aprovação e atualiza o catálogo público. O overload antigo de dez argumentos permanece disponível para a demonstração; um UUID real exige o argumento extra `p_source_image_url`. Novas RPCs ficam disponíveis somente para `service_role` e repetem a autorização de proprietário ativo e empresa. Nenhum registro existente é apagado ou reescrito, nenhuma cota é habilitada, o bucket privado não muda.

O rollback mais seguro é reverter a aplicação e manter as colunas adicionais: são compatíveis com o código anterior. Recolocar a constraint exclusiva de demo depois de existir geração real exigiria tratar esses registros; não apagar histórico para forçar rollback. Aprovações já feitas modificam a galeria e permanecem publicadas, portanto não são revertidas pelo rollback da aplicação.

### Validação sem geração paga

1. Executar testes automatizados de mídia, sites e entradas do painel em checkout isolado fora do OneDrive, incluindo `test-media-ai-real-properties.cjs` e `test-media-ai-real-properties-sql.cjs`.
2. Após aplicar a migração, abrir o estúdio como proprietário e conferir somente os imóveis da sua empresa. Uma conta de corretor não deve conseguir acessar a ferramenta.
3. Abrir a ferramenta pelo card/ficha do imóvel e verificar a pré-seleção. Imóvel legado com galeria nula deve permitir carregar a primeira foto.
4. Conferir que geração está bloqueada se faltar habilitação/configuração, e que os dois consentimentos começam desmarcados. Não clicar em gerar para teste de produção sem autorização de gasto.
5. Quando houver um resultado real já existente autorizado, recuperar pelo histórico, revisar e aprovar explicitamente. Conferir o slot no cadastro/site e a permanência após reload. Caso a galeria tenha mudado durante a geração, a aprovação deve recusar sobrescrever e manter a opção de baixar a prévia.

As prévias originais permanecem privadas e expiram após sete dias. A mídia aprovada tem armazenamento permanente de catálogo. Uma retentativa usa a mesma solicitação/job e não chama o provedor de novo. A galeria inteira (e o vídeo anterior, quando aplicável) é comparada novamente antes da chamada ao provedor e na aprovação.

### Limite conhecido de publicação

Depois do consentimento explícito para publicar, o servidor copia os bytes exatos da prévia para um caminho público determinístico e então executa a aprovação transacional da galeria. Se houver conflito de galeria ou revogação de acesso entre essas etapas, o catálogo não é sobrescrito, mas o arquivo já autorizado pode permanecer público sem vínculo. Não há exclusão automática em `catch`, pois um timeout após commit ou duas aprovações simultâneas poderiam apagar um arquivo aprovado. Uma futura reconciliação deve distinguir esses casos sem remover mídias em uso. Esse limite não expõe prévias sem a ação explícita de aprovação.

## Funil

O funil integrado passa a usar percursos numerados para Negociação e Captação, com contagens, barras proporcionais aos dados e acesso aos atendimentos de cada etapa. Os cards de atendimento mostram posição no processo e próxima ação. Filtros, estados, histórico, permissões e persistência foram preservados. O mobile usa a mesma linguagem de etapas.

As condições existentes de acesso ao painel integrado não foram alteradas: `CRM_EVOLUTION_ENABLED`, empresa autorizada em `CRM_EVOLUTION_COMPANIES` e `CRM_EVOLUTION_INTEGRATED`. `/demonstracao` ainda apresenta o painel clássico e não comprova o visual do funil integrado. A inspeção visual local foi concluída com os componentes reais e dados fictícios: funil/card no desktop, drilldown da etapa Atendimento com filtro correto e funil móvel a 390 px. O estúdio também foi inspecionado em desktop e 390 px, incluindo seleção de imóvel, fotos, comparação e geração indisponível. O tema escuro recebeu correção e revisão dos contrastes no CSS, sem inspeção visual específica desse tema. Os fixtures fictícios de inspeção não fazem parte da aplicação entregue.

## Instagram

O administrador recebe a ação **Conferir autorização**, que consulta a identidade oficial da conta nativa sem enviar mensagens. A operação verifica proprietário ativo, empresa, identidade profissional, validade do token e estabilidade do vínculo antes de responder. Não expõe tokens nem respostas brutas do provedor. A reconexão utiliza o OAuth existente, preservando o vínculo/histórico da mesma conta. A distinção entre `id` de escopo e `user_id` profissional foi conferida na [documentação oficial da Meta](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/get-started).

Conta vinculada, autorização confirmada e recebimento verificado são estados distintos. Esta consulta nunca afirma que houve entrega: o painel mantém **Recebimento não verificado** até uma verificação operacional separada. Não foi acrescentada permissão de comentários nem migrado o login nativo.

Em 7 de dezembro, a Meta estava com o webhook nativo sem configuração salva. A URL `https://www.imobflow.net.br/api/integrations/meta/instagram` foi preenchida, mas sem token o botão de verificação permaneceu desabilitado. `META_SOCIAL_WEBHOOK_VERIFY_TOKEN` existe em Production e é Secret somente de escrita na Vercel; a interface não permite revelar ou copiar seu valor. `META_INSTAGRAM_WEBHOOK_VERIFY_TOKEN` não foi encontrado. Nenhum deles foi alterado.

O usuário autorizou reutilizar somente o token existente no webhook oficial, mas a autorização não torna recuperável um Secret somente de escrita. Para concluir, o usuário pode preencher pessoalmente um valor existente que possua ou cadastrar um segredo exclusivo do Instagram na Vercel e utilizá-lo na Meta, com redeploy antes da verificação. Não rotacionar o segredo compartilhado do Facebook. Segredos não devem ser enviados ao chat ou gravados no Git.

Após recuperar o acesso ao CRM: confirmar a conta real, conferir autorização, salvar/verificar o webhook e confirmar `messages` e `messaging_postbacks`. Um teste de conversa deve comprovar recebimento, empresa correta e resposta pelo Instagram. Envio real depende de destinatário e conteúdo autorizados; teste com IA paga não foi autorizado. Advanced Access para clientes externos continua sem comprovação.

## Estado de publicação

O código foi enviado ao [PR #31](https://github.com/sasaferinha/imobflow-ai/pull/31), e a primeira prévia Vercel concluiu como Ready. As alterações ainda não foram aplicadas à produção: a migração deve preceder o deploy. Após login manual no projeto Supabase `hzmxwpfgskxmduudggaz`, consultas somente de estrutura identificaram `images` como `text[]`; a migração original não foi aplicada e recebeu a correção de compatibilidade descrita acima. As demais dependências, buckets, trigger de identidade e permissões das funções anteriores foram conferidos. O histórico recente está presente; diferenças antigas de nomes/versões não devem ser reconciliadas automaticamente nem motivar `db push`.

Uma consulta agregada de vínculos retornou apenas uma conta Facebook ativa, sem qualquer conta Instagram. O painel CRM continua exibindo login. A Meta mostra o app como Publicado, mas as permissões nativas `instagram_business_basic` e `instagram_business_manage_messages` ainda oferecem Adicionar à análise do app, sem aprovação avançada visível. Nenhum token ou conteúdo de mensagens foi consultado. Publicação do app, login no navegador e prévia aprovada não comprovam integração do Instagram.

A revisão independente de Instagram, mídia e funil passou após correções de galeria nula, alteração concorrente antes da chamada ao provedor e contraste no tema escuro. A validação isolada aprovou os 149 scripts únicos de `build:production`, ESLint sem erros (nove avisos preexistentes) e compilação Next com TypeScript. Os testes usam PostgreSQL isolado e provedores simulados. Os arquivos de aplicação/testes/migração foram comparados com a cópia validada, sem diferenças.

Após o preflight remoto, a correção de `text[]` passou por nova revisão independente e quatro scripts dirigidos no checkout isolado: `test-media-ai-real-properties-sql.cjs` (ambos os tipos), `test-media-ai-jobs-sql.cjs`, `test-media-ai-real-properties.cjs` e `test-company-websites.cjs`. A aplicação frontend não mudou nesse delta; os 149 scripts, lint e build acima pertencem à revisão anterior, e a Vercel executa novamente sua validação ao receber o commit corrigido.

A primeira compilação encontrou restrição local de criação de junctions do Windows; a repetição usou permissão adequada somente na cópia temporária. Tipos gerados pelos fixtures visuais foram preservados fora da aplicação antes da compilação final, que não inclui essas rotas. Não houve build, instalação nem remoção de caches no OneDrive. A API separada e o lockfile não foram alterados. Ausência de erros locais não substitui schema remoto ou entrega real de mensagens.
