'use strict';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCatalog, createImageCatalog, createDecisionCatalog, projectModels, projectImageModels, compatibleId, isDecisionOnlyId, CACHE_TTL_MS } from '../catalog.js';

const response = data => ({ ok: true, json: async () => ({ data }) });
const row = id => ({ id, api: 'chat' });

test('maps documented pricing/capabilities and zero-band fallback to Pi model format', () => {
  const [m] = projectModels([{ id: 'vertex/claude', name: 'Claude', api: 'chat',
    supports_reasoning: true, supports_vision: true, context_window: 200000, max_output_tokens: 64000,
    input_price: 0.000003, output_price: 0.000015, cached_price: 0.0000003,
    pricing: [{ prompt_tokens_threshold: 0, caching_price: 0.00000375 }] }]);
  assert.deepEqual(m, { id: 'vertex/claude', name: 'Claude', reasoning: true,
    input: ['text', 'image'], cost: {input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75},
    contextWindow: 200000, maxTokens: 64000 });
});

test('retains routing ids, deduplicates, skips invalid and non-chat, and has optional @ restriction', () => {
  const rows = [row('policy/team'), row('claude@eu'), row('anthropic/claude'), row('policy/team'),
    row(''), row(' bad '), row('bad\nline'), { id: 'openai/embed', api: 'embedding' }, null, {}, { id: 'managed' }, {id: 'future', api: 'future-type'}];
  assert.deepEqual(projectModels(rows).map(m => m.id), ['policy/team', 'claude@eu', 'anthropic/claude', 'managed', 'future']);
  assert.deepEqual(projectModels(rows, {allowAtIds: false}).map(m => m.id), ['policy/team', 'anthropic/claude', 'managed', 'future']);
  assert.equal(compatibleId('claude@eu'), true);
  assert.equal(compatibleId('claude@eu', { allowAtIds: false }), false);
  assert.equal(compatibleId('not a model'), false);
});

test('invalid limits and prices default safely and capability claims are conservative', () => {
  const [m] = projectModels([{ id:'x', context_window: -1, max_output_tokens: 0, input_price: -1,
    output_price: Infinity, cached_price: '2', caching_price: null, supports_reasoning: 'true' }]);
  assert.equal(m.contextWindow, 128000); assert.equal(m.maxTokens, 4096);
  assert.deepEqual(m.cost, {input:0,output:0,cacheRead:0,cacheWrite:0});
  assert.equal(m.reasoning, false); assert.deepEqual(m.input, ['text']);
});

test('fetches account-approved and managed routes with bearer and caches for exactly 24h', async () => {
  let time = 100, calls = [];
  const catalog = createCatalog({ apiKey: 'test-token', includeManaged: true, now: () => time, fetch: async (url, opts) => {
    calls.push([url, opts]);
    return response(url.endsWith('/managed') ? [row('managed@eu'), row('p/a')] : [row('p/a'), row('policy/route')]);
  }});
  const first = await catalog.get();
  assert.equal(first.source, 'network');
  assert.deepEqual(first.models.map(m=>m.id), ['p/a','policy/route','managed@eu']);
  assert.deepEqual(calls.map(c => c[0]), ['https://router.eu.requesty.ai/v1/models/chat','https://router.eu.requesty.ai/v1/models/managed']);
  assert.equal(calls[0][1].headers.Authorization, 'Bearer test-token'); assert.equal(calls[0][1].redirect, 'error');
  first.models[0].id = 'changed';
  time += CACHE_TTL_MS - 1;
  assert.equal((await catalog.get()).models[0].id, 'p/a'); assert.equal(calls.length, 2);
  time++;
  assert.equal((await catalog.get()).source, 'network'); assert.equal(calls.length, 4);
  assert.equal((await catalog.get({force: true})).source, 'network'); assert.equal(calls.length, 6);
  catalog.clear(); await catalog.get(); assert.equal(calls.length, 8);
});

test('required errors return stale catalog without leaking errors; errors without cache reject', async () => {
  let bad = false, time = 0;
  const fetch = async url => { if (bad && !url.endsWith('/managed')) throw new Error('token-secret'); return response([row('x')]); };
  const catalog = createCatalog({apiKey: 'secret', fetch, now: () => time});
  await catalog.get(); bad = true; time += CACHE_TTL_MS;
  const stale = await catalog.get(); assert.equal(stale.source, 'stale'); assert.equal(stale.models[0].id, 'x');
  catalog.clear(); await assert.rejects(catalog.get(), e => !e.message.includes('secret'));
});

