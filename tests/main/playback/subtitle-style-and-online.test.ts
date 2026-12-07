import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabaseAtPath, createStorage } from '../../../src/main/modules/storage/db';
import {
  DEFAULT_SUBTITLE_STYLE,
  normalizeSubtitleStyle,
  toMpvSubtitleProperties,
} from '../../../src/shared/subtitle-style';
import {
  attachOnlineLocalSubtitle,
  injectOnlineLocalSubtitles,
  listOnlineLocalSubtitles,
  removeOnlineLocalSubtitle,
} from '../../../src/main/modules/media-operations/online-subtitles';
import { JellyfinClient } from '../../../src/main/modules/online-connector/jellyfin-client';

describe('QYP4-010: subtitle appearance & online remote/local subtitle attachment', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'qyp4-010-'));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('normalizes subtitle style bounds and maps to mpv properties', () => {
    const style = normalizeSubtitleStyle({
      fontSize: 120,
      pos: 10,
      opacity: 0.5,
      bgBox: true,
      scaleWithWindow: false,
      assOverride: 'force',
    });
    expect(style).toEqual({
      fontSize: 80,
      pos: 40,
      opacity: 0.5,
      bgBox: true,
      scaleWithWindow: false,
      assOverride: 'force',
    });

    const props = toMpvSubtitleProperties(style);
    expect(props['sub-font-size']).toBe(80);
    expect(props['sub-pos']).toBe(40);
    expect(props['sub-color']).toBe('#80FFFFFF');
    expect(props['sub-border-style']).toBe('opaque-box');
    expect(props['sub-scale-with-window']).toBe('no');
    expect(props['sub-ass-override']).toBe('force');
    expect(toMpvSubtitleProperties(DEFAULT_SUBTITLE_STYLE)['sub-border-style']).toBe('outline-and-shadow');
  });

  it('persists, injects, and removes local external subtitles attached to online items', async () => {
    const db = openDatabaseAtPath(':memory:');
    try {
      const storage = createStorage(db);
      const subFile = join(tmpDir, 'movie.zh.srt');
      writeFileSync(subFile, '1\n00:00:01,000 --> 00:00:02,000\n你好世界\n', 'utf8');
      const managedRoot = join(tmpDir, 'online-subtitles');

      const res = attachOnlineLocalSubtitle(storage, managedRoot, {
        serverType: 'jellyfin',
        serverId: 1,
        itemId: 'online-99',
        sourcePath: subFile,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(existsSync(res.data.managedPath)).toBe(true);

      const list = listOnlineLocalSubtitles(storage, 'jellyfin', 1, 'online-99');
      expect(list).toHaveLength(1);
      expect(list[0].format).toBe('srt');

      const addSubtitle = vi.fn(async () => undefined);
      const count = await injectOnlineLocalSubtitles(
        { addSubtitle },
        storage,
        'jellyfin',
        1,
        'online-99'
      );
      expect(count).toBe(1);
      expect(addSubtitle).toHaveBeenCalledWith(res.data.managedPath, 'select');

      expect(removeOnlineLocalSubtitle(storage, 'jellyfin', 1, 'online-99', res.data.id, managedRoot)).toBe(true);
      expect(listOnlineLocalSubtitles(storage, 'jellyfin', 1, 'online-99', managedRoot)).toEqual([]);
      expect(existsSync(res.data.managedPath)).toBe(false);

      // Poisoned config pointing outside managedRoot must be rejected before rmSync
      const outsideFile = join(tmpDir, 'keep-important.txt');
      writeFileSync(outsideFile, 'do-not-delete', 'utf8');
      storage.setConfig(
        'online.subtitles.jellyfin.1.online-99',
        JSON.stringify([{ id: 'evil-1', title: 'evil', format: 'srt', managedPath: outsideFile, addedAt: 1 }])
      );
      expect(listOnlineLocalSubtitles(storage, 'jellyfin', 1, 'online-99', managedRoot)).toEqual([]);
      expect(removeOnlineLocalSubtitle(storage, 'jellyfin', 1, 'online-99', 'evil-1', managedRoot)).toBe(false);
      expect(existsSync(outsideFile)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('calls Jellyfin RemoteSearch/Subtitles search and download endpoints', async () => {
    const client = new JellyfinClient('http://jf.local:8096', 'tok', 'u1');
    const getSpy = vi.fn().mockResolvedValue({
      data: [{ Id: 'sub-1', Name: 'Chinese.ass', Format: 'ass', ProviderName: 'OpenSubtitles' }],
    });
    const postSpy = vi.fn().mockResolvedValue({ data: {} });
    (client as unknown as { client: { get: unknown; post: unknown } }).client = {
      get: getSpy,
      post: postSpy,
    };

    const items = await client.searchRemoteSubtitles('mv-1', 'zho');
    expect(items).toHaveLength(1);
    expect(getSpy).toHaveBeenCalledWith('/Items/mv-1/RemoteSearch/Subtitles/zho');

    await client.downloadRemoteSubtitle('mv-1', 'sub-1');
    expect(postSpy).toHaveBeenCalledWith('/Items/mv-1/RemoteSearch/Subtitles/sub-1');
  });
});
