import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAudit,
  buildUngroundedAnswer,
  cleanInlineText,
  evidenceProfile,
  flattenClaims,
  normalizeClaim,
  normalizePlan,
  validateSynthesis,
} from '../server/evidence.js';
import { makeSource } from './fixtures.js';

const source1 = makeSource({
  id: 1,
  abstract: 'In a randomised trial of 200 adults with hypertension, aerobic exercise lowered systolic blood pressure by 5 mmHg compared with usual care.',
});
const source2 = makeSource({
  id: 2,
  abstract: 'In 150 adults, 8 weeks of resistance training lowered diastolic blood pressure by 3.2 mmHg.',
});
const source3 = makeSource({
  id: 3,
  studyDesign: 'Meta-analysis',
  abstract: 'A meta-analysis of 18 trials with 1,500 adults found that exercise lowered systolic blood pressure by 6 mmHg.',
});
const review = makeSource({ id: 4, studyDesign: 'Review', abstract: 'This narrative review discusses exercise and blood pressure in adults, citing 40 studies.' });
const observational = makeSource({
  id: 5,
  studyDesign: 'Observational study',
  abstract: 'In a cohort of 4,000 adults followed for 10 years, regular walking was associated with lower systolic blood pressure by 2.1 mmHg.',
});
const sources = [source1, source2, source3, review, observational];
const sourceById = new Map(sources.map((source) => [source.id, source]));

const claim = (text, citations) => ({ text, citations });

test('cleanInlineText strips markdown while keeping sentence punctuation', () => {
  assert.equal(cleanInlineText('## Heading\n- **Bold** item with `code`\n[link](https://example.com)'), 'Heading Bold item with code link');
  assert.equal(cleanInlineText('  a\r\n  b  '), 'a b');
  assert.equal(cleanInlineText(null), '');
});

test('normalizeClaim merges array and inline citations and removes bracket markers', () => {
  const result = normalizeClaim(
    claim('Aerobic exercise lowered systolic blood pressure by **5 mmHg** in 200 adults [1].', [1, '1', 99, 2]),
    { sourceById },
  );
  assert.equal(result.error, null);
  assert.equal(result.claim.text, 'Aerobic exercise lowered systolic blood pressure by 5 mmHg in 200 adults.');
  assert.deepEqual(result.claim.citations, [1, 2]);
});

test('normalizeClaim expands small inline citation ranges', () => {
  const result = normalizeClaim(claim('Exercise may lower blood pressure [1-2].', []), { sourceById });
  assert.deepEqual(result.claim.citations, [1, 2]);
  assert.equal(result.claim.text, 'Exercise may lower blood pressure.');
});

test('normalizeClaim rejects claims without a valid citation', () => {
  assert.match(normalizeClaim(claim('Exercise lowers blood pressure.', []), { sourceById }).error, /no valid citations/);
  assert.match(normalizeClaim(claim('Exercise lowers blood pressure.', [99]), { sourceById }).error, /no valid citations/);
  assert.equal(normalizeClaim(null, { sourceById }).claim, null);
  assert.equal(normalizeClaim(claim('   ', [1]), { sourceById }).claim, null);
  assert.match(normalizeClaim(claim('Hi [1].', []), { sourceById }).error, /too short/);
});

test('normalizeClaim rejects numbers that are absent from the cited abstracts', () => {
  const fabricated = normalizeClaim(claim('Exercise lowered systolic blood pressure by 9.5 mmHg in 200 adults.', [1]), { sourceById });
  assert.equal(fabricated.claim, null);
  assert.match(fabricated.error, /9\.5/);

  // The number exists only in a different abstract than the one cited.
  const uncited = normalizeClaim(claim('Exercise lowered systolic blood pressure by 6 mmHg in 200 adults.', [1]), { sourceById });
  assert.match(uncited.error, /6/);

  const present = normalizeClaim(claim('Exercise lowered systolic blood pressure by 6 mmHg in 200 adults.', [3]), { sourceById });
  // 200 is not in source 3, so the claim is still rejected.
  assert.match(present.error, /200/);
});

test('normalizeClaim handles comma-formatted numbers and numeric equivalence', () => {
  const result = normalizeClaim(claim('In 200 adults, aerobic exercise lowered systolic blood pressure by 5.0 mmHg.', [1]), { sourceById });
  assert.equal(result.claim.text, 'In 200 adults, aerobic exercise lowered systolic blood pressure by 5.0 mmHg.');
  const commaSource = makeSource({ id: 9, abstract: 'In a cohort of 4,000 adults, walking was associated with a 2.1 mmHg lower blood pressure.' });
  const commaClaim = normalizeClaim(claim('Among 4,000 adults, walking was associated with a 2.1 mmHg lower blood pressure.', [9]), {
    sourceById: new Map([[9, commaSource]]),
  });
  assert.equal(commaClaim.error, null);
});

