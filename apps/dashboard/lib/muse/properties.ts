import { canAccess, CrmError, normalize, type Actor, type CrmState } from '../evolution/model';

export type PropertyFilters = {
  finalidade?: 'Venda' | 'Aluguel';
  precoMin?: number;
  precoMax?: number;
  tipo?: string;
  bairro?: string;
  cidade?: string;
  quartosMin?: number;
  vagasMin?: number;
  codigo?: string;
};

type PropertyResult = {
  id: string;
  codigo: string;
  titulo: string;
  finalidade: 'Venda' | 'Aluguel';
  preco: number;
  bairro: string;
  cidade: string;
  tipo: string;
  quartos: number | null;
  vagas: number | null;
};

const LIMIT = 10;
const MAX_PRICE = 1e12; // Same ceiling as numeric CRM fields.

function validate(filters: PropertyFilters) {
  const invalid = () => new CrmError('Confira os filtros, os valores em reais e os números de quartos e vagas.');
  if (!filters || typeof filters !== 'object' || Array.isArray(filters)) throw invalid();
  for (const [key, value] of Object.entries(filters)) {
    switch (key) {
      case 'finalidade':
        if (value !== undefined && value !== 'Venda' && value !== 'Aluguel') throw invalid();
        break;
      case 'precoMin': case 'precoMax':
        if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_PRICE)) throw invalid();
        break;
      case 'quartosMin': case 'vagasMin':
        if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 999)) throw invalid();
        break;
      case 'tipo': case 'bairro': case 'cidade': case 'codigo':
        if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > (key === 'codigo' ? 24 : 100)
          || /\p{C}/u.test(value))) throw invalid();
        break;
      default: throw invalid();
    }
  }
  if ((filters.precoMin ?? 0) > (filters.precoMax ?? MAX_PRICE)) throw invalid();
}

// Only structured CRM values are searchable. Free-text titles, notes, links
// and descriptions can contain private contacts or the precise address.
export function propertyLabel(value: unknown) {
  if (typeof value !== 'string' || value.length > 100 || !/^[\p{L}\p{M}\d '’-]+$/u.test(value)
    || value.replace(/\D/g, '').length > 4) return '';
  const clean = normalize(value);
  if (!/[a-z]/.test(clean) || /\b(rua|r|avenida|av|rodovia|estrada|travessa|alameda|quadra|lote|cep|endereco|contato|telefone|celular|whatsapp|email|proprietario|corretor|cpf|observacao|notas?|senha|token)\b/.test(clean)) return '';
  return value.trim().replace(/ +/g, ' ');
}

function code(value: unknown) {
  return typeof value === 'string' && /^[a-z0-9_-]{1,24}$/i.test(value) && value.replace(/\D/g, '').length < 7 ? value : '';
}

function validId(id: string) {
  return /^(?:property:)?[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)
    || (/^(?:property:)?[a-z0-9_-]{1,64}$/i.test(id) && id.replace(/\D/g, '').length < 7 && !/imob_muse_/i.test(id));
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 999 ? value : null;
}

function normalizedCity(value: unknown) {
  const city = normalize(value);
  return city === 'bh' ? 'belo horizonte' : city;
}

export function searchProperties(state: CrmState, actor: Actor, filters: PropertyFilters, selectedId?: string) {
  validate(filters);
  const itens: PropertyResult[] = [];
  if (state.companyId !== actor.companyId || !state.members.some(m => m.id === actor.brokerId && m.role === actor.role)) {
    return { total: 0, itens };
  }

  const type = normalize(filters.tipo), district = normalize(filters.bairro);
  const city = normalizedCity(filters.cidade), reference = normalize(filters.codigo);
  for (const record of state.records) {
    if (record.kind !== 'properties' || (selectedId !== undefined && record.id !== selectedId)
      || !canAccess(state, actor, record) || !validId(record.id)) continue;
    const { data } = record;
    const { purpose, price } = data;
    if (data.status !== 'Disponível' || record.legacy?.missingPurpose || (purpose !== 'Venda' && purpose !== 'Aluguel')
      || (filters.finalidade && filters.finalidade !== purpose)) continue;
    if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0
      || price < (filters.precoMin ?? 0) || price > (filters.precoMax ?? MAX_PRICE)) continue;

    const quartos = count(data.bedrooms), vagas = count(data.parkingSpaces);
    if (filters.quartosMin !== undefined && (quartos === null || quartos < filters.quartosMin)) continue;
    if (filters.vagasMin !== undefined && (vagas === null || vagas < filters.vagasMin)) continue;
    const codigo = code(data.code), tipo = propertyLabel(data.propertyType);
    const bairro = propertyLabel(data.district), cidade = propertyLabel(data.city);
    if ((type && type !== normalize(tipo)) || (reference && reference !== normalize(codigo))
      || (city && city !== normalizedCity(cidade)) || (district && district !== normalize(bairro))) continue;

    const titulo = [tipo || 'Imóvel', bairro || cidade].filter(Boolean).join(' · ');
    itens.push({ id: record.id, codigo, titulo, finalidade: purpose, preco: price, bairro, cidade, tipo, quartos, vagas });
  }
  itens.sort((a, b) => a.preco - b.preco || a.codigo.localeCompare(b.codigo, 'pt-BR') || a.id.localeCompare(b.id));
  return { total: itens.length, itens: itens.slice(0, LIMIT) };
}
