// @vitest-environment jsdom
import { render, screen, act } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import StartingPlaybackHUD from '../../../src/renderer/components/StartingPlaybackHUD';
import { useStartingPlaybackStore } from '../../../src/renderer/stores/starting-playback-store';

describe('StartingPlaybackHUD & starting store', () => {
  beforeEach(() => {
    act(() => {
      useStartingPlaybackStore.getState().finish();
    });
  });

  it('renders nothing when isStarting is false', () => {
    const { container } = render(<StartingPlaybackHUD />);
    expect(container.firstChild).toBeNull();
  });

  it('renders HUD with title when playback starts', () => {
    render(<StartingPlaybackHUD />);
    act(() => {
      useStartingPlaybackStore.getState().start({
        targetId: 'ep-101',
        title: '权力的游戏 - S01E01',
        mode: 'direct',
      });
    });

    expect(screen.getByText('正在启动播放器')).toBeTruthy();
    expect(screen.getByText('权力的游戏 - S01E01')).toBeTruthy();
  });

  it('renders transcode status when mode is transcode', () => {
    render(<StartingPlaybackHUD />);
    act(() => {
      useStartingPlaybackStore.getState().start({
        targetId: 'movie-1',
        title: '奥本海默',
        mode: 'transcode',
      });
    });

    expect(screen.getByText('正在准备服务端转码')).toBeTruthy();
    expect(screen.getByText('奥本海默')).toBeTruthy();
  });

  it('hides HUD when playback finish is called', () => {
    const { container } = render(<StartingPlaybackHUD />);
    act(() => {
      useStartingPlaybackStore.getState().start({ targetId: 'ep-1' });
    });
    expect(screen.getByText('正在启动播放器')).toBeTruthy();

    act(() => {
      useStartingPlaybackStore.getState().finish();
    });
    expect(container.firstChild).toBeNull();
  });
});
