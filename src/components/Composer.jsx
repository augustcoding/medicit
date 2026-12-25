import { useEffect } from 'react';
import { ArrowUp, Square } from 'lucide-react';

const MAX_LENGTH = 1500;

export default function Composer({
  value,
  onChange,
  onSubmit,
  onStop,
  busy = false,
  variant = 'dock',
  inputRef,
  autoFocus = false,
}) {
  useEffect(() => {
    const el = inputRef?.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, variant === 'hero' ? 180 : 160)}px`;
  }, [value, inputRef, variant]);

  const trimmed = value.trim();
  const canSend = trimmed.length >= 2 && !busy;

  const handleKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      if (event.nativeEvent.isComposing) return;
      event.preventDefault();
      if (!busy) onSubmit();
    }
  };

  return (
    <form
      className={`composer composer--${variant} ${busy ? 'is-busy' : ''}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) onSubmit();
      }}
    >
      <label htmlFor={`question-${variant}`} className="sr-only">
        Ask a medical question
      </label>
      <textarea
        id={`question-${variant}`}
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value.slice(0, MAX_LENGTH))}
        onKeyDown={handleKeyDown}
        placeholder="Ask a medical question…"
        rows={1}
        maxLength={MAX_LENGTH}
        autoFocus={autoFocus}
        spellCheck="true"
        autoComplete="off"
        aria-describedby={`composer-hint-${variant}`}
      />
      <div className="composer-bar">
        <span id={`composer-hint-${variant}`} className="composer-hint">
          {busy ? (
            <>
              <span className="typing-dots" aria-hidden="true"><i /><i /><i /></span>
              Researching your question…
            </>
          ) : (
            <>
              <span className="hint-keys">
                <kbd>Enter</kbd> to ask <span className="hint-sep">·</span> <kbd>Shift</kbd> + <kbd>Enter</kbd> for a
                new line
              </span>
              <span className="hint-touch">Tap the arrow to ask</span>
            </>
          )}
        </span>
        <div className="composer-actions">
          {value.length > 1250 && !busy && (
            <span className={`composer-count ${value.length >= MAX_LENGTH ? 'is-full' : ''}`}>
              {value.length}/{MAX_LENGTH}
            </span>
          )}
          {busy ? (
            <button type="button" className="send-btn stop-btn" onClick={onStop} aria-label="Stop generating" title="Stop generating">
              <Square size={15} fill="currentColor" strokeWidth={0} />
            </button>
          ) : (
            <button
              type="submit"
              className="send-btn"
              disabled={!canSend}
              aria-label="Ask MediCite"
              title="Ask MediCite"
            >
              <ArrowUp size={20} strokeWidth={2.4} />
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
