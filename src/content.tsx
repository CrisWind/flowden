import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type {
  ReconcileWereadBookmarksResponse,
  RuntimeEvent,
  RuntimeMessage,
  RuntimeResponse,
  SourceBook,
  WereadHighlightPayload,
} from './lib/messages';
import {
  extractParagraphContext,
  getReadingRoot,
  isExcludedUi,
  isReadingPage,
  looksLikeHighlightNode,
  normalizeText,
  readHighlightId,
  resolveBookTitle,
  resolveChapterTitle,
  resolveWereadNumericBookId,
  resolveWereadPageFallback,
} from './lib/selectors';
import { fetchWereadBookmarks, diffNewBookmarks, type WereadBookmark } from './lib/weread-bookmarks';

type SelectionBubbleState = {
  visible: boolean;
  top: number;
  left: number;
  selection: SelectionSnapshot | null;
};

type SelectionSnapshot = {
  selectedText: string;
  chapter: string;
  book: SourceBook;
};

type ToastState = {
  visible: boolean;
  message: string;
  tone: 'success' | 'error';
  until?: number;
};

type ToolbarMode = 'actions' | 'thought';

type HighlightFallbackState = {
  visible: boolean;
  top: number;
  left: number;
  pending: PendingHighlight | null;
};

type PendingHighlight = {
  text: string;
  chapter: string;
  book: SourceBook;
  highlightKey: string;
};

const TOAST_VISIBLE_MS = 2200;
const TEXT_OPENING_NOTEBOOK = '正在打开 Notion...';
const TEXT_SAVING = '正在保存...';
const TEXT_SAVED = '已存到 Notion';
const TEXT_SAVE_FAILED = '保存失败，请稍后再试。';
const TEXT_MAKE_NOTE = '做笔记';
const TEXT_SAVE_CARD = '✨ 存为卡片';
const TEXT_WRITE_THOUGHT = '📝 写想法';
const TEXT_SAVE_THOUGHT = '保存想法';
const TEXT_THOUGHT_HINT = '写下一句此刻的想法...';
const TEXT_PLACEHOLDER_TITLE = '微信读书 ';
const TEXT_UNNAMED_TITLE = '微信读书 未命名';
const TEXT_SYNC_HIGHLIGHT = '同步到 Notion';
const TEXT_SYNCING_HIGHLIGHT_SEARCH = '正在同步划线…';
const TEXT_NO_NEW_HIGHLIGHT = '未检测到新划线';
const TEXT_SYNC_HIGHLIGHTING = '正在写入 Notion…';
const TEXT_SYNC_HIGHLIGHT_OK = '已写入 Notion';
const TEXT_SYNC_HIGHLIGHT_FAIL = '写入失败，点击重试';
const HIGHLIGHT_DEBOUNCE_MS = 300;
const INFLIGHT_DEDUPE_TTL_MS = 1500;

const LEGACY_SELECTORS = [
  '#flowden-root',
  '#flowden-toolbar-root',
  '#flowden-save-card-root',
  '#flowden-content-host',
  '[data-flowden-legacy-toolbar]',
  '[data-flowden-save-card]',
];
const LEGACY_STYLE_SELECTOR = 'style[data-flowden-style]';
const CONTENT_ROOT_ID = 'flowden-content-root';

const SELECTORS_FOR_HIGHLIGHT_SCOPE = [
  '[data-testid="reader-content"]',
  '.readerChapterContent',
  '.readerContent',
  '.reader-content',
  '[class*="readerContent"]',
  '[class*="chapterContent"]',
  '[class*="preRenderContainer"]',
  'main',
  'article',
].join(',');

function cleanupLegacyRoots() {
  let removed = 0;
  for (const selector of LEGACY_SELECTORS) {
    document.querySelectorAll(selector).forEach((node) => {
      node.remove();
      removed += 1;
    });
  }
  document.querySelectorAll(LEGACY_STYLE_SELECTOR).forEach((node) => {
    node.remove();
    removed += 1;
  });
  // Clean up the old global pending-highlight key — superseded by the
  // module-scope ref in this version.
  void chrome.storage.local.remove('flowden_latest_pending_highlight').catch(() => undefined);
  if (removed > 0) {
    console.log('[FlowDen] legacy roots removed', { count: removed });
  }
}

let reactRoot: Root | null = null;
let bootstrapTabId: number | null = null;

// Module-scope "last confirmed highlight" buffer. The Side Panel asks the
// content script for this on demand — no storage, no tabId round-trip.
const lastConfirmedHighlightRef: { current: WereadHighlightPayload | null } = { current: null };
const launcherVisibleState: { current: boolean } = { current: true };
// Active idle timeout for the create-button "no new bookmark within 2s"
// soft failure Toast. Cleared when the poll cycle naturally completes OR
// the dispatch callback fires. Module-scope so the poll runner can reach
// it without having to thread the id through the callback.
const createIdleTimeoutRef: { current: number | null } = { current: null };

