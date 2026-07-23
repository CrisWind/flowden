import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { RuntimeEvent, RuntimeMessage, RuntimeResponse } from './lib/messages';
import {
  decideFramePhase,
  shouldKeepLastUrl,
  shouldPreloadOnHighlightSynced,
  type SidePanelFrameState,
} from './lib/side-panel-policy';

// ─── Refresh modes ──────────────────────────────────────────────────────────
//
// "native-live"  : do not touch the iframe after Notion API writes succeed.
// "double-buffer": keep the current iframe visible, preload a second iframe
//                  with the new anchor URL, then crossfade.
// "hard-reload"  : legacy behavior — bump React key so the iframe remounts.
type NotionRefreshMode = 'native-live' | 'double-buffer' | 'hard-reload';

const NOTION_REFRESH_MODE: NotionRefreshMode = 'native-live';
const DOUBLE_BUFFER_LOAD_TIMEOUT_MS = 8000;
const DOUBLE_BUFFER_CROSSFADE_MS = 120;
const REFRESH_DEBOUNCE_MS = 600;

type SidePanelState = {
  notionUrl: string;
  status: 'loading' | 'ready' | 'idle';
  reloadKey: number;
};

type SyncFailureNotice = {
  message: string;
  until: number;
};

type PendingRefresh = {
  anchorUrl: string;
  reason: 'highlight' | 'notebook';
};

type FrameSlot = 'a' | 'b';

type SyncButtonState = 'idle' | 'syncing' | 'success' | 'error';

type SyncButtonInfo = {
  state: SyncButtonState;
  hint?: string;
  until?: number;
};

const TEXT_LOADING = '正在创建 Notion 笔记…';
const TEXT_NO_URL = '点击微信读书页面的「做笔记」按钮，即可在此处打开对应的 Notion 页面。';
const TEXT_SYNC_STATUS = '已写入 Notion，正在同步页面…';
const TEXT_REFRESH_FAILED = '刷新失败，点击重试';
const SYNC_FAILURE_TTL_MS = 4000;
const SYNC_STATUS_TTL_MS = 3500;
const SYNC_BUTTON_SUCCESS_TTL_MS = 1200;
const WEREAD_READER_MATCH = ['https://weread.qq.com/web/reader/*'];

