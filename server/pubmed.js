import { config } from './config.js';
import { searchPubMed as searchPubMedCore } from './pubmed-core.js';

export {
  PubMedError,
  fallbackTermsQuery,
  finalizeQuery,
  parsePubmedXml,
  selectSources,
  textOf,
} from './pubmed-core.js';

/**
 * Server-configured PubMed search. Pure parsing and query helpers live in
 * pubmed-core.js, shared with the on-device engine.
 */
export function searchPubMed(rawQuery, options = {}) {
  return searchPubMedCore(rawQuery, {
    limit: config.maxResults,
    fetchImpl: fetch,
    ncbiApiKey: config.ncbiApiKey,
    ncbiEmail: config.ncbiEmail,
    timeoutMs: config.pubmedTimeoutMs,
    ...options,
  });
}
