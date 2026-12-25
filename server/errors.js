import { LLMError } from './llm-core.js';
import { PubMedError } from './pubmed-core.js';

/**
 * Map internal failures to safe, user-facing messages. Used by the Express
 * server and (with local=true) by the on-device Android engine; internal
 * details and credentials are never included.
 */
export function publicError(error, { local = false } = {}) {
  if (error instanceof LLMError) {
    switch (error.code) {
      case 'LLM_NO_KEY':
      case 'LLM_NO_MODEL':
        return local
          ? { code: 'CONFIG', message: 'No Gemini API key is saved yet. Add your key to start researching.' }
          : { code: 'CONFIG', message: 'MediCite is not configured with a model API key yet. Add API_KEY to the .env file and restart the server.' };
      case 'LLM_AUTH':
        return local
          ? { code: 'CONFIG', message: 'Google rejected the saved Gemini API key. Check or replace it in the API key settings.' }
          : { code: 'CONFIG', message: 'The model API key was rejected. Check that API_KEY in .env is valid, then restart the server.' };
      case 'LLM_RATE_LIMITED': {
        const wait = error.retryAfterSeconds;
        return {
          code: 'MODEL_RATE_LIMITED',
          message: wait
            ? `The model's free-tier rate limit was reached. Please wait about ${wait} second${wait === 1 ? '' : 's'} and try again.`
            : "The model's free-tier rate limit was reached. Please wait a minute and try again.",
          retryAfterSeconds: wait,
        };
      }
      case 'LLM_MODEL_UNAVAILABLE':
        return local
          ? { code: 'MODEL_UNAVAILABLE', message: 'The default language model is not available for this API key right now. Please try again later.' }
          : { code: 'MODEL_UNAVAILABLE', message: 'The configured language model is not available on this API key. Update LLM_MODEL in .env and restart the server.' };
      case 'LLM_TIMEOUT':
        return { code: 'MODEL_TIMEOUT', message: 'The language model took too long to respond. Please try again.' };
      case 'LLM_REFUSED':
        return { code: 'REFUSED', message: 'The model declined to process this request. Try rephrasing your medical question.' };
      case 'LLM_TRUNCATED':
        return { code: 'INCOMPLETE', message: 'The answer was cut off before it could be validated. Please try a narrower question.' };
      default:
        return { code: 'MODEL_ERROR', message: 'The language model is temporarily unavailable. Please try again in a moment.' };
    }
  }
  if (error instanceof PubMedError) {
    switch (error.code) {
      case 'PUBMED_TIMEOUT':
        return { code: 'PUBMED_TIMEOUT', message: 'PubMed took too long to respond. Please try again.' };
      case 'PUBMED_QUERY_ERROR':
        return { code: 'PUBMED_QUERY', message: 'PubMed could not interpret the search for this question. Try rephrasing it with clearer medical terms.' };
      default:
        return { code: 'PUBMED_ERROR', message: 'PubMed could not be reached right now. Please try again shortly.' };
    }
  }
  return { code: 'INTERNAL', message: 'Something went wrong while researching this question. Please try again.' };
}