test('normalizeClaim accepts claims that contain no numbers', () => {
  const result = normalizeClaim(claim('Exercise is recommended for adults with hypertension.', [1]), { sourceById });
  assert.equal(result.error, null);
});

test('normalizePlan sanitizes planner output and applies defaults', () => {
  const plan = normalizePlan(
    {
      is_medical: true,
      standalone_question: '  Does **exercise** lower blood pressure?  ',
      pubmed_query: 'Query: ("exercise"[Title/Abstract])\nAND ("blood pressure"[Title/Abstract])',
      core_terms: ['exercise', 'blood pressure', 'hypertension', '', 'a', 'extra'],
    },
    'original question',
  );
  assert.deepEqual(plan, {
    isMedical: true,
    standalone: 'Does exercise lower blood pressure?',
    pubmedQuery: '("exercise"[Title/Abstract]) AND ("blood pressure"[Title/Abstract])',
    coreTerms: ['exercise', 'blood pressure', 'hypertension', 'extra'],
  });

  const fallback = normalizePlan({ is_medical: false, standalone_question: '', pubmed_query: '', core_terms: 'nope' }, 'Hello there');
  assert.equal(fallback.isMedical, false);
  assert.equal(fallback.standalone, 'Hello there');
  assert.equal(fallback.pubmedQuery, '');
  assert.deepEqual(fallback.coreTerms, []);

  assert.equal(normalizePlan(null, 'Hi').standalone, 'Hi');
});

test('validateSynthesis keeps a fully cited answer and recomputes used_sources', () => {
  const raw = {
    bottom_line: claim('Exercise lowers blood pressure in adults with hypertension.', [3, 1, 1]),
    findings: [
      claim('Aerobic exercise lowered systolic blood pressure by 5 mmHg in 200 adults.', [1]),
      claim('A meta-analysis of 18 trials with 1,500 adults found a 6 mmHg reduction in systolic blood pressure.', [3]),
    ],
    conflicts: [],
    limitations: [claim('The cited trial enrolled only 200 adults.', [1])],
    evidence_level: 'high',
    evidence_level_reason: 'Supported by a meta-analysis and a randomised trial.',
  };
  const result = validateSynthesis(raw, sources);
  assert.equal(result.ungrounded, false);
  assert.equal(result.promoted, false);
  assert.deepEqual(result.dropped, []);
  assert.deepEqual(result.answer.bottom_line.citations, [3, 1]);
  assert.equal(result.answer.findings.length, 2);
  assert.equal(result.answer.evidence_level, 'high');
  assert.deepEqual(result.answer.used_sources, [1, 3]);
});

test('validateSynthesis drops invalid claims and caps claim counts', () => {
  const raw = {
    bottom_line: claim('Exercise lowers blood pressure in adults with hypertension.', [3]),
    findings: [
      claim('Uncited finding one.', []),
      claim('Number mismatch finding two is 77 mmHg.', [1]),
      ...[1, 2, 3, 4, 5, 6].map(() => claim('Exercise is associated with lower blood pressure in adults.', [1])),
    ],
    conflicts: [
      claim('Conflict A about 5 mmHg in 200 adults.', [1]),
      claim('Conflict B about 5 mmHg in 200 adults.', [1]),
      claim('Conflict C about 5 mmHg in 200 adults.', [1]),
    ],
    limitations: [
      claim('Limitation A about 200 adults.', [1]),
      claim('Limitation B about 200 adults.', [1]),
      claim('Limitation C about 200 adults.', [1]),
      claim('Limitation D about 200 adults.', [1]),
    ],
    evidence_level: 'moderate',
  };
  const result = validateSynthesis(raw, sources);
  assert.equal(result.answer.findings.length, 5);
  assert.equal(result.answer.conflicts.length, 2);
  assert.equal(result.answer.limitations.length, 3);
  assert.equal(result.dropped.length, 5);
  assert.ok(result.dropped.some((item) => /no valid citations/.test(item.reason)));
  assert.ok(result.dropped.some((item) => /Numeric value not found/.test(item.reason)));
  assert.ok(result.dropped.some((item) => /More than 5 finding claims/.test(item.reason)));
  assert.ok(result.dropped.some((item) => /More than 3 limitation claims/.test(item.reason)));
});