function SidePanelApp() {
  const [state, setState] = useState<SidePanelState>({
    notionUrl: '',
    status: 'loading',
    reloadKey: 0,
  });
  const [syncFailure, setSyncFailure] = useState<SyncFailureNotice | null>(null);
  const [syncStatus, setSyncStatus] = useState<{ message: string; until: number } | null>(null);
  const [refreshFailed, setRefreshFailed] = useState<{ url: string; until: number } | null>(null);
  const [syncButton, setSyncButton] = useState<SyncButtonInfo>({ state: 'idle' });

  const pendingRefreshRef = useRef<PendingRefresh | null>(null);
  const refreshTimerRef = useRef<number | null>(null);

  const [doubleBuffer, setDoubleBuffer] = useState<{
    active: FrameSlot;
    preload: FrameSlot | null;
    preloadUrl: string;
    visibleUrl: string;
    preloadedReady: boolean;
  }>({
    active: 'a',
    preload: null,
    preloadUrl: '',
    visibleUrl: '',
    preloadedReady: false,
  });

  useEffect(() => {
    void initNotionUrl();
    void establishSidePanelPort();

    const handleStorageChange = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes.currentNotionUrl) {
        const nextUrl = typeof changes.currentNotionUrl.newValue === 'string'
          ? changes.currentNotionUrl.newValue
          : '';
        if (nextUrl && nextUrl !== state.notionUrl) {
          queueRefresh(nextUrl, 'notebook');
        }
      }
    };

    const handleRuntimeMessage = (event: RuntimeEvent) => {
      if (event.type === 'HIGHLIGHT_SYNCED') {
        // Only trigger a refresh preload if we already have a visible page
        // AND the background told us this was a fresh persisted write (not
        // deduped) AND the URL/blockId are both non-empty.
        if (
          shouldPreloadOnHighlightSynced({
            hasVisibleUrl: Boolean(visibleSrc),
            phase: 'ready',
            pageUrl: event.pageUrl,
            quoteBlockId: event.quoteBlockId,
            persisted: true,
          })
        ) {
          const anchorUrl = buildAnchorUrl(event.pageUrl, event.quoteBlockId);
          flashSyncStatus(TEXT_SYNC_STATUS);
          if (NOTION_REFRESH_MODE !== 'native-live' && anchorUrl) {
            queueRefresh(anchorUrl, 'highlight');
          }
        }
        // Reflect the success on the toolbar icon regardless (the persisted
        // write succeeded even if we don't switch frames in native-live mode).
        setSyncButton({ state: 'success', until: Date.now() + SYNC_BUTTON_SUCCESS_TTL_MS });
        return;
      }
      if (event.type === 'HIGHLIGHT_SYNC_FAILED') {
        setSyncFailure({
          message: event.reason || '同步失败',
          until: Date.now() + SYNC_FAILURE_TTL_MS,
        });
        setSyncButton({ state: 'error', hint: '同步失败，点击重试' });
      }
    };

    chrome.storage.local.onChanged.addListener(handleStorageChange);
    chrome.runtime.onMessage.addListener(handleRuntimeMessage as never);
    return () => {
      chrome.storage.local.onChanged.removeListener(handleStorageChange);
      chrome.runtime.onMessage.removeListener(handleRuntimeMessage as never);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.notionUrl]);

  useEffect(() => {
    if (!syncFailure) return;
    const remaining = syncFailure.until - Date.now();
    if (remaining <= 0) {
      setSyncFailure(null);
      return;
    }
    const timer = window.setTimeout(() => setSyncFailure(null), remaining);
    return () => window.clearTimeout(timer);
  }, [syncFailure]);

  useEffect(() => {
    if (!syncStatus) return;
    const remaining = syncStatus.until - Date.now();
    if (remaining <= 0) {
      setSyncStatus(null);
      return;
    }
    const timer = window.setTimeout(() => setSyncStatus(null), remaining);
    return () => window.clearTimeout(timer);
  }, [syncStatus]);

  useEffect(() => {
    if (!refreshFailed) return;
    const remaining = refreshFailed.until - Date.now();
    if (remaining <= 0) {
      setRefreshFailed(null);
      return;
    }
    const timer = window.setTimeout(() => setRefreshFailed(null), remaining);
    return () => window.clearTimeout(timer);
  }, [refreshFailed]);

  useEffect(() => {
    if (syncButton.state !== 'success' || !syncButton.until) return;
    const remaining = syncButton.until - Date.now();
    if (remaining <= 0) {
      setSyncButton({ state: 'idle' });
      return;
    }
    const timer = window.setTimeout(() => setSyncButton({ state: 'idle' }), remaining);
    return () => window.clearTimeout(timer);
  }, [syncButton]);

  async function initNotionUrl() {
    const result = await chrome.storage.local.get('currentNotionUrl');
    const notionUrl = shouldKeepLastUrl(result.currentNotionUrl, '');
    setState({ notionUrl, status: notionUrl ? 'ready' : 'idle', reloadKey: 0 });
    if (notionUrl) {
      setDoubleBuffer((current) => ({ ...current, visibleUrl: notionUrl }));
    }
  }

  function establishSidePanelPort() {
    try {
      const port = chrome.runtime.connect({ name: 'flowden-sidepanel' });
      // Whenever the user resizes or moves windows, the port stays alive; we
      // don't need to do anything here besides keeping the connection open.
      port.onDisconnect.addListener(() => {
        // The background will notify the matching weread tabs to show the
        // launcher button again. We don't auto-reconnect — the user can
        // re-open the Side Panel manually.
      });
    } catch {
      // ignore: side panel context may be unavailable during teardown
    }
  }

  function flashSyncStatus(message: string) {
    setSyncStatus({ message, until: Date.now() + SYNC_STATUS_TTL_MS });
  }

  const queueRefresh = useCallback((anchorUrl: string, reason: PendingRefresh['reason']) => {
    if (!anchorUrl) return;
    pendingRefreshRef.current = { anchorUrl, reason };
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
    }
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      const pending = pendingRefreshRef.current;
      pendingRefreshRef.current = null;
      if (!pending) return;
      applyRefresh(pending.anchorUrl, pending.reason);
    }, REFRESH_DEBOUNCE_MS);
  }, []);

  function applyRefresh(anchorUrl: string, reason: PendingRefresh['reason']) {
    if (NOTION_REFRESH_MODE === 'native-live') return;
    if (NOTION_REFRESH_MODE === 'hard-reload') {
      setState((current) => {
        if (current.notionUrl === anchorUrl) return current;
        return { ...current, notionUrl: anchorUrl, reloadKey: current.reloadKey + 1 };
      });
      return;
    }
    setDoubleBuffer((current) => {
      if (current.visibleUrl === anchorUrl) return current;
      const nextSlot: FrameSlot = current.active === 'a' ? 'b' : 'a';
      return {
        active: current.active,
        preload: nextSlot,
        preloadUrl: anchorUrl,
        visibleUrl: current.visibleUrl,
        preloadedReady: false,
      };
    });
    setState((current) => {
      if (!current.notionUrl) return { ...current, notionUrl: anchorUrl };
      return current;
    });
    window.setTimeout(() => {
      setDoubleBuffer((current) => {
        if (current.preloadUrl !== anchorUrl || current.preloadedReady) return current;
        setRefreshFailed({ url: anchorUrl, until: Date.now() + SYNC_FAILURE_TTL_MS });
        return { ...current, preload: null, preloadUrl: '', preloadedReady: false };
      });
    }, DOUBLE_BUFFER_LOAD_TIMEOUT_MS);
    void reason;
  }

  function commitDoubleBufferSwap() {
    setDoubleBuffer((current) => {
      if (!current.preload || !current.preloadedReady) return current;
      const newActive = current.preload;
      const newVisible = current.preloadUrl;
      const nextPreload: FrameSlot | null = newActive === 'a' ? 'b' : 'a';
      return {
        active: newActive,
        preload: nextPreload,
        preloadUrl: '',
        visibleUrl: newVisible,
        preloadedReady: false,
      };
    });
  }

  const handlePreloadLoad = useCallback((event: React.SyntheticEvent<HTMLIFrameElement>) => {
    const target = event.currentTarget;
    setDoubleBuffer((current) => {
      if (!current.preload || current.preloadUrl !== target.dataset.url) return current;
      if (current.preloadedReady) return current;
      return { ...current, preloadedReady: true };
    });
    window.setTimeout(commitDoubleBufferSwap, DOUBLE_BUFFER_CROSSFADE_MS);
  }, []);

  function manualRetryRefresh() {
    if (!refreshFailed) return;
    setRefreshFailed(null);
    queueRefresh(refreshFailed.url, 'highlight');
  }

  async function handleSyncHighlightClick() {
    if (syncButton.state === 'syncing') return;

    const tab = await findWereadReaderTab();
    if (!tab || typeof tab.id !== 'number') {
      setSyncButton({ state: 'error', hint: '未找到微信读书阅读页' });
      console.log('[FlowDen] manual sync requested, no weread tab');
      return;
    }
    console.log('[FlowDen] matched weread tab', { tabId: tab.id });

    setSyncButton({ state: 'syncing' });
    console.log('[FlowDen] manual sync requested', { tabId: tab.id });

    // Manual reconcile path. The Side Panel delegates to the content script,
// which runs the same bookmark-list diff used by the automatic toolbar
// listener. Both paths share dispatchConfirmedBookmarkOnce.
    setSyncButton({ state: 'syncing' });
    try {
      const response = (await chrome.tabs.sendMessage(tab.id, {
        type: 'RECONCILE_WEREAD_BOOKMARKS',
      } satisfies RuntimeMessage)) as RuntimeResponse | undefined;

      if (!response) {
        setSyncButton({ state: 'error', hint: '划线页面未响应' });
        return;
      }
      if (!response.ok) {
        setSyncButton({ state: 'error', hint: response.error || '同步失败' });
        return;
      }

      // Reconcile response is a typed object { ok, state, highlightKey? }.
      // Map the state to button transitions consistent with the automatic
      // bookmark-diff path. Fresh success transitions are driven by the
      // HIGHLIGHT_SYNCED broadcast — avoid flipping the button twice.
      const r = response as unknown as {
        state?: 'dispatched' | 'deduped' | 'empty' | 'baseline-uninit' | 'not-weread';
        highlightKey?: string;
      };
      switch (r.state) {
        case 'dispatched':
          // success is rendered by the HIGHLIGHT_SYNCED broadcast handler.
          break;
        case 'deduped':
          setSyncButton({ state: 'idle', hint: '已经同步过' });
          return;
        case 'empty':
          setSyncButton({ state: 'idle', hint: '没有待同步划线' });
          flashSyncStatus('没有待同步划线');
          return;
        case 'baseline-uninit':
          setSyncButton({ state: 'idle', hint: '已准备，请重新划线' });
          flashSyncStatus('已准备，请重新划线');
          return;
        case 'not-weread':
          setSyncButton({ state: 'error', hint: '未找到微信读书阅读页' });
          return;
        default:
          setSyncButton({ state: 'idle' });
          return;
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      setSyncButton({ state: 'error', hint: reason });
    }
  }

  const visibleSlot = doubleBuffer.active;
  const visibleSrc =
    NOTION_REFRESH_MODE === 'hard-reload'
      ? state.notionUrl
      : doubleBuffer.visibleUrl || state.notionUrl;
  const visibleKey =
    NOTION_REFRESH_MODE === 'hard-reload' ? state.reloadKey : `visible-${doubleBuffer.active}`;

  return (
    <div className="flowden-sidepanel">
      <main className="flowden-notion-area">
        {/*
          Always render the iframe shell so the visible-src contract holds.
          Loading overlays sit ABOVE the iframe, never replace it. That way the
          previously persisted Notion view (storage -> init) is preserved if
          init later reports an empty URL, and a refresh failure cannot blank
          the entire area.
        */}
        <NotionFrameStack
          activeSlot={visibleSlot}
          preloadSlot={doubleBuffer.preload}
          preloadUrl={doubleBuffer.preloadUrl}
          visibleUrl={visibleSrc}
          visibleKey={visibleKey}
          onPreloadLoad={handlePreloadLoad}
        />

        {state.status === 'loading' ? (
          <div className="flowden-loading-overlay" role="status" aria-live="polite">
            <div className="flowden-spinner" />
            <span>{TEXT_LOADING}</span>
          </div>
        ) : null}

        {state.status === 'idle' && !visibleSrc ? (
          <div className="flowden-loading-overlay" role="status" aria-live="polite">
            <span>{TEXT_NO_URL}</span>
          </div>
        ) : null}

        {refreshFailed ? (
          <div className="flowden-refresh-failed-overlay" role="alert">
            <span>{TEXT_REFRESH_FAILED}</span>
            <button type="button" onClick={manualRetryRefresh}>
              重试
            </button>
          </div>
        ) : null}
      </main>

      <aside className="flowden-tool-rail" aria-label="FlowDen 工具栏">
        <button
          type="button"
          className={`flowden-tool-button sync-${syncButton.state}`}
          aria-label="同步划线"
          title={syncButton.hint ?? '同步划线'}
          aria-busy={syncButton.state === 'syncing'}
          disabled={syncButton.state === 'syncing'}
          onClick={handleSyncHighlightClick}
        >
          {syncButton.state === 'success' ? (
            <CheckIcon />
          ) : syncButton.state === 'error' ? (
            <AlertIcon />
          ) : syncButton.state === 'syncing' ? (
            <SpinnerIcon />
          ) : (
            <HighlighterIcon />
          )}
        </button>
      </aside>

      <style>{GLOBAL_SIDE_PANEL_CSS}</style>
    </div>
  );
}

