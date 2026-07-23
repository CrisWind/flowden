import type {
  CardRecord,
  NotionStatus,
  RuntimeMessage,
  RuntimeResponse,
  SourceBook,
  SourceView,
} from './messages';

export const NOTION_VERSION = '2022-06-28';
export const NOTION_SOURCE_TITLE_PROP = '标题';
export const NOTION_SOURCE_AUTHOR_PROP = '作者';
export const NOTION_SOURCE_TYPE_PROP = '类型';
export const NOTION_SOURCE_LINK_PROP = '链接';
export const NOTION_SOURCE_KEY_PROP = 'sourceKey';
export const NOTION_SOURCE_STATUS_PROP = '状态';
export const NOTION_SOURCE_PAGES_PROP = '页数';
export const NOTION_SOURCE_PUBLISHER_PROP = '出版社';
export const NOTION_SOURCE_TAGS_PROP = '标签';

export const NOTION_CARD_TITLE_PROP = '标题';
export const NOTION_CARD_ID_PROP = 'cardId';
export const NOTION_CARD_TYPE_PROP = '类型';
export const NOTION_CARD_QUOTE_PROP = '原文';
export const NOTION_CARD_THOUGHT_PROP = '我的想法';
export const NOTION_CARD_CHAPTER_PROP = '章节';
export const NOTION_CARD_LINK_PROP = '原文链接';
export const NOTION_CARD_CREATED_AT_PROP = '捕捉时间';
export const NOTION_CARD_SOURCE_PROP = '来源';

const WEREAD_BOOK_ID_ERROR = '没有识别到这本书的微信读书 ID，请刷新后重试。';
const NOTION_ACCESS_ERROR = 'Notion 集成没有访问该数据库，请确认已把 flowden 连接添加到目标库。';
const NOTION_SOURCE_SCHEMA_ERROR = 'Notion 字段不匹配，请确认 Sources 库含：页数、出版社。';

export async function getNotionStatus(): Promise<NotionStatus> {
  const response = await sendRuntimeMessage({ type: 'GET_NOTION_STATUS' });
  if (!('notionStatus' in response)) {
    throw new Error('Background did not return a Notion status.');
  }
  return response.notionStatus;
}

export async function connectNotion(): Promise<NotionStatus> {
  const response = await sendRuntimeMessage({ type: 'CONNECT_NOTION' });
  if (!('notionStatus' in response)) {
    throw new Error('Background did not return a Notion status.');
  }
  return response.notionStatus;
}

export async function disconnectNotion(): Promise<NotionStatus> {
  const response = await sendRuntimeMessage({ type: 'DISCONNECT_NOTION' });
  if (!('notionStatus' in response)) {
    throw new Error('Background did not return a Notion status.');
  }
  return response.notionStatus;
}

