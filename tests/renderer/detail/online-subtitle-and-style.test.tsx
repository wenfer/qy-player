// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SubtitleStyleSettings from '../../../src/renderer/pages/Settings/SubtitleStyleSettings';
import OnlineSubtitlePanel from '../../../src/renderer/pages/Detail/OnlineSubtitlePanel';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

const setSubtitleStyle = vi.fn();
const searchRemoteSubtitles = vi.fn();
const downloadRemoteSubtitle = vi.fn();
const pickSubtitleFile = vi.fn();
const attachOnlineLocalSubtitle = vi.fn();
const listOnlineLocalSubtitles = vi.fn();

describe('QYP4-010: subtitle style controls & online remote/local subtitle panel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setSubtitleStyle.mockResolvedValue({ ok: true });
    searchRemoteSubtitles.mockResolvedValue({
      ok: true,
      data: [{ Id: 'rem-1', Name: '双语字幕.ass', Format: 'ass', ProviderName: 'SubHD', IsHashMatch: true }],
    });
    downloadRemoteSubtitle.mockResolvedValue({ ok: true });
    pickSubtitleFile.mockResolvedValue('/tmp/my-sub.srt');
    attachOnlineLocalSubtitle.mockResolvedValue({
      ok: true,
      data: { id: 'loc-1', title: 'my-sub', format: 'srt' },
    });
    listOnlineLocalSubtitles.mockResolvedValue({ ok: true, data: [] });

    vi.stubGlobal('electronAPI', {
      getSettings: vi.fn(async () => null),
      setSettings: vi.fn(async () => undefined),
      setSubtitleStyle,
      searchRemoteSubtitles,
      downloadRemoteSubtitle,
      pickSubtitleFile,
      attachOnlineLocalSubtitle,
      listOnlineLocalSubtitles,
      removeOnlineLocalSubtitle: vi.fn(async () => ({ ok: true })),
    });
  });

  it('updates live subtitle appearance properties from SubtitleStyleSettings', async () => {
    render(<SubtitleStyleSettings />);
    const fontSlider = (await screen.findByLabelText('字幕字号')) as HTMLInputElement;
    fireEvent.change(fontSlider, { target: { value: '56' } });

    await waitFor(() => {
      expect(setSubtitleStyle).toHaveBeenCalledWith(expect.objectContaining({ fontSize: 56 }));
    });

    fireEvent.click(screen.getByLabelText(/半透明黑底框/));
    await waitFor(() => {
      expect(setSubtitleStyle).toHaveBeenCalledWith(expect.objectContaining({ bgBox: true }));
    });
  });

  it('searches/downloads remote subtitles and attaches local subtitle on online Detail items', async () => {
    render(<OnlineSubtitlePanel serverType="jellyfin" serverId={1} itemId="item-88" />);

    fireEvent.click(screen.getByRole('button', { name: '远程字幕语言' }));
    fireEvent.click(screen.getByRole('option', { name: '英文' }));
    fireEvent.click(screen.getByRole('button', { name: /搜索远程字幕/ }));
    expect(searchRemoteSubtitles).toHaveBeenCalledWith(1, 'item-88', 'eng');
    expect(await screen.findByText('双语字幕.ass')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /下载到服务器/ }));
    await waitFor(() => {
      expect(downloadRemoteSubtitle).toHaveBeenCalledWith(1, 'item-88', 'rem-1');
    });

    fireEvent.click(screen.getByRole('button', { name: /挂载本地字幕/ }));
    await waitFor(() => {
      expect(attachOnlineLocalSubtitle).toHaveBeenCalledWith({
        serverType: 'jellyfin',
        serverId: 1,
        itemId: 'item-88',
        sourcePath: '/tmp/my-sub.srt',
      });
    });
  });
});