test('validateSynthesis promotes the first valid finding when the bottom line is invalid', () => {
  const raw = {
    bottom_line: claim('Exercise cures hypertension.', []),
    findings: [
      claim('Unsupported finding with 999 participants.', [1]),
      claim('Aerobic exercise lowered systolic blood pressure by 5 mmHg in 200 adults.', [1]),
      claim('Resistance training lowered diastolic blood pressure by 3.2 mmHg over 8 weeks in 150 adults.', [2]),
    ],
    conflicts: [],
    limitations: [],
    evidence_level: 'moderate',
  };
  const result = validateSynthesis(raw, sources);
  assert.equal(result.ungrounded, false);
  assert.equal(result.promoted, true);
  assert.equal(result.answer.bottom_line.text, 'Aerobic exercise lowered systolic blood pressure by 5 mmHg in 200 adults.');
  assert.deepEqual(result.answer.bottom_line.citations, [1]);
  assert.equal(result.answer.findings.length, 1);
  assert.deepEqual(result.answer.used_sources, [1, 2]);
  assert.equal(result.answer.evidence_level, 'moderate');
});

test('validateSynthesis returns a safe ungrounded answer when no claim survives', () => {
  const raw = {
    bottom_line: claim('Exercise cures everything in 999 days.', [1]),
    findings: [claim('No citation finding.', [])],
    evidence_level: 'high',
    evidence_level_reason: 'Apparently strong.',
  };
  const result = validateSynthesis(raw, sources);
  assert.equal(result.ungrounded, true);
  assert.equal(result.promoted, false);
  assert.deepEqual(result.answer.bottom_line.citations, []);
  assert.deepEqual(result.answer.findings, []);
  assert.equal(result.answer.evidence_level, 'insufficient');
  assert.match(result.answer.evidence_level_reason, /did not contain a claim that passed citation validation/);
});

test('validateSynthesis caps a high grade unsupported by the cited designs', () => {
  const singleRct = validateSynthesis(
    {
      bottom_line: claim('Exercise lowers blood pressure in adults.', [1]),
      findings: [],
      conflicts: [],
      limitations: [],
      evidence_level: 'high',
      evidence_level_reason: 'A strong trial.',
    },
    sources,
  );
  assert.equal(singleRct.answer.evidence_level, 'moderate');
  assert.match(singleRct.answer.evidence_level_reason, /Downgraded/);
  assert.doesNotMatch(singleRct.answer.evidence_level_reason, /\.\./);

  const twoRcts = validateSynthesis(
    {
      bottom_line: claim('Exercise lowers blood pressure in adults.', [1, 2]),
      findings: [],
      conflicts: [],
      limitations: [],
      evidence_level: 'high',
      evidence_level_reason: 'Two randomised trials agree.',
    },
    sources,
  );
  assert.equal(twoRcts.answer.evidence_level, 'high');

  const metaOnly = validateSynthesis(
    {
      bottom_line: claim('Exercise lowers blood pressure in adults.', [3]),
      findings: [],
      conflicts: [],
      limitations: [],
      evidence_level: 'high',
      evidence_level_reason: 'Meta-analysis.',
    },
    sources,
  );
  assert.equal(metaOnly.answer.evidence_level, 'high');

  const reviewOnly = validateSynthesis(
    {
      bottom_line: claim('Exercise may lower blood pressure in adults.', [4]),
      findings: [],
      conflicts: [],
      limitations: [],
      evidence_level: 'high',
      evidence_level_reason: 'Review.',
    },
    sources,
  );
  assert.equal(reviewOnly.answer.evidence_level, 'moderate');
  assert.match(reviewOnly.answer.evidence_level_reason, /Downgraded/);

  const cohortOnly = validateSynthesis(
    {
      bottom_line: claim('Walking is associated with lower blood pressure in adults.', [5]),
      findings: [],
      conflicts: [],
      limitations: [],
      evidence_level: 'high',
      evidence_level_reason: 'Cohort.',
    },
    sources,
  );
  assert.equal(cohortOnly.answer.evidence_level, 'moderate');
});

test('validateSynthesis defaults invalid evidence levels to low and supplies a reason', () => {
  const result = validateSynthesis(
    {
      bottom_line: claim('Exercise lowers blood pressure in adults.', [1]),
      findings: [],
      conflicts: [],
      limitations: [],
      evidence_level: 'very high',
      evidence_level_reason: '',
    },
    sources,
  );
  assert.equal(result.answer.evidence_level, 'low');
  assert.equal(result.answer.evidence_level_reason, 'Graded from the study designs of the cited abstracts.');
  assert.ok(result.errors.some((message) => /Invalid evidence level/.test(message)));
});

