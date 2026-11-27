import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildTrickplayTileUrl,
  extractBestTrickplayInfo,
  shouldThrottleThumbfast,
} from '../../../src/main/modules/playback-state/trickplay';
import {
  buildCheatsheetUoscMenu,
  buildShortcutCheatsheet,
} from '../../../src/shared/shortcut-cheatsheet';

describe('QYP4-018: Jellyfin Trickplay, thumbfast guard, uosc PiP & ? cheatsheet', () => {
  it('extracts highest-resolution Trickplay metadata and computes sprite tile URLs fast', () => {
    const t0 = performance.now();
    const info = extractBestTrickplayInfo(
      {
        Id: 'mv-1',
        Trickplay: {
          'src-1': {
            '320': { Width: 320, Height: 180, TileWidth: 10, TileHeight: 10, ThumbnailCount: 240, Interval: 10000 },
            '640': { Width: 640, Height: 360, TileWidth: 10, TileHeight: 10, ThumbnailCount: 240, Interval: 10000 },
          },
        },
      },
      'src-1'
    );
    expect(info).toMatchObject({ mediaSourceId: 'src-1', width: 640, tileWidth: 10, tileHeight: 10 });
    const tile = buildTrickplayTileUrl({
      baseUrl: 'https://jf.example.com/',
      itemId: 'mv-1',
      info: info!,
      positionSec: 1250,
      apiKey: 'k1',
    });
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(50);
    expect(tile.tileIndex).toBe(1); // frame 125 -> 100 per sheet -> sheet #1
    expect(tile.url).toContain('/Videos/mv-1/Trickplay/640/1.jpg');
  });

  it('throttles local thumbfast re-decoding on busy/critical remote 4K or when Trickplay renderer is active', () => {
    expect(shouldThrottleThumbfast({ pressure: 'busy', isRemote: true, streamHeight: 2160 })).toBe(true);
    expect(shouldThrottleThumbfast({ pressure: 'critical', isRemote: true, streamHeight: 2160 })).toBe(true);
    expect(shouldThrottleThumbfast({ pressure: 'normal', isRemote: true, streamHeight: 2160 })).toBe(false);
    expect(shouldThrottleThumbfast({ pressure: 'normal', isRemote: true, hasTrickplay: true })).toBe(false);
    expect(
      shouldThrottleThumbfast({
        pressure: 'normal',
        isRemote: true,
        hasTrickplay: true,
        trickplayRendererActive: true,
      })
    ).toBe(true);
    expect(shouldThrottleThumbfast({ pressure: 'critical', isRemote: false, streamHeight: 2160 })).toBe(false);
  });

  it('includes uosc PiP button, qy-pip.lua corner restore, and user overrides in ? cheatsheet', () => {
    const uoscConf = readFileSync(join(process.cwd(), 'resources/mpv-config/script-opts/uosc.conf'), 'utf-8');
    expect(uoscConf).toContain('qy-toggle-pip');

    const pipLua = readFileSync(join(process.cwd(), 'resources/mpv-config/scripts/qy-pip.lua'), 'utf-8');
    expect(pipLua).toContain('-24-24');
    expect(pipLua).toContain('saved_geometry');
    expect(pipLua).not.toMatch(/\bgoto\b/);

    const sheet = buildShortcutCheatsheet({
      globalOverrides: { toggleWindow: 'CommandOrControl+Shift+W' },
      mpvOverrides: { playPause: 'k' },
    });
    expect(sheet.some((e) => e.keys === 'Ctrl+Shift+W' && e.label === '显示 / 隐藏主窗口')).toBe(true);
    expect(sheet.some((e) => e.keys === 'k' && e.label === '播放 / 暂停')).toBe(true);
    expect(sheet.some((e) => e.keys === '?' && e.label === '快捷键速查表')).toBe(true);
    expect(buildCheatsheetUoscMenu(sheet).type).toBe('qy-cheatsheet');
  });
});
