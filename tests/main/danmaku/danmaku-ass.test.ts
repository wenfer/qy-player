import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabaseAtPath } from '../../../src/main/modules/storage/db';
import {
  buildDanmakuMatchFileName,
  parseDanmakuFileContent,
  parseDanmakuJson,
  parseDanmakuXml,
  readCachedDanmaku,
  writeCachedDanmaku,
} from '../../../src/main/modules/danmaku/parser';
import { compileDanmakuAssEvents, serializeDanmakuTsv } from '../../../src/main/modules/danmaku/ass-compiler';
import {
  DEFAULT_DANMAKU_SETTINGS,
  buildDanmakuUoscMenu,
  normalizeDanmakuSettings,
} from '../../../src/shared/danmaku-prefs';

describe('QYP4-017: danmaku parser, collision-free ASS compiler & Lua 5.1/5.2 script', () => {
  it('parses XML and JSON danmaku with mode/color/entity decoding and caches in plugin_cache', () => {
    const xml = `<i xmlns="http://www.w3.org/1999/xhtml"><d p="12.5,1,25,16711680,0,0,0,0">名场面 &amp; 高能</d><d p="5.0,5,25,65280,0,0,0,0">顶部固定</d></i>`;
    const xmlComments = parseDanmakuXml(xml);
    expect(xmlComments).toHaveLength(2);
    expect(xmlComments[0]).toMatchObject({ time: 5, text: '顶部固定', mode: 'top', color: '#00FF00' });
    expect(xmlComments[1]).toMatchObject({ time: 12.5, text: '名场面 & 高能', mode: 'scroll', color: '#FF0000' });

    const jsonComments = parseDanmakuJson(
      JSON.stringify({ comments: [{ p: '3.2,4,255', m: '底部字幕说明' }] })
    );
    expect(jsonComments).toEqual([
      expect.objectContaining({ time: 3.2, mode: 'bottom', color: '#0000FF', text: '底部字幕说明' }),
    ]);

    expect(parseDanmakuFileContent(xml)).toHaveLength(2);
    expect(buildDanmakuMatchFileName({ seriesName: '进击的巨人', seasonNumber: 4, episodeNumber: 12 })).toBe(
      '进击的巨人 S04E12'
    );

    const dir = mkdtempSync(join(tmpdir(), 'qyp4-017-cache-'));
    try {
      const db = openDatabaseAtPath(join(dir, 'test.db'));
      writeCachedDanmaku(db, 'ep:99', xmlComments);
      expect(readCachedDanmaku(db, 'ep:99')).toEqual(xmlComments);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('compiles >2500 dense danmaku rapidly with track separation and respects area/blockTopBottom', () => {
    const burst = Array.from({ length: 2600 }, (_, i) => ({
      id: `d${i}`,
      time: (i % 120) * 0.5,
      text: `弹幕内容 #${i}`,
      mode: (i % 20 === 0 ? 'top' : 'scroll') as 'scroll' | 'top',
      color: '#FFFFFF',
    }));

    const t0 = performance.now();
    const compiled = compileDanmakuAssEvents(burst, {
      ...DEFAULT_DANMAKU_SETTINGS,
      displayArea: '1/2',
      blockTopBottom: true,
    });
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(1000);
    // All 'top' comments blocked and saturated overflow dropped to prevent overlap
    expect(compiled.every((e) => e.mode === 'scroll')).toBe(true);
    expect(compiled.length).toBeGreaterThan(0);
    expect(compiled.length).toBeLessThan(2600 - 130);

    // Per-row sequential events never overlap or rear-end
    const byRow = new Map<number, typeof compiled>();
    for (const ev of compiled) {
      const list = byRow.get(ev.row) ?? [];
      list.push(ev);
      byRow.set(ev.row, list);
    }
    for (const list of byRow.values()) {
      for (let i = 1; i < list.length; i++) {
        expect(list[i].start).toBeGreaterThan(list[i - 1].start);
      }
    }

    // Staggered comments spread across multiple rows instead of piling onto row 0
    const staggered = compileDanmakuAssEvents(
      Array.from({ length: 6 }, (_, i) => ({
        id: `st${i}`,
        time: 20 + i * 2,
        text: `分散弹幕 ${i}`,
        mode: 'scroll',
        color: '#FFFFFF',
      })),
      { ...DEFAULT_DANMAKU_SETTINGS, displayArea: '1/2' }
    );
    expect(new Set(staggered.map((e) => e.row)).size).toBe(6);

    // Concurrent scroll comments at same timestamp land on distinct vertical rows until rows fill
    const simultaneous = compileDanmakuAssEvents(
      Array.from({ length: 5 }, (_, i) => ({
        id: `s${i}`,
        time: 10,
        text: `同时弹幕 ${i}`,
        mode: 'scroll',
        color: '#FFFFFF',
      })),
      { ...DEFAULT_DANMAKU_SETTINGS, displayArea: 'full' }
    );
    expect(new Set(simultaneous.map((e) => e.row)).size).toBe(5);

    const tsv = serializeDanmakuTsv(simultaneous);
    expect(tsv.split('\n')).toHaveLength(5);
    expect(tsv).toContain('\tS\t');
    expect(tsv).toContain('\\an8');
  });

  it('prevents rear-end collision when a longer faster comment follows a short comment and drops negative shifted times', () => {
    const compiled = compileDanmakuAssEvents(
      [
        { id: 'short', time: 10, text: '短', mode: 'scroll', color: '#FFFFFF' },
        { id: 'long', time: 10.3, text: '这是一条非常非常长而且速度很快肯定会追尾的弹幕文本内容', mode: 'scroll', color: '#FFFFFF' },
        { id: 'neg', time: 2, text: '负偏移应丢弃', mode: 'scroll', color: '#FFFFFF' },
      ],
      { ...DEFAULT_DANMAKU_SETTINGS, displayArea: 'full', timeOffset: -5 }
    );
    expect(compiled).toHaveLength(2);
    expect(new Set(compiled.map((e) => e.row)).size).toBe(2);
  });

  it('validates settings clamping, uosc menu and Lua 5.1/5.2 danmaku overlay safety', () => {
    expect(DEFAULT_DANMAKU_SETTINGS.speed).toBe(12);
    const norm = normalizeDanmakuSettings({ opacity: 2, fontSize: 100, speed: 2, timeOffset: -99, displayArea: '3/4' });
    expect(norm.opacity).toBe(1);
    expect(norm.fontSize).toBe(64);
    expect(norm.speed).toBe(5);
    expect(norm.timeOffset).toBe(-30);
    expect(norm.displayArea).toBe('3/4');
    expect(normalizeDanmakuSettings({ speed: 30 }).speed).toBe(20);

    const menu = buildDanmakuUoscMenu(norm, 120);
    expect(menu.type).toBe('qy-danmaku');

    const lua = readFileSync(join(process.cwd(), 'resources/mpv-config/scripts/danmaku.lua'), 'utf-8');
    expect(lua).toContain('mp.create_osd_overlay("ass-events")');
    expect(lua).toContain('qy-danmaku-load');
    expect(lua).toContain('qy-danmaku-enable');
    expect(lua).toContain('observe_property("pause"');
    expect(lua).toContain('max_duration');
    expect(lua).toContain('\\pos(%d,%d)');
    expect(lua).not.toMatch(/\bgoto\b/);
  });
});
