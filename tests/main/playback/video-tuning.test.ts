import { describe, expect, it } from 'vitest';
import {
  buildMpvVideoTuningProperties,
  isLowRamForHugeBuffer,
  normalizeAudioSpdif,
  normalizeBufferPreset,
  normalizeToneMapping,
  normalizeVideoAudioChannels,
  normalizeVideoAudioFx,
  videoAudioFilterFromMode,
} from '../../../src/shared/video-playback-prefs';

describe('QYP4-014: buffer presets, HDR tone-mapping, channels & isolated video audio FX', () => {
  it('maps all 4 buffer presets to MPV demuxer properties', () => {
    expect(
      buildMpvVideoTuningProperties({
        bufferPreset: 'low',
        toneMapping: 'auto',
        audioChannels: 'auto-safe',
        audioSpdif: '',
        videoAudioFx: 'none',
      })
    ).toMatchObject({
      cache: 'yes',
      'demuxer-readahead-secs': 15,
      'demuxer-max-bytes': 64 * 1024 * 1024,
      'demuxer-max-back-bytes': 16 * 1024 * 1024,
    });

    expect(
      buildMpvVideoTuningProperties({
        bufferPreset: 'huge',
        toneMapping: 'hable',
        audioChannels: 'stereo',
        audioSpdif: 'ac3,eac3,dts,dts-hd,truehd',
        videoAudioFx: 'night',
      })
    ).toEqual({
      cache: 'yes',
      'demuxer-readahead-secs': 300,
      'demuxer-max-bytes': 1024 * 1024 * 1024,
      'demuxer-max-back-bytes': 256 * 1024 * 1024,
      'tone-mapping': 'hable',
      'audio-channels': 'stereo',
      'audio-spdif': 'ac3,eac3,dts,dts-hd,truehd',
    });
  });

  it('flags low RAM devices for 1024M huge buffer preset', () => {
    expect(isLowRamForHugeBuffer(4 * 1024 * 1024 * 1024)).toBe(true);
    expect(isLowRamForHugeBuffer(8 * 1024 * 1024 * 1024)).toBe(false);
  });

  it('normalizes unknown inputs safely and builds lavfi filters only for video night/bass modes', () => {
    expect(normalizeBufferPreset('weird')).toBe('balanced');
    expect(normalizeToneMapping('weird')).toBe('auto');
    expect(normalizeVideoAudioChannels('weird')).toBe('auto-safe');
    expect(normalizeAudioSpdif('weird')).toBe('');
    expect(normalizeVideoAudioFx('weird')).toBe('none');

    expect(videoAudioFilterFromMode('none')).toBe('');
    expect(videoAudioFilterFromMode('night')).toContain('acompressor');
    expect(videoAudioFilterFromMode('bass')).toContain('equalizer');
  });
});
