import { describe, expect, it, vi } from 'vitest';
import { PlayerCore } from '../../../src/main/modules/player-core';
import type { MpvIpcClient } from '../../../src/main/modules/player-core/mpv-ipc-client';

/**
 * 音效链下发到 mpv（QYP3-068v）。
 *
 * 这里钉的是**下发给 mpv 的属性序列**，因为整条链路的失败都是静默的
 * （player-core 里 set_property 一律 catch 掉），只有断言"到底发了什么"
 * 才能抓到"链没挂上"或"顺手把 ReplayGain 关了"这类问题。
 */

function withIpc(player: PlayerCore): {
  command: ReturnType<typeof vi.fn>;
  setProperty: ReturnType<typeof vi.fn>;
} {
  const command = vi.fn().mockResolvedValue(undefined);
  const setProperty = vi.fn().mockResolvedValue(undefined);
  (player as unknown as { ipc: MpvIpcClient | null }).ipc = { command, setProperty } as unknown as MpvIpcClient;
  return { command, setProperty };
}

describe('applyMusicAudioChain (QYP3-068v)', () => {
  it('sets af and leaves ReplayGain untouched when told to keep it', async () => {
    const player = new PlayerCore();
    const { setProperty } = withIpc(player);

    await player.applyMusicAudioChain('lavfi=[bass=f=60:t=q:w=0.7:g=6]', {
      mode: 'track',
      preamp: 3,
      fallback: -2,
      clip: true,
    });

    expect(setProperty.mock.calls.map((c) => c[0])).toEqual([
      'af',
      'replaygain',
      'replaygain-preamp',
      'replaygain-fallback',
      'replaygain-clip',
    ]);
    expect(setProperty.mock.calls[0][1]).toBe('lavfi=[bass=f=60:t=q:w=0.7:g=6]');
    expect(setProperty.mock.calls[1][1]).toBe('track');
  });

  it('passing null for ReplayGain turns it off — the trap the hot path must avoid', async () => {
    const player = new PlayerCore();
    const { setProperty } = withIpc(player);

    await player.applyMusicAudioChain('lavfi=[equalizer=f=1000:t=q:w=0.7:g=4]', null);

    // 这正是热更新不能传 null 的原因：它会顺手把用户的 ReplayGain 关掉
    expect(setProperty.mock.calls.map((c) => c[0])).toEqual(['af', 'replaygain']);
    expect(setProperty.mock.calls[1][1]).toBe('no');
  });

  it('is a silent no-op when mpv has not started', async () => {
    const player = new PlayerCore();
    await expect(player.applyMusicAudioChain('lavfi=[volume=3dB]', null)).resolves.toBeUndefined();
  });
});
