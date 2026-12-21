# Assistente Muse para o corretor

## Perguntar no painel

No [painel integrado](https://www.imobflow.net.br/painel) da imobiliária habilitada, use **Perguntar** ao lado da busca. No celular, toque no símbolo azul antes de **Atualizar**. Na ficha de um cliente, atendimento ou imóvel, use o botão de pergunta da própria ficha. A lateral mostra qual tela ou registro está em uso.

O assistente da ImobFlow interpreta um conjunto de consultas em português. Ele usa a sessão do painel, dispensa extensão e conta externa e não envia as perguntas ao Muse ou a um modelo pago. A tela sugere perguntas. O servidor recebe a pergunta e, quando houver, o identificador da ficha. Ele confere as permissões a cada consulta. A conversa fica na memória da lateral até ser fechada. As respostas mostram a origem dos dados.

- Experimente “Tem apê no Centro de BH com duas vagas até 200 mil?”. BH e Belo Horizonte são equivalentes na busca. Quartos e vagas indicam mínimos. Ao omitir a finalidade, um teto de pelo menos R$ 20 mil sugere compra e a resposta avisa. Confira os critérios exibidos antes de indicar. Use **Refinar pergunta** para editar a busca.
- Use “Ficha da Ana” para localizar um atendimento aberto. Se houver homônimos, abra a ficha correta. Pergunte “Quais imóveis combinam com esse cliente?”. Ao fechar o imóvel, a lista volta. A consulta pessoal respeita as atribuições do cadastro, do WhatsApp, do Instagram e do Facebook.
- Use “Minha agenda de amanhã” e “Quem precisa de retorno?” para acompanhar a carteira. O assistente interno só consulta dados.
- Administradores podem perguntar “Como estão as vendas e a equipe nesta semana?”. O período vai de segunda-feira até a consulta, no horário de Brasília. O resumo separa negócios fechados e visitas realizadas no período dos atendimentos em aberto e atrasos atuais. Fechamentos sem data confiável ficam fora das vendas da semana. Esse resumo é exclusivo do painel.

## Conexão opcional com o Muse da Meta

**Abrir Muse da Meta** leva à conversa oficial em outra aba. Para configurar o conector externo, use **Configurar conexão** na lateral ou **Configurar Muse da Meta** no menu da conta.

O piloto usa um conector pessoal. O corretor fala com o Muse pelo WhatsApp. O Muse interpreta o áudio e chama as ferramentas da ImobFlow. O CRM recebe os campos da operação. Não há mudança na caixa de entrada da imobiliária nem coleta do áudio por esta integração.

1. Entre no [Muse](https://muse.ai/) com sua Conta Meta. A [orientação da Meta para começar](https://www.meta.com/pt-br/help/superintelligence/1331373868832401/) explica como criar a conta se necessário.
2. Abra o Assistente Muse como [administrador](https://www.imobflow.net.br/painel?acesso=administrador#muse) ou [corretor](https://www.imobflow.net.br/painel?acesso=corretor#muse). Se a sessão expirou, entre na ImobFlow para retomar a conexão. No painel da imobiliária habilitada, o atalho também fica no menu da conta e em **Agenda e tarefas**.
3. Use **Copiar pedido para o Muse**. O pedido contém o endereço do servidor. Cole apenas esse texto na conversa com o Muse. Confira se ele aceita um conector personalizado por MCP com autenticação Bearer e oferece um campo seguro para a credencial. Se esse recurso faltar na sua conta, pare antes de criar a chave.
4. Comece com **Só consultar**. Crie uma chave e guarde-a somente no cofre de credenciais do Muse. Ela aparece uma vez. Nunca a cole no chat, em URLs ou em chamados de suporte. Escolha **Já guardei** após concluir.
5. Na conversa com o Muse no WhatsApp, experimente um áudio perguntando “Quais são meus compromissos de amanhã na ImobFlow?”. Compare a resposta com [Agenda e tarefas](https://www.imobflow.net.br/painel#tasks). Clique em **Verificar conexão**. A data da primeira consulta indica que o servidor processou uma consulta válida com a chave. Ela não atesta quem usou a chave nem se a resposta chegou ao WhatsApp.
6. Para agendar, selecione **Trocar chave ou permissão** e **Consultar e salvar retornos**. Atualize o cofre do Muse com a nova chave. Mantenha a aprovação de cada ação habilitada no Muse. Com um atendimento fictício autorizado, peça um lembrete para ligar amanhã às 10h. Confira cliente, ação, horário e observação. Antes de confirmar, verifique que a agenda ainda não mudou. Após confirmar, confira se há uma única tarefa em **Agenda e tarefas**. A área **Agenda de visitas** mostra as visitas.
7. Para encerrar o acesso, use **Revogar acesso** e remova o conector no Muse. Tarefas já salvas continuam no CRM.

A [Meta explica os conectores personalizados](https://www.meta.com/pt-br/help/superintelligence/1687253048996149/). A disponibilidade e a compatibilidade do conector com a conta precisam ser verificadas na prática. A distribuição no [catálogo público do Muse](https://platform.muse.ai/docs) segue outro processo de avaliação.

## Liberação técnica

O recurso vem desligado. Cada imobiliária precisa estar previamente habilitada no CRM integrado por `CRM_EVOLUTION_ENABLED`, `CRM_EVOLUTION_COMPANIES` e `CRM_EVOLUTION_INTEGRATED`. Não altere o modo das outras empresas para liberar o piloto.

1. Compare o estado local com o GitHub usando `node scripts/check-sync.cjs`. Confira o histórico de migrações remoto, incluindo CRM integrado, isolamento por empresa, canais sociais e notificações.
2. Depois da aprovação de publicação, aplique em ordem [conexões e carteira](../supabase/migrations/20261216010000_muse_connections.sql) e [prévias e confirmações](../supabase/migrations/20261216011000_muse_drafts.sql). A segunda migração restringe a gravação interna ao resgate de uma prévia válida. Confira RLS nas duas tabelas e os privilégios das funções antes de ligar o recurso.
3. Na implantação pretendida configure `MUSE_ENABLED=true` e em `MUSE_COMPANIES` somente os UUIDs autorizados, separados por vírgula. São variáveis do servidor. Não há chave global do Muse. Publique a revisão testada, confira domínio e versão. Confirme que um POST JSON sem chave é recusado e que a opção não aparece em outra imobiliária.
4. A conta precisa autorizar o vínculo no Muse. Conclua o roteiro funcional acima antes de considerar o piloto operacional. Não é necessário enviar mensagens para clientes, habilitar campanhas ou comprar testes de IA.
5. Para suspender o piloto, remova a empresa da lista ou use `MUSE_ENABLED=false` e publique novamente. Revogue as chaves pelo painel antes de desativar a interface se a suspensão for permanente. Desativar a variável interrompe o acesso enquanto estiver desligada, sem excluir registros.

## Ferramentas e dados

O conector atende `POST /api/integrations/muse/mcp` por HTTPS com MCP Streamable HTTP, uma solicitação JSON-RPC por vez, resposta JSON, sem sessão de navegador. O servidor aceita inicialização clássica e descoberta por solicitação. A credencial pessoal só é aceita no cabeçalho Authorization. O pedido deve partir do servidor do conector sem Origin ou da mesma origem da ImobFlow. Uma URL com parâmetros é recusada.

| Ferramenta | Entrada | Saída e efeito |
| --- | --- | --- |
| buscar_atendimentos | nome, de 2 a 120 caracteres | Atendimentos abertos e dados para diferenciar homônimos. Se houver vários, pedir a escolha do corretor. |
| consultar_agenda | de e ate opcionais | Tarefas, compromissos e visitas pessoais pendentes ou confirmados, em ordem de horário. Padrão de hoje, intervalo inclusivo de até 31 dias. |
| listar_pendencias | horas de 1 a 720, padrão 48 | Tarefas vencidas e atendimentos sem contato recente. Inclui a referência usada e destaca datas indisponíveis. |
| buscar_imoveis | Filtros opcionais de finalidade, preço, região, tipo, quartos, vagas e referência | Até dez imóveis disponíveis do catálogo autorizado, em ordem de preço. |
| consultar_ficha | atendimentoId | Etapa, preferências, orçamento, último contato e próxima atividade de um atendimento da carteira pessoal. |
| preparar_retorno | atendimentoId, data, hora, acao e observacao opcional | Cria prévia privada por 10 minutos, sem gravar uma tarefa. Ações disponíveis são ligar, retornar e pos_visita. A nota comporta até mil caracteres. |
| consultar_retorno | confirmacao | Mostra o estado de uma prévia ou o identificador da atividade salva, sem repetir a nota. |
| confirmar_retorno | confirmacao e confirmado igual a true | Salva a tarefa pessoal e o evento de histórico, ou retorna o recibo anterior. Exige nova confirmação para cada prévia. |

As chaves antigas mantêm o acesso anterior. Para permitir as duas consultas de imóveis e fichas no Muse externo, marque **Autorizar também estoque e fichas** ao emitir uma chave. Trocar a chave invalida a anterior. Guarde a nova apenas no campo protegido do conector. O status no painel mostra a permissão básica e a validade. Para conferir a opção extra depois da emissão, consulte a lista de ferramentas no Muse. O servidor confere a chave completa em cada operação. Essa atualização dispensa migração adicional.

As três últimas ferramentas exigem permissão de agenda. O conector instrui o Muse a pedir uma aprovação explícita depois de exibir a prévia. O servidor verifica o código e a segunda chamada de confirmação. A interpretação da resposta humana depende do Muse. O conector não oferece envio de mensagens, atualização de etapa, marcação de visitas ou lembretes proativos pelo WhatsApp.

- Datas em horário de Brasília. Aceita hoje, amanhã, depois de amanhã ou AAAA-MM-DD, com hora HH:MM. Horários passados ou já ocupados por uma atividade pessoal no mesmo instante são recusados.
- Até 20 itens por consulta, com total informado. O recorte inclui apenas atendimentos abertos da carteira vinculados a contatos do CRM integrado. O proprietário também pode consultar os sem responsável. Atribuições conflitantes entre cadastro, WhatsApp e redes sociais ficam de fora.
- A referência de contato leva em conta o cadastro e comunicações registradas nos canais. Sem contato válido desde a abertura, usa a data de abertura. O resumo não inclui texto de conversas, telefone, email ou notas de tarefas. O nome do cliente e a observação ditada para uma prévia podem ser compartilhados com o Muse.
- A chave pessoal expira em 30 dias. O banco guarda o hash, a permissão, o vínculo com a conta e a primeira consulta bem-sucedida. Uma chave substituída deixa de funcionar. Sair do painel não equivale a revogar o conector.
- A confirmação revalida acesso, atendimento e versão do CRM. A nota temporária é descartada ao gravar. O recibo vale por 24 horas. Prévias e recibos vencidos deixam de funcionar imediatamente e são removidos na próxima preparação ou ao trocar ou revogar a chave. Em caso de resposta incerta consulte o mesmo código antes de criar outra prévia.
- Limites por minuto de 180 solicitações por origem de rede e 40 chamadas de ferramentas por corretor. Corpo de até 16 KiB. Até cinco emissões por corretor em 15 minutos. A revogação tem limite independente. Trate 401 como acesso inválido, 403 como origem inválida ou acesso negado e 429 com espera conforme Retry-After. Verifique também isError nas respostas das ferramentas.

## Verificação sem serviços externos

Valide também a navegação com `node scripts/test-evolution-navigation.cjs`, as preferências dos cadastros com `node scripts/test-evolution-legacy-bridge.cjs` e os tipos com `pnpm exec tsc --noEmit --incremental false`. Depois de publicar, confira o domínio e a revisão, a busca por cidade, o retorno à ficha e as permissões de corretor e administrador em sessões autorizadas. Preserve as chaves em uso.

Em cópia isolada fora do OneDrive, instale pelo lockfile. Execute na pasta `apps/dashboard` os comandos `pnpm run test:muse`, `node scripts/test-integrated-migrations.cjs` e `pnpm run build:production`, sem habilitar verificações pagas. Os testes locais usam dados fictícios, PostgreSQL isolado e transporte simulado. O teste com a conta real e o áudio permanece uma etapa separada.
