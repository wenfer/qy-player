import { basename, extname } from 'path';
import { PlayerCore } from '../player-core';
import { Storage } from '../storage/db';

export interface ProgressSyncPayload {
  mediaType: string;
  mediaId: string;
  position: number;
  duration?: number;
  isFinished: boolean;
  mediaSourceId?: string;
  playSessionId?: string;
  /** 连接断开/退出等收尾场景：服务端走 Stopped（位置才能落 UserData）。 */
  final?: boolean;
}

/**
 * Phase-2 progress sink for catalog media whose keys the phase-1
 * playback_progress CHECK cannot hold (webdav). Wired by the IPC layer to
 * catalog_user_state; local path keys stay on the legacy tables.
 */
export interface CatalogProgressSink {
  save(mediaType: string, mediaId: string, position: number, duration: number, isFinished: boolean): void;
  getResumePosition(mediaType: string, mediaId: string): number;
}

export class PlaybackStateManager {
  private player: PlayerCore;
  private storage: Storage;
  private saveInterval: NodeJS.Timeout | null = null;
  private currentMediaType: string | null = null;
  private currentMediaId: string | null = null;
  private currentTitle: string | null = null;
  private currentSeriesName: string | null = null;
  private currentLocalMediaId: number | null = null;
  private currentSeasonNumber: number | null = null;
  private currentEpisodeNumber: number | null = null;
  private currentMediaSourceId: string | null = null;
  private currentPlaySessionId: string | null = null;
  private currentServerId: number | null = null;
  private onProgressSaved?: (payload: ProgressSyncPayload) => void | Promise<void>;
  private onTraktScrobble?: (
    action: 'start' | 'pause' | 'stop',
    snapshot: {
      mediaType: string;
      mediaId: string;
      title: string;
      seriesName?: string;
      seasonNumber?: number;
      episodeNumber?: number;
      serverId?: number;
      progressPercent: number;
    }
  ) => void | Promise<void>;
  private catalogProgress?: CatalogProgressSink;
  /**
   * 当前加载的是不是音乐（QYP3-053）。音乐**不写播放历史**（用户诉求），
   * 但仍要把进度回传给 Emby/Jellyfin；mpv 音乐由 `isMpvMusicActive()` 判定。
   */
  private isMusic?: () => boolean;

  constructor(
    player: PlayerCore,
    storage: Storage,
    catalogProgress?: CatalogProgressSink,
    isMusic?: () => boolean
  ) {
    this.player = player;
    this.storage = storage;
    this.catalogProgress = catalogProgress;
    this.isMusic = isMusic;
  }

  init(): void {
    // Auto-save progress every 10 seconds - frequent enough to capture
    // position accurately, but not so often that it hammers SQLite/HTTP.
    this.saveInterval = setInterval(() => {
      this.saveCurrentProgress();
    }, 10000);

    // Save immediately on pause / resume
    this.player.on('pause', (paused?: boolean) => {
      this.saveCurrentProgress();
      this.emitTraktScrobble(paused === false ? 'start' : 'pause');
    });

    // Save on playback end (natural EOF only)
    this.player.on('eof', () => {
      this.saveCurrentProgress();
      this.emitTraktScrobble('stop');
    });

    // Save when MPV disconnects (window closed, process killed).
    // final=true：服务端走 Stopped——Emby 仅以 Stopped 把位置写入
    // UserData（实测教训），Progress 只更新会话状态。
    this.player.on('disconnect', () => {
      this.saveCurrentProgress(true);
      this.emitTraktScrobble('stop');
      this.clearCurrentMedia();
    });

    // Save when MPV crashes/exits
    this.player.on('crashed', () => {
      this.saveCurrentProgress(true);
      this.emitTraktScrobble('stop');
      this.clearCurrentMedia();
    });
  }

  destroy(): void {
    // Final save before shutdown
    this.saveCurrentProgress(true);
    this.emitTraktScrobble('stop');
    if (this.saveInterval) {
      clearInterval(this.saveInterval);
      this.saveInterval = null;
    }
  }

  setOnProgressSaved(callback: (payload: ProgressSyncPayload) => void | Promise<void>): void {
    this.onProgressSaved = callback;
  }