export async function upsertSource(args: {
  accessToken: string;
  databaseId: string;
  book: SourceBook;
}): Promise<SourceView> {
  const { accessToken, databaseId } = args;
  const book = await hydrateWereadBook(args.book);

  const existing = await queryDatabaseByRichText(accessToken, databaseId, NOTION_SOURCE_KEY_PROP, book.sourceKey);
  const candidate = buildSourceProperties(book);

  // Only submit properties that actually exist in the database, so we never
  // push values to columns that have been removed from the schema.
  const available = await getDatabasePropertyNames(accessToken, databaseId);
  ensureSourceSchema(available);
  const properties: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(candidate)) {
    if (available.size === 0 || available.has(name)) {
      properties[name] = value;
    }
  }

  const payload: Record<string, unknown> = { properties };

  if (book.coverUrl) {
    payload.cover = {
      type: 'external',
      external: { url: book.coverUrl },
    };
    payload.icon = {
      type: 'external',
      external: { url: book.coverUrl },
    };
  }

  if (existing) {
    const updated = await notionRequest(accessToken, `/v1/pages/${existing.id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    return toSourceView(updated, book.sourceKey, book.link);
  }

  const created = await notionRequest(accessToken, '/v1/pages', {
    method: 'POST',
    body: JSON.stringify({
      parent: { database_id: databaseId },
      ...payload,
    }),
  });
  return toSourceView(created, book.sourceKey, book.link);
}

export async function createCard(args: {
  accessToken: string;
  databaseId: string;
  sourceKey: string;
  sourcePageId: string;
  quote: string;
  thought: string;
  chapter: string;
  link: string;
}): Promise<CardRecord> {
  const { accessToken, databaseId, sourceKey, sourcePageId, quote, thought, chapter, link } = args;
  const bookId = sourceKey.replace(/^weread-/, '').trim();
  const timestamp = Date.now();
  const cardId = `weread-${bookId}-${timestamp}`;
  const existing = await queryDatabaseByRichText(accessToken, databaseId, NOTION_CARD_ID_PROP, cardId);
  if (existing) {
    return toCardRecord(existing);
  }

  const createdAt = new Date(timestamp).toISOString();
  const title = truncate(quote, 30) || '微信读书卡片';
  const created = await notionRequest(accessToken, '/v1/pages', {
    method: 'POST',
    body: JSON.stringify({
      parent: { database_id: databaseId },
      properties: {
        [NOTION_CARD_TITLE_PROP]: { title: toTitle(title) },
        [NOTION_CARD_ID_PROP]: { rich_text: toRichText(cardId) },
        [NOTION_CARD_TYPE_PROP]: { select: { name: '书' } },
        [NOTION_CARD_QUOTE_PROP]: { rich_text: toRichText(quote) },
        [NOTION_CARD_THOUGHT_PROP]: { rich_text: toRichText(thought) },
        [NOTION_CARD_CHAPTER_PROP]: { rich_text: toRichText(chapter) },
        [NOTION_CARD_LINK_PROP]: { url: link || null },
        [NOTION_CARD_CREATED_AT_PROP]: { date: { start: createdAt } },
        [NOTION_CARD_SOURCE_PROP]: { relation: [{ id: sourcePageId }] },
      },
    }),
  });

  return toCardRecord(created);
}

export function buildTopLevelNotionUrl(pageId: string, fallbackUrl?: string): string {
  const normalizedFallback = typeof fallbackUrl === 'string' ? fallbackUrl.trim() : '';
  if (normalizedFallback) return normalizedFallback;

  const normalizedPageId = typeof pageId === 'string' ? pageId.trim() : '';
  const compactId = normalizedPageId.replace(/-/g, '');
  return compactId ? `https://app.notion.com/p/${compactId}` : '';
}

// ─── Highlight sync ─────────────────────────────────────────────────────────

const HIGHLIGHT_RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const HIGHLIGHT_MAX_RETRIES = 3;
const SYNCED_HIGHLIGHTS_KEY = 'flowden_synced_highlights';
const LAST_CHAPTER_KEY = 'flowden_highlight_last_chapter';

export type SyncedHighlightRecord = {
  pageId: string;
  pageUrl: string;
  blockId: string;
  syncedAt: string;
};

export type SyncedHighlightMap = Record<string, SyncedHighlightRecord>;

export async function readSyncedHighlights(): Promise<SyncedHighlightMap> {
  try {
    const result = await chrome.storage.local.get(SYNCED_HIGHLIGHTS_KEY);
    const value = result[SYNCED_HIGHLIGHTS_KEY];
    if (!value || typeof value !== 'object') return {};
    return value as SyncedHighlightMap;
  } catch {
    return {};
  }
}

export async function markHighlightSynced(
  highlightKey: string,
  record: SyncedHighlightRecord,
): Promise<void> {
  const map = await readSyncedHighlights();
  map[highlightKey] = record;
  await chrome.storage.local.set({ [SYNCED_HIGHLIGHTS_KEY]: map });
}

async function readLastChapterForSource(sourceKey: string): Promise<string> {
  try {
    const result = await chrome.storage.local.get(LAST_CHAPTER_KEY);
    const map = (result[LAST_CHAPTER_KEY] as Record<string, string> | undefined) ?? {};
    return map[sourceKey] ?? '';
  } catch {
    return '';
  }
}

async function rememberLastChapterForSource(sourceKey: string, chapterTitle: string): Promise<void> {
  if (!chapterTitle) return;
  try {
    const result = await chrome.storage.local.get(LAST_CHAPTER_KEY);
    const map = (result[LAST_CHAPTER_KEY] as Record<string, string> | undefined) ?? {};
    map[sourceKey] = chapterTitle;
    await chrome.storage.local.set({ [LAST_CHAPTER_KEY]: map });
  } catch {
    // ignore: best-effort persistence
  }
}

/**
 * Append a highlight (with optional chapter heading) to a Source page and
 * return the new quote block id. Backs off with capped exponential delay on
 * 429/5xx; never retries 401/403/404/409 (those are programmer errors).
 */
export async function appendHighlightBlocks(args: {
  accessToken: string;
  sourcePageId: string;
  pageUrl: string;
  chapterTitle?: string;
  selectedText: string;
  sourceKey: string;
}): Promise<{ blockId: string; pageUrl: string }> {
  const { accessToken, sourcePageId, pageUrl, chapterTitle, selectedText, sourceKey } = args;
  const trimmedText = selectedText.trim();
  if (!trimmedText) throw new Error('原文为空，无法追加划线。');
  if (!sourcePageId) throw new Error('缺少 Notion 页面 ID。');

  const lastChapter = await readLastChapterForSource(sourceKey);
  const chapterChanged = Boolean(chapterTitle && chapterTitle !== lastChapter);

  const blocks: unknown[] = [];
  if (chapterChanged && chapterTitle) {
    blocks.push(buildHeading3Block(chapterTitle));
  }
  blocks.push(buildQuoteBlock(trimmedText));
  blocks.push(buildParagraphBlock('我的笔记：'));
  blocks.push(buildEmptyParagraphBlock());

  const response = await appendBlocksWithRetry(accessToken, sourcePageId, blocks);
  const results = Array.isArray(response?.results) ? response.results : [];
  // First non-heading block is the quote we just appended.
  const quoteBlockId =
    results.find((entry: any) => entry?.type === 'quote' && typeof entry.id === 'string')?.id ?? '';

  if (chapterChanged && chapterTitle) {
    await rememberLastChapterForSource(sourceKey, chapterTitle);
  }

  return {
    blockId: typeof quoteBlockId === 'string' ? quoteBlockId : '',
    pageUrl,
  };
}

async function appendBlocksWithRetry(
  accessToken: string,
  pageId: string,
  blocks: unknown[],
): Promise<any> {
  let attempt = 0;
  let lastError: unknown;
  while (attempt <= HIGHLIGHT_MAX_RETRIES) {
    try {
      return await notionRequest(accessToken, `/v1/blocks/${pageId}/children`, {
        method: 'PATCH',
        body: JSON.stringify({ children: blocks }),
      });
    } catch (error) {
      lastError = error;
      const status = extractStatusFromError(error);
      if (status === null || !HIGHLIGHT_RETRY_STATUSES.has(status) || attempt === HIGHLIGHT_MAX_RETRIES) {
        throw error;
      }
      const delayMs = Math.min(8000, 500 * 2 ** attempt);
      await sleep(delayMs);
      attempt += 1;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Notion append failed.');
}

function extractStatusFromError(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const message = (error as { message?: string }).message ?? '';
  const match = message.match(/Notion API error\s+(\d{3})/i);
  if (!match) return null;
  return Number(match[1]);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildHeading3Block(text: string): { object: 'block'; type: 'heading_3'; heading_3: { rich_text: unknown[] } } {
  return {
    object: 'block',
    type: 'heading_3',
    heading_3: { rich_text: toRichText(text) },
  };
}

function buildQuoteBlock(text: string): { object: 'block'; type: 'quote'; quote: { rich_text: unknown[] } } {
  return {
    object: 'block',
    type: 'quote',
    quote: { rich_text: toRichText(text) },
  };
}

function buildParagraphBlock(text: string): { object: 'block'; type: 'paragraph'; paragraph: { rich_text: unknown[] } } {
  return {
    object: 'block',
    type: 'paragraph',
    paragraph: { rich_text: toRichText(text) },
  };
}

function buildEmptyParagraphBlock(): { object: 'block'; type: 'paragraph'; paragraph: { rich_text: unknown[] } } {
  return buildParagraphBlock('');
}

async function sendRuntimeMessage(message: RuntimeMessage): Promise<Extract<RuntimeResponse, { ok: true }>> {
  const response = (await chrome.runtime.sendMessage(message)) as RuntimeResponse | undefined;
  if (!response) {
    throw new Error('Background service did not respond.');
  }
  if (!response.ok) {
    throw new Error(response.error);
  }
  return response;
}

async function fetchWereadBookmarkList(bookId: string): Promise<void> {
  if (!/^\d+$/.test(bookId)) return;
  const url = new URL('/web/book/bookmarklist', 'https://weread.qq.com');
  url.searchParams.set('bookId', bookId);
  url.searchParams.set('syncKey', '0');
  await fetch(url.toString(), {
    method: 'GET',
    credentials: 'include',
  }).catch(() => undefined);
}

async function hydrateWereadBook(book: SourceBook): Promise<SourceBook> {
  const bookId = assertValidWereadBookId(book.bookId);
  const sourceKey = assertValidSourceKey(book.sourceKey, bookId);
  await fetchWereadBookmarkList(bookId);
  const metadata = await fetchWereadBookMetadata(bookId);

  return {
    ...book,
    bookId,
    sourceKey,
    title: metadata.title || book.title,
    author: metadata.author || book.author,
    publisher: metadata.publisher || book.publisher,
    pages: metadata.pages ?? book.pages,
    coverUrl: metadata.coverUrl || book.coverUrl,
  };
}

async function fetchWereadBookMetadata(bookId: string): Promise<Partial<SourceBook>> {
  const url = new URL('/web/book/info', 'https://weread.qq.com');
  url.searchParams.set('bookId', bookId);

  try {
    const response = await fetch(url.toString(), {
      method: 'GET',
      credentials: 'include',
    });
    if (!response.ok) return {};
    const payload = (await response.json()) as Record<string, unknown>;
    return {
      title: readStringFromShape(payload, ['title', 'bookInfo.title', 'book.title']),
      author: readStringFromShape(payload, ['author', 'bookInfo.author', 'book.author']),
      publisher: readStringFromShape(payload, ['publisher', 'bookInfo.publisher', 'book.publisher']),
      coverUrl: readStringFromShape(payload, ['cover', 'bookInfo.cover', 'book.cover']),
      pages: readNumberFromShape(payload, [
        'totalPage',
        'pageCount',
        'pages',
        'bookInfo.totalPage',
        'bookInfo.pageCount',
        'bookInfo.pages',
        'book.totalPage',
        'book.pageCount',
        'book.pages',
      ]),
    };
  } catch {
    return {};
  }
}

async function getDatabasePropertyNames(accessToken: string, databaseId: string): Promise<Set<string>> {
  try {
    const response = await notionRequest(accessToken, `/v1/databases/${databaseId}`, {
      method: 'GET',
    });
    const properties = (response && typeof response === 'object' && response.properties) || {};
    return new Set(Object.keys(properties));
  } catch {
    return new Set();
  }
}

function ensureSourceSchema(properties: Set<string>): void {
  if (properties.size === 0) return;
  if (!properties.has(NOTION_SOURCE_PAGES_PROP) || !properties.has(NOTION_SOURCE_PUBLISHER_PROP)) {
    throw new Error(NOTION_SOURCE_SCHEMA_ERROR);
  }
}

function buildSourceProperties(book: SourceBook): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    [NOTION_SOURCE_TITLE_PROP]: { title: toTitle(book.title || `微信读书 ${book.bookId}`) },
    [NOTION_SOURCE_AUTHOR_PROP]: { rich_text: toRichText(book.author) },
    [NOTION_SOURCE_TYPE_PROP]: { select: { name: '书' } },
    [NOTION_SOURCE_LINK_PROP]: { url: book.link || null },
    [NOTION_SOURCE_KEY_PROP]: { rich_text: toRichText(book.sourceKey) },
    [NOTION_SOURCE_STATUS_PROP]: { select: { name: '在读' } },
  };

  if (typeof book.pages === 'number' && Number.isFinite(book.pages) && book.pages > 0) {
    properties[NOTION_SOURCE_PAGES_PROP] = { number: Math.floor(book.pages) };
  }

  if (typeof book.publisher === 'string' && book.publisher.trim()) {
    properties[NOTION_SOURCE_PUBLISHER_PROP] = { rich_text: toRichText(book.publisher) };
  }

  const tags = (book.tags ?? [])
    .map((tag) => (typeof tag === 'string' ? tag.trim() : ''))
    .filter(Boolean);
  if (tags.length) {
    properties[NOTION_SOURCE_TAGS_PROP] = { multi_select: tags.map((name) => ({ name })) };
  }

  return properties;
}

async function queryDatabaseByRichText(
  accessToken: string,
  databaseId: string,
  property: string,
  equals: string,
): Promise<any | null> {
  const response = await notionRequest(accessToken, `/v1/databases/${databaseId}/query`, {
    method: 'POST',
    body: JSON.stringify({
      page_size: 1,
      filter: {
        property,
        rich_text: { equals },
      },
    }),
  });

  return Array.isArray(response.results) ? (response.results[0] ?? null) : null;
}

async function notionRequest(accessToken: string, path: string, init: RequestInit): Promise<any> {
  const response = await fetch(`https://api.notion.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'Notion-Version': NOTION_VERSION,
      ...(init.headers ?? {}),
    },
  });

  const rawText = await response.text();
  if (!response.ok) {
    const normalized = rawText.toLowerCase();
    if (
      normalized.includes('object_not_found') ||
      normalized.includes('restricted_resource') ||
      normalized.includes('does not have access') ||
      normalized.includes('unauthorized')
    ) {
      throw new Error(NOTION_ACCESS_ERROR);
    }
    throw new Error(`Notion API error ${response.status}: ${rawText.slice(0, 300)}`);
  }

  try {
    return JSON.parse(rawText);
  } catch {
    throw new Error('Notion API returned invalid JSON.');
  }
}

function toSourceView(page: any, sourceKey: string, link: string): SourceView {
  const pageId = typeof page?.id === 'string' ? page.id : '';
  const notionUrl = buildTopLevelNotionUrl(pageId, typeof page?.url === 'string' ? page.url : '');
  return {
    pageId,
    title: readTitle(page.properties?.[NOTION_SOURCE_TITLE_PROP]),
    author: readRichText(page.properties?.[NOTION_SOURCE_AUTHOR_PROP]),
    notionUrl,
    sourceKey,
    link,
  };
}

function toCardRecord(page: any): CardRecord {
  return {
    id: page.id,
    cardId: readRichText(page.properties?.[NOTION_CARD_ID_PROP]),
    title: readTitle(page.properties?.[NOTION_CARD_TITLE_PROP]),
    quote: readRichText(page.properties?.[NOTION_CARD_QUOTE_PROP]),
    thought: readRichText(page.properties?.[NOTION_CARD_THOUGHT_PROP]),
    chapter: readRichText(page.properties?.[NOTION_CARD_CHAPTER_PROP]),
    link: page.properties?.[NOTION_CARD_LINK_PROP]?.url ?? '',
    createdAt: page.properties?.[NOTION_CARD_CREATED_AT_PROP]?.date?.start ?? '',
  };
}

function readTitle(property: any): string {
  const items = Array.isArray(property?.title) ? property.title : [];
  return items.map((item: any) => item?.plain_text ?? '').join('').trim();
}

function readRichText(property: any): string {
  const items = Array.isArray(property?.rich_text) ? property.rich_text : [];
  return items.map((item: any) => item?.plain_text ?? '').join('').trim();
}

function toTitle(value: string): Array<{ type: 'text'; text: { content: string } }> {
  return toRichText(value);
}

function toRichText(value: string): Array<{ type: 'text'; text: { content: string } }> {
  const normalized = value.trim();
  if (!normalized) return [];

  const chunks: string[] = [];
  for (let index = 0; index < normalized.length; index += 1800) {
    chunks.push(normalized.slice(index, index + 1800));
  }

  return chunks.map((chunk) => ({
    type: 'text' as const,
    text: { content: chunk },
  }));
}

function truncate(value: string, maxLength: number): string {
  const normalized = value.trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 3))}...`;
}

function assertValidWereadBookId(bookId: string): string {
  const normalized = bookId.trim();
  if (!/^\d+$/.test(normalized)) {
    throw new Error(WEREAD_BOOK_ID_ERROR);
  }
  return normalized;
}

function assertValidSourceKey(sourceKey: string, bookId: string): string {
  const normalized = sourceKey.trim();
  if (normalized === `weread-${bookId}`) return normalized;
  throw new Error(WEREAD_BOOK_ID_ERROR);
}

function readStringFromShape(input: Record<string, unknown>, paths: string[]): string {
  for (const path of paths) {
    const value = readNestedValue(input, path);
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function readNumberFromShape(input: Record<string, unknown>, paths: string[]): number | undefined {
  for (const path of paths) {
    const value = readNestedValue(input, path);
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value);
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Math.floor(Number(value));
  }
  return undefined;
}

function readNestedValue(input: Record<string, unknown>, path: string): unknown {
  const segments = path.split('.');
  let current: unknown = input;
  for (const segment of segments) {
    if (!current || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}
