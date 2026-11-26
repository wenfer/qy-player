import type Database from 'better-sqlite3';
import type {
  VideoPlaylistItem,
  VideoPlaylistItemInput,
  VideoPlaylistSummary,
} from '../../../shared/types/video-playlist';

export function createVideoPlaylistService(db: Database.Database) {
  return {
    list(): VideoPlaylistSummary[] {
      return db
        .prepare(
          `SELECT
             vp.id,
             vp.name,
             COUNT(vpi.id) AS itemCount,
             vp.created_at AS createdAt,
             vp.updated_at AS updatedAt
           FROM video_playlists vp
           LEFT JOIN video_playlist_items vpi ON vpi.playlist_id = vp.id
           GROUP BY vp.id
           ORDER BY vp.updated_at DESC, vp.id DESC`
        )
        .all() as VideoPlaylistSummary[];
    },

    create(name: string): VideoPlaylistSummary {
      const trimmed = name.trim();
      if (!trimmed) throw new Error('片单名称不能为空');
      const res = db
        .prepare('INSERT INTO video_playlists (name) VALUES (?)')
        .run(trimmed);
      const id = Number(res.lastInsertRowid);
      return db
        .prepare(
          'SELECT id, name, 0 AS itemCount, created_at AS createdAt, updated_at AS updatedAt FROM video_playlists WHERE id = ?'
        )
        .get(id) as VideoPlaylistSummary;
    },

    rename(id: number, name: string): void {
      const trimmed = name.trim();
      if (!trimmed) throw new Error('片单名称不能为空');
      db.prepare('UPDATE video_playlists SET name = ?, updated_at = unixepoch() WHERE id = ?').run(trimmed, id);
    },

    delete(id: number): void {
      db.prepare('DELETE FROM video_playlists WHERE id = ?').run(id);
    },

    getItems(playlistId: number): VideoPlaylistItem[] {
      return db
        .prepare(
          `SELECT
             id,
             playlist_id AS playlistId,
             position,
             target_id AS targetId,
             provider,
             server_id AS serverId,
             item_id AS itemId,
             title,
             image_url AS imageUrl,
             item_type AS itemType,
             year,
             rating,
             series_name AS seriesName,
             season_number AS seasonNumber,
             episode_number AS episodeNumber,
             added_at AS addedAt
           FROM video_playlist_items
           WHERE playlist_id = ?
           ORDER BY position ASC`
        )
        .all(playlistId) as VideoPlaylistItem[];
    },

    addItems(playlistId: number, items: VideoPlaylistItemInput[]): number {
      if (!items || items.length === 0) return 0;
      const run = db.transaction(() => {
        const existingTargets = new Set(
          (
            db
              .prepare('SELECT target_id FROM video_playlist_items WHERE playlist_id = ?')
              .all(playlistId) as Array<{ target_id: string }>
          ).map((r) => r.target_id)
        );
        const maxRow = db
          .prepare('SELECT COALESCE(MAX(position), -1) AS maxPos FROM video_playlist_items WHERE playlist_id = ?')
          .get(playlistId) as { maxPos: number };
        let nextPos = maxRow.maxPos + 1;
        const insert = db.prepare(
          `INSERT INTO video_playlist_items (
             playlist_id, position, target_id, provider, server_id, item_id,
             title, image_url, item_type, year, rating, series_name, season_number, episode_number
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        let added = 0;
        for (const item of items) {
          if (existingTargets.has(item.targetId)) continue;
          existingTargets.add(item.targetId);
          insert.run(
            playlistId,
            nextPos++,
            item.targetId,
            item.provider,
            item.serverId ?? null,
            item.itemId,
            item.title,
            item.imageUrl ?? null,
            item.itemType ?? 'Movie',
            item.year ?? null,
            item.rating ?? null,
            item.seriesName ?? null,
            item.seasonNumber ?? null,
            item.episodeNumber ?? null
          );
          added += 1;
        }
        if (added > 0) {
          db.prepare('UPDATE video_playlists SET updated_at = unixepoch() WHERE id = ?').run(playlistId);
        }
        return added;
      });
      return run();
    },

    removeItem(playlistId: number, position: number): void {
      const run = db.transaction(() => {
        db.prepare('DELETE FROM video_playlist_items WHERE playlist_id = ? AND position = ?').run(playlistId, position);
        const rows = db
          .prepare('SELECT id FROM video_playlist_items WHERE playlist_id = ? ORDER BY position ASC')
          .all(playlistId) as Array<{ id: number }>;
        const updateNeg = db.prepare('UPDATE video_playlist_items SET position = ? WHERE id = ?');
        rows.forEach((row, idx) => updateNeg.run(-1 - idx, row.id));
        rows.forEach((row, idx) => updateNeg.run(idx, row.id));
        db.prepare('UPDATE video_playlists SET updated_at = unixepoch() WHERE id = ?').run(playlistId);
      });
      run();
    },

    reorder(playlistId: number, from: number, to: number): void {
      const run = db.transaction(() => {
        const rows = db
          .prepare('SELECT id FROM video_playlist_items WHERE playlist_id = ? ORDER BY position ASC')
          .all(playlistId) as Array<{ id: number }>;
        if (from < 0 || from >= rows.length || to < 0 || to >= rows.length || from === to) return;
        const [moved] = rows.splice(from, 1);
        rows.splice(to, 0, moved);
        const update = db.prepare('UPDATE video_playlist_items SET position = ? WHERE id = ?');
        rows.forEach((row, idx) => update.run(-1 - idx, row.id));
        rows.forEach((row, idx) => update.run(idx, row.id));
        db.prepare('UPDATE video_playlists SET updated_at = unixepoch() WHERE id = ?').run(playlistId);
      });
      run();
    },
  };
}
