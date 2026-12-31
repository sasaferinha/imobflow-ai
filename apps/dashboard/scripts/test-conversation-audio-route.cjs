// Exercise the authenticated WhatsApp audio endpoint without a network, provider or real records.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const actor = { companyId: id(1), brokerId: id(2), role: 'broker', name: 'Synthetic broker' };
const leadId = id(3), messageId = id(4), conversationId = id(5), body = { leadId, messageId };
const origin = 'https://test.invalid', text = 'Quero comprar uma casa.', suggestion = 'Em qual cidade?';
const prefix = 'Transcrição automática do áudio (confira no original):\n';
let scenario, reads, attempts, replies, snapshots, rateChecks, checks = 0;
const forbidden = [];
function deny(operation) { forbidden.push(operation); throw Error('Unexpected operation'); }
function load(file, deps = {}) {
  const mod = { exports: {} };
  const source = fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(code, { exports: mod.exports, module: mod, Buffer, URL, URLSearchParams, Response, Date,
    require: name => Object.hasOwn(deps, name) ? deps[name] : deny(name), fetch: () => deny('network') });
  return mod.exports;
}
const deps = {
  '@/lib/ai/audio-notice': load('lib/ai/audio-notice.ts'),
  'next/server': { NextResponse: { json: (data, options) => Response.json(data, options) } },
  '@/lib/accounts': { protectedRoute: handler => request => scenario.anonymous
    ? Response.json({ error: 'auth' }, { status: 401 }) : handler(request) },
  '@/lib/tenant-context': { currentAccount: () => actor },
  '@/lib/request-security': {
    hasSameOrigin: request => request.headers.get('origin') === origin,
    hasSafeRequestSize: (request, max) => max === 2048 && Number(request.headers.get('content-length')) <= max,
    consumeRateLimit: async (_request, bucket) => {
      rateChecks++;
      return !scenario.limited && !(scenario.messageLimited && bucket.startsWith('audio:'));
    },
  },
  '@/lib/evolution/server': {
    EvolutionServerError: class extends Error {},
    getEvolutionSnapshot: async () => {
      snapshots++;
      const lead = { id: 'lead:' + leadId, kind: 'leads', data: { purpose: 'Venda' },
        legacy: { id: scenario.badLegacy ? id(9) : leadId, table: 'leads', assignedTo: actor.brokerId } };
      return { actor, state: { companyId: actor.companyId, records: scenario.noLead ? [] : [lead] } };
    },
  },
  '@/lib/evolution/model': {
    CrmError: class extends Error {},
    canAccess: (_state, who, lead, mode) => who.companyId === actor.companyId && lead.id === 'lead:' + leadId &&
      mode === 'write' && !scenario.denied && !(scenario.lostAccess && attempts.length),
  },
  '@/lib/ai/tenant-settings-server': { readTenantAISettings: async company =>
    ({ brokerAssistantEnabled: company === actor.companyId && !scenario.disabled }) },
  '@/lib/supabase': { supabaseRequest: async (route, options = {}) => {
    const [table, query] = route.split('?'), params = new URLSearchParams(query);
    if ((options.method || 'GET') !== 'GET' || !['messages','conversations'].includes(table)) return deny('write or send');
    reads.push({ table, params });
    if (scenario.dbError) throw Error('synthetic-private-diagnostic');
    const channel = scenario.channel || (scenario.switched && attempts.length ? 'instagram' : 'whatsapp');
    const row = table === 'messages'
      ? { id: messageId, company_id: actor.companyId, conversation_id: conversationId,
          direction: scenario.outgoing ? 'outgoing' : 'incoming', sender_type: 'client',
          content: scenario.cached ? prefix + text : scenario.plain ? 'Oi' : 'Áudio recebido',
          media_urls: ['whatsapp-media/' + actor.companyId + '/' + id(6) + '.ogg'] }
      : { id: conversationId, company_id: actor.companyId, lead_id: scenario.otherLead ? id(9) : leadId,
          channel, assigned_broker_id: scenario.otherBroker || (scenario.reassigned && attempts.length) ? id(9) : actor.brokerId,
          assigned_to: actor.name };
    for (const [key, value] of params) {
      if (key in row && value.startsWith('eq.') && value.slice(3) !== row[key]) return [];
    }
    return [row];
  } },
  '@/lib/ai/audio-transcription': {
    audioNeedsTranscription: value => value === 'Áudio recebido',
    audioTranscriptText: value => value.startsWith(prefix) ? value.slice(prefix.length) : null,
    transcribeConversationAudio: async request => {
      attempts.push(request);
      if (scenario.failure) { request.onFailure(scenario.failure); return null; }
      return text;
    },
  },
  '@/lib/ai/audio-reply': { audioReply: (value, settings) => { replies.push({ value, settings }); return suggestion; } },
};
const route = load('app/api/conversations/audio/route.ts', deps);