test('flattenClaims produces stable claim IDs', () => {
  const answer = {
    bottom_line: claim('Bottom line.', [1]),
    findings: [claim('Finding one.', [1]), claim('Finding two.', [2])],
    conflicts: [claim('Conflict one.', [1])],
    limitations: [claim('Limit one.', [2]), claim('Limit two.', [2])],
  };
  assert.deepEqual(
    flattenClaims(answer).map((item) => item.id),
    ['bottom_line', 'finding_1', 'finding_2', 'conflict_1', 'limitation_1', 'limitation_2'],
  );
  assert.deepEqual(flattenClaims({ bottom_line: { text: 'x', citations: [] }, findings: [], conflicts: [], limitations: [] }), []);
});

test('applyAudit reports passed when every claim is supported', () => {
  const answer = {
    bottom_line: claim('Bottom line.', [1]),
    findings: [claim('Finding one.', [1])],
    conflicts: [],
    limitations: [],
    evidence_level: 'moderate',
    evidence_level_reason: 'Reason.',
    used_sources: [1],
  };
  const result = applyAudit(
    answer,
    {
      checks: [
        { id: 'bottom_line', verdict: 'supported', reason: 'Matches.' },
        { id: 'finding_1', verdict: 'supported', reason: 'Matches.' },
        { id: 'bogus', verdict: 'not_supported', reason: 'Ignored.' },
      ],
    },
    sources,
  );
  assert.equal(result.audit, 'passed');
  assert.equal(result.rejected.length, 0);
  assert.equal(result.promoted, false);
  assert.equal(result.answer, answer);
});

test('applyAudit removes unsupported claims and promotes a supported finding', () => {
  const answer = {
    bottom_line: claim('Bottom line.', [1, 2]),
    findings: [claim('Finding one.', [1]), claim('Finding two.', [2])],
    conflicts: [claim('Conflict one.', [1])],
    limitations: [claim('Limit one.', [2])],
    evidence_level: 'moderate',
    evidence_level_reason: 'Reason.',
    used_sources: [1, 2],
  };
  const result = applyAudit(
    answer,
    {
      checks: [
        { id: 'bottom_line', verdict: 'not_supported', reason: 'Overstated.' },
        { id: 'finding_1', verdict: 'supported', reason: 'Matches.' },
        { id: 'finding_2', verdict: 'not_supported', reason: 'Wrong number.' },
        { id: 'conflict_1', verdict: 'supported', reason: 'Matches.' },
        // limitation_1 is omitted, so it is treated as unsupported.
      ],
    },
    sources,
  );
  assert.equal(result.audit, 'revised');
  assert.equal(result.promoted, true);
  assert.equal(result.answer.bottom_line.text, 'Finding one.');
  assert.equal(result.answer.findings.length, 0);
  assert.equal(result.answer.conflicts.length, 1);
  assert.equal(result.answer.limitations.length, 0);
  assert.deepEqual(result.answer.used_sources, [1]);
  assert.deepEqual(result.rejected.map((item) => item.id).sort(), ['bottom_line', 'finding_2', 'limitation_1']);
  assert.equal(result.rejected.find((item) => item.id === 'bottom_line').reason, 'Overstated.');
});

test('applyAudit returns the safe fallback when no claim is supported', () => {
  const answer = {
    bottom_line: claim('Bottom line.', [1]),
    findings: [claim('Finding one.', [1])],
    conflicts: [],
    limitations: [],
    evidence_level: 'low',
    evidence_level_reason: 'Reason.',
  };
  const result = applyAudit(
    answer,
    {
      checks: [
        { id: 'bottom_line', verdict: 'not_supported', reason: 'No.' },
        { id: 'finding_1', verdict: 'not_supported', reason: 'No.' },
      ],
    },
    sources,
  );
  assert.equal(result.audit, 'revised');
  assert.deepEqual(result.answer.bottom_line.citations, []);
  assert.equal(result.answer.evidence_level, 'insufficient');
  assert.match(result.answer.evidence_level_reason, /optional citation audit/);
});

test('small helpers: buildUngroundedAnswer and evidenceProfile', () => {
  const fallback = buildUngroundedAnswer();
  assert.equal(fallback.evidence_level, 'insufficient');
  assert.match(fallback.bottom_line.text, /could not be generated/);
  assert.equal(evidenceProfile(sources), '2 Randomized controlled trial, 1 Meta-analysis, 1 Review, 1 Observational study');
});
