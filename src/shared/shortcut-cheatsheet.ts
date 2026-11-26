import { GLOBAL_SHORTCUTS, MPV_BINDINGS, MPV_FIXED_SHORTCUTS } from './shortcut-defs';

export interface CheatsheetEntry {
  group: '全局快捷键' | 'MPV 播放快捷键' | 'MPV 扩展与菜单';
  keys: string;
  label: string;
  description?: string;
}

export function formatShortcutKeys(acc: string, isMac = false): string {
  return acc
    .replace(/CommandOrControl|CmdOrCtrl/g, isMac ? 'Cmd' : 'Ctrl')
    .replace(/MediaPlayPause/g, '⏯')
    .replace(/MediaNextTrack/g, '⏭')
    .replace(/MediaPreviousTrack/g, '⏮');
}

export function buildShortcutCheatsheet(opts?: {
  globalOverrides?: Record<string, string>;
  mpvOverrides?: Record<string, string>;
  isMac?: boolean;
}): CheatsheetEntry[] {
  const gOv = opts?.globalOverrides ?? {};
  const mOv = opts?.mpvOverrides ?? {};
  const isMac = opts?.isMac ?? false;

  const entries: CheatsheetEntry[] = [];
  for (const s of GLOBAL_SHORTCUTS) {
    entries.push({
      group: '全局快捷键',
      keys: formatShortcutKeys(gOv[s.id] || s.defaultAccelerator, isMac),
      label: s.label,
      description: s.description,
    });
  }
  entries.push({
    group: '全局快捷键',
    keys: isMac ? 'Cmd + K' : 'Ctrl + K',
    label: '全局跨源搜索',
    description: '搜索本地/WebDAV/OpenList/服务器媒体',
  });
  entries.push({
    group: '全局快捷键',
    keys: '?',
    label: '快捷键速查表',
    description: '在主窗口或 MPV 窗口内快速查看当前键位',
  });

  for (const b of MPV_BINDINGS) {
    entries.push({
      group: 'MPV 播放快捷键',
      keys: formatShortcutKeys(mOv[b.id] || b.defaultKeys, isMac),
      label: b.label,
    });
  }
  for (const f of MPV_FIXED_SHORTCUTS) {
    entries.push({
      group: 'MPV 扩展与菜单',
      keys: f.keys,
      label: f.label,
    });
  }
  return entries;
}

export function buildCheatsheetUoscMenu(entries: ReadonlyArray<CheatsheetEntry>): Record<string, unknown> {
  return {
    type: 'qy-cheatsheet',
    title: '快捷键速查表 (?)',
    items: entries.map((e) => ({
      title: `${e.label}`,
      hint: `${e.keys} · ${e.group}`,
      value: ['ignore'],
    })),
  };
}
