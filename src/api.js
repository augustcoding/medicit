import { ApiError } from './lib/apiError.js';

export { ApiError };

/** True inside the Android wrapper, where research runs on-device instead of via /api. */
export function isNativeApp() {
  return typeof window !== 'undefined' && Boolean(window.MediCiteAndroid);
}

/** Ask the Android wrapper to check GitHub Releases and show its native update UI. */
export function checkForUpdates() {
  if (!isNativeApp()) return;
  try {
    window.MediCiteAndroid.checkForUpdates?.();
  } catch {
    // Ignore bridge errors; nothing changes in the UI.
  }
}

/** Open the native, Keystore-backed Gemini API key dialog (Android app only). */
export function openApiKeyDialog() {
  if (!isNativeApp()) return;
  try {
    window.MediCiteAndroid.openApiKeyDialog();
  } catch {
    // Ignore bridge errors; the banner stays visible so the user can retry.
  }
}

export async function checkHealth(signal) {
  if (isNativeApp()) {
    try {
      const engine = await import('./engine/index.js');
      return await engine.getLocalHealth();
    } catch {
      return { ok: false, local: true, offline: true, problems: ['The on-device engine could not start.'] };
    }
  }
  try {
    const response = await fetch('/api/health', { signal, cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok && data.ok === true, status: response.status, ...data };
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw error;
    return { ok: false, problems: ['The MediCite API server is not reachable.'], offline: true };
  }
}

/**
 * POST a question and consume the NDJSON event stream.
 * Resolves with the final result object or throws ApiError/AbortError.
 */
export async function streamChat({ message, history = [], signal, onStatus }) {
  if (isNativeApp()) {
    const engine = await import('./engine/index.js');
    return engine.runLocalChat({ message, history, signal, onStatus });
  }

  let response;
  try {
    response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, history }),
      signal,
    });
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw error;
    throw new ApiError('Could not reach the MediCite server. Make sure it is running, then try again.', 'NETWORK');
  }

  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    const apiError = payload?.error || {};
    throw new ApiError(
      apiError.message || `The server could not process the request (HTTP ${response.status}).`,
      apiError.code || 'HTTP_ERROR',
      apiError.retryAfterSeconds ?? null,
    );
  }

  if (!response.body) {
    throw new ApiError('Your browser could not read the streaming response. Try a different browser.', 'NO_STREAM');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result = null;
  let streamError = null;

  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      throw new ApiError('The server sent an unexpected response. Please try again.', 'BAD_STREAM');
    }
    if (event.type === 'status') {
      if (onStatus) onStatus(event);
    } else if (event.type === 'result') {
      result = event.result;
    } else if (event.type === 'error') {
      streamError = new ApiError(
        event.error?.message || 'The research request failed. Please try again.',
        event.error?.code || 'ERROR',
        event.error?.retryAfterSeconds ?? null,
      );
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      let newlineIndex;
      while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        handleLine(line);
      }
      if (done) break;
    }
    if (buffer.trim()) handleLine(buffer);
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw error;
    if (error instanceof ApiError) throw error;
    throw new ApiError('The connection was interrupted before the answer finished. Please try again.', 'STREAM_INTERRUPTED');
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors.
    }
  }

  if (streamError) throw streamError;
  if (!result) throw new ApiError('The server closed the connection before sending an answer. Please try again.', 'INCOMPLETE');
  return result;
}
