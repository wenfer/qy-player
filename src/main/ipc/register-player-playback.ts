import { ipcMain, type BrowserWindow } from 'electron';
import { randomUUID } from 'crypto';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { err, ok } from '../../shared/types';
import { getQualityPreset } from '../../shared/quality-presets';
import { isRemoteTreeProvider, isServerLibraryProvider } from '../../shared/source-capabilities';
import { normalizeSubtitleStyle, toMpvSubtitleProperties } from '../../shared/subtitle-style';
import {
  buildMpvVideoTuningProperties,
  normalizeAudioSpdif,
  normalizeBufferPreset,
  normalizeToneMapping,
  normalizeVideoAudioChannels,
  normalizeVideoAudioFx,
  videoAudioFilterFromMode,
  type VideoPlaybackTuning,
} from '../../shared/video-playback-prefs';
import {
  buildMpvColorProperties,
  buildMpvTransformProperties,
  clampPlaybackSpeed,
  normalizeColorFilterPreset,
  normalizeVideoRotate,
} from '../../shared/video-transform-prefs';
import { decodeConfigValue, encodeConfigValue } from '../modules/storage/config-value';
import type { Storage } from '../modules/storage/db';
import type { CatalogRepository } from '../modules/catalog/repository';
import type { LicenseService } from '../modules/license';
import { PlayerCore, formatMediaTitle } from '../modules/player-core';
import { injectAttachedSubtitles } from '../modules/player-core/playback-resolver';
import { PlaybackStateManager, extractTitleFromPath } from '../modules/playback-state';
import { playbackSession } from '../modules/playback-state/playback-session';
import type { AutoNextController } from '../modules/playback-state/auto-next';
import type { EpisodeNavigator } from '../modules/playback-state/episode-navigator';
import type { SkipController } from '../modules/playback-state/skip-segments';
import {
  applySeriesTrackPreferences,
  buildSeriesPreferenceScope,
  resolveEffectiveSubLang,
  type createTrackPreferenceStore,
} from '../modules/playback-state/track-preferences';
import { injectServerChaptersIfMissing } from '../modules/playback-state/bookmarks';
import { extractBestTrickplayInfo, shouldThrottleThumbfast } from '../modules/playback-state/trickplay';
import { mpvAudioFilterFromEq, sanitizeEqGains } from '../modules/playback-engine/equalizer';
import { mpvAudioChainFromFx, sanitizeAudioFx, type AudioChainPayload } from '../modules/playback-engine/audio-fx';
import { createAfHotUpdate } from '../modules/playback-engine/af-hot-update';
import { normalizeReplayGain, type ReplayGainChain } from '../modules/playback-engine/replaygain';
import { parseStreamUrl } from '../modules/playback-engine/stream-protocol';
import { injectOnlineLocalSubtitles } from '../modules/media-operations/online-subtitles';
import { createClient } from '../modules/online-connector';
import { resolveServerApiKey, type SecretStore, type StreamHeaderCache } from '../modules/security/secret-store';
import type { StreamRouteCache } from '../modules/security/stream-route-cache';
import type { MusicSpectrumService } from '../modules/music-spectrum';
import type { QosMetricsCollector } from '../modules/diagnostics/qos-metrics';
import { getResourcePressure } from '../modules/ui-shell/resource-guard';
import { registerShutdownHook } from '../modules/platform/lifecycle';
import type { DanmakuController } from './register-danmaku';

function isLocalFilePath(path: string): boolean {
  return path.startsWith('/') || /^[a-zA-Z]:\\/.test(path) || path.startsWith('file://');
}

