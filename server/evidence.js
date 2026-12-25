// Server-side validation and deterministic citation checks for model output.

const EVIDENCE_LEVELS = new Set(['high', 'moderate', 'low', 'insufficient']);
const NUMERIC_TOKEN = /\d+(?:,\d{3})*(?:\.\d+)?/g;

export function cleanInlineText(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/```[a-z]*|```/gi, ' ')
    .replace(/\*\*|__|`/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, '')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function toIntegerList(value) {
  const list = Array.isArray(value) ? value : [];
  return list
    .map((item) => {
      if (typeof item === 'number' && Number.isInteger(item)) return item;
      if (typeof item === 'string' && /^\s*\d+\s*$/.test(item)) return Number.parseInt(item, 10);
      return null;
    })
    .filter((item) => item !== null);
}

/** Pull numbers out of bracketed citation markers and remove the markers from prose. */
function extractInlineCitations(text) {
  const found = [];
  const withoutMarkers = text.replace(/\s*\[(\d+(?:\s*[,;–-]\s*\d+)*)\]/g, (_match, group) => {
    for (const part of group.split(/[,;]/)) {
      const range = part.split(/[–-]/).map((v) => v.trim());
      if (range.length === 2 && /^\d+$/.test(range[0]) && /^\d+$/.test(range[1])) {
        const start = Number(range[0]);
        const end = Number(range[1]);
        if (end >= start && end - start <= 20) {
          for (let n = start; n <= end; n += 1) found.push(n);
        }
      } else {
        for (const piece of range) if (/^\d+$/.test(piece)) found.push(Number(piece));
      }
    }
    return '';
  });
  return { text: withoutMarkers.replace(/\s+/g, ' ').trim(), ids: found };
}

function numericInText(text) {
  const normalized = String(text || '').replace(/(\d),(\d{3})(?!\d)/g, '$1$2');
  const tokens = normalized.match(NUMERIC_TOKEN) || [];
  const values = [];
  for (const token of tokens) {
    const clean = token.replace(/,/g, '');
    const value = Number.parseFloat(clean);
    if (Number.isFinite(value)) values.push({ token: clean, value });
  }
  return values;
}

function numberIsPresent(token, value, candidateValues) {
  return candidateValues.some((candidate) => candidate.token === token || Math.abs(candidate.value - value) <= 1e-9 * Math.max(1, Math.abs(value)));
}

/**
 * Normalize one claim and verify citation IDs. Numeric values are required to
 * appear in at least one cited abstract; fabricated or miscalculated numbers
 * cause the claim to be rejected.
 */
export function normalizeClaim(raw, { sourceById, requireNumbers = true }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { claim: null, error: 'Claim was not an object.' };

  const rawText = cleanInlineText(raw.text);
  if (!rawText) return { claim: null, error: 'Claim had no text.' };

  const { text, ids: inlineIds } = extractInlineCitations(rawText);
  const mergedIds = [...toIntegerList(raw.citations), ...inlineIds];
  const citations = [];
  for (const id of mergedIds) {
    if (!sourceById.has(id)) continue;
    if (!citations.includes(id)) citations.push(id);
  }
  if (citations.length === 0) return { claim: null, error: 'Claim had no valid citations.' };
  if (text.length < 8) return { claim: null, error: 'Claim text was too short.' };

  if (requireNumbers) {
    const claimNumbers = numericInText(text);
    if (claimNumbers.length > 0) {
      const abstractValues = citations.flatMap((id) => numericInText(sourceById.get(id).abstract));
      const missing = claimNumbers.filter((num) => !numberIsPresent(num.token, num.value, abstractValues));
      if (missing.length > 0) {
        return {
          claim: null,
          error: `Numeric value not found in cited abstracts: ${[...new Set(missing.map((m) => m.token))].join(', ')}`,
        };
      }
    }
  }

  return { claim: { text, citations }, error: null };
}

export function normalizePlan(raw, originalMessage) {
  const isMedical = raw?.is_medical === true;
  const standalone = cleanInlineText(raw?.standalone_question).slice(0, 600) || originalMessage;
  const pubmedQuery = String(raw?.pubmed_query ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/```(?:text)?|```$/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:pubmed\s+)?query\s*:\s*/i, '')
    .trim()
    .slice(0, 900);
  const coreTerms = (Array.isArray(raw?.core_terms) ? raw.core_terms : [])
    .map((term) => cleanInlineText(term))
    .filter((term) => term.length >= 2)
    .slice(0, 5);
  return { isMedical, standalone, pubmedQuery, coreTerms };
}

function evidenceProfile(sources) {
  const counts = new Map();
  for (const source of sources) counts.set(source.studyDesign, (counts.get(source.studyDesign) || 0) + 1);
  return [...counts.entries()].map(([design, count]) => `${count} ${design}`).join(', ');
}

/** A conservative, non-factual message used only when grounded synthesis fails. */
export function buildUngroundedAnswer(reason = 'No citation-checked synthesis could be produced.') {
  return {
    bottom_line: {
      text: 'A reliable, citation-checked summary could not be generated for this question. The retrieved abstracts are listed below so you can review the primary sources directly.',
      citations: [],
    },
    findings: [],
    conflicts: [],
    limitations: [],
    evidence_level: 'insufficient',
    evidence_level_reason: reason,
    used_sources: [],
  };
}

/**
 * Validate and normalize a synthesis response.
 * Any claim without a valid citation (or with numbers absent from its cited
 * abstracts) is removed. If the bottom line is unusable, the first surviving
 * finding is promoted; if nothing survives, a safe fallback is returned.
 */
export function validateSynthesis(raw, sources) {
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const dropped = [];
  const errors = [];

  const collectClaims = (items, label, maxCount) => {
    const input = Array.isArray(items) ? items : [];
    const kept = [];
    input.forEach((item, index) => {
      if (kept.length >= maxCount) {
        dropped.push({ label: `${label} ${index + 1}`, reason: `More than ${maxCount} ${label} claims provided.` });
        return;
      }
      const { claim, error } = normalizeClaim(item, { sourceById });
      if (claim) kept.push(claim);
      else {
        dropped.push({ label: `${label} ${index + 1}`, reason: error });
        errors.push(error);
      }
    });
    return kept;
  };

  const bottomResult = normalizeClaim(raw?.bottom_line, { sourceById });
  let bottomLine = bottomResult.claim;
  if (!bottomLine) {
    dropped.push({ label: 'bottom line', reason: bottomResult.error || 'Invalid bottom line.' });
    errors.push(bottomResult.error || 'Invalid bottom line.');
  }

  const findings = collectClaims(raw?.findings, 'finding', 5);
  const conflicts = collectClaims(raw?.conflicts, 'conflict', 2);
  const limitations = collectClaims(raw?.limitations, 'limitation', 3);

  let promoted = false;
  if (!bottomLine) {
    if (findings.length > 0) {
      bottomLine = findings.shift();
      promoted = true;
    } else {
      return {
        answer: buildUngroundedAnswer('The model output did not contain a claim that passed citation validation.'),
        dropped,
        errors,
        promoted: false,
        ungrounded: true,
        evidenceLevelReason: '',
      };
    }
  }

  let level = EVIDENCE_LEVELS.has(raw?.evidence_level) ? raw.evidence_level : 'low';
  if (!EVIDENCE_LEVELS.has(raw?.evidence_level)) errors.push('Invalid evidence level returned.');

  const citedIds = new Set();
  for (const claim of [bottomLine, ...findings, ...conflicts, ...limitations]) {
    for (const id of claim.citations) citedIds.add(id);
  }
  const citedSources = [...citedIds].map((id) => sourceById.get(id)).filter(Boolean);
  const designs = citedSources.map((source) => source.studyDesign);
  const highTierCount = designs.filter((design) => ['Meta-analysis', 'Systematic review', 'Randomized controlled trial'].includes(design)).length;
  const hasSynthesisDesign = designs.some((design) => ['Meta-analysis', 'Systematic review'].includes(design));

  let reason = cleanInlineText(raw?.evidence_level_reason).slice(0, 400) || 'Graded from the study designs of the cited abstracts.';
  // Never let the model assign "high" without supportive trial/review designs.
  if (level === 'high' && (highTierCount === 0 || (highTierCount < 2 && !hasSynthesisDesign))) {
    level = 'moderate';
    reason = `${reason.replace(/[.\s]+$/, '')}. Downgraded because the cited evidence does not include multiple randomised trials or a meta-analysis or systematic review.`;
  }

  const answer = {
    bottom_line: bottomLine,
    findings,
    conflicts,
    limitations,
    evidence_level: level,
    evidence_level_reason: reason,
    used_sources: [...citedIds].sort((a, b) => a - b),
  };

  return {
    answer,
    dropped,
    errors,
    promoted,
    ungrounded: false,
    evidenceLevelReason: reason,
  };
}

/** Flatten the rendered answer into claims with stable IDs for the optional audit. */
export function flattenClaims(answer) {
  const claims = [];
  if (answer.bottom_line?.citations?.length) {
    claims.push({ id: 'bottom_line', text: answer.bottom_line.text, citations: answer.bottom_line.citations });
  }
  answer.findings?.forEach((claim, index) => {
    claims.push({ id: `finding_${index + 1}`, text: claim.text, citations: claim.citations });
  });
  answer.conflicts?.forEach((claim, index) => {
    claims.push({ id: `conflict_${index + 1}`, text: claim.text, citations: claim.citations });
  });
  answer.limitations?.forEach((claim, index) => {
    claims.push({ id: `limitation_${index + 1}`, text: claim.text, citations: claim.citations });
  });
  return claims;
}

/**
 * Apply the optional LLM audit. Unsupported findings are removed; an
 * unsupported bottom line is replaced by the first supported finding.
 */
export function applyAudit(answer, auditData, sources) {
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const checks = Array.isArray(auditData?.checks) ? auditData.checks : [];
  const verdicts = new Map();
  for (const check of checks) {
    if (check && typeof check.id === 'string') {
      verdicts.set(check.id, { verdict: check.verdict, reason: cleanInlineText(check.reason).slice(0, 240) });
    }
  }

  const claims = flattenClaims(answer);
  const supported = new Set();
  const rejected = [];
  for (const claim of claims) {
    const check = verdicts.get(claim.id);
    if (check?.verdict === 'supported') supported.add(claim.id);
    else rejected.push({ id: claim.id, text: claim.text, reason: check?.reason || 'No audit verdict was returned for this claim.' });
  }

  if (rejected.length === 0) return { answer, audit: 'passed', rejected: [], promoted: false };

  const next = {
    ...answer,
    bottom_line: supported.has('bottom_line') ? answer.bottom_line : null,
    findings: answer.findings.filter((_, index) => supported.has(`finding_${index + 1}`)),
    conflicts: answer.conflicts.filter((_, index) => supported.has(`conflict_${index + 1}`)),
    limitations: answer.limitations.filter((_, index) => supported.has(`limitation_${index + 1}`)),
  };

  let promoted = false;
  if (!next.bottom_line) {
    if (next.findings.length > 0) {
      next.bottom_line = next.findings.shift();
      promoted = true;
    } else {
      return { answer: buildUngroundedAnswer('No statement passed the optional citation audit.'), audit: 'revised', rejected, promoted: false };
    }
  }

  const used = new Set();
  for (const claim of [next.bottom_line, ...next.findings, ...next.conflicts, ...next.limitations]) {
    for (const id of claim.citations) if (sourceById.has(id)) used.add(id);
  }
  next.used_sources = [...used].sort((a, b) => a - b);
  if (next.findings.length === 0 && !promoted) {
    // The bottom line is supported, so the answer remains usable even with no findings.
  }
  return { answer: next, audit: 'revised', rejected, promoted };
}

export { evidenceProfile };
