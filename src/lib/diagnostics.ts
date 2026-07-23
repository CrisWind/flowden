import { SELECTOR_CHAINS } from './selectors';

export type RenderingMode = 'canvas' | 'dom' | 'mixed' | 'unknown';

export type DiagnosticsReport = {
  hasReadingRoot: boolean;
  renderingMode: RenderingMode;
  canvasCount: number;
  textNodeCount: number;
  spanCount: number;
  observedApiCount: number;
  lastApiUrl: string;
  bookId: string;
  syncKey: string;
  conclusion: 'PASS' | 'FAIL';
  recommendedStrategy: string;
};

export function locateReadingRoot(): Element | null {
  for (const selector of SELECTOR_CHAINS.readingRoot.selectors) {
    const match = document.querySelector(selector);
    if (match) return match;
  }
  return null;
}

export function analyzePageDiagnostics(input?: { observedApiCount?: number; lastApiUrl?: string; bookId?: string; syncKey?: string }): DiagnosticsReport {
  const readingRoot = locateReadingRoot();
  const scope = readingRoot ?? document.body;
  const canvasCount = scope.querySelectorAll('canvas').length;
  const spanCount = readingRoot ? readingRoot.querySelectorAll('span').length : 0;
  const textNodeCount = countTextNodes(scope, 300);
  const hasReadingRoot = Boolean(readingRoot);
  const renderingMode =
    canvasCount > 0 && textNodeCount === 0 ? 'canvas' : canvasCount > 0 && textNodeCount > 0 ? 'mixed' : textNodeCount > 0 ? 'dom' : 'unknown';
  const conclusion = hasReadingRoot ? 'PASS' : 'FAIL';

  return {
    hasReadingRoot,
    renderingMode,
    canvasCount,
    textNodeCount,
    spanCount,
    observedApiCount: input?.observedApiCount ?? 0,
    lastApiUrl: input?.lastApiUrl ?? '',
    bookId: input?.bookId ?? '',
    syncKey: input?.syncKey ?? '',
    conclusion,
    recommendedStrategy: 'use numeric bookId + bookmarklist(syncKey=0) + readReviews',
  };
}

function countTextNodes(root: ParentNode, maxNodes: number): number {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let count = 0;
  while (walker.nextNode() && count < maxNodes) {
    if ((walker.currentNode.textContent ?? '').trim().length > 0) count += 1;
  }
  return count;
}
