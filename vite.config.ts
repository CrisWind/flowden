import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { crx } from '@crxjs/vite-plugin';

export default defineConfig({
  plugins: [
    react(),
    crx({
      manifest: {
        manifest_version: 3,
        name: 'FlowDen Capture Spike',
        version: '0.4.1',
        description: 'FlowDen pushes WeRead notes into real Notion pages via native side panel.',
        minimum_chrome_version: '116',
        permissions: [
          'storage',
          'identity',
          'tabs',
          'sidePanel',
          'declarativeNetRequest',
          'declarativeNetRequestWithHostAccess',
        ],
        host_permissions: [
          'https://weread.qq.com/*',
          'https://api.notion.com/*',
          '*://*.notion.com/*',
          '*://*.notion.so/*',
        ],
        background: {
          service_worker: 'src/background.ts',
          type: 'module',
        },
        action: {
          default_title: 'FlowDen',
        },
        options_page: 'src/settings.html',
        side_panel: {
          default_path: 'src/sidepanel.html',
        },
        declarative_net_request: {
          rule_resources: [
            {
              id: 'notion-iframe-rules',
              enabled: true,
              path: 'rules.json',
            },
          ],
        },
        content_scripts: [
          {
            matches: ['https://weread.qq.com/*'],
            js: ['src/content.tsx'],
            run_at: 'document_idle',
          },
        ],
      },
    }),
  ],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        settings: './src/settings.html',
        sidepanel: './src/sidepanel.html',
      },
    },
  },
});