  setOnTraktScrobble(callback: typeof this.onTraktScrobble): void {
    this.onTraktScrobble = callback;
  }

  private emitTraktScrobble(action: 'start' | 'pause' | 'stop'): void {
    if (!this.onTraktScrobble || !this.currentMediaType || !this.currentMediaId) return;
    if (this.isMusic?.()) return;
    const state = this.player.getState();
    const duration = state.duration;
    const position = state.currentTime;
    const progressPercent = duration > 0 ? (position / duration) * 100 : action === 'start' ? 0 : 0;
    void Promise.resolve(
      this.onTraktScrobble(action, {
        mediaType: this.currentMediaType,
        mediaId: this.currentMediaId,
        title: this.currentTitle || this.currentMediaId,
        ...(this.currentSeriesName ? { seriesName: this.currentSeriesName } : {}),
        ...(this.currentSeasonNumber !== null ? { seasonNumber: this.currentSeasonNumber } : {}),
        ...(this.currentEpisodeNumber !== null ? { episodeNumber: this.currentEpisodeNumber } : {}),
        ...(this.currentServerId !== null ? { serverId: this.currentServerId } : {}),
        progressPercent,
      })
    ).catch(() => {
      // Non-blocking sidecar: network/Trakt errors never affect local playback or SQLite save
    });
  }

  /**
   * 立即保存一次进度并按收尾语义上报（QYP3-067：mpv stop——音乐引擎切换/
   * 队尾停时 renderer 显式触发）。final=true → 服务端走 Stopped，位置才能
   * 落 UserData。时间轴读的是 PlayerCore 保留的最后一次真实 time-pos
   * （mpv 卸载文件时补发 null 不归零，见硬性约束）。
   */
  saveProgressNow(): void {
    this.saveCurrentProgress(true);
    this.emitTraktScrobble('stop');
  }

  setCurrentMedia(
    mediaType: string,
    mediaId: string,
    title?: string,
    seriesName?: string,
    localMediaId?: number,
    seasonNumber?: number,
    episodeNumber?: number,
    mediaSourceId?: string,
    playSessionId?: string,
    serverId?: number
  ): void {
    this.currentMediaType = mediaType;
    this.currentMediaId = mediaId;
    this.currentTitle = title || extractTitleFromPath(mediaId);
    this.currentSeriesName = seriesName ?? null;
    this.currentLocalMediaId = localMediaId ?? null;
    this.currentSeasonNumber = seasonNumber ?? null;
    this.currentEpisodeNumber = episodeNumber ?? null;
    this.currentMediaSourceId = mediaSourceId ?? null;
    // 服务端播放会话（Sessions/Playing 系列 API 的 PlaySessionId）。
    this.currentPlaySessionId = playSessionId ?? null;
    this.currentServerId = serverId ?? null;
    this.emitTraktScrobble('start');
  }

  /**
   * 当前播放的媒体快照（QYP3-068q）：手动「上一集/下一集」要拿它定位当前集
   * （渲染层不持有"正在播哪一集"，它只知道详情页的剧集列表）。
   */
  getMediaSnapshot(): {
    mediaType: string;
    mediaId: string;
    serverId: number | null;
    title: string | null;
    seriesName: string | null;
    seasonNumber: number | null;
    episodeNumber: number | null;
    mediaSourceId: string | null;
  } | null {
    if (!this.currentMediaType || !this.currentMediaId) return null;
    return {
      mediaType: this.currentMediaType,
      mediaId: this.currentMediaId,
      serverId: this.currentServerId,
      title: this.currentTitle,
      seriesName: this.currentSeriesName,
      seasonNumber: this.currentSeasonNumber,
      episodeNumber: this.currentEpisodeNumber,
      mediaSourceId: this.currentMediaSourceId,
    };
  }

  clearCurrentMedia(): void {
    this.currentMediaType = null;
    this.currentMediaId = null;
    this.currentTitle = null;
    this.currentSeriesName = null;
    this.currentLocalMediaId = null;
    this.currentSeasonNumber = null;
    this.currentEpisodeNumber = null;
    this.currentMediaSourceId = null;
    this.currentPlaySessionId = null;
    this.currentServerId = null;
  }

