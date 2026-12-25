// On-device MediCite engine (Android app).
//
// The React UI, prompts, PubMed parsing, citation validation and chat
// orchestration run inside the app's WebView. Network calls go through the
// native bridge (window.MediCiteAndroid.httpRequest): the native side adds the
// user's Gemini API key from Android Keystore, so JavaScript never sees it.

import { createChatRunner } from '../../server/chat-core.js';
import { LLMClient } from '../../server/llm-core.js';
import { searchPubMed as searchPubMedCore } from '../../server/pubmed-core.js';
import { publicError } from '../../server/errors.js';
import { ApiError } from '../lib/apiError.js';

export const ENGINE_CONFIG = Object.freeze({
  model: 'gemini-3.5-flash-lite',
  fallbackModel: 'gemini-3.1-flash-lite',
  maxResults: 10,
  citationAudit: false,
  requestTimeoutMs: 90000,
  pubmedTimeoutMs: 25000,
});

const pendingRequests = new Map();
let requestSequence = 0;
let callbackInstalled = false;

function installBridgeCallback() {
  if (callbackInstalled || typeof window === 'undefined') return;
  callbackInstalled = true;
  window.__medicitHttpResult = (requestId, resultJson) => {
    const handler = pendingRequests.get(requestId);
    if (!handler) return;
    let payload;
    try {
      payload = JSON.parse(resultJson);
    } catch {
      payload = { ok: false, code: 'BAD_BRIDGE_RESPONSE', message: 'The app returned an unexpected network response.' };
    }
    handler(payload);
  };
}

function bridgeError(payload) {
  const error = new Error(payload?.message || 'Network request failed.');
  error.code = payload?.code || 'NETWORK';
  return error;
}

/**
 * Minimal fetch() implementation backed by the native HTTP bridge. It returns
 * standard Response objects so the shared PubMed/LLM code runs unchanged.
 */
export function bridgeFetch(input, init = {}) {
  const bridge = typeof window !== 'undefined' ? window.MediCiteAndroid : null;
  const url = typeof input === 'string' ? input : input?.url || String(input);
  const method = String(init.method || input?.method || 'GET').toUpperCase();
  const body = init.body === undefined || init.body === null ? null : String(init.body);
  const signal = init.signal;

  installBridgeCallback();

  if (!bridge?.httpRequest) {
    return Promise.reject(new Error('The native network bridge is not available.'));
  }
  if (signal?.aborted) {
    return Promise.reject(signal.reason || new DOMException('The request was aborted.', 'AbortError'));
  }

  return new Promise((resolve, reject) => {
    requestSequence += 1;
    const requestId = `req-${Date.now().toString(36)}-${requestSequence}`;
    let settled = false;

    const finish = (callback) => {
      if (settled) return;
      settled = true;
      pendingRequests.delete(requestId);
      signal?.removeEventListener?.('abort', onAbort);
      callback();
    };

    const onAbort = () => {
      try {
        bridge.abortHttp?.(requestId);
      } catch {
        // The native side may already have finished.
      }
      finish(() => reject(signal.reason || new DOMException('The request was aborted.', 'AbortError')));
    };

    pendingRequests.set(requestId, (payload) => {
      if (!payload?.ok) {
        finish(() => reject(bridgeError(payload)));
        return;
      }
      try {
        const status = Number(payload.status);
        const safeStatus = status >= 200 && status <= 599 ? status : 502;
        const emptyBody = safeStatus === 204 || safeStatus === 205 || safeStatus === 304;
        const response = new Response(emptyBody ? null : String(payload.body ?? ''), {
          status: safeStatus,
          statusText: typeof payload.statusText === 'string' ? payload.statusText : '',
        });
        finish(() => resolve(response));
      } catch (error) {
        finish(() => reject(error));
      }
    });

    signal?.addEventListener?.('abort', onAbort, { once: true });
    try {
      bridge.httpRequest(requestId, url, method, body);
    } catch (error) {
      finish(() => reject(error));
    }
  });
}

