import { ipcMain, type BrowserWindow } from 'electron';
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { err, isMediaRef, ok, type ActionResult } from '../../shared/types';
import type { ProbeItemInput } from '../../shared/types/media-info';
import { getQualityPreset } from '../../shared/quality-presets';
import { providerSupports } from '../../shared/source-capabilities';
import { decodeConfigValue } from '../modules/storage/config-value';
import type { Storage } from '../modules/storage/db';
import type { LicenseService } from '../modules/license';
import { PlayerCore, formatMediaTitle } from '../modules/player-core';
import {
  bindServerById,
  resolvePlayback,
  ResolverError,
} from '../modules/player-core/playback-resolver';
import type { PlaybackStateManager } from '../modules/playback-state';
import type { EpisodeNavigator } from '../modules/playback-state/episode-navigator';
import { playbackSession } from '../modules/playback-state/playback-session';
import type { SkipController } from '../modules/playback-state/skip-segments';
import { parseMediaSegments, type SkipSegment } from '../modules/playback-state/skip-segments';
import {
  shouldAutoFallbackToTranscode,
  switchVideoQualitySession,
} from '../modules/playback-state/quality-controller';
import { mediaProbeService } from '../modules/media-probe';
import { createClient } from '../modules/online-connector';
import { resolveServerApiKey, type SecretStore, type StreamHeaderCache } from '../modules/security/secret-store';
import type { StreamRouteCache } from '../modules/security/stream-route-cache';

export interface RegisterPlayerControlDeps {
  db: Database.Database;
  storage: Storage;
  secretStore: SecretStore;
  licenseService: LicenseService;
  player: PlayerCore;
  playbackStateManager: PlaybackStateManager;
  streamHeaders: StreamHeaderCache;
  streamRoutes: StreamRouteCache;
  episodeNavigator: EpisodeNavigator;
  skipController: SkipController;
  notifyAudioOnlyState: (active: boolean, title: string | null) => void;
  getMainWindow?: () => BrowserWindow | null;
}

export interface PlayerControlHandlers {
  runQualitySwitch: (targetPresetId: string, isFallback?: boolean) => Promise<string | null>;
}

