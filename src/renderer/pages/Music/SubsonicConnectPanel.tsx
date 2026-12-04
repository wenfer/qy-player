import { useState } from 'react';
import { useToastStore } from '../../stores/toast-store';
import type { SubsonicServerSummary } from './SubsonicMusicBrowser';

export interface SubsonicConnectPanelProps {
  subsonicServers: SubsonicServerSummary[];
  onClose: () => void;
  onSaved: (server: SubsonicServerSummary) => void;
  onRemoved: (serverId: number) => void;
}

export default function SubsonicConnectPanel({
  subsonicServers,
  onClose,
  onSaved,
  onRemoved,
}: SubsonicConnectPanelProps) {
  const addToast = useToastStore((s) => s.addToast);
  const [subName, setSubName] = useState('Navidrome');
  const [subUrl, setSubUrl] = useState('');
  const [subUser, setSubUser] = useState('');
  const [subPass, setSubPass] = useState('');
  const [subSaving, setSubSaving] = useState(false);

  return (
    <div className="mb-4 p-3 bg-card border border-border rounded-xl space-y-2.5 text-xs">
      <div className="flex items-center justify-between">
        <span className="font-medium">连接 Subsonic / OpenSubsonic (Navidrome)</span>
        <button
          type="button"
          onClick={onClose}
          className="text-muted-foreground hover:text-foreground focus-ring"
        >
          关闭
        </button>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input
          type="text"
          value={subName}
          onChange={(e) => setSubName(e.target.value)}
          placeholder="名称（如 Navidrome）"
          aria-label="Subsonic 名称"
          className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
        />
        <input
          type="url"
          value={subUrl}
          onChange={(e) => setSubUrl(e.target.value)}
          placeholder="服务器地址（https://music.example.com）"
          aria-label="Subsonic 地址"
          className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
        />
        <input
          type="text"
          value={subUser}
          onChange={(e) => setSubUser(e.target.value)}
          placeholder="用户名"
          aria-label="Subsonic 用户名"
          className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
        />
        <input
          type="password"
          value={subPass}
          onChange={(e) => setSubPass(e.target.value)}
          placeholder="密码"
          aria-label="Subsonic 密码"
          className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={subSaving}
          onClick={async () => {
            setSubSaving(true);
            try {
              const testRes = (await window.electronAPI.testSubsonicConnection?.({
                baseUrl: subUrl,
                username: subUser,
                password: subPass,
              })) as { ok?: boolean; error?: { message: string } };
              if (!testRes?.ok) {
                addToast(testRes?.error?.message ?? '连接校验失败', 'error');
                return;
              }
              const saveRes = (await window.electronAPI.saveSubsonicServer?.({
                name: subName || 'Subsonic',
                baseUrl: subUrl,
                username: subUser,
                password: subPass,
              })) as { ok?: boolean; data?: SubsonicServerSummary; error?: { message: string } };
              if (saveRes?.ok && saveRes.data) {
                addToast('已保存 Subsonic 音乐源', 'success');
                setSubPass('');
                onSaved(saveRes.data);
              } else {
                addToast(saveRes?.error?.message ?? '保存失败', 'error');
              }
            } finally {
              setSubSaving(false);
            }
          }}
          className="px-3 py-1 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 focus-ring disabled:opacity-50"
        >
          测试并保存
        </button>
        {subsonicServers.map((s) => (
          <button
            key={`del-${s.id}`}
            type="button"
            onClick={async () => {
              await window.electronAPI.removeSubsonicServer?.(s.id);
              onRemoved(s.id);
              addToast(`已移除 ${s.name}`, 'info');
            }}
            className="px-2 py-1 text-[11px] text-destructive border border-border rounded-lg hover:bg-accent focus-ring"
          >
            移除 {s.name}
          </button>
        ))}
      </div>
    </div>
  );
}
