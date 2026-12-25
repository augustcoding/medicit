// Browser- and Node-compatible fetch timeout helper. Avoids AbortSignal.timeout /
// AbortSignal.any so the same engine code runs in older Android WebViews.

/**
 * Combine an optional caller signal with a timeout. The returned controller's
 * signal aborts when either fires; `timedOut` distinguishes the two cases and
 * `cleanup()` clears the timer and removes the listener.
 */
export function createTimeoutSignal(signal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  let timer = null;

  const onAbort = () => controller.abort(signal.reason);

  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  if (!controller.signal.aborted && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      const reason =
        typeof DOMException === 'function'
          ? new DOMException('The request timed out.', 'TimeoutError')
          : Object.assign(new Error('The request timed out.'), { name: 'TimeoutError' });
      controller.abort(reason);
    }, timeoutMs);
  }

  return {
    signal: controller.signal,
    get timedOut() {
      return timedOut;
    },
    cleanup() {
      if (timer !== null) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    },
  };
}
