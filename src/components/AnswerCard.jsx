import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Clock3,
  Copy,
  ExternalLink,
  Gauge,
  Info,
  Scale,
  Search,
  ShieldAlert,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';
import {
  EVIDENCE_META,
  answerToPlainText,
  copyToClipboard,
  formatDuration,
  formatNumber,
} from '../lib/helpers.js';

function CitationChips({ ids, anchorPrefix }) {
  if (!ids || ids.length === 0) return null;
  return (
    <span className="cite-chips">
      {ids.map((id) => {
        const targetId = `${anchorPrefix}-src-${id}`;
        return (
          <a
            key={id}
            className="cite-chip"
            href={`#${targetId}`}
            aria-label={`Jump to source ${id}`}
            onClick={(event) => {
              const target = document.getElementById(targetId);
              if (!target) return;
              event.preventDefault();
              const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
              target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
              target.classList.add('is-flashing');
              window.setTimeout(() => target.classList.remove('is-flashing'), 1200);
            }}
          >
            [{id}]
          </a>
        );
      })}
    </span>
  );
}

function EvidenceBadge({ level }) {
  const meta = EVIDENCE_META[level] || EVIDENCE_META.insufficient;
  return (
    <span className={`evidence-badge evidence-badge--${level}`} title={meta.description}>
      <span className="evidence-dot" aria-hidden="true" />
      {meta.label}
    </span>
  );
}

function journalCitation(source) {
  const parts = [];
  if (source.year) parts.push(source.year);
  let detail = source.volume || '';
  if (source.volume && source.issue) detail += `(${source.issue})`;
  if (detail && source.pages) detail += `:${source.pages}`;
  else if (!detail && source.pages) detail = source.pages;
  if (detail) parts.push(detail);
  const tail = parts.length > 0 ? ` ${parts.join(';')}.` : '';
  return `${source.journalAbbrev || source.journal}.${tail}`;
}

function SourceCard({ source, anchorPrefix }) {
  const anchorId = `${anchorPrefix}-src-${source.id}`;
  const paragraphs = String(source.abstract || '')
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
  const doiUrl = source.doi ? `https://doi.org/${encodeURI(source.doi)}` : '';

  return (
    <article id={anchorId} className={`source-card ${source.cited ? 'is-cited' : ''}`}>
      <div className="source-rail" aria-hidden="true">
        <span className="source-number">[{source.id}]</span>
        <span className="source-rail-line" />
      </div>
      <div className="source-body">
        <div className="source-tags">
          <span className="design-tag">{source.studyDesign}</span>
          {source.cited ? (
            <span className="cited-tag"><Check size={11} strokeWidth={2.8} /> Cited</span>
          ) : (
            <span className="reviewed-tag">Reviewed</span>
          )}
        </div>
        <h4 className="source-title">{source.title}</h4>
        <p className="source-authors">{source.authorLine || 'Authors not listed'}</p>
        <p className="source-journal">{journalCitation(source)}</p>
        <div className="source-links">
          <a href={source.url} target="_blank" rel="noopener noreferrer">
            PubMed <span className="sr-only">(opens in a new tab)</span>
            <ExternalLink size={12} />
          </a>
          <span className="source-pmid">PMID {source.pmid}</span>
          {doiUrl && (
            <a href={doiUrl} target="_blank" rel="noopener noreferrer">
              DOI <span className="sr-only">(opens in a new tab)</span>
              <ExternalLink size={12} />
            </a>
          )}
        </div>
        <details className="abstract-details">
          <summary>
            <span>Read abstract</span>
            <ChevronDown size={15} aria-hidden="true" />
          </summary>
          <div className="abstract-content">
            {paragraphs.map((paragraph, index) => (
              <p key={index}>{paragraph}</p>
            ))}
            {source.pubTypes?.length > 0 && (
              <p className="abstract-types">
                <span>Publication types:</span> {source.pubTypes.join(', ')}
              </p>
            )}
          </div>
        </details>
      </div>
    </article>
  );
}