test('managed endpoint failure returns partial results but is never cached', async () => {
  let calls = 0, fail = true;
  const c = createCatalog({apiKey:'x', includeManaged:true, fetch: async url => { calls++; if (url.endsWith('/managed') && fail) return {ok:false,status:500}; return response([row(url.endsWith('/managed') ? 'managed' : 'discrete')]); }});
  const partial = await c.get(); assert.match(partial.warning, /incomplete/); assert.equal(partial.models.length, 1);
  fail = false; const full = await c.get(); assert.equal(full.models.length, 2); assert.equal(calls, 4);
  await c.get(); assert.equal(calls, 4);
});

test('malformed responses fail and separate clients cannot share cached accounts', async () => {
  await assert.rejects(createCatalog({ apiKey:'x', fetch: async () => ({ ok:true, json: async () => ({wrong:[]}) }) }).get());
  const fetch = async (_url, opts) => response([row(opts.headers.Authorization.slice(7))]);
  const a = createCatalog({apiKey:'a',fetch}); const b = createCatalog({apiKey:'b',fetch});
  assert.equal((await a.get()).models[0].id, 'a');
  assert.equal((await b.get()).models[0].id, 'b');
  assert.equal((await a.get()).models[0].id, 'a');
});

test('concurrent fetches deduplicate, and clear prevents an old refresh repopulating cache', async () => {
  let calls = 0, release;
  const gate = new Promise(r => { release = r; });
  const c = createCatalog({apiKey:'x', includeManaged:true, fetch: async () => {calls++; await gate; return response([row('x')]);}});
  const one = c.get(), two = c.get(); assert.equal(calls, 2); c.clear();
  release(); await Promise.all([one,two]); await c.get(); assert.equal(calls, 4);
});

test('bounds uncooperative fetch and enforces a safe base URL', async () => {
  assert.throws(() => createCatalog({apiKey:'x',baseUrl:'http://evil.example/v1'}));
  assert.throws(() => createCatalog({apiKey:'x',baseUrl:'https://user:pw@example.com/v1'}));
  assert.throws(() => createCatalog({apiKey:''}));
  const c = createCatalog({apiKey:'x',timeoutMs:10,fetch: () => new Promise(() => {})});
  await assert.rejects(c.get(), /timed out/);
});


test('reference extension incompatible IDs and API overrides preserve routing', () => {
  const ids = ['azure/gpt-5.5@west', 'azure/gpt-5.6-luna@eu', 'azure/gpt-5.6-sol@eu', 'azure/gpt-5.6-terra@eu', 'nebius/glm-5.2', 'nebius/google/gemma-3-27b-it', 'azure/gpt-5.5', 'azure/gpt-5.6-luna', 'mistral/foo', 'bedrock/kimi-k2', 'bedrock/minimax-m2', 'nebius/other', 'provider/model'];
  const result = projectModels(ids.map(row), {baseUrl:'https://example.com/v1'});
  assert.deepEqual(result.map(m => m.id), ids.slice(6));
  for (const m of result.slice(2,6)) { assert.equal(m.api, 'openai-completions'); assert.equal(m.baseUrl, 'https://example.com/v1'); }
  assert.equal(result[0].api, undefined); assert.equal(result[6].api, undefined);
});

test('default discovery requests only /models/chat and propagates region base to overrides', async () => {
  const calls=[]; const c=createCatalog({apiKey:'x',baseUrl:'https://region.example/v1/',fetch: async url => {calls.push(url); return response([row('mistral/test')]);}});
  const result=await c.get(); assert.deepEqual(calls,['https://region.example/v1/models/chat']);
  assert.equal(result.models[0].baseUrl,'https://region.example/v1'); assert.equal(result.models[0].api,'openai-completions');
});

test('chat excludes explicit decisions and known decision-only routes without dropping dual-use models', () => {
  const decisionOnly = ['azure/decision-1', 'azure/decision-1@francecentral', 'azure/decision-1@swedencentral',
    'melious/clef', 'melious/clef-flash', 'sference/clef', 'sference/mammoth-1'];
  const kept = ['openai/gpt-6-luna', 'azure/gpt-5@eu', 'azure/decision-10@eu', 'other/clef', 'sference/other'];
  assert.ok(decisionOnly.every(isDecisionOnlyId));
  assert.ok(kept.every(id => !isDecisionOnlyId(id)));
  const rows = [...decisionOnly.map(row), {id: 'new/classifier', api: 'decision'}, ...kept.map(row)];
  assert.deepEqual(projectModels(rows).map(m => m.id), kept);
});

