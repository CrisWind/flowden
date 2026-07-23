import type {
  RuntimeEvent,
  RuntimeMessage,
  RuntimeResponse,
  SaveCardInput,
  SetLauncherVisibilityMessage,
  SourceBook,
  WereadHighlightPayload,
} from './lib/messages';
import {
  appendHighlightBlocks,
  buildTopLevelNotionUrl,
  createCard,
  markHighlightSynced,
  readSyncedHighlights,
  upsertSource,
} from './lib/notion';
import {
  NOTION_CARDS_DB_ID,
  NOTION_CLIENT_ID,
  NOTION_CLIENT_SECRET,
  NOTION_SOURCES_DB_ID,
} from './lib/notion-config';
import {
  broadcastReasonFor,
  shouldBroadcastHighlightSynced,
} from './lib/broadcast-policy';
import {
  clearNotionAuth,
  getNotionAuth,
  saveNotionAuth,
} from './lib/storage';

const WEREAD_READER_MATCH = ['https://weread.qq.com/web/reader/*'];

// Side Panel ports keyed by windowId so we can broadcast visibility changes
// when the user opens/closes the Side Panel.
const sidePanelPorts = new Map<number, chrome.runtime.Port>();

// In-flight dedupe: prevent two concurrent SYNC_WEREAD_HIGHLIGHT messages
// with the same highlightKey from racing past the persistent dedupe check
// and firing two Notion API writes. The lock is acquired BEFORE the first
// await (see handleSyncHighlight) so an interleaved second call is rejected
// before it can readSyncedHighlights.
const inFlightBookmarkKeys = new Set<string>();

// ─── Side Panel port lifecycle ─────────────────────────────────────────────

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'flowden-sidepanel') return;

  const windowId = typeof port.sender?.tab?.windowId === 'number' ? port.sender.tab.windowId : undefined;
  if (typeof windowId === 'number') {
    sidePanelPorts.set(windowId, port);
    void notifyWereadTabsInWindow(windowId, false);
  }

  port.onDisconnect.addListener(() => {
    if (typeof windowId === 'number') {
      sidePanelPorts.delete(windowId);
      void notifyWereadTabsInWindow(windowId, true);
    }
  });
});

async function notifyWereadTabsInWindow(windowId: number, visible: boolean) {
  try {
    const tabs = await chrome.tabs.query({ windowId, url: WEREAD_READER_MATCH });
    for (const tab of tabs) {
      if (typeof tab.id !== 'number') continue;
      const message: SetLauncherVisibilityMessage = {
        type: 'SET_FLOWDEN_LAUNCHER_VISIBILITY',
        visible,
      };
      await chrome.tabs.sendMessage(tab.id, message).catch(() => undefined);
    }
  } catch {
    // ignore: no matching tabs or no permission
  }
}

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  switch (message.type) {
    case 'OPEN_NOTEBOOK': {
      const tabId = sender.tab?.id;
      const windowId = sender.tab?.windowId;
      if (typeof tabId === 'number' && typeof windowId === 'number') {
        void chrome.sidePanel.setOptions({
          tabId,
          path: 'src/sidepanel.html',
          enabled: true,
        });
        void chrome.sidePanel.open({ windowId });
      }

      void (async () => {
        sendResponse(await handleOpenNotebookAsync(message.payload.book, sender));
      })().catch((error) => sendResponse(toErrorResponse(error)));
      return true;
    }
    case 'SAVE_CARD':
      void (async () => {
        sendResponse(await handleSaveCard(message.payload, sender));
      })().catch((error) => sendResponse(toErrorResponse(error)));
      return true;
    case 'SYNC_WEREAD_HIGHLIGHT':
      void (async () => {
        try {
          sendResponse(await handleSyncHighlight(message.payload));
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          await broadcast({
            type: 'HIGHLIGHT_SYNC_FAILED',
            highlightKey: message.payload.highlightKey,
            reason,
          }).catch(() => undefined);
          sendResponse(toErrorResponse(error));
        }
      })();
      return true;
    case 'GET_NOTION_STATUS':
      void (async () => {
        sendResponse({ ok: true, notionStatus: await buildNotionStatus() } satisfies RuntimeResponse);
      })().catch((error) => sendResponse(toErrorResponse(error)));
      return true;
    case 'CONNECT_NOTION':
      void (async () => {
        sendResponse({ ok: true, notionStatus: await connectNotion() } satisfies RuntimeResponse);
      })().catch((error) => sendResponse(toErrorResponse(error)));
      return true;
    case 'DISCONNECT_NOTION':
      void (async () => {
        sendResponse({ ok: true, notionStatus: await disconnectNotionStatus() } satisfies RuntimeResponse);
      })().catch((error) => sendResponse(toErrorResponse(error)));
      return true;
    default:
      sendResponse(toErrorResponse('Unsupported message.'));
      return false;
  }
});

