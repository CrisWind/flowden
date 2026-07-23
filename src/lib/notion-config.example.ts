// Safe-to-commit example file showing the shape FlowDen expects in
// `src/lib/notion-config.ts`. The real file MUST stay out of Git:
//
//   git check-ignore -v src/lib/notion-config.ts
//
// Real OAuth client IDs are not secrets, but the client secret absolutely is.
// Never embed it in a browser extension bundle. Before publishing this project,
// move OAuth to either:
//   1. A public OAuth client + PKCE (no client secret at all), or
//   2. A trusted backend that holds the secret and performs the token exchange
//      on behalf of the extension.
//
// Until then, copy this file to `src/lib/notion-config.ts` and fill in real
// values locally. The local file is ignored by Git.

export const NOTION_CLIENT_ID = 'YOUR_NOTION_CLIENT_ID';
export const NOTION_CLIENT_SECRET = 'YOUR_LOCAL_DEVELOPMENT_CLIENT_SECRET';
export const NOTION_CARDS_DB_ID = 'YOUR_CARDS_DATABASE_ID';
export const NOTION_SOURCES_DB_ID = 'YOUR_SOURCES_DATABASE_ID';
