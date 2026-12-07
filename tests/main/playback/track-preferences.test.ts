import { describe, it, expect, vi } from 'vitest';
import { openDatabaseAtPath } from '../../../src/main/modules/storage/db';
import {
  DEFAULT_CHINESE_SLANG,
  applySeriesTrackPreferences,
  buildDualSubUoscMenu,
  buildSeriesPreferenceScope,
  createTrackPreferenceStore,
  matchTrackByPreference,
  pickPreferredSubtitleTrack,
  resolveEffectiveSubLang,
  type MpvTrackInfo,
  type PlayerTrackBridge,
} from '../../../src/main/modules/playback-state/track-preferences';

const TRACKS: MpvTrackInfo[] = [
  { id: 1, type: 'video', codec: 'hevc' },
  { id: 1, type: 'audio', lang: 'eng', title: 'English DTS-HD', selected: true },
  { id: 2, type: 'audio', lang: 'jpn', title: 'Japanese TrueHD' },
  { id: 1, type: 'sub', lang: 'eng', title: 'English ASS', codec: 'ass' },
  { id: 2, type: 'sub', lang: 'chi', title: '简体中文', codec: 'ass' },
  { id: 3, type: 'sub', lang: 'cht', title: '繁體中文', codec: 'subrip' },
];

describe('QYP4-008: series track preference memory & dual-subtitle system', () => {
  it('builds consistent series scopes and matches ISO language aliases cleanly', () => {
    expect(
      buildSeriesPreferenceScope({
        mediaType: 'jellyfin',
        serverId: 2,
        seriesId: 'ser-99',
        seriesName: '三体',
      })
    ).toBe('series:jellyfin:2:ser-99');

    expect(matchTrackByPreference(TRACKS, 'audio', 'ja', null)?.id).toBe(2);
    expect(matchTrackByPreference(TRACKS, 'sub', 'zh-hans', '简体中文')?.id).toBe(2);
    // 副字幕不得与主字幕选取相同 ID
    expect(matchTrackByPreference(TRACKS, 'sub', 'zh', null, 2)?.id).toBe(3);
  });

  it('persists preferences across episodes and applies aid/sid/secondary-sid/sub-delay on Episode 2', async () => {
    const db = openDatabaseAtPath(':memory:');
    try {
      const store = createTrackPreferenceStore(db);
      const scope = buildSeriesPreferenceScope({
        mediaType: 'emby',
        serverId: 1,
        seriesId: 'series-ep',
      })!;

      // 第 1 集用户选择：日语配音 + 简体中文字幕 + 英语副字幕 + 字幕延迟 +0.5s
      store.upsert(scope, {
        audioLang: 'jpn',
        audioTitle: 'Japanese',
        subLang: 'chi',
        subTitle: '简体中文',
        secondarySubLang: 'eng',
        secondarySubTitle: 'English',
        subDelay: 0.5,
      });

      const bridge: PlayerTrackBridge = {
        getTracks: vi.fn(async () => TRACKS),
        setTrack: vi.fn(async () => undefined),
        setSecondarySubtitle: vi.fn(async () => ({ supported: true })),
        setSubtitleDelay: vi.fn(async () => undefined),
        getProperty: vi.fn(async () => 0),
        showText: vi.fn(async () => undefined),
        sendUoscMenu: vi.fn(async () => undefined),
      };

      await applySeriesTrackPreferences(bridge, store, scope);

      expect(bridge.setSecondarySubtitle).toHaveBeenNthCalledWith(1, 'no');
      expect(bridge.setTrack).toHaveBeenCalledWith('aid', 2);
      expect(bridge.setTrack).toHaveBeenCalledWith('sid', 2);
      expect(bridge.setSecondarySubtitle).toHaveBeenNthCalledWith(2, 1);
      expect(bridge.setSubtitleDelay).toHaveBeenCalledWith(0.5);
    } finally {
      db.close();
    }
  });

  it('builds uosc dual-subtitle menu payload and degrades cleanly when secondary-sid fails on mpv 0.29', async () => {
    const menu = buildDualSubUoscMenu(TRACKS, { sid: 2, secondarySid: 1, subDelay: -0.2 });
    expect(menu.title).toBe('双语副字幕与延迟');
    const items = menu.items as Array<{ title: string; active?: boolean }>;
    expect(items.some((i) => i.title.includes('English ASS') && i.active)).toBe(true);
    expect(items.some((i) => i.title.includes('-0.2s'))).toBe(true);

    // 模拟 0.29 不支持 secondary-sid 时不会抛异常
    const { PlayerCore } = await import('../../../src/main/modules/player-core');
    const player = new PlayerCore();
    const showText = vi.spyOn(player, 'showText').mockResolvedValue(undefined);
    (player as unknown as { ipc: { setProperty: () => Promise<never> } }).ipc = {
      setProperty: vi.fn().mockRejectedValue(new Error('property not found')),
    };
    const res = await player.setSecondarySubtitle(2);
    expect(res).toEqual({ supported: false });
    expect(showText).toHaveBeenCalledWith(expect.stringContaining('0.32'), expect.any(Number));
  });

  it('defaults to Chinese subtitles cleanly via resolveEffectiveSubLang and pickPreferredSubtitleTrack', () => {
    expect(resolveEffectiveSubLang('')).toBe(DEFAULT_CHINESE_SLANG);
    expect(resolveEffectiveSubLang(null)).toBe(DEFAULT_CHINESE_SLANG);
    expect(resolveEffectiveSubLang('eng,en')).toBe('eng,en');

    const tracks: MpvTrackInfo[] = [
      { id: 1, type: 'sub', lang: 'eng', title: 'English Forced', selected: true },
      { id: 2, type: 'sub', lang: 'chi', title: '繁體中文' },
      { id: 3, type: 'sub', lang: 'und', title: '简中双语字幕' },
      { id: 4, type: 'sub', lang: 'chi', title: 'Forced 中文特效' },
    ];
    expect(pickPreferredSubtitleTrack(tracks)?.id).toBe(3);
    expect(pickPreferredSubtitleTrack(tracks, 'cht,zh-tw,zh-hant,chi,zh')?.id).toBe(2);
    expect(
      pickPreferredSubtitleTrack(
        [
          { id: 1, type: 'sub', lang: 'eng', title: 'English (Forced)' },
          { id: 2, type: 'sub', lang: 'eng', title: 'English Full' },
        ],
        'eng,en'
      )?.id
    ).toBe(2);
  });

  it('auto-selects Chinese subtitle for movies and unsaved series unless skipDefaultSub is set', async () => {
    const db = openDatabaseAtPath(':memory:');
    try {
      const store = createTrackPreferenceStore(db);
      const tracks: MpvTrackInfo[] = [
        { id: 1, type: 'sub', lang: 'eng', title: 'English', selected: true },
        { id: 2, type: 'sub', lang: 'chi', title: '简体中文' },
      ];
      const bridge: PlayerTrackBridge = {
        getTracks: vi.fn(async () => tracks),
        setTrack: vi.fn(async () => undefined),
        setSecondarySubtitle: vi.fn(async () => ({ supported: true })),
        setSubtitleDelay: vi.fn(async () => undefined),
        getProperty: vi.fn(async () => 0),
        showText: vi.fn(async () => undefined),
        sendUoscMenu: vi.fn(async () => undefined),
      };

      await applySeriesTrackPreferences(bridge, store, null);
      expect(bridge.setTrack).toHaveBeenCalledWith('sid', 2);

      const bridgeSkip: PlayerTrackBridge = {
        ...bridge,
        setTrack: vi.fn(async () => undefined),
      };
      await applySeriesTrackPreferences(bridgeSkip, store, null, { skipDefaultSub: true });
      expect(bridgeSkip.setTrack).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });
});
