const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Exercise the real permission model with synthetic records, in memory.
const modules = new Map();
function load(file) {
  const full = path.resolve(__dirname, '../lib', file + '.ts');
  if (modules.has(full)) return modules.get(full);
  const module = { exports: {} };
  modules.set(full, module.exports);
  const js = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(js, {
    module, exports: module.exports, URL, Date, Intl,
    require: name => load(path.resolve(path.dirname(full), name)),
  }, { filename: full });
  return module.exports;
}

const { emptyState, CrmError } = load('evolution/model');
const { searchProperties } = load('muse/properties');
const broker = { companyId: 'tenant-a', brokerId: 'a', role: 'broker', name: 'Corretor A' };
const owner = { ...broker, brokerId: 'admin', role: 'owner', name: 'Gestor' };
const state = emptyState(broker.companyId);
state.members = [broker, owner].map(actor => ({
  id: actor.brokerId, role: actor.role, name: actor.name, specialization: 'Ambos',
}));
function property(id, changes = {}, legacy) {
  return {
    id, kind: 'properties', createdBy: broker.brokerId, legacy,
    data: { assignedTo: 'a', status: 'Disponível', price: 200000, purpose: 'Venda', name: 'Falar com proprietário na Rua Privada 98',
      code: 'AP-21', district: 'Vila São João', city: 'São Paulo', propertyType: 'Apartamento', bedrooms: 2, parkingSpaces: 1,
      notes: 'NOTA PRIVADA', ownerId: 'person-b', description: 'Contato cliente@example.invalid', address: 'Rua Privada 98',
      publicUrl: 'https://example.invalid/', ...changes },
  };
}
const canonical = 'property:891ca900-e4d2-47f4-903e-1dc4b17fa76c';
const shared = { table: 'properties', id: canonical.slice(9), access: 'shared', assignedTo: 'b' };
state.records = [
  property(canonical, { assignedTo: 'b' }, shared),
  property('house', { price: 160000, code: 'CA-2', propertyType: 'Casa', district: 'Centro', bedrooms: 3, parkingSpaces: 0 }),
  property('rent', { price: 1500, code: 'AL-2', purpose: 'Aluguel', bedrooms: '', parkingSpaces: '' }),
  property('above', { price: 200000.01, code: 'AP-22' }),
  property('hidden', { assignedTo: 'b' }),
  property('owner-only', {}, { ...shared, access: 'owner' }),
  property('restricted', {}, { ...shared, access: 'assigned' }),
  property('unknown-purpose', {}, { ...shared, missingPurpose: true }),
  property('unconfirmed', { purpose: '' }),
  { ...property('lead'), kind: 'leads' },
  ...['', 'Vendido', 'Alugado', 'Reservado', 'Arquivado'].map((status, i) => property('status-' + i, { status })),
  ...[null, '', -1, 0, NaN, Infinity, true, 'R$ 100 mil'].map((price, i) => property('price-' + i, { price })),
];
const before = JSON.stringify(state);
const aliases = { ...state, records: [property('bh', { city: 'BH' }), property('full', { city: 'Belo Horizonte' })] };
for (const cidade of ['BH', 'bh', 'Belo Horizonte']) {
  const result = searchProperties(aliases, broker, { cidade });
  assert.deepEqual(Array.from(result.itens, item => item.id), ['bh', 'full']);
  assert.equal(result.itens[0].cidade, 'BH', 'the query leaves the registered city untouched');
}
assert.equal(searchProperties(aliases, broker, {}, 'full').total, 1);
assert.equal(searchProperties(state, broker, {}, 'hidden').total, 0);
const query = filters => searchProperties(state, broker, filters);
const ids = filters => Array.from(query(filters).itens, item => item.id);
assert.deepEqual(ids({}), ['rent', 'house', canonical, 'above']);
assert.deepEqual(ids({ finalidade: 'Venda', precoMax: 200000 }), ['house', canonical]);
assert.deepEqual(ids({ finalidade: 'Aluguel', precoMax: 2000 }), ['rent']);
assert.deepEqual(ids({ precoMin: 200000.01 }), ['above']);
assert.deepEqual(ids({ precoMax: 0 }), []);
assert.deepEqual(ids({ quartosMin: 3 }), ['house']);
assert.deepEqual(ids({ vagasMin: 1 }), [canonical, 'above']);
assert.deepEqual(ids({ codigo: 'ap-2' }), []);
assert.deepEqual(ids({ cidade: 'Paulo' }), []);
assert.deepEqual(ids({ precoMin: 200000, precoMax: 200000, codigo: 'ap-21', tipo: 'apartamento',
  bairro: '  VILA  Sao  Joao ', cidade: 'sao paulo', quartosMin: 2, vagasMin: 1 }), [canonical]);
assert.equal(query({ finalidade: 'Aluguel' }).itens[0].quartos, null);
assert.equal(query({ finalidade: 'Aluguel' }).itens[0].vagas, null);
assert.equal(query({ tipo: 'Casa' }).itens[0].vagas, 0);
assert.equal(query({ vagasMin: 0 }).total, 3, 'missing count is not a confirmed zero');
assert.equal(JSON.stringify(state), before);
assert.equal(searchProperties(state, owner, {}).total, 7);
for (const changed of [{ companyId: 'other-company' }, { brokerId: 'unknown' }, { role: 'owner' }]) {
  assert.equal(searchProperties(state, { ...broker, ...changed }, {}).total, 0);
}
state.members[0].permissions = { properties: { readOthers: true, editOthers: false } };
assert.equal(query({}).total, 5, 'workspace read access cannot unlock restricted legacy inventory');

for (const filters of [null, [], { finalidade: 'Ambos' }, { precoMin: 30, precoMax: 10 }, { precoMax: NaN },
  { precoMin: '100' }, { precoMax: Infinity }, { precoMax: -1 }, { quartosMin: 0.5 }, { vagasMin: -1 },
  { tipo: true }, { cidade: ' ' }, { bairro: 'a'.repeat(101) }, { codigo: 'A\nB' }, { status: 'Vendido' }]) {
  assert.throws(() => query(filters), CrmError);
}

state.records = [
  property('safe', { code: '11999991111', propertyType: 'Contato 11 99999 1111', district: 'Rua Privada 98', city: 'cliente@example.invalid' }),
  property('11999991111'), property('property:contato@example.invalid'),
];
assert.deepEqual(JSON.parse(JSON.stringify(query({}))), { total: 1, itens: [
  { id: 'safe', codigo: '', titulo: 'Imóvel', finalidade: 'Venda', preco: 200000, bairro: '', cidade: '', tipo: '', quartos: 2, vagas: 1 },
] });
assert.equal(query({ codigo: '11999991111' }).total, 0, 'do not match redacted fields');

state.records = Array.from({ length: 14 }, (_, i) => property('item-' + i, { price: i + 1 })).reverse();
const limited = query({});
assert.equal(limited.total, 14);
assert.deepEqual(Array.from(limited.itens, item => item.preco), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
console.log('Muse: busca de imóveis, disponibilidade, filtros, isolamento, privacidade e limite validados.');
