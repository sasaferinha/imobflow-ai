import { CrmError } from '../evolution/model';
import { getMuseSnapshot } from './portfolio';
import { supabaseRequest } from '../supabase';
import { withAccount, type Account } from '../tenant-context';
import type { MuseScope } from './access';
import { actions, findCases, getMuseCase, listAgenda, listFollowups } from './queries';
import { searchProperties, type PropertyFilters } from './properties';
import { clientBrief } from './client-brief';
import { commitReminder, getDraft, localDay, prepareReminder } from './reminders';

type Grant = { account: Account; scope: MuseScope; tokenHash: string; queried?: boolean; catalog?: boolean };
type Args = Record<string, unknown>;
type Field = { type: 'string' | 'integer' | 'number' | 'boolean'; minLength?: number; maxLength?: number; enum?: string[];
  minimum?: number; maximum?: number; const?: true; description?: string };
const date: Field = { type: 'string', maxLength: 24, description: 'Hoje, amanhã, depois de amanhã ou AAAA-MM-DD, no horário de Brasília.' };
const ticket: Field = { type: 'string', maxLength: 36, description: 'Código exato devolvido por preparar_retorno.' };

function tool(name: string, description: string, properties: Record<string, Field>, required: string[], readOnlyHint = true) {
  return {
    name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint, destructiveHint: false, idempotentHint: name !== 'preparar_retorno', openWorldHint: false },
  };
}

const price: Field = { type: 'number', minimum: 0, maximum: 1e12, description: 'Valor em reais. Exemplo: 200 mil equivale a 200000.' };
const count: Field = { type: 'integer', minimum: 0, maximum: 999 };
const place: Field = { type: 'string', maxLength: 100 };
const catalogQueries = [
  tool('buscar_imoveis', 'Consulte o estoque disponível da imobiliária por filtros opcionais. Diferencie venda e aluguel. Mostre os critérios, código e preço, sem inventar características. Até dez resultados, em ordem de preço.',
    { finalidade: { type: 'string', enum: ['Venda', 'Aluguel'] }, tipo: place, bairro: place, cidade: place,
      precoMin: price, precoMax: price, quartosMin: count, vagasMin: count, codigo: { type: 'string', maxLength: 24 } }, []),
  tool('consultar_ficha', 'Consulte a etapa, preferências, último contato registrado e próxima atividade de um atendimento aberto. Use somente o ID exato de buscar_atendimentos, após resolver nomes repetidos. Para sugerir imóveis, aplique os critérios confirmados em buscar_imoveis.',
    { atendimentoId: { type: 'string', maxLength: 160 } }, ['atendimentoId']),
];
const consultations = [
  tool('buscar_atendimentos', 'Busque um cliente da carteira pelo nome. Se houver mais de um resultado peça ao corretor que escolha o atendimento. Nunca invente um ID.',
    { nome: { type: 'string', minLength: 2, maxLength: 120 } }, ['nome']),
  tool('consultar_agenda', 'Consulte atividades de atendimentos em aberto. Diga a ação de cada retorno quando disponível. Por padrão, hoje. Período inclusivo de até 31 dias.',
    { de: date, ate: date }, []),
  tool('listar_pendencias', 'Liste tarefas vencidas e clientes sem contato recente. O prazo padrão é de 48 horas. Informe quando a referência for a abertura do atendimento.',
    { horas: { type: 'integer', minimum: 1, maximum: 720 } }, []),
];
const reminders = [
  tool('preparar_retorno', 'Prepare uma tarefa sem salvar na agenda. Mostre a prévia completa, com cliente, ação, data, hora e observação. Aguarde uma nova resposta explícita do corretor antes de confirmar. A prévia expira em 10 minutos.',
    { atendimentoId: { type: 'string', maxLength: 160 }, data: date, hora: { type: 'string', maxLength: 5, description: 'HH:MM, Brasília' },
      acao: { type: 'string', enum: Object.keys(actions) }, observacao: { type: 'string', maxLength: 1000, description: 'Nota curta ditada para a tarefa. Omita se não houver.' } },
    ['atendimentoId', 'data', 'hora', 'acao'], false),
  tool('consultar_retorno', 'Confira se uma prévia já foi salva, inclusive após uma falha de comunicação.',
    { confirmacao: ticket }, ['confirmacao']),
  tool('confirmar_retorno', 'Somente após o corretor aprovar explicitamente a prévia mostrada. Salve a tarefa na agenda pessoal. Mudanças exigem outra prévia. Não envia mensagens nem altera o funil.',
    { confirmacao: ticket, confirmado: { type: 'boolean', const: true } }, ['confirmacao', 'confirmado'], false),
];