// Module-level bookmark snapshot shared between the baseline initializer and
// the diff trigger. Stored outside React state because (a) it's only read by
// sibling effects via direct field access, (b) React Strict Mode dev double-
// invocation must NOT refetch the same baseline twice — the fetch promise is
// memoized so all callers await the same in-flight response.
const bookmarkBaseline: { current: WereadBookmark[] } = { current: [] };
const bookmarkBaselinePromise: { current: Promise<void> | null } = { current: null };
const bookmarkPollInFlight: { current: { cancelled: boolean } | null } = { current: null };

// Toolbar button classification. Returns one of:
//   - 'create' → user wants to add a highlight (underlineStraight / wave / marker / thought)
//   - 'remove' → user wants to delete an existing highlight (.removeUnderline)
//   - 'ignore' → any other button (copy / write thought / AI / search / close / etc.)
function classifyToolbarButton(target: EventTarget | null):
    'create' | 'remove' | 'ignore' {
  if (!(target instanceof Element)) return 'ignore';
  // The button might be an inner <span>/<svg>; walk up to the real <button>.
  const btn = target.closest('button.toolbarItem');
  if (!(btn instanceof HTMLButtonElement)) return 'ignore';
  if (btn.classList.contains('removeUnderline')) return 'remove';
  // Creation toolbar buttons carry one of these four modifier classes.
  if (
    btn.classList.contains('underlineStraight') ||
    btn.classList.contains('underlineHandWrite') ||
    btn.classList.contains('underlineBg') ||
    btn.classList.contains('underlineThought')
  ) {
    return 'create';
  }
  return 'ignore';
}

const POLL_OFFSETS_MS = [350, 550, 850, 1300, 2000];

function startBookmarkDiffPoll(
  onResult: (
    bookmark: WereadBookmark,
    source: 'unique' | 'ambiguous-newest',
    latestSnapshot: WereadBookmark[]
  ) => void,
  startedAt: number,
  onCycleEnd: (status: 'found' | 'not-found' | 'cancelled' | 'failed', error?: unknown) => void,
): void {
  // Supersede any in-flight poll cycle. Cancelling the previous cycle avoids
  // duplicate Notion writes when the user clicks two creation buttons in
  // quick succession.
  if (bookmarkPollInFlight.current) {
    bookmarkPollInFlight.current.cancelled = true;
  }
  const cycle: { cancelled: boolean; pendingTimer: number | null } = {
    cancelled: false,
    pendingTimer: null,
  };
  bookmarkPollInFlight.current = cycle;

  void (async () => {
    // startedAt comes from the caller (the user's pointerdown click) so the
    // absolute time offsets are correct even if the user waited 30s after
    // page load before clicking.
    try {
      const baselinePromise = bookmarkBaselinePromise.current;
      if (!baselinePromise) {
        console.debug('[FlowDen] bookmark diff poll skipped: no baseline');
        return;
      }
      await baselinePromise;
      if (cycle.cancelled) return;
      const bookId = resolveWereadNumericBookId();
      if (!bookId) return;
      const before = bookmarkBaseline.current;
      let pickAt: WereadBookmark | null = null;
      let pickMode: 'none' | 'one' | 'many' = 'none';
      let latestSnapshot: WereadBookmark[] = [];
      let found = false;
      let anyFetch = false;
      for (let i = 0; i < POLL_OFFSETS_MS.length && !found; i++) {
        if (cycle.cancelled) return;
        // Absolute time target from the very first call site. This is the
        // bug fix: previously POLL_OFFSETS_MS were interpreted as the
        // delta BETWEEN consecutive ticks, so five 200/500/900/1500/2500
        // ticks actually fired at 200/900/1750/3050/5050 (additive sleep)
        // and the bookmark that lands at 474ms wasn't seen until ~5s.
        const targetAt = startedAt + POLL_OFFSETS_MS[i];
        const waitMs = Math.max(0, targetAt - performance.now());
        if (waitMs > 0) {
          await new Promise<void>((r) => {
            const handle = window.setTimeout(() => {
              cycle.pendingTimer = null;
              r();
            }, waitMs);
            cycle.pendingTimer = handle;
          });
        }
        if (cycle.cancelled) return;
        const tickStart = performance.now();
        try {
          const latest = await fetchWereadBookmarks(bookId);
          if (cycle.cancelled) return;
          anyFetch = true;
          // Do NOT promote bookmarkBaseline.current = latest here. Baseline
          // is only advanced AFTER dispatch returns persisted/deduped. On
          // dispatch failure the baseline stays at the previous snapshot
          // so the next manual reconcile can re-discover the same new
          // bookmark.
          const added = diffNewBookmarks(before, latest);
          if (added.length === 1) {
            pickAt = added[0];
            pickMode = 'one';
            latestSnapshot = latest;
            found = true;
          } else if (added.length > 1) {
            const withTs = added.filter((b) => typeof b.createTime === 'number');
            if (withTs.length > 0) {
              withTs.sort((a, b) => (b.createTime as number) - (a.createTime as number));
              pickAt = withTs[0];
              pickMode = 'many';
            } else {
              pickMode = 'many';
            }
            latestSnapshot = latest;
          }
        } catch (pollErr) {
          if (cycle.cancelled) return;
          console.debug('[FlowDen] bookmark diff poll iteration failed', {
            offset: POLL_OFFSETS_MS[i],
            error: pollErr,
          });
          onCycleEnd('failed', pollErr);
          return;
        }
        // Surface tick timing so we can verify the absolute schedule from
        // DevTools without changing the production debug behaviour.
        console.debug('[FlowDen] bookmark poll tick', {
          offset: POLL_OFFSETS_MS[i],
          scheduled: Math.round(targetAt - startedAt),
          firedAt: Math.round(performance.now() - startedAt),
          fetchMs: Math.round(performance.now() - tickStart),
        });
      }
      if (cycle.cancelled) return;
      if (found && pickMode === 'one' && pickAt) {
        console.debug('[FlowDen] bookmark diff poll: one new highlight', {
          bookmarkKey: pickAt.bookmarkKey,
          chapterUid: pickAt.chapterUid,
          range: pickAt.range,
          textLength: pickAt.text.length,
          detectedAtMs: Math.round(performance.now() - startedAt),
        });
        onResult(pickAt, 'unique', latestSnapshot);
        onCycleEnd('found');
      } else if (pickMode === 'many' && pickAt) {
        console.debug('[FlowDen] bookmark diff poll: ambiguous new entries, no sync', {
          note: 'only the unique case dispatches',
          detectedAtMs: Math.round(performance.now() - startedAt),
        });
      } else if (anyFetch) {
        console.debug('[FlowDen] bookmark diff poll: no new bookmark within window', {
          elapsedMs: Math.round(performance.now() - startedAt),
        });
        // Poll finished without finding a new bookmark; the 2s idle Toast
        // (if still pending) would otherwise fire long after the user moved
        // on. The idle Toast is the only authoritative user-facing signal.
        if (createIdleTimeoutRef.current !== null) {
          window.clearTimeout(createIdleTimeoutRef.current);
          createIdleTimeoutRef.current = null;
        }
        onCycleEnd('not-found');
      } else if (cycle.cancelled) {
        onCycleEnd('cancelled');
      }
    } finally {
      if (cycle.pendingTimer !== null) {
        window.clearTimeout(cycle.pendingTimer);
        cycle.pendingTimer = null;
      }
      if (bookmarkPollInFlight.current === cycle) {
        bookmarkPollInFlight.current = null;
      }
    }
  })();
}

