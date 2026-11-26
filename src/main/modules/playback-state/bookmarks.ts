import type Database from 'better-sqlite3';

export interface MediaBookmark {
  id: number;
  mediaType: string;
  mediaId: string;
  serverId: number;
  positionSec: number;
  label: string;
  createdAt: number;
}

export interface AddBookmarkInput {
  mediaType: string;
  mediaId: string;
  serverId?: number;
  positionSec: number;
  label?: string;
}

export interface MpvChapterEntry {
  title: string;
  time: number;
}

export function formatBookmarkTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function createBookmarkStore(db: Database.Database) {
  return {
    list(mediaType: string, mediaId: string, serverId = 0): MediaBookmark[] {
      return db
        .prepare(
          `SELECT id, media_type AS mediaType, media_id AS mediaId, server_id AS serverId,
                  position_sec AS positionSec, label, created_at AS createdAt
             FROM media_bookmarks
            WHERE media_type = ? AND media_id = ? AND server_id = ?
            ORDER BY position_sec ASC, id ASC`
        )
        .all(mediaType, mediaId, serverId) as MediaBookmark[];
    },

    add(input: AddBookmarkInput): MediaBookmark {
      const serverId = Number.isInteger(input.serverId) && (input.serverId as number) > 0 ? (input.serverId as number) : 0;
      const pos = Math.max(0, Math.round((Number.isFinite(input.positionSec) ? input.positionSec : 0) * 10) / 10);
      const cleanLabel = (input.label ?? '').trim() || `书签 ${formatBookmarkTime(pos)}`;
      const res = db
        .prepare(
          `INSERT INTO media_bookmarks (media_type, media_id, server_id, position_sec, label)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(input.mediaType, input.mediaId, serverId, pos, cleanLabel);
      return db
        .prepare(
          `SELECT id, media_type AS mediaType, media_id AS mediaId, server_id AS serverId,
                  position_sec AS positionSec, label, created_at AS createdAt
             FROM media_bookmarks WHERE id = ?`
        )
        .get(Number(res.lastInsertRowid)) as MediaBookmark;
    },

    rename(id: number, label: string): boolean {
      const clean = label.trim();
      if (!clean) return false;
      const info = db.prepare(`UPDATE media_bookmarks SET label = ? WHERE id = ?`).run(clean, id);
      return info.changes > 0;
    },

    remove(id: number): boolean {
      const info = db.prepare(`DELETE FROM media_bookmarks WHERE id = ?`).run(id);
      return info.changes > 0;
    },
  };
}

export function buildBookmarksUoscMenu(bookmarks: ReadonlyArray<MediaBookmark>): Record<string, unknown> {
  const items: Array<Record<string, unknown>> = [
    {
      title: '+ 在当前位置添加书签 (b)',
      hint: '打点',
      value: ['script-message', 'qy-add-bookmark'],
    },
    ...bookmarks.map((b) => ({
      title: b.label || `书签 ${formatBookmarkTime(b.positionSec)}`,
      hint: formatBookmarkTime(b.positionSec),
      value: ['script-message', 'qy-jump-bookmark', String(b.positionSec)],
    })),
  ];
  return {
    type: 'qy-bookmarks',
    title: '视频书签（B 查看 · b 打点）',
    items,
  };
}

export function buildMpvChapterList(
  chapters?: ReadonlyArray<{ StartPositionTicks?: number; Name?: string }>
): MpvChapterEntry[] {
  if (!Array.isArray(chapters) || chapters.length === 0) return [];
  const entries: MpvChapterEntry[] = [];
  for (let i = 0; i < chapters.length; i += 1) {
    const ch = chapters[i];
    if (!ch || typeof ch.StartPositionTicks !== 'number' || !Number.isFinite(ch.StartPositionTicks) || ch.StartPositionTicks < 0) {
      continue;
    }
    const time = Math.round((ch.StartPositionTicks / 10_000_000) * 1000) / 1000;
    const title = (ch.Name ?? '').trim() || `章节 ${i + 1}`;
    entries.push({ title, time });
  }
  return entries.sort((a, b) => a.time - b.time);
}

export async function injectServerChaptersIfMissing(
  player: {
    getProperty: (name: string) => Promise<unknown>;
    setProperty: (name: string, value: MpvChapterEntry[]) => Promise<unknown>;
  },
  chapters?: ReadonlyArray<{ StartPositionTicks?: number; Name?: string }>
): Promise<boolean> {
  const entries = buildMpvChapterList(chapters);
  if (entries.length === 0) return false;
  try {
    const existing = await player.getProperty('chapter-list');
    if (Array.isArray(existing) && existing.length > 0) return false;
    await player.setProperty('chapter-list', entries);
    return true;
  } catch {
    return false;
  }
}
