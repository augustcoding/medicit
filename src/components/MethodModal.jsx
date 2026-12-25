import { useEffect, useRef } from 'react';
import {
  BookOpenCheck,
  CircleAlert,
  Database,
  FileSearch,
  ListChecks,
  ShieldCheck,
  X,
} from 'lucide-react';
import { LogoMark } from './Logo.jsx';

const GRADES = [
  ['high', 'High', 'Multiple consistent randomised trials, or meta-analyses / systematic reviews that directly answer the question.'],
  ['moderate', 'Moderate', 'Direct evidence from a single trial, a review with important caveats, or consistent observational studies.'],
  ['low', 'Low', 'Early, indirect, conflicting, very small, or observational evidence with limited replication.'],
  ['insufficient', 'Insufficient', 'The retrieved abstracts do not directly answer the question.'],
];

export default function MethodModal({ open, onClose, nativeApp = false }) {
  const closeRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-panel" role="dialog" aria-modal="true" aria-labelledby="method-title">
        <div className="modal-head">
          <div className="modal-title-wrap">
            <LogoMark size={38} tone="dark" />
            <div>
              <p className="modal-kicker">Method &amp; limitations</p>
              <h2 id="method-title">How MediCite works</h2>
            </div>
          </div>
          <button ref={closeRef} type="button" className="icon-btn modal-close" onClick={onClose} aria-label="Close">
            <X size={20} />
          </button>
        </div>

        <div className="modal-body">
          <p className="modal-lead">
            MediCite turns a medical question into a short, source-linked evidence brief. It reads only abstracts
            retrieved from PubMed and is built to say &ldquo;insufficient evidence&rdquo; rather than fill gaps.
          </p>

          <ol className="method-steps">
            <li>
              <span className="method-step-icon"><FileSearch size={18} /></span>
              <div>
                <h3>1. Focused PubMed search</h3>
                <p>
                  Your question is rewritten into a concise PubMed query. Follow-up questions are resolved into a
                  standalone question using the recent conversation. Searches run through NCBI E-utilities and are
                  limited to journal articles that have abstracts.
                </p>
              </div>
            </li>
            <li>
              <span className="method-step-icon"><Database size={18} /></span>
              <div>
                <h3>2. Source filtering</h3>
                <p>
                  Up to ten relevance-ranked records are reviewed. Retracted publications, retraction notices, errata,
                  expressions of concern, comments, editorials, letters and news items are excluded. Only records with
                  an abstract are passed to the synthesizer.
                </p>
              </div>
            </li>
            <li>
              <span className="method-step-icon"><BookOpenCheck size={18} /></span>
              <div>
                <h3>3. Strict source-only synthesis</h3>
                <p>
                  The language model is instructed to use only the retrieved abstracts, cite at least one source for
                  every factual claim, preserve numbers and study designs, separate association from causation, and
                  never give diagnosis or treatment advice. It does not see the open web.
                </p>
              </div>
            </li>
            <li>
              <span className="method-step-icon"><ShieldCheck size={18} /></span>
              <div>
                <h3>4. Citation checks</h3>
                <p>
                  {nativeApp
                    ? 'MediCite rejects claims that lack a valid retrieved source and rejects any claim containing a number that does not appear in its cited abstracts. These checks run on your phone. The optional extra model-based citation audit is off by default to conserve free-tier quota.'
                    : 'The server rejects claims that lack a valid retrieved source and rejects any claim containing a number that does not appear in its cited abstracts. An optional extra model-based citation audit can be enabled by the operator (CITATION_AUDIT=true); it is off by default to conserve free-tier quota.'}
                </p>
              </div>
            </li>
            <li>
              <span className="method-step-icon"><ListChecks size={18} /></span>
              <div>
                <h3>Evidence grades</h3>
                <ul className="grade-list">
                  {GRADES.map(([key, label, description]) => (
                    <li key={key}>
                      <span className={`grade-swatch grade-swatch--${key}`}>{label}</span>
                      <span>{description}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </li>
          </ol>

          <div className="modal-callout modal-callout--warn">
            <CircleAlert size={19} />
            <div>
              <h3>Important limitations</h3>
              <ul>
                <li>MediCite reviews abstracts, not full texts. It can miss details that are only in the full paper.</li>
                <li>
                  PubMed indexing is not a guarantee of quality. Abstracts may be incomplete, outdated, biased, or
                  omit harms and limitations.
                </li>
                <li>Only PubMed is searched. Other databases, guidelines and preprints are outside its scope.</li>
                <li>
                  Automated checks reduce unsupported statements but cannot eliminate error. Always inspect the linked
                  sources before relying on a finding.
                </li>
                <li>
                  MediCite is a research and education tool, not a clinician. It does not provide diagnosis, treatment,
                  or emergency care. Contact a qualified professional or emergency service for personal medical needs.
                </li>
              </ul>
            </div>
          </div>

          <div className="modal-callout">
            <ShieldCheck size={19} />
            <div>
              <h3>Data flow</h3>
              <p>
                {nativeApp ? (
                  <>
                    Your question and recent chat turns are sent from this device to Google&rsquo;s Gemini API for
                    search planning and synthesis, and query terms are sent to NCBI PubMed. Your Gemini API key is
                    stored encrypted on this phone and is only sent to Google&rsquo;s Gemini API. Conversation history
                    stays in this app&rsquo;s local storage on your phone. MediCite also contacts GitHub to check for
                    app updates; that request includes only app version information, never your API key, questions or
                    history. Do not enter personal health information you would not share with these services.
                  </>
                ) : (
                  <>
                    Your question and recent chat turns are sent from this server to the configured Google Gemini API
                    model for search planning and synthesis, and query terms are sent to NCBI PubMed. Conversation
                    history is stored in this browser&rsquo;s local storage, not in a server-side database. Do not
                    enter personal health information you would not share with these services.
                  </>
                )}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
