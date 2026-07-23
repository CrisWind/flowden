export type SelectorChain = {
  name: string;
  selectors: string[];
  fallbackText?: string;
};

export const SELECTOR_CHAINS: Record<'bookTitle' | 'chapterTitle' | 'readingRoot' | 'toolbar' | 'highlight' | 'excludeUi', SelectorChain> = {
  bookTitle: {
    name: 'bookTitle',
    selectors: [
      '[data-testid="reader-title"]',
      '[data-testid="book-title"]',
      '.readerTopBar .title',
      '.readerTopBar .bookTitle',
      '[class*="bookTitle"]',
      'header h1',
      'h1',
    ],
    fallbackText: 'document.title',
  },
  chapterTitle: {
    name: 'chapterTitle',
    selectors: [
      '[data-testid="chapter-title"]',
      '.readerTopBar .chapterTitle',
      '.readerTopBar .sectionTitle',
      '[class*="chapterTitle"]',
      '[class*="sectionTitle"]',
      'header h2',
      'h2',
    ],
    fallbackText: 'nearest heading',
  },
  readingRoot: {
    name: 'readingRoot',
    selectors: [
      '[data-testid="reader-content"]',
      '.readerChapterContent',
      '.readerContent',
      '.reader-content',
      '[class*="readerContent"]',
      '[class*="chapterContent"]',
      '[class*="preRenderContainer"]',
      'main',
      'article',
    ],
    fallbackText: 'document.body',
  },
  toolbar: {
    name: 'toolbar',
    selectors: [
      '[class*="selectionToolbar"]',
      '[class*="readerControls"]',
      '[class*="toolbar"]',
      '[class*="menuPanel"]',
      '[class*="popover"]',
    ],
  },
  highlight: {
    name: 'highlight',
    selectors: [
      '[data-bookmark-id]',
      '[data-mark-id]',
      '[data-hl-id]',
      '[data-highlight-id]',
      '[data-weread-hl]',
      '[class*="weread-hl"]',
      '[class*="readerHighlight"]',
      '[class*="bookmarkHighlight"]',
      '[class*="noteHighlight"]',
      '[class*="highlight"]',
      '[class*="underline"]',
      '[class*="markText"]',
      '[class*="mark"]',
      '[class*="note"]',
    ],
  },
  excludeUi: {
    name: 'excludeUi',
    selectors: [
      '[data-flowden-toolbar-button]',
      '#flowden-capture-host',
      '[class*="toolbar"]',
      '[class*="menuPanel"]',
      '[class*="popover"]',
      '[class*="readerControls"]',
      '[role="dialog"]',
      'button',
    ],
  },
};

export type WereadPageFallback = {
  bookId: string;
  syncKey: string;
};

const WEREAD_BOOKID_KEYS = ['bookId', 'book_id', 'bookID'];