bootstrap();

function bootstrap() {
  if (!isReadingPage()) return;

  // ─── Idempotent cleanup of legacy DOM from earlier extension versions ───
  cleanupLegacyRoots();

  if (document.getElementById(CONTENT_ROOT_ID)) return;

  const host = document.createElement('div');
  host.id = CONTENT_ROOT_ID;
  host.dataset.flowdenVersion = chrome.runtime.getManifest().version;
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });
  const mount = document.createElement('div');
  shadow.appendChild(mount);

  const style = document.createElement('style');
  style.dataset.flowdenStyle = 'true';
  style.textContent = `
    :host { all: initial; }
    *, *::before, *::after { box-sizing: border-box; }
    button, textarea { font: inherit; }
    .flowden-shell {
      --fd-paper: #F7F3EC;
      --fd-paper-strong: rgba(252, 250, 246, 0.96);
      --fd-ink: #2B2620;
      --fd-ink-soft: #5F564C;
      --fd-line: #C9BEB2;
      --fd-accent: #D98A94;
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 2147483646;
      font-family: "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    }
    .flowden-note-button {
      position: fixed;
      right: 18px;
      bottom: 18px;
      pointer-events: auto;
      border: 1px solid var(--fd-line);
      border-radius: 999px;
      background: var(--fd-paper);
      color: var(--fd-ink);
      padding: 11px 16px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      box-shadow: 0 8px 24px rgba(43, 38, 32, 0.12);
    }
    .flowden-toolbar {
      position: fixed;
      transform: translate(-50%, -100%);
      pointer-events: auto;
      display: grid;
      gap: 10px;
      min-width: 220px;
      border: 1px solid rgba(201, 190, 178, 0.95);
      border-radius: 20px;
      background: var(--fd-paper-strong);
      backdrop-filter: blur(12px);
      padding: 12px;
      box-shadow: 0 14px 36px rgba(43, 38, 32, 0.16);
    }
    .flowden-toolbar-row {
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .flowden-selection-button {
      border: 1px solid var(--fd-accent);
      border-radius: 999px;
      background: var(--fd-accent);
      color: white;
      padding: 8px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      box-shadow: 0 6px 18px rgba(217, 138, 148, 0.4);
    }
    .flowden-toolbar-secondary {
      border: 1px solid var(--fd-line);
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.76);
      color: var(--fd-ink);
      padding: 8px 12px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
    }
    .flowden-selection-button[disabled],
    .flowden-toolbar-secondary[disabled] {
      opacity: 0.7;
      cursor: wait;
    }
    .flowden-thought-box {
      width: 260px;
      min-height: 76px;
      resize: none;
      border: 1px solid rgba(201, 190, 178, 0.95);
      border-radius: 14px;
      padding: 10px 12px;
      background: rgba(255, 255, 255, 0.92);
      color: var(--fd-ink);
      font-size: 13px;
      line-height: 1.6;
      outline: none;
    }
    .flowden-thought-box:focus {
      border-color: var(--fd-accent);
      box-shadow: 0 0 0 3px rgba(217, 138, 148, 0.16);
    }
    .flowden-toolbar-caption {
      font-size: 12px;
      line-height: 1.5;
      color: var(--fd-ink-soft);
    }
    .flowden-toast {
      position: fixed;
      left: 50%;
      bottom: 96px;
      transform: translate(-50%, 0);
      pointer-events: none;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      max-width: min(80vw, 520px);
      padding: 10px 18px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 600;
      letter-spacing: 0.02em;
      color: #fff;
      box-shadow: 0 12px 32px rgba(43, 38, 32, 0.18);
      transition: opacity 200ms ease, transform 200ms ease;
      text-align: center;
    }
    .flowden-toast.success {
      background: rgba(47, 95, 79, 0.95);
    }
    .flowden-toast.error {
      background: rgba(168, 64, 64, 0.95);
    }
    .flowden-sync-button {
      pointer-events: auto;
      border: 1px solid var(--fd-accent);
      border-radius: 999px;
      background: var(--fd-accent);
      color: #fff;
      padding: 8px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      box-shadow: 0 6px 18px rgba(217, 138, 148, 0.4);
    }
    .flowden-sync-button[disabled] {
      opacity: 0.7;
      cursor: wait;
    }
    .flowden-sync-button.error {
      background: rgba(168, 64, 64, 0.95);
      border-color: rgba(168, 64, 64, 0.95);
    }
  `;
  shadow.appendChild(style);

  bootstrapTabId = resolveTabId();
  void bootstrapTabId;

  reactRoot = createRoot(mount);
  reactRoot.render(
    <React.StrictMode>
      <ContentApp />
    </React.StrictMode>,
  );

  // NOTE: We deliberately do NOT register pagehide/beforeunload handlers.
  // Those events fire on SPA soft navigation, tab hiding, bfcache restore,
  // and brief network blips — unmounting React then kills the highlight
  // MutationObserver and we never restart because bootstrap() short-circuits
  // when the root node still exists. Keep the React tree alive for the full
  // lifetime of the document.
}

