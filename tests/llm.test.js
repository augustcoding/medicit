import test from 'node:test';
import assert from 'node:assert/strict';
import { LLMClient, LLMError, parseJsonLoose } from '../server/llm.js';

const SCHEMA = {
  type: 'OBJECT',
  properties: { ok: { type: 'BOOLEAN' } },
  required: ['ok'],
};

const jsonResponse = (status, payload) =>
  new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });

const okPayload = (text, finishReason = 'STOP', extraParts = []) =>
  jsonResponse(200, {
    candidates: [{ content: { role: 'model', parts: [...extraParts, { text }] }, finishReason }],
    usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 22, totalTokenCount: 33 },
  });

const errorPayload = (status, message, details) =>
  jsonResponse(status, { error: { code: status, message, ...(details ? { details } : {}) } });

function makeClient(fetchImpl, overrides = {}) {
  return new LLMClient({
    apiKey: 'test-key',
    primary: 'primary-model',
    fallback: 'fallback-model',
    fetchImpl,
    ...overrides,
  });
}

const callArgs = {
  system: 'SYSTEM RULES',
  user: 'USER QUESTION',
  schema: SCHEMA,
  temperature: 0.2,
  maxOutputTokens: 1234,
  purpose: 'test',
};

test('parseJsonLoose accepts plain, fenced and prose-wrapped JSON', () => {
  assert.deepEqual(parseJsonLoose('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonLoose('\uFEFF  {"a":1}  '), { a: 1 });
  assert.deepEqual(parseJsonLoose('```json\n{"a": [1, 2]}\n```'), { a: [1, 2] });
  assert.deepEqual(parseJsonLoose('Here is the JSON:\n{"ok": true, "nested": {"x": 1}}\nThanks!'), {
    ok: true,
    nested: { x: 1 },
  });
  assert.throws(() => parseJsonLoose(''), SyntaxError);
  assert.throws(() => parseJsonLoose('no json here'), SyntaxError);
  assert.throws(() => parseJsonLoose('{"broken": '), SyntaxError);
  assert.throws(() => parseJsonLoose(null), SyntaxError);
});

test('generateJson sends a structured Gemini request and ignores thought parts', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return okPayload('{"ok": true}', 'STOP', [{ text: 'internal reasoning', thought: true }]);
  };
  const client = makeClient(fetchImpl);
  const result = await client.generateJson(callArgs);

  assert.deepEqual(result.data, { ok: true });
  assert.equal(result.model, 'primary-model');
  assert.equal(result.usedFallback, false);
  assert.deepEqual(result.usage, { promptTokens: 11, outputTokens: 22, totalTokens: 33 });
  assert.deepEqual([...client.usedModels], ['primary-model']);
  assert.equal(client.requestCount, 1);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/primary-model:generateContent');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'test-key');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');

  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: 'USER QUESTION' }] }]);
  assert.deepEqual(body.systemInstruction, { parts: [{ text: 'SYSTEM RULES' }] });
  assert.deepEqual(body.generationConfig, {
    temperature: 0.2,
    maxOutputTokens: 1234,
    responseMimeType: 'application/json',
    responseSchema: SCHEMA,
  });
});

test('generateJson falls back to the backup model on 5xx errors', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const urls = [];
  const client = makeClient(async (url, init) => {
    urls.push(url);
    if (url.includes('primary-model')) return errorPayload(503, 'The model is overloaded.');
    return okPayload('{"ok": true}', 'STOP', [], init);
  });
  const result = await client.generateJson(callArgs);
  assert.equal(result.model, 'fallback-model');
  assert.equal(result.usedFallback, true);
  assert.deepEqual([...client.usedModels], ['fallback-model']);
  assert.equal(client.requestCount, 2);
  assert.equal(urls.length, 2);
  assert.ok(urls[0].includes('primary-model'));
  assert.ok(urls[1].includes('fallback-model'));
  assert.equal(warn.mock.callCount(), 2); // HTTP status log + fallback notice
});

test('generateJson falls back when the primary returns malformed output', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const client = makeClient(async (url) =>
    url.includes('primary-model') ? okPayload('this is not JSON') : okPayload('```json\n{"ok": true}\n```'),
  );
  const result = await client.generateJson(callArgs);
  assert.equal(result.model, 'fallback-model');
  assert.deepEqual(result.data, { ok: true });
  assert.equal(client.requestCount, 2);
});

