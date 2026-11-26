import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabaseAtPath } from '../../../src/main/modules/storage/db';
import { createCatalogRepository } from '../../../src/main/modules/catalog/repository';
import { createCatalogQueryService } from '../../../src/main/modules/catalog/query-service';
import { createUnifiedQueryService } from '../../../src/main/modules/catalog/unified-query';
import { createLocalScanDriver } from '../../../src/main/modules/library-scanner/local-scanner';
import { createWebDavScanDriver } from '../../../src/main/modules/library-scanner/webdav-scanner';
import { resolveNfoLocalThumb } from '../../../src/main/modules/library-scanner/poster-probe';
import type { SourceEntry } from '../../../src/main/modules/library-sources/types';
import type { WebDavSourceAdapter } from '../../../src/main/modules/library-sources/webdav-source';
import { Readable } from 'node:stream';

describe('QYP4-005: local/WebDAV poster probe & NFO scraper settings', () => {
  let tmpDir: string;
  let coversDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'qyp4-005-'));
    coversDir = join(tmpDir, 'covers');
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects external URLs and path traversal when resolving NFO local <thumb>', () => {
    const map = new Map<string, string>([
      ['movies/dune/custom.webp', 'Movies/Dune/custom.webp'],
      ['secret.jpg', 'secret.jpg'],
    ]);
    expect(resolveNfoLocalThumb('Movies/Dune', ['https://example.com/a.jpg', '../secret.jpg'], map)).toBeNull();
    expect(resolveNfoLocalThumb('Movies/Dune', ['custom.webp'], map)).toBe('Movies/Dune/custom.webp');
  });

  it('caches sidecar poster into coversDir and honors preferNfoPoster priority', async () => {
    const db = openDatabaseAtPath(':memory:');
    try {
      const repo = createCatalogRepository(db);
      const sourceId = repo.createSource({ kind: 'local', name: '本地电影', root: '/movies', purpose: 'video' });
      const files: Record<string, Buffer> = {
        'Dune (2021)/Dune.2021.mkv': Buffer.from('video'),
        'Dune (2021)/movie.nfo': Buffer.from('<movie><title>沙丘 NFO</title><thumb>nfo-cover.png</thumb></movie>'),
        'Dune (2021)/poster.jpg': Buffer.from('SIDECAR_JPG_BYTES'),
        'Dune (2021)/nfo-cover.png': Buffer.from('NFO_PNG_BYTES'),
      };
      const entries: SourceEntry[] = Object.entries(files).map(([rel, buf]) => ({
        relativePath: rel,
        isDirectory: false,
        size: buf.length,
        mtime: 1700000000,
      }));
      const signal = new AbortController().signal;

      // 1) preferNfoPoster=true → picks nfo-cover.png
      const driverPrefNfo = createLocalScanDriver({
        repo,
        sourceId,
        purpose: 'video',
        coversDir,
        enableNfo: true,
        preferNfoPoster: true,
        readNfo: async (rel) => files[rel],
        readImage: async (rel) => files[rel] ?? null,
      });
      for (const e of entries) await driverPrefNfo.index(e, signal);
      await driverPrefNfo.enrich?.(entries[0], signal);

      const query = createCatalogQueryService(db);
      const page1 = query.listPage({ sourceId, parentId: null, page: 1, pageSize: 20 });
      expect(page1.items).toHaveLength(1);
      expect(page1.items[0].title).toBe('沙丘 NFO');
      expect(page1.items[0].posterUrl).toMatch(/^qy-file:\/\/covers\/video-\d+\.png$/);
      const cachedPngName = page1.items[0].posterUrl!.replace('qy-file://covers/', '');
      expect(readFileSync(join(coversDir, cachedPngName)).toString()).toBe('NFO_PNG_BYTES');

      // Also propagated to unified recent query
      const unified = createUnifiedQueryService({
        db,
        onlineContinueWatching: async () => [],
        onlineSearch: async () => [],
        onlineRecent: async () => [],
      });
      const recent = await unified.recent(10);
      expect(recent[0].poster?.url).toBe(page1.items[0].posterUrl);

      // 2) Toggle preferNfoPoster=false and re-scan → prefers poster.jpg
      const driverPrefSidecar = createLocalScanDriver({
        repo,
        sourceId,
        purpose: 'video',
        coversDir,
        enableNfo: true,
        preferNfoPoster: false,
        readNfo: async (rel) => files[rel],
        readImage: async (rel) => files[rel] ?? null,
      });
      for (const e of entries) await driverPrefSidecar.index(e, signal);
      await driverPrefSidecar.enrich?.(entries[0], signal);

      const detail = query.getDetail(sourceId, Number(page1.items[0].ref.itemId));
      expect(detail?.item.posterUrl).toMatch(/^qy-file:\/\/covers\/video-\d+\.jpg$/);
      const cachedJpgName = detail!.item.posterUrl!.replace('qy-file://covers/', '');
      expect(readFileSync(join(coversDir, cachedJpgName)).toString()).toBe('SIDECAR_JPG_BYTES');
    } finally {
      db.close();
    }
  });

  it('skips NFO parsing when enableNfo=false and parses titles from filename only while keeping sidecar poster', async () => {
    const db = openDatabaseAtPath(':memory:');
    try {
      const repo = createCatalogRepository(db);
      const sourceId = repo.createSource({ kind: 'local', name: '本地电影', root: '/movies', purpose: 'video' });
      let nfoReadCount = 0;
      const entries: SourceEntry[] = [
        { relativePath: 'Alien.1979.mkv', isDirectory: false, size: 1000, mtime: 100 },
        { relativePath: 'Alien.1979.nfo', isDirectory: false, size: 100, mtime: 100 },
        { relativePath: 'Alien.1979-poster.webp', isDirectory: false, size: 20, mtime: 100 },
      ];
      const signal = new AbortController().signal;
      const driver = createLocalScanDriver({
        repo,
        sourceId,
        purpose: 'video',
        coversDir,
        enableNfo: false,
        preferNfoPoster: true,
        readNfo: async () => {
          nfoReadCount += 1;
          return Buffer.from('<movie><title>NFO 标题</title></movie>');
        },
        readImage: async () => Buffer.from('WEBP_POSTER'),
      });
      for (const e of entries) await driver.index(e, signal);
      await driver.enrich?.(entries[0], signal);

      expect(nfoReadCount).toBe(0);
      const query = createCatalogQueryService(db);
      const page = query.listPage({ sourceId, parentId: null, page: 1, pageSize: 20 });
      expect(page.items[0].title).toBe('Alien');
      expect(page.items[0].posterUrl).toMatch(/^qy-file:\/\/covers\/video-\d+\.webp$/);
    } finally {
      db.close();
    }
  });

  it('probes WebDAV posters over bounded adapter.open stream', async () => {
    const db = openDatabaseAtPath(':memory:');
    try {
      const repo = createCatalogRepository(db);
      const sourceId = repo.createSource({
        kind: 'webdav',
        name: 'WebDAV 影库',
        root: 'https://dav.example.com/movies',
        purpose: 'video',
      });
      const webdavAdapter = {
        kind: 'webdav' as const,
        open: async (target: { sourceId: number; relativePath: string }) => {
          const content =
            target.relativePath === 'Show/folder.jpg'
              ? Buffer.from('WEBDAV_FOLDER_JPG')
              : Buffer.from('');
          return {
            stream: Readable.from([content]),
            supportsRange: true,
          };
        },
      } as unknown as WebDavSourceAdapter;
      const entries: SourceEntry[] = [
        { relativePath: 'Show/Season 01/Show.S01E01.mkv', isDirectory: false, size: 500, etag: 'e1' },
        { relativePath: 'Show/folder.jpg', isDirectory: false, size: 17, etag: 'e2' },
      ];
      const signal = new AbortController().signal;
      const driver = createWebDavScanDriver({
        repo,
        sourceId,
        adapter: webdavAdapter,
        purpose: 'video',
        coversDir,
        enableNfo: false,
      });
      for (const e of entries) await driver.index(e, signal);
      await driver.enrich?.(entries[0], signal);

      const query = createCatalogQueryService(db);
      const page = query.listPage({ sourceId, parentId: null, page: 1, pageSize: 20 });
      const series = page.items.find((i) => i.kind === 'series');
      expect(series?.posterUrl).toMatch(/^qy-file:\/\/covers\/video-\d+\.jpg$/);
      const file = series!.posterUrl!.replace('qy-file://covers/', '');
      expect(existsSync(join(coversDir, file))).toBe(true);
    } finally {
      db.close();
    }
  });
});
