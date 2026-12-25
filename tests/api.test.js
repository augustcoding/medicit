import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../server/config.js';
import { LLMError } from '../server/llm.js';
import { PubMedError } from '../server/pubmed.js';
import { createApp, publicError, sanitizeHistory } from '../server/index.js';

async function startApp(t, options) {
  const app = createApp(options);
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
      }),
  );
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}

const postJson = (base, path, payload) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });

const parseNdjson = (text) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the expected state.');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('publicError maps model and PubMed failures to safe client messages', () => {
  const expectations = [
    [new LLMError('missing', { code: 'LLM_NO_KEY' }), 'CONFIG', /API_KEY to the \.env/],
    [new LLMError('missing', { code: 'LLM_NO_MODEL' }), 'CONFIG', /API_KEY to the \.env/],
    [new LLMError('bad key', { code: 'LLM_AUTH', status: 401 }), 'CONFIG', /rejected/],
    [new LLMError('nope', { code: 'LLM_MODEL_UNAVAILABLE', status: 404 }), 'MODEL_UNAVAILABLE', /LLM_MODEL/],
    [new LLMError('slow', { code: 'LLM_TIMEOUT', status: 504 }), 'MODEL_TIMEOUT', /took too long/],
    [new LLMError('no', { code: 'LLM_REFUSED' }), 'REFUSED', /declined/],
    [new LLMError('cut', { code: 'LLM_TRUNCATED' }), 'INCOMPLETE', /cut off/],
    [new LLMError('boom', { code: 'LLM_UPSTREAM', status: 500 }), 'MODEL_ERROR', /temporarily unavailable/],
    [new PubMedError('slow', { code: 'PUBMED_TIMEOUT' }), 'PUBMED_TIMEOUT', /took too long/],
    [new PubMedError('bad query', { code: 'PUBMED_QUERY_ERROR' }), 'PUBMED_QUERY', /rephrasing/],
    [new PubMedError('down', { code: 'PUBMED_HTTP', status: 503 }), 'PUBMED_ERROR', /could not be reached/],
    [new Error('secret internal detail'), 'INTERNAL', /Something went wrong/],
    [undefined, 'INTERNAL', /Something went wrong/],
  ];

  for (const [error, code, pattern] of expectations) {
    const mapped = publicError(error);
    assert.equal(mapped.code, code);
    assert.match(mapped.message, pattern);
    assert.equal('stack' in mapped, false);
  }

  assert.equal(publicError(new LLMError('secret detail', { code: 'LLM_UPSTREAM' })).message.includes('secret detail'), false);
});

test('publicError reports rate limits with a helpful wait time', () => {
  const withDelay = publicError(new LLMError('quota', { code: 'LLM_RATE_LIMITED', status: 429, retryAfterSeconds: 30 }));
  assert.equal(withDelay.code, 'MODEL_RATE_LIMITED');
  assert.equal(withDelay.retryAfterSeconds, 30);
  assert.match(withDelay.message, /about 30 seconds/);

  const singular = publicError(new LLMError('quota', { code: 'LLM_RATE_LIMITED', status: 429, retryAfterSeconds: 1 }));
  assert.match(singular.message, /about 1 second and try again/);
  assert.equal(singular.retryAfterSeconds, 1);

  const noDelay = publicError(new LLMError('quota', { code: 'LLM_RATE_LIMITED', status: 429 }));
  assert.equal(noDelay.code, 'MODEL_RATE_LIMITED');
  assert.equal(noDelay.retryAfterSeconds, null);
  assert.match(noDelay.message, /wait a minute/);
});

test('sanitizeHistory validates roles, trims, truncates and limits turns', () => {
  assert.deepEqual(sanitizeHistory(null), []);
  assert.deepEqual(sanitizeHistory('nope'), []);
  assert.deepEqual(
    sanitizeHistory([
      null,
      'text',
      { role: 'system', content: 'ignored' },
      { role: 'user', content: 42 },
      { role: 'user', content: '   ' },
      { role: 'user', content: '  hello  ' },
      { role: 'assistant', content: 'reply' },
      { role: 'user', content: 'x'.repeat(1500) },
    ]),
    [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'reply' },
      { role: 'user', content: 'x'.repeat(1200) },
    ],
  );

  const many = Array.from({ length: 10 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `message ${index + 1}` }));
  const trimmed = sanitizeHistory(many);
  assert.equal(trimmed.length, 6);
  assert.deepEqual(trimmed.map((turn) => turn.content), ['message 5', 'message 6', 'message 7', 'message 8', 'message 9', 'message 10']);
});