function SearchDetails({ result }) {
  const { search, meta, grounding } = result;
  if (!search) return null;
  const auditText =
    grounding?.audit === 'passed'
      ? 'Passed'
      : grounding?.audit === 'revised'
        ? 'Applied (unsupported claims removed)'
        : grounding?.audit === 'unavailable'
          ? 'Requested, unavailable'
          : 'Off (optional)';
  return (
    <details className="search-details">
      <summary>
        <span className="search-summary-main">
          <Search size={15} aria-hidden="true" />
          How this brief was researched
        </span>
        <span className="search-summary-meta">
          {formatNumber(search.total_results)} matching articles · {search.reviewed} reviewed
        </span>
        <ChevronDown size={16} className="search-chevron" aria-hidden="true" />
      </summary>
      <div className="search-details-body">
        {result.standalone_question && result.standalone_question !== result.question && (
          <div className="detail-row">
            <span className="detail-label">Standalone question used for search</span>
            <p>{result.standalone_question}</p>
          </div>
        )}
        <div className="detail-row">
          <span className="detail-label">PubMed query executed</span>
          <code>{search.executed_query}</code>
        </div>
        <div className="detail-grid">
          <div><span>Total matches</span><strong>{formatNumber(search.total_results)}</strong></div>
          <div><span>Abstracts reviewed</span><strong>{search.reviewed}</strong></div>
          <div><span>Model</span><strong>{meta.model}</strong></div>
          <div><span>Citation audit</span><strong>{auditText}</strong></div>
        </div>
        <p className="detail-foot">
          PubMed was queried live through NCBI E-utilities. Records without abstracts and non-research notices
          (retractions, errata, editorials, letters, comments and news) were excluded before synthesis.
        </p>
      </div>
    </details>
  );
}

function LimitationsList({ items, anchorPrefix }) {
  return (
    <ul className="callout-list">
      {items.map((item, index) => (
        <li key={index}>
          <span>
            {item.text}
            <CitationChips ids={item.citations} anchorPrefix={anchorPrefix} />
          </span>
        </li>
      ))}
    </ul>
  );
}

