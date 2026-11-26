import type Database from 'better-sqlite3';
import type { CatalogKind, SourceKind, SourcePurpose } from '../../../shared/types';
import type { MusicAlbumRow, MusicArtistRow, MusicTrackRow } from '../../../shared/types/music';

/**
 * Parameterized data access for the phase-2 catalog schema (migration 005).
 *
 * Rules (plan §5):
 * - All statements parameterized; no string interpolation of values.
 * - Upserts must never null-out previously valid values (COALESCE pattern).
 * - DB access stays here; services and adapters never write raw SQL.
 */

export interface SourceRow {
  id: number;
  kind: SourceKind;
  name: string;
  root: string;
  secret_ref: string | null;
  read_only: number;
  options: string | null;
  /** 用途标记（QYP3-039，migration 009）：all=音乐+视频，music/video 只索引对应域。 */
  purpose: SourcePurpose;
  /** 启用状态（migration 012）：1=启用，0=禁用。 */
  enabled: number;
}

export interface CatalogItemRow {
  id: number;
  source_id: number;
  source_key: string;
  parent_id: number | null;
  kind: CatalogKind;
  title: string | null;
  year: number | null;
  season_number: number | null;
  episode_number: number | null;
  availability: 'online' | 'offline' | 'missing';
  metadata_revision: number;
  updated_at: number | null;
}

export interface CatalogFileRow {
  id: number;
  source_id: number;
  item_id: number;
  relative_path: string;
  size: number | null;
  mtime: number | null;
  fingerprint: string | null;
  updated_at: number | null;
}

export interface CatalogUserStateRow {
  item_id: number;
  position: number;
  duration: number | null;
  is_finished: number;
  updated_at: number | null;
}

export interface CatalogSubtitleRow {
  id: number;
  item_id: number;
  managed_path: string;
  language: string | null;
  title: string | null;
  format: string;
  origin: 'sidecar' | 'imported';
  is_default: number;
  status: 'ok' | 'missing' | 'corrupt';
  created_at: number | null;
}

export interface CreateSourceInput {
  kind: SourceKind;
  name: string;
  root: string;
  secretRef?: string;
  readOnly?: boolean;
  options?: Record<string, string | number | boolean>;
  /** 用途标记（QYP3-039）；缺省 'all'（兼容存量语义）。 */
  purpose?: SourcePurpose;
  enabled?: boolean;
}

/** QYP3-003/014：音乐条目 upsert。本地/WebDAV 用 sourceId+sourceKey；
 * 服务器音频用 serverType/serverId/itemId（source_key 存 itemId 兜底键）。 */
export interface UpsertMusicTrackInput {
  sourceId?: number;
  sourceKey: string;
  path?: string;
  itemId?: string;
  serverType?: string;
  serverId?: number;
  title?: string;
  artist?: string;
  album?: string;
  albumartist?: string;
  trackNo?: number;
  discNo?: number;
  year?: number;
  duration?: number;
  codec?: string;
  bitrate?: number;
  hasCover?: boolean | null;
  hasLyrics?: boolean | null;
  fingerprint?: string;
}

export interface UpsertItemInput {
  sourceId: number;
  sourceKey: string;
  parentId?: number | null;
  kind: CatalogKind;
  title?: string;
  year?: number;
  seasonNumber?: number;
  episodeNumber?: number;
}

export interface UpsertFileInput {
  sourceId: number;
  itemId: number;
  relativePath: string;
  size?: number;
  mtime?: number;
  fingerprint?: string;
}

export interface UpsertUserStateInput {
  itemId: number;
  position: number;
  duration?: number;
  isFinished?: boolean;
}

export interface StreamInput {
  streamIndex: number;
  kind: 'video' | 'audio' | 'subtitle';
  codec?: string;
  language?: string;
  title?: string;
  channels?: number;
  width?: number;
  height?: number;
  fps?: number;
  bitrate?: number;
  details?: Record<string, string | number | boolean>;
}

export interface StreamRow {
  id: number;
  file_id: number;
  stream_index: number;
  kind: 'video' | 'audio' | 'subtitle';
  codec: string | null;
  language: string | null;
  title: string | null;
}

export type ScanRunStatus =
  | 'queued'
  | 'discovering'
  | 'indexing'
  | 'enriching'
  | 'completed'
  | 'cancelled'
  | 'failed'
  | 'interrupted';

export interface ScanRunRow {
  id: number;
  source_id: number;
  status: ScanRunStatus;
  cursor: string | null;
  processed_count: number | null;
  total_count: number | null;
  error: string | null;
  started_at: number | null;
  finished_at: number | null;
}

export type CatalogRepository = ReturnType<typeof createCatalogRepository>;