async function check(label, options, status, expectedCalls = 0) {
  scenario = options;
  reads = []; attempts = []; replies = []; snapshots = 0; rateChecks = 0;
  const headers = { 'content-type': 'application/json', origin, ...options.headers };
  if (options.noOrigin) delete headers.origin;
  const request = new Request(origin + '/api/conversations/audio', { method: 'POST', headers,
    body: options.raw ?? JSON.stringify(options.body ?? body) });
  request.nextUrl = new URL(request.url);
  const response = await route.POST(request);
  assert.deepEqual(forbidden, [], label);
  assert.equal(response.status, status, label);
  if (!options.anonymous) assert.match(response.headers.get('cache-control'), /private, no-store/);
  const data = await response.json();
  assert.equal(attempts.length, expectedCalls, label);
  for (const call of attempts) {
    assert.equal(call.companyId, actor.companyId);
    assert.equal(call.conversationId, conversationId);
    assert.equal(call.messageId, messageId);
    assert.ok(Number.isFinite(call.deadline));
    assert.equal(typeof call.onFailure, 'function');
  }
  for (const { table, params } of reads) {
    assert.equal(params.get('company_id'), 'eq.' + actor.companyId, label);
    assert.equal(params.get('id'), 'eq.' + (table === 'messages' ? messageId : conversationId), label);
    if (table === 'conversations') assert.equal(params.get('lead_id'), 'eq.' + leadId, label);
  }
  if (response.ok) {
    assert.deepEqual(data, { transcript: text, suggestion }, label);
    assert.ok(snapshots >= (options.cached ? 1 : 2));
    assert.equal(rateChecks, options.cached ? 2 : 3);
    assert.ok(reads.some(r => r.table === 'messages') && reads.some(r => r.table === 'conversations'));
    assert.equal(replies.length, 1);
    assert.equal(replies[0].value, text);
    assert.equal(replies[0].settings.brokerAssistantEnabled, true);
  } else {
    assert.equal(typeof data.error, 'string');
    if (options.failure) assert.equal(data.reason, options.failure);
    if (options.failure === 'quota') assert.match(data.error, /cota/i);
    assert.equal(replies.length, 0, label);
    assert.ok(!JSON.stringify(data).includes(text) && !JSON.stringify(data).includes(suggestion), label);
    assert.doesNotMatch(JSON.stringify(data), /synthetic-private|whatsapp-media|00000000-0000-4000|Bearer |Synthetic broker/i);
  }
  checks++;
}
(async () => {
  await check('session', { anonymous: true }, 401);
  await check('missing origin', { noOrigin: true }, 403);
  await check('foreign origin', { headers: { origin: 'https://other.invalid' } }, 403);
  await check('declared size', { headers: { 'content-length': '2049' } }, 413);
  await check('actual byte size', { raw: JSON.stringify(body) + ' '.repeat(2049) }, 413);
  await check('invalid JSON', { raw: '{' }, 400);
  for (const invalid of [[], {}, { leadId }, { messageId }, { ...body, leadId: 'x' }, { ...body, messageId: 'x' },
    { ...body, companyId: id(9) }, { ...body, conversationId }, { ...body, transcript: 'forged' }]) {
    await check('invalid fields', { body: invalid }, 400);
  }
  for (const key of ['denied','badLegacy','noLead','disabled']) await check(key, { [key]: true }, 403);
  await check('rate limit', { limited: true }, 429);
  await check('per message limit', { messageLimited: true }, 429);
  for (const key of ['otherLead','otherBroker']) await check(key, { [key]: true }, 403);
  await check('outgoing', { outgoing: true }, 404);
  await check('plain text', { plain: true }, 422);
  for (const channel of ['instagram','facebook']) await check(channel, { channel }, 403);
  await check('success', {}, 200, 1);
  await check('cache', { cached: true }, 200);
  await check('restricted cache', { cached: true, otherBroker: true }, 403);
  for (const [failure, status] of Object.entries({ quota: 503, auth: 503, expired: 410, conflict: 409, timeout: 504, rate_limit: 429 })) {
    await check(failure, { failure }, status, 1);
  }
  await check('lost portfolio', { lostAccess: true }, 403, 1);
  await check('channel changed', { switched: true }, 403, 1);
  await check('new assignee', { reassigned: true }, 403, 1);
  await check('safe database error', { dbError: true }, 503);
  console.log('PASS WhatsApp audio route: %d offline checks, selected message only and no sends.', checks);
})().catch(error => { console.error(error); process.exitCode = 1; });
