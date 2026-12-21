// Real Next.js requests, route and origin/size checks. No network or customer records.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { NextRequest } = require('next/server');

const url = 'https://imobflow.example.test/api/integrations/muse/mcp';
const key = 'imob_muse_' + 'a'.repeat(64);
const agendaKey = 'imob_muse_' + 'c'.repeat(64);
const catalogKey = 'imob_muse_catalog_' + 'e'.repeat(64);
const tokenHash = value => crypto.createHash('sha256').update(value).digest('hex');
const account = { companyId: 'pilot', brokerId: 'broker' };
const env = { MUSE_ENABLED: 'true' };
const calls = [];
let ipAllowed = true, brokerAllowed = true, failure;
class CrmError extends Error {}

function load(file, imports) {
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(code, {
    module: mod, exports: mod.exports, Buffer, Request, Response, Headers, TextDecoder, URL, process: { env },
    require(name) {
      if (!Object.hasOwn(imports, name)) throw new Error('Unexpected dependency ' + name);
      return imports[name];
    },
  }, { filename: file });
  return mod.exports;
}

const route = load('app/api/integrations/muse/mcp/route.ts', {
  'next/server': require('next/server'),
  '@/lib/accounts': { tokenHash },
  '@/lib/evolution/model': { CrmError },
  '@/lib/request-security': load('lib/request-security.ts', {
    'node:crypto': crypto, './supabase': { supabaseRequest: async () => ipAllowed },
  }),
  '@/lib/muse/access': {
    authenticateMuse: async token => token === key ? { account, scope: 'read' }
      : token === catalogKey ? { account, scope: 'read', catalog: true }
      : token === agendaKey ? { account, scope: 'agenda' } : null,
    allowMuseTool: async actor => actor.brokerId === account.brokerId && brokerAllowed,
  },
  '@/lib/muse/tools': {
    listMuseTools: (scope, catalog) => [
      { name: scope === 'read' ? 'consultar_agenda' : 'confirmar_retorno' },
      ...(catalog ? [{ name: 'buscar_imoveis' }, { name: 'consultar_ficha' }] : []),
    ],
    async callMuseTool(grant, name, args) {
      calls.push({ grant, name, args });
      if (failure) throw failure;
      return { total: 0, itens: [] };
    },
  },
});

const rpc = (method, params = {}) => ({ jsonrpc: '2.0', id: 0, method, params });
const call = rpc('tools/call', { name: 'consultar_agenda', arguments: { de: 'amanhã' } });
const confirm = rpc('tools/call', {
  name: 'confirmar_retorno', arguments: { confirmado: true, confirmacao: crypto.randomUUID() },
});
const writer = { authorization: 'Bearer ' + agendaKey };
const modern = '2026-07-28';
const clientInfo = { name: 'test', version: '1.0.0' };
const meta = {
  'io.modelcontextprotocol/protocolVersion': modern,
  'io.modelcontextprotocol/clientInfo': clientInfo,
  'io.modelcontextprotocol/clientCapabilities': {},
};

async function post(body, status, extra = {}, query = '') {
  const headers = new Headers({
    'content-type': 'application/json', accept: 'application/json, text/event-stream',
    authorization: 'Bearer ' + key, ...extra,
  });
  if (!headers.get('authorization')) headers.delete('authorization');
  const response = await route.POST(new NextRequest(url + query, {
    method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body),
  }));
  const raw = await response.text();
  assert.doesNotMatch(raw, /imob_muse_|private-database-detail/i);
  assert.equal(response.status, status, raw);
  assert.match(response.headers.get('cache-control') || '', /no-store/);
  if (status === 401) assert.match(response.headers.get('www-authenticate') || '', /^Bearer/i);
  if (status === 202) assert.equal(raw, '');
  if (status !== 200 && !raw) return;
  const result = JSON.parse(raw);
  if (status === 200) {
    assert.equal(result.jsonrpc, '2.0');
    assert.equal(result.id, body.id);
  }
  return result;
}

