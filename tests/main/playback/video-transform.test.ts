import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  COLOR_FILTER_PRESETS,
  buildMpvColorProperties,
  buildMpvTransformProperties,
  buildVideoEnhanceUoscMenu,
  clampPlaybackSpeed,
  nextVideoRotate,
  normalizeColorFilterPreset,
  normalizeVideoRotate,
} from '../../../src/shared/video-transform-prefs';

describe('QYP4-015: color filters, transforms, speed memory & hold-speed.lua', () => {
  it('defines 5 color filter presets mapped to MPV color properties', () => {
    expect(COLOR_FILTER_PRESETS.map((p) => p.id)).toEqual([
      'standard',
      'warm',
      'dark-boost',
      'vivid',
      'bw',
    ]);
    expect(buildMpvColorProperties('bw')).toMatchObject({ saturation: -100, contrast: 12 });
    expect(buildMpvColorProperties('dark-boost')).toMatchObject({ brightness: 8, gamma: 16 });
    expect(normalizeColorFilterPreset('unknown')).toBe('standard');
  });

  it('computes rotate cycle, hflip vf, panscan and clamped speed', () => {
    expect(nextVideoRotate(0)).toBe(90);
    expect(nextVideoRotate(90)).toBe(180);
    expect(nextVideoRotate(180)).toBe(270);
    expect(nextVideoRotate(270)).toBe(0);
    expect(normalizeVideoRotate(45)).toBe(0);

    expect(buildMpvTransformProperties({ rotate: 90, hflip: true, panscan: true })).toEqual({
      'video-rotate': 90,
      vf: 'hflip',
      panscan: 1,
    });
    expect(buildMpvTransformProperties({ rotate: 0, hflip: false, panscan: false })).toEqual({
      'video-rotate': 0,
      vf: '',
      panscan: 0,
    });

    expect(clampPlaybackSpeed(1.25)).toBe(1.25);
    expect(clampPlaybackSpeed(9)).toBe(4);
    expect(clampPlaybackSpeed(0.1)).toBe(0.25);
    expect(clampPlaybackSpeed('bad')).toBe(1);

    const menu = buildVideoEnhanceUoscMenu({
      colorPreset: 'warm',
      rotate: 90,
      hflip: true,
      panscan: false,
      speed: 1.25,
    });
    expect(menu.type).toBe('qy-video-enhance');
    expect((menu.items as Array<{ value: unknown }>).some((i) => JSON.stringify(i.value).includes('ab-loop'))).toBe(true);
  });

  it('hold-speed.lua uses Lua 5.1/5.2 compatible syntax and restores exact speed after 2.0x hold', () => {
    const lua = readFileSync(
      join(process.cwd(), 'resources/mpv-config/scripts/hold-speed.lua'),
      'utf-8'
    );
    expect(lua).toContain('mp.add_forced_key_binding("RIGHT"');
    expect(lua).toContain('0.25');
    expect(lua).toContain('2.0');
    expect(lua).toContain('prev_speed');
    expect(lua).toContain('mp.commandv("seek", "5")');
    // Strictly Lua 5.1/5.2 compatible (no goto, no integer floor division // outside comments/strings)
    expect(lua).not.toMatch(/\bgoto\b/);
    expect(lua).not.toMatch(/[^\w:]\/\/\s*\d/);
  });
});