/** 注册播放地址解析、探测、控制指令、画质切流与进度回传 IPC 处理器。 */
export function registerPlayerControlHandlers(
  deps: RegisterPlayerControlDeps
): PlayerControlHandlers {
  const {
    db,
    storage,
    secretStore,
    licenseService,
    player,
    playbackStateManager,
    streamHeaders,
    streamRoutes,
    episodeNavigator,
    skipController,
    notifyAudioOnlyState,
    getMainWindow,
  } = deps;

  const runQualitySwitch = async (targetPresetId: string, isFallback = false): Promise<string | null> => {
    const session = playbackSession.getVideoSession();
    if (!session || !providerSupports(session.mediaType, 'canTranscode') || !session.serverId) {
      await player.showText('当前媒体不支持切换转码清晰度', 1800);
      return null;
    }
    return switchVideoQualitySession(
      session,
      targetPresetId,
      {
        getCurrentTime: async () => {
          const prop = await player.getProperty('time-pos');
          return typeof prop === 'number' && Number.isFinite(prop) ? prop : player.getState().currentTime;
        },
        stopRemoteSession: async (cur, posSec) => {
          if (!cur.serverId || !cur.playSessionId) return;
          const binding = bindServerById(storage, secretStore, cur.serverId);
          const client = createClient({
            type: binding.type,
            baseUrl: binding.baseUrl,
            apiKey: binding.apiKey,
            userId: binding.userId,
          });
          const curPreset = getQualityPreset(cur.qualityPreset);
          await client.reportProgress(
            cur.mediaId,
            cur.mediaSourceId || cur.mediaId,
            Math.floor(posSec * 10000000),
            true,
            false,
            curPreset.mode === 'transcode' ? 'Transcode' : 'DirectPlay',
            cur.playSessionId
          );
        },
        resolveNewStream: async (cur, presetId) => {
          const resolution = await resolvePlayback(
            {
              db,
              storage,
              secretStore,
              streamHeaders,
              streamRoutes,
              getResumePosition: () => 0,
              createOnlineClient: createClient,
            },
            {
              ref: {
                provider: cur.mediaType as 'jellyfin' | 'emby',
                serverId: cur.serverId!,
                itemId: cur.mediaId,
              },
              qualityPreset: presetId,
              mediaSourceId: cur.mediaSourceId,
            }
          );
          const httpHeaders = resolution.streamSessionId ? streamHeaders.take(resolution.streamSessionId) : undefined;
          let playSessionId: string | null = null;
          try {
            const parsed = new URL(resolution.url);
            playSessionId = parsed.searchParams.get('PlaySessionId');
          } catch {
            // URL 无 PlaySessionId 时自动回退 UUID
          }
          return {
            url: resolution.url,
            httpHeaders,
            playSessionId: playSessionId ?? randomUUID(),
            mediaSourceId: resolution.mediaContext.mediaSourceId,
          };
        },
        reloadAtPosition: async (url, posSec, httpHeaders, updated) => {
          playbackSession.setVideoSession(updated);
          playbackStateManager.setCurrentMedia(
            updated.mediaType,
            updated.mediaId,
            updated.mediaContext.title,
            updated.mediaContext.seriesName,
            undefined,
            updated.mediaContext.seasonNumber,
            updated.mediaContext.episodeNumber,
            updated.mediaSourceId,
            updated.playSessionId ?? undefined,
            updated.serverId
          );
          if (updated.serverId && updated.playSessionId) {
            try {
              const binding = bindServerById(storage, secretStore, updated.serverId);
              const client = createClient({
                type: binding.type,
                baseUrl: binding.baseUrl,
                apiKey: binding.apiKey,
                userId: binding.userId,
              });
              const curPreset = getQualityPreset(updated.qualityPreset);
              void client
                .reportPlayingStart(
                  updated.mediaId,
                  updated.mediaSourceId || updated.mediaId,
                  updated.playSessionId,
                  curPreset.mode === 'transcode' ? 'Transcode' : 'DirectPlay'
                )
                .catch(() => {
                  // 上报失败不阻塞切流
                });
            } catch {
              // 静默：上报失败不阻塞切流
            }
          }
          const mediaTitle = formatMediaTitle(updated.mediaContext, url);
          await player.loadFile(url, posSec, httpHeaders, mediaTitle);
        },
        showOsd: (text) => player.showText(text, 2200),
      },
      { isFallback }
    );
  };

  player.on('end-file', (evt: { reason?: string }) => {
    if (shouldAutoFallbackToTranscode(playbackSession.getVideoSession(), evt)) {
      void runQualitySwitch('1080p-6m', true).catch(() => {
        // 兜底失败时由外层错误态接管
      });
    }
  });

  playbackStateManager.setOnProgressSaved(async (payload) => {
    if (!providerSupports(payload.mediaType, 'canSyncProgress')) return;

    const servers = storage.getServers().filter(
      (s) =>
        s.is_active &&
        s.type === payload.mediaType &&
        s.user_id &&
        (payload.serverId === undefined || s.id === payload.serverId)
    );
    if (servers.length === 0) return;

    const currentVideo = playbackSession.getVideoSession();
    const playMethod =
      currentVideo &&
      currentVideo.mediaId === payload.mediaId &&
      currentVideo.qualityPreset !== 'direct'
        ? 'Transcode'
        : 'DirectPlay';

    for (const server of servers) {
      const apiKey = resolveServerApiKey(server, secretStore);
      if (!apiKey) continue;
      try {
        const client = createClient({
          type: server.type as 'jellyfin' | 'emby',
          baseUrl: server.base_url,
          apiKey,
          userId: server.user_id,
        });
        await client.reportProgress(
          payload.mediaId,
          payload.mediaSourceId || payload.mediaId,
          Math.floor(payload.position * 10000000),
          payload.isFinished || payload.final === true,
          !player.getState().isPlaying,
          playMethod,
          payload.playSessionId
        );
      } catch (err) {
        console.error(`[SYNC-PROGRESS] ${server.name}:`, err);
      }
    }
  });

  playbackStateManager.setOnProgressUpdated((payload) => {
    const win = getMainWindow?.();
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.PROGRESS.ON_UPDATED, {
        mediaType: payload.mediaType,
        mediaId: payload.mediaId,
        position: payload.position,
        duration: payload.duration,
        isFinished: payload.isFinished,
        ...(payload.serverId !== undefined ? { serverId: payload.serverId } : {}),
        ...(payload.final !== undefined ? { final: payload.final } : {}),
      });
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.PLAYER.RESOLVE,
    async (
      _event,
      ref: unknown,
      options: {
        mode?: 'direct' | 'transcode';
        qualityPreset?: string;
        mediaSourceId?: string;
        engineForce?: 'mpv';
      } = {}
    ): Promise<ActionResult<unknown>> => {
      if (!isMediaRef(ref)) {
        return err('VALIDATION_FAILED', '播放引用不合法');
      }
      const mode = options?.mode === 'transcode' ? 'transcode' : 'direct';
      const qualityPreset =
        typeof options?.qualityPreset === 'string' && options.qualityPreset.length <= 32
          ? options.qualityPreset
          : undefined;
      const mediaSourceId =
        typeof options?.mediaSourceId === 'string' && options.mediaSourceId.length <= 128
          ? options.mediaSourceId
          : undefined;
      try {
        const resolution = await resolvePlayback(
          {
            db,
            storage,
            secretStore,
            streamHeaders,
            streamRoutes,
            getResumePosition: (mediaType: string, mediaId: string) =>
              playbackStateManager.getResumePosition(mediaType, mediaId),
            createOnlineClient: createClient,
            getEnginePreference: () =>
              decodeConfigValue(storage.getConfig('playback.musicEngine')) === 'compat-first'
                ? 'compat-first'
                : 'spectrum-first',
            fetchSkipSegments: ({ client, serverId, serverType, itemId, seriesName }) => {
              const custom = seriesName
                ? storage.getSkipOverride(serverType, serverId, itemId, seriesName)
                : null;
              if (custom) {
                const customSegments: SkipSegment[] = [];
                if (custom.intro) customSegments.push({ type: 'intro', start: custom.intro.start, end: custom.intro.end });
                if (custom.outro) customSegments.push({ type: 'outro', start: custom.outro.start, end: custom.outro.end });
                if (customSegments.length > 0) {
                  skipController.setSegments(itemId, customSegments);
                  return;
                }
              }
              void client
                .getMediaSegments(itemId)
                .then((raw) => {
                  const segments = parseMediaSegments(raw);
                  if (segments.length > 0) skipController.setSegments(itemId, segments);
                })
                .catch(() => {
                  // 旧版服务器/Emby 无端点 → 无分段，静默
                });
            },
          },
          {
            ref,
            mode,
            ...(qualityPreset ? { qualityPreset } : {}),
            ...(mediaSourceId ? { mediaSourceId } : {}),
            ...(options?.engineForce === 'mpv' ? { engineForce: 'mpv' as const } : {}),
          }
        );
        return ok(resolution);
      } catch (e) {
        if (e instanceof ResolverError) {
          if (e.code === 'SERVER_NOT_FOUND' || e.code === 'ITEM_NOT_FOUND') {
            return err('NOT_FOUND', e.message);
          }
          if (e.code === 'NO_CREDENTIAL') {
            return err('AUTH_REQUIRED', e.message);
          }
          return err('UNAVAILABLE', e.message, { retryable: true });
        }
        console.error('[PLAYBACK-RESOLVE] 解析失败:', e instanceof Error ? e.message : e);
        return err('INTERNAL', '解析播放地址失败');
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.PLAYER.PROBE_ITEM,
    async (_event, input: ProbeItemInput): Promise<ActionResult<unknown>> => {
      if (!input || typeof input !== 'object' || !isMediaRef(input.ref)) {
        return err('VALIDATION_FAILED', '探测引用不合法');
      }
      const mode = input.mode === 'transcode' ? 'transcode' : 'direct';
      try {
        const resolution = await resolvePlayback(
          {
            db,
            storage,
            secretStore,
            streamHeaders,
            streamRoutes,
            getResumePosition: (mediaType: string, mediaId: string) =>
              playbackStateManager.getResumePosition(mediaType, mediaId),
            createOnlineClient: createClient,
          },
          { ref: input.ref, mode, engineForce: 'mpv' }
        );
        const stashedHeaders = resolution.streamSessionId
          ? streamHeaders.take(resolution.streamSessionId)
          : undefined;
        const outcome = await mediaProbeService.probe({
          target: resolution.url,
          fingerprint: input.fingerprint ?? resolution.mediaContext.mediaId,
          ...(stashedHeaders ? { httpHeaders: [stashedHeaders] } : {}),
        });
        return ok(outcome);
      } catch (e) {
        if (e instanceof ResolverError) {
          if (e.code === 'SERVER_NOT_FOUND' || e.code === 'ITEM_NOT_FOUND') {
            return err('NOT_FOUND', e.message);
          }
          if (e.code === 'NO_CREDENTIAL') {
            return err('AUTH_REQUIRED', e.message);
          }
          return err('UNAVAILABLE', e.message, { retryable: true });
        }
        return err('INTERNAL', '探测技术信息失败');
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.PLAYER.CONTROL, async (_event, action: string, ...args: unknown[]) => {
    switch (action) {
      case 'play':
      case 'resume':
        await player.resume();
        break;
      case 'pause':
        await player.pause();
        break;
      case 'stop': {
        const { resetAudioOnly } = playbackSession.stopMpv();
        episodeNavigator.clear();
        void player.updateEpisodeButtons({ isEpisode: false });
        await player.stop();
        if (resetAudioOnly) {
          notifyAudioOnlyState(false, null);
        }
        playbackStateManager.saveProgressNow();
        playbackStateManager.clearCurrentMedia();
        break;
      }
      case 'toggle-pause':
        await player.togglePause();
        break;
      case 'seek':
        await player.seek(args[0] as number, (args[1] as 'relative' | 'absolute') || 'absolute');
        break;
      case 'volume':
        await player.setVolume(args[0] as number);
        break;
      case 'fullscreen':
        await player.setFullscreen(args[0] as boolean);
        break;
      case 'aspect-ratio':
        await player.setAspectRatio(args[0] as string);
        break;
      case 'cycle-audio':
        await player.cycleAudio();
        break;
      case 'cycle-sub':
        await player.cycleSub();
        break;
      case 'set-audio':
        await player.setTrack('aid', args[0] as number);
        break;
      case 'set-sub':
        await player.setTrack('sid', args[0] as number);
        break;
      case 'set-ontop':
        await player.setOntop(args[0] as boolean);
        break;
      case 'set-maximized':
        await player.setMaximized(args[0] as boolean);
        break;
      case 'set-window-scale':
        await player.setWindowScale(args[0] as number);
        break;
      case 'cycle-subtitle':
        await player.cycleSubtitle();
        break;
      case 'add-subtitle':
        await player.addSubtitle(args[0] as string);
        break;
      case 'subtitle-delay':
        await player.setSubtitleDelay(args[0] as number);
        break;
      default:
        throw new Error(`Unknown player control action: ${action}`);
    }
  });

  ipcMain.handle(IPC_CHANNELS.PLAYER.GET_STATE, () => player.getState());

  ipcMain.handle(IPC_CHANNELS.PLAYER.GET_MEDIA_CONTEXT, () =>
    ok(playbackStateManager.getMediaSnapshot() ?? null)
  );

  ipcMain.handle(IPC_CHANNELS.PLAYER.GET_ADJACENT_EPISODE, (_event, direction: unknown) =>
    ok(episodeNavigator.getAdjacent(direction === 'prev' ? 'prev' : 'next'))
  );

  ipcMain.handle(
    IPC_CHANNELS.PLAYER.SET_EPISODE_NAV,
    async (_event, nav: { isEpisode: boolean; hasPrev?: boolean; hasNext?: boolean }) => {
      await player.updateEpisodeButtons(nav);
      return ok(true);
    }
  );

  ipcMain.handle(IPC_CHANNELS.PLAYER.SET_QUALITY, async (_event, presetId: string) => {
    if (presetId !== 'original' && presetId !== 'direct') {
      const gate = licenseService.requireFeature('quality-switch');
      if (!gate.ok) return gate;
    }
    const applied = await runQualitySwitch(presetId);
    if (!applied) return err('UNAVAILABLE', '当前会话不支持动态切换清晰度');
    return ok({ presetId: applied });
  });

  ipcMain.handle(IPC_CHANNELS.PLAYER.GET_TRACKS, async () => {
    if (!player.isReady()) return [];
    try {
      return await player.getTracks();
    } catch {
      return [];
    }
  });

  return { runQualitySwitch };
}
