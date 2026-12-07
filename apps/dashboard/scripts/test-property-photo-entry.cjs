const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { navigationHarness, find, owner, state, runtime } = require('./test-evolution-navigation.cjs');

// Render the actual property entry points. No provider, real records or writes.
const { RecordDetail } = runtime().load('app/evolution/evolution-client.tsx');
const propertyId = '10000000-0000-4000-8000-000000000001';
const property = {
  ...structuredClone(state.records.find(record => record.kind === 'properties')),
  id: 'canonical-property-test',
  legacy: { table: 'properties', id: propertyId, access: 'owner' },
};
const photoState = structuredClone(state);
photoState.records.push(property);
const snapshot = JSON.stringify(photoState);
function detail(record = property, extra = {}) {
  return renderToStaticMarkup(React.createElement(RecordDetail, {
    record, state: photoState, actor: owner, demonstration: false, busy: false, error: '',
    onClose() {}, onEdit() {}, onCreate() {}, onSelect() {}, execute: async () => { throw new Error('Photo navigation cannot write'); },
    ...extra,
  }));
}
const expectedLink = `href="/painel/midias?imovel=${propertyId}"`;
assert(detail().includes(expectedLink), 'A canonical property opens photo editing with the existing properties UUID');
assert(detail().includes('Melhorar fotos com IA'));
for (const id of [propertyId, `property:${propertyId}`]) {
  assert(detail({ ...property, id, legacy: undefined }).includes(expectedLink), 'A supported canonical id remains usable without legacy metadata');
}
const internalDetail = detail({ ...property, id: 'draft-property-test', legacy: undefined });
assert(!internalDetail.includes('href="/painel/midias'), 'An internal draft id must not claim to reference an existing property');
assert(internalDetail.includes('Salve o cadastro do imóvel'));
const demoDetail = detail(property, { demonstration: true });
assert(demoDetail.includes('href="/modelo-imobiliaria/midias"') && demoDetail.includes('Experimentar edição de fotos'));
assert(!demoDetail.includes('href="/painel/midias'), 'Demo photos never send a fictitious record to a live editing flow');

const brokerMember = state.members.find(member => member.role === 'broker');
const brokerActor = { ...owner, brokerId: brokerMember.id, name: brokerMember.name, role: 'broker' };
const assigned = { ...property, legacy: { ...property.legacy, access: 'assigned', assignedTo: brokerActor.brokerId } };
assert(!detail(assigned, { actor: brokerActor }).includes('Melhorar fotos com IA'), 'Even an assigned broker cannot enter owner-only paid photo tools');
assert(!detail(property, { actor: { ...owner, companyId: 'another-tenant' } }).includes('Melhorar fotos com IA'), 'A foreign company cannot receive a photo editing action');

const nav = navigationHarness(owner, '#properties', { state: photoState });
const banner = find(nav.tree, node => node.props?.['aria-label'] === 'IA para fotos dos imóveis');
assert(banner && find(banner, node => node.type === 'a' && node.props.href === '/painel/midias'), 'The property hub exposes photo editing without hunting in settings');
const card = find(nav.tree, node => node.props?.className === 'recordCard' && node.key === property.id);
assert(card && renderToStaticMarkup(card).includes(expectedLink), 'The property card retains the selected property in its photo link');
const brokerNav = navigationHarness(brokerActor, '#properties', { state: photoState });
assert(!find(brokerNav.tree, node => node.props?.className === 'propertyMediaBanner'), 'The live hub respects owner-only media access');
const demoNav = navigationHarness(owner, '#properties', { state: photoState, mode: 'preview' });
const demoBanner = find(demoNav.tree, node => node.props?.className === 'propertyMediaBanner');
assert(demoBanner && find(demoBanner, node => node.type === 'a' && node.props.href === '/modelo-imobiliaria/midias'));
assert([nav, brokerNav, demoNav].every(harness => harness.requests.every(request => request.method === 'GET')), 'Discovering photo tools must not generate or approve an image');
assert.equal(JSON.stringify(photoState), snapshot, 'Photo entry points preserve property records');

// The public demo and the optional classic catalog use these real components.
const catalogSource = fs.readFileSync(path.join(__dirname, '../app/dashboard-client.tsx'), 'utf8');
const ast = ts.createSourceFile('catalog.tsx', catalogSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const functions = ['Properties', 'PropertyDetail'].map(name => {
  const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert(declaration, `Missing real catalog component ${name}`);
  return declaration.getText(ast);
});
const classic = { exports: {} };
vm.runInNewContext(ts.transpileModule("import {useState,useMemo} from 'react';\n" + functions.join('\n') + '\nexport {Properties,PropertyDetail};', {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText, { module: classic, exports: classic.exports, require, photoStyles: new Proxy({}, { get: (_, key) => String(key) }) });
const catalogProperty = { id: propertyId, title: 'Imóvel fictício', district: 'Centro', purpose: 'Venda', status: 'Disponível', images: [], price: 'R$ 1', meta: 'Teste' };
const catalogProps = { properties: [catalogProperty], search: '', setSearch() {}, add() {}, onOpen() {}, onShare() {}, onPhotos() {} };
const detailProps = { property: catalogProperty, close() {}, share() {}, edit() {}, remove() {} };
for (const [Component, props] of [[classic.exports.Properties, catalogProps], [classic.exports.PropertyDetail, detailProps]]) {
  const render = extra => renderToStaticMarkup(React.createElement(Component, { ...props, ...extra }));
  assert(render({ canImprovePhotos: true }).includes(expectedLink), 'The classic catalog and detail preserve the selected property UUID');
  assert(!render({ canImprovePhotos: false }).includes('href="/painel/midias'), 'The classic view hides owner-only media editing from brokers');
  const demo = render({ publicDemo: true });
  assert(demo.includes('href="/modelo-imobiliaria/midias"') && demo.includes('Experimentar edição de fotos'));
  assert(!demo.includes('href="/painel/midias'), 'The public demonstration cannot enter the live studio');
}
const classicHub = renderToStaticMarkup(React.createElement(classic.exports.Properties, { ...catalogProps, canImprovePhotos: true }));
assert(classicHub.includes('href="/painel/midias"') && classicHub.includes('Gerenciar fotos'), 'Photo AI is discoverable while manual gallery management stays available');
console.log('PASS property photo entry: integrated and classic hub/card/detail; canonical UUID; missing-link guidance; owner and tenant boundaries; explicit demo route; no writes or paid generation.');
