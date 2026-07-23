export type FlowDenSettings = {
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  developerDiagnostics: boolean;
  notionOpenMode: 'popup' | 'edge-split';
  edgeSplitHintShown: boolean;
  notionClientId: string;
  notionClientSecret: string;
  notionCardDatabaseLink: string;
  notionCardDatabaseId: string;
  notionSourceDatabaseLink: string;
  notionSourceDatabaseId: string;
};

export type FlowDenNotionAuth = {
  accessToken: string;
  workspaceId: string;
  workspaceName: string;
  connectedAt: string;
};

export const DEFAULT_SETTINGS: FlowDenSettings = {
  apiBaseUrl: '',
  apiKey: '',
  model: '',
  developerDiagnostics: false,
  notionOpenMode: 'popup',
  edgeSplitHintShown: false,
  notionClientId: '',
  notionClientSecret: '',
  notionCardDatabaseLink: '',
  notionCardDatabaseId: '',
  notionSourceDatabaseLink: '',
  notionSourceDatabaseId: '',
};

const SETTINGS_KEY = 'flowden_settings';
const NOTION_AUTH_KEY = 'flowden_notion_auth_v2';

export async function getSettings(): Promise<FlowDenSettings> {
  const localResult = await chrome.storage.local.get(SETTINGS_KEY);
  const localSettings = localResult[SETTINGS_KEY] as Partial<FlowDenSettings> | undefined;
  if (hasAnySetting(localSettings)) {
    return normalizeSettings({ ...DEFAULT_SETTINGS, ...localSettings });
  }

  const syncResult = await chrome.storage.sync.get(SETTINGS_KEY);
  const syncSettings = syncResult[SETTINGS_KEY] as Partial<FlowDenSettings> | undefined;
  if (hasAnySetting(syncSettings)) {
    const normalized = normalizeSettings({ ...DEFAULT_SETTINGS, ...syncSettings });
    await chrome.storage.local.set({ [SETTINGS_KEY]: normalized });
    return normalized;
  }

  return DEFAULT_SETTINGS;
}

export async function saveSettings(settings: FlowDenSettings): Promise<void> {
  await chrome.storage.local.set({ [SETTINGS_KEY]: normalizeSettings(settings) });
}

export async function getNotionAuth(): Promise<FlowDenNotionAuth | null> {
  const result = await chrome.storage.local.get(NOTION_AUTH_KEY);
  return (result[NOTION_AUTH_KEY] as FlowDenNotionAuth | undefined) ?? null;
}

export async function saveNotionAuth(auth: FlowDenNotionAuth): Promise<void> {
  await chrome.storage.local.set({ [NOTION_AUTH_KEY]: auth });
}

export async function clearNotionAuth(): Promise<void> {
  await chrome.storage.local.remove(NOTION_AUTH_KEY);
}

function hasAnySetting(settings?: Partial<FlowDenSettings>): boolean {
  if (!settings) return false;
  return Object.values(settings).some((value) => {
    if (typeof value === 'boolean') return true;
    return typeof value === 'string' && value.length > 0;
  });
}

function normalizeSettings(settings: FlowDenSettings): FlowDenSettings {
  const notionCardDatabaseLink = settings.notionCardDatabaseLink.trim();
  const notionSourceDatabaseLink = settings.notionSourceDatabaseLink.trim();

  return {
    apiBaseUrl: settings.apiBaseUrl.trim(),
    apiKey: settings.apiKey.trim(),
    model: settings.model.trim(),
    developerDiagnostics: Boolean(settings.developerDiagnostics),
    notionOpenMode: settings.notionOpenMode === 'edge-split' ? 'edge-split' : 'popup',
    edgeSplitHintShown: Boolean(settings.edgeSplitHintShown),
    notionClientId: settings.notionClientId.trim(),
    notionClientSecret: settings.notionClientSecret.trim(),
    notionCardDatabaseLink,
    notionCardDatabaseId: parseNotionDatabaseId(settings.notionCardDatabaseId || notionCardDatabaseLink),
    notionSourceDatabaseLink,
    notionSourceDatabaseId: parseNotionDatabaseId(settings.notionSourceDatabaseId || notionSourceDatabaseLink),
  };
}

export function parseNotionDatabaseId(input: string): string {
  const value = input.trim();
  if (!value) return '';

  const bareUuid = value.match(/[0-9a-fA-F]{32}/)?.[0];
  if (bareUuid) {
    return `${bareUuid.slice(0, 8)}-${bareUuid.slice(8, 12)}-${bareUuid.slice(12, 16)}-${bareUuid.slice(16, 20)}-${bareUuid.slice(20)}`.toLowerCase();
  }

  const hyphenatedUuid = value.match(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/)?.[0];
  if (hyphenatedUuid) return hyphenatedUuid.toLowerCase();

  return '';
}