test('decision discovery uses authenticated regional endpoint and projects documented pricing', async () => {
  const id = 'azure/decision-1@francecentral';
  const calls = [];
  const c = createDecisionCatalog({apiKey: 'test-token', fetch: async (url, opts) => {
    calls.push([url, opts]);
    return response([
      {id, api: 'decision', object: 'model', pricing: {input: 4.2e-8, output: 0}, geolocation: 'eu'},
      {id, api: 'decision', name: 'Repeated row'},
      {id: 'openai/gpt-6-luna', api: 'decision', pricing: {input: 1e-7}},
      {id: 'azure/gpt-5.5@eu', api: 'decision', name: 'Custom classifier', supports_vision: true,
        context_window: 32000, pricing: {input: 0.000003, output: 0.00001}},
      {id: 'missing/metadata', pricing: {input: -1}, supports_vision: 'true', context_window: 0},
      null, [], {}, {id: 'bad id'}, {id: 'p/chat', api: 'chat'},
    ]);
  }});
  assert.deepEqual(await c.get(), {source: 'network', models: [
    {id, name: id, input: ['text'], contextWindow: 128000, cost: {input: 4.2e-8 * 1e6}},
    {id: 'openai/gpt-6-luna', name: 'openai/gpt-6-luna', input: ['text'], contextWindow: 128000, cost: {input: 1e-7 * 1e6}},
    {id: 'azure/gpt-5.5@eu', name: 'Custom classifier', input: ['text', 'image'], contextWindow: 32000, cost: {input: 3}},
    {id: 'missing/metadata', name: 'missing/metadata', input: ['text'], contextWindow: 128000, cost: {input: 0}},
  ]});
  assert.deepEqual(calls.map(([url]) => url), ['https://router.eu.requesty.ai/v1/models/decision']);
  assert.equal(calls[0][1].headers.Authorization, 'Bearer test-token');
  assert.equal(calls[0][1].redirect, 'error');
});

test('decision discovery has isolated, defensive cache and stale fallback without public retry', async () => {
  let calls = 0, time = 0, status = 200;
  const fetch = async (url, opts) => {
    calls++;
    const key = opts.headers.Authorization.slice(7);
    if (status !== 200) return {ok: false, status, json: async () => assert.fail('must not read the error body')};
    return response(url.endsWith('/decision') ? [{id: `decision/${key}`, api: 'decision'}] : [row(`chat/${key}`)]);
  };
  const a = createDecisionCatalog({apiKey: 'a', now: () => time, fetch});
  const b = createDecisionCatalog({apiKey: 'b', fetch});
  const chat = createCatalog({apiKey: 'a', fetch});
  const [first, joined] = await Promise.all([a.get(), a.get({force: true})]);
  assert.equal(calls, 1);
  first.models[0].cost.input = 123;
  assert.equal(joined.models[0].cost.input, 0);
  assert.equal((await b.get()).models[0].id, 'decision/b');
  assert.equal((await chat.get()).models[0].id, 'chat/a');
  time += CACHE_TTL_MS - 1;
  assert.deepEqual(await a.get(), {source: 'cache', models: joined.models});
  assert.equal(calls, 3);
  time++;
  status = 403;
  const stale = await a.get();
  assert.equal(calls, 4);
  assert.equal(stale.source, 'stale');
  assert.match(stale.warning, /stale/);
  assert.deepEqual(stale.models, joined.models);
  a.clear();
  await assert.rejects(a.get(), {message: 'Requesty discovery HTTP 403'});
  assert.equal(calls, 5);
});

test('decision discovery honors custom base and optional @ restriction; empty lists are cacheable', async () => {
  const calls = [];
  const c = createDecisionCatalog({apiKey: 'x', baseUrl: 'https://region.example/v1/', allowAtIds: false,
    fetch: async url => { calls.push(url); return response([{id: 'azure/decision-1@eu', api: 'decision'}]); }});
  assert.deepEqual(await c.get(), {source: 'network', models: []});
  assert.deepEqual(await c.get(), {source: 'cache', models: []});
  assert.deepEqual(calls, ['https://region.example/v1/models/decision']);
});

test('chat keeps rows listed by /models/chat unless explicitly text-unsupported', () => {
  const rows = [row('p/plain'), {id: 'p/no-text', api: 'chat', supports_text: false},
    {id: 'p/out-image', api: 'chat', output_modalities: ['image']},
    {id: 'p/output-text-false', api: 'chat', supports_output_text: false},
    {id: 'p/text-and-image', api: 'chat', output_modalities: ['text', 'image']}];
  assert.deepEqual(projectModels(rows).map(m => m.id), ['p/plain', 'p/text-and-image']);
});

test('createCatalog requests explicit /models/chat', async () => {
  const calls = [];
  const c = createCatalog({apiKey: 'x', fetch: async url => { calls.push(url); return response([row('p/a')]); }});
  await c.get(); assert.deepEqual(calls, ['https://router.eu.requesty.ai/v1/models/chat']);
});

