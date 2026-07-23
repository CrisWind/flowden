export type CopyCaptureVia = 'toolbar-button' | 'weread-bookmark' | 'none';

export type CaptureContext = {
  text: string;
  bookTitle: string;
  chapter: string;
  paragraphContext: string;
  url: string;
  ts: number;
  via: CopyCaptureVia;
  bookmarkId?: string;
  bookId?: string;
  author?: string;
  link?: string;
  quoteLink?: string;
  seedThought?: string;
};

export type SourceBook = {
  title: string;
  author: string;
  bookId: string;
  sourceKey: string;
  link: string;
  coverUrl?: string;
  pages?: number;
  publisher?: string;
  tags?: string[];
};

export type NotionStatus = {
  connected: boolean;
  workspaceId: string;
  workspaceName: string;
  redirectUrl: string;
  queuedWrites: number;
};

export type SourceView = {
  pageId: string;
  title: string;
  author: string;
  notionUrl: string;
  sourceKey: string;
  link: string;
};

export type CardRecord = {
  id: string;
  cardId: string;
  title: string;
  quote: string;
  thought: string;
  chapter: string;
  link: string;
  createdAt: string;
};

export type SaveCardInput = {
  book: SourceBook;
  quote: string;
  chapter: string;
  link: string;
  thought?: string;
};

export type WereadHighlightPayload = {
  bookId: string;
  sourceKey: string;
  text: string;
  chapterTitle?: string;
  sourceUrl: string;
  highlightKey: string;
  capturedAt: string;
  // Added for the WeRead bookmark-list diff path (Phase 2, Step 1).
  // All three are optional so existing call sites (legacy MO capture,
  // manual Side Panel sync) continue to compile without changes.
  // When present, background prefers these over highlightKey-derived lookups.
  chapterUid?: number | string;
  range?: string;
  bookmarkKey?: string;
};

export type SyncWereadHighlightMessage = {
  type: 'SYNC_WEREAD_HIGHLIGHT';
  payload: WereadHighlightPayload;
};

export type RequestLatestWereadHighlightMessage = {
  type: 'REQUEST_LATEST_WEREAD_HIGHLIGHT';
};

export type GetLatestConfirmedHighlightMessage = {
  type: 'GET_LATEST_CONFIRMED_HIGHLIGHT';
};

export type ReconcileWereadBookmarksMessage = {
  type: 'RECONCILE_WEREAD_BOOKMARKS';
};

export type ReconcileWereadBookmarksResponse = {
  ok: boolean;
  state: 'dispatched' | 'deduped' | 'empty' | 'baseline-uninit' | 'not-weread';
  highlightKey?: string;
  reason?: string;
};

export type SetLauncherVisibilityMessage = {
  type: 'SET_FLOWDEN_LAUNCHER_VISIBILITY';
  visible: boolean;
};

export type HighlightSyncedMessage = {
  type: 'HIGHLIGHT_SYNCED';
  pageUrl: string;
  quoteBlockId?: string;
  highlightKey: string;
};

export type HighlightSyncFailedMessage = {
  type: 'HIGHLIGHT_SYNC_FAILED';
  highlightKey: string;
  reason: string;
};

export type RuntimeMessage =
  | {
      type: 'OPEN_NOTEBOOK';
      payload: {
        book: SourceBook;
      };
    }
  | {
      type: 'SAVE_CARD';
      payload: SaveCardInput;
    }
  | SyncWereadHighlightMessage
  | RequestLatestWereadHighlightMessage
  | GetLatestConfirmedHighlightMessage
  | ReconcileWereadBookmarksMessage
  | {
      type: 'GET_NOTION_STATUS';
    }
  | {
      type: 'CONNECT_NOTION';
    }
  | {
      type: 'DISCONNECT_NOTEBOOK';
    }
  | {
      type: 'DISCONNECT_NOTION';
    };

export type RuntimeEvent =
  | HighlightSyncedMessage
  | HighlightSyncFailedMessage
  | SetLauncherVisibilityMessage
  | {
      type: 'CARD_ADDED';
      payload: {
        tabId: number;
        cardId: string;
        title: string;
      };
    };

export type RuntimeResponse =
  | {
      ok: true;
      notionStatus: NotionStatus;
    }
  | {
      ok: true;
      saved: true;
      card: CardRecord;
    }
  | {
      ok: true;
      opened: true;
      notice?: string;
    }
  | {
      ok: true;
      synced: true;
      highlightKey: string;
      pageUrl: string;
      quoteBlockId: string;
    }
  | {
      // Returned by SYNC_WEREAD_HIGHLIGHT and MANUAL_SYNC_LATEST_HIGHLIGHT
      // after the Notion API confirmed persistence. Content Script must NOT
      // show "已写入 Notion" until this flag is true.
      ok: true;
      persisted: true;
      highlightKey: string;
      pageUrl: string;
      quoteBlockId: string;
    }
  | {
      // Returned when SYNC_WEREAD_HIGHLIGHT is deduplicated:
      // - 'in-flight': a concurrent call for the same highlightKey is
      //   still running in this background instance.
      // - 'already-persisted': the highlightKey is already in
      //   flowden_synced_highlights from a previous run.
      // Content Script must NOT show any "已同步" toast for this response —
      // there was no new Notion API call.
      ok: true;
      deduped: true;
      reason: 'in-flight' | 'already-persisted';
      highlightKey?: string;
      pageUrl?: string;
      quoteBlockId?: string;
    }
  | {
      ok: true;
      latestHighlight: WereadHighlightPayload | null;
    }
  | {
      ok: true;
      confirmedHighlight: WereadHighlightPayload | null;
    }
  | {
      ok: false;
      error: string;
    };

export type ConversationTurn = {
  role: 'user' | 'assistant';
  content: string;
};

export type InsightRecord = {
  originalText: string;
  question: string;
  answer: string;
  bookTitle: string;
  chapter: string;
  ts: number;
};
