# Agenda e relatório do imóvel

## Para o corretor

1. Na área móvel, abra **Hoje**. Confira as visitas em andamento, a próxima visita e os compromissos em **Em atraso**, **Ainda hoje** e **Próximos dias**. A divisão dos dias usa o horário de Brasília.
2. Em **Imóveis**, abra a ficha e escolha **Relatório e visitas**. Em **Visitar este imóvel**, selecione o atendimento do cliente. Se ele ainda não estiver cadastrado, comece por **Leads**.
3. Durante a visita, use o agendamento existente ou **Iniciar agora**. Ao terminar, escolha **Encerrar visita**. Se a visita já aconteceu, use **Visita já realizada** e confirme o agendamento ou informe a data e o horário.
4. Confira o **Histórico de visitas**. O sistema compara cliente, imóvel e minuto, inclusive em negociações diferentes. Se já houver uma visita no mesmo horário, abra o registro existente. Um novo atendimento pode preservar a negociação de outro imóvel.

## O que conta no relatório

Os interessados são clientes distintos com vínculo registrado no CRM e visível para quem consulta. Duas visitas do mesmo cliente em horários diferentes contam como duas visitas e um interessado. Os indicadores separam agendamentos, visitas realizadas e propostas. Propostas em rascunho ficam de fora.

O histórico interno tem dados do atendimento. Para compartilhar apenas os totais, use **Imprimir ou salvar PDF para o proprietário** e escolha a opção de PDF do navegador. A impressão usa o código público do imóvel, a data, o escopo e os totais. Não inclui os nomes dos clientes, horários de visita ou observações. Se o navegador bloquear a janela, permita a impressão para o painel e tente de novo.

## Conferência com registros fictícios

Na pasta `apps/dashboard`, execute os testes com as dependências do projeto.

```sh
node scripts/test-mobile-workspace.cjs
node scripts/test-property-report.cjs
node scripts/test-property-workflows.cjs
node scripts/test-conversation-registration-server.cjs
node scripts/test-visit-feedback.cjs
node scripts/test-visit-feedback-ui.cjs
node scripts/test-visit-feedback-sql.cjs
```

Confira também em tela com uma conta de teste. Quando uma pessoa assume a visita de outra, o filtro da agenda segue quem executa a tarefa e o funil segue quem atende a negociação. Verifique as permissões das duas carteiras e confira a prévia de impressão antes de compartilhar.