test('generateJson wraps Gemma models without a systemInstruction field', async () => {
  let body;
  const client = makeClient(
    async (_url, init) => {
      body = JSON.parse(init.body);
      return okPayload('{"ok": true}');
    },
    { primary: 'gemma-4-31b-it', fallback: '' },
  );
  await client.generateJson(callArgs);
  assert.equal('systemInstruction' in body, false);
  assert.ok(body.contents[0].parts[0].text.startsWith('SYSTEM RULES\n\n---\n\nUSER QUESTION'));
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(body.generationConfig.responseSchema, SCHEMA);
});

test('generateJson never retries rate limits and extracts the retry delay', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const calls = [];
  const client = makeClient(async (url) => {
    calls.push(url);
    return errorPayload(429, 'Quota exceeded for the free tier.', [{ retryDelay: '37s' }]);
  });
  await assert.rejects(
    client.generateJson(callArgs),
    (error) =>
      error instanceof LLMError &&
      error.code === 'LLM_RATE_LIMITED' &&
      error.status === 429 &&
      error.retryAfterSeconds === 37 &&
      error.fallbackEligible === false,
  );
  assert.equal(calls.length, 1);
  assert.equal(client.requestCount, 1);

  const noDelay = makeClient(async () => errorPayload(429, 'Resource exhausted.'));
  await assert.rejects(
    noDelay.generateJson(callArgs),
    (error) => error.code === 'LLM_RATE_LIMITED' && error.retryAfterSeconds === null,
  );
});

test('generateJson maps authentication errors without trying the fallback', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const client = makeClient(async () => errorPayload(401, 'API key not valid.'));
  await assert.rejects(
    client.generateJson(callArgs),
    (error) => error instanceof LLMError && error.code === 'LLM_AUTH' && error.status === 401 && error.fallbackEligible === false,
  );
  assert.equal(client.requestCount, 1);
});

test('generateJson learns from a systemInstruction rejection and retries the same model', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const bodies = [];
  const client = makeClient(async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (bodies.length === 1) return errorPayload(400, 'Developer instruction is not supported by this model.');
    return okPayload('{"ok": true}');
  });
  const result = await client.generateJson(callArgs);
  assert.equal(result.data.ok, true);
  assert.equal(bodies.length, 2);
  assert.ok(bodies[0].systemInstruction);
  assert.equal('systemInstruction' in bodies[1], false);
  assert.equal(bodies[1].contents[0].parts[0].text, 'SYSTEM RULES\n\n---\n\nUSER QUESTION');
  assert.ok(bodies[1].generationConfig.responseSchema);
  assert.equal(client.requestCount, 2);

  // Capability is remembered for later calls on the same client.
  await client.generateJson(callArgs);
  assert.equal(bodies.length, 3);
  assert.equal('systemInstruction' in bodies[2], false);
});

test('generateJson learns from a responseSchema rejection and retries the same model', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const bodies = [];
  const client = makeClient(async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (bodies.length === 1) return errorPayload(400, 'Invalid JSON payload received. Unknown name "responseSchema".');
    return okPayload('{"ok": true}');
  });
  const result = await client.generateJson(callArgs);
  assert.equal(result.data.ok, true);
  assert.equal(bodies.length, 2);
  assert.ok(bodies[0].generationConfig.responseSchema);
  assert.equal('responseSchema' in bodies[1].generationConfig, false);
  assert.equal(bodies[1].generationConfig.responseMimeType, 'application/json');
  assert.ok(bodies[1].contents[0].parts[0].text.includes('OUTPUT FORMAT'));
  assert.ok(bodies[1].contents[0].parts[0].text.includes('"ok"'));
  assert.equal(bodies[1].contents[0].parts[0].text.includes('SYSTEM RULES'), false);
});

test('generateJson surfaces generic 400 and upstream 500 errors correctly', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const bad = makeClient(async () => errorPayload(400, 'API key expired.'));
  await assert.rejects(
    bad.generateJson(callArgs),
    (error) => error.code === 'LLM_BAD_REQUEST' && error.status === 400 && error.fallbackEligible === false,
  );

  const broken = makeClient(async () => errorPayload(500, 'Internal error.'));
  await assert.rejects(
    broken.generateJson(callArgs),
    (error) => error.code === 'LLM_UPSTREAM' && error.status === 500 && error.fallbackEligible === true,
  );
});