function resolveTabId(): number | null {
  // chrome.tabs API is unavailable in content scripts; the background can
  // pass it via the request payload. For content-local writes we use the
  // URL hash as a fallback so multiple reader tabs don't collide.
  try {
    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''));
    const raw = hashParams.get('tabId');
    if (raw && /^\d+$/.test(raw)) return Number(raw);
  } catch {
    // ignore
  }
  return null;
}

function ContentApp() {
  const [bubble, setBubble] = useState<SelectionBubbleState>(hiddenBubbleState());
  const [toolbarMode, setToolbarMode] = useState<ToolbarMode>('actions');
  const [savingAction, setSavingAction] = useState<'card' | 'thought' | null>(null);
  const [thought, setThought] = useState('');
  const [toast, setToast] = useState<ToastState>({ visible: false, message: '', tone: 'success' });
  const [highlightFallback, setHighlightFallback] = useState<HighlightFallbackState>({
    visible: false,
    top: 0,
    left: 0,
    pending: null,
  });
  const [syncing, setSyncing] = useState(false);
  const [launcherVisible, setLauncherVisibleState] = useState(true);

  const recentHighlightKeys = useRef<Map<string, number>>(new Map());
  const candidateSelectionRef = useRef<{ text: string; chapter: string; book: SourceBook; ts: number } | null>(null);

  useEffect(() => {
    const updateBubble = () => {
      if (toolbarMode === 'thought') return;
      const next = buildSelectionBubbleState();
      setBubble(next);

      // Save the latest non-collapsed selection as a candidate. We never sync
      // directly here — only the MutationObserver (or the fallback button)
      // can promote a candidate into a real highlight.
      if (next.visible && next.selection) {
        candidateSelectionRef.current = {
          text: next.selection.selectedText,
          chapter: next.selection.chapter,
          book: next.selection.book,
          ts: Date.now(),
        };
      } else if (window.getSelection()?.isCollapsed) {
        // Don't clear immediately — keep the candidate around for a short
        // window so the MutationObserver fired by WeRead right after the user
        // clicks the highlight color can still match against the same text.
      }
    };

    const deferUpdate = () => {
      window.setTimeout(updateBubble, 0);
    };

    const handleScroll = () => {
      if (!bubble.visible || toolbarMode === 'thought') return;
      updateBubble();
    };

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest('#flowden-content-host')) return;
      clearToolbar();
    };

    document.addEventListener('mouseup', deferUpdate, true);
    document.addEventListener('selectionchange', deferUpdate, true);
    document.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleScroll);

    return () => {
      document.removeEventListener('mouseup', deferUpdate, true);
      document.removeEventListener('selectionchange', deferUpdate, true);
      document.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleScroll);
    };
  }, [bubble.visible, toolbarMode]);

  // Step 2+3: pull the current book's bookmark snapshot once on mount.
  // No diffing, no button listeners, no Notion calls, no Toast.
  // Failure must not block the bubble / Side Panel / "做笔记" UI.
  // Empty deps are intentional: the initial fetch is one-shot per page load.
  useEffect(() => {
    let disposed = false;
    const ensureStarted = (): Promise<void> => {
      if (bookmarkBaselinePromise.current) return bookmarkBaselinePromise.current;
      const bookId = resolveWereadNumericBookId();
      if (!bookId) {
        console.debug('[FlowDen] bookmark baseline skipped: no bookId');
        return Promise.resolve();
      }
      bookmarkBaselinePromise.current = (async () => {
        try {
          const bookmarks = await fetchWereadBookmarks(bookId);
          if (disposed) return;
          bookmarkBaseline.current = bookmarks;
          console.debug('[FlowDen] bookmark baseline initialized', {
            bookId,
            count: bookmarks.length,
          });
        } catch (error) {
          if (disposed) return;
          console.debug('[FlowDen] bookmark baseline unavailable', error);
        }
      })();
      return bookmarkBaselinePromise.current;
    };
    void ensureStarted();
    return () => {
      disposed = true;
    };
  }, []);

  // Manual-reconcile message from the Side Panel sync button. The Side Panel
  // cannot look at the DOM to find new bookmarks; instead it asks the content
  // script to perform the same diff the toolbar pointerdown path uses.
  useEffect(() => {
    const handle = (
      message: RuntimeMessage,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (response: ReconcileWereadBookmarksResponse) => void,
    ) => {
      if (message.type !== 'RECONCILE_WEREAD_BOOKMARKS') return false;
      const bookId = resolveWereadNumericBookId();
      if (!bookId) {
        sendResponse({ ok: false, state: 'not-weread', reason: 'no bookId' });
        return true;
      }
      // Make sure baseline is loaded before diffing.
      (async () => {
        try {
          await bookmarkBaselinePromise.current;
        } catch {
          /* baseline init already logged */
        }
        if (!bookmarkBaseline.current.length) {
          sendResponse({ ok: false, state: 'baseline-uninit' });
          return;
        }
        let latest: WereadBookmark[];
        try {
          latest = await fetchWereadBookmarks(bookId);
        } catch (error) {
          sendResponse({
            ok: false,
            state: 'not-weread',
            reason: error instanceof Error ? error.message : 'fetch failed',
          });
          return;
        }
        const added = diffNewBookmarks(bookmarkBaseline.current, latest);
        if (added.length !== 1) {
          sendResponse({ ok: true, state: added.length === 0 ? 'empty' : 'empty' });
          return;
        }
        const pick = added[0];
        const dispatchResponse = await dispatchConfirmedBookmarkOnce(
          pick,
          bookId,
          latest,
        );
        // dispatchConfirmedBookmarkOnce shows toasts on its own.
        sendResponse({
          ok: dispatchResponse.ok,
          state: dispatchResponse.ok ? 'dispatched' : 'empty',
          highlightKey: pick.bookmarkKey,
          reason: dispatchResponse.reason,
        });
      })();
      // Tell chrome we will respond asynchronously.
      return true;
    };
    chrome.runtime.onMessage.addListener(handle);
    return () => {
      chrome.runtime.onMessage.removeListener(handle);
    };
  }, []);

  // Step 4a: capture-phase pointerdown listener that classifies creation-style
  // toolbar buttons. No polling, no Notion call, no Toast. Step 4b will wire
  // the diff + sync trigger on top of this.
  useEffect(() => {
    if (!isReadingPage()) return;
    let disposed = false;
    const handlePointerDown = (event: PointerEvent) => {
      if (disposed) return;
      const target = event.target instanceof Element ? event.target : null;
      console.debug('[FlowDen] toolbar pointerdown observed', {
        targetTag: target?.tagName ?? null,
        targetClass: target?.className ?? null,
      });
      const verdict = classifyToolbarButton(event.target);
      if (verdict === 'ignore') return;
      if (verdict === 'create') {
        const traceId = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        const createdAt = performance.now();
        console.debug('[FlowDen] create-button trace', { traceId, t: Math.round(createdAt) });
        // Immediate user feedback: the user clicked a creation button and the
        // extension is now actively looking for the persisted bookmark. We
        // do NOT show "已捕获" or any success message until the Notion API
        // confirms a real persisted write.
        setSyncing(true);
        showToast(TEXT_SYNCING_HIGHLIGHT_SEARCH, 'success', { short: true });
        // If the entire 5-poll cycle completes without a found bookmark, the
        // poll runner's onCycleEnd will surface a "未检测到新划线" Toast. This
        // replaces the older independent 2s setTimeout that races the last
        // fetch settling.
        const bookIdHint = resolveWereadNumericBookId();
        // startedAt is captured here at the moment the user actually clicked
        // — NOT from baseline init or module load time.
        const startedAt = performance.now();
        startBookmarkDiffPoll(
          (bookmark, _source, latestSnapshot) => {
            console.debug('[FlowDen] dispatch trace', {
              traceId,
              bookmarkKey: bookmark.bookmarkKey,
              tSinceCreate: Math.round(performance.now() - createdAt),
            });
            void dispatchConfirmedBookmarkOnce(bookmark, bookIdHint, latestSnapshot, traceId);
          },
          startedAt,
          (status, _error) => {
            // The dispatch callback above already handles 'found'. This
            // handler only runs when there is no dispatch — so we either
            // didn't find a new bookmark or the cycle was cancelled.
            if (status === 'found') return;
            if (status === 'cancelled' || status === 'failed') return;
            // status === 'not-found'
            if (!disposed && syncing) {
              setSyncing(false);
              showToast(TEXT_NO_NEW_HIGHLIGHT, 'error', { short: true });
            }
          },
        );
        return;
      }
      const btn = (event.target as Element | null)?.closest('button.toolbarItem');
      console.debug('[FlowDen] toolbar button classified', {
        verdict,
        buttonClass: btn?.className,
      });
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      disposed = true;
      document.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, []);

  useEffect(() => {
    setLauncherVisibleState(launcherVisibleState.current);

    const handleRuntimeMessage = (
      event: RuntimeEvent,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (response: RuntimeResponse) => void,
    ) => {
      if (event.type === 'CARD_ADDED') {
        showToast(TEXT_SAVED, 'success');
        return;
      }
      if (event.type === 'SET_FLOWDEN_LAUNCHER_VISIBILITY') {
        setLauncherVisibleState(event.visible);
        setLauncherVisible(event.visible);
        return;
      }
      if (event.type === 'HIGHLIGHT_SYNCED') {
        // The actual success/failure was already decided by dispatchHighlightSync's
        // awaited response. This event is broadcast for other surfaces (Side Panel)
        // — we only flip the syncing flag here so the toolbar UI unsticks.
        setSyncing(false);
        return;
      }
      if (event.type === 'HIGHLIGHT_SYNC_FAILED') {
        setSyncing(false);
        return;
      }
    };

    const handleGetConfirmed = (
      _event: unknown,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (response: RuntimeResponse) => void,
    ) => {
      const payload = lastConfirmedHighlightRef.current;
      console.log('[FlowDen] latest highlight status', {
        status: payload ? 'available' : 'none',
        highlightKey: payload?.highlightKey ?? null,
      });
      sendResponse({ ok: true, confirmedHighlight: payload });
      return true;
    };

    chrome.runtime.onMessage.addListener(handleRuntimeMessage as never);
    chrome.runtime.onMessage.addListener(handleGetConfirmed as never);
    return () => {
      chrome.runtime.onMessage.removeListener(handleRuntimeMessage as never);
      chrome.runtime.onMessage.removeListener(handleGetConfirmed as never);
    };
  }, []);

  useEffect(() => {
    if (!toast.visible || !toast.until) return;
    const timer = window.setTimeout(() => {
      setToast((current) => ({ ...current, visible: false }));
    }, Math.max(800, toast.until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [toast.until, toast.visible]);

  const fallbackPayload = useMemo(() => highlightFallback.pending, [highlightFallback.pending]);

  // Step 3: the only Notion dispatch path in the build. Reached exclusively
  // from startBookmarkDiffPoll's onResult callback (verdict === 'create').
  // Not called from removeUnderline, copy, write-thought, AI-ask, or any
  // legacy DOM capture. Awaits background's response and only shows a
  // success toast when response.persisted === true.
  async function dispatchConfirmedBookmarkOnce(
    bookmark: WereadBookmark,
    bookIdHint: string | null,
    latestSnapshot: WereadBookmark[] = [],
    traceId: string | null = null,
  ): Promise<{ ok: boolean; state: 'persisted' | 'deduped' | 'failed'; reason?: string }> {
    const bookId = bookIdHint ?? resolveWereadNumericBookId();
    if (!bookId) {
      console.debug('[FlowDen] dispatchConfirmedBookmarkOnce: no bookId');
      return { ok: false, state: 'failed', reason: 'no-bookId' };
    }
    const sourceKey = `weread-${bookId}`;
    const payload: WereadHighlightPayload = {
      bookId,
      sourceKey,
      text: bookmark.text,
      sourceUrl: location.href,
      highlightKey: bookmark.bookmarkKey,
      capturedAt: new Date().toISOString(),
      chapterUid: bookmark.chapterUid,
      range: bookmark.range,
      bookmarkKey: bookmark.bookmarkKey,
    };

    // Tab-local dedupe guard (the real persistence guard lives in background).
    rememberHighlightKey(payload.highlightKey);
    lastConfirmedHighlightRef.current = payload;

    setSyncing(true);
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'SYNC_WEREAD_HIGHLIGHT',
        payload,
      });
      if (!response || typeof response !== 'object' || !('ok' in response) || !response.ok) {
        // Failure: keep baseline as-is so the next manual reconcile can re-discover
        // the same new bookmark.
        showToast(TEXT_SYNC_HIGHLIGHT_FAIL, 'error', { sticky: true });
        return { ok: false, state: 'failed' };
      }
      const r = response as { persisted?: boolean; deduped?: boolean; quoteBlockId?: string; pageUrl?: string };
      // Advance the baseline ONLY when the server acknowledges this key is
      // already (or just-now) persisted. Failure responses leave baseline
      // untouched so manual retry / next sync attempt can still find this
      // bookmark.
      if (r.deduped === true || (
        r.persisted === true &&
        typeof r.pageUrl === 'string' &&
        r.pageUrl.length > 0 &&
        typeof r.quoteBlockId === 'string' &&
        r.quoteBlockId.length > 0
      )) {
        if (latestSnapshot.length > 0) {
          bookmarkBaseline.current = latestSnapshot;
        }
      }
      if (r.deduped === true) {
        console.debug('[FlowDen] dispatchConfirmedBookmarkOnce: deduped, no toast', {
          reason: 'reason' in r && typeof r.reason === 'string' ? r.reason : undefined,
        });
        return { ok: true, state: 'deduped', reason: 'reason' in r && typeof r.reason === 'string' ? r.reason : undefined };
      } else if (
        r.persisted === true &&
        typeof r.pageUrl === 'string' &&
        r.pageUrl.length > 0 &&
        typeof r.quoteBlockId === 'string' &&
        r.quoteBlockId.length > 0
      ) {
        showToast(TEXT_SYNC_HIGHLIGHT_OK, 'success', { short: true });
        return { ok: true, state: 'persisted' };
      } else {
        showToast(TEXT_SYNC_HIGHLIGHT_FAIL, 'error', { sticky: true });
        return { ok: false, state: 'failed' };
      }
    } finally {
      setSyncing(false);
    }
  }

  function rememberHighlightKey(key: string) {
    recentHighlightKeys.current.set(key, Date.now());
    // Best-effort cleanup: drop entries older than the dedupe TTL.
    const cutoff = Date.now() - INFLIGHT_DEDUPE_TTL_MS * 60;
    recentHighlightKeys.current.forEach((ts, k) => {
      if (ts < cutoff) recentHighlightKeys.current.delete(k);
    });
  }

  function isRecentlySynced(key: string): boolean {
    const ts = recentHighlightKeys.current.get(key);
    if (!ts) return false;
    return Date.now() - ts < INFLIGHT_DEDUPE_TTL_MS;
  }

  function showToast(message: string, tone: 'success' | 'error', options?: { short?: boolean; sticky?: boolean }) {
    const visibleMs = options?.short ? 1500 : TOAST_VISIBLE_MS;
    setToast({
      visible: true,
      message,
      tone,
      until: options?.sticky ? undefined : Date.now() + visibleMs,
    });
  }

  function clearToolbar() {
    setBubble(hiddenBubbleState());
    setToolbarMode('actions');
    setThought('');
  }

  return (
    <div className="flowden-shell">
      {launcherVisible ? (
        <button
          type="button"
          className="flowden-note-button"
          onClick={() => {
            const book = resolveBook();
            showToast(TEXT_OPENING_NOTEBOOK, 'success');
            void chrome.runtime
              .sendMessage({
                type: 'OPEN_NOTEBOOK',
                payload: { book },
              } satisfies RuntimeMessage)
              .then((response) => {
                if (response && !response.ok) {
                  showToast(response.error, 'error');
                } else if (response?.notice) {
                  showToast(response.notice, 'success');
                }
              })
              .catch((error) => {
                showToast(error instanceof Error ? error.message : String(error), 'error');
              });
          }}
        >
          {TEXT_MAKE_NOTE}
        </button>
      ) : null}

      {bubble.visible && bubble.selection ? (
        <div className="flowden-toolbar" style={{ top: bubble.top, left: bubble.left }}>
          {toolbarMode === 'actions' ? (
            <div className="flowden-toolbar-row">
              <button
                type="button"
                className="flowden-selection-button"
                disabled={savingAction !== null}
                onClick={() => void saveSelectionCard()}
              >
                {savingAction === 'card' ? TEXT_SAVING : TEXT_SAVE_CARD}
              </button>
              <button
                type="button"
                className="flowden-toolbar-secondary"
                disabled={savingAction !== null}
                onClick={() => setToolbarMode('thought')}
              >
                {TEXT_WRITE_THOUGHT}
              </button>
            </div>
          ) : (
            <>
              <textarea
                className="flowden-thought-box"
                placeholder={TEXT_THOUGHT_HINT}
                value={thought}
                onChange={(event) => setThought(event.target.value)}
                onMouseDown={(event) => event.stopPropagation()}
              />
              <div className="flowden-toolbar-row">
                <button
                  type="button"
                  className="flowden-selection-button"
                  disabled={savingAction !== null}
                  onClick={() => void saveSelectionCard(thought.trim())}
                >
                  {savingAction === 'thought' ? TEXT_SAVING : TEXT_SAVE_THOUGHT}
                </button>
                <button
                  type="button"
                  className="flowden-toolbar-secondary"
                  disabled={savingAction !== null}
                  onClick={() => {
                    setToolbarMode('actions');
                    setThought('');
                  }}
                >
                  返回
                </button>
              </div>
              <div className="flowden-toolbar-caption">只写一句轻想法即可，保存后会自动关联当前书和章节。</div>
            </>
          )}
        </div>
      ) : null}

      {/* The "sync to Notion" fallback button is disabled — automatic sync
          always fires from handleDetectedHighlight, so this affordance only
          adds UI noise and has confused users into thinking the auto path
          wasn't running. Re-enable later if we add a "sync without native
          highlight" entry point. */}

      {toast.visible ? (
        <div className={`flowden-toast ${toast.tone}`} role="status">
          {toast.message}
        </div>
      ) : null}
    </div>
  );

  async function saveSelectionCard(thoughtText = '') {
    const snapshot = bubble.selection;
    if (!snapshot) return;

    setSavingAction(thoughtText ? 'thought' : 'card');
    showToast(TEXT_SAVING, 'success');

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'SAVE_CARD',
        payload: {
          book: snapshot.book,
          quote: snapshot.selectedText,
          chapter: snapshot.chapter,
          link: snapshot.book.link,
          thought: thoughtText,
        },
      } satisfies RuntimeMessage);

      if (response && response.ok) {
        showToast(TEXT_SAVED, 'success');
      } else {
        const message = response && !response.ok ? response.error : TEXT_SAVE_FAILED;
        showToast(message, 'error');
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setSavingAction(null);
      clearToolbar();
      window.getSelection()?.removeAllRanges();
    }
  }
}