test('image catalog requests /models/image and projects text and per-token image output prices', async () => {
  const calls = [];
  const c = createImageCatalog({apiKey: 'test-token', fetch: async (url, opts) => {
    calls.push([url, opts]);
    return response([
      {id: 'azure/openai/gpt-image-2', api: 'image', name: 'GPT Image 2', pricing: {input_text: 5e-6, input_image: 8e-6, output_text: 1e-5, output_image: 3e-5}},
      {id: 'vertex/gemini-x-image', api: 'image', pricing: {input_text: 3e-7, output_text: 2.5e-6}},
      {id: 'azure/openai/gpt-image-2', api: 'image', name: 'Repeated'},
      {id: 'p/chat', api: 'chat', pricing: {input_text: 1}},
      {id: 'meta/Muse Image 2.0', api: 'image', pricing: {output_per_image: 0.01}},
      {id: 'p/invalid\twhitespace', api: 'image'},
      null,
    ]);
  }});
  const result = await c.get();
  assert.equal(result.source, 'network');
  assert.deepEqual(result.models, [
    {id: 'azure/openai/gpt-image-2', name: 'GPT Image 2', cost: {input: 5, output: 10, imageOutput: 30}},
    {id: 'vertex/gemini-x-image', name: 'vertex/gemini-x-image', cost: {input: 0.3, output: 2.5}},
    {id: 'meta/Muse Image 2.0', name: 'meta/Muse Image 2.0', cost: {input: 0, output: 0}},
  ]);
  assert.deepEqual(calls.map(([u]) => u), ['https://router.eu.requesty.ai/v1/models/image']);
  assert.equal(calls[0][1].headers.Authorization, 'Bearer test-token');
  assert.equal(calls[0][1].redirect, 'error');
});

test('image projection omits imageOutput when absent and ignores invalid per-token prices', () => {
  const [m] = projectImageModels([{id: 'p/img', api: 'image', pricing: {input_text: -1, output_text: 'x', output_image: -5}}]);
  assert.deepEqual(m, {id: 'p/img', name: 'p/img', cost: {input: 0, output: 0}});
  assert.equal('imageOutput' in m, false);
});

test('image catalog does not return chat or managed routes and keeps its cache separate from chat', async () => {
  const calls = [];
  const fetch = async url => { calls.push(url); return response(url.endsWith('/image') ? [{id: 'p/img', api: 'image'}] : [row('p/chat')]); };
  const img = createImageCatalog({apiKey: 'x', fetch});
  const chat = createCatalog({apiKey: 'x', fetch});
  assert.equal((await img.get()).models[0].id, 'p/img');
  assert.equal((await chat.get()).models[0].id, 'p/chat');
  assert.deepEqual(calls, ['https://router.eu.requesty.ai/v1/models/image', 'https://router.eu.requesty.ai/v1/models/chat']);
});

test('image catalog rejects malformed responses without leaking secrets', async () => {
  const c = createImageCatalog({apiKey: 'secret-key', fetch: async () => ({ok: true, json: async () => ({nope: 1})})});
  await assert.rejects(c.get(), e => !e.message.includes('secret-key'));
});

test('hides the confirmed failing Gemini Flash Image chat routes, not image discovery', () => {
  const regions = ['central2', 'north1', 'southwest1', 'west1', 'west4', 'west8'];
  const ids = [...regions.map(region => `vertex/gemini-2.5-flash-image@europe-${region}`), 'vertex/gemini-3.1-flash-image@eu'];
  const keep = ['vertex/gemini-2.5-flash-image@europe-west9', 'vertex/gemini-2.5-flash-image@us-central1', 'vertex/gemini-2.5-flash@europe-west1', 'vertex/gemini-3.1-flash-image@us'];
  assert.deepEqual(projectModels([...ids, ...keep].map(id => ({ id, api: 'chat' }))).map(m => m.id), keep);
  assert.deepEqual(projectImageModels(ids.map(id => ({ id, api: 'image' }))).map(m => m.id), ids);
});

test('caps only Lyceum Kimi K3.1 Pro output, not its advertised context', () => {
  const rows = [
    { id: 'lyceum/kimi-k3.1-pro', max_output_tokens: 262144, context_window: 1048576 },
    { id: 'tensorx/kimi-k3.1-pro', max_output_tokens: 262144, context_window: 1048576 },
  ];
  assert.deepEqual(projectModels(rows).map(m => [m.maxTokens, m.contextWindow]), [[131072, 1048576], [262144, 1048576]]);
  assert.equal(projectModels([{ ...rows[0], max_output_tokens: 8192 }])[0].maxTokens, 8192);
});