async function handleOpenNotebookAsync(book: SourceBook, sender: chrome.runtime.MessageSender): Promise<RuntimeResponse> {
  const auth = await getNotionAuth();
  if (!auth?.accessToken) {
    await chrome.tabs.create({ url: chrome.runtime.getURL('src/settings.html') });
    return { ok: true, opened: true };
  }

  const source = await upsertSource({
    accessToken: auth.accessToken,
    databaseId: NOTION_SOURCES_DB_ID,
    book,
  });

  const notionUrl = resolveOpenableNotionUrl(source);
  console.log('[FlowDen] 打开 Notion:', notionUrl, 'pageId:', source.pageId);

  await chrome.storage.local.set({ currentNotionUrl: notionUrl });

  return { ok: true, opened: true };
}

async function handleSaveCard(payload: SaveCardInput, sender: chrome.runtime.MessageSender): Promise<RuntimeResponse> {
  const tabId = sender.tab?.id;
  if (typeof tabId !== 'number') {
    return toErrorResponse('Missing sender tab.');
  }

  const auth = await getNotionAuth();
  if (!auth?.accessToken) {
    return toErrorResponse('Notion is not connected.');
  }

  const source = await upsertSource({
    accessToken: auth.accessToken,
    databaseId: NOTION_SOURCES_DB_ID,
    book: payload.book,
  });

  const card = await createCard({
    accessToken: auth.accessToken,
    databaseId: NOTION_CARDS_DB_ID,
    sourceKey: payload.book.sourceKey,
    sourcePageId: source.pageId,
    quote: payload.quote,
    thought: payload.thought ?? '',
    chapter: payload.chapter,
    link: payload.link,
  });

  await broadcast({
    type: 'CARD_ADDED',
    payload: { tabId, cardId: card.cardId, title: card.title },
  });

  return {
    ok: true,
    saved: true,
    card,
  };
}

function resolveOpenableNotionUrl(source: { notionUrl?: string; pageId?: string }): string {
  const notionUrl = typeof source.notionUrl === 'string' ? source.notionUrl.trim() : '';
  const pageId = typeof source.pageId === 'string' ? source.pageId.trim() : '';
  const fallbackUrl = buildTopLevelNotionUrl(pageId);
  const resolved = notionUrl || fallbackUrl;

  if (!resolved) {
    throw new Error('未拿到 Notion 页面 URL');
  }

  return resolved;
}

function buildHighlightSourceBook(payload: WereadHighlightPayload): SourceBook {
  return {
    title: '',
    author: '',
    bookId: payload.bookId,
    sourceKey: payload.sourceKey,
    link: payload.sourceUrl,
  };
}

async function handleSyncHighlight(payload: WereadHighlightPayload): Promise<RuntimeResponse> {
  console.log('[FlowDen][6] automatic sync message received', {
    highlightKey: payload.highlightKey,
    textLength: payload.text?.length,
    bookId: payload.bookId,
  });

  if (!payload.highlightKey || !payload.bookId || !payload.sourceKey || !payload.text) {
    return toErrorResponse('划线 payload 字段不完整。');
  }

  // ── In-flight lock (P0 capture-fix) ──
  // The same highlightKey may arrive twice (e.g. background already running
  // when the content script re-dispatches). Lock BEFORE any await so the
  // second call is short-circuited synchronously and never reads
  // readSyncedHighlights.
  if (inFlightBookmarkKeys.has(payload.highlightKey)) {
    console.log('[FlowDen][6.5] in-flight dedupe hit', { highlightKey: payload.highlightKey });
    return {
      ok: true,
      deduped: true,
      reason: 'in-flight',
      highlightKey: payload.highlightKey,
    } satisfies RuntimeResponse;
  }
  inFlightBookmarkKeys.add(payload.highlightKey);
  try {
    return await persistHighlightOnce(payload);
  } finally {
    inFlightBookmarkKeys.delete(payload.highlightKey);
  }
}

