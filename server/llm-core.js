import { createTimeoutSignal } from './http.js';

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export class LLMError extends Error {
  constructor(message, { code = 'LLM_ERROR', status = 0, retryAfterSeconds = null, fallbackEligible = false } = {}) {
    super(message);
    this.name = 'LLMError';
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
    this.fallbackEligible = fallbackEligible;
  }
}

/** Extract a JSON value even if a model wrapped it in prose or code fences. */
export function parseJsonLoose(raw) {
  if (typeof raw !== 'string') throw new SyntaxError('Model output was not text.');
  let text = raw.replace(/^\uFEFF/, '').trim();
  if (!text) throw new SyntaxError('Model returned an empty response.');

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) text = fenced[1].trim();

  try {
    return JSON.parse(text);
  } catch {
    // Fall through to brace matching.
  }

  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    return JSON.parse(text.slice(start, end + 1));
  }
  throw new SyntaxError('Model output did not contain a JSON object.');
}

function describeApiError(status, apiError) {
  const raw = String(apiError?.message || '').replace(/\s+/g, ' ').trim();
  const lower = raw.toLowerCase();
  let code = 'LLM_HTTP_ERROR';
  let fallbackEligible = false;

  if (status === 400) {
    code = 'LLM_BAD_REQUEST';
  } else if (status === 401 || status === 403) {
    code = 'LLM_AUTH';
  } else if (status === 404 || lower.includes('no longer available') || lower.includes('not found')) {
    code = 'LLM_MODEL_UNAVAILABLE';
    fallbackEligible = true;
  } else if (status === 429) {
    code = 'LLM_RATE_LIMITED';
  } else if (status >= 500) {
    code = 'LLM_UPSTREAM';
    fallbackEligible = true;
  }

  return { code, fallbackEligible };
}

function findRetryDelay(apiError) {
  const details = Array.isArray(apiError?.details) ? apiError.details : [];
  for (const detail of details) {
    const delay = detail?.retryDelay;
    if (typeof delay === 'string') {
      const match = delay.match(/^(\d+(?:\.\d+)?)s$/);
      if (match) return Math.ceil(Number(match[1]));
    }
  }
  return null;
}

function combinePrompts(system, user) {
  return `${system}\n\n---\n\n${user}`;
}

function schemaInstruction(schema) {
  return `\n\nOUTPUT FORMAT\nReturn ONLY one valid JSON value (no markdown, no commentary) that conforms to this JSON Schema:\n${JSON.stringify(schema)}`;
}

/**
 * Thin Gemini API client with structured output, strict error mapping and an
 * optional backup model. It makes exactly one attempt per model and never
 * retries rate limits, which keeps free-tier usage predictable.
 */
export class LLMClient {
  constructor({
    apiKey = '',
    primary = '',
    fallback = '',
    timeoutMs = 90000,
    fetchImpl = fetch,
    logger = console,
  } = {}) {
    this.apiKey = apiKey;
    this.primary = primary;
    this.fallback = fallback && fallback !== primary ? fallback : '';
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
    this.logger = logger;
    this.capabilities = new Map();
    this.primaryUnavailable = false;
    this.usedModels = new Set();
    this.requestCount = 0;
  }

  capabilitiesFor(model) {
    if (!this.capabilities.has(model)) {
      // Gemma models on the Gemini API support JSON schema output but are
      // safer with the system prompt folded into the user turn.
      const isGemma = /^gemma/i.test(model);
      this.capabilities.set(model, { systemInstruction: !isGemma, schema: true, jsonMime: true });
    }
    return this.capabilities.get(model);
  }

  async generateJson({
    system,
    user,
    schema,
    temperature = 0.1,
    maxOutputTokens = 4096,
    signal,
    purpose = 'unknown',
  }) {
    if (!this.apiKey) {
      throw new LLMError('The server is missing its API key.', { code: 'LLM_NO_KEY' });
    }

    const candidates = [];
    if (!this.primaryUnavailable && this.primary) candidates.push(this.primary);
    if (this.fallback) candidates.push(this.fallback);
    if (candidates.length === 0) {
      throw new LLMError('No language model is configured.', { code: 'LLM_NO_MODEL' });
    }

    let lastError;
    for (let index = 0; index < candidates.length; index += 1) {
      const model = candidates[index];
      const isFallback = model !== this.primary;
      try {
        const result = await this.callModel({ model, system, user, schema, temperature, maxOutputTokens, signal, purpose });
        this.usedModels.add(model);
        return { ...result, model, usedFallback: isFallback };
      } catch (error) {
        const llmError =
          error instanceof LLMError
            ? error
            : new LLMError('The language model request failed.', { code: 'LLM_ERROR' });
        lastError = llmError;

        if (llmError.code === 'LLM_MODEL_UNAVAILABLE' && !isFallback) {
          this.primaryUnavailable = true;
        }

        const hasAnother = index < candidates.length - 1;
        const canFallback = hasAnother && (llmError.fallbackEligible || llmError.code === 'LLM_BAD_OUTPUT');
        if (canFallback) {
          this.logger?.warn?.(`[llm] ${purpose}: ${model} failed (${llmError.code}); trying backup model ${this.fallback}.`);
          continue;
        }
        throw llmError;
      }
    }
    throw lastError || new LLMError('The language model request failed.');
  }

