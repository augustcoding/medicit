import { BookOpen, KeyRound, LoaderCircle, Plus, RefreshCw, ShieldAlert, ShieldCheck, Trash2, X } from 'lucide-react';
import Logo from './Logo.jsx';
import { formatRelativeTime } from '../lib/helpers.js';

export default function Sidebar({
  conversations,
  activeId,
  busyConvId,
  open,
  onClose,
  onSelect,
  onNew,
  onDelete,
  onHowItWorks,
  onApiKey,
  onCheckUpdates,
  appVersion = '',
}) {
  const busy = Boolean(busyConvId);

  return (
    <>
      <div
        className={`sidebar-backdrop ${open ? 'is-open' : ''}`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside className={`sidebar ${open ? 'is-open' : ''}`} aria-label="Conversation history">
        <div className="sidebar-orb sidebar-orb--one" aria-hidden="true" />
        <div className="sidebar-orb sidebar-orb--two" aria-hidden="true" />

        <div className="sidebar-head">
          <Logo tone="light" size={36} />
          <button type="button" className="icon-btn sidebar-close" onClick={onClose} aria-label="Close menu">
            <X size={20} />
          </button>
        </div>

        <button
          type="button"
          className="new-brief-btn"
          onClick={onNew}
          disabled={busy}
          title={busy ? 'Finish or stop the current brief before starting a new one' : 'Start a new research brief'}
        >
          <span className="new-brief-icon">
            <Plus size={17} strokeWidth={2.4} />
          </span>
          <span>New research brief</span>
        </button>

        <div className="sidebar-scroll">
          <div className="sidebar-label">
            <span>Recent briefs</span>
            {conversations.length > 0 && <span className="sidebar-count">{conversations.length}</span>}
          </div>

          {conversations.length === 0 ? (
            <div className="sidebar-empty">
              <p>Your research briefs will be saved here.</p>
              <span>Every answer stays linked to its PubMed sources.</span>
            </div>
          ) : (
            <ul className="history-list">
              {conversations.map((conversation) => {
                const active = conversation.id === activeId;
                const isBusy = conversation.id === busyConvId;
                const navigationLocked = busy && !active;
                return (
                  <li key={conversation.id} className={`history-row ${active ? 'is-active' : ''}`}>
                    <button
                      type="button"
                      className="history-main"
                      onClick={() => onSelect(conversation.id)}
                      disabled={navigationLocked}
                      aria-current={active ? 'page' : undefined}
                      title={navigationLocked ? 'Wait for the current brief to finish' : conversation.title}
                    >
                      <span className="history-indicator" aria-hidden="true">
                        {isBusy ? <LoaderCircle size={14} className="spin" /> : <span className="history-dot" />}
                      </span>
                      <span className="history-text">
                        <span className="history-title">{conversation.title}</span>
                        <span className="history-time">
                          {isBusy ? 'Researching…' : formatRelativeTime(conversation.updatedAt)}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="history-delete"
                      onClick={() => onDelete(conversation.id)}
                      disabled={busy}
                      aria-label={`Delete brief: ${conversation.title}`}
                      title="Delete brief"
                    >
                      <Trash2 size={14} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="sidebar-foot">
          <div className="sidebar-card">
            <div className="sidebar-card-title">
              <ShieldCheck size={16} />
              <span>Built for traceability</span>
            </div>
            <p>
              Journal abstracts indexed in PubMed. Retractions, errata, editorials and letters are filtered out before
              synthesis.
            </p>
          </div>

          {onApiKey && (
            <button type="button" className="sidebar-link" onClick={onApiKey}>
              <KeyRound size={15} aria-hidden="true" />
              <span>Gemini API key</span>
            </button>
          )}

          <button type="button" className="sidebar-link" onClick={onHowItWorks}>
            <BookOpen size={15} />
            <span>How MediCite works</span>
          </button>

          {onCheckUpdates && (
            <button type="button" className="sidebar-link" onClick={onCheckUpdates}>
              <RefreshCw size={15} aria-hidden="true" />
              <span>Check for updates</span>
              {appVersion && <span className="sidebar-version">v{appVersion}</span>}
            </button>
          )}

          <p className="sidebar-legal">
            <ShieldAlert size={13} />
            <span>Research and education only. Not medical advice.</span>
          </p>
        </div>
      </aside>
    </>
  );
}