export interface RegisterPlayerPlaybackDeps {
  storage: Storage;
  secretStore: SecretStore;
  catalogRepo: CatalogRepository;
  licenseService: LicenseService;
  player: PlayerCore;
  playbackStateManager: PlaybackStateManager;
  streamHeaders: StreamHeaderCache;
  streamRoutes: StreamRouteCache;
  autoNext: AutoNextController;
  episodeNavigator: EpisodeNavigator;
  skipController: SkipController;
  trackPrefStore: ReturnType<typeof createTrackPreferenceStore>;
  qosMetrics: QosMetricsCollector;
  danmaku: DanmakuController;
  getMusicSpectrum: () => MusicSpectrumService | null;
  getMainWindow?: () => BrowserWindow | null;
}

export interface PlayerPlaybackController {
  applyVideoTuningToMpv: () => Promise<void>;
  setAudioOnlyVideoMode: (enabled: boolean) => Promise<boolean>;
  notifyAudioOnlyState: (active: boolean, title: string | null) => void;
  getActivePreferenceScope: () => string | null;
  isSuppressingTrackRecord: () => boolean;
  notifyPressure: (pressure: 'normal' | 'busy' | 'critical') => void;
}

/** 注册播放加载（LOAD_FILE）、纯听剧、音效热更新、会话快照推送与画质调校 IPC。 */
export function registerPlayerPlaybackHandlers(
  deps: RegisterPlayerPlaybackDeps
): PlayerPlaybackController {
  const {
    storage,
    secretStore,
    catalogRepo,
    licenseService,
    player,
    playbackStateManager,
    streamHeaders,
    streamRoutes,
    autoNext,
    episodeNavigator,
    skipController,
    trackPrefStore,
    qosMetrics,
    danmaku,
    getMusicSpectrum,
    getMainWindow,
  } = deps;

  const notifyAudioOnlyState = (active: boolean, title: string | null): void => {
    const win = getMainWindow?.();
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.PLAYER.ON_AUDIO_ONLY_CHANGE, { active, title });
    }
  };

  ipcMain.handle(IPC_CHANNELS.PLAYER.GET_SESSION, () => {
    const snap = playbackSession.getSnapshot();
    return ok({ kind: snap.kind, audioOnlyVideo: snap.audioOnlyVideo, loadSeq: snap.loadSeq });
  });

  const unsubSession = playbackSession.subscribe((snap) => {
    const win = getMainWindow?.();
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.PLAYER.ON_SESSION_CHANGE, {
        kind: snap.kind,
        audioOnlyVideo: snap.audioOnlyVideo,
        loadSeq: snap.loadSeq,
      });
    }
  });
  registerShutdownHook('playback-session-sub', unsubSession);

  const resetAudioOnlyIfChanged = (): void => {
    if (playbackSession.onMpvEnded().resetAudioOnly) {
      notifyAudioOnlyState(false, null);
    }
  };
  const onPlayerLost = (): void => {
    episodeNavigator.clear();
    resetAudioOnlyIfChanged();
  };
  player.on('eof', resetAudioOnlyIfChanged);
  player.on('disconnect', onPlayerLost);
  player.on('crashed', onPlayerLost);

  const setAudioOnlyVideoMode = async (enabled: boolean): Promise<boolean> => {
    const snap = playbackStateManager.getMediaSnapshot();
    if (enabled && (!player.isReady() || playbackSession.isMpvMusicActive() || !snap)) {
      return false;
    }
    if (!playbackSession.setAudioOnlyVideo(Boolean(enabled))) {
      return false;
    }
    const active = playbackSession.isAudioOnlyVideo();
    if (player.isReady() && !playbackSession.isMpvMusicActive()) {
      await player.setVideoWindowForMusic(active);
      await player.showText(
        active ? '已进入纯听剧省电模式（可在主窗口恢复画面）' : '已恢复视频画面播放',
        1800
      );
    }
    notifyAudioOnlyState(active, snap?.title ?? null);
    return true;
  };

  ipcMain.handle(IPC_CHANNELS.PLAYER.GET_AUDIO_ONLY, () => {
    const snap = playbackStateManager.getMediaSnapshot();
    const hasActiveVideo = Boolean(player.isReady() && !playbackSession.isMpvMusicActive() && snap);
    return ok({
      active: playbackSession.isAudioOnlyVideo() && hasActiveVideo,
      hasActiveVideo,
      title: snap?.title ?? null,
    });
  });

  ipcMain.handle(IPC_CHANNELS.PLAYER.SET_AUDIO_ONLY, async (_event, enabled: boolean) => {
    const snap = playbackStateManager.getMediaSnapshot();
    if (enabled && (!player.isReady() || playbackSession.isMpvMusicActive() || !snap)) {
      return err('UNAVAILABLE', '当前没有正在播放的视频');
    }
    await setAudioOnlyVideoMode(Boolean(enabled));
    return ok({ active: playbackSession.isAudioOnlyVideo() });
  });

  let lastMusicReplayGain: ReplayGainChain | null = null;
  const MPV_AF_DEBOUNCE_MS = 120;
  const afHot = createAfHotUpdate(MPV_AF_DEBOUNCE_MS, (chain) => {
    void player.applyMusicAudioChain(chain, lastMusicReplayGain);
  });

  const clearMusicChain = async (nextAf = ''): Promise<void> => {
    afHot.reset();
    await player.applyMusicAudioChain(nextAf, null).catch(() => {
      // 复位滤镜容错
    });
  };

  const readVideoTuning = (): VideoPlaybackTuning => ({
    bufferPreset: normalizeBufferPreset(decodeConfigValue(storage.getConfig('playback.bufferPreset'))),
    toneMapping: normalizeToneMapping(decodeConfigValue(storage.getConfig('playback.toneMapping'))),
    audioChannels: normalizeVideoAudioChannels(
      decodeConfigValue(storage.getConfig('playback.videoAudioChannels'))
    ),
    audioSpdif: normalizeAudioSpdif(decodeConfigValue(storage.getConfig('playback.audioSpdif'))),
    videoAudioFx: normalizeVideoAudioFx(decodeConfigValue(storage.getConfig('playback.videoAudioFx'))),
  });

  const applyVideoTuningToMpv = async (): Promise<void> => {
    const tuning = readVideoTuning();
    const videoAf = videoAudioFilterFromMode(tuning.videoAudioFx);
    await clearMusicChain(videoAf);
    const colorPreset = normalizeColorFilterPreset(
      decodeConfigValue(storage.getConfig('playback.colorPreset'))
    );
    const rotate = normalizeVideoRotate(decodeConfigValue(storage.getConfig('playback.videoRotate')));
    const hflip = decodeConfigValue(storage.getConfig('playback.videoHflip')) === true;
    const panscan = decodeConfigValue(storage.getConfig('playback.videoPanscan')) === true;
    const rememberSpeed = decodeConfigValue(storage.getConfig('playback.rememberSpeed')) === true;
    const speed = rememberSpeed
      ? clampPlaybackSpeed(decodeConfigValue(storage.getConfig('playback.lastSpeed')))
      : 1;
    const props: Record<string, string | number> = {
      ...buildMpvVideoTuningProperties(tuning),
      ...buildMpvColorProperties(colorPreset),
      ...buildMpvTransformProperties({ rotate, hflip, panscan }),
      speed,
    };
    for (const [prop, val] of Object.entries(props)) {
      await player.setProperty(prop, val).catch(() => {
        // 个别属性在旧版本 mpv 不支持时静默忽略
      });
    }
  };

  player.on('speed-change', (spd: number) => {
    if (playbackSession.isMpvMusicActive()) return;
    if (decodeConfigValue(storage.getConfig('playback.rememberSpeed')) === true) {
      storage.setConfig('playback.lastSpeed', encodeConfigValue(clampPlaybackSpeed(spd)));
    }
  });

  ipcMain.handle(IPC_CHANNELS.MUSIC.APPLY_AUDIO_CHAIN, (_event, raw: unknown) => {
    if (!playbackSession.isMpvMusicActive()) return ok({ applied: false, reason: 'not-music-session' });
    const chain = mpvAudioChainFromFx(sanitizeAudioFx(raw)) ?? '';
    if (chain.length > 0) {
      const gate = licenseService.requireFeature('audio-fx');
      if (!gate.ok) return gate;
    }
    return afHot.request(chain) === 'unchanged'
      ? ok({ applied: false, reason: 'unchanged' })
      : ok({ applied: true, debounced: true });
  });

  const activeScopeRef = { current: null as string | null };
  let suppressTrackRecordUntil = 0;
  let activeRemoteStreamHeight: number | undefined;
  let activeHasTrickplay = false;

  ipcMain.handle(
    IPC_CHANNELS.PLAYER.LOAD_FILE,
    async (
      _event,
      path: string,
      startPosition?: number,
      httpHeaders?: string,
      mediaContext?: {
        mediaType: string;
        mediaId: string;
        title?: string;
        seriesId?: string;
        seriesName?: string;
        seasonNumber?: number;
        episodeNumber?: number;
        mediaSourceId?: string;
        qualityPreset?: string;
        serverId?: number;
        sidecarSubtitles?: string[];
      },
      streamSessionId?: string,
      audioChain?: AudioChainPayload
    ) => {
      const prevVideoSession = playbackSession.getVideoSession();
      const transition = audioChain
        ? { ...playbackSession.beginMpvMusicLoad(), endedMusicSession: false }
        : playbackSession.beginVideoLoad(null);
      const myLoadSeq = transition.loadSeq;
      if (transition.resetAudioOnly) {
        notifyAudioOnlyState(false, null);
      }
      if (!audioChain && transition.endedMusicSession && !_event.sender.isDestroyed()) {
        _event.sender.send(IPC_CHANNELS.MUSIC.ON_SESSION_END);
      }

      const rawHwdec = decodeConfigValue(storage.getConfig('playback.hwdec'));
      const hwdec = typeof rawHwdec === 'string' ? rawHwdec : 'no';
      const rawAlang = decodeConfigValue(storage.getConfig('playback.preferredAudioLang'));
      const rawSlang = decodeConfigValue(storage.getConfig('playback.preferredSubLang'));
      const alang = typeof rawAlang === 'string' && rawAlang.trim() ? rawAlang.trim() : '';
      const configuredSlang = typeof rawSlang === 'string' && rawSlang.trim() ? rawSlang.trim() : '';
      const effectiveSlang = resolveEffectiveSubLang(configuredSlang);
      const langExtraArgs = [...(alang ? [`--alang=${alang}`] : []), `--slang=${effectiveSlang}`];

      if (!player.isReady()) {
        await player.start({ hwdec, extraArgs: langExtraArgs });
      } else {
        void player.setHwdec(hwdec);
        if (alang) void player.setProperty('alang', alang).catch(() => undefined);
        void player.setProperty('slang', effectiveSlang).catch(() => undefined);
      }
      if (!audioChain) {
        const subStyle = normalizeSubtitleStyle(
          decodeConfigValue(storage.getConfig('subtitle.style')) as Record<string, unknown> | null
        );
        for (const [prop, val] of Object.entries(toMpvSubtitleProperties(subStyle))) {
          void player.setProperty(prop, val).catch(() => undefined);
        }
      }
      activeScopeRef.current = audioChain ? null : buildSeriesPreferenceScope(mediaContext);

      if (audioChain) {
        const chain = audioChain.fx
          ? (mpvAudioChainFromFx(sanitizeAudioFx(audioChain.fx)) ?? '')
          : (mpvAudioFilterFromEq(sanitizeEqGains(audioChain.eqGains)) ?? '');
        lastMusicReplayGain = normalizeReplayGain(audioChain);
        afHot.applyNow(chain);
        void player.setVideoWindowForMusic(true);
        danmaku.clearForMusic();
        for (const [k, v] of Object.entries({
          speed: 1,
          'video-rotate': 0,
          vf: '',
          panscan: 0,
          brightness: 0,
          contrast: 0,
          saturation: 0,
          gamma: 0,
          'audio-channels': 'auto-safe',
          'audio-spdif': '',
        })) {
          void player.setProperty(k, v).catch(() => undefined);
        }
      } else {
        await applyVideoTuningToMpv();
        await player.setVideoWindowForMusic(false);
        void player.setAspectRatio('auto').catch(() => undefined);
      }

      const stashedHeaders = streamSessionId ? streamHeaders.take(streamSessionId) : undefined;
      const streamRouteId = parseStreamUrl(path);
      const resolvedStreamRoute = streamRouteId ? streamRoutes.get(streamRouteId) : undefined;
      const effectivePath = resolvedStreamRoute ? resolvedStreamRoute.url : path;
      const routeHeaderStr = resolvedStreamRoute
        ? Object.entries(resolvedStreamRoute.headers)
            .map(([k, v]) => `${k}: ${v}`)
            .join('\n')
        : undefined;
      const effectiveHeaders =
        [stashedHeaders ?? httpHeaders, routeHeaderStr].filter(Boolean).join('\n') || undefined;

      const musicSpectrum = getMusicSpectrum();
      if (audioChain) {
        if (decodeConfigValue(storage.getConfig('playback.offlineSpectrum')) === false) {
          musicSpectrum?.setCurrent(null);
        } else {
          musicSpectrum?.setCurrent({
            mediaId: `${mediaContext?.mediaType ?? 'local'}:${mediaContext?.mediaId ?? path}`,
            url: effectivePath,
            headers: effectiveHeaders,
          });
        }
      } else {
        musicSpectrum?.setCurrent(null);
      }

      const isLocal = isLocalFilePath(effectivePath);

      if (isLocal) {
        const isOfflineOnlineItem = isServerLibraryProvider(mediaContext?.mediaType);
        const title = mediaContext?.title || extractTitleFromPath(effectivePath);
        const trackMediaType = isOfflineOnlineItem ? mediaContext!.mediaType : 'local';
        const trackMediaId =
          isOfflineOnlineItem && mediaContext?.mediaId ? mediaContext.mediaId : effectivePath;
        let localMediaId: number | undefined;
        if (!isOfflineOnlineItem) {
          storage.upsertLocalMedia({ path: effectivePath, title });
          localMediaId = storage.getLocalMediaByPath(effectivePath)?.id;
        }

        playbackStateManager.setCurrentMedia(
          trackMediaType,
          trackMediaId,
          title,
          mediaContext?.seriesName,
          localMediaId,
          mediaContext?.seasonNumber,
          mediaContext?.episodeNumber,
          mediaContext?.mediaSourceId,
          undefined,
          mediaContext?.serverId
        );

        const resumePosition = playbackStateManager.getResumePosition(trackMediaType, trackMediaId);
        const finalPosition =
          startPosition !== undefined
            ? startPosition > 0
              ? startPosition
              : 0
            : resumePosition > 0
              ? resumePosition
              : undefined;

        const { episodeNav, pendingOnlineNav } = episodeNavigator.resolveInitialNav({
          audioChain: Boolean(audioChain),
          mediaContext,
          catalogRepo,
          catalogLookup: !isOfflineOnlineItem ? { mediaType: 'local', mediaId: effectivePath } : null,
          onlineProvider: isOfflineOnlineItem
            ? mediaContext?.mediaType === 'emby'
              ? 'emby'
              : 'jellyfin'
            : null,
        });
        const mediaTitle = formatMediaTitle(mediaContext, effectivePath);
        playbackSession.setVideoSession(null);
        if (!audioChain) {
          qosMetrics.markLoadStart();
          qosMetrics.recordPlaybackProfile({ transcode: false, hwdec });
        }
        await player.loadFile(effectivePath, finalPosition, effectiveHeaders, mediaTitle, episodeNav);
        if (pendingOnlineNav) {
          void episodeNavigator.resolveOnlineForServerAndApply({
            storage,
            secretStore,
            createClient,
            ...pendingOnlineNav,
            seasonNumber: mediaContext?.seasonNumber ?? null,
            episodeNumber: mediaContext?.episodeNumber ?? null,
            isCurrent: () => myLoadSeq === playbackSession.getLoadSeq(),
            player,
          });
        }
        autoNext.markLoaded({
          mediaType: trackMediaType,
          mediaId: trackMediaId,
          seriesName: mediaContext?.seriesName ?? null,
          seasonNumber: mediaContext?.seasonNumber ?? null,
          episodeNumber: mediaContext?.episodeNumber ?? null,
        });
        skipController.begin(null);
        void (async () => {
          try {
            await player.waitForFileLoaded(5000);
          } catch {
            // Timeout fallback: attempt subtitle attachment once regardless
          }
          if (myLoadSeq !== playbackSession.getLoadSeq()) return;
          await injectAttachedSubtitles(player, catalogRepo, 'local', effectivePath).catch(() => undefined);
          if (myLoadSeq !== playbackSession.getLoadSeq()) return;
          if (!audioChain) {
            suppressTrackRecordUntil = Date.now() + 1200;
            await applySeriesTrackPreferences(player, trackPrefStore, activeScopeRef.current, {
              preferredSubLang: configuredSlang,
            }).catch(() => undefined);
            if (myLoadSeq !== playbackSession.getLoadSeq()) return;
            void danmaku.autoLoadForVideo(
              {
                ...mediaContext,
                mediaType: trackMediaType,
                mediaId: trackMediaId,
                title: mediaContext?.title ?? title,
              },
              effectivePath,
              myLoadSeq
            );
          }
        })();
      } else {
        const mediaType = mediaContext?.mediaType || 'jellyfin';
        const mediaId = mediaContext?.mediaId || effectivePath;
        let playSessionId: string = randomUUID();
        try {
          const parsedSession = new URL(effectivePath).searchParams.get('PlaySessionId');
          if (parsedSession) playSessionId = parsedSession;
        } catch {
          // ignore
        }
        playbackStateManager.setCurrentMedia(
          mediaType,
          mediaId,
          mediaContext?.title,
          mediaContext?.seriesName,
          undefined,
          mediaContext?.seasonNumber,
          mediaContext?.episodeNumber,
          mediaContext?.mediaSourceId,
          playSessionId,
          mediaContext?.serverId
        );
        void (async () => {
          try {
            const servers = storage.getServers().filter(
              (s) =>
                s.is_active &&
                s.type === mediaType &&
                s.user_id &&
                (mediaContext?.serverId === undefined || s.id === mediaContext.serverId)
            );
            for (const server of servers) {
              const apiKey = resolveServerApiKey(server, secretStore);
              if (!apiKey) continue;
              const client = createClient({
                type: server.type as 'jellyfin' | 'emby',
                baseUrl: server.base_url,
                apiKey,
                userId: server.user_id,
              });
              await client.reportPlayingStart(
                mediaId,
                mediaContext?.mediaSourceId || mediaId,
                playSessionId
              );
            }
          } catch {
            // 静默：进度回传失败不影响本地播放与进度保存
          }
        })();

        const resumePosition = playbackStateManager.getResumePosition(mediaType, mediaId);
        const finalPosition =
          startPosition !== undefined
            ? startPosition > 0
              ? startPosition
              : 0
            : resumePosition > 0
              ? resumePosition
              : undefined;
        const { episodeNav, pendingOnlineNav } = episodeNavigator.resolveInitialNav({
          audioChain: Boolean(audioChain),
          mediaContext,
          catalogRepo,
          catalogLookup: mediaType === 'webdav' ? { mediaType: 'webdav', mediaId } : null,
          onlineProvider: isServerLibraryProvider(mediaType) ? mediaType : null,
        });
        const mediaTitle = formatMediaTitle(mediaContext, path);
        if (!audioChain && isServerLibraryProvider(mediaType)) {
          const inferredPreset = getQualityPreset(
            mediaContext?.qualityPreset ??
              (effectiveHeaders || path.includes('master.m3u8') ? '1080p-6m' : 'direct')
          ).id;
          playbackSession.setVideoSession({
            mediaType,
            mediaId,
            serverId: mediaContext?.serverId,
            mediaSourceId: mediaContext?.mediaSourceId,
            playSessionId,
            qualityPreset: inferredPreset,
            mediaContext: mediaContext ?? { mediaType, mediaId },
            fallbackTried: prevVideoSession?.mediaId === mediaId ? prevVideoSession.fallbackTried : false,
            switching: false,
          });
        } else {
          playbackSession.setVideoSession(null);
        }
        const activeVideoSession = playbackSession.getVideoSession();
        if (!audioChain) {
          qosMetrics.markLoadStart();
          qosMetrics.recordPlaybackProfile({
            transcode: Boolean(activeVideoSession && activeVideoSession.qualityPreset !== 'direct'),
            hwdec,
          });
        }
        await player.loadFile(effectivePath, finalPosition, effectiveHeaders, mediaTitle, episodeNav);
        if (pendingOnlineNav) {
          void episodeNavigator.resolveOnlineForServerAndApply({
            storage,
            secretStore,
            createClient,
            ...pendingOnlineNav,
            seasonNumber: mediaContext?.seasonNumber ?? null,
            episodeNumber: mediaContext?.episodeNumber ?? null,
            isCurrent: () => myLoadSeq === playbackSession.getLoadSeq(),
            player,
          });
        }
        autoNext.markLoaded({
          mediaType,
          mediaId,
          seriesName: mediaContext?.seriesName ?? null,
          seasonNumber: mediaContext?.seasonNumber ?? null,
          episodeNumber: mediaContext?.episodeNumber ?? null,
        });
        skipController.begin(mediaContext?.seriesName ? mediaId : null);

        if (mediaType === 'webdav' || !audioChain) {
          void (async () => {
            try {
              await player.waitForFileLoaded(5000);
            } catch {
              // Timeout fallback: attempt attachment/preferences once regardless
            }
            if (myLoadSeq !== playbackSession.getLoadSeq()) return;
            let attachedExternalSubs = 0;
            if (mediaType === 'webdav') {
              await injectAttachedSubtitles(player, catalogRepo, mediaType, mediaId).catch(() => undefined);
            } else if (isRemoteTreeProvider(mediaType) || mediaType === 'webdav-tree') {
              const subs = Array.isArray(mediaContext?.sidecarSubtitles) ? mediaContext.sidecarSubtitles : [];
              for (let i = 0; i < subs.length; i += 1) {
                if (myLoadSeq !== playbackSession.getLoadSeq()) return;
                await player.addSubtitle(subs[i], i === 0 ? 'select' : 'auto').catch(() => undefined);
                attachedExternalSubs += 1;
              }
            } else if (isServerLibraryProvider(mediaType)) {
              attachedExternalSubs = await injectOnlineLocalSubtitles(
                player,
                storage,
                mediaType,
                mediaContext?.serverId,
                mediaId
              ).catch(() => 0);
              if (myLoadSeq !== playbackSession.getLoadSeq()) return;
              if (!audioChain && mediaContext?.serverId) {
                try {
                  const srv = storage.getServers().find((s) => s.id === mediaContext.serverId && s.user_id);
                  const apiKey = srv ? resolveServerApiKey(srv, secretStore) : undefined;
                  if (srv && apiKey && srv.user_id) {
                    const srvClient = createClient({
                      type: srv.type as 'jellyfin' | 'emby',
                      baseUrl: srv.base_url,
                      apiKey,
                      userId: srv.user_id,
                    });
                    const itemDetails = await srvClient.getItemDetails(mediaId);
                    if (myLoadSeq !== playbackSession.getLoadSeq()) return;
                    const epDetails = itemDetails as {
                      Type?: string;
                      SeriesId?: string;
                      ParentIndexNumber?: number;
                      IndexNumber?: number;
                    };
                    if (
                      !pendingOnlineNav &&
                      !mediaContext?.seriesId &&
                      epDetails.Type === 'Episode' &&
                      epDetails.SeriesId &&
                      mediaContext?.serverId
                    ) {
                      await episodeNavigator.resolveOnlineWithClientAndApply({
                        client: srvClient,
                        provider: mediaType,
                        serverId: mediaContext.serverId,
                        seriesId: epDetails.SeriesId,
                        seasonNumber: epDetails.ParentIndexNumber ?? mediaContext?.seasonNumber ?? null,
                        episodeNumber: epDetails.IndexNumber ?? mediaContext?.episodeNumber ?? null,
                        isCurrent: () => myLoadSeq === playbackSession.getLoadSeq(),
                        player,
                      });
                    }
                    await injectServerChaptersIfMissing(player, itemDetails.Chapters);
                    const tp = extractBestTrickplayInfo(itemDetails, mediaContext?.mediaSourceId);
                    const chosenMs =
                      (mediaContext?.mediaSourceId
                        ? itemDetails.MediaSources?.find((m) => m.Id === mediaContext.mediaSourceId)
                        : undefined) ?? itemDetails.MediaSources?.[0];
                    const videoStream = chosenMs?.MediaStreams?.find((s) => s.Type === 'Video');
                    activeRemoteStreamHeight = videoStream?.Height;
                    activeHasTrickplay = Boolean(tp);
                    const suppressThumb = shouldThrottleThumbfast({
                      pressure: getResourcePressure(),
                      isRemote: true,
                      streamHeight: activeRemoteStreamHeight,
                      hasTrickplay: activeHasTrickplay,
                      trickplayRendererActive: false,
                    });
                    await player.sendScriptMessage('qy-thumbfast-suppress', suppressThumb ? '1' : '0');
                  }
                } catch {
                  // 章节注入失败不阻塞播放
                }
              }
            }
            if (myLoadSeq !== playbackSession.getLoadSeq()) return;
            if (!audioChain) {
              suppressTrackRecordUntil = Date.now() + 1200;
              await applySeriesTrackPreferences(player, trackPrefStore, activeScopeRef.current, {
                preferredSubLang: configuredSlang,
                skipDefaultSub: attachedExternalSubs > 0,
              }).catch(() => undefined);
              if (myLoadSeq !== playbackSession.getLoadSeq()) return;
              void danmaku.autoLoadForVideo({ ...mediaContext, mediaType, mediaId }, path, myLoadSeq);
            }
          })();
        }
      }
    }
  );

  const notifyPressure = (pressure: 'normal' | 'busy' | 'critical'): void => {
    if (!player.isReady() || playbackSession.isMpvMusicActive() || !playbackSession.getVideoSession()) {
      return;
    }
    const suppress = shouldThrottleThumbfast({
      pressure,
      isRemote: true,
      streamHeight: activeRemoteStreamHeight,
      hasTrickplay: activeHasTrickplay,
      trickplayRendererActive: false,
    });
    void player.sendScriptMessage('qy-thumbfast-suppress', suppress ? '1' : '0');
  };

  return {
    applyVideoTuningToMpv,
    setAudioOnlyVideoMode,
    notifyAudioOnlyState,
    getActivePreferenceScope: () => activeScopeRef.current,
    isSuppressingTrackRecord: () => Date.now() < suppressTrackRecordUntil,
    notifyPressure,
  };
}
