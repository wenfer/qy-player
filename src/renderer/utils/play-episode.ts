import {
  useAutoNextStore,
  type EpisodeDirection,
  type EpisodeQuery,
  type NextEpisodeChoice,
} from '../stores/auto-next-store';
import { useToastStore } from '../stores/toast-store';

/**
 * 剧集切换（QYP3-068q）：自动连播、播放条的上一集/下一集按钮、全局快捷键
 * 三条路都走这里——解析地址 + loadfile 的逻辑只有一份，报错文案也一致。
 *
 * 「下一集是谁」优先由详情页注册的 provider 回答；离开详情页或从其他入口开播时，
 * 回退到主进程权威 `getAdjacentEpisode`（覆盖在线与本地/WebDAV 扫描剧集）。
 */

function isEpisodeQuery(current: EpisodeQuery): boolean {
  return (
    current.mediaType === 'episode' ||
    current.episodeNumber != null ||
    Boolean(current.seriesName)
  );
}

/** 播一集：provider / 主进程导航给的选集结果 → resolvePlayback → loadFile（从 0 开始）。 */
export async function playEpisodeChoice(choice: NextEpisodeChoice): Promise<void> {
  const addToast = useToastStore.getState().addToast;
  try {
    let ref:
      | { provider: 'catalog'; sourceId: number; itemId: string }
      | { provider: string; serverId: number; itemId: string };
    if (choice.provider === 'catalog' && typeof choice.sourceId === 'number') {
      ref = {
        provider: 'catalog',
        sourceId: choice.sourceId,
        itemId: String(choice.itemId),
      };
    } else if (choice.provider && typeof choice.serverId === 'number') {
      ref = {
        provider: choice.provider,
        serverId: choice.serverId,
        itemId: String(choice.itemId),
      };
    } else {
      addToast('无法确定本集的媒体来源', 'error');
      return;
    }
    const result = (await window.electronAPI.resolvePlayback(ref, {
      mode: 'direct',
      ...(choice.mediaSourceId ? { mediaSourceId: choice.mediaSourceId } : {}),
    })) as {
      ok: boolean;
      data?: { url: string; streamSessionId?: string; mediaContext: unknown };
      error?: { message: string };
    };
    if (!result.ok || !result.data) {
      addToast(result.error?.message ?? '无法获取本集播放地址', 'error');
      return;
    }
    // 换集从 0 开始（§12.2）：显式传 0，LOAD_FILE 靠它区分"从头播"与"未指定"
    await window.electronAPI.playerLoadFile(
      result.data.url,
      0,
      undefined,
      result.data.mediaContext as import('../../shared/types/catalog').ResolvedMediaContext,
      result.data.streamSessionId
    );
  } catch (err) {
    addToast(err instanceof Error ? err.message : '切换剧集失败', 'error');
  }
}

async function tryMainAdjacent(
  direction: EpisodeDirection
): Promise<'played' | 'boundary' | 'inactive'> {
  if (typeof window.electronAPI.getAdjacentEpisode !== 'function') {
    return 'inactive';
  }
  try {
    const res = (await window.electronAPI.getAdjacentEpisode(direction)) as
      | { ok?: boolean; data?: { isEpisode: boolean; target: NextEpisodeChoice | null } }
      | undefined;
    if (!res?.ok || !res.data?.isEpisode) return 'inactive';
    if (!res.data.target) return 'boundary';
    await playEpisodeChoice(res.data.target);
    return 'played';
  } catch {
    return 'inactive';
  }
}

/**
 * 手动切集（direction 为 next 或 prev）：优先使用页面 provider，
 * 无 provider 或跨剧停留时回退主进程权威导航。返回是否真的切了。
 */
export async function playAdjacentEpisode(direction: EpisodeDirection): Promise<boolean> {
  const provider = useAutoNextStore.getState().provider;
  const addToast = useToastStore.getState().addToast;

  if (!provider) {
    const status = await tryMainAdjacent(direction);
    if (status === 'played') return true;
    if (status === 'boundary') {
      addToast(direction === 'next' ? '已经是最后一集' : '已经是第一集', 'info');
    }
    return false;
  }

  let mediaType = 'episode';
  let mediaId = '';
  let seriesName: string | null = null;
  let seasonNumber: number | null = null;
  let episodeNumber: number | null = null;
  try {
    const res = (await window.electronAPI.getMediaContext?.()) as
      | {
          ok?: boolean;
          data?: {
            mediaType?: string;
            mediaId?: string;
            seriesName?: string | null;
            seasonNumber?: number | null;
            episodeNumber?: number | null;
          } | null;
        }
      | undefined;
    const snapshot = res?.data;
    if (!snapshot?.mediaId) {
      addToast('当前没有正在播放的剧集', 'error');
      return false;
    }
    mediaType = snapshot.mediaType ?? 'episode';
    mediaId = snapshot.mediaId;
    seriesName = snapshot.seriesName ?? null;
    seasonNumber = snapshot.seasonNumber ?? null;
    episodeNumber = snapshot.episodeNumber ?? null;
  } catch {
    addToast('无法获取当前播放信息', 'error');
    return false;
  }

  const choice = await provider(
    { mediaType, mediaId, seriesName, seasonNumber, episodeNumber },
    direction
  );
  if (!choice) {
    const mainStatus = await tryMainAdjacent(direction);
    if (mainStatus === 'played') return true;
    addToast(direction === 'next' ? '已经是最后一集' : '已经是第一集', 'info');
    return false;
  }
  await playEpisodeChoice(choice);
  void syncEpisodeNav({
    mediaType,
    mediaId: String(choice.itemId),
    seriesName,
    seasonNumber: choice.seasonNumber,
    episodeNumber: choice.episodeNumber,
  });
  return true;
}

/**
 * 同步 MPV 播放器中的上一集/下一集可用状态：
 * 探测是否有上一集与下一集，通知主进程将首集/末集按钮置灰禁用，或非剧集隐藏。
 */
export async function syncEpisodeNav(current: EpisodeQuery): Promise<void> {
  if (!isEpisodeQuery(current)) {
    await window.electronAPI.setEpisodeNav?.({ isEpisode: false });
    return;
  }
  const provider = useAutoNextStore.getState().provider;
  if (!provider) {
    return;
  }
  try {
    const [prevChoice, nextChoice] = await Promise.all([
      provider(current, 'prev'),
      provider(current, 'next'),
    ]);
    await window.electronAPI.setEpisodeNav?.({
      isEpisode: true,
      hasPrev: Boolean(prevChoice),
      hasNext: Boolean(nextChoice),
    });
  } catch {
    // Best-effort
  }
}