function buildSelectionBubbleState(): SelectionBubbleState {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return hiddenBubbleState();
  }

  const text = normalizeText(selection.toString());
  if (!text) {
    return hiddenBubbleState();
  }

  const range = selection.getRangeAt(0);
  const anchor = range.commonAncestorContainer instanceof Element
    ? range.commonAncestorContainer
    : range.commonAncestorContainer.parentElement;
  const readingRoot = getReadingRoot();

  if (!readingRoot || !anchor || !readingRoot.contains(anchor) || isExcludedUi(anchor)) {
    return hiddenBubbleState();
  }

  const rect = range.getBoundingClientRect();
  if (!rect.width && !rect.height) {
    return hiddenBubbleState();
  }

  const book = resolveBook();
  const chapter = resolveChapterTitle() || extractParagraphContext(anchor, text).slice(0, 24);

  return {
    visible: true,
    top: Math.max(16, rect.top + window.scrollY - 12),
    left: Math.min(window.innerWidth - 156, Math.max(156, rect.left + window.scrollX + rect.width / 2)),
    selection: {
      selectedText: text,
      chapter,
      book,
    },
  };
}

function hiddenBubbleState(): SelectionBubbleState {
  return {
    visible: false,
    top: 0,
    left: 0,
    selection: null,
  };
}