type NotionFrameStackProps = {
  activeSlot: FrameSlot;
  preloadSlot: FrameSlot | null;
  preloadUrl: string;
  visibleUrl: string;
  visibleKey: string | number;
  onPreloadLoad: (event: React.SyntheticEvent<HTMLIFrameElement>) => void;
};

function NotionFrameStack(props: NotionFrameStackProps) {
  const { activeSlot, preloadSlot, preloadUrl, visibleUrl, visibleKey, onPreloadLoad } = props;
  const preloadIsVisible = preloadSlot === activeSlot && preloadUrl === visibleUrl;
  const hasVisible = typeof visibleUrl === 'string' && visibleUrl.length > 0;

  return (
    <div className="notion-frame-stack">
      {hasVisible ? (
        <iframe
          key={`slot-${activeSlot}-${visibleKey}`}
          title="Notion"
          src={visibleUrl}
          className="visible"
          data-slot={activeSlot}
          data-url={visibleUrl}
          allow="clipboard-read; clipboard-write"
        />
      ) : null}
      {preloadSlot && preloadUrl && !preloadIsVisible ? (
        <iframe
          key={`preload-${preloadSlot}-${preloadUrl}`}
          title="Notion preload"
          src={preloadUrl}
          className="hidden"
          data-slot={preloadSlot}
          data-url={preloadUrl}
          onLoad={onPreloadLoad}
          aria-hidden="true"
        />
      ) : null}
    </div>
  );
}