async function persistHighlightOnce(payload: WereadHighlightPayload): Promise<RuntimeResponse> {
  const auth = await getNotionAuth();
  if (!auth?.accessToken) {
    const reason = '请先在 FlowDen 设置中连接 Notion。';
    await broadcast({ type: 'HIGHLIGHT_SYNC_FAILED', highlightKey: payload.highlightKey, reason });
    return toErrorResponse(reason);
  }

  // Persistent idempotency: short-circuit if we've already persisted this key.
  // This counts as "persisted" because the prior run already wrote to Notion.
  const synced = await readSyncedHighlights();
  const cached = synced[payload.highlightKey];
  if (cached?.blockId) {
    console.log('[FlowDen][7] dedupe check: hit', { highlightKey: payload.highlightKey });
    // Dedupe responses must NOT broadcast HIGHLIGHT_SYNCED. The Side Panel
    // already shows the persisted block from the original sync; rebroadcasting
    // here would re-trigger its refresh pipeline for a no-op.
    return {
      ok: true,
      deduped: true,
      reason: 'already-persisted',
      highlightKey: payload.highlightKey,
      pageUrl: cached.pageUrl,
      quoteBlockId: cached.blockId,
    } satisfies RuntimeResponse;
  }
  console.log('[FlowDen][7] dedupe check: miss', { highlightKey: payload.highlightKey });

  const book = buildHighlightSourceBook(payload);
  const source = await upsertSource({
    accessToken: auth.accessToken,
    databaseId: NOTION_SOURCES_DB_ID,
    book,
  });
  console.log('[FlowDen][8] source page resolved', {
    pageId: source.pageId,
    notionUrl: source.notionUrl,
  });

  const pageUrl = resolveOpenableNotionUrl(source);

  console.log('[FlowDen][9] Notion append started', {
    sourcePageId: source.pageId,
    chapterTitle: payload.chapterTitle,
  });
  const result = await appendHighlightBlocks({
    accessToken: auth.accessToken,
    sourcePageId: source.pageId,
    pageUrl,
    chapterTitle: payload.chapterTitle,
    selectedText: payload.text,
    sourceKey: payload.sourceKey,
  });
  console.log('[FlowDen][10] Notion append response received', {
    blockId: result.blockId,
    pageUrl: result.pageUrl,
  });

  if (!result.blockId) {
    const reason = 'Notion 返回成功但没有拿到 quote block id。';
    console.log('[FlowDen][12] persistence status saved', { status: 'failed', reason });
    await broadcast({ type: 'HIGHLIGHT_SYNC_FAILED', highlightKey: payload.highlightKey, reason });
    return toErrorResponse(reason);
  }
  console.log('[FlowDen][11] quoteBlockId extracted', { blockId: result.blockId });

  // Persistence is recorded ONLY after Notion has confirmed the append.
  // This guarantees that failed retries remain possible — failed keys
  // never enter the permanent dedupe set.
  await markHighlightSynced(payload.highlightKey, {
    pageId: source.pageId,
    pageUrl: result.pageUrl,
    blockId: result.blockId,
    syncedAt: new Date().toISOString(),
  });
  console.log('[FlowDen][12] persistence status saved', {
    status: 'persisted',
    highlightKey: payload.highlightKey,
    blockId: result.blockId,
  });

  // Notify the Side Panel (if it's open) so it can remount the iframe with the
  // anchor. We deliberately do NOT call chrome.sidePanel.open() here — that
  // requires a user gesture and would throw if invoked from this async path.
  const anchorUrl = `${result.pageUrl}#${result.blockId.replace(/-/g, '')}`;
  await chrome.storage.local.set({ currentNotionUrl: anchorUrl });

  // Step 4: require persisted === true AND non-empty pageUrl AND non-empty
  // quoteBlockId before broadcasting HIGHLIGHT_SYNCED. Deduped / failed /
  // empty-URL responses must NOT trigger Side Panel view refresh.
  if (
    shouldBroadcastHighlightSynced({
      ok: true,
      persisted: true,
      pageUrl: result.pageUrl,
      quoteBlockId: result.blockId,
    })
  ) {
    await broadcast({
      type: 'HIGHLIGHT_SYNCED',
      pageUrl: result.pageUrl,
      quoteBlockId: result.blockId,
      highlightKey: payload.highlightKey,
    });
    console.log('[FlowDen][13] HIGHLIGHT_SYNCED broadcast sent', {
      highlightKey: payload.highlightKey,
    });
  } else {
    console.log('[FlowDen][13] HIGHLIGHT_SYNCED broadcast suppressed', {
      reason: broadcastReasonFor({
        ok: true,
        persisted: true,
        pageUrl: result.pageUrl,
        quoteBlockId: result.blockId,
      }),
      highlightKey: payload.highlightKey,
    });
  }

  return {
    ok: true,
    persisted: true,
    highlightKey: payload.highlightKey,
    pageUrl: result.pageUrl,
    quoteBlockId: result.blockId,
  };
}

