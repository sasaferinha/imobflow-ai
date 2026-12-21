import { CrmError, normalize } from '../evolution/model';
import type { PropertyFilters } from './properties';

const types: [RegExp, string][] = [
  [/\b(?:apartamentos?|aptos?|ape|apes)\b/, 'Apartamento'], [/\bcasas?\b/, 'Casa'],
  [/\b(?:terrenos?|lotes?)\b/, 'Terreno'], [/\b(?:comerciais|comercial)\b/, 'Comercial'],
  [/\bstudios?\b/, 'Studio'], [/\bcoberturas?\b/, 'Cobertura'], [/\bkitnets?\b/, 'Kitnet'],
];
const amount = '(?:r\\$\\s*)?(\\d+(?:\\.\\d{3})*(?:,\\d{1,2})?)\\s*(milhoes|milhao|mil|k)?\\b';
const range = new RegExp('\\b(?:entre|de)\\s+' + amount + '\\s+(?:a|e|ate)\\s+' + amount);
const max = new RegExp('\\b(?:ate|no maximo(?: de)?|menos de|orcamento(?: de)?|teto(?: de)?)\\s+' + amount);
const min = new RegExp('\\b(?:a partir de|pelo menos|no minimo(?: de)?|acima de)\\s+' + amount);
const units = new RegExp('(?:r\\$\\s*\\d|\\b\\d[\\d.,]*\\s*(?:milhoes|milhao|mil|k|reais)\\b)');
const badPrice = () => new CrmError('Qual é o valor em reais? Tente “até 200 mil” ou “entre 150 mil e 200 mil”.');
function reais(value: string, unit?: string) {
  const n = Number(value.replace(/\./g, '').replace(',', '.'));
  const scaled = Math.round(n * (unit === 'mil' || unit === 'k' ? 1000 : unit ? 1e6 : 1) * 100) / 100;
  if (!Number.isFinite(scaled) || scaled <= 0 || scaled > 1e12) throw badPrice();
  return scaled;
}

export function propertyQuestion(q: string) {
  return /\b(?:imovel|imoveis|opcoes|catalogo|estoque|quartos?|dormitorios?|vagas?|alugar|aluguel|comprar|venda|sugira|indique|recomende|combinam?|compativeis|compativel)\b/.test(q)
    || types.some(([re]) => re.test(q)) || units.test(q) || max.test(q);
}

/** Only explicit constraints become filters. The UI shows all applied criteria. */
export function questionFilters(question: string): PropertyFilters {
  const words: Record<string, number> = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5 };
  const q = normalize(question).replace(/[?!;]+$/g, '')
    .replace(/\b(um|uma|dois|duas|tres|quatro|cinco)(?= (?:quartos?|vagas?|dormitorios?)\b)/g, w => String(words[w]))
    .replace(/\bbh\b/g, 'belo horizonte').replace(/\bde belo horizonte\b/, 'em belo horizonte');
  const f: PropertyFilters = {};
  const matches = types.filter(([re]) => re.test(q));
  if (matches.length > 1) throw new CrmError('Qual tipo de imóvel devo procurar primeiro?');
  if (matches.length) f.tipo = matches[0][1];
  const rent = /\b(?:alugar|aluguel|locacao|locar|alugueis)\b/.test(q);
  const buy = /\b(?:venda|comprar|compra|vender)\b/.test(q);
  if (rent && buy) throw new CrmError('Você procura venda ou aluguel?');
  if (buy || rent) f.finalidade = rent ? 'Aluguel' : 'Venda';
  const rooms = q.match(/\b(\d+)\s*(?:quartos?|dormitorios?)\b/);
  const parking = q.match(/\b(\d+)\s*vagas?\b/);
  if (rooms) f.quartosMin = Number(rooms[1]);
  if (parking) f.vagasMin = Number(parking[1]);
  const code = q.match(/\b(?:codigo|referencia|ref\.?)\s*[:#]?\s*([a-z0-9_-]{1,24})\b/);
  if (code) f.codigo = code[1];
  const money = q.replace(/\b(?:de|com|ate|no minimo|pelo menos)?\s*\d+\s*(?:quartos?|vagas?|dormitorios?)\b/g, ' ');
  const interval = money.match(range);
  const upper = money.match(max);
  const lower = money.match(min);
  if (interval) {
    const [, lo, lu, hi, hu] = interval;
    if (Boolean(lu) !== Boolean(hu) && (!lu && Number(lo) < 1000 || !hu && Number(hi) < 1000)) throw badPrice();
    f.precoMin = reais(lo, lu);
    f.precoMax = reais(hi, hu);
  } else if (upper || lower) {
    if (upper) f.precoMax = reais(upper[1], upper[2]) - (upper[0].startsWith('menos de') ? 0.01 : 0);
    if (lower) f.precoMin = reais(lower[1], lower[2]) + (lower[0].startsWith('acima de') ? 0.01 : 0);
  } else if (units.test(money)) {
    const value = money.match(new RegExp(amount + '(?=\\s*(?:reais\\b|$|[,?!]|no |na |em |com |para |pra ))'));
    if (!value || !units.test(value[0] + (money.includes('reais') ? ' reais' : ''))) throw badPrice();
    f.precoMax = reais(value[1], value[2]);
  } else if (/\b(?:ate|entre|a partir de|no maximo)\b/.test(money)) throw badPrice();
  if (/\b\d+\.\d{1,2}(?!\d)|\d,\d{3}|\bate\s*-/.test(money)) throw badPrice();
  if (/\b(?:exatamente|no maximo|ate|menos de)\s+\d+\s*(?:quartos?|vagas?|dormitorios?)\b|\bsem (?:vaga|garagem)/.test(q))
    throw new CrmError('Consigo filtrar pelo mínimo de quartos e vagas. Tente “casas com 2 quartos”.');
  const stop = /\s+(?:com|ate|para|pra|por|entre|a partir|no|na|em|de \d|e \d|de ate|a venda|disponiveis?|que|custando)\b|[,;?!.]/;
  const location = (re: RegExp) => q.split(re)[1]?.split(stop)[0]?.trim();
  const district = location(/\bbairro (?:de |do |da )?/) || location(/\b(?:no|na) (?!cidade |valor |maximo|minimo|faixa |orcamento|catalogo|estoque|crm\b|imobflow\b|carteira|ficha|perfil|regiao|venda)/);
  const city = location(/\bcidade (?:de |do |da )?/) || location(/\bem (?!venda|locacao|conta|aberto|estoque|oferta|que)\b/) || (q.includes('belo horizonte') ? 'belo horizonte' : undefined);
  if (district) f.bairro = district;
  if (city) f.cidade = city;
  if (/\b(?:piscina|suite|suites|varanda|elevador|financiamento|mobiliad[oa]|m2|metros|pet|churrasqueira|proxim[ao] (?:de|a|do|da))\b/.test(q))
    throw new CrmError('Esse detalhe precisa ser conferido na ficha. Posso filtrar por tipo, preço, bairro, cidade, quartos e vagas.');
  return f;
}
