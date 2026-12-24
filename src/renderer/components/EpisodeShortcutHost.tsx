import { useEffect } from 'react';
import { playAdjacentEpisode } from '../utils/play-episode';

/**
 * 全局快捷键切集（QYP3-068q）：主进程收键（Ctrl+Shift+←/→）后只把方向转过来，
 * playAdjacentEpisode 优先走详情页 provider，未停留详情页时回退主进程权威导航，
 * 非剧集播放态静默无操作。
 */
export default function EpisodeShortcutHost() {
  useEffect(() => {
    if (!window.electronAPI?.onAutoNextCommand) return;
    const unsubscribe = window.electronAPI.onAutoNextCommand((direction) => {
      void playAdjacentEpisode(direction);
    });
    return () => {
      unsubscribe();
    };
  }, []);
  return null;
}
