import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as ai from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import * as zod from 'zod';
import { loadTs } from './helpers/load-ts.mjs';

const principal = { identity: { id: '00000000-0000-4000-8000-000000000001', email: 'provider-fixture@example.invalid' }, hotelId: '00000000-0000-4000-8000-000000000002', profile: { role: 'system_admin', active: true } };
const catalog = loadTs('src/lib/server/ask-cmpri-native-catalog.ts', {
  'server-only': {}, '@/lib/ai/cmpri-operation-guidance': loadTs('src/lib/ai/cmpri-operation-guidance.ts'),
});
const nativeQuery = loadTs('src/lib/ask-cmpri/native-query.ts', { '@/lib/loyalty-tier': loadTs('src/lib/loyalty-tier.ts') }, { Error });
const nativeContext = loadTs('src/lib/ask-cmpri/native-context.ts');
const answer = { title: 'Provider boundary', summary: 'The recorded provider response was parsed.', itemIds: [], format: 'default' };
const providerResponse = parts => {
  const call = parts.find(part => part.functionCall)?.functionCall;
  return Response.json({
    id: 'fixture-response', created: 1, model: 'workers-fixture',
    choices: [{ index: 0, finish_reason: call ? 'tool_calls' : 'stop', message: {
      role: 'assistant', content: parts.find(part => part.text)?.text ?? null,
      ...(call ? { tool_calls: [{ id: 'fixture-call-' + call.name, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : {}),
    } }],
    usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
  });
};
function fixture(respond = () => providerResponse([{ text: JSON.stringify(answer) }])) {
  const requests = [], nativeCalls = [];
  const unexpected = () => { throw new Error('Unexpected native edge'); };
  const dependencies = {
    'server-only': {}, 'node:crypto': { createHash }, ai, zod,
    './ask-cmpri-provider': loadTs('src/lib/server/ask-cmpri-provider.ts', {
      'server-only': {},
      './cloudflare-ai': {
        PRIORITY_MODEL: '@cf/zai-org/glm-4.7-flash',
        cloudflareConfig: () => ({ apiKey: 'not-a-real-provider-key', baseURL: 'https://fixture.invalid/ai' }),
      },
      '@ai-sdk/openai-compatible': { createOpenAICompatible: options => createOpenAICompatible({ ...options, fetch: async (url, init) => {
        const call = { url: String(url), body: JSON.parse(init.body), headers: new Headers(init.headers) };
        requests.push(call);
        return respond(call, requests.length);
      } }) },
    }),
    './cloudflare-ai': { TROUBLESHOOT_MODEL: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' },
    '@/lib/ask-cmpri/native-query': nativeQuery,
    '@/lib/ask-cmpri/native-context': nativeContext,
    './ask-cmpri-native-catalog': catalog,
    './ask-cmpri-native': {
      askNativeScreen: () => '/engineering',
      beginAskNativeChange: unexpected,
      nativeReadItem: (source, id) => ({ id, title: source.source, source: source.source, sourceType: 'local', record: { kind: 'module', id: source.screen, label: 'Open source' } }),
      runAskNativeRequest: async (_request, call) => {
        nativeCalls.push(call);
        return { operation: call.operation, ok: true, status: 200, screen: '/engineering', source: 'CMPRI · fixture', data: { rooms: [{ number: '201', guest_name: 'Fixture Guest', bonvoy_tier: 'Gold' }] } };
      },
    },
    './ask-cmpri-pm': { readAskPm: unexpected },
    './ask-cmpri-model': { askWorkersConfig: () => 'not-a-real-provider-key', publicAskQuery: unexpected, searchPublicAsk: unexpected },
    './ask-cmpri-public-search': { searchAskVendorDocuments: unexpected },
    './ask-cmpri-public-document': { askPublicDocumentUrl: value => new URL(value) },
    './ask-cmpri-vendor-document': { loadAskVendorAsset: unexpected, prepareAskVendorDocument: unexpected, readAskVendorEvidence: unexpected, reviewAskVendorDocument: unexpected },
  };
  const fileName = 'src/lib/server/ask-cmpri-native-agent.ts', exports = {};
  const compiled = ts.transpileModule(readFileSync(fileName, 'utf8'), { fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  vm.runInNewContext(compiled.outputText, { exports, Buffer, console, Date, Intl, Error, URL, AbortSignal, structuredClone, process: { env: {} }, require(name) {
    assert.ok(name in dependencies, `Unexpected agent import: ${name}`);
    return dependencies[name];
  } });
  const run = (question = 'Which rooms have Gold Bonvoy guests?', previous) => exports.runNativeAsk({
    request: new Request('https://cmpri.invalid/api/ask-cmpri'), auth: { ok: true, mcp: false, principal }, question,
    language: 'en', chief: true, previous, signal: new AbortController().signal,
  });
  return { run, requests, nativeCalls };
}

test('the Workers AI-compatible provider serializes native tools and the structured answer', async () => {
  const h = fixture();
  assert.equal((await h.run()).summary, answer.summary);
  assert.equal(h.requests.length, 1);
  assert.equal(h.nativeCalls.length, 0);
  const { url, body, headers } = h.requests[0];
  assert.match(url, /chat\/completions$/);
  assert.equal(body.model, '@cf/zai-org/glm-4.7-flash');
  assert.equal(body.response_format, undefined);
  assert.match(body.messages[0].content, /return only a JSON object matching this schema/);
  assert.match(body.messages[0].content, /"itemIds"/);
  const declarations = body.tools.map(tool => tool.function);
  assert.ok(declarations.length >= 14);
  assert.ok(declarations.every(tool => tool.parameters.type === 'object'));
  assert.ok(declarations.some(tool => tool.name === 'readCmpri'));
  assert.ok(declarations.some(tool => tool.name === 'proposeChange'));
  assert.equal(headers.get('authorization'), 'Bearer not-a-real-provider-key');
});

test('a clarification stops the tool loop and preserves the request for the user’s next turn', async () => {
  const request = 'Show me the open work orders for that room.';
  const question = 'Which room should I use?';
  const h = fixture((_call, count) => {
    if (count === 1) return providerResponse([{ functionCall: { name: 'askClarification', args: { question } } }]);
    if (count === 2) return providerResponse([{ functionCall: { name: 'readCmpri', args: { operation: 'room_operations.read' } } }]);
    return providerResponse([{ text: JSON.stringify(answer) }]);
  });
  const pending = await h.run(request);
  assert.equal(pending.question, question);
  assert.equal(pending.summary, question);
  assert.equal(pending.proposal, undefined);
  assert.equal(pending.downloads, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(pending.context.native.clarification)), { request, question });
  assert.equal(h.requests.length, 1);
  assert.equal(h.nativeCalls.length, 0);

  const answered = await h.run('Room 201.', pending.context);
  assert.equal(h.requests.length, 3);
  assert.equal(h.nativeCalls.length, 1);
  assert.equal(answered.context.native.clarification, undefined);
  const resumeMessage = JSON.parse(h.requests[1].body.messages.find(message => message.role === 'user').content);
  assert.equal(resumeMessage.question, 'Room 201.');
  assert.deepEqual(resumeMessage.previous.native.clarification, { request, question });
});

test('provider HTTP 400 is surfaced without retrying or reading native data', async () => {
  const responseBody = JSON.stringify({ errors: [{ code: 5006, message: 'Invalid request' }], success: false });
  const h = fixture(() => new Response(responseBody, { status: 400, headers: { 'content-type': 'application/json' } }));
  await assert.rejects(h.run(), { statusCode: 400, isRetryable: false, responseBody });
  assert.equal(h.requests.length, 1);
  assert.equal(h.nativeCalls.length, 0);
});

test('the fallback quota error stops the request and each request starts with the primary', async () => {
  const h = fixture((_request, count) => {
    const status = count % 2 ? 503 : 429;
    return Response.json({ error: { code: status, message: 'Fixture provider rejection' } }, { status });
  });
  for (let count = 0; count < 2; count++) await assert.rejects(h.run(), { statusCode: 429 });
  assert.deepEqual(h.requests.map(({ body }) => body.model), [
    '@cf/zai-org/glm-4.7-flash', '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    '@cf/zai-org/glm-4.7-flash', '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  ]);
  assert.equal(h.nativeCalls.length, 0);
});

test('model fallback does not replay a request after a tool runs', async () => {
  const h = fixture((_request, count) => count === 1
    ? providerResponse([{ functionCall: { name: 'readCmpri', args: { operation: 'room_operations.read' } } }])
    : Response.json({ error: { code: 503, status: 'UNAVAILABLE', message: 'Model unavailable' } }, { status: 503 }));
  const result = await h.run();
  assert.match(result.summary, /stopped before the full request/);
  assert.equal(h.requests.length, 2);
  assert.equal(h.nativeCalls.length, 1);
  assert.equal(h.requests[0].url, h.requests[1].url);
});

test('real tool-loop and Workers AI response serialization discover, describe, read and query native data', async () => {
  const steps = [
    ['discoverOperations', { query: 'room' }],
    ['describeOperation', { operation: 'room_operations.read' }],
    ['readCmpri', { operation: 'room_operations.read' }],
    ['querySnapshot', { snapshotId: 'snapshot:1', path: 'rooms', filters: [{ path: 'bonvoy_tier', operator: 'eq', valueJson: '"Gold"' }] }],
  ];
  const final = { title: 'Gold guests', summary: 'The fixture contains one Gold guest in room 201.', itemIds: ['query:2:0'], format: 'default' };
  const h = fixture((_request, count) => {
    assert.ok(count <= steps.length + 1, 'the real SDK must finish after the structured answer');
    if (count > steps.length) return providerResponse([{ text: JSON.stringify(final) }]);
    const [name, args] = steps[count - 1];
    return providerResponse([{ functionCall: { name, args } }]);
  });
  const result = await h.run();
  assert.equal(h.requests.length, 5);
  assert.equal(h.nativeCalls.length, 1);
  assert.equal(h.nativeCalls[0].operation, 'room_operations.read');
  assert.deepEqual(JSON.parse(JSON.stringify(h.nativeCalls[0].query)), {});
  assert.equal(result.summary, final.summary);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].id, 'query:2:0');
  assert.equal(result.items[0].facts.find(fact => fact.label === 'bonvoy_tier').value, 'Gold');
  assert.equal(result.items[0].record.id, '/engineering');
  const messages = h.requests.at(-1).body.messages;
  assert.deepEqual(messages.flatMap(message => message.tool_calls || []).map(call => call.function.name), steps.map(([name]) => name));
  const results = messages.filter(message => message.role === 'tool');
  assert.equal(results.length, steps.length);
  assert.ok(results.every(message => message.tool_call_id && message.content));
});
