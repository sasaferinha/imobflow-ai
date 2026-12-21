import { CrmError, normalize, type Actor, type CrmState } from '../evolution/model';
import { clientBrief, type ClientBrief } from './client-brief';
import { findCases, listAgenda, listFollowups } from './queries';
import { searchProperties, type PropertyFilters } from './properties';
import { questionFilters, propertyQuestion } from './question-filters';
import { teamOverview } from './team-overview';

type Card = { title: string; detail: string; recordId?: string; value?: string };
export type PanelAnswer = {
  title: string; detail: string; source: string; cards: Card[]; suggestions?: string[]; suggestionRecordId?: string;
  inventorySearch?: boolean;
};
export type PanelQuestion = { question: string; recordId?: string };
const fmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 0 });
const currency = (n: number) => fmt.format(n);
const date = (s: string) => s.slice(0, 10).split('-').reverse().join('/');
const localDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', dateStyle: 'short' });
const stamp = (s: string) => new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
}).format(new Date(s));
const parts = (...s: (string | undefined | false)[]) => s.filter(Boolean).join(' · ');
const plural = (n: number, one: string, many: string) => n + ' ' + (n === 1 ? one : many);
const label = (s?: string) => s && s.replace(/\b\p{L}/gu, letter => letter.toLocaleUpperCase('pt-BR'));
const criteria = (f: PropertyFilters) => parts(f.finalidade, f.tipo, label(f.bairro), label(f.cidade),
  f.codigo && 'Ref. ' + f.codigo, f.precoMin !== undefined && 'a partir de ' + currency(f.precoMin),
  f.precoMax !== undefined && 'até ' + currency(f.precoMax),
  f.quartosMin !== undefined && f.quartosMin + '+ quartos', f.vagasMin !== undefined && f.vagasMin + '+ vagas');

export function teamQuestion(question: string) {
  return /\b(equipe|time|corretores|imobiliaria toda|vendas|locacoes|resultado da semana|resumo semanal|faturamento|desempenho)\b/.test(normalize(question));
}

function teamAnswer(state: CrmState, actor: Actor, now: Date): PanelAnswer {
  const { semana, abertos, semResponsavel, vencidas, corretores } = teamOverview(state, actor, now);
  const undated = semana.semData ? ' Sem data confiável no histórico, ' + plural(semana.semData, 'fechamento ficou', 'fechamentos ficaram') + ' fora do período.' : '';
  return {
    title: plural(semana.vendas, 'venda', 'vendas') + ' e ' + plural(semana.locacoes, 'locação', 'locações') + ' na semana',
    detail: 'De ' + date(semana.inicio) + ' até agora, ' + date(semana.fim) + '. ' +
      'Agora há ' + plural(abertos, 'atendimento aberto', 'atendimentos abertos') + ', ' + semResponsavel + ' sem responsável definido e ' +
      plural(vencidas, 'tarefa vencida', 'tarefas vencidas') + ' nas carteiras.' + undated,
    source: 'Equipe, atendimentos e agenda · Brasília',
    cards: corretores.map(person => ({
      title: person.nome,
      value: parts(plural(person.vendas, 'venda', 'vendas'), plural(person.locacoes, 'locação', 'locações')),
      detail: 'Na semana, ' + plural(person.novos, 'novo atendimento', 'novos atendimentos') + ' e ' +
        plural(person.visitasRealizadas, 'visita realizada', 'visitas realizadas') + '. Agora, ' +
        plural(person.abertos, 'em aberto', 'em aberto') + ', ' + plural(person.vencidas, 'tarefa vencida', 'tarefas vencidas') +
        ' e ' + plural(person.visitasHoje, 'visita agendada hoje', 'visitas agendadas hoje') + '.',
    })),
  };
}

function summary(info: ClientBrief): PanelAnswer {
  return {
    title: info.cliente,
    detail: parts(info.etapa, criteria(info), info.codigoImovel && 'Ref. ' + info.codigoImovel) || 'Preferências ainda não informadas.',
    source: 'Ficha do cliente e agenda · Brasília',
    cards: [{ title: 'Último contato registrado', detail: info.ultimoContato ? stamp(info.ultimoContato) : 'Sem registro desde a abertura.' },
      { title: 'Próxima atividade', detail: info.proximaAtividade ? stamp(info.proximaAtividade) : 'Nenhuma atividade futura confirmada ou pendente.',
        recordId: info.atendimentoId }],
    suggestions: ['Quais imóveis combinam com esse cliente?'], suggestionRecordId: info.atendimentoId,
  };
}

