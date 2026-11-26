import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabaseAtPath, createStorage } from '../../../src/main/modules/storage/db';
import { createSecretStore, createStreamHeaderCache } from '../../../src/main/modules/security/secret-store';
import { createStreamRouteCache } from '../../../src/main/modules/security/stream-route-cache';
import {
  classifyRemoteEntryKind,
  createRemoteMountStore,
  probeSiblingSidecars,
} from '../../../src/main/modules/remote-mounts/tree-service';
import { OpenListClient } from '../../../src/main/modules/remote-mounts/openlist-client';
import { resolvePlayback } from '../../../src/main/modules/player-core/playback-resolver';
import { createClient } from '../../../src/main/modules/online-connector';

const fakeCipher = {
  isEncryptionAvailable: () => true,
  encrypt: (plain: string) => Buffer.from(plain, 'utf8'),
  decrypt: (payload: Buffer) => payload.toString('utf8'),
};

describe('QYP4-013: remote_mounts Migration 019, OpenListClient, sidecars & resolver', () => {
  it('stores OpenList secrets in SecretStore without plaintext credentials in remote_mounts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qyp4-013-rm-'));
    try {
      const db = openDatabaseAtPath(join(dir, 'test.db'));
      const secrets = createSecretStore(db, fakeCipher);
      const store = createRemoteMountStore(db, secrets);

      const saved = store.saveOpenList({
        name: 'Home AList',
        baseUrl: 'http://192.168.1.20:5244/',
        rootPath: '/movies',
        username: 'alice',
        password: 'super-secret-password',
        token: 'jwt-abc-123',
      });
      expect(saved.baseUrl).toBe('http://192.168.1.20:5244');
      expect(saved.hasSecret).toBe(true);

      const rawRow = db.prepare('SELECT * FROM remote_mounts WHERE id = ?').get(saved.id) as Record<string, unknown>;
      expect(JSON.stringify(rawRow)).not.toContain('super-secret-password');
      expect(JSON.stringify(rawRow)).not.toContain('jwt-abc-123');
      expect(secrets.getSecret('openlist', String(saved.id))).toContain('jwt-abc-123');

      expect(store.setEnabled(saved.id, false)).toBe(true);
      expect(store.get(saved.id)?.enabled).toBe(false);
      expect(store.remove(saved.id)).toBe(true);
      expect(secrets.getSecret('openlist', String(saved.id))).toBeNull();
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('probes sibling matching subtitles and NFO files cleanly', () => {
    expect(classifyRemoteEntryKind('Dune.2024.mkv', false)).toBe('video');
    expect(classifyRemoteEntryKind('Dune.2024.zh.srt', false)).toBe('subtitle');
    expect(classifyRemoteEntryKind('movie.nfo', false)).toBe('nfo');

    const { subtitles, nfo } = probeSiblingSidecars(
      [
        { name: 'Dune.2024.mkv', path: '/m/Dune.2024.mkv', isDir: false, kind: 'video', size: 1000 },
        { name: 'Dune.2024.zh.srt', path: '/m/Dune.2024.zh.srt', isDir: false, kind: 'subtitle', size: 100 },
        { name: 'movie.nfo', path: '/m/movie.nfo', isDir: false, kind: 'nfo', size: 200 },
      ],
      'Dune.2024.mkv'
    );
    expect(subtitles.map((s) => s.name)).toEqual(['Dune.2024.zh.srt']);
    expect(nfo?.name).toBe('movie.nfo');
  });

  it('resolves OpenList file playback with raw_url, NFO title & sidecar subtitles', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qyp4-013-res-'));
    try {
      const db = openDatabaseAtPath(join(dir, 'test.db'));
      const secrets = createSecretStore(db, fakeCipher);
      const store = createRemoteMountStore(db, secrets);
      const mount = store.saveOpenList({
        name: 'NAS OpenList',
        baseUrl: 'http://nas.local:5244',
        token: 'tok-1',
      });

      const detailSpy = vi.spyOn(OpenListClient.prototype, 'getStreamUrl').mockImplementation(async (p) => {
        if (p.endsWith('.srt')) return 'https://cdn.example.com/sub.srt';
        return 'https://cdn.example.com/movie.mp4';
      });
      const listSpy = vi.spyOn(OpenListClient.prototype, 'listFiles').mockResolvedValue({
        total: 2,
        items: [
          { name: 'Blade.Runner.mkv', path: '/movies/Blade.Runner.mkv', size: 1000, isDir: false, modified: '', type: 2 },
          { name: 'Blade.Runner.zh.srt', path: '/movies/Blade.Runner.zh.srt', size: 50, isDir: false, modified: '', type: 4 },
        ],
      });

      const resolved = await resolvePlayback(
        {
          db,
          storage: createStorage(db),
          secretStore: secrets,
          streamHeaders: createStreamHeaderCache(),
          streamRoutes: createStreamRouteCache(),
          getResumePosition: () => 45,
          createOnlineClient: createClient,
        },
        { ref: { provider: 'openlist', sourceId: mount.id, itemId: '/movies/Blade.Runner.mkv' } }
      );

      expect(resolved.url).toBe('https://cdn.example.com/movie.mp4');
      expect(resolved.startPosition).toBe(45);
      expect(resolved.mediaContext.mediaType).toBe('openlist');
      expect(resolved.mediaContext.sidecarSubtitles).toEqual(['https://cdn.example.com/sub.srt']);
      detailSpy.mockRestore();
      listSpy.mockRestore();
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
