// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import BookmarkPanel from '../../../src/renderer/pages/Detail/BookmarkPanel';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

describe('QYP4-012: BookmarkPanel UI', () => {
  const listBookmarks = vi.fn();
  const jumpBookmark = vi.fn();
  const renameBookmark = vi.fn();
  const removeBookmark = vi.fn();
  const addBookmark = vi.fn();
  const onPlayAt = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    listBookmarks.mockResolvedValue({
      ok: true,
      data: [
        { id: 1, mediaType: 'jellyfin', mediaId: 'mv-1', serverId: 1, positionSec: 95, label: '精彩打斗', createdAt: 10 },
      ],
    });
    jumpBookmark.mockResolvedValue({ ok: true, data: { seeked: false } });
    renameBookmark.mockResolvedValue({ ok: true, data: true });
    removeBookmark.mockResolvedValue({ ok: true, data: true });
    addBookmark.mockResolvedValue({
      ok: true,
      data: { id: 2, mediaType: 'jellyfin', mediaId: 'mv-1', serverId: 1, positionSec: 180, label: '书签 03:00', createdAt: 20 },
    });

    vi.stubGlobal('electronAPI', {
      listBookmarks,
      jumpBookmark,
      renameBookmark,
      removeBookmark,
      addBookmark,
    });
  });

  it('lists bookmarks and triggers onPlayAt when not currently playing', async () => {
    render(<BookmarkPanel mediaType="jellyfin" mediaId="mv-1" serverId={1} onPlayAt={onPlayAt} />);
    const btn = await screen.findByText('精彩打斗');
    expect(screen.getByText('01:35')).toBeTruthy();
    fireEvent.click(btn);
    await waitFor(() => {
      expect(onPlayAt).toHaveBeenCalledWith(95);
    });
  });

  it('supports renaming and deleting a bookmark', async () => {
    render(<BookmarkPanel mediaType="jellyfin" mediaId="mv-1" serverId={1} onPlayAt={onPlayAt} />);
    await screen.findByText('精彩打斗');

    fireEvent.click(screen.getByRole('button', { name: '重命名 精彩打斗' }));
    const input = screen.getByLabelText('编辑书签名称');
    fireEvent.change(input, { target: { value: '高能片段' } });
    fireEvent.click(screen.getByRole('button', { name: '保存书签名称' }));
    await waitFor(() => {
      expect(renameBookmark).toHaveBeenCalledWith(1, '高能片段');
    });

    fireEvent.click(screen.getByRole('button', { name: '删除 高能片段' }));
    await waitFor(() => {
      expect(removeBookmark).toHaveBeenCalledWith(1);
    });
  });
});
