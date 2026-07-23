// Pure decision helpers for Side Panel frame state.
// Extracted so the iframe lifecycle (first-load vs refresh-preload vs
// refresh-failed) can be unit-tested without depending on React state.

export type FrameStatus = 'idle' | 'loading' | 'ready';

export type FramePhase =
  | 'initial-empty'
  | 'initial-loading'
  | 'ready'
  | 'refresh-preloading'
  | 'refresh-failed';

export type SidePanelFrameState = {
  status: FrameStatus;
  visibleUrl: string;
  refreshFailed: boolean;
  initialized: boolean;
  preloading: boolean;
};

export type SidePanelFrameDecision = {
  phase: FramePhase;
  showIframe: boolean;
  showLoadingOverlay: boolean;
  showEmptyOverlay: boolean;
  showRefreshFailedOverlay: boolean;
};

export const INITIAL_FRAME_STATE: SidePanelFrameState = {
  status: 'idle',
  visibleUrl: '',
  refreshFailed: false,
  initialized: false,
  preloading: false,
};

export function decideFramePhase(state: SidePanelFrameState): SidePanelFrameDecision {
  const showIframe = true;
  const showRefreshFailedOverlay = state.refreshFailed && state.initialized && state.status === 'ready';
  const showEmptyOverlay = !state.initialized && state.status === 'idle';
  const showLoadingOverlay = !state.initialized && state.status === 'loading';
  if (!state.initialized && state.status === 'idle') return { phase: 'initial-empty', showIframe, showLoadingOverlay: false, showEmptyOverlay: true, showRefreshFailedOverlay: false };
  if (!state.initialized && state.status === 'loading') return { phase: 'initial-loading', showIframe, showLoadingOverlay: true, showEmptyOverlay: false, showRefreshFailedOverlay: false };
  if (state.preloading) return { phase: 'refresh-preloading', showIframe, showLoadingOverlay: false, showEmptyOverlay: false, showRefreshFailedOverlay: false };
  if (state.refreshFailed) return { phase: 'refresh-failed', showIframe, showLoadingOverlay: false, showEmptyOverlay: false, showRefreshFailedOverlay };
  return { phase: 'ready', showIframe, showLoadingOverlay: false, showEmptyOverlay: false, showRefreshFailedOverlay: false };
}

export type RefreshCheckInput = {
  hasVisibleUrl: boolean;
  phase: FramePhase;
  pageUrl?: string;
  quoteBlockId?: string;
  persisted?: boolean;
  deduped?: boolean;
};

export function shouldPreloadOnHighlightSynced(input: RefreshCheckInput): boolean {
  if (!input.hasVisibleUrl) return false;
  if (input.phase !== 'ready') return false;
  if (input.deduped === true) return false;
  if (input.persisted !== true) return false;
  if (typeof input.pageUrl !== 'string' || input.pageUrl.length === 0) return false;
  if (typeof input.quoteBlockId !== 'string' || input.quoteBlockId.length === 0) return false;
  return true;
}

export function shouldKeepLastUrl(storageUrl: unknown, fallback: string): string {
  if (typeof storageUrl === 'string' && storageUrl.length > 0) return storageUrl;
  return fallback;
}