async function run() {
  const get = await route.GET(new NextRequest(url));
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  env.MUSE_ENABLED = 'false';
  await post(call, 404);
  env.MUSE_ENABLED = 'true';
  await post(call, 401, { authorization: '', cookie: 'panel=fixture' });
  await post(call, 401, { authorization: 'Bearer imob_muse_' + 'b'.repeat(64) });
  await post(call, 400, {}, '?token=' + key);
  await post(call, 403, { origin: 'https://imobflow.example.test.other.example' });
  await post(call, 415, { 'content-type': 'text/plain' });
  await post(call, 413, { 'content-length': '16385' });
  await post(rpc('tools/call', { ...call.params, padding: 'Á'.repeat(8192) }), 413);
  assert.equal((await post('{', 400)).error.code, -32700);
  assert.equal((await post([call], 400)).error.code, -32600);
  assert.equal((await post({ ...call, id: null }, 400)).error.code, -32600);
  ipAllowed = false;
  await post(call, 429);
  ipAllowed = true;
  brokerAllowed = false;
  await post(call, 429);
  brokerAllowed = true;

  const legacy = await post(rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo }), 200);
  assert.equal(legacy.result.protocolVersion, '2025-11-25');
  assert.ok(legacy.result.capabilities.tools);
  await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, 202);
  await post({ ...confirm, id: undefined }, 202, writer);
  assert.equal((await post(confirm, 200)).error.code, -32602, 'read keys cannot invoke a write tool directly');
  const tools = await post(rpc('tools/list'), 200);
  assert.deepEqual(tools.result.tools.map(tool => tool.name), ['consultar_agenda']);
  const catalogAuth = { authorization: 'Bearer ' + catalogKey };
  const opted = await post(rpc('tools/list'), 200, catalogAuth);
  assert.deepEqual(opted.result.tools.map(tool => tool.name), ['consultar_agenda', 'buscar_imoveis', 'consultar_ficha']);
  const inventory = rpc('tools/call', { name: 'buscar_imoveis', arguments: { precoMax: 200000 } });
  assert.equal((await post(inventory, 200)).error.code, -32602);
  assert.equal((await post(rpc('tools/call', { name: 'consultar_ficha', catalog: true }), 200, writer)).error.code, -32602);
  assert.equal((await post(confirm, 200, catalogAuth)).error.code, -32602);
  await post(inventory, 401, { authorization: 'Bearer ' + key.replace('imob_muse_', 'imob_muse_catalog_') });

  const headers = { 'MCP-Protocol-Version': modern, 'Mcp-Method': 'server/discover' };
  const discovery = await post(rpc('server/discover', { _meta: meta }), 200, headers);
  assert.ok(discovery.result.supportedVersions.includes(modern));
  assert.equal(discovery.result.resultType, 'complete');
  assert.ok(discovery.result._meta['io.modelcontextprotocol/serverInfo'].name);
  const currentCall = rpc('tools/call', { ...call.params, _meta: meta });
  const currentHeaders = { ...headers, 'Mcp-Method': 'tools/call', 'Mcp-Name': call.params.name };
  assert.equal((await post(call, 400, currentHeaders)).error.code, -32020);
  assert.equal((await post(call, 400, { 'MCP-Protocol-Version': '2000-01-01' })).error.code, -32022);
  assert.equal((await post(rpc('other', { _meta: meta }), 404, { ...headers, 'Mcp-Method': 'other' })).error.code, -32601);
  assert.equal((await post(currentCall, 400, headers)).error.code, -32020);
  assert.equal((await post(currentCall, 400, { ...currentHeaders, 'Mcp-Name': 'confirmar_retorno' })).error.code, -32020);
  assert.equal(calls.length, 0, 'failed requests and notifications must never dispatch tools');

  const result = (await post(currentCall, 200, currentHeaders)).result;
  assert.equal(result.resultType, 'complete');
  assert.equal(result.isError, false);
  assert.deepEqual(result.structuredContent, { total: 0, itens: [] });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{
    grant: { account, scope: 'read', tokenHash: tokenHash(key) }, name: call.params.name, args: call.params.arguments,
  }]);
  assert.equal((await post(inventory, 200, catalogAuth)).result.isError, false);
  assert.equal(calls.at(-1).grant.catalog, true);
  assert.equal(calls.at(-1).grant.tokenHash, tokenHash(catalogKey));
  failure = new CrmError('Data inválida');
  const invalid = (await post(call, 200)).result;
  assert.equal(invalid.isError, true);
  assert.match(invalid.content[0].text, /Data inválida/);
  failure = new Error('private-database-detail ' + key);
  assert.equal((await post(call, 200)).result.isError, true);
  const unknown = (await post(confirm, 200, writer)).result;
  assert.equal(unknown.isError, true);
  assert.match(unknown.content[0].text, /consultar_retorno/);
  console.log('Muse MCP passed: bearer access, limits, legacy and modern discovery, dispatch and error privacy.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