  getResumePosition(mediaType: string, mediaId: string): number {
    // WebDAV keys never touch the phase-1 tables (CHECK constraint);
    // they live in catalog_user_state through the injected sink.
    if (mediaType === 'webdav' && this.catalogProgress) {
      return this.catalogProgress.getResumePosition(mediaType, mediaId);
    }
    if (mediaType === 'openlist' || mediaType === 'webdav-tree' || mediaType === '115') {
      const row = this.storage
        .getWatchHistory(200)
        .find((h) => h.media_type === mediaType && h.media_id === mediaId);
      if (!row || !row.position) return 0;
      if (row.duration && row.duration > 0 && row.position / row.duration > 0.9) return 0;
      return row.position;
    }
    const progress = this.storage.getProgress(mediaType, mediaId);
    if (!progress) return 0;
    if (progress.duration && progress.position / progress.duration > 0.9) {
      return 0;
    }
    return progress.position;
  }

  private saveCurrentProgress(final = false): void {
    if (!this.currentMediaType || !this.currentMediaId) return;

    const state = this.player.getState();
    const position = state.currentTime;
    const duration = state.duration;
    // Finished-ness is position-derived ONLY (plan §12.1): a stream that
    // dies mid-file fires eof too, and must never be marked finished.
    const isFinished = duration > 0 && position / duration > 0.9;

    // 音乐不写播放历史（QYP3-053）：只回传服务器；"上次在放哪首/放到哪"
    // 由渲染层经 MUSIC.SET_NOW_PLAYING 单独存一条（见 now-playing.ts）。
    const music = this.isMusic?.() ?? false;

    if (!music) {
      // Always save watch history, even if duration is not yet available
      this.storage.addWatchHistory({
        mediaType: this.currentMediaType,
        mediaId: this.currentMediaId,
        title: this.currentTitle || this.currentMediaId,
        // For local media, mediaId is the file path
        path: this.currentMediaType === 'local' ? this.currentMediaId : undefined,
        position,
        duration: duration > 0 ? duration : undefined,
        seriesName: this.currentSeriesName ?? undefined,
        seasonNumber: this.currentSeasonNumber ?? undefined,
        episodeNumber: this.currentEpisodeNumber ?? undefined,
        serverId: this.currentServerId ?? undefined,
      });

      // WebDAV progress lives in catalog_user_state (the phase-1 CHECK
      // rejects webdav keys); local path keys stay on the legacy tables.
      if (this.currentMediaType === 'webdav' && this.catalogProgress) {
        if (duration > 0) {
          this.catalogProgress.save(
            this.currentMediaType,
            this.currentMediaId,
            position,
            duration,
            isFinished
          );
        }
      } else if (
        duration > 0 &&
        (this.currentMediaType === 'local' ||
          this.currentMediaType === 'jellyfin' ||
          this.currentMediaType === 'emby')
      ) {
        // Progress rows are never zeroed here — a network/auth failure keeps
        // the last known position for resume.
        this.storage.saveProgress({
          mediaType: this.currentMediaType,
          mediaId: this.currentMediaId,
          localMediaId: this.currentLocalMediaId ?? undefined,
          serverRefId: this.currentServerId ?? undefined,
          position,
          duration,
          isFinished,
        });
      }
    }

    // 服务器回传与本地写解耦（QYP3-053）：音乐（服务器曲目）也要回传；
    // 本地写已被上面的 !music 闸门挡住。webdav/openlist 没有 Jellyfin/Emby 服务器。
    if (duration > 0 && (this.currentMediaType === 'jellyfin' || this.currentMediaType === 'emby')) {
      // Sync progress back to Emby/Jellyfin server
      this.onProgressSaved?.({
        mediaType: this.currentMediaType,
        mediaId: this.currentMediaId,
        position,
        duration,
        isFinished,
        mediaSourceId: this.currentMediaSourceId ?? undefined,
        playSessionId: this.currentPlaySessionId ?? undefined,
        final,
      });
    }
  }
}

export function extractTitleFromPath(path: string): string {
  const name = basename(path, extname(path));
  return name.replace(/[._]/g, ' ').trim();
}