const WEREAD_BOOKID_PATTERNS: RegExp[] = [
  /["'](?:bookId|book_id|bookID)["']\s*:\s*["']?(\d{6,})["']?/i,
  /[?&](?:bookId|book_id)=(\d{6,})/i,
  /["'](?:bookId|book_id|bookID)["']\s*:\s*(\d{6,})/i,
];

export function normalizeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function firstMatchText(selectors: string[], scope: ParentNode = document): { text: string; selector: string | null } {
  for (const selector of selectors) {
    const el = scope.querySelector(selector);
    const text = normalizeText(el?.textContent ?? '');
    if (text) return { text, selector };
  }
  return { text: '', selector: null };
}

export function firstMatchElement(selectors: string[], scope: ParentNode = document): Element | null {
  for (const selector of selectors) {
    const el = scope.querySelector(selector);
    if (el) return el;
  }
  return null;
}

export function isReadingPage(): boolean {
  return /\/web\/reader\//.test(location.pathname) || Boolean(firstMatchElement(SELECTOR_CHAINS.readingRoot.selectors));
}

export function getReadingRoot(): Element | null {
  return firstMatchElement(SELECTOR_CHAINS.readingRoot.selectors);
}

export function resolveWereadPageFallback(): WereadPageFallback {
  const sources = [
    document.getElementById('__NEXT_DATA__')?.textContent ?? '',
    readBookIdFromResourceEntries(),
    ...Array.from(document.scripts).map((script) => script.textContent ?? ''),
    readLocalStorageSnapshot(),
  ];

  return {
    bookId: firstNumericMatch(sources, WEREAD_BOOKID_PATTERNS),
    syncKey: firstNumericMatch(sources, [
      /["']syncKey["']\s*:\s*["']?(\d+)["']?/i,
      /[?&]syncKey=(\d+)/i,
      /"syncKey":"?(\d+)"?/i,
    ]),
  };
}

/**
 * Resolve the canonical numeric WeRead bookId for the current page.
 *
 * Strategy, in order:
 *   1. Deterministically decode the reader hash from `/web/reader/<hash>`.
 *   2. Explicit `bookId=` query/hash params.
 *   3. Resource URLs already requested by the reader app, such as
 *      `/web/book/info?bookId=<digits>`.
 *   4. Inline `<script>` blobs / local storage snapshots containing a
 *      numeric `bookId`.
 *   5. `data-book-id` style DOM attributes.
 */
export function resolveWereadNumericBookId(): string {
  const fromReaderHash = resolveBookIdFromReaderHash();
  if (fromReaderHash) return fromReaderHash;

  const fromQueryOrHash = resolveBookIdFromUrlParams();
  if (fromQueryOrHash) return fromQueryOrHash;

  const fromResources = matchBookIdFromText(readBookIdFromResourceEntries());
  if (fromResources) return fromResources;

  const fromTextFallback = resolveWereadPageFallback().bookId;
  if (fromTextFallback) return fromTextFallback;

  return resolveBookIdFromDataAttributes();
}

function matchBookIdFromText(source: string): string {
  if (!source) return '';
  for (const pattern of WEREAD_BOOKID_PATTERNS) {
    const matches = source.matchAll(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'));
    for (const match of matches) {
      const candidate = match[1] ?? '';
      if (/^\d{6,}$/.test(candidate)) return candidate;
    }
  }

  // Fallback: scan any "bookId"-style key with a long-enough numeric value.
  const loose = source.match(/(?:["']?bookId["']?|book_id)\s*[:=]\s*["']?(\d{6,})["']?/i);
  if (loose?.[1]) return loose[1];

  return '';
}

export function decodeWereadBookId(hash: string): string | null {
  try {
    let value = hash.slice(3);
    const type = value.slice(0, 1);
    value = value.slice(1);
    value = value.slice(3);

    const chunks: string[] = [];
    while (value.length > 0) {
      const length = parseInt(value.slice(0, 2), 16);
      if (!Number.isFinite(length) || length <= 0) break;

      const chunk = value.slice(2, 2 + length);
      if (chunk.length < length) break;

      chunks.push(chunk);
      value = value.slice(2 + length);

      if (value.slice(0, 1) === 'g') {
        value = value.slice(1);
      } else {
        break;
      }
    }

    if (chunks.length === 0) return null;

    if (type === '3') {
      const decoded = chunks
        .map((chunk, index) =>
          index > 0 && index < chunks.length - 1
            ? parseInt(chunk, 16).toString().padStart(9, '0')
            : parseInt(chunk, 16).toString(),
        )
        .join('');
      return /^\d+$/.test(decoded) ? decoded : null;
    }

    const hex = chunks[0];
    let decoded = '';
    for (let index = 0; index < hex.length; index += 2) {
      decoded += String.fromCharCode(parseInt(hex.slice(index, index + 2), 16));
    }
    return decoded || null;
  } catch {
    return null;
  }
}

function resolveBookIdFromReaderHash(): string {
  const match = location.pathname.match(/\/reader\/([0-9A-Za-z]+)/);
  const hash = match?.[1] ?? '';
  const decoded = decodeWereadBookId(hash);
  return decoded && /^\d+$/.test(decoded) ? decoded : '';
}

function resolveBookIdFromUrlParams(): string {
  try {
    const params = new URLSearchParams(location.search);
    for (const key of WEREAD_BOOKID_KEYS) {
      const value = params.get(key);
      if (value && /^\d{6,}$/.test(value)) return value;
    }
  } catch {
    // ignore: location.search may be unavailable in some edge contexts
  }

  if (!location.hash) return '';
  const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''));
  for (const key of WEREAD_BOOKID_KEYS) {
    const value = hashParams.get(key);
    if (value && /^\d{6,}$/.test(value)) return value;
  }
  return '';
}

function resolveBookIdFromDataAttributes(): string {
  try {
    const attrs = [
      document.body.getAttribute('data-book-id'),
      document.documentElement.getAttribute('data-book-id'),
      document.body.getAttribute('data-bookid'),
      document.documentElement.getAttribute('data-bookid'),
    ];
    for (const value of attrs) {
      const normalized = normalizeText(value ?? '');
      if (/^\d{6,}$/.test(normalized)) return normalized;
    }
  } catch {
    return '';
  }
  return '';
}

function readBookIdFromResourceEntries(): string {
  try {
    const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    for (const entry of entries) {
      const candidate = matchBookIdFromText(entry.name);
      if (candidate) return candidate;
    }
  } catch {
    return '';
  }
  return '';
}

function readLocalStorageSnapshot(): string {
  try {
    const pairs: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key) continue;
      const value = localStorage.getItem(key) ?? '';
      pairs.push(`${key}=${value}`);
    }
    return pairs.join('\n');
  } catch {
    return '';
  }
}

function firstNumericMatch(sources: string[], patterns: RegExp[]): string {
  for (const source of sources) {
    if (!source) continue;
    for (const pattern of patterns) {
      const match = source.match(pattern);
      if (match?.[1]) return match[1];
    }
  }
  return '';
}

export function resolveBookTitle(): string {
  const match = firstMatchText(SELECTOR_CHAINS.bookTitle.selectors);
  if (match.text) return match.text;
  return normalizeText(document.title).replace(/\s*[-|_]\s*微信读书.*$/, '');
}

export function resolveChapterTitle(): string {
  const match = firstMatchText(SELECTOR_CHAINS.chapterTitle.selectors);
  if (match.text) return match.text;
  const heading = Array.from(document.querySelectorAll('h1,h2,h3,[role="heading"]'))
    .map((el) => normalizeText(el.textContent ?? ''))
    .find(Boolean);
  return heading ?? '';
}

export function extractParagraphContext(sourceEl: Element | null, sentence: string): string {
  if (!sourceEl) return sentence;

  const paragraphCandidate =
    sourceEl.closest('p,[class*="paragraph"],[class*="line"],[class*="content"],[class*="text"],section,article,div') ?? sourceEl;
  const paragraphText = normalizeText(paragraphCandidate.textContent ?? '');
  if (paragraphText && paragraphText.length >= sentence.length) return paragraphText;

  const siblings = Array.from((paragraphCandidate.parentElement ?? sourceEl.parentElement)?.children ?? [])
    .slice(0, 5)
    .map((el) => normalizeText(el.textContent ?? ''))
    .filter(Boolean);
  return siblings.join(' ').slice(0, 800) || sentence;
}

export function isExcludedUi(el: Element | null): boolean {
  if (!el) return false;
  return SELECTOR_CHAINS.excludeUi.selectors.some((selector) => {
    try {
      return Boolean(el.closest(selector));
    } catch {
      return false;
    }
  });
}

/**
 * Best-effort detection of an element that looks like a WeRead highlight node.
 * Returns true when the element matches a known highlight selector or any of
 * its ancestors do — MutationObserver callbacks rely on this for cheap checks.
 */
export function looksLikeHighlightNode(node: Node | null): boolean {
  if (!node) return false;
  let element: Element | null = null;
  if (node.nodeType === Node.ELEMENT_NODE) {
    element = node as Element;
  } else if (node.parentElement) {
    element = node.parentElement;
  }
  if (!element) return false;

  for (const selector of SELECTOR_CHAINS.highlight.selectors) {
    if (element.matches?.(selector)) return true;
    if (element.closest?.(selector)) return true;
  }
  return false;
}

/**
 * Read a stable highlight identifier from a highlight element. WeRead uses
 * `data-bookmark-id` / `data-mark-id` / `data-hl-id`; otherwise we fall back
 * to a fingerprint of the parent chapter + normalized text. Returns empty
 * string when nothing usable is found — callers should then hash the text.
 */
export function readHighlightId(element: Element): string {
  const attrCandidates = [
    element.getAttribute('data-bookmark-id'),
    element.getAttribute('data-mark-id'),
    element.getAttribute('data-hl-id'),
    element.getAttribute('data-highlight-id'),
    element.getAttribute('data-weread-hl'),
  ];
  for (const value of attrCandidates) {
    const trimmed = (value ?? '').trim();
    if (trimmed) return trimmed;
  }
  return '';
}