function FloatingNotice({ tone, message }: { tone: 'info' | 'error'; message: string }) {
  return (
    <div role="status" className={`flowden-floating-notice ${tone}`}>
      {message}
    </div>
  );
}

// ─── Icons (inline SVG, monoline, single color) ─────────────────────────────

const ICON_PROPS = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

function HighlighterIcon() {
  return (
    <svg {...ICON_PROPS}>
      <path d="M9 11l-5 5v3h3l5-5" />
      <path d="M13 7l4-4 4 4-4 4-4-4z" />
      <path d="M13 7l-4 4 5 5 4-4" />
      <path d="M9 15l-2 2" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg {...ICON_PROPS}>
      <path d="M4 12l5 5L20 6" />
    </svg>
  );
}

function AlertIcon() {
  return (
    <svg {...ICON_PROPS}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5" />
      <path d="M12 16h.01" />
    </svg>
  );
}

function SpinnerIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      aria-hidden
      className="flowden-tool-spinner"
    >
      <path d="M12 3a9 9 0 1 0 9 9" />
    </svg>
  );
}

// ─── Tab resolution ────────────────────────────────────────────────────────

function queryTabs(queryInfo: chrome.tabs.QueryInfo): Promise<chrome.tabs.Tab[]> {
  return new Promise((resolve) => {
    try {
      chrome.tabs.query(queryInfo, (tabs) => resolve(Array.isArray(tabs) ? tabs : []));
    } catch {
      resolve([]);
    }
  });
}

