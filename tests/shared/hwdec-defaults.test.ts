import { describe, expect, it } from 'vitest';
import {
  defaultHwdecForPlatform,
  resolveEffectiveHwdec,
} from '../../src/shared/video-playback-prefs';

describe('defaultHwdecForPlatform / resolveEffectiveHwdec', () => {
  it('defaults to auto-safe on Windows and macOS, and no on Linux/unknown', () => {
    expect(defaultHwdecForPlatform('win32')).toBe('auto-safe');
    expect(defaultHwdecForPlatform('darwin')).toBe('auto-safe');
    expect(defaultHwdecForPlatform('linux')).toBe('no');
    expect(defaultHwdecForPlatform(undefined)).toBe('no');
  });

  it('respects explicit user overrides over platform defaults', () => {
    expect(resolveEffectiveHwdec('no', 'win32')).toBe('no');
    expect(resolveEffectiveHwdec('vaapi', 'linux')).toBe('vaapi');
    expect(resolveEffectiveHwdec(undefined, 'win32')).toBe('auto-safe');
    expect(resolveEffectiveHwdec('', 'darwin')).toBe('auto-safe');
    expect(resolveEffectiveHwdec(null, 'linux')).toBe('no');
  });
});