function available(state: CrmState, actor: Actor, q: string, info?: ClientBrief, selectedId?: string): PanelAnswer {
  const explicit = questionFilters(q);
  const { tipo, bairro, cidade, precoMin, precoMax, quartosMin, vagasMin, finalidade } = info || {};
  const filters: PropertyFilters = { tipo, bairro, cidade, precoMin, precoMax, quartosMin, vagasMin, finalidade, ...explicit };
  if (info && explicit.finalidade && finalidade && explicit.finalidade !== finalidade)
    throw new CrmError('A finalidade da ficha é diferente. Faça uma busca geral pelo topo para consultar outro tipo de negócio.');
  if (info && !filters.tipo && !filters.bairro && !filters.cidade && !filters.precoMax && !filters.quartosMin)
    throw new CrmError('A ficha tem poucos critérios. Informe um tipo de imóvel, bairro ou orçamento na pergunta.');
  const assumedSale = !filters.finalidade && filters.precoMax !== undefined && filters.precoMax >= 20000;
  if (assumedSale) filters.finalidade = 'Venda';
  if (!filters.finalidade && (filters.precoMax || filters.precoMin)) throw new CrmError('É para comprar ou alugar? Inclua “venda” ou “aluguel” junto do valor.');
  const { itens, total } = searchProperties(state, actor, filters, selectedId);
  return {
    title: total ? plural(total, 'imóvel disponível', 'imóveis disponíveis') + (info ? ' para ' + info.cliente : '') : 'Nenhum imóvel disponível com esses critérios',
    detail: (criteria(filters) || 'Venda e aluguel') + '. ' + (assumedSale ? 'Considerei compra. Para locação, inclua “aluguel”. ' : '') +
      (total > itens.length ? 'Mostrando os ' + itens.length + ' menores preços.' : total === 0 ? 'Tente outro valor ou bairro.' : ''),
    source: info ? 'Preferências da ficha e catálogo de imóveis' : 'Catálogo de imóveis',
    inventorySearch: !selectedId, suggestionRecordId: info?.atendimentoId,
    cards: itens.map(item => ({
      title: item.titulo, recordId: item.id,
      value: currency(item.preco) + (item.finalidade === 'Aluguel' ? '/mês' : ''),
      detail: parts(item.codigo && 'Ref. ' + item.codigo, item.finalidade, item.bairro && item.cidade,
        item.quartos !== null && plural(item.quartos, 'quarto', 'quartos'),
        item.vagas !== null && plural(item.vagas, 'vaga', 'vagas')),
    })),
  };
}

function agenda(state: CrmState, actor: Actor, q: string, now: Date): PanelAnswer {
  const today = localDate.format(now);
  const start = Date.parse(today + 'T00:00:00Z');
  const offset = (n: number) => new Date(start + 86400000 * n).toISOString().slice(0, 10);
  const specific = q.match(/\b(\d\d?)\/(\d\d?)(?:\/(\d{4}))?\b/);
  const week = /\bsemana\b/.test(q);
  const oneDay = specific ? [specific[3] || today.slice(0, 4), specific[2].padStart(2, '0'), specific[1].padStart(2, '0')].join('-')
    : offset(q.includes('depois de amanha') ? 2 : q.includes('amanha') ? 1 : 0);
  const monday = -(new Date(start).getUTCDay() + 6) % 7 + (/proxima semana|semana que vem/.test(q) ? 7 : 0);
  const from = week ? offset(monday) : oneDay, to = week ? offset(monday + 6) : oneDay;
  const { total, itens } = listAgenda(state, actor, from, to);
  return {
    title: total ? plural(total, 'atividade na agenda', 'atividades na agenda') : 'Nenhuma atividade neste período',
    detail: (week ? date(from) + ' a ' + date(to) : date(from)) + ' · Atendimentos abertos' + (total > itens.length ? ' · Primeiras 20 atividades' : ''),
    source: 'Minha agenda · Brasília',
    cards: itens.map(item => ({ title: item.cliente, recordId: item.atendimentoId, value: item.horario.slice(11),
      detail: parts(date(item.horario), String(item.tipo), String(item.situacao), item.codigoImovel) })),
  };
}

function followups(state: CrmState, actor: Actor, q: string, now: Date): PanelAnswer {
  const span = q.match(/\b(\d+)\s*(horas?|h|dias?)\b/);
  const hours = span ? Number(span[1]) * (span[2].startsWith('d') ? 24 : 1) : 48;
  const { total, itens, semReferencia } = listFollowups(state, actor, now, hours);
  return {
    title: total ? plural(total, 'atendimento para revisar', 'atendimentos para revisar') : 'Nenhum retorno pendente nesse prazo',
    detail: 'Tarefas vencidas ou sem contato registrado há ' + hours + 'h.' + (semReferencia ? ' Sem referência de data em ' + semReferencia + '.' : '') + (total > itens.length ? ' Mostrando os primeiros 20.' : ''),
    source: 'Minha carteira e tarefas · Brasília',
    cards: itens.map(item => ({ title: item.cliente, recordId: item.atendimentoId, value: item.etapa ? String(item.etapa) : undefined,
      detail: parts(item.tarefasVencidas > 0 && plural(item.tarefasVencidas, 'tarefa vencida', 'tarefas vencidas'),
        item.semContatoNoPrazo === true && item.referencia + (item.desde ? ' em ' + date(item.desde) : '')) })),
  };
}