export default function AnswerCard({ result, anchorPrefix }) {
  const { answer, sources, grounding, meta } = result;
  const [copyState, setCopyState] = useState('idle');
  const copyTimer = useRef(null);
  const grounded = Boolean(grounding?.grounded);
  const badge = EVIDENCE_META[answer.evidence_level] || EVIDENCE_META.insufficient;
  const citedCount = sources.filter((source) => source.cited).length;
  const orderedSources = [...sources].sort((a, b) => Number(b.cited) - Number(a.cited) || a.id - b.id);
  const removedCount = grounding?.claims_removed || 0;

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const handleCopy = async () => {
    window.clearTimeout(copyTimer.current);
    const ok = await copyToClipboard(answerToPlainText(result));
    setCopyState(ok ? 'copied' : 'failed');
    copyTimer.current = window.setTimeout(() => setCopyState('idle'), 2200);
  };

  const auditLabel = grounding?.audit === 'passed'
    ? 'Citation audit passed'
    : grounding?.audit === 'revised'
      ? 'Citations validated after audit'
      : 'Citations validated';
  const auditTitle = grounding?.audit === 'passed'
    ? 'An extra model-based audit checked every statement against its cited abstract.'
    : 'Every statement cites a retrieved abstract. Numbers in statements were found in the cited abstracts.';

  return (
    <article className="answer-card">
      <div className="answer-top">
        <div className="answer-top-left">
          <EvidenceBadge level={answer.evidence_level} />
          <span className="answer-stat">
            {citedCount} of {sources.length} source{sources.length === 1 ? '' : 's'} cited
          </span>
          {meta?.elapsed_ms != null && (
            <span className="answer-stat answer-stat--time">
              <Clock3 size={13} aria-hidden="true" />
              {formatDuration(meta.elapsed_ms)}
            </span>
          )}
        </div>
        <div className="answer-top-right">
          {grounded && (
            <span className={`validated-pill ${grounding?.audit === 'passed' ? 'is-audited' : ''}`} title={auditTitle}>
              <ShieldCheck size={14} aria-hidden="true" />
              {auditLabel}
            </span>
          )}
          <button
            type="button"
            className={`copy-btn ${copyState === 'copied' ? 'is-copied' : ''}`}
            onClick={handleCopy}
            aria-label="Copy evidence brief as text"
          >
            {copyState === 'copied' ? <Check size={15} /> : <Copy size={15} />}
            <span>{copyState === 'copied' ? 'Copied' : copyState === 'failed' ? 'Copy failed' : 'Copy'}</span>
          </button>
        </div>
      </div>

      {grounded ? (
        <>
          <section className="bottom-line" aria-label="Bottom line">
            <h3 className="section-label">Bottom line</h3>
            <p className="bottom-line-text">
              {answer.bottom_line.text}
              <CitationChips ids={answer.bottom_line.citations} anchorPrefix={anchorPrefix} />
            </p>
          </section>

          {answer.findings?.length > 0 && (
            <section className="findings-block" aria-label="What the evidence shows">
              <h3 className="block-title">What the evidence shows</h3>
              <ol className="finding-list">
                {answer.findings.map((finding, index) => (
                  <li key={index}>
                    <span className="finding-num" aria-hidden="true">{index + 1}</span>
                    <p>
                      {finding.text}
                      <CitationChips ids={finding.citations} anchorPrefix={anchorPrefix} />
                    </p>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {answer.conflicts?.length > 0 && (
            <section className="callout callout--conflict" aria-label="Conflicting evidence">
              <h3>
                <Scale size={16} aria-hidden="true" />
                Where the evidence conflicts
              </h3>
              <ul className="callout-list">
                {answer.conflicts.map((conflict, index) => (
                  <li key={index}>
                    <span>
                      {conflict.text}
                      <CitationChips ids={conflict.citations} anchorPrefix={anchorPrefix} />
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {answer.limitations?.length > 0 && (
            <section className="callout callout--limits" aria-label="Limitations">
              <h3>
                <TriangleAlert size={16} aria-hidden="true" />
                Limitations of this evidence
              </h3>
              <LimitationsList items={answer.limitations} anchorPrefix={anchorPrefix} />
            </section>
          )}

          <div className="grade-row">
            <span className="grade-icon" aria-hidden="true"><Gauge size={17} /></span>
            <p>
              <strong>Why this grade?</strong> {answer.evidence_level_reason}
            </p>
            <span className="sr-only">Evidence grade: {badge.label}. {badge.description}</span>
          </div>
        </>
      ) : (
        <div className="ungrounded-box">
          <Info size={18} aria-hidden="true" />
          <div>
            <h3>No citation-checked summary was produced</h3>
            <p>
              The retrieved abstracts could not be turned into a summary that passed citation validation. No
              unsupported answer is shown; review the primary sources below directly.
            </p>
          </div>
        </div>
      )}

      {(removedCount > 0 || grounding?.summary_promoted) && grounded && (
        <p className="validation-note">
          <ShieldCheck size={13} aria-hidden="true" />
          <span>
            {removedCount > 0
              ? `${removedCount} draft statement${removedCount === 1 ? ' was' : 's were'} removed during citation checking.`
              : ''}
            {grounding?.summary_promoted
              ? ' The first validated finding is shown as the bottom line.'
              : ''}
          </span>
        </p>
      )}

      {sources.length > 0 && (
        <section className="sources-section" aria-label="PubMed sources">
          <div className="sources-head">
            <h3>Sources</h3>
            <span>{sources.length} PubMed article{sources.length === 1 ? '' : 's'} reviewed · {citedCount} cited</span>
          </div>
          <div className="source-list">
            {orderedSources.map((source) => (
              <SourceCard key={source.id} source={source} anchorPrefix={anchorPrefix} />
            ))}
          </div>
          <p className="sources-note">
            Abstracts are shown as indexed in PubMed. Open the article or DOI to check details, methods and conflicts
            of interest before relying on a finding.
          </p>
        </section>
      )}

      <SearchDetails result={result} />

      <div className="answer-disclaimer">
        <ShieldAlert size={15} aria-hidden="true" />
        <p>
          For education and research only. Not medical advice. MediCite summarizes abstracts, not full clinical
          judgment — discuss personal health decisions with a qualified clinician.
        </p>
      </div>
    </article>
  );
}