function searchPubMed(rawQuery, { limit, signal }) {
  return searchPubMedCore(rawQuery, {
    limit,
    signal,
    fetchImpl: bridgeFetch,
    ncbiApiKey: '',
    ncbiEmail: '',
    timeoutMs: ENGINE_CONFIG.pubmedTimeoutMs,
  });
}

const runner = createChatRunner({
  config: ENGINE_CONFIG,
  createClient: () =>
    new LLMClient({
      // A placeholder: the native bridge ignores this header and injects the
      // real key from Android Keystore on its way to Google.
      apiKey: 'native-managed',
      primary: ENGINE_CONFIG.model,
      fallback: ENGINE_CONFIG.fallbackModel,
      timeoutMs: ENGINE_CONFIG.requestTimeoutMs,
      fetchImpl: bridgeFetch,
    }),
  searchPubMed,
});

export function clearLocalAnswerCache() {
  runner.clearAnswerCache();
}

/** Configuration/key state for the local engine; never touches the network. */
export function getLocalHealth() {
  let hasKey = false;
  try {
    hasKey = Boolean(window.MediCiteAndroid?.hasApiKey?.());
  } catch {
    hasKey = false;
  }
  return {
    ok: hasKey,
    local: true,
    missingKey: !hasKey,
    offline: false,
    problems: hasKey ? [] : ['No Gemini API key is saved on this device.'],
    model: ENGINE_CONFIG.model,
    fallback_model: ENGINE_CONFIG.fallbackModel,
    citation_audit: ENGINE_CONFIG.citationAudit,
  };
}

function sanitizeHistory(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((turn) => {
      if (!turn || typeof turn !== 'object') return null;
      const role = turn.role === 'assistant' ? 'assistant' : turn.role === 'user' ? 'user' : null;
      if (!role || typeof turn.content !== 'string') return null;
      const content = turn.content.trim().slice(0, 1200);
      return content ? { role, content } : null;
    })
    .filter(Boolean)
    .slice(-6);
}

function asAbortError() {
  return typeof DOMException === 'function'
    ? new DOMException('The request was aborted.', 'AbortError')
    : Object.assign(new Error('The request was aborted.'), { name: 'AbortError' });
}

/** Run one question entirely on-device (Gemini + PubMed via the native bridge). */
export async function runLocalChat({ message, history = [], signal, onStatus }) {
  const bridge = typeof window !== 'undefined' ? window.MediCiteAndroid : null;
  if (!bridge) throw new ApiError('The app bridge is not available.', 'NO_BRIDGE');

  let hasKey = false;
  try {
    hasKey = Boolean(bridge.hasApiKey?.());
  } catch {
    hasKey = false;
  }
  if (!hasKey) throw new ApiError('Add your Gemini API key to start researching.', 'NO_API_KEY');

  const text = String(message ?? '').trim();
  if (text.length < 2) throw new ApiError('Type a medical question to get started.', 'BAD_REQUEST');
  if (text.length > 1500) {
    throw new ApiError('That question is a little too long. Please keep it under 1,500 characters.', 'BAD_REQUEST');
  }

  let result = null;
  try {
    await runner.runChat({
      message: text,
      history: sanitizeHistory(history),
      signal,
      emit: (event) => {
        if (event.type === 'status') onStatus?.(event);
        else if (event.type === 'result') result = event.result;
      },
    });
  } catch (error) {
    if (signal?.aborted || error?.code === 'ABORTED' || error?.name === 'AbortError') throw asAbortError();
    const info = publicError(error, { local: true });
    throw new ApiError(info.message, info.code, info.retryAfterSeconds ?? null);
  }

  if (!result) throw new ApiError('The server closed the connection before sending an answer. Please try again.', 'INCOMPLETE');
  return result;
}