export function answerQuestion(state: CrmState, actor: Actor, input: PanelQuestion, now: Date): PanelAnswer {
  const q = normalize(input.question).replace(/[?!.]+$/, '');
  if (state.companyId !== actor.companyId || !state.members.some(m => m.id === actor.brokerId && m.role === actor.role))
    throw new CrmError('Seu acesso mudou. Entre novamente.', 403);
  if (/\b(enviar?|mande|manda|envie|criar?|crie|salvar?|salve|altere|alterar|apague|exclua|agende|agendar|marque|cancele|ligue|dispare|remova|edite)\b/.test(q))
    throw new CrmError('Aqui faço apenas consultas. Abra a ficha para realizar uma alteração.');
  if (teamQuestion(q)) {
    if (/\b(?:mes|ano|ontem|passad[oa]|anterior|faturamento|comissao|ranking)\b/.test(q))
      throw new CrmError('O resumo traz a quantidade de vendas e locações desta semana. Para outros períodos, consulte Relatórios.');
    return teamAnswer(state, actor, now);
  }
  if (/\b(?:pendencias?|atrasad[oa]s?|vencid[oa]s?|sem contato|preciso retornar|preciso ligar|precisa de retorno)\b/.test(q)) return followups(state, actor, q, now);
  const wantsProperties = propertyQuestion(q);
  const candidate = q.match(/\b(?:cliente|atendimento (?:de|da|do)|ficha (?:de|da|do)|contato (?:com|de|da|do)|para|pra)\s+([\p{L} '-]+)$/u)?.[1]
    ?.trim().replace(/^(?:o |a )?(?:cliente )?/, '');
  const name = candidate && !/^(?:alugar|comprar|venda|locacao|aluguel|vender|locar|mim|ele|ela|essa cliente|esse cliente|este cliente|esta cliente)\b/.test(candidate) ? candidate : undefined;
  let id = input.recordId;
  if (name && !/^(?:hoje|amanha|esse cliente|este cliente|desse cliente|deste cliente|dela|dele|aberto|semana)$/.test(name)) {
    const found = findCases(state, actor, name);
    if (input.recordId && (found.total !== 1 || clientBrief(state, actor, input.recordId, now)?.atendimentoId !== found.itens[0].atendimentoId))
      throw new CrmError('O nome não identifica apenas a ficha aberta. Abra o atendimento certo ou busque o cliente pelo topo.');
    if (found.total !== 1) return {
      title: found.total ? 'Qual atendimento você quis dizer?' : 'Nenhum atendimento aberto encontrado',
      detail: found.total ? 'Abra a ficha certa e faça a pergunta por lá.' : 'Confira o nome ou abra a ficha para consultar.',
      source: 'Minha carteira',
      cards: found.itens.map(item => ({ title: item.cliente, recordId: item.atendimentoId,
        detail: parts(item.finalidade || '', String(item.etapa || ''), item.codigoImovel) || 'Atendimento aberto' })),
    };
    id = found.itens[0].atendimentoId;
  }
  if (!name && !wantsProperties && /\b(?:agenda|hoje|amanha|semana|visitas?|compromissos?|tarefas?)\b/.test(q)) return agenda(state, actor, q, now);
  if (id) {
    const record = state.records.find(r => r.id === id);
    if (record?.kind === 'properties') {
      const result = available(state, actor, '', undefined, id);
      if (!result.cards.length) throw new CrmError('Não confirmei a disponibilidade e o preço deste imóvel no catálogo.');
      result.title = 'Dados do imóvel selecionado';
      result.detail = 'Disponível conforme o cadastro atual.';
      return result;
    }
    const info = clientBrief(state, actor, id, now);
    if (!info) throw new CrmError('Abra um atendimento específico da sua carteira. A ficha pode ter mais de uma negociação ou não estar disponível.');
    return wantsProperties ? available(state, actor, q, info) : summary(info);
  }
  if (/\b(?:esse cliente|este cliente|essa cliente|essa pessoa|para ele|para ela|pra ele|pra ela|combinam?|compativeis|perfil dele|perfil dela)\b/.test(q))
    throw new CrmError('Abra a ficha do cliente ou informe o nome, por exemplo “Imóveis para a cliente Ana”.');
  if (wantsProperties) return available(state, actor, q);
  return {
    title: 'O que você quer consultar?',
    detail: 'Pergunte pelo nome do cliente, por imóveis, pela sua agenda ou pelos retornos pendentes.',
    cards: [], source: 'Ajuda da ImobFlow', suggestions: ['Imóveis até 200 mil', 'Agenda de amanhã', 'Minhas pendências'],
  };
}
