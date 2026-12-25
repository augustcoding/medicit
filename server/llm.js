import { config } from './config.js';
import { LLMClient as LLMClientCore, LLMError, parseJsonLoose } from './llm-core.js';

export { LLMError, parseJsonLoose };

/** Server-configured Gemini client. The core client is shared with the on-device engine. */
export class LLMClient extends LLMClientCore {
  constructor(options = {}) {
    super({
      apiKey: config.apiKey,
      primary: config.model,
      fallback: config.fallbackModel,
      timeoutMs: config.requestTimeoutMs,
      ...options,
    });
  }
}
