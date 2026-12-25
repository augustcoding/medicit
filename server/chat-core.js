import {
  PLANNER_SYSTEM,
  SYNTHESIS_SYSTEM,
  VERIFIER_SYSTEM,
  buildPlannerUser,
  buildSynthesisUser,
  buildVerifierUser,
  plannerSchema,
  synthesisSchema,
  verifierSchema,
} from './prompts.js';
import { PubMedError, fallbackTermsQuery, finalizeQuery } from './pubmed-core.js';
import {
  applyAudit,
  flattenClaims,
  normalizePlan,
  validateSynthesis,
} from './evidence.js';

const STOPWORDS = new Set(
  'a an and are as at be been being but by can could did do does for from had has have how i if in into is it its may might more most of on or our should so than that the their them then there these they this those to was we were what when where which who why will with would you your about after before during between among effect effects impact impacts compare compared comparison versus vs use used using'.split(
    ' ',
  ),
);

const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX_ENTRIES = 80;

function cacheKey(message, history) {
  const hist = Array.isArray(history)
    ? history.map((turn) => `${turn.role}:${String(turn.content || '').toLowerCase().replace(/\s+/g, ' ').trim()}`).join('|')
    : '';
  return `${message.toLowerCase().replace(/\s+/g, ' ').trim()}::${hist}`;
}

function readCache(answerCache, key) {
  const entry = answerCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    answerCache.delete(key);
    return null;
  }
  // Refresh recency.
  answerCache.delete(key);
  answerCache.set(key, entry);
  return entry.result;
}

function writeCache(answerCache, key, result) {
  answerCache.set(key, { result, expiresAt: Date.now() + CACHE_TTL_MS });
  while (answerCache.size > CACHE_MAX_ENTRIES) {
    const oldest = answerCache.keys().next().value;
    answerCache.delete(oldest);
  }
}