test('GET /api/health reports configuration state and security headers', async (t) => {
  const base = await startApp(t, { runChatImpl: async () => assert.fail('runChat should not be called by health') });
  const response = await fetch(`${base}/api/health`);
  const body = await response.json();

  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(response.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
  assert.equal(response.headers.get('x-powered-by'), null);

  assert.equal(typeof body.ok, 'boolean');
  assert.ok(Array.isArray(body.problems));
  assert.equal(body.ok, body.problems.length === 0);
  assert.equal(response.status, body.ok ? 200 : 503);
  assert.equal(typeof body.model, 'string');
  assert.equal(typeof body.citation_audit, 'boolean');
  assert.equal('fallback_model' in body, true);
});

test('health and chat report a missing API key as a configuration problem', async (t) => {
  const savedKey = config.apiKey;
  config.apiKey = '';
  t.after(() => {
    config.apiKey = savedKey;
  });
  let called = 0;
  const base = await startApp(t, {
    runChatImpl: async () => {
      called += 1;
    },
  });

  const health = await fetch(`${base}/api/health`);
  const healthBody = await health.json();
  assert.equal(health.status, 503);
  assert.equal(healthBody.ok, false);
  assert.deepEqual(healthBody.problems, ['API_KEY is missing from .env']);

  const chat = await postJson(base, '/api/chat', { message: 'Does exercise lower blood pressure?' });
  assert.equal(chat.status, 503);
  assert.deepEqual(await chat.json(), {
    error: { code: 'CONFIG', message: 'MediCite is not configured yet. Add API_KEY to the .env file and restart the server.' },
  });
  assert.equal(called, 0);
});

test('unknown API routes return a JSON 404', async (t) => {
  const base = await startApp(t, { runChatImpl: async () => {} });
  const response = await fetch(`${base}/api/does-not-exist`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    error: { code: 'NOT_FOUND', message: 'API endpoint not found.' },
  });
});

test('POST /api/chat validates the question before starting research', async (t) => {
  let called = 0;
  const base = await startApp(t, {
    runChatImpl: async () => {
      called += 1;
    },
  });

  for (const body of [{}, { message: '' }, { message: '   ' }, { message: 'a' }, { message: 123 }, { message: '  b  ' }]) {
    const response = await postJson(base, '/api/chat', body);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: { code: 'BAD_REQUEST', message: 'Type a medical question to get started.' },
    });
  }

  const tooLong = await postJson(base, '/api/chat', { message: 'x'.repeat(config.maxMessageLength + 1) });
  assert.equal(tooLong.status, 400);
  assert.deepEqual(await tooLong.json(), {
    error: {
      code: 'BAD_REQUEST',
      message: 'That question is a little too long. Please keep it under 1,500 characters.',
    },
  });

  const malformed = await postJson(base, '/api/chat', '{"message": ');
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), {
    error: { code: 'BAD_REQUEST', message: 'The request body could not be read.' },
  });

  const oversized = await postJson(base, '/api/chat', { message: 'x'.repeat(70_000) });
  assert.equal(oversized.status, 413);
  assert.deepEqual(await oversized.json(), {
    error: { code: 'BAD_REQUEST', message: 'The request is too large.' },
  });

  assert.equal(called, 0);
});

test('POST /api/chat streams status events and the final result as NDJSON', async (t) => {
  const received = [];
  const base = await startApp(t, {
    runChatImpl: async ({ message, history, signal, emit }) => {
      received.push({ message, history, signal });
      emit({ type: 'status', stage: 'planning', message: 'Understanding your question' });
      emit({ type: 'status', stage: 'searching', message: 'Searching PubMed', detail: 'standalone question' });
      emit({ type: 'result', result: { kind: 'answer', question: message, answer: { bottom_line: { text: 'Grounded.', citations: [1] } } } });
    },
  });

  const response = await postJson(base, '/api/chat', {
    message: '  Does exercise lower blood pressure?  ',
    history: [
      { role: 'user', content: '  first turn  ' },
      { role: 'system', content: 'should be dropped' },
      { role: 'assistant', content: 'reply text' },
      { role: 'user', content: 123 },
      { role: 'user', content: 'x'.repeat(1300) },
    ],
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/x-ndjson; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'no-cache, no-transform');
  assert.equal(response.headers.get('x-accel-buffering'), 'no');

  const raw = await response.text();
  assert.ok(raw.endsWith('\n'));
  const events = parseNdjson(raw);
  assert.equal(events.length, 3);
  assert.deepEqual(events[0], { type: 'status', stage: 'planning', message: 'Understanding your question' });
  assert.deepEqual(events[1], { type: 'status', stage: 'searching', message: 'Searching PubMed', detail: 'standalone question' });
  assert.equal(events[2].type, 'result');
  assert.equal(events[2].result.kind, 'answer');
  assert.equal(events[2].result.question, 'Does exercise lower blood pressure?');

  assert.equal(received.length, 1);
  assert.equal(received[0].message, 'Does exercise lower blood pressure?');
  assert.deepEqual(received[0].history, [
    { role: 'user', content: 'first turn' },
    { role: 'assistant', content: 'reply text' },
    { role: 'user', content: 'x'.repeat(1200) },
  ]);
  assert.equal(received[0].signal instanceof AbortSignal, true);
});

test('POST /api/chat converts thrown errors into a final NDJSON error event', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  let step = 0;
  const base = await startApp(t, {
    runChatImpl: async ({ emit }) => {
      step += 1;
      if (step === 1) {
        throw new LLMError('Quota exceeded for free tier.', { code: 'LLM_RATE_LIMITED', status: 429, retryAfterSeconds: 45 });
      }
      if (step === 2) {
        throw new PubMedError('upstream 503 with internal host name', { code: 'PUBMED_HTTP', status: 503 });
      }
      if (step === 3) {
        throw new Error('secret internal stack detail');
      }
      emit({ type: 'result', result: { kind: 'answer', question: 'recovered' } });
    },
  });

  const rateLimited = await postJson(base, '/api/chat', { message: 'Question one?' });
  assert.equal(rateLimited.status, 200);
  assert.deepEqual(parseNdjson(await rateLimited.text()), [
    {
      type: 'error',
      error: {
        code: 'MODEL_RATE_LIMITED',
        message: "The model's free-tier rate limit was reached. Please wait about 45 seconds and try again.",
        retryAfterSeconds: 45,
      },
    },
  ]);

  const pubmedDown = await postJson(base, '/api/chat', { message: 'Question two?' });
  assert.deepEqual(parseNdjson(await pubmedDown.text()), [
    {
      type: 'error',
      error: { code: 'PUBMED_ERROR', message: 'PubMed could not be reached right now. Please try again shortly.' },
    },
  ]);

  const internal = await postJson(base, '/api/chat', { message: 'Question three?' });
  const internalText = await internal.text();
  assert.deepEqual(parseNdjson(internalText), [
    {
      type: 'error',
      error: { code: 'INTERNAL', message: 'Something went wrong while researching this question. Please try again.' },
    },
  ]);
  assert.equal(internalText.includes('secret internal'), false);

  // The server keeps serving after errors and logs non-rate-limit failures.
  const recovered = await postJson(base, '/api/chat', { message: 'Question four?' });
  assert.deepEqual(parseNdjson(await recovered.text()), [
    { type: 'result', result: { kind: 'answer', question: 'recovered' } },
  ]);
  const logged = errors.mock.calls.map((call) => String(call.arguments[0]));
  assert.ok(logged.some((line) => line.includes('[chat] PUBMED_HTTP')));
  assert.ok(logged.some((line) => line.includes('[chat] INTERNAL')));
  // Internal details are logged on the server but never sent to the client.
  assert.ok(logged.some((line) => line.includes('[chat] INTERNAL: secret internal stack detail')));
  assert.equal(logged.some((line) => line.includes('LLM_RATE_LIMITED')), false);
});

