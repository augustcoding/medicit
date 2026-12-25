import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  CircleAlert,
  KeyRound,
  Menu,
  MessageSquareText,
  Sparkles,
} from 'lucide-react';
import { ApiError, checkForUpdates, checkHealth, isNativeApp, openApiKeyDialog as showApiKeyDialog, streamChat } from './api.js';
import {
  buildHistory,
  deriveTitle,
  newId,
} from './lib/helpers.js';
import Sidebar from './components/Sidebar.jsx';
import Landing from './components/Landing.jsx';
import ChatView from './components/ChatView.jsx';
import MethodModal from './components/MethodModal.jsx';
import { LogoMark } from './components/Logo.jsx';

const STORAGE_KEY = 'medicit.conversations.v1';
const MAX_CONVERSATIONS = 30;

function sanitizeStoredState() {
  if (typeof window === 'undefined') return { conversations: [], activeId: null };
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null');
    if (!raw || !Array.isArray(raw.conversations)) return { conversations: [], activeId: null };
    const conversations = [];
    for (const candidate of raw.conversations.slice(0, MAX_CONVERSATIONS)) {
      if (!candidate || typeof candidate.id !== 'string' || !Array.isArray(candidate.messages)) continue;
      const messages = [];
      for (const message of candidate.messages) {
        if (!message || typeof message.id !== 'string') continue;
        if (message.role === 'user' && typeof message.content === 'string' && message.content.trim()) {
          messages.push({ id: message.id, role: 'user', content: message.content, createdAt: message.createdAt || new Date().toISOString() });
        } else if (message.role === 'assistant' && !message.pending && !message.stopped) {
          if (message.result && typeof message.result.kind === 'string') {
            messages.push({ id: message.id, role: 'assistant', result: message.result, createdAt: message.createdAt || new Date().toISOString() });
          } else if (message.error && typeof message.error.message === 'string') {
            messages.push({ id: message.id, role: 'assistant', error: message.error, createdAt: message.createdAt || new Date().toISOString() });
          }
        }
      }
      if (messages.length === 0) continue;
      conversations.push({
        id: candidate.id,
        title: typeof candidate.title === 'string' && candidate.title ? candidate.title : deriveTitle(messages.find((m) => m.role === 'user')?.content || 'Untitled brief'),
        createdAt: candidate.createdAt || new Date().toISOString(),
        updatedAt: candidate.updatedAt || candidate.createdAt || new Date().toISOString(),
        messages,
      });
    }
    const activeId = conversations.some((conversation) => conversation.id === raw.activeId) ? raw.activeId : null;
    return { conversations, activeId };
  } catch {
    return { conversations: [], activeId: null };
  }
}

function persistConversations(conversations, activeId) {
  const clean = conversations.map((conversation) => ({
    ...conversation,
    messages: conversation.messages
      .filter((message) => message.role === 'user' || (!message.pending && !message.stopped && (message.result || message.error)))
      .map((message) => {
        if (message.role === 'user') return { id: message.id, role: 'user', content: message.content, createdAt: message.createdAt };
        if (message.error) return { id: message.id, role: 'assistant', error: message.error, createdAt: message.createdAt };
        return { id: message.id, role: 'assistant', result: message.result, createdAt: message.createdAt };
      }),
  }));
  const attempts = [clean, clean.slice(0, 10), clean.slice(0, 3)];
  for (const attempt of attempts) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ conversations: attempt, activeId }));
      return;
    } catch {
      // Try a smaller history before giving up (private mode or storage full).
    }
  }
}

function readNativeAppVersion() {
  try {
    return String(window.MediCiteAndroid?.getAppVersion?.() || '');
  } catch {
    return '';
  }
}

const initial = sanitizeStoredState();