async function findWereadReaderTab(): Promise<chrome.tabs.Tab | null> {
  // 1. Active WeRead tab in the Side Panel's window.
  try {
    const ownWindow = await chrome.windows.getCurrent();
    if (ownWindow && typeof ownWindow.id === 'number') {
      const activeInWindow = await queryTabs({
        active: true,
        windowId: ownWindow.id,
        url: WEREAD_READER_MATCH,
      });
      if (activeInWindow[0]) return activeInWindow[0];
    }
  } catch {
    // ignore: windows API can fail in some side-panel contexts
  }
  // 2. Any active WeRead tab.
  const activeAnywhere = await queryTabs({ active: true, url: WEREAD_READER_MATCH });
  if (activeAnywhere[0]) return activeAnywhere[0];
  // 3. Most recently used WeRead tab.
  const readerTabs = await queryTabs({ url: WEREAD_READER_MATCH });
  if (!readerTabs.length) return null;
  const sorted = readerTabs
    .slice()
    .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  return sorted[0] ?? null;
}

function isConfirmedHighlightResponse(
  response: RuntimeResponse | undefined,
): response is Extract<RuntimeResponse, { ok: true; confirmedHighlight: unknown }> {
  if (!response || !response.ok) return false;
  return Object.prototype.hasOwnProperty.call(response, 'confirmedHighlight');
}

function buildAnchorUrl(pageUrl: string, quoteBlockId?: string): string {
  const normalizedPage = typeof pageUrl === 'string' ? pageUrl.trim() : '';
  const normalizedId = typeof quoteBlockId === 'string' ? quoteBlockId.replace(/-/g, '').trim() : '';
  if (!normalizedPage) return '';
  if (!normalizedId) return normalizedPage;
  return `${normalizedPage}#${normalizedId}`;
}

