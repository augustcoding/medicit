import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../server/config.js';
import { clearAnswerCache, runChat } from '../server/chat.js';
import { LLMError } from '../server/llm.js';
import { finalizeQuery } from '../server/pubmed.js';
import { RETRACTED_ONLY_XML, SAMPLE_XML } from './fixtures.js';

const jsonResponse = (payload, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
const xmlResponse = (body) => new Response(body, { status: 200, headers: { 'Content-Type': 'text/xml' } });

const PLANNER = {
  is_medical: true,
  standalone_question: 'Does regular exercise lower blood pressure in adults with hypertension?',
  pubmed_query: '("exercise"[Title/Abstract]) AND ("blood pressure"[Title/Abstract])',
  core_terms: ['exercise', 'blood pressure'],
};

const SYNTHESIS_OK = {
  bottom_line: {
    text: 'In adults with hypertension, aerobic exercise lowered systolic blood pressure compared with control.',
    citations: [1],
  },
  findings: [
    {
      text: 'A meta-analysis of 12 randomized trials found aerobic exercise lowered systolic blood pressure by 4.80 mmHg.',
      citations: [1],
    },
  ],
  conflicts: [],
  limitations: [
    {
      text: 'The cited meta-analysis pooled 12 randomized trials with 1,240 participants.',
      citations: [1],
    },
  ],
  evidence_level: 'high',
  evidence_level_reason: 'Meta-analysis of 12 randomised trials.',
};

const QUESTION = 'Does regular exercise lower blood pressure in adults with hypertension?';

function fakeClient(responses, { primary = 'fake-primary', fallback = '' } = {}) {
  const queue = [...responses];
  const calls = [];
  return {
    primary,
    fallback,
    usedModels: new Set(),
    calls,
    async generateJson(args) {
      calls.push(args);
      if (queue.length === 0) throw new Error(`No fake LLM response queued for ${args.purpose}.`);
      const next = queue.shift();
      if (next instanceof Error) throw next;
      const model = next.model || primary;
      this.usedModels.add(model);
      return { data: next.data ?? next, model, usedFallback: false, usage: {} };
    },
  };
}

/** Stub global fetch for NCBI E-utilities and record every call. */
function stubPubmed(t, { esearch, efetch } = {}) {
  clearAnswerCache();
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const endpoint = url.pathname.split('/').pop();
    const term = url.searchParams.get('term') || '';
    calls.push({ endpoint, term, url: url.toString() });
    if (endpoint === 'esearch.fcgi') {
      const esearchCount = calls.filter((call) => call.endpoint === 'esearch.fcgi').length;
      const result = (esearch || (() => ({ esearchresult: { count: '5', idlist: ['39000001'] } })))({ term, esearchCount });
      return result instanceof Response ? result : jsonResponse(result);
    }
    if (endpoint === 'efetch.fcgi') {
      const efetchCount = calls.filter((call) => call.endpoint === 'efetch.fcgi').length;
      return (efetch || (() => xmlResponse(SAMPLE_XML)))({ term, efetchCount });
    }
    throw new Error(`Unexpected fetch to ${url.toString()}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    clearAnswerCache();
  });
  return calls;
}

const statusStages = (events) => events.filter((event) => event.type === 'status').map((event) => event.stage);
const finalResult = (events) => events.find((event) => event.type === 'result')?.result;

test('runChat answers from retrieved abstracts, emits stages and cites sources', async (t) => {
  config.citationAudit = false;
  const fetchCalls = stubPubmed(t);
  const llm = fakeClient([{ data: PLANNER }, { data: SYNTHESIS_OK }]);
  const events = [];

  await runChat({ message: QUESTION, history: [], emit: (event) => events.push(event), client: llm });

  assert.deepEqual(statusStages(events), ['planning', 'searching', 'reading', 'synthesizing']);
  assert.equal(events.at(-1).type, 'result');
  const result = finalResult(events);

  assert.equal(result.kind, 'answer');
  assert.equal(result.question, QUESTION);
  assert.equal(result.standalone_question, PLANNER.standalone_question);
  assert.equal(result.answer.bottom_line.text, SYNTHESIS_OK.bottom_line.text);
  assert.deepEqual(result.answer.bottom_line.citations, [1]);
  assert.equal(result.answer.evidence_level, 'high');
  assert.equal(result.answer.citations_validated, true);
  assert.deepEqual(result.answer.used_sources, [1]);

  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].id, 1);
  assert.equal(result.sources[0].pmid, '39000001');
  assert.equal(result.sources[0].cited, true);
  assert.equal(result.sources[0].doi, '10.1000/test.1');
  assert.equal(result.sources[0].studyDesign, 'Meta-analysis');
  assert.equal('isExcluded' in result.sources[0], false);

  assert.equal(result.search.planned_query, PLANNER.pubmed_query);
  assert.equal(result.search.executed_query, finalizeQuery(PLANNER.pubmed_query));
  assert.equal(result.search.total_results, 5);
  assert.equal(result.search.reviewed, 1);
  assert.equal(typeof result.search.retrieved_at, 'string');

  assert.deepEqual(result.grounding, {
    grounded: true,
    claims: 3,
    claims_removed: 0,
    summary_promoted: false,
    audit: 'off',
  });
  assert.equal(result.meta.model, 'fake-primary');
  assert.deepEqual(result.meta.models_used, ['fake-primary']);
  assert.equal(result.meta.cached, false);
  assert.equal(typeof result.meta.elapsed_ms, 'number');

  // Planning and synthesis each used exactly one model call.
  assert.deepEqual(llm.calls.map((call) => call.purpose), ['planner', 'synthesis']);
  assert.equal(llm.calls[0].temperature, 0);
  assert.match(llm.calls[0].user, /Does regular exercise lower blood pressure/);
  assert.match(llm.calls[1].user, /\[1\] PMID 39000001/);
  assert.match(llm.calls[1].user, /Study design: Meta-analysis/);

  // One esearch and one efetch, both with the safety filters applied.
  assert.deepEqual(fetchCalls.map((call) => call.endpoint), ['esearch.fcgi', 'efetch.fcgi']);
  assert.match(fetchCalls[0].term, /hasabstract\[text\]/);
  assert.match(fetchCalls[0].term, /"exercise"\[Title\/Abstract\]/);
});

test('runChat serves an identical question and history from the short-lived cache', async (t) => {
  config.citationAudit = false;
  stubPubmed(t);
  const firstLlm = fakeClient([{ data: PLANNER }, { data: SYNTHESIS_OK }]);
  const firstEvents = [];
  await runChat({ message: QUESTION, history: [], emit: (event) => firstEvents.push(event), client: firstLlm });
  const first = finalResult(firstEvents);
  assert.equal(first.meta.cached, false);

  const secondLlm = fakeClient([]);
  const secondEvents = [];
  await runChat({ message: `  ${QUESTION.toUpperCase()}  `, history: [], emit: (event) => secondEvents.push(event), client: secondLlm });
  const second = finalResult(secondEvents);

  assert.equal(secondLlm.calls.length, 0);
  assert.deepEqual(statusStages(secondEvents), ['cached']);
  assert.equal(second.meta.cached, true);
  assert.equal(second.meta.model, first.meta.model);
  assert.equal(second.answer.bottom_line.text, first.answer.bottom_line.text);
  assert.equal(second.sources[0].cited, true);
});

test('runChat includes prior conversation in the planner prompt and cache key', async (t) => {
  config.citationAudit = false;
  stubPubmed(t);

  const historyA = [
    { role: 'user', content: 'I am a 55-year-old with hypertension.' },
    { role: 'assistant', content: 'Thanks for the context.' },
  ];
  const historyB = [{ role: 'user', content: 'Asking about older adults.' }];

  const llmA = fakeClient([{ data: PLANNER }, { data: SYNTHESIS_OK }]);
  const eventsA = [];
  await runChat({ message: QUESTION, history: historyA, emit: (event) => eventsA.push(event), client: llmA });
  assert.equal(finalResult(eventsA).meta.cached, false);
  assert.match(llmA.calls[0].user, /User: I am a 55-year-old with hypertension\./);
  assert.match(llmA.calls[0].user, /MediCite: Thanks for the context\./);

  // Same question with different history must not reuse the cached answer.
  const llmB = fakeClient([{ data: PLANNER }, { data: SYNTHESIS_OK }]);
  const eventsB = [];
  await runChat({ message: QUESTION, history: historyB, emit: (event) => eventsB.push(event), client: llmB });
  assert.equal(finalResult(eventsB).meta.cached, false);
  assert.equal(llmB.calls.length, 2);
  assert.match(llmB.calls[0].user, /User: Asking about older adults\./);

  // Repeating the second request now hits the cache.
  const cachedLlm = fakeClient([]);
  const eventsC = [];
  await runChat({ message: QUESTION, history: historyB, emit: (event) => eventsC.push(event), client: cachedLlm });
  assert.equal(cachedLlm.calls.length, 0);
  assert.equal(finalResult(eventsC).meta.cached, true);
  assert.deepEqual(statusStages(eventsC), ['cached']);
});

test('runChat returns out_of_scope without searching PubMed when the planner says non-medical', async (t) => {
  config.citationAudit = false;
  const fetchCalls = stubPubmed(t);
  const llm = fakeClient([
    { data: { is_medical: false, standalone_question: 'Tell me a joke', pubmed_query: '', core_terms: [] } },
  ]);
  const events = [];
  await runChat({ message: 'Tell me a joke', history: [], emit: (event) => events.push(event), client: llm });

  assert.deepEqual(statusStages(events), ['planning']);
  const result = finalResult(events);
  assert.equal(result.kind, 'out_of_scope');
  assert.equal(result.question, 'Tell me a joke');
  assert.match(result.message, /only answers medical and health questions/i);
  assert.equal(result.meta.cached, false);
  assert.equal(llm.calls.length, 1);
  assert.equal(fetchCalls.length, 0);
  assert.equal('sources' in result, false);
});

test('runChat tries fallback search queries and reports no_results when nothing matches', async (t) => {
  config.citationAudit = false;
  const fetchCalls = stubPubmed(t, {
    esearch: () => ({ esearchresult: { count: '0', idlist: [] } }),
  });
  const llm = fakeClient([
    {
      data: {
        is_medical: true,
        standalone_question: 'Does rare syndrome improve with unreported outcome?',
        pubmed_query: '("rare concept"[Title/Abstract])',
        core_terms: ['rare syndrome', 'unreported outcome'],
      },
    },
  ]);
  const events = [];
  await runChat({
    message: 'Does rare syndrome improve with unreported outcome?',
    history: [],
    emit: (event) => events.push(event),
    client: llm,
  });

  assert.deepEqual(statusStages(events), ['planning', 'searching']);
  const result = finalResult(events);
  assert.equal(result.kind, 'no_results');
  assert.equal(result.question, 'Does rare syndrome improve with unreported outcome?');
  assert.match(result.message, /couldn't find PubMed-indexed journal articles with abstracts/i);
  assert.deepEqual(result.sources, []);
  assert.equal(result.search.planned_query, '("rare concept"[Title/Abstract])');
  assert.equal(result.search.reviewed, 0);
  assert.equal(result.meta.cached, false);
  assert.equal(llm.calls.length, 1);

  const terms = fetchCalls.map((call) => call.term);
  assert.equal(terms.length, 3);
  assert.ok(fetchCalls.every((call) => call.endpoint === 'esearch.fcgi'));
  assert.ok(terms[0].startsWith('(("rare concept"[Title/Abstract])) AND hasabstract[text]'));
  assert.ok(terms[1].startsWith('("rare syndrome"[Title/Abstract] AND "unreported outcome"[Title/Abstract]) AND hasabstract[text]'));
  assert.ok(
    terms[2].startsWith(
      '("rare"[Title/Abstract] AND "syndrome"[Title/Abstract] AND "improve"[Title/Abstract] AND "unreported"[Title/Abstract] AND "outcome"[Title/Abstract]) AND hasabstract[text]',
    ),
  );
  // When every candidate fails, the executed query is the last one tried.
  assert.equal(result.search.executed_query, finalizeQuery(
    '"rare"[Title/Abstract] AND "syndrome"[Title/Abstract] AND "improve"[Title/Abstract] AND "unreported"[Title/Abstract] AND "outcome"[Title/Abstract]',
  ));

  // No-results answers are not cached.
  const secondLlm = fakeClient([
    {
      data: {
        is_medical: true,
        standalone_question: 'Does rare syndrome improve with unreported outcome?',
        pubmed_query: '("rare concept"[Title/Abstract])',
        core_terms: ['rare syndrome', 'unreported outcome'],
      },
    },
  ]);
  const events2 = [];
  await runChat({
    message: 'Does rare syndrome improve with unreported outcome?',
    history: [],
    emit: (event) => events2.push(event),
    client: secondLlm,
  });
  assert.equal(secondLlm.calls.length, 1);
  assert.equal(finalResult(events2).meta.cached, false);
});

test('runChat continues to the term fallback when the planned query returns zero', async (t) => {
  config.citationAudit = false;
  const fetchCalls = stubPubmed(t, {
    esearch: ({ term }) => {
      if (term.includes('"primary-mark"')) return { esearchresult: { count: '0', idlist: [] } };
      return { esearchresult: { count: '3', idlist: ['39000001'] } };
    },
  });
  const llm = fakeClient([
    {
      data: {
        is_medical: true,
        standalone_question: PLANNER.standalone_question,
        pubmed_query: '("primary-mark"[Title/Abstract])',
        core_terms: ['exercise', 'blood pressure'],
      },
    },
    { data: SYNTHESIS_OK },
  ]);
  const events = [];
  await runChat({ message: QUESTION, history: [], emit: (event) => events.push(event), client: llm });

  const result = finalResult(events);
  assert.equal(result.kind, 'answer');
  assert.equal(llm.calls.length, 2);
  assert.deepEqual(fetchCalls.map((call) => call.endpoint), ['esearch.fcgi', 'esearch.fcgi', 'efetch.fcgi']);
  assert.equal(fetchCalls[0].term, finalizeQuery('("primary-mark"[Title/Abstract])'));
  assert.equal(fetchCalls[1].term, finalizeQuery('"exercise"[Title/Abstract] AND "blood pressure"[Title/Abstract]'));

  assert.equal(result.search.planned_query, '("primary-mark"[Title/Abstract])');
  assert.equal(result.search.executed_query, finalizeQuery('"exercise"[Title/Abstract] AND "blood pressure"[Title/Abstract]'));
  assert.equal(result.search.total_results, 3);
  assert.equal(result.search.reviewed, 1);
  assert.equal(result.sources[0].pmid, '39000001');
});

test('runChat continues to the term fallback when PubMed rejects the planned query', async (t) => {
  config.citationAudit = false;
  const fetchCalls = stubPubmed(t, {
    esearch: ({ esearchCount }) => {
      if (esearchCount === 1) return { esearchresult: { ERROR: 'Invalid query syntax' } };
      return { esearchresult: { count: '7', idlist: ['39000001'] } };
    },
  });
  const llm = fakeClient([
    { data: { ...PLANNER, pubmed_query: '("broken"[Title/Abstract]' } },
    { data: SYNTHESIS_OK },
  ]);
  const events = [];
  await runChat({ message: QUESTION, history: [], emit: (event) => events.push(event), client: llm });

  const result = finalResult(events);
  assert.equal(result.kind, 'answer');
  assert.equal(llm.calls.length, 2);
  assert.equal(fetchCalls.length, 3);
  assert.equal(fetchCalls[0].endpoint, 'esearch.fcgi');
  assert.ok(fetchCalls[1].term.startsWith('("exercise"[Title/Abstract] AND "blood pressure"[Title/Abstract])'));
  assert.equal(result.search.total_results, 7);
  assert.equal(result.grounding.grounded, true);
});

test('runChat keeps trying candidates when PubMed returns only filtered-out records', async (t) => {
  config.citationAudit = false;
  const fetchCalls = stubPubmed(t, {
    esearch: () => ({ esearchresult: { count: '1', idlist: ['39000002'] } }),
    efetch: () => xmlResponse(RETRACTED_ONLY_XML),
  });
  const llm = fakeClient([{ data: PLANNER }]);
  const events = [];
  await runChat({ message: QUESTION, history: [], emit: (event) => events.push(event), client: llm });

  const result = finalResult(events);
  assert.equal(result.kind, 'no_results');
  assert.equal(result.search.total_results, 1);
  assert.equal(result.search.reviewed, 0);
  assert.ok(
    result.search.executed_query.startsWith(
      '("regular"[Title/Abstract] AND "exercise"[Title/Abstract] AND "lower"[Title/Abstract] AND "blood"[Title/Abstract] AND "pressure"[Title/Abstract])',
    ),
  );
  assert.equal(fetchCalls.filter((call) => call.endpoint === 'esearch.fcgi').length, 3);
  assert.equal(fetchCalls.filter((call) => call.endpoint === 'efetch.fcgi').length, 3);
  assert.equal(llm.calls.length, 1);
});

test('runChat drops invalid claims and promotes a valid finding', async (t) => {
  config.citationAudit = false;
  stubPubmed(t);
  const synthesis = {
    bottom_line: { text: 'Exercise prevents all cardiovascular disease.', citations: [] },
    findings: [
      {
        text: 'A meta-analysis of 12 randomized trials found aerobic exercise lowered systolic blood pressure by 4.80 mmHg.',
        citations: [1],
      },
      { text: 'Exercise reduced events by 99% in every group.', citations: [1] },
    ],
    conflicts: [],
    limitations: [],
    evidence_level: 'moderate',
    evidence_level_reason: 'Single meta-analysis.',
  };
  const llm = fakeClient([{ data: PLANNER }, { data: synthesis }]);
  const events = [];
  await runChat({ message: QUESTION, history: [], emit: (event) => events.push(event), client: llm });

  const result = finalResult(events);
  assert.equal(result.kind, 'answer');
  assert.equal(result.grounding.grounded, true);
  assert.equal(result.grounding.summary_promoted, true);
  assert.equal(result.grounding.claims_removed, 2);
  assert.equal(result.grounding.claims, 1);
  assert.equal(result.answer.bottom_line.text, synthesis.findings[0].text);
  assert.deepEqual(result.answer.bottom_line.citations, [1]);
  assert.deepEqual(result.answer.findings, []);
  assert.equal(result.answer.citations_validated, true);
  assert.equal(result.sources[0].cited, true);
});

test('runChat returns a safe ungrounded fallback when no claim survives validation', async (t) => {
  config.citationAudit = false;
  stubPubmed(t);
  const badSynthesis = {
    bottom_line: { text: 'Exercise cures hypertension in 999 days.', citations: [1] },
    findings: [{ text: 'Exercise is always safe for everyone.', citations: [] }],
    conflicts: [],
    limitations: [{ text: 'Uncited limitation.', citations: [] }],
    evidence_level: 'high',
    evidence_level_reason: 'Strong evidence.',
  };

  const buildLlm = () => fakeClient([{ data: PLANNER }, { data: badSynthesis }]);
  const llm = buildLlm();
  const events = [];
  await runChat({ message: QUESTION, history: [], emit: (event) => events.push(event), client: llm });

  const result = finalResult(events);
  assert.equal(result.kind, 'answer');
  assert.equal(result.grounding.grounded, false);
  assert.equal(result.grounding.claims, 0);
  assert.equal(result.grounding.claims_removed, 3);
  assert.equal(result.grounding.summary_promoted, false);
  assert.equal(result.answer.citations_validated, false);
  assert.deepEqual(result.answer.bottom_line.citations, []);
  assert.match(result.answer.bottom_line.text, /could not be generated/i);
  assert.equal(result.answer.evidence_level, 'insufficient');
  assert.deepEqual(result.answer.findings, []);
  assert.equal(result.sources[0].cited, false);

  // An ungrounded result must not be cached; the next request tries again.
  const secondLlm = buildLlm();
  const secondEvents = [];
  await runChat({ message: QUESTION, history: [], emit: (event) => secondEvents.push(event), client: secondLlm });
  assert.equal(secondLlm.calls.length, 2);
  assert.equal(finalResult(secondEvents).meta.cached, false);
  assert.equal(finalResult(secondEvents).grounding.grounded, false);
});

test('runChat includes the citation audit when enabled and revises the answer', async (t) => {
  const originalAudit = config.citationAudit;
  config.citationAudit = true;
  t.after(() => {
    config.citationAudit = originalAudit;
  });
  stubPubmed(t);
  t.mock.method(console, 'warn', () => {});

  const audit = {
    checks: [
      { id: 'bottom_line', verdict: 'not_supported', reason: 'Overstates the effect.' },
      { id: 'finding_1', verdict: 'supported', reason: 'Directly stated in the abstract.' },
      { id: 'limitation_1', verdict: 'supported', reason: 'Directly stated in the abstract.' },
    ],
  };
  const llm = fakeClient([{ data: PLANNER }, { data: SYNTHESIS_OK }, { data: audit }]);
  const events = [];
  await runChat({ message: QUESTION, history: [], emit: (event) => events.push(event), client: llm });

  assert.deepEqual(statusStages(events), ['planning', 'searching', 'reading', 'synthesizing', 'verifying']);
  const result = finalResult(events);
  assert.deepEqual(llm.calls.map((call) => call.purpose), ['planner', 'synthesis', 'citation-audit']);
  assert.match(llm.calls[2].user, /CLAIM bottom_line/);
  assert.match(llm.calls[2].user, /CLAIM finding_1/);
  assert.match(llm.calls[2].user, /CLAIM limitation_1/);

  assert.equal(result.grounding.grounded, true);
  assert.equal(result.grounding.audit, 'revised');
  assert.equal(result.grounding.claims_removed, 1);
  assert.equal(result.grounding.summary_promoted, true);
  assert.equal(result.grounding.claims, 2);
  assert.equal(result.answer.bottom_line.text, SYNTHESIS_OK.findings[0].text);
  assert.deepEqual(result.answer.findings, []);
  assert.equal(result.answer.limitations.length, 1);
  assert.deepEqual(result.answer.used_sources, [1]);
  assert.equal(result.answer.citations_validated, true);
});

test('runChat passes when the optional audit supports every claim', async (t) => {
  const originalAudit = config.citationAudit;
  config.citationAudit = true;
  t.after(() => {
    config.citationAudit = originalAudit;
  });
  stubPubmed(t);

  const audit = {
    checks: [
      { id: 'bottom_line', verdict: 'supported', reason: 'Supported.' },
      { id: 'finding_1', verdict: 'supported', reason: 'Supported.' },
      { id: 'limitation_1', verdict: 'supported', reason: 'Supported.' },
    ],
  };
  const llm = fakeClient([{ data: PLANNER }, { data: SYNTHESIS_OK }, { data: audit }]);
  const events = [];
  await runChat({ message: QUESTION, history: [], emit: (event) => events.push(event), client: llm });
  const result = finalResult(events);
  assert.equal(result.grounding.audit, 'passed');
  assert.equal(result.grounding.grounded, true);
  assert.equal(result.grounding.claims, 3);
  assert.equal(result.grounding.claims_removed, 0);
  assert.equal(result.answer.bottom_line.text, SYNTHESIS_OK.bottom_line.text);
});

test('runChat returns the safe fallback when the audit rejects every claim', async (t) => {
  const originalAudit = config.citationAudit;
  config.citationAudit = true;
  t.after(() => {
    config.citationAudit = originalAudit;
  });
  stubPubmed(t);
  t.mock.method(console, 'warn', () => {});

  const audit = {
    checks: [
      { id: 'bottom_line', verdict: 'not_supported', reason: 'No.' },
      { id: 'finding_1', verdict: 'not_supported', reason: 'No.' },
      { id: 'limitation_1', verdict: 'not_supported', reason: 'No.' },
    ],
  };
  const llm = fakeClient([{ data: PLANNER }, { data: SYNTHESIS_OK }, { data: audit }]);
  const events = [];
  await runChat({ message: QUESTION, history: [], emit: (event) => events.push(event), client: llm });
  const result = finalResult(events);
  assert.equal(result.kind, 'answer');
  assert.equal(result.grounding.audit, 'revised');
  assert.equal(result.grounding.grounded, false);
  assert.equal(result.grounding.claims, 0);
  assert.equal(result.answer.citations_validated, false);
  assert.match(result.answer.bottom_line.text, /could not be generated/i);
  assert.equal(result.sources[0].cited, false);
});

test('runChat keeps the validated answer when the optional audit call fails', async (t) => {
  const originalAudit = config.citationAudit;
  config.citationAudit = true;
  t.after(() => {
    config.citationAudit = originalAudit;
  });
  stubPubmed(t);
  const warn = t.mock.method(console, 'warn', () => {});

  const llm = fakeClient([
    { data: PLANNER },
    { data: SYNTHESIS_OK },
    new LLMError('The language model returned malformed JSON.', { code: 'LLM_BAD_OUTPUT', fallbackEligible: true }),
  ]);
  const events = [];
  await runChat({ message: QUESTION, history: [], emit: (event) => events.push(event), client: llm });

  const result = finalResult(events);
  assert.equal(result.kind, 'answer');
  assert.equal(result.grounding.grounded, true);
  assert.equal(result.grounding.audit, 'unavailable');
  assert.equal(result.grounding.claims, 3);
  assert.equal(result.answer.bottom_line.text, SYNTHESIS_OK.bottom_line.text);
  assert.equal(result.answer.citations_validated, true);
  assert.ok(warn.mock.calls.some((call) => String(call.arguments[0]).includes('Optional citation audit unavailable')));
});

test('runChat propagates an aborted audit instead of swallowing it', async (t) => {
  const originalAudit = config.citationAudit;
  config.citationAudit = true;
  t.after(() => {
    config.citationAudit = originalAudit;
  });
  stubPubmed(t);

  const llm = fakeClient([
    { data: PLANNER },
    { data: SYNTHESIS_OK },
    new LLMError('Request was cancelled.', { code: 'ABORTED' }),
  ]);
  const events = [];
  await assert.rejects(
    runChat({ message: QUESTION, history: [], emit: (event) => events.push(event), client: llm }),
    (error) => error.code === 'ABORTED',
  );
  assert.equal(events.some((event) => event.type === 'result'), false);
  assert.equal(statusStages(events).at(-1), 'verifying');
});

test('runChat propagates planner failures without emitting a result', async (t) => {
  config.citationAudit = false;
  const fetchCalls = stubPubmed(t);
  const rateLimit = new LLMError('Quota exceeded.', { code: 'LLM_RATE_LIMITED', status: 429, retryAfterSeconds: 30 });
  const llm = fakeClient([rateLimit]);
  const events = [];
  await assert.rejects(
    runChat({ message: QUESTION, history: [], emit: (event) => events.push(event), client: llm }),
    (error) => error === rateLimit,
  );
  assert.deepEqual(statusStages(events), ['planning']);
  assert.equal(events.some((event) => event.type === 'result'), false);
  assert.equal(fetchCalls.length, 0);
});

test('runChat propagates PubMed failures from the search step', async (t) => {
  config.citationAudit = false;
  const originalFetch = globalThis.fetch;
  clearAnswerCache();
  globalThis.fetch = async () => new Response('upstream down', { status: 500 });
  t.after(() => {
    globalThis.fetch = originalFetch;
    clearAnswerCache();
  });
  const llm = fakeClient([{ data: PLANNER }]);
  const events = [];
  await assert.rejects(
    runChat({ message: QUESTION, history: [], emit: (event) => events.push(event), client: llm }),
    (error) => error.code === 'PUBMED_HTTP',
  );
  assert.deepEqual(statusStages(events), ['planning', 'searching']);
  assert.equal(llm.calls.length, 1);
});