test('generateJson switches to the fallback when the primary model is unavailable', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const urls = [];
  const client = makeClient(async (url) => {
    urls.push(url);
    if (url.includes('primary-model')) return errorPayload(404, 'models/primary-model is not found for API version v1beta.');
    return okPayload('{"ok": true}');
  });
  const first = await client.generateJson(callArgs);
  assert.equal(first.model, 'fallback-model');
  assert.equal(first.usedFallback, true);
  assert.equal(client.primaryUnavailable, true);

  const second = await client.generateJson(callArgs);
  assert.equal(second.model, 'fallback-model');
  assert.equal(client.requestCount, 3);
  assert.equal(urls.length, 3);
  assert.ok(urls[2].includes('fallback-model'));
  assert.equal(urls[2].includes('primary-model'), false);

  // Once only the fallback remains, an unavailable fallback is a hard failure.
  const bothGone = makeClient(async () => errorPayload(404, 'Model not found.'));
  await assert.rejects(
    bothGone.generateJson(callArgs),
    (error) => error.code === 'LLM_MODEL_UNAVAILABLE' && error.fallbackEligible === true,
  );
  assert.equal(bothGone.requestCount, 2);
});

test('generateJson reports empty, truncated, malformed and refused responses', async (t) => {
  t.mock.method(console, 'warn', () => {});

  const truncated = makeClient(async () => okPayload('', 'MAX_TOKENS'), { fallback: '' });
  await assert.rejects(truncated.generateJson(callArgs), (error) => error.code === 'LLM_TRUNCATED' && error.fallbackEligible === true);

  const empty = makeClient(async () => okPayload('   ', 'STOP'), { fallback: '' });
  await assert.rejects(empty.generateJson(callArgs), (error) => error.code === 'LLM_BAD_OUTPUT' && error.fallbackEligible === true);

  const array = makeClient(async () => okPayload('[1, 2, 3]'), { fallback: '' });
  await assert.rejects(array.generateJson(callArgs), (error) => error.code === 'LLM_BAD_OUTPUT');

  const safety = makeClient(async () => okPayload('', 'SAFETY'));
  await assert.rejects(safety.generateJson(callArgs), (error) => error.code === 'LLM_REFUSED' && error.fallbackEligible === false);
  assert.equal(safety.requestCount, 1);

  const blocked = makeClient(async () =>
    jsonResponse(200, { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' }, candidates: [] }),
  );
  await assert.rejects(blocked.generateJson(callArgs), (error) => error.code === 'LLM_REFUSED');
});

test('generateJson maps network failures, timeouts and aborts', async () => {
  const network = makeClient(async () => {
    throw new TypeError('fetch failed');
  });
  await assert.rejects(network.generateJson(callArgs), (error) => error.code === 'LLM_NETWORK' && error.status === 502);

  const slow = makeClient(async (_url, init) => {
    await new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason));
    });
  }, { timeoutMs: 20 });
  await assert.rejects(slow.generateJson(callArgs), (error) => error.code === 'LLM_TIMEOUT' && error.status === 504);

  const controller = new AbortController();
  controller.abort();
  const aborted = makeClient(async () => {
    throw new DOMException('Aborted', 'AbortError');
  });
  await assert.rejects(
    aborted.generateJson({ ...callArgs, signal: controller.signal }),
    (error) => error.code === 'ABORTED' && error.fallbackEligible === false,
  );
});

test('generateJson rejects missing credentials and missing model names', async () => {
  const noKey = new LLMClient({ apiKey: '', primary: 'primary-model', fallback: 'fallback-model', fetchImpl: async () => okPayload('{"ok": true}') });
  await assert.rejects(noKey.generateJson(callArgs), (error) => error.code === 'LLM_NO_KEY');

  const noModel = new LLMClient({ apiKey: 'test-key', primary: '', fallback: '', fetchImpl: async () => okPayload('{"ok": true}') });
  await assert.rejects(noModel.generateJson(callArgs), (error) => error.code === 'LLM_NO_MODEL');

  const sameModel = new LLMClient({ apiKey: 'k', primary: 'same', fallback: 'same', fetchImpl: async () => okPayload('{"ok": true}') });
  assert.equal(sameModel.fallback, '');
});