async function buildNotionStatus() {
  const auth = await getNotionAuth();
  return {
    connected: Boolean(auth?.accessToken),
    workspaceId: auth?.workspaceId ?? '',
    workspaceName: auth?.workspaceName ?? '',
    redirectUrl: chrome.identity.getRedirectURL(),
    queuedWrites: 0,
  };
}

async function connectNotion() {
  if (!NOTION_CLIENT_ID || !NOTION_CLIENT_SECRET || NOTION_CLIENT_SECRET.includes('<FILL_LOCAL_SECRET>')) {
    throw new Error('Notion client secret is missing.');
  }

  const redirectUrl = chrome.identity.getRedirectURL();
  const state = crypto.randomUUID();
  const authorizeUrl = new URL('https://api.notion.com/v1/oauth/authorize');
  authorizeUrl.searchParams.set('client_id', NOTION_CLIENT_ID);
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('owner', 'user');
  authorizeUrl.searchParams.set('redirect_uri', redirectUrl);
  authorizeUrl.searchParams.set('state', state);

  const callbackUrl = await chrome.identity.launchWebAuthFlow({
    url: authorizeUrl.toString(),
    interactive: true,
  });

  if (!callbackUrl) {
    throw new Error('Notion OAuth did not return a callback URL.');
  }

  const callback = new URL(callbackUrl);
  if (callback.searchParams.get('state') !== state) {
    throw new Error('Notion OAuth state mismatch.');
  }

  const oauthError = callback.searchParams.get('error');
  if (oauthError) {
    throw new Error(`Notion OAuth failed: ${oauthError}`);
  }

  const code = callback.searchParams.get('code');
  if (!code) {
    throw new Error('Notion OAuth did not return a code.');
  }

  const response = await fetch('https://api.notion.com/v1/oauth/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${btoa(`${NOTION_CLIENT_ID}:${NOTION_CLIENT_SECRET}`)}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUrl,
    }),
  });

  const rawText = await response.text();
  if (!response.ok) {
    throw new Error(`Notion token exchange failed: ${rawText.slice(0, 300)}`);
  }

  const parsed = JSON.parse(rawText) as {
    access_token?: string;
    workspace_id?: string;
    workspace_name?: string;
  };

  if (!parsed.access_token || !parsed.workspace_id) {
    throw new Error('Notion token response is incomplete.');
  }

  await saveNotionAuth({
    accessToken: parsed.access_token,
    workspaceId: parsed.workspace_id,
    workspaceName: parsed.workspace_name ?? '',
    connectedAt: new Date().toISOString(),
  });

  return buildNotionStatus();
}

async function disconnectNotionStatus() {
  await clearNotionAuth();
  return buildNotionStatus();
}

async function broadcast(event: RuntimeEvent): Promise<void> {
  await chrome.runtime.sendMessage(event).catch(() => undefined);
}

function toErrorResponse(error: unknown): Extract<RuntimeResponse, { ok: false }> {
  return {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  };
}
