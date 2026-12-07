import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { createStorage } from '../storage/db';
import { decodeConfigValue, encodeConfigValue } from '../storage/config-value';
import { SUBTITLE_MAX_BYTES, validateSubtitleSource } from './subtitle-service';

export interface OnlineLocalSubtitleEntry {
  id: string;
  title: string;
  format: string;
  managedPath: string;
  addedAt: number;
}

function sanitizeSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'item';
}

function configKeyOf(serverType: string, serverId: number, itemId: string): string {
  return `online.subtitles.${sanitizeSegment(serverType)}.${serverId}.${sanitizeSegment(itemId)}`;
}

function isInsideManagedRoot(targetPath: string, managedRoot?: string): boolean {
  if (!managedRoot) return true;
  const root = resolve(managedRoot);
  const abs = resolve(targetPath);
  return abs.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

export function listOnlineLocalSubtitles(
  storage: ReturnType<typeof createStorage>,
  serverType: string,
  serverId: number,
  itemId: string,
  managedRoot?: string
): OnlineLocalSubtitleEntry[] {
  const raw = decodeConfigValue(storage.getConfig(configKeyOf(serverType, serverId, itemId)));
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is OnlineLocalSubtitleEntry =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as OnlineLocalSubtitleEntry).id === 'string' &&
      typeof (item as OnlineLocalSubtitleEntry).managedPath === 'string' &&
      isInsideManagedRoot((item as OnlineLocalSubtitleEntry).managedPath, managedRoot) &&
      existsSync((item as OnlineLocalSubtitleEntry).managedPath)
  );
}

export function attachOnlineLocalSubtitle(
  storage: ReturnType<typeof createStorage>,
  managedRoot: string,
  input: { serverType: string; serverId: number; itemId: string; sourcePath: string }
): { ok: true; data: OnlineLocalSubtitleEntry } | { ok: false; error: { code: string; message: string } } {
  const err = validateSubtitleSource(input.sourcePath, SUBTITLE_MAX_BYTES);
  if (err) return { ok: false, error: err };

  const ext = extname(input.sourcePath).toLowerCase();
  const format = ext.slice(1);
  const subId = randomUUID();
  const targetDir = join(
    managedRoot,
    `${sanitizeSegment(input.serverType)}-${input.serverId}-${sanitizeSegment(input.itemId)}`
  );
  mkdirSync(targetDir, { recursive: true });
  const targetPath = join(targetDir, `${subId}${ext}`);
  copyFileSync(input.sourcePath, targetPath);

  const entry: OnlineLocalSubtitleEntry = {
    id: subId,
    title: basename(input.sourcePath, ext) || '外挂字幕',
    format,
    managedPath: targetPath,
    addedAt: Math.floor(Date.now() / 1000),
  };

  const key = configKeyOf(input.serverType, input.serverId, input.itemId);
  const existing = listOnlineLocalSubtitles(storage, input.serverType, input.serverId, input.itemId);
  storage.setConfig(key, encodeConfigValue([...existing, entry]));
  return { ok: true, data: entry };
}

export function removeOnlineLocalSubtitle(
  storage: ReturnType<typeof createStorage>,
  serverType: string,
  serverId: number,
  itemId: string,
  subId: string,
  managedRoot?: string
): boolean {
  const key = configKeyOf(serverType, serverId, itemId);
  const raw = decodeConfigValue(storage.getConfig(key));
  const rawEntries = Array.isArray(raw) ? (raw as OnlineLocalSubtitleEntry[]) : [];
  const target = rawEntries.find((s) => s?.id === subId);
  if (!target || typeof target.managedPath !== 'string') return false;
  if (!isInsideManagedRoot(target.managedPath, managedRoot)) {
    return false;
  }
  try {
    rmSync(target.managedPath, { force: true });
  } catch {
    // ignore file unlink failure
  }
  storage.setConfig(
    key,
    encodeConfigValue(rawEntries.filter((s) => s?.id !== subId))
  );
  return true;
}

export async function injectOnlineLocalSubtitles(
  player: { addSubtitle(path: string, flag?: 'select' | 'auto'): Promise<void> },
  storage: ReturnType<typeof createStorage>,
  serverType: string,
  serverId: number | undefined,
  itemId: string
): Promise<number> {
  if (!serverId || !Number.isInteger(serverId)) return 0;
  const list = listOnlineLocalSubtitles(storage, serverType, serverId, itemId);
  let attached = 0;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!existsSync(item.managedPath)) continue;
    try {
      await player.addSubtitle(item.managedPath, i === list.length - 1 ? 'select' : 'auto');
      attached += 1;
    } catch {
      // ignore per-track error
    }
  }
  return attached;
}