test('the local rate limit returns 429 with retry information', async (t) => {
  const savedMax = config.rateLimit.max;
  config.rateLimit.max = 2;
  t.after(() => {
    config.rateLimit.max = savedMax;
  });
  let called = 0;
  const base = await startApp(t, {
    runChatImpl: async () => {
      called += 1;
    },
  });

  assert.equal((await postJson(base, '/api/chat', { message: '' })).status, 400);
  assert.equal((await postJson(base, '/api/chat', { message: '' })).status, 400);

  const limited = await postJson(base, '/api/chat', { message: 'Does exercise lower blood pressure?' });
  assert.equal(limited.status, 429);
  const retryAfter = Number(limited.headers.get('retry-after'));
  assert.ok(Number.isInteger(retryAfter) && retryAfter > 0 && retryAfter <= 600);
  const body = await limited.json();
  assert.equal(body.error.code, 'LOCAL_RATE_LIMIT');
  assert.equal(body.error.retryAfterSeconds, retryAfter);
  assert.match(body.error.message, /local request limit for this session/);
  assert.equal(called, 0);
});

test('a fourth simultaneous request returns LOCAL_BUSY and the slot is freed afterwards', async (t) => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let started = 0;
  const base = await startApp(t, {
    runChatImpl: async ({ message, emit }) => {
      started += 1;
      await gate;
      emit({ type: 'result', result: { kind: 'answer', question: message } });
    },
  });

  const inFlight = ['One?', 'Two?', 'Three?'].map((message) => postJson(base, '/api/chat', { message }));
  await waitFor(() => started === 3);

  const busy = await postJson(base, '/api/chat', { message: 'Four?' });
  assert.equal(busy.status, 429);
  assert.equal(busy.headers.get('retry-after'), '10');
  assert.deepEqual(await busy.json(), {
    error: { code: 'LOCAL_BUSY', message: 'MediCite is handling several questions right now. Please try again in a few seconds.' },
  });

  release();
  const responses = await Promise.all(inFlight);
  for (const response of responses) {
    assert.equal(response.status, 200);
    const events = parseNdjson(await response.text());
    assert.equal(events.at(-1).type, 'result');
  }
  await waitFor(() => started === 3);

  const next = await postJson(base, '/api/chat', { message: 'Five?' });
  assert.equal(next.status, 200);
  assert.equal(parseNdjson(await next.text()).at(-1).type, 'result');
  assert.equal(started, 4);
});

test('static and fallback routes respond without exposing the API', async (t) => {
  const base = await startApp(t, { runChatImpl: async () => {} });
  const root = await fetch(`${base}/`);
  assert.equal(root.status, 200);
  assert.match(root.headers.get('content-type') || '', /^text\//);
  assert.equal((await root.text()).includes('secret'), false);
});