  async callModel({ model, system, user, schema, temperature, maxOutputTokens, signal, purpose }) {
    const caps = this.capabilitiesFor(model);
    const body = this.buildBody({ caps, system, user, schema, temperature, maxOutputTokens });
    const endpoint = `${API_BASE}/${encodeURIComponent(model)}:generateContent`;
    const timeout = createTimeoutSignal(signal, this.timeoutMs);
    this.requestCount += 1;

    let response;
    let rawBody;
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
        body: JSON.stringify(body),
        signal: timeout.signal,
      });
      rawBody = await response.text();
    } catch (error) {
      if (signal?.aborted) {
        throw new LLMError('Request was cancelled.', { code: 'ABORTED', fallbackEligible: false });
      }
      if (error?.code === 'NO_API_KEY') {
        throw new LLMError(error.message || 'No Gemini API key is saved yet. Add your key to start researching.', {
          code: 'LLM_NO_KEY',
        });
      }
      if (timeout.timedOut || error?.name === 'TimeoutError') {
        throw new LLMError('The language model took too long to respond.', {
          code: 'LLM_TIMEOUT',
          status: 504,
          fallbackEligible: false,
        });
      }
      throw new LLMError('Could not reach the language model service.', { code: 'LLM_NETWORK', status: 502 });
    } finally {
      timeout.cleanup();
    }

    let payload = null;
    try {
      payload = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const apiError = payload?.error || {};
      const { code, fallbackEligible } = describeApiError(response.status, apiError);
      const detail = String(apiError.message || '').slice(0, 300);
      this.logger?.warn?.(`[llm] ${purpose}: ${model} HTTP ${response.status} (${code}) ${detail}`);

      // Some model/API combinations reject systemInstruction or responseSchema.
      // Downgrade capabilities once and retry with the same model only for that case.
      if (response.status === 400 && caps.systemInstruction && /system.?instruction|developer.?instruction/i.test(detail)) {
        caps.systemInstruction = false;
        return this.callModel({ model, system, user, schema, temperature, maxOutputTokens, signal, purpose });
      }
      if (response.status === 400 && caps.schema && /response.?schema|response_mime_type|response mime/i.test(detail)) {
        caps.schema = false;
        return this.callModel({ model, system, user, schema, temperature, maxOutputTokens, signal, purpose });
      }

      throw new LLMError(detail || `Language model error (HTTP ${response.status}).`, {
        code,
        status: response.status,
        retryAfterSeconds: code === 'LLM_RATE_LIMITED' ? findRetryDelay(apiError) : null,
        fallbackEligible,
      });
    }

    const blockReason = payload?.promptFeedback?.blockReason;
    const candidate = payload?.candidates?.[0];
    const finishReason = candidate?.finishReason;

    if (blockReason || finishReason === 'SAFETY' || finishReason === 'PROHIBITED_CONTENT' || finishReason === 'BLOCKLIST') {
      throw new LLMError('The model declined to answer this request.', { code: 'LLM_REFUSED' });
    }

    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    // Reasoning models may emit "thought" parts. Only the final answer parts count.
    const text = parts
      .filter((part) => typeof part?.text === 'string' && part.thought !== true)
      .map((part) => part.text)
      .join('')
      .trim();

    if (!text) {
      throw new LLMError('The language model returned an empty answer.', {
        code: finishReason === 'MAX_TOKENS' ? 'LLM_TRUNCATED' : 'LLM_BAD_OUTPUT',
        fallbackEligible: true,
      });
    }

    let data;
    try {
      data = parseJsonLoose(text);
    } catch {
      throw new LLMError('The language model returned malformed JSON.', { code: 'LLM_BAD_OUTPUT', fallbackEligible: true });
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new LLMError('The language model returned an unexpected JSON shape.', { code: 'LLM_BAD_OUTPUT', fallbackEligible: true });
    }

    const usage = payload?.usageMetadata || {};
    return {
      data,
      usage: {
        promptTokens: usage.promptTokenCount ?? null,
        outputTokens: usage.candidatesTokenCount ?? null,
        totalTokens: usage.totalTokenCount ?? null,
      },
    };
  }

  buildBody({ caps, system, user, schema, temperature, maxOutputTokens }) {
    const userText = caps.schema ? user : `${user}${schemaInstruction(schema)}`;
    const parts = [{ text: caps.systemInstruction ? userText : combinePrompts(system, userText) }];
    const body = {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature,
        maxOutputTokens,
      },
    };
    if (caps.systemInstruction) {
      body.systemInstruction = { parts: [{ text: system }] };
    }
    if (caps.schema) {
      body.generationConfig.responseMimeType = 'application/json';
      body.generationConfig.responseSchema = schema;
    } else if (caps.jsonMime) {
      body.generationConfig.responseMimeType = 'application/json';
    }
    return body;
  }
}
