# FlowDen

## Development Preview

FlowDen is under active development. This repository is a sanitized portfolio snapshot and is not an official browser-extension release.

## 开发预览

FlowDen 仍在持续开发中。本仓库是用于简历展示的脱敏代码快照，不是正式浏览器扩展发行版本。

Source-available development preview. All rights reserved.

## Overview

FlowDen is a context-preserving reading and note-taking workflow that connects web reading surfaces with native Notion workspaces.

The current stable flow is:

```text
WeRead native highlight
-> bookmark-list diff
-> Chrome MV3 background
-> idempotent Notion persistence
-> native Notion page in Chrome Side Panel
```

```mermaid
flowchart LR
  A[WeRead Reader] --> B[Content Script]
  B --> C[Bookmark Diff]
  C --> D[Background Service Worker]
  D --> E[Notion API]
  E --> F[Notion Source Page]
  F --> G[Chrome Side Panel]
```

## Problem

Readers often want the convenience of native highlighting while keeping their long-term knowledge base in Notion. Copying manually loses context, breaks flow, and makes deduplication painful. FlowDen explores a workflow where the reader keeps using the original reading surface, while the extension detects new highlights and persists them into structured Notion pages.

## Current Experience

- Open a WeRead reading page.
- Highlight text with WeRead's native highlight interaction.
- FlowDen detects the newly added bookmark through bookmark-list diffing.
- The background service worker persists the quote into the matching Notion Sources page.
- The Chrome Side Panel opens the native Notion page for review and follow-up writing.
- Manual reconcile is available for recovery and refresh flows.

## Architecture

FlowDen is a Chrome Extension Manifest V3 project built with React, TypeScript, and Vite.

Key runtime surfaces:

- Content script: observes the reading surface and coordinates bookmark polling.
- Background service worker: owns persistence, Notion API calls, in-flight locks, and retry-safe state transitions.
- Side Panel: displays the native Notion page instead of reimplementing a note editor.
- Local storage layer: records bookmark identity and synced Notion block ids for deduplication.

## Key Engineering Challenges

- Cross-origin iframe handling for native Notion pages.
- WeRead bookmark diffing without interfering with native selection or toolbar behavior.
- Persistent deduplication based on bookmark identity.
- In-flight concurrency lock to avoid duplicate writes.
- Retry-safe persistence for partially completed Notion writes.
- Absolute-time polling to keep highlight detection responsive.
- Privacy-aware local configuration for credentials and database ids.

## Tech Stack

- Chrome Extension Manifest V3
- React
- TypeScript
- Vite
- Content Script
- Background Service Worker
- Chrome Side Panel API
- Notion API
- Node test runner

## Features

- Open WeRead reading pages.
- Use WeRead's native highlight flow.
- Detect newly added highlights through bookmark-list diffing.
- Avoid false triggers from deleting highlights, popular thoughts, copying, and unrelated toolbar actions.
- Sync original quote text into the corresponding Notion Sources page.
- Create quote, note label, and content blocks.
- Deduplicate by bookmark identity.
- Protect background sync with an in-flight lock.
- Show the real Notion page in Chrome Side Panel.
- Preserve first-load and refresh state.
- Support manual reconcile.
- Include unit tests for polling, broadcast policy, side-panel policy, toolbar verdicts, and bookmark parsing.

## Testing

The repository includes focused unit tests under `tests/`.

Expected local verification:

```powershell
npm ci
npm run typecheck
npm run build
node --experimental-strip-types --test tests/*.test.ts
```

Because this preview does not include real credentials, build verification requires a temporary local placeholder config. Do not commit that generated file.

## Privacy & Security

This repository does not provide any real Notion credentials, client ids, database ids, tokens, cookies, or private user data.

Local development uses:

```text
src/lib/notion-config.example.ts
```

Create a local-only config file:

macOS/Linux/Git Bash:

```bash
cp src/lib/notion-config.example.ts src/lib/notion-config.ts
```

PowerShell:

```powershell
Copy-Item src/lib/notion-config.example.ts src/lib/notion-config.ts
```

Important rules:

- `src/lib/notion-config.ts` is excluded by `.gitignore`.
- Never commit real Notion configuration.
- This Development Preview uses a local-development OAuth configuration.
- The official browser-extension release should migrate OAuth to PKCE or a trusted backend.
- This repository intentionally does not include `dist/` or any prebuilt extension package.

## Local Development

1. Install dependencies:

```powershell
npm ci
```

2. Create local config from the example file:

```powershell
Copy-Item src/lib/notion-config.example.ts src/lib/notion-config.ts
```

3. Fill in your own local Notion development values.

4. Run checks:

```powershell
npm run typecheck
npm run build
node --experimental-strip-types --test tests/*.test.ts
```

5. Load the generated extension from `dist/` in Chrome only for local testing.

Do not publish or commit the generated `dist/` directory.

## Current Limitations

- FlowDen is still under active development.
- The OAuth Client Secret has not yet been migrated to PKCE or a trusted backend.
- No official install package is provided.
- No prebuilt extension is provided.
- WeRead and Notion page structure changes may affect compatibility.
- Thought syncing is still in development.
- The extension has not been submitted for browser extension store review.

## Roadmap

- WeRead personal thought syncing.
- PKCE or trusted OAuth backend.
- Browser extension store release.
- Settings and onboarding.
- Failed-sync queue.
- More complete privacy policy.
- Cross-reading-platform support.

## Development Status

This snapshot is intended for portfolio review and engineering discussion. Active product development continues in the private development repository.