export default function App() {
  const nativeApp = isNativeApp();
  const nativeVersion = nativeApp ? readNativeAppVersion() : '';
  const [conversations, setConversations] = useState(initial.conversations);
  const [activeId, setActiveId] = useState(initial.activeId);
  const [composerValue, setComposerValue] = useState('');
  const [activeRequest, setActiveRequest] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [methodOpen, setMethodOpen] = useState(false);
  const [health, setHealth] = useState(null);

  const requestRef = useRef(null);
  const inputRef = useRef(null);
  const conversationsRef = useRef(conversations);
  const activeIdRef = useRef(activeId);
  const autoKeyPromptedRef = useRef(false);

  conversationsRef.current = conversations;
  activeIdRef.current = activeId;

  const activeConversation = conversations.find((conversation) => conversation.id === activeId) || null;
  const busy = Boolean(activeRequest);
  const busyConvId = activeRequest?.convId || null;

  useEffect(() => {
    persistConversations(conversations, activeId);
  }, [conversations, activeId]);

  const refreshHealth = useCallback(() => {
    checkHealth()
      .then((result) => setHealth(result))
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshHealth();
    // The native API key dialog dispatches this after saving or removing a key.
    const onKeyChanged = () => refreshHealth();
    window.addEventListener('medicit-key-changed', onKeyChanged);
    return () => window.removeEventListener('medicit-key-changed', onKeyChanged);
  }, [refreshHealth]);

  // First launch without a saved key: open the native key dialog once.
  useEffect(() => {
    if (!nativeApp || !health?.missingKey || autoKeyPromptedRef.current) return;
    autoKeyPromptedRef.current = true;
    showApiKeyDialog();
  }, [health, nativeApp]);

  useEffect(
    () => () => {
      if (requestRef.current) requestRef.current.controller.abort();
    },
    [],
  );

  const updateConversation = useCallback((convId, updater) => {
    setConversations((previous) => previous.map((conversation) => (conversation.id === convId ? updater(conversation) : conversation)));
  }, []);

  const updateMessage = useCallback(
    (convId, messageId, updater) => {
      updateConversation(convId, (conversation) => ({
        ...conversation,
        updatedAt: new Date().toISOString(),
        messages: conversation.messages.map((message) => (message.id === messageId ? updater(message) : message)),
      }));
    },
    [updateConversation],
  );

  const generate = useCallback(
    async ({ convId, question, history, replaceAssistantId = null }) => {
      if (requestRef.current) return;
      const controller = new AbortController();
      const assistantId = replaceAssistantId || newId();
      const createdAt = new Date().toISOString();
      const pendingMessage = { id: assistantId, role: 'assistant', pending: true, statuses: [], createdAt };

      // Register synchronously so rapid double-clicks cannot start two requests.
      const request = { convId, assistantId, controller };
      requestRef.current = request;
      setActiveRequest(request);

      updateConversation(convId, (conversation) => ({
        ...conversation,
        updatedAt: createdAt,
        messages: replaceAssistantId
          ? conversation.messages.map((message) => (message.id === assistantId ? pendingMessage : message))
          : [...conversation.messages, pendingMessage],
      }));

      try {
        const result = await streamChat({
          message: question,
          history,
          signal: controller.signal,
          onStatus: (status) => {
            if (controller.signal.aborted) return;
            updateMessage(convId, assistantId, (message) => ({
              ...message,
              pending: true,
              statuses: [...(message.statuses || []), { stage: status.stage, message: status.message, detail: status.detail || '' }],
            }));
          },
        });
        if (controller.signal.aborted) return;
        updateConversation(convId, (conversation) => ({
          ...conversation,
          updatedAt: new Date().toISOString(),
          messages: conversation.messages.map((message) =>
            message.id === assistantId
              ? { id: assistantId, role: 'assistant', result, createdAt: message.createdAt, completedAt: new Date().toISOString() }
              : message,
          ),
        }));
      } catch (error) {
        if (controller.signal.aborted || error?.name === 'AbortError') {
          updateConversation(convId, (conversation) => ({
            ...conversation,
            updatedAt: new Date().toISOString(),
            messages: conversation.messages.map((message) =>
              message.id === assistantId ? { id: assistantId, role: 'assistant', stopped: true, createdAt: message.createdAt } : message,
            ),
          }));
        } else {
          const normalized =
            error instanceof ApiError
              ? { code: error.code, message: error.message, retryAfterSeconds: error.retryAfterSeconds ?? null }
              : { code: 'ERROR', message: 'Something went wrong while researching this question. Please try again.' };
          updateConversation(convId, (conversation) => ({
            ...conversation,
            updatedAt: new Date().toISOString(),
            messages: conversation.messages.map((message) =>
              message.id === assistantId ? { id: assistantId, role: 'assistant', error: normalized, createdAt: message.createdAt } : message,
            ),
          }));
        }
      } finally {
        if (requestRef.current?.assistantId === assistantId) {
          requestRef.current = null;
          setActiveRequest(null);
        }
      }
    },
    [updateConversation, updateMessage],
  );

  const openApiKey = useCallback(() => {
    if (!nativeApp) return;
    setSidebarOpen(false);
    showApiKeyDialog();
  }, [nativeApp]);

  const openUpdateCheck = useCallback(() => {
    if (!nativeApp) return;
    setSidebarOpen(false);
    checkForUpdates();
  }, [nativeApp]);

  // In the Android app, ask for the key instead of starting a request without one.
  const ensureApiKey = useCallback(() => {
    if (!nativeApp) return true;
    let hasKey = false;
    try {
      hasKey = Boolean(window.MediCiteAndroid?.hasApiKey?.());
    } catch {
      hasKey = false;
    }
    if (hasKey) return true;
    setHealth((previous) => ({
      ...(previous || {}),
      ok: false,
      local: true,
      missingKey: true,
      problems: ['No Gemini API key is saved on this device.'],
    }));
    showApiKeyDialog();
    return false;
  }, [nativeApp]);

  const sendMessage = useCallback(
    (rawText) => {
      const text = String(rawText ?? '').trim();
      if (text.length < 2 || requestRef.current) return;
      if (!ensureApiKey()) return;

      const currentConversations = conversationsRef.current;
      const currentActiveId = activeIdRef.current;
      const existing = currentConversations.find((conversation) => conversation.id === currentActiveId) || null;
      const now = new Date().toISOString();
      const userMessage = { id: newId(), role: 'user', content: text, createdAt: now };
      let convId;

      if (!existing) {
        convId = newId();
        const conversation = {
          id: convId,
          title: deriveTitle(text),
          createdAt: now,
          updatedAt: now,
          messages: [userMessage],
        };
        setConversations((previous) => [conversation, ...previous].slice(0, MAX_CONVERSATIONS));
        setActiveId(convId);
        activeIdRef.current = convId;
        setComposerValue('');
        setSidebarOpen(false);
        generate({ convId, question: text, history: [] });
        return;
      }

      convId = existing.id;
      const history = buildHistory(existing.messages);
      setConversations((previous) =>
        previous.map((conversation) =>
          conversation.id === convId
            ? { ...conversation, updatedAt: now, messages: [...conversation.messages, userMessage] }
            : conversation,
        ),
      );
      setComposerValue('');
      generate({ convId, question: text, history });
    },
    [ensureApiKey, generate],
  );

  const handleSubmit = useCallback(() => {
    sendMessage(composerValue);
  }, [composerValue, sendMessage]);

  const handleExample = useCallback(
    (question) => {
      if (requestRef.current || !ensureApiKey()) return;
      setActiveId(null);
      activeIdRef.current = null;
      sendMessage(question);
    },
    [ensureApiKey, sendMessage],
  );

  const handleStop = useCallback(() => {
    requestRef.current?.controller.abort();
  }, []);

  const handleNew = useCallback(() => {
    if (requestRef.current) return;
    setActiveId(null);
    activeIdRef.current = null;
    setComposerValue('');
    setSidebarOpen(false);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }, []);

  const handleSelect = useCallback((id) => {
    if (requestRef.current) return;
    setActiveId(id);
    activeIdRef.current = id;
    setSidebarOpen(false);
  }, []);

  const handleDelete = useCallback((id) => {
    if (requestRef.current) return;
    setConversations((previous) => previous.filter((conversation) => conversation.id !== id));
    if (activeIdRef.current === id) {
      setActiveId(null);
      activeIdRef.current = null;
    }
  }, []);

  const handleRetry = useCallback(
    (assistantMessageId) => {
      if (requestRef.current) return;
      if (!ensureApiKey()) return;
      const conversation = conversationsRef.current.find((item) => item.messages.some((message) => message.id === assistantMessageId));
      if (!conversation) return;
      const assistantIndex = conversation.messages.findIndex((message) => message.id === assistantMessageId);
      let userIndex = -1;
      for (let index = assistantIndex - 1; index >= 0; index -= 1) {
        if (conversation.messages[index].role === 'user') {
          userIndex = index;
          break;
        }
      }
      if (userIndex === -1) return;
      const question = conversation.messages[userIndex].content;
      const history = buildHistory(conversation.messages.slice(0, userIndex));
      generate({ convId: conversation.id, question, history, replaceAssistantId: assistantMessageId });
    },
    [ensureApiKey, generate],
  );

  const openMethod = useCallback(() => {
    setSidebarOpen(false);
    setMethodOpen(true);
  }, []);

  const closeMethod = useCallback(() => setMethodOpen(false), []);

  let configMessage = '';
  let configAction = null;
  if (nativeApp) {
    if (health && health.ok === false) {
      configMessage = health.offline
        ? 'The on-device engine could not start. Reinstall the app and try again.'
        : 'Add your Gemini API key to start researching. The key stays encrypted on this device and is only sent to Google.';
      if (health.missingKey) configAction = { label: 'Add API key', onClick: openApiKey };
    }
  } else if (health && health.ok === false) {
    if (health.offline) configMessage = 'The MediCite API server is not reachable. Start it with “npm start” (or “npm run dev”) and reload this page.';
    else if (Array.isArray(health.problems) && health.problems.length > 0) configMessage = `MediCite needs setup: ${health.problems.join('; ')}. Add it to .env, restart the server, and reload.`;
    else configMessage = 'MediCite is not ready yet. Check the server logs and reload.';
  }

  return (
    <div className="app-shell">
      <Sidebar
        conversations={conversations}
        activeId={activeId}
        busyConvId={busyConvId}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onSelect={handleSelect}
        onNew={handleNew}
        onDelete={handleDelete}
        onHowItWorks={openMethod}
        onApiKey={nativeApp ? openApiKey : null}
        onCheckUpdates={nativeApp ? openUpdateCheck : null}
        appVersion={nativeVersion}
      />

      <div className="main">
        {configMessage && (
          <div className="config-banner" role="alert">
            <CircleAlert size={16} aria-hidden="true" />
            <span>{configMessage}</span>
            {configAction && (
              <button type="button" className="config-banner-action" onClick={configAction.onClick}>
                {configAction.label}
              </button>
            )}
          </div>
        )}

        <header className="topbar">
          <div className="topbar-left">
            <button type="button" className="icon-btn mobile-menu-btn" onClick={() => setSidebarOpen(true)} aria-label="Open menu">
              <Menu size={21} />
            </button>
            <span className="topbar-mobile-logo">
              <LogoMark size={28} tone="dark" />
              <span>Medi<em>Cite</em></span>
            </span>
            <div className="topbar-context">
              {activeConversation ? <MessageSquareText size={15} aria-hidden="true" /> : <Sparkles size={15} aria-hidden="true" />}
              <span>{activeConversation ? activeConversation.title : 'Ask a medical question'}</span>
            </div>
          </div>
          <div className="topbar-right">
            <span className="topbar-pill"><span className="live-dot" aria-hidden="true" /> PubMed grounded</span>
            {nativeApp && (
              <button
                type="button"
                className="topbar-link native-settings-btn"
                onClick={openApiKey}
                aria-label="API key"
                title="API key settings"
              >
                <KeyRound size={15} aria-hidden="true" />
                <span>API key</span>
              </button>
            )}
            <button type="button" className="topbar-link" onClick={openMethod}>
              <BookOpen size={15} aria-hidden="true" />
              <span>How it works</span>
            </button>
          </div>
        </header>

        {activeConversation ? (
          <ChatView
            conversation={activeConversation}
            busy={busy && busyConvId === activeConversation.id}
            composerValue={composerValue}
            onComposerChange={setComposerValue}
            onComposerSubmit={handleSubmit}
            onStop={handleStop}
            onRetry={handleRetry}
            onExample={handleExample}
            inputRef={inputRef}
          />
        ) : (
          <Landing
            value={composerValue}
            onChange={setComposerValue}
            onSubmit={handleSubmit}
            onStop={handleStop}
            busy={busy}
            onExample={handleExample}
            inputRef={inputRef}
            // In the Android app, don't pop the keyboard over the landing page on first launch.
            autoFocusComposer={!nativeApp}
          />
        )}
      </div>

      <MethodModal open={methodOpen} onClose={closeMethod} nativeApp={nativeApp} />
    </div>
  );
}