function deriveSimpleQuery(question) {
  const words = String(question || '')
    .toLowerCase()
    .match(/[a-z][a-z'-]{2,}/g) || [];
  const unique = [];
  for (const word of words) {
    if (STOPWORDS.has(word)) continue;
    if (!unique.includes(word)) unique.push(word);
    if (unique.length >= 5) break;
  }
  if (unique.length === 0) return '';
  return unique.map((word) => `"${word.replace(/["']/g, '')}"[Title/Abstract]`).join(' AND ');
}

async function retrieveEvidence(plan, signal, { config, searchPubMed }) {
  const candidates = [];
  if (plan.pubmedQuery) candidates.push(plan.pubmedQuery);
  const termQuery = fallbackTermsQuery(plan.coreTerms);
  if (termQuery) candidates.push(termQuery);
  const simpleQuery = deriveSimpleQuery(plan.standalone);
  if (simpleQuery) candidates.push(simpleQuery);

  const uniqueCandidates = [...new Set(candidates)];
  let lastTotalResults = 0;
  let lastQuery = '';
  let attempts = 0;

  for (const candidate of uniqueCandidates) {
    attempts += 1;
    try {
      const result = await searchPubMed(candidate, { limit: config.maxResults, signal });
      lastQuery = result.executedQuery;
      lastTotalResults = result.totalResults;
      if (result.sources.length > 0) {
        return { ...result, attempts };
      }
      // No usable abstracts for this phrasing; try the next fallback query.
    } catch (error) {
      if (error instanceof PubMedError && error.code === 'PUBMED_QUERY_ERROR') {
        lastTotalResults = 0;
        continue;
      }
      throw error;
    }
  }

  return {
    executedQuery: lastQuery || (uniqueCandidates.length ? finalizeQuery(uniqueCandidates[uniqueCandidates.length - 1]) : ''),
    totalResults: lastTotalResults,
    retrieved: 0,
    sources: [],
    attempts,
  };
}

function markCitedSources(sources, answer) {
  const cited = new Set(answer.used_sources || []);
  return sources.map((source) => ({ ...source, cited: cited.has(source.id) }));
}

function publicSearch(search, plannedQuery) {
  return {
    planned_query: plannedQuery || '',
    executed_query: search.executedQuery || '',
    total_results: search.totalResults || 0,
    reviewed: search.sources.length,
    retrieved_at: new Date().toISOString(),
  };
}

/**
 * Build a reusable chat engine. The server and the on-device Android engine
 * both use this orchestrator, with their own model client and network layer.
 */
export function createChatRunner({ config, createClient, searchPubMed, logger = console }) {
  const answerCache = new Map();

  function clearAnswerCache() {
    answerCache.clear();
  }

  /**
   * Run one chat turn. Status events are delivered through emit(event); the
   * final event is always { type: 'result', result }.
   */
  async function runChat({ message, history = [], signal, emit = () => {}, client = null }) {
  const startedAt = Date.now();
  const llm = client || createClient();
  const key = cacheKey(message, history);

  const cached = readCache(answerCache, key);
  if (cached) {
    emit({ type: 'status', stage: 'cached', message: 'Using a recent answer for this exact question' });
    emit({ type: 'result', result: { ...cached, meta: { ...cached.meta, cached: true } } });
    return;
  }

  // 1. Plan the search (one cheap model call).
  emit({ type: 'status', stage: 'planning', message: 'Understanding your question' });
  const planRaw = await llm.generateJson({
    system: PLANNER_SYSTEM,
    user: buildPlannerUser({ message, history }),
    schema: plannerSchema,
    temperature: 0,
    maxOutputTokens: 900,
    signal,
    purpose: 'planner',
  });
  const plan = normalizePlan(planRaw.data, message);

  if (!plan.isMedical) {
    const result = {
      kind: 'out_of_scope',
      question: message,
      message:
        "MediCite only answers medical and health questions, and it only answers them from peer-reviewed PubMed literature. Try asking about a condition, treatment, test, or health outcome.",
      meta: {
        model: llm.primary,
        models_used: [...llm.usedModels],
        elapsed_ms: Date.now() - startedAt,
        cached: false,
      },
    };
    emit({ type: 'result', result });
    return;
  }

  // 2. Retrieve abstracts from PubMed (no model quota used).
  emit({
    type: 'status',
    stage: 'searching',
    message: 'Searching PubMed for peer-reviewed literature',
    detail: plan.standalone,
  });

  const search = await retrieveEvidence(plan, signal, { config, searchPubMed });
  const sources = search.sources;

  if (sources.length === 0) {
    const result = {
      kind: 'no_results',
      question: message,
      standalone_question: plan.standalone,
      message:
        "I couldn't find PubMed-indexed journal articles with abstracts that match this question. Try using more specific medical terms, or rephrase the population, exposure, or outcome you are asking about.",
      sources: [],
      search: publicSearch(search, plan.pubmedQuery),
      meta: {
        model: llm.primary,
        models_used: [...llm.usedModels],
        elapsed_ms: Date.now() - startedAt,
        cached: false,
      },
    };
    emit({ type: 'result', result });
    return;
  }

  emit({
    type: 'status',
    stage: 'reading',
    message: `Reading ${sources.length} retrieved abstract${sources.length === 1 ? '' : 's'}`,
    detail: `${search.totalResults.toLocaleString('en-US')} matching articles found in PubMed`,
  });

  // 3. Synthesize strictly from the retrieved abstracts (one model call).
  emit({ type: 'status', stage: 'synthesizing', message: 'Writing a source-grounded answer' });
  const synthesisRaw = await llm.generateJson({
    system: SYNTHESIS_SYSTEM,
    user: buildSynthesisUser({ question: plan.standalone, sources }),
    schema: synthesisSchema,
    temperature: 0.1,
    maxOutputTokens: 4096,
    signal,
    purpose: 'synthesis',
  });

  const validation = validateSynthesis(synthesisRaw.data, sources);
  let answer = validation.answer;
  let dropped = validation.dropped || [];
  let auditState = config.citationAudit ? 'unavailable' : 'off';
  let auditPromoted = false;
  let ungrounded = Boolean(validation.ungrounded);

  // 4. Optional extra model call: audit each claim against its cited abstract.
  if (config.citationAudit && !ungrounded) {
    emit({ type: 'status', stage: 'verifying', message: 'Auditing each statement against its cited abstract' });
    const claims = flattenClaims(answer);
    try {
      const auditRaw = await llm.generateJson({
        system: VERIFIER_SYSTEM,
        user: buildVerifierUser({ question: plan.standalone, claims, sources }),
        schema: verifierSchema,
        temperature: 0,
        maxOutputTokens: 2000,
        signal,
        purpose: 'citation-audit',
      });
      const audited = applyAudit(answer, auditRaw.data, sources);
      answer = audited.answer;
      auditState = audited.audit;
      auditPromoted = audited.promoted;
      if (audited.rejected.length > 0) {
        dropped = [...dropped, ...audited.rejected.map((item) => ({ label: item.id, reason: item.reason }))];
        ungrounded = answer.bottom_line.citations.length === 0;
      }
    } catch (error) {
      if (error?.code === 'ABORTED') throw error;
      // The optional audit must never block a citation-validated answer.
      logger?.warn?.(`[chat] Optional citation audit unavailable: ${error?.code || error?.message || 'unknown error'}`);
      auditState = 'unavailable';
    }
  }

  const finalClaims = ungrounded ? [] : flattenClaims(answer);
  const result = {
    kind: 'answer',
    question: message,
    standalone_question: plan.standalone,
    answer: {
      ...answer,
      citations_validated: !ungrounded,
    },
    sources: markCitedSources(sources, ungrounded ? { used_sources: [] } : answer),
    search: publicSearch(search, plan.pubmedQuery),
    grounding: {
      grounded: !ungrounded,
      claims: finalClaims.length,
      claims_removed: dropped.length,
      summary_promoted: Boolean(validation.promoted) || auditPromoted,
      audit: auditState,
    },
    meta: {
      model: synthesisRaw.model || llm.primary,
      models_used: [...llm.usedModels],
      elapsed_ms: Date.now() - startedAt,
      cached: false,
    },
  };

  if (!ungrounded) writeCache(answerCache, key, result);
  emit({ type: 'result', result });
  }

  return { runChat, clearAnswerCache };
}