export function createCatalogRepository(db: Database.Database) {
  return {
    // -- Sources ------------------------------------------------------------

    createSource(input: CreateSourceInput): number {
      const result = db
        .prepare(
          `INSERT INTO library_sources (kind, name, root, secret_ref, read_only, options, purpose, enabled)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          input.kind,
          input.name,
          input.root,
          input.secretRef ?? null,
          input.readOnly === false ? 0 : 1, // sources default to read-only (plan §14.2)
          input.options ? JSON.stringify(input.options) : null,
          input.purpose ?? 'video',
          input.enabled === false ? 0 : 1
        );
      return Number(result.lastInsertRowid);
    },

    listSources(): SourceRow[] {
      return db
        .prepare('SELECT * FROM library_sources ORDER BY id')
        .all() as SourceRow[];
    },

    getSource(id: number): SourceRow | undefined {
      return db.prepare('SELECT * FROM library_sources WHERE id = ?').get(id) as
        | SourceRow
        | undefined;
    },

    updateSource(
      id: number,
      patch: {
        name?: string;
        readOnly?: boolean;
        options?: Record<string, string | number | boolean> | null;
        enabled?: boolean;
      }
    ): void {
      // Dynamic SET from constants only; values stay parameterized.
      const sets: string[] = [];
      const values: Array<string | number | null> = [];
      if (patch.name !== undefined) {
        sets.push('name = ?');
        values.push(patch.name);
      }
      if (patch.readOnly !== undefined) {
        sets.push('read_only = ?');
        values.push(patch.readOnly ? 1 : 0);
      }
      if (patch.options !== undefined) {
        sets.push('options = ?');
        values.push(patch.options === null ? null : JSON.stringify(patch.options));
      }
      if (patch.enabled !== undefined) {
        sets.push('enabled = ?');
        values.push(patch.enabled ? 1 : 0);
      }
      if (sets.length === 0) return;
      sets.push('updated_at = unixepoch()');
      db
        .prepare(`UPDATE library_sources SET ${sets.join(', ')} WHERE id = ?`)
        .run(...values, id);
    },

    /**
     * 启用/禁用来源（migration 012）。
     * 禁用后不参与扫描、在首页/本地/音乐浏览中隐藏，但保留已扫描索引。
     */
    setSourceEnabled(id: number, enabled: boolean): void {
      db.prepare(
        'UPDATE library_sources SET enabled = ?, updated_at = unixepoch() WHERE id = ?'
      ).run(enabled ? 1 : 0, id);
    },

    /**
     * 来源转域（QYP3-055）：把已有来源改成音乐/影视来源。
     *
     * 动机是 QYP3-041 拆域的存量遗留——拆域前扫描的音轨挂在被归一成 'video'
     * 的来源上，用户在音乐模式里既看不到这个来源、也没有任何恢复入口。
     * 只改用途标签：已索引的音轨立即回到音乐列表（不用重扫），反向转换
     * 同理（视频索引不动，之后按新域重扫各管各的）。
     */
    setSourcePurpose(id: number, purpose: SourcePurpose): void {
      db.prepare(
        'UPDATE library_sources SET purpose = ?, updated_at = unixepoch() WHERE id = ?'
      ).run(purpose, id);
    },

    /**
     * 音乐域的来源 id（QYP3-055）：音乐列表/专辑/歌手/收藏/搜索的唯一范围。
     * 域与用途绑定——`purpose='music'` 且 `enabled=1` 的来源才算有效音乐库，
     * 其它来源扫出的音轨一律不进音乐界面，也不再可播。
     */
    listMusicSourceIds(): number[] {
      return (
        db
          .prepare(
            `SELECT id FROM library_sources
              WHERE purpose = 'music' AND enabled = 1 AND kind IN ('local', 'webdav')
              ORDER BY id`
          )
          .all() as Array<{ id: number }>
      ).map((r) => r.id);
    },

    /** Secret refs are managed by the SecretStore layer (QYP2-005). */
    setSourceSecret(id: number, secretRef: string | null): void {
      db.prepare(
        'UPDATE library_sources SET secret_ref = ?, updated_at = unixepoch() WHERE id = ?'
      ).run(secretRef, id);
    },

    deleteSource(id: number): void {
      db.prepare('DELETE FROM library_sources WHERE id = ?').run(id);
    },

    // -- Items --------------------------------------------------------------

    /** Upsert by (source_id, source_key); metadata values never null-out. */
    upsertItem(input: UpsertItemInput): number {
      db.prepare(
        `INSERT INTO catalog_items (source_id, source_key, parent_id, kind, title, year, season_number, episode_number)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_id, source_key) DO UPDATE SET
           parent_id = COALESCE(excluded.parent_id, parent_id),
           kind = excluded.kind,
           title = COALESCE(excluded.title, title),
           year = COALESCE(excluded.year, year),
           season_number = COALESCE(excluded.season_number, season_number),
           episode_number = COALESCE(excluded.episode_number, episode_number),
           updated_at = unixepoch()`
      ).run(
        input.sourceId,
        input.sourceKey,
        input.parentId ?? null,
        input.kind,
        input.title ?? null,
        input.year ?? null,
        input.seasonNumber ?? null,
        input.episodeNumber ?? null
      );
      return this.getItemKey(input.sourceId, input.sourceKey)!.id;
    },

    getItemKey(sourceId: number, sourceKey: string): Pick<CatalogItemRow, 'id'> | undefined {
      return db
        .prepare('SELECT id FROM catalog_items WHERE source_id = ? AND source_key = ?')
        .get(sourceId, sourceKey) as Pick<CatalogItemRow, 'id'> | undefined;
    },

    getItem(id: number): CatalogItemRow | undefined {
      return db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(id) as
        | CatalogItemRow
        | undefined;
    },

    // ---- Subtitle attachments (QYP2-020, catalog_subtitles) ----
    insertSubtitle(row: {
      item_id: number;
      managed_path: string;
      language: string | null;
      title: string | null;
      format: string;
      origin: 'sidecar' | 'imported';
      is_default: number;
    }): { id: number } {
      const result = db
        .prepare(
          `INSERT INTO catalog_subtitles (item_id, managed_path, language, title, format, origin, is_default, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'ok')`
        )
        .run(row.item_id, row.managed_path, row.language, row.title, row.format, row.origin, row.is_default);
      return { id: Number(result.lastInsertRowid) };
    },

    /**
     * Insert + default-switch in one transaction (QYP2-020 review): a
     * plain insert followed by a separate clear could leave two defaults
     * or an orphan file if interrupted.
     */
    insertSubtitleAsDefault(row: {
      item_id: number;
      managed_path: string;
      language: string | null;
      title: string | null;
      format: string;
      origin: 'sidecar' | 'imported';
    }): { id: number } {
      const insert = db.prepare(
        `INSERT INTO catalog_subtitles (item_id, managed_path, language, title, format, origin, is_default, status)
         VALUES (?, ?, ?, ?, ?, ?, 1, 'ok')`
      );
      const clearOthers = db.prepare(
        'UPDATE catalog_subtitles SET is_default = 0 WHERE item_id = ? AND id != ?'
      );
      const tx = db.transaction((r: typeof row): { id: number } => {
        const result = insert.run(r.item_id, r.managed_path, r.language, r.title, r.format, r.origin);
        const id = Number(result.lastInsertRowid);
        clearOthers.run(r.item_id, id);
        return { id };
      });
      return tx(row);
    },

    listSubtitlesByItem(itemId: number): CatalogSubtitleRow[] {
      return db
        .prepare('SELECT * FROM catalog_subtitles WHERE item_id = ? ORDER BY is_default DESC, id')
        .all(itemId) as CatalogSubtitleRow[];
    },

    getSubtitle(itemId: number, rowId: number): CatalogSubtitleRow | undefined {
      return db
        .prepare('SELECT * FROM catalog_subtitles WHERE item_id = ? AND id = ?')
        .get(itemId, rowId) as CatalogSubtitleRow | undefined;
    },

    deleteSubtitle(itemId: number, rowId: number): void {
      db.prepare('DELETE FROM catalog_subtitles WHERE item_id = ? AND id = ?').run(itemId, rowId);
    },

    /** Promote one row to default and demote the rest (atomic). */
    setDefaultSubtitle(itemId: number, rowId: number): void {
      const demote = db.prepare('UPDATE catalog_subtitles SET is_default = 0 WHERE item_id = ?');
      const promote = db.prepare('UPDATE catalog_subtitles SET is_default = 1 WHERE item_id = ? AND id = ?');
      db.transaction(() => {
        demote.run(itemId);
        promote.run(itemId, rowId);
      })();
    },

    /** Every subtitle path in the DB (for orphan sweeps across items). */
    listAllSubtitlePaths(): string[] {
      return (
        db.prepare('SELECT managed_path FROM catalog_subtitles') as { all(): Array<{ managed_path: string }> }
      )
        .all()
        .map((r) => r.managed_path);
    },

    updateSubtitleStatus(itemId: number, rowId: number, status: 'ok' | 'missing' | 'corrupt'): void {
      db.prepare('UPDATE catalog_subtitles SET status = ? WHERE item_id = ? AND id = ?').run(status, itemId, rowId);
    },

    listItemsBySource(sourceId: number): CatalogItemRow[] {
      return db
        .prepare('SELECT * FROM catalog_items WHERE source_id = ? ORDER BY id')
        .all(sourceId) as CatalogItemRow[];
    },

    listByParent(parentId: number | null, sourceId?: number): CatalogItemRow[] {
      if (sourceId !== undefined) {
        return db
          .prepare(
            'SELECT * FROM catalog_items WHERE parent_id IS ? AND source_id = ? ORDER BY id'
          )
          .all(parentId, sourceId) as CatalogItemRow[];
      }
      return db
        .prepare('SELECT * FROM catalog_items WHERE parent_id IS ? ORDER BY id')
        .all(parentId) as CatalogItemRow[];
    },

    listByParents(parentIds: number[], sourceId: number): CatalogItemRow[] {
      if (parentIds.length === 0) return [];
      const placeholders = parentIds.map(() => '?').join(', ');
      return db
        .prepare(
          `SELECT * FROM catalog_items WHERE parent_id IN (${placeholders}) AND source_id = ? ORDER BY id`
        )
        .all(...parentIds, sourceId) as CatalogItemRow[];
    },

    /**
     * Availability may only be downgraded after a *successful full scan*
     * (plan §6.1). Bulk variant keeps the online/missing pass atomic so a
     * crash cannot leave the catalog half-updated.
     */
    setAvailabilityBulk(
      patches: Array<{ id: number; availability: 'online' | 'offline' | 'missing' }>
    ): void {
      const update = db.prepare(
        'UPDATE catalog_items SET availability = ?, updated_at = unixepoch() WHERE id = ?'
      );
      db.transaction((rows: Array<{ id: number; availability: 'online' | 'offline' | 'missing' }>) => {
        for (const row of rows) update.run(row.availability, row.id);
      })(patches);
    },

    /** Availability may only be downgraded after a *successful full scan*. */
    setAvailability(
      id: number,
      availability: 'online' | 'offline' | 'missing'
    ): void {
      db.prepare(
        'UPDATE catalog_items SET availability = ?, updated_at = unixepoch() WHERE id = ?'
      ).run(availability, id);
    },

    // -- Files --------------------------------------------------------------

    /** QYP3-014：全量扫描后清理已消失的音轨（availability 同纪律）。 */
    deleteMusicTracksNotSeen(sourceId: number, seenKeys: ReadonlySet<string>): number {
      const rows = db
        .prepare('SELECT id, source_key FROM music_tracks WHERE source_id = ?')
        .all(sourceId) as Array<{ id: number; source_key: string }>;
      const toDelete = rows.filter((row) => !seenKeys.has(row.source_key));
      if (toDelete.length === 0) return 0;
      const delStmt = db.prepare('DELETE FROM music_tracks WHERE id = ?');
      db.transaction(() => {
        for (const row of toDelete) {
          delStmt.run(row.id);
        }
      })();
      return toDelete.length;
    },

    /** QYP3-006：CUE 分轨整体替换写入（重扫幂等）。 */
    replaceMusicCueEntries(trackId: number, entries: Array<{ position: number; title: string; start: number; end: number | null }>): void {
      const insert = db.prepare(
        'INSERT INTO music_cue_entries (track_id, position, title, start, end) VALUES (?, ?, ?, ?, ?)'
      );
      db.transaction(() => {
        db.prepare('DELETE FROM music_cue_entries WHERE track_id = ?').run(trackId);
        for (const e of entries) insert.run(trackId, e.position, e.title, e.start, e.end);
      })();
    },

    /**
     * QYP3-008：专辑聚合（本地 + WebDAV 音频源；页 ≤200，§16.4）。
     * 排序 albumartist → album；cover_track_id 取专辑内第一条有封面的音轨。
     */
    listMusicAlbums(sourceIds: number[], limit = 200): MusicAlbumRow[] {
      if (sourceIds.length === 0) return [];
      const placeholders = sourceIds.map(() => '?').join(',');
      return db
        .prepare(
          `SELECT albumartist, album,
                  COUNT(*) AS track_count,
                  SUM(duration) AS total_duration,
                  MIN(year) AS year,
                  (SELECT t.id FROM music_tracks t
                    WHERE t.source_id IN (${placeholders})
                      AND t.albumartist IS music_tracks.albumartist
                      AND t.album IS music_tracks.album
                      AND t.has_cover = 1
                    ORDER BY t.disc_no, t.track_no, t.id
                    LIMIT 1) AS cover_track_id
           FROM music_tracks
           WHERE source_id IN (${placeholders})
           GROUP BY albumartist, album
           ORDER BY albumartist, album
           LIMIT ?`
        )
        .all(...sourceIds, ...sourceIds, limit) as MusicAlbumRow[];
    },

    /** QYP3-008a：歌手聚合（按 albumartist；封面取该歌手首条有封面的音轨）。 */
    listMusicArtists(sourceIds: number[], limit = 200): MusicArtistRow[] {
      if (sourceIds.length === 0) return [];
      const placeholders = sourceIds.map(() => '?').join(',');
      return db
        .prepare(
          `SELECT albumartist,
                  COUNT(DISTINCT album) AS album_count,
                  COUNT(*) AS track_count,
                  (SELECT t.id FROM music_tracks t
                    WHERE t.source_id IN (${placeholders})
                      AND t.albumartist IS music_tracks.albumartist
                      AND t.has_cover = 1
                    ORDER BY t.album, t.disc_no, t.track_no, t.id
                    LIMIT 1) AS cover_track_id
           FROM music_tracks
           WHERE source_id IN (${placeholders})
           GROUP BY albumartist
           ORDER BY albumartist
           LIMIT ?`
        )
        .all(...sourceIds, ...sourceIds, limit) as MusicArtistRow[];
    },

    /** QYP3-008a：单歌手的专辑列表。 */
    listArtistAlbums(sourceIds: number[], albumartist: string, limit = 200): MusicAlbumRow[] {
      if (sourceIds.length === 0) return [];
      const placeholders = sourceIds.map(() => '?').join(',');
      return db
        .prepare(
          `SELECT albumartist, album,
                  COUNT(*) AS track_count,
                  SUM(duration) AS total_duration,
                  MIN(year) AS year,
                  (SELECT t.id FROM music_tracks t
                    WHERE t.source_id IN (${placeholders})
                      AND t.albumartist IS music_tracks.albumartist
                      AND t.album IS music_tracks.album
                      AND t.has_cover = 1
                    ORDER BY t.disc_no, t.track_no, t.id
                    LIMIT 1) AS cover_track_id
           FROM music_tracks
           WHERE source_id IN (${placeholders}) AND albumartist = ?
           GROUP BY albumartist, album
           ORDER BY album
           LIMIT ?`
        )
        .all(...sourceIds, ...sourceIds, albumartist, limit) as MusicAlbumRow[];
    },

    /** 单专辑曲目（按碟号/音轨号排序）。 */
    listAlbumTracks(sourceIds: number[], albumartist: string, album: string): MusicTrackRow[] {
      if (sourceIds.length === 0) return [];
      const placeholders = sourceIds.map(() => '?').join(',');
      return db
        .prepare(
          `SELECT id, source_id, path, title, artist, album, albumartist, track_no, disc_no,
                  year, duration, codec, bitrate, has_cover, has_lyrics, favorite
           FROM music_tracks
           WHERE source_id IN (${placeholders})
             AND albumartist = ?
             AND album = ?
           ORDER BY disc_no, track_no, title`
        )
        .all(...sourceIds, albumartist, album) as MusicTrackRow[];
    },

    /** 全部曲目（分页，页 ≤200，§16.4）。 */
    listMusicTracksPaged(sourceIds: number[], offset = 0, limit = 200): MusicTrackRow[] {
      if (sourceIds.length === 0) return [];
      const placeholders = sourceIds.map(() => '?').join(',');
      return db
        .prepare(
          `SELECT id, source_id, path, title, artist, album, albumartist, track_no, disc_no,
                  year, duration, codec, bitrate, has_cover, has_lyrics, favorite
           FROM music_tracks
           WHERE source_id IN (${placeholders})
           ORDER BY albumartist, album, disc_no, track_no
           LIMIT ? OFFSET ?`
        )
        .all(...sourceIds, limit, offset) as MusicTrackRow[];
    },

    /** QYP3-008a：收藏曲目。 */
    listFavoriteMusicTracks(sourceIds: number[], limit = 200): MusicTrackRow[] {
      if (sourceIds.length === 0) return [];
      const placeholders = sourceIds.map(() => '?').join(',');
      return db
        .prepare(
          `SELECT id, source_id, path, title, artist, album, albumartist, track_no, disc_no,
                  year, duration, codec, bitrate, has_cover, has_lyrics, favorite
           FROM music_tracks
           WHERE source_id IN (${placeholders}) AND favorite = 1
           ORDER BY albumartist, album, disc_no, track_no
           LIMIT ?`
        )
        .all(...sourceIds, limit) as MusicTrackRow[];
    },

    /** QYP3-008a：收藏开关（返回切换后的状态）。 */
    setMusicFavorite(trackId: number, favorite: boolean): boolean {
      db.prepare('UPDATE music_tracks SET favorite = ? WHERE id = ?').run(favorite ? 1 : 0, trackId);
      return favorite;
    },

    /**
     * 单条音轨（QYP3-053）：启动恢复「当前播放的音乐」时按记录里的
     * `(sourceId, trackId)` 反查；查不到说明曲目已被删除/换源。
     */
    getMusicTrack(sourceId: number, trackId: number): MusicTrackRow | null {
      return (
        (db
          .prepare(
            `SELECT id, source_id, path, title, artist, album, albumartist, track_no, disc_no,
                    year, duration, codec, bitrate, has_cover, has_lyrics, favorite
             FROM music_tracks WHERE id = ? AND source_id = ?`
          )
          .get(trackId, sourceId) as MusicTrackRow | undefined) ?? null
      );
    },

    /**
     * QYP3-052：播放期回填真实时长。
     *
     * 扫描期解析不出来的（VBR 无 Xing 头、标签超出读取窗口、WebDAV 源）在
     * 播放时由播放器给出真实值，这里直接覆盖——旧值本来就不准。
     */
    setMusicTrackDuration(trackId: number, duration: number): void {
      db.prepare('UPDATE music_tracks SET duration = ? WHERE id = ?').run(duration, trackId);
    },

    /** QYP3-008a：统一搜索——按标题/歌手/专辑匹配本地音乐。 */
    searchMusicTracks(sourceIds: number[], query: string, limit = 200): MusicTrackRow[] {
      if (sourceIds.length === 0 || query.trim().length === 0) return [];
      const placeholders = sourceIds.map(() => '?').join(',');
      const escaped = query.replace(/[\\%_]/g, (ch) => `\\${ch}`);
      const like = `%${escaped}%`;
      return db
        .prepare(
          `SELECT id, source_id, path, title, artist, album, albumartist, track_no, disc_no,
                  year, duration, codec, bitrate, has_cover, has_lyrics, favorite
           FROM music_tracks
           WHERE source_id IN (${placeholders})
             AND (title LIKE ? ESCAPE '\\' OR artist LIKE ? ESCAPE '\\' OR album LIKE ? ESCAPE '\\'
                  OR albumartist LIKE ? ESCAPE '\\')
           ORDER BY albumartist, album, disc_no, track_no
           LIMIT ?`
        )
        .all(...sourceIds, like, like, like, like, limit) as MusicTrackRow[];
    },

    // ------------------------------------------------------------------
    // 歌单（QYP3-015）
    // ------------------------------------------------------------------

    listPlaylists(): Array<{ id: number; name: string; track_count: number; created_at: number; updated_at: number }> {
      return db
        .prepare(
          `SELECT p.id, p.name, p.created_at, p.updated_at, COUNT(i.id) AS track_count
           FROM playlists p LEFT JOIN playlist_items i ON i.playlist_id = p.id
           GROUP BY p.id ORDER BY p.created_at`
        )
        .all() as Array<{ id: number; name: string; track_count: number; created_at: number; updated_at: number }>;
    },

    createPlaylist(name: string): number {
      db
        .prepare(
          `INSERT INTO playlists (name, created_at, updated_at) VALUES (?, unixepoch(), unixepoch())
           ON CONFLICT(name) DO UPDATE SET updated_at = unixepoch()`
        )
        .run(name);
      const row = db.prepare('SELECT id FROM playlists WHERE name = ?').get(name) as { id: number };
      return row.id;
    },

    renamePlaylist(id: number, name: string): boolean {
      const res = db
        .prepare('UPDATE playlists SET name = ?, updated_at = unixepoch() WHERE id = ?')
        .run(name, id);
      return res.changes > 0;
    },

    deletePlaylist(id: number): void {
      db.prepare('DELETE FROM playlists WHERE id = ?').run(id); // items 级联
    },

    /** 歌单内条目（按 position 排序；联 music_tracks 供 UI 直接渲染）。 */
    listPlaylistItems(
      playlistId: number
    ): Array<{
      id: number;
      position: number;
      item_ref: string;
      track: MusicTrackRow | null;
    }> {
      const rows = db
        .prepare('SELECT id, position, item_ref FROM playlist_items WHERE playlist_id = ? ORDER BY position')
        .all(playlistId) as Array<{ id: number; position: number; item_ref: string }>;
      if (rows.length === 0) return [];
      // item_ref: music:<sourceId>:<trackId>（QYP3-015 契约）
      // Batch-fetch all referenced tracks in chunks to avoid N+1 SQL queries.
      const parsed = rows.map((row) => {
        const m = row.item_ref.match(/^music:(\d+):(\d+)$/);
        return { row, sourceId: m ? Number(m[1]) : null, trackId: m ? Number(m[2]) : null };
      });
      const uniqueTrackIds = Array.from(
        new Set(parsed.filter((p) => p.trackId !== null).map((p) => p.trackId as number))
      );
      const trackByKey = new Map<string, MusicTrackRow>();
      const CHUNK = 500;
      for (let i = 0; i < uniqueTrackIds.length; i += CHUNK) {
        const chunk = uniqueTrackIds.slice(i, i + CHUNK);
        const placeholders = chunk.map(() => '?').join(', ');
        const tracks = db
          .prepare(
            `SELECT id, source_id, path, title, artist, album, albumartist, track_no, disc_no,
                    year, duration, codec, bitrate, has_cover, has_lyrics, favorite
             FROM music_tracks WHERE id IN (${placeholders})`
          )
          .all(...chunk) as MusicTrackRow[];
        for (const t of tracks) {
          trackByKey.set(`${t.source_id}:${t.id}`, t);
        }
      }
      return parsed.map(({ row, sourceId, trackId }) => ({
        id: row.id,
        position: row.position,
        item_ref: row.item_ref,
        track: sourceId !== null && trackId !== null ? (trackByKey.get(`${sourceId}:${trackId}`) ?? null) : null,
      }));
    },

    /** 追加到歌单末尾（重复项允许——歌单语义）。 */
    addToPlaylist(playlistId: number, itemRef: string): number {
      const maxRow = db
        .prepare('SELECT COALESCE(MAX(position), -1) AS maxPos FROM playlist_items WHERE playlist_id = ?')
        .get(playlistId) as { maxPos: number };
      const inserted = db
        .prepare(
          `INSERT INTO playlist_items (playlist_id, position, item_ref, added_at)
           VALUES (?, ?, ?, unixepoch())`
        )
        .run(playlistId, maxRow.maxPos + 1, itemRef);
      db.prepare('UPDATE playlists SET updated_at = unixepoch() WHERE id = ?').run(playlistId);
      return Number(inserted.lastInsertRowid);
    },

    /** 批量追加到歌单末尾（单事务提交，避免逐条 fsync）。 */
    addManyToPlaylist(playlistId: number, itemRefs: string[]): number {
      if (itemRefs.length === 0) return 0;
      const maxStmt = db.prepare('SELECT COALESCE(MAX(position), -1) AS maxPos FROM playlist_items WHERE playlist_id = ?');
      const insertStmt = db.prepare(
        `INSERT INTO playlist_items (playlist_id, position, item_ref, added_at)
         VALUES (?, ?, ?, unixepoch())`
      );
      const touchStmt = db.prepare('UPDATE playlists SET updated_at = unixepoch() WHERE id = ?');
      return db.transaction(() => {
        let nextPos = (maxStmt.get(playlistId) as { maxPos: number }).maxPos + 1;
        for (const ref of itemRefs) {
          insertStmt.run(playlistId, nextPos++, ref);
        }
        touchStmt.run(playlistId);
        return itemRefs.length;
      })();
    },

    removeFromPlaylist(playlistId: number, position: number): boolean {
      // 删除后重排（position 连续性契约），单事务保证原子性与高吞吐
      return db.transaction(() => {
        const del = db
          .prepare('DELETE FROM playlist_items WHERE playlist_id = ? AND position = ?')
          .run(playlistId, position);
        if (del.changes === 0) return false;
        const rest = db
          .prepare('SELECT id FROM playlist_items WHERE playlist_id = ? AND position > ? ORDER BY position')
          .all(playlistId, position) as Array<{ id: number }>;
        const updateStmt = db.prepare('UPDATE playlist_items SET position = ? WHERE id = ?');
        let pos = position;
        for (const r of rest) {
          updateStmt.run(pos++, r.id);
        }
        return true;
      })();
    },

    /** 重排：把 position=from 的项移动到 to（其余顺移）。 */
    reorderPlaylistItem(playlistId: number, from: number, to: number): boolean {
      if (from === to || from < 0 || to < 0) return false;
      const row = db
        .prepare('SELECT id FROM playlist_items WHERE playlist_id = ? AND position = ?')
        .get(playlistId, from) as { id: number } | undefined;
      if (!row) return false;
      const count = (db.prepare('SELECT COUNT(*) c FROM playlist_items WHERE playlist_id = ?').get(playlistId) as { c: number }).c;
      if (to >= count) return false;
      db.transaction(() => {
        db.prepare('UPDATE playlist_items SET position = -1 WHERE id = ?').run(row.id);
        if (from < to) {
          db.prepare('UPDATE playlist_items SET position = position - 1 WHERE playlist_id = ? AND position > ? AND position <= ?').run(playlistId, from, to);
        } else {
          db.prepare('UPDATE playlist_items SET position = position + 1 WHERE playlist_id = ? AND position >= ? AND position < ?').run(playlistId, to, from);
        }
        db.prepare('UPDATE playlist_items SET position = ? WHERE id = ?').run(to, row.id);
        db.prepare('UPDATE playlists SET updated_at = unixepoch() WHERE id = ?').run(playlistId);
      })();
      return true;
    },

    listMusicTracks(
      sourceId: number
    ): Array<{ source_key: string; fingerprint: string; duration: number | null }> {
      return db
        .prepare('SELECT source_key, fingerprint, duration FROM music_tracks WHERE source_id = ?')
        .all(sourceId) as Array<{
        source_key: string;
        fingerprint: string;
        duration: number | null;
      }>;
    },

    upsertMusicTrack(input: UpsertMusicTrackInput): number {
      const ownerKey =
        input.sourceId !== undefined && input.sourceId !== null
          ? `local:${input.sourceId}:${input.sourceKey}`
          : `srv:${input.serverType}:${input.serverId}:${input.itemId}`;
      db.prepare(
        `INSERT INTO music_tracks (source_id, source_key, path, server_type, server_id, item_id,
             title, artist, album, albumartist, track_no, disc_no, year, duration, codec, bitrate,
             has_cover, has_lyrics, fingerprint, owner_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, 0), COALESCE(?, 0), ?, ?)
         ON CONFLICT(owner_key) DO UPDATE SET
           path = COALESCE(excluded.path, path),
           title = COALESCE(excluded.title, title),
           artist = COALESCE(excluded.artist, artist),
           album = COALESCE(excluded.album, album),
           albumartist = COALESCE(excluded.albumartist, albumartist),
           track_no = COALESCE(excluded.track_no, track_no),
           disc_no = COALESCE(excluded.disc_no, disc_no),
           year = COALESCE(excluded.year, year),
           duration = COALESCE(excluded.duration, duration),
           codec = COALESCE(excluded.codec, codec),
           bitrate = COALESCE(excluded.bitrate, bitrate),
           -- QYP3-060：tri-state——绑定的原始值 null = "这一轮没读到"（网络失败/
           -- 无读取钩子），COALESCE 保留旧值；true/false 是确定性结论，照常覆盖。
           -- 注意不能写成 COALESCE(excluded.has_cover, has_cover)：excluded 里
           -- 拿到的是 VALUES 侧 COALESCE(?,0) 兜底后的 0，tri-state 会被吞掉，
           -- 所以 UPDATE 分支用同值再绑一次的裸参数
           has_cover = COALESCE(?, has_cover),
           has_lyrics = COALESCE(?, has_lyrics),
           fingerprint = COALESCE(excluded.fingerprint, fingerprint),
           updated_at = unixepoch()`
      ).run(
        input.sourceId ?? null,
        input.sourceKey,
        input.path ?? null,
        input.serverType ?? null,
        input.serverId ?? null,
        input.itemId ?? null,
        input.title ?? null,
        input.artist ?? null,
        input.album ?? null,
        input.albumartist ?? null,
        input.trackNo ?? null,
        input.discNo ?? null,
        input.year ?? null,
        input.duration ?? null,
        input.codec ?? null,
        input.bitrate ?? null,
        // tri-state（QYP3-060）：null = 本轮未判定；列 NOT NULL，真插入时兜底 0
        input.hasCover === true ? 1 : input.hasCover === false ? 0 : null,
        input.hasLyrics === true ? 1 : input.hasLyrics === false ? 0 : null,
        input.fingerprint ?? null,
        ownerKey,
        // UPDATE 分支复用原始 tri-state 值（见上方注释）
        input.hasCover === true ? 1 : input.hasCover === false ? 0 : null,
        input.hasLyrics === true ? 1 : input.hasLyrics === false ? 0 : null
      );
      const row = db.prepare('SELECT id FROM music_tracks WHERE owner_key = ?').get(ownerKey) as {
        id: number;
      };
      return row.id;
    },

    upsertFile(input: UpsertFileInput): number {
      db.prepare(
        `INSERT INTO catalog_files (source_id, item_id, relative_path, size, mtime, fingerprint)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_id, relative_path) DO UPDATE SET
           item_id = excluded.item_id,
           size = COALESCE(excluded.size, size),
           mtime = COALESCE(excluded.mtime, mtime),
           fingerprint = COALESCE(excluded.fingerprint, fingerprint),
           updated_at = unixepoch()`
      ).run(
        input.sourceId,
        input.itemId,
        input.relativePath,
        input.size ?? null,
        input.mtime ?? null,
        input.fingerprint ?? null
      );
      const row = db
        .prepare('SELECT id FROM catalog_files WHERE source_id = ? AND relative_path = ?')
        .get(input.sourceId, input.relativePath) as { id: number };
      return row.id;
    },

    getFileByPath(sourceId: number, relativePath: string): CatalogFileRow | undefined {
      return db
        .prepare('SELECT * FROM catalog_files WHERE source_id = ? AND relative_path = ?')
        .get(sourceId, relativePath) as CatalogFileRow | undefined;
    },

    listFilesByItem(itemId: number): CatalogFileRow[] {
      return db
        .prepare('SELECT * FROM catalog_files WHERE item_id = ? ORDER BY relative_path')
        .all(itemId) as CatalogFileRow[];
    },

    listFilesBySource(sourceId: number): CatalogFileRow[] {
      return db
        .prepare('SELECT * FROM catalog_files WHERE source_id = ? ORDER BY relative_path')
        .all(sourceId) as CatalogFileRow[];
    },

    // -- Streams ------------------------------------------------------------

    /** Replace the stream set of a file atomically (probe result is authoritative). */
    replaceStreams(fileId: number, streams: StreamInput[]): void {
      const insert = db.prepare(
        `INSERT INTO catalog_streams
           (file_id, stream_index, kind, codec, language, title, channels, width, height, fps, bitrate, details)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const tx = db.transaction(() => {
        db.prepare('DELETE FROM catalog_streams WHERE file_id = ?').run(fileId);
        for (const s of streams) {
          insert.run(
            fileId,
            s.streamIndex,
            s.kind,
            s.codec ?? null,
            s.language ?? null,
            s.title ?? null,
            s.channels ?? null,
            s.width ?? null,
            s.height ?? null,
            s.fps ?? null,
            s.bitrate ?? null,
            s.details ? JSON.stringify(s.details) : null
          );
        }
      });
      tx();
    },

    // -- User state ----------------------------------------------------------

    /** Upsert; a missing duration never clears a previous valid one. */
    upsertUserState(input: UpsertUserStateInput): void {
      db.prepare(
        `INSERT INTO catalog_user_state (item_id, position, duration, is_finished)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(item_id) DO UPDATE SET
           position = excluded.position,
           duration = COALESCE(excluded.duration, duration),
           is_finished = excluded.is_finished,
           updated_at = unixepoch()`
      ).run(
        input.itemId,
        input.position,
        input.duration ?? null,
        input.isFinished ? 1 : 0
      );
    },

    getUserState(itemId: number): CatalogUserStateRow | undefined {
      return db
        .prepare('SELECT * FROM catalog_user_state WHERE item_id = ?')
        .get(itemId) as CatalogUserStateRow | undefined;
    },

    // -- External ids ---------------------------------------------------------

    upsertExternalId(provider: string, externalId: string, itemId: number): void {
      db.prepare(
        `INSERT INTO catalog_external_ids (provider, external_id, item_id)
         VALUES (?, ?, ?)
         ON CONFLICT(provider, external_id, item_id) DO NOTHING`
      ).run(provider, externalId, itemId);
    },

    findItemIdByExternalId(provider: string, externalId: string): number | undefined {
      const row = db
        .prepare('SELECT item_id FROM catalog_external_ids WHERE provider = ? AND external_id = ?')
        .get(provider, externalId) as { item_id: number } | undefined;
      return row?.item_id;
    },

    // -- Metadata sources (plan §9.2: per-field provider provenance) --------

    /**
     * Upsert one (item, field, provider) slot. Values are JSON-encoded so
     * scalars, arrays and actor lists round-trip uniformly.
     */
    upsertMetadataSource(itemId: number, field: string, provider: string, value: unknown): void {
      db.prepare(
        `INSERT INTO catalog_metadata_sources (item_id, field, provider, value, revision, updated_at)
         VALUES (?, ?, ?, ?, 1, unixepoch())
         ON CONFLICT(item_id, field, provider) DO UPDATE SET
           value = excluded.value,
           revision = revision + 1,
           updated_at = unixepoch()`
      ).run(itemId, field, provider, JSON.stringify(value));
    },

    deleteMetadataSource(itemId: number, field: string, provider: string): void {
      db.prepare('DELETE FROM catalog_metadata_sources WHERE item_id = ? AND field = ? AND provider = ?')
        .run(itemId, field, provider);
    },

    listMetadataSources(itemId: number): Array<{
      field: string;
      provider: string;
      value: string | null;
      revision: number;
      updated_at: number | null;
    }> {
      return db
        .prepare(
          'SELECT field, provider, value, revision, updated_at FROM catalog_metadata_sources WHERE item_id = ?'
        )
        .all(itemId) as Array<{
        field: string;
        provider: string;
        value: string | null;
        revision: number;
        updated_at: number | null;
      }>;
    },

    /** Metadata rows for many items in one query (list overlay). */
    listMetadataSourcesForItems(itemIds: number[]): Array<{
      item_id: number;
      field: string;
      provider: string;
      value: string | null;
      revision: number;
    }> {
      if (itemIds.length === 0) return [];
      const placeholders = itemIds.map(() => '?').join(', ');
      return db
        .prepare(
          `SELECT item_id, field, provider, value, revision
           FROM catalog_metadata_sources WHERE item_id IN (${placeholders})`
        )
        .all(...itemIds) as Array<{
        item_id: number;
        field: string;
        provider: string;
        value: string | null;
        revision: number;
      }>;
    },

    /**
     * Filtered, paginated item listing (browse/search share this).
     * `search` matches item titles with LIKE (input pre-escaped by caller).
     */
    listItemsFiltered(
      filter: {
        sourceId: number;
        parentId?: number | null;
        kind?: CatalogKind;
        search?: string;
        sortBy?: 'SortName' | 'DateCreated' | 'CommunityRating' | 'PremiereDate';
        sortOrder?: 'Ascending' | 'Descending';
        genre?: string;
        status?: 'all' | 'unplayed' | 'played';
        yearFrom?: number;
        yearTo?: number;
        minRating?: number;
      },
      limit: number,
      offset: number
    ): { rows: CatalogItemRow[]; total: number } {
      const where: string[] = ['source_id = ?'];
      const values: Array<string | number> = [filter.sourceId];
      if (filter.parentId === null) {
        where.push('parent_id IS NULL');
      } else if (filter.parentId !== undefined) {
        where.push('parent_id = ?');
        values.push(filter.parentId);
      }
      if (filter.kind) {
        where.push('kind = ?');
        values.push(filter.kind);
      }
      if (filter.search) {
        // Titles plus metadata winners (NFO title/originalTitle/sortTitle).
        where.push(
          `(title LIKE ? ESCAPE '\\' OR id IN (
             SELECT item_id FROM catalog_metadata_sources
             WHERE field IN ('title', 'originalTitle', 'sortTitle') AND value LIKE ? ESCAPE '\\'
           ))`
        );
        values.push(filter.search, filter.search);
      }
      if (filter.genre) {
        const escapedGenre = filter.genre.replace(/[\\%_]/g, (ch) => `\\${ch}`);
        where.push(
          `id IN (SELECT item_id FROM catalog_metadata_sources WHERE field = 'genres' AND value LIKE ? ESCAPE '\\')`
        );
        values.push(`%${escapedGenre}%`);
      }
      if (filter.status === 'played') {
        where.push(`id IN (SELECT item_id FROM catalog_user_state WHERE is_finished = 1)`);
      } else if (filter.status === 'unplayed') {
        where.push(`id NOT IN (SELECT item_id FROM catalog_user_state WHERE is_finished = 1)`);
      }
      if (typeof filter.yearFrom === 'number' && Number.isFinite(filter.yearFrom)) {
        where.push('year >= ?');
        values.push(filter.yearFrom);
      }
      if (typeof filter.yearTo === 'number' && Number.isFinite(filter.yearTo)) {
        where.push('year <= ?');
        values.push(filter.yearTo);
      }
      if (typeof filter.minRating === 'number' && Number.isFinite(filter.minRating)) {
        where.push(
          `id IN (SELECT item_id FROM catalog_metadata_sources WHERE field = 'rating' AND CAST(value AS REAL) >= ?)`
        );
        values.push(filter.minRating);
      }
      const whereSql = where.join(' AND ');
      const dir = filter.sortOrder === 'Descending' ? 'DESC' : 'ASC';
      let orderSql: string;
      if (filter.sortBy === 'DateCreated') {
        orderSql = `created_at ${dir}, title COLLATE NOCASE ASC, id ASC`;
      } else if (filter.sortBy === 'PremiereDate') {
        orderSql = `COALESCE(year, 0) ${dir}, title COLLATE NOCASE ASC, id ASC`;
      } else if (filter.sortBy === 'CommunityRating') {
        orderSql = `COALESCE((SELECT CAST(m.value AS REAL) FROM catalog_metadata_sources m WHERE m.item_id = catalog_items.id AND m.field = 'rating' LIMIT 1), 0) ${dir}, title COLLATE NOCASE ASC, id ASC`;
      } else if (filter.kind === 'episode' && !filter.sortBy) {
        orderSql = 'season_number, episode_number, title COLLATE NOCASE';
      } else {
        orderSql = `title COLLATE NOCASE ${dir}, season_number, episode_number, id ASC`;
      }
      const rows = db
        .prepare(`SELECT * FROM catalog_items WHERE ${whereSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`)
        .all(...values, limit, offset) as CatalogItemRow[];
      const total =
        offset === 0 && rows.length < limit
          ? rows.length
          : (db.prepare(`SELECT COUNT(*) AS n FROM catalog_items WHERE ${whereSql}`).get(...values) as { n: number }).n;
      return { rows, total };
    },

    /** User states for many items (progress display on cards). */
    listUserStatesForItems(itemIds: number[]): CatalogUserStateRow[] {
      if (itemIds.length === 0) return [];
      const placeholders = itemIds.map(() => '?').join(', ');
      return db
        .prepare(`SELECT item_id, position, duration, is_finished, updated_at FROM catalog_user_state WHERE item_id IN (${placeholders})`)
        .all(...itemIds) as CatalogUserStateRow[];
    },

    // -- Scan runs -----------------------------------------------------------

    createScanRun(sourceId: number): number {
      const result = db
        .prepare("INSERT INTO scan_runs (source_id, status) VALUES (?, 'queued')")
        .run(sourceId);
      return Number(result.lastInsertRowid);
    },

    updateScanRun(
      id: number,
      patch: {
        status?: ScanRunStatus;
        cursor?: string | null;
        processedCount?: number;
        totalCount?: number | null;
        error?: string | null;
        finishedAt?: number | null;
      }
    ): void {
      const sets: string[] = [];
      const values: Array<string | number | null> = [];
      if (patch.status !== undefined) {
        sets.push('status = ?');
        values.push(patch.status);
      }
      if (patch.cursor !== undefined) {
        sets.push('cursor = ?');
        values.push(patch.cursor);
      }
      if (patch.processedCount !== undefined) {
        sets.push('processed_count = ?');
        values.push(patch.processedCount);
      }
      if (patch.totalCount !== undefined) {
        sets.push('total_count = ?');
        values.push(patch.totalCount);
      }
      if (patch.error !== undefined) {
        sets.push('error = ?');
        values.push(patch.error);
      }
      if (patch.finishedAt !== undefined) {
        sets.push('finished_at = ?');
        values.push(patch.finishedAt);
      }
      if (sets.length === 0) return;
      sets.push('updated_at = unixepoch()');
      db.prepare(`UPDATE scan_runs SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    },

    getScanRun(id: number): ScanRunRow | undefined {
      return db.prepare('SELECT * FROM scan_runs WHERE id = ?').get(id) as ScanRunRow | undefined;
    },

    /** Most recent run of a source (for list views); undefined when never scanned. */
    getLatestScanRun(sourceId: number): ScanRunRow | undefined {
      return db
        .prepare('SELECT * FROM scan_runs WHERE source_id = ? ORDER BY started_at DESC, id DESC LIMIT 1')
        .get(sourceId) as ScanRunRow | undefined;
    },

    /** Startup recovery: anything non-terminal becomes interrupted (plan §6.1). */
    recoverInterruptedScanRuns(): number {
      const result = db
        .prepare(
          `UPDATE scan_runs
           SET status = 'interrupted', finished_at = unixepoch(), updated_at = unixepoch()
           WHERE status IN ('queued', 'discovering', 'indexing', 'enriching')`
        )
        .run();
      return result.changes;
    },
  };
}
