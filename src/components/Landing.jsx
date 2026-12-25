import {
  ArrowUpRight,
  Database,
  FileText,
  Quote,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import Composer from './Composer.jsx';
import { EXAMPLES } from '../lib/helpers.js';

const STEPS = [
  {
    number: '01',
    icon: Search,
    title: 'Search PubMed',
    text: 'Your question becomes a focused PubMed query across millions of indexed biomedical records.',
  },
  {
    number: '02',
    icon: FileText,
    title: 'Read the abstracts',
    text: 'Relevance-ranked journal articles with abstracts are retrieved. Retractions, errata and opinion pieces are filtered out.',
  },
  {
    number: '03',
    icon: ShieldCheck,
    title: 'Cite every claim',
    text: 'A concise evidence brief is written only from those abstracts. Statements without a valid source are rejected.',
  },
];

export default function Landing({ value, onChange, onSubmit, onStop, busy, onExample, inputRef, autoFocusComposer = true }) {
  return (
    <div className="landing-scroll">
      <div className="landing">
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero-eyebrow">
            <span className="eyebrow-rule" aria-hidden="true" />
            <span>Evidence-based medical research</span>
          </div>
          <h1 id="hero-title" className="hero-title">
            Answers you can <em>trace.</em>
          </h1>
          <p className="hero-sub">
            Ask a medical question. MediCite searches PubMed, reads the peer-reviewed abstracts, and writes a clear
            answer with every claim tied to its source.
          </p>

          <div className="hero-composer">
            <Composer
              variant="hero"
              value={value}
              onChange={onChange}
              onSubmit={onSubmit}
              onStop={onStop}
              busy={busy}
              inputRef={inputRef}
              autoFocus={autoFocusComposer}
            />
            <div className="trust-row" aria-label="How MediCite grounds its answers">
              <span><Database size={14} /> PubMed abstracts only</span>
              <span><Quote size={14} /> Every claim cited</span>
              <span><ShieldCheck size={14} /> Retractions filtered</span>
            </div>
          </div>

          <div className="examples">
            <span className="examples-label">Try a question</span>
            <div className="example-grid">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  className="example-card"
                  onClick={() => onExample(example)}
                  disabled={busy}
                >
                  <span>{example}</span>
                  <ArrowUpRight size={16} aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="how-section" aria-labelledby="how-title">
          <div className="how-head">
            <span className="section-kicker">How it works</span>
            <h2 id="how-title">From question to citation, in three steps.</h2>
          </div>
          <div className="how-grid">
            {STEPS.map((step) => {
              const Icon = step.icon;
              return (
                <article key={step.number} className="how-card">
                  <div className="how-card-top">
                    <span className="how-icon"><Icon size={19} /></span>
                    <span className="how-number">{step.number}</span>
                  </div>
                  <h3>{step.title}</h3>
                  <p>{step.text}</p>
                </article>
              );
            })}
          </div>
        </section>

        <footer className="landing-foot">
          <ShieldAlert size={16} aria-hidden="true" />
          <p>
            <strong>Research and education only.</strong> MediCite is not a doctor and does not provide diagnosis,
            treatment, or emergency care. Always discuss personal health decisions with a qualified clinician.
          </p>
        </footer>
      </div>
    </div>
  );
}
