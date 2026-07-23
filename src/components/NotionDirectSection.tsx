import React, { useEffect, useState } from 'react';
import { connectNotion, disconnectNotion, getNotionStatus } from '../lib/notion';

type StatusTone = 'idle' | 'success' | 'error';

type StatusState = {
  tone: StatusTone;
  message: string;
};

type NotionDirectSectionProps = {
  compact?: boolean;
  onStatusChange?: (connected: boolean) => void;
};

const shellStyle: React.CSSProperties = {
  display: 'grid',
  gap: 14,
};

const titleWrapStyle: React.CSSProperties = {
  display: 'grid',
  gap: 6,
};

const titleStyle: React.CSSProperties = {
  fontSize: 18,
  fontWeight: 600,
  color: 'var(--fd-ink, #1c1917)',
};

const descStyle: React.CSSProperties = {
  fontSize: 14,
  lineHeight: 1.7,
  color: 'var(--fd-ink-soft, #57534e)',
};

const metaBoxStyle: React.CSSProperties = {
  borderRadius: 18,
  border: '1px solid var(--fd-line, #e7e5e4)',
  background: 'color-mix(in srgb, var(--fd-paper, #f5f5f4) 70%, white 30%)',
  padding: 16,
  fontSize: 13,
  lineHeight: 1.7,
  color: 'var(--fd-ink-soft, #57534e)',
};

const codeStyle: React.CSSProperties = {
  marginTop: 6,
  wordBreak: 'break-all',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, Liberation Mono, Courier New, monospace',
  fontSize: 12,
  color: 'var(--fd-ink-soft, #57534e)',
};

const buttonRowStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 10,
};

const primaryButtonStyle: React.CSSProperties = {
  border: 'none',
  borderRadius: 999,
  background: 'var(--fd-peach, #d98a94)',
  padding: '11px 18px',
  fontSize: 14,
  fontWeight: 600,
  color: '#fff',
  cursor: 'pointer',
};

const secondaryButtonStyle: React.CSSProperties = {
  border: '1px solid var(--fd-line, #d6d3d1)',
  borderRadius: 999,
  background: 'transparent',
  padding: '11px 18px',
  fontSize: 14,
  fontWeight: 600,
  color: 'var(--fd-ink, #1c1917)',
  cursor: 'pointer',
};

const successStyle: React.CSSProperties = {
  borderRadius: 16,
  border: '1px solid #a7f3d0',
  background: '#ecfdf5',
  padding: '12px 14px',
  fontSize: 13,
  color: '#047857',
};

const errorStyle: React.CSSProperties = {
  borderRadius: 16,
  border: '1px solid #fecaca',
  background: '#fef2f2',
  padding: '12px 14px',
  fontSize: 13,
  color: '#b91c1c',
};

export function NotionDirectSection({ compact = false, onStatusChange }: NotionDirectSectionProps) {
  const [status, setStatus] = useState<StatusState>({ tone: 'idle', message: '' });
  const [busyAction, setBusyAction] = useState<'connect' | 'disconnect' | null>(null);
  const [connected, setConnected] = useState(false);
  const [connectedLabel, setConnectedLabel] = useState('');
  const [redirectUrl, setRedirectUrl] = useState('');
  const [queuedWrites, setQueuedWrites] = useState(0);

  useEffect(() => {
    void refreshNotionStatus();
  }, []);

  return (
    <div style={shellStyle}>
      <div style={titleWrapStyle}>
        <div style={titleStyle}>Notion 直连</div>
        <div style={descStyle}>
          {compact ? '配置已经内建到本地文件，直接连接即可。' : 'client_id、数据库 ID 已内建在本地配置中，这里只负责连接状态和授权操作。'}
        </div>
      </div>

      <div style={metaBoxStyle}>
        <div>{connectedLabel || '读取状态中...'}</div>
        <div style={{ marginTop: 6 }}>待重试写入：{queuedWrites} 条</div>
        <div style={codeStyle}>回调地址：{redirectUrl || '加载中...'}</div>
      </div>

      <div style={buttonRowStyle}>
        <button type="button" style={primaryButtonStyle} disabled={busyAction !== null || connected} onClick={() => void handleConnect()}>
          {busyAction === 'connect' ? '连接中…' : '连接 Notion'}
        </button>
        <button type="button" style={secondaryButtonStyle} disabled={busyAction !== null || !connected} onClick={() => void handleDisconnect()}>
          {busyAction === 'disconnect' ? '断开中…' : '断开'}
        </button>
      </div>

      {status.message ? <div style={status.tone === 'error' ? errorStyle : successStyle}>{status.message}</div> : null}
    </div>
  );

  async function refreshNotionStatus() {
    try {
      const notionStatus = await getNotionStatus();
      setConnected(notionStatus.connected);
      setQueuedWrites(notionStatus.queuedWrites);
      setRedirectUrl(notionStatus.redirectUrl);
      setConnectedLabel(
        notionStatus.connected
          ? `已连接工作区：${notionStatus.workspaceName || '未命名工作区'} (${notionStatus.workspaceId})`
          : '尚未连接 Notion。',
      );
      onStatusChange?.(notionStatus.connected);
    } catch (error) {
      setStatus({
        tone: 'error',
        message: error instanceof Error ? error.message : '读取 Notion 状态失败。',
      });
    }
  }

  async function handleConnect() {
    setBusyAction('connect');
    setStatus({ tone: 'idle', message: '' });
    try {
      const notionStatus = await connectNotion();
      setConnected(true);
      setQueuedWrites(notionStatus.queuedWrites);
      setRedirectUrl(notionStatus.redirectUrl);
      setConnectedLabel(`已连接工作区：${notionStatus.workspaceName || '未命名工作区'} (${notionStatus.workspaceId})`);
      setStatus({ tone: 'success', message: 'Notion OAuth 已完成。' });
      onStatusChange?.(true);
    } catch (error) {
      setStatus({
        tone: 'error',
        message: error instanceof Error ? error.message : '连接 Notion 失败。',
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDisconnect() {
    setBusyAction('disconnect');
    setStatus({ tone: 'idle', message: '' });
    try {
      await disconnectNotion();
      setConnected(false);
      setConnectedLabel('已断开 Notion。');
      setStatus({ tone: 'success', message: '已清除本地 Notion 授权。' });
      onStatusChange?.(false);
    } catch (error) {
      setStatus({
        tone: 'error',
        message: error instanceof Error ? error.message : '断开 Notion 失败。',
      });
    } finally {
      setBusyAction(null);
      void refreshNotionStatus();
    }
  }
}
