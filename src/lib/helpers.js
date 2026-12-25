export const STAGES = [
  { key: 'planning', label: 'Understanding your question' },
  { key: 'searching', label: 'Searching PubMed' },
  { key: 'reading', label: 'Reading the abstracts' },
  { key: 'synthesizing', label: 'Writing a grounded answer' },
  { key: 'verifying', label: 'Auditing every citation' },
];

export const EXAMPLES = [
  'Does regular exercise lower blood pressure in adults?',
  'Are GLP-1 receptor agonists effective for weight loss without diabetes?',
  'Does vitamin D prevent respiratory tract infections?',
  'Is cognitive behavioral therapy effective for chronic insomnia?',
];

export const EVIDENCE_META = {
  high: {
    label: 'High evidence',
    short: 'High',
    description: 'Consistent findings from multiple randomised trials or meta-analyses / systematic reviews.',
  },
  moderate: {
    label: 'Moderate evidence',
    short: 'Moderate',
    description: 'Direct evidence from a single trial, a review with caveats, or consistent observational studies.',
  },
  low: {
    label: 'Low evidence',
    short: 'Low',
    description: 'Early, indirect, conflicting, very small, or observational evidence with limited replication.',
  },
  insufficient: {
    label: 'Insufficient evidence',
    short: 'Insufficient',
    description: 'The retrieved abstracts do not directly answer the question.',
  },
};

export function newId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function deriveTitle(question) {
  const clean = String(question || '').replace(/\s+/g, ' ').trim().replace(/[?.!]+$/, '');
  if (!clean) return 'Untitled brief';
  if (clean.length <= 52) return clean;
  const slice = clean.slice(0, 52);
  const lastSpace = slice.lastIndexOf(' ');
  return `${(lastSpace > 28 ? slice.slice(0, lastSpace) : slice).trim()}…`;
}

export function formatRelativeTime(timestamp) {
  const then = new Date(timestamp).getTime();
  if (!Number.isFinite(then)) return '';
  const seconds = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (seconds < 60) return 'Just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days}d ago`;
  const date = new Date(then);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return '<1s';
  return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s`;
}

export function formatNumber(value) {
  if (!Number.isFinite(value)) return '';
  return value.toLocaleString('en-US');
}

/** Plain-text conversation memory passed to the query planner for follow-ups. */
export function buildHistory(messages) {
  const turns = [];
  for (const message of messages) {
    if (message.pending || message.error || message.stopped) continue;
    if (message.role === 'user') {
      turns.push({ role: 'user', content: message.content });
    } else if (message.result?.kind === 'answer') {
      const answer = message.result.answer;
      const parts = [answer.bottom_line?.text, ...(answer.findings || []).slice(0, 2).map((f) => f.text)].filter(Boolean);
      turns.push({ role: 'assistant', content: parts.join(' ') });
    } else if (message.result?.message) {
      turns.push({ role: 'assistant', content: message.result.message });
    }
  }
  return turns.slice(-6);
}

function citationLabel(ids) {
  if (!ids || ids.length === 0) return '';
  return ` ${ids.map((id) => `[${id}]`).join(' ')}`;
}

/** Build a citation-preserving plain-text version of an evidence brief for copying. */
export function answerToPlainText(result) {
  const { answer, sources, grounding, meta } = result;
  const lines = [];
  if (!grounding?.grounded) {
    lines.push(result.answer?.bottom_line?.text || 'No citation-checked summary was produced.');
  } else {
    lines.push(`BOTTOM LINE\n${answer.bottom_line.text}${citationLabel(answer.bottom_line.citations)}`);
    if (answer.findings?.length) {
      lines.push('', 'WHAT THE EVIDENCE SHOWS');
      answer.findings.forEach((item, index) => lines.push(`${index + 1}. ${item.text}${citationLabel(item.citations)}`));
    }
    if (answer.conflicts?.length) {
      lines.push('', 'WHERE THE EVIDENCE CONFLICTS');
      answer.conflicts.forEach((item) => lines.push(`- ${item.text}${citationLabel(item.citations)}`));
    }
    if (answer.limitations?.length) {
      lines.push('', 'LIMITATIONS');
      answer.limitations.forEach((item) => lines.push(`- ${item.text}${citationLabel(item.citations)}`));
    }
    const grade = EVIDENCE_META[answer.evidence_level]?.label || answer.evidence_level;
    lines.push('', `EVIDENCE GRADE: ${grade}`, answer.evidence_level_reason || '');
  }

  if (sources?.length) {
    lines.push('', 'SOURCES');
    for (const source of sources) {
      const bits = [
        `[${source.id}]`,
        source.authorLine ? `${source.authorLine}` : '',
        `${source.title}`,
        `${source.journalAbbrev || source.journal}${source.year ? ` (${source.year})` : ''}.`,
        `PMID ${source.pmid}.`,
        source.doi ? `https://doi.org/${source.doi}` : source.url,
      ].filter(Boolean);
      lines.push(bits.join(' '));
    }
  }
  lines.push('', 'MediCite evidence brief from PubMed abstracts. Research and education only — not medical advice.');
  if (meta?.model) lines.push(`Model: ${meta.model}`);
  return lines.join('\n');
}

export async function copyToClipboard(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to the legacy path below.
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
