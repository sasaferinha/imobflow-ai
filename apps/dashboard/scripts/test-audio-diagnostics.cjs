// Offline contract tests. Real transcription code, synthetic bytes, fake storage and HTTP.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');
const root = path.resolve(__dirname, '..'), id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function load(file, deps, globals) {
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { module, exports: module.exports, require: name => name in deps ? deps[name] : require(name), Buffer, ArrayBuffer, Uint8Array, FormData, Blob, URL, Response, AbortSignal, Date, console, ...globals });
  return module.exports;
}
(async () => {
  const env = { OPENAI_API_KEY: 'synthetic-secret' };
  const bytes = new ArrayBuffer(17259);
  new Uint8Array(bytes).set(Buffer.from('OggS'));
  const original = 'Áudio recebido', transcript = 'synthetic-private-transcript';
  const row = { id: id(3), company_id: id(1), conversation_id: id(2), direction: 'incoming', content: original,
    media_urls: ['whatsapp-media/' + id(1) + '/' + id(4) + '.ogg'] };
  const calls = [], writes = [], diagnostics = [], logs = [];
  const onFailure = (...args) => diagnostics.push(args);
  const input = { companyId: id(1), conversationId: id(2), messageId: id(3), onFailure };
  let provider, readError, save = true, mediaReads = 0;
  const media = load('lib/whatsapp-media.ts', { './supabase': {} }, {
    process: { env: {} }, fetch: async () => assert.fail('Unexpected media request'),
  });
  const audio = load('lib/ai/audio-transcription.ts', {
    '../supabase': { supabaseServiceRequest: async (url, options = {}) => {
      if (options.method !== 'PATCH') return [row];
      writes.push({ url, content: options.body.content });
      return save ? [{ id: id(3) }] : [];
    } },
    '../whatsapp-media': { ...media, readStoredWhatsAppImage: async () => {
      mediaReads++;
      if (readError) throw readError;
      return { bytes, contentType: 'audio/ogg' };
    } },
  }, {
    process: { env }, DOMException,
    console: Object.fromEntries(['error','warn','info','log','debug'].map(name => [name, (...args) => logs.push(args)])),
    fetch: async (_url, options) => { calls.push(options.body); return provider(); },
  });
  const conversation = () => audio.transcribeConversationAudio(input);
  const direct = (type = 'audio/ogg') => audio.transcribeAudio(bytes, type, 12000, onFailure);
  let checked = 0;
  async function failure(expected, action = conversation) {
    const result = await action();
    assert.ok(result === null, expected + ' should return null');
    const reports = diagnostics.splice(0);
    assert.ok(reports.length === 1 && reports[0].length === 1 && reports[0][0] === expected,
      'Expected a single safe reason: ' + expected);
    checked++;
  }
  for (const [status, code, expected] of [
    [429, 'insufficient_quota', 'quota'], [429, 'rate_limit_exceeded', 'rate_limit'],
    [401, 'invalid_api_key', 'auth'], [404, 'model_not_found', 'model'], [503, 'synthetic-private-code', 'provider'],
  ]) {
    provider = () => Response.json({ error: { code, message: 'synthetic-private-name synthetic-secret' } }, { status });
    await failure(expected, direct);
    await failure(expected);
  }
  provider = () => { throw new DOMException('synthetic-private-timeout', 'TimeoutError'); };
  await failure('timeout');
  provider = () => Response.json({ text: '   ' });
  await failure('malformed');
  provider = () => Response.json({ text: 'x'.repeat(6001) });
  await failure('malformed');
  const count = calls.length;
  await failure('format', () => direct('audio/amr'));
  await failure('timeout', () => audio.transcribeConversationAudio({ ...input, deadline: Date.now() }));
  readError = new Error('synthetic-private-read');
  await failure('media');
  readError = new Error('Foto expirada.');
  await failure('expired');
  readError = undefined;
  assert.equal(calls.length, count, 'Local errors do not invoke the provider');
  assert.equal(writes.length, 0, 'A failed transcription must leave the message untouched');

  provider = () => Response.json({ text: transcript });
  save = false;
  await failure('conflict');
  assert.equal(writes.length, 1);
  assert.ok(writes[0].url.includes('content=eq.' + encodeURIComponent(original)));
  save = true;
  assert.ok(await conversation() === transcript);
  assert.equal(writes.length, 2);
  assert.equal(calls.at(-1).get('file').size, 17259);
  assert.equal(calls.at(-1).get('file').name, 'audio.ogg');
  assert.equal(diagnostics.length, 0);

  const before = [calls.length, mediaReads, writes.length];
  delete env.OPENAI_API_KEY;
  await failure('missing_key');
  row.content = writes.at(-1).content;
  assert.ok(await conversation() === transcript, 'Saved transcript works without a provider key');
  assert.equal(diagnostics.length, 0);
  assert.deepEqual([calls.length, mediaReads, writes.length], before, 'Cache and missing key neither download nor send');
  assert.ok(!/synthetic-|whatsapp-media|00000000-0000-4000|Áudio recebido|Bearer /i.test(require('node:util').inspect(logs, { depth: null })), 'Private data logged');
  console.log('PASS audio diagnostics: %d failure checks, successful save, keyless cache and safe logs.', checked);
})().catch(error => { console.error(error instanceof assert.AssertionError ? error.message : 'Audio diagnostics failed.'); process.exitCode = 1; });
