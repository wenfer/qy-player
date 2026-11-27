import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => join(tmpdir(), 'qy-player-douban-test', name),
  },
}));

import { openDatabaseAtPath, createStorage } from '../../../src/main/modules/storage/db';
import { DoubanExperimentalProvider } from '../../../src/main/plugins/douban/provider';

const tempDirs: string[] = [];
function makeDb() {
  const dir = mkdtempSync(join(tmpdir(), 'qy-douban-'));
  tempDirs.push(dir);
  return openDatabaseAtPath(join(dir, 'test.db'));
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const SAMPLE_HTML = `
<html><head>
<script type="application/ld+json">
{
  "@type": "Movie",
  "name": "星际穿越 Interstellar",
  "datePublished": "2014-11-07",
  "description": "近未来人类寻找新家园",
  "aggregateRating": { "ratingValue": "9.4", "ratingCount": "1950000" }
}
</script>
</head><body>
<span class="short">神作无需多言，配乐震撼。</span>
<span class="short">五维空间与父爱交织。</span>
</body></html>`;

describe('QYP4-025 Douban experimental provider (ADR-0006)', () => {
  it('stays disabled by default and refuses network calls until explicitly enabled', async () => {
    const db = makeDb();
    const storage = createStorage(db);
    const httpGetText = vi.fn();

    const douban = new DoubanExperimentalProvider(db, storage, { httpGetText });
    expect(douban.isEnabled()).toBe(false);
    expect(douban.getStatus().experimental).toBe(true);

    const disabledRes = await douban.lookupByTitle({ title: '星际穿越', year: 2014 });
    expect(disabledRes).toMatchObject({ ok: false, code: 'DISABLED' });
    expect(httpGetText).not.toHaveBeenCalled();
  });

  it('enforces >=3s serial throttling and serves 30-day plugin_cache hits with zero requests', async () => {
    const db = makeDb();
    const storage = createStorage(db);
    let nowMs = 10_000;
    const sleeps: number[] = [];

    const httpGetText = vi.fn(async (url: string) => {
      if (url.includes('subject_suggest')) {
        return {
          status: 200,
          text: JSON.stringify([{ id: '1889243', title: '星际穿越', year: '2014', url: 'https://movie.douban.com/subject/1889243/' }]),
        };
      }
      return { status: 200, text: SAMPLE_HTML };
    });

    const douban = new DoubanExperimentalProvider(db, storage, {
      httpGetText,
      now: () => nowMs,
      sleep: async (ms) => {
        sleeps.push(ms);
        nowMs += ms;
      },
    });
    douban.setEnabled(true);

    const first = await douban.lookupByTitle({ title: '星际穿越', year: 2014 });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.fromCache).toBe(false);
      expect(first.data?.ratingValue).toBe(9.4);
      expect(first.data?.shortComments).toEqual(['神作无需多言，配乐震撼。', '五维空间与父爱交织。']);
    }
    // Serial delay between suggest & detail GET must enforce >= 3000ms
    expect(sleeps).toContain(3000);
    expect(httpGetText).toHaveBeenCalledTimes(2);

    // Second lookup hits 30-day plugin_cache -> 0 additional HTTP requests
    nowMs += 3600_000;
    const second = await douban.lookupByTitle({ title: '星际穿越', year: 2014 });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.fromCache).toBe(true);
      expect(second.data?.ratingValue).toBe(9.4);
    }
    expect(httpGetText).toHaveBeenCalledTimes(2);
  });

  it('trips UPSTREAM_CHANGED circuit breaker on contract mismatch and allows manual reset', async () => {
    const db = makeDb();
    const storage = createStorage(db);
    const httpGetText = vi.fn(async (url: string) => {
      if (url.includes('subject_suggest')) {
        return { status: 200, text: JSON.stringify([{ id: '99', title: 'Test', url: 'https://movie.douban.com/subject/99/' }]) };
      }
      return { status: 200, text: '<html><body>changed layout without ld+json</body></html>' };
    });

    const douban = new DoubanExperimentalProvider(db, storage, {
      httpGetText,
      sleep: async () => undefined,
    });
    douban.setEnabled(true);

    const tripped = await douban.lookupByTitle({ title: 'Test' });
    expect(tripped).toMatchObject({ ok: false, code: 'UPSTREAM_CHANGED' });
    expect(douban.getStatus().trippedReason).toBeTruthy();

    // Subsequent calls short-circuit immediately without hitting HTTP
    const blocked = await douban.lookupByTitle({ title: 'Another' });
    expect(blocked).toMatchObject({ ok: false, code: 'UPSTREAM_CHANGED' });
    expect(httpGetText).toHaveBeenCalledTimes(2);

    douban.resetBreaker();
    expect(douban.getStatus().trippedReason).toBeNull();
  });

  it('validates synthetic ADR-0006 fixtures and rejects non-numeric Douban subject IDs', async () => {
    const db = makeDb();
    const storage = createStorage(db);
    const suggestJson = readFileSync(join(process.cwd(), 'tests/fixtures/douban/suggest.json'), 'utf8');
    const detailHtml = readFileSync(join(process.cwd(), 'tests/fixtures/douban/detail.html'), 'utf8');

    const douban = new DoubanExperimentalProvider(db, storage, {
      httpGetText: async (url) =>
        url.includes('subject_suggest')
          ? { status: 200, text: suggestJson }
          : { status: 200, text: detailHtml },
      sleep: async () => undefined,
    });
    douban.setEnabled(true);
    const okRes = await douban.lookupByTitle({ title: '肖申克的救赎', year: 1994 });
    expect(okRes).toMatchObject({ ok: true, fromCache: false, data: { ratingValue: 9.7 } });

    const badIdDouban = new DoubanExperimentalProvider(db, storage, {
      httpGetText: async () => ({
        status: 200,
        text: JSON.stringify([{ id: '../evil', title: 'Bad', url: 'https://movie.douban.com' }]),
      }),
      sleep: async () => undefined,
    });
    badIdDouban.setEnabled(true);
    const badIdRes = await badIdDouban.lookupByTitle({ title: 'Bad' });
    expect(badIdRes).toMatchObject({ ok: false, code: 'UPSTREAM_CHANGED' });
  });
});
