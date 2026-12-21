// Exercise the actual panel component with an in-memory clipboard and scripted responses.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

const source = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../app/evolution/muse-connection.tsx'), 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];
const text = node => Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children)
  : typeof node === 'string' || typeof node === 'number' ? String(node) : '';

function mount(...responses) {
  const slots = [], effects = [], calls = [], clipboard = [];
  let index, tree;
  const hooks = {
    useState(initial) {
      const i = index++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], fn => { slots[i] = typeof fn === 'function' ? fn(slots[i]) : fn; }];
    },
    useRef(initial) { return slots[index++] ??= { current: initial }; },
    useEffect(fn, deps) {
      const i = index++;
      if (!slots[i] || deps.some((value, j) => slots[i].deps[j] !== value)) {
        effects.push(() => {
          slots[i]?.cleanup?.();
          slots[i] = { deps, cleanup: fn() };
        });
      }
    },
  };
  const mod = { exports: {} };
  vm.runInNewContext(source, {
    module: mod, exports: mod.exports, AbortController, URL, setTimeout, clearTimeout,
    window: { location: { origin: 'https://pilot.example.test' } },
    navigator: { clipboard: { writeText: async value => { clipboard.push(value); } } },
    async fetch(url, options) {
      calls.push({ url, ...options });
      const response = responses.shift();
      if (response instanceof Error) throw response;
      return response;
    },
    require(name) {
      if (name === 'react') return hooks;
      if (name === 'react/jsx-runtime') return require(name);
      if (name.endsWith('.css')) return { default: {} };
      throw new Error('Unexpected import ' + name);
    },
  });
  function render() {
    index = 0;
    tree = mod.exports.default();
    effects.splice(0).forEach(effect => effect());
  }
  const button = label => nodes(tree).find(node => node.type === 'button' && text(node) === label);
  render();
  return {
    calls, clipboard, button, render,
    get tree() { return tree; },
    radio: scope => nodes(tree).find(node => node.type === 'input' && node.props.value === scope),
    catalog: () => nodes(tree).find(node => node.type === 'input' && node.props.name === 'muse-catalog'),
    click(label) {
      const action = button(label);
      assert.ok(action && !action.props.disabled, 'Expected enabled button ' + label);
      action.props.onClick();
      render();
    },
    async settle() { await new Promise(resolve => setImmediate(resolve)); render(); },
    unmount() { slots.forEach(slot => slot?.cleanup?.()); },
  };
}

const empty = () => Response.json({ enabled: true, connection: null });
const active = (scope, token) => Response.json({
  enabled: true, connection: { scope, expiresAt: '2030-06-01T15:30:00Z' }, token,
});
const key = 'imob_muse_' + 'a'.repeat(64);
const replacement = 'imob_muse_' + 'b'.repeat(64);
const catalogKey = 'imob_muse_catalog_' + 'c'.repeat(64);
const operations = h => h.calls.map(call => call.body ? JSON.parse(call.body) : 'GET');
const hidden = h => assert.doesNotMatch(JSON.stringify(h.tree), /imob_muse_/, 'hidden keys must not be in the rendered tree');