const GLOBAL_SIDE_PANEL_CSS = `
html,
body,
#root {
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  overflow: hidden;
}
* {
  box-sizing: border-box;
}
.flowden-sidepanel {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 32px;
  width: 100%;
  height: 100vh;
  min-width: 0;
  overflow: hidden;
  background: #191919;
  font-family: "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
}
.flowden-notion-area {
  position: relative;
  min-width: 0;
  height: 100%;
  overflow: hidden;
  background: var(--notion-background, #191919);
}
.flowden-tool-rail {
  position: relative;
  z-index: 100;
  width: 32px;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: 52px;
  box-sizing: border-box;
  background: #191919;
  border-left: 1px solid rgba(255, 255, 255, 0.08);
  overflow: visible;
}
.flowden-tool-button {
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: rgba(255, 255, 255, 0.72);
  background: transparent;
  cursor: pointer;
  box-sizing: border-box;
  transition:
    color 120ms ease,
    background-color 120ms ease,
    transform 120ms ease,
    opacity 120ms ease;
}
.flowden-tool-button:hover {
  color: #fff;
  background: rgba(255, 255, 255, 0.1);
}
.flowden-tool-button:active {
  transform: scale(0.94);
}
.flowden-tool-button:disabled {
  opacity: 0.45;
  cursor: default;
}
.flowden-tool-button.sync-syncing {
  color: rgba(255, 255, 255, 0.85);
}
.flowden-tool-button.sync-success {
  color: #6cd49a;
}
.flowden-tool-button.sync-error {
  color: #e8747d;
}
.flowden-tool-spinner {
  animation: flowden-tool-spin 1s linear infinite;
}
@keyframes flowden-tool-spin {
  to { transform: rotate(360deg); }
}
@keyframes flowden-loader-spin {
  to { transform: rotate(360deg); }
}
.notion-frame-stack {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--notion-background, #191919);
}
.notion-frame-stack iframe {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
  transition: opacity ${DOUBLE_BUFFER_CROSSFADE_MS}ms ease;
}
.notion-frame-stack iframe.visible {
  opacity: 1;
  pointer-events: auto;
}
.notion-frame-stack iframe.hidden {
  opacity: 0;
  pointer-events: none;
}
.flowden-centerflow {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  color: #C9BEB2;
  font-size: 14px;
  line-height: 1.6;
  padding: 24px;
  text-align: center;
}
.flowden-loading-overlay {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  background: rgba(25, 25, 25, 0.82);
  color: rgba(255, 255, 255, 0.86);
  pointer-events: none;
  font-size: 13px;
}
.flowden-refresh-failed-overlay {
  position: absolute;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  z-index: 6;
  display: inline-flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  border: 1px solid rgba(232, 116, 125, 0.55);
  border-radius: 999px;
  background: rgba(35, 16, 16, 0.94);
  color: #ffb6bb;
  pointer-events: auto;
  font-size: 12px;
  line-height: 1.4;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
}
.flowden-refresh-failed-overlay button {
  border: 0;
  border-radius: 999px;
  background: rgba(232, 116, 125, 0.18);
  color: inherit;
  padding: 4px 12px;
  font: inherit;
  cursor: pointer;
}
.flowden-spinner {
  width: 32px;
  height: 32px;
  border: 3px solid #E8E0D6;
  border-top-color: #D98A94;
  border-radius: 50%;
  animation: flowden-loader-spin 1s linear infinite;
}
.flowden-floating-notice {
  position: absolute;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  z-index: 50;
  max-width: min(90vw, 480px);
  padding: 8px 14px;
  border-radius: 999px;
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
  pointer-events: none;
  box-shadow: 0 8px 24px rgba(43, 38, 32, 0.18);
}
.flowden-floating-notice.info {
  background: rgba(47, 95, 79, 0.95);
}
.flowden-floating-notice.error {
  background: rgba(168, 64, 64, 0.95);
}
.flowden-retry-button {
  position: absolute;
  left: 50%;
  bottom: 56px;
  transform: translateX(-50%);
  z-index: 60;
  max-width: min(90vw, 480px);
  padding: 8px 16px;
  border: none;
  border-radius: 999px;
  background: rgba(168, 64, 64, 0.95);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(43, 38, 32, 0.18);
  font-family: inherit;
}
`;

createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <SidePanelApp />
  </React.StrictMode>,
);