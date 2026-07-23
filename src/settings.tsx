import React from 'react';
import { createRoot } from 'react-dom/client';
import { NotionDirectSection } from './components/NotionDirectSection';
import './main.css';

function SettingsApp() {
  return (
    <div className="min-h-screen bg-[#F7F3EC] px-4 py-8 text-[#2B2620]">
      <div className="mx-auto max-w-3xl space-y-6">
        <section className="rounded-[28px] border border-[#C9BEB2] bg-[#FCFAF6] p-6">
          <h1 className="text-2xl font-semibold">FlowDen 设置</h1>
          <p className="mt-2 text-sm leading-6 text-[#5F564C]">
            连接 Notion 后，在微信读书页面点击「做笔记」，即可在浏览器原生侧边栏中打开对应的 Notion 页面。
          </p>
        </section>

        <section className="rounded-[28px] border border-[#C9BEB2] bg-[#FCFAF6] p-6">
          <NotionDirectSection />
        </section>

        <section className="rounded-[28px] border border-[#C9BEB2] bg-[#FCFAF6] p-6">
          <div className="space-y-2">
            <h2 className="text-lg font-semibold">使用方式</h2>
            <p className="text-sm leading-6 text-[#5F564C]">
              FlowDen 已改用浏览器原生侧边栏（Side Panel）展示真实 Notion 页面。
              点击微信读书页面的「做笔记」按钮，侧边栏会自动滑出并加载对应的 Source 页面。
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <SettingsApp />
  </React.StrictMode>,
);