export function listMuseTools(scope: MuseScope, catalog = false) {
  return [...consultations, ...(catalog === true ? catalogQueries : []), ...(scope === 'agenda' ? reminders : [])];
}

function validate(schema: ReturnType<typeof tool>['inputSchema'], args: Args) {
  const invalid = () => new CrmError('Confira os campos da ferramenta. Para salvar, confirme explicitamente a prévia sem alterar os dados.');
  if (!args || typeof args !== 'object' || Array.isArray(args) || schema.required.some(k => !Object.hasOwn(args, k))) throw invalid();
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key)) throw invalid();
    const spec = schema.properties[key];
    if (spec.type === 'string') {
      if (typeof value !== 'string' || value.trim().length < (spec.minLength ?? 1) || value.length > spec.maxLength!
        || (spec.enum && !spec.enum.includes(value)) || /\p{Cc}|imob_muse_(?:catalog_)?[0-9a-f]{64}/iu.test(value)) throw invalid();
    } else if (spec.type === 'integer' || spec.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value) || (spec.type === 'integer' && !Number.isInteger(value))
        || value < spec.minimum! || value > spec.maximum!) throw invalid();
    } else if (value !== spec.const) throw invalid();
  }
}

export async function callMuseTool(grant: Grant, name: string, args: Args, now = new Date()) {
  const definition = listMuseTools(grant.scope, grant.catalog).find(item => item.name === name);
  if (!definition) throw new CrmError('Ferramenta indisponível para esta conexão.', 403);
  validate(definition.inputSchema, args);
  const { account, tokenHash } = grant;
  const response = await withAccount(account, async () => {
    if (name === 'confirmar_retorno') return commitReminder(account, tokenHash, String(args.confirmacao), now);
    if (name === 'consultar_retorno') {
      const { taskId } = await getDraft(tokenHash, String(args.confirmacao));
      return taskId ? { estado: 'salvo', atividadeId: taskId } : { estado: 'aguardando_confirmacao' };
    }
    const state = await getMuseSnapshot(account, tokenHash);
    switch (name) {
      case 'buscar_imoveis': {
        const result = searchProperties(state, account, args as PropertyFilters);
        return { fonte: 'Imóveis disponíveis', total: result.total, itens: result.itens.map(item => ({
          codigo: item.codigo, finalidade: item.finalidade, preco: item.preco, bairro: item.bairro,
          cidade: item.cidade, tipo: item.tipo, quartos: item.quartos, vagas: item.vagas,
        })) };
      }
      case 'consultar_ficha': {
        const id = String(args.atendimentoId);
        const info = getMuseCase(state, account, id) && clientBrief(state, account, id, now);
        if (!info) throw new CrmError('Atendimento indisponível.', 404);
        return { fonte: 'Ficha e agenda do atendimento', ...info };
      }
      case 'buscar_atendimentos': return findCases(state, account, String(args.nome));
      case 'consultar_agenda': {
        const from = localDay(String(args.de ?? 'hoje'), now);
        return listAgenda(state, account, from, localDay(String(args.ate ?? from), now));
      }
      case 'listar_pendencias': return listFollowups(state, account, now, Number(args.horas ?? 48));
      case 'preparar_retorno': return prepareReminder(state, account, tokenHash, {
        caseId: String(args.atendimentoId), date: String(args.data), time: String(args.hora),
        action: args.acao as keyof typeof actions, notes: String(args.observacao ?? '').trim(),
      }, now);
      default: throw new CrmError('Ferramenta desconhecida.');
    }
  });
  if (!grant.queried && (consultations.includes(definition) || catalogQueries.includes(definition))) {
    const marked = await supabaseRequest<boolean>('rpc/mark_muse_query', {
      method: 'POST', body: { p_token_hash: tokenHash },
    });
    if (!marked) throw new CrmError('A conexão mudou. Confira o acesso no painel.', 403);
  }
  return response;
}
