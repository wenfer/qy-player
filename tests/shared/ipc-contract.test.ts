import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { IPC_CHANNELS } from '../../src/shared/ipc-channels';

const ROOT = resolve(__dirname, '../..');

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (full.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('IPC_CHANNELS / preload / main registration contract', () => {
  it('defines unique channel strings across all namespaces', () => {
    const seen = new Map<string, string>();
    for (const [group, entries] of Object.entries(IPC_CHANNELS)) {
      for (const [key, value] of Object.entries(entries)) {
        const ref = `${group}.${key}`;
        expect(seen.has(value), `duplicate channel ${value}: ${seen.get(value)} and ${ref}`).toBe(false);
        seen.set(value, ref);
      }
    }
  });

  it('registers a main ipcMain.handle or ipcMain.on for every preload IPC_CHANNELS invocation', () => {
    const preloadSrc = readFileSync(join(ROOT, 'src/preload/index.ts'), 'utf8');
    const mainFiles = collectTsFiles(join(ROOT, 'src/main'));
    const mainCorpus = mainFiles.map((f) => readFileSync(f, 'utf8')).join('\n');

    const invokeRegex = /ipcRenderer\.invoke\(\s*IPC_CHANNELS\.([A-Z0-9_]+)\.([A-Z0-9_]+)/g;
    const sendRegex = /ipcRenderer\.send\(\s*IPC_CHANNELS\.([A-Z0-9_]+)\.([A-Z0-9_]+)/g;

    const missing: string[] = [];

    for (const m of preloadSrc.matchAll(invokeRegex)) {
      const [, group, key] = m;
      const channel = (IPC_CHANNELS as Record<string, Record<string, string>>)[group]?.[key];
      expect(channel, `unknown IPC_CHANNELS.${group}.${key} in preload`).toBeDefined();

      const hasSymbolHandle = new RegExp(`ipcMain\\.handle\\(\\s*IPC_CHANNELS\\.${group}\\.${key}\\b`).test(mainCorpus);
      const hasLiteralHandle = mainCorpus.includes(`ipcMain.handle('${channel}'`);
      if (!hasSymbolHandle && !hasLiteralHandle) {
        missing.push(`invoke IPC_CHANNELS.${group}.${key} (${channel})`);
      }
    }

    for (const m of preloadSrc.matchAll(sendRegex)) {
      const [, group, key] = m;
      const channel = (IPC_CHANNELS as Record<string, Record<string, string>>)[group]?.[key];
      expect(channel, `unknown IPC_CHANNELS.${group}.${key} in preload`).toBeDefined();

      const hasSymbolOn = new RegExp(`ipcMain\\.on\\(\\s*IPC_CHANNELS\\.${group}\\.${key}\\b`).test(mainCorpus);
      const hasLiteralOn = mainCorpus.includes(`ipcMain.on('${channel}'`);
      if (!hasSymbolOn && !hasLiteralOn) {
        missing.push(`send IPC_CHANNELS.${group}.${key} (${channel})`);
      }
    }

    expect(missing).toEqual([]);
  });
});