async function run() {
  const h = mount(empty(), active('read', key), active('agenda', replacement), empty());
  await h.settle();
  assert.equal(h.radio('read').props.checked, true);
  assert.equal(h.radio('agenda').props.checked, false);
  assert.equal(h.catalog().props.checked, false);
  assert.equal(h.catalog().props.type, 'checkbox');
  assert.match(text(h.tree), /estoque compartilhado.*preferências, orçamento/);
  assert.deepEqual(operations(h), ['GET']);
  const issue = h.button('Criar chave pessoal').props.onClick;
  issue(); issue(); h.render();
  assert.equal(h.button('Aguarde…').props.disabled, true);
  await h.settle();
  assert.deepEqual(operations(h), ['GET', { action: 'issue', scope: 'read' }]);
  hidden(h);
  assert.equal(h.clipboard.length, 0, 'creation must not copy secrets automatically');
  h.click('Copiar pedido para o Muse');
  await h.settle();
  const [prompt] = h.clipboard;
  assert.ok(prompt.includes('https://pilot.example.test/api/integrations/muse/mcp'));
  assert.match(prompt, /cofre de credenciais/);
  assert.match(prompt, /confirmação explícita/);
  assert.doesNotMatch(prompt, /imob_muse_/);
  h.click('Mostrar chave');
  assert.ok(text(h.tree).includes(key));
  h.click('Ocultar chave');
  hidden(h);
  h.click('Copiar chave');
  await h.settle();
  assert.deepEqual(h.clipboard, [prompt, key]);
  h.click('Já guardei');
  assert.equal(h.button('Copiar chave'), undefined);

  h.click('Trocar chave ou permissão');
  assert.match(text(h.tree), /invalida a chave atual/);
  h.radio('agenda').props.onChange();
  h.render();
  assert.equal(h.calls.length, 2, 'selecting a new permission cannot rotate the key');
  h.click('Substituir chave');
  await h.settle();
  hidden(h);
  assert.match(text(h.tree), /Consultar e salvar retornos/);
  h.click('Copiar chave');
  await h.settle();
  assert.equal(h.clipboard.at(-1), replacement);
  h.click('Revogar acesso');
  assert.match(text(h.tree), /tarefas continuam na agenda/);
  h.click('Cancelar');
  assert.equal(h.calls.length, 3);
  h.click('Revogar acesso');
  h.click('Confirmar revogação');
  await h.settle();
  assert.match(text(h.tree), /Acesso revogado/);
  assert.equal(h.radio('read').props.checked, true);
  hidden(h);
  assert.deepEqual(operations(h), ['GET', { action: 'issue', scope: 'read' }, { action: 'issue', scope: 'agenda' }, { action: 'revoke' }]);
  for (const req of h.calls) {
    assert.equal(req.url, '/api/integrations/muse/connection');
    assert.equal(req.credentials, 'same-origin');
    assert.equal(req.cache, 'no-store');
    assert.equal(req.redirect, 'error');
    assert.equal(req.method || 'GET', req.body ? 'POST' : 'GET');
  }
  h.unmount();

  const opt = mount(empty(), active('read', catalogKey), active('read', replacement));
  await opt.settle();
  opt.catalog().props.onChange({ currentTarget: { checked: true } });
  opt.render();
  assert.equal(opt.catalog().props.checked, true);
  assert.deepEqual(operations(opt), ['GET']);
  opt.click('Criar chave pessoal');
  await opt.settle();
  hidden(opt);
  assert.deepEqual(operations(opt), ['GET', { action: 'issue', scope: 'read', catalog: true }]);
  assert.match(text(opt.tree), /Chave criada com acesso ao estoque/);
  opt.click('Copiar chave');
  await opt.settle();
  assert.deepEqual(opt.clipboard, [catalogKey]);
  opt.click('Trocar chave ou permissão');
  assert.equal(opt.catalog().props.checked, false, 'every rotation needs a fresh opt-in');
  opt.catalog().props.onChange({ currentTarget: { checked: true } });
  opt.render();
  opt.click('Cancelar');
  opt.click('Trocar chave ou permissão');
  assert.equal(opt.catalog().props.checked, false, 'cancelled consent must not carry over');
  opt.click('Substituir chave');
  await opt.settle();
  assert.deepEqual(operations(opt).at(-1), { action: 'issue', scope: 'read' });
  assert.match(text(opt.tree), /Chave criada sem acesso ao estoque/);
  opt.unmount();

  const mismatch = mount(empty(), active('read', catalogKey));
  await mismatch.settle();
  mismatch.click('Criar chave pessoal');
  await mismatch.settle();
  hidden(mismatch);
  assert.match(text(mismatch.tree), /Não foi possível confirmar a alteração/);
  assert.equal(mismatch.button('Copiar chave'), undefined);
  mismatch.unmount();

  // A lost response may have created a key. Only re-read its status, never repeat the write.
  const retry = mount(empty(), new Error('offline'), new Response(null, { status: 503 }), active('read', key));
  await retry.settle();
  retry.click('Criar chave pessoal');
  await retry.settle();
  assert.match(text(retry.tree), /Não foi possível confirmar a alteração/);
  retry.click('Consultar acesso');
  await retry.settle();
  assert.match(text(retry.tree), /Não foi possível consultar/);
  assert.equal(retry.button('Criar chave pessoal'), undefined);
  retry.click('Consultar acesso');
  await retry.settle();
  assert.deepEqual(operations(retry), ['GET', { action: 'issue', scope: 'read' }, 'GET', 'GET']);
  assert.ok(retry.button('Revogar acesso'));
  assert.equal(retry.button('Mostrar chave'), undefined, 'a status response must never restore a secret');
  hidden(retry);
  retry.unmount();
  const check = mount(active('read'), Response.json({ enabled: true, connection: {
    scope: 'read', expiresAt: '2030-06-01T15:30:00Z', firstQueryAt: '2030-05-02T15:30:00Z',
  } }));
  await check.settle();
  assert.match(text(check.tree), /Aguardando a primeira consulta/);
  check.click('Verificar conexão');
  await check.settle();
  assert.match(text(check.tree), /Primeira consulta com esta chave/);
  assert.deepEqual(operations(check), ['GET', 'GET']);
  check.unmount();
  console.log('Muse UI passed: read default, key privacy, rotation, revocation and recovery after uncertain writes.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
