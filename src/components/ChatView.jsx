import { useEffect, useRef } from 'react';
import {
  ArrowUpRight,
  Check,
  CircleAlert,
  Compass,
  FileSearch,
  LoaderCircle,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import AnswerCard from './AnswerCard.jsx';
import Composer from './Composer.jsx';
import { LogoMark } from './Logo.jsx';
import { EXAMPLES, STAGES } from '../lib/helpers.js';

function PendingCard({ statuses = [] }) {
  const last = statuses[statuses.length - 1];
  const currentStage = last?.stage || 'planning';
  const showAudit = statuses.some((status) => status.stage === 'verifying');
  const visibleStages = STAGES.filter((stage) => stage.key !== 'verifying' || showAudit);
  const currentIndex = Math.max(
    0,
    visibleStages.findIndex((stage) => stage.key === currentStage),
  );

  return (
    <div className="pending-card" role="status" aria-live="polite" aria-label="Researching your question">
      <div className="pending-bar" aria-hidden="true" />
      <div className="pending-head">
        <span className="pending-spark" aria-hidden="true"><Sparkles size={16} /></span>
        <div>
          <strong>Researching your question</strong>
          <span>Grounded in peer-reviewed PubMed abstracts</span>
        </div>
      </div>
      <ol className="stage-list">
        {visibleStages.map((stage, index) => {
          const state = index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'future';
          return (
            <li key={stage.key} className={`stage stage--${state}`}>
              <span className="stage-icon" aria-hidden="true">
                {state === 'done' && <Check size={12} strokeWidth={3} />}
                {state === 'current' && <LoaderCircle size={14} className="spin" />}
              </span>
              <span className="stage-text">
                {state === 'current' && last?.message ? last.message : stage.label}
                {state === 'current' && last?.detail && <em>{last.detail}</em>}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function NoticeCard({ icon: Icon, title, message, result, onExample, busy }) {
  return (
    <div className="notice-card">
      <div className="notice-head">
        <span className="notice-icon" aria-hidden="true"><Icon size={19} /></span>
        <div>
          <h3>{title}</h3>
          <p>{message}</p>
        </div>
      </div>
      {result?.search?.executed_query && (
        <details className="notice-details">
          <summary>What was searched</summary>
          <code>{result.search.executed_query}</code>
        </details>
      )}
      {onExample && (
        <div className="notice-examples">
          <span>Try instead</span>
          <div>
            {EXAMPLES.slice(0, 2).map((example) => (
              <button key={example} type="button" onClick={() => onExample(example)} disabled={busy}>
                {example}
                <ArrowUpRight size={14} aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function RetryButton({ onRetry, messageId, busy, label = 'Try again' }) {
  return (
    <button type="button" className="retry-btn" onClick={() => onRetry(messageId)} disabled={busy}>
      <RotateCcw size={14} aria-hidden="true" />
      {label}
    </button>
  );
}

function AssistantMessage({ message, conversationId, busy, onRetry, onExample }) {
  const { pending, error, stopped, result } = message;
  const anchorPrefix = `${conversationId}-${message.id}`;
  const hideRetry = error && ['CONFIG', 'BAD_REQUEST'].includes(error.code);

  return (
    <div className="message message--assistant">
      <div className="assistant-head">
        <LogoMark size={28} tone="dark" />
        <span className="assistant-name">MediCite</span>
        <span className="assistant-tag">Evidence brief</span>
      </div>

      {pending && <PendingCard statuses={message.statuses || []} />}

      {!pending && error && (
        <div className="error-card" role="alert">
          <span className="error-icon" aria-hidden="true"><CircleAlert size={19} /></span>
          <div className="error-copy">
            <h3>We couldn&rsquo;t finish this brief</h3>
            <p>{error.message}</p>
            {!hideRetry && <RetryButton onRetry={onRetry} messageId={message.id} busy={busy} />}
          </div>
        </div>
      )}

      {!pending && !error && stopped && (
        <div className="stopped-card" role="status">
          <span className="stopped-icon" aria-hidden="true"><CircleAlert size={18} /></span>
          <div className="error-copy">
            <h3>Research stopped</h3>
            <p>This brief was cancelled before an answer was completed.</p>
            <RetryButton onRetry={onRetry} messageId={message.id} busy={busy} label="Start again" />
          </div>
        </div>
      )}

      {!pending && !error && !stopped && result && result.kind === 'answer' && (
        <AnswerCard result={result} anchorPrefix={anchorPrefix} />
      )}

      {!pending && !error && !stopped && result && result.kind === 'out_of_scope' && (
        <NoticeCard
          icon={Compass}
          title="Outside MediCite's scope"
          message={result.message}
          result={result}
          onExample={onExample}
          busy={busy}
        />
      )}

      {!pending && !error && !stopped && result && result.kind === 'no_results' && (
        <NoticeCard
          icon={FileSearch}
          title="No matching evidence found"
          message={result.message}
          result={result}
          onExample={onExample}
          busy={busy}
        />
      )}
    </div>
  );
}

export default function ChatView({
  conversation,
  busy,
  composerValue,
  onComposerChange,
  onComposerSubmit,
  onStop,
  onRetry,
  onExample,
  inputRef,
}) {
  const scrollRef = useRef(null);
  const endRef = useRef(null);
  const stickToBottomRef = useRef(true);
  const autoScrolledIdRef = useRef(null);
  const prevUserCountRef = useRef(0);
  const messages = conversation.messages;
  const lastMessage = messages[messages.length - 1];
  const scrollSignature = lastMessage
    ? `${messages.length}:${lastMessage.id}:${lastMessage.pending ? 1 : 0}:${lastMessage.statuses?.length || 0}:${lastMessage.result ? 1 : 0}:${lastMessage.error ? 1 : 0}:${lastMessage.stopped ? 1 : 0}`
    : '';

  const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const scrollToEnd = (behavior = 'auto') => {
    endRef.current?.scrollIntoView({ block: 'end', behavior: prefersReducedMotion() ? 'auto' : behavior });
  };

  const scrollToMessageTop = (messageId, behavior = 'auto') => {
    const container = scrollRef.current;
    const element = document.getElementById(`message-${messageId}`);
    if (!container || !element) {
      scrollToEnd(behavior);
      return;
    }
    const offset = element.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 6;
    container.scrollTo({ top: Math.max(0, offset), behavior: prefersReducedMotion() ? 'auto' : behavior });
  };

  // Opening a saved brief: show the latest answer from its top, or the end if it is unfinished.
  useEffect(() => {
    const last = messages[messages.length - 1];
    prevUserCountRef.current = messages.filter((message) => message.role === 'user').length;
    if (last?.role === 'assistant' && last.result) {
      stickToBottomRef.current = false;
      autoScrolledIdRef.current = last.id;
      scrollToMessageTop(last.id, 'auto');
    } else {
      stickToBottomRef.current = true;
      autoScrolledIdRef.current = null;
      scrollToEnd('auto');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id]);

  // Follow progress while at the bottom. When an answer completes, jump to its start
  // so the reader sees the bottom line first instead of the source list at the end.
  useEffect(() => {
    const last = messages[messages.length - 1];
    if (!last) return;

    const userCount = messages.filter((message) => message.role === 'user').length;
    const sentNewQuestion = userCount > prevUserCountRef.current;
    prevUserCountRef.current = userCount;
    if (sentNewQuestion) {
      stickToBottomRef.current = true;
      autoScrolledIdRef.current = null;
    }

    if (last.role === 'user') {
      if (stickToBottomRef.current) scrollToEnd('smooth');
      return;
    }

    if (last.pending) {
      // A retry reuses the same message id as the error/stopped card, so clear any
      // previous "already scrolled" marker or the finished answer would not jump.
      autoScrolledIdRef.current = null;
      if (stickToBottomRef.current) scrollToEnd('smooth');
      return;
    }

    if (autoScrolledIdRef.current === last.id) return;
    autoScrolledIdRef.current = last.id;

    if (last.result) {
      if (stickToBottomRef.current) {
        stickToBottomRef.current = false;
        scrollToMessageTop(last.id, 'smooth');
      }
    } else if (stickToBottomRef.current) {
      scrollToEnd('smooth');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollSignature]);

  const handleScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    stickToBottomRef.current = distance < 150;
  };

  return (
    <div className="chat-layout">
      <div className="chat-scroll" ref={scrollRef} onScroll={handleScroll}>
        <div className="chat-inner">
          {messages.map((message) =>
            message.role === 'user' ? (
              <div key={message.id} id={`message-${message.id}`} className="message message--user">
                <div className="user-bubble">{message.content}</div>
              </div>
            ) : (
              <div key={message.id} id={`message-${message.id}`} className="message message--assistant">
                <AssistantMessage
                  message={message}
                  conversationId={conversation.id}
                  busy={busy}
                  onRetry={onRetry}
                  onExample={onExample}
                />
              </div>
            ),
          )}
          <div ref={endRef} className="chat-end" aria-hidden="true" />
        </div>
      </div>

      <div className="composer-dock">
        <div className="composer-dock-inner">
          <Composer
            variant="dock"
            value={composerValue}
            onChange={onComposerChange}
            onSubmit={onComposerSubmit}
            onStop={onStop}
            busy={busy}
            inputRef={inputRef}
          />
          <p className="dock-note">
            MediCite answers only from PubMed abstracts. Research and education only — not medical advice.
          </p>
        </div>
      </div>
    </div>
  );
}
