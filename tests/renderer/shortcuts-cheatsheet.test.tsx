// @vitest-environment jsdom
import { render, screen, fireEvent } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ShortcutCheatsheetModal from '../../src/renderer/components/ShortcutCheatsheetModal';

describe('QYP4-018: ShortcutCheatsheetModal (? key)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('electronAPI', {
      getSettings: vi.fn((key: string) => {
        if (key === 'shortcuts') return Promise.resolve({ toggleWindow: 'CommandOrControl+Shift+Z' });
        if (key === 'mpv-shortcuts') return Promise.resolve({ playPause: 'p' });
        return Promise.resolve(null);
      }),
    });
  });

  it('opens on "?" keypress showing customized bindings and closes on Escape', async () => {
    render(<ShortcutCheatsheetModal />);
    expect(screen.queryByRole('dialog', { name: '快捷键速查表' })).toBeNull();

    fireEvent.keyDown(window, { key: '?' });
    expect(await screen.findByRole('dialog', { name: '快捷键速查表' })).toBeTruthy();
    expect(await screen.findByText('Ctrl+Shift+Z')).toBeTruthy();
    expect(screen.getByText('p')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '快捷键速查表' })).toBeNull();
  });
});