function resolveBook(): SourceBook {
  const bookId = resolveWereadNumericBookId() || resolveWereadPageFallback().bookId;
  const readerHash = location.pathname.match(/\/reader\/([0-9A-Za-z]+)/)?.[1] ?? '';
  if (!bookId || !/^\d+$/.test(bookId)) {
    console.warn('[FlowDen] bookId 解析失败', {
      url: location.href,
      hash: readerHash,
    });
    throw new Error('没有识别到这本书的微信读书 ID，请刷新后重试');
  }

  const title = resolveBookTitle() || (bookId ? TEXT_PLACEHOLDER_TITLE + bookId : TEXT_UNNAMED_TITLE);

  return {
    title,
    author: '',
    bookId,
    sourceKey: `weread-${bookId}`,
    link: location.href.split('#')[0],
  };
}

function makeHighlightKey(input: {
  bookId: string;
  chapter: string;
  text: string;
  bookmarkId: string;
  sourceUrl: string;
}): string {
  const text = normalizeText(input.text);
  const chapter = normalizeText(input.chapter);
  // Stable range fallback: bookmarkId when WeRead gives us one, otherwise the
  // current URL hash (so two different positions of the same sentence get
  // different keys, but repeated renders of the same node collapse).
  const stableRange = input.bookmarkId || input.sourceUrl.split('#')[1] || '';
  const material = [input.bookId, chapter, text, stableRange].join('|');
  return hashString(material);
}

// 32-bit FNV-1a — fast, deterministic, no Node-only deps. We only need the
// string to be stable and reasonably collision-resistant for one user's
// highlights; we don't need cryptographic strength here.
function hashString(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  // Convert to unsigned 32-bit and then to 8-char hex.
  return (hash >>> 0).toString(16).padStart(8, '0');
}

// ─── Last confirmed highlight (in-memory) ───────────────────────────────────
//
// The Side Panel asks the content script for the most recent confirmed
// highlight via chrome.tabs.sendMessage. We keep the answer here so the
// payload survives selection clearing / SPA re-renders / page navigation.
// No storage, no tabId — just a module-scope ref.

function rememberConfirmedHighlight(payload: WereadHighlightPayload) {
  lastConfirmedHighlightRef.current = payload;
  console.log('[FlowDen] confirmed highlight', {
    highlightKey: payload.highlightKey,
    textPreview: payload.text.slice(0, 32),
  });
}

function setLauncherVisible(visible: boolean) {
  launcherVisibleState.current = visible;
  console.log('[FlowDen] launcher hidden', { visible });
}